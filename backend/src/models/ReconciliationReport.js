import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection reconciliationReports: kết quả mỗi lần đối soát số dư điểm với sổ cái (UC-32, màn M22).
// RUNNING tối đa 1 bản ghi (unique partial index) → bấm "Chạy đối soát ngay" khi job đang chạy không chạy chồng.
// Hệ thống KHÔNG tự sửa số dư; sai lệch xử lý qua đề xuất điều chỉnh (UC-30) có người duyệt.
export const RECONCILIATION_STATUS = ['RUNNING', 'DONE', 'FAILED'];

const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });

const mismatchSchema = new mongoose.Schema(
  {
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true },
    customerCode: String,
    fullName: String,
    phone: String,
    walletBalance: Number, // customers.pointBalance
    ledgerBalance: Number, // tổng points trong pointTransactions
    diff: Number, // Ví − Tổng sổ cái
    lastBalanceAfter: { type: Number, default: null }, // balanceAfter của giao dịch cuối
    transactionCount: Number,
  },
  { _id: false },
);

const missingDebitSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['VOUCHER', 'REDEMPTION'] }, // voucher đổi điểm / lượt đổi quà không có giao dịch trừ điểm
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer' },
    customerCode: String,
    code: String,
    points: Number,
  },
  { _id: false },
);

const reconciliationReportSchema = new mongoose.Schema(
  {
    runAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    triggeredBy: { type: String, enum: ['SYSTEM', 'MANUAL'], required: true },
    triggeredByUser: ref('User'),
    status: { type: String, enum: RECONCILIATION_STATUS, default: 'RUNNING' },
    totalCustomers: { type: Number, default: 0 },
    matchedCustomers: { type: Number, default: 0 },
    totalTransactions: { type: Number, default: 0 },
    mismatchCount: { type: Number, default: 0 },
    totalDiff: { type: Number, default: 0 },
    mismatches: { type: [mismatchSchema], default: [] },
    missingDebits: { type: [missingDebitSchema], default: [] },
    durationMs: { type: Number, default: null },
    error: { type: String, default: null },
  },
  { timestamps: true, collection: 'reconciliationReports' },
);

reconciliationReportSchema.index({ runAt: -1 });
// Mỗi quán chỉ có 1 lần đối soát đang chạy
reconciliationReportSchema.index({ storeId: 1, status: 1 }, { unique: true, partialFilterExpression: { status: 'RUNNING' } });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
reconciliationReportSchema.plugin(tenantPlugin);

export const ReconciliationReport = mongoose.model('ReconciliationReport', reconciliationReportSchema);
