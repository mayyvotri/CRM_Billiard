import mongoose from 'mongoose';
import { Store } from '../models/Store.js';
import { User } from '../models/User.js';
import { Customer } from '../models/Customer.js';
import { Invoice } from '../models/Invoice.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../utils/permissions.js';
import { runWithStore } from '../utils/tenant.js';
import { getStore } from './store.service.js';
import { countOpenAlerts } from './alert.service.js';

// Màn quản trị hệ thống (ADMIN, quyền store.manage), chốt 14/12/2026:
// chỉ số liệu TỔNG HỢP theo quán / theo tháng (không có dữ liệu cá nhân của khách) + nhật ký thao tác của admin.
// Mọi truy vấn chạy ngoài ngữ cảnh quán (runWithStore(null)) để đọc được tất cả các quán.

const TZ = 'Asia/Ho_Chi_Minh';
const REVENUE_STATUSES = ['PAID', 'PARTIALLY_REFUNDED'];
const LIVE_CUSTOMER = ['ACTIVE', 'LOCKED'];

// Đầu tháng (giờ VN) lùi `back` tháng so với tháng hiện tại, dạng UTC
function vnMonthStart(now, back = 0) {
  const vn = new Date(now.getTime() + 7 * 3600e3);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth() - back, 1) - 7 * 3600e3);
}
// 'YYYY-MM' của `months` tháng gần nhất (cũ → mới, gồm tháng hiện tại)
function monthKeys(now, months) {
  const vn = new Date(now.getTime() + 7 * 3600e3);
  return Array.from({ length: months }, (_, i) => {
    const d = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth() - (months - 1 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}
const monthOf = (field) => ({ $dateToString: { date: field, format: '%Y-%m', timezone: TZ } });

/** Doanh thu, số hoá đơn, khách mới, điểm phát ra / đã dùng theo tháng. storeMatch = {} → toàn hệ thống. */
async function monthlySeries(storeMatch, months, now) {
  const from = vnMonthStart(now, months - 1);
  const [inv, cus, pts] = await Promise.all([
    Invoice.aggregate([
      { $match: { ...storeMatch, status: { $in: REVENUE_STATUSES }, paidAt: { $gte: from } } },
      { $group: { _id: monthOf('$paidAt'), revenue: { $sum: '$totalAmount' }, invoices: { $sum: 1 } } },
    ]),
    Customer.aggregate([
      { $match: { ...storeMatch, status: { $ne: 'MERGED' }, createdAt: { $gte: from } } },
      { $group: { _id: monthOf('$createdAt'), n: { $sum: 1 } } },
    ]),
    PointTransaction.aggregate([
      { $match: { ...storeMatch, createdAt: { $gte: from }, type: { $in: ['EARN', 'REDEEM', 'CLAIM_VOUCHER'] } } },
      { $group: { _id: { m: monthOf('$createdAt'), earn: { $eq: ['$type', 'EARN'] } }, points: { $sum: '$points' } } },
    ]),
  ]);
  const byKey = (rows) => new Map(rows.map((r) => [r._id, r]));
  const [i, c] = [byKey(inv), byKey(cus)];
  return monthKeys(now, months).map((month) => ({
    month,
    revenue: i.get(month)?.revenue ?? 0,
    invoices: i.get(month)?.invoices ?? 0,
    newCustomers: c.get(month)?.n ?? 0,
    pointsEarned: pts.find((p) => p._id.m === month && p._id.earn)?.points ?? 0,
    pointsRedeemed: Math.abs(pts.find((p) => p._id.m === month && !p._id.earn)?.points ?? 0),
  }));
}

/** GET /admin/dashboard: tổng quan toàn hệ thống + xếp hạng quán theo doanh thu tháng này. */
export function getDashboard(now = new Date()) {
  return runWithStore(null, async () => {
    const monthStart = vnMonthStart(now, 0);
    const [stores, customers, staff, owners, monthly, revenueByStore, customersByStore, openAlerts] = await Promise.all([
      Store.find().sort({ code: 1 }).lean(),
      Customer.countDocuments({ status: { $in: LIVE_CUSTOMER } }),
      User.countDocuments({ role: ROLES.STAFF }),
      User.countDocuments({ role: ROLES.BOSS }),
      monthlySeries({}, 6, now),
      Invoice.aggregate([
        { $match: { status: { $in: REVENUE_STATUSES }, paidAt: { $gte: monthStart } } },
        { $group: { _id: '$storeId', revenue: { $sum: '$totalAmount' }, invoices: { $sum: 1 } } },
      ]),
      Customer.aggregate([{ $match: { status: { $in: LIVE_CUSTOMER } } }, { $group: { _id: '$storeId', n: { $sum: 1 } } }]),
      countOpenAlerts(),
    ]);
    const rev = new Map(revenueByStore.map((r) => [String(r._id), r]));
    const cus = new Map(customersByStore.map((r) => [String(r._id), r.n]));
    const [prev, cur] = monthly.slice(-2);
    const pick = (m) => ({ revenue: m.revenue, invoices: m.invoices, newCustomers: m.newCustomers });
    return {
      stores: {
        total: stores.length,
        active: stores.filter((s) => s.status === 'ACTIVE').length,
        locked: stores.filter((s) => s.status === 'LOCKED').length,
      },
      totals: { customers, staff, owners },
      openAlerts,
      thisMonth: pick(cur),
      lastMonth: pick(prev),
      monthly,
      storeRanking: stores
        .map((s) => ({
          id: s._id.toString(),
          code: s.code,
          name: s.name,
          status: s.status,
          revenueThisMonth: rev.get(String(s._id))?.revenue ?? 0,
          invoicesThisMonth: rev.get(String(s._id))?.invoices ?? 0,
          customers: cus.get(String(s._id)) ?? 0,
        }))
        .sort((a, b) => b.revenueThisMonth - a.revenueThisMonth || a.code.localeCompare(b.code)),
    };
  });
}

// Nhãn đối tượng trong nhật ký: quán "CH001 · Điểm Hẹn", tài khoản = họ tên, cài đặt = tên cài đặt
async function entityLabels(rows) {
  const ids = (type) => rows.filter((r) => r.entityType === type).map((r) => r.entityId);
  const [stores, users] = await Promise.all([
    Store.find({ _id: { $in: ids('Store') } }).select('code name').lean(),
    User.find({ _id: { $in: ids('User') } }).select('fullName').lean(),
  ]);
  const labels = new Map([
    ...stores.map((s) => [String(s._id), `${s.code} · ${s.name}`]),
    ...users.map((u) => [String(u._id), u.fullName]),
  ]);
  return (r) => (r.entityType === 'Setting' ? 'Chính sách bảo mật' : (labels.get(String(r.entityId)) ?? null));
}

async function toLogDTOs(rows) {
  const actorIds = [...new Set(rows.map((r) => String(r.actorId)).filter((x) => x !== 'null'))];
  const [actors, labelOf] = await Promise.all([User.find({ _id: { $in: actorIds } }).select('fullName role').lean(), entityLabels(rows)]);
  const actorOf = new Map(actors.map((a) => [String(a._id), a]));
  return rows.map((r) => {
    const a = actorOf.get(String(r.actorId));
    return {
      id: r._id.toString(),
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId ? r.entityId.toString() : null,
      entityLabel: labelOf(r),
      actor: a ? { id: a._id.toString(), fullName: a.fullName, role: a.role } : null,
      before: r.before ?? null,
      after: r.after ?? null,
      reason: r.reason ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

/** GET /admin/audit-logs: thao tác của các tài khoản ADMIN (mở / sửa / khoá quán, tài khoản chủ quán, chính sách). */
export function listAuditLogs({ page, limit, action, from, to }) {
  return runWithStore(null, async () => {
    const admins = await User.find({ role: ROLES.ADMIN }).select('_id').lean();
    const base = { actorId: { $in: admins.map((a) => a._id) } };
    const filter = { ...base };
    if (action) filter.action = action;
    if (from || to) filter.createdAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    const [rows, total, actions] = await Promise.all([
      AuditLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      AuditLog.countDocuments(filter),
      AuditLog.distinct('action', base),
    ]);
    return { items: await toLogDTOs(rows), meta: { page, limit, total, actions: actions.sort() } };
  });
}

/** GET /stores/:id/overview: quán + chủ quán + số liệu N tháng + lịch sử thao tác trên quán. */
export async function getStoreOverview(id, { months }, now = new Date()) {
  const store = await getStore(id); // 404 nếu không có
  return runWithStore(null, async () => {
    const oid = new mongoose.Types.ObjectId(id);
    const [monthly, history] = await Promise.all([
      monthlySeries({ storeId: oid }, months, now),
      AuditLog.find({ entityType: 'Store', entityId: oid }).sort({ createdAt: -1, _id: -1 }).limit(50).lean(),
    ]);
    return { store, monthly, history: await toLogDTOs(history) };
  });
}
