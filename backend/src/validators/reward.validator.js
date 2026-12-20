import { z } from 'zod';
import { paginationQuery } from './common.validator.js';

// UC-34: Khách xem danh sách phần thưởng. Tham số lạ trên query bị bỏ qua.
export const REWARD_SORTS = ['requiredPoints', '-requiredPoints', '-createdAt'];

const pointsParam = (name) =>
  z.coerce
    .number({ error: `${name} phải là số` })
    .int(`${name} phải là số nguyên`)
    .min(0, `${name} không được âm`)
    .optional();

export const listRewardsQuerySchema = z
  .object({
    ...paginationQuery,
    sort: z
      .enum(REWARD_SORTS, { error: `sort chỉ nhận: ${REWARD_SORTS.join(', ')}` })
      .default('requiredPoints'),
    // M13: tìm theo tên, lọc khoảng điểm (bao gồm 2 đầu), chỉ quà đủ điểm đổi
    q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
    minPoints: pointsParam('minPoints'),
    maxPoints: pointsParam('maxPoints'),
    affordable: z
      .enum(['true', 'false'], { error: 'affordable chỉ nhận true hoặc false' })
      .transform((v) => v === 'true')
      .optional(),
  })
  .refine((v) => v.minPoints === undefined || v.maxPoints === undefined || v.minPoints <= v.maxPoints, {
    path: ['maxPoints'],
    message: 'maxPoints phải lớn hơn hoặc bằng minPoints',
  });

// UC-36: POST /rewards/:id/redeem (body không cần; số điểm lấy từ DB)
export const rewardIdParamsSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã quà không hợp lệ'),
});

// "Quà của tôi": GET /me/redemptions?status=pending|completed|cancelled
export const myRedemptionsQuerySchema = z.object({
  ...paginationQuery,
  status: z
    .enum(['pending', 'completed', 'cancelled'], { error: 'status chỉ nhận pending, completed hoặc cancelled' })
    .optional(),
});

// ---------------- M29: quản lý quà tặng & lượt đổi ----------------
const CATEGORIES = ['TABLE_TIME', 'DRINK', 'ACCESSORY', 'CASH_VOUCHER', 'OTHER'];
export const STOCK_FILTERS = ['VISIBLE', 'LOW_STOCK', 'OUT_OF_STOCK', 'HIDDEN'];
export const REDEMPTION_FILTERS = ['PENDING', 'COMPLETED', 'CANCELLED', 'EXPIRED'];
const objectId = (msg) => z.string().regex(/^[0-9a-f]{24}$/i, msg);
const int = (label) => z.number({ error: `Nhập ${label}` }).int(`${label} phải là số nguyên`);

export const adminRewardsQuerySchema = z.object({
  ...paginationQuery,
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
  category: z.enum(CATEGORIES, { error: `category chỉ nhận: ${CATEGORIES.join(', ')}` }).optional(),
  stock: z.enum(STOCK_FILTERS, { error: `stock chỉ nhận: ${STOCK_FILTERS.join(', ')}` }).optional(),
});
export const adminRewardIdParamsSchema = z.object({ id: objectId('Mã quà không hợp lệ') });

// TC-M29-03/04: tên, số điểm > 0, tồn kho ≥ 0, hạn nhận ≥ 1 ngày
const rewardFields = {
  name: z.string({ error: 'Nhập tên quà tặng' }).trim().min(1, 'Nhập tên quà tặng').max(100, 'Tên quà tối đa 100 ký tự'),
  description: z.string().trim().max(1000, 'Mô tả tối đa 1000 ký tự').default(''),
  category: z.enum(CATEGORIES, { error: 'Chọn danh mục quà' }).default('OTHER'),
  imageUrl: z.url({ protocol: /^https$/, error: 'Đường dẫn ảnh không hợp lệ' }).nullable().default(null),
  imagePublicId: z.string().max(300).nullable().default(null),
  requiredPoints: int('số điểm đổi').min(1, 'Số điểm đổi phải lớn hơn 0').max(10_000_000, 'Số điểm đổi tối đa 10.000.000'),
  pickupDays: int('hạn nhận').min(1, 'Hạn nhận phải từ 1 ngày').max(365, 'Hạn nhận tối đa 365 ngày'),
  autoRefundOnExpiry: z.boolean().default(true),
  // null = không giới hạn; { count, period } = tối đa count lần mỗi ngày / tuần / tháng
  redeemLimit: z
    .object({
      count: int('số lần đổi').min(1, 'Số lần đổi phải từ 1').max(1000, 'Số lần đổi tối đa 1000'),
      period: z.enum(['DAY', 'WEEK', 'MONTH'], { error: 'Chu kỳ chỉ nhận DAY, WEEK hoặc MONTH' }),
    })
    .strict()
    .nullable()
    .default(null),
  visible: z.boolean().default(true),
};
export const createRewardSchema = z.object({ ...rewardFields, quantity: int('tồn kho').min(0, 'Tồn kho không được âm').max(1_000_000, 'Tồn kho tối đa 1.000.000') }).strict();
export const updateRewardSchema = z.object(rewardFields).strict();
export const visibilitySchema = z.object({ visible: z.boolean({ error: 'visible phải là true hoặc false' }) });
export const restockSchema = z.object({ quantity: int('số lượng nhập thêm').min(1, 'Số lượng nhập thêm phải lớn hơn 0').max(1_000_000, 'Tối đa 1.000.000') });
export const imageUploadSchema = z.object({ dataUrl: z.string({ error: 'Chọn ảnh' }).min(1, 'Chọn ảnh').max(6_000_000, 'Ảnh tối đa 3MB') });

export const redemptionsQuerySchema = z.object({
  ...paginationQuery,
  status: z.enum(REDEMPTION_FILTERS, { error: `status chỉ nhận: ${REDEMPTION_FILTERS.join(', ')}` }).optional(),
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
  rewardId: objectId('Mã quà không hợp lệ').optional(),
});
export const redemptionsExportQuerySchema = redemptionsQuerySchema.omit({ page: true, limit: true });
export const redemptionIdParamsSchema = z.object({ id: objectId('Mã lượt đổi không hợp lệ') });
export const redemptionCodeParamsSchema = z.object({ code: z.string().trim().regex(/^#?RED-\d{4}-\d{5}$/i, 'Mã nhận quà có dạng RED-2026-00001') });
export const cancelRedemptionSchema = z.object({
  reason: z.string({ error: 'Nhập lý do hủy' }).trim().min(5, 'Lý do hủy tối thiểu 5 ký tự').max(500, 'Lý do tối đa 500 ký tự'),
});
