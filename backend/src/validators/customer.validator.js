import { z } from 'zod';
import { FAVORITE_GAMES } from '../models/Customer.js';
import { normalizePhone } from '../utils/phone.js';

// UC-12: Tạo hồ sơ khách hàng tại quầy.
// Chỉ nhận các trường được phép; trường lạ (pointBalance, status, customerCode...) bị bỏ qua.
export const createCustomerSchema = z.object({
  // Không bắt buộc (27/12/2026): tạo khách chỉ cần SĐT, bỏ trống thì hồ sơ mang tên "Khách <3 số cuối>"
  fullName: z
    .string({ error: 'Họ tên phải là chữ' })
    .trim()
    .min(2, 'Họ tên tối thiểu 2 ký tự')
    .max(100, 'Họ tên tối đa 100 ký tự')
    .optional(),
  phone: z
    .string({ error: 'Số điện thoại là bắt buộc' })
    .transform((value, ctx) => {
      const phone = normalizePhone(value);
      if (!phone) {
        ctx.addIssue({ code: 'custom', message: 'Số điện thoại không hợp lệ' });
        return z.NEVER;
      }
      return phone;
    }),
  birthday: z.iso
    // abort: sai định dạng thì dừng, không chạy tiếp refine (tránh báo 2 lỗi cho 1 trường)
    .date({ error: 'Ngày sinh phải có dạng YYYY-MM-DD', abort: true })
    .refine((d) => new Date(d) <= new Date(), 'Ngày sinh không được ở tương lai')
    .optional(),
  note: z.string().trim().max(500, 'Ghi chú tối đa 500 ký tự').optional(),
  // Sở thích bộ môn (M19): POCKET / CARAM / BOTH, tuỳ chọn
  favoriteGame: z
    .enum(FAVORITE_GAMES, { error: `favoriteGame chỉ nhận: ${FAVORITE_GAMES.join(', ')}` })
    .optional(),
});

// ---- UC-10 / UC-11: GET /customers (danh sách, tìm, lọc) ----

export const CUSTOMER_TABS = ['all', 'activated', 'unactivated', 'merged', 'anonymized'];
export const CUSTOMER_SORTS = ['-createdAt', 'createdAt', 'fullName', '-fullName', 'pointBalance', '-pointBalance', 'totalSpent', '-totalSpent'];
export const CREATED_WITHIN_DAYS = [7, 30, 90];
export const LIST_LIMITS = [20, 50, 100];

const pointsParam = (name) =>
  z.coerce.number({ error: `${name} phải là số` }).int(`${name} phải là số nguyên`).min(0, `${name} không được âm`).optional();

export const listCustomersQuerySchema = z
  .object({
    page: z.coerce.number({ error: 'page phải là số' }).int('page phải là số nguyên').min(1, 'page tối thiểu là 1').default(1),
    limit: z.coerce
      .number({ error: 'limit phải là số' })
      .refine((v) => LIST_LIMITS.includes(v), `limit chỉ nhận: ${LIST_LIMITS.join(', ')}`)
      .default(20),
    // SĐT (đầy đủ / một phần), tên (có dấu / không dấu), mã KH
    q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
    tab: z.enum(CUSTOMER_TABS, { error: `tab chỉ nhận: ${CUSTOMER_TABS.join(', ')}` }).default('all'),
    sort: z.enum(CUSTOMER_SORTS, { error: `sort chỉ nhận: ${CUSTOMER_SORTS.join(', ')}` }).default('-createdAt'),
    minPoints: pointsParam('minPoints'),
    maxPoints: pointsParam('maxPoints'),
    createdWithinDays: z.coerce
      .number({ error: 'createdWithinDays phải là số' })
      .refine((v) => CREATED_WITHIN_DAYS.includes(v), `createdWithinDays chỉ nhận: ${CREATED_WITHIN_DAYS.join(', ')}`)
      .optional(),
  })
  .refine((v) => v.minPoints === undefined || v.maxPoints === undefined || v.minPoints <= v.maxPoints, {
    path: ['maxPoints'],
    message: 'maxPoints phải lớn hơn hoặc bằng minPoints',
  });

// ---- M20: chi tiết khách (UC-13, UC-14, UC-16, UC-30, UC-61, UC-76, khoá tích điểm) ----

const objectId = (msg) => z.string().regex(/^[0-9a-f]{24}$/i, msg);
export const customerIdParamsSchema = z.object({ id: objectId('Mã khách hàng không hợp lệ') });

const pageQuery = (defLimit) => ({
  page: z.coerce.number({ error: 'page phải là số' }).int('page phải là số nguyên').min(1, 'page tối thiểu là 1').default(1),
  limit: z.coerce
    .number({ error: 'limit phải là số' })
    .int('limit phải là số nguyên')
    .min(1, 'limit tối thiểu là 1')
    .max(50, 'limit tối đa là 50')
    .default(defLimit),
});

