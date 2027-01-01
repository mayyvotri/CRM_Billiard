import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { PointAdjustmentRequest } from '../models/PointAdjustmentRequest.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { RewardRedemption } from '../models/RewardRedemption.js';
import { Session } from '../models/Session.js';
import { User } from '../models/User.js';
import { Voucher } from '../models/Voucher.js';
import { AppError } from '../utils/AppError.js';
import { ROLES } from '../utils/permissions.js';
import { maskPhone } from '../utils/phone.js';
import { newVoucherCode } from './campaign.service.js';
import { toCustomerDTO } from './customer.service.js';
import { notifySafe } from './notification.service.js';
import { toRedemptionDTO } from './reward.service.js';
import { allowAccountsWithoutEmail, tempPasswordExpiry } from './user.service.js';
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
    performedById: staff ? staff._id.toString() : null,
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

  // Khách đăng nhập bằng SĐT (tài khoản không có email): đổi số trên hồ sơ thì số đăng nhập cũng đổi theo
  const loginUser = changed.includes('phone') && c.userId ? await User.findOne({ _id: c.userId, email: null }) : null;
  if (loginUser) await assertLoginPhoneFree(input.phone, loginUser._id);

  // Audit: SĐT luôn che; chỉ ghi các trường đổi
  const auditValue = (k, v) => (k === 'phone' ? maskPhone(v) : v);
  const before = Object.fromEntries(changed.map((k) => [k, auditValue(k, current[k])]));
  const after = Object.fromEntries(changed.map((k) => [k, auditValue(k, input[k])]));

  try {
    await mongoose.connection.transaction(async (session) => {
      for (const k of changed) c[k] = k === 'birthday' ? (input[k] ? new Date(input[k]) : null) : input[k];
      await c.save({ session });
      if (loginUser) await User.updateOne({ _id: loginUser._id }, { $set: { phone: input.phone } }, { session });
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

// ---------------- UC-60: mở tài khoản đăng nhập / đặt lại mật khẩu cho khách tại quầy (27/12/2026) ----------------

// Mật khẩu mặc định do quán chọn: khách đăng nhập SĐT + mật khẩu này rồi bắt buộc đặt mật khẩu mới.
// Ai biết SĐT cũng đoán được, nên chỉ dùng được trong 24 giờ (như mật khẩu tạm khác); quá hạn thì quầy đặt lại.
const CUSTOMER_DEFAULT_PASSWORD = '1';

const bcryptRounds = () => Number(process.env.BCRYPT_ROUNDS) || 12;
const maskEmail = (e) => e.replace(/^(.{2}).*(@.*)$/, '$1***$2');
const invalidState = (message, detail) => new AppError('INVALID_STATE', message, [detail]);

// Mỗi SĐT chỉ ứng với 1 tài khoản khách đăng nhập bằng SĐT (không email), ở mọi quán
async function assertLoginPhoneFree(phone, excludeId) {
  if (await User.exists({ _id: { $ne: excludeId }, role: ROLES.CUSTOMER, email: null, phone })) {
    const message = 'Số điện thoại đã là số đăng nhập của khách khác';
    throw new AppError('DUPLICATE', message, [{ field: 'body.phone', message }]);
  }
}

/**
 * Khách không có Gmail: mở tài khoản đăng nhập bằng SĐT trên hồ sơ + mật khẩu mặc định (24 giờ, bắt đổi mật khẩu).
 * Gọi lại với khách đã có tài khoản kiểu này = đặt lại về mật khẩu mặc định (quên mật khẩu), thu hồi phiên cũ.
 * - Số đó đã có tài khoản khách ở quán khác -> 409 PHONE_HAS_ACCOUNT, thu ngân hỏi khách rồi gửi lại linkAccount:
 *   true = gắn thẻ hội viên này vào tài khoản đó (khách dùng mật khẩu đang có); false = không phải của khách -> tạo mới
 *   (chỉ khi tài khoản kia đăng nhập bằng email).
 * Khách có email tự lấy lại mật khẩu qua email, quầy không đặt lại được.
 * @returns {{ customer, linked: boolean, tempPassword: string | null, expiresAt: Date | null }}
 */
export async function resetCustomerPassword(id, { linkAccount }, { actor, requestId }) {
  const c = await findCustomerOr404(id);
  assertLive(c);
  if (!c.phone) throw invalidState('Khách chưa có số điện thoại, hãy bổ sung số trước', { reason: 'NO_PHONE' });
  const { phone } = c;

  const audit = (action, after, session) =>
    AuditLog.create([{ actorId: actor.id, action, entityType: 'Customer', entityId: c._id, after, requestId }], { session });
  const concurrent = () => invalidState('Hồ sơ vừa được thay đổi, vui lòng tải lại', { reason: 'CONCURRENT_UPDATE' });

  const current = c.userId ? await User.findById(c.userId) : null;
  if (current?.email) {
    throw invalidState('Khách đăng nhập bằng email. Hãy hướng dẫn khách bấm "Quên mật khẩu" để tự đặt lại.', {
      reason: 'HAS_EMAIL',
      maskedEmail: maskEmail(current.email),
    });
  }
  if (current && current.status !== 'ACTIVE') throw invalidState('Tài khoản của khách đang bị khoá', { reason: 'ACCOUNT_LOCKED' });

  if (!current) {
    const others = await User.find({ phone, role: ROLES.CUSTOMER, status: { $ne: 'PENDING_VERIFICATION' } }).sort({ lastLoginAt: -1 });
    const other = others.find((u) => !u.email) ?? others[0];
    if (other && (linkAccount === undefined || (linkAccount === false && !other.email))) {
      throw invalidState('Số điện thoại này đã có tài khoản khách hàng', {
        reason: 'PHONE_HAS_ACCOUNT',
        maskedEmail: other.email ? maskEmail(other.email) : null,
      });
    }
    if (other && linkAccount) {
      if (other.status !== 'ACTIVE') throw invalidState('Tài khoản của khách đang bị khoá', { reason: 'ACCOUNT_LOCKED' });
      try {
        await mongoose.connection.transaction(async (session) => {
          const res = await Customer.updateOne({ _id: c._id, userId: null }, { $set: { userId: other._id } }, { session });
          if (res.modifiedCount !== 1) throw concurrent();
          await audit('CUSTOMER_ACCOUNT_LINK', { customerCode: c.customerCode }, session);
        });
      } catch (err) {
        // unique {userId, storeId}: tài khoản đó đã có thẻ hội viên khác ở quán này
        if (err?.code === 11000) throw invalidState('Tài khoản đó đã có hồ sơ hội viên khác tại quán, hãy gộp 2 hồ sơ', { reason: 'ALREADY_MEMBER' });
        throw err;
      }
      return { customer: await findCustomerOr404(id), linked: true, tempPassword: null, expiresAt: null };
    }
    await allowAccountsWithoutEmail();
  } else if (current.phone !== phone) {
    await assertLoginPhoneFree(phone, current._id); // hồ sơ gộp / số lệch: đưa số đăng nhập về đúng số trên hồ sơ
  }

  const now = new Date();
  const expiresAt = tempPasswordExpiry(now, false);
  const credentials = {
    phone,
    passwordHash: await bcrypt.hash(CUSTOMER_DEFAULT_PASSWORD, bcryptRounds()),
    passwordChangedAt: now,
    mustChangePassword: true,
    tempPasswordExpiresAt: expiresAt,
    failedLoginCount: 0,
    lockedUntil: null,
  };
  await mongoose.connection.transaction(async (session) => {
    if (current) {
      await User.updateOne({ _id: current._id }, { $set: credentials }, { session });
      const res = await Session.updateMany({ userId: current._id, revokedAt: null }, { $set: { revokedAt: now, revokeReason: 'PASSWORD_RESET' } }, { session });
      await audit('CUSTOMER_PASSWORD_RESET', { customerCode: c.customerCode, revokedSessions: res.modifiedCount }, session);
      return;
    }
    const [user] = await User.create([{ ...credentials, fullName: c.fullName, role: ROLES.CUSTOMER, status: 'ACTIVE', lastStoreId: c.storeId ?? null }], { session });
    // Có điều kiện userId = null: 2 quầy bấm cùng lúc chỉ 1 bên tạo được
    const res = await Customer.updateOne({ _id: c._id, userId: null }, { $set: { userId: user._id } }, { session });
    if (res.modifiedCount !== 1) throw concurrent();
    await audit('CUSTOMER_ACCOUNT_CREATE', { customerCode: c.customerCode }, session);
  });
  return { customer: await findCustomerOr404(id), linked: false, tempPassword: CUSTOMER_DEFAULT_PASSWORD, expiresAt };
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
  // verifiedById chỉ gửi cho màn của quán (ảnh nhân viên trao quà), không có trong API của khách
  return { items: items.map((r) => ({ ...toRedemptionDTO(r, now), verifiedById: r.verifiedBy?._id ? r.verifiedBy._id.toString() : null })), meta: { page, limit, total } };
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
    applicableAreas: v.applicableAreas ?? [],
    tableTypes: v.tableTypes ?? [],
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
