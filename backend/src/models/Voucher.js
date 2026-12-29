import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection vouchers: MẪU voucher (tài liệu mục 7, 7.3, UC-39).
// Phân biệt: vouchers (mẫu) / campaignVouchers (hạn mức theo chương trình) / customerVouchers (cấp cho từng khách).
export const DISCOUNT_TYPES = ['PERCENT', 'FIXED'];
// DRAFT: lưu nháp (không gắn được vào chiến dịch); ACTIVE: đang bật; INACTIVE: tạm dừng (M25, UC-39)
export const VOUCHER_STATUS = ['DRAFT', 'ACTIVE', 'INACTIVE'];
// Khu vực áp dụng (M25): rỗng = tất cả khu
export const VOUCHER_AREAS = ['POCKET', 'CARAM', 'LOUNGE'];
// Loại bàn áp dụng (28/12/2026): ghi chú cho khách và thu ngân. Rỗng = theo khu vực áp dụng.
export const VOUCHER_TABLE_TYPES = ['POCKET', 'LIBRE', 'CAROM3']; // bàn lỗ, bàn líp, bàn 3C
export const TABLE_TYPE_AREA = { POCKET: 'POCKET', LIBRE: 'CARAM', CAROM3: 'CARAM' };
export const STACKING_POLICIES = ['NONE', 'WITH_OTHERS'];

const integerOrNull = (v) => v === null || Number.isInteger(v);

const voucherSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    discountType: { type: String, enum: DISCOUNT_TYPES, required: true },
    // PERCENT: 1–100 (%); FIXED: số tiền VND > 0
    discountValue: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v > 0 },
    // Chỉ dùng với PERCENT; VND
    maxDiscountAmount: { type: Number, default: null, validate: integerOrNull },
    minInvoiceAmount: { type: Number, default: 0, validate: Number.isInteger },
    applicableCategories: { type: [String], default: [] },
    applicableAreas: { type: [String], default: [] },
    tableTypes: { type: [{ type: String, enum: VOUCHER_TABLE_TYPES }], default: [] },
    // Số ngày dùng kể từ khi khách nhận
    validDurationDays: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v > 0 },
    // Tiền tố mã voucher cấp cho khách: PKT50 → PKT50-XXXXXX. null = mã mặc định VC...
    codePrefix: { type: String, default: null, uppercase: true, trim: true },
    stackingPolicy: { type: String, enum: STACKING_POLICIES, default: 'NONE' },
    status: { type: String, enum: VOUCHER_STATUS, default: 'ACTIVE' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'vouchers' },
);

// Tiền tố không trùng giữa các mẫu (TC-M25-07)
voucherSchema.index({ codePrefix: 1 }, { unique: true, partialFilterExpression: { codePrefix: { $type: 'string' } } });
voucherSchema.index({ status: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
voucherSchema.plugin(tenantPlugin);

export const Voucher = mongoose.model('Voucher', voucherSchema);
