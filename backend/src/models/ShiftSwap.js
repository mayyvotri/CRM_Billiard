import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection shiftSwaps: yêu cầu đổi ca giữa 2 nhân viên (26/12/2026).
// targetShift = null: NHƯỜNG ca (29/12/2026) – người kia làm thay, không đưa lại ca nào.
// Lịch tuần chưa chốt: WAITING_TARGET → người kia đồng ý → APPROVED luôn (01/01/2027), trừ khi có người thành 2 ca trong ngày.
// Lịch tuần đã chốt: WAITING_TARGET chờ người kia đồng ý → WAITING_MANAGER chờ quản lý duyệt → APPROVED (lịch đổi).
// DECLINED người kia không đồng ý · REJECTED quản lý từ chối · CANCELLED người gửi huỷ / lịch đã thay đổi · EXPIRED quá hạn duyệt.
// Mọi trạng thái khác APPROVED: lịch giữ nguyên. Không xoá (giữ lịch sử).
export const SHIFT_SWAP_STATUS = ['WAITING_TARGET', 'WAITING_MANAGER', 'APPROVED', 'DECLINED', 'REJECTED', 'CANCELLED', 'EXPIRED'];

// Chép lại ca lúc gửi: xem lịch sử vẫn đúng dù ca bị sửa / xoá sau này
const shiftSnapshot = new mongoose.Schema(
  {
    shiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shift', required: true },
    name: { type: String, required: true },
    startAt: { type: Date, required: true },
    endAt: { type: Date, default: null }, // null = tới hết khách
    positionName: { type: String, default: null },
  },
  { _id: false },
);

const shiftSwapSchema = new mongoose.Schema(
  {
    requesterId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    targetId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    requesterShift: { type: shiftSnapshot, required: true }, // ca của người gửi
    targetShift: { type: shiftSnapshot, default: null }, // ca của người kia; null = nhường ca
    reason: { type: String, trim: true, maxlength: 300, default: null },
    status: { type: String, enum: SHIFT_SWAP_STATUS, default: 'WAITING_TARGET' },
    quotaWeek: { type: String, default: null }, // thứ 2 của tuần đã chốt mà lượt này bị tính vào hạn mức của người gửi; null = lịch chưa chốt, không tính
    open: { type: Boolean, default: true }, // đang chờ (WAITING_*)
    deadlineAt: { type: Date, required: true }, // quản lý phải duyệt trước giờ này (9 tiếng trước ca sớm hơn)
    acceptedAt: { type: Date, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true, collection: 'shiftSwaps' },
);

// Mỗi ca của mình chỉ gửi 1 yêu cầu đang chờ (gửi 2 lần cùng lúc chỉ 1 lần được)
shiftSwapSchema.index({ requesterId: 1, 'requesterShift.shiftId': 1 }, { unique: true, partialFilterExpression: { open: true }, name: 'one_open_per_requester_shift' });
shiftSwapSchema.index({ open: 1, deadlineAt: 1 });
shiftSwapSchema.index({ requesterId: 1, quotaWeek: 1 });
shiftSwapSchema.index({ targetId: 1, createdAt: -1 });
shiftSwapSchema.index({ requesterId: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
shiftSwapSchema.plugin(tenantPlugin);

export const ShiftSwap = mongoose.model('ShiftSwap', shiftSwapSchema);
