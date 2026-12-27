import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection lateRequests: xin đến trễ (28/12/2026).
// - Trễ tối đa 2 tiếng: gửi là APPROVED luôn (có phép), quản lý chỉ xếp người ở lại hỗ trợ.
// - Trễ hơn 2 tiếng: PENDING chờ quản lý duyệt → APPROVED / REJECTED; tới giờ xin mà chưa duyệt, hoặc đã vào ca → EXPIRED.
// - CANCELLED: người xin rút đơn / không còn ca đó.
// cover = người ca trước ở lại (chỉ nhận thông báo, không phải xác nhận). Không xoá (giữ lịch sử).
export const LATE_REQUEST_STATUS = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED'];
const ref = (name) => ({ type: mongoose.Schema.Types.ObjectId, ref: name, default: null });

const coverSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    shiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shift', required: true }, // ca của người ở lại
    assignedBy: ref('User'),
    assignedAt: { type: Date, required: true },
  },
  { _id: false },
);

const lateRequestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    shiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shift', required: true },
    // Chép lại ca lúc gửi (xem lịch sử vẫn đúng dù ca bị sửa sau này)
    shiftName: { type: String, required: true },
    startAt: { type: Date, required: true },
    endAt: { type: Date, default: null }, // null = tới hết khách
    positionName: { type: String, default: null },
    arriveAt: { type: Date, required: true }, // giờ xin đến
    reason: { type: String, trim: true, required: true, maxlength: 300 },
    urgent: { type: Boolean, default: false }, // "Báo gấp": gửi khi còn dưới 6 tiếng
    status: { type: String, enum: LATE_REQUEST_STATUS, required: true },
    open: { type: Boolean, default: true }, // còn theo dõi: chưa đến, chưa bị từ chối / rút
    cover: { type: coverSchema, default: null },
    escalatedAt: { type: Date, default: null }, // quản lý ca trước không xếp được người → chuyển quản lý ca này
    escalateNote: { type: String, trim: true, maxlength: 300, default: null },
    settledAt: { type: Date, default: null }, // quản lý tự sắp xếp / chấp nhận thiếu người, không cần ai ở lại
    settleNote: { type: String, trim: true, maxlength: 300, default: null },
    reviewedBy: ref('User'),
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, trim: true, maxlength: 300, default: null },
    arrivedAt: { type: Date, default: null }, // lúc vào ca thật
    overdueAt: { type: Date, default: null }, // đã báo quản lý là quá giờ xin mà chưa đến
  },
  { timestamps: true, collection: 'lateRequests' },
);

// Mỗi ca chỉ 1 đơn đang theo dõi (gửi 2 lần cùng lúc chỉ 1 lần được)
lateRequestSchema.index({ userId: 1, shiftId: 1 }, { unique: true, partialFilterExpression: { open: true }, name: 'one_open_late_per_shift' });
lateRequestSchema.index({ open: 1, startAt: 1 });
lateRequestSchema.index({ userId: 1, createdAt: -1 });
lateRequestSchema.index({ 'cover.userId': 1, 'cover.shiftId': 1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
lateRequestSchema.plugin(tenantPlugin);

export const LateRequest = mongoose.model('LateRequest', lateRequestSchema);
