import { Router } from 'express';
import authRoutes from './auth.routes.js';
import customerRoutes from './customer.routes.js';
import campaignRoutes from './campaign.routes.js';
import meRoutes from './me.routes.js';
import notificationRoutes from './notification.routes.js';
import reportRoutes from './report.routes.js';
import pointRoutes from './point.routes.js';
import rewardRoutes from './reward.routes.js';
import voucherRoutes from './voucher.routes.js';
import userRoutes from './user.routes.js';
import staffRoutes from './staff.routes.js';
import catalogRoutes from './catalog.routes.js';
import shiftRoutes from './shift.routes.js';
import invoiceRoutes from './invoice.routes.js';
import storeRoutes from './store.routes.js';
import tierRoutes from './tier.routes.js';
import adminRoutes from './admin.routes.js';
import attendanceRoutes from './attendance.routes.js';
import rosterRoutes from './roster.routes.js';
import payrollRoutes from './payroll.routes.js';
import taskRoutes from './task.routes.js';

// Gom route của các module. Được gắn vào /api/v1 trong app.js.
const router = Router();

router.use('/auth', authRoutes);
router.use('/customers', customerRoutes);
router.use('/me', meRoutes);
router.use('/rewards', rewardRoutes);
router.use('/vouchers', voucherRoutes);
router.use('/campaigns', campaignRoutes);
router.use('/notifications', notificationRoutes);
router.use('/reports', reportRoutes);
router.use('/points', pointRoutes);
router.use('/users', userRoutes);
router.use('/staff', staffRoutes);
router.use('/catalog', catalogRoutes);
router.use('/shifts', shiftRoutes);
router.use('/invoices', invoiceRoutes);
router.use('/stores', storeRoutes);
router.use('/tiers', tierRoutes);
router.use('/admin', adminRoutes);
router.use('/attendance', attendanceRoutes);
router.use('/roster', rosterRoutes);
router.use('/payroll', payrollRoutes);
router.use('/tasks', taskRoutes);

export default router;
