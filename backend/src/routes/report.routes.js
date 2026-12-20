import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as reportController from '../controllers/report.controller.js';
import { dashboardQuerySchema, exportIdParamsSchema, exportSchema, reportFilterQuerySchema, reportScheduleSchema } from '../validators/report.validator.js';

// Báo cáo (§8.2). Dashboard toàn quán cần report.full (Boss); Staff/Customer → 403.
const router = Router();

router.get(
  '/dashboard',
  authenticate,
  authorize('report.full'),
  validate({ query: dashboardQuerySchema }),
  asyncHandler(reportController.dashboard),
);

// M31: báo cáo doanh thu / khách hàng / điểm & voucher (report.full), xuất & lập lịch (report.export)
const full = [authenticate, authorize('report.full')];
const exp = [authenticate, authorize('report.export')];
const filters = validate({ query: reportFilterQuerySchema });
router.get('/revenue', ...full, filters, asyncHandler(reportController.revenue));
router.get('/customers', ...full, filters, asyncHandler(reportController.customers));
router.get('/points', ...full, filters, asyncHandler(reportController.points));
router.post('/churn/campaign', ...full, authorize('campaign.manage'), asyncHandler(reportController.churnCampaign));
router.post('/exports', ...exp, validate({ body: exportSchema }), asyncHandler(reportController.startExport));
router.get('/exports/:id', ...exp, validate({ params: exportIdParamsSchema }), asyncHandler(reportController.getExport));
router.get('/exports/:id/download', ...exp, validate({ params: exportIdParamsSchema }), asyncHandler(reportController.downloadExport));
router.get('/schedule', ...exp, asyncHandler(reportController.getSchedule));
router.put('/schedule', ...exp, validate({ body: reportScheduleSchema }), asyncHandler(reportController.updateSchedule));

export default router;
