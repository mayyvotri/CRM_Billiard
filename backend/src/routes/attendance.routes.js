import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/attendance.controller.js';
import {
  approveSchema,
  correctionSchema,
  dayBoardQuerySchema,
  deviceUserParamsSchema,
  listRequestsQuerySchema,
  myMonthQuerySchema,
  rejectSchema,
  requestIdParamsSchema,
  scanSchema,
} from '../validators/attendance.validator.js';

// Nhóm /attendance: chấm công.
// - Máy của quán hiện mã QR (attendance.kiosk: chủ quán, hoặc tài khoản loại "Máy chấm công").
// - Nhân viên (loại "Nhân viên") chấm, xem công, gửi sửa công của chính mình (service kiểm tra).
// - Chủ quán xem bảng công, duyệt sửa công / tăng ca (shift.manage), đổi máy chấm công (user.manage).
// /qr và /scan: production gọi THẲNG Render để biết địa chỉ mạng thật (utils/clientIp.js).
const router = Router();

router.get('/qr', authenticate, authorize('attendance.kiosk'), asyncHandler(c.qr));
router.post('/scan', authenticate, validate({ body: scanSchema }), asyncHandler(c.scan));
router.get('/me/today', authenticate, asyncHandler(c.myToday));
router.get('/me', authenticate, validate({ query: myMonthQuerySchema }), asyncHandler(c.myMonth));
router.get('/requests/me', authenticate, asyncHandler(c.myRequests));
router.post('/requests', authenticate, validate({ body: correctionSchema }), asyncHandler(c.createCorrection));
router.get('/requests', authenticate, authorize('shift.manage'), validate({ query: listRequestsQuerySchema }), asyncHandler(c.listRequests));
router.post('/requests/:id/approve', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: approveSchema }), asyncHandler(c.approve));
router.post('/requests/:id/reject', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: rejectSchema }), asyncHandler(c.reject));
router.delete('/devices/:userId', authenticate, authorize('user.manage'), validate({ params: deviceUserParamsSchema }), asyncHandler(c.resetDevice));
router.get('/', authenticate, authorize('shift.manage'), validate({ query: dayBoardQuerySchema }), asyncHandler(c.dayBoard));

export default router;
