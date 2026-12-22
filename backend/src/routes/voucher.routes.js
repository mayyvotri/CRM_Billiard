import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import { idempotency } from '../middlewares/idempotency.js';
import * as voucherController from '../controllers/voucher.controller.js';
import {
  listTemplatesQuerySchema,
  myVouchersQuerySchema,
  templateIdParamsSchema,
  templateSchema,
  templateStatusSchema,
  searchVouchersQuerySchema,
  voucherCodeParamsSchema,
  myVoucherIdParamsSchema,
  voucherOtpParamsSchema,
  redeemVoucherParamsSchema,
  redeemVoucherSchema,
} from '../validators/voucher.validator.js';

// Nhóm /vouchers. /my chỉ dành cho khách (service kiểm tra role + customerId trong JWT).
const router = Router();

router.get('/my', authenticate, validate({ query: myVouchersQuerySchema }), asyncHandler(voucherController.listMyVouchers));
router.get('/my/:id', authenticate, validate({ params: myVoucherIdParamsSchema }), asyncHandler(voucherController.getMyVoucher));
// Khách lấy OTP 6 số cho voucher của mình (đưa thu ngân thay cho quét QR)
router.post('/my/:id/otp', authenticate, validate({ params: myVoucherIdParamsSchema }), asyncHandler(voucherController.issueOtp));

// Tra voucher đã phát theo mã (ô tìm nhanh, kiểm mã tại quầy): Boss + Staff
router.get('/search', authenticate, authorize('customer.read'), validate({ query: searchVouchersQuerySchema }), asyncHandler(voucherController.search));
router.get('/by-code/:code', authenticate, authorize('customer.read'), validate({ params: voucherCodeParamsSchema }), asyncHandler(voucherController.findByCode));
router.get('/by-otp/:otp', authenticate, authorize('customer.read'), validate({ params: voucherOtpParamsSchema }), asyncHandler(voucherController.findByOtp));
// Xác nhận khách đã dùng voucher tại quầy (sau khi quét QR / nhập OTP): Idempotency-Key bắt buộc
router.post(
  '/:id/redeem',
  authenticate,
  authorize('voucher.verify'),
  validate({ params: redeemVoucherParamsSchema, body: redeemVoucherSchema }),
  idempotency(),
  asyncHandler(voucherController.redeem),
);

// M25: mẫu voucher (UC-39), quyền voucher.manage (Boss)
const manage = [authenticate, authorize('voucher.manage')];
const tid = { params: templateIdParamsSchema };
router.get('/templates', ...manage, validate({ query: listTemplatesQuerySchema }), asyncHandler(voucherController.listTemplates));
router.post('/templates', ...manage, validate({ body: templateSchema }), asyncHandler(voucherController.createTemplate));
router.get('/templates/:id', ...manage, validate(tid), asyncHandler(voucherController.getTemplate));
router.put('/templates/:id', ...manage, validate({ ...tid, body: templateSchema }), asyncHandler(voucherController.updateTemplate));
router.patch('/templates/:id/status', ...manage, validate({ ...tid, body: templateStatusSchema }), asyncHandler(voucherController.setTemplateStatus));

export default router;
