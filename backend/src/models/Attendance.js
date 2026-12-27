import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection attendances: chấm công nhân viên, mỗi bản ghi = 1 lượt vào ca → tan ca.
// OPEN: đang làm · CLOSED: đã tan ca · MISSING_OUT: quên chấm tan ca (không tính giờ công, chờ sửa công).
// Khác với shifts OPEN/CLOSED (thu ngân mở ca & bàn giao tiền): chấm công chỉ ghi giờ làm của từng người.
export const ATTENDANCE_STATUS = ['OPEN', 'CLOSED', 'MISSING_OUT'];
// Cờ cho chủ quán xem lại (22/12/2026):
// OFF_SCHEDULE làm ngoài lịch (lượt cũ; từ 26/12/2026 phải có ca hoặc được duyệt) · UNSCHEDULED vào ca đột xuất đã duyệt · OVERTIME_PENDING / OVERTIME_APPROVED / OVERTIME_REJECTED tăng ca · CORRECTED đã sửa công
// COVER: ở lại hỗ trợ người ca sau xin đến trễ (28/12/2026)
// SELF_QR: chỉ còn ở lượt chấm cũ thời dùng mã QR (bỏ 26/12/2026), giữ lại để đọc / duyệt được dữ liệu cũ
export const ATTENDANCE_FLAGS = ['OFF_SCHEDULE', 'OVERTIME_PENDING', 'OVERTIME_APPROVED', 'OVERTIME_REJECTED', 'CORRECTED', 'SELF_QR', 'UNSCHEDULED', 'COVER'];

const minutes = { type: Number, default: 0, min: 0, validate: Number.isInteger };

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
    earlyMinutes: minutes,
    // Giờ công được tính: chỉ trong khung ca (giờ bắt đầu → giờ kết thúc + 15 phút); phần ngoài khung = overtimeMinutes,
    // chỉ cộng vào workedMinutes khi chủ quán duyệt tăng ca
    workedMinutes: minutes,
    overtimeMinutes: minutes,
    flags: { type: [{ type: String, enum: ATTENDANCE_FLAGS }], default: [] },
    status: { type: String, enum: ATTENDANCE_STATUS, default: 'OPEN' },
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
