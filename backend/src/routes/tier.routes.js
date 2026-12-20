import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { validate } from '../middlewares/validate.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { updateTierConfigSchema } from '../validators/tier.validator.js';
import * as tierController from '../controllers/tier.controller.js';

// Hạng thành viên của quán đang làm việc. Xem: mọi người đăng nhập trong quán (chủ quán, nhân viên, khách).
// Sửa: chủ quán (point.config).
const router = Router();

router.get('/', authenticate, asyncHandler(tierController.getTierConfig));
router.put('/', authenticate, authorize('point.config'), validate({ body: updateTierConfigSchema }), asyncHandler(tierController.updateTierConfig));

export default router;
