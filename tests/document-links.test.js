'use strict';

process.env.NODE_ENV = 'test';
process.env.CORS_ORIGIN = 'http://localhost:5173';

const { describe, it, after, before } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');

const app = require('../src/app');
const storage = require('../src/services/storage.service');
const {
  sequelize, Company, Category, Client, Contract, Document, DocumentFile, Employee, Project, ProjectMember, Receivable, Task, AuditLog,
} = require('../src/api/models');
const { createTestUser, removeTestUsers } = require('./helpers/users');

const trackedUsers = [];
const tokens = {};
const users = {};
const created = { receivables: [], employees: [] };
let nexoon;
let client;
let otherClient;
let project;
let hidden;
let task;
let contract;
let receivable;

async function loginAs(roleSlug, key) {
  const entry = await createTestUser({ role: roleSlug });
  trackedUsers.push(entry);
  users[key] = entry.user;
  const res = await request(app).post('/api/v1/auth/login').send({ identifier: entry.user.username, password: entry.password });
  tokens[key] = res.body.data.accessToken;
}

const PDF = Buffer.from('%PDF-1.4\n%%EOF\n');
const suffix = () => randomUUID().slice(0, 6);

async function newReceivable(extra = {}) {
  const category = await Category.findOne({ where: { companyId: nexoon.id, type: 'income' } });
  const r = await Receivable.create({
    companyId: nexoon.id, clientId: client.id, projectId: project.id, categoryId: category.id, concept: 'Anticipo',
    issueDate: '2026-11-01', dueDate: '2026-11-30', currencyCode: 'COP', subtotal: '1000.00', total: '1000.00', ...extra,
  });
  created.receivables.push(r.id);
  return r;
}

before(async () => {
  nexoon = await Company.findOne({ where: { slug: 'nexoon' } });
  await loginAs('superadmin', 'super');
  await loginAs('project_manager', 'pm'); // clientes, contratos, tareas, todos los proyectos; sin finanzas
  await loginAs('developer', 'dev'); // solo su proyecto; sin clientes, contratos ni finanzas
  await loginAs('finance', 'fin'); // finanzas, clientes y contratos; sin tareas
  await loginAs('sales', 'sales'); // clientes, contratos, todos los proyectos; sin tareas ni finanzas
  const dev = await Employee.create({ companyId: nexoon.id, userId: users.dev.id, fullName: 'Dev Docs', position: 'Dev', employmentType: 'employee', hireDate: '2026-01-01' });
  created.employees.push(dev.id);
  client = await Client.create({ companyId: nexoon.id, name: `Cliente docs ${suffix()}`, type: 'company', status: 'client' });
  otherClient = await Client.create({ companyId: nexoon.id, name: `Otro cliente ${suffix()}`, type: 'company', status: 'client' });
  project = await Project.create({ companyId: nexoon.id, code: `D-${suffix()}`, name: 'Proyecto docs', category: 'other', currencyCode: 'COP', clientId: client.id });
  hidden = await Project.create({ companyId: nexoon.id, code: `D-${suffix()}`, name: 'Proyecto ajeno', category: 'other', currencyCode: 'COP' });
  await ProjectMember.create({ companyId: nexoon.id, projectId: project.id, employeeId: dev.id, joinedAt: '2026-01-01' });
  task = await Task.create({ companyId: nexoon.id, projectId: project.id, title: 'Tarea con adjuntos' });
  contract = await Contract.create({ companyId: nexoon.id, code: `CTR-D${suffix()}`, clientId: client.id, projectId: project.id, title: 'Contrato docs', type: 'maintenance' });
  receivable = await newReceivable();
});

