import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/attendance.controller.js';
import {
  approveSchema,
  clockSchema,
  closingSchema,
  correctionSchema,
  dayBoardQuerySchema,
  deviceUserParamsSchema,
  fixSchema,
  handoverSchema,
  listRequestsQuerySchema,
  manualSchema,
  myMonthQuerySchema,
  penaltySchema,
  penaltyUpdateSchema,
  rejectSchema,
  requestIdParamsSchema,
  storeWifiParamsSchema,
  storeWifiSchema,
  unscheduledSchema,
  walkoutReviewSchema,
  walkoutSchema,
} from '../validators/attendance.validator.js';

// Nhóm /attendance: chấm công.
// - 26/12/2026: bỏ mã QR, chấm công bằng Wi-Fi quán + điện thoại đã gắn.
// - Nhân viên (loại "Nhân viên") chấm, xem công, gửi sửa công của chính mình (service kiểm tra).
// - Chủ quán + quản lý (shift.manage) xem bảng công, duyệt sửa công / tăng ca, đổi máy chấm công cho nhân viên
//   (không tự duyệt đơn / tự đổi máy của mình: service kiểm tra).
// - Wi-Fi của quán (shift.manage, 23/12/2026): lưu mạng Internet của quán; chưa lưu thì nhân viên chưa chấm được.
// /clock, /unscheduled, /wifi: production gọi THẲNG Render để biết địa chỉ mạng thật (utils/clientIp.js).
const router = Router();

router.post('/clock', authenticate, validate({ body: clockSchema }), asyncHandler(c.clock));
router.post('/unscheduled', authenticate, validate({ body: unscheduledSchema }), asyncHandler(c.unscheduled));
router.post('/handover/:id', authenticate, validate({ params: requestIdParamsSchema, body: handoverSchema }), asyncHandler(c.answerHandover));
router.get('/me/today', authenticate, asyncHandler(c.myToday));
router.get('/me', authenticate, validate({ query: myMonthQuerySchema }), asyncHandler(c.myMonth));
router.get('/requests/me', authenticate, asyncHandler(c.myRequests));
router.post('/requests', authenticate, validate({ body: correctionSchema }), asyncHandler(c.createCorrection));
router.get('/requests', authenticate, authorize('shift.manage'), validate({ query: listRequestsQuerySchema }), asyncHandler(c.listRequests));
router.post('/requests/:id/approve', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: approveSchema }), asyncHandler(c.approve));
router.post('/requests/:id/reject', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: rejectSchema }), asyncHandler(c.reject));
// Bỏ ca: cho ra ca + phạt ngay hoặc đánh dấu, cuối tháng xem lại
router.post('/:id/end', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: walkoutSchema }), asyncHandler(c.endForWalkout));
router.get('/walkouts', authenticate, authorize('shift.manage'), validate({ query: myMonthQuerySchema }), asyncHandler(c.walkouts));
router.put('/walkouts/:id', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: walkoutReviewSchema }), asyncHandler(c.reviewWalkout));
router.delete('/walkouts/:id', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema }), asyncHandler(c.undoWalkout));
// Sửa công trực tiếp (bảng lương): sửa giờ vào – ra, thêm lượt bị thiếu
router.put('/:id/times', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: fixSchema }), asyncHandler(c.fixTimes));
router.post('/manual', authenticate, authorize('shift.manage'), validate({ body: manualSchema }), asyncHandler(c.addManual));
// Ca tới hết khách: quản lý duyệt giờ ra từng người mới tính công
router.get('/closings', authenticate, authorize('shift.manage'), asyncHandler(c.closings));
router.put('/closings/:id', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: closingSchema }), asyncHandler(c.setClosing));
// Phạt nhân viên: tự trừ vào lương tháng, sửa / huỷ được tới khi chốt lương
router.get('/penalties', authenticate, authorize('shift.manage'), validate({ query: myMonthQuerySchema }), asyncHandler(c.penalties));
router.post('/penalties', authenticate, authorize('shift.manage'), validate({ body: penaltySchema }), asyncHandler(c.createPenalty));
router.put('/penalties/:id', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema, body: penaltyUpdateSchema }), asyncHandler(c.updatePenalty));
router.delete('/penalties/:id', authenticate, authorize('shift.manage'), validate({ params: requestIdParamsSchema }), asyncHandler(c.cancelPenalty));
router.get('/wifi', authenticate, authorize('shift.manage'), asyncHandler(c.listWifi));
router.post('/wifi', authenticate, authorize('shift.manage'), validate({ body: storeWifiSchema }), asyncHandler(c.addWifi));
router.delete('/wifi/:id', authenticate, authorize('shift.manage'), validate({ params: storeWifiParamsSchema }), asyncHandler(c.removeWifi));
router.get('/staff', authenticate, authorize('shift.manage'), asyncHandler(c.clockStaff));
router.delete('/devices/:userId', authenticate, authorize('shift.manage'), validate({ params: deviceUserParamsSchema }), asyncHandler(c.resetDevice));
router.get('/', authenticate, authorize('shift.manage'), validate({ query: dayBoardQuerySchema }), asyncHandler(c.dayBoard));

export default router;
