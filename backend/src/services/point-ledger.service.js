import { Customer } from '../models/Customer.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { User } from '../models/User.js';
import { maskPhone } from '../utils/phone.js';
import { storeFilter } from '../utils/tenant.js';
import { customerSearchFilter } from './customer.service.js';

// M21: nhật ký giao dịch điểm toàn hệ thống (UC-29 phía quản trị, UC-57). Chỉ đọc: sổ cái chỉ thêm, không sửa / xoá.
// Điều chỉnh thủ công dùng API UC-30 có sẵn (POST /customers/:id/point-adjustments).

const DAY_MS = 24 * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const LIVE = ['ACTIVE', 'LOCKED'];
const SPENT_TYPES = ['REDEEM', 'CLAIM_VOUCHER'];

const vnDayStart = (key) => new Date(Date.parse(`${key}T00:00:00Z`) - VN_OFFSET_MS);
const vnKey = (d) => new Date(d.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
const changePercent = (cur, prev) => (prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);

// ---------------- Danh sách ----------------

// Người tạo → điều kiện performedBy (SYSTEM = không có người thực hiện, vd giao dịch từ POS / job)
async function actorFilter(actor) {
  if (!actor) return {};
  if (actor === 'SYSTEM') return { performedBy: null };
  const ids = await User.distinct('_id', { role: actor, ...(actor === 'CUSTOMER' ? {} : storeFilter()) });
  return { performedBy: { $in: ids } };
}

async function baseFilter({ q, actor, from, to }) {
  const f = {};
  if (q) {
    const ids = await Customer.distinct('_id', customerSearchFilter(q));
    f.customerId = { $in: ids };
  }
  if (from || to) {
    f.createdAt = {};
    if (from) f.createdAt.$gte = vnDayStart(from);
    if (to) f.createdAt.$lt = new Date(vnDayStart(to).getTime() + DAY_MS);
  }
  return { ...f, ...(await actorFilter(actor)) };
}

const ACTOR_OF_ROLE = { STAFF: 'STAFF', BOSS: 'BOSS', CUSTOMER: 'CUSTOMER' };

function toLedgerDTO(t, viewer) {
  const c = t.customerId && t.customerId._id ? t.customerId : null;
  const u = t.performedBy && t.performedBy._id ? t.performedBy : null;
  const canViewPhone = viewer.permissions.has('customer.viewFullPhone');
  let reference = null;
  if (t.customerVoucherId?.voucherCode) reference = { kind: 'VOUCHER', code: t.customerVoucherId.voucherCode };
  else if (t.rewardRedemptionId?.redemptionCode) reference = { kind: 'REDEMPTION', code: t.rewardRedemptionId.redemptionCode };
  else if (t.invoiceId) reference = { kind: 'INVOICE', code: null }; // module hoá đơn chưa có: chưa lấy được mã
  return {
    id: t._id.toString(),
    transactionCode: t.transactionCode,
    type: t.type,
    points: t.points,
    balanceBefore: t.balanceBefore,
    balanceAfter: t.balanceAfter,
    description: t.description,
    createdAt: t.createdAt.toISOString(),
    customer: c
      ? {
          id: c._id.toString(),
          customerCode: c.customerCode,
          fullName: c.fullName,
          phone: c.status === 'ANONYMIZED' ? null : canViewPhone ? c.phone : maskPhone(c.phone),
          status: c.status,
        }
      : null,
    actor: u ? { type: ACTOR_OF_ROLE[u.role] ?? 'SYSTEM', ...(u.role !== 'CUSTOMER' && { id: u._id.toString() }), name: u.fullName } : { type: t.performedBy ? 'CUSTOMER' : 'SYSTEM', name: null },
    reference,
  };
}

/**
 * Nhật ký điểm toàn hệ thống, mới → cũ.
 * meta.counts: số giao dịch theo từng loại (theo q / actor / khoảng ngày, không theo type) cho chip lọc nhanh.
 * meta.canAdjust: người xem có quyền điều chỉnh điểm (point.adjust) → hiện nút "Tạo điều chỉnh thủ công".
 */
export async function listLedger(query, viewer) {
  const base = await baseFilter(query);
  const filter = { ...base, ...(query.type ? { type: query.type } : {}) };
  const { page, limit } = query;
  const [items, total, byType] = await Promise.all([
    PointTransaction.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('customerId', 'customerCode fullName phone status')
      .populate('performedBy', 'fullName role')
      .populate('customerVoucherId', 'voucherCode')
      .populate('rewardRedemptionId', 'redemptionCode'),
    PointTransaction.countDocuments(filter),
    PointTransaction.aggregate([{ $match: base }, { $group: { _id: '$type', n: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(byType.map((r) => [r._id, r.n]));
  return {
    items: items.map((t) => toLedgerDTO(t, viewer)),
    meta: {
      page,
      limit,
      total,
      counts: { all: byType.reduce((s, r) => s + r.n, 0), ...counts },
      canAdjust: viewer.permissions.has('point.adjust'),
    },
  };
}

// ---------------- KPI + biểu đồ ----------------

/** Kỳ [from, to) theo giờ VN: 7/14/30 ngày gần nhất (tính cả hôm nay, theo ngày) hoặc quý hiện tại (theo tuần). */
export function resolveLedgerPeriod(range, now = new Date()) {
  const todayStart = vnDayStart(vnKey(now));
  const to = new Date(todayStart.getTime() + DAY_MS);
  if (range === 'quarter') {
    const vn = new Date(now.getTime() + VN_OFFSET_MS);
    const qStartMonth = Math.floor(vn.getUTCMonth() / 3) * 3;
    const from = new Date(Date.UTC(vn.getUTCFullYear(), qStartMonth, 1) - VN_OFFSET_MS);
    return { from, to, bucket: 'week', bucketCount: Math.ceil((to - from) / (7 * DAY_MS)) };
  }
  const days = { '7d': 7, '14d': 14, '30d': 30 }[range];
  return { from: new Date(to.getTime() - days * DAY_MS), to, bucket: 'day', bucketCount: days };
}

async function kpi(from, to) {
  const [row] = await PointTransaction.aggregate([
    { $match: { createdAt: { $gte: from, $lt: to } } },
    {
      $group: {
        _id: null,
        issued: {
          $sum: {
            $cond: [{ $or: [{ $eq: ['$type', 'EARN'] }, { $and: [{ $eq: ['$type', 'ADJUSTMENT'] }, { $gt: ['$points', 0] }] }] }, '$points', 0],
          },
        },
        spent: { $sum: { $cond: [{ $in: ['$type', SPENT_TYPES] }, { $abs: '$points' }, 0] } },
        revoked: {
          $sum: {
            $cond: [{ $or: [{ $eq: ['$type', 'REVERSAL'] }, { $and: [{ $eq: ['$type', 'ADJUSTMENT'] }, { $lt: ['$points', 0] }] }] }, { $abs: '$points' }, 0],
          },
        },
        count: { $sum: 1 },
      },
    },
  ]);
  return row ?? { issued: 0, spent: 0, revoked: 0, count: 0 };
}

/**
 * KPI theo kỳ + biểu đồ cột EARN / REDEEM (gồm đổi voucher) / ADJUST.
 * outstanding (đang lưu hành) = tổng số dư hiện tại của khách còn hiệu lực (không theo kỳ).
 */
export async function getLedgerSummary(range, now = new Date()) {
  const { from, to, bucket, bucketCount } = resolveLedgerPeriod(range, now);
  const length = to - from;
  const [cur, prev, outstandingRow, rows] = await Promise.all([
    kpi(from, to),
    kpi(new Date(from.getTime() - length), from),
    Customer.aggregate([{ $match: { status: { $in: LIVE } } }, { $group: { _id: null, total: { $sum: '$pointBalance' } } }]),
    PointTransaction.aggregate([
      { $match: { createdAt: { $gte: from, $lt: to } } },
      {
        $group: {
          _id:
            bucket === 'day'
              ? { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: '+07:00' } }
              : { $floor: { $divide: [{ $subtract: ['$createdAt', from] }, 7 * DAY_MS] } },
          earn: { $sum: { $cond: [{ $eq: ['$type', 'EARN'] }, '$points', 0] } },
          redeem: { $sum: { $cond: [{ $in: ['$type', SPENT_TYPES] }, { $abs: '$points' }, 0] } },
          adjust: { $sum: { $cond: [{ $eq: ['$type', 'ADJUSTMENT'] }, '$points', 0] } },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);
  const byKey = new Map(rows.map((r) => [String(r._id), r]));
  const buckets = Array.from({ length: bucketCount }, (_, i) => {
    const start = new Date(from.getTime() + i * (bucket === 'day' ? DAY_MS : 7 * DAY_MS));
    const key = bucket === 'day' ? vnKey(start) : String(i);
    const r = byKey.get(key);
    return { start: start.toISOString(), earn: r?.earn ?? 0, redeem: r?.redeem ?? 0, adjust: r?.adjust ?? 0, count: r?.count ?? 0 };
  });
  return {
    range,
    from: from.toISOString(),
    to: to.toISOString(),
    bucket,
    kpi: {
      issued: cur.issued,
      spent: cur.spent,
      revoked: cur.revoked,
      transactionCount: cur.count,
      outstanding: outstandingRow[0]?.total ?? 0,
      issuedChangePercent: changePercent(cur.issued, prev.issued),
      // Tỷ lệ thu hồi / hoàn tác so với điểm phát hành trong kỳ
      revokedRate: cur.issued > 0 ? Math.round((cur.revoked / cur.issued) * 1000) / 10 : 0,
    },
    buckets,
  };
}
