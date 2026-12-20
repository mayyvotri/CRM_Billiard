import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { validate } from '../middlewares/validate.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { alertIdParamsSchema, alertSettingsSchema, auditLogsQuerySchema, listAlertsQuerySchema, resolveAlertSchema } from '../validators/admin.validator.js';
import * as adminController from '../controllers/admin.controller.js';

// /admin: tổng quan toàn hệ thống + nhật ký thao tác của quản trị viên (chỉ ADMIN, quyền store.manage)
const router = Router();
router.use(authenticate, authorize('store.manage'));

router.get('/dashboard', asyncHandler(adminController.getDashboard));
router.get('/audit-logs', validate({ query: auditLogsQuerySchema }), asyncHandler(adminController.listAuditLogs));

// Cảnh báo bất thường (F1)
router.get('/alerts', validate({ query: listAlertsQuerySchema }), asyncHandler(adminController.listAlerts));
router.post('/alerts/scan', asyncHandler(adminController.scanAlerts));
router.post('/alerts/:id/resolve', validate({ params: alertIdParamsSchema, body: resolveAlertSchema }), asyncHandler(adminController.resolveAlert));
router.get('/alert-settings', asyncHandler(adminController.getAlertSettings));
router.put('/alert-settings', validate({ body: alertSettingsSchema }), asyncHandler(adminController.updateAlertSettings));

export default router;
