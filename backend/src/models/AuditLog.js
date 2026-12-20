import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection auditLogs: nhật ký thao tác quản trị (mục 7).
// Chỉ thêm, không sửa/xoá. Không chép dữ liệu cá nhân nhạy cảm vào before/after khi ẩn danh hoá.
const auditLogSchema = new mongoose.Schema(
  {
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    action: { type: String, required: true }, // ví dụ: CUSTOMER_CREATE
    entityType: { type: String, required: true }, // ví dụ: Customer
    entityId: { type: mongoose.Schema.Types.ObjectId, required: true },
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
    reason: { type: String, default: null },
    requestId: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'auditLogs' },
);

auditLogSchema.index({ entityType: 1, entityId: 1, createdAt: -1 });
auditLogSchema.index({ actorId: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
auditLogSchema.plugin(tenantPlugin);

export const AuditLog = mongoose.model('AuditLog', auditLogSchema);
