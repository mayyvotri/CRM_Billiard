import { Campaign } from '../models/Campaign.js';
import { CampaignVoucher } from '../models/CampaignVoucher.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { PointConfig } from '../models/PointConfig.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { maskPhone } from '../utils/phone.js';

// UC-54 Dashboard tổng quan (màn M30, Boss). Chỉ đọc, tổng hợp từ dữ liệu thật đang có.
// Hoá đơn / POS / ca / khu vực chưa có module (UC-17, UC-68, UC-70): doanh thu trả 0 và
// revenue.available = false để giao diện hiện trạng thái trống, KHÔNG tự sinh số liệu.

const DAY_MS = 24 * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const TOP_CUSTOMERS = 5;
const RECENT_ACTIVITIES = 8;
const RUNNING_CAMPAIGNS = 3;

// Khách còn hiệu lực (gộp/ẩn danh không tính)
const LIVE_CUSTOMER = { status: { $in: ['ACTIVE', 'LOCKED'] } };

// Loại giao dịch tính là "điểm phát hành" / "điểm đã tiêu"
const ISSUED_EXPR = {
  $or: [{ $eq: ['$type', 'EARN'] }, { $and: [{ $eq: ['$type', 'ADJUSTMENT'] }, { $gt: ['$points', 0] }] }],
};
const SPENT_TYPES = ['REDEEM', 'CLAIM_VOUCHER'];

// Mốc 00:00 giờ VN của ngày YYYY-MM-DD (UTC)
const vnDayStart = (key) => new Date(Date.parse(`${key}T00:00:00Z`) - VN_OFFSET_MS);
const vnTodayKey = (now) => new Date(now.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);

/**
 * Khoảng thời gian [from, to) theo ngày giờ VN + kỳ trước cùng độ dài liền kề.
 * today: hôm nay; 7d / 30d: 7 / 30 ngày gần nhất tính cả hôm nay; custom: from..to (bao gồm 2 đầu).
 */
export function resolvePeriod({ range, from, to }, now = new Date()) {
  const today = vnDayStart(vnTodayKey(now));
  let start;
  let end;
  if (range === 'custom') {
    start = vnDayStart(from);
    end = new Date(vnDayStart(to).getTime() + DAY_MS);
  } else {
    const days = { today: 1, '7d': 7, '30d': 30 }[range];
    end = new Date(today.getTime() + DAY_MS);
    start = new Date(end.getTime() - days * DAY_MS);
  }
  const length = end.getTime() - start.getTime();
  return {
    from: start,
    to: end,
    days: Math.round(length / DAY_MS),
    previousFrom: new Date(start.getTime() - length),
    previousTo: start,
  };
}

// % thay đổi so với kỳ trước, 1 chữ số thập phân; kỳ trước = 0 → null (không so sánh được)
const changePercent = (current, previous) =>
  previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;

async function pointStats(from, to) {
  const [row] = await PointTransaction.aggregate([
    { $match: { createdAt: { $gte: from, $lt: to } } },
    {
      $group: {
        _id: null,
        issued: { $sum: { $cond: [ISSUED_EXPR, '$points', 0] } },
        spent: { $sum: { $cond: [{ $in: ['$type', SPENT_TYPES] }, { $abs: '$points' }, 0] } },
        count: { $sum: 1 },
        customers: { $addToSet: '$customerId' },
      },
    },
    { $project: { _id: 0, issued: 1, spent: 1, count: 1, activeCustomers: { $size: '$customers' } } },
  ]);
  return row ?? { issued: 0, spent: 0, count: 0, activeCustomers: 0 };
}

const countNewCustomers = (from, to) => Customer.countDocuments({ ...LIVE_CUSTOMER, createdAt: { $gte: from, $lt: to } });

// UC-51: chiến dịch đang mở nhận + số voucher đã phát / đã dùng
async function runningCampaigns(now) {
  const campaigns = await Campaign.find({ status: 'PUBLISHED', claimStartAt: { $lte: now }, claimEndAt: { $gt: now } })
    .sort({ claimEndAt: 1, _id: 1 })
    .limit(RUNNING_CAMPAIGNS);
  return Promise.all(
    campaigns.map(async (c) => {
      const [stock, issued, used] = await Promise.all([
        CampaignVoucher.aggregate([
          { $match: { campaignId: c._id } },
          { $group: { _id: null, total: { $sum: '$totalQuantity' }, remaining: { $sum: '$remainingQuantity' } } },
        ]),
        CustomerVoucher.countDocuments({ campaignId: c._id }),
        CustomerVoucher.countDocuments({ campaignId: c._id, status: 'REDEEMED' }),
      ]);
      return {
        id: c._id.toString(),
        name: c.name,
        description: c.description,
        claimMode: c.claimMode,
        pointsRequired: c.pointsRequired,
        claimStartAt: c.claimStartAt.toISOString(),
        claimEndAt: c.claimEndAt.toISOString(),
        totalQuantity: stock[0]?.total ?? 0,
        remainingQuantity: stock[0]?.remaining ?? 0,
        issuedCount: issued,
        usedCount: used,
        // Tỷ lệ dùng (burn rate) = đã dùng / đã phát, %, 1 chữ số thập phân
        usageRate: issued > 0 ? Math.round((used / issued) * 1000) / 10 : 0,
      };
    }),
  );
}

