import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/shift.controller.js';
import { closeShiftSchema, listShiftsQuerySchema, myWeekQuerySchema, openShiftSchema, scheduleShiftSchema, shiftIdParamsSchema } from '../validators/shift.validator.js';

// Nhóm /shifts (UC-70, UC-B03).
// Nhân viên quầy (invoice.create: Boss + Staff) mở ca / kết ca / xem lịch của mình; Boss (shift.manage) xếp ca.
const router = Router();
const pos = [authenticate, authorize('invoice.create')];
const manage = [authenticate, authorize('shift.manage')];
const sid = { params: shiftIdParamsSchema };

router.get('/current', ...pos, asyncHandler(c.current));
router.post('/open', ...pos, validate({ body: openShiftSchema }), asyncHandler(c.open));
// Lịch của chính mình: mọi nhân viên, kể cả người không có quyền bán hàng (service kiểm tra role)
router.get('/my-week', authenticate, validate({ query: myWeekQuerySchema }), asyncHandler(c.myWeek));
router.get('/:id/summary', ...pos, validate(sid), asyncHandler(c.summary));
router.post('/:id/close', ...pos, validate({ ...sid, body: closeShiftSchema }), asyncHandler(c.close));

router.get('/', ...manage, validate({ query: listShiftsQuerySchema }), asyncHandler(c.list));
router.post('/', ...manage, validate({ body: scheduleShiftSchema }), asyncHandler(c.schedule));
router.delete('/:id', ...manage, validate(sid), asyncHandler(c.cancel));

export default router;
