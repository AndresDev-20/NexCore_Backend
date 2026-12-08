'use strict';

/**
 * Documentos (Fase 21, tarea 21.1).
 *
 * Reglas:
 * - El archivo se revisa (extensión permitida y contenido real), se calcula su
 *   huella SHA-256 y se guarda en el almacenamiento privado ANTES de registrar
 *   la fila; si la base falla, el archivo se borra (no quedan huérfanos).
 * - Cada documento tiene versiones 1, 2, 3…; la vigente es la mayor. Subir una
 *   versión nueva conserva las anteriores.
 * - Un documento archivado no recibe versiones ni cambios; se restaura o, solo
 *   archivado, se elimina definitivamente (con sus archivos).
 * - Todo queda en auditoría (con la huella de cada archivo).
 * - Vínculos y visibilidad (21.2): ver document-access.service. Un documento
 *   vinculado a un movimiento financiero confirmado no se elimina (solo se
 *   archiva) y ese vínculo no se quita ni se cambia.
 */
const { createHash } = require('node:crypto');
const { Op, literal } = require('sequelize');
const AppError = require('../utils/AppError');
const { sequelize, Document, DocumentFile, User } = require('../api/models');
const { tenantWhere } = require('../utils/tenant');
const { getPagination, buildPaginationMeta } = require('../utils/pagination');
const { inspectUpload } = require('../utils/file-inspect');
const storage = require('./storage.service');
const audit = require('./audit.service');
const access = require('./document-access.service');

const FIELDS = ['title', 'category', 'description'];
const SNAPSHOT_FIELDS = [...FIELDS, 'archivedAt', ...access.LINK_FIELDS];
const userAttrs = ['id', 'fullName'];

const serializeFile = (f) => ({
  id: f.id,
  version: f.version,
  originalName: f.originalName,
  extension: f.extension,
  mimeType: f.mimeType,
  sizeBytes: f.sizeBytes,
  sha256: f.sha256,
  note: f.note,
  uploadedBy: f.uploadedBy ? { id: f.uploadedBy.id, fullName: f.uploadedBy.fullName } : null,
  createdAt: f.createdAt,
});

function serialize(doc, { versions = null } = {}) {
  const files = [...(doc.files ?? [])].sort((a, b) => b.version - a.version);
  return {
    id: doc.id,
    title: doc.title,
    category: doc.category,
    description: doc.description,
    createdBy: doc.createdBy ? { id: doc.createdBy.id, fullName: doc.createdBy.fullName } : null,
    isArchived: Boolean(doc.archivedAt),
    archivedAt: doc.archivedAt,
    ...access.serializeLinks(doc),
    current: files[0] ? serializeFile(files[0]) : null,
    versionCount: versions ?? files.length,
    ...(versions === null ? { versions: files.map(serializeFile) } : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

const snapshot = (doc) => Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f, doc[f] ?? null]));
const fileAudit = (f) => ({ version: f.version, originalName: f.originalName, sizeBytes: f.sizeBytes, sha256: f.sha256 });

/** Revisa el archivo, lo guarda en el almacenamiento y devuelve los datos de la versión. */
async function storeUpload(companyId, file) {
  const info = inspectUpload(file);
  const sha256 = createHash('sha256').update(file.buffer).digest('hex');
  const storageKey = storage.newKey(companyId);
  await storage.save(storageKey, file.buffer);
  return { ...info, sha256, storageKey };
}

/** Ejecuta `work` con el archivo ya guardado; si falla, lo borra del almacenamiento. */
async function withStoredFile(stored, work) {
  try {
    return await work();
  } catch (error) {
    await storage.remove(stored.storageKey).catch(() => {});
    throw error;
  }
}

async function loadFull(companyId, id, transaction) {
  return Document.findOne({
    where: tenantWhere(companyId, { id }),
    include: [
      { model: User, as: 'createdBy', attributes: userAttrs, paranoid: false },
      { model: DocumentFile, as: 'files', include: [{ model: User, as: 'uploadedBy', attributes: userAttrs, paranoid: false }] },
      ...access.linkIncludes(),
    ],
    transaction,
  });
}

/* ---------------------------------------------------------------------- */

/**
 * Listado (más reciente primero) con la versión vigente de cada documento.
 * Filtros: category, search (título o nombre de archivo), status
 * ('active' por defecto, 'archived' o 'all'), un vínculo (clientId,
 * projectId, contractId, receivableId, payableId, paymentId, taskId) o
 * unlinked=true (generales). Solo los visibles para el actor.
 */
