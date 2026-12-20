import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection campaignClaims: lượt nhận voucher của từng khách trong campaign (tài liệu mục 7, UC-46).
// claimSeq chạy 1..maxClaimsPerCustomer. Hai request đồng thời của cùng khách sẽ cùng tính ra
// một claimSeq → unique index chặn request thứ hai (không vượt giới hạn mỗi khách).
const campaignClaimSchema = new mongoose.Schema(
  {
    campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'Campaign', required: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    claimSeq: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v > 0 },
    customerVoucherId: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomerVoucher', default: null },
    claimedAt: { type: Date, required: true },
  },
  { timestamps: false, collection: 'campaignClaims' },
);

campaignClaimSchema.index({ campaignId: 1, customerId: 1, claimSeq: 1 }, { unique: true });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
campaignClaimSchema.plugin(tenantPlugin);

export const CampaignClaim = mongoose.model('CampaignClaim', campaignClaimSchema);
