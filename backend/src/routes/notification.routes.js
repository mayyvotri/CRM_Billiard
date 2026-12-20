import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as notificationController from '../controllers/notification.controller.js';
import {
  archiveNotificationBodySchema,
  listNotificationsQuerySchema,
  notificationChannelsSchema,
  notificationIdParamsSchema,
  starNotificationBodySchema,
} from '../validators/notification.validator.js';

// Thông báo trong ứng dụng (UC-53, màn M14). Mọi vai trò đăng nhập đều dùng được,
// mỗi người chỉ thấy thông báo của chính mình (service lọc theo userId trong JWT).
const router = Router();

router.get('/', authenticate, validate({ query: listNotificationsQuerySchema }), asyncHandler(notificationController.list));

// Khai báo trước /:id để "read-all" không bị hiểu là một id
router.patch('/read-all', authenticate, asyncHandler(notificationController.readAll));
// M14: dọn dẹp thông báo cũ của chính mình (đã đọc, không gắn sao, > 30 ngày → lưu trữ)
router.post('/cleanup', authenticate, asyncHandler(notificationController.cleanup));
// UC-B07: kênh nhận thông báo – chỉ Boss (settings.manage)
router.get('/channels', authenticate, authorize('settings.manage'), asyncHandler(notificationController.getChannels));
router.put('/channels', authenticate, authorize('settings.manage'), validate({ body: notificationChannelsSchema }), asyncHandler(notificationController.updateChannels));

router.patch(
  '/:id/read',
  authenticate,
  validate({ params: notificationIdParamsSchema }),
  asyncHandler(notificationController.read),
);
router.patch(
  '/:id/star',
  authenticate,
  validate({ params: notificationIdParamsSchema, body: starNotificationBodySchema }),
  asyncHandler(notificationController.star),
);

router.patch(
  '/:id/archive',
  authenticate,
  validate({ params: notificationIdParamsSchema, body: archiveNotificationBodySchema }),
  asyncHandler(notificationController.archive),
);

export default router;
