import mongoose from 'mongoose';

// Collection alerts: cảnh báo bất thường của từng quán cho ADMIN (F1, chốt 14/12/2026).
// Không dùng tenantPlugin: chỉ Admin (không có ngữ cảnh quán) đọc / ghi; storeId gắn tay.
// Mỗi quán + loại chỉ có 1 cảnh báo OPEN (unique partial); job cập nhật số liệu vào cảnh báo đang mở.
// metrics chỉ chứa số tổng hợp, không chứa dữ liệu cá nhân.
export const ALERT_TYPES = ['POINTS_SPIKE', 'MANUAL_ADJUSTMENTS', 'REFUND_RATE', 'LOGIN_LOCKOUT'];
export const ALERT_STATUS = ['OPEN', 'RESOLVED'];

const alertSchema = new mongoose.Schema(
  {
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    type: { type: String, enum: ALERT_TYPES, required: true },
    status: { type: String, enum: ALERT_STATUS, default: 'OPEN' },
    message: { type: String, required: true },
    metrics: { type: mongoose.Schema.Types.Mixed, default: {} },
    lastDetectedAt: { type: Date, required: true },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, default: null },
  },
  { timestamps: true, collection: 'alerts' },
);

alertSchema.index({ storeId: 1, type: 1 }, { unique: true, partialFilterExpression: { status: 'OPEN' } });
alertSchema.index({ status: 1, lastDetectedAt: -1 });

export const Alert = mongoose.model('Alert', alertSchema);
