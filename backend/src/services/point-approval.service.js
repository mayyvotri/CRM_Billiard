import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { PointAdjustmentRequest } from '../models/PointAdjustmentRequest.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { User } from '../models/User.js';
import { VerificationCode } from '../models/VerificationCode.js';
import { AppError } from '../utils/AppError.js';
import { sendAdjustmentApprovalOtpMail } from '../utils/mailer.js';
import { maskPhone } from '../utils/phone.js';
import { nextPointTransactionCode } from './campaign.service.js';
import { notifySafe } from './notification.service.js';
import { currentGap } from './reconciliation.service.js';
import { syncTier } from './tier.service.js';
import { REASON_LABELS } from './point-adjustment.service.js';

// Màn M23 "Duyệt yêu cầu điều chỉnh điểm" (UC-30, quyền point.approve). Quyết định của người dùng:
// - |điểm| ≥ 500: bắt buộc OTP 6 số gửi về Gmail của người duyệt.
// - "Duyệt nhanh lô nhỏ": chỉ yêu cầu |điểm| ≤ 100.
// - Nguyên tắc 4 mắt: người gửi không tự duyệt / từ chối yêu cầu của mình.
//   Ngoại lệ: đề xuất từ đối soát sổ cái (M22, source = RECONCILIATION) do Boss tạo từ sai lệch hệ thống phát hiện.
// Duyệt: cập nhật có điều kiện PENDING → APPROVED trong transaction → hai người duyệt cùng lúc chỉ ghi sổ 1 lần.
//   MANUAL: ghi ADJUSTMENT + đổi số dư ví. RECONCILIATION: ghi ADJUSTMENT bổ sung sổ cái cho khớp ví, KHÔNG đổi số dư ví;
//   mức lệch tính lại lúc duyệt nên duyệt trễ hoặc trùng đề xuất cũng không làm sổ cái lệch.

export const OTP_THRESHOLD = 500;
export const SMALL_BATCH_MAX = 100;
const OTP_TTL_MIN = 10;
const OTP_MAX_ATTEMPTS = 5;
const LIVE = ['ACTIVE', 'LOCKED'];
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const fmt = (n) => new Intl.NumberFormat('vi-VN').format(n);
const isoOrNull = (d) => (d ? d.toISOString() : null);

export const requiresOtp = (points) => Math.abs(points) >= OTP_THRESHOLD;

const hashOtp = (target, code) => crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET).update(`${target}:${code}`).digest('hex');
const otpTarget = (requestId) => `adjustment:${requestId}`;
function safeEqual(a, b) {
  const A = Buffer.from(a);
  const B = Buffer.from(b);
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}
const maskEmail = (e) => e.replace(/^(.{2}).*(@.*)$/, '$1***$2');

function toRequestDTO(r, viewer) {
  const c = r.customerId && r.customerId._id ? r.customerId : null;
  const u = r.requestedBy && r.requestedBy._id ? r.requestedBy : null;
  const rv = r.reviewedBy && r.reviewedBy._id ? r.reviewedBy : null;
  const canViewPhone = viewer.permissions.has('customer.viewFullPhone');
  const balance = c?.pointBalance ?? 0;
  return {
    id: r._id.toString(),
    points: r.points,
    reasonType: r.reasonType,
    reasonLabel: REASON_LABELS[r.reasonType] ?? r.reasonType,
    reason: r.reason,
    status: r.status,
    source: r.source ?? 'MANUAL',
    requiresOtp: requiresOtp(r.points),
    customer: c
      ? {
          id: c._id.toString(),
          customerCode: c.customerCode,
          fullName: c.fullName,
          phone: c.status === 'ANONYMIZED' ? null : canViewPhone ? c.phone : maskPhone(c.phone),
          customerTier: c.customerTier,
          status: c.status,
          pointBalance: balance,
        }
      : null,
    // Số dư dự kiến sau duyệt (đối soát chỉ bổ sung sổ cái, ví không đổi)
    projectedBalance: r.source === 'RECONCILIATION' ? balance : balance + r.points,
    requester: u ? { id: u._id.toString(), fullName: u.fullName, role: u.role } : null,
    reviewer: rv ? { id: rv._id.toString(), fullName: rv.fullName } : null,
    reviewedAt: isoOrNull(r.reviewedAt),
    reviewNote: r.reviewNote ?? '',
    selfRequested: Boolean(u && u._id.toString() === viewer.id),
    createdAt: r.createdAt.toISOString(),
  };
}

