import { Router } from 'express';
import { validate } from '../middlewares/validate.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import {
  registerSchema,
  verifyEmailSchema,
  resendCodeSchema,
  loginSchema,
  refreshSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  verifyResetCodeSchema,
  googleSchema,
  changeTempPasswordSchema,
  loginTwoFactorSchema,
} from '../validators/auth.validator.js';
import * as authController from '../controllers/auth.controller.js';

// API công khai: không dùng authenticate/authorize.
// TODO: thêm rate limit theo IP cho các route này (mục 16) trước khi lên production.
const router = Router();

router.post('/register', validate({ body: registerSchema }), asyncHandler(authController.register));
router.post('/verify-email', validate({ body: verifyEmailSchema }), asyncHandler(authController.verifyEmail));
router.post('/resend-code', validate({ body: resendCodeSchema }), asyncHandler(authController.resendCode));
router.post('/login', validate({ body: loginSchema }), asyncHandler(authController.login));
router.post('/refresh', validate({ body: refreshSchema }), asyncHandler(authController.refresh));
router.post('/forgot-password', validate({ body: forgotPasswordSchema }), asyncHandler(authController.forgotPassword));
router.post('/verify-reset-code', validate({ body: verifyResetCodeSchema }), asyncHandler(authController.verifyResetCode));
router.post('/reset-password', validate({ body: resetPasswordSchema }), asyncHandler(authController.resetPassword));
router.post('/google', validate({ body: googleSchema }), asyncHandler(authController.google));
// M32: đổi mật khẩu tạm lần đầu (nhân viên) và bước 2FA (Boss)
router.post('/change-temp-password', validate({ body: changeTempPasswordSchema }), asyncHandler(authController.changeTempPassword));
router.post('/login/2fa', validate({ body: loginTwoFactorSchema }), asyncHandler(authController.loginTwoFactor));

export default router;