after(async () => {
  const docs = await Document.findAll({ where: { companyId: nexoon.id, [require('sequelize').Op.or]: [{ clientId: [client.id, otherClient.id] }, { projectId: [project.id, hidden.id] }, { title: { [require('sequelize').Op.like]: 'Links %' } }] } });
  const files = await DocumentFile.findAll({ where: { documentId: docs.map((d) => d.id) } });
  await Promise.all(files.map((f) => storage.remove(f.storageKey)));
  await Document.destroy({ where: { id: docs.map((d) => d.id) } });
  await Receivable.destroy({ where: { id: created.receivables } });
  await Contract.destroy({ where: { id: contract.id } });
  await Task.destroy({ where: { projectId: [project.id, hidden.id] } });
  await ProjectMember.destroy({ where: { projectId: [project.id, hidden.id] } });
  await Project.destroy({ where: { id: [project.id, hidden.id] } });
  await Client.destroy({ where: { id: [client.id, otherClient.id] } });
  await Employee.destroy({ where: { id: created.employees } });
  await AuditLog.destroy({ where: { companyId: nexoon.id, entityType: ['document', 'task', 'receivable'] } });
  await removeTestUsers(trackedUsers);
  await sequelize.close();
});

const api = (method, path, who) => request(app)[method](`/api/v1${path}`).set('Authorization', `Bearer ${tokens[who]}`);
async function upload(who, fields) {
  let req = api('post', '/documents', who).attach('file', PDF, 'soporte.pdf');
  for (const [k, v] of Object.entries({ category: 'other', ...fields })) req = req.field(k, v);
  return req;
}
const visibleIds = async (who, query = '') => (await api('get', `/documents?limit=100${query}`, who)).body.data.map((d) => d.id);

