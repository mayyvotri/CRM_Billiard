import * as storeService from '../services/store.service.js';
import * as authService from '../services/auth.service.js';
import { sendSuccess } from '../utils/response.js';

// Nhiều quán: controller chỉ map request/response, nghiệp vụ nằm trong store.service.js / auth.service.js.

const ctx = (req) => ({ actor: req.user, requestId: req.id });
const authCtx = (req) => ({ requestId: req.id, ip: req.ip, userAgent: req.get('User-Agent') ?? null });

// GET /api/v1/stores/public
export async function listPublicStores(req, res) {
  return sendSuccess(res, await storeService.listPublicStores());
}

// GET /api/v1/stores
export async function listStores(req, res) {
  const { items, meta } = await storeService.listStores(req.validated.query);
  return sendSuccess(res, items, { meta });
}

// POST /api/v1/stores
export async function createStore(req, res) {
  const { store, tempPassword } = await storeService.createStore(req.validated.body, ctx(req));
  // tempPassword chỉ trả đúng 1 lần (null khi Admin tự đặt mật khẩu cho chủ quán)
  return sendSuccess(res, { store, tempPassword }, { status: 201 });
}

// GET /api/v1/stores/:id
export async function getStore(req, res) {
  return sendSuccess(res, await storeService.getStore(req.validated.params.id));
}

// PATCH /api/v1/stores/:id
export async function updateStore(req, res) {
  const { store, changed } = await storeService.updateStore(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, store, { meta: { changed } });
}

// PATCH /api/v1/stores/:id/status
export async function updateStoreStatus(req, res) {
  const { store, changed, revokedSessions } = await storeService.updateStoreStatus(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, store, { meta: { changed, revokedSessions } });
}

// GET /api/v1/me/stores
// POST /api/v1/stores/:id/owner (ADMIN): đổi chủ quán
export async function changeOwner(req, res) {
  const { store, tempPassword, previousOwners } = await storeService.changeOwner(req.validated.params.id, req.validated.body, {
    actor: req.user,
    requestId: req.id,
  });
  return sendSuccess(res, { store, tempPassword }, { meta: { previousOwners } });
}

export async function listMyStores(req, res) {
  return sendSuccess(res, await storeService.listMyStores(req.user));
}

// POST /api/v1/me/stores/:storeId/join
export async function joinStore(req, res) {
  return sendSuccess(res, await authService.joinStore(req.user, req.validated.params.storeId, authCtx(req)), { status: 201 });
}

// POST /api/v1/me/stores/:storeId/switch
export async function switchStore(req, res) {
  return sendSuccess(res, await authService.switchStore(req.user, req.validated.params.storeId, authCtx(req)));
}
