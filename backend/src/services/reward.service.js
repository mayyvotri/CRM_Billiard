import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { Reward } from '../models/Reward.js';
import { RewardRedemption } from '../models/RewardRedemption.js';
import { AppError } from '../utils/AppError.js';
import { nextPointTransactionCode } from './campaign.service.js';
import { getActiveCustomerOf } from './me.service.js';
import { notificationTemplates, notifySafe } from './notification.service.js';

// Sắp xếp được phép (validator đã chặn giá trị khác). _id làm khoá phụ để phân trang ổn định.
const SORTS = {
  requiredPoints: { requiredPoints: 1, _id: 1 },
  '-requiredPoints': { requiredPoints: -1, _id: -1 },
  '-createdAt': { createdAt: -1, _id: -1 },
};

// Giờ Việt Nam cố định UTC+7
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

const isoOrNull = (d) => (d ? d.toISOString() : null);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Quà khách đổi được: ACTIVE và đang trong thời gian hiệu lực
const availableFilter = (now) => ({
  status: 'ACTIVE',
  $and: [
    { $or: [{ startAt: null }, { startAt: { $lte: now } }] },
    { $or: [{ endAt: null }, { endAt: { $gt: now } }] },
  ],
});

// ---- Giới hạn đổi của mỗi khách ----

/** { count, period } | null (không giới hạn) từ model */
export const redeemLimitOf = (r) => (r.limitCount ? { count: r.limitCount, period: r.limitPeriod ?? 'MONTH' } : null);

/** Mốc bắt đầu chu kỳ theo giờ VN (trả mốc UTC): ngày 00:00, tuần từ thứ Hai, tháng từ ngày 1 */
export function periodStartOf(period, now) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  const y = vn.getUTCFullYear();
  const m = vn.getUTCMonth();
  const d = vn.getUTCDate();
  if (period === 'DAY') return new Date(Date.UTC(y, m, d) - VN_OFFSET_MS);
  if (period === 'WEEK') return new Date(Date.UTC(y, m, d - ((vn.getUTCDay() + 6) % 7)) - VN_OFFSET_MS);
  return new Date(Date.UTC(y, m, 1) - VN_OFFSET_MS);
}

// Lượt "còn hiệu lực" của khách: đang giữ (PENDING còn hạn nhận) hoặc đã nhận (COMPLETED).
// Lượt bị hủy / hết hạn không tính (điểm đã được hoàn hoặc quà không còn).
const liveRedemptionFilter = (now) => ({ $or: [{ status: 'COMPLETED' }, { status: 'PENDING', pickupDeadline: { $gt: now } }] });

/**
 * Tình trạng đổi của 1 khách với từng quà: holding = đang giữ quà chưa nhận; used = số lượt trong chu kỳ hiện tại.
 * @returns {Map<string, { holding: boolean, used: number }>}
 */
async function usageOf(customerId, rewards, now, session = null) {
  const usage = new Map(rewards.map((r) => [r._id.toString(), { holding: false, used: 0 }]));
  if (!rewards.length) return usage;
  const starts = new Map(rewards.map((r) => [r._id.toString(), redeemLimitOf(r) ? periodStartOf(r.limitPeriod, now) : null]));
  const earliest = Math.min(...[...starts.values()].filter(Boolean).map((d) => d.getTime()), now.getTime());
  const docs = await RewardRedemption.find(
    {
      customerId,
      rewardId: { $in: rewards.map((r) => r._id) },
      $or: [{ status: 'PENDING', pickupDeadline: { $gt: now } }, { status: 'COMPLETED', createdAt: { $gte: new Date(earliest) } }],
    },
    { rewardId: 1, status: 1, createdAt: 1 },
  )
    .session(session)
    .lean();
  for (const d of docs) {
    const key = d.rewardId.toString();
    const u = usage.get(key);
    if (d.status === 'PENDING') u.holding = true;
    const start = starts.get(key);
    if (start && d.createdAt >= start) u.used += 1;
  }
  return usage;
}

