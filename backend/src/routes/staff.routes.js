import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as staffController from '../controllers/staff.controller.js';
import { staffDashboardQuerySchema } from '../validators/staff.validator.js';

// Nhóm /staff: màn dành cho nhân viên quầy.
// report.shift = "báo cáo ca cá nhân": mặc định có ở STAFF, Boss không có (Boss dùng Dashboard M30 – TC-M36-23).
const router = Router();

router.get(
  '/dashboard',
  authenticate,
  authorize('report.shift'),
  validate({ query: staffDashboardQuerySchema }),
  asyncHandler(staffController.getDashboard),
);

export default router;
