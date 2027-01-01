import { z } from 'zod';
import { paginationQuery } from './common.validator.js';

// UC-29 (phía khách): ví điểm của chính mình.

// GET /me/points/summary?year=2026 (year mặc định = năm hiện tại theo giờ VN, xử lý ở service)
export const pointSummaryQuerySchema = z.object({
  year: z.coerce
    .number({ error: 'year phải là số' })
    .int('year phải là số nguyên')
    .min(2000, 'year không hợp lệ')
    .max(2100, 'year không hợp lệ')
    .optional(),
});

// POST /me/points/claim: mã trong QR tích điểm ở quầy
export const claimEarnQrSchema = z.object({ code: z.string({ error: 'Thiếu mã QR' }).regex(/^[A-Za-z0-9_-]{16,64}$/, 'Mã QR không hợp lệ') });

// GET /me/points/transactions?page&limit&direction&month&q
export const pointTransactionsQuerySchema = z.object({
  ...paginationQuery,
  direction: z.enum(['plus', 'minus'], { error: 'direction chỉ nhận plus hoặc minus' }).optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month phải có dạng YYYY-MM')
    .optional(),
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
});
