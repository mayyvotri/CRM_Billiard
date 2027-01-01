import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection attendances: chấm công nhân viên, mỗi bản ghi = 1 lượt vào ca → tan ca.
// OPEN: đang làm · CLOSED: đã tan ca · MISSING_OUT: quên chấm tan ca (không tính giờ công, chờ sửa công).
// Khác với shifts OPEN/CLOSED (thu ngân mở ca & bàn giao tiền): chấm công chỉ ghi giờ làm của từng người.
export const ATTENDANCE_STATUS = ['OPEN', 'CLOSED', 'MISSING_OUT'];
// Cờ cho chủ quán xem lại (22/12/2026):
// OFF_SCHEDULE làm ngoài lịch (lượt cũ; từ 26/12/2026 phải có ca hoặc được duyệt) · UNSCHEDULED vào ca đột xuất đã duyệt · OVERTIME_PENDING / OVERTIME_APPROVED / OVERTIME_REJECTED tăng ca · CORRECTED đã sửa công
// COVER: ở lại hỗ trợ người ca sau xin đến trễ (28/12/2026)
// WALKOUT: bỏ ca, quản lý cho ra ca (31/12/2026)
// CLOSE_PENDING: ca tới hết khách đã tan, chờ quản lý duyệt giờ ra mới tính công (01/01/2027)
// EARLY_PENDING / EARLY_APPROVED / EARLY_REJECTED: vào ca sớm hơn 5 phút (01/01/2027). Chỉ EARLY_APPROVED mới tính công từ lúc bấm vào ca
// SELF_QR: chỉ còn ở lượt chấm cũ thời dùng mã QR (bỏ 26/12/2026), giữ lại để đọc / duyệt được dữ liệu cũ
export const ATTENDANCE_FLAGS = ['OFF_SCHEDULE', 'OVERTIME_PENDING', 'OVERTIME_APPROVED', 'OVERTIME_REJECTED', 'CORRECTED', 'SELF_QR', 'UNSCHEDULED', 'COVER', 'WALKOUT', 'CLOSE_PENDING', 'EARLY_PENDING', 'EARLY_APPROVED', 'EARLY_REJECTED'];

const minutes = { type: Number, default: 0, min: 0, validate: Number.isInteger };

// Bỏ ca (31/12/2026): quản lý / chủ quán cho ra ca từ lúc rời đi. penalty null = đánh dấu, cuối tháng xem lại rồi mới định mức phạt; 0 = không phạt.
// Tiền phạt tự cộng vào cột PHẠT của bảng lương tháng.
const walkoutSchema = new mongoose.Schema(
  {
    reason: { type: String, required: true, trim: true, maxlength: 300 },
    penalty: { type: Number, default: null, min: 0, validate: (v) => v == null || Number.isInteger(v) }, // VND
    from: { type: String, enum: ['OPEN', 'MISSING_OUT'], default: 'OPEN' }, // trạng thái trước đó, để huỷ khi đánh dấu nhầm
    markedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    markedAt: { type: Date, required: true },
    note: { type: String, trim: true, maxlength: 300, default: '' }, // ghi chú lúc đánh giá
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
  },
  { _id: false },
);

// Giao ca (31/12/2026): người ca sau vào ca và xác nhận thay mình. Giờ công của mình tính tới lúc đó + 15 phút (không sớm hơn giờ hết ca).
const reliefSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }, // người vào thay
    attendanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Attendance', required: true }, // lượt vào ca của người đó
    at: { type: Date, required: true },
    // Người ca sau vào sớm và mình đã xác nhận giao ca (at = lúc xác nhận): giờ công dừng ở at + 15 phút, kể cả khi chưa hết ca
    early: { type: Boolean, default: false },
  },
  { _id: false },
);

// Sửa công trực tiếp (01/01/2027): quản lý / chủ quán sửa giờ vào – giờ ra hoặc thêm lượt bị thiếu từ bảng lương. Giờ cũ nằm trong nhật ký.
const fixSchema = new mongoose.Schema(
  {
    reason: { type: String, required: true, trim: true, maxlength: 300 },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    at: { type: Date, required: true },
    added: { type: Boolean, default: false }, // true = lượt do quản lý thêm, nhân viên không chấm
  },
  { _id: false },
);

const attendanceSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    workDate: { type: String, required: true }, // YYYY-MM-DD giờ VN; có ca thì theo ngày của ca (ca đêm qua 0h vẫn 1 ngày công)
    // Ca được xếp khớp với lượt chấm (null = làm ngoài lịch). Chép tên + giờ dự kiến tại lúc chấm
    shiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shift', default: null },
    shiftName: { type: String, default: null },
    plannedStartAt: { type: Date, default: null },
    plannedEndAt: { type: Date, default: null },
    checkInAt: { type: Date, required: true },
    checkOutAt: { type: Date, default: null },
    lateMinutes: minutes, // trễ KHÔNG phép (có đơn xin trễ: chỉ tính phần sau giờ đã xin)
    excusedLateMinutes: minutes, // trễ có phép (đơn xin đến trễ đã được chấp nhận)
    coverUntil: { type: Date, default: null }, // ở lại hỗ trợ tới lúc này: khung ca tính công kéo dài theo
    // Ca tới hết khách (01/01/2027): closeAt = giờ ra quản lý đã duyệt, giờ công tính tới đó. pressedOutAt = giờ nhân viên tự bấm tan ca (null = quên bấm)
    // Làm nối 2 ca trong ngày (02/01/2027): giờ bắt đầu ca thứ 2, lượt ca đầu chỉ tính công tới đây, phần sau nằm ở lượt của ca thứ 2
    continuedAt: { type: Date, default: null },
    closeAt: { type: Date, default: null },
    closeBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, // người duyệt giờ ra
    pressedOutAt: { type: Date, default: null },
    earlyMinutes: minutes,
    // Giờ công được tính: chỉ trong khung ca (giờ bắt đầu → giờ kết thúc + 15 phút, hoặc lúc có người vào thay + 15 phút).
    // overtimeMinutes = phần ở lại thêm mà nhân viên có ghi lý do, chỉ cộng vào workedMinutes khi được duyệt
    workedMinutes: minutes,
    overtimeMinutes: minutes,
    flags: { type: [{ type: String, enum: ATTENDANCE_FLAGS }], default: [] },
    status: { type: String, enum: ATTENDANCE_STATUS, default: 'OPEN' },
    walkout: { type: walkoutSchema, default: undefined },
    relief: { type: reliefSchema, default: undefined },
    fix: { type: fixSchema, default: undefined },
  },
  { timestamps: true, collection: 'attendances' },
);

// Mỗi người tối đa 1 lượt đang mở: quét 2 lần cùng lúc chỉ 1 lần thành công
attendanceSchema.index({ userId: 1 }, { unique: true, partialFilterExpression: { status: 'OPEN' }, name: 'one_open_per_user' });
attendanceSchema.index({ userId: 1, workDate: -1 });
attendanceSchema.index({ workDate: 1, shiftId: 1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
attendanceSchema.plugin(tenantPlugin);

export const Attendance = mongoose.model('Attendance', attendanceSchema);
