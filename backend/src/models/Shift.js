import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection shifts: ca làm việc (tài liệu mục 7, UC-70; kết ca & bàn giao UC-B03), phục vụ báo cáo theo ca (M31).
// SCHEDULED: Boss đã xếp ca, chưa mở · OPEN: đang mở (hóa đơn tạo trong ca gắn shiftId) · CLOSED: đã kết ca.
// Mỗi nhân viên tối đa 1 ca OPEN tại một thời điểm (kiểm tra ở service).
export const SHIFT_STATUS = ['SCHEDULED', 'OPEN', 'CLOSED'];

const int = { type: Number, default: 0, validate: Number.isInteger };

// Tổng kết lúc kết ca (UC-B03): số tiền theo phương thức = tổng HĐ đã thanh toán trong ca, trừ phần đã hoàn
const closingSummarySchema = new mongoose.Schema(
  {
    invoiceCount: int,
    totalRevenue: int,
    cash: int,
    transfer: int,
    card: int,
    other: int,
    countedCash: int, // tiền mặt thực đếm khi bàn giao
    cashDifference: int, // countedCash − cash
    pendingInvoices: int, // HĐ còn lưu tạm lúc kết ca (đã được cảnh báo)
    note: { type: String, default: '' },
  },
  { _id: false },
);

const shiftSchema = new mongoose.Schema(
  {
    // Mã ca CA-YYYYMMDD-NN (bộ đếm theo ngày VN); ca cũ có thể chưa có mã
    code: { type: String, default: null },
    shiftDate: { type: String, required: true }, // YYYY-MM-DD giờ VN
    name: { type: String, required: true, trim: true }, // vd "Ca sáng", "Ca tối"
    startAt: { type: Date, required: true }, // dự kiến khi SCHEDULED, thực tế khi đã mở
    plannedStartAt: { type: Date, default: null }, // giờ bắt đầu Boss xếp: giữ nguyên khi mở ca (startAt đổi thành giờ thực tế)
    plannedEndAt: { type: Date, default: null },
    endAt: { type: Date, default: null }, // giờ kết ca thực tế
    staffIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'User', default: [] },
    openedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    scheduledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    status: { type: String, enum: SHIFT_STATUS, default: 'OPEN' },
    closingSummary: { type: closingSummarySchema, default: null },
  },
  { timestamps: true, collection: 'shifts' },
);

shiftSchema.index({ startAt: -1 });
shiftSchema.index({ status: 1, staffIds: 1, startAt: -1 });
shiftSchema.index({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
shiftSchema.plugin(tenantPlugin);

export const Shift = mongoose.model('Shift', shiftSchema);