async function monthStats(now) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  const from = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - VN_OFFSET_MS);
  const [row] = await PointAdjustmentRequest.aggregate([
    { $match: { reviewedAt: { $gte: from }, status: { $in: ['APPROVED', 'REJECTED'] } } },
    {
      $group: {
        _id: null,
        approved: { $sum: { $cond: [{ $eq: ['$status', 'APPROVED'] }, 1, 0] } },
        rejected: { $sum: { $cond: [{ $eq: ['$status', 'REJECTED'] }, 1, 0] } },
        avgMs: { $avg: { $subtract: ['$reviewedAt', '$createdAt'] } },
        plus: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'APPROVED'] }, { $gt: ['$points', 0] }] }, '$points', 0] } },
        minus: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'APPROVED'] }, { $lt: ['$points', 0] }] }, '$points', 0] } },
      },
    },
  ]);
  const done = (row?.approved ?? 0) + (row?.rejected ?? 0);
  return {
    approved: row?.approved ?? 0,
    rejected: row?.rejected ?? 0,
    approvalRate: done ? Math.round(((row.approved ?? 0) / done) * 1000) / 10 : null,
    avgProcessingMinutes: row?.avgMs != null ? Math.round(row.avgMs / 60_000) : null,
    pointsAdded: row?.plus ?? 0,
    pointsDeducted: row?.minus ?? 0,
  };
}

/** Hàng đợi yêu cầu theo tab + bộ lọc (nhân viên, chiều, khoảng điểm tuyệt đối). */
export async function listRequests({ status, requestedBy, direction, minPoints, maxPoints, page, limit }, viewer, now = new Date()) {
  const filter = { status };
  if (requestedBy) filter.requestedBy = requestedBy;
  const and = [];
  if (direction === 'PLUS') and.push({ points: { $gt: 0 } });
  if (direction === 'MINUS') and.push({ points: { $lt: 0 } });
  if (minPoints !== undefined || maxPoints !== undefined) {
    const abs = { $abs: '$points' };
    const cond = [];
    if (minPoints !== undefined) cond.push({ $gte: [abs, minPoints] });
    if (maxPoints !== undefined) cond.push({ $lte: [abs, maxPoints] });
    and.push({ $expr: { $and: cond } });
  }
  if (and.length) filter.$and = and;
  const sort = status === 'PENDING_APPROVAL' ? { createdAt: 1, _id: 1 } : { reviewedAt: -1, _id: -1 };
  const [items, total, byStatus, requesterIds, stats] = await Promise.all([
    PointAdjustmentRequest.find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('customerId', 'customerCode fullName phone customerTier status pointBalance')
      .populate('requestedBy', 'fullName role')
      .populate('reviewedBy', 'fullName'),
    PointAdjustmentRequest.countDocuments(filter),
    PointAdjustmentRequest.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    PointAdjustmentRequest.distinct('requestedBy'),
    monthStats(now),
  ]);
  const requesters = await User.find({ _id: { $in: requesterIds } }, { fullName: 1 }).sort({ fullName: 1 });
  const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  return {
    items: items.map((r) => toRequestDTO(r, viewer)),
    meta: {
      page,
      limit,
      total,
      counts: { PENDING_APPROVAL: counts.PENDING_APPROVAL ?? 0, APPROVED: counts.APPROVED ?? 0, REJECTED: counts.REJECTED ?? 0 },
      requesters: requesters.map((u) => ({ id: u._id.toString(), fullName: u.fullName })),
      thresholds: { otp: OTP_THRESHOLD, smallBatch: SMALL_BATCH_MAX },
      stats,
    },
  };
}

async function loadPending(id) {
  const r = await PointAdjustmentRequest.findById(id);
  if (!r) throw new AppError('NOT_FOUND', 'Không tìm thấy yêu cầu điều chỉnh');
  if (r.status !== 'PENDING_APPROVAL') {
    throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ field: 'id', reason: 'ALREADY_REVIEWED', status: r.status }]);
  }
  return r;
}

// TC-M23-12: chặn tự duyệt / tự từ chối (trừ đề xuất đối soát)
function assertFourEyes(r, actor) {
  if (r.source !== 'RECONCILIATION' && r.requestedBy.toString() === actor.id) {
    throw new AppError('INVALID_STATE', 'Bạn không thể tự duyệt yêu cầu do chính mình gửi', [{ field: 'id', reason: 'SELF_APPROVAL' }]);
  }
}

