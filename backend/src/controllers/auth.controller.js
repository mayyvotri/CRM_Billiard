import * as authService from '../services/auth.service.js';
import { sendSuccess } from '../utils/response.js';

// Thông tin thiết bị lưu kèm session (để sau này hiển thị "các thiết bị đang đăng nhập")
const clientContext = (req) => ({ ip: req.ip, userAgent: req.get('User-Agent') ?? null, requestId: req.id });

// POST /api/v1/auth/register
export async function register(req, res) {
  const data = await authService.register(req.validated.body);
  return sendSuccess(res, data, { status: 201 });
}

// POST /api/v1/auth/verify-email
export async function verifyEmail(req, res) {
  const data = await authService.verifyEmail(req.validated.body, clientContext(req));
  return sendSuccess(res, data);
}

// POST /api/v1/auth/resend-code
export async function resendCode(req, res) {
  const data = await authService.resendCode(req.validated.body);
  return sendSuccess(res, data);
}

// POST /api/v1/me/password: đổi mật khẩu khi đang đăng nhập → token mới (phiên cũ bị thu hồi)
export async function changePassword(req, res) {
  return sendSuccess(res, await authService.changePassword(req.user, req.validated.body, clientContext(req)));
}

// POST /api/v1/auth/login
export async function login(req, res) {
  const data = await authService.login(req.validated.body, clientContext(req));
  return sendSuccess(res, data);
}

// POST /api/v1/auth/refresh
export async function refresh(req, res) {
  const data = await authService.refresh(req.validated.body, clientContext(req));
  return sendSuccess(res, data);
}

// POST /api/v1/auth/forgot-password
export async function forgotPassword(req, res) {
  const data = await authService.forgotPassword(req.validated.body);
  return sendSuccess(res, data);
}

// POST /api/v1/auth/verify-reset-code
export async function verifyResetCode(req, res) {
  const data = await authService.verifyResetCode(req.validated.body);
  return sendSuccess(res, data);
}

// POST /api/v1/auth/reset-password
export async function resetPassword(req, res) {
  const data = await authService.resetPassword(req.validated.body, clientContext(req));
  return sendSuccess(res, data);
}

// POST /api/v1/auth/google
export async function google(req, res) {
  const { tokens, isNewUser } = await authService.googleLogin(req.validated.body, clientContext(req));
  return sendSuccess(res, tokens, { meta: { isNewUser } });
}

// POST /api/v1/auth/change-temp-password (M32)
export async function changeTempPassword(req, res) {
  const data = await authService.changeTempPassword(req.validated.body, clientContext(req));
  return sendSuccess(res, data);
}

// POST /api/v1/auth/login/2fa (M32)
export async function loginTwoFactor(req, res) {
  const data = await authService.verifyLoginTwoFactor(req.validated.body, clientContext(req));
  return sendSuccess(res, data);
}
