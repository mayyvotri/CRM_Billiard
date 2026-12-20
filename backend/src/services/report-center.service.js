import { Campaign } from '../models/Campaign.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { Invoice, PAID_STATUSES } from '../models/Invoice.js';
import { PointConfig } from '../models/PointConfig.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { Refund } from '../models/Refund.js';
import { Reward } from '../models/Reward.js';
import { RewardRedemption } from '../models/RewardRedemption.js';
import { Shift } from '../models/Shift.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { maskPhone } from '../utils/phone.js';

// Màn M31 "Báo cáo doanh thu, khách hàng & xuất dữ liệu" (UC-55, UC-56, UC-57), quyền report.full (Boss).
// Tất cả số liệu tính từ dữ liệu thật: invoices / refunds / shifts (§7), customers, pointTransactions, vouchers.
//
// Doanh thu (TC-M31-01/02):
// - Hóa đơn tính doanh thu: trạng thái PAID / PARTIALLY_REFUNDED / REFUNDED, theo paidAt trong kỳ (giờ VN).
// - Mỗi dòng hàng: Doanh thu gộp = lineAmount; Chiết khấu (voucher / giảm giá) = allocatedDiscount
//   (thiếu phân bổ → chia theo tỷ lệ, làm tròn xuống, phần dư cho dòng lớn nhất – quy tắc CLAUDE.md).
// - Hoàn tiền tính theo ngày hoàn (refund.createdAt trong kỳ), phân bổ về dòng theo refundedItems hoặc theo tỷ lệ.
// - Thực thu = Tiền bàn + F&B & khác − Chiết khấu − Hoàn = Σ totalAmount HĐ đã thanh toán − Σ hoàn trong kỳ.
// - Ca: hóa đơn theo shiftId; khoản hoàn theo ca đang mở lúc hoàn; không thuộc ca nào → dòng "Ngoài ca".
// Khách (TC-M31-05): khách mới = có HĐ thanh toán ĐẦU TIÊN trong kỳ; quay lại = có HĐ trong kỳ và đã có HĐ trước kỳ;
//   churn = khách đã từng ghé, lần ghé (HĐ thanh toán) gần nhất cách hiện tại > 30 ngày.

const VN = 7 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
export const CHURN_DAYS = 30;
const MAX_RANGE_DAYS = 366;
export const SERVICE_GROUPS = ['TABLE', 'FNB', 'OTHER'];
const GROUP_OF = { TABLE_POCKET: 'TABLE', TABLE_CARAM: 'TABLE', DRINK: 'FNB', FOOD: 'FNB', OTHER: 'OTHER' };
const LIVE = ['ACTIVE', 'LOCKED'];
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const change = (cur, prev) => (prev ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);
const vnKey = (d) => new Date(d.getTime() + VN).toISOString().slice(0, 10);
const startOfVnDay = (key) => new Date(Date.parse(`${key}T00:00:00Z`) - VN);

// ---------------- Kỳ báo cáo ----------------

