import mongoose from 'mongoose';

// Collection stores: các quán dùng hệ thống (mô hình nhiều quán, chốt 14/12/2026).
// Admin tạo quán + tài khoản chủ quán; mỗi chủ quán quản lý đúng 1 quán.
// Dữ liệu nghiệp vụ (khách, hoá đơn, điểm, voucher, quà...) gắn storeId qua tenant.plugin.js.
export const STORE_STATUS = ['ACTIVE', 'LOCKED'];

const storeSchema = new mongoose.Schema(
  {
    code: { type: String, required: true }, // CH001, CH002... tự sinh
    name: { type: String, required: true, trim: true, maxlength: 100 },
    address: { type: String, trim: true, default: null },
    phone: { type: String, default: null },
    // Logo quán (chủ quán tự đổi; hiện ở giao diện khách). publicId để xoá ảnh cũ trên Cloudinary
    logoUrl: { type: String, default: null },
    logoPublicId: { type: String, default: null },
    status: { type: String, enum: STORE_STATUS, default: 'ACTIVE' },
    lockReason: { type: String, default: null },
    lockedAt: { type: Date, default: null },
    lockedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'stores' },
);

storeSchema.index({ code: 1 }, { unique: true });
storeSchema.index({ status: 1, name: 1 });

export const Store = mongoose.model('Store', storeSchema);
