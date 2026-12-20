import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Invoice } from '../models/Invoice.js';
import { ServiceItem } from '../models/ServiceItem.js';
import { Table } from '../models/Table.js';
import { AppError } from '../utils/AppError.js';
import { FOLDERS, uploadImage, validateImageDataUrl } from '../utils/cloudinary.js';
import { maskPhone } from '../utils/phone.js';

// UC-B01 Danh mục dịch vụ & bàn chơi (màn M18). Xem: Boss + Staff (invoice.create). Sửa: Boss (settings.manage).
// - Món / bàn đã có hóa đơn: không xoá, chỉ ngừng bán / ngừng dùng (TC-M18-09). Hóa đơn lưu snapshot tên + giá.
// - Bàn đang có khách không đặt bảo trì / ngừng dùng / đổi khu được.

const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const SKU_PREFIX = { DRINK: 'DRK', FOOD: 'FOD', OTHER: 'ACC' };
export const CATEGORY_LABELS = { DRINK: 'Đồ uống F&B', FOOD: 'Đồ ăn nhẹ', OTHER: 'Phụ kiện & khác' };
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const iso = (d) => (d ? new Date(d).toISOString() : null);

async function audit(actor, requestId, action, entityType, entityId, before, after, reason = null, session = null) {
  await AuditLog.create([{ actorId: actor.id, action, entityType, entityId, before, after, reason, requestId }], session ? { session } : {});
}

// ---------------- Dịch vụ ----------------

export function toItemDTO(i, usedIds = new Set()) {
  return {
    id: i._id.toString(),
    sku: i.sku,
    name: i.name,
    category: i.category,
    unit: i.unit,
    unitPrice: i.unitPrice,
    isPointEligible: i.isPointEligible,
    imageUrl: i.imageUrl,
    status: i.status,
    hasInvoices: usedIds.has(i._id.toString()), // true → chỉ ngừng bán, không xoá
    createdAt: iso(i.createdAt),
    updatedAt: iso(i.updatedAt),
  };
}

const itemSnapshot = (i) => ({ sku: i.sku, name: i.name, category: i.category, unit: i.unit, unitPrice: i.unitPrice, isPointEligible: i.isPointEligible, status: i.status });

async function usedItemIds(ids) {
  if (!ids.length) return new Set();
  const used = await Invoice.distinct('items.serviceItemId', { 'items.serviceItemId': { $in: ids } });
  return new Set(used.filter(Boolean).map((x) => x.toString()));
}

async function catalogStats() {
  const [items, activeItems, tables] = await Promise.all([
    ServiceItem.countDocuments(),
    ServiceItem.countDocuments({ status: 'ACTIVE' }),
    Table.aggregate([{ $group: { _id: { area: '$area', status: '$status' }, n: { $sum: 1 } } }]),
  ]);
  const count = (pred) => tables.filter((t) => pred(t._id)).reduce((s, t) => s + t.n, 0);
  return {
    totalItems: items,
    activeItems,
    totalTables: count(() => true),
    activeTables: count((k) => k.status === 'ACTIVE'),
    pocketTables: count((k) => k.area === 'POCKET' && k.status !== 'INACTIVE'),
    caramTables: count((k) => k.area === 'CARAM' && k.status !== 'INACTIVE'),
  };
}

