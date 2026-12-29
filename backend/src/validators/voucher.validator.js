import { z } from 'zod';
import { CUSTOMER_VOUCHER_STATUS } from '../models/CustomerVoucher.js';
import { POINT_CATEGORIES } from '../models/PointConfig.js';
import { DISCOUNT_TYPES, STACKING_POLICIES, TABLE_TYPE_AREA, VOUCHER_AREAS, VOUCHER_STATUS, VOUCHER_TABLE_TYPES } from '../models/Voucher.js';
import { paginationQuery } from './common.validator.js';

// UC-47: Khách xem kho voucher cá nhân. status bỏ trống = tất cả trạng thái.
export const myVouchersQuerySchema = z.object({
  ...paginationQuery,
  status: z
    .enum(CUSTOMER_VOUCHER_STATUS, { error: `status chỉ nhận: ${CUSTOMER_VOUCHER_STATUS.join(', ')}` })
    .optional(),
});

// Tra voucher đã phát theo mã (3–40 ký tự; chữ, số, - _ và # đầu tuỳ chọn)
export const voucherCodeParamsSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3, 'Mã voucher không hợp lệ')
    .max(40, 'Mã voucher không hợp lệ')
    .regex(/^#?[A-Za-z0-9_-]+$/, 'Mã voucher không hợp lệ'),
});

// OTP voucher: id voucher của khách; OTP đúng 6 chữ số
export const myVoucherIdParamsSchema = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã voucher không hợp lệ') });
export const voucherOtpParamsSchema = z.object({ otp: z.string().trim().regex(/^\d{6}$/, 'Mã OTP gồm 6 chữ số') });

// Gợi ý voucher (ô tìm nhanh): q = đoạn mã voucher, tên / mã / SĐT khách; 2–100 ký tự, tối đa 10 kết quả
export const searchVouchersQuerySchema = z.object({
  q: z
    .string({ error: 'Nhập từ khoá' })
    .trim()
    .min(2, 'Nhập ít nhất 2 ký tự')
    .max(100, 'Từ khoá tối đa 100 ký tự'),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});

// ---------------- M25: mẫu voucher (UC-39), quyền voucher.manage ----------------
export const TEMPLATE_TABS = ['all', ...VOUCHER_AREAS];
export const TEMPLATE_SORTS = ['newest', 'oldest', 'name'];
const objectId = (msg) => z.string().regex(/^[0-9a-f]{24}$/i, msg);
const intField = (name) => z.number({ error: `Nhập ${name}` }).int(`${name} phải là số nguyên`);

export const listTemplatesQuerySchema = z.object({
  ...paginationQuery,
  tab: z.enum(TEMPLATE_TABS, { error: `tab chỉ nhận: ${TEMPLATE_TABS.join(', ')}` }).default('all'),
  status: z.enum(VOUCHER_STATUS, { error: `status chỉ nhận: ${VOUCHER_STATUS.join(', ')}` }).optional(),
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
  sort: z.enum(TEMPLATE_SORTS, { error: `sort chỉ nhận: ${TEMPLATE_SORTS.join(', ')}` }).default('newest'),
});
export const templateIdParamsSchema = z.object({ id: objectId('Mã mẫu voucher không hợp lệ') });

const uniqueEnumArray = (values, label) =>
  z
    .array(z.enum(values, { error: `${label} chỉ nhận: ${values.join(', ')}` }), { error: `${label} phải là danh sách` })
    .refine((a) => new Set(a).size === a.length, `${label} bị trùng`)
    .default([]);

