import mongoose from 'mongoose';

// Collection settings: cấu hình hệ thống dạng khoá → giá trị (vd lịch đối soát tự động của M22).
const settingSchema = new mongoose.Schema(
  {
    _id: { type: String }, // khoá, vd 'reconciliationSchedule'
    value: { type: mongoose.Schema.Types.Mixed, default: null },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'settings' },
);

export const Setting = mongoose.model('Setting', settingSchema);
