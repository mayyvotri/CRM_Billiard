import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection shiftTemplates: ca mẫu của quán (23/12/2026), vd Ca sáng 08:00–16:00, Ca tối 16:00–23:00, Ca khuya 22:00–hết khách.
// - Giờ là giờ VN dạng "HH:mm". endTime null = làm tới hết khách (tính công theo giờ tan ca thực tế, không có tăng ca).
//   endTime ≤ startTime = ca qua đêm (kết thúc hôm sau).
// - staffing = định biên theo từng thứ: mỗi dòng { weekday (1 = thứ 2 … 7 = chủ nhật), positionId, count }.
//   Lịch tuần (đăng ký thứ 2 – thứ 7, xếp ca chủ nhật) tạo các chỗ trống theo định biên này.
// - defaultKey: 3 ca mặc định tạo tự động khi quán chưa có ca mẫu nào (unique theo quán → không tạo trùng khi 2 người mở cùng lúc).
// - Xoá = lưu trữ (archivedAt).
export const DEFAULT_KEYS = ['MORNING', 'EVENING', 'NIGHT'];

const staffingSchema = new mongoose.Schema(
  {
    weekday: { type: Number, required: true, min: 1, max: 7, validate: Number.isInteger },
    positionId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkPosition', required: true },
    count: { type: Number, required: true, min: 1, max: 20, validate: Number.isInteger },
  },
  { _id: false },
);

const shiftTemplateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 40 },
    startTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    endTime: { type: String, default: null, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    staffing: { type: [staffingSchema], default: [] },
    defaultKey: { type: String, enum: [...DEFAULT_KEYS, null], default: null },
    archivedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'shiftTemplates' },
);

shiftTemplateSchema.index({ storeId: 1, archivedAt: 1, startTime: 1 });
shiftTemplateSchema.index({ storeId: 1, defaultKey: 1 }, { unique: true, partialFilterExpression: { defaultKey: { $type: 'string' } } });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
shiftTemplateSchema.plugin(tenantPlugin);

export const ShiftTemplate = mongoose.model('ShiftTemplate', shiftTemplateSchema);
