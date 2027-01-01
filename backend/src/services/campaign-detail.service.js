import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Campaign } from '../models/Campaign.js';
import { CampaignClaim } from '../models/CampaignClaim.js';
import { CampaignVoucher } from '../models/CampaignVoucher.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { Invoice } from '../models/Invoice.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { User } from '../models/User.js';
import { Voucher } from '../models/Voucher.js';
import { AppError } from '../utils/AppError.js';
import { maskPhone } from '../utils/phone.js';
import { getCampaign } from './campaign-admin.service.js';
import { nextPointTransactionCode } from './campaign.service.js';
import { customerSearchFilter } from './customer.service.js';
import { notifySafe } from './notification.service.js';

// Màn M28 "Chi tiết chiến dịch & quản lý voucher" (UC-40, UC-42, UC-49, UC-51, UC-57, UC-59), quyền campaign.manage.
// - Tạm dừng phát hành: khách không nhận được, voucher đã nhận vẫn dùng; tiếp tục lại được (TC-M28-04).
// - Đóng chiến dịch ngay: kết thúc ngay, thu hồi số voucher chưa phát (TC-M28-03).
// - Khóa voucher của khách (quyết định của người dùng): không hoàn điểm → LOCKED, mở khóa lại được;
//   có hoàn điểm → CANCELLED vĩnh viễn + giao dịch REDEEM_REFUND. Voucher đã dùng / đã hủy → chặn (TC-M28-09).
// - Chưa có module hóa đơn: link hóa đơn đã dùng (usedInvoiceId) để null, doanh thu / ROI = null;
//   chi phí trợ giá ước tính = số voucher đã dùng × giá trị voucher (PERCENT lấy mức giảm tối đa).

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const LOW_STOCK_RATIO = 0.1; // còn ≤ 10% tổng → "Cảnh báo sắp hết lượt đổi" (TC-M28-02)
export const LOCK_REASON_LABELS = {
  FRAUD: 'Phát hiện gian lận đa tài khoản',
  CUSTOMER_REQUEST: 'Khách hàng yêu cầu hủy',
  WRONG_ISSUANCE: 'Nhầm lẫn kỹ thuật khi cấp phát',
  OTHER: 'Lý do nghiệp vụ khác',
};
const RECIPIENT_STATUS = ['AVAILABLE', 'REDEEMED', 'LOCKED', 'CANCELLED', 'EXPIRED'];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isoOrNull = (d) => (d ? d.toISOString() : null);
const fmt = (n) => new Intl.NumberFormat('vi-VN').format(n);
const vnDate = (d) => new Date(d.getTime() + VN_OFFSET_MS);
const hhmm = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

async function findOr404(id) {
  const c = await Campaign.findById(id);
  if (!c || c.status === 'DRAFT') throw new AppError('NOT_FOUND', 'Không tìm thấy chiến dịch đã công bố');
  return c;
}
const unitValue = (v) => (v ? (v.discountType === 'PERCENT' ? (v.maxDiscountAmount ?? 0) : v.discountValue) : 0);

// Trạng thái hiệu lực: AVAILABLE quá hạn → EXPIRED
const effective = (cv, now) => (cv.status === 'AVAILABLE' && cv.expiresAt <= now ? 'EXPIRED' : cv.status);
function statusFilter(status, now) {
  if (status === 'AVAILABLE') return { status: { $in: ['AVAILABLE', 'RESERVED'] }, expiresAt: { $gt: now } };
  if (status === 'EXPIRED') return { $or: [{ status: 'EXPIRED' }, { status: 'AVAILABLE', expiresAt: { $lte: now } }] };
  return { status };
}

/**
 * Biểu đồ lượt nhận theo khung giờ (giờ VN, mỗi ô 30 phút) – TC-M28-13.
 * Có khung giờ vàng → các ô trong giờ mở–đóng; không → 24 ô theo giờ (00:00 … 23:00).
 */
