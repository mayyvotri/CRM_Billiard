import { Router } from 'express';
import * as c from '../controllers/task.controller.js';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import { approveSchema, assignSchema, excuseSchema, monthQuerySchema, settingsSchema, idParamsSchema, rejectSchema, takeSchema, takerParamsSchema, templateSchema, weekQuerySchema, planSchema, moveSchema } from '../validators/task.validator.js';

// Nhóm /tasks: nhiệm vụ của nhân viên (28/12/2026)
const router = Router();
const byId = { params: idParamsSchema };
const byTaker = { params: takerParamsSchema };
router.use(authenticate);

// Nhân viên (tài khoản loại Nhân viên, service kiểm tra)
router.get('/me', asyncHandler(c.myTasks));
router.post('/:id/take', validate({ ...byId, body: takeSchema }), asyncHandler(c.take));
router.post('/:id/return', validate(byId), asyncHandler(c.giveBack));
router.post('/:id/report', validate(byId), asyncHandler(c.report));
router.post('/:id/excuse', validate({ ...byId, body: excuseSchema }), asyncHandler(c.excuse));

// Quản lý / chủ quán
router.use(authorize('shift.manage'));
router.get('/board', asyncHandler(c.board));
router.get('/stats', validate({ query: monthQuerySchema }), asyncHandler(c.stats));
// Lịch tuần: kéo nhiệm vụ vào ngày
router.get('/week', validate({ query: weekQuerySchema }), asyncHandler(c.week));
router.post('/board/:id', validate(byId), asyncHandler(c.post));
router.post('/plan', validate({ body: planSchema }), asyncHandler(c.plan));
router.put('/:id/plan', validate({ ...byId, body: moveSchema }), asyncHandler(c.move));
router.delete('/:id/plan', validate(byId), asyncHandler(c.unplan));
router.put('/settings', validate({ body: settingsSchema }), asyncHandler(c.saveSettings));
router.post('/templates', validate({ body: templateSchema }), asyncHandler(c.createTemplate));
router.put('/templates/:id', validate({ ...byId, body: templateSchema }), asyncHandler(c.updateTemplate));
router.delete('/templates/:id', validate(byId), asyncHandler(c.archiveTemplate));
router.get('/:id/candidates', validate(byId), asyncHandler(c.candidates));
router.post('/:id/assign', validate({ ...byId, body: assignSchema }), asyncHandler(c.assign));
router.delete('/:id/takers/:userId', validate(byTaker), asyncHandler(c.unassign));
router.post('/:id/takers/:userId/approve', validate({ ...byTaker, body: approveSchema }), asyncHandler(c.approve));
router.post('/:id/takers/:userId/excuse/approve', validate(byTaker), asyncHandler(c.approveExcuse));
router.post('/:id/takers/:userId/excuse/reject', validate({ ...byTaker, body: rejectSchema }), asyncHandler(c.rejectExcuse));
router.post('/:id/takers/:userId/reject', validate({ ...byTaker, body: rejectSchema }), asyncHandler(c.reject));

export default router;
