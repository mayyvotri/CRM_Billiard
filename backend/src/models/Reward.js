import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection rewards: danh mục quà đổi bằng điểm (tài liệu mục 7, UC-33..UC-36).
// remainingQuantity chỉ thay đổi bằng $inc có điều kiện (UC-35, UC-36), không ghi đè trực tiếp.
// ACTIVE = đang hiển thị trên app khách (M13); INACTIVE = tạm ẩn (M29)
export const REWARD_STATUS = ['ACTIVE', 'INACTIVE'];
// Chu kỳ giới hạn số lần đổi của mỗi khách (giờ VN: ngày từ 00:00, tuần từ thứ Hai, tháng từ ngày 1)
export const LIMIT_PERIODS = ['DAY', 'WEEK', 'MONTH'];
// Danh mục quà (M29)
export const REWARD_CATEGORIES = ['TABLE_TIME', 'DRINK', 'ACCESSORY', 'CASH_VOUCHER', 'OTHER'];

const nonNegativeInt = (v) => Number.isInteger(v) && v >= 0;

const rewardSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    imageUrl: { type: String, default: null },
    // public_id trên Cloudinary (để thay / xoá ảnh)
    imagePublicId: { type: String, default: null },
    category: { type: String, enum: REWARD_CATEGORIES, default: 'OTHER' },
    // UC-66: quá hạn nhận → tự hoàn điểm cho khách
    autoRefundOnExpiry: { type: Boolean, default: true },
    // Mỗi khách đổi tối đa limitCount lần mỗi limitPeriod; null = không giới hạn (Boss sửa được).
    // Ngoài ra luôn áp dụng: khách đang giữ quà này chưa nhận (PENDING còn hạn) thì không đổi thêm.
    limitCount: { type: Number, default: null, validate: (v) => v === null || (Number.isInteger(v) && v >= 1) },
    limitPeriod: { type: String, enum: LIMIT_PERIODS, default: 'MONTH' },
    requiredPoints: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v > 0 },
    quantity: { type: Number, required: true, validate: nonNegativeInt },
    remainingQuantity: { type: Number, required: true, validate: nonNegativeInt },
    // null = không giới hạn thời gian
    startAt: { type: Date, default: null },
    endAt: { type: Date, default: null },
    conditions: { type: String, default: '' },
    // Số ngày khách được đến quầy nhận quà sau khi đổi (UC-66, mặc định 7)
    pickupDays: { type: Number, default: 7, validate: (v) => Number.isInteger(v) && v >= 1 && v <= 365 },
    status: { type: String, enum: REWARD_STATUS, default: 'ACTIVE' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'rewards' },
);

// Danh sách quà cho khách: lọc ACTIVE, sắp theo điểm
rewardSchema.index({ status: 1, requiredPoints: 1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
rewardSchema.plugin(tenantPlugin);

export const Reward = mongoose.model('Reward', rewardSchema);