/** Lý do không đổi được theo giới hạn của khách: HOLDING_UNUSED | PERIOD_LIMIT | null */
function limitBlock(r, u) {
  if (u.holding) return 'HOLDING_UNUSED';
  const limit = redeemLimitOf(r);
  if (limit && u.used >= limit.count) return 'PERIOD_LIMIT';
  return null;
}

const PERIOD_LABEL = { DAY: 'ngày', WEEK: 'tuần', MONTH: 'tháng' };

// canRedeem do backend tính: còn quà, khách đủ điểm, không đang giữ quà này và chưa hết lượt. Client không được tự quyết.
function toRewardDTO(r, pointBalance, u = { holding: false, used: 0 }) {
  const outOfStock = r.remainingQuantity <= 0;
  const blockedReason = limitBlock(r, u);
  return {
    id: r._id.toString(),
    name: r.name,
    description: r.description,
    imageUrl: r.imageUrl,
    requiredPoints: r.requiredPoints,
    remainingQuantity: r.remainingQuantity,
    startAt: isoOrNull(r.startAt),
    endAt: isoOrNull(r.endAt),
    conditions: r.conditions,
    pickupDays: r.pickupDays,
    outOfStock,
    redeemLimit: redeemLimitOf(r),
    // Tình trạng của chính khách: đang giữ quà chưa nhận / số lượt đã đổi trong chu kỳ hiện tại
    myUsage: { holding: u.holding, used: u.used },
    blockedReason,
    canRedeem: !outOfStock && !blockedReason && pointBalance >= r.requiredPoints,
  };
}

/**
 * UC-34 (phía khách): quà ACTIVE đang trong thời gian hiệu lực, kèm canRedeem theo số dư.
 * Quà hết hàng vẫn trả (outOfStock = true) để hiện "Hết quà" và khoá nút Đổi.
 * Lọc (M13): q theo tên, minPoints/maxPoints (bao gồm 2 đầu), affordable = chỉ quà ≤ số dư.
 * @param {object} actor req.user
 * @param {{ page: number, limit: number, sort: string, q?: string, minPoints?: number, maxPoints?: number, affordable?: boolean }} query
 */
export async function listRewardsForCustomer(actor, { page, limit, sort, q, minPoints, maxPoints, affordable }) {
  const customer = await getActiveCustomerOf(actor);
  const now = new Date();

  const filter = availableFilter(now);
  if (q) filter.name = new RegExp(escapeRegex(q), 'i');
  const points = {};
  if (minPoints !== undefined) points.$gte = minPoints;
  if (maxPoints !== undefined) points.$lte = maxPoints;
  if (affordable) points.$lte = Math.min(points.$lte ?? Infinity, customer.pointBalance);
  if (Object.keys(points).length) filter.requiredPoints = points;

  const [items, total] = await Promise.all([
    Reward.find(filter)
      .sort(SORTS[sort])
      .skip((page - 1) * limit)
      .limit(limit),
    Reward.countDocuments(filter),
  ]);

  const usage = await usageOf(customer._id, items, now);
  return {
    items: items.map((r) => toRewardDTO(r, customer.pointBalance, usage.get(r._id.toString()))),
    meta: { page, limit, total, pointBalance: customer.pointBalance },
  };
}

// ---- UC-36: đổi điểm lấy quà ----

// Hạn nhận: 23:59:59.999 giờ VN của (ngày đổi theo giờ VN + pickupDays)
export function pickupDeadlineOf(now, pickupDays) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return new Date(
    Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate() + pickupDays, 23, 59, 59, 999) - VN_OFFSET_MS,
  );
}

// Mã lượt đổi RED-<năm VN>-00001, đánh số tăng dần theo năm (bộ đếm nguyên tử, chạy trong transaction)
async function nextRedemptionCode(now, session) {
  const year = new Date(now.getTime() + VN_OFFSET_MS).getUTCFullYear();
  const counter = await mongoose.connection.db
    .collection('counters')
    .findOneAndUpdate(
      { _id: `redemptionCode-${year}` },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after', session },
    );
  return `RED-${year}-${String(counter.seq).padStart(5, '0')}`;
}

