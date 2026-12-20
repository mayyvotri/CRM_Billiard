import * as userService from '../services/user.service.js';
import { sendSuccess } from '../utils/response.js';

// M32 – UC-08 / UC-09. Controller chỉ map request/response, nghiệp vụ nằm trong user.service.js.

const ctx = (req) => ({ actor: req.user, requestId: req.id });

// GET /api/v1/users/permission-catalog
export async function getPermissionCatalog(req, res) {
  return sendSuccess(res, userService.getPermissionCatalog());
}

// GET /api/v1/users
export async function listUsers(req, res) {
  const { items, meta } = await userService.listUsers(req.validated.query, req.user);
  return sendSuccess(res, items, { meta });
}

// GET /api/v1/users/export
export async function exportUsers(req, res) {
  const file = await userService.exportUsers(req.validated.query, ctx(req));
  res.set('Content-Type', file.contentType);
  res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
  return res.send(file.buffer);
}

// GET /api/v1/users/security-policy
export async function getSecurityPolicy(req, res) {
  return sendSuccess(res, await userService.getSecurityPolicy());
}

// POST /api/v1/users/:id/sessions/:sessionId/revoke · POST /api/v1/users/:id/sessions/revoke-all
export async function revokeSessions(req, res) {
  const { id, sessionId } = req.validated.params;
  return sendSuccess(res, await userService.revokeSessions(id, sessionId ?? null, ctx(req)));
}

// PATCH /api/v1/users/security-policy
export async function updateSecurityPolicy(req, res) {
  const { policy, changed } = await userService.updateSecurityPolicy(req.validated.body, ctx(req));
  return sendSuccess(res, policy, { meta: { changed } });
}

// POST /api/v1/users
export async function createUser(req, res) {
  const { user, tempPassword, credentialsSent } = await userService.createUser(req.validated.body, ctx(req));
  // tempPassword chỉ trả đúng 1 lần ở đây; không lưu dạng rõ ở đâu khác
  return sendSuccess(res, { user, tempPassword }, { status: 201, meta: { credentialsSent } });
}

// GET /api/v1/users/:id
export async function getUser(req, res) {
  return sendSuccess(res, await userService.getUser(req.validated.params.id, req.user));
}

// PATCH /api/v1/users/:id
export async function updateUser(req, res) {
  const { user, changed } = await userService.updateUser(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, user, { meta: { changed } });
}

// PATCH /api/v1/users/:id/permissions
export async function updatePermissions(req, res) {
  const { user, changed } = await userService.updatePermissions(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, user, { meta: { changed } });
}

// PATCH /api/v1/users/:id/status
export async function updateStatus(req, res) {
  const { user, changed, revokedSessions } = await userService.updateStatus(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, user, { meta: { changed, revokedSessions } });
}

// POST /api/v1/users/:id/reset-password
export async function resetPassword(req, res) {
  const { user, tempPassword, credentialsSent, revokedSessions } = await userService.resetTempPassword(
    req.validated.params.id,
    req.validated.body,
    ctx(req),
  );
  return sendSuccess(res, { user, tempPassword }, { meta: { credentialsSent, revokedSessions } });
}

// GET /api/v1/users/:id/sessions
export async function listSessions(req, res) {
  return sendSuccess(res, await userService.listSessions(req.validated.params.id, req.user));
}
