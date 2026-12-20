import { z } from 'zod';

// M36 Dashboard nhân viên (UC-B09).
// GET /staff/dashboard?range=shift|today|7d (mặc định: ca hiện tại).
// Không có tham số staffId: số liệu luôn của người đăng nhập (TC-M36-02); tham số lạ bị bỏ qua.
export const STAFF_DASHBOARD_RANGES = ['shift', 'today', '7d'];

export const staffDashboardQuerySchema = z.object({
  range: z.enum(STAFF_DASHBOARD_RANGES, { error: 'range chỉ nhận shift, today hoặc 7d' }).default('shift'),
});
