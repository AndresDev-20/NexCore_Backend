'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';
process.env.UPLOAD_MAX_MB = '1'; // límite pequeño para probar el rechazo por tamaño

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const request = require('supertest');

const app = require('../src/app');
const config = require('../src/config/env');
const storage = require('../src/services/storage.service');
const { sequelize, Company, Document, DocumentFile, AuditLog } = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const createdDocs = [];
const otherCompanies = [];
let nexoon;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << >>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('resto-del-png')]);
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 1)]);
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('cualquier-zip')]);
const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml....')]);
const sha = (b) => createHash('sha256').update(b).digest('hex');

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('superadmin', 'super'); // todo, incluido documents.delete
  await loginAs('project_manager', 'pm'); // leer y subir, sin eliminar
  await loginAs('developer', 'dev'); // solo leer
});

after(async () => {
  const files = await DocumentFile.findAll({ where: { documentId: createdDocs } });
  await Promise.all(files.map((f) => storage.remove(f.storageKey)));
  await Document.destroy({ where: { id: createdDocs } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: 'document' } });
  await removeTestUsers(trackedUsers);
  await Company.destroy({ where: { id: otherCompanies.map((c) => c.id) } });
  await sequelize.close();
});

const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
const upload = (who, buffer, name, fields = { category: 'contract' }, path = '/documents') => {
  let req = api('post', path, who).attach('file', buffer, name);
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  return req;
};
const storedCount = async () => DocumentFile.count();

