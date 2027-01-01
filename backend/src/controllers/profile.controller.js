import * as profileService from '../services/profile.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/me/profile
export async function getProfile(req, res) {
  return sendSuccess(res, await profileService.getProfile(req.user));
}

// PATCH /api/v1/me/profile: họ tên / địa chỉ
export async function updateProfile(req, res) {
  const { profile, changedFields } = await profileService.updateProfile(req.user, req.validated.body, { requestId: req.id });
  return sendSuccess(res, profile, { meta: { changedFields } });
}

// POST /api/v1/me/profile/phone/request: gửi mã đổi SĐT về email
export async function requestPhoneChange(req, res) {
  return sendSuccess(res, await profileService.requestPhoneChange(req.user, req.validated.body));
}

// POST /api/v1/me/profile/phone/verify: nhập mã → đổi SĐT
export async function setInitialPhone(req, res) {
  return sendSuccess(res, await profileService.setInitialPhone(req.user, req.validated.body, { requestId: req.id }));
}

export async function verifyPhoneChange(req, res) {
  return sendSuccess(res, await profileService.verifyPhoneChange(req.user, req.validated.body, { requestId: req.id }));
}

// PUT /api/v1/me/profile/avatar · DELETE /api/v1/me/profile/avatar
export async function setAvatar(req, res) {
  return sendSuccess(res, await profileService.setAvatar(req.user, req.validated?.body?.dataUrl ?? null, { requestId: req.id }));
}

// GET /api/v1/me/store/avatars?ids=: ảnh đại diện của nhân viên / khách trong quán
export async function listAvatars(req, res) {
  return sendSuccess(res, await profileService.listAvatars(req.user, req.validated.query.ids));
}

// PUT /api/v1/me/store/logo · DELETE /api/v1/me/store/logo (chủ quán)
export async function setStoreLogo(req, res) {
  return sendSuccess(res, await profileService.setStoreLogo(req.user, req.validated?.body?.dataUrl ?? null, { requestId: req.id }));
}

// PATCH /api/v1/me/store: chủ quán sửa tên / địa chỉ / SĐT quán
export async function updateMyStore(req, res) {
  const { profile, changed } = await profileService.updateMyStore(req.user, req.validated.body, { requestId: req.id });
  return sendSuccess(res, profile, { meta: { changed } });
}
