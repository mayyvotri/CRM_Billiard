import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection pointTransactions: sổ cái giao dịch điểm (tài liệu mục 7, 7.1).
// Chỉ thêm, KHÔNG sửa/xoá. Sai thì tạo giao dịch ADJUSTMENT có lý do.
export const POINT_TRANSACTION_TYPES = [
  'EARN',
  'REDEEM',
  'CLAIM_VOUCHER',
  'REVERSAL',
  'REDEEM_REFUND',
  'ADJUSTMENT',
  'MERGE_IN',
  'MERGE_OUT',
];

// Điểm luôn là số nguyên; points có thể âm (REDEEM, REVERSAL...)
const integer = () => ({ type: Number, required: true, validate: Number.isInteger });
const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });

const pointTransactionSchema = new mongoose.Schema(
  {
    transactionCode: { type: String, required: true, unique: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    type: { type: String, enum: POINT_TRANSACTION_TYPES, required: true },
    points: integer(),
    balanceBefore: integer(),
    balanceAfter: integer(),
    invoiceId: ref('Invoice'),
    rewardRedemptionId: ref('RewardRedemption'),
    customerVoucherId: ref('CustomerVoucher'),
    pointConfigId: ref('PointConfig'),
    description: { type: String, default: '' },
    performedBy: ref('User'),
    // ADJUSTMENT: người duyệt (Boss tự áp dụng thì trùng performedBy) – UC-30
    approvedBy: ref('User'),
  },
  { timestamps: true, collection: 'pointTransactions' },
);

// Mỗi hóa đơn chỉ có một giao dịch EARN (mục 7.1)
pointTransactionSchema.index(
  { invoiceId: 1, type: 1 },
  { unique: true, partialFilterExpression: { type: 'EARN' } },
);
// Truy vấn lịch sử điểm của khách, mới nhất trước
pointTransactionSchema.index({ customerId: 1, createdAt: -1 });
// Dashboard (UC-54): tổng hợp giao dịch theo khoảng thời gian, hoạt động gần đây
pointTransactionSchema.index({ createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
pointTransactionSchema.plugin(tenantPlugin);

export const PointTransaction = mongoose.model('PointTransaction', pointTransactionSchema);
