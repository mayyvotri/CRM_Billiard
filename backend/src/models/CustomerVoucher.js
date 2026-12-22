import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection customerVouchers: voucher đã cấp cho từng khách (tài liệu mục 7, 7.1, 7.3, UC-44..UC-50).
// AVAILABLE → RESERVED/REDEEMED phải dùng update có điều kiện (chống race), không sửa tự do.
// LOCKED: Boss khóa tạm (không hoàn điểm, mở khóa lại được – M28, UC-49); khóa kèm hoàn điểm → CANCELLED (vĩnh viễn)
export const CUSTOMER_VOUCHER_STATUS = ['AVAILABLE', 'RESERVED', 'REDEEMED', 'EXPIRED', 'CANCELLED', 'LOCKED'];
export const LOCK_REASON_TYPES = ['FRAUD', 'CUSTOMER_REQUEST', 'WRONG_ISSUANCE', 'OTHER'];

const lockEventSchema = new mongoose.Schema(
  {
    action: { type: String, enum: ['LOCK', 'UNLOCK'], required: true },
    at: { type: Date, required: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reasonType: { type: String, enum: [...LOCK_REASON_TYPES, null], default: null },
    note: { type: String, default: '' },
    refundedPoints: { type: Number, default: 0 },
  },
  { _id: false },
);
export const CLAIM_MODES = ['FREE', 'POINTS'];

const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });

const customerVoucherSchema = new mongoose.Schema(
  {
    voucherCode: { type: String, required: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    voucherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Voucher', required: true },
    // null = voucher tặng trực tiếp / sinh nhật, không qua campaign
    campaignId: ref('Campaign'),
    claimMode: { type: String, enum: CLAIM_MODES, default: 'FREE' },
    pointsUsed: { type: Number, default: 0, validate: Number.isInteger },
    status: { type: String, enum: CUSTOMER_VOUCHER_STATUS, default: 'AVAILABLE' },
    issuedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    // Dùng tại quầy (quét QR / OTP): số tiền hoá đơn thu ngân nhập + tiền giảm (null = không nhập số tiền)
    usedOrderAmount: { type: Number, default: null },
    usedDiscountAmount: { type: Number, default: null },
    usedInvoiceId: ref('Invoice'),
    verifiedBy: ref('User'),
    reservedInvoiceId: ref('Invoice'),
    reservedAt: { type: Date, default: null },
    // M28: khóa / hủy bởi Boss (lần khóa gần nhất) + lịch sử khóa / mở khóa
    lockedAt: { type: Date, default: null },
    lockedBy: ref('User'),
    lockReasonType: { type: String, enum: [...LOCK_REASON_TYPES, null], default: null },
    lockNote: { type: String, default: '' },
    refundedPoints: { type: Number, default: 0 },
    lockHistory: { type: [lockEventSchema], default: [] },
    // Mã OTP 6 số khách đưa thu ngân (thay cho quét QR). Chỉ lưu HMAC, sống ngắn; dùng xong / hết hạn thì xoá.
    otpHash: { type: String, default: null },
    otpExpiresAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'customerVouchers' },
);

// Index bắt buộc (mục 7.1)
customerVoucherSchema.index({ voucherCode: 1 }, { unique: true });
customerVoucherSchema.index({ customerId: 1, status: 1 });
customerVoucherSchema.index({ status: 1, expiresAt: 1 });
customerVoucherSchema.index({ campaignId: 1, issuedAt: -1 });
// OTP không trùng trong cùng quán (chỉ tính bản ghi đang giữ OTP)
customerVoucherSchema.index({ storeId: 1, otpHash: 1 }, { unique: true, partialFilterExpression: { otpHash: { $type: 'string' } } });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
customerVoucherSchema.plugin(tenantPlugin);

export const CustomerVoucher = mongoose.model('CustomerVoucher', customerVoucherSchema);
