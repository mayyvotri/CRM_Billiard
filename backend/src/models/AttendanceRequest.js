import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection attendanceRequests: yêu cầu chủ quán duyệt về chấm công (22/12/2026).
// - CORRECTION "Sửa công": nhân viên quên chấm tan ca (MISSING_OUT) → khai giờ về thật + lý do; duyệt mới tính công.
// - OVERTIME "Tăng ca": tự tạo khi tan ca, phần giờ ngoài khung ca ≥ 15 phút; duyệt mới cộng vào giờ công.
// Không sửa / xoá: duyệt hoặc từ chối chỉ đổi status (giữ lịch sử).
export const ATTENDANCE_REQUEST_TYPES = ['CORRECTION', 'OVERTIME'];
export const ATTENDANCE_REQUEST_STATUS = ['PENDING', 'APPROVED', 'REJECTED'];

const attendanceRequestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    attendanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Attendance', required: true },
    type: { type: String, enum: ATTENDANCE_REQUEST_TYPES, required: true },
    // CORRECTION: giờ tan ca nhân viên khai
    requestedCheckOutAt: { type: Date, default: null },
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
attendanceRequestSchema.index({ status: 1, createdAt: -1 });
attendanceRequestSchema.index({ userId: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
attendanceRequestSchema.plugin(tenantPlugin);

export const AttendanceRequest = mongoose.model('AttendanceRequest', attendanceRequestSchema);
