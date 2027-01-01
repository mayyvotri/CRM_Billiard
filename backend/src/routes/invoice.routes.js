import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize, authorizeAny } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { idempotency } from '../middlewares/idempotency.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/invoice.controller.js';
import {
  applyVoucherSchema,
  attachCustomerSchema,
  cancelInvoiceSchema,
  createInvoiceSchema,
  earnQrDayQuerySchema,
  earnQrSchema,
  invoiceIdParamsSchema,
  listInvoicesQuerySchema,
  payInvoiceSchema,
  refundSchema,
  updateInvoiceSchema,
  voucherParamsSchema,
} from '../validators/invoice.validator.js';

// Nhóm /invoices. Thao tác đụng tiền / điểm / voucher bắt buộc Idempotency-Key (mục 8.5).
const router = Router();
const can = (p) => [authenticate, authorize(p)];
const iid = { params: invoiceIdParamsSchema };

router.get('/', ...can('invoice.create'), validate({ query: listInvoicesQuerySchema }), asyncHandler(c.list));
router.post('/', ...can('invoice.create'), validate({ body: createInvoiceSchema }), idempotency(), asyncHandler(c.create));
// Mã QR tích điểm: quầy nhập số tiền, khách quét để nhận điểm (dùng 1 lần)
router.post('/earn-qr', ...can('invoice.pay'), validate({ body: earnQrSchema }), idempotency(), asyncHandler(c.createEarnQr));
// Mã đã tạo trong ngày + tổng tiền / điểm: quầy, chủ quán, quản lý (shift.manage) đối chiếu
router.get('/earn-qr', authenticate, authorizeAny('invoice.pay', 'shift.manage'), validate({ query: earnQrDayQuerySchema }), asyncHandler(c.listEarnQrs));
router.get('/:id', ...can('invoice.create'), validate(iid), asyncHandler(c.detail));
router.put('/:id', ...can('invoice.update'), validate({ ...iid, body: updateInvoiceSchema }), asyncHandler(c.update));
router.post('/:id/pay', ...can('invoice.pay'), validate({ ...iid, body: payInvoiceSchema }), idempotency(), asyncHandler(c.pay));
router.post('/:id/cancel', ...can('invoice.cancel'), validate({ ...iid, body: cancelInvoiceSchema }), asyncHandler(c.cancel));
router.post('/:id/vouchers', ...can('invoice.update'), validate({ ...iid, body: applyVoucherSchema }), idempotency(), asyncHandler(c.applyVoucher));
router.delete('/:id/vouchers/:customerVoucherId', ...can('invoice.update'), validate({ params: voucherParamsSchema }), asyncHandler(c.removeVoucher));
router.post('/:id/refunds', ...can('invoice.refund'), validate({ ...iid, body: refundSchema }), idempotency(), asyncHandler(c.refund));
router.post('/:id/attach-customer', ...can('invoice.attachCustomer'), validate({ ...iid, body: attachCustomerSchema }), idempotency(), asyncHandler(c.attachCustomer));

export default router;
