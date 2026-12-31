import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize, authorizeAny } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/payroll.controller.js';
import { closeDaySchema, closeSchema, defaultOvertimeSchema, entrySchema, monthQuerySchema, overtimeRateSchema, storeRatesSchema, userParamsSchema, wageSchema } from '../validators/payroll.validator.js';

// Nhóm /payroll: lương theo giờ (Đợt 5, 23/12/2026).
// - /me: nhân viên xem lương tạm tính của chính mình (tài khoản loại Nhân viên, service kiểm tra).
// - Chủ quán (payroll.manage) + quản lý (shift.manage, tài khoản Nhân viên; service kiểm tra phạm vi, 30/12/2026):
//   xem bảng lương, nhập khoản, đặt lương / giá tăng ca (chung, riêng), tải Excel.
// - Chỉ chủ quán: mức chung của quán, chốt / mở lại, hạn nhập.
const router = Router();

router.get('/me', authenticate, validate({ query: monthQuerySchema }), asyncHandler(c.myPay));

router.use(authenticate, authorizeAny('payroll.manage', 'shift.manage'));
router.get('/', validate({ query: monthQuerySchema }), asyncHandler(c.list));
router.get('/export', validate({ query: monthQuerySchema }), asyncHandler(c.exportBook));
router.put('/close', authorize('payroll.manage'), validate({ body: closeSchema }), asyncHandler(c.setClosed));
router.put('/close-day', authorize('payroll.manage'), validate({ body: closeDaySchema }), asyncHandler(c.setCloseDay));
router.put('/store-rates', authorize('payroll.manage'), validate({ body: storeRatesSchema }), asyncHandler(c.setStoreRates));
router.put('/default-overtime', validate({ body: defaultOvertimeSchema }), asyncHandler(c.setDefaultOvertime));
router.get('/staff/:userId', validate({ params: userParamsSchema, query: monthQuerySchema }), asyncHandler(c.staffPay));
router.put('/staff/:userId/wage', validate({ params: userParamsSchema, body: wageSchema }), asyncHandler(c.setWage));
router.put('/staff/:userId/entry', validate({ params: userParamsSchema, body: entrySchema }), asyncHandler(c.setEntry));
router.put('/staff/:userId/overtime-rate', validate({ params: userParamsSchema, body: overtimeRateSchema }), asyncHandler(c.setOvertimeRate));

export default router;