async function list(companyId, filters, actor) {
  const { page, limit, offset } = getPagination(filters);
  const where = tenantWhere(companyId, { [Op.and]: await access.visibilityConditions(companyId, actor) });
  for (const f of access.LINK_FIELDS) if (filters[f]) where[f] = filters[f];
  if (filters.unlinked) for (const f of access.LINK_FIELDS) where[f] = null;
  const status = filters.status ?? 'active';
  if (status === 'active') where.archivedAt = null;
  if (status === 'archived') where.archivedAt = { [Op.ne]: null };
  if (filters.category) where.category = filters.category;
  if (filters.search) {
    const term = `%${filters.search}%`;
    where[Op.or] = [
      { title: { [Op.like]: term } },
      { id: { [Op.in]: literal(`(SELECT df.document_id FROM document_files df WHERE df.company_id = ${sequelize.escape(companyId)} AND df.original_name LIKE ${sequelize.escape(term)})`) } },
    ];
  }

  const { rows, count } = await Document.findAndCountAll({
    where,
    include: [{ model: User, as: 'createdBy', attributes: userAttrs, paranoid: false }, ...access.linkIncludes()],
    order: [['createdAt', 'DESC'], ['id', 'ASC']],
    limit,
    offset,
    distinct: true,
  });

  // Versión vigente y cantidad de versiones, en una sola consulta para la página.
  const ids = rows.map((d) => d.id);
  const files = ids.length
    ? await DocumentFile.findAll({
        where: { companyId, documentId: ids },
        include: [{ model: User, as: 'uploadedBy', attributes: userAttrs, paranoid: false }],
        order: [['version', 'DESC']],
      })
    : [];
  const byDoc = new Map();
  for (const f of files) byDoc.set(f.documentId, [...(byDoc.get(f.documentId) ?? []), f]);

  return {
    rows: rows.map((d) => {
      const list = byDoc.get(d.id) ?? [];
      d.files = list.slice(0, 1);
      return serialize(d, { versions: list.length });
    }),
    meta: buildPaginationMeta({ total: count, page, limit }),
  };
}

async function getById(companyId, id, actor) {
  const doc = await access.findVisibleDocument(companyId, id, actor);
  return serialize(await loadFull(companyId, doc.id));
}

/** Sube un documento nuevo (versión 1). Sin título, se usa el nombre del archivo. */
async function create(companyId, data, file, actor) {
  const stored = await storeUpload(companyId, file);
  return withStoredFile(stored, () =>
    sequelize.transaction(async (transaction) => {
      const title = data.title || stored.originalName.replace(/\.[^.]+$/, '').slice(0, 200) || 'Documento';
      const links = await access.resolveLinks(companyId, data, actor, transaction);
      const doc = await Document.create(
        { companyId, title, category: data.category, description: data.description ?? null, ...links, createdByUserId: actor.userId ?? null },
        { transaction }
      );
      const version = await DocumentFile.create(
        { companyId, documentId: doc.id, version: 1, ...stored, note: data.note ?? null, uploadedByUserId: actor.userId ?? null },
        { transaction }
      );
      await audit.record(
        { ...actor, action: 'document.created', entityType: 'document', entityId: doc.id, newValues: { ...snapshot(doc), file: fileAudit(version) } },
        transaction
      );
      return serialize(await loadFull(companyId, doc.id, transaction));
    })
  );
}

/** Sube una versión nueva; las anteriores se conservan. */
async function addVersion(companyId, id, data, file, actor) {
  // Se valida antes de tocar el disco: un documento inexistente o archivado no recibe archivos.
  const current = await access.findVisibleDocument(companyId, id, actor);
  if (current.archivedAt) throw AppError.conflict('El documento está archivado: restáuralo para subir una versión');

  const stored = await storeUpload(companyId, file);
  return withStoredFile(stored, () =>
    sequelize.transaction(async (transaction) => {
      const doc = await access.findVisibleDocument(companyId, id, actor, { transaction, lock: true });
      if (doc.archivedAt) throw AppError.conflict('El documento está archivado: restáuralo para subir una versión');
      const last = (await DocumentFile.max('version', { where: { documentId: doc.id }, transaction })) ?? 0;
      const version = await DocumentFile.create(
        { companyId, documentId: doc.id, version: last + 1, ...stored, note: data.note ?? null, uploadedByUserId: actor.userId ?? null },
        { transaction }
      );
      doc.changed('updatedAt', true);
      await doc.save({ transaction });
      await audit.record({ ...actor, action: 'document.version_added', entityType: 'document', entityId: doc.id, newValues: { file: fileAudit(version) } }, transaction);
      return serialize(await loadFull(companyId, doc.id, transaction));
    })
  );
}

/**
 * Edita título, categoría, descripción y vínculos (no de un archivado). El
 * vínculo con un movimiento financiero confirmado no se quita ni se cambia.
 */