async function claimChart(c) {
  const flash = c.flashDrop?.enabled && c.flashDrop.openTime && c.flashDrop.closeTime;
  const step = flash ? 30 : 60;
  const from = flash ? toMin(c.flashDrop.openTime) : 0;
  const to = flash ? toMin(c.flashDrop.closeTime) : 24 * 60;
  const rows = await CampaignClaim.aggregate([
    { $match: { campaignId: c._id } },
    { $project: { m: { $add: [{ $multiply: [{ $hour: { date: '$claimedAt', timezone: '+07:00' } }, 60] }, { $minute: { date: '$claimedAt', timezone: '+07:00' } }] } } },
    { $group: { _id: { $subtract: ['$m', { $mod: ['$m', step] }] }, n: { $sum: 1 } } },
  ]);
  const byStart = new Map(rows.map((r) => [r._id, r.n]));
  const slots = [];
  for (let m = from - (from % step); m < to; m += step) slots.push({ slot: hhmm(m), count: byStart.get(m) ?? 0 });
  const outside = rows.filter((r) => r._id < from - (from % step) || r._id >= to).reduce((s, r) => s + r.n, 0);
  const peak = slots.reduce((best, s) => (s.count > (best?.count ?? 0) ? s : best), null);
  return { stepMinutes: step, slots, peak: peak ? { slot: peak.slot, until: hhmm(toMin(peak.slot) + step), count: peak.count } : null, outsideCount: outside };
}

