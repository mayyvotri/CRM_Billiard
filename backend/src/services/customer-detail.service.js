import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { PointAdjustmentRequest } from '../models/PointAdjustmentRequest.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { RewardRedemption } from '../models/RewardRedemption.js';
import { Voucher } from '../models/Voucher.js';
import { AppError } from '../utils/AppError.js';
import { maskPhone } from '../utils/phone.js';
import { newVoucherCode } from './campaign.service.js';
import { toCustomerDTO } from './customer.service.js';
import { notifySafe } from './notification.service.js';
import { toRedemptionDTO } from './reward.service.js';
import { toMyVoucherDTO } from './voucher.service.js';

// Màn M20 "Chi tiết khách hàng" (Boss / Staff): UC-14 xem, UC-13 sửa, UC-16 lịch sử, khoá tích điểm, UC-76 gán voucher.
// Điều chỉnh điểm (UC-30): point-adjustment.service.js. Gộp hồ sơ (UC-61): customer-merge.service.js.

const DAY_MS = 24 * 60 * 60 * 1000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const LIVE = ['ACTIVE', 'LOCKED'];
const RECENT_ACTIVITIES = 5;
const BALANCE_MONTHS = 6;
const isoOrNull = (d) => (d ? d.toISOString() : null);

/** Lấy hồ sơ theo id; không có → 404. */
export async function findCustomerOr404(id, session = null) {
  const c = await Customer.findById(id).session(session);
  if (!c) throw new AppError('NOT_FOUND', 'Không tìm thấy khách hàng');
  return c;
}

// Hồ sơ đã gộp / ẩn danh thì không sửa, không điều chỉnh, không gán voucher
export function assertLive(c) {
  if (!LIVE.includes(c.status)) {
    throw new AppError('INVALID_STATE', c.status === 'MERGED' ? 'Hồ sơ đã được gộp vào hồ sơ khác' : 'Hồ sơ đã ẩn danh', [
      { field: 'status', message: 'Hồ sơ không còn hoạt động', status: c.status },
    ]);
  }
}

export function toPointTransactionAdminDTO(t) {
  const staff = t.performedBy && t.performedBy._id ? t.performedBy : null;
  return {
    id: t._id.toString(),
    transactionCode: t.transactionCode,
    type: t.type,
    points: t.points,
    balanceBefore: t.balanceBefore,
    balanceAfter: t.balanceAfter,
    description: t.description,
    performedByName: staff ? staff.fullName : null,
    createdAt: t.createdAt.toISOString(),
  };
}

// Mốc 00:00 ngày 1 của tháng (giờ VN), lệch `offset` tháng so với tháng của `now`
function vnMonthStart(now, offset = 0) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth() + offset, 1) - VN_OFFSET_MS);
}

// Số dư cuối mỗi tháng (6 tháng gần nhất, tính cả tháng này) = balanceAfter của giao dịch cuối cùng trước hết tháng
async function balanceHistory(customerId, now) {
  const months = [];
  for (let i = BALANCE_MONTHS - 1; i >= 0; i -= 1) {
    const start = vnMonthStart(now, -i);
    const end = i === 0 ? now : vnMonthStart(now, -i + 1);
    const last = await PointTransaction.findOne({ customerId, createdAt: { $lt: end } }, { balanceAfter: 1 }).sort({ createdAt: -1, _id: -1 });
    const vn = new Date(start.getTime() + VN_OFFSET_MS);
    months.push({
      month: `${vn.getUTCFullYear()}-${String(vn.getUTCMonth() + 1).padStart(2, '0')}`,
      balance: last ? last.balanceAfter : 0,
    });
  }
  return months;
}

/**
 * UC-14: chi tiết khách cho Boss / Staff.
 * Hồ sơ MERGED vẫn trả 200 kèm mergedInto để giao diện chuyển sang hồ sơ chính (TC-M20-19).
 */
