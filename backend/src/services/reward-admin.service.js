import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { PointConfig } from '../models/PointConfig.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { Reward, REWARD_CATEGORIES } from '../models/Reward.js';
import { RewardRedemption } from '../models/RewardRedemption.js';
import { AppError } from '../utils/AppError.js';
import { uploadImage, validateImageDataUrl } from '../utils/cloudinary.js';
import { maskPhone } from '../utils/phone.js';
import { nextPointTransactionCode } from './campaign.service.js';
import { customerSearchFilter } from './customer.service.js';
import { notifySafe } from './notification.service.js';
import { redeemLimitOf } from './reward.service.js';

// Màn M29 "Quản lý quà tặng & lượt đổi" (UC-33..UC-38, UC-57, UC-59, UC-66).
// - Danh mục quà: quyền reward.manage (Boss). Trao quà: reward.verify (Staff mặc định có). Hủy & hoàn: reward.cancelRedemption.
// - Ẩn quà (INACTIVE) → biến mất khỏi M13 ngay, lượt đổi cũ không ảnh hưởng. Quà đã có lượt đổi chỉ ẩn, không xóa (TC-M29-09).
// - Hủy lượt PENDING: hoàn đủ điểm + trả 1 phần vào kho (TC-M29-13). Lượt đã trao → chặn (TC-M29-14).
// - Hết hạn nhận (job UC-66): EXPIRED, hoàn điểm nếu quà bật "Tự động hoàn điểm"; KHÔNG trả lại kho (quyết định người dùng).
// - Ảnh quà: JPG / PNG / WEBP ≤ 3MB, tải lên Cloudinary (TC-M29-05).

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOW_STOCK_RATIO = 0.2; // còn ≤ 20% → "Sắp hết hàng"
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
export const CATEGORY_LABELS = { TABLE_TIME: 'Giờ chơi Bida', DRINK: 'Đồ uống & F&B', ACCESSORY: 'Phụ kiện cơ thủ', CASH_VOUCHER: 'Voucher tiền mặt', OTHER: 'Khác' };
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isoOrNull = (d) => (d ? d.toISOString() : null);
const fmt = (n) => new Intl.NumberFormat('vi-VN').format(n);
function vnMonthStart(now) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - VN_OFFSET_MS);
}

// ---------------- Ảnh ----------------

/** TC-M29-05: nhận data URL base64, kiểm tra định dạng + dung lượng, tải lên Cloudinary. */
export async function uploadRewardImage({ dataUrl }, { actor }) {
  const size = validateImageDataUrl(dataUrl, IMAGE_MAX_BYTES);
  const r = await uploadImage(dataUrl);
  await AuditLog.create({ actorId: actor.id, action: 'REWARD_IMAGE_UPLOAD', entityType: 'Reward', entityId: actor.id, after: { url: r.url, bytes: size } });
  return r;
}

// ---------------- Danh mục quà ----------------

export function stockStatusOf(r) {
  if (r.status !== 'ACTIVE') return 'HIDDEN';
  if (r.remainingQuantity <= 0) return 'OUT_OF_STOCK';
  if (r.remainingQuantity <= Math.max(1, Math.floor(r.quantity * LOW_STOCK_RATIO))) return 'LOW_STOCK';
  return 'VISIBLE';
}
function stockFilter(s) {
  if (s === 'HIDDEN') return { status: 'INACTIVE' };
  if (s === 'OUT_OF_STOCK') return { status: 'ACTIVE', remainingQuantity: { $lte: 0 } };
  const low = { $expr: { $lte: ['$remainingQuantity', { $max: [1, { $floor: { $multiply: ['$quantity', LOW_STOCK_RATIO] } }] }] } };
  if (s === 'LOW_STOCK') return { status: 'ACTIVE', remainingQuantity: { $gt: 0 }, ...low };
  if (s === 'VISIBLE') return { status: 'ACTIVE', remainingQuantity: { $gt: 0 }, $nor: [low] };
  return {};
}

