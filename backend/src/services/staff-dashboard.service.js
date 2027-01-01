import mongoose from 'mongoose';
import { Campaign } from '../models/Campaign.js';
import { CampaignVoucher } from '../models/CampaignVoucher.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { Invoice, PAID_STATUSES } from '../models/Invoice.js';
import { PointAdjustmentRequest } from '../models/PointAdjustmentRequest.js';
import { RewardRedemption } from '../models/RewardRedemption.js';
import { Shift } from '../models/Shift.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { Table } from '../models/Table.js';
import { User } from '../models/User.js';
import { maskPhone } from '../utils/phone.js';
import { summarizeTables } from './catalog.service.js';

// Màn M36 "Dashboard nhân viên" (UC-B09): số liệu ca CÁ NHÂN của Staff đang đăng nhập.
// - staffId luôn lấy từ token (TC-M36-02, TC-B09-01), không nhận từ client.
// - Phạm vi: shift = ca đang mở có mình (không có → tính theo hôm nay), today = từ 00:00 giờ VN, 7d = 7 ngày gần nhất.
// - Kỳ trước = khoảng liền trước, cùng độ dài; kỳ trước = 0 → changePercent = null (không chia cho 0, TC-M36-07).
// - SĐT khách luôn che (TC-M36-17).

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// UC-62: hóa đơn đã thanh toán được gắn khách trong 24 giờ (storeSettings.attachCustomerWindowHours mặc định)
export const ATTACH_WINDOW_HOURS = 24;
// Khung giờ tối thiểu hiển thị trên biểu đồ ca (giờ chưa tới hiện "--")
const SHIFT_CHART_MIN_HOURS = 8;
const ACTIVITY_LIMIT = 10;
const TASK_LIMIT_PER_TYPE = 10;
const CAMPAIGN_LIMIT = 3;
// Bàn giữ chỗ hiện vào "Việc cần làm" khi tới giờ trong vòng 60 phút tới (hoặc đã tới giờ mà khách chưa nhận bàn, TC-M36-14)
export const RESERVATION_LOOKAHEAD_MIN = 60;

const iso = (d) => (d ? new Date(d).toISOString() : null);

/** 00:00 giờ VN của ngày chứa thời điểm t (trả mốc UTC) */
function startOfVnDay(t) {
  const vn = new Date(t.getTime() + VN_OFFSET_MS);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()) - VN_OFFSET_MS);
}
/** Đầu giờ (theo giờ VN, trùng với UTC vì lệch nguyên giờ) */
const startOfHour = (t) => new Date(Math.floor(t.getTime() / HOUR) * HOUR);
const pad = (n) => String(n).padStart(2, '0');
const vnHourLabel = (t) => `${pad(new Date(t.getTime() + VN_OFFSET_MS).getUTCHours())}:00`;
function vnDayLabel(t) {
  const vn = new Date(t.getTime() + VN_OFFSET_MS);
  return `${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}`;
}

