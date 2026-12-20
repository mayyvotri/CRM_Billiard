import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import { idempotency } from '../middlewares/idempotency.js';
import * as rewardController from '../controllers/reward.controller.js';
import {
  adminRewardIdParamsSchema,
  adminRewardsQuerySchema,
  cancelRedemptionSchema,
  createRewardSchema,
  imageUploadSchema,
  listRewardsQuerySchema,
  redemptionCodeParamsSchema,
  redemptionIdParamsSchema,
  redemptionsExportQuerySchema,
  redemptionsQuerySchema,
  restockSchema,
  rewardIdParamsSchema,
  updateRewardSchema,
  visibilitySchema,
} from '../validators/reward.validator.js';

// Nhóm /rewards: góc nhìn khách (UC-34, UC-36) + quản trị M29 (/manage: reward.manage; /redemptions: reward.verify / reward.cancelRedemption).
const router = Router();

// M29: danh mục quà (Boss)
const manage = [authenticate, authorize('reward.manage')];
const rid = { params: adminRewardIdParamsSchema };
router.get('/manage', ...manage, validate({ query: adminRewardsQuerySchema }), asyncHandler(rewardController.adminList));
router.post('/manage', ...manage, validate({ body: createRewardSchema }), asyncHandler(rewardController.adminCreate));
router.post('/manage/images', ...manage, validate({ body: imageUploadSchema }), asyncHandler(rewardController.adminUploadImage));
router.put('/manage/:id', ...manage, validate({ ...rid, body: updateRewardSchema }), asyncHandler(rewardController.adminUpdate));
router.patch('/manage/:id/visibility', ...manage, validate({ ...rid, body: visibilitySchema }), asyncHandler(rewardController.adminVisibility));
router.post('/manage/:id/restock', ...manage, validate({ ...rid, body: restockSchema }), asyncHandler(rewardController.adminRestock));
router.delete('/manage/:id', ...manage, validate(rid), asyncHandler(rewardController.adminDelete));

// M29: lượt đổi – xem / trao quà (reward.verify, Staff mặc định có), hủy & hoàn điểm (reward.cancelRedemption, Boss)
const verify = [authenticate, authorize('reward.verify')];
const rdid = { params: redemptionIdParamsSchema };
router.get('/redemptions', ...verify, validate({ query: redemptionsQuerySchema }), asyncHandler(rewardController.redemptionList));
router.get('/redemptions/export', ...verify, validate({ query: redemptionsExportQuerySchema }), asyncHandler(rewardController.redemptionExport));
router.get('/redemptions/by-code/:code', ...verify, validate({ params: redemptionCodeParamsSchema }), asyncHandler(rewardController.redemptionByCode));
router.post('/redemptions/:id/verify', ...verify, validate(rdid), asyncHandler(rewardController.redemptionVerify));
router.post(
  '/redemptions/:id/cancel',
  authenticate,
  authorize('reward.cancelRedemption'),
  validate({ ...rdid, body: cancelRedemptionSchema }),
  idempotency(),
  asyncHandler(rewardController.redemptionCancel),
);

router.get('/', authenticate, validate({ query: listRewardsQuerySchema }), asyncHandler(rewardController.listRewards));

// UC-36: khách đổi điểm lấy quà. Bắt buộc Idempotency-Key.
router.post(
  '/:id/redeem',
  authenticate,
  validate({ params: rewardIdParamsSchema }),
  idempotency(),
  asyncHandler(rewardController.redeemReward),
);

export default router;