export async function getCustomerDetail(id, viewer, now = new Date()) {
  const c = await Customer.findById(id).populate('mergedInto', 'customerCode');
  if (!c) throw new AppError('NOT_FOUND', 'Không tìm thấy khách hàng');

  const [available, voucherCount, redemptionCount, pendingRedemptions, txCount, pendingAdjustments, recent, history] = await Promise.all([
    CustomerVoucher.countDocuments({ customerId: c._id, status: 'AVAILABLE', expiresAt: { $gt: now } }),
    CustomerVoucher.countDocuments({ customerId: c._id }),
    RewardRedemption.countDocuments({ customerId: c._id }),
    RewardRedemption.countDocuments({ customerId: c._id, status: 'PENDING', pickupDeadline: { $gt: now } }),
    PointTransaction.countDocuments({ customerId: c._id }),
    PointAdjustmentRequest.countDocuments({ customerId: c._id, status: 'PENDING_APPROVAL' }),
    PointTransaction.find({ customerId: c._id }).sort({ createdAt: -1, _id: -1 }).limit(RECENT_ACTIVITIES).populate('performedBy', 'fullName'),
    balanceHistory(c._id, now),
  ]);

  return {
    ...toCustomerDTO(c, viewer),
    totalPointsEarned: c.totalPointsEarned,
    totalPointsSpent: c.totalPointsSpent,
    updatedAt: c.updatedAt.toISOString(),
    mergedInto: c.mergedInto ? { id: c.mergedInto._id.toString(), customerCode: c.mergedInto.customerCode } : null,
    pointsLock: {
      locked: Boolean(c.pointsLock?.locked),
      reason: c.pointsLock?.reason ?? '',
      lockedAt: isoOrNull(c.pointsLock?.lockedAt),
    },
    stats: {
      availableVoucherCount: available,
      voucherCount,
      redemptionCount,
      pendingRedemptionCount: pendingRedemptions,
      pointTransactionCount: txCount,
      pendingAdjustmentCount: pendingAdjustments,
      invoiceCount: 0, // chưa có module hoá đơn (UC-15)
      lastVisitAt: null, // cần hoá đơn
    },
    balanceHistory: history,
    recentActivities: recent.map(toPointTransactionAdminDTO),
  };
}

// ---------------- UC-13: sửa hồ sơ ----------------

const EDITABLE = ['fullName', 'birthday', 'note', 'favoriteGame', 'phone'];
const birthdayKey = (d) => (d ? d.toISOString().slice(0, 10) : null);

/**
 * Sửa thông tin hành chính. Không bao giờ sửa điểm / tổng chi tiêu / trạng thái ở đây (TC-M20-04).
 * SĐT: chỉ người có customer.viewFullPhone (Boss) được sửa; trùng hồ sơ đang hoạt động khác → 409 DUPLICATE.
 * @returns {{ customer: object, changed: string[] }}
 */
export async function updateCustomer(id, input, { actor, requestId }) {
  if (input.phone !== undefined && !actor.permissions.has('customer.viewFullPhone')) {
    throw new AppError('FORBIDDEN', 'Chỉ Boss được sửa số điện thoại', [{ field: 'body.phone', message: 'Không có quyền sửa số điện thoại' }]);
  }
  const c = await findCustomerOr404(id);
  assertLive(c);

  const current = {
    fullName: c.fullName,
    birthday: birthdayKey(c.birthday),
    note: c.note,
    favoriteGame: c.favoriteGame ?? null,
    phone: c.phone,
  };
  const changed = EDITABLE.filter((k) => input[k] !== undefined && input[k] !== current[k]);
  if (!changed.length) return { customer: c, changed };

  if (changed.includes('phone')) {
    const dup = await Customer.exists({ _id: { $ne: c._id }, phone: input.phone, status: { $in: LIVE } });
    if (dup) throw new AppError('DUPLICATE', 'Số điện thoại đã thuộc hồ sơ khác', [{ field: 'body.phone', message: 'Số điện thoại đã tồn tại' }]);
  }

  // Audit: SĐT luôn che; chỉ ghi các trường đổi
  const auditValue = (k, v) => (k === 'phone' ? maskPhone(v) : v);
  const before = Object.fromEntries(changed.map((k) => [k, auditValue(k, current[k])]));
  const after = Object.fromEntries(changed.map((k) => [k, auditValue(k, input[k])]));

  try {
    await mongoose.connection.transaction(async (session) => {
      for (const k of changed) c[k] = k === 'birthday' ? (input[k] ? new Date(input[k]) : null) : input[k];
      await c.save({ session });
      await AuditLog.create(
        [{ actorId: actor.id, action: 'CUSTOMER_UPDATE', entityType: 'Customer', entityId: c._id, before, after, requestId }],
        { session },
      );
    });
  } catch (err) {
    // Hai người sửa cùng SĐT cùng lúc: unique index chặn
    if (err?.code === 11000 && Object.hasOwn(err.keyPattern || {}, 'phone')) {
      throw new AppError('DUPLICATE', 'Số điện thoại đã thuộc hồ sơ khác', [{ field: 'body.phone', message: 'Số điện thoại đã tồn tại' }]);
    }
    throw err;
  }
  return { customer: c, changed };
}