/** % thay đổi, 1 chữ số thập phân; kỳ trước 0 → null */
export function changePercent(current, previous) {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/**
 * Xác định khoảng thời gian theo phạm vi.
 * @returns {{ range, from: Date, to: Date, prevFrom: Date, prevTo: Date, shift: object|null, fallback: boolean }}
 */
export async function resolvePeriod(range, staffId, now) {
  let shift = null;
  // Ca đang mở có nhân viên này (dùng cho hero và phạm vi "shift")
  shift = await Shift.findOne({ status: 'OPEN', staffIds: staffId, startAt: { $lte: now } }).sort({ startAt: -1 }).lean();

  let from;
  let fallback = false;
  if (range === '7d') from = new Date(now.getTime() - 7 * DAY);
  else if (range === 'shift' && shift) from = shift.startAt;
  else {
    from = startOfVnDay(now);
    fallback = range === 'shift'; // chưa mở ca → tính theo hôm nay
  }
  const length = now.getTime() - from.getTime();
  return { range, from, to: now, prevFrom: new Date(from.getTime() - length), prevTo: from, shift, fallback };
}

// ---- KPI ----

async function kpiFor(staffId, from, to) {
  const paid = await Invoice.find(
    { staffId, status: { $in: PAID_STATUSES }, paidAt: { $gte: from, $lt: to } },
    { totalAmount: 1, refundedAmount: 1, paymentMethod: 1, customerId: 1, paidAt: 1 },
  ).lean();

  const revenue = { total: 0, cash: 0, transfer: 0, other: 0 };
  const members = new Set();
  for (const inv of paid) {
    const net = (inv.totalAmount ?? 0) - (inv.refundedAmount ?? 0);
    revenue.total += net;
    if (inv.paymentMethod === 'CASH') revenue.cash += net;
    else if (inv.paymentMethod === 'TRANSFER') revenue.transfer += net;
    else revenue.other += net;
    if (inv.customerId) members.add(inv.customerId.toString());
  }

  const [newMembers, vouchers, gifts] = await Promise.all([
    Customer.countDocuments({ createdBy: staffId, createdAt: { $gte: from, $lt: to } }),
    CustomerVoucher.countDocuments({ verifiedBy: staffId, status: 'REDEEMED', usedAt: { $gte: from, $lt: to } }),
    RewardRedemption.countDocuments({ verifiedBy: staffId, status: 'COMPLETED', verifiedAt: { $gte: from, $lt: to } }),
  ]);

  return { paid, revenue, membersServed: members.size, newMembers, vouchers, gifts };
}

// ---- Biểu đồ ----

/**
 * Hóa đơn theo giờ (ca / hôm nay) hoặc theo ngày (7 ngày). Tổng các cột = KPI hóa đơn đã thanh toán (TC-M36-09).
 * Cột của thời điểm chưa tới: future = true (giao diện hiện "--").
 */
export function buildChart(period, paid, now) {
  const daily = period.range === '7d';
  const step = daily ? DAY : HOUR;
  let start;
  let count;
  if (daily) {
    start = startOfVnDay(period.from);
    count = Math.round((startOfVnDay(now).getTime() - start.getTime()) / DAY) + 1;
  } else if (period.range === 'shift' && period.shift) {
    start = startOfHour(period.from);
    const elapsed = Math.floor((now.getTime() - start.getTime()) / HOUR) + 1;
    count = Math.max(elapsed, SHIFT_CHART_MIN_HOURS);
  } else {
    start = startOfVnDay(now);
    count = 24;
  }

  const buckets = Array.from({ length: count }, (_, i) => {
    const at = new Date(start.getTime() + i * step);
    return { startAt: at.toISOString(), label: daily ? vnDayLabel(at) : vnHourLabel(at), invoices: 0, revenue: 0, future: at > now, current: false };
  });
  for (const inv of paid) {
    // 7 ngày: cột theo ngày VN; còn lại: theo giờ
    const key = daily ? startOfVnDay(inv.paidAt) : startOfHour(inv.paidAt);
    const i = Math.round((key.getTime() - start.getTime()) / step);
    if (i < 0 || i >= count) continue;
    buckets[i].invoices += 1;
    buckets[i].revenue += (inv.totalAmount ?? 0) - (inv.refundedAmount ?? 0);
  }
  const currentKey = (daily ? startOfVnDay(now) : startOfHour(now)).toISOString();
  let peak = null;
  for (const b of buckets) {
    b.current = b.startAt === currentKey;
    if (b.invoices > 0 && (!peak || b.invoices > peak.invoices)) peak = b;
  }
  return { granularity: daily ? 'day' : 'hour', buckets, peakStartAt: peak ? peak.startAt : null };
}

// ---- Việc cần làm trong ca ----

const customerBrief = (c) => (c ? { id: c._id.toString(), customerCode: c.customerCode, fullName: c.fullName, phone: maskPhone(c.phone) } : null);

function invoiceSummary(inv) {
  const names = (inv.items ?? []).slice(0, 3).map((l) => (l.quantity > 1 ? `${l.quantity} ${l.name}` : l.name));
  const more = (inv.items ?? []).length > 3 ? ` +${inv.items.length - 3} món` : '';
  return names.join(' + ') + more;
}

async function buildTasks(staffId, now, tables) {
  const attachFrom = new Date(now.getTime() - ATTACH_WINDOW_HOURS * HOUR);
  const [pending, unattached, pickups, adjustments] = await Promise.all([
    Invoice.find({ staffId, status: 'PENDING', earnQr: null }).sort({ createdAt: -1 }).limit(TASK_LIMIT_PER_TYPE).lean(),
    Invoice.find({ staffId, status: 'PAID', customerId: null, paidAt: { $gt: attachFrom, $lte: now } })
      .sort({ paidAt: 1 })
      .limit(TASK_LIMIT_PER_TYPE)
      .lean(),
    // Quà chờ trao: của cả quán (ai đứng quầy cũng trao được)
    RewardRedemption.find({ status: 'PENDING', pickupDeadline: { $gt: now } })
      .sort({ createdAt: -1 })
      .limit(TASK_LIMIT_PER_TYPE)
      .populate('rewardId', 'name')
      .populate('customerId', 'customerCode fullName phone')
      .lean(),
    // Yêu cầu điều chỉnh điểm của mình: đang chờ + vừa được duyệt/từ chối trong 24h (TC-M36-15)
    PointAdjustmentRequest.find({
      requestedBy: staffId,
      $or: [{ status: 'PENDING_APPROVAL' }, { reviewedAt: { $gt: new Date(now.getTime() - DAY) } }],
    })
      .sort({ createdAt: -1 })
      .limit(TASK_LIMIT_PER_TYPE)
      .populate('customerId', 'customerCode fullName phone')
      .lean(),
  ]);

  const tasks = [];
  for (const inv of pending) {
    tasks.push({
      type: 'PENDING_INVOICE',
      id: inv._id.toString(),
      invoiceCode: inv.invoiceCode,
      area: inv.area,
      tableCode: inv.tableCode,
      summary: invoiceSummary(inv),
      totalAmount: inv.totalAmount ?? 0,
      createdAt: iso(inv.createdAt),
    });
  }
  for (const inv of unattached) {
    tasks.push({
      type: 'UNATTACHED_INVOICE',
      id: inv._id.toString(),
      invoiceCode: inv.invoiceCode,
      area: inv.area,
      tableCode: inv.tableCode,
      totalAmount: inv.totalAmount ?? 0,
      paidAt: iso(inv.paidAt),
      attachDeadline: iso(new Date(inv.paidAt.getTime() + ATTACH_WINDOW_HOURS * HOUR)),
    });
  }
  for (const r of pickups) {
    tasks.push({
      type: 'REDEMPTION_PICKUP',
      id: r._id.toString(),
      redemptionCode: r.redemptionCode,
      rewardName: r.rewardId?.name ?? null,
      customer: customerBrief(r.customerId),
      pickupDeadline: iso(r.pickupDeadline),
      createdAt: iso(r.createdAt),
    });
  }
  for (const a of adjustments) {
    tasks.push({
      type: 'ADJUSTMENT_REQUEST',
      id: a._id.toString(),
      status: a.status,
      points: a.points,
      reason: a.reason,
      reviewNote: a.reviewNote || null,
      customer: customerBrief(a.customerId),
      createdAt: iso(a.createdAt),
      reviewedAt: iso(a.reviewedAt),
    });
  }
  // Bàn giữ chỗ sắp tới giờ: của cả quán (ai đứng quầy cũng đón khách), bàn đang kinh doanh và chưa có khách chơi
  const until = now.getTime() + RESERVATION_LOOKAHEAD_MIN * 60 * 1000;
  const reserved = tables
    .filter((t) => t.status === 'ACTIVE' && !t.session && t.reservation && new Date(t.reservation.reserveAt).getTime() <= until)
    .sort((a, b) => new Date(a.reservation.reserveAt) - new Date(b.reservation.reserveAt))
    .slice(0, TASK_LIMIT_PER_TYPE);
  for (const t of reserved) {
    const r = t.reservation;
    tasks.push({
      type: 'RESERVATION_SOON',
      id: t._id.toString(),
      tableCode: t.tableCode,
      area: t.area,
      customerName: r.customerName,
      phone: r.phone ? maskPhone(r.phone) : null,
      reserveAt: iso(r.reserveAt),
      depositAmount: r.depositAmount ?? 0,
      note: r.note || null,
    });
  }
  return tasks;
}

// ---- Hoạt động gần đây của tôi ----

async function buildActivities(staffId) {
  const [invoices, vouchers, gifts, customers, adjustments] = await Promise.all([
    Invoice.find({ staffId, status: { $in: PAID_STATUSES }, paidAt: { $ne: null } })
      .sort({ paidAt: -1 })
      .limit(ACTIVITY_LIMIT)
      .lean(),
    CustomerVoucher.find({ verifiedBy: staffId, status: 'REDEEMED', usedAt: { $ne: null } })
      .sort({ usedAt: -1 })
      .limit(ACTIVITY_LIMIT)
      .populate('voucherId', 'name')
      .populate('customerId', 'customerCode fullName phone')
      .lean(),
    RewardRedemption.find({ verifiedBy: staffId, status: 'COMPLETED', verifiedAt: { $ne: null } })
      .sort({ verifiedAt: -1 })
      .limit(ACTIVITY_LIMIT)
      .populate('rewardId', 'name')
      .populate('customerId', 'customerCode fullName phone')
      .lean(),
    Customer.find({ createdBy: staffId }).sort({ createdAt: -1 }).limit(ACTIVITY_LIMIT).lean(),
    PointAdjustmentRequest.find({ requestedBy: staffId })
      .sort({ createdAt: -1 })
      .limit(ACTIVITY_LIMIT)
      .populate('customerId', 'customerCode fullName phone')
      .lean(),
  ]);

  const list = [
    ...invoices.map((inv) => ({
      type: 'INVOICE_PAID',
      at: iso(inv.paidAt),
      referenceId: inv._id.toString(),
      referenceCode: inv.invoiceCode,
      area: inv.area,
      tableCode: inv.tableCode,
      amount: (inv.totalAmount ?? 0) - (inv.refundedAmount ?? 0),
      paymentMethod: inv.paymentMethod,
      customer: null,
    })),
    ...vouchers.map((v) => ({
      type: 'VOUCHER_REDEEMED',
      at: iso(v.usedAt),
      referenceId: v._id.toString(),
      referenceCode: v.voucherCode,
      name: v.voucherId?.name ?? null,
      customer: customerBrief(v.customerId),
    })),
    ...gifts.map((r) => ({
      type: 'GIFT_HANDED',
      at: iso(r.verifiedAt),
      referenceId: r._id.toString(),
      referenceCode: r.redemptionCode,
      name: r.rewardId?.name ?? null,
      customer: customerBrief(r.customerId),
    })),
    ...customers.map((c) => ({
      type: 'CUSTOMER_CREATED',
      at: iso(c.createdAt),
      referenceId: c._id.toString(),
      referenceCode: c.customerCode,
      customer: customerBrief(c),
    })),
    ...adjustments.map((a) => ({
      type: 'ADJUSTMENT_REQUESTED',
      at: iso(a.createdAt),
      referenceId: a._id.toString(),
      referenceCode: null,
      points: a.points,
      status: a.status,
      customer: customerBrief(a.customerId),
    })),
  ];
  list.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return list.slice(0, ACTIVITY_LIMIT);
}

// ---- Chiến dịch đang chạy (TC-M36-21) ----

async function buildCampaigns(now) {
  const camps = await Campaign.find({
    status: 'PUBLISHED',
    paused: { $ne: true },
    closedAt: null,
    announceAt: { $lte: now },
    claimStartAt: { $lte: now },
    claimEndAt: { $gt: now },
  })
    .sort({ claimEndAt: 1 })
    .populate('voucherId', 'name discountType discountValue maxDiscountAmount')
    .lean();
  if (!camps.length) return [];

  const remaining = await CampaignVoucher.aggregate([
    { $match: { campaignId: { $in: camps.map((c) => c._id) } } },
    { $group: { _id: '$campaignId', remaining: { $sum: '$remainingQuantity' } } },
  ]);
  const byId = new Map(remaining.map((r) => [r._id.toString(), r.remaining]));

  return camps
    .map((c) => ({
      id: c._id.toString(),
      code: c.code,
      name: c.name,
      description: c.description,
      claimMode: c.claimMode,
      pointsRequired: c.pointsRequired,
      claimEndAt: c.noEndDate ? null : iso(c.claimEndAt),
      remainingQuantity: byId.get(c._id.toString()) ?? 0,
      voucher: c.voucherId
        ? {
            name: c.voucherId.name,
            discountType: c.voucherId.discountType,
            discountValue: c.voucherId.discountValue,
            maxDiscountAmount: c.voucherId.maxDiscountAmount ?? null,
          }
        : null,
    }))
    .filter((c) => c.remainingQuantity > 0) // hết suất không còn "đang chạy" (SOLD_OUT)
    .slice(0, CAMPAIGN_LIMIT);
}

// ---- API ----

/**
 * GET /api/v1/staff/dashboard?range=shift|today|7d
 * @param {object} actor req.user (id lấy từ JWT)
 * @param {{ range: 'shift'|'today'|'7d' }} query
 */
export async function getStaffDashboard(actor, { range }, now = new Date()) {
  const staffId = new mongoose.Types.ObjectId(actor.id);
  const period = await resolvePeriod(range, staffId, now);
  // Bàn chơi: dùng cho khối "Tình trạng bàn chơi" (TC-M36-10, cùng cách đếm với GET /catalog/tables) và việc giữ chỗ
  const tables = await Table.find({}, { tableCode: 1, area: 1, status: 1, session: 1, reservation: 1 }).lean();

  const [user, profile, cur, prev, tasks, activities, campaigns] = await Promise.all([
    User.findById(staffId, { fullName: 1, role: 1 }).lean(),
    StaffProfile.findOne({ userId: staffId }, { employeeCode: 1, position: 1 }).lean(),
    kpiFor(staffId, period.from, period.to),
    kpiFor(staffId, period.prevFrom, period.prevTo),
    buildTasks(staffId, now, tables),
    buildActivities(staffId),
    buildCampaigns(now),
  ]);
  const pendingInvoices = await Invoice.countDocuments({ staffId, status: 'PENDING', earnQr: null });

  const handedOut = cur.vouchers + cur.gifts;
  const prevHandedOut = prev.vouchers + prev.gifts;
  const shift = period.shift;

  return {
    staff: {
      id: staffId.toString(),
      fullName: user?.fullName ?? null,
      employeeCode: profile?.employeeCode ?? null,
      position: profile?.position ?? null,
    },
    shift: shift
      ? {
          id: shift._id.toString(),
          name: shift.name,
          shiftDate: shift.shiftDate,
          startAt: iso(shift.startAt),
          endAt: iso(shift.endAt),
          status: shift.status,
          workedMinutes: Math.max(0, Math.floor((now.getTime() - new Date(shift.startAt).getTime()) / 60000)),
        }
      : null,
    period: {
      range,
      // shift nhưng chưa mở ca → số liệu tính theo hôm nay
      effectiveRange: period.fallback ? 'today' : range,
      from: iso(period.from),
      to: iso(period.to),
      previousFrom: iso(period.prevFrom),
      previousTo: iso(period.prevTo),
    },
    kpis: {
      paidInvoices: { value: cur.paid.length, previous: prev.paid.length, changePercent: changePercent(cur.paid.length, prev.paid.length), pendingCount: pendingInvoices },
      revenue: {
        value: cur.revenue.total,
        previous: prev.revenue.total,
        changePercent: changePercent(cur.revenue.total, prev.revenue.total),
        cash: cur.revenue.cash,
        transfer: cur.revenue.transfer,
        other: cur.revenue.other,
      },
      membersServed: {
        value: cur.membersServed,
        previous: prev.membersServed,
        changePercent: changePercent(cur.membersServed, prev.membersServed),
        newMembers: cur.newMembers,
      },
      handedOut: {
        value: handedOut,
        previous: prevHandedOut,
        changePercent: changePercent(handedOut, prevHandedOut),
        vouchers: cur.vouchers,
        gifts: cur.gifts,
      },
    },
    chart: buildChart(period, cur.paid, now),
    tables: summarizeTables(tables),
    tasks,
    activities,
    campaigns,
    generatedAt: iso(now),
  };
}
