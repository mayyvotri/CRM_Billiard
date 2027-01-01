import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { Store } from '../models/Store.js';
import { User } from '../models/User.js';
import { VerificationCode } from '../models/VerificationCode.js';
import { AppError } from '../utils/AppError.js';
import { FOLDERS, deleteImageSafe, uploadImage, validateImageDataUrl } from '../utils/cloudinary.js';
import { sendPhoneChangeCodeMail } from '../utils/mailer.js';
import { ROLES } from '../utils/permissions.js';
import { maskPhone } from '../utils/phone.js';
import { runWithStore, storeFilter } from '../utils/tenant.js';
import { toMyCustomerDTO } from './me.service.js';
import { updateStore } from './store.service.js';
import { assertUniqueContact } from './user.service.js';

// Hồ sơ cá nhân (UC-07, chốt 16/12/2026): mọi vai trò xem / sửa họ tên, địa chỉ; đổi SĐT phải nhập mã 6 số gửi về email.
// Không cho tự sửa email, vai trò, điểm, mã khách / mã nhân viên, trạng thái.
// Khách: họ tên / địa chỉ / SĐT đồng bộ sang thẻ hội viên ở MỌI quán đã tham gia (users không gắn quán).
// Nhật ký chỉ ghi tên trường đã đổi, không ghi giá trị (không lưu dữ liệu cá nhân trong auditLogs).

const CODE_TTL_MINUTES = 10;
const CODE_MAX_ATTEMPTS = 5;
const CODE_RESEND_COOLDOWN_SECONDS = 60;
const LIVE = ['ACTIVE', 'LOCKED'];

// Hash gắn email + SĐT mới: mã chỉ dùng được cho đúng số đã yêu cầu
const hashCode = (email, phone, code) =>
  crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET).update(`phone-change:${email}:${phone}:${code}`).digest('hex');
const safeEqual = (a, b) => {
  const A = Buffer.from(a);
  const B = Buffer.from(b);
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};

const phoneTaken = () =>
  new AppError('DUPLICATE', 'Số điện thoại đã được dùng cho tài khoản / hồ sơ khác', [
    { field: 'body.phone', reason: 'PHONE_TAKEN', message: 'Số điện thoại đã được dùng cho tài khoản / hồ sơ khác' },
  ]);
const codeError = (message, extra = {}) => new AppError('VALIDATION_ERROR', message, [{ field: 'body.code', message, ...extra }]);

async function loadUser(actor) {
  const user = await User.findById(actor.id).select('+passwordHash');
  if (!user || user.status !== 'ACTIVE') throw new AppError('UNAUTHENTICATED', 'Tài khoản không còn hoạt động');
  return user;
}

// Thẻ hội viên còn hiệu lực của khách ở mọi quán
const membershipsOf = (user) => Customer.find({ userId: user._id, status: { $in: LIVE } });

async function toProfileDTO(user, actor) {
  const storeId = user.role === ROLES.CUSTOMER ? actor.storeId : user.storeId;
  const [store, staff, customer] = await Promise.all([
    storeId ? Store.findById(storeId).select('code name address phone logoUrl').lean() : null,
    [ROLES.BOSS, ROLES.STAFF].includes(user.role) ? StaffProfile.findOne({ userId: user._id }).lean() : null,
    user.role === ROLES.CUSTOMER && actor.customerId ? Customer.findOne({ _id: actor.customerId, userId: user._id }) : null,
  ]);
  return {
    id: user._id.toString(),
    email: user.email ?? null,
    fullName: user.fullName,
    phone: user.phone ?? null,
    address: user.address ?? null,
    avatarUrl: user.avatarUrl ?? null,
    role: user.role,
    hasPassword: Boolean(user.passwordHash),
    googleLinked: (user.authProviders ?? []).some((p) => p.provider === 'GOOGLE'),
    createdAt: user.createdAt.toISOString(),
    store: store
      ? { id: store._id.toString(), code: store.code, name: store.name, address: store.address ?? null, phone: store.phone ?? null, logoUrl: store.logoUrl ?? null }
      : null,
    staff: staff ? { employeeCode: staff.employeeCode, position: staff.position ?? null } : null,
    customer: customer ? toMyCustomerDTO(customer) : null,
  };
}