describe('Documentos: vínculos y visibilidad', () => {
  it('completa los vínculos implícitos y rechaza los que no coinciden', async () => {
    const viaContract = await upload('super', { title: 'Links contrato', contractId: contract.id });
    assert.equal(viaContract.status, 201, JSON.stringify(viaContract.body));
    const d = viaContract.body.data;
    assert.equal(d.contract.code, contract.code);
    assert.equal(d.client.id, client.id, 'el contrato aporta su cliente');
    assert.equal(d.project.id, project.id, 'y su proyecto');

    const viaTask = (await upload('pm', { title: 'Links tarea', taskId: task.id })).body.data;
    assert.equal(viaTask.task.id, task.id);
    assert.equal(viaTask.project.id, project.id, 'la tarea aporta su proyecto');

    const conflict = await upload('super', { title: 'Links conflicto', taskId: task.id, projectId: hidden.id });
    assert.equal(conflict.status, 422);
    assert.equal(conflict.body.error.details[0].field, 'projectId');
    assert.equal((await upload('super', { title: 'Links conflicto 2', contractId: contract.id, clientId: otherClient.id })).status, 422);
    assert.equal((await upload('super', { title: 'Links inexistente', projectId: randomUUID() })).status, 422);
  });

  it('cada uno ve solo los documentos cuyos vínculos puede ver', async () => {
    const general = (await upload('super', { title: 'Links general' })).body.data.id;
    const inProject = (await upload('super', { title: 'Links proyecto', projectId: project.id })).body.data.id;
    const inHidden = (await upload('super', { title: 'Links ajeno', projectId: hidden.id })).body.data.id;
    const inClient = (await upload('super', { title: 'Links cliente', clientId: otherClient.id })).body.data.id;
    const inFinance = (await upload('super', { title: 'Links cobro', receivableId: receivable.id })).body.data.id;
    const inTask = (await upload('super', { title: 'Links adjunto', taskId: task.id })).body.data.id;

    const dev = await visibleIds('dev');
    assert.ok(dev.includes(general) && dev.includes(inProject), 'general y de su proyecto');
    for (const id of [inHidden, inClient, inFinance]) assert.ok(!dev.includes(id));
    assert.ok(dev.includes(inTask), 'adjunto de una tarea de su proyecto');
    assert.equal((await api('get', `/documents/${inHidden}`, 'dev')).status, 404);
    assert.equal((await api('get', `/documents/${inHidden}/download`, 'dev')).status, 404);

    const pm = await visibleIds('pm');
    assert.ok(pm.includes(inHidden) && pm.includes(inClient) && pm.includes(inTask));
    assert.ok(!pm.includes(inFinance), 'sin finance.read no ve soportes financieros');
    assert.equal((await api('get', `/documents/${inFinance}/download`, 'pm')).status, 404);

    const fin = await visibleIds('fin');
    assert.ok(fin.includes(inFinance) && fin.includes(inClient));
    assert.ok(!fin.includes(inTask), 'sin tasks.read no ve adjuntos de tareas');

    const sales = await visibleIds('sales');
    assert.ok(!sales.includes(inTask) && !sales.includes(inFinance) && sales.includes(inClient));

    assert.deepEqual((await visibleIds('pm', `&taskId=${task.id}`)).sort(), (await Document.findAll({ where: { taskId: task.id } })).map((d) => d.id).sort());
    const unlinked = await visibleIds('super', '&unlinked=true');
    assert.ok(unlinked.includes(general) && !unlinked.includes(inProject));
  });

  it('solo se vincula a lo que se puede ver', async () => {
    assert.equal((await upload('sales', { title: 'Links sin tareas', taskId: task.id })).status, 422, 'Comercial no ve tareas');
    assert.equal((await upload('pm', { title: 'Links sin finanzas', receivableId: receivable.id })).status, 422, 'PM no ve finanzas');
    const doc = (await upload('pm', { title: 'Links editar' })).body.data;
    assert.equal((await api('patch', `/documents/${doc.id}`, 'pm').send({ receivableId: receivable.id })).status, 422);
    const linked = await api('patch', `/documents/${doc.id}`, 'pm').send({ contractId: contract.id });
    assert.equal(linked.status, 200);
    assert.equal(linked.body.data.client.id, client.id);
    const unlinked = await api('patch', `/documents/${doc.id}`, 'pm').send({ contractId: null });
    assert.equal(unlinked.body.data.contract, null);
    assert.equal(unlinked.body.data.client.id, client.id, 'quitar el contrato no quita el cliente');
  });

  it('soportes financieros: el borrador no se elimina con documentos; confirmado, el documento no se borra ni se desvincula', async () => {
    const draft = await newReceivable({ concept: 'Borrador con soporte' });
    const doc = (await upload('fin', { title: 'Links soporte', receivableId: draft.id, category: 'invoice' })).body.data;
    const blocked = await api('delete', `/receivables/${draft.id}`, 'super');
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /documento vinculado/);
    assert.equal((await api('patch', `/documents/${doc.id}`, 'fin').send({ receivableId: null })).status, 200, 'en borrador sí se desvincula');
    assert.equal((await api('delete', `/receivables/${draft.id}`, 'super')).status, 204);

    const support = (await upload('fin', { title: 'Links confirmado', receivableId: receivable.id, category: 'invoice' })).body.data;
    await receivable.update({ status: 'issued', code: `CXC-D${suffix()}`, exchangeRate: '1.000000', totalBase: '1000.00' });
    assert.equal((await api('patch', `/documents/${support.id}`, 'fin').send({ receivableId: null })).status, 409);
    assert.equal((await api('patch', `/documents/${support.id}`, 'fin').send({ title: 'Factura firmada' })).status, 200, 'los datos sí se editan');
    assert.equal((await api('post', `/documents/${support.id}/archive`, 'super')).status, 200);
    const refused = await api('delete', `/documents/${support.id}`, 'super');
    assert.equal(refused.status, 409);
    assert.match(refused.body.error.message, /se conserva archivado/);
  });

  it('al eliminar una tarea, su adjunto conserva el proyecto', async () => {
    const temp = await Task.create({ companyId: nexoon.id, projectId: project.id, title: 'Temporal con adjunto' });
    const doc = (await upload('pm', { title: 'Links temporal', taskId: temp.id })).body.data;
    assert.equal((await api('delete', `/tasks/${temp.id}`, 'pm')).status, 204);
    const after = (await api('get', `/documents/${doc.id}`, 'pm')).body.data;
    assert.equal(after.task, null);
    assert.equal(after.project.id, project.id);
  });
});
