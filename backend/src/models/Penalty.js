import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection penalties: quản lý / chủ quán phạt tiền 1 nhân viên kèm lý do (31/12/2026).
// - Có hiệu lực ngay, tự cộng vào cột phạt của bảng lương tháng chứa `date` (payroll.service.js).
// - Phạt vì bỏ ca KHÔNG nằm ở đây mà ở attendances.walkout.penalty (gắn với lượt chấm công).
// - Không xoá: huỷ thì ghi cancelledAt / cancelledBy, khoản đó thôi trừ lương.
const by = { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null };

const penaltySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // ngày vi phạm, giờ VN
    amount: { type: Number, required: true, min: 1, validate: { validator: Number.isInteger, message: 'Số tiền phạt là số nguyên' } }, // VND
    reason: { type: String, required: true, trim: true, maxlength: 300 },
    createdBy: { ...by, required: true, default: undefined },
    editedBy: by, // lần sửa gần nhất; trước / sau ở auditLogs
    editedAt: { type: Date, default: null },
    cancelledBy: by,
    cancelledAt: { type: Date, default: null },
  },
  { timestamps: true },
);

penaltySchema.plugin(tenantPlugin);
penaltySchema.index({ storeId: 1, date: -1 });
penaltySchema.index({ userId: 1, date: 1 });

export const Penalty = mongoose.model('Penalty', penaltySchema);