// UC-13: chỉ các trường hành chính; trường lạ (pointBalance, totalSpent, status...) bị bỏ qua (TC-M20-04)
export const updateCustomerSchema = z.object({
  fullName: createCustomerSchema.shape.fullName.optional(),
  phone: createCustomerSchema.shape.phone.optional(),
  birthday: z.iso
    .date({ error: 'Ngày sinh phải có dạng YYYY-MM-DD', abort: true })
    .refine((d) => new Date(d) <= new Date(), 'Ngày sinh không được ở tương lai')
    .nullable()
    .optional(),
  note: z.string().trim().max(500, 'Ghi chú tối đa 500 ký tự').optional(),
  favoriteGame: z
    .enum(FAVORITE_GAMES, { error: `favoriteGame chỉ nhận: ${FAVORITE_GAMES.join(', ')}` })
    .nullable()
    .optional(),
});

// UC-60: mở tài khoản đăng nhập / đặt lại mật khẩu cho khách tại quầy
export const resetCustomerPasswordSchema = z.object({
  linkAccount: z.boolean({ error: 'linkAccount phải là true hoặc false' }).optional(),
});

export const POINT_TX_TYPES = ['EARN', 'REDEEM', 'CLAIM_VOUCHER', 'REVERSAL', 'REDEEM_REFUND', 'ADJUSTMENT', 'MERGE_IN', 'MERGE_OUT'];
export const customerPointTxQuerySchema = z.object({
  ...pageQuery(10),
  type: z.enum(POINT_TX_TYPES, { error: `type chỉ nhận: ${POINT_TX_TYPES.join(', ')}` }).optional(),
});

export const CV_STATUSES = ['AVAILABLE', 'RESERVED', 'REDEEMED', 'EXPIRED', 'CANCELLED'];
export const customerVouchersQuerySchema = z.object({
  ...pageQuery(10),
  status: z.enum(CV_STATUSES, { error: `status chỉ nhận: ${CV_STATUSES.join(', ')}` }).optional(),
});
export const customerRedemptionsQuerySchema = z.object(pageQuery(10));

// UC-30
export const ADJUST_REASON_TYPES = ['INCIDENT', 'PROMOTION', 'CORRECTION', 'RECONCILIATION', 'OTHER'];
export const adjustPointsSchema = z.object({
  direction: z.enum(['PLUS', 'MINUS'], { error: 'direction chỉ nhận PLUS hoặc MINUS' }),
  points: z
    .number({ error: 'Số điểm phải là số' })
    .int('Số điểm phải là số nguyên')
    .min(1, 'Số điểm phải lớn hơn 0')
    .max(1_000_000, 'Số điểm tối đa 1.000.000'),
  reasonType: z.enum(ADJUST_REASON_TYPES, { error: `reasonType chỉ nhận: ${ADJUST_REASON_TYPES.join(', ')}` }),
  reason: z.string({ error: 'Lý do là bắt buộc' }).trim().min(5, 'Lý do tối thiểu 5 ký tự').max(500, 'Lý do tối đa 500 ký tự'),
});

// Khoá / mở khoá tích điểm: khoá bắt buộc lý do
export const pointsLockSchema = z
  .object({
    locked: z.boolean({ error: 'locked phải là true hoặc false' }),
    reason: z.string().trim().max(500, 'Lý do tối đa 500 ký tự').default(''),
  })
  .refine((v) => !v.locked || v.reason.length >= 5, { path: ['reason'], message: 'Nhập lý do khoá (tối thiểu 5 ký tự)' });

// UC-76
export const assignVoucherSchema = z.object({ voucherId: objectId('Mã mẫu voucher không hợp lệ') });

// Màn "Tích & Đổi điểm" (UC-36 tại quầy): chủ quán / nhân viên đổi quà hộ khách. Số điểm lấy từ DB, không nhận từ client.
export const counterRedeemSchema = z.object({ rewardId: objectId('Mã quà không hợp lệ') });

// UC-61
export const mergeCustomersSchema = z
  .object({
    primaryId: objectId('Mã hồ sơ chính không hợp lệ'),
    secondaryId: objectId('Mã hồ sơ phụ không hợp lệ'),
    reason: z.string({ error: 'Lý do là bắt buộc' }).trim().min(5, 'Lý do tối thiểu 5 ký tự').max(500, 'Lý do tối đa 500 ký tự'),
    confirmCode: z.string({ error: 'Nhập mã hồ sơ chính để xác nhận' }).trim().min(1, 'Nhập mã hồ sơ chính để xác nhận'),
  })
  .refine((v) => v.primaryId.toLowerCase() !== v.secondaryId.toLowerCase(), {
    path: ['secondaryId'],
    message: 'Hồ sơ phụ phải khác hồ sơ chính',
  });
