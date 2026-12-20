import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection reportExports: lượt xuất báo cáo M31 (UC-59). File tạo nền, lưu tạm trong document
// (club nhỏ, file < vài MB) và tự xoá sau 24 giờ (TTL expiresAt).
export const EXPORT_SCOPES = ['REVENUE', 'SHIFTS', 'CUSTOMERS', 'CHURN', 'POINTS', 'VOUCHERS'];

const reportExportSchema = new mongoose.Schema(
  {
    format: { type: String, enum: ['xlsx', 'csv'], required: true },
    scopes: { type: [String], enum: EXPORT_SCOPES, required: true },
    filters: { type: mongoose.Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['PROCESSING', 'DONE', 'FAILED'], default: 'PROCESSING' },
    progress: { type: Number, default: 0 }, // 0–100
    rowCount: { type: Number, default: 0 },
    filename: { type: String, default: null },
    contentType: { type: String, default: null },
    data: { type: Buffer, default: null, select: false },
    error: { type: String, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'reportExports' },
);

reportExportSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
reportExportSchema.plugin(tenantPlugin);

export const ReportExport = mongoose.model('ReportExport', reportExportSchema);
