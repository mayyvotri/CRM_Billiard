import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection pointAdjustmentRequests: yêu cầu điều chỉnh điểm chờ Boss duyệt (UC-30, tài liệu mục 7 "Point adjustment request").
// Tạo khi người điều chỉnh có point.adjust nhưng KHÔNG có point.approve (vd Staff được cấp quyền).
// PENDING_APPROVAL → APPROVED (tạo PointTransaction ADJUSTMENT) | REJECTED (không đổi điểm). Duyệt/từ chối ở màn M23.
export const ADJUSTMENT_REQUEST_STATUS = ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'];
// Loại lý do theo UC-30: bù sự cố, khuyến mãi, sửa sai, đối soát, khác
// MANUAL: nhân viên gửi từ M20 / M21; RECONCILIATION: đề xuất từ đối soát sổ cái (M22)
export const ADJUSTMENT_SOURCES = ['MANUAL', 'RECONCILIATION'];
export const ADJUSTMENT_REASON_TYPES = ['INCIDENT', 'PROMOTION', 'CORRECTION', 'RECONCILIATION', 'OTHER'];

const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });

const pointAdjustmentRequestSchema = new mongoose.Schema(
  {
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    // Số nguyên khác 0: dương = cộng, âm = trừ
    points: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v !== 0 },
    reasonType: { type: String, enum: ADJUSTMENT_REASON_TYPES, required: true },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    status: { type: String, enum: ADJUSTMENT_REQUEST_STATUS, default: 'PENDING_APPROVAL' },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    reviewedBy: ref('User'),
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, default: '' },
    pointTransactionId: ref('PointTransaction'),
    source: { type: String, enum: ADJUSTMENT_SOURCES, default: 'MANUAL' },
    reconciliationReportId: ref('ReconciliationReport'),
  },
  { timestamps: true, collection: 'pointAdjustmentRequests' },
);

pointAdjustmentRequestSchema.index({ status: 1, createdAt: -1 });
pointAdjustmentRequestSchema.index({ customerId: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
pointAdjustmentRequestSchema.plugin(tenantPlugin);

export const PointAdjustmentRequest = mongoose.model('PointAdjustmentRequest', pointAdjustmentRequestSchema);