// Trạng thái hiển thị: PENDING đã quá hạn nhận → EXPIRED (job UC-66 chưa làm; chỉ tính khi đọc, không ghi DB)
const effectiveStatus = (r, now) => (r.status === 'PENDING' && r.pickupDeadline <= now ? 'EXPIRED' : r.status);

/**
 * DTO lượt đổi quà cho chính khách. rewardId và verifiedBy cần populate trước.
 */
export function toRedemptionDTO(r, now = new Date()) {
  const reward = r.rewardId && r.rewardId._id ? r.rewardId : null;
  const staff = r.verifiedBy && r.verifiedBy._id ? r.verifiedBy : null;
  return {
    id: r._id.toString(),
    redemptionCode: r.redemptionCode,
    status: effectiveStatus(r, now),
    pointsUsed: r.pointsUsed,
    createdAt: r.createdAt.toISOString(),
    pickupDeadline: r.pickupDeadline.toISOString(),
    verifiedAt: isoOrNull(r.verifiedAt),
    verifiedByName: staff ? staff.fullName : null,
    cancelReason: r.cancelReason || '',
    cancelledAt: isoOrNull(r.cancelledAt),
    refundedPoints: r.refundedPoints,
    reward: reward
      ? { id: reward._id.toString(), name: reward.name, description: reward.description, imageUrl: reward.imageUrl }
      : null,
  };
}

/**
 * Các bước đổi quà, chạy TRONG transaction (UC-36).
 * Tồn kho, điểm, sổ cái và lượt đổi commit cùng nhau hoặc rollback cùng nhau.
 */
async function redeemInTransaction(actor, customerId, rewardId, session) {
  const now = new Date();

  // 1. Quà đang mở (ACTIVE, trong thời gian hiệu lực)
  const reward = await Reward.findOne({ _id: rewardId, ...availableFilter(now) }).session(session);
  if (!reward) throw new AppError('NOT_FOUND', 'Quà không tồn tại hoặc đã ngừng đổi');

  // 1b. Giới hạn của khách (đọc trong transaction; 2 lượt đổi đồng thời cùng ghi hồ sơ khách → xung đột,
  //     withTransaction chạy lại và lượt sau thấy lượt trước):
  //     - đang giữ quà này chưa nhận → phải nhận / dùng xong mới đổi tiếp
  //     - đủ limitCount lượt trong chu kỳ (ngày / tuần / tháng giờ VN)
  const u = (await usageOf(customerId, [reward], now, session)).get(reward._id.toString());
  const block = limitBlock(reward, u);
  if (block === 'HOLDING_UNUSED') {
    throw new AppError('CLAIM_LIMIT_REACHED', 'Bạn đang giữ quà này chưa nhận. Hãy nhận / sử dụng quà trước khi đổi tiếp', [
      { field: 'reward', message: 'Đang giữ quà chưa nhận', reason: 'HOLDING_UNUSED' },
    ]);
  }
  if (block === 'PERIOD_LIMIT') {
    const limit = redeemLimitOf(reward);
    const label = PERIOD_LABEL[limit.period];
    throw new AppError('CLAIM_LIMIT_REACHED', `Quà này mỗi khách chỉ đổi ${limit.count} lần mỗi ${label}`, [
      { field: 'reward', message: `Đã đổi ${u.used}/${limit.count} lần trong ${label} này`, reason: 'PERIOD_LIMIT', limit: limit.count, period: limit.period, used: u.used },
    ]);
  }

  // 2. Đủ điểm: kiểm tra sớm để báo rõ; trừ thật ở bước 4 bằng update có điều kiện
  const points = reward.requiredPoints; // lấy từ DB, không tin số client gửi
  const insufficient = (balance) =>
    new AppError('INSUFFICIENT_POINTS', `Không đủ điểm (cần ${points} điểm, ví hiện có ${balance} điểm)`, [
      { field: 'pointBalance', message: 'Không đủ điểm', pointsRequired: points, pointBalance: balance },
    ]);
  const fresh = await Customer.findById(customerId).session(session);
  if (fresh.pointBalance < points) throw insufficient(fresh.pointBalance);

  // 3. Giữ 1 phần quà: chỉ giảm khi còn > 0 (không âm, không đổi vượt)
  const stock = await Reward.findOneAndUpdate(
    { _id: reward._id, remainingQuantity: { $gt: 0 } },
    { $inc: { remainingQuantity: -1 } },
    { new: true, session },
  );
  if (!stock) throw new AppError('SOLD_OUT', 'Quà đã hết');

  // 4. Trừ điểm có điều kiện
  const updated = await Customer.findOneAndUpdate(
    { _id: customerId, status: 'ACTIVE', pointBalance: { $gte: points } },
    { $inc: { pointBalance: -points, totalPointsSpent: points } },
    { new: true, session },
  );
  if (!updated) throw insufficient(fresh.pointBalance);

  // 5. Lượt đổi chờ nhận + mã nhận quà
  const [redemption] = await RewardRedemption.create(
    [
      {
        redemptionCode: await nextRedemptionCode(now, session),
        customerId,
        rewardId: reward._id,
        pointsUsed: points,
        status: 'PENDING',
        pickupDeadline: pickupDeadlineOf(now, reward.pickupDays ?? 7),
      },
    ],
    { session },
  );

  // 6. Sổ cái điểm REDEEM
  await PointTransaction.create(
    [
      {
        transactionCode: await nextPointTransactionCode(session),
        customerId,
        type: 'REDEEM',
        points: -points,
        balanceBefore: updated.pointBalance + points,
        balanceAfter: updated.pointBalance,
        rewardRedemptionId: redemption._id,
        description: `Đổi quà "${reward.name}" (${redemption.redemptionCode})`,
        performedBy: mongoose.isValidObjectId(actor.id) ? actor.id : null,
      },
    ],
    { session },
  );

  redemption.rewardId = reward; // để DTO có thông tin quà
  return {
    redemption: toRedemptionDTO(redemption, now),
    pointBalance: updated.pointBalance,
    remainingQuantity: stock.remainingQuantity,
  };
}