/** Gửi OTP ký duyệt (yêu cầu |điểm| ≥ 500) về Gmail của người duyệt. */
export async function sendApprovalOtp(id, actor, now = new Date()) {
  const r = await loadPending(id);
  assertFourEyes(r, actor);
  if (!requiresOtp(r.points)) {
    throw new AppError('INVALID_STATE', 'Yêu cầu dưới ngưỡng, không cần OTP', [{ field: 'id', reason: 'OTP_NOT_REQUIRED' }]);
  }
  const user = await User.findById(actor.id);
  if (!user?.email) throw new AppError('INVALID_STATE', 'Tài khoản duyệt chưa có email nhận OTP', [{ field: 'user', reason: 'NO_EMAIL' }]);
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  const target = otpTarget(r._id);
  await VerificationCode.updateMany({ target, purpose: 'ADJUSTMENT_APPROVAL', usedAt: null }, { $set: { usedAt: now } });
  await VerificationCode.create({
    target,
    purpose: 'ADJUSTMENT_APPROVAL',
    userId: user._id,
    codeHash: hashOtp(target, code),
    expiresAt: new Date(now.getTime() + OTP_TTL_MIN * 60_000),
  });
  await sendAdjustmentApprovalOtpMail(user.email, code, OTP_TTL_MIN, `yêu cầu ${r.points > 0 ? 'cộng' : 'trừ'} ${fmt(Math.abs(r.points))} điểm`);
  return { sentTo: maskEmail(user.email), expiresInSeconds: OTP_TTL_MIN * 60 };
}