async function update(companyId, id, data, actor) {
  return sequelize.transaction(async (transaction) => {
    const doc = await access.findVisibleDocument(companyId, id, actor, { transaction, lock: true });
    if (doc.archivedAt) throw AppError.conflict('El documento está archivado: restáuralo para editarlo');
    const changes = Object.fromEntries(FIELDS.filter((f) => data[f] !== undefined).map((f) => [f, data[f]]));
    if (access.LINK_FIELDS.some((f) => data[f] !== undefined)) {
      const locked = await access.confirmedFinancialLink(doc, transaction);
      if (locked && data[locked] !== undefined && data[locked] !== doc[locked]) {
        throw AppError.conflict('El documento respalda un movimiento financiero confirmado: ese vínculo no se puede quitar ni cambiar');
      }
      const links = await access.resolveLinks(companyId, data, actor, transaction, snapshot(doc));
      for (const f of access.LINK_FIELDS) if (links[f] !== (doc[f] ?? null)) changes[f] = links[f];
    }
    const diff = audit.diffValues(snapshot(doc), { ...snapshot(doc), ...changes }, Object.keys(changes));
    if (diff) {
      await doc.update(changes, { transaction });
      await audit.record({ ...actor, action: 'document.updated', entityType: 'document', entityId: doc.id, ...diff }, transaction);
    }
    return serialize(await loadFull(companyId, doc.id, transaction));
  });
}

/** Archiva (true) o restaura (false). Requiere documents.delete (en la ruta). */
async function setArchived(companyId, id, archived, actor) {
  return sequelize.transaction(async (transaction) => {
    const doc = await access.findVisibleDocument(companyId, id, actor, { transaction, lock: true });
    if (Boolean(doc.archivedAt) === archived) throw AppError.conflict(archived ? 'El documento ya está archivado' : 'El documento no está archivado');
    const changes = archived ? { archivedAt: new Date(), archivedByUserId: actor.userId ?? null } : { archivedAt: null, archivedByUserId: null };
    await doc.update(changes, { transaction });
    await audit.record({ ...actor, action: archived ? 'document.archived' : 'document.restored', entityType: 'document', entityId: doc.id }, transaction);
    return serialize(await loadFull(companyId, doc.id, transaction));
  });
}

/**
 * Elimina definitivamente un documento ARCHIVADO con todas sus versiones. Los
 * archivos se borran del almacenamiento después de confirmar en la base. El
 * que respalda un movimiento financiero confirmado nunca se elimina.
 */
async function remove(companyId, id, actor) {
  const keys = await sequelize.transaction(async (transaction) => {
    const doc = await access.findVisibleDocument(companyId, id, actor, { transaction, lock: true });
    if (!doc.archivedAt) throw AppError.conflict('Archiva el documento antes de eliminarlo definitivamente');
    if (await access.confirmedFinancialLink(doc, transaction)) {
      throw AppError.conflict('El documento respalda un movimiento financiero confirmado: se conserva archivado, no se elimina');
    }
    const files = await DocumentFile.findAll({ where: { documentId: doc.id }, transaction });
    await audit.record(
      { ...actor, action: 'document.deleted', entityType: 'document', entityId: doc.id, oldValues: { ...snapshot(doc), files: files.map(fileAudit) } },
      transaction
    );
    await doc.destroy({ transaction }); // CASCADE a document_files
    return files.map((f) => f.storageKey);
  });
  await Promise.all(keys.map((key) => storage.remove(key).catch(() => {})));
}

/**
 * Archivo para descargar: la versión pedida o la vigente.
 * Devuelve { file, stream }; si falta en el almacenamiento, 404.
 */
async function download(companyId, id, versionNumber, actor) {
  const doc = await access.findVisibleDocument(companyId, id, actor);
  const file = await DocumentFile.findOne({
    where: { companyId, documentId: doc.id, ...(versionNumber ? { version: versionNumber } : {}) },
    order: [['version', 'DESC']],
  });
  if (!file) throw AppError.notFound(versionNumber ? `El documento no tiene la versión ${versionNumber}` : 'El documento no tiene archivos');
  if (!(await storage.exists(file.storageKey))) {
    console.error(`[documents] Falta el archivo ${file.storageKey} del documento ${doc.id} (versión ${file.version})`);
    throw AppError.notFound('El archivo no está disponible en el almacenamiento');
  }
  return { file, stream: storage.readStream(file.storageKey) };
}

/**
 * Conteo de documentos visibles para el actor, opcionalmente de un vínculo
 * (clientId, projectId, …): { total (activos), archived, byCategory } (21.5).
 */
async function counts(companyId, filters, actor) {
  const where = tenantWhere(companyId, { [Op.and]: await access.visibilityConditions(companyId, actor) });
  for (const f of access.LINK_FIELDS) if (filters[f]) where[f] = filters[f];
  const rows = await Document.findAll({
    where,
    attributes: ['category', [sequelize.literal('archived_at IS NOT NULL'), 'archived'], [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
    group: ['category', sequelize.literal('archived_at IS NOT NULL')],
    raw: true,
  });
  const byCategory = {};
  let total = 0;
  let archived = 0;
  for (const r of rows) {
    const n = Number(r.count);
    if (Number(r.archived)) archived += n;
    else {
      total += n;
      byCategory[r.category] = (byCategory[r.category] ?? 0) + n;
    }
  }
  return { total, archived, byCategory };
}

module.exports = { list, getById, create, addVersion, update, setArchived, remove, download, counts };
