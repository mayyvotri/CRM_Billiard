import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';
import { areaSchema } from './TaskTemplate.js';

// Collection tasks: việc cụ thể của 1 ngày + 1 ca, sinh từ taskTemplates (28/12/2026). Tên, thưởng, số người chép lại lúc sinh.
// OPEN đang mở · DONE xong, đã duyệt · MISSED hết ca mà không ai làm / không ai nhận · CANCELLED nhiệm vụ đã bỏ.
// Người làm: TAKEN đã nhận → REPORTED báo xong, chờ đánh giá → APPROVED (percent % hoàn thành, amount tiền thưởng tính vào lương)
//   hoặc EXCUSE xin bỏ qua vì không làm kịp. Không xoá việc đã có người làm.
// misses: người nhận việc bắt buộc mà hết ca chưa làm (MISSED, tính vào chỉ tiêu tháng) hoặc được quản lý đồng ý bỏ qua (EXCUSED).
export const TASK_STATUS = ['OPEN', 'DONE', 'MISSED', 'CANCELLED'];
export const TAKER_STATUS = ['TAKEN', 'REPORTED', 'APPROVED', 'EXCUSE'];

const takerSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: TAKER_STATUS, default: 'TAKEN' },
    at: { type: Date, required: true },
    assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }, // quản lý giao; null = tự nhận hoặc tự gắn theo khu
    auto: { type: Boolean, default: false }, // tự gắn vì đứng đúng khu vực trong ca (việc mặc định)
    told: { type: Boolean, default: false }, // đã báo cho người được tự gắn (không báo lúc nửa đêm)
    percent: { type: Number, default: null, min: 0, max: 100 }, // quản lý đánh giá mức hoàn thành
    amount: { type: Number, default: null, validate: { validator: (v) => v === null || Number.isInteger(v) } }, // tiền thưởng = thưởng × percent, làm tròn xuống
    excuseReason: { type: String, trim: true, maxlength: 300, default: null }, // lý do không làm kịp (chỉ xin được 1 lần)
    reportedAt: { type: Date, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    note: { type: String, trim: true, maxlength: 300, default: null }, // lý do quản lý yêu cầu làm lại
  },
  { _id: false },
);

const missSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    state: { type: String, enum: ['MISSED', 'EXCUSED'], required: true },
    shiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shift', required: true },
    shiftDate: { type: String, required: true },
    shiftName: { type: String, default: null },
    at: { type: Date, required: true },
    reason: { type: String, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: false },
);

const taskSchema = new mongoose.Schema(
  {
    templateId: { type: mongoose.Schema.Types.ObjectId, ref: 'TaskTemplate', required: true },
    periodKey: { type: String, required: true }, // day:<ngày>:<ca mẫu> việc mặc định · plan:<ngày>:<ca mẫu> quản lý đặt trên lịch tuần
    repeat: { type: String, required: true },
    name: { type: String, required: true },
    description: { type: String, default: null },
    reward: { type: Number, default: 0, min: 0, validate: Number.isInteger },
    needed: { type: Number, required: true, min: 1, validate: Number.isInteger },
    positions: { type: [areaSchema], default: [] }, // khu vực phải làm; rỗng = nhiệm vụ chung
    shiftTemplateId: { type: mongoose.Schema.Types.ObjectId, ref: 'ShiftTemplate', required: true }, // ca phải làm
    shiftTemplateName: { type: String, default: null },
    mandatory: { type: Boolean, default: false },
    fromDate: { type: String, required: true },
    toDate: { type: String, required: true }, // = fromDate
    status: { type: String, enum: TASK_STATUS, default: 'OPEN' },
    // Ca làm thật của ngày đó, có khi đã có người làm
    shiftId: { type: mongoose.Schema.Types.ObjectId, ref: 'Shift', default: null },
    shiftDate: { type: String, default: null },
    shiftName: { type: String, default: null },
    takers: { type: [takerSchema], default: [] },
    misses: { type: [missSchema], default: [] },
    // Được giao việc bắt buộc, hết ca chưa làm nhưng không tính chỉ tiêu vì không vào ca. Chỉ để quản lý thấy tên trên lịch
    dropped: { type: [new mongoose.Schema({ userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }, shiftDate: String, shiftName: String }, { _id: false })], default: [] },
    noAuto: { type: [mongoose.Schema.Types.ObjectId], default: [] }, // quản lý đã bỏ khỏi việc này: không tự gắn lại
    plannedAt: { type: Date, default: null }, // quản lý đặt trên lịch tuần (giao tay hoặc để nhân viên tự nhận)
    closedAt: { type: Date, default: null },
    rev: { type: Number, default: 0 }, // tăng mỗi lần đổi: dọn định kỳ không ghi đè lên thao tác vừa xảy ra
  },
  { timestamps: true, collection: 'tasks' },
);

// Mỗi nhiệm vụ chỉ sinh 1 việc mỗi kỳ (nhiều người mở cùng lúc không tạo trùng)
taskSchema.index({ templateId: 1, periodKey: 1 }, { unique: true });
taskSchema.index({ storeId: 1, status: 1, fromDate: 1 });
taskSchema.index({ 'takers.userId': 1, shiftDate: 1 });
taskSchema.index({ storeId: 1, shiftDate: 1 });
taskSchema.index({ storeId: 1, 'misses.shiftDate': 1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
taskSchema.plugin(tenantPlugin);

export const Task = mongoose.model('Task', taskSchema);
