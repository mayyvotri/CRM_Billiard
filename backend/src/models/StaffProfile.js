import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';
import { TEMPLATE_KEYS } from '../utils/permissions.js';

// Collection staffProfiles: hồ sơ nhân viên (tài liệu mục 7), 1-1 với users role STAFF / BOSS.
// template: mẫu quyền đã chọn trên giao diện (BOSS / STAFF / MANAGER = "Quản lý sảnh").
const staffProfileSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    employeeCode: { type: String, required: true }, // NV-0001, tự sinh, không sửa được
    template: { type: String, enum: TEMPLATE_KEYS, required: true },
    position: { type: String, trim: true, default: null }, // chức danh hiển thị, vd "Thu ngân ca tối"
    assignedShift: { type: String, trim: true, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'staffProfiles' },
);

staffProfileSchema.index({ userId: 1 }, { unique: true });
staffProfileSchema.index({ employeeCode: 1 }, { unique: true });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
staffProfileSchema.plugin(tenantPlugin);

export const StaffProfile = mongoose.model('StaffProfile', staffProfileSchema);
