import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/attendance.controller.js';
import { dayBoardQuerySchema, myMonthQuerySchema, scanSchema } from '../validators/attendance.validator.js';

// Nhóm /attendance: chấm công.
// - Máy của quán hiện mã QR (attendance.kiosk: Boss, Quản lý sảnh, hoặc tài khoản quầy được Boss cấp).
// - Nhân viên chấm và xem công của chính mình (service kiểm tra role STAFF). Boss xem bảng công (shift.manage).
const router = Router();

router.get('/qr', authenticate, authorize('attendance.kiosk'), asyncHandler(c.qr));
router.post('/scan', authenticate, validate({ body: scanSchema }), asyncHandler(c.scan));
router.get('/me/today', authenticate, asyncHandler(c.myToday));
router.get('/me', authenticate, validate({ query: myMonthQuerySchema }), asyncHandler(c.myMonth));
router.get('/', authenticate, authorize('shift.manage'), validate({ query: dayBoardQuerySchema }), asyncHandler(c.dayBoard));

export default router;
