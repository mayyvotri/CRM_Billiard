import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { CampaignClaim } from '../models/CampaignClaim.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { RewardRedemption } from '../models/RewardRedemption.js';
import { AppError } from '../utils/AppError.js';
import { nextPointTransactionCode } from './campaign.service.js';
import { syncTier } from './tier.service.js';
import { toCustomerDTO } from './customer.service.js';

// UC-61: gộp hồ sơ phụ vào hồ sơ chính (Boss, customer.merge). Không xoá gì:
// - Chuyển customerVouchers, rewardRedemptions, campaignClaims của hồ sơ phụ sang hồ sơ chính
//   (lượt nhận được đánh số tiếp để không trùng → khách không nhận vượt giới hạn chương trình).
// - Sổ điểm cũ giữ nguyên ở hồ sơ phụ; nếu còn số dư: MERGE_OUT (hồ sơ phụ) + MERGE_IN (hồ sơ chính).
// - Cộng các trường tổng (điểm đã tích/tiêu, chi tiêu, lượt ghé) vào hồ sơ chính.
// - Hồ sơ phụ → MERGED, mergedInto = hồ sơ chính. Ghi audit before/after.
// Chưa hỗ trợ: hai hồ sơ đều có tài khoản đăng nhập (cần chuyển authProviders + khoá user phụ) → 409.

const LIVE = ['ACTIVE', 'LOCKED'];

const conflict = (message, reason) => new AppError('INVALID_STATE', message, [{ field: 'secondaryId', message, reason }]);

async function check(primary, secondary, now, session = null) {
  if (!primary || !secondary) throw new AppError('NOT_FOUND', 'Không tìm thấy khách hàng');
  if (!LIVE.includes(primary.status)) throw conflict('Hồ sơ chính không còn hoạt động', 'PRIMARY_NOT_ACTIVE');
  if (!LIVE.includes(secondary.status)) throw conflict('Hồ sơ phụ đã gộp hoặc đã ẩn danh', 'SECONDARY_NOT_ACTIVE');
  if (primary.userId && secondary.userId) throw conflict('Cả hai hồ sơ đều có tài khoản đăng nhập, chưa hỗ trợ gộp', 'BOTH_HAVE_ACCOUNTS');
  // Tuần tự: MongoDB không cho chạy song song nhiều lệnh trong cùng một transaction
  const pendingRedemption = await RewardRedemption.exists({ customerId: secondary._id, status: 'PENDING', pickupDeadline: { $gt: now } }).session(session);
  const reservedVoucher = await CustomerVoucher.exists({ customerId: secondary._id, status: 'RESERVED' }).session(session);
  if (pendingRedemption || reservedVoucher) {
    throw conflict('Hồ sơ phụ còn quà chờ nhận hoặc voucher đang giữ cho hóa đơn, cần xử lý xong trước khi gộp', 'PENDING_ACTIVITY');
  }
}

/**
 * @param {{ primaryId: string, secondaryId: string, reason: string, confirmCode: string }} input
 * @param {{ actor: object, requestId: string }} ctx
 */
