import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/roster.controller.js';
import {
  createTemplateSchema,
  idParamsSchema,
  positionSchema,
  shiftIdParamsSchema,
  signupSchema,
  staffingSchema,
  updateTemplateSchema,
} from '../validators/roster.validator.js';

// Nhóm /roster: lịch tuần (23/12/2026).
// - Đợt 3: nhân viên (tài khoản loại Nhân viên, service kiểm tra) đăng ký lịch tuần sau vào thứ 7.
// - Đợt 2: thiết lập ca mẫu, vị trí, định biên (chủ quán + quản lý: shift.manage).
const router = Router();
router.get('/signup', authenticate, asyncHandler(c.signup));
router.post('/signup', authenticate, validate({ body: signupSchema }), asyncHandler(c.signUp));
router.delete('/signup/:shiftId', authenticate, validate({ params: shiftIdParamsSchema }), asyncHandler(c.cancelSignUp));

router.use(authenticate, authorize('shift.manage'));
const byId = { params: idParamsSchema };

router.get('/setup', asyncHandler(c.setup));
router.post('/positions', validate({ body: positionSchema }), asyncHandler(c.createPosition));
router.patch('/positions/:id', validate({ ...byId, body: positionSchema }), asyncHandler(c.renamePosition));
router.delete('/positions/:id', validate(byId), asyncHandler(c.archivePosition));
router.post('/templates', validate({ body: createTemplateSchema }), asyncHandler(c.createTemplate));
router.patch('/templates/:id', validate({ ...byId, body: updateTemplateSchema }), asyncHandler(c.updateTemplate));
router.delete('/templates/:id', validate(byId), asyncHandler(c.archiveTemplate));
router.put('/templates/:id/staffing', validate({ ...byId, body: staffingSchema }), asyncHandler(c.setStaffing));

export default router;
