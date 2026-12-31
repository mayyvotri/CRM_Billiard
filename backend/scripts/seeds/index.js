import campaignRecipients from './campaignRecipients.seed.js';
import campaigns from './campaigns.seed.js';
import catalog from './catalog.seed.js';
import customers from './customers.seed.js';
import invoices from './invoices.seed.js';
import notifications from './notifications.seed.js';
import pointAdjustments from './pointAdjustments.seed.js';
import pointConfigs from './pointConfigs.seed.js';
import points from './points.seed.js';
import reconciliations from './reconciliations.seed.js';
import redemptions from './redemptions.seed.js';
import rewards from './rewards.seed.js';
import staff from './staff.seed.js';
import vouchers from './vouchers.seed.js';
import users from './users.seed.js';
import tiers from './tiers.seed.js';
import alerts from './alerts.seed.js';
import attendance from './attendance.seed.js';
import roster from './roster.seed.js';
import payroll from './payroll.seed.js';
import shiftSwap from './shiftSwap.seed.js';
import lateRequest from './lateRequest.seed.js';
import tasks from './tasks.seed.js';
import penalty from './penalty.seed.js';

// Danh sách module dữ liệu mẫu. Mỗi tính năng mới thêm 1 file <module>.seed.js và đăng ký ở đây
// (skill /seed-feature). Thứ tự không quan trọng: runner tự sắp theo dependsOn.
// tests/seed.test.js tự kiểm tra MỌI module trong danh sách này (chạy lại không trùng, reset sạch).
export const SEEDS = [customers, vouchers, rewards, campaigns, points, redemptions, notifications, pointConfigs, pointAdjustments, reconciliations, campaignRecipients, invoices, users, staff, catalog, tiers, alerts, attendance, roster, payroll, shiftSwap, lateRequest, tasks, penalty];
