import { z } from 'zod';

// Chấm công: quét mã QR, xem công của mình, bảng công theo ngày.
export const scanSchema = z.object({
  token: z.string({ error: 'Thiếu mã chấm công' }).trim().min(1, 'Thiếu mã chấm công').max(200, 'Đây không phải mã chấm công'),
  action: z.enum(['IN', 'OUT'], { error: 'action chỉ nhận IN (vào ca) hoặc OUT (tan ca)' }),
});

export const myMonthQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month có dạng YYYY-MM').optional(),
});

export const dayBoardQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date có dạng YYYY-MM-DD').optional(),
});
