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

// Lịch tuần (23/12/2026): ca tạo từ ca mẫu (templateId) cho 1 tuần (weekStart = thứ 2, YYYY-MM-DD giờ VN).
// slots = số chỗ từng vị trí (chép tên vị trí lúc tạo); assignments = ai làm vị trí nào
// (SIGNUP: nhân viên tự đăng ký · MANAGER: quản lý xếp). staffIds luôn = danh sách userId trong assignments
// (chấm công, lịch của tôi, bảng công vẫn đọc staffIds như ca xếp tay).
const slotSchema = new mongoose.Schema(
  {
    positionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkPosition', required: true },
    positionName: { type: String, required: true },
    count: { type: Number, required: true, min: 1, validate: Number.isInteger },
  },
  { _id: false },
);
const assignmentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    positionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkPosition', required: true },
    source: { type: String, enum: ['SIGNUP', 'MANAGER'], default: 'SIGNUP' },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

// Xin làm ca thứ 2 trong cùng 1 ngày (27/12/2026): chờ quản lý duyệt, CHƯA có lịch và chưa giữ chỗ. Duyệt → thành assignment, từ chối / rút lại → xoá dòng.
const doubleRequestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    positionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkPosition', required: true },
    reason: { type: String, default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

// Khoá tài khoản nhân viên (28/12/2026): ca chưa bắt đầu của người đó được cất ở đây, chỗ trống ra cho người khác nhận.
// Mở khoá: chỗ còn trống → trả lại ca, đã có người nhận → mất ca. positionId null = ca xếp tay (không có vị trí).
const heldAssignmentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    positionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkPosition', default: null },
    heldAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

// Ca tới hết khách đã xong: mọi người trong ca đều có giờ ra được duyệt; at = giờ ra muộn nhất
const closingSchema = new mongoose.Schema(
  {
    at: { type: Date, required: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    setAt: { type: Date, required: true },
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
    untilClose: { type: Boolean, default: false }, // ca tới hết khách: không có giờ kết thúc, quản lý duyệt giờ ra từng người
    closing: { type: closingSchema, default: undefined },
    closeRemindedAt: { type: Date, default: null }, // đã nhắc quản lý duyệt giờ
    endAt: { type: Date, default: null }, // giờ kết ca thực tế
    staffIds: { type: [mongoose.Schema.Types.ObjectId], ref: 'User', default: [] },
    openedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    scheduledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    status: { type: String, enum: SHIFT_STATUS, default: 'OPEN' },
    closingSummary: { type: closingSummarySchema, default: null },
    templateId: { type: mongoose.Schema.Types.ObjectId, ref: 'ShiftTemplate', default: null },
    weekStart: { type: String, default: null },
    slots: { type: [slotSchema], default: undefined },
    assignments: { type: [assignmentSchema], default: undefined },
    doubleRequests: { type: [doubleRequestSchema], default: undefined },
    heldAssignments: { type: [heldAssignmentSchema], default: undefined },
  },
  { timestamps: true, collection: 'shifts' },
);

shiftSchema.index({ startAt: -1 });
shiftSchema.index({ status: 1, staffIds: 1, startAt: -1 });
shiftSchema.index({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } });
// Mỗi ca mẫu chỉ có 1 ca mỗi ngày (tạo lịch tuần chạy song song không bị trùng)
shiftSchema.index({ storeId: 1, templateId: 1, shiftDate: 1 }, { unique: true, partialFilterExpression: { templateId: { $type: 'objectId' } } });
shiftSchema.index({ storeId: 1, weekStart: 1, startAt: 1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
shiftSchema.plugin(tenantPlugin);

export const Shift = mongoose.model('Shift', shiftSchema);