async function verifyOtp(r, actor, otp, now) {
  const target = otpTarget(r._id);
  const otpError = (message) => new AppError('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'body.otp', message }]);
  if (!otp) throw otpError('Yêu cầu vượt ngưỡng: nhập mã OTP để duyệt');
  const rec = await VerificationCode.findOne({ target, purpose: 'ADJUSTMENT_APPROVAL', userId: actor.id, usedAt: null, expiresAt: { $gt: now } }).sort({ createdAt: -1 });
  if (!rec) throw otpError('Mã OTP hết hạn hoặc chưa được gửi. Bấm "Lấy mã" để nhận mã mới');
  if (rec.attempts >= OTP_MAX_ATTEMPTS) throw otpError('Nhập sai quá số lần cho phép. Bấm "Lấy mã" để nhận mã mới');
  if (!safeEqual(rec.codeHash, hashOtp(target, otp))) {
    await VerificationCode.updateOne({ _id: rec._id }, { $inc: { attempts: 1 } });
    throw otpError('Mã OTP không đúng');
  }
  return rec;
}

// Ghi sổ cho 1 yêu cầu trong transaction (đã qua kiểm tra quyền / OTP).
// maxPoints: mức |điểm| lớn nhất người duyệt được ghi (đề xuất đối soát tính lại có thể vượt ngưỡng OTP / lô nhỏ).
async function applyInTransaction(id, actor, requestId, session, now, maxPoints = Infinity) {
  const r = await PointAdjustmentRequest.findOneAndUpdate(
    { _id: id, status: 'PENDING_APPROVAL' },
    { $set: { status: 'APPROVED', reviewedBy: actor.id, reviewedAt: now } },
    { returnDocument: 'after', session },
  );
  if (!r) throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ field: 'id', reason: 'ALREADY_REVIEWED' }]);
  const requestedPoints = r.points;
  let customer;
  if (r.source === 'RECONCILIATION') {
    // Bổ sung sổ cái cho khớp số dư ví; ví không đổi
    // Chạm vào hồ sơ khách (updatedAt) để 2 lượt duyệt cùng lúc cho 1 khách phải chờ nhau, không cùng ghi 1 mức lệch
    customer = await Customer.findOneAndUpdate({ _id: r.customerId, status: { $in: LIVE } }, { $set: { updatedAt: new Date() } }, { returnDocument: 'after', session });
    if (!customer) throw new AppError('INVALID_STATE', 'Hồ sơ khách không còn hoạt động', [{ field: 'customer', reason: 'CUSTOMER_NOT_ACTIVE' }]);
    const gap = await currentGap(customer, session);
    if (gap === 0) throw new AppError('INVALID_STATE', 'Sổ cái đã khớp số dư ví, không cần điều chỉnh nữa', [{ field: 'points', reason: 'ALREADY_BALANCED' }]);
    if (Math.abs(gap) > maxPoints) throw new AppError('INVALID_STATE', 'Mức lệch đã thay đổi, hãy từ chối và tạo đề xuất mới', [{ field: 'points', reason: 'GAP_CHANGED', currentGap: gap }]);
    r.points = gap;
  } else {
    customer = await Customer.findOneAndUpdate(
      { _id: r.customerId, status: { $in: LIVE }, ...(r.points < 0 ? { pointBalance: { $gte: -r.points } } : {}) },
      { $inc: { pointBalance: r.points, ...(r.points > 0 ? { totalPointsEarned: r.points, tierPoints: r.points } : {}) } },
      { returnDocument: 'after', session },
    );
    // Duyệt cộng điểm tính vào điểm tích luỹ -> có thể lên hạng
    if (customer && r.points > 0) await syncTier(customer, { session, reason: 'ADJUSTMENT' });
    if (!customer) {
      const fresh = await Customer.findById(r.customerId).session(session);
      if (!fresh || !LIVE.includes(fresh.status)) throw new AppError('INVALID_STATE', 'Hồ sơ khách không còn hoạt động', [{ field: 'customer', reason: 'CUSTOMER_NOT_ACTIVE' }]);
      // TC-M23-10: số dư hiện tại nhỏ hơn mức trừ
      throw new AppError('INSUFFICIENT_POINTS', 'Số dư hiện tại nhỏ hơn mức trừ, không thể duyệt', [
        { field: 'points', message: 'Vượt quá số dư', pointsRequested: -r.points, pointBalance: fresh.pointBalance },
      ]);
    }
  }
  const [tx] = await PointTransaction.create(
    [
      {
        transactionCode: await nextPointTransactionCode(session),
        customerId: customer._id,
        type: 'ADJUSTMENT',
        points: r.points,
        // MANUAL: số dư đã cộng → trước = sau − điểm. RECONCILIATION: dòng bổ sung "đuổi kịp" ví → cùng công thức
        balanceBefore: customer.pointBalance - r.points,
        balanceAfter: customer.pointBalance,
        description: `[${REASON_LABELS[r.reasonType] ?? r.reasonType}] ${r.reason}`,
        performedBy: r.requestedBy,
        approvedBy: actor.id,
      },
    ],
    { session },
  );
  r.pointTransactionId = tx._id;
  await r.save({ session });
  await AuditLog.create(
    [
      {
        actorId: actor.id,
        action: 'POINT_ADJUST_APPROVE',
        entityType: 'PointAdjustmentRequest',
        entityId: r._id,
        before: { status: 'PENDING_APPROVAL', points: requestedPoints },
        after: { status: 'APPROVED', points: r.points, transactionCode: tx.transactionCode, customerCode: customer.customerCode, source: r.source },
        requestId,
      },
    ],
    { session },
  );
  return { r, customer, tx };
}

async function notifyApproved({ r, customer, tx }) {
  await notifySafe(r.requestedBy, {
    type: 'SYSTEM',
    title: 'Yêu cầu điều chỉnh điểm đã được duyệt',
    message: `Yêu cầu ${r.points > 0 ? 'cộng' : 'trừ'} ${fmt(Math.abs(r.points))} điểm cho khách ${customer.customerCode} đã được duyệt và ghi sổ.`,
    referenceType: 'POINT_TRANSACTION',
    referenceId: tx._id,
    referenceCode: tx.transactionCode,
  });
  if (r.source !== 'RECONCILIATION') {
    await notifySafe(customer.userId, {
      type: r.points > 0 ? 'POINT_EARN' : 'POINT_SPEND',
      title: r.points > 0 ? 'Điều chỉnh cộng điểm' : 'Điều chỉnh trừ điểm',
      message: `Bạn được ${r.points > 0 ? 'cộng' : 'trừ'} ${fmt(Math.abs(r.points))} điểm: ${r.reason}. Số dư hiện tại ${fmt(customer.pointBalance)} điểm.`,
      referenceType: 'POINT_TRANSACTION',
      referenceId: tx._id,
      referenceCode: tx.transactionCode,
    });
  }
}

