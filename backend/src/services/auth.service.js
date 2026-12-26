import crypto from 'node:crypto';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User } from '../models/User.js';
import { Session } from '../models/Session.js';
import { VerificationCode } from '../models/VerificationCode.js';
import { Customer } from '../models/Customer.js';
import { AuditLog } from '../models/AuditLog.js';
import { Consent, CONSENT_VERSIONS, REQUIRED_CONSENT_TYPES } from '../models/Consent.js';
import { Setting } from '../models/Setting.js';
import { Store } from '../models/Store.js';
import { runWithStore } from '../utils/tenant.js';
import { AppError } from '../utils/AppError.js';
import { resolvePermissions, staffTypeOf, ROLES } from '../utils/permissions.js';
import { sendLoginTwoFactorMail, sendPasswordResetCodeMail, sendVerificationCodeMail } from '../utils/mailer.js';
import { isGoogleConfigured, verifyGoogleIdToken } from '../utils/googleAuth.js';
import { nextCustomerCode } from './customer.service.js';

// ===== Cấu hình (tài liệu mục 16) =====
const CODE_TTL_MINUTES = 10; // mã xác thực sống 10 phút
const CODE_MAX_ATTEMPTS = 5; // tối đa 5 lần nhập sai mỗi mã
const CODE_RESEND_COOLDOWN_SECONDS = 60; // chống spam gửi mã
const LOGIN_MAX_FAILS = 5; // sai 5 lần liên tiếp ...
const LOGIN_LOCK_MINUTES = 15; // ... thì khoá 15 phút
const ACTIVE_CUSTOMER_STATUSES = ['ACTIVE', 'LOCKED'];

const bcryptRounds = () => Number(process.env.BCRYPT_ROUNDS) || 12; // cost >= 10 theo mục 16
const accessExpiresIn = () => process.env.JWT_ACCESS_EXPIRES_IN || '2h';
// Phiên đăng nhập sống 2 ngày tính từ lần đăng nhập cuối (21/12/2026); làm mới token KHÔNG kéo dài hạn này
const refreshTtlMs = () => parseDuration(process.env.JWT_REFRESH_EXPIRES_IN || '2d');

// "30d" | "2h" | "15m" | "45s" -> mili giây
function parseDuration(value) {
  const match = /^(\d+)\s*([smhd])$/.exec(String(value).trim());
  if (!match) throw new Error(`Thời hạn không hợp lệ: ${value}`);
  const unit = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }[match[2]];
  return Number(match[1]) * unit;
}

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

// Mã 6 số chỉ có 1 triệu khả năng -> băm kèm secret của server (HMAC) và kèm email,
// để lộ DB cũng không tra ngược được mã.
const hashCode = (target, code) =>
  crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET).update(`${target}:${code}`).digest('hex');

function safeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

// Hash giả để so sánh khi email không tồn tại -> thời gian phản hồi giống nhau,
// kẻ tấn công không đoán được email nào đã đăng ký dựa vào tốc độ.
let dummyHash;
const getDummyHash = () => (dummyHash ??= bcrypt.hashSync('dummy-password-for-timing', bcryptRounds()));

const invalidCredentials = () => new AppError('UNAUTHENTICATED', 'Số điện thoại / email hoặc mật khẩu không đúng');
const invalidSession = (reason) =>
  new AppError('UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn', reason ? [{ reason }] : undefined);

// ===== DTO =====
// store: quán đang làm việc (BOSS/STAFF: quán của mình; khách: quán của thẻ hội viên đang chọn; ADMIN: null)
export function toAuthUserDTO(user, customer, store = null) {
  return {
    id: user._id.toString(),
    email: user.email ?? null, // nhân viên có thể không có email
    fullName: user.fullName,
    phone: user.phone,
    role: user.role,
    avatarUrl: user.avatarUrl ?? null,
    // Nhân viên: COUNTER (tài khoản quầy → Dashboard Quầy) / EMPLOYEE (→ Dashboard Nhân viên); vai trò khác: null
    staffType: staffTypeOf(user),
    // Quản lý chấm công / xếp ca (quyền shift.manage: chủ quán, nhân viên mẫu QUẢN LÝ) → frontend hiện menu Lịch & Chấm công
    canManageShifts: resolvePermissions(user.role, user.permissions, user.revokedPermissions, staffTypeOf(user)).has('shift.manage'),
    // Quản lý tài khoản nhân viên trong phạm vi hẹp (quyền staff.manage, quản lý) → menu Tài khoản nhân viên
    canManageStaff: resolvePermissions(user.role, user.permissions, user.revokedPermissions, staffTypeOf(user)).has('staff.manage'),
    customerId: customer ? customer._id.toString() : null,
    customerCode: customer ? customer.customerCode : null,
    store: store ? { id: store._id.toString(), code: store.code, name: store.name, logoUrl: store.logoUrl ?? null } : null,
  };
}

// ===== Mã 6 số gửi qua email (xác thực email UC-01, đặt lại mật khẩu UC-06) =====
const CODE_MAILERS = {
  EMAIL_VERIFY: { send: sendVerificationCodeMail, failMessage: 'Không gửi được email xác thực, vui lòng thử lại sau' },
  PASSWORD_RESET: { send: sendPasswordResetCodeMail, failMessage: 'Không gửi được email đặt lại mật khẩu, vui lòng thử lại sau' },
  // M32: mã đăng nhập 2 lớp cho Boss
  LOGIN_2FA: { send: sendLoginTwoFactorMail, failMessage: 'Không gửi được mã đăng nhập 2 lớp, vui lòng thử lại sau' },
};

// Số giây còn phải chờ trước khi được gửi mã mới (0 = gửi được)
async function resendWaitSeconds(target, purpose) {
  const last = await VerificationCode.findOne({ target, purpose }).sort({ createdAt: -1 });
  if (!last) return 0;
  const waitedSeconds = (Date.now() - last.createdAt.getTime()) / 1000;
  return waitedSeconds < CODE_RESEND_COOLDOWN_SECONDS ? Math.ceil(CODE_RESEND_COOLDOWN_SECONDS - waitedSeconds) : 0;
}

async function ensureResendCooldown(target, purpose = 'EMAIL_VERIFY') {
  const retryAfter = await resendWaitSeconds(target, purpose);
  if (retryAfter > 0) {
    throw new AppError('RATE_LIMITED', `Vui lòng đợi ${retryAfter} giây trước khi yêu cầu mã mới`, [{ retryAfter }]);
  }
}

