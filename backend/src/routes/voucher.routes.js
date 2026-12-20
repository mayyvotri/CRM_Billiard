import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as voucherController from '../controllers/voucher.controller.js';
import {
  listTemplatesQuerySchema,
  myVouchersQuerySchema,
  templateIdParamsSchema,
  templateSchema,
  templateStatusSchema,
  searchVouchersQuerySchema,
  voucherCodeParamsSchema,
} from '../validators/voucher.validator.js';

// Nhóm /vouchers. /my chỉ dành cho khách (service kiểm tra role + customerId trong JWT).
const router = Router();

router.get('/my', authenticate, validate({ query: myVouchersQuerySchema }), asyncHandler(voucherController.listMyVouchers));

// Tra voucher đã phát theo mã (ô tìm nhanh, kiểm mã tại quầy): Boss + Staff
router.get('/search', authenticate, authorize('customer.read'), validate({ query: searchVouchersQuerySchema }), asyncHandler(voucherController.search));
router.get('/by-code/:code', authenticate, authorize('customer.read'), validate({ params: voucherCodeParamsSchema }), asyncHandler(voucherController.findByCode));

// M25: mẫu voucher (UC-39), quyền voucher.manage (Boss)
const manage = [authenticate, authorize('voucher.manage')];
const tid = { params: templateIdParamsSchema };
router.get('/templates', ...manage, validate({ query: listTemplatesQuerySchema }), asyncHandler(voucherController.listTemplates));
router.post('/templates', ...manage, validate({ body: templateSchema }), asyncHandler(voucherController.createTemplate));
router.get('/templates/:id', ...manage, validate(tid), asyncHandler(voucherController.getTemplate));
router.put('/templates/:id', ...manage, validate({ ...tid, body: templateSchema }), asyncHandler(voucherController.updateTemplate));
router.patch('/templates/:id/status', ...manage, validate({ ...tid, body: templateStatusSchema }), asyncHandler(voucherController.setTemplateStatus));

export default router;