/** Phê duyệt 1 yêu cầu (OTP khi |điểm| ≥ 500). */
export async function approveRequest(id, { otp }, { actor, requestId }, now = new Date()) {
  const r0 = await loadPending(id);
  assertFourEyes(r0, actor);
  const otpRec = requiresOtp(r0.points) ? await verifyOtp(r0, actor, otp, now) : null;
  let result;
  await mongoose.connection.transaction(async (session) => {
    result = await applyInTransaction(id, actor, requestId, session, now, otpRec ? Infinity : OTP_THRESHOLD - 1);
    if (otpRec) await VerificationCode.updateOne({ _id: otpRec._id }, { $set: { usedAt: now } }, { session });
  });
  await notifyApproved(result);
  await result.r.populate([
    { path: 'customerId', select: 'customerCode fullName phone customerTier status pointBalance' },
    { path: 'requestedBy', select: 'fullName role' },
    { path: 'reviewedBy', select: 'fullName' },
  ]);
  return { request: toRequestDTO(result.r, actor), pointBalance: result.customer.pointBalance, transactionCode: result.tx.transactionCode };
}

/** Từ chối có lý do; số dư giữ nguyên; báo người gửi kèm lý do (TC-M23-04). */
export async function rejectRequest(id, { reason }, { actor, requestId }, now = new Date()) {
  const r0 = await loadPending(id);
  assertFourEyes(r0, actor);
  let r;
  await mongoose.connection.transaction(async (session) => {
    r = await PointAdjustmentRequest.findOneAndUpdate(
      { _id: id, status: 'PENDING_APPROVAL' },
      { $set: { status: 'REJECTED', reviewedBy: actor.id, reviewedAt: now, reviewNote: reason } },
      { returnDocument: 'after', session },
    );
    if (!r) throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ field: 'id', reason: 'ALREADY_REVIEWED' }]);
    await AuditLog.create(
      [{ actorId: actor.id, action: 'POINT_ADJUST_REJECT', entityType: 'PointAdjustmentRequest', entityId: r._id, before: { status: 'PENDING_APPROVAL' }, after: { status: 'REJECTED' }, reason, requestId }],
      { session },
    );
  });
  await r.populate([
    { path: 'customerId', select: 'customerCode fullName phone customerTier status pointBalance' },
    { path: 'requestedBy', select: 'fullName role' },
    { path: 'reviewedBy', select: 'fullName' },
  ]);
  await notifySafe(r0.requestedBy, {
    type: 'SYSTEM',
    title: 'Yêu cầu điều chỉnh điểm bị từ chối',
    message: `Yêu cầu ${r.points > 0 ? 'cộng' : 'trừ'} ${fmt(Math.abs(r.points))} điểm cho khách ${r.customerId?.customerCode ?? ''} bị từ chối. Lý do: ${reason}`,
  });
  return toRequestDTO(r, actor);
}

/**
 * "Duyệt nhanh lô nhỏ" (TC-M23-07): duyệt các yêu cầu đang chờ có |điểm| ≤ 100; bỏ qua yêu cầu lớn,
 * yêu cầu tự gửi, và yêu cầu không ghi sổ được (vd trừ quá số dư) – ghi lý do bỏ qua.
 */
export async function bulkApproveSmall({ actor, requestId }, now = new Date()) {
  const pending = await PointAdjustmentRequest.find({ status: 'PENDING_APPROVAL' }).sort({ createdAt: 1 });
  const approved = [];
  const skipped = [];
  for (const r of pending) {
    if (Math.abs(r.points) > SMALL_BATCH_MAX) {
      skipped.push({ id: r._id.toString(), reason: 'ABOVE_SMALL_BATCH' });
      continue;
    }
    if (r.source !== 'RECONCILIATION' && r.requestedBy.toString() === actor.id) {
      skipped.push({ id: r._id.toString(), reason: 'SELF_APPROVAL' });
      continue;
    }
    try {
      let result;
      await mongoose.connection.transaction(async (session) => {
        result = await applyInTransaction(r._id, actor, requestId, session, now, SMALL_BATCH_MAX);
      });
      await notifyApproved(result);
      approved.push({ id: r._id.toString(), points: result.r.points, customerCode: result.customer.customerCode });
    } catch (err) {
      skipped.push({ id: r._id.toString(), reason: err instanceof AppError ? (err.details?.[0]?.reason ?? err.code) : 'ERROR' });
    }
  }
  return { approved, skipped, approvedCount: approved.length, skippedCount: skipped.length };
}
