import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection taskTemplates: nhiệm vụ quản lý đặt ra (28/12/2026). Mỗi ngày / mỗi tuần hệ thống sinh 1 việc cụ thể (Task) từ đây.
// Bắt buộc (mandatory): DAILY = mặc định, ngày nào cũng có trong các ca shiftTemplateIds · MANUAL = quản lý giao cho nhân viên trên lịch tuần (31/12/2026).
// Tự nguyện: MANUAL khi quản lý đưa lên bảng · DAILY mỗi ngày · WEEKLY mỗi tuần (làm ngày nào trong tuần cũng được) · ONCE 1 lần vào ngày `date`.
export const TASK_REPEATS = ['MANUAL', 'DAILY', 'WEEKLY', 'ONCE'];

const taskTemplateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 500, default: null },
    mandatory: { type: Boolean, default: false }, // bắt buộc ngay từ đầu; false = ai muốn thì nhận
    repeat: { type: String, enum: TASK_REPEATS, required: true },
    date: { type: String, default: null }, // YYYY-MM-DD giờ VN, chỉ ONCE
    reward: { type: Number, default: 0, min: 0, validate: Number.isInteger }, // VND cho MỖI người làm
    needed: { type: Number, default: 1, min: 1, max: 10, validate: Number.isInteger }, // số nhân viên cần (cùng 1 ca)
    positionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkPosition', default: null }, // khu vực / vị trí riêng; null = nhiệm vụ chung
    positionName: { type: String, default: null },
    shiftTemplateId: { type: mongoose.Schema.Types.ObjectId, ref: 'ShiftTemplate', default: null }, // chỉ làm trong ca mẫu này; null = ca nào cũng được
    shiftTemplateName: { type: String, default: null },
    shiftTemplateIds: { type: [mongoose.Schema.Types.ObjectId], default: [] }, // nhiệm vụ mặc định: các ca mẫu phải làm, mỗi ca 1 việc riêng; rỗng = mọi ca
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'taskTemplates' },
);
taskTemplateSchema.index({ archivedAt: 1, createdAt: 1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
taskTemplateSchema.plugin(tenantPlugin);

export const TaskTemplate = mongoose.model('TaskTemplate', taskTemplateSchema);
