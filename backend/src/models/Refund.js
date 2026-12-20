import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection refunds: lịch sử hoàn tiền, nhiều lần hoàn một phần (tài liệu mục 7).
// refundedItems: phân bổ số tiền hoàn theo dòng hóa đơn (lineIndex = vị trí trong invoice.items).
// Không có phân bổ → báo cáo phân bổ theo tỷ lệ giá trị các dòng.
const refundSchema = new mongoose.Schema(
  {
    refundCode: { type: String, required: true },
    invoiceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Invoice', required: true },
    amount: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v > 0 },
    refundedItems: { type: [{ lineIndex: Number, amount: Number, _id: false }], default: [] },
    reason: { type: String, default: '' },
    pointsReversed: { type: Number, default: 0 },
    pointTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'PointTransaction', default: null },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, collection: 'refunds' },
);

refundSchema.index({ refundCode: 1 }, { unique: true });
refundSchema.index({ invoiceId: 1, createdAt: 1 });
refundSchema.index({ createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
refundSchema.plugin(tenantPlugin);

export const Refund = mongoose.model('Refund', refundSchema);