async function issueVerificationCode(user, purpose = 'EMAIL_VERIFY') {
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
  const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60e3);

  // Mỗi email chỉ có 1 mã còn hiệu lực cho mỗi mục đích: xoá mã cũ trước khi tạo mã mới
  await VerificationCode.deleteMany({ target: user.email, purpose, usedAt: null });
  const record = await VerificationCode.create({
    target: user.email,
    purpose,
    userId: user._id,
    codeHash: hashCode(user.email, code),
    expiresAt,
  });

  const mailer = CODE_MAILERS[purpose];
  try {
    await mailer.send(user.email, code, CODE_TTL_MINUTES);
  } catch (err) {
    await VerificationCode.deleteOne({ _id: record._id });
    console.error(`[auth] Gửi email ${purpose} thất bại:`, err.message);
    throw new AppError('INTERNAL_ERROR', mailer.failMessage);
  }

  return { email: user.email, codeExpiresAt: expiresAt.toISOString(), codeExpiresIn: CODE_TTL_MINUTES * 60 };
}

// ===== Token =====
// ===== Nhiều quán =====

const storeLockedError = () =>
  new AppError('ACCOUNT_LOCKED', 'Quán đang bị khóa, vui lòng liên hệ quản trị hệ thống', [{ reason: 'STORE_LOCKED' }]);

/**
 * Thẻ hội viên dùng cho phiên đăng nhập của khách: ưu tiên quán đã chọn gần nhất (lastStoreId),
 * bỏ qua thẻ ở quán đang bị khóa. Chạy ngoài ngữ cảnh quán để thấy thẻ ở mọi quán.
 */
function pickMembership(user) {
  return runWithStore(null, async () => {
    const list = await Customer.find({ userId: user._id, status: { $in: ACTIVE_CUSTOMER_STATUSES } }).sort({ createdAt: 1 });
    if (!list.length) return { customer: null, store: null };
    const storeIds = list.map((c) => c.storeId).filter(Boolean);
    const stores = await Store.find({ _id: { $in: storeIds } });
    const byId = new Map(stores.map((s) => [String(s._id), s]));
    const usable = list.filter((c) => !c.storeId || byId.get(String(c.storeId))?.status === 'ACTIVE');
    const preferred = user.lastStoreId ? usable.find((c) => String(c.storeId) === String(user.lastStoreId)) : null;
    const customer = preferred ?? usable[0] ?? null;
    return { customer, store: customer?.storeId ? byId.get(String(customer.storeId)) : null };
  });
}

/**
 * Quán gắn cho khách mới đăng ký: quán khách chọn (phải đang mở); không chọn mà hệ thống chỉ có
 * đúng 1 quán đang mở thì dùng quán đó. Chưa có quán nào (chế độ 1 quán cũ) -> tạo hồ sơ không gắn quán.
 * @returns {{ create: boolean, storeId: import('mongoose').Types.ObjectId | null }}
 */
async function resolveSignupStore(storeId, field = 'body.storeId') {
  if (storeId) {
    const store = await Store.findOne({ _id: storeId, status: 'ACTIVE' }, { _id: 1 }).lean();
    if (!store) {
      const message = 'Quán không tồn tại hoặc đang tạm khóa';
      throw new AppError('VALIDATION_ERROR', message, [{ field, message }]);
    }
    return { create: true, storeId: store._id };
  }
  const open = await Store.find({ status: 'ACTIVE' }, { _id: 1 }).limit(2).lean();
  if (open.length === 1) return { create: true, storeId: open[0]._id };
  if (open.length === 0 && (await Store.estimatedDocumentCount()) === 0) return { create: true, storeId: null };
  return { create: false, storeId: null };
}

// expiresAt: giữ hạn của phiên đang có (làm mới token, chuyển / tham gia quán); bỏ trống = đăng nhập mới → now + TTL
export async function issueTokens(user, ctx, familyId = crypto.randomUUID(), expiresAt = null) {
  let customer = null;
  let store = null;
  if (user.role === ROLES.CUSTOMER) {
    ({ customer, store } = await pickMembership(user));
  } else if (user.storeId) {
    // Chủ quán / nhân viên: quán bị khóa thì không cấp token (cả khi làm mới phiên)
    store = await Store.findById(user.storeId);
    if (!store || store.status !== 'ACTIVE') throw storeLockedError();
  }

  const accessToken = jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
      permissions: user.permissions,
      // M32: quyền mặc định bị Boss thu hồi
      revoked: user.revokedPermissions ?? [],
      customerId: customer ? customer._id.toString() : null,
      // Quán của thẻ hội viên đang chọn (khách); nhân viên lấy quán từ DB ở authenticate
      storeId: store ? store._id.toString() : null,
    },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: accessExpiresIn() },
  );
  const { exp, iat } = jwt.decode(accessToken);

  // Refresh token dạng "<sessionId>.<chuỗi ngẫu nhiên>"; DB chỉ lưu sha256 của phần ngẫu nhiên.
  const sessionId = new mongoose.Types.ObjectId();
  const secret = crypto.randomBytes(48).toString('base64url');
  const refreshExpiresAt = expiresAt ?? new Date(Date.now() + refreshTtlMs());
  await Session.create({
    _id: sessionId,
    userId: user._id,
    refreshTokenHash: sha256(secret),
    familyId,
    userAgent: ctx.userAgent ?? null,
    ip: ctx.ip ?? null,
    expiresAt: refreshExpiresAt,
  });

  return {
    tokenType: 'Bearer',
    accessToken,
    expiresIn: exp - iat, // giây
    refreshToken: `${sessionId}.${secret}`,
    refreshExpiresAt: refreshExpiresAt.toISOString(),
    user: toAuthUserDTO(user, customer, store),
  };
}

// ===== UC-01: Đăng ký =====

/**
 * Bước 1 đăng ký: tạo tài khoản PENDING_VERIFICATION và gửi mã 6 số tới email.
 * Hồ sơ Customer chỉ được tạo sau khi xác thực email thành công (verifyEmail).
 */
// SĐT dùng để tạo hồ sơ khách mới: không được trùng hồ sơ đang hoạt động (dùng cho đăng ký email và Google)
async function assertPhoneAvailable(phone, storeId = null) {
  // SĐT chỉ cần không trùng trong quán sẽ tham gia (mỗi quán một thẻ hội viên riêng)
  const phoneOwner = await runWithStore(null, () =>
    Customer.findOne({ phone, storeId, status: { $in: ACTIVE_CUSTOMER_STATUSES } }),
  );
  if (phoneOwner?.userId) {
    throw new AppError('DUPLICATE', 'Số điện thoại đã được dùng cho tài khoản khác', [
      { field: 'body.phone', reason: 'PHONE_TAKEN', message: 'Số điện thoại đã được dùng cho tài khoản khác' },
    ]);
  }
  if (phoneOwner) {
    // Hồ sơ do Staff tạo tại quầy: xác thực email không chứng minh được ai là chủ SĐT,
    // nên KHÔNG tự gắn (tránh chiếm điểm của người khác).
    throw new AppError('DUPLICATE', 'Số điện thoại đã có hồ sơ tại quán', [
      {
        field: 'body.phone',
        reason: 'PHONE_HAS_COUNTER_PROFILE',
        message: 'Số điện thoại đã có hồ sơ tại quán, vui lòng nhờ nhân viên kích hoạt tài khoản',
      },
    ]);
  }
}