// ---------------- UC-16: các tab lịch sử ----------------

export async function listCustomerPointTransactions(id, { page, limit, type }) {
  const c = await findCustomerOr404(id);
  const filter = { customerId: c._id, ...(type ? { type } : {}) };
  const [items, total] = await Promise.all([
    PointTransaction.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('performedBy', 'fullName'),
    PointTransaction.countDocuments(filter),
  ]);
  return { items: items.map(toPointTransactionAdminDTO), meta: { page, limit, total } };
}

// Lọc trạng thái hiệu lực của voucher (AVAILABLE quá hạn tính là EXPIRED)
function voucherStatusFilter(status, now) {
  if (!status) return {};
  if (status === 'AVAILABLE') return { status: 'AVAILABLE', expiresAt: { $gt: now } };
  if (status === 'EXPIRED') return { $or: [{ status: 'EXPIRED' }, { status: 'AVAILABLE', expiresAt: { $lte: now } }] };
  return { status };
}

export async function listCustomerVouchers(id, { page, limit, status }, now = new Date()) {
  const c = await findCustomerOr404(id);
  const filter = { customerId: c._id, ...voucherStatusFilter(status, now) };
  const [items, total] = await Promise.all([
    CustomerVoucher.find(filter).sort({ issuedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate('voucherId'),
    CustomerVoucher.countDocuments(filter),
  ]);
  return { items: items.map((cv) => toMyVoucherDTO(cv, now)), meta: { page, limit, total } };
}

export async function listCustomerRedemptions(id, { page, limit }, now = new Date()) {
  const c = await findCustomerOr404(id);
  const filter = { customerId: c._id };
  const [items, total] = await Promise.all([
    RewardRedemption.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('rewardId', 'name description imageUrl')
      .populate('verifiedBy', 'fullName'),
    RewardRedemption.countDocuments(filter),
  ]);
  return { items: items.map((r) => toRedemptionDTO(r, now)), meta: { page, limit, total } };
}

// ---------------- Khoá tích điểm (Boss) ----------------

/**
 * Khoá / mở khoá tích điểm. Đã ở trạng thái đích → changed = false, không ghi gì.
 * Tác dụng "không cộng điểm cho hoá đơn PAID" áp dụng khi có module hoá đơn.
 */
export async function setPointsLock(id, { locked, reason }, { actor, requestId }) {
  const c = await findCustomerOr404(id);
  assertLive(c);
  if (Boolean(c.pointsLock?.locked) === locked) return { customer: c, changed: false };

  const before = { locked: Boolean(c.pointsLock?.locked) };
  await mongoose.connection.transaction(async (session) => {
    c.pointsLock = locked
      ? { locked: true, reason, lockedAt: new Date(), lockedBy: actor.id }
      : { locked: false, reason: '', lockedAt: null, lockedBy: null };
    await c.save({ session });
    await AuditLog.create(
      [
        {
          actorId: actor.id,
          action: locked ? 'CUSTOMER_POINTS_LOCK' : 'CUSTOMER_POINTS_UNLOCK',
          entityType: 'Customer',
          entityId: c._id,
          before,
          after: { locked },
          reason,
          requestId,
        },
      ],
      { session },
    );
  });
  return { customer: c, changed: true };
}

// ---------------- UC-76: gán voucher thủ công ----------------

/** Mẫu voucher đang hoạt động để chọn khi tặng (sắp theo tên). */
export async function listActiveVoucherTemplates() {
  const items = await Voucher.find({ status: 'ACTIVE' }).collation({ locale: 'vi' }).sort({ name: 1 });
  return items.map((v) => ({
    id: v._id.toString(),
    name: v.name,
    description: v.description,
    discountType: v.discountType,
    discountValue: v.discountValue,
    maxDiscountAmount: v.maxDiscountAmount,
    minInvoiceAmount: v.minInvoiceAmount,
    validDurationDays: v.validDurationDays,
  }));
}

/**
 * Tặng 1 voucher (mẫu ACTIVE) vào ví khách: AVAILABLE, hạn = hôm nay + validDurationDays.
 * Khách đang có voucher cùng mẫu còn dùng được → 409 DUPLICATE (không nhận trùng).
 */
export async function assignVoucher(id, { voucherId }, { actor, requestId }, now = new Date()) {
  const c = await findCustomerOr404(id);
  if (c.status !== 'ACTIVE') {
    throw new AppError('INVALID_STATE', 'Chỉ tặng voucher cho hồ sơ đang hoạt động', [{ field: 'status', message: 'Hồ sơ không ở trạng thái ACTIVE', status: c.status }]);
  }
  const voucher = await Voucher.findOne({ _id: voucherId, status: 'ACTIVE' });
  if (!voucher) throw new AppError('NOT_FOUND', 'Không tìm thấy mẫu voucher đang hoạt động');
  const owned = await CustomerVoucher.exists({ customerId: c._id, voucherId: voucher._id, status: { $in: ['AVAILABLE', 'RESERVED'] }, expiresAt: { $gt: now } });
  if (owned) throw new AppError('DUPLICATE', 'Khách đang có voucher này chưa sử dụng', [{ field: 'body.voucherId', message: 'Khách đã sở hữu voucher này' }]);

  let cv;
  await mongoose.connection.transaction(async (session) => {
    [cv] = await CustomerVoucher.create(
      [
        {
          voucherCode: newVoucherCode(voucher.codePrefix),
          customerId: c._id,
          voucherId: voucher._id,
          campaignId: null,
          claimMode: 'FREE',
          pointsUsed: 0,
          status: 'AVAILABLE',
          issuedAt: now,
          expiresAt: new Date(now.getTime() + voucher.validDurationDays * DAY_MS),
        },
      ],
      { session },
    );
    await AuditLog.create(
      [
        {
          actorId: actor.id,
          action: 'VOUCHER_ASSIGN',
          entityType: 'CustomerVoucher',
          entityId: cv._id,
          after: { customerCode: c.customerCode, voucherId: voucher._id.toString(), voucherCode: cv.voucherCode },
          requestId,
        },
      ],
      { session },
    );
  });
  cv.voucherId = voucher;

  // UC-76 bước 3: thông báo cho khách (nếu đã có tài khoản); lỗi không ảnh hưởng
  const fmt = (d) => new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
  await notifySafe(c.userId, {
    type: 'VOUCHER',
    title: 'Bạn được tặng voucher',
    message: `Điểm Hẹn tặng bạn voucher "${voucher.name}". Mã ${cv.voucherCode}, hạn dùng đến ngày ${fmt(cv.expiresAt)}.`,
    referenceType: 'CUSTOMER_VOUCHER',
    referenceId: cv._id,
    referenceCode: cv.voucherCode,
  });
  return toMyVoucherDTO(cv, now);
}