/**
 * UC-36: khách đổi điểm lấy quà. customerId lấy từ JWT; một transaction, lỗi bước nào cũng rollback.
 * Lỗi: NOT_FOUND (quà ẩn/hết hạn/không có), INSUFFICIENT_POINTS, SOLD_OUT (+ lỗi hồ sơ khách).
 * @param {object} actor req.user
 * @param {string} rewardId
 */
export async function redeemReward(actor, rewardId) {
  const customer = await getActiveCustomerOf(actor);
  const session = await mongoose.startSession();
  try {
    let result;
    // withTransaction tự thử lại khi xung đột ghi (nhiều khách cùng đổi phần quà cuối)
    await session.withTransaction(async () => {
      result = await redeemInTransaction(actor, customer._id, rewardId, session);
    });
    // UC-52: thông báo tạo SAU khi commit; lỗi tạo thông báo không làm hỏng lượt đổi
    const r = result.redemption;
    await notifySafe(actor.id, {
      ...notificationTemplates.redeemed({
        rewardName: r.reward.name,
        pointsUsed: r.pointsUsed,
        redemptionCode: r.redemptionCode,
        pickupDeadline: r.pickupDeadline,
      }),
      referenceId: r.id,
    });
    return result;
  } finally {
    await session.endSession();
  }
}

/**
 * Màn "Tích & Đổi điểm" (UC-36 tại quầy): chủ quán / nhân viên đổi quà hộ khách đang đứng ở quầy.
 * Dùng chung redeemInTransaction với luồng khách tự đổi: cùng 1 transaction, race-safe (tồn kho + điểm có điều kiện).
 * Ghi audit log (không chép dữ liệu cá nhân) và báo cho khách nếu khách có tài khoản.
 * Lỗi: NOT_FOUND (khách / quà), ACCOUNT_LOCKED, INSUFFICIENT_POINTS, SOLD_OUT, CLAIM_LIMIT_REACHED.
 * @param {object} actor req.user (Boss / Staff)
 * @param {string} customerId
 * @param {string} rewardId
 * @param {{ requestId?: string }} ctx
 */