function toAdminRewardDTO(r, stats) {
  return {
    id: r._id.toString(),
    name: r.name,
    description: r.description ?? '',
    category: r.category ?? 'OTHER',
    categoryLabel: CATEGORY_LABELS[r.category ?? 'OTHER'],
    imageUrl: r.imageUrl ?? null,
    imagePublicId: r.imagePublicId ?? null,
    requiredPoints: r.requiredPoints,
    quantity: r.quantity,
    remainingQuantity: r.remainingQuantity,
    pickupDays: r.pickupDays ?? 7,
    autoRefundOnExpiry: r.autoRefundOnExpiry !== false,
    redeemLimit: redeemLimitOf(r),
    visible: r.status === 'ACTIVE',
    stockStatus: stockStatusOf(r),
    redemptionCount: stats?.count ?? 0,
    // Đã có lượt đổi → chỉ ẩn, không xóa
    canDelete: !(stats?.count > 0),
    createdAt: r.createdAt.toISOString(),
  };
}

async function redemptionCounts(ids) {
  const rows = await RewardRedemption.aggregate([{ $match: { rewardId: { $in: ids } } }, { $group: { _id: '$rewardId', count: { $sum: 1 } } }]);
  return new Map(rows.map((r) => [r._id.toString(), r]));
}
async function pointValueNow(now) {
  const cfg = await PointConfig.findOne({ status: 'ACTIVE', startAt: { $lte: now } }).sort({ startAt: -1 });
  return cfg?.pointValue ?? 100;
}

/** TC-M29-01/02: danh mục quà + KPI. */
export async function listRewards({ q, category, stock, page, limit }, now = new Date()) {
  const filter = { ...(category ? { category } : {}), ...stockFilter(stock) };
  if (q) filter.name = new RegExp(escapeRegex(q), 'i');
  const monthStart = vnMonthStart(now);
  const [items, total, visibleCount, stockAgg, month, pending, urgent, pointValue] = await Promise.all([
    Reward.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Reward.countDocuments(filter),
    Reward.countDocuments({ status: 'ACTIVE' }),
    Reward.aggregate([{ $match: { status: 'ACTIVE' } }, { $group: { _id: null, n: { $sum: '$remainingQuantity' } } }]),
    RewardRedemption.aggregate([
      { $match: { createdAt: { $gte: monthStart }, status: { $ne: 'CANCELLED' } } },
      { $group: { _id: null, count: { $sum: 1 }, points: { $sum: '$pointsUsed' } } },
    ]),
    RewardRedemption.countDocuments({ status: 'PENDING', pickupDeadline: { $gt: now } }),
    RewardRedemption.countDocuments({ status: 'PENDING', pickupDeadline: { $gt: now, $lte: new Date(now.getTime() + DAY_MS) } }),
    pointValueNow(now),
  ]);
  const stats = await redemptionCounts(items.map((r) => r._id));
  return {
    items: items.map((r) => toAdminRewardDTO(r, stats.get(r._id.toString()))),
    meta: {
      page,
      limit,
      total,
      pointValue,
      kpis: {
        visibleCount,
        totalStock: stockAgg[0]?.n ?? 0,
        monthRedemptions: month[0]?.count ?? 0,
        monthPoints: month[0]?.points ?? 0,
        monthPointsValue: (month[0]?.points ?? 0) * pointValue,
        pendingCount: pending,
        urgentPendingCount: urgent,
      },
    },
  };
}

async function findRewardOr404(id) {
  const r = await Reward.findById(id);
  if (!r) throw new AppError('NOT_FOUND', 'Không tìm thấy quà tặng');
  return r;
}
const snap = (r) => ({ name: r.name, category: r.category, requiredPoints: r.requiredPoints, quantity: r.quantity, remainingQuantity: r.remainingQuantity, pickupDays: r.pickupDays, status: r.status, autoRefundOnExpiry: r.autoRefundOnExpiry, redeemLimit: redeemLimitOf(r) });
// API { count, period } | null ↔ model limitCount / limitPeriod
const limitFields = (redeemLimit) => (redeemLimit ? { limitCount: redeemLimit.count, limitPeriod: redeemLimit.period } : { limitCount: null });

