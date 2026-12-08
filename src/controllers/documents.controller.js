'use strict';

/** Documentos (Fase 21, tarea 21.1). */
const { pipeline } = require('node:stream/promises');
const service = require('../services/document.service');
const { actorFromRequest } = require('../services/audit.service');
const { documentActor } = require('../services/document-access.service');
const { sendSuccess, sendCreated, sendPaginated, sendNoContent } = require('../utils/response');

/** Actor: auditoría + alcance de proyectos + qué módulos vinculados puede ver. */
const actor = async (req) => ({ ...actorFromRequest(req), ...(await documentActor(req)) });

/** Solo PDF e imágenes se pueden ver en el navegador; el resto siempre se descarga. */
const INLINE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);

/** Content-Disposition con el nombre original (RFC 6266 / 5987), sin caracteres peligrosos. */
function disposition(type, name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

async function list(req, res) {
  const { rows, meta } = await service.list(req.auth.companyId, req.validated, await actor(req));
  return sendPaginated(res, rows, meta);
}

async function show(req, res) {
  return sendSuccess(res, await service.getById(req.auth.companyId, req.validated.id, await actor(req)));
}

async function create(req, res) {
  return sendCreated(res, await service.create(req.auth.companyId, req.validated, req.file, await actor(req)));
}

async function addVersion(req, res) {
  const { id, ...data } = req.validated;
  return sendCreated(res, await service.addVersion(req.auth.companyId, id, data, req.file, await actor(req)));
}

async function update(req, res) {
  const { id, ...data } = req.validated;
  return sendSuccess(res, await service.update(req.auth.companyId, id, data, await actor(req)));
}

async function archive(req, res) {
  return sendSuccess(res, await service.setArchived(req.auth.companyId, req.validated.id, true, await actor(req)));
}

async function restore(req, res) {
  return sendSuccess(res, await service.setArchived(req.auth.companyId, req.validated.id, false, await actor(req)));
}

async function remove(req, res) {
  await service.remove(req.auth.companyId, req.validated.id, await actor(req));
  return sendNoContent(res);
}

/** Envía el archivo por partes, sin cargarlo entero en memoria. */
async function download(req, res) {
  const { id, version, inline } = req.validated;
  const { file, stream } = await service.download(req.auth.companyId, id, version, await actor(req));
  const asInline = Boolean(inline) && INLINE_TYPES.has(file.mimeType);
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Length', String(file.sizeBytes));
  res.setHeader('Content-Disposition', disposition(asInline ? 'inline' : 'attachment', file.originalName));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Un PDF visto en el navegador no puede ejecutar scripts ni enviar formularios.
  if (asInline) res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  res.setHeader('ETag', `"${file.sha256}"`);
  await pipeline(stream, res);
}

async function counts(req, res) {
  return sendSuccess(res, await service.counts(req.auth.companyId, req.validated, await actor(req)));
}

module.exports = { counts, list, show, create, addVersion, update, archive, restore, remove, download };
