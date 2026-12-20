import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { PointAdjustmentRequest } from '../models/PointAdjustmentRequest.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { nextPointTransactionCode } from './campaign.service.js';
import { assertLive, findCustomerOr404, toPointTransactionAdminDTO } from './customer-detail.service.js';
import { storeFilter } from '../utils/tenant.js';
import { syncTier } from './tier.service.js';
import { notifySafe } from './notification.service.js';

// UC-30: điều chỉnh cộng / trừ điểm có lý do (màn M20, modal "Điều chỉnh điểm").
// - Có point.approve (Boss): áp dụng ngay trong transaction → PointTransaction ADJUSTMENT + cập nhật số dư + audit.
// - Chỉ có point.adjust (Staff được cấp quyền): lưu yêu cầu PENDING_APPROVAL, số dư CHƯA đổi; Boss duyệt ở M23 (làm sau).
// Không bao giờ sửa giao dịch cũ; trừ không vượt số dư.

export const REASON_LABELS = {
  INCIDENT: 'Bù sự cố',
  PROMOTION: 'Khuyến mãi',
  CORRECTION: 'Sửa sai',
  RECONCILIATION: 'Đối soát',
  OTHER: 'Khác',
};

const LIVE = ['ACTIVE', 'LOCKED'];
const fmt = (n) => new Intl.NumberFormat('vi-VN').format(n);

function insufficient(points, balance) {
  return new AppError('INSUFFICIENT_POINTS', 'Số điểm trừ vượt quá số dư hiện tại', [
    { field: 'body.points', message: 'Vượt quá số dư', pointsRequested: points, pointBalance: balance },
  ]);
}

export function toAdjustmentRequestDTO(r) {
  return {
    id: r._id.toString(),
    customerId: r.customerId.toString(),
    points: r.points,
    reasonType: r.reasonType,
    reason: r.reason,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  };
}

/**
 * @param {string} customerId
 * @param {{ direction: 'PLUS'|'MINUS', points: number, reasonType: string, reason: string }} input
 * @param {{ actor: object, requestId: string }} ctx
 * @returns {{ applied: true, transaction, pointBalance } | { applied: false, request, pointBalance }}
 */
export async function adjustPoints(customerId, input, { actor, requestId }) {
  const customer = await findCustomerOr404(customerId);
  assertLive(customer);
  const signed = input.direction === 'MINUS' ? -input.points : input.points;
  if (signed < 0 && input.points > customer.pointBalance) throw insufficient(input.points, customer.pointBalance);
  const description = `[${REASON_LABELS[input.reasonType]}] ${input.reason}`;

  // ---- Không có quyền duyệt: tạo yêu cầu chờ Boss duyệt ----
  if (!actor.permissions.has('point.approve')) {
    let request;
    await mongoose.connection.transaction(async (session) => {
      [request] = await PointAdjustmentRequest.create(
        [{ customerId: customer._id, points: signed, reasonType: input.reasonType, reason: input.reason, requestedBy: actor.id }],
        { session },
      );
      await AuditLog.create(
        [
          {
            actorId: actor.id,
            action: 'POINT_ADJUST_REQUEST',
            entityType: 'PointAdjustmentRequest',
            entityId: request._id,
            after: { customerCode: customer.customerCode, points: signed, reasonType: input.reasonType },
            reason: input.reason,
            requestId,
          },
        ],
        { session },
      );
    });
    // Báo các Boss đang hoạt động (lỗi thông báo không ảnh hưởng yêu cầu)
    const bosses = await User.find({ role: 'BOSS', status: 'ACTIVE', ...storeFilter() }, { _id: 1 });
    for (const b of bosses) {
      await notifySafe(b._id, {
        type: 'APPROVAL',
        title: '[Cần duyệt] Yêu cầu điều chỉnh điểm',
        message: `Yêu cầu ${signed > 0 ? 'cộng' : 'trừ'} ${fmt(Math.abs(signed))} điểm cho khách ${customer.customerCode} (${REASON_LABELS[input.reasonType]}): ${input.reason}`,
        referenceType: 'POINT_ADJUSTMENT_REQUEST',
        referenceId: request._id,
        referenceCode: customer.customerCode,
      });
    }
    return { applied: false, request: toAdjustmentRequestDTO(request), pointBalance: customer.pointBalance };
  }

  // ---- Boss: áp dụng ngay ----
  let tx;
  let updated;
  await mongoose.connection.transaction(async (session) => {
    // Cập nhật có điều kiện: trừ thì số dư phải đủ tại thời điểm ghi (chống race với đổi quà / điều chỉnh khác)
    updated = await Customer.findOneAndUpdate(
      { _id: customer._id, status: { $in: LIVE }, ...(signed < 0 ? { pointBalance: { $gte: -signed } } : {}) },
      { $inc: { pointBalance: signed, ...(signed > 0 ? { totalPointsEarned: signed, tierPoints: signed } : {}) } },
      { returnDocument: 'after', session },
    );
    if (!updated) {
      const fresh = await Customer.findById(customer._id).session(session);
      assertLive(fresh);
      throw insufficient(input.points, fresh.pointBalance);
    }
    // Điều chỉnh cộng điểm tính vào điểm tích luỹ -> có thể lên hạng
    if (signed > 0) await syncTier(updated, { session, reason: 'ADJUSTMENT' });
    [tx] = await PointTransaction.create(
      [
        {
          transactionCode: await nextPointTransactionCode(session),
          customerId: customer._id,
          type: 'ADJUSTMENT',
          points: signed,
          balanceBefore: updated.pointBalance - signed,
          balanceAfter: updated.pointBalance,
          description,
          performedBy: actor.id,
          approvedBy: actor.id,
        },
      ],
      { session },
    );
    await AuditLog.create(
      [
        {
          actorId: actor.id,
          action: 'POINT_ADJUST',
          entityType: 'Customer',
          entityId: customer._id,
          before: { pointBalance: updated.pointBalance - signed },
          after: { pointBalance: updated.pointBalance, transactionCode: tx.transactionCode },
          reason: description,
          requestId,
        },
      ],
      { session },
    );
  });

  // UC-30 bước 5: thông báo cho khách (sau commit)
  await notifySafe(updated.userId, {
    type: signed > 0 ? 'POINT_EARN' : 'POINT_SPEND',
    title: signed > 0 ? 'Điều chỉnh cộng điểm' : 'Điều chỉnh trừ điểm',
    message: `Bạn được ${signed > 0 ? 'cộng' : 'trừ'} ${fmt(Math.abs(signed))} điểm: ${description}. Số dư hiện tại ${fmt(updated.pointBalance)} điểm.`,
    referenceType: 'POINT_TRANSACTION',
    referenceId: tx._id,
    referenceCode: tx.transactionCode,
  });
  await tx.populate('performedBy', 'fullName');
  return { applied: true, transaction: toPointTransactionAdminDTO(tx), pointBalance: updated.pointBalance };
}