export async function mergeCustomers({ primaryId, secondaryId, reason, confirmCode }, { actor, requestId }, now = new Date()) {
  const [p0, s0] = await Promise.all([Customer.findById(primaryId), Customer.findById(secondaryId)]);
  await check(p0, s0, now);
  // TC-M20-13: phải gõ đúng mã hồ sơ chính
  if (confirmCode.trim().toUpperCase() !== p0.customerCode) {
    throw new AppError('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'body.confirmCode', message: `Nhập đúng mã hồ sơ chính ${p0.customerCode} để xác nhận` }]);
  }

  let primary;
  let secondary;
  let moved;
  await mongoose.connection.transaction(async (session) => {
    const p = await Customer.findById(primaryId).session(session);
    const s = await Customer.findById(secondaryId).session(session);
    await check(p, s, now, session);
    const before = {
      primary: { customerCode: p.customerCode, pointBalance: p.pointBalance },
      secondary: { customerCode: s.customerCode, pointBalance: s.pointBalance },
    };

    // 1. Chuyển voucher, lượt đổi quà
    const vouchers = await CustomerVoucher.updateMany({ customerId: s._id }, { $set: { customerId: p._id } }, { session });
    const redemptions = await RewardRedemption.updateMany({ customerId: s._id }, { $set: { customerId: p._id } }, { session });

    // 2. Chuyển lượt nhận chương trình, đánh số tiếp theo lượt của hồ sơ chính (unique campaignId + customerId + claimSeq)
    const claims = await CampaignClaim.find({ customerId: s._id }).sort({ claimSeq: 1 }).session(session);
    const nextSeq = new Map();
    for (const cl of claims) {
      const key = cl.campaignId.toString();
      if (!nextSeq.has(key)) {
        const last = await CampaignClaim.findOne({ campaignId: cl.campaignId, customerId: p._id }).sort({ claimSeq: -1 }).session(session);
        nextSeq.set(key, (last?.claimSeq ?? 0) + 1);
      }
      const seq = nextSeq.get(key);
      nextSeq.set(key, seq + 1);
      await CampaignClaim.updateOne({ _id: cl._id }, { $set: { customerId: p._id, claimSeq: seq } }, { session });
    }

    // 3. Chuyển số dư điểm qua sổ cái
    const movedPoints = s.pointBalance;
    if (movedPoints > 0) {
      await PointTransaction.create(
        [
          {
            transactionCode: await nextPointTransactionCode(session),
            customerId: s._id,
            type: 'MERGE_OUT',
            points: -movedPoints,
            balanceBefore: movedPoints,
            balanceAfter: 0,
            description: `Chuyển điểm khi gộp vào hồ sơ ${p.customerCode}`,
            performedBy: actor.id,
          },
          {
            transactionCode: await nextPointTransactionCode(session),
            customerId: p._id,
            type: 'MERGE_IN',
            points: movedPoints,
            balanceBefore: p.pointBalance,
            balanceAfter: p.pointBalance + movedPoints,
            description: `Nhận điểm từ hồ sơ gộp ${s.customerCode}`,
            performedBy: actor.id,
          },
        ],
        { session, ordered: true },
      );
    }

    // 4. Cộng các trường tổng vào hồ sơ chính; tài khoản đăng nhập của hồ sơ phụ (nếu có) chuyển sang hồ sơ chính
    p.pointBalance += movedPoints;
    p.totalPointsEarned += s.totalPointsEarned;
    // Hạng thành viên: cộng điểm xét hạng, lấy lần hoạt động gần nhất của 2 hồ sơ
    p.tierPoints = (p.tierPoints ?? 0) + (s.tierPoints ?? 0);
    if (s.lastActivityAt && (!p.lastActivityAt || s.lastActivityAt > p.lastActivityAt)) p.lastActivityAt = s.lastActivityAt;
    p.totalPointsSpent += s.totalPointsSpent;
    p.totalSpent += s.totalSpent;
    p.totalVisits += s.totalVisits;
    const movedUserId = !p.userId && s.userId ? s.userId : null;

    // Đóng hồ sơ phụ TRƯỚC rồi mới gắn tài khoản cho hồ sơ chính: unique index {userId, storeId}
    // (mỗi tài khoản 1 thẻ hội viên / quán) không cho 2 hồ sơ đang hoạt động cùng giữ 1 tài khoản
    s.status = 'MERGED';
    s.mergedInto = p._id;
    s.pointBalance = 0;
    s.userId = null;
    await s.save({ session });

    if (movedUserId) p.userId = movedUserId;
    await p.save({ session });
    await syncTier(p, { session, reason: 'MERGE' });

    moved = { points: movedPoints, vouchers: vouchers.modifiedCount, redemptions: redemptions.modifiedCount, claims: claims.length };
    await AuditLog.create(
      [
        {
          actorId: actor.id,
          action: 'CUSTOMER_MERGE',
          entityType: 'Customer',
          entityId: p._id,
          before,
          after: { primary: { customerCode: p.customerCode, pointBalance: p.pointBalance }, secondary: { customerCode: s.customerCode, status: 'MERGED' }, moved },
          reason,
          requestId,
        },
      ],
      { session },
    );
    primary = p;
    secondary = s;
  });

  return {
    primary: toCustomerDTO(primary, actor),
    secondary: { ...toCustomerDTO(secondary, actor), mergedIntoCode: primary.customerCode },
    moved,
  };
}
