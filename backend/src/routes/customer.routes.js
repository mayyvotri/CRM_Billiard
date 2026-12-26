import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { validate } from '../middlewares/validate.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import {
  adjustPointsSchema,
  assignVoucherSchema,
  counterRedeemSchema,
  createCustomerSchema,
  customerIdParamsSchema,
  resetCustomerPasswordSchema,
  customerPointTxQuerySchema,
  customerRedemptionsQuerySchema,
  customerVouchersQuerySchema,
  listCustomersQuerySchema,
  mergeCustomersSchema,
  pointsLockSchema,
  updateCustomerSchema,
} from '../validators/customer.validator.js';
import { idempotency } from '../middlewares/idempotency.js';
import * as customerController from '../controllers/customer.controller.js';

// Route chỉ khai báo endpoint + chuỗi middleware theo thứ tự (mục 8.3):
// authenticate -> authorize -> validate -> controller
const router = Router();

// UC-10 / UC-11: danh sách + tìm kiếm + lọc (Boss, Staff)
router.get(
  '/',
  authenticate,
  authorize('customer.read'),
  validate({ query: listCustomersQuerySchema }),
  asyncHandler(customerController.listCustomers),
);

router.post(
  '/',
  authenticate,
  authorize('customer.write'),
  validate({ body: createCustomerSchema }),
  asyncHandler(customerController.createCustomer),
);

// ---------------- M20: chi tiết khách ----------------
// Các đường dẫn cố định khai báo TRƯỚC /:id để không bị hiểu là id

// UC-76: danh sách mẫu voucher đang hoạt động để tặng
router.get('/voucher-templates', authenticate, authorize('customer.write'), asyncHandler(customerController.listVoucherTemplates));

// UC-61: gộp hồ sơ (Boss)
router.post(
  '/merge',
  authenticate,
  authorize('customer.merge'),
  validate({ body: mergeCustomersSchema }),
  idempotency(),
  asyncHandler(customerController.mergeCustomers),
);

const params = { params: customerIdParamsSchema };

// UC-14 / UC-13
router.get('/:id', authenticate, authorize('customer.read'), validate(params), asyncHandler(customerController.getCustomer));
router.patch(
  '/:id',
  authenticate,
  authorize('customer.write'),
  validate({ ...params, body: updateCustomerSchema }),
  asyncHandler(customerController.updateCustomer),
);

// UC-60: mở tài khoản đăng nhập bằng SĐT cho khách không có Gmail / đặt lại mật khẩu
router.post(
  '/:id/reset-password',
  authenticate,
  authorize('customer.write'),
  validate({ ...params, body: resetCustomerPasswordSchema }),
  asyncHandler(customerController.resetCustomerPassword),
);

// UC-16: các tab lịch sử
router.get(
  '/:id/point-transactions',
  authenticate,
  authorize('customer.read'),
  validate({ ...params, query: customerPointTxQuerySchema }),
  asyncHandler(customerController.listPointTransactions),
);
router.get(
  '/:id/vouchers',
  authenticate,
  authorize('customer.read'),
  validate({ ...params, query: customerVouchersQuerySchema }),
  asyncHandler(customerController.listVouchers),
);
router.get(
  '/:id/redemptions',
  authenticate,
  authorize('customer.read'),
  validate({ ...params, query: customerRedemptionsQuerySchema }),
  asyncHandler(customerController.listRedemptions),
);

// UC-30: điều chỉnh điểm (Boss áp ngay; người chỉ có point.adjust → yêu cầu chờ duyệt)
router.post(
  '/:id/point-adjustments',
  authenticate,
  authorize('point.adjust'),
  validate({ ...params, body: adjustPointsSchema }),
  idempotency(),
  asyncHandler(customerController.adjustPoints),
);

// Màn "Tích & Đổi điểm": đổi quà hộ khách tại quầy (UC-36). Bắt buộc Idempotency-Key.
router.post(
  '/:id/redemptions',
  authenticate,
  authorize('customer.read', 'reward.verify'),
  validate({ ...params, body: counterRedeemSchema }),
  idempotency(),
  asyncHandler(customerController.redeemAtCounter),
);

// Khoá / mở khoá tích điểm (Boss)
router.patch(
  '/:id/points-lock',
  authenticate,
  authorize('customer.lock'),
  validate({ ...params, body: pointsLockSchema }),
  asyncHandler(customerController.setPointsLock),
);

// UC-76: gán voucher thủ công
router.post(
  '/:id/vouchers',
  authenticate,
  authorize('customer.write'),
  validate({ ...params, body: assignVoucherSchema }),
  idempotency(),
  asyncHandler(customerController.assignVoucher),
);

export default router;
