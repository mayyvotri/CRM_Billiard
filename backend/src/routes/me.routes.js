import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as meController from '../controllers/me.controller.js';
import * as storeController from '../controllers/store.controller.js';
import * as tierController from '../controllers/tier.controller.js';
import * as authController from '../controllers/auth.controller.js';
import * as profileController from '../controllers/profile.controller.js';
import { avatarsQuerySchema, imageUploadSchema, requestPhoneChangeSchema, setInitialPhoneSchema, updateProfileSchema, verifyPhoneChangeSchema } from '../validators/profile.validator.js';
import { authorize } from '../middlewares/authorize.js';
import { changePasswordSchema } from '../validators/auth.validator.js';
import { myStoreParamsSchema, myStoreSchema } from '../validators/store.validator.js';
import { myRedemptionsQuerySchema } from '../validators/reward.validator.js';
import { idempotency } from '../middlewares/idempotency.js';
import { claimEarnQrSchema, pointSummaryQuerySchema, pointTransactionsQuerySchema } from '../validators/me.validator.js';

// Nhóm /me: dữ liệu của chính người đăng nhập.
// Customer không có permission (§3.1): service kiểm tra role + customerId trong JWT.
const router = Router();

router.get('/dashboard', authenticate, asyncHandler(meController.getDashboard));

// Ví điểm (UC-29 phía khách, màn M10)
router.get(
  '/points/summary',
  authenticate,
  validate({ query: pointSummaryQuerySchema }),
  asyncHandler(meController.getPointSummary),
);
router.get(
  '/points/transactions',
  authenticate,
  validate({ query: pointTransactionsQuerySchema }),
  asyncHandler(meController.listPointTransactions),
);

// Khách quét mã QR tích điểm ở quầy (mã dùng 1 lần)
router.post('/points/claim', authenticate, validate({ body: claimEarnQrSchema }), idempotency(), asyncHandler(meController.claimEarnQr));

// Quà của tôi (M13): lượt đổi quà của chính khách
router.get(
  '/redemptions',
  authenticate,
  validate({ query: myRedemptionsQuerySchema }),
  asyncHandler(meController.listRedemptions),
);

// Hồ sơ cá nhân (UC-07, mọi vai trò): họ tên, địa chỉ; đổi SĐT qua mã gửi email
router.get('/profile', authenticate, asyncHandler(profileController.getProfile));
router.patch('/profile', authenticate, validate({ body: updateProfileSchema }), asyncHandler(profileController.updateProfile));
// Khách chưa có SĐT (tạo bằng Google) cập nhật lần đầu, không cần mã
router.post('/profile/phone', authenticate, validate({ body: setInitialPhoneSchema }), asyncHandler(profileController.setInitialPhone));
router.post('/profile/phone/request', authenticate, validate({ body: requestPhoneChangeSchema }), asyncHandler(profileController.requestPhoneChange));
router.post('/profile/phone/verify', authenticate, validate({ body: verifyPhoneChangeSchema }), asyncHandler(profileController.verifyPhoneChange));
// Ảnh đại diện (mọi vai trò) + logo quán (chủ quán, settings.manage) lên Cloudinary
router.put('/profile/avatar', authenticate, validate({ body: imageUploadSchema }), asyncHandler(profileController.setAvatar));
router.delete('/profile/avatar', authenticate, asyncHandler(profileController.setAvatar));
router.get('/store/avatars', authenticate, validate({ query: avatarsQuerySchema }), asyncHandler(profileController.listAvatars));
router.patch('/store', authenticate, authorize('settings.manage'), validate({ body: myStoreSchema }), asyncHandler(profileController.updateMyStore));
router.put('/store/logo', authenticate, authorize('settings.manage'), validate({ body: imageUploadSchema }), asyncHandler(profileController.setStoreLogo));
router.delete('/store/logo', authenticate, authorize('settings.manage'), asyncHandler(profileController.setStoreLogo));

// Đổi mật khẩu khi đang đăng nhập (mọi vai trò)
router.post('/password', authenticate, validate({ body: changePasswordSchema }), asyncHandler(authController.changePassword));

// Hạng thành viên của tôi ở quán đang chọn (hạng kế tiếp, điểm còn thiếu, hạn tụt hạng)
router.get('/tier', authenticate, asyncHandler(tierController.getMyTier));

// Nhiều quán: quán của tôi / tham gia quán / chuyển quán (khách hàng). Tham gia & chuyển trả token mới.
router.get('/stores', authenticate, asyncHandler(storeController.listMyStores));
router.post('/stores/:storeId/join', authenticate, validate({ params: myStoreParamsSchema }), asyncHandler(storeController.joinStore));
router.post('/stores/:storeId/switch', authenticate, validate({ params: myStoreParamsSchema }), asyncHandler(storeController.switchStore));

export default router;