export const templateSchema = z
  .object({
    name: z.string({ error: 'Nhập tên mẫu voucher' }).trim().min(1, 'Nhập tên mẫu voucher').max(60, 'Tên mẫu tối đa 60 ký tự'),
    description: z.string().trim().max(500, 'Mô tả tối đa 500 ký tự').default(''),
    discountType: z.enum(DISCOUNT_TYPES, { error: 'Chọn loại chiết khấu PERCENT hoặc FIXED' }),
    discountValue: intField('giá trị giảm'),
    maxDiscountAmount: intField('giảm tối đa').nullable().default(null),
    minInvoiceAmount: intField('hóa đơn tối thiểu').min(0, 'Hóa đơn tối thiểu không được âm'),
    applicableCategories: uniqueEnumArray(POINT_CATEGORIES, 'Nhóm dịch vụ'),
    applicableAreas: uniqueEnumArray(VOUCHER_AREAS, 'Khu vực'),
    tableTypes: uniqueEnumArray(VOUCHER_TABLE_TYPES, 'Loại bàn'),
    validDurationDays: intField('thời hạn hiệu lực').min(1, 'Thời hạn hiệu lực phải lớn hơn 0 ngày').max(3650, 'Thời hạn tối đa 3650 ngày'),
    codePrefix: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,12}$/, 'Tiền tố gồm 2–12 chữ cái in hoa hoặc số')
      .nullable()
      .default(null),
    stackingPolicy: z.enum(STACKING_POLICIES, { error: 'stackingPolicy chỉ nhận NONE hoặc WITH_OTHERS' }).default('NONE'),
    // Lưu nháp → DRAFT; Lưu & Kích hoạt → ACTIVE
    status: z.enum(['DRAFT', 'ACTIVE'], { error: 'status chỉ nhận DRAFT hoặc ACTIVE' }).default('DRAFT'),
  })
  .strict()
  .superRefine((v, ctx) => {
    // Loại bàn phải khớp khu vực có bàn (bàn lỗ = Pocket; bàn líp, 3C = Carom), tránh ghi chú trái với điều kiện
    if (v.tableTypes.length) {
      const need = [...new Set(v.tableTypes.map((t) => TABLE_TYPE_AREA[t]))].sort().join();
      if (need !== v.applicableAreas.filter((a) => a !== 'LOUNGE').sort().join()) {
        ctx.addIssue({ code: 'custom', path: ['tableTypes'], message: 'Loại bàn không khớp với khu vực áp dụng' });
      }
    }
    // TC-M25-03/05: PERCENT 1–100 và bắt buộc trần giảm; FIXED > 0, không có trần
    if (v.discountType === 'PERCENT') {
      if (v.discountValue <= 0 || v.discountValue > 100) ctx.addIssue({ code: 'custom', path: ['discountValue'], message: 'Giảm theo % phải từ 1 đến 100' });
      if (v.maxDiscountAmount === null || v.maxDiscountAmount <= 0) ctx.addIssue({ code: 'custom', path: ['maxDiscountAmount'], message: 'Giảm theo % bắt buộc nhập "Giảm tối đa" lớn hơn 0' });
    } else {
      if (v.discountValue <= 0) ctx.addIssue({ code: 'custom', path: ['discountValue'], message: 'Giá trị giảm phải lớn hơn 0' });
      if (v.maxDiscountAmount !== null) ctx.addIssue({ code: 'custom', path: ['maxDiscountAmount'], message: 'Giảm cố định không áp dụng "Giảm tối đa"' });
    }
  });
// POST /vouchers/:id/redeem – xác nhận dùng voucher tại quầy; orderAmount (VND) để kiểm "HĐ tối thiểu" + tính tiền giảm
export const redeemVoucherParamsSchema = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'id voucher không hợp lệ') });
export const redeemVoucherSchema = z
  .object({
    orderAmount: z
      .number({ error: 'Số tiền hóa đơn phải là số' })
      .int('Số tiền hóa đơn là số nguyên (VND)')
      .min(0, 'Số tiền hóa đơn không được âm')
      .max(1_000_000_000, 'Số tiền hóa đơn quá lớn')
      .optional(),
  })
  .strict();
export const templateStatusSchema = z.object({ action: z.enum(['activate', 'pause'], { error: 'action chỉ nhận activate hoặc pause' }) });