const phoneTakenError = () =>
  new AppError('DUPLICATE', 'Số điện thoại đã được dùng cho hồ sơ khác', [
    { field: 'body.phone', reason: 'PHONE_TAKEN', message: 'Số điện thoại đã được dùng cho hồ sơ khác' },
  ]);

export async function register(input) {
  const existing = await User.findOne({ email: input.email });
  if (existing && existing.status !== 'PENDING_VERIFICATION') {
    throw new AppError('DUPLICATE', 'Email đã được đăng ký', [
      { field: 'body.email', reason: 'EMAIL_TAKEN', message: 'Email đã được đăng ký, vui lòng đăng nhập' },
    ]);
  }

  const signup = await resolveSignupStore(input.storeId);
  if (signup.create) await assertPhoneAvailable(input.phone, signup.storeId);

  // Đăng ký lại khi chưa xác thực: cập nhật thông tin và gửi mã mới (tránh "giữ chỗ" email)
  if (existing) await ensureResendCooldown(input.email);

  const passwordHash = await bcrypt.hash(input.password, bcryptRounds());
  let user;
  try {
    // User + bằng chứng đồng ý (UC-65) ghi cùng 1 transaction: không bao giờ có user thiếu consent
    await mongoose.connection.transaction(async (session) => {
      if (existing) {
        existing.set({ fullName: input.fullName, phone: input.phone, passwordHash, lastStoreId: signup.storeId });
        user = await existing.save({ session });
      } else {
        [user] = await User.create(
          [
            {
              fullName: input.fullName,
              email: input.email,
              phone: input.phone,
              passwordHash,
              role: ROLES.CUSTOMER,
              status: 'PENDING_VERIFICATION',
              // Quán khách chọn khi đăng ký: thẻ hội viên được tạo ở quán này sau khi xác thực email
              lastStoreId: signup.storeId,
            },
          ],
          { session },
        );
      }
      await recordConsents(user._id, { marketingOptIn: input.marketingOptIn }, session);
    });
  } catch (err) {
    // 2 request đăng ký cùng email cùng lúc: unique index chặn request sau
    if (err?.code === 11000 && Object.hasOwn(err.keyPattern || {}, 'email')) {
      throw new AppError('DUPLICATE', 'Email đã được đăng ký');
    }
    throw err;
  }

  // Gửi email sau khi commit (không giữ transaction trong lúc chờ SMTP)
  return issueVerificationCode(user);
}

// ===== UC-65: Đồng ý điều khoản =====

/**
 * Ghi bằng chứng đồng ý theo phiên bản hiện hành. Dùng chung cho đăng ký email (UC-01),
 * kích hoạt tại quầy (UC-60) và Google (UC-03).
 * - Đã đồng ý đúng phiên bản rồi: giữ nguyên acceptedAt cũ ($setOnInsert).
 * - MARKETING: tick → đồng ý (xoá withdrawnAt nếu từng rút); bỏ tick → đặt withdrawnAt cho bản đang hiệu lực.
 * Không xoá bản ghi nào.
 */
export async function recordConsents(userId, { marketingOptIn = false } = {}, session = null) {
  const now = new Date();
  const accept = (type) => ({
    updateOne: {
      filter: { userId, type, version: CONSENT_VERSIONS[type] },
      update: {
        $setOnInsert: { userId, type, version: CONSENT_VERSIONS[type], acceptedAt: now },
        ...(type === 'MARKETING' ? { $set: { withdrawnAt: null } } : {}),
      },
      upsert: true,
    },
  });

  const ops = REQUIRED_CONSENT_TYPES.map(accept);
  if (marketingOptIn) {
    ops.push(accept('MARKETING'));
  } else {
    ops.push({
      updateMany: {
        filter: { userId, type: 'MARKETING', withdrawnAt: null },
        update: { $set: { withdrawnAt: now } },
      },
    });
  }
  await Consent.bulkWrite(ops, { session, ordered: true });
}

/** Gửi lại mã. Luôn trả kết quả chung, không tiết lộ email có tồn tại hay không. */
export async function resendCode({ email }) {
  const user = await User.findOne({ email });
  if (user?.status === 'PENDING_VERIFICATION') {
    await ensureResendCooldown(email);
    await issueVerificationCode(user);
  }
  return { message: 'Nếu email đang chờ xác thực, mã mới đã được gửi' };
}

/**
 * Bước 2 đăng ký: kiểm tra mã. Đúng -> kích hoạt User, tạo Customer, cấp token (đăng nhập luôn).
 */