/** UI-M28-1: tổng quan + KPI + biểu đồ + quy chế. */
export async function getOverview(id, now = new Date()) {
  const c = await findOr404(id);
  const base = await getCampaign(c._id, now);
  const [voucher, creator, byStatus, chart] = await Promise.all([
    c.voucherId ? Voucher.findById(c.voucherId) : null,
    c.createdBy ? User.findById(c.createdBy, { fullName: 1 }) : null,
    CustomerVoucher.aggregate([{ $match: { campaignId: c._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    claimChart(c),
  ]);
  const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  const s = base.stats;
  const redeemed = counts.REDEEMED ?? 0;
  return {
    ...base,
    createdById: creator ? creator._id.toString() : null,
    createdByName: creator?.fullName ?? null,
    kpis: {
      claimedQuantity: s.claimedQuantity,
      totalQuantity: s.totalQuantity,
      claimRate: s.claimRate,
      remainingQuantity: s.remainingQuantity,
      lowStock: s.totalQuantity > 0 && s.remainingQuantity > 0 && s.remainingQuantity <= Math.ceil(s.totalQuantity * LOW_STOCK_RATIO),
      redeemedCount: redeemed,
      usageRate: s.claimedQuantity ? Math.round((redeemed / s.claimedQuantity) * 1000) / 10 : null,
      // Chi phí trợ giá ước tính (chưa có hóa đơn): số đã dùng × giá trị voucher
      estimatedCost: redeemed * unitValue(voucher),
      revenue: null,
      roi: null,
      lockedCount: counts.LOCKED ?? 0,
      cancelledCount: counts.CANCELLED ?? 0,
    },
    chart,
  };
}

const ctxAudit = (actor, action, c, before, after, requestId, reason) => ({ actorId: actor.id, action, entityType: 'Campaign', entityId: c._id, before, after, requestId, ...(reason ? { reason } : {}) });

/** TC-M28-04: tạm dừng / tiếp tục phát hành. */
export async function setPaused(id, paused, { actor, requestId }, now = new Date()) {
  const c = await findOr404(id);
  const dto = await getCampaign(c._id, now);
  if (dto.status === 'ENDED') throw new AppError('INVALID_STATE', 'Chiến dịch đã kết thúc', [{ field: 'status', reason: 'ENDED' }]);
  if (Boolean(c.paused) === paused) {
    throw new AppError('INVALID_STATE', paused ? 'Chiến dịch đang tạm dừng' : 'Chiến dịch đang phát hành', [{ field: 'status', reason: paused ? 'ALREADY_PAUSED' : 'NOT_PAUSED' }]);
  }
  await Campaign.updateOne({ _id: c._id }, { $set: { paused, pausedAt: paused ? now : null } });
  await AuditLog.create(ctxAudit(actor, paused ? 'CAMPAIGN_PAUSE' : 'CAMPAIGN_RESUME', c, { paused: !paused }, { paused }, requestId));
  return getOverview(c._id, now);
}

/** TC-M28-03: đóng ngay → kết thúc tại thời điểm này, thu hồi số voucher chưa phát. */
export async function closeCampaign(id, { actor, requestId }, now = new Date()) {
  const c = await findOr404(id);
  const dto = await getCampaign(c._id, now);
  if (dto.status === 'ENDED') throw new AppError('INVALID_STATE', 'Chiến dịch đã kết thúc', [{ field: 'status', reason: 'ENDED' }]);
  let revoked = 0;
  await mongoose.connection.transaction(async (session) => {
    const allocs = await CampaignVoucher.find({ campaignId: c._id }).session(session);
    for (const a of allocs) {
      revoked += a.remainingQuantity;
      await CampaignVoucher.updateOne({ _id: a._id }, { $set: { totalQuantity: a.claimedQuantity, remainingQuantity: 0 } }, { session });
    }
    await Campaign.updateOne(
      { _id: c._id },
      { $set: { claimEndAt: now, noEndDate: false, paused: false, closedAt: now, closedBy: actor.id, totalQuantity: dto.stats.claimedQuantity, ...(c.claimStartAt > now ? { claimStartAt: now } : {}) } },
      { session },
    );
    await AuditLog.create([ctxAudit(actor, 'CAMPAIGN_CLOSE', c, { claimEndAt: c.claimEndAt, remaining: revoked }, { claimEndAt: now, revoked }, requestId)], { session });
  });
  return { campaign: await getOverview(c._id, now), revokedQuantity: revoked, message: `Chiến dịch ${c.code ?? c.name} đã được đóng thành công.` };
}

/**
 * UI-M28-2 "Sửa quy chế" khi chiến dịch đang chạy: mô tả, hạn mức mỗi hội viên, tổng số lượng.
 * Tổng số lượng không được nhỏ hơn số đã phát (TC-M28-14).
 */
export async function updateRules(id, input, { actor, requestId }, now = new Date()) {
  const c = await findOr404(id);
  const dto = await getCampaign(c._id, now);
  if (dto.status === 'ENDED') throw new AppError('INVALID_STATE', 'Chiến dịch đã kết thúc, không sửa quy chế được', [{ field: 'status', reason: 'ENDED' }]);
  const claimed = dto.stats.claimedQuantity;
  if (input.totalQuantity !== undefined && input.totalQuantity < claimed) {
    throw new AppError('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'body.totalQuantity', reason: 'BELOW_CLAIMED', message: `Tổng số lượng không được nhỏ hơn số đã phát (${fmt(claimed)})` }]);
  }
  const before = { description: c.description, maxClaimsPerCustomer: c.maxClaimsPerCustomer, totalQuantity: dto.stats.totalQuantity };
  await mongoose.connection.transaction(async (session) => {
    const set = {};
    if (input.description !== undefined) set.description = input.description;
    if (input.maxClaimsPerCustomer !== undefined) set.maxClaimsPerCustomer = input.maxClaimsPerCustomer;
    if (input.totalQuantity !== undefined) {
      set.totalQuantity = input.totalQuantity;
      // Tồn kho: tổng mới, còn lại = tổng − đã phát (cập nhật có điều kiện theo số đã phát lúc đọc)
      const r = await CampaignVoucher.updateOne(
        { campaignId: c._id, claimedQuantity: claimed },
        { $set: { totalQuantity: input.totalQuantity, remainingQuantity: input.totalQuantity - claimed } },
        { session },
      );
      if (!r.matchedCount) throw new AppError('INVALID_STATE', 'Số voucher đã phát vừa thay đổi, vui lòng thử lại', [{ field: 'totalQuantity', reason: 'CONCURRENT_CLAIM' }]);
    }
    await Campaign.updateOne({ _id: c._id }, { $set: set }, { session });
    await AuditLog.create([ctxAudit(actor, 'CAMPAIGN_RULES_UPDATE', c, before, { ...before, ...input }, requestId)], { session });
  });
  return getOverview(c._id, now);
}

function toRecipientDTO(cv, viewer, now, users) {
  const cust = cv.customerId && cv.customerId._id ? cv.customerId : null;
  const canViewPhone = viewer.permissions.has('customer.viewFullPhone');
  const lockedByName = cv.lockedBy ? (users.get(cv.lockedBy.toString()) ?? null) : null;
  return {
    id: cv._id.toString(),
    voucherCode: cv.voucherCode,
    status: effective(cv, now),
    issuedAt: cv.issuedAt.toISOString(),
    expiresAt: cv.expiresAt.toISOString(),
    claimMode: cv.claimMode,
    pointsUsed: cv.pointsUsed,
    usedAt: isoOrNull(cv.usedAt),
    // Chưa có module hóa đơn → null; frontend hiện "—"
    usedInvoice: null,
    customer: cust
      ? {
          id: cust._id.toString(),
          customerCode: cust.customerCode,
          fullName: cust.fullName,
          phone: cust.status === 'ANONYMIZED' ? null : canViewPhone ? cust.phone : maskPhone(cust.phone),
          customerTier: cust.customerTier,
        }
      : null,
    lock: cv.lockedAt
      ? {
          at: cv.lockedAt.toISOString(),
          byName: lockedByName,
          reasonType: cv.lockReasonType,
          reasonLabel: LOCK_REASON_LABELS[cv.lockReasonType] ?? '',
          note: cv.lockNote ?? '',
          refundedPoints: cv.refundedPoints ?? 0,
        }
      : null,
    lockHistory: (cv.lockHistory ?? []).map((h) => ({
      action: h.action,
      at: h.at.toISOString(),
      byName: h.by ? (users.get(h.by.toString()) ?? null) : null,
      reasonLabel: h.reasonType ? LOCK_REASON_LABELS[h.reasonType] : '',
      note: h.note ?? '',
      refundedPoints: h.refundedPoints ?? 0,
    })),
    canLock: cv.status === 'AVAILABLE' && cv.expiresAt > now,
    canUnlock: cv.status === 'LOCKED',
  };
}

async function userNames(cvs) {
  const ids = new Set();
  for (const cv of cvs) {
    if (cv.lockedBy) ids.add(cv.lockedBy.toString());
    for (const h of cv.lockHistory ?? []) if (h.by) ids.add(h.by.toString());
  }
  const users = await User.find({ _id: { $in: [...ids] } }, { fullName: 1 });
  return new Map(users.map((u) => [u._id.toString(), u.fullName]));
}

async function recipientFilter(c, { q, status }, now) {
  const filter = { campaignId: c._id };
  const and = [];
  if (status) and.push(statusFilter(status, now));
  if (q) {
    const customers = await Customer.find(customerSearchFilter(q), { _id: 1 }).limit(500);
    and.push({ $or: [{ customerId: { $in: customers.map((x) => x._id) } }, { voucherCode: new RegExp(escapeRegex(q.replace(/^#/, '')), 'i') }] });
  }
  if (and.length) filter.$and = and;
  return filter;
}

/** TC-M28-05: người nhận voucher – tìm tên / SĐT / mã, lọc trạng thái, phân trang. */
export async function listRecipients(id, query, viewer, now = new Date()) {
  const c = await findOr404(id);
  const filter = await recipientFilter(c, query, now);
  const { page, limit } = query;
  const [items, total, ...counts] = await Promise.all([
    CustomerVoucher.find(filter)
      .sort({ issuedAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('customerId', 'customerCode fullName phone customerTier status'),
    CustomerVoucher.countDocuments(filter),
    CustomerVoucher.countDocuments({ campaignId: c._id }),
    ...RECIPIENT_STATUS.map((st) => CustomerVoucher.countDocuments({ campaignId: c._id, ...statusFilter(st, now) })),
  ]);
  const users = await userNames(items);
  return {
    items: items.map((cv) => toRecipientDTO(cv, viewer, now, users)),
    meta: { page, limit, total, counts: { all: counts[0], ...Object.fromEntries(RECIPIENT_STATUS.map((st, i) => [st, counts[i + 1]])) } },
  };
}

async function findVoucherOr404(c, voucherId) {
  const cv = await CustomerVoucher.findOne({ _id: voucherId, campaignId: c._id });
  if (!cv) throw new AppError('NOT_FOUND', 'Không tìm thấy voucher trong chiến dịch');
  return cv;
}

/**
 * UC-49 khóa / hủy voucher (TC-M28-06..09). refundPoints = true (và voucher đổi bằng điểm) → hoàn điểm + CANCELLED;
 * ngược lại → LOCKED (mở khóa lại được). Voucher đã dùng / hết hạn / đã khóa → 409.
 */
export async function lockVoucher(id, voucherId, { reasonType, note, refundPoints }, { actor, requestId }, now = new Date()) {
  const c = await findOr404(id);
  const cv0 = await findVoucherOr404(c, voucherId);
  if (cv0.status === 'REDEEMED') throw new AppError('INVALID_STATE', 'Voucher đã được sử dụng, không thể khóa', [{ field: 'voucher', reason: 'ALREADY_USED' }]);
  // Đang giữ cho hóa đơn chưa thanh toán: khóa/hủy lúc này thì hóa đơn vẫn giảm giá còn khách lại được hoàn điểm
  // → phải gỡ voucher khỏi hóa đơn (hoặc hủy hóa đơn) trước
  if (cv0.status === 'RESERVED') {
    const inv = await Invoice.findById(cv0.reservedInvoiceId, { invoiceCode: 1 }).lean();
    throw new AppError('INVALID_STATE', `Voucher đang được giữ cho hóa đơn ${inv?.invoiceCode ?? ''} chưa thanh toán. Gỡ voucher khỏi hóa đơn trước khi khóa`, [
      { field: 'voucher', reason: 'VOUCHER_RESERVED', invoiceCode: inv?.invoiceCode ?? null },
    ]);
  }
  if (cv0.status !== 'AVAILABLE' || cv0.expiresAt <= now) {
    throw new AppError('INVALID_STATE', 'Voucher không còn ở trạng thái khóa được', [{ field: 'voucher', reason: 'NOT_LOCKABLE', status: effective(cv0, now) }]);
  }
  const refund = refundPoints && cv0.pointsUsed > 0 ? cv0.pointsUsed : 0;
  const newStatus = refundPoints ? 'CANCELLED' : 'LOCKED';
  let customer;
  let txCode = null;
  await mongoose.connection.transaction(async (session) => {
    const cv = await CustomerVoucher.findOneAndUpdate(
      // Chỉ AVAILABLE: quầy vừa áp voucher vào hóa đơn giữa lúc kiểm tra và lúc ghi → CONCURRENT_UPDATE
      { _id: cv0._id, status: 'AVAILABLE' },
      {
        $set: { status: newStatus, lockedAt: now, lockedBy: actor.id, lockReasonType: reasonType, lockNote: note, refundedPoints: refund },
        $push: { lockHistory: { action: 'LOCK', at: now, by: actor.id, reasonType, note, refundedPoints: refund } },
      },
      { returnDocument: 'after', session },
    );
    if (!cv) throw new AppError('INVALID_STATE', 'Voucher vừa thay đổi trạng thái, vui lòng tải lại', [{ field: 'voucher', reason: 'CONCURRENT_UPDATE' }]);
    customer = await Customer.findById(cv.customerId).session(session);
    if (refund > 0) {
      customer = await Customer.findOneAndUpdate({ _id: cv.customerId }, { $inc: { pointBalance: refund, totalPointsSpent: -refund } }, { returnDocument: 'after', session });
      txCode = await nextPointTransactionCode(session);
      await PointTransaction.create(
        [
          {
            transactionCode: txCode,
            customerId: customer._id,
            type: 'REDEEM_REFUND',
            points: refund,
            balanceBefore: customer.pointBalance - refund,
            balanceAfter: customer.pointBalance,
            customerVoucherId: cv._id,
            description: `Hoàn điểm do hủy voucher ${cv.voucherCode} (${LOCK_REASON_LABELS[reasonType]})`,
            performedBy: actor.id,
          },
        ],
        { session },
      );
    }
    await AuditLog.create(
      [{ actorId: actor.id, action: refundPoints ? 'CUSTOMER_VOUCHER_CANCEL' : 'CUSTOMER_VOUCHER_LOCK', entityType: 'CustomerVoucher', entityId: cv._id, before: { status: cv0.status }, after: { status: newStatus, refundedPoints: refund, reasonType }, reason: note || LOCK_REASON_LABELS[reasonType], requestId }],
      { session },
    );
  });
  if (customer?.userId) {
    await notifySafe(customer.userId, {
      type: refund > 0 ? 'POINT_EARN' : 'VOUCHER',
      title: refundPoints ? 'Voucher đã bị hủy' : 'Voucher tạm khóa',
      message: `Voucher ${cv0.voucherCode} ${refundPoints ? 'đã bị hủy' : 'đang tạm khóa'}: ${LOCK_REASON_LABELS[reasonType]}.${refund > 0 ? ` Bạn được hoàn ${fmt(refund)} điểm.` : ''}`,
      referenceType: 'CUSTOMER_VOUCHER',
      referenceId: cv0._id,
      referenceCode: cv0.voucherCode,
    });
  }
  return {
    voucherCode: cv0.voucherCode,
    status: newStatus,
    refundedPoints: refund,
    pointBalance: customer?.pointBalance ?? null,
    transactionCode: txCode,
    message: refund > 0 ? `Đã khóa thành công voucher ${cv0.voucherCode} và hoàn ${fmt(refund)} điểm cho khách.` : `Đã khóa thành công voucher ${cv0.voucherCode}.`,
  };
}

/** TC-M28-10: mở khóa (chỉ LOCKED) → về Chưa sử dụng nếu còn hạn, không thì Hết hạn. */
export async function unlockVoucher(id, voucherId, { actor, requestId }, now = new Date()) {
  const c = await findOr404(id);
  const cv0 = await findVoucherOr404(c, voucherId);
  if (cv0.status !== 'LOCKED') {
    throw new AppError('INVALID_STATE', cv0.status === 'CANCELLED' ? 'Voucher đã hủy và hoàn điểm, không mở khóa lại được' : 'Voucher không ở trạng thái khóa', [{ field: 'voucher', reason: 'NOT_LOCKED', status: cv0.status }]);
  }
  const to = cv0.expiresAt > now ? 'AVAILABLE' : 'EXPIRED';
  const cv = await CustomerVoucher.findOneAndUpdate(
    { _id: cv0._id, status: 'LOCKED' },
    { $set: { status: to, lockedAt: null, lockedBy: null, lockReasonType: null, lockNote: '' }, $push: { lockHistory: { action: 'UNLOCK', at: now, by: actor.id } } },
    { returnDocument: 'after' },
  );
  if (!cv) throw new AppError('INVALID_STATE', 'Voucher vừa thay đổi trạng thái, vui lòng tải lại', [{ field: 'voucher', reason: 'CONCURRENT_UPDATE' }]);
  await AuditLog.create({ actorId: actor.id, action: 'CUSTOMER_VOUCHER_UNLOCK', entityType: 'CustomerVoucher', entityId: cv._id, before: { status: 'LOCKED' }, after: { status: to }, requestId });
  return { voucherCode: cv.voucherCode, status: to, message: to === 'AVAILABLE' ? `Đã mở khóa voucher ${cv.voucherCode} cho khách.` : `Đã mở khóa voucher ${cv.voucherCode} nhưng voucher đã hết hạn.` };
}

const STATUS_LABEL = { AVAILABLE: 'Chưa sử dụng', RESERVED: 'Đang giữ cho hóa đơn', REDEEMED: 'Đã sử dụng tại POS', LOCKED: 'Đã khóa', CANCELLED: 'Đã hủy', EXPIRED: 'Hết hạn' };
const csv = (head, rows) => {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `﻿${[head.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n')}\n`;
};
const vnStr = (d) => (d ? vnDate(d).toISOString().slice(0, 16).replace('T', ' ') : '');

/** TC-M28-12: "Xuất Excel" danh sách người nhận (CSV, theo bộ lọc). */
export async function exportRecipients(id, query, viewer, now = new Date()) {
  const c = await findOr404(id);
  const filter = await recipientFilter(c, query, now);
  const items = await CustomerVoucher.find(filter).sort({ issuedAt: -1, _id: -1 }).populate('customerId', 'customerCode fullName phone customerTier status');
  const users = await userNames(items);
  const rows = items.map((cv) => {
    const d = toRecipientDTO(cv, viewer, now, users);
    return [d.customer?.customerCode, d.customer?.fullName, d.customer?.phone, d.voucherCode, vnStr(cv.issuedAt), d.claimMode === 'POINTS' ? `Đổi ${d.pointsUsed} điểm` : 'Miễn phí', vnStr(cv.expiresAt), STATUS_LABEL[d.status] ?? d.status, vnStr(cv.usedAt), d.lock?.reasonLabel ?? '', d.lock?.byName ?? '', d.lock?.refundedPoints ?? ''];
  });
  return {
    filename: `nguoi-nhan-${c.code ?? c._id}.csv`,
    body: csv(['Mã KH', 'Họ tên', 'SĐT', 'Mã voucher', 'Thời gian nhận', 'Nguồn', 'Hạn sử dụng', 'Trạng thái', 'Thời gian dùng', 'Lý do khóa', 'Người khóa', 'Điểm hoàn'], rows),
  };
}

/** TC-M28-12: "Xuất dữ liệu log" lượt nhận (thời gian theo giờ VN). */
export async function exportClaimLog(id, viewer) {
  const c = await findOr404(id);
  const claims = await CampaignClaim.find({ campaignId: c._id }).sort({ claimedAt: 1, _id: 1 }).populate('customerId', 'customerCode fullName phone status').populate('customerVoucherId', 'voucherCode pointsUsed');
  const canViewPhone = viewer.permissions.has('customer.viewFullPhone');
  const rows = claims.map((cl) => {
    const cu = cl.customerId;
    return [vnStr(cl.claimedAt), cu?.customerCode, cu?.fullName, cu && cu.status !== 'ANONYMIZED' ? (canViewPhone ? cu.phone : maskPhone(cu.phone)) : '', cl.claimSeq, cl.customerVoucherId?.voucherCode ?? '', cl.customerVoucherId?.pointsUsed ?? 0];
  });
  return { filename: `log-luot-nhan-${c.code ?? c._id}.csv`, body: csv(['Thời gian nhận', 'Mã KH', 'Họ tên', 'SĐT', 'Lượt thứ', 'Mã voucher', 'Điểm trừ'], rows) };
}
