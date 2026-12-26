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

export const monthQuerySchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Tháng có dạng YYYY-MM').optional() });
export const userParamsSchema = z.object({ userId: z.string().regex(objectIdRe, 'Mã nhân viên không hợp lệ') });
export const wageSchema = z
  .object({ hourlyRate: rate('Lương theo giờ'), nightShift: z.boolean().optional(), effectiveFrom: day.optional() })
  .strict();
export const storeRatesSchema = z
  .object({ eveningRate: rate('Mức ca tối thường'), nightStart: hhmm.optional(), nightEnd: hhmm.optional(), effectiveFrom: day.optional() })
  .strict();
