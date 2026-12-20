import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import { idempotency } from '../middlewares/idempotency.js';
import * as campaignController from '../controllers/campaign.controller.js';
import {
  adminCampaignIdParamsSchema,
  budgetSchema,
  campaignDraftSchema,
  campaignIdParamsSchema,
  campaignUpdateSchema,
  campaignVoucherParamsSchema,
  lockSchema,
  pauseSchema,
  recipientsExportQuerySchema,
  recipientsQuerySchema,
  rulesSchema,
  exportCampaignsQuerySchema,
  listAdminCampaignsQuerySchema,
  listCampaignsQuerySchema,
} from '../validators/campaign.validator.js';

// Nhóm /campaigns: góc nhìn khách hàng (UC-43..UC-46) + /manage cho Boss (M26/M27, UC-40..UC-42, UC-51).
const router = Router();

// M26 / M27: quản lý chiến dịch, quyền campaign.manage (Boss)
const manage = [authenticate, authorize('campaign.manage')];
const cid = { params: adminCampaignIdParamsSchema };
router.get('/manage', ...manage, validate({ query: listAdminCampaignsQuerySchema }), asyncHandler(campaignController.adminList));
router.get('/manage/export', ...manage, validate({ query: exportCampaignsQuerySchema }), asyncHandler(campaignController.adminExport));
router.post('/manage', ...manage, validate({ body: campaignDraftSchema }), asyncHandler(campaignController.adminCreateDraft));
router.get('/manage/:id', ...manage, validate(cid), asyncHandler(campaignController.adminGet));
router.put('/manage/:id', ...manage, validate({ ...cid, body: campaignUpdateSchema }), asyncHandler(campaignController.adminUpdate));
router.post('/manage/:id/publish', ...manage, validate(cid), asyncHandler(campaignController.adminPublish));
router.post('/manage/:id/budget', ...manage, validate({ ...cid, body: budgetSchema }), idempotency(), asyncHandler(campaignController.adminAddBudget));
router.post('/manage/:id/clone', ...manage, validate(cid), asyncHandler(campaignController.adminClone));

// M28: chi tiết chiến dịch & quản lý voucher người nhận
const cvid = { params: campaignVoucherParamsSchema };
router.get('/manage/:id/overview', ...manage, validate(cid), asyncHandler(campaignController.detailOverview));
router.patch('/manage/:id/pause', ...manage, validate({ ...cid, body: pauseSchema }), asyncHandler(campaignController.detailPause));
router.post('/manage/:id/close', ...manage, validate(cid), asyncHandler(campaignController.detailClose));
router.patch('/manage/:id/rules', ...manage, validate({ ...cid, body: rulesSchema }), asyncHandler(campaignController.detailRules));
router.get('/manage/:id/vouchers', ...manage, validate({ ...cid, query: recipientsQuerySchema }), asyncHandler(campaignController.detailRecipients));
router.get('/manage/:id/vouchers/export', ...manage, validate({ ...cid, query: recipientsExportQuerySchema }), asyncHandler(campaignController.detailRecipientsExport));
router.get('/manage/:id/claims/export', ...manage, validate(cid), asyncHandler(campaignController.detailClaimLogExport));
router.post('/manage/:id/vouchers/:voucherId/lock', ...manage, validate({ ...cvid, body: lockSchema }), idempotency(), asyncHandler(campaignController.detailLock));
router.post('/manage/:id/vouchers/:voucherId/unlock', ...manage, validate(cvid), asyncHandler(campaignController.detailUnlock));

router.get('/', authenticate, validate({ query: listCampaignsQuerySchema }), asyncHandler(campaignController.listCampaigns));

// UC-44/45/46: khách nhận voucher FREE hoặc đổi điểm (POINTS). Bắt buộc Idempotency-Key.
router.post(
  '/:id/claim',
  authenticate,
  validate({ params: campaignIdParamsSchema }),
  idempotency(),
  asyncHandler(campaignController.claimCampaign),
);

export default router;
