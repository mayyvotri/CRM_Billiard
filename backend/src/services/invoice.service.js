import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { Invoice, PAID_STATUSES } from '../models/Invoice.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { Refund } from '../models/Refund.js';
import { ServiceItem } from '../models/ServiceItem.js';
import { Table } from '../models/Table.js';
import { User } from '../models/User.js';
import { Voucher } from '../models/Voucher.js';
import { AppError } from '../utils/AppError.js';
import { maskPhone } from '../utils/phone.js';
import { customerSearchFilter } from './customer.service.js';
import { allocateRefund, computeInvoice, isTableLine, makeTableLine } from './invoice-calc.service.js';
import { earnForInvoice, findConfigAt, previewPoints, reverseForRefund } from './loyalty.service.js';
import { getActiveCustomerOf } from './me.service.js';
import { assertServiceGroups, calculatePoints } from './point-config.service.js';
import { emitToUser } from '../sockets/emitter.js';
import { notifySafe } from './notification.service.js';
import { notifyTierChange } from './tier.service.js';
import { storeFilter } from '../utils/tenant.js';
import { findOpenShift } from './shift.service.js';

// Hóa đơn tại quầy (UC-17..22, UC-28, UC-31, UC-62, UC-63; màn M16). Mọi số tiền do backend tính (computeInvoice).
// - Tạo / sửa / áp voucher chỉ khi PENDING. Thanh toán PENDING → PAID bằng update có điều kiện; đã PAID → trả kết quả cũ.
// - Voucher: AVAILABLE → RESERVED (giữ cho HĐ) → REDEEMED khi PAID; huỷ HĐ / gỡ → AVAILABLE (quá hạn → EXPIRED).
// - Giảm tay vượt hạn mức nhân viên (10%) cần quyền invoice.discountOverride (quyết định người dùng: chặn 403, duyệt sau).
// - Hoàn tiền cho phép số dư điểm âm (quyết định người dùng) và báo Boss.
// - Gắn khách sau thanh toán: trong 24h kể từ paidAt; quá hạn chỉ người có point.approve (Boss) và bắt buộc lý do.

export const STAFF_MAX_DISCOUNT_PERCENT = 10;
export const ATTACH_WINDOW_HOURS = 24;
const HOUR = 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * HOUR;
const LIVE_CUSTOMER = ['ACTIVE', 'LOCKED'];
const iso = (d) => (d ? new Date(d).toISOString() : null);
const fmt = (n) => new Intl.NumberFormat('vi-VN').format(n);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------- Tiện ích ----------------

