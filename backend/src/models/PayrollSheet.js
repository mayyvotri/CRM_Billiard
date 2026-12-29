import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection payrollSheets (30/12/2026): 1 bảng chốt lương mỗi quán mỗi tháng.
// - entries: khoản nhập tay của từng nhân viên (khoá = userId), đúng các cột của bảng lương tổng.
// - overtimeRates: giá tăng ca riêng của 1 lượt chấm công (khoá = attendanceId), vd ngày lễ. Không có = theo mức của nhân viên.
// - closedAt: chủ quán đã chốt; từ lúc đó mọi nơi đọc snapshot, sửa công / đổi lương sau này không làm đổi tháng đã chốt.
// - rev: tăng mỗi lần sửa, để chốt không bỏ sót khoản vừa nhập cùng lúc.
const money = { type: Number, default: 0, min: 0, validate: Number.isInteger }; // VND
const entrySchema = new mongoose.Schema(
  {
    bonusExtra: money, // thưởng nhập tay, cộng thêm vào thưởng nhiệm vụ
    penalty: money, // phạt
    shortage: money, // âm quầy / kho
    shirtHold: money, // giữ áo (trừ)
    shirtReturn: money, // trả áo (cộng lại)
    advance: money, // ứng
    note: { type: String, trim: true, maxlength: 200, default: '' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    updatedAt: { type: Date, default: Date.now },
    demo: { type: Boolean, default: undefined }, // dòng của npm run seed
  },
  { _id: false },
);

const payrollSheetSchema = new mongoose.Schema(
  {
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    entries: { type: Map, of: entrySchema, default: undefined },
    overtimeRates: { type: Map, of: Number, default: undefined },
    rev: { type: Number, default: 0 },
    notifiedAt: { type: Date, default: null }, // đã báo chủ quán + quản lý là có bảng lương tháng
    closedAt: { type: Date, default: null },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    snapshot: { type: mongoose.Schema.Types.Mixed, default: null }, // { rows, details: { userId: tháng lương } }
  },
  { timestamps: true, collection: 'payrollSheets' },
);

payrollSheetSchema.index({ storeId: 1, month: 1 }, { unique: true });
payrollSheetSchema.plugin(tenantPlugin);

export const PayrollSheet = mongoose.model('PayrollSheet', payrollSheetSchema);
