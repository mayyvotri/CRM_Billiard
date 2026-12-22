import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection workPositions: vị trí làm việc của quán (vd "Quầy", "Chạy khu"), do chủ quán / quản lý tạo (23/12/2026).
// Dùng trong định biên ca mẫu (models/ShiftTemplate.js) và lịch tuần (nhân viên đăng ký vào 1 vị trí của 1 ca).
// Xoá = lưu trữ (archivedAt): lịch cũ vẫn giữ tên vị trí.
const workPositionSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 40 },
    sortOrder: { type: Number, default: 0 },
    archivedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'workPositions' },
);

workPositionSchema.index({ storeId: 1, archivedAt: 1, sortOrder: 1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
workPositionSchema.plugin(tenantPlugin);

export const WorkPosition = mongoose.model('WorkPosition', workPositionSchema);
