import { z } from 'zod';

// UC-54: GET /reports/dashboard?range=today|7d|30d|custom&from=YYYY-MM-DD&to=YYYY-MM-DD
// Ngày tính theo giờ Việt Nam. custom bắt buộc from + to, from ≤ to, tối đa 366 ngày.
export const DASHBOARD_RANGES = ['today', '7d', '30d', 'custom'];
export const MAX_CUSTOM_DAYS = 366;

// Ngày có thật (loại 2026-02-30)
const isRealDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};

const dateParam = (name) =>
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, `${name} phải có dạng YYYY-MM-DD`)
    .refine(isRealDate, `${name} không phải ngày hợp lệ`)
    .optional();

const dayNumber = (s) => Date.parse(`${s}T00:00:00Z`) / 86_400_000;

export const dashboardQuerySchema = z
  .object({
    range: z.enum(DASHBOARD_RANGES, { error: `range chỉ nhận: ${DASHBOARD_RANGES.join(', ')}` }).default('today'),
    from: dateParam('from'),
    to: dateParam('to'),
  })
  .superRefine((v, ctx) => {
    if (v.range !== 'custom') return;
    if (!v.from) ctx.addIssue({ code: 'custom', path: ['from'], message: 'Chọn ngày bắt đầu (from)' });
    if (!v.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'Chọn ngày kết thúc (to)' });
    // Ngày sai định dạng đã báo lỗi riêng: không so khoảng thời gian nữa
    if (!v.from || !v.to || !isRealDate(v.from) || !isRealDate(v.to)) return;
    const days = dayNumber(v.to) - dayNumber(v.from) + 1;
    if (days < 1) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to phải sau hoặc bằng from' });
    else if (days > MAX_CUSTOM_DAYS) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: `Khoảng thời gian tối đa ${MAX_CUSTOM_DAYS} ngày` });
    }
  });

// ---------------- M31: báo cáo doanh thu, khách hàng, điểm & voucher (UC-55..57, UC-59) ----------------
export const REPORT_GROUPS = ['TABLE', 'FNB', 'OTHER'];
export const EXPORT_SCOPES = ['REVENUE', 'SHIFTS', 'CUSTOMERS', 'CHURN', 'POINTS', 'VOUCHERS'];
const filterFields = {
  from: dateParam('from'),
  to: dateParam('to'),
  granularity: z.enum(['day', 'week', 'month'], { error: 'granularity chỉ nhận day, week hoặc month' }).default('day'),
  area: z.enum(['POCKET', 'CARAM', 'LOUNGE'], { error: 'area chỉ nhận POCKET, CARAM hoặc LOUNGE' }).optional(),
  shift: z.string().trim().min(1).max(50, 'Tên ca tối đa 50 ký tự').optional(),
};
// services: "TABLE,FNB" (chip dịch vụ); bỏ trống = tất cả
const servicesParam = z
  .string()
  .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
  .pipe(z.array(z.enum(REPORT_GROUPS, { error: `services chỉ nhận: ${REPORT_GROUPS.join(', ')}` })).min(1, 'Chọn ít nhất 1 nhóm dịch vụ'))
  .optional();
export const reportFilterQuerySchema = z.object({ ...filterFields, services: servicesParam });

export const exportSchema = z
  .object({
    format: z.enum(['xlsx', 'csv'], { error: 'format chỉ nhận xlsx hoặc csv' }),
    // TC-M31-10: không chọn phạm vi nào → lỗi
    scopes: z.array(z.enum(EXPORT_SCOPES, { error: `scopes chỉ nhận: ${EXPORT_SCOPES.join(', ')}` })).min(1, 'Chọn ít nhất 1 phạm vi dữ liệu'),
    filters: z
      .object({ ...filterFields, granularity: filterFields.granularity.optional(), services: z.array(z.enum(REPORT_GROUPS)).min(1).optional() })
      .strict()
      .default({}),
  })
  .strict();
export const exportIdParamsSchema = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã lượt xuất không hợp lệ') });
export const reportScheduleSchema = z
  .object({
    enabled: z.boolean({ error: 'enabled phải là true hoặc false' }),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ gửi có dạng HH:mm'),
    frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY'], { error: 'frequency chỉ nhận DAILY, WEEKLY hoặc MONTHLY' }),
    recipients: z.array(z.email({ error: 'Email người nhận không hợp lệ' })).max(10, 'Tối đa 10 người nhận'),
    format: z.enum(['xlsx', 'csv'], { error: 'format chỉ nhận xlsx hoặc csv' }),
    scopes: z.array(z.enum(EXPORT_SCOPES)).min(1, 'Chọn ít nhất 1 phạm vi dữ liệu'),
  })
  .strict()
  .refine((v) => !v.enabled || v.recipients.length > 0, { path: ['recipients'], message: 'Nhập ít nhất 1 email nhận báo cáo' });