// Khách tích nhiều điểm nhất trong kỳ (SĐT luôn che trên dashboard)
async function topCustomers(from, to) {
  const rows = await PointTransaction.aggregate([
    { $match: { createdAt: { $gte: from, $lt: to } } },
    { $match: { $expr: ISSUED_EXPR } },
    { $group: { _id: '$customerId', pointsEarned: { $sum: '$points' }, lastAt: { $max: '$createdAt' } } },
    { $sort: { pointsEarned: -1, lastAt: -1, _id: 1 } },
    { $limit: TOP_CUSTOMERS * 2 }, // dư ra để bù khách đã gộp/ẩn danh bị lọc bên dưới
  ]);
  const customers = await Customer.find({ _id: { $in: rows.map((r) => r._id) }, ...LIVE_CUSTOMER });
  const byId = new Map(customers.map((c) => [c._id.toString(), c]));
  return rows
    .filter((r) => byId.has(r._id.toString()))
    .slice(0, TOP_CUSTOMERS)
    .map((r) => {
      const c = byId.get(r._id.toString());
      return {
        id: c._id.toString(),
        customerCode: c.customerCode,
        fullName: c.fullName,
        phone: maskPhone(c.phone),
        customerTier: c.customerTier,
        pointsEarned: r.pointsEarned,
        pointBalance: c.pointBalance,
        totalSpent: c.totalSpent,
      };
    });
}

// Hoạt động gần đây: các giao dịch điểm mới nhất (không theo kỳ), mới → cũ
async function recentActivities() {
  const items = await PointTransaction.find()
    .sort({ createdAt: -1, _id: -1 })
    .limit(RECENT_ACTIVITIES)
    .populate('customerId', 'fullName customerCode');
  return items.map((t) => ({
    id: t._id.toString(),
    transactionCode: t.transactionCode,
    type: t.type,
    points: t.points,
    description: t.description,
    customer: t.customerId
      ? { id: t.customerId._id.toString(), fullName: t.customerId.fullName, customerCode: t.customerId.customerCode }
      : null,
    createdAt: t.createdAt.toISOString(),
  }));
}

// "3 Bước khởi động nhanh": cấu hình điểm đang áp dụng, kết nối POS, đã công bố chiến dịch
async function setupProgress() {
  const [pointConfig, campaign] = await Promise.all([
    PointConfig.exists({ status: 'ACTIVE' }),
    Campaign.exists({ status: 'PUBLISHED' }),
  ]);
  const steps = { pointConfig: Boolean(pointConfig), pos: false, campaign: Boolean(campaign) }; // POS: chưa có tích hợp (UC-68)
  return { ...steps, done: Object.values(steps).filter(Boolean).length, total: 3 };
}

/**
 * Dashboard tổng quan.
 * @param {{ range: string, from?: string, to?: string }} query đã validate
 */
export async function getDashboard(query, now = new Date()) {
  const period = resolvePeriod(query, now);
  const { from, to, previousFrom, previousTo } = period;

  const [totalCustomers, newCustomers, newPrevious, points, pointsPrevious, campaigns, top, activities, setup] =
    await Promise.all([
      Customer.countDocuments(LIVE_CUSTOMER),
      countNewCustomers(from, to),
      countNewCustomers(previousFrom, previousTo),
      pointStats(from, to),
      pointStats(previousFrom, previousTo),
      runningCampaigns(now),
      topCustomers(from, to),
      recentActivities(),
      setupProgress(),
    ]);

  // Doanh thu do KiotViet tính, dashboard không hiện (28/12/2026). Giữ khung số 0 để client cũ không lỗi
  const revenue = {
    available: false,
    total: 0,
    invoiceCount: 0,
    averagePerInvoice: 0,
    previousTotal: 0,
    changePercent: null,
    hourly: [],
    breakdown: [],
    byArea: [],
  };

  return {
    period: {
      range: query.range,
      from: from.toISOString(),
      to: to.toISOString(),
      days: period.days,
      previousFrom: previousFrom.toISOString(),
      previousTo: previousTo.toISOString(),
    },
    generatedAt: now.toISOString(),
    // Kỳ chưa có dữ liệu vận hành → giao diện hiện trạng thái rỗng + 3 bước khởi động
    isEmpty: newCustomers === 0 && points.count === 0 && revenue.invoiceCount === 0,
    customers: {
      total: totalCustomers,
      new: newCustomers,
      newPrevious,
      newChangePercent: changePercent(newCustomers, newPrevious),
      active: points.activeCustomers,
      activePrevious: pointsPrevious.activeCustomers,
      activeChangePercent: changePercent(points.activeCustomers, pointsPrevious.activeCustomers),
    },
    revenue,
    points: {
      issued: points.issued,
      spent: points.spent,
      transactionCount: points.count,
      issuedPrevious: pointsPrevious.issued,
      spentPrevious: pointsPrevious.spent,
      issuedChangePercent: changePercent(points.issued, pointsPrevious.issued),
      spentChangePercent: changePercent(points.spent, pointsPrevious.spent),
    },
    campaigns,
    topCustomers: top,
    recentActivities: activities,
    setup,
  };
}
