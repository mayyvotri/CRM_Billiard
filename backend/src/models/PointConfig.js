import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection pointConfigs: quy tắc tích điểm (tài liệu mục 7, UC-26, UC-27).
// Công thức: điểm = floor(eligibleAmount / conversionAmount) × pointsPerUnit.
// Không sửa công thức của cấu hình đã có giao dịch: tạo cấu hình mới theo thời gian hiệu lực.
// SCHEDULED: chờ tới startAt; ACTIVE: đang áp dụng; INACTIVE: đã kết thúc / ngừng.
export const POINT_CONFIG_STATUS = ['SCHEDULED', 'ACTIVE', 'INACTIVE'];
// Nhóm dịch vụ có sẵn. 01/01/2027: trên màn hình TABLE_POCKET + TABLE_CARAM gộp thành "Giờ chơi"; chủ quán tự thêm nhóm (mã NHOM_XXXXXXXX,
// lưu ở settings 'serviceGroups' của quán, xem point-config.service.js)
export const POINT_CATEGORIES = ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK', 'FOOD', 'OTHER'];
export const CUSTOM_GROUP_RE = /^NHOM_[0-9A-F]{8}$/;
export const isServiceCode = (c) => POINT_CATEGORIES.includes(c) || CUSTOM_GROUP_RE.test(c);

const positiveInt = (v) => Number.isInteger(v) && v > 0;
const nonNegativeInt = (v) => Number.isInteger(v) && v >= 0;

const pointConfigSchema = new mongoose.Schema(
  {
    // Mã hiển thị CR-<năm>-<số thứ tự> (bộ đếm counters); cấu hình cũ có thể chưa có mã
    code: { type: String, default: null },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    // Số tiền (VND) cho 1 đơn vị tích điểm, vd 10.000
    conversionAmount: { type: Number, required: true, validate: positiveInt },
    // Số điểm nhận cho mỗi đơn vị, vd 1
    pointsPerUnit: { type: Number, required: true, validate: positiveInt },
    // Hóa đơn dưới mức này không tích điểm
    minimumEligibleAmount: { type: Number, default: 0, validate: nonNegativeInt },
    // Nhóm dịch vụ được tính điểm; rỗng = mọi nhóm
    eligibleCategories: { type: [{ type: String, validate: isServiceCode }], default: [] },
    // Giá trị quy đổi 1 điểm (VND) để hiển thị "≈ X VNĐ" (quyết định F-03: Boss cấu hình, mặc định 100)
    pointValue: { type: Number, default: 100, validate: nonNegativeInt },
    startAt: { type: Date, required: true },
    // null = không có ngày kết thúc
    endAt: { type: Date, default: null },
    status: { type: String, enum: POINT_CONFIG_STATUS, default: 'SCHEDULED' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'pointConfigs' },
);

// Tìm cấu hình hiệu lực tại một thời điểm
pointConfigSchema.index({ status: 1, startAt: -1 });
pointConfigSchema.index({ code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
pointConfigSchema.plugin(tenantPlugin);

export const PointConfig = mongoose.model('PointConfig', pointConfigSchema);