/** UC-33 (TC-M29-03): tạo quà; visible = "Kích hoạt hiển thị lên Loyalty App ngay". */
export async function createReward(input, { actor, requestId }) {
  const { visible, quantity, redeemLimit, ...rest } = input;
  const r = await Reward.create({ ...rest, ...limitFields(redeemLimit), quantity, remainingQuantity: quantity, status: visible ? 'ACTIVE' : 'INACTIVE', createdBy: actor.id });
  await AuditLog.create({ actorId: actor.id, action: 'REWARD_CREATE', entityType: 'Reward', entityId: r._id, after: snap(r), requestId });
  return toAdminRewardDTO(r);
}

/** UC-35: sửa thông tin quà (tồn kho đổi qua "Nhập thêm kho", không sửa trực tiếp). */
export async function updateReward(id, input, { actor, requestId }) {
  const r = await findRewardOr404(id);
  const before = snap(r);
  const { visible, quantity: _ignored, redeemLimit, ...rest } = input;
  Object.assign(r, rest, limitFields(redeemLimit));
  if (visible !== undefined) r.status = visible ? 'ACTIVE' : 'INACTIVE';
  await r.save();
  await AuditLog.create({ actorId: actor.id, action: 'REWARD_UPDATE', entityType: 'Reward', entityId: r._id, before, after: snap(r), requestId });
  return toAdminRewardDTO(r, (await redemptionCounts([r._id])).get(r._id.toString()));
}

/** TC-M29-07: công tắc Hiển thị. */
export async function setVisibility(id, visible, { actor, requestId }) {
  const r = await findRewardOr404(id);
  const before = r.status;
  r.status = visible ? 'ACTIVE' : 'INACTIVE';
  await r.save();
  await AuditLog.create({ actorId: actor.id, action: visible ? 'REWARD_SHOW' : 'REWARD_HIDE', entityType: 'Reward', entityId: r._id, before: { status: before }, after: { status: r.status }, requestId });
  return toAdminRewardDTO(r, (await redemptionCounts([r._id])).get(r._id.toString()));
}

/** TC-M29-08: nhập thêm kho (cộng nguyên tử vào tổng + còn lại). */
export async function restock(id, quantity, { actor, requestId }) {
  const r0 = await findRewardOr404(id);
  const r = await Reward.findOneAndUpdate({ _id: r0._id }, { $inc: { quantity, remainingQuantity: quantity } }, { returnDocument: 'after' });
  await AuditLog.create({ actorId: actor.id, action: 'REWARD_RESTOCK', entityType: 'Reward', entityId: r._id, before: { quantity: r0.quantity, remainingQuantity: r0.remainingQuantity }, after: { quantity: r.quantity, remainingQuantity: r.remainingQuantity, added: quantity }, requestId });
  return toAdminRewardDTO(r, (await redemptionCounts([r._id])).get(r._id.toString()));
}

/** TC-M29-09: xóa – chỉ khi chưa có lượt đổi nào, ngược lại 409 HAS_REDEMPTIONS (hãy ẩn). */
export async function deleteReward(id, { actor, requestId }) {
  const r = await findRewardOr404(id);
  if (await RewardRedemption.exists({ rewardId: r._id })) {
    throw new AppError('INVALID_STATE', 'Quà đã có lượt đổi, chỉ có thể ẩn khỏi app', [{ field: 'id', reason: 'HAS_REDEMPTIONS' }]);
  }
  await Reward.deleteOne({ _id: r._id });
  await AuditLog.create({ actorId: actor.id, action: 'REWARD_DELETE', entityType: 'Reward', entityId: r._id, before: snap(r), requestId });
  return { id: r._id.toString(), deleted: true };
}

// ---------------- Lượt đổi ----------------

const effectiveStatus = (r, now) => (r.status === 'PENDING' && r.pickupDeadline <= now ? 'EXPIRED' : r.status);
function redemptionStatusFilter(status, now) {
  if (status === 'PENDING') return { status: 'PENDING', pickupDeadline: { $gt: now } };
  if (status === 'EXPIRED') return { $or: [{ status: 'EXPIRED' }, { status: 'PENDING', pickupDeadline: { $lte: now } }] };
  if (status) return { status };
  return {};
}

