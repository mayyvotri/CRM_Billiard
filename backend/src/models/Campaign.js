import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection campaigns: chương trình phát voucher (tài liệu mục 7, UC-40..UC-43).
// status chỉ là trạng thái lưu (DRAFT/PUBLISHED/CANCELLED). Trạng thái hiển thị
// UPCOMING/ACTIVE/SOLD_OUT/ENDED được tính theo giờ server (UC-42 bước 4), không lưu.
export const CAMPAIGN_STATUS = ['DRAFT', 'PUBLISHED', 'CANCELLED'];
export const CAMPAIGN_CLAIM_MODES = ['FREE', 'POINTS'];

// "Chiến dịch không thời hạn" (M27): noEndDate = true, claimEndAt lưu mốc xa này để mọi truy vấn
// theo claimEndAt của phía khách (M12) giữ nguyên; API trả claimEndAt = null.
export const NO_END_DATE = new Date('9999-12-31T23:59:59.000Z');
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7]; // 1 = Thứ 2 … 7 = Chủ nhật (giờ VN)

const flashDropSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: false },
    openTime: { type: String, default: null }, // "HH:mm" giờ VN
    closeTime: { type: String, default: null },
    weekdays: { type: [Number], default: [] },
  },
  { _id: false },
);

const positiveIntOrNull = (v) => v === null || (Number.isInteger(v) && v > 0);

const campaignSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // Mã chiến dịch (M27): nhập tay hoặc tự sinh CMP-<năm>-<nnn>
    code: { type: String, default: null, uppercase: true, trim: true },
    description: { type: String, default: '' },
    bannerUrl: { type: String, default: null },
    campaignType: { type: String, default: 'GENERAL', trim: true },
    claimMode: { type: String, enum: CAMPAIGN_CLAIM_MODES, required: true },
    // Chỉ dùng khi claimMode = POINTS; FREE luôn 0
    pointsRequired: { type: Number, default: 0, validate: (v) => Number.isInteger(v) && v >= 0 },
    // announceAt ≤ claimStartAt < claimEndAt (UC-42)
    // Bản nháp (DRAFT) có thể chưa có thời gian; khi công bố bắt buộc đủ (kiểm tra ở service)
    announceAt: { type: Date, default: null },
    claimStartAt: { type: Date, default: null },
    claimEndAt: { type: Date, default: null },
    noEndDate: { type: Boolean, default: false },
    // Khung giờ vàng (Flash Drop): chỉ nhận voucher trong giờ mở–đóng của các ngày được chọn
    flashDrop: { type: flashDropSchema, default: () => ({}) },
    // Mẫu voucher + tổng số lượng chọn ở wizard (lưu cả khi còn nháp); khi công bố sinh campaignVouchers
    voucherId: { type: mongoose.Schema.Types.ObjectId, ref: 'Voucher', default: null },
    totalQuantity: { type: Number, default: null, validate: positiveIntOrNull },
    publishedAt: { type: Date, default: null },
    // Đối tượng (M31 kích cầu churn): ALL = mọi hội viên; CUSTOMER_LIST = chỉ các khách trong targetCustomerIds
    audience: { type: String, enum: ['ALL', 'CUSTOMER_LIST'], default: 'ALL' },
    targetCustomerIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'Customer', default: [] },
    // M28: tạm dừng phát hành (khách không nhận được, voucher đã nhận vẫn dùng) / đóng chiến dịch ngay
    paused: { type: Boolean, default: false },
    pausedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    maxClaimsPerCustomer: { type: Number, default: 1, validate: (v) => Number.isInteger(v) && v > 0 },
    monthlyCapPerCustomer: { type: Number, default: null, validate: positiveIntOrNull },
    status: { type: String, enum: CAMPAIGN_STATUS, default: 'DRAFT' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'campaigns' },
);

// Danh sách cho khách: PUBLISHED, đã tới announceAt, chưa hết claimEndAt
campaignSchema.index({ status: 1, announceAt: 1, claimEndAt: 1 });

campaignSchema.index({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
campaignSchema.plugin(tenantPlugin);

export const Campaign = mongoose.model('Campaign', campaignSchema);
