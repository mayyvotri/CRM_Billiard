import { POINT_EXPIRY_DAYS, POINT_EXPIRY_WARNING_DAYS } from '../config/loyalty.js';
import { Customer } from '../models/Customer.js';
import { PointConfig } from '../models/PointConfig.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { AppError } from '../utils/AppError.js';
import { ROLES } from '../utils/permissions.js';

const RECENT_TRANSACTIONS_LIMIT = 5;

const idOrNull = (v) => (v ? v.toString() : null);

// Hồ sơ của chính khách: trả đủ SĐT vì là dữ liệu của chính người xem.
export function toMyCustomerDTO(c) {
  return {
    id: c._id.toString(),
    customerCode: c.customerCode,
    fullName: c.fullName,
    phone: c.phone,
    customerTier: c.customerTier,
    pointBalance: c.pointBalance,
    totalPointsEarned: c.totalPointsEarned,
    totalPointsSpent: c.totalPointsSpent,
    totalSpent: c.totalSpent,
    totalVisits: c.totalVisits,
    status: c.status,
  };
}

export function toPointTransactionDTO(t) {
  return {
    id: t._id.toString(),
    transactionCode: t.transactionCode,
    type: t.type,
    points: t.points,
    balanceBefore: t.balanceBefore,
    balanceAfter: t.balanceAfter,
    description: t.description,
    invoiceId: idOrNull(t.invoiceId),
    rewardRedemptionId: idOrNull(t.rewardRedemptionId),
    customerVoucherId: idOrNull(t.customerVoucherId),
    createdAt: t.createdAt.toISOString(),
  };
}

/**
 * Lấy hồ sơ của chính khách đang đăng nhập, dùng chung cho các API "của tôi".
 * customerId lấy từ JWT, không nhận từ client (chặn IDOR).
 * Lỗi: FORBIDDEN (không phải khách), NOT_FOUND (MERGED/ANONYMIZED), ACCOUNT_LOCKED.
 * @param {object} actor req.user
 */
export async function getActiveCustomerOf(actor) {
  if (actor.role !== ROLES.CUSTOMER || !actor.customerId) {
    throw new AppError('FORBIDDEN', 'Chức năng này chỉ dành cho khách hàng');
  }

  const customer = await Customer.findById(actor.customerId);
  if (!customer || ['MERGED', 'ANONYMIZED'].includes(customer.status)) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy hồ sơ khách hàng');
  }
  if (customer.status === 'LOCKED') {
    throw new AppError('ACCOUNT_LOCKED', 'Tài khoản đang bị khóa, vui lòng liên hệ quán');
  }
  return customer;
}

/**
 * Trang chủ Customer (§9.4): hồ sơ thẻ hội viên + 5 giao dịch điểm gần nhất (UC-07, UC-29).
 * @param {object} actor req.user
 */
export async function getMyDashboard(actor) {
  const customer = await getActiveCustomerOf(actor);

  const transactions = await PointTransaction.find({ customerId: customer._id })
    .sort({ createdAt: -1, _id: -1 })
    .limit(RECENT_TRANSACTIONS_LIMIT);

  return {
    customer: toMyCustomerDTO(customer),
    recentTransactions: transactions.map(toPointTransactionDTO),
  };
}

// ---- Ví điểm (UC-29 phía khách, màn M10) ----

// Giờ Việt Nam cố định UTC+7 (không có giờ mùa hè)
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const VN_TZ = '+07:00';

// Mốc UTC của 00:00 ngày 1 tháng (month 1–12, cho phép 13 = tháng 1 năm sau) theo giờ VN
const vnMonthStart = (year, month) => new Date(Date.UTC(year, month - 1, 1) - VN_OFFSET_MS);
const currentVnYear = () => new Date(Date.now() + VN_OFFSET_MS).getUTCFullYear();
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Tổng quan ví điểm: hồ sơ (số dư) + biến động theo từng tháng trong năm (giờ VN).
 * earned = tổng điểm cộng, spent = tổng điểm trừ (số dương). Tháng không có giao dịch = 0.
 * @param {object} actor req.user
 * @param {{ year?: number }} query
 */
