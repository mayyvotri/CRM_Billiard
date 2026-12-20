import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection serviceItems: danh mục món F&B, phụ kiện, dịch vụ bán tại quầy (tài liệu mục 7, UC-B01, màn M18).
// - Tiền giờ chơi KHÔNG nằm ở đây: lấy từ đơn giá bàn (collection tables).
// - Không xoá món đã có hóa đơn: chuyển INACTIVE (ngừng bán). Hóa đơn lưu snapshot tên/giá nên đổi giá không ảnh hưởng HĐ cũ.
// - category dùng mã nhóm của cấu hình tích điểm (POINT_CATEGORIES) để tính eligibleCategories.
export const SERVICE_ITEM_CATEGORIES = ['DRINK', 'FOOD', 'OTHER'];
export const SERVICE_ITEM_STATUS = ['ACTIVE', 'INACTIVE'];

const serviceItemSchema = new mongoose.Schema(
  {
    // Mã SKU: nhập tay hoặc tự sinh theo nhóm (DRK-0001, FOD-0001, ACC-0001)
    sku: { type: String, required: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    category: { type: String, enum: SERVICE_ITEM_CATEGORIES, required: true },
    unit: { type: String, required: true, trim: true, maxlength: 20 }, // Ly, Lon, Chiếc, Tô...
    unitPrice: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v > 0 },
    // Có được tính vào eligibleAmount khi tích điểm hay không (nhãn "★ Tích điểm" ở POS)
    isPointEligible: { type: Boolean, default: true },
    imageUrl: { type: String, default: null },
    status: { type: String, enum: SERVICE_ITEM_STATUS, default: 'ACTIVE' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'serviceItems' },
);

// SKU không trùng trong cùng một quán
serviceItemSchema.index({ storeId: 1, sku: 1 }, { unique: true });
serviceItemSchema.index({ status: 1, category: 1, name: 1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
serviceItemSchema.plugin(tenantPlugin);

export const ServiceItem = mongoose.model('ServiceItem', serviceItemSchema);
