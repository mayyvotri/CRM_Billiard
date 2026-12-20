import { z } from 'zod';

// Màn quản trị hệ thống (ADMIN)

export const auditLogsQuerySchema = z
  .object({
    page: z.coerce.number({ error: 'page phải là số' }).int('page phải là số nguyên').min(1, 'page tối thiểu là 1').default(1),
    limit: z.coerce.number({ error: 'limit phải là số' }).int('limit phải là số nguyên').min(1).max(100, 'limit tối đa là 100').default(20),
    action: z.string().trim().regex(/^[A-Z_]{2,60}$/, 'action không hợp lệ').optional(),
    from: z.coerce.date({ error: 'from phải là ngày ISO 8601' }).optional(),
    to: z.coerce.date({ error: 'to phải là ngày ISO 8601' }).optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'to phải sau from' });

export const storeOverviewQuerySchema = z.object({
  months: z.coerce.number({ error: 'months phải là số' }).int('months phải là số nguyên').min(1, 'months tối thiểu 1').max(24, 'months tối đa 24').default(6),
});

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Mã không hợp lệ');

export const listAlertsQuerySchema = z.object({
  page: z.coerce.number({ error: 'page phải là số' }).int().min(1).default(1),
  limit: z.coerce.number({ error: 'limit phải là số' }).int().min(1).max(100, 'limit tối đa là 100').default(20),
  status: z.enum(['OPEN', 'RESOLVED'], { error: 'status chỉ nhận: OPEN, RESOLVED' }).default('OPEN'),
  storeId: objectId.optional(),
});
export const alertIdParamsSchema = z.object({ id: objectId });
export const resolveAlertSchema = z.object({ note: z.string().trim().max(500, 'Ghi chú tối đa 500 ký tự').optional() });

const intIn = (label, min, max) =>
  z.number({ error: `${label} phải là số` }).int(`${label} phải là số nguyên`).min(min, `${label} tối thiểu ${min}`).max(max, `${label} tối đa ${max}`);
export const alertSettingsSchema = z.object({
  pointsSpikeMultiplier: z.number({ error: 'Hệ số phải là số' }).min(1.5, 'Hệ số tối thiểu 1,5').max(20, 'Hệ số tối đa 20'),
  pointsSpikeMinPoints: intIn('Điểm tối thiểu', 0, 10_000_000),
  adjustmentsMaxCount: intIn('Số lần điều chỉnh', 1, 10_000),
  adjustmentsMaxPoints: intIn('Số điểm điều chỉnh', 1, 100_000_000),
  refundRateMaxPercent: intIn('Tỷ lệ hoàn tiền', 1, 100),
  loginLockoutEnabled: z.boolean({ error: 'loginLockoutEnabled phải là true/false' }),
});
