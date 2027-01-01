import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/roster.controller.js';
import {
  approveSwapSchema,
  assignSchema,
  coverSchema,
  createLateSchema,
  createSwapSchema,
  rejectSwapSchema,
  swapOptionsQuerySchema,
  publishSchema,
  shiftStaffParamsSchema,
  signupOpenSchema,
  weekQuerySchema,
  createTemplateSchema,
  idParamsSchema,
  positionSchema,
  shiftIdParamsSchema,
  signupSchema,
  staffingSchema,
  updateTemplateSchema,
} from '../validators/roster.validator.js';

// Nhóm /roster: lịch tuần (23/12/2026).
// - Đợt 3: nhân viên (tài khoản loại Nhân viên, service kiểm tra) đăng ký lịch tuần này khi quản lý mở (PUT /week/signup).
// - Đợt 2: thiết lập ca mẫu, vị trí, định biên (chủ quán + quản lý: shift.manage).
// - Đợt 4: chủ quán + quản lý xếp chỗ còn trống, bỏ / đổi người, chốt lịch tuần (shift.manage).
const router = Router();
router.get('/signup', authenticate, validate({ query: weekQuerySchema }), asyncHandler(c.signup));
router.post('/signup', authenticate, validate({ body: signupSchema }), asyncHandler(c.signUp));
router.delete('/signup/:shiftId', authenticate, validate({ params: shiftIdParamsSchema }), asyncHandler(c.cancelSignUp));

const byId = { params: idParamsSchema };
// Đổi ca (26/12/2026): nhân viên gửi, người được mời trả lời; quản lý / chủ quán duyệt ở dưới
router.get('/swaps', authenticate, asyncHandler(c.mySwaps));
router.get('/swaps/options', authenticate, validate({ query: swapOptionsQuerySchema }), asyncHandler(c.swapOptions));
router.post('/swaps', authenticate, validate({ body: createSwapSchema }), asyncHandler(c.createSwap));
router.post('/swaps/:id/accept', authenticate, validate(byId), asyncHandler(c.acceptSwap));
router.post('/swaps/:id/decline', authenticate, validate(byId), asyncHandler(c.declineSwap));
router.post('/swaps/:id/cancel', authenticate, validate(byId), asyncHandler(c.cancelSwap));

// Xin đến trễ (28/12/2026): nhân viên gửi / rút; quản lý duyệt + xếp người ở lại ở dưới
router.get('/late', authenticate, asyncHandler(c.myLate));
router.post('/late', authenticate, validate({ body: createLateSchema }), asyncHandler(c.createLate));
router.post('/late/:id/cancel', authenticate, validate(byId), asyncHandler(c.cancelLate));

router.use(authenticate, authorize('shift.manage'));
router.get('/late/review', asyncHandler(c.lateReviews));
router.post('/late/:id/approve', validate({ ...byId, body: approveSwapSchema }), asyncHandler(c.approveLate));
router.post('/late/:id/reject', validate({ ...byId, body: rejectSwapSchema }), asyncHandler(c.rejectLate));
router.post('/late/:id/cover', validate({ ...byId, body: coverSchema }), asyncHandler(c.assignCover));
router.post('/late/:id/escalate', validate({ ...byId, body: approveSwapSchema }), asyncHandler(c.escalateLate));
router.post('/late/:id/settle', validate({ ...byId, body: approveSwapSchema }), asyncHandler(c.settleLate));

router.get('/swaps/review', asyncHandler(c.swapReviews));
router.post('/swaps/:id/approve', validate({ ...byId, body: approveSwapSchema }), asyncHandler(c.approveSwap));
router.post('/swaps/:id/reject', validate({ ...byId, body: rejectSwapSchema }), asyncHandler(c.rejectSwap));

// Duyệt làm 2 ca trong 1 ngày (27/12/2026)
router.get('/double-shifts', asyncHandler(c.doubleRequests));
router.post('/double-shifts/:shiftId/:userId/approve', validate({ params: shiftStaffParamsSchema }), asyncHandler(c.approveDouble));
router.post('/double-shifts/:shiftId/:userId/reject', validate({ params: shiftStaffParamsSchema, body: rejectSwapSchema }), asyncHandler(c.rejectDouble));

// Đợt 4: xếp lịch tuần (chỗ trống, đổi người), chốt lịch
router.get('/week', validate({ query: weekQuerySchema }), asyncHandler(c.weekBoard));
router.put('/week/signup', validate({ body: signupOpenSchema }), asyncHandler(c.setSignupOpen));
router.post('/week/publish', validate({ body: publishSchema }), asyncHandler(c.publish));
router.post('/week/shifts/:shiftId/staff', validate({ params: shiftIdParamsSchema, body: assignSchema }), asyncHandler(c.assign));
router.delete('/week/shifts/:shiftId/staff/:userId', validate({ params: shiftStaffParamsSchema }), asyncHandler(c.unassign));
router.get('/setup', asyncHandler(c.setup));
router.post('/positions', validate({ body: positionSchema }), asyncHandler(c.createPosition));
router.patch('/positions/:id', validate({ ...byId, body: positionSchema }), asyncHandler(c.renamePosition));
router.delete('/positions/:id', validate(byId), asyncHandler(c.archivePosition));
router.post('/templates', validate({ body: createTemplateSchema }), asyncHandler(c.createTemplate));
router.patch('/templates/:id', validate({ ...byId, body: updateTemplateSchema }), asyncHandler(c.updateTemplate));
router.delete('/templates/:id', validate(byId), asyncHandler(c.archiveTemplate));
router.put('/templates/:id/staffing', validate({ ...byId, body: staffingSchema }), asyncHandler(c.setStaffing));

export default router;
