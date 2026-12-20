import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection tables: bàn chơi (tài liệu mục 7 "tables", UC-B01 danh mục, UC-B02 mở bàn / tính giờ / đổi bàn / giữ bàn).
// status là trạng thái DANH MỤC (Boss): ACTIVE đang kinh doanh / MAINTENANCE bảo trì / INACTIVE ngừng dùng.
// Trạng thái SỐNG trên POS tính từ session / reservation:
//   session != null → PLAYING (đang chơi, đồng hồ chạy từ session.startAt, gắn 1 hóa đơn PENDING)
//   reservation != null → RESERVED (giữ chỗ, có cọc)
//   còn lại → AVAILABLE (nếu ACTIVE)
// Mở / đóng / đổi bàn luôn bằng update có điều kiện (session: null ...) để 2 quầy không mở trùng.
export const TABLE_AREAS = ['POCKET', 'CARAM'];
export const TABLE_STATUS = ['ACTIVE', 'MAINTENANCE', 'INACTIVE'];

const ref = (model) => ({ type: mongoose.Schema.Types.ObjectId, ref: model, default: null });

const sessionSchema = new mongoose.Schema(
  {
    invoiceId: ref('Invoice'),
    startAt: { type: Date, required: true },
    openedBy: ref('User'),
    guests: { type: Number, default: 1 },
  },
  { _id: false },
);

const reservationSchema = new mongoose.Schema(
  {
    customerId: ref('Customer'),
    customerName: { type: String, required: true, trim: true },
    phone: { type: String, default: null },
    reserveAt: { type: Date, required: true },
    depositAmount: { type: Number, default: 0, validate: (v) => Number.isInteger(v) && v >= 0 },
    note: { type: String, default: '' },
    createdBy: ref('User'),
    createdAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const tableSchema = new mongoose.Schema(
  {
    tableCode: { type: String, required: true, uppercase: true, trim: true }, // P01, C01
    area: { type: String, enum: TABLE_AREAS, required: true },
    name: { type: String, trim: true, default: '' }, // dòng bàn, vd "Aileex 9020 Pro"
    description: { type: String, trim: true, default: '' },
    hourlyRate: { type: Number, required: true, validate: (v) => Number.isInteger(v) && v > 0 },
    status: { type: String, enum: TABLE_STATUS, default: 'ACTIVE' },
    maintenanceNote: { type: String, default: '' },
    maintenanceUntil: { type: Date, default: null },
    session: { type: sessionSchema, default: null },
    reservation: { type: reservationSchema, default: null },
    createdBy: ref('User'),
  },
  { timestamps: true, collection: 'tables' },
);

// Mã bàn không trùng trong cùng một quán
tableSchema.index({ storeId: 1, tableCode: 1 }, { unique: true });
tableSchema.index({ area: 1, tableCode: 1 });
tableSchema.index({ 'session.invoiceId': 1 }, { sparse: true });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
tableSchema.plugin(tenantPlugin);

export const Table = mongoose.model('Table', tableSchema);
