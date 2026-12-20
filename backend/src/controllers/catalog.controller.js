import * as catalogService from '../services/catalog.service.js';
import { sendSuccess } from '../utils/response.js';

// Màn M18 Danh mục dịch vụ & bàn chơi (UC-B01)
const ctx = (req) => ({ actor: req.user, requestId: req.id });

export async function listItems(req, res) {
  const { items, meta } = await catalogService.listItems(req.validated.query);
  return sendSuccess(res, items, { meta });
}
export async function createItem(req, res) {
  return sendSuccess(res, await catalogService.createItem(req.validated.body, ctx(req)), { status: 201 });
}
export async function updateItem(req, res) {
  return sendSuccess(res, await catalogService.updateItem(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function setItemStatus(req, res) {
  return sendSuccess(res, await catalogService.setItemStatus(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function deleteItem(req, res) {
  return sendSuccess(res, await catalogService.deleteItem(req.validated.params.id, ctx(req)));
}
export async function uploadImage(req, res) {
  return sendSuccess(res, await catalogService.uploadCatalogImage(req.validated.body, ctx(req)), { status: 201 });
}
export async function listTables(req, res) {
  const { items, summary } = await catalogService.listTables(req.validated.query);
  return sendSuccess(res, items, { meta: { summary } });
}
export async function createTable(req, res) {
  return sendSuccess(res, await catalogService.createTable(req.validated.body, ctx(req)), { status: 201 });
}
export async function updateTable(req, res) {
  return sendSuccess(res, await catalogService.updateTable(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function setTableStatus(req, res) {
  return sendSuccess(res, await catalogService.setTableStatus(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function deleteTable(req, res) {
  return sendSuccess(res, await catalogService.deleteTable(req.validated.params.id, ctx(req)));
}
