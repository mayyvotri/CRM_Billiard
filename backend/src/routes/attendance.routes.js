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
  storeWifiParamsSchema,
  storeWifiSchema,
} from '../validators/attendance.validator.js';

// Nhóm /attendance: chấm công.
// - Quản lý / chủ quán (shift.manage) hiện mã QR cho nhân viên quét (23/12/2026: bỏ tài khoản "Máy chấm công").
// - Nhân viên (loại "Nhân viên") chấm, xem công, gửi sửa công của chính mình (service kiểm tra).
// - Chủ quán + quản lý (shift.manage) xem bảng công, duyệt sửa công / tăng ca, đổi máy chấm công cho nhân viên
//   (không tự duyệt đơn / tự đổi máy của mình: service kiểm tra).
// - Wi-Fi của quán (shift.manage, 23/12/2026): lưu mạng Internet cố định của quán → nhân viên chỉ cần nối Wi-Fi quán.
// /qr, /scan, /wifi: production gọi THẲNG Render để biết địa chỉ mạng thật (utils/clientIp.js).
const router = Router();

router.get('/qr', authenticate, authorize('shift.manage'), asyncHandler(c.qr));
router.post('/scan', authenticate, validate({ body: scanSchema }), asyncHandler(c.scan));
router.get('/me/today', authenticate, asyncHandler(c.myToday));
router.get('/me', authenticate, validate({ query: myMonthQuerySchema }), asyncHandler(c.myMonth));
router.get('/requests/me', authenticate, asyncHandler(c.myRequests));
router.post('/requests', authenticate, validate({ body: correctionSchema }), asyncHandler(c.createCorrection));
router.get('/requests', authenticate, authorize('shift.manage'), validate({ query: listRequestsQuerySchema }), asyncHandler(c.listRequests));
router.post('/requests/:id/approve', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: approveSchema }), asyncHandler(c.approve));
router.post('/requests/:id/reject', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: rejectSchema }), asyncHandler(c.reject));
router.get('/wifi', authenticate, authorize('shift.manage'), asyncHandler(c.listWifi));
router.post('/wifi', authenticate, authorize('shift.manage'), validate({ body: storeWifiSchema }), asyncHandler(c.addWifi));
router.delete('/wifi/:id', authenticate, authorize('shift.manage'), validate({ params: storeWifiParamsSchema }), asyncHandler(c.removeWifi));
router.get('/staff', authenticate, authorize('shift.manage'), asyncHandler(c.clockStaff));
router.delete('/devices/:userId', authenticate, authorize('shift.manage'), validate({ params: deviceUserParamsSchema }), asyncHandler(c.resetDevice));
router.get('/', authenticate, authorize('shift.manage'), validate({ query: dayBoardQuerySchema }), asyncHandler(c.dayBoard));

export default router;
