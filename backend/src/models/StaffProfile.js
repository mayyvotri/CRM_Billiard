import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';
import { TEMPLATE_KEYS } from '../utils/permissions.js';

// Lịch sử lương theo giờ (23/12/2026): mỗi lần đổi = 1 dòng áp dụng từ ngày effectiveFrom (YYYY-MM-DD giờ VN);
// ngày công tính theo dòng mới nhất có effectiveFrom ≤ ngày công, nên đổi lương không làm đổi lương tháng cũ.
// nightShift: nhân viên khuya: giờ trước giờ khuya tính theo mức ca tối thường của quán, giờ khuya theo hourlyRate.
const wageSchema = new mongoose.Schema(
  {
    effectiveFrom: { type: String, required: true },
    hourlyRate: { type: Number, required: true, min: 0, validate: Number.isInteger }, // VND / giờ
    overtimeRate: { type: Number, default: null, min: 0 }, // VND / giờ tăng ca đã duyệt; null = tính như giờ thường
    nightShift: { type: Boolean, default: false },
    setBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    setAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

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
    // Lương: thông tin nhạy cảm, chỉ payroll.service đọc / ghi (không trả trong DTO tài khoản)
    wageHistory: { type: [wageSchema], default: undefined },
  },
  { timestamps: true, collection: 'staffProfiles' },
);

staffProfileSchema.index({ userId: 1 }, { unique: true });
staffProfileSchema.index({ employeeCode: 1 }, { unique: true });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
staffProfileSchema.plugin(tenantPlugin);

export const StaffProfile = mongoose.model('StaffProfile', staffProfileSchema);
