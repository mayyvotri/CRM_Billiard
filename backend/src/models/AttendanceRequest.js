import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection attendanceRequests: yêu cầu chủ quán duyệt về chấm công (22/12/2026).
// - CORRECTION "Sửa công": nhân viên quên chấm tan ca (MISSING_OUT) → khai giờ về thật + lý do; duyệt mới tính công.
// - OVERTIME "Tăng ca": tan ca trễ và nhân viên ghi lý do (31/12/2026: không ghi thì không gửi); duyệt mới cộng vào giờ công.
// - UNSCHEDULED "Vào ca đột xuất" (26/12/2026): không có ca trong lịch → xin vào ca + lý do; duyệt mới tạo lượt chấm công,
//   giờ vào = lúc gửi yêu cầu (attendanceId là mã đặt trước của lượt chấm công sẽ tạo).
// Không sửa / xoá: duyệt hoặc từ chối chỉ đổi status (giữ lịch sử).
export const ATTENDANCE_REQUEST_TYPES = ['CORRECTION', 'OVERTIME', 'UNSCHEDULED'];
export const ATTENDANCE_REQUEST_STATUS = ['PENDING', 'APPROVED', 'REJECTED'];

const attendanceRequestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    attendanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Attendance', required: true },
    type: { type: String, enum: ATTENDANCE_REQUEST_TYPES, required: true },
    // CORRECTION: giờ tan ca nhân viên khai
    requestedCheckOutAt: { type: Date, default: null },
    // UNSCHEDULED: giờ vào ca (lúc gửi) + ngày công YYYY-MM-DD giờ VN
    requestedCheckInAt: { type: Date, default: null },
    workDate: { type: String, default: null },
    // OVERTIME: số phút ngoài khung ca
    minutes: { type: Number, default: 0, min: 0, validate: Number.isInteger },
    reason: { type: String, trim: true, maxlength: 300, default: null },
    status: { type: String, enum: ATTENDANCE_REQUEST_STATUS, default: 'PENDING' },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true, collection: 'attendanceRequests' },
);

// Mỗi lượt chấm công tối đa 1 yêu cầu đang chờ cho mỗi loại (gửi 2 lần cùng lúc chỉ 1 lần được)
attendanceRequestSchema.index(
  { attendanceId: 1, type: 1 },
  { unique: true, partialFilterExpression: { status: 'PENDING' }, name: 'one_pending_per_attendance_type' },
);
// Mỗi người tối đa 1 đơn vào ca đột xuất đang chờ mỗi ngày
attendanceRequestSchema.index(
  { userId: 1, workDate: 1 },
  { unique: true, partialFilterExpression: { status: 'PENDING', type: 'UNSCHEDULED' }, name: 'one_pending_unscheduled_per_day' },
);
attendanceRequestSchema.index({ status: 1, createdAt: -1 });
attendanceRequestSchema.index({ userId: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
attendanceRequestSchema.plugin(tenantPlugin);

export const AttendanceRequest = mongoose.model('AttendanceRequest', attendanceRequestSchema);