function toAdminRedemptionDTO(r, viewer, now) {
  const reward = r.rewardId && r.rewardId._id ? r.rewardId : null;
  const c = r.customerId && r.customerId._id ? r.customerId : null;
  const canViewPhone = viewer.permissions.has('customer.viewFullPhone');
  const status = effectiveStatus(r, now);
  return {
    id: r._id.toString(),
    redemptionCode: r.redemptionCode,
    status,
    pointsUsed: r.pointsUsed,
    createdAt: r.createdAt.toISOString(),
    pickupDeadline: r.pickupDeadline.toISOString(),
    verifiedAt: isoOrNull(r.verifiedAt),
    verifiedById: r.verifiedBy?._id ? r.verifiedBy._id.toString() : null,
    verifiedByName: r.verifiedBy && r.verifiedBy.fullName ? r.verifiedBy.fullName : null,
    cancelledAt: isoOrNull(r.cancelledAt),
    cancelledByName: r.cancelledBy && r.cancelledBy.fullName ? r.cancelledBy.fullName : null,
    cancelReason: r.cancelReason ?? '',
    refundedPoints: r.refundedPoints ?? 0,
    expiredAt: isoOrNull(r.expiredAt),
    autoProcessed: Boolean(r.autoProcessed),
    customer: c ? { id: c._id.toString(), customerCode: c.customerCode, fullName: c.fullName, phone: c.status === 'ANONYMIZED' ? null : canViewPhone ? c.phone : maskPhone(c.phone), customerTier: c.customerTier } : null,
    reward: reward ? { id: reward._id.toString(), name: reward.name, category: reward.category ?? 'OTHER', imageUrl: reward.imageUrl ?? null } : null,
    canVerify: status === 'PENDING',
    canCancel: status === 'PENDING',
  };
}
const populateRedemption = (query) =>
  query.populate('rewardId', 'name category imageUrl').populate('customerId', 'customerCode fullName phone customerTier status').populate('verifiedBy', 'fullName').populate('cancelledBy', 'fullName');

