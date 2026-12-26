import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/payroll.controller.js';
import { monthQuerySchema, storeRatesSchema, userParamsSchema, wageSchema } from '../validators/payroll.validator.js';

// Nhóm /payroll: lương theo giờ (Đợt 5, 23/12/2026).
// - /me: nhân viên xem lương tạm tính của chính mình (tài khoản loại Nhân viên, service kiểm tra).
// - Còn lại: chủ quán (payroll.manage) đặt mức lương quán / từng người, xem bảng lương.
const router = Router();

router.get('/me', authenticate, validate({ query: monthQuerySchema }), asyncHandler(c.myPay));

router.use(authenticate, authorize('payroll.manage'));
router.get('/', validate({ query: monthQuerySchema }), asyncHandler(c.list));
router.put('/store-rates', validate({ body: storeRatesSchema }), asyncHandler(c.setStoreRates));
router.get('/staff/:userId', validate({ params: userParamsSchema, query: monthQuerySchema }), asyncHandler(c.staffPay));
router.put('/staff/:userId/wage', validate({ params: userParamsSchema, body: wageSchema }), asyncHandler(c.setWage));

export default router;
