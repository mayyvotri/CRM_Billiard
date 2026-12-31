import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection notifications: thông báo trong ứng dụng (tài liệu mục 7, UC-52, UC-53, màn M14).
// Gắn với tài khoản đăng nhập (userId), không gắn hồ sơ khách: Boss/Staff/Customer dùng chung.
// Thông báo chỉ được tạo SAU khi giao dịch nghiệp vụ commit (UC-52); tạo lỗi không ảnh hưởng giao dịch.
export const NOTIFICATION_TYPES = [
  'POINT_EARN', // cộng điểm (tích điểm hoá đơn, hoàn điểm, điều chỉnh +)
  'POINT_SPEND', // trừ / đổi điểm (đổi quà, thu hồi, điều chỉnh −)
  'VOUCHER', // voucher & khuyến mãi (nhận voucher)
  'EXPIRING', // sắp hết hạn (voucher, điểm, hạn nhận quà)
  'CAMPAIGN', // chiến dịch mới được công bố
  'APPROVAL', // cảnh báo Boss & phê duyệt (yêu cầu điều chỉnh điểm chờ duyệt, số dư âm...)
  'SYSTEM', // thông báo hệ thống khác
];

// Loại đối tượng liên quan: giúp giao diện mở đúng màn khi bấm vào thông báo
export const NOTIFICATION_REFERENCE_TYPES = ['POINT_TRANSACTION', 'REWARD_REDEMPTION', 'CUSTOMER_VOUCHER', 'CAMPAIGN', 'POINT_ADJUSTMENT_REQUEST', 'INVOICE', 'CUSTOMER', 'ALERT', 'ATTENDANCE_REQUEST', 'ATTENDANCE_DEVICE', 'ATTENDANCE_RELIEF', 'SHIFT_SWAP', 'DOUBLE_SHIFT', 'LATE_REQUEST', 'TASK', 'OPEN_SHIFT', 'WORK_SHIFT', 'PAYROLL', 'PENALTY'];

const notificationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, trim: true, maxlength: 150 },
    message: { type: String, default: '', trim: true, maxlength: 1000 },
    referenceType: { type: String, enum: [...NOTIFICATION_REFERENCE_TYPES, null], default: null },
    referenceId: { type: mongoose.Schema.Types.ObjectId, default: null },
    // Mã hiển thị của đối tượng liên quan (RED-2026-00001, mã voucher...), dùng cho ô tìm kiếm
    referenceCode: { type: String, default: null },
    isRead: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
    isStarred: { type: Boolean, default: false },
    // Lưu trữ (M14): ẩn khỏi các tab thường, xem ở tab "Lưu trữ"; null = chưa lưu trữ
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Danh sách mới nhất của một người + đếm chưa đọc / gắn sao
notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index({ userId: 1, isRead: 1 });
notificationSchema.index({ userId: 1, isStarred: 1 });
notificationSchema.index({ userId: 1, archivedAt: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
notificationSchema.plugin(tenantPlugin);

export const Notification = mongoose.model('Notification', notificationSchema);