export function getProfile(actor) {
  return runWithStore(null, async () => toProfileDTO(await loadUser(actor), actor));
}

/** Sửa họ tên / địa chỉ (lưu ngay). Trả hồ sơ mới + changedFields. */
export function updateProfile(actor, input, { requestId } = {}) {
  return runWithStore(null, async () => {
    const user = await loadUser(actor);
    const next = {};
    if (input.fullName !== undefined && input.fullName !== user.fullName) next.fullName = input.fullName;
    if (input.address !== undefined && (input.address || null) !== (user.address ?? null)) next.address = input.address || null;
    const changedFields = Object.keys(next);
    if (changedFields.length) {
      await mongoose.connection.transaction(async (session) => {
        await User.updateOne({ _id: user._id }, { $set: next }, { session });
        if (user.role === ROLES.CUSTOMER) await Customer.updateMany({ userId: user._id, status: { $in: LIVE } }, { $set: next }, { session });
        await AuditLog.create(
          [{ actorId: user._id, action: 'USER_PROFILE_UPDATE', entityType: 'User', entityId: user._id, after: { changedFields }, requestId: requestId ?? null }],
          { session },
        );
      });
      Object.assign(user, next);
    }
    return { profile: await toProfileDTO(user, actor), changedFields };
  });
}

// SĐT mới chưa ai dùng: khách → không trùng hội viên khác ở mọi quán mình tham gia; nhân sự → không trùng tài khoản khác
async function assertPhoneAvailable(user, phone) {
  if (user.role === ROLES.CUSTOMER) {
    const mine = await membershipsOf(user);
    const clash = await Customer.exists({
      storeId: { $in: mine.map((c) => c.storeId ?? null) },
      phone,
      status: { $in: LIVE },
      _id: { $nin: mine.map((c) => c._id) },
    });
    if (clash) throw phoneTaken();
    return;
  }
  try {
    await assertUniqueContact({ phone }, user._id);
  } catch (err) {
    if (err instanceof AppError && err.code === 'DUPLICATE') throw phoneTaken();
    throw err;
  }
}

/** Bước 1 đổi SĐT: kiểm tra trùng → gửi mã 6 số về email tài khoản. */
export function requestPhoneChange(actor, { phone }) {
  return runWithStore(null, async () => {
    const user = await loadUser(actor);
    if (phone === user.phone) {
      const message = 'Số điện thoại mới trùng số hiện tại';
      throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.phone', message }]);
    }
    // Mã xác nhận gửi qua email: không có email thì nhờ quán (nhân viên: Tài khoản nhân viên; khách: chủ quán sửa hồ sơ khách)
    if (!user.email) {
      throw new AppError('INVALID_STATE', 'Tài khoản chưa có email nhận mã, hãy nhờ quán đổi số điện thoại giúp', [{ reason: 'NO_EMAIL' }]);
    }
    await assertPhoneAvailable(user, phone);
    const last = await VerificationCode.findOne({ target: user.email, purpose: 'PHONE_CHANGE' }).sort({ createdAt: -1 });
    const waited = last ? (Date.now() - last.createdAt.getTime()) / 1000 : Infinity;
    if (waited < CODE_RESEND_COOLDOWN_SECONDS) {
      const retryAfter = Math.ceil(CODE_RESEND_COOLDOWN_SECONDS - waited);
      throw new AppError('RATE_LIMITED', `Vui lòng đợi ${retryAfter} giây trước khi yêu cầu mã mới`, [{ retryAfter }]);
    }
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60e3);
    await VerificationCode.deleteMany({ target: user.email, purpose: 'PHONE_CHANGE', usedAt: null });
    const record = await VerificationCode.create({ target: user.email, purpose: 'PHONE_CHANGE', userId: user._id, codeHash: hashCode(user.email, phone, code), expiresAt });
    try {
      await sendPhoneChangeCodeMail(user.email, code, CODE_TTL_MINUTES, maskPhone(phone));
    } catch (err) {
      await VerificationCode.deleteOne({ _id: record._id });
      console.error('[profile] Gửi email mã đổi SĐT thất bại:', err.message);
      throw new AppError('INTERNAL_ERROR', 'Không gửi được email mã xác nhận, vui lòng thử lại sau');
    }
    return { email: user.email, phone, codeExpiresAt: expiresAt.toISOString(), codeExpiresIn: CODE_TTL_MINUTES * 60 };
  });
}