async function redemptionFilter({ status, q, rewardId }, now) {
  const and = [];
  const st = redemptionStatusFilter(status, now);
  if (Object.keys(st).length) and.push(st);
  if (rewardId) and.push({ rewardId });
  if (q) {
    const customers = await Customer.find(customerSearchFilter(q), { _id: 1 }).limit(500);
    and.push({ $or: [{ customerId: { $in: customers.map((x) => x._id) } }, { redemptionCode: new RegExp(escapeRegex(q.replace(/^#/, '')), 'i') }] });
  }
  return and.length ? { $and: and } : {};
}

/** TC-M29-11: bảng lượt đổi (lọc trạng thái, tìm khách / mã RED, theo quà). */
export async function listRedemptions(query, viewer, now = new Date()) {
  const filter = await redemptionFilter(query, now);
  const { page, limit } = query;
  const statuses = ['PENDING', 'COMPLETED', 'CANCELLED', 'EXPIRED'];
  const [items, total, all, ...counts] = await Promise.all([
    populateRedemption(RewardRedemption.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit)),
    RewardRedemption.countDocuments(filter),
    RewardRedemption.countDocuments({}),
    ...statuses.map((s) => RewardRedemption.countDocuments(redemptionStatusFilter(s, now))),
  ]);
  return {
    items: items.map((r) => toAdminRedemptionDTO(r, viewer, now)),
    meta: { page, limit, total, counts: { all, ...Object.fromEntries(statuses.map((s, i) => [s, counts[i]])) } },
  };
}

/** "Quét QR nhận quà": tra lượt đổi theo mã RED (không phân biệt hoa thường, bỏ #). */
export async function findByCode(code, viewer, now = new Date()) {
  const r = await populateRedemption(RewardRedemption.findOne({ redemptionCode: code.replace(/^#/, '').toUpperCase() }));
  if (!r) throw new AppError('NOT_FOUND', 'Không tìm thấy mã nhận quà');
  return toAdminRedemptionDTO(r, viewer, now);
}

/** TC-M29-12: trao quà – PENDING còn hạn → COMPLETED + nhân viên + thời gian. */
export async function verifyRedemption(id, { actor, requestId }, now = new Date()) {
  const r0 = await RewardRedemption.findById(id);
  if (!r0) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt đổi quà');
  const status = effectiveStatus(r0, now);
  if (status !== 'PENDING') {
    throw new AppError('INVALID_STATE', status === 'EXPIRED' ? 'Lượt đổi đã quá hạn nhận' : 'Lượt đổi đã được xử lý', [{ field: 'id', reason: `ALREADY_${status}`, status }]);
  }
  const r = await RewardRedemption.findOneAndUpdate(
    { _id: r0._id, status: 'PENDING', pickupDeadline: { $gt: now } },
    { $set: { status: 'COMPLETED', verifiedBy: actor.id, verifiedAt: now } },
    { returnDocument: 'after' },
  );
  if (!r) throw new AppError('INVALID_STATE', 'Lượt đổi đã được xử lý', [{ field: 'id', reason: 'CONCURRENT_UPDATE' }]);
  await AuditLog.create({ actorId: actor.id, action: 'REDEMPTION_VERIFY', entityType: 'RewardRedemption', entityId: r._id, before: { status: 'PENDING' }, after: { status: 'COMPLETED' }, requestId });
  return toAdminRedemptionDTO(await populateRedemption(RewardRedemption.findById(r._id)), actor, now);
}

// Hoàn điểm cho một lượt đổi (trong transaction): REDEEM_REFUND + cộng số dư
async function refundInTx(r, points, actorId, description, session) {
  const customer = await Customer.findOneAndUpdate({ _id: r.customerId }, { $inc: { pointBalance: points, totalPointsSpent: -points } }, { returnDocument: 'after', session });
  await PointTransaction.create(
    [
      {
        transactionCode: await nextPointTransactionCode(session),
        customerId: r.customerId,
        type: 'REDEEM_REFUND',
        points,
        balanceBefore: customer.pointBalance - points,
        balanceAfter: customer.pointBalance,
        rewardRedemptionId: r._id,
        description,
        performedBy: actorId,
      },
    ],
    { session },
  );
  return customer;
}

/** TC-M29-13/14: hủy lượt PENDING → CANCELLED, hoàn đủ điểm, trả 1 phần vào kho. Đã trao → 409. */
export async function cancelRedemption(id, { reason }, { actor, requestId }, now = new Date()) {
  const r0 = await RewardRedemption.findById(id).populate('rewardId', 'name');
  if (!r0) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt đổi quà');
  if (r0.status !== 'PENDING') {
    throw new AppError('INVALID_STATE', r0.status === 'COMPLETED' ? 'Lượt đổi đã trao quà, không thể hủy' : 'Lượt đổi đã được xử lý', [{ field: 'id', reason: `ALREADY_${r0.status}`, status: r0.status }]);
  }
  let customer;
  await mongoose.connection.transaction(async (session) => {
    const r = await RewardRedemption.findOneAndUpdate(
      { _id: r0._id, status: 'PENDING' },
      { $set: { status: 'CANCELLED', cancelReason: reason, cancelledBy: actor.id, cancelledAt: now, refundedPoints: r0.pointsUsed } },
      { returnDocument: 'after', session },
    );
    if (!r) throw new AppError('INVALID_STATE', 'Lượt đổi đã được xử lý', [{ field: 'id', reason: 'CONCURRENT_UPDATE' }]);
    customer = await refundInTx(r, r.pointsUsed, actor.id, `Hoàn điểm do hủy lượt đổi quà ${r.redemptionCode}: ${reason}`, session);
    await Reward.updateOne({ _id: r.rewardId }, { $inc: { remainingQuantity: 1 } }, { session });
    await AuditLog.create([{ actorId: actor.id, action: 'REDEMPTION_CANCEL', entityType: 'RewardRedemption', entityId: r._id, before: { status: 'PENDING' }, after: { status: 'CANCELLED', refundedPoints: r.pointsUsed }, reason, requestId }], { session });
  });
  if (customer?.userId) {
    await notifySafe(customer.userId, {
      type: 'POINT_EARN',
      title: 'Lượt đổi quà đã bị hủy',
      message: `Lượt đổi "${r0.rewardId?.name ?? 'quà'}" (${r0.redemptionCode}) đã bị hủy: ${reason}. Bạn được hoàn ${fmt(r0.pointsUsed)} điểm.`,
      referenceType: 'REWARD_REDEMPTION',
      referenceId: r0._id,
      referenceCode: r0.redemptionCode,
    });
  }
  return { ...toAdminRedemptionDTO(await populateRedemption(RewardRedemption.findById(r0._id)), actor, now), pointBalance: customer.pointBalance };
}

/**
 * UC-66 (TC-M29-15): job hết hạn lượt đổi chưa nhận. Mỗi lượt một transaction có điều kiện (chạy lại không xử lý 2 lần).
 * Quà bật autoRefundOnExpiry → hoàn điểm. Không trả lại kho.
 */
export async function expireRedemptions(now = new Date()) {
  const due = await RewardRedemption.find({ status: 'PENDING', pickupDeadline: { $lte: now } }).populate('rewardId', 'name autoRefundOnExpiry').limit(500);
  let expired = 0;
  let refunded = 0;
  for (const r0 of due) {
    const auto = r0.rewardId?.autoRefundOnExpiry !== false;
    let customer = null;
    await mongoose.connection.transaction(async (session) => {
      const r = await RewardRedemption.findOneAndUpdate(
        { _id: r0._id, status: 'PENDING', pickupDeadline: { $lte: now } },
        { $set: { status: 'EXPIRED', expiredAt: now, autoProcessed: true, refundedPoints: auto ? r0.pointsUsed : 0 } },
        { returnDocument: 'after', session },
      );
      if (!r) return;
      expired += 1;
      if (auto) {
        customer = await refundInTx(r, r.pointsUsed, null, `Tự hoàn điểm do quá hạn nhận quà ${r.redemptionCode}`, session);
        refunded += 1;
      }
    });
    if (customer?.userId) {
      await notifySafe(customer.userId, {
        type: 'POINT_EARN',
        title: 'Lượt đổi quà đã hết hạn',
        message: `Lượt đổi "${r0.rewardId?.name ?? 'quà'}" (${r0.redemptionCode}) đã quá hạn nhận. Hệ thống đã hoàn ${fmt(r0.pointsUsed)} điểm cho bạn.`,
        referenceType: 'REWARD_REDEMPTION',
        referenceId: r0._id,
        referenceCode: r0.redemptionCode,
      });
    }
  }
  return { expired, refunded };
}

const STATUS_LABEL = { PENDING: 'Chờ nhận tại quầy', COMPLETED: 'Đã trao cho khách', CANCELLED: 'Đã hủy', EXPIRED: 'Hết hạn' };
const vnStr = (d) => (d ? new Date(d.getTime() + VN_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') : '');

/** TC-M29-16: xuất báo cáo đổi quà (CSV, theo bộ lọc). */
export async function exportRedemptions(query, viewer, now = new Date()) {
  const filter = await redemptionFilter(query, now);
  const items = await populateRedemption(RewardRedemption.find(filter).sort({ createdAt: -1, _id: -1 }));
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['Mã nhận quà', 'Mã KH', 'Khách hàng', 'SĐT', 'Quà tặng', 'Điểm đổi', 'Thời gian đổi', 'Hạn nhận', 'Trạng thái', 'Nhân viên trao', 'Thời gian trao', 'Điểm hoàn', 'Ghi chú'];
  const rows = items.map((r) => {
    const d = toAdminRedemptionDTO(r, viewer, now);
    const note = d.status === 'EXPIRED' ? (d.autoProcessed ? 'Hệ thống xử lý tự động' : 'Quá hạn nhận') : d.cancelReason;
    return [d.redemptionCode, d.customer?.customerCode, d.customer?.fullName, d.customer?.phone, d.reward?.name, d.pointsUsed, vnStr(r.createdAt), vnStr(r.pickupDeadline), STATUS_LABEL[d.status], d.verifiedByName, vnStr(r.verifiedAt), d.refundedPoints, note]
      .map(esc)
      .join(',');
  });
  const stamp = vnStr(now).replace(/[: ]/g, '-');
  return { filename: `bao-cao-doi-qua-${stamp}.csv`, body: `﻿${[head.join(','), ...rows].join('\n')}\n` };
}

export { REWARD_CATEGORIES };