/** Kỳ báo cáo [from, to) theo ngày VN; mặc định tháng hiện tại. Kèm kỳ liền trước cùng độ dài. */
export function resolveRange({ from, to }, now = new Date()) {
  const today = vnKey(now);
  const fromKey = from ?? `${today.slice(0, 8)}01`;
  const toKey = to ?? today;
  if (toKey < fromKey) throw new AppError('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'query.to', message: 'Ngày kết thúc phải sau hoặc bằng ngày bắt đầu' }]);
  const start = startOfVnDay(fromKey);
  const end = new Date(startOfVnDay(toKey).getTime() + DAY);
  const days = Math.round((end - start) / DAY);
  if (days > MAX_RANGE_DAYS) throw new AppError('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'query.from', message: `Kỳ báo cáo tối đa ${MAX_RANGE_DAYS} ngày` }]);
  return { from: start, to: end, fromKey, toKey, days, prevFrom: new Date(start.getTime() - days * DAY), prevTo: start };
}

// Nhãn ô thời gian theo độ chi tiết (giờ VN): day YYYY-MM-DD, week = thứ Hai đầu tuần, month YYYY-MM
function bucketKey(d, granularity) {
  const key = vnKey(d);
  if (granularity === 'month') return key.slice(0, 7);
  if (granularity === 'week') {
    const day = new Date(`${key}T00:00:00Z`);
    const dow = (day.getUTCDay() + 6) % 7; // 0 = thứ Hai
    return new Date(day.getTime() - dow * DAY).toISOString().slice(0, 10);
  }
  return key;
}
function bucketKeys(range, granularity) {
  const keys = [];
  for (let t = range.from.getTime(); t < range.to.getTime(); t += DAY) {
    const k = bucketKey(new Date(t), granularity);
    if (keys[keys.length - 1] !== k) keys.push(k);
  }
  return keys;
}

// ---------------- Phân bổ ----------------

// Phân bổ amount theo trọng số (làm tròn xuống, dư cho phần tử lớn nhất)
function allocate(amount, weights) {
  const total = weights.reduce((s, w) => s + w, 0);
  if (!total || !amount) return weights.map(() => 0);
  const out = weights.map((w) => Math.floor((amount * w) / total));
  const rest = amount - out.reduce((s, v) => s + v, 0);
  const maxIdx = weights.indexOf(Math.max(...weights));
  out[maxIdx] += rest;
  return out;
}
function lineDiscounts(inv) {
  const given = inv.items.map((l) => l.allocatedDiscount ?? 0);
  if (given.reduce((s, v) => s + v, 0) === (inv.discountAmount ?? 0)) return given;
  return allocate(inv.discountAmount ?? 0, inv.items.map((l) => l.lineAmount ?? 0));
}
function refundLines(refund, inv) {
  if (refund.refundedItems?.length) {
    const out = inv.items.map(() => 0);
    for (const r of refund.refundedItems) if (out[r.lineIndex] !== undefined) out[r.lineIndex] += r.amount;
    return out;
  }
  const disc = lineDiscounts(inv);
  return allocate(refund.amount, inv.items.map((l, i) => Math.max(0, (l.lineAmount ?? 0) - disc[i])));
}

// ---------------- Dữ liệu doanh thu ----------------

const shiftOfTime = (shifts, at) => shifts.find((s) => s.startAt <= at && (!s.endAt || at < s.endAt)) ?? null;

/**
 * Các "bút toán" doanh thu trong kỳ: mỗi dòng hàng của HĐ đã thanh toán + mỗi phần hoàn phân bổ về dòng.
 * { at, invoiceId, customerId, shiftId, area, group, gross, discount, refund, hours, qty }
 */
async function loadEntries(range, { area, shift, services }) {
  const invFilter = { status: { $in: PAID_STATUSES }, paidAt: { $gte: range.from, $lt: range.to }, ...(area ? { area } : {}) };
  const [invoices, refunds, shifts] = await Promise.all([
    Invoice.find(invFilter).lean(),
    Refund.find({ createdAt: { $gte: range.from, $lt: range.to } }).populate('invoiceId').lean(),
    Shift.find({ startAt: { $lt: range.to }, $or: [{ endAt: null }, { endAt: { $gt: new Date(range.from.getTime() - DAY) } }] }).sort({ startAt: -1 }).lean(),
  ]);
  const shiftById = new Map(shifts.map((s) => [s._id.toString(), s]));
  const extraShiftIds = invoices.map((i) => i.shiftId?.toString()).filter((id) => id && !shiftById.has(id));
  if (extraShiftIds.length) for (const s of await Shift.find({ _id: { $in: extraShiftIds } }).lean()) shiftById.set(s._id.toString(), s);
  const groups = services?.length ? new Set(services) : null;
  const entries = [];
  const push = (e) => {
    if (groups && !groups.has(e.group)) return;
    if (shift) {
      const s = e.shiftId ? shiftById.get(e.shiftId) : null;
      if (!s || s.name !== shift) return;
    }
    entries.push(e);
  };
  for (const inv of invoices) {
    const disc = lineDiscounts(inv);
    inv.items.forEach((l, i) => {
      push({
        at: inv.paidAt,
        invoiceId: inv._id.toString(),
        customerId: inv.customerId ? inv.customerId.toString() : null,
        shiftId: inv.shiftId ? inv.shiftId.toString() : null,
        area: inv.area,
        group: GROUP_OF[l.category] ?? 'OTHER',
        gross: l.lineAmount ?? 0,
        discount: disc[i],
        refund: 0,
        hours: l.startAt && l.endAt ? (l.endAt - l.startAt) / 3_600_000 : 0,
        qty: l.quantity ?? 0,
        category: l.category,
      });
    });
  }
  for (const r of refunds) {
    const inv = r.invoiceId;
    if (!inv || (area && inv.area !== area)) continue;
    const s = shiftOfTime(shifts, r.createdAt);
    refundLines(r, inv).forEach((amount, i) => {
      if (!amount) return;
      push({
        at: r.createdAt,
        invoiceId: null,
        customerId: inv.customerId ? inv.customerId.toString() : null,
        shiftId: s ? s._id.toString() : null,
        area: inv.area,
        group: GROUP_OF[inv.items[i].category] ?? 'OTHER',
        gross: 0,
        discount: 0,
        refund: amount,
        hours: 0,
        qty: 0,
        category: inv.items[i].category,
      });
    });
  }
  return { entries, shiftById };
}

const net = (e) => e.gross - e.discount - e.refund;
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);

function summarize(entries) {
  const byGroup = Object.fromEntries(SERVICE_GROUPS.map((g) => [g, 0]));
  for (const e of entries) byGroup[e.group] += net(e);
  const invoiceIds = new Set(entries.filter((e) => e.invoiceId).map((e) => e.invoiceId));
  const total = sum(entries, net);
  return {
    netRevenue: total,
    grossRevenue: sum(entries, (e) => e.gross),
    discountTotal: sum(entries, (e) => e.discount),
    refundTotal: sum(entries, (e) => e.refund),
    invoiceCount: invoiceIds.size,
    averageOrderValue: invoiceIds.size ? Math.round(total / invoiceIds.size) : 0,
    byGroup,
    tableHours: Math.round(sum(entries.filter((e) => e.group === 'TABLE'), (e) => e.hours) * 10) / 10,
    fnbQuantity: sum(entries.filter((e) => e.group === 'FNB'), (e) => e.qty),
  };
}

async function shiftRows(entries, shiftById) {
  const map = new Map();
  for (const e of entries) {
    const key = e.shiftId ?? 'NONE';
    if (!map.has(key)) map.set(key, { key, invoices: new Set(), table: 0, fnb: 0, discount: 0, refund: 0 });
    const r = map.get(key);
    if (e.invoiceId) r.invoices.add(e.invoiceId);
    if (e.group === 'TABLE') r.table += e.gross;
    else r.fnb += e.gross;
    r.discount += e.discount;
    r.refund += e.refund;
  }
  const staffIds = new Set();
  for (const k of map.keys()) for (const id of shiftById.get(k)?.staffIds ?? []) staffIds.add(id.toString());
  const users = new Map((await User.find({ _id: { $in: [...staffIds] } }, { fullName: 1 })).map((u) => [u._id.toString(), u.fullName]));
  const rows = [...map.values()].map((r) => {
    const s = shiftById.get(r.key);
    return {
      shiftId: s ? r.key : null,
      shiftDate: s?.shiftDate ?? null,
      name: s?.name ?? 'Ngoài ca',
      startAt: s ? s.startAt.toISOString() : null,
      endAt: s?.endAt ? s.endAt.toISOString() : null,
      status: s?.status ?? null,
      staffNames: (s?.staffIds ?? []).map((id) => users.get(id.toString())).filter(Boolean),
      invoiceCount: r.invoices.size,
      tableRevenue: r.table,
      fnbRevenue: r.fnb,
      discount: r.discount,
      refund: r.refund,
      // TC-M31-02: Thực thu = Tiền bàn + F&B − Voucher − Hoàn
      netRevenue: r.table + r.fnb - r.discount - r.refund,
    };
  });
  rows.sort((a, b) => (b.startAt ?? '').localeCompare(a.startAt ?? ''));
  const total = {
    invoiceCount: sum(rows, (r) => r.invoiceCount),
    tableRevenue: sum(rows, (r) => r.tableRevenue),
    fnbRevenue: sum(rows, (r) => r.fnbRevenue),
    discount: sum(rows, (r) => r.discount),
    refund: sum(rows, (r) => r.refund),
    netRevenue: sum(rows, (r) => r.netRevenue),
  };
  return { rows, total };
}

/** UC-55 tab Doanh thu. */
export async function revenueReport(query, now = new Date()) {
  const range = resolveRange(query, now);
  const filters = { area: query.area, shift: query.shift, services: query.services };
  const [{ entries, shiftById }, prev, shiftNames] = await Promise.all([
    loadEntries(range, filters),
    loadEntries({ from: range.prevFrom, to: range.prevTo }, filters),
    Shift.distinct('name'),
  ]);
  const s = summarize(entries);
  const p = summarize(prev.entries);
  const keys = bucketKeys(range, query.granularity);
  const buckets = new Map(keys.map((k) => [k, { start: k, TABLE: 0, FNB: 0, OTHER: 0, net: 0 }]));
  for (const e of entries) {
    const b = buckets.get(bucketKey(e.at, query.granularity));
    if (!b) continue;
    b[e.group] += net(e);
    b.net += net(e);
  }
  const areaMap = new Map();
  for (const e of entries) areaMap.set(e.area ?? 'NONE', (areaMap.get(e.area ?? 'NONE') ?? 0) + net(e));
  const areas = [...areaMap.entries()].map(([area, revenue]) => ({ area: area === 'NONE' ? null : area, revenue, share: pct(revenue, s.netRevenue) })).sort((a, b) => b.revenue - a.revenue);
  const shifts = await shiftRows(entries, shiftById);
  const peak = [...buckets.values()].reduce((best, b) => (b.net > (best?.net ?? 0) ? b : best), null);
  return {
    range: { from: range.fromKey, to: range.toKey, granularity: query.granularity, days: range.days },
    filters: { area: query.area ?? null, shift: query.shift ?? null, services: query.services ?? SERVICE_GROUPS },
    kpis: {
      ...s,
      tableShare: pct(s.byGroup.TABLE, s.netRevenue),
      fnbShare: pct(s.byGroup.FNB, s.netRevenue),
      netChangePercent: change(s.netRevenue, p.netRevenue),
      aovChangePercent: change(s.averageOrderValue, p.averageOrderValue),
    },
    chart: { buckets: [...buckets.values()], peak: peak && peak.net > 0 ? peak : null },
    areas,
    shifts,
    shiftOptions: shiftNames.sort(),
    isEmpty: entries.length === 0,
  };
}

// ---------------- UC-56 khách hàng ----------------

export async function churnList({ limit = 20 } = {}, viewer = null, now = new Date()) {
  const cutoff = new Date(now.getTime() - CHURN_DAYS * DAY);
  const rows = await Invoice.aggregate([
    { $match: { status: { $in: PAID_STATUSES }, customerId: { $ne: null } } },
    { $group: { _id: '$customerId', lastVisit: { $max: '$paidAt' } } },
    { $match: { lastVisit: { $lt: cutoff } } },
  ]);
  const last = new Map(rows.map((r) => [r._id.toString(), r.lastVisit]));
  const customers = await Customer.find({ _id: { $in: rows.map((r) => r._id) }, status: { $in: LIVE } }).sort({ totalSpent: -1, _id: 1 });
  const canViewPhone = viewer?.permissions?.has('customer.viewFullPhone') ?? false;
  const items = customers.map((c) => {
    const lv = last.get(c._id.toString());
    return {
      id: c._id.toString(),
      customerCode: c.customerCode,
      fullName: c.fullName,
      customerTier: c.customerTier,
      phone: canViewPhone ? c.phone : maskPhone(c.phone),
      totalSpent: c.totalSpent ?? 0,
      lastVisitAt: lv.toISOString(),
      daysSinceVisit: Math.floor((now - lv) / DAY),
    };
  });
  return { total: items.length, items: limit ? items.slice(0, limit) : items, customerIds: items.map((i) => i.id) };
}

export async function customerReport(query, viewer, now = new Date()) {
  const range = resolveRange(query, now);
  const match = { status: { $in: PAID_STATUSES }, customerId: { $ne: null }, paidAt: { $gte: range.from, $lt: range.to }, ...(query.area ? { area: query.area } : {}) };
  const inRange = await Invoice.find(match, { customerId: 1, paidAt: 1, totalAmount: 1 }).lean();
  const ids = [...new Set(inRange.map((i) => i.customerId.toString()))];
  const firsts = await Invoice.aggregate([
    { $match: { status: { $in: PAID_STATUSES }, customerId: { $in: inRange.map((i) => i.customerId) } } },
    { $group: { _id: '$customerId', first: { $min: '$paidAt' } } },
  ]);
  const firstOf = new Map(firsts.map((r) => [r._id.toString(), r.first]));
  const isNew = (id) => firstOf.get(id) >= range.from;
  const newIds = ids.filter(isNew);
  const returningIds = ids.filter((id) => !isNew(id));
  const returningSet = new Set(returningIds);
  const revenueReturning = sum(inRange.filter((i) => returningSet.has(i.customerId.toString())), (i) => i.totalAmount);
  const revenueAll = sum(inRange, (i) => i.totalAmount);
  // Biểu đồ: mỗi ô đếm khách mới (HĐ đầu tiên rơi vào ô) và khách quay lại (đã ghé trước ô)
  const keys = bucketKeys(range, query.granularity);
  const buckets = new Map(keys.map((k) => [k, { start: k, newSet: new Set(), retSet: new Set() }]));
  for (const inv of inRange) {
    const k = bucketKey(inv.paidAt, query.granularity);
    const b = buckets.get(k);
    if (!b) continue;
    const id = inv.customerId.toString();
    if (bucketKey(firstOf.get(id), query.granularity) === k) b.newSet.add(id);
    else b.retSet.add(id);
  }
  const [newRegistrations, churn] = await Promise.all([Customer.countDocuments({ createdAt: { $gte: range.from, $lt: range.to } }), churnList({ limit: 20 }, viewer, now)]);
  return {
    range: { from: range.fromKey, to: range.toKey, granularity: query.granularity },
    kpis: {
      activeCustomers: ids.length,
      newCustomers: newIds.length,
      returningCustomers: returningIds.length,
      retentionRate: pct(returningIds.length, ids.length),
      averageVisits: ids.length ? Math.round((inRange.length / ids.length) * 10) / 10 : 0,
      returningRevenueShare: pct(revenueReturning, revenueAll),
      newRegistrations,
    },
    chart: [...buckets.values()].map((b) => ({ start: b.start, newCustomers: b.newSet.size, returningCustomers: b.retSet.size })),
    churn: { thresholdDays: CHURN_DAYS, total: churn.total, items: churn.items },
  };
}

// ---------------- UC-57 điểm & voucher ----------------

async function pointValueNow(now) {
  const cfg = await PointConfig.findOne({ status: 'ACTIVE', startAt: { $lte: now } }).sort({ startAt: -1 });
  return cfg?.pointValue ?? 100;
}

export async function pointsReport(query, now = new Date()) {
  const range = resolveRange(query, now);
  const inRange = { createdAt: { $gte: range.from, $lt: range.to } };
  const [outstandingAgg, pointValue, txAgg, topAgg, redemptionTotal, issuedVouchers, voucherInvoices, campaignAgg] = await Promise.all([
    Customer.aggregate([{ $match: { status: { $in: LIVE } } }, { $group: { _id: null, n: { $sum: '$pointBalance' } } }]),
    pointValueNow(now),
    PointTransaction.aggregate([{ $match: inRange }, { $group: { _id: '$type', plus: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } }, minus: { $sum: { $cond: [{ $lt: ['$points', 0] }, '$points', 0] } } } }]),
    RewardRedemption.aggregate([{ $match: { ...inRange, status: { $ne: 'CANCELLED' } } }, { $group: { _id: '$rewardId', count: { $sum: 1 }, points: { $sum: '$pointsUsed' } } }, { $sort: { count: -1, _id: 1 } }, { $limit: 5 }]),
    RewardRedemption.countDocuments({ ...inRange, status: { $ne: 'CANCELLED' } }),
    CustomerVoucher.aggregate([{ $match: { issuedAt: { $gte: range.from, $lt: range.to } } }, { $group: { _id: null, issued: { $sum: 1 }, redeemed: { $sum: { $cond: [{ $eq: ['$status', 'REDEEMED'] }, 1, 0] } } } }]),
    Invoice.aggregate([
      { $match: { status: { $in: PAID_STATUSES }, paidAt: { $gte: range.from, $lt: range.to }, 'appliedVouchers.0': { $exists: true } } },
      { $group: { _id: null, revenue: { $sum: '$totalAmount' }, discount: { $sum: { $sum: '$appliedVouchers.discountAmount' } } } },
    ]),
    CustomerVoucher.aggregate([
      { $match: { issuedAt: { $gte: range.from, $lt: range.to }, campaignId: { $ne: null } } },
      { $group: { _id: '$campaignId', issued: { $sum: 1 }, redeemed: { $sum: { $cond: [{ $eq: ['$status', 'REDEEMED'] }, 1, 0] } } } },
      { $sort: { issued: -1, _id: 1 } },
      { $limit: 5 },
    ]),
  ]);
  const tx = Object.fromEntries(txAgg.map((r) => [r._id, r]));
  const outstanding = outstandingAgg[0]?.n ?? 0;
  const rewards = new Map((await Reward.find({ _id: { $in: topAgg.map((r) => r._id) } }, { name: 1 })).map((r) => [r._id.toString(), r.name]));
  const camps = new Map((await Campaign.find({ _id: { $in: campaignAgg.map((r) => r._id) } }, { name: 1, code: 1 })).map((c) => [c._id.toString(), c]));
  const v = issuedVouchers[0] ?? { issued: 0, redeemed: 0 };
  const vi = voucherInvoices[0] ?? { revenue: 0, discount: 0 };
  return {
    range: { from: range.fromKey, to: range.toKey },
    points: {
      outstanding,
      pointValue,
      // TC-M31-06: công nợ dự phòng = điểm lưu hành × giá trị 1 điểm
      liability: outstanding * pointValue,
      issued: (tx.EARN?.plus ?? 0) + (tx.ADJUSTMENT?.plus ?? 0),
      spent: -((tx.REDEEM?.minus ?? 0) + (tx.CLAIM_VOUCHER?.minus ?? 0)),
      refunded: tx.REDEEM_REFUND?.plus ?? 0,
      reversed: -(tx.REVERSAL?.minus ?? 0),
    },
    topRewards: topAgg.map((r, i) => ({ rank: i + 1, rewardId: r._id.toString(), name: rewards.get(r._id.toString()) ?? '(đã xóa)', count: r.count, points: r.points })),
    redemptionTotal,
    vouchers: {
      issued: v.issued,
      redeemed: v.redeemed,
      // TC-M31-07: burn rate = đã dùng / đã phát
      burnRate: pct(v.redeemed, v.issued),
      discountTotal: vi.discount,
      revenueWithVoucher: vi.revenue,
      roi: vi.discount ? Math.round((vi.revenue / vi.discount) * 10) / 10 : null,
    },
    campaigns: campaignAgg.map((r) => ({ campaignId: r._id.toString(), code: camps.get(r._id.toString())?.code ?? null, name: camps.get(r._id.toString())?.name ?? '(đã xóa)', issued: r.issued, redeemed: r.redeemed, burnRate: pct(r.redeemed, r.issued) })),
  };
}