/** Bước 2 đổi SĐT: nhập đúng mã (gắn với đúng SĐT đã yêu cầu) → đổi ở tài khoản + mọi thẻ hội viên. */
export function verifyPhoneChange(actor, { phone, code }, { requestId } = {}) {
  return runWithStore(null, async () => {
    const user = await loadUser(actor);
    const expired = () => codeError('Mã xác nhận đã hết hạn hoặc không tồn tại, vui lòng gửi lại mã');
    const record = await VerificationCode.findOne({ target: user.email, purpose: 'PHONE_CHANGE', usedAt: null }).sort({ createdAt: -1 });
    if (!record || record.expiresAt <= new Date()) throw expired();
    const attempt = await VerificationCode.findOneAndUpdate(
      { _id: record._id, usedAt: null, attempts: { $lt: CODE_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { new: true },
    );
    if (!attempt) throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng gửi lại mã');
    if (!safeEqual(attempt.codeHash, hashCode(user.email, phone, code))) {
      const remainingAttempts = CODE_MAX_ATTEMPTS - attempt.attempts;
      if (remainingAttempts <= 0) throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng gửi lại mã');
      throw codeError(`Mã xác nhận không đúng, còn ${remainingAttempts} lần thử`, { remainingAttempts });
    }
    const consumed = await VerificationCode.findOneAndUpdate({ _id: record._id, usedAt: null }, { $set: { usedAt: new Date() } });
    if (!consumed) throw expired();

    // Kiểm tra lại: trong lúc chờ mã có thể người khác đã dùng số này
    await assertPhoneAvailable(user, phone);
    try {
      await mongoose.connection.transaction(async (session) => {
        await User.updateOne({ _id: user._id }, { $set: { phone } }, { session });
        if (user.role === ROLES.CUSTOMER) await Customer.updateMany({ userId: user._id, status: { $in: LIVE } }, { $set: { phone } }, { session });
        await AuditLog.create(
          [{ actorId: user._id, action: 'USER_PHONE_CHANGE', entityType: 'User', entityId: user._id, after: { changedFields: ['phone'] }, requestId: requestId ?? null }],
          { session },
        );
      });
    } catch (err) {
      if (err?.code === 11000) throw phoneTaken(); // unique {storeId, phone} của customers
      throw err;
    }
    user.phone = phone;
    return toProfileDTO(user, actor);
  });
}

/**
 * Tài khoản chưa có SĐT (mọi vai trò; khách thường do đăng ký bằng Google) cập nhật SĐT lần đầu – bắt buộc trước khi vào app (21/12/2026).
 * Không gửi mã: giao diện đã hỏi lại "Đây có phải số của bạn?".
 * Khách: SĐT dùng để khớp hoá đơn tại quầy (KiotViet) nên không được trùng tài khoản khách khác, cũng không trùng
 * hội viên khác ở các quán khách đã tham gia. Nhân sự / admin: không trùng tài khoản khác.
 * Đã có SĐT thì phải đổi qua mã email (requestPhoneChange / verifyPhoneChange).
 */
export function setInitialPhone(actor, { phone }, { requestId } = {}) {
  return runWithStore(null, async () => {
    const user = await loadUser(actor);
    const alreadySet = () =>
      new AppError('INVALID_STATE', 'Tài khoản đã có số điện thoại, muốn đổi số vui lòng vào Hồ sơ cá nhân', [
        { field: 'body.phone', reason: 'PHONE_ALREADY_SET', message: 'Tài khoản đã có số điện thoại' },
      ]);
    if (user.phone) throw alreadySet();
    const isCustomer = user.role === ROLES.CUSTOMER;
    if (isCustomer && (await User.exists({ _id: { $ne: user._id }, role: ROLES.CUSTOMER, phone }))) throw phoneTaken();
    await assertPhoneAvailable(user, phone);
    try {
      await mongoose.connection.transaction(async (session) => {
        // Có điều kiện phone = null: 2 request cùng lúc chỉ 1 request ghi được
        const updated = await User.updateOne({ _id: user._id, phone: null }, { $set: { phone } }, { session });
        if (updated.modifiedCount !== 1) throw alreadySet();
        if (isCustomer) await Customer.updateMany({ userId: user._id, status: { $in: LIVE } }, { $set: { phone } }, { session });
        await AuditLog.create(
          [{ actorId: user._id, action: 'USER_PHONE_SET', entityType: 'User', entityId: user._id, after: { changedFields: ['phone'] }, requestId: requestId ?? null }],
          { session },
        );
      });
    } catch (err) {
      if (err?.code === 11000) throw phoneTaken(); // unique {storeId, phone} của customers
      throw err;
    }
    user.phone = phone;
    return toProfileDTO(user, actor);
  });
}

// ===================== Ảnh đại diện + logo quán (16/12/2026) =====================
// Ảnh JPG / PNG / WEBP ≤ 2MB lên Cloudinary. Đổi / gỡ thì xoá ảnh cũ trên Cloudinary SAU khi DB đã lưu;
// lưu DB lỗi thì xoá ảnh vừa tải lên (không để ảnh mồ côi).
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Đổi ảnh của 1 document: tải ảnh mới → đổi có điều kiện (đúng publicId cũ, chống 2 request ghi đè nhau) → xoá ảnh cũ.
 * dataUrl null = gỡ ảnh.
 */
async function replaceImage({ Model, id, urlField, idField, folder, dataUrl }) {
  const doc = await Model.findById(id).select(`${urlField} ${idField}`).lean();
  if (!doc) throw new AppError('NOT_FOUND', 'Không tìm thấy dữ liệu');
  const oldPublicId = doc[idField] ?? null;
  let uploaded = null;
  if (dataUrl) {
    validateImageDataUrl(dataUrl, IMAGE_MAX_BYTES);
    uploaded = await uploadImage(dataUrl, folder);
  } else if (!oldPublicId && !doc[urlField]) {
    return { changed: false, url: null };
  }
  const res = await Model.updateOne(
    { _id: id, [idField]: oldPublicId },
    { $set: { [urlField]: uploaded?.url ?? null, [idField]: uploaded?.publicId ?? null } },
  );
  if (!res.matchedCount) {
    if (uploaded) await deleteImageSafe(uploaded.publicId);
    throw new AppError('INVALID_STATE', 'Ảnh vừa được thay đổi ở nơi khác, vui lòng tải lại trang', [{ reason: 'CONCURRENT_UPDATE' }]);
  }
  await deleteImageSafe(oldPublicId);
  return { changed: true, url: uploaded?.url ?? null };
}

/** Đổi / gỡ ảnh đại diện của chính mình (mọi vai trò). Nhật ký không ghi link ảnh (ảnh mặt người = dữ liệu cá nhân). */
export function setAvatar(actor, dataUrl, { requestId } = {}) {
  return runWithStore(null, async () => {
    const user = await loadUser(actor);
    const { changed } = await replaceImage({ Model: User, id: user._id, urlField: 'avatarUrl', idField: 'avatarPublicId', folder: FOLDERS.AVATARS, dataUrl });
    if (changed) {
      await AuditLog.create({ actorId: user._id, action: dataUrl ? 'USER_AVATAR_UPDATE' : 'USER_AVATAR_REMOVE', entityType: 'User', entityId: user._id, requestId: requestId ?? null });
    }
    return toProfileDTO(await User.findById(user._id).select('+passwordHash'), actor);
  });
}

/**
 * Ảnh đại diện của người khác trong quán, cho các màn của chủ quán / nhân viên: { [id]: url }, chỉ gồm người có ảnh.
 * id = tài khoản nội bộ cùng quán, hoặc hồ sơ khách của quán (cần quyền customer.read). Id lạ / quán khác bị bỏ qua.
 */
export async function listAvatars(actor, ids) {
  if (![ROLES.BOSS, ROLES.STAFF].includes(actor.role)) throw new AppError('FORBIDDEN', 'Bạn không có quyền xem');
  const hasPhoto = { avatarUrl: { $type: 'string' } };
  const [staff, customers] = await Promise.all([
    User.find({ _id: { $in: ids }, ...storeFilter(), role: { $in: [ROLES.BOSS, ROLES.STAFF] }, ...hasPhoto }, { avatarUrl: 1 }).lean(),
    actor.permissions.has('customer.read') ? Customer.find({ _id: { $in: ids }, status: { $in: LIVE }, userId: { $ne: null } }, { userId: 1 }).lean() : [],
  ]);
  const accounts = customers.length ? await User.find({ _id: { $in: customers.map((c) => c.userId) }, ...hasPhoto }, { avatarUrl: 1 }).lean() : [];
  const urlOf = new Map(accounts.map((u) => [String(u._id), u.avatarUrl]));
  return Object.fromEntries([
    ...staff.map((u) => [String(u._id), u.avatarUrl]),
    ...customers.filter((c) => urlOf.has(String(c.userId))).map((c) => [String(c._id), urlOf.get(String(c.userId))]),
  ]);
}

/** Đổi / gỡ logo quán của chủ quán (quán của chính tài khoản BOSS). */
export function setStoreLogo(actor, dataUrl, { requestId } = {}) {
  return runWithStore(null, async () => {
    const user = await loadUser(actor);
    if (user.role !== ROLES.BOSS || !user.storeId) throw new AppError('FORBIDDEN', 'Chỉ chủ quán mới đổi được logo quán');
    const store = await Store.findById(user.storeId).select('logoUrl').lean();
    if (!store) throw new AppError('NOT_FOUND', 'Không tìm thấy quán');
    const { changed, url } = await replaceImage({ Model: Store, id: user.storeId, urlField: 'logoUrl', idField: 'logoPublicId', folder: FOLDERS.STORE_LOGOS, dataUrl });
    if (changed) {
      await AuditLog.create({
        actorId: user._id,
        action: dataUrl ? 'STORE_LOGO_UPDATE' : 'STORE_LOGO_REMOVE',
        entityType: 'Store',
        entityId: user.storeId,
        storeId: user.storeId,
        before: { logoUrl: store.logoUrl ?? null },
        after: { logoUrl: url },
        requestId: requestId ?? null,
      });
    }
    return toProfileDTO(await User.findById(user._id).select('+passwordHash'), actor);
  });
}

/**
 * Chủ quán sửa thông tin quán của mình: tên, địa chỉ, SĐT (dùng chung updateStore: audit STORE_UPDATE before/after).
 * Địa chỉ rỗng → null. Trả hồ sơ mới + changed.
 */
export function updateMyStore(actor, input, { requestId } = {}) {
  return runWithStore(null, async () => {
    const user = await loadUser(actor);
    if (user.role !== ROLES.BOSS || !user.storeId) throw new AppError('FORBIDDEN', 'Chỉ chủ quán mới sửa được thông tin quán');
    const patch = { ...input };
    if ('address' in patch) patch.address = patch.address || null;
    const { changed } = await updateStore(user.storeId, patch, { actor: { id: user._id }, requestId: requestId ?? null });
    return { profile: await toProfileDTO(user, actor), changed };
  });
}