export async function getMyPointSummary(actor, { year } = {}) {
  const customer = await getActiveCustomerOf(actor);
  const y = year ?? currentVnYear();

  const rows = await PointTransaction.aggregate([
    {
      $match: {
        customerId: customer._id,
        createdAt: { $gte: vnMonthStart(y, 1), $lt: vnMonthStart(y + 1, 1) },
      },
    },
    {
      $group: {
        _id: { $month: { date: '$createdAt', timezone: VN_TZ } },
        earned: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } },
        spent: { $sum: { $cond: [{ $lt: ['$points', 0] }, { $abs: '$points' }, 0] } },
      },
    },
  ]);

  const byMonth = new Map(rows.map((r) => [r._id, r]));
  const months = Array.from({ length: 12 }, (_, i) => {
    const r = byMonth.get(i + 1);
    return { month: i + 1, earned: r?.earned ?? 0, spent: r?.spent ?? 0 };
  });

  // Tổng năm trước (giờ VN) để frontend tính khối "Tăng trưởng điểm" so với cùng kỳ
  const [prev] = await PointTransaction.aggregate([
    {
      $match: {
        customerId: customer._id,
        createdAt: { $gte: vnMonthStart(y - 1, 1), $lt: vnMonthStart(y, 1) },
      },
    },
    {
      $group: {
        _id: null,
        earned: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } },
        spent: { $sum: { $cond: [{ $lt: ['$points', 0] }, { $abs: '$points' }, 0] } },
      },
    },
  ]);

  const now = new Date();
  const [expiry, config] = await Promise.all([getPointExpiry(customer, now), findEffectivePointConfig(now)]);

  return {
    customer: toMyCustomerDTO(customer),
    year: y,
    months,
    yearEarned: months.reduce((s, m) => s + m.earned, 0),
    yearSpent: months.reduce((s, m) => s + m.spent, 0),
    previousYearEarned: prev?.earned ?? 0,
    previousYearSpent: prev?.spent ?? 0,
    expiry,
    pointConfig: config ? toPointConfigDTO(config) : null,
    // Giá trị quy đổi của số dư (VND) = số dư × giá trị 1 điểm; null khi chưa có cấu hình
    balanceValue: config ? customer.pointBalance * config.pointValue : null,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Hạn điểm (quyết định F-11): toàn bộ số dư hết hạn sau POINT_EXPIRY_DAYS ngày kể từ
 * giao dịch điểm gần nhất (mọi loại). Chưa có giao dịch thì tính từ ngày tạo hồ sơ.
 * Chỉ tính để hiển thị; việc trừ điểm hết hạn do job riêng (chưa làm).
 * @returns {Promise<null | { points, expiresAt, lastActivityAt, daysLeft, expiringSoon }>} null khi số dư ≤ 0
 */
async function getPointExpiry(customer, now) {
  if (customer.pointBalance <= 0) return null;

  const last = await PointTransaction.findOne({ customerId: customer._id }, { createdAt: 1 })
    .sort({ createdAt: -1, _id: -1 })
    .lean();
  const lastActivityAt = last?.createdAt ?? customer.createdAt;
  const expiresAt = new Date(lastActivityAt.getTime() + POINT_EXPIRY_DAYS * DAY_MS);
  const daysLeft = Math.max(0, Math.ceil((expiresAt - now) / DAY_MS));

  return {
    points: customer.pointBalance,
    expiresAt: expiresAt.toISOString(),
    lastActivityAt: lastActivityAt.toISOString(),
    daysLeft,
    expiringSoon: daysLeft <= POINT_EXPIRY_WARNING_DAYS,
  };
}

/**
 * Cấu hình tích điểm hiệu lực tại thời điểm `at` (UC-26/27): status SCHEDULED/ACTIVE,
 * startAt ≤ at < endAt (endAt null = không hạn). Nhiều cấu hình chồng nhau → lấy startAt mới nhất.
 * @param {Date} at
 */
export async function findEffectivePointConfig(at = new Date()) {
  return PointConfig.findOne({
    status: { $in: ['SCHEDULED', 'ACTIVE'] },
    startAt: { $lte: at },
    $or: [{ endAt: null }, { endAt: { $gt: at } }],
  })
    .sort({ startAt: -1, _id: -1 })
    .lean();
}

function toPointConfigDTO(c) {
  return {
    id: c._id.toString(),
    name: c.name,
    conversionAmount: c.conversionAmount,
    pointsPerUnit: c.pointsPerUnit,
    minimumEligibleAmount: c.minimumEligibleAmount,
    pointValue: c.pointValue,
    startAt: c.startAt.toISOString(),
    endAt: c.endAt ? c.endAt.toISOString() : null,
  };
}

/**
 * Lịch sử giao dịch điểm của chính khách, mới → cũ, phân trang.
 * Lọc: direction (plus/minus), month (YYYY-MM theo giờ VN), q (mã giao dịch hoặc mô tả).
 * meta.counts đếm theo month + q (không theo direction) để hiện số trên các tab.
 * @param {object} actor req.user
 * @param {{ page: number, limit: number, direction?: string, month?: string, q?: string }} query
 */
export async function listMyPointTransactions(actor, { page, limit, direction, month, q }) {
  const customer = await getActiveCustomerOf(actor);

  const base = { customerId: customer._id };
  if (month) {
    const [y, m] = month.split('-').map(Number);
    base.createdAt = { $gte: vnMonthStart(y, m), $lt: vnMonthStart(y, m + 1) };
  }
  if (q) {
    const re = new RegExp(escapeRegex(q), 'i');
    base.$or = [{ transactionCode: re }, { description: re }];
  }

  const plusFilter = { ...base, points: { $gt: 0 } };
  const minusFilter = { ...base, points: { $lt: 0 } };
  const filter = direction === 'plus' ? plusFilter : direction === 'minus' ? minusFilter : base;

  const [items, all, plus, minus] = await Promise.all([
    PointTransaction.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    PointTransaction.countDocuments(base),
    PointTransaction.countDocuments(plusFilter),
    PointTransaction.countDocuments(minusFilter),
  ]);

  const total = direction === 'plus' ? plus : direction === 'minus' ? minus : all;
  return {
    items: items.map(toPointTransactionDTO),
    meta: { page, limit, total, counts: { all, plus, minus } },
  };
}