export async function verifyEmail({ email, code }, ctx) {
  const codeError = (message, extra = {}) =>
    new AppError('VALIDATION_ERROR', message, [{ field: 'body.code', message, ...extra }]);

  const user = await User.findOne({ email });
  if (user && user.status !== 'PENDING_VERIFICATION') {
    throw new AppError('INVALID_STATE', 'Email đã được xác thực, vui lòng đăng nhập');
  }

  const record = user
    ? await VerificationCode.findOne({ target: email, purpose: 'EMAIL_VERIFY', usedAt: null }).sort({ createdAt: -1 })
    : null;
  if (!record || record.expiresAt <= new Date()) {
    throw codeError('Mã xác thực đã hết hạn hoặc không tồn tại, vui lòng yêu cầu mã mới');
  }

  // Tăng số lần thử TRƯỚC khi so sánh, có điều kiện attempts < 5:
  // gửi song song nhiều request đoán mã cũng không vượt quá 5 lần.
  const attempt = await VerificationCode.findOneAndUpdate(
    { _id: record._id, usedAt: null, attempts: { $lt: CODE_MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!attempt) {
    throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng yêu cầu mã mới');
  }

  if (!safeEqual(attempt.codeHash, hashCode(email, code))) {
    const remainingAttempts = CODE_MAX_ATTEMPTS - attempt.attempts;
    if (remainingAttempts <= 0) {
      throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng yêu cầu mã mới');
    }
    throw codeError(`Mã xác thực không đúng, còn ${remainingAttempts} lần thử`, { remainingAttempts });
  }

  // Quán chọn lúc đăng ký có thể đã bị khóa trong lúc chờ: khi đó để khách tự chọn quán sau
  const signup = await resolveSignupStore(user.lastStoreId).catch(() => ({ create: false, storeId: null }));

  let activatedUser;
  let customerCode = null;
  try {
    await mongoose.connection.transaction(async (session) => {
      // Đánh dấu mã đã dùng có điều kiện -> 2 request đúng mã cùng lúc chỉ 1 request thành công
      const consumed = await VerificationCode.findOneAndUpdate(
        { _id: record._id, usedAt: null },
        { $set: { usedAt: new Date() } },
        { session },
      );
      if (!consumed) throw codeError('Mã xác thực đã được sử dụng');

      activatedUser = await User.findOneAndUpdate(
        { _id: user._id, status: 'PENDING_VERIFICATION' },
        { $set: { status: 'ACTIVE', emailVerifiedAt: new Date() } },
        { new: true, session },
      );
      if (!activatedUser) throw new AppError('INVALID_STATE', 'Email đã được xác thực, vui lòng đăng nhập');

      if (signup.create) customerCode = await createCustomerFor(activatedUser, session, signup.storeId);

      // Audit log: không lưu mật khẩu, mã xác thực hay token (mục 16)
      await AuditLog.create(
        [
          {
            actorId: activatedUser._id,
            action: 'USER_REGISTER',
            entityType: 'User',
            entityId: activatedUser._id,
            after: { email: activatedUser.email, role: activatedUser.role, customerCode },
            requestId: ctx.requestId,
          },
        ],
        { session },
      );
    });
  } catch (err) {
    // SĐT vừa bị hồ sơ khác dùng trong lúc chờ xác thực
    if (err?.code === 11000 && Object.hasOwn(err.keyPattern || {}, 'phone')) {
      throw new AppError('DUPLICATE', 'Số điện thoại đã được dùng cho hồ sơ khác', [
        { field: 'body.phone', reason: 'PHONE_TAKEN', message: 'Số điện thoại đã được dùng cho hồ sơ khác' },
      ]);
    }
    throw err;
  }

  return issueTokens(activatedUser, ctx);
}

// ===== UC-02: Đăng nhập =====

// Tài khoản có thể ứng với thông tin đăng nhập. Email: đúng 1. SĐT: tài khoản nhân viên và / hoặc tài khoản khách KHÔNG có email
// (mở tại quầy). Một người vừa là nhân viên vừa là khách dùng chung 1 số. Khách có email thì đăng nhập bằng email:
// SĐT họ tự khai chưa được xác minh nên không dùng làm tên đăng nhập.
async function findLoginCandidates({ email, phone, accountType }) {
  const filter = email ? { email } : { phone, $or: [{ role: ROLES.STAFF }, { role: ROLES.CUSTOMER, email: null }] };
  const users = await User.find(filter).select('+passwordHash').limit(5);
  return users.filter((u) => u.passwordHash && (email || !accountType || u.role === accountType));
}

// Ghi nhận 1 lần sai mật khẩu; đủ LOGIN_MAX_FAILS lần thì khoá tạm, trả thời điểm mở khoá (chưa khoá: null)
async function recordWrongPassword(user) {
  // $inc nguyên tử -> nhiều request sai song song vẫn đếm đúng
  const updated = await User.findOneAndUpdate({ _id: user._id }, { $inc: { failedLoginCount: 1 } }, { new: true });
  if (updated.failedLoginCount < LOGIN_MAX_FAILS) return null;
  const lockedUntil = new Date(Date.now() + LOGIN_LOCK_MINUTES * 60e3);
  await User.updateOne({ _id: user._id }, { $set: { lockedUntil, failedLoginCount: 0 } });
  return lockedUntil;
}

/** Các tài khoản khớp cả thông tin đăng nhập lẫn mật khẩu (≥ 1). Không khớp -> đếm sai cho từng tài khoản rồi ném lỗi. */
async function verifyPassword(loginId, password) {
  const candidates = await findLoginCandidates(loginId);
  // Không có user, hoặc tài khoản tạo bằng Google chưa đặt mật khẩu: vẫn so với hash giả
  // để thời gian phản hồi như nhau, rồi báo chung "sai email hoặc mật khẩu"
  if (!candidates.length) {
    await bcrypt.compare(password, getDummyHash());
    throw invalidCredentials();
  }
  const now = new Date();
  const open = candidates.filter((u) => !(u.lockedUntil > now));
  if (!open.length) {
    throw new AppError('ACCOUNT_LOCKED', 'Tài khoản tạm khoá do đăng nhập sai nhiều lần, vui lòng thử lại sau', [
      { reason: 'TOO_MANY_FAILED_LOGINS', lockedUntil: candidates[0].lockedUntil.toISOString() },
    ]);
  }
  const checks = await Promise.all(open.map((u) => bcrypt.compare(password, u.passwordHash)));
  const matches = open.filter((_, i) => checks[i]);
  if (matches.length) return matches;

  const locks = await Promise.all(open.map(recordWrongPassword));
  if (locks.every(Boolean)) {
    throw new AppError('ACCOUNT_LOCKED', `Sai mật khẩu ${LOGIN_MAX_FAILS} lần, tài khoản tạm khoá ${LOGIN_LOCK_MINUTES} phút`, [
      { reason: 'TOO_MANY_FAILED_LOGINS', lockedUntil: locks[0].toISOString() },
    ]);
  }
  throw invalidCredentials();
}

export async function login({ password, ...loginId }, ctx) {
  const matches = await verifyPassword(loginId, password);
  if (matches.length > 1) {
    throw new AppError('INVALID_STATE', 'Số điện thoại này có cả tài khoản nhân viên và khách hàng, hãy chọn tài khoản muốn vào', [
      { reason: 'CHOOSE_ACCOUNT', accountTypes: [...new Set(matches.map((u) => u.role))].sort() },
    ]);
  }
  const [user] = matches;

  // Chỉ báo trạng thái tài khoản SAU khi mật khẩu đúng -> không lộ thông tin cho người đoán mò
  if (user.status === 'PENDING_VERIFICATION') {
    throw new AppError('INVALID_STATE', 'Email chưa được xác thực', [
      { reason: 'EMAIL_NOT_VERIFIED', message: 'Vui lòng nhập mã xác thực đã gửi tới email' },
    ]);
  }
  if (user.status !== 'ACTIVE') {
    throw new AppError('ACCOUNT_LOCKED', 'Tài khoản đã bị khoá, vui lòng liên hệ quản lý', [{ reason: 'ACCOUNT_DISABLED' }]);
  }

  await User.updateOne({ _id: user._id }, { $set: { failedLoginCount: 0, lockedUntil: null } });

  // M32: nhân viên / khách mở tại quầy dùng mật khẩu tạm -> phải đổi mật khẩu trước, chưa cấp token
  if (user.mustChangePassword) {
    assertTempPasswordValid(user);
    throw new AppError('INVALID_STATE', 'Bạn cần đổi mật khẩu tạm trước khi sử dụng hệ thống', [
      // role: khách hàng → giao diện hiện thêm dòng đồng ý điều khoản
      { reason: 'PASSWORD_CHANGE_REQUIRED', role: user.role, tempPasswordExpiresAt: user.tempPasswordExpiresAt?.toISOString() ?? null },
    ]);
  }
  return completeLogin(user, ctx);
}

// ===== M32: mật khẩu tạm của nhân viên & đăng nhập 2 lớp của Boss =====

export const SECURITY_POLICY_KEY = 'securityPolicy';
const DEFAULT_SECURITY_POLICY = { bossTwoFactorRequired: false };

// Chính sách bảo mật nhân sự (M32): hiện có cờ "2FA bắt buộc Boss", mặc định tắt
export async function getSecurityPolicy() {
  const doc = await Setting.findById(SECURITY_POLICY_KEY).lean();
  return { ...DEFAULT_SECURITY_POLICY, ...(doc?.value ?? {}) };
}

function assertTempPasswordValid(user) {
  if (user.tempPasswordExpiresAt && user.tempPasswordExpiresAt <= new Date()) {
    throw new AppError('ACCOUNT_LOCKED', 'Mật khẩu tạm đã hết hạn, vui lòng liên hệ quản lý để được cấp lại', [
      { reason: 'TEMP_PASSWORD_EXPIRED' },
    ]);
  }
}

// Bước cuối của đăng nhập: Boss + chính sách 2FA bật -> gửi mã qua email, chưa cấp token
async function completeLogin(user, ctx) {
  if (user.role === ROLES.BOSS && (await getSecurityPolicy()).bossTwoFactorRequired) {
    const sent = await issueVerificationCode(user, 'LOGIN_2FA');
    throw new AppError('INVALID_STATE', 'Vui lòng nhập mã xác thực 2 lớp đã gửi tới email', [
      { reason: 'TWO_FACTOR_REQUIRED', codeExpiresIn: sent.codeExpiresIn },
    ]);
  }
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  return issueTokens(user, ctx);
}

/**
 * M32 (UC-08): đổi mật khẩu tạm ở lần đăng nhập đầu. Kiểm tra lại mật khẩu tạm (đếm sai và khoá tạm
 * như đăng nhập: mã OTP chỉ 6 số, không được để dò ở đây), hết hạn -> 423. Đổi xong thì đăng nhập luôn (hoặc yêu cầu 2FA nếu là Boss).
 */
export async function changeTempPassword({ currentPassword, newPassword, ...loginId }, ctx) {
  const matches = await verifyPassword(loginId, currentPassword);
  const user = matches.find((u) => u.mustChangePassword) ?? matches[0];
  if (user.status !== 'ACTIVE') throw accountDisabled();
  if (!user.mustChangePassword) {
    throw new AppError('INVALID_STATE', 'Tài khoản không dùng mật khẩu tạm, vui lòng đăng nhập bình thường');
  }
  assertTempPasswordValid(user);
  if (await bcrypt.compare(newPassword, user.passwordHash)) {
    const message = 'Mật khẩu mới phải khác mật khẩu tạm';
    throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.newPassword', message }]);
  }

  // Khách mở tài khoản tại quầy: đặt mật khẩu lần đầu là đồng ý điều khoản (dòng chú thích dưới nút, UC-65).
  // Đã đồng ý từ trước (cấp lại mã) thì không ghi lại, tránh đụng lựa chọn nhận tin khuyến mãi.
  if (user.role === ROLES.CUSTOMER && !(await Consent.exists({ userId: user._id, type: 'TERMS', version: CONSENT_VERSIONS.TERMS }))) {
    await recordConsents(user._id);
  }

  const passwordHash = await bcrypt.hash(newPassword, bcryptRounds());
  const passwordChangedAt = new Date();
  // Có điều kiện mustChangePassword: true -> 2 request đổi cùng lúc chỉ 1 request thành công
  const updated = await User.findOneAndUpdate(
    { _id: user._id, mustChangePassword: true },
    {
      $set: {
        passwordHash,
        passwordChangedAt,
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
        failedLoginCount: 0,
        lockedUntil: null,
      },
    },
    { new: true },
  );
  if (!updated) throw new AppError('INVALID_STATE', 'Mật khẩu tạm đã được đổi, vui lòng đăng nhập lại');

  await AuditLog.create({
    actorId: user._id,
    action: 'USER_TEMP_PASSWORD_CHANGED',
    entityType: 'User',
    entityId: user._id,
    after: { passwordChangedAt },
    requestId: ctx.requestId,
  });

  return completeLogin(updated, ctx);
}

/** M32: bước 2 của đăng nhập Boss khi bật 2FA — nhập mã 6 số đã gửi qua email. */
export async function verifyLoginTwoFactor({ email, code }, ctx) {
  const codeError = (message, extra = {}) =>
    new AppError('VALIDATION_ERROR', message, [{ field: 'body.code', message, ...extra }]);
  const expired = () => codeError('Mã đăng nhập đã hết hạn hoặc không tồn tại, vui lòng đăng nhập lại');

  const record = await VerificationCode.findOne({ target: email, purpose: 'LOGIN_2FA', usedAt: null }).sort({
    createdAt: -1,
  });
  if (!record || record.expiresAt <= new Date()) throw expired();

  const attempt = await VerificationCode.findOneAndUpdate(
    { _id: record._id, usedAt: null, attempts: { $lt: CODE_MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!attempt) throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng đăng nhập lại');
  if (!safeEqual(attempt.codeHash, hashCode(email, code))) {
    const remainingAttempts = CODE_MAX_ATTEMPTS - attempt.attempts;
    if (remainingAttempts <= 0) throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng đăng nhập lại');
    throw codeError(`Mã đăng nhập không đúng, còn ${remainingAttempts} lần thử`, { remainingAttempts });
  }

  // Đánh dấu đã dùng có điều kiện: mã chỉ đổi được 1 lần lấy token
  const consumed = await VerificationCode.findOneAndUpdate(
    { _id: record._id, usedAt: null },
    { $set: { usedAt: new Date() } },
  );
  if (!consumed) throw expired();

  const user = await User.findById(record.userId);
  if (!user || user.status !== 'ACTIVE') throw accountDisabled();
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  return issueTokens(user, ctx);
}

// ===== Làm mới token (xoay vòng refresh token, mục 16) =====
export async function refresh({ refreshToken }, ctx) {
  const [sessionId, secret] = refreshToken.split('.');
  if (!secret || !mongoose.isValidObjectId(sessionId)) throw invalidSession();

  const session = await Session.findById(sessionId);
  if (!session || !safeEqual(session.refreshTokenHash, sha256(secret))) throw invalidSession();

  const revokeAllSessions = () =>
    Session.updateMany({ userId: session.userId, revokedAt: null }, { $set: { revokedAt: new Date() } });

  // Phiên bị quản lý đăng xuất từ xa: chỉ báo hết phiên, không đụng các phiên khác của user
  if (session.revokedAt && session.revokeReason === 'REMOTE_LOGOUT') throw invalidSession('SESSION_REVOKED');
  // Token đã bị xoay vòng mà vẫn được dùng lại -> có thể bị đánh cắp: thu hồi mọi phiên của user
  if (session.revokedAt) {
    await revokeAllSessions();
    throw invalidSession('TOKEN_REUSED');
  }
  if (session.expiresAt <= new Date()) throw invalidSession('TOKEN_EXPIRED');

  // Thu hồi token cũ có điều kiện: 2 request refresh cùng lúc chỉ 1 request thành công
  const rotated = await Session.findOneAndUpdate(
    { _id: session._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  if (!rotated) {
    await revokeAllSessions();
    throw invalidSession('TOKEN_REUSED');
  }

  const user = await User.findById(session.userId);
  if (!user || user.status !== 'ACTIVE') throw invalidSession('ACCOUNT_DISABLED');

  // Giữ nguyên hạn của phiên gốc: hết 2 ngày kể từ lần đăng nhập thì phải đăng nhập lại
  return issueTokens(user, ctx, session.familyId, session.expiresAt);
}

// ===== UC-06: Quên và đặt lại mật khẩu (mã gửi qua Gmail) =====

const FORGOT_PASSWORD_MESSAGE = 'Nếu email đã đăng ký, mã đặt lại mật khẩu đã được gửi';

/**
 * Bước 1: gửi mã 6 số về email. Luôn trả cùng một kết quả (không lộ email nào đã đăng ký):
 * email không tồn tại / tài khoản không ACTIVE / đang trong 60 giây chờ -> không gửi, vẫn trả 200.
 */
export async function forgotPassword({ email }) {
  const result = {
    message: FORGOT_PASSWORD_MESSAGE,
    codeExpiresIn: CODE_TTL_MINUTES * 60,
    resendAfter: CODE_RESEND_COOLDOWN_SECONDS,
  };

  const user = await User.findOne({ email });
  if (!user || user.status !== 'ACTIVE') return result;
  if ((await resendWaitSeconds(email, 'PASSWORD_RESET')) > 0) return result;

  await issueVerificationCode(user, 'PASSWORD_RESET');
  return result;
}

/**
 * Bước 2: kiểm tra mã, đặt mật khẩu mới, thu hồi mọi phiên đăng nhập. Không cấp token:
 * người dùng đăng nhập lại bằng mật khẩu mới.
 */
const resetCodeError = (message, extra = {}) =>
  new AppError('VALIDATION_ERROR', message, [{ field: 'body.code', message, ...extra }]);
const resetCodeExpired = () => resetCodeError('Mã đặt lại mật khẩu đã hết hạn hoặc không tồn tại, vui lòng yêu cầu mã mới');

// Kiểm tra mã PASSWORD_RESET (dùng chung cho verify-reset-code và reset-password).
// Mỗi lần kiểm tra đều tính vào giới hạn 5 lần; KHÔNG đánh dấu mã đã dùng. Trả về bản ghi mã.
async function checkResetCode(email, code) {
  const record = await VerificationCode.findOne({ target: email, purpose: 'PASSWORD_RESET', usedAt: null }).sort({
    createdAt: -1,
  });
  if (!record || record.expiresAt <= new Date()) throw resetCodeExpired();

  // Tăng số lần thử TRƯỚC khi so sánh, có điều kiện attempts < 5 (chống đoán mã song song)
  const attempt = await VerificationCode.findOneAndUpdate(
    { _id: record._id, usedAt: null, attempts: { $lt: CODE_MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!attempt) throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng yêu cầu mã mới');

  if (!safeEqual(attempt.codeHash, hashCode(email, code))) {
    const remainingAttempts = CODE_MAX_ATTEMPTS - attempt.attempts;
    if (remainingAttempts <= 0) {
      throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng yêu cầu mã mới');
    }
    throw resetCodeError(`Mã đặt lại mật khẩu không đúng, còn ${remainingAttempts} lần thử`, { remainingAttempts });
  }
  // Mã đúng không tính là lần sai: trả lại lượt vừa trừ (verify-reset-code rồi reset-password
  // đều kiểm tra mã, không được làm khách bị RATE_LIMITED khi đã nhập đúng)
  await VerificationCode.updateOne({ _id: record._id, attempts: { $gt: 0 } }, { $inc: { attempts: -1 } });
  return record;
}

// UC-06 (bước 2a): chỉ kiểm tra mã, để frontend mở trang nhập mật khẩu mới khi mã đúng.
// Mã vẫn còn hiệu lực (không đánh dấu đã dùng); reset-password sẽ kiểm tra lại và dùng mã.
export async function verifyResetCode({ email, code }) {
  await checkResetCode(email, code);
  return { message: 'Mã xác minh hợp lệ, vui lòng đặt mật khẩu mới' };
}

// UC-06 (bước 2b): kiểm tra mã + đổi mật khẩu
export async function resetPassword({ email, code, newPassword }, ctx) {
  const expired = resetCodeExpired;
  const record = await checkResetCode(email, code);

  // Hash trước khi mở transaction (bcrypt chậm, không giữ transaction lâu)
  const passwordHash = await bcrypt.hash(newPassword, bcryptRounds());

  await mongoose.connection.transaction(async (session) => {
    // Đánh dấu mã đã dùng có điều kiện -> 2 request đúng mã cùng lúc chỉ 1 request đổi được mật khẩu
    const consumed = await VerificationCode.findOneAndUpdate(
      { _id: record._id, usedAt: null },
      { $set: { usedAt: new Date() } },
      { session },
    );
    if (!consumed) throw expired();

    const passwordChangedAt = new Date();
    const user = await User.findOneAndUpdate(
      { _id: record.userId, status: 'ACTIVE' },
      // Đổi mật khẩu thành công -> gỡ luôn tạm khoá do đăng nhập sai
      // M32: đặt lại qua email cũng thay luôn mật khẩu tạm của nhân viên
      {
        $set: {
          passwordHash,
          passwordChangedAt,
          failedLoginCount: 0,
          lockedUntil: null,
          mustChangePassword: false,
          tempPasswordExpiresAt: null,
        },
      },
      { new: true, session },
    );
    if (!user) throw expired();

    // Thu hồi mọi refresh token: các thiết bị khác phải đăng nhập lại (UC-06 bước 5)
    const revoked = await Session.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: passwordChangedAt } },
      { session },
    );

    // Audit log: không lưu mật khẩu, mã hay email (mục 16)
    await AuditLog.create(
      [
        {
          actorId: user._id,
          action: 'USER_PASSWORD_RESET',
          entityType: 'User',
          entityId: user._id,
          after: { passwordChangedAt, revokedSessions: revoked.modifiedCount },
          requestId: ctx.requestId,
        },
      ],
      { session },
    );
  });

  return { message: 'Đặt lại mật khẩu thành công, vui lòng đăng nhập lại' };
}

// ===== UC-03: Đăng ký/đăng nhập bằng Google =====

const GOOGLE = 'google';
const googleTokenInvalid = () =>
  new AppError('UNAUTHENTICATED', 'Đăng nhập Google không hợp lệ hoặc đã hết hạn, vui lòng thử lại', [
    { reason: 'GOOGLE_TOKEN_INVALID' },
  ]);
const accountDisabled = () =>
  new AppError('ACCOUNT_LOCKED', 'Tài khoản đã bị khoá, vui lòng liên hệ quản lý', [{ reason: 'ACCOUNT_DISABLED' }]);
const findByGoogleId = (sub) => User.findOne({ authProviders: { $elemMatch: { provider: GOOGLE, providerId: sub } } });

// Tạo hồ sơ khách cho user vừa có tài khoản (mã KHxxxxxx, 0 điểm)
async function createCustomerFor(user, session, storeId = null) {
  const customerCode = await nextCustomerCode(session);
  await Customer.create(
    [{ userId: user._id, storeId, customerCode, fullName: user.fullName, phone: user.phone, createdBy: user._id }],
    { session },
  );
  return customerCode;
}

async function finishGoogleLogin(user, isNewUser, ctx) {
  // Google đã chứng minh danh tính -> đăng nhập được cả khi đang tạm khoá do sai mật khẩu
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  return { tokens: await issueTokens(user, ctx), isNewUser };
}

/**
 * Luồng:
 * 1. Tài khoản Google đã liên kết -> đăng nhập.
 * 2. Email đã có tài khoản (đăng ký bằng Gmail + OTP) -> tự liên kết nếu là @gmail.com
 *    (Google là nhà cung cấp Gmail nên token chứng minh đúng chủ email). Tài khoản chưa nhập OTP
 *    cũng được kích hoạt luôn. Email khác @gmail.com -> yêu cầu đăng nhập bằng mật khẩu.
 * 3. Email chưa có -> tạo ngay User CUSTOMER + thẻ hội viên, không cần SĐT (khách bổ sung sau ở Hồ sơ cá nhân).
 *    Đồng ý điều khoản: bấm "Tiếp tục với Google" là đồng ý (chú thích dưới nút) -> ghi consents làm bằng chứng.
 */
export async function googleLogin({ credential, phone = null, marketingOptIn, storeId }, ctx) {
  if (!isGoogleConfigured()) {
    throw new AppError('INTERNAL_ERROR', 'Đăng nhập Google chưa được cấu hình');
  }

  // Log chẩn đoán (không ghi token, không ghi email đầy đủ); tắt khi chạy test
  const devLog = (...args) => {
    if (process.env.NODE_ENV !== 'test') console.warn(`[auth] Google (${ctx.requestId}):`, ...args)
  };
  devLog(`nhận credential (${credential.length} ký tự)`);

  let profile;
  try {
    profile = await verifyGoogleIdToken(credential);
  } catch (err) {
    devLog('xác minh thất bại:', err?.message); // sai aud, hết hạn, sai chữ ký...
    throw googleTokenInvalid();
  }
  if (!profile?.sub || !profile.email) {
    devLog('token thiếu sub/email');
    throw googleTokenInvalid();
  }
  devLog('token hợp lệ', { emailVerified: profile.emailVerified, domain: profile.email.split('@')[1] });
  if (!profile.emailVerified) {
    throw new AppError('UNAUTHENTICATED', 'Email Google chưa được xác minh', [{ reason: 'GOOGLE_EMAIL_NOT_VERIFIED' }]);
  }
  const email = profile.email.trim().toLowerCase();

  // 1. Đã liên kết
  const linked = await findByGoogleId(profile.sub);
  if (linked) {
    if (linked.status !== 'ACTIVE') throw accountDisabled();
    return finishGoogleLogin(linked, false, ctx);
  }

  // 2. Email đã có tài khoản
  const existing = await User.findOne({ email });
  if (existing) return linkGoogleToExisting(existing, profile, email, ctx);

  // 3. Tạo tài khoản mới ngay (không cần SĐT); có gửi SĐT thì kiểm tra trùng trong quán
  const signup = await resolveSignupStore(storeId);
  if (phone && signup.create) await assertPhoneAvailable(phone, signup.storeId);

  let user;
  try {
    await mongoose.connection.transaction(async (session) => {
      const now = new Date();
      [user] = await User.create(
        [
          {
            fullName: profile.name?.trim() || email.split('@')[0],
            email,
            phone,
            role: ROLES.CUSTOMER,
            status: 'ACTIVE',
            emailVerifiedAt: now, // Google đã xác minh email
            authProviders: [{ provider: GOOGLE, providerId: profile.sub }],
            lastLoginAt: now,
            lastStoreId: signup.storeId,
          },
        ],
        { session },
      );
      const customerCode = signup.create ? await createCustomerFor(user, session, signup.storeId) : null;
      await recordConsents(user._id, { marketingOptIn }, session);
      await AuditLog.create(
        [
          {
            actorId: user._id,
            action: 'USER_REGISTER',
            entityType: 'User',
            entityId: user._id,
            after: { role: user.role, customerCode, provider: GOOGLE, hasPhone: Boolean(phone) },
            requestId: ctx.requestId,
          },
        ],
        { session },
      );
    });
  } catch (err) {
    if (err?.code === 11000) {
      const keys = Object.keys(err.keyPattern || {});
      if (keys.includes('phone')) throw phoneTakenError();
      // 2 request cùng tài khoản Google cùng lúc: request kia đã tạo xong -> đăng nhập luôn
      const created = await findByGoogleId(profile.sub);
      if (created?.status === 'ACTIVE') return finishGoogleLogin(created, false, ctx);
      throw new AppError('DUPLICATE', 'Email đã được đăng ký', [
        { field: 'body.credential', reason: 'EMAIL_TAKEN', message: 'Email đã được đăng ký, vui lòng đăng nhập' },
      ]);
    }
    throw err;
  }

  return { tokens: await issueTokens(user, ctx), isNewUser: true };
}

async function linkGoogleToExisting(existing, profile, email, ctx) {
  if (!email.endsWith('@gmail.com')) {
    throw new AppError('DUPLICATE', 'Email đã có tài khoản, vui lòng đăng nhập bằng mật khẩu', [
      { reason: 'EMAIL_TAKEN', message: 'Email đã có tài khoản, vui lòng đăng nhập bằng mật khẩu' },
    ]);
  }
  if (!['ACTIVE', 'PENDING_VERIFICATION'].includes(existing.status)) throw accountDisabled();
  if (existing.authProviders.some((p) => p.provider === GOOGLE)) {
    // Email này đã gắn một tài khoản Google khác (sub khác)
    throw new AppError('DUPLICATE', 'Tài khoản đã liên kết với một tài khoản Google khác', [
      { reason: 'GOOGLE_ACCOUNT_CONFLICT' },
    ]);
  }

  const wasPending = existing.status === 'PENDING_VERIFICATION';
  let user;
  try {
    await mongoose.connection.transaction(async (session) => {
      const now = new Date();
      user = await User.findOneAndUpdate(
        { _id: existing._id, status: existing.status, 'authProviders.provider': { $ne: GOOGLE } },
        {
          $push: { authProviders: { provider: GOOGLE, providerId: profile.sub } },
          $set: {
            lastLoginAt: now,
            ...(wasPending ? { status: 'ACTIVE', emailVerifiedAt: now } : {}),
          },
        },
        { new: true, session },
      );
      if (!user) throw new AppError('INVALID_STATE', 'Tài khoản vừa thay đổi, vui lòng thử lại');

      const audits = [
        { action: 'USER_GOOGLE_LINK', after: { provider: GOOGLE } },
      ];
      if (wasPending) {
        // Google chứng minh chủ Gmail thay cho mã OTP: vô hiệu mã cũ, tạo hồ sơ khách
        await VerificationCode.deleteMany({ target: email, purpose: 'EMAIL_VERIFY', usedAt: null }, { session });
        const signup = await resolveSignupStore(user.lastStoreId).catch(() => ({ create: false, storeId: null }));
        const customerCode = signup.create ? await createCustomerFor(user, session, signup.storeId) : null;
        audits.unshift({ action: 'USER_REGISTER', after: { role: user.role, customerCode, provider: GOOGLE } });
      }
      await AuditLog.create(
        audits.map((a) => ({ ...a, actorId: user._id, entityType: 'User', entityId: user._id, requestId: ctx.requestId })),
        { session, ordered: true },
      );
    });
  } catch (err) {
    if (err?.code === 11000) {
      const keys = Object.keys(err.keyPattern || {});
      if (keys.includes('phone')) throw phoneTakenError();
      throw new AppError('DUPLICATE', 'Tài khoản Google này đã liên kết với tài khoản khác', [
        { reason: 'GOOGLE_ACCOUNT_CONFLICT' },
      ]);
    }
    throw err;
  }

  return { tokens: await issueTokens(user, ctx), isNewUser: wasPending };
}


// ===== Nhiều quán: khách tham gia / chuyển quán =====

const assertCustomer = (actor) => {
  if (actor.role !== ROLES.CUSTOMER) throw new AppError('FORBIDDEN', 'Chức năng chỉ dành cho khách hàng');
};

async function loadOpenStore(storeId) {
  const store = await Store.findOne({ _id: storeId, status: 'ACTIVE' });
  if (!store) throw new AppError('NOT_FOUND', 'Quán không tồn tại hoặc đang tạm khóa');
  return store;
}

/** Chuyển sang thẻ hội viên ở quán khác: ghi nhớ lastStoreId rồi cấp token mới cho quán đó. */
export function switchStore(actor, storeId, ctx) {
  assertCustomer(actor);
  return runWithStore(null, async () => {
    await loadOpenStore(storeId);
    const membership = await Customer.exists({ userId: actor.id, storeId, status: { $in: ACTIVE_CUSTOMER_STATUSES } });
    if (!membership) {
      throw new AppError('NOT_FOUND', 'Bạn chưa là hội viên của quán này', [{ reason: 'NOT_MEMBER' }]);
    }
    const user = await User.findOneAndUpdate({ _id: actor.id, status: 'ACTIVE' }, { $set: { lastStoreId: storeId } }, { new: true });
    if (!user) throw invalidSession('ACCOUNT_DISABLED');
    return issueTokens(user, ctx, undefined, await currentSessionExpiry(user._id));
  });
}

/**
 * Khách tự tham gia một quán: tạo thẻ hội viên mới (mã KH mới, 0 điểm) ở quán đó rồi chuyển sang quán đó.
 * SĐT không được trùng hồ sơ đang hoạt động trong quán (kể cả hồ sơ nhân viên tạo tại quầy).
 */
export function joinStore(actor, storeId, ctx) {
  assertCustomer(actor);
  return runWithStore(null, async () => {
    const store = await loadOpenStore(storeId);
    const user = await User.findById(actor.id);
    if (!user || user.status !== 'ACTIVE') throw invalidSession('ACCOUNT_DISABLED');
    const already = await Customer.exists({ userId: user._id, storeId: store._id, status: { $in: ACTIVE_CUSTOMER_STATUSES } });
    if (already) {
      throw new AppError('DUPLICATE', 'Bạn đã là hội viên của quán này', [{ reason: 'ALREADY_MEMBER' }]);
    }
    if (!user.phone) {
      const message = 'Vui lòng cập nhật số điện thoại trước khi tham gia quán';
      throw new AppError('VALIDATION_ERROR', message, [{ field: 'phone', message }]);
    }
    await assertPhoneAvailable(user.phone, store._id);

    let updated;
    try {
      await mongoose.connection.transaction(async (session) => {
        const customerCode = await createCustomerFor(user, session, store._id);
        updated = await User.findByIdAndUpdate(user._id, { $set: { lastStoreId: store._id } }, { new: true, session });
        await AuditLog.create(
          [
            {
              actorId: user._id,
              action: 'CUSTOMER_JOIN_STORE',
              entityType: 'Store',
              entityId: store._id,
              storeId: store._id,
              after: { customerCode, storeCode: store.code },
              requestId: ctx.requestId,
            },
          ],
          { session },
        );
      });
    } catch (err) {
      if (err?.code === 11000) {
        const keys = Object.keys(err.keyPattern || {});
        if (keys.includes('phone')) throw phoneTakenError();
        throw new AppError('DUPLICATE', 'Bạn đã là hội viên của quán này', [{ reason: 'ALREADY_MEMBER' }]);
      }
      throw err;
    }
    return issueTokens(updated, ctx, undefined, await currentSessionExpiry(updated._id));
  });
}

// Chuyển / tham gia quán không phải đăng nhập lại: token mới không được sống lâu hơn phiên đang có của user
async function currentSessionExpiry(userId) {
  const latest = await Session.findOne({ userId, revokedAt: null, expiresAt: { $gt: new Date() } }).sort({ expiresAt: -1 }).select('expiresAt');
  return latest?.expiresAt ?? null;
}

/**
 * Đổi mật khẩu khi đang đăng nhập (mọi vai trò; màn quản trị: menu tài khoản → Đổi mật khẩu).
 * Sai mật khẩu hiện tại → 400 (field body.currentPassword). Đổi xong thu hồi MỌI phiên cũ và cấp token mới cho thiết bị đang dùng.
 */
export function changePassword(actor, { currentPassword, newPassword }, ctx) {
  return runWithStore(null, async () => {
    const user = await User.findById(actor.id).select('+passwordHash');
    if (!user || user.status !== 'ACTIVE') throw accountDisabled();
    if (!user.passwordHash) {
      throw new AppError('INVALID_STATE', 'Tài khoản đăng nhập bằng Google chưa có mật khẩu. Hãy dùng "Quên mật khẩu" để tạo mật khẩu.', [
        { reason: 'NO_PASSWORD' },
      ]);
    }
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      const message = 'Mật khẩu hiện tại không đúng';
      throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.currentPassword', message }]);
    }
    if (await bcrypt.compare(newPassword, user.passwordHash)) {
      const message = 'Mật khẩu mới phải khác mật khẩu hiện tại';
      throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.newPassword', message }]);
    }
    const now = new Date();
    const passwordHash = await bcrypt.hash(newPassword, bcryptRounds());
    let updated;
    await mongoose.connection.transaction(async (session) => {
      updated = await User.findByIdAndUpdate(
        user._id,
        { $set: { passwordHash, passwordChangedAt: now, mustChangePassword: false, tempPasswordExpiresAt: null, failedLoginCount: 0 } },
        { new: true, session },
      );
      await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: now } }, { session });
      await AuditLog.create(
        [{ actorId: user._id, action: 'USER_PASSWORD_CHANGE', entityType: 'User', entityId: user._id, requestId: ctx?.requestId ?? null }],
        { session },
      );
    });
    return issueTokens(updated, ctx);
  });
}
