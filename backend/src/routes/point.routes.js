import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as pointController from '../controllers/point.controller.js';
import { idempotency } from '../middlewares/idempotency.js';
import {
  listReconQuerySchema,
  proposalsSchema,
  reconExportQuerySchema,
  reconIdParamsSchema,
  reconReportQuerySchema,
  scheduleSchema,
  adjustmentIdParamsSchema,
  approveAdjustmentSchema,
  listAdjustmentsQuerySchema,
  rejectAdjustmentSchema,
  configIdParamsSchema,
  createConfigSchema,
  ledgerQuerySchema,
  ledgerSummaryQuerySchema,
  listConfigsQuerySchema,
  serviceGroupParamsSchema,
  serviceGroupSchema,
  updateConfigSchema,
} from '../validators/point.validator.js';

// Sổ điểm toàn hệ thống (M21). Quyền point.view: Boss mặc định; Staff khi được cấp. Chỉ đọc.
const router = Router();

router.get('/transactions', authenticate, authorize('point.view'), validate({ query: ledgerQuerySchema }), asyncHandler(pointController.listTransactions));
router.get('/summary', authenticate, authorize('point.view'), validate({ query: ledgerSummaryQuerySchema }), asyncHandler(pointController.summary));

// M24: cấu hình tích điểm (UC-26, UC-27), quyền point.config (Boss)
const cfg = [authenticate, authorize('point.config')];
router.get('/service-groups', ...cfg, asyncHandler(pointController.listServiceGroups));
router.post('/service-groups', ...cfg, validate({ body: serviceGroupSchema }), asyncHandler(pointController.addServiceGroup));
router.delete('/service-groups/:code', ...cfg, validate({ params: serviceGroupParamsSchema }), asyncHandler(pointController.removeServiceGroup));
router.get('/configs', ...cfg, validate({ query: listConfigsQuerySchema }), asyncHandler(pointController.listConfigs));
router.get('/configs/history', ...cfg, asyncHandler(pointController.configHistory));
router.post('/configs', ...cfg, validate({ body: createConfigSchema }), asyncHandler(pointController.createConfig));
router.put('/configs/:id', ...cfg, validate({ params: configIdParamsSchema, body: updateConfigSchema }), asyncHandler(pointController.updateConfig));
router.patch('/configs/:id/activate', ...cfg, validate({ params: configIdParamsSchema }), asyncHandler(pointController.activateConfig));
router.patch('/configs/:id/end', ...cfg, validate({ params: configIdParamsSchema }), asyncHandler(pointController.endConfig));

// M23: duyệt yêu cầu điều chỉnh điểm (UC-30), quyền point.approve (Boss)
const appr = [authenticate, authorize('point.approve')];
const idParam = { params: adjustmentIdParamsSchema };
router.get('/adjustments', ...appr, validate({ query: listAdjustmentsQuerySchema }), asyncHandler(pointController.listAdjustments));
router.post('/adjustments/bulk-approve', ...appr, idempotency(), asyncHandler(pointController.bulkApprove));
router.post('/adjustments/:id/otp', ...appr, validate(idParam), asyncHandler(pointController.sendAdjustmentOtp));
router.post('/adjustments/:id/approve', ...appr, validate({ ...idParam, body: approveAdjustmentSchema }), idempotency(), asyncHandler(pointController.approveAdjustment));
router.post('/adjustments/:id/reject', ...appr, validate({ ...idParam, body: rejectAdjustmentSchema }), asyncHandler(pointController.rejectAdjustment));

// M22: đối soát sổ cái điểm (UC-32), quyền point.reconcile (Boss)
const rec = [authenticate, authorize('point.reconcile')];
const rid = { params: reconIdParamsSchema };
router.get('/reconciliations', ...rec, validate({ query: listReconQuerySchema }), asyncHandler(pointController.listReconciliations));
router.post('/reconciliations', ...rec, asyncHandler(pointController.runReconciliation));
router.get('/reconciliations/latest', ...rec, validate({ query: reconReportQuerySchema }), asyncHandler(pointController.latestReconciliation));
router.get('/reconciliations/schedule', ...rec, asyncHandler(pointController.getReconSchedule));
router.put('/reconciliations/schedule', ...rec, validate({ body: scheduleSchema }), asyncHandler(pointController.updateReconSchedule));
router.get('/reconciliations/:id', ...rec, validate({ ...rid, query: reconReportQuerySchema }), asyncHandler(pointController.getReconciliation));
router.get('/reconciliations/:id/export', ...rec, validate({ ...rid, query: reconExportQuerySchema }), asyncHandler(pointController.exportReconciliation));
router.post('/reconciliations/:id/proposals', ...rec, validate({ ...rid, body: proposalsSchema }), idempotency(), asyncHandler(pointController.createReconProposals));

export default router;
