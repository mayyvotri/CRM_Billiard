import { Customer } from '../models/Customer.js';
import { PointConfig } from '../models/PointConfig.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { nextPointTransactionCode } from './campaign.service.js';
import { calculatePoints, syncPointConfigStatuses } from './point-config.service.js';
import { syncTier } from './tier.service.js';
import { eligibleForConfig } from './invoice-calc.service.js';

// Loyalty Service dùng chung cho hóa đơn tạo tay và hóa đơn tích hợp (mục 4.3, CLAUDE.md):
// - UC-28: cộng điểm EARN đúng 1 lần / hóa đơn (unique index invoiceId + EARN) theo cấu hình hiệu lực tại paidAt.
// - UC-31: hoàn tiền → tính lại điểm đáng được nhận theo cấu hình gốc (snapshot) → REVERSAL phần chênh lệch.
// Gọi BÊN TRONG transaction của nghiệp vụ (truyền session).

export const configSnapshot = (c) =>
  c
    ? {
        id: c._id.toString(),
        code: c.code ?? null,
        name: c.name,
        conversionAmount: c.conversionAmount,
        pointsPerUnit: c.pointsPerUnit,
        minimumEligibleAmount: c.minimumEligibleAmount,
        eligibleCategories: c.eligibleCategories ?? [],
      }
    : null;

/** Cấu hình tích điểm hiệu lực tại thời điểm `at` (đã bắt đầu, chưa kết thúc, không phải lịch chờ). */
export async function findConfigAt(at, session = null) {
  await syncPointConfigStatuses(new Date());
  return PointConfig.findOne({
    status: { $ne: 'SCHEDULED' },
    startAt: { $lte: at },
    $or: [{ endAt: null }, { endAt: { $gt: at } }],
  })
    .sort({ startAt: -1 })
    .session(session);
}

/** Điểm dự kiến (POS hiển thị "Tích lũy dự kiến"): cấu hình đang hiệu lực, không ghi gì. */
export async function previewPoints(lines, at = new Date()) {
  const config = await findConfigAt(at);
  if (!config) return { points: 0, eligibleAmount: 0, config: null };
  const eligibleAmount = eligibleForConfig(lines, config);
  return { points: calculatePoints(config, eligibleAmount), eligibleAmount, config: configSnapshot(config) };
}

/**
 * UC-28: cộng điểm cho hóa đơn đã PAID có khách. Không có khách / khách khoá tích điểm / không có cấu hình / 0 điểm → không ghi.
 * Trả { points, transaction, pointBalance, snapshot, eligibleAmount, skipped? }.
 */
export async function earnForInvoice(invoice, { session, actor, refundedByLine = [] }) {
  if (!invoice.customerId) return { points: 0, skipped: 'NO_CUSTOMER' };
  const customer = await Customer.findById(invoice.customerId).session(session);
  if (!customer || !['ACTIVE', 'LOCKED'].includes(customer.status)) return { points: 0, skipped: 'CUSTOMER_UNAVAILABLE' };
  if (customer.pointsLock?.locked) return { points: 0, skipped: 'POINTS_LOCKED' };
  const config = await findConfigAt(invoice.paidAt, session);
  if (!config) return { points: 0, skipped: 'NO_CONFIG' };
  const snapshot = configSnapshot(config);
  const eligibleAmount = eligibleForConfig(invoice.items, config, refundedByLine);
  const points = calculatePoints(config, eligibleAmount);
  if (points <= 0) return { points: 0, snapshot, eligibleAmount, skipped: 'ZERO_POINTS' };

  const updated = await Customer.findOneAndUpdate(
    { _id: customer._id },
    // Hạng thành viên: điểm xét hạng tăng cùng điểm tích luỹ; hoá đơn tích điểm = 1 lần hoạt động (mốc tụt hạng)
    { $inc: { pointBalance: points, totalPointsEarned: points, tierPoints: points }, $max: { lastActivityAt: invoice.paidAt ?? new Date() } },
    { returnDocument: 'after', session },
  );
  const tierChange = await syncTier(updated, { session });
  // unique index { invoiceId, type: EARN } chặn cộng lần 2 (kể cả khi 2 request chạy song song)
  const [transaction] = await PointTransaction.create(
    [
      {
        transactionCode: await nextPointTransactionCode(session),
        customerId: customer._id,
        type: 'EARN',
        points,
        balanceBefore: updated.pointBalance - points,
        balanceAfter: updated.pointBalance,
        invoiceId: invoice._id,
        pointConfigId: config._id,
        description: `Tích điểm hóa đơn ${invoice.invoiceCode}`,
        performedBy: actor?.id ?? null,
      },
    ],
    { session },
  );
  return { points, transaction, pointBalance: updated.pointBalance, snapshot, eligibleAmount, customer: updated, tierChange };
}

/**
 * UC-31: thu hồi điểm khi hoàn tiền. pointsToReverse = đã cộng − đáng được nhận (theo snapshot, trên phần còn lại) − đã thu hồi trước.
 * Cho phép số dư âm (quyết định người dùng, §15) → trả negativeBalance để báo Boss.
 */
export async function reverseForRefund(invoice, { session, actor, refundedByLine, alreadyReversed, refundCode }) {
  if (!invoice.customerId || !invoice.earnedPoints || !invoice.pointConfigSnapshot) return { points: 0 };
  const snap = invoice.pointConfigSnapshot;
  const deserved = calculatePoints(snap, eligibleForConfig(invoice.items, snap, refundedByLine));
  const toReverse = Math.max(0, Math.min(invoice.earnedPoints - alreadyReversed, invoice.earnedPoints - deserved - alreadyReversed));
  if (toReverse <= 0) return { points: 0 };
  const updated = await Customer.findOneAndUpdate(
    { _id: invoice.customerId },
    { $inc: { pointBalance: -toReverse, totalPointsEarned: -toReverse, tierPoints: -toReverse } },
    { returnDocument: 'after', session },
  );
  if (!updated) return { points: 0 };
  // Thu hồi điểm làm giảm điểm xét hạng -> có thể tụt hạng tương ứng
  const tierChange = await syncTier(updated, { session, reason: 'REVERSAL' });
  const [transaction] = await PointTransaction.create(
    [
      {
        transactionCode: await nextPointTransactionCode(session),
        customerId: invoice.customerId,
        type: 'REVERSAL',
        points: -toReverse,
        balanceBefore: updated.pointBalance + toReverse,
        balanceAfter: updated.pointBalance,
        invoiceId: invoice._id,
        description: `Thu hồi điểm do hoàn tiền ${refundCode} (hóa đơn ${invoice.invoiceCode})`,
        performedBy: actor?.id ?? null,
      },
    ],
    { session },
  );
  return { points: toReverse, transaction, pointBalance: updated.pointBalance, negativeBalance: updated.pointBalance < 0, customer: updated, tierChange };
}