export async function nextInvoiceCode(now, session = null) {
  const day = new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10).replaceAll('-', '');
  const c = await mongoose.connection.db.collection('counters').findOneAndUpdate({ _id: `invoice-${day}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
  return `HD-${day}-${String(c.seq).padStart(4, '0')}`;
}

async function audit(actor, requestId, action, inv, before, after, reason = null, session = null) {
  await AuditLog.create([{ actorId: actor.id, action, entityType: 'Invoice', entityId: inv._id, before, after, reason, requestId }], session ? { session } : {});
}

async function findInvoiceOr404(id, session = null) {
  const inv = await Invoice.findById(id).session(session);
  if (!inv) throw new AppError('NOT_FOUND', 'Không tìm thấy hóa đơn');
  return inv;
}

function assertPending(inv) {
  if (inv.status !== 'PENDING') {
    throw new AppError('INVALID_STATE', inv.status === 'CANCELLED' ? 'Hóa đơn đã bị hủy' : 'Hóa đơn đã thanh toán, không sửa được (dùng hoàn tiền)', [{ reason: 'NOT_PENDING', status: inv.status }]);
  }
}

async function findLiveCustomer(customerId, session = null) {
  const c = await Customer.findById(customerId).session(session);
  if (!c || !LIVE_CUSTOMER.includes(c.status)) throw new AppError('NOT_FOUND', 'Không tìm thấy hội viên', [{ field: 'body.customerId', message: 'Hội viên không tồn tại hoặc đã gộp / ẩn danh' }]);
  return c;
}

/** Dòng hàng từ request: có serviceItemId → lấy tên / giá / nhóm / tích điểm từ danh mục (đang bán); không có → nhập tự do. */
async function buildLines(items = []) {
  await assertServiceGroups(items.map((i) => i.category).filter(Boolean), 'body.items');
  const ids = items.filter((i) => i.serviceItemId).map((i) => i.serviceItemId);
  const catalog = ids.length ? await ServiceItem.find({ _id: { $in: ids } }).lean() : [];
  const byId = new Map(catalog.map((c) => [c._id.toString(), c]));
  return items.map((it, idx) => {
    if (it.serviceItemId) {
      const c = byId.get(it.serviceItemId);
      if (!c || c.status !== 'ACTIVE') {
        throw new AppError('VALIDATION_ERROR', 'Dịch vụ không tồn tại hoặc đã ngừng bán', [{ field: `body.items.${idx}.serviceItemId`, message: 'Dịch vụ không tồn tại hoặc đã ngừng bán' }]);
      }
      return { serviceItemId: c._id, name: c.name, category: c.category, quantity: it.quantity, unitPrice: c.unitPrice, lineAmount: it.quantity * c.unitPrice, isPointEligible: c.isPointEligible };
    }
    return { serviceItemId: null, name: it.name, category: it.category, quantity: it.quantity, unitPrice: it.unitPrice, lineAmount: it.quantity * it.unitPrice, isPointEligible: it.isPointEligible ?? true };
  });
}

/** Voucher đang giữ cho hóa đơn kèm mẫu voucher (để tính lại tiền giảm) */
async function voucherInputs(inv, session = null) {
  if (!inv.appliedVouchers?.length) return [];
  const cvs = await CustomerVoucher.find({ _id: { $in: inv.appliedVouchers.map((v) => v.customerVoucherId) } }).session(session).lean();
  const templates = await Voucher.find({ _id: { $in: cvs.map((c) => c.voucherId) } }).session(session).lean();
  const tById = new Map(templates.map((t) => [t._id.toString(), t]));
  return inv.appliedVouchers
    .map((av) => {
      const cv = cvs.find((c) => c._id.toString() === av.customerVoucherId?.toString());
      const t = cv && tById.get(cv.voucherId.toString());
      return t ? { voucher: t, customerVoucherId: cv._id, voucherCode: cv.voucherCode, name: t.name } : null;
    })
    .filter(Boolean);
}

function applyComputation(inv, r) {
  inv.items = r.lines;
  inv.subtotal = r.subtotal;
  inv.manualDiscountAmount = r.manualDiscountAmount;
  inv.voucherDiscountAmount = r.voucherDiscountAmount;
  inv.discountAmount = r.discountAmount;
  inv.totalAmount = r.totalAmount;
  inv.eligibleAmount = r.eligibleAmount;
  inv.appliedVouchers = r.appliedVouchers;
}

/** Trả voucher về khách: AVAILABLE nếu còn hạn, EXPIRED nếu đã quá hạn (UC-63). */
async function releaseVouchers(ids, invoiceId, session, now = new Date()) {
  if (!ids.length) return;
  const base = { _id: { $in: ids }, status: 'RESERVED', reservedInvoiceId: invoiceId };
  const unset = { reservedInvoiceId: null, reservedAt: null };
  await CustomerVoucher.updateMany({ ...base, expiresAt: { $gt: now } }, { $set: { status: 'AVAILABLE', ...unset } }, { session });
  await CustomerVoucher.updateMany({ ...base, expiresAt: { $lte: now } }, { $set: { status: 'EXPIRED', ...unset } }, { session });
}

/** Tính lại hóa đơn; voucher không còn áp được (vd giỏ giảm dưới đơn tối thiểu) thì tự trả lại khách. */
async function recompute(inv, session, now = new Date()) {
  const vouchers = await voucherInputs(inv, session);
  const r = computeInvoice({ lines: inv.items.map((l) => (l.toObject ? l.toObject() : l)), area: inv.area, manualDiscount: inv.manualDiscount?.type ? inv.manualDiscount : null, vouchers, depositAmount: inv.depositAmount });
  applyComputation(inv, r);
  const released = r.rejectedVouchers.map((v) => v.customerVoucherId);
  await releaseVouchers(released, inv._id, session, now);
  return { released: r.rejectedVouchers.map((v) => ({ voucherCode: v.voucherCode, reason: v.reason })) };
}

function checkDiscountLimit(inv, actor) {
  if (!inv.manualDiscountAmount || inv.subtotal <= 0) return false;
  const over = inv.manualDiscountAmount * 100 > inv.subtotal * STAFF_MAX_DISCOUNT_PERCENT;
  if (over && !actor.permissions.has('invoice.discountOverride')) {
    throw new AppError('FORBIDDEN', `Vượt hạn mức chiết khấu thu ngân (Tối đa ${STAFF_MAX_DISCOUNT_PERCENT}%)! Cần Boss phê duyệt.`, [
      { reason: 'DISCOUNT_LIMIT', maxPercent: STAFF_MAX_DISCOUNT_PERCENT, field: 'body.manualDiscount' },
    ]);
  }
  return over;
}

// ---------------- Bàn đang chơi gắn hóa đơn ----------------

async function liveTableOf(inv, session = null) {
  if (inv.status !== 'PENDING') return null;
  return Table.findOne({ 'session.invoiceId': inv._id }).session(session);
}

/** Chốt đoạn giờ đang chạy vào hóa đơn và trả bàn (khi thanh toán) / chỉ trả bàn (khi huỷ). */
async function closeTableSession(inv, session, now, { charge }) {
  const table = await liveTableOf(inv, session);
  if (!table) return null;
  if (charge) inv.items.push(makeTableLine(table, table.session.startAt, now));
  await Table.updateOne({ _id: table._id, 'session.invoiceId': inv._id }, { $set: { session: null } }, { session });
  return table;
}

// ---------------- DTO ----------------

const customerBrief = (c, viewer) =>
  c
    ? {
        id: c._id.toString(),
        customerCode: c.customerCode,
        fullName: c.fullName,
        phone: viewer?.permissions?.has('customer.viewFullPhone') ? c.phone : maskPhone(c.phone),
        pointBalance: c.pointBalance,
        customerTier: c.customerTier,
        pointsLocked: Boolean(c.pointsLock?.locked),
      }
    : null;

async function refundedByLineOf(invoiceId, session = null) {
  const refunds = await Refund.find({ invoiceId }).session(session).lean();
  const byLine = [];
  for (const r of refunds) for (const it of r.refundedItems ?? []) byLine[it.lineIndex] = (byLine[it.lineIndex] ?? 0) + it.amount;
  return { refunds, byLine };
}

/** Chi tiết hóa đơn: HĐ PENDING có bàn đang chạy → tổng tạm tính gồm cả giờ chơi tới hiện tại. */
export async function presentInvoice(inv, viewer, now = new Date(), { detail = true } = {}) {
  const [customer, staff, table] = await Promise.all([
    inv.customerId ? Customer.findById(inv.customerId).lean() : null,
    inv.staffId ? User.findById(inv.staffId, { fullName: 1 }).lean() : null,
    liveTableOf(inv),
  ]);
  let calc = {
    lines: inv.items.map((l) => (l.toObject ? l.toObject() : l)),
    subtotal: inv.subtotal,
    manualDiscountAmount: inv.manualDiscountAmount,
    voucherDiscountAmount: inv.voucherDiscountAmount,
    discountAmount: inv.discountAmount,
    totalAmount: inv.totalAmount,
    eligibleAmount: inv.eligibleAmount,
    appliedVouchers: inv.appliedVouchers.map((v) => (v.toObject ? v.toObject() : v)),
  };
  let liveTable = null;
  if (table) {
    const line = makeTableLine(table, table.session.startAt, now);
    liveTable = { tableId: table._id.toString(), tableCode: table.tableCode, area: table.area, hourlyRate: table.hourlyRate, startAt: iso(table.session.startAt), minutes: Math.round(line.quantity * 60), amount: line.lineAmount };
    calc = computeInvoice({ lines: [...calc.lines, line], area: inv.area, manualDiscount: inv.manualDiscount?.type ? inv.manualDiscount : null, vouchers: await voucherInputs(inv), depositAmount: inv.depositAmount });
  }
  const { refunds, byLine } = detail ? await refundedByLineOf(inv._id) : { refunds: [], byLine: [] };
  const attachDeadline = inv.paidAt ? new Date(inv.paidAt.getTime() + ATTACH_WINDOW_HOURS * HOUR) : null;
  const preview = inv.status === 'PENDING' ? await previewPoints(calc.lines, now) : null;
  const dto = {
    id: inv._id.toString(),
    invoiceCode: inv.invoiceCode,
    status: inv.status,
    source: inv.source,
    customer: customerBrief(customer, viewer),
    staff: staff ? { id: staff._id.toString(), fullName: staff.fullName } : null,
    area: inv.area,
    tableCode: inv.tableCode,
    items: calc.lines.map((l, i) => ({
      index: i,
      serviceItemId: l.serviceItemId ? l.serviceItemId.toString() : null,
      name: l.name,
      category: l.category,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      lineAmount: l.lineAmount,
      allocatedDiscount: l.allocatedDiscount ?? 0,
      isPointEligible: l.isPointEligible,
      eligibleAmount: l.eligibleAmount ?? 0,
      isTableTime: isTableLine(l),
      live: Boolean(table) && i === calc.lines.length - 1,
      tableCode: l.tableCode ?? null,
      startAt: iso(l.startAt),
      endAt: iso(l.endAt),
      refundedAmount: byLine[i] ?? 0,
    })),
    liveTable,
    manualDiscount: inv.manualDiscount?.type ? { type: inv.manualDiscount.type, value: inv.manualDiscount.value } : null,
    subtotal: calc.subtotal,
    manualDiscountAmount: calc.manualDiscountAmount,
    voucherDiscountAmount: calc.voucherDiscountAmount,
    discountAmount: calc.discountAmount,
    totalAmount: calc.totalAmount,
    depositAmount: inv.depositAmount ?? 0,
    amountDue: Math.max(0, calc.totalAmount - (inv.depositAmount ?? 0) - (inv.status === 'PENDING' ? 0 : calc.totalAmount)),
    eligibleAmount: calc.eligibleAmount,
    appliedVouchers: calc.appliedVouchers.map((v) => ({ customerVoucherId: v.customerVoucherId?.toString() ?? null, voucherCode: v.voucherCode, name: v.name ?? '', discountAmount: v.discountAmount })),
    pointsPreview: preview ? preview.points : null,
    earnedPoints: inv.earnedPoints ?? 0,
    paymentMethod: inv.paymentMethod,
    paidAt: iso(inv.paidAt),
    refundedAmount: inv.refundedAmount ?? 0,
    attach:
      inv.status !== 'PENDING' && inv.status !== 'CANCELLED' && !inv.customerId && attachDeadline
        ? { deadline: iso(attachDeadline), expired: attachDeadline <= now, remainingMinutes: Math.max(0, Math.floor((attachDeadline - now) / 60000)) }
        : null,
    note: inv.note ?? '',
    cancelReason: inv.cancelReason || null,
    cancelledAt: iso(inv.cancelledAt),
    shiftId: inv.shiftId ? inv.shiftId.toString() : null,
    createdAt: iso(inv.createdAt),
    updatedAt: iso(inv.updatedAt),
  };
  if (detail) {
    const txs = await PointTransaction.find({ invoiceId: inv._id }).sort({ createdAt: 1 }).lean();
    dto.refunds = refunds.map((r) => ({ id: r._id.toString(), refundCode: r.refundCode, amount: r.amount, reason: r.reason, pointsReversed: r.pointsReversed, refundedItems: r.refundedItems, createdAt: iso(r.createdAt) }));
    dto.pointTransactions = txs.map((t) => ({ id: t._id.toString(), transactionCode: t.transactionCode, type: t.type, points: t.points, balanceAfter: t.balanceAfter, description: t.description, createdAt: iso(t.createdAt) }));
  }
  return dto;
}

// ---------------- UC-17 Tạo ----------------

export async function createInvoice(input, { actor, requestId }, now = new Date(), extra = {}) {
  let inv;
  await mongoose.connection.transaction(async (session) => {
    const customer = input.customerId ? await findLiveCustomer(input.customerId, session) : null;
    const lines = await buildLines(input.items);
    const shift = await findOpenShift(actor.id, session);
    inv = new Invoice({
      invoiceCode: await nextInvoiceCode(now, session),
      source: 'MANUAL',
      customerId: customer?._id ?? null,
      staffId: actor.id,
      area: input.area ?? null,
      tableCode: input.tableCode ?? null,
      items: lines,
      manualDiscount: input.manualDiscount ?? { type: null, value: 0 },
      note: input.note ?? '',
      status: 'PENDING',
      shiftId: shift?._id ?? null,
      createdBy: actor.id,
      ...extra,
    });
    await recompute(inv, session, now);
    const over = checkDiscountLimit(inv, actor);
    await inv.save({ session });
    await audit(actor, requestId, 'INVOICE_CREATE', inv, null, { invoiceCode: inv.invoiceCode, totalAmount: inv.totalAmount, itemCount: inv.items.length }, null, session);
    if (over) await audit(actor, requestId, 'INVOICE_DISCOUNT_OVERRIDE', inv, null, { manualDiscountAmount: inv.manualDiscountAmount, subtotal: inv.subtotal }, null, session);
  });
  return presentInvoice(inv, actor, now);
}

// ---------------- UC-18 Sửa (PENDING) ----------------

export async function updateInvoice(id, input, { actor, requestId }, now = new Date()) {
  let inv;
  let released = [];
  await mongoose.connection.transaction(async (session) => {
    inv = await findInvoiceOr404(id, session);
    assertPending(inv);
    const before = { totalAmount: inv.totalAmount, itemCount: inv.items.length, customerId: inv.customerId?.toString() ?? null };
    if (input.customerId !== undefined) {
      const newId = input.customerId ? (await findLiveCustomer(input.customerId, session))._id : null;
      if ((newId?.toString() ?? null) !== (inv.customerId?.toString() ?? null)) {
        // Đổi / bỏ khách → voucher của khách cũ trả lại
        const ids = inv.appliedVouchers.map((v) => v.customerVoucherId);
        await releaseVouchers(ids, inv._id, session, now);
        released = inv.appliedVouchers.map((v) => ({ voucherCode: v.voucherCode, reason: 'CUSTOMER_CHANGED' }));
        inv.appliedVouchers = [];
        inv.customerId = newId;
      }
    }
    if (input.items) {
      const tableLines = inv.items.filter(isTableLine).map((l) => l.toObject());
      inv.items = [...tableLines, ...(await buildLines(input.items))];
    }
    if (input.manualDiscount !== undefined) inv.manualDiscount = input.manualDiscount ?? { type: null, value: 0 };
    if (input.note !== undefined) inv.note = input.note;
    if (input.area !== undefined && !(await liveTableOf(inv, session))) inv.area = input.area;
    if (input.tableCode !== undefined && !(await liveTableOf(inv, session))) inv.tableCode = input.tableCode;
    const r = await recompute(inv, session, now);
    released = [...released, ...r.released];
    const over = checkDiscountLimit(inv, actor);
    inv.updatedBy = actor.id;
    await inv.save({ session });
    await audit(actor, requestId, 'INVOICE_UPDATE', inv, before, { totalAmount: inv.totalAmount, itemCount: inv.items.length, customerId: inv.customerId?.toString() ?? null }, null, session);
    if (over) await audit(actor, requestId, 'INVOICE_DISCOUNT_OVERRIDE', inv, null, { manualDiscountAmount: inv.manualDiscountAmount, subtotal: inv.subtotal }, null, session);
  });
  return { ...(await presentInvoice(inv, actor, now)), releasedVouchers: released };
}

// ---------------- UC-22 Xem ----------------

export async function getInvoice(id, viewer, now = new Date()) {
  return presentInvoice(await findInvoiceOr404(id), viewer, now);
}

/** GET /invoices: lọc ngày (theo createdAt), trạng thái, nguồn, khu, mã HĐ / SĐT / mã khách; mới nhất trước. */
export async function listInvoices({ status, source, area, q, from, to, mine, page, limit }, viewer) {
  const filter = {};
  if (status) filter.status = status;
  if (source) filter.source = source;
  if (area) filter.area = area;
  if (mine) filter.staffId = new mongoose.Types.ObjectId(viewer.id);
  if (from || to) filter.createdAt = { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lt: new Date(to) } : {}) };
  if (q) {
    const ids = (await Customer.find(customerSearchFilter(q), { _id: 1 }).limit(200).lean()).map((c) => c._id);
    filter.$or = [{ invoiceCode: new RegExp(escapeRegex(q.replace(/^#/, '')), 'i') }, { tableCode: q.toUpperCase().replace('.', '') }, ...(ids.length ? [{ customerId: { $in: ids } }] : [])];
  }
  const [docs, total] = await Promise.all([Invoice.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit), Invoice.countDocuments(filter)]);
  const items = [];
  for (const d of docs) items.push(await presentInvoice(d, viewer, new Date(), { detail: false }));
  return { items, meta: { page, limit, total } };
}

// ---------------- UC-19 Thanh toán + UC-28 tích điểm ----------------

export async function payInvoice(id, { paymentMethod }, { actor, requestId }, now = new Date()) {
  let inv;
  let earn = { points: 0 };
  let alreadyPaid = false;
  await mongoose.connection.transaction(async (session) => {
    earn = { points: 0 };
    alreadyPaid = false;
    inv = await findInvoiceOr404(id, session);
    if (PAID_STATUSES.includes(inv.status)) {
      alreadyPaid = true; // TC-M16-20: bấm 2 lần chỉ 1 lần thanh toán, 1 lần cộng điểm
      return;
    }
    assertPending(inv);
    await closeTableSession(inv, session, now, { charge: true });
    if (!inv.items.length) throw new AppError('INVALID_STATE', 'Hóa đơn chưa có món / giờ chơi nào', [{ reason: 'EMPTY_INVOICE' }]);
    await recompute(inv, session, now);
    // Đổi trạng thái có điều kiện: chỉ 1 request thắng
    const won = await Invoice.updateOne({ _id: inv._id, status: 'PENDING' }, { $set: { status: 'PAID' } }, { session });
    if (!won.modifiedCount) throw new AppError('INVALID_STATE', 'Hóa đơn vừa được xử lý ở quầy khác', [{ reason: 'CONCURRENT_UPDATE' }]);
    inv.status = 'PAID';
    inv.paidAt = now;
    inv.paymentMethod = paymentMethod;
    inv.paidAmount = inv.totalAmount;
    inv.paidBy = actor.id;
    // Voucher đang giữ → đã dùng. Mọi voucher đã trừ tiền phải còn được giữ cho đúng hóa đơn này;
    // thiếu cái nào (bị khóa / hủy / đổi trạng thái ngoài luồng) thì không thanh toán, tránh giảm giá bằng voucher không còn hiệu lực
    if (inv.appliedVouchers.length) {
      const used = await CustomerVoucher.updateMany(
        { _id: { $in: inv.appliedVouchers.map((v) => v.customerVoucherId) }, status: 'RESERVED', reservedInvoiceId: inv._id },
        // Dùng xong: OTP của voucher cũng hết hiệu lực
        { $set: { status: 'REDEEMED', usedAt: now, usedInvoiceId: inv._id, verifiedBy: actor.id, reservedInvoiceId: null, otpHash: null, otpExpiresAt: null } },
        { session },
      );
      if (used.modifiedCount !== inv.appliedVouchers.length) {
        throw new AppError('INVALID_STATE', 'Voucher trên hóa đơn không còn hiệu lực. Gỡ voucher khỏi hóa đơn rồi thanh toán lại', [{ reason: 'VOUCHER_NOT_RESERVED' }]);
      }
    }
    if (inv.customerId) {
      await Customer.updateOne({ _id: inv.customerId }, { $inc: { totalSpent: inv.totalAmount, totalVisits: 1 } }, { session });
      earn = await earnForInvoice(inv, { session, actor });
      inv.earnedPoints = earn.points;
      inv.pointConfigSnapshot = earn.snapshot ?? null;
    }
    await inv.save({ session });
    await audit(actor, requestId, 'INVOICE_PAY', inv, { status: 'PENDING' }, { status: 'PAID', totalAmount: inv.totalAmount, paymentMethod, earnedPoints: inv.earnedPoints }, null, session);
  });
  if (!alreadyPaid && earn.points > 0 && earn.customer?.userId) {
    await notifySafe(earn.customer.userId, {
      type: 'POINT_EARN',
      title: 'Tích điểm thành công',
      message: `Bạn nhận +${fmt(earn.points)} điểm từ hóa đơn ${inv.invoiceCode} (${fmt(inv.totalAmount)}đ). Số dư mới: ${fmt(earn.pointBalance)} điểm.`,
      referenceType: 'POINT_TRANSACTION',
      referenceId: earn.transaction._id,
      referenceCode: earn.transaction.transactionCode,
    });
    await notifyTierChange(earn.customer.userId, earn.tierChange);
  }
  const dto = await presentInvoice(inv, actor, now);
  return { ...dto, alreadyPaid, pointsEarned: alreadyPaid ? inv.earnedPoints : earn.points, pointBalance: dto.customer?.pointBalance ?? null };
}

// ---------------- Mã QR tích điểm (01/01/2027) ----------------
// Quầy nhập số tiền khách đã trả → hoá đơn PENDING + mã ngẫu nhiên dùng 1 lần, hết hạn sau EARN_QR_HOURS giờ; quá hạn là mất.
// Khách đăng nhập, quét mã → hoá đơn PAID gắn đúng khách + cộng điểm trong 1 transaction. Mã không ai quét → hoá đơn huỷ, không tính tiền.

export const EARN_QR_HOURS = 24;
const EARN_QR_EXPIRED_NOTE = 'Mã QR tích điểm hết hạn';
// Mã suy ra từ id hoá đơn + khoá bí mật của máy chủ: quầy hiện lại được mã chưa quét mà DB không phải lưu mã gốc
const earnCodeOf = (invoiceId) => crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET).update(`earn-qr:${invoiceId}`).digest('base64url').slice(0, 32);
const hashEarnCode = (code) => crypto.createHash('sha256').update(code).digest('hex');

/** Huỷ các hoá đơn chờ quét đã quá hạn (gọi khi tạo mã mới và khi xem danh sách, không cần job riêng) */
async function cancelExpiredEarnQrs(now) {
  await Invoice.updateMany({ status: 'PENDING', 'earnQr.expiresAt': { $lte: now } }, { $set: { status: 'CANCELLED', cancelReason: EARN_QR_EXPIRED_NOTE, cancelledAt: now } });
}

/** POST /invoices/earn-qr { amount } → { invoiceId, invoiceCode, amount, points, code, expiresAt } */
export async function createEarnQr({ amount }, ctx, now = new Date()) {
  await cancelExpiredEarnQrs(now);
  const config = await findConfigAt(now);
  if (!config) throw new AppError('INVALID_STATE', 'Quán chưa đặt quy tắc tích điểm. Nhờ chủ quán vào mục Cấu hình tích điểm để đặt trước.', [{ reason: 'NO_CONFIG' }]);
  const points = calculatePoints(config, amount);
  if (points <= 0) throw new AppError('INVALID_STATE', `Số tiền này chưa đủ để được điểm (cứ ${fmt(config.conversionAmount)}đ được ${fmt(config.pointsPerUnit)} điểm${config.minimumEligibleAmount > config.conversionAmount ? `, từ ${fmt(config.minimumEligibleAmount)}đ trở lên` : ''}).`, [{ reason: 'ZERO_POINTS' }]);
  const _id = new mongoose.Types.ObjectId();
  const code = earnCodeOf(_id);
  const expiresAt = new Date(now.getTime() + EARN_QR_HOURS * HOUR);
  // Quầy chỉ nhập tổng tiền: cả số tiền được tính điểm → xếp vào nhóm đầu tiên mà quy tắc cho tích điểm
  const category = config.eligibleCategories?.[0] ?? 'OTHER';
  const inv = await createInvoice({ items: [{ name: 'Tổng tiền tại quầy', category, quantity: 1, unitPrice: amount }] }, ctx, now, { _id, earnQr: { tokenHash: hashEarnCode(code), expiresAt, points } });
  return { invoiceId: inv.id, invoiceCode: inv.invoiceCode, amount: inv.totalAmount, points, code, expiresAt: iso(expiresAt) };
}

/**
 * GET /invoices/earn-qr?date=YYYY-MM-DD: mã quầy tạo trong 1 ngày (giờ VN) + tổng tiền / điểm để chủ quán đối chiếu.
 * created = mọi mã trừ mã quầy đã huỷ (claimed + waiting + expired). Mã QR chưa quét chỉ trả cho đúng tài khoản đã tạo.
 */
export async function listEarnQrs({ date }, viewer, now = new Date()) {
  await cancelExpiredEarnQrs(now);
  const day = date ?? new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
  const from = new Date(new Date(`${day}T00:00:00.000Z`).getTime() - VN_OFFSET_MS);
  const docs = await Invoice.find({ 'earnQr.tokenHash': { $type: 'string' }, createdAt: { $gte: from, $lt: new Date(from.getTime() + 24 * HOUR) } })
    .sort({ createdAt: -1 })
    .lean();
  const [users, customers] = await Promise.all([
    User.find({ _id: { $in: docs.flatMap((d) => [d.createdBy, d.cancelledBy]).filter(Boolean) } }, { fullName: 1 }).lean(),
    Customer.find({ _id: { $in: docs.map((d) => d.customerId).filter(Boolean) } }, { fullName: 1 }).lean(),
  ]);
  const brief = (list, id) => {
    const x = id && list.find((u) => String(u._id) === String(id));
    return x ? { id: String(x._id), fullName: x.fullName } : null;
  };
  const totals = Object.fromEntries(['created', 'claimed', 'waiting', 'expired', 'cancelled'].map((k) => [k, { count: 0, amount: 0, points: 0 }]));
  const items = docs.map((d) => {
    const status = PAID_STATUSES.includes(d.status) ? 'CLAIMED' : d.status === 'PENDING' ? 'WAITING' : d.cancelledBy ? 'CANCELLED' : 'EXPIRED';
    const points = status === 'CLAIMED' ? d.earnedPoints : (d.earnQr.points ?? 0);
    for (const key of status === 'CANCELLED' ? ['cancelled'] : ['created', status.toLowerCase()]) {
      totals[key].count += 1;
      totals[key].amount += d.totalAmount;
      totals[key].points += points;
    }
    const code = status === 'WAITING' && String(d.createdBy) === String(viewer.id) ? earnCodeOf(d._id) : null;
    return {
      invoiceId: String(d._id),
      invoiceCode: d.invoiceCode,
      status,
      amount: d.totalAmount,
      points,
      code: code && hashEarnCode(code) === d.earnQr.tokenHash ? code : null,
      createdAt: iso(d.createdAt),
      expiresAt: iso(d.earnQr.expiresAt),
      claimedAt: status === 'CLAIMED' ? iso(d.attachedCustomerAt) : null,
      cancelledAt: status === 'CANCELLED' ? iso(d.cancelledAt) : null,
      staff: brief(users, d.createdBy),
      cancelledBy: brief(users, d.cancelledBy),
      customer: brief(customers, d.customerId),
    };
  });
  return { date: day, totals, items };
}

/** POST /me/points/claim { code }: khách quét mã. Mã dùng đúng 1 lần, kể cả khi 2 người quét cùng lúc. */
export async function claimEarnQr({ code }, { actor, requestId }, now = new Date()) {
  const me = await getActiveCustomerOf(actor);
  if (me.pointsLock?.locked) throw new AppError('INVALID_STATE', 'Tài khoản của bạn đang tạm khoá tích điểm. Hãy liên hệ quầy.', [{ reason: 'POINTS_LOCKED' }]);
  let inv;
  let earn;
  await mongoose.connection.transaction(async (session) => {
    inv = await Invoice.findOne({ 'earnQr.tokenHash': hashEarnCode(code) }).session(session);
    if (!inv) throw new AppError('NOT_FOUND', 'Mã QR không đúng hoặc là của quán khác');
    if (PAID_STATUSES.includes(inv.status)) {
      const mine = String(inv.customerId) === String(me._id);
      throw new AppError('INVALID_STATE', mine ? 'Bạn đã quét mã này rồi, điểm đã được cộng' : 'Mã QR này đã được dùng', [{ reason: 'ALREADY_CLAIMED', mine }]);
    }
    if (inv.status === 'CANCELLED' && inv.cancelledBy) throw new AppError('INVALID_STATE', 'Quầy đã huỷ mã này. Hãy quét mã mới quầy vừa tạo', [{ reason: 'EARN_QR_CANCELLED' }]);
    if (inv.status !== 'PENDING' || inv.earnQr.expiresAt <= now) throw new AppError('INVALID_STATE', 'Mã QR đã hết hạn (mỗi mã chỉ dùng được trong 24 giờ)', [{ reason: 'EARN_QR_EXPIRED' }]);
    // Đổi trạng thái có điều kiện: 2 lượt quét cùng lúc chỉ 1 lượt thắng
    const won = await Invoice.updateOne({ _id: inv._id, status: 'PENDING', customerId: null }, { $set: { status: 'PAID', customerId: me._id } }, { session });
    if (!won.modifiedCount) throw new AppError('INVALID_STATE', 'Mã QR này đã được dùng', [{ reason: 'ALREADY_CLAIMED', mine: false }]);
    // Khách đã trả tiền lúc quầy tạo mã → điểm theo quy tắc lúc đó, đúng số điểm đã hiện trên mã (dù hôm sau mới quét)
    Object.assign(inv, { status: 'PAID', customerId: me._id, paidAt: inv.createdAt, paidAmount: inv.totalAmount, paidBy: inv.createdBy, attachedCustomerBy: actor.id, attachedCustomerAt: now });
    await Customer.updateOne({ _id: me._id }, { $inc: { totalSpent: inv.totalAmount, totalVisits: 1 } }, { session });
    earn = await earnForInvoice(inv, { session, actor });
    // Không cộng được điểm → huỷ cả lượt quét, không làm mất mã của khách
    if (!earn.points) throw new AppError('INVALID_STATE', 'Chưa cộng được điểm cho mã này. Nhờ quầy kiểm tra lại', [{ reason: earn.skipped }]);
    inv.earnedPoints = earn.points;
    inv.pointConfigSnapshot = earn.snapshot;
    await inv.save({ session });
    await audit(actor, requestId, 'INVOICE_EARN_QR_CLAIM', inv, { status: 'PENDING' }, { status: 'PAID', totalAmount: inv.totalAmount, customerCode: me.customerCode, earnedPoints: earn.points }, null, session);
  });
  // Màn quầy đang hiện mã: ẩn ngay (chỉ gửi id, chi tiết màn quầy tự tải)
  emitToUser(inv.createdBy, 'earn-qr:claimed', { invoiceId: inv._id.toString() });
  await notifySafe(actor.id, {
    type: 'POINT_EARN',
    title: 'Tích điểm thành công',
    message: `Bạn nhận +${fmt(earn.points)} điểm từ hóa đơn ${inv.invoiceCode} (${fmt(inv.totalAmount)}đ). Số dư mới: ${fmt(earn.pointBalance)} điểm.`,
    referenceType: 'POINT_TRANSACTION',
    referenceId: earn.transaction._id,
    referenceCode: earn.transaction.transactionCode,
  });
  await notifyTierChange(actor.id, earn.tierChange);
  return { invoiceCode: inv.invoiceCode, amount: inv.totalAmount, points: earn.points, pointBalance: earn.pointBalance };
}

// ---------------- UC-20 Huỷ (PENDING) ----------------

export async function cancelInvoice(id, { reason }, { actor, requestId }, now = new Date()) {
  let inv;
  await mongoose.connection.transaction(async (session) => {
    inv = await findInvoiceOr404(id, session);
    if (PAID_STATUSES.includes(inv.status)) throw new AppError('INVALID_STATE', 'Hóa đơn đã thanh toán, không hủy được — dùng chức năng hoàn tiền', [{ reason: 'USE_REFUND' }]);
    assertPending(inv);
    await releaseVouchers(inv.appliedVouchers.map((v) => v.customerVoucherId), inv._id, session, now);
    await closeTableSession(inv, session, now, { charge: false });
    const won = await Invoice.updateOne({ _id: inv._id, status: 'PENDING' }, { $set: { status: 'CANCELLED', cancelReason: reason, cancelledAt: now, cancelledBy: actor.id } }, { session });
    if (!won.modifiedCount) throw new AppError('INVALID_STATE', 'Hóa đơn vừa được xử lý ở quầy khác', [{ reason: 'CONCURRENT_UPDATE' }]);
    inv.status = 'CANCELLED';
    inv.cancelReason = reason;
    inv.cancelledAt = now;
    await audit(actor, requestId, 'INVOICE_CANCEL', inv, { status: 'PENDING' }, { status: 'CANCELLED', releasedVouchers: inv.appliedVouchers.length }, reason, session);
  });
  return presentInvoice(await Invoice.findById(inv._id), actor, now);
}

// ---------------- UC-63 Áp / gỡ voucher ----------------

const notApplicable = (reason, message, extra = {}) => new AppError('VOUCHER_NOT_APPLICABLE', message, [{ reason, ...extra }]);
const REASON_MESSAGES = {
  MIN_INVOICE_AMOUNT: 'Hóa đơn chưa đạt giá trị tối thiểu của voucher',
  AREA_NOT_APPLICABLE: 'Voucher không áp dụng cho khu vực bàn này',
  NO_ELIGIBLE_LINES: 'Hóa đơn không có dòng hàng thuộc phạm vi voucher',
};

/** Kiểm tra mã voucher dùng chung với màn Quét QR (M17). Trả { cv, template }. */
export async function findVoucherByCode(code, session = null) {
  const cv = await CustomerVoucher.findOne({ voucherCode: code.trim().toUpperCase().replace(/^#/, '') }).session(session);
  if (!cv || cv.status === 'CANCELLED') throw new AppError('NOT_FOUND', 'Mã không tồn tại hoặc đã bị hủy', [{ reason: 'NOT_FOUND' }]);
  const template = await Voucher.findById(cv.voucherId).session(session).lean();
  return { cv, template };
}

export async function applyVoucher(id, { code }, { actor, requestId }, now = new Date()) {
  let inv;
  await mongoose.connection.transaction(async (session) => {
    inv = await findInvoiceOr404(id, session);
    assertPending(inv);
    const { cv, template } = await findVoucherByCode(code, session);
    if (cv.status === 'REDEEMED') throw new AppError('VOUCHER_ALREADY_USED', 'Mã đã được sử dụng trước đó', [{ reason: 'REDEEMED', usedAt: iso(cv.usedAt) }]);
    if (cv.status === 'RESERVED') {
      if (cv.reservedInvoiceId?.toString() === inv._id.toString()) throw new AppError('INVALID_STATE', 'Voucher đã được áp vào hóa đơn này', [{ reason: 'ALREADY_APPLIED' }]);
      throw new AppError('VOUCHER_ALREADY_USED', 'Voucher đang được giữ cho hóa đơn khác', [{ reason: 'RESERVED' }]);
    }
    if (cv.status === 'LOCKED') throw notApplicable('LOCKED', 'Voucher đang bị khóa, không áp dụng được');
    if (cv.status === 'EXPIRED' || cv.expiresAt <= now) throw new AppError('VOUCHER_EXPIRED', 'Mã đã hết hạn sử dụng', [{ reason: 'EXPIRED', expiresAt: iso(cv.expiresAt) }]);
    if (!inv.customerId) throw notApplicable('CUSTOMER_REQUIRED', 'Chọn hội viên sở hữu voucher trước khi áp mã');
    if (cv.customerId.toString() !== inv.customerId.toString()) throw notApplicable('OWNER_MISMATCH', 'Voucher không thuộc hội viên của hóa đơn này');
    if (!template || template.status === 'DRAFT') throw notApplicable('TEMPLATE_INVALID', 'Mẫu voucher không còn hiệu lực');
    // Cộng dồn: voucher NONE không đi cùng voucher khác (mặc định §15)
    if (inv.appliedVouchers.length) {
      const others = await voucherInputs(inv, session);
      if (template.stackingPolicy !== 'WITH_OTHERS' || others.some((o) => o.voucher.stackingPolicy !== 'WITH_OTHERS')) {
        throw notApplicable('STACKING', 'Voucher không áp dụng đồng thời với voucher khác');
      }
    }
    // Thử tính với voucher mới
    const vouchers = [...(await voucherInputs(inv, session)), { voucher: template, customerVoucherId: cv._id, voucherCode: cv.voucherCode, name: template.name }];
    const r = computeInvoice({ lines: inv.items.map((l) => l.toObject()), area: inv.area, manualDiscount: inv.manualDiscount?.type ? inv.manualDiscount : null, vouchers, depositAmount: inv.depositAmount });
    const rej = r.rejectedVouchers.find((v) => v.customerVoucherId.toString() === cv._id.toString());
    if (rej) throw notApplicable(rej.reason, REASON_MESSAGES[rej.reason] ?? 'Voucher không thỏa điều kiện hóa đơn', rej.reason === 'MIN_INVOICE_AMOUNT' ? { minInvoiceAmount: template.minInvoiceAmount } : {});
    // Giữ voucher có điều kiện (chống 2 quầy cùng áp – TC-M17-15)
    const held = await CustomerVoucher.updateOne({ _id: cv._id, status: 'AVAILABLE' }, { $set: { status: 'RESERVED', reservedInvoiceId: inv._id, reservedAt: now } }, { session });
    if (!held.modifiedCount) throw new AppError('VOUCHER_ALREADY_USED', 'Voucher vừa được dùng ở quầy khác', [{ reason: 'CONCURRENT' }]);
    applyComputation(inv, r);
    inv.updatedBy = actor.id;
    await inv.save({ session });
    await audit(actor, requestId, 'INVOICE_VOUCHER_APPLY', inv, null, { voucherCode: cv.voucherCode, discount: r.appliedVouchers.at(-1).discountAmount }, null, session);
  });
  return presentInvoice(inv, actor, now);
}

export async function removeVoucher(id, customerVoucherId, { actor, requestId }, now = new Date()) {
  let inv;
  await mongoose.connection.transaction(async (session) => {
    inv = await findInvoiceOr404(id, session);
    assertPending(inv);
    const av = inv.appliedVouchers.find((v) => v.customerVoucherId?.toString() === customerVoucherId);
    if (!av) throw new AppError('NOT_FOUND', 'Voucher không có trong hóa đơn');
    await releaseVouchers([av.customerVoucherId], inv._id, session, now);
    inv.appliedVouchers = inv.appliedVouchers.filter((v) => v.customerVoucherId?.toString() !== customerVoucherId);
    await recompute(inv, session, now);
    inv.updatedBy = actor.id;
    await inv.save({ session });
    await audit(actor, requestId, 'INVOICE_VOUCHER_REMOVE', inv, { voucherCode: av.voucherCode }, null, null, session);
  });
  return presentInvoice(inv, actor, now);
}

// ---------------- UC-21 Hoàn tiền + UC-31 thu hồi điểm ----------------

async function nextRefundCode(now, session) {
  const day = new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10).replaceAll('-', '');
  const c = await mongoose.connection.db.collection('counters').findOneAndUpdate({ _id: `refund-${day}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
  return `RF-${day}-${String(c.seq).padStart(4, '0')}`;
}

export async function refundInvoice(id, { amount, reason, items }, { actor, requestId }, now = new Date()) {
  let inv;
  let refund;
  let reversal = { points: 0 };
  await mongoose.connection.transaction(async (session) => {
    reversal = { points: 0 };
    inv = await findInvoiceOr404(id, session);
    if (!['PAID', 'PARTIALLY_REFUNDED'].includes(inv.status)) throw new AppError('INVALID_STATE', 'Chỉ hoàn tiền hóa đơn đã thanh toán', [{ reason: 'NOT_PAID', status: inv.status }]);
    const remaining = inv.totalAmount - (inv.refundedAmount ?? 0);
    if (amount > remaining) throw new AppError('VALIDATION_ERROR', 'Số tiền hoàn vượt phần chưa hoàn', [{ field: 'body.amount', message: `Tối đa ${fmt(remaining)}đ`, max: remaining }]);
    const { refunds, byLine } = await refundedByLineOf(inv._id, session);
    let perLine;
    if (items?.length) {
      perLine = inv.items.map(() => 0);
      for (const it of items) {
        const line = inv.items[it.lineIndex];
        if (!line) throw new AppError('VALIDATION_ERROR', 'Dòng hàng không tồn tại', [{ field: 'body.items', message: `Không có dòng ${it.lineIndex}` }]);
        const lineRemain = line.lineAmount - (line.allocatedDiscount ?? 0) - (byLine[it.lineIndex] ?? 0);
        if (it.amount > lineRemain) throw new AppError('VALIDATION_ERROR', 'Số tiền hoàn của dòng vượt phần còn lại', [{ field: 'body.items', message: `Dòng ${it.lineIndex} còn ${fmt(lineRemain)}đ` }]);
        perLine[it.lineIndex] += it.amount;
      }
      if (perLine.reduce((s, x) => s + x, 0) !== amount) throw new AppError('VALIDATION_ERROR', 'Tổng tiền hoàn theo dòng phải bằng số tiền hoàn', [{ field: 'body.items', message: 'Tổng các dòng khác amount' }]);
    } else perLine = allocateRefund(amount, inv.items, byLine);
    const newByLine = inv.items.map((_, i) => (byLine[i] ?? 0) + (perLine[i] ?? 0));
    const refundCode = await nextRefundCode(now, session);
    const alreadyReversed = refunds.reduce((s, r) => s + (r.pointsReversed ?? 0), 0);
    reversal = await reverseForRefund(inv, { session, actor, refundedByLine: newByLine, alreadyReversed, refundCode });
    [refund] = await Refund.create(
      [
        {
          refundCode,
          invoiceId: inv._id,
          amount,
          refundedItems: perLine.map((a, i) => ({ lineIndex: i, amount: a })).filter((x) => x.amount > 0),
          reason,
          pointsReversed: reversal.points,
          pointTransactionId: reversal.transaction?._id ?? null,
          performedBy: actor.id,
        },
      ],
      { session },
    );
    const full = (inv.refundedAmount ?? 0) + amount >= inv.totalAmount;
    const won = await Invoice.updateOne(
      { _id: inv._id, status: inv.status, refundedAmount: inv.refundedAmount ?? 0 },
      { $inc: { refundedAmount: amount }, $set: { status: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED' } },
      { session },
    );
    if (!won.modifiedCount) throw new AppError('INVALID_STATE', 'Hóa đơn vừa được hoàn ở quầy khác', [{ reason: 'CONCURRENT_UPDATE' }]);
    if (inv.customerId) await Customer.updateOne({ _id: inv.customerId }, { $inc: { totalSpent: -amount, ...(full ? { totalVisits: -1 } : {}) } }, { session });
    await audit(actor, requestId, 'INVOICE_REFUND', inv, { refundedAmount: inv.refundedAmount ?? 0 }, { refundCode, amount, pointsReversed: reversal.points, full }, reason, session);
  });
  // Thông báo sau commit
  if (reversal.points > 0 && reversal.customer?.userId) {
    await notifySafe(reversal.customer.userId, {
      type: 'POINT_SPEND',
      title: 'Thu hồi điểm do hoàn tiền',
      message: `Hóa đơn ${inv.invoiceCode} được hoàn ${fmt(amount)}đ, thu hồi ${fmt(reversal.points)} điểm. Số dư: ${fmt(reversal.pointBalance)} điểm.`,
      referenceType: 'POINT_TRANSACTION',
      referenceId: reversal.transaction._id,
      referenceCode: reversal.transaction.transactionCode,
    });
    await notifyTierChange(reversal.customer.userId, reversal.tierChange);
  }
  if (reversal.negativeBalance) {
    const bosses = await User.find({ role: 'BOSS', status: 'ACTIVE', ...storeFilter() }, { _id: 1 }).lean();
    for (const b of bosses) {
      await notifySafe(b._id, {
        type: 'APPROVAL',
        title: '[Cảnh báo] Số dư điểm âm sau hoàn tiền',
        message: `Khách ${reversal.customer.customerCode} có số dư ${fmt(reversal.pointBalance)} điểm sau khi hoàn hóa đơn ${inv.invoiceCode}.`,
        referenceType: 'CUSTOMER',
        referenceId: reversal.customer._id,
        referenceCode: inv.invoiceCode,
      });
    }
  }
  const dto = await presentInvoice(await Invoice.findById(inv._id), actor, now);
  return { invoice: dto, refund: { id: refund._id.toString(), refundCode: refund.refundCode, amount: refund.amount, pointsReversed: refund.pointsReversed, refundedItems: refund.refundedItems }, negativeBalance: Boolean(reversal.negativeBalance) };
}

// ---------------- UC-62 Gắn khách sau thanh toán ----------------

export async function attachCustomer(id, { customerId, phone, reason }, { actor, requestId }, now = new Date()) {
  let inv;
  let earn = { points: 0 };
  await mongoose.connection.transaction(async (session) => {
    earn = { points: 0 };
    inv = await findInvoiceOr404(id, session);
    if (!['PAID', 'PARTIALLY_REFUNDED'].includes(inv.status)) throw new AppError('INVALID_STATE', 'Chỉ gắn khách cho hóa đơn đã thanh toán', [{ reason: 'NOT_PAID', status: inv.status }]);
    if (inv.customerId) throw new AppError('INVALID_STATE', 'Hóa đơn đã có hội viên', [{ reason: 'ALREADY_ATTACHED' }]);
    const expired = inv.paidAt.getTime() + ATTACH_WINDOW_HOURS * HOUR <= now.getTime();
    if (expired) {
      if (!actor.permissions.has('point.approve')) {
        throw new AppError('FORBIDDEN', 'Đã quá 24h kể từ khi xuất hóa đơn. Chỉ Boss Admin có quyền gắn khách & can thiệp dữ liệu!', [{ reason: 'ATTACH_WINDOW_EXPIRED' }]);
      }
      if (!reason || reason.trim().length < 5) throw new AppError('VALIDATION_ERROR', 'Quá 24h: bắt buộc nhập lý do', [{ field: 'body.reason', message: 'Nhập lý do (tối thiểu 5 ký tự)' }]);
    }
    let customer;
    if (customerId) customer = await findLiveCustomer(customerId, session);
    else {
      customer = await Customer.findOne({ phone, status: { $in: LIVE_CUSTOMER } }).session(session);
      if (!customer) throw new AppError('NOT_FOUND', 'Số điện thoại không thuộc hội viên nào', [{ field: 'body.phone', message: 'Không tìm thấy hội viên' }]);
    }
    // Update có điều kiện customerId = null → 2 nhân viên gắn cùng lúc chỉ 1 thành công
    const won = await Invoice.updateOne({ _id: inv._id, customerId: null }, { $set: { customerId: customer._id, attachedCustomerBy: actor.id, attachedCustomerAt: now } }, { session });
    if (!won.modifiedCount) throw new AppError('INVALID_STATE', 'Hóa đơn vừa được gắn khách ở quầy khác', [{ reason: 'ALREADY_ATTACHED' }]);
    inv.customerId = customer._id;
    const { byLine } = await refundedByLineOf(inv._id, session);
    const net = inv.totalAmount - (inv.refundedAmount ?? 0);
    await Customer.updateOne({ _id: customer._id }, { $inc: { totalSpent: net, totalVisits: 1 } }, { session });
    // Điểm theo cấu hình hiệu lực tại paidAt (không phải lúc gắn)
    earn = await earnForInvoice(inv, { session, actor, refundedByLine: byLine });
    await Invoice.updateOne({ _id: inv._id }, { $set: { earnedPoints: earn.points, pointConfigSnapshot: earn.snapshot ?? null } }, { session });
    await audit(actor, requestId, 'INVOICE_ATTACH_CUSTOMER', inv, { customerId: null }, { customerCode: customer.customerCode, earnedPoints: earn.points, lateAttach: expired }, reason || null, session);
  });
  if (earn.points > 0 && earn.customer?.userId) {
    await notifySafe(earn.customer.userId, {
      type: 'POINT_EARN',
      title: 'Bù điểm hóa đơn',
      message: `Hóa đơn ${inv.invoiceCode} đã được gắn vào tài khoản của bạn: +${fmt(earn.points)} điểm. Số dư mới: ${fmt(earn.pointBalance)} điểm.`,
      referenceType: 'POINT_TRANSACTION',
      referenceId: earn.transaction._id,
      referenceCode: earn.transaction.transactionCode,
    });
    await notifyTierChange(earn.customer.userId, earn.tierChange);
  }
  const dto = await presentInvoice(await Invoice.findById(inv._id), actor, now);
  return { ...dto, pointsEarned: earn.points };
}
