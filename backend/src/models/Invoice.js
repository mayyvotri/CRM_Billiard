import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';
import { POINT_CATEGORIES } from './PointConfig.js';

// Collection invoices: hóa đơn (tài liệu mục 7, 7.3; UC-17..22, 28, 31, 62, 63; màn M16).
// Tiền là số nguyên VND, backend tự tính (không tin client): subtotal = Σ lineAmount; discountAmount = giảm tay + voucher
// (phân bổ theo tỷ lệ từng dòng, làm tròn xuống, phần dư dồn dòng lớn nhất); totalAmount = subtotal − discountAmount.
// Hoàn tiền lưu ở collection refunds; refundedAmount = tổng đã hoàn.
// Dòng tiền giờ chơi (category TABLE_*) do phiên bàn tạo (mở / đổi / thanh toán), client không sửa trực tiếp.
export const INVOICE_STATUS = ['DRAFT', 'PENDING', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CANCELLED'];
// Hóa đơn đã thanh toán (tính doanh thu): PAID + đã hoàn một phần / toàn bộ (phần hoàn trừ qua refunds)
export const PAID_STATUSES = ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'];
export const INVOICE_AREAS = ['POCKET', 'CARAM', 'LOUNGE'];
export const INVOICE_SOURCES = ['POS', 'MANUAL', 'IMPORT', 'INTEGRATION'];
export const PAYMENT_METHODS = ['CASH', 'TRANSFER', 'CARD'];
export const TABLE_CATEGORIES = ['TABLE_POCKET', 'TABLE_CARAM'];

const int = { type: Number, default: 0, validate: Number.isInteger };
const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });

const itemSchema = new mongoose.Schema(
  {
    serviceItemId: ref('ServiceItem'),
    name: { type: String, required: true },
    category: { type: String, enum: POINT_CATEGORIES, required: true },
    quantity: { type: Number, default: 1 }, // dòng giờ chơi: số giờ (2 chữ số thập phân)
    unitPrice: int,
    lineAmount: int,
    allocatedDiscount: int, // phần giảm giá (tay + voucher) phân bổ cho dòng
    isPointEligible: { type: Boolean, default: true },
    eligibleAmount: int, // lineAmount − allocatedDiscount nếu được tích điểm, ngược lại 0
    tableCode: { type: String, default: null }, // dòng giờ chơi: bàn của đoạn giờ này
    startAt: { type: Date, default: null }, // dòng tiền giờ chơi
    endAt: { type: Date, default: null },
  },
  { _id: false },
);

const appliedVoucherSchema = new mongoose.Schema(
  { customerVoucherId: ref('CustomerVoucher'), voucherCode: String, name: { type: String, default: '' }, discountAmount: int },
  { _id: false },
);

// Mã QR tích điểm (01/01/2027): quầy nhập số tiền → hoá đơn PENDING kèm mã dùng 1 lần; khách quét → PAID + cộng điểm.
// Chỉ lưu sha256 của mã, không lưu mã gốc. points = số điểm hiện trên mã lúc tạo.
const earnQrSchema = new mongoose.Schema({ tokenHash: { type: String, required: true }, expiresAt: { type: Date, required: true }, points: { type: Number, default: 0 } }, { _id: false });

const invoiceSchema = new mongoose.Schema(
  {
    invoiceCode: { type: String, required: true }, // HD-YYYYMMDD-#### (F-28)
    source: { type: String, enum: INVOICE_SOURCES, default: 'MANUAL' },
    externalInvoiceId: { type: String, default: null },
    customerId: ref('Customer'), // null = khách vãng lai
    staffId: ref('User'),
    area: { type: String, enum: [...INVOICE_AREAS, null], default: null },
    tableCode: { type: String, default: null },
    items: { type: [itemSchema], default: [] },
    subtotal: int,
    // Giảm giá tay (UC-17): PERCENT (1–100) hoặc AMOUNT (VND); số tiền thực giảm ở manualDiscountAmount
    manualDiscount: {
      type: { type: String, enum: ['PERCENT', 'AMOUNT', null], default: null },
      value: { type: Number, default: 0 },
    },
    manualDiscountAmount: int,
    voucherDiscountAmount: int,
    discountAmount: int,
    totalAmount: int,
    depositAmount: int, // tiền cọc giữ bàn đã thu trước, trừ vào số phải thu
    paidAmount: int,
    eligibleAmount: int,
    paymentMethod: { type: String, default: null },
    status: { type: String, enum: INVOICE_STATUS, default: 'PENDING' },
    paidAt: { type: Date, default: null },
    refundedAmount: int,
    appliedVouchers: { type: [appliedVoucherSchema], default: [] },
    earnedPoints: int, // điểm đã cộng khi PAID / gắn khách (UC-28, UC-62)
    note: { type: String, default: '' },
    attachedCustomerBy: ref('User'),
    attachedCustomerAt: { type: Date, default: null },
    earnQr: { type: earnQrSchema, default: null },
    pointConfigSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
    shiftId: ref('Shift'),
    createdBy: ref('User'),
    updatedBy: ref('User'),
    paidBy: ref('User'),
    cancelledBy: ref('User'),
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: '' },
  },
  { timestamps: true, collection: 'invoices' },
);

invoiceSchema.index({ invoiceCode: 1 }, { unique: true });
// Hóa đơn từ POS / tích hợp: mỗi externalInvoiceId đúng 1 hóa đơn (mục 7.1)
invoiceSchema.index(
  { source: 1, externalInvoiceId: 1 },
  { unique: true, partialFilterExpression: { source: 'INTEGRATION', externalInvoiceId: { $type: 'string' } } },
);
invoiceSchema.index({ 'earnQr.tokenHash': 1 }, { unique: true, partialFilterExpression: { 'earnQr.tokenHash': { $type: 'string' } } });
invoiceSchema.index({ status: 1, paidAt: -1 });
invoiceSchema.index({ customerId: 1, paidAt: -1 });
invoiceSchema.index({ shiftId: 1 });
invoiceSchema.index({ staffId: 1, status: 1, createdAt: -1 });
invoiceSchema.index({ createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
invoiceSchema.plugin(tenantPlugin);

export const Invoice = mongoose.model('Invoice', invoiceSchema);
