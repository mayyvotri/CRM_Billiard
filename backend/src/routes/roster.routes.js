import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/roster.controller.js';
import {
  assignSchema,
  publishSchema,
  shiftStaffParamsSchema,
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
// - Đợt 3: nhân viên (tài khoản loại Nhân viên, service kiểm tra) đăng ký lịch tuần sau từ thứ 2 tới hết thứ 7.
// - Đợt 2: thiết lập ca mẫu, vị trí, định biên (chủ quán + quản lý: shift.manage).
// - Đợt 4: chủ quán + quản lý xếp chỗ còn trống, bỏ / đổi người, chốt lịch tuần (shift.manage).
const router = Router();
router.get('/signup', authenticate, asyncHandler(c.signup));
router.post('/signup', authenticate, validate({ body: signupSchema }), asyncHandler(c.signUp));
router.delete('/signup/:shiftId', authenticate, validate({ params: shiftIdParamsSchema }), asyncHandler(c.cancelSignUp));

router.use(authenticate, authorize('shift.manage'));
const byId = { params: idParamsSchema };

// Đợt 4: xếp lịch tuần (chỗ trống, đổi người), chốt lịch
router.get('/week', validate({ query: weekQuerySchema }), asyncHandler(c.weekBoard));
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
