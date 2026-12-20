import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection rewardRedemptions: lượt khách đổi điểm lấy quà (tài liệu mục 7, 7.1, UC-36..UC-38, UC-66).
// PENDING → COMPLETED (Staff trao quà, UC-37) | CANCELLED (huỷ + hoàn điểm, UC-38) | EXPIRED (quá hạn, UC-66).
// Đổi trạng thái luôn bằng update có điều kiện { status: 'PENDING' } để không xử lý hai lần.
export const REDEMPTION_STATUS = ['PENDING', 'COMPLETED', 'CANCELLED', 'EXPIRED'];

const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });

const rewardRedemptionSchema = new mongoose.Schema(
  {
    // RED-<năm>-<số thứ tự 5 chữ số>, dùng làm nội dung QR nhận quà
    redemptionCode: { type: String, required: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    rewardId: { type: mongoose.Schema.Types.ObjectId, ref: 'Reward', required: true },
    pointsUsed: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v > 0 },
    status: { type: String, enum: REDEMPTION_STATUS, default: 'PENDING' },
    // Hạn nhận quà tại quầy: 23:59:59 giờ VN của ngày đổi + reward.pickupDays
    pickupDeadline: { type: Date, required: true },
    verifiedBy: ref('User'),
    verifiedAt: { type: Date, default: null },
    cancelReason: { type: String, default: '' },
    cancelledBy: ref('User'),
    cancelledAt: { type: Date, default: null },
    // Số điểm đã hoàn khi huỷ/hết hạn (0 = không hoàn)
    refundedPoints: { type: Number, default: 0, validate: (v) => Number.isInteger(v) && v >= 0 },
    // UC-66: hết hạn do job hệ thống xử lý
    expiredAt: { type: Date, default: null },
    autoProcessed: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'rewardRedemptions' },
);

// Index bắt buộc (mục 7.1)
rewardRedemptionSchema.index({ redemptionCode: 1 }, { unique: true });
rewardRedemptionSchema.index({ status: 1, pickupDeadline: 1 });
// "Quà của tôi": theo khách, mới nhất trước
rewardRedemptionSchema.index({ customerId: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
rewardRedemptionSchema.plugin(tenantPlugin);

export const RewardRedemption = mongoose.model('RewardRedemption', rewardRedemptionSchema);