export async function redeemForCustomer(actor, customerId, rewardId, { requestId = null } = {}) {
  const customer = await Customer.findById(customerId);
  if (!customer || ['MERGED', 'ANONYMIZED'].includes(customer.status)) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy hội viên');
  }
  if (customer.status === 'LOCKED') throw new AppError('ACCOUNT_LOCKED', 'Hội viên đang bị khóa, không đổi quà được');

  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      result = await redeemInTransaction(actor, customer._id, rewardId, session);
      const r = result.redemption;
      await AuditLog.create(
        [
          {
            actorId: mongoose.isValidObjectId(actor.id) ? actor.id : null,
            action: 'REWARD_REDEEM_AT_COUNTER',
            entityType: 'RewardRedemption',
            entityId: r.id,
            after: { redemptionCode: r.redemptionCode, rewardId: r.reward.id, customerCode: customer.customerCode, pointsUsed: r.pointsUsed, pointBalance: result.pointBalance },
            requestId,
          },
        ],
        { session },
      );
    });
  } finally {
    await session.endSession();
  }
  const r = result.redemption;
  if (customer.userId) {
    await notifySafe(customer.userId, {
      ...notificationTemplates.redeemed({
        rewardName: r.reward.name,
        pointsUsed: r.pointsUsed,
        redemptionCode: r.redemptionCode,
        pickupDeadline: r.pickupDeadline,
      }),
      referenceId: r.id,
    });
  }
  return result;
}

// ---- "Quà của tôi" ----

// Đầu tháng hiện tại theo giờ VN (mốc UTC)
function vnMonthStart(now) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - VN_OFFSET_MS);
}

// Bộ lọc theo tab (trạng thái hiển thị)
function tabFilter(tab, now) {
  if (tab === 'pending') return { status: 'PENDING', pickupDeadline: { $gt: now } };
  if (tab === 'completed') return { status: 'COMPLETED' };
  if (tab === 'cancelled') {
    return { $or: [{ status: { $in: ['CANCELLED', 'EXPIRED'] } }, { status: 'PENDING', pickupDeadline: { $lte: now } }] };
  }
  return {};
}

const TAB_SORTS = {
  pending: { pickupDeadline: 1, _id: 1 }, // sắp hết hạn nhận trước
  completed: { verifiedAt: -1, _id: -1 },
};

/**
 * "Quà của tôi" (M13): lượt đổi quà của chính khách, theo tab pending / completed / cancelled.
 * cancelled gồm CANCELLED, EXPIRED và PENDING đã quá hạn nhận (job hết hạn chưa chạy).
 * meta.counts: số lượt mỗi tab. meta.monthStats: số quà + điểm đã đổi trong tháng (giờ VN),
 * không tính lượt đã huỷ/hết hạn trong DB.
 * @param {object} actor req.user
 * @param {{ page: number, limit: number, status?: string }} query
 */
export async function listMyRedemptions(actor, { page, limit, status }) {
  const customer = await getActiveCustomerOf(actor);
  const now = new Date();
  const mine = (f) => ({ customerId: customer._id, ...f });

  const filter = mine(tabFilter(status, now));
  const [items, total, pending, completed, cancelled, month] = await Promise.all([
    RewardRedemption.find(filter)
      .sort(TAB_SORTS[status] ?? { createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('rewardId', 'name description imageUrl')
      .populate('verifiedBy', 'fullName'),
    RewardRedemption.countDocuments(filter),
    RewardRedemption.countDocuments(mine(tabFilter('pending', now))),
    RewardRedemption.countDocuments(mine(tabFilter('completed', now))),
    RewardRedemption.countDocuments(mine(tabFilter('cancelled', now))),
    RewardRedemption.aggregate([
      {
        $match: {
          customerId: customer._id,
          createdAt: { $gte: vnMonthStart(now) },
          status: { $nin: ['CANCELLED', 'EXPIRED'] },
        },
      },
      { $group: { _id: null, count: { $sum: 1 }, points: { $sum: '$pointsUsed' } } },
    ]),
  ]);

  return {
    items: items.map((r) => toRedemptionDTO(r, now)),
    meta: {
      page,
      limit,
      total,
      counts: { pending, completed, cancelled },
      monthStats: { count: month[0]?.count ?? 0, points: month[0]?.points ?? 0 },
      pointBalance: customer.pointBalance,
    },
  };
}
