import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection campaignVouchers: hạn mức voucher theo từng campaign (tài liệu mục 7, UC-41, UC-46).
// remainingQuantity chỉ giảm bằng updateOne có điều kiện { remainingQuantity: { $gt: 0 } } (chống cấp vượt).
const nonNegativeInt = (v) => Number.isInteger(v) && v >= 0;

const campaignVoucherSchema = new mongoose.Schema(
  {
    campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'Campaign', required: true },
    voucherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Voucher', required: true },
    totalQuantity: { type: Number, required: true, validate: nonNegativeInt },
    claimedQuantity: { type: Number, default: 0, validate: nonNegativeInt },
    remainingQuantity: { type: Number, required: true, validate: nonNegativeInt },
  },
  { timestamps: true, collection: 'campaignVouchers' },
);

// Mỗi mẫu voucher chỉ phân bổ một lần trong một campaign
campaignVoucherSchema.index({ campaignId: 1, voucherId: 1 }, { unique: true });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
campaignVoucherSchema.plugin(tenantPlugin);

export const CampaignVoucher = mongoose.model('CampaignVoucher', campaignVoucherSchema);
