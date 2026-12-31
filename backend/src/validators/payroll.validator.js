import { z } from 'zod';

// Lương theo giờ (Đợt 5). Tiền = số nguyên VND.
const objectIdRe = /^[a-f\d]{24}$/i;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày có dạng YYYY-MM-DD');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ có dạng HH:mm');
const rate = (label) =>
  z
    .number({ error: `Nhập ${label}` })
    .int(`${label} là số nguyên (đồng)`)
    .min(1000, `${label} tối thiểu 1.000đ/giờ`)
    .max(1_000_000, `${label} tối đa 1.000.000đ/giờ`);

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Tháng có dạng YYYY-MM');
export const monthQuerySchema = z.object({ month: month.optional() });
export const userParamsSchema = z.object({ userId: z.string().regex(objectIdRe, 'Mã nhân viên không hợp lệ') });
export const wageSchema = z
  .object({ hourlyRate: rate('Mức lương cơ bản'), overtimeRate: rate('Lương tăng ca').nullable().optional(), nightShift: z.boolean().optional(), effectiveFrom: day.optional() })
  .strict();
export const storeRatesSchema = z
  .object({ eveningRate: rate('Mức ca tối thường'), nightStart: hhmm.optional(), nightEnd: hhmm.optional(), effectiveFrom: day.optional() })
  .strict();
// Mức tăng ca chung cho mọi nhân viên; null = tính như giờ thường
export const defaultOvertimeSchema = z.object({ rate: rate('Lương tăng ca').nullable(), effectiveFrom: day.optional() }).strict();
// Bảng chốt lương tháng (30/12/2026)
const amount = z.number({ error: 'Nhập số tiền' }).int('Số tiền là số nguyên (đồng)').min(0, 'Số tiền không được âm').max(100_000_000, 'Số tiền tối đa 100.000.000đ').optional();
export const entrySchema = z
  .object({
    month, bonusExtra: amount, penalty: amount, shortage: amount, shirtHold: amount, shirtReturn: amount, advance: amount,
    note: z.string().trim().max(200, 'Ghi chú tối đa 200 ký tự').optional(),
  })
  .strict();
export const overtimeRateSchema = z.object({ attendanceId: z.string().regex(objectIdRe, 'Mã lượt chấm công không hợp lệ'), rate: rate('Giá tăng ca').nullable() }).strict();
export const closeSchema = z.object({ month, closed: z.boolean() }).strict();
export const closeDaySchema = z.object({ day: z.number().int().min(1, 'Ngày từ 1 đến 28').max(28, 'Ngày từ 1 đến 28').nullable(), month: month.optional() }).strict();