/** GET /catalog/items: danh sách món, tìm theo tên / SKU, lọc nhóm & trạng thái, phân trang (TC-M18-01/02). */
export async function listItems({ q, category, status, page, limit }) {
  const filter = {};
  if (q) {
    const re = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: re }, { sku: re }];
  }
  if (category) filter.category = category;
  if (status) filter.status = status;
  const [docs, total, byCategory, stats] = await Promise.all([
    ServiceItem.find(filter).sort({ status: 1, category: 1, name: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    ServiceItem.countDocuments(filter),
    ServiceItem.aggregate([{ $group: { _id: '$category', n: { $sum: 1 } } }]),
    catalogStats(),
  ]);
  const used = await usedItemIds(docs.map((d) => d._id));
  return {
    items: docs.map((d) => toItemDTO(d, used)),
    meta: { page, limit, total, counts: Object.fromEntries(byCategory.map((c) => [c._id, c.n])), stats },
  };
}

async function nextSku(category) {
  const prefix = SKU_PREFIX[category];
  // Bộ đếm theo nhóm; bỏ qua mã đã có người nhập tay trùng
  for (;;) {
    const c = await mongoose.connection.db
      .collection('counters')
      .findOneAndUpdate({ _id: `sku-${prefix}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
    const sku = `${prefix}-${String(c.seq).padStart(4, '0')}`;
    if (!(await ServiceItem.exists({ sku }))) return sku;
  }
}

const duplicateSku = (sku) => new AppError('DUPLICATE', 'Mã SKU đã tồn tại', [{ field: 'body.sku', message: `SKU ${sku} đã được dùng` }]);

export async function createItem(input, { actor, requestId }) {
  const sku = input.sku ? input.sku.toUpperCase() : await nextSku(input.category);
  if (await ServiceItem.exists({ sku })) throw duplicateSku(sku);
  let item;
  try {
    item = await ServiceItem.create({ ...input, sku, imageUrl: input.imageUrl ?? null, createdBy: actor.id });
  } catch (err) {
    if (err?.code === 11000) throw duplicateSku(sku);
    throw err;
  }
  await audit(actor, requestId, 'SERVICE_ITEM_CREATE', 'ServiceItem', item._id, null, itemSnapshot(item));
  return toItemDTO(item);
}

async function findItemOr404(id) {
  const item = await ServiceItem.findById(id);
  if (!item) throw new AppError('NOT_FOUND', 'Không tìm thấy dịch vụ');
  return item;
}

export async function updateItem(id, input, { actor, requestId }) {
  const item = await findItemOr404(id);
  const before = itemSnapshot(item);
  const sku = input.sku ? input.sku.toUpperCase() : item.sku;
  if (sku !== item.sku && (await ServiceItem.exists({ sku, _id: { $ne: item._id } }))) throw duplicateSku(sku);
  Object.assign(item, { ...input, sku, imageUrl: input.imageUrl === undefined ? item.imageUrl : input.imageUrl });
  try {
    await item.save();
  } catch (err) {
    if (err?.code === 11000) throw duplicateSku(sku);
    throw err;
  }
  await audit(actor, requestId, 'SERVICE_ITEM_UPDATE', 'ServiceItem', item._id, before, itemSnapshot(item));
  return toItemDTO(item, await usedItemIds([item._id]));
}

/** Ngừng bán / kích hoạt lại (TC-M18-10/11) */
export async function setItemStatus(id, { status }, { actor, requestId }) {
  const item = await findItemOr404(id);
  const before = item.status;
  item.status = status;
  await item.save();
  if (before !== status) await audit(actor, requestId, status === 'ACTIVE' ? 'SERVICE_ITEM_ACTIVATE' : 'SERVICE_ITEM_DEACTIVATE', 'ServiceItem', item._id, { status: before }, { status });
  return toItemDTO(item, await usedItemIds([item._id]));
}

/** Xoá vĩnh viễn: chỉ khi chưa có hóa đơn nào dùng (TC-M18-09). */
export async function deleteItem(id, { actor, requestId }) {
  const item = await findItemOr404(id);
  if (await Invoice.exists({ 'items.serviceItemId': item._id })) {
    throw new AppError('INVALID_STATE', 'Dịch vụ đã có lịch sử hóa đơn - chỉ có thể chuyển sang Ngừng bán', [{ reason: 'HAS_INVOICES' }]);
  }
  await ServiceItem.deleteOne({ _id: item._id });
  await audit(actor, requestId, 'SERVICE_ITEM_DELETE', 'ServiceItem', item._id, itemSnapshot(item), null);
  return { id: item._id.toString(), deleted: true };
}

export async function uploadCatalogImage({ dataUrl }, { actor, requestId }) {
  const size = validateImageDataUrl(dataUrl, IMAGE_MAX_BYTES);
  const r = await uploadImage(dataUrl, FOLDERS.CATALOG);
  await audit(actor, requestId, 'SERVICE_ITEM_IMAGE_UPLOAD', 'ServiceItem', new mongoose.Types.ObjectId(actor.id), null, { url: r.url, bytes: size });
  return r;
}

// ---------------- Bàn chơi ----------------

/** Trạng thái sống của bàn trên POS (UC-B02) */
export function liveStatusOf(t) {
  if (t.status === 'INACTIVE') return 'INACTIVE';
  if (t.status === 'MAINTENANCE') return 'MAINTENANCE';
  if (t.session) return 'PLAYING';
  if (t.reservation) return 'RESERVED';
  return 'AVAILABLE';
}

export function toTableDTO(t, now = new Date(), invoice = null) {
  const s = t.session;
  const r = t.reservation;
  return {
    id: t._id.toString(),
    tableCode: t.tableCode,
    area: t.area,
    name: t.name,
    description: t.description,
    hourlyRate: t.hourlyRate,
    status: t.status,
    liveStatus: liveStatusOf(t),
    maintenanceNote: t.maintenanceNote || null,
    maintenanceUntil: iso(t.maintenanceUntil),
    session: s
      ? {
          invoiceId: s.invoiceId ? s.invoiceId.toString() : null,
          invoiceCode: invoice?.invoiceCode ?? null,
          customerName: invoice?.customerId?.fullName ?? null,
          startAt: iso(s.startAt),
          elapsedMinutes: Math.max(0, Math.floor((now.getTime() - new Date(s.startAt).getTime()) / 60000)),
          guests: s.guests,
        }
      : null,
    reservation: r
      ? {
          customerId: r.customerId ? r.customerId.toString() : null,
          customerName: r.customerName,
          phone: r.phone ? maskPhone(r.phone) : null,
          reserveAt: iso(r.reserveAt),
          depositAmount: r.depositAmount,
          note: r.note || null,
        }
      : null,
  };
}

export function summarizeTables(tables) {
  const areas = {};
  for (const t of tables) {
    if (t.status === 'INACTIVE') continue;
    const a = (areas[t.area] ??= { total: 0, available: 0, playing: 0, reserved: 0, maintenance: 0 });
    a.total += 1;
    const live = liveStatusOf(t);
    if (live === 'AVAILABLE') a.available += 1;
    else if (live === 'PLAYING') a.playing += 1;
    else if (live === 'RESERVED') a.reserved += 1;
    else if (live === 'MAINTENANCE') a.maintenance += 1;
  }
  const sum = (k) => Object.values(areas).reduce((s, a) => s + a[k], 0);
  return { total: sum('total'), available: sum('available'), playing: sum('playing'), reserved: sum('reserved'), maintenance: sum('maintenance'), areas };
}

/** GET /catalog/tables: danh sách bàn kèm trạng thái sống + tổng hợp theo khu (TC-M15-01, TC-M36-10). */
export async function listTables({ area } = {}, now = new Date()) {
  const filter = area ? { area } : {};
  const tables = await Table.find(filter).sort({ area: 1, tableCode: 1 }).lean();
  const invoiceIds = tables.map((t) => t.session?.invoiceId).filter(Boolean);
  const invoices = invoiceIds.length
    ? await Invoice.find({ _id: { $in: invoiceIds } }, { invoiceCode: 1, customerId: 1 }).populate('customerId', 'fullName').lean()
    : [];
  const byId = new Map(invoices.map((i) => [i._id.toString(), i]));
  return {
    items: tables.map((t) => toTableDTO(t, now, t.session?.invoiceId ? byId.get(t.session.invoiceId.toString()) : null)),
    summary: summarizeTables(tables),
  };
}

const tableSnapshot = (t) => ({ tableCode: t.tableCode, area: t.area, name: t.name, hourlyRate: t.hourlyRate, status: t.status });
const duplicateTable = (code) => new AppError('DUPLICATE', 'Mã bàn đã tồn tại', [{ field: 'body.tableCode', message: `Bàn ${code} đã có` }]);
const normCode = (c) => c.replace('.', '').toUpperCase();

export async function createTable(input, { actor, requestId }) {
  const tableCode = normCode(input.tableCode);
  if (await Table.exists({ tableCode })) throw duplicateTable(tableCode);
  let t;
  try {
    t = await Table.create({ ...input, tableCode, createdBy: actor.id });
  } catch (err) {
    if (err?.code === 11000) throw duplicateTable(tableCode);
    throw err;
  }
  await audit(actor, requestId, 'TABLE_CREATE', 'Table', t._id, null, tableSnapshot(t));
  return toTableDTO(t);
}

async function findTableOr404(id) {
  const t = await Table.findById(id);
  if (!t) throw new AppError('NOT_FOUND', 'Không tìm thấy bàn');
  return t;
}

export async function updateTable(id, input, { actor, requestId }) {
  const t = await findTableOr404(id);
  const before = tableSnapshot(t);
  const tableCode = input.tableCode ? normCode(input.tableCode) : t.tableCode;
  if (t.session && (tableCode !== t.tableCode || input.area !== t.area)) {
    throw new AppError('INVALID_STATE', 'Bàn đang có khách, không đổi mã / khu vực được');
  }
  if (tableCode !== t.tableCode && (await Table.exists({ tableCode, _id: { $ne: t._id } }))) throw duplicateTable(tableCode);
  // Đổi giá không ảnh hưởng hóa đơn đã tạo; phiên đang chơi tính theo giá mới khi chốt giờ
  Object.assign(t, { ...input, tableCode });
  try {
    await t.save();
  } catch (err) {
    if (err?.code === 11000) throw duplicateTable(tableCode);
    throw err;
  }
  await audit(actor, requestId, 'TABLE_UPDATE', 'Table', t._id, before, tableSnapshot(t));
  return toTableDTO(t);
}

/** Bảo trì / ngừng dùng / kinh doanh lại (TC-M18-14). Bàn đang có khách → 409. */
export async function setTableStatus(id, { status, maintenanceNote, maintenanceUntil }, { actor, requestId }) {
  const t = await findTableOr404(id);
  if (status !== 'ACTIVE' && t.session) throw new AppError('INVALID_STATE', 'Bàn đang có khách, kết thúc phiên chơi trước khi bảo trì / ngừng dùng');
  const before = { status: t.status };
  t.status = status;
  t.maintenanceNote = status === 'MAINTENANCE' ? maintenanceNote : '';
  t.maintenanceUntil = status === 'MAINTENANCE' && maintenanceUntil ? new Date(maintenanceUntil) : null;
  if (status !== 'ACTIVE') t.reservation = null;
  await t.save();
  await audit(actor, requestId, 'TABLE_STATUS', 'Table', t._id, before, { status, maintenanceNote: t.maintenanceNote });
  return toTableDTO(t);
}

export async function deleteTable(id, { actor, requestId }) {
  const t = await findTableOr404(id);
  if (t.session || (await Invoice.exists({ tableCode: t.tableCode }))) {
    throw new AppError('INVALID_STATE', 'Bàn đã có lịch sử hóa đơn - chỉ có thể chuyển sang Ngừng dùng', [{ reason: 'HAS_INVOICES' }]);
  }
  await Table.deleteOne({ _id: t._id });
  await audit(actor, requestId, 'TABLE_DELETE', 'Table', t._id, tableSnapshot(t), null);
  return { id: t._id.toString(), deleted: true };
}