describe('Documentos: subida, almacenamiento privado y descarga', () => {
  it('sube un documento: revisa el contenido, guarda el archivo y registra la versión 1', async () => {
    const res = await upload('pm', PDF, 'Contrato Clínica 2026.pdf', { category: 'contract', description: 'Firmado' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const doc = res.body.data;
    createdDocs.push(doc.id);
    assert.equal(doc.title, 'Contrato Clínica 2026', 'sin título, el del archivo');
    assert.equal(doc.category, 'contract');
    assert.equal(doc.current.version, 1);
    assert.equal(doc.current.mimeType, 'application/pdf');
    assert.equal(doc.current.sizeBytes, PDF.length);
    assert.equal(doc.current.sha256, sha(PDF));
    assert.equal(doc.current.originalName, 'Contrato Clínica 2026.pdf');

    // El archivo está en la carpeta privada (nombre aleatorio, sin extensión) con el mismo contenido.
    const row = await DocumentFile.findOne({ where: { documentId: doc.id } });
    assert.match(row.storageKey, new RegExp(`^${nexoon.id}/\\d{4}/\\d{2}/[0-9a-f-]{36}$`));
    const onDisk = storage.pathOf(row.storageKey);
    assert.ok(onDisk.startsWith(config.storage.dir));
    assert.deepEqual(fs.readFileSync(onDisk), PDF);
    assert.ok(await AuditLog.findOne({ where: { entityType: 'document', entityId: doc.id, action: 'document.created' } }));
  });

  it('rechaza tipos no permitidos, contenido que no corresponde, vacíos y demasiado grandes (sin dejar archivos)', async () => {
    const before = await storedCount();
    const cases = [
      [EXE, 'programa.exe', 422, /no permitido/],
      [EXE, 'factura.pdf', 422, /no corresponde/], // ejecutable renombrado
      [ZIP, 'paquete.zip', 422, /no permitido/],
      [ZIP, 'informe.docx', 422, /no corresponde/], // ZIP que no es Office
      [Buffer.alloc(0), 'vacio.pdf', 422, null],
      [Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(1024 * 1024 + 10, 0x20)]), 'grande.pdf', 413, /máximo de 1 MB/],
    ];
    for (const [buffer, name, status, message] of cases) {
      const res = await upload('pm', buffer, name);
      assert.equal(res.status, status, `${name}: ${JSON.stringify(res.body)}`);
      if (message) assert.match(status === 413 ? res.body.error.message : res.body.error.details?.[0]?.message, message);
    }
    assert.equal((await upload('pm', PDF, 'sin-categoria.pdf', {})).status, 422, 'sin categoría');
    assert.equal((await upload('pm', PDF, 'x.pdf', { category: 'secreto' })).status, 422);
    assert.equal(await storedCount(), before, 'ningún rechazo deja filas');

    const docx = await upload('pm', DOCX, 'Manual.docx', { category: 'manual' });
    assert.equal(docx.status, 201);
    createdDocs.push(docx.body.data.id);
  });

  it('descarga con el nombre original; solo PDF e imágenes se pueden ver en el navegador', async () => {
    const doc = (await upload('pm', PDF, 'Acta "reunión" ñ.pdf', { category: 'minutes', title: 'Acta de inicio' })).body.data;
    createdDocs.push(doc.id);
    const res = await api('get', `/documents/${doc.id}/download`, 'dev').buffer(true).parse((r, cb) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, PDF);
    assert.equal(res.headers['content-type'], 'application/pdf');
    // Las comillas se quitan del nombre; las tildes van en filename* (UTF-8) y como _ en el nombre ASCII.
    assert.equal(doc.current.originalName, 'Acta reunión ñ.pdf');
    assert.match(res.headers['content-disposition'], /^attachment; filename="Acta reuni_n _.pdf"; filename\*=UTF-8''Acta%20reuni%C3%B3n%20%C3%B1\.pdf$/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['cache-control'], 'private, no-store');

    const inline = await api('get', `/documents/${doc.id}/download?inline=true`, 'dev');
    assert.match(inline.headers['content-disposition'], /^inline;/);
    assert.match(inline.headers['content-security-policy'], /sandbox/);

    const manual = (await api('get', '/documents?category=manual', 'dev')).body.data[0];
    const docx = await api('get', `/documents/${manual.id}/download?inline=true`, 'dev');
    assert.match(docx.headers['content-disposition'], /^attachment;/, 'Office siempre se descarga');

    // Sin sesión no hay descarga; otra empresa → 404.
    assert.equal((await request(app).get(`/api/v1/documents/${doc.id}/download`)).status, 401);
    const company = await Company.create({ name: 'Ajena', slug: `ajena-${randomUUID().slice(0, 8)}` });
    otherCompanies.push(company);
    const foreign = await Document.create({ companyId: company.id, title: 'Ajeno', category: 'other' });
    assert.equal((await api('get', `/documents/${foreign.id}`, 'super')).status, 404);
    assert.equal((await api('get', `/documents/${foreign.id}/download`, 'super')).status, 404);
    await foreign.destroy();
  });

  it('versiones: la nueva es la vigente y las anteriores se siguen descargando', async () => {
    const doc = (await upload('pm', PDF, 'Propuesta.pdf', { category: 'proposal' })).body.data;
    createdDocs.push(doc.id);
    const v2 = await upload('pm', PNG, 'Propuesta escaneada.png', { note: 'Firmada' }, `/documents/${doc.id}/versions`);
    assert.equal(v2.status, 201, JSON.stringify(v2.body));
    assert.equal(v2.body.data.current.version, 2);
    assert.equal(v2.body.data.current.note, 'Firmada');
    assert.deepEqual(v2.body.data.versions.map((v) => v.version), [2, 1]);

    const latest = await api('get', `/documents/${doc.id}/download`, 'pm');
    assert.equal(latest.headers['content-type'], 'image/png');
    const first = await api('get', `/documents/${doc.id}/download?version=1`, 'pm');
    assert.equal(first.headers['content-type'], 'application/pdf');
    assert.equal((await api('get', `/documents/${doc.id}/download?version=9`, 'pm')).status, 404);

    const listed = (await api('get', '/documents?search=escaneada', 'pm')).body.data.find((d) => d.id === doc.id);
    assert.ok(listed, 'busca también por nombre de archivo');
    assert.equal(listed.versionCount, 2);
    assert.equal(listed.current.version, 2);
    assert.equal(listed.versions, undefined, 'el listado no trae todas las versiones');
  });

  it('editar, archivar, restaurar y eliminar (solo archivados); permisos por acción', async () => {
    const doc = (await upload('pm', PDF, 'Cotización.pdf', { category: 'quote' })).body.data;
    createdDocs.push(doc.id);
    const edited = await api('patch', `/documents/${doc.id}`, 'pm').send({ title: 'Cotización app móvil', description: 'v1' });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.data.title, 'Cotización app móvil');

    assert.equal((await upload('dev', PDF, 'intento.pdf')).status, 403, 'el desarrollador solo lee');
    assert.equal((await api('post', `/documents/${doc.id}/archive`, 'pm')).status, 403, 'archivar exige documents.delete');
    assert.equal((await api('delete', `/documents/${doc.id}`, 'super')).status, 409, 'primero se archiva');

    assert.equal((await api('post', `/documents/${doc.id}/archive`, 'super')).status, 200);
    assert.equal((await api('patch', `/documents/${doc.id}`, 'pm').send({ title: 'Otro título' })).status, 409);
    assert.equal((await upload('pm', PDF, 'v2.pdf', {}, `/documents/${doc.id}/versions`)).status, 409);
    assert.ok(!(await api('get', '/documents', 'pm')).body.data.some((d) => d.id === doc.id), 'archivado no sale por defecto');
    assert.ok((await api('get', '/documents?status=archived', 'pm')).body.data.some((d) => d.id === doc.id));

    assert.equal((await api('post', `/documents/${doc.id}/restore`, 'super')).status, 200);
    await api('post', `/documents/${doc.id}/archive`, 'super');
    const keys = (await DocumentFile.findAll({ where: { documentId: doc.id } })).map((f) => f.storageKey);
    assert.equal((await api('delete', `/documents/${doc.id}`, 'super')).status, 204);
    assert.equal(await Document.count({ where: { id: doc.id } }), 0);
    assert.equal(await DocumentFile.count({ where: { documentId: doc.id } }), 0);
    for (const key of keys) assert.equal(await storage.exists(key), false, 'el archivo se borró del almacenamiento');

    const actions = (await AuditLog.findAll({ where: { entityType: 'document', entityId: doc.id }, order: [['seq', 'ASC']] })).map((a) => a.action);
    assert.deepEqual(actions, ['document.created', 'document.updated', 'document.archived', 'document.restored', 'document.archived', 'document.deleted']);
  });

  it('el nombre original se limpia: sin rutas ni caracteres de control', async () => {
    const res = await upload('pm', PDF, '../../etc/passwd.pdf', { category: 'other' });
    assert.equal(res.status, 201);
    createdDocs.push(res.body.data.id);
    assert.equal(res.body.data.current.originalName, 'passwd.pdf');
  });
});
