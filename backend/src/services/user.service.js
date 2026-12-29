import crypto from 'node:crypto';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import ExcelJS from 'exceljs';
import { User } from '../models/User.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { Session } from '../models/Session.js';
import { Attendance } from '../models/Attendance.js';
import { Shift } from '../models/Shift.js';
import { Setting } from '../models/Setting.js';
import { Store } from '../models/Store.js';
import { AuditLog } from '../models/AuditLog.js';
import { AppError } from '../utils/AppError.js';
import { sendStaffCredentialsMail } from '../utils/mailer.js';
import { staffTypeOf,
  BOSS_EXCLUSIVE,
  PERMISSION_GROUPS,
  ROLE_PERMISSIONS,
  ROLE_TEMPLATES,
  ROLES,
  diffPermissions,
  resolvePermissions,
} from '../utils/permissions.js';
import { SECURITY_POLICY_KEY, getSecurityPolicy } from './auth.service.js';
import { MAX_OPEN_HOURS } from './attendance.service.js';
import { holdShifts, notifyHeldShifts, notifyRestoredShifts, restoreShifts } from './roster.service.js';
import { cancelSwapsOf } from './shiftSwap.service.js';

// M32 – UC-08 Quản lý tài khoản nhân viên và phân quyền, UC-09 Khóa / mở khóa tài khoản.
// Chỉ thao tác trên user role STAFF / BOSS; khách hàng (CUSTOMER) không hiện ở đây.

const INTERNAL_ROLES = [ROLES.STAFF, ROLES.BOSS];

// Quyền đánh dấu "quản lý": tài khoản có 1 trong các quyền này nằm ngoài phạm vi của quản lý khác
const MANAGER_PERMISSIONS = ['shift.manage', 'staff.manage', 'user.manage'];

/** Quản lý (staff.manage, không có user.manage): chỉ quản lý tài khoản nhân viên thường (23/12/2026). */
export const isLimitedManager = (actor) =>
  actor?.role === ROLES.STAFF && !actor.permissions?.has?.('user.manage') && !!actor.permissions?.has?.('staff.manage');

// Phạm vi tài khoản mà người đang thao tác được quản lý (nhiều quán, 14/12/2026):
// - ADMIN: tài khoản chủ quán (BOSS) của mọi quán.
// - Chủ quán (hoặc nhân viên được cấp user.manage): BOSS / STAFF trong quán của mình.
// - Quản lý (staff.manage): STAFF trong quán, trừ chính mình và tài khoản có quyền quản lý (quản lý khác).
function scopeOf(actor) {
  if (actor?.role === ROLES.ADMIN) return { role: { $in: [ROLES.BOSS] } };
  if (isLimitedManager(actor)) {
    return {
      role: ROLES.STAFF,
      _id: { $ne: new mongoose.Types.ObjectId(actor.id) },
      permissions: { $nin: MANAGER_PERMISSIONS },
      ...(actor.storeId ? { storeId: new mongoose.Types.ObjectId(actor.storeId) } : {}),
    };
  }
  return {
    role: { $in: INTERNAL_ROLES },
    ...(actor?.storeId ? { storeId: new mongoose.Types.ObjectId(actor.storeId) } : {}),
  };
}
const TEMP_PASSWORD_HOURS = 24; // mật khẩu tạm (chủ quán / tự đặt) hết hạn sau 24h (UC-08)
const LOGIN_OTP_MINUTES = 10; // mã OTP đăng nhập lần đầu của nhân viên hết hạn sau 10 phút (27/12/2026)
const ONLINE_WINDOW_MS = 2 * 3600e3; // có phiên được cấp/làm mới trong 2h gần nhất = đang trực tuyến
const bcryptRounds = () => Number(process.env.BCRYPT_ROUNDS) || 12;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ===================== Tiện ích =====================

// Mật khẩu tạm 12 ký tự, thoả quy tắc mật khẩu (chữ in hoa đầu, có số, có ký tự đặc biệt)
export function generateTempPassword() {
  const pick = (chars) => chars[crypto.randomInt(chars.length)];
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const special = '@#!$%&*';
  const rest = [pick(lower), pick(lower), pick(digits), pick(digits), pick(special)];
  const pool = upper + lower + digits;
  while (rest.length < 11) rest.push(pick(pool));
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return pick(upper) + rest.join('');
}

// Mã OTP 6 số cho nhân viên đăng nhập lần đầu hoặc được cấp lại: quản lý đưa mã QR, nhân viên quét thấy mã
const generateLoginOtp = () => crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');

/**
 * DB cũ còn index "email_1" unique cho cả tài khoản không có email -> chỉ chứa được 1 tài khoản không email.
 * Tạo index mới trước, gỡ index cũ sau nên email không lúc nào mất ràng buộc không trùng. DB đã đúng thì không làm gì.
 */
export async function allowAccountsWithoutEmail() {
  const indexes = await User.collection.indexes();
  if (!indexes.some((i) => i.name === 'email_1' && !i.partialFilterExpression)) return;
  await User.collection.createIndex({ email: 1 }, { name: 'email_unique_when_set', unique: true, partialFilterExpression: { email: { $gt: '' } } });
  await User.collection.dropIndex('email_1').catch((err) => {
    if (err?.codeName !== 'IndexNotFound') throw err; // request khác vừa gỡ xong
  });
}

// Mã nhân viên tăng dần NV-0001, NV-0002... bằng bộ đếm nguyên tử (collection counters)
export async function nextEmployeeCode(session) {
  const counter = await mongoose.connection.db
    .collection('counters')
    .findOneAndUpdate({ _id: 'employeeCode' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
  return 'NV-' + String(counter.seq).padStart(4, '0');
}

const effectivePermissions = (user) =>
  [...resolvePermissions(user.role, user.permissions, user.revokedPermissions)].sort();

// Quyền "CHỈ BOSS" không cấp được cho STAFF (TC-M32-23)
function assertStaffPermissionsAllowed(role, permissions) {
  if (role !== ROLES.STAFF) return;
  const forbidden = permissions.filter((p) => BOSS_EXCLUSIVE.includes(p));
  if (forbidden.length) {
    const message = `Quyền chỉ dành cho Boss, không cấp được cho nhân viên: ${forbidden.join(', ')}`;
    throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.permissions', message, forbidden }]);
  }
}

// Dùng cho tài khoản nội bộ. SĐT chỉ cần không trùng tài khoản nội bộ khác: nhân viên cũng là khách,
// dùng chung 1 số cho thẻ tích điểm (27/12/2026). Email thì không trùng với bất kỳ tài khoản nào.
export async function assertUniqueContact({ email, phone }, excludeId = null) {
  const notSelf = excludeId ? { _id: { $ne: excludeId } } : {};
  if (email && (await User.exists({ email, ...notSelf }))) {
    throw new AppError('DUPLICATE', 'Email đã được dùng cho tài khoản khác', [
      { field: 'body.email', message: 'Email đã được dùng cho tài khoản khác' },
    ]);
  }
  if (phone && (await User.exists({ phone, role: { $ne: ROLES.CUSTOMER }, ...notSelf }))) {
    throw new AppError('DUPLICATE', 'Số điện thoại đã được dùng cho tài khoản khác', [
      { field: 'body.phone', message: 'Số điện thoại đã được dùng cho tài khoản khác' },
    ]);
  }
}

const isDuplicateKey = (err) => err?.code === 11000;

async function loadStaff(id, actor) {
  // $and: phạm vi của quản lý cũng lọc theo _id (trừ chính mình), không được ghi đè lẫn nhau
  const user = await User.findOne({ $and: [{ _id: id }, scopeOf(actor)] });
  if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy tài khoản nhân viên');
  const profile = await StaffProfile.findOne({ userId: user._id });
  return { user, profile };
}

/** Ai đang trực ca: nhân viên đã chấm công vào ca, chưa tan ca (quá 16 tiếng = quên tan ca); hoặc quầy đang mở ca thu ngân. */
async function onShiftIds(userIds, now = new Date()) {
  const [clocked, shifts] = await Promise.all([
    Attendance.distinct('userId', { userId: { $in: userIds }, status: 'OPEN', checkInAt: { $gte: new Date(now.getTime() - MAX_OPEN_HOURS * 3600e3) } }),
    Shift.find({ status: 'OPEN', staffIds: { $in: userIds } }, { staffIds: 1 }).lean(),
  ]);
  return new Set([...clocked, ...shifts.flatMap((s) => s.staffIds)].map(String));
}

// Ngữ cảnh hiển thị trạng thái: ai đang trực ca, ai có phiên đang hoạt động, phiên gần nhất của từng người
async function presenceContext(userIds) {
  const now = new Date();
  const [onShift, online, lastSessions] = await Promise.all([
    onShiftIds(userIds, now),
    Session.distinct('userId', {
      userId: { $in: userIds },
      revokedAt: null,
      expiresAt: { $gt: now },
      createdAt: { $gte: new Date(now.getTime() - ONLINE_WINDOW_MS) },
    }),
    Session.aggregate([
      { $match: { userId: { $in: userIds } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: '$userId', ip: { $first: '$ip' }, userAgent: { $first: '$userAgent' }, at: { $first: '$createdAt' } } },
    ]),
  ]);
  return {
    onShift,
    online: new Set(online.map(String)),
    lastSession: new Map(lastSessions.map((s) => [String(s._id), s])),
  };
}

// Thiết bị rút gọn từ User-Agent để hiển thị ("Chrome · macOS")
function describeDevice(userAgent) {
  if (!userAgent) return null;
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Chrome\//.test(userAgent)
      ? 'Chrome'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : null;
  const os = /iPad/.test(userAgent)
    ? 'iPad'
    : /iPhone/.test(userAgent)
      ? 'iPhone'
      : /Android/.test(userAgent)
        ? 'Android'
        : /Mac OS X/.test(userAgent)
          ? 'macOS'
          : /Windows/.test(userAgent)
            ? 'Windows'
            : null;
  const parts = [browser, os].filter(Boolean);
  return parts.length ? parts.join(' · ') : userAgent.slice(0, 60);
}

// ===================== DTO =====================

// Chỉ trả các trường giao diện cần; không bao giờ trả passwordHash.
export function toStaffDTO(user, profile, presence, viewer) {
  const id = user._id.toString();
  const template = profile?.template ?? user.role;
  const last = presence?.lastSession.get(id);
  let state = 'OFFLINE';
  if (user.status === 'LOCKED' || user.status === 'INACTIVE') state = 'LOCKED';
  else if (presence?.onShift.has(id)) state = 'ON_SHIFT';
  else if (presence?.online.has(id)) state = 'ONLINE';

  return {
    id,
    employeeCode: profile?.employeeCode ?? null,
    fullName: user.fullName,
    email: user.email ?? null,
    phone: user.phone,
    role: user.role,
    template,
    templateLabel: ROLE_TEMPLATES[template]?.label ?? template,
    position: profile?.position ?? null,
    // COUNTER = tài khoản quầy, EMPLOYEE = nhân viên (chỉ STAFF). Ma trận quyền vẫn hiện quyền đã cấp;
    // tài khoản EMPLOYEE không dùng được quyền quầy (utils/permissions.js)
    staffType: staffTypeOf(user),
    // Máy chấm công đã gắn (không trả mã máy): null = chưa gắn, lần chấm sau sẽ gắn máy đó
    attendanceDevice: user.attendanceDevice?.hash ? { label: user.attendanceDevice.label ?? null, boundAt: user.attendanceDevice.boundAt?.toISOString() ?? null } : null,
    permissions: effectivePermissions(user),
    extraPermissions: [...(user.permissions ?? [])].sort(),
    revokedPermissions: [...(user.revokedPermissions ?? [])].sort(),
    status: user.status,
    presence: state,
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    lastLogin: last ? { ip: last.ip ?? null, device: describeDevice(last.userAgent) } : null,
    lockReason: user.lockReason ?? null,
    lockedAt: user.lockedAt ? user.lockedAt.toISOString() : null,
    mustChangePassword: Boolean(user.mustChangePassword),
    tempPasswordExpiresAt: user.tempPasswordExpiresAt ? user.tempPasswordExpiresAt.toISOString() : null,
    isSelf: viewer ? viewer.id === id : false,
    createdAt: user.createdAt.toISOString(),
  };
}

async function toDTOs(users, viewer) {
  const ids = users.map((u) => u._id);
  const storeIds = [...new Set(users.map((u) => u.storeId).filter(Boolean).map(String))];
  const [profiles, presence, stores] = await Promise.all([
    StaffProfile.find({ userId: { $in: ids } }).lean(),
    presenceContext(ids),
    storeIds.length ? Store.find({ _id: { $in: storeIds } }, { code: 1, name: 1, status: 1 }).lean() : [],
  ]);
  const byUser = new Map(profiles.map((p) => [String(p.userId), p]));
  const byStore = new Map(stores.map((s) => [String(s._id), s]));
  return users.map((u) => {
    const s = u.storeId ? byStore.get(String(u.storeId)) : null;
    return {
      ...toStaffDTO(u, byUser.get(String(u._id)), presence, viewer),
      // Quán của tài khoản (Admin xem danh sách chủ quán cần biết chủ quán nào của quán nào)
      store: s ? { id: String(s._id), code: s.code, name: s.name, status: s.status } : null,
    };
  });
}

async function oneDTO(user, viewer) {
  const [dto] = await toDTOs([user], viewer);
  return dto;
}

// ===================== Danh mục quyền =====================

export function getPermissionCatalog() {
  return {
    groups: PERMISSION_GROUPS.map((g) => ({
      ...g,
      permissions: g.permissions.map((p) => ({ ...p, flag: p.flag ?? null, bossOnly: BOSS_EXCLUSIVE.includes(p.key) })),
    })),
    templates: Object.entries(ROLE_TEMPLATES).map(([key, t]) => ({
      key,
      label: t.label,
      role: t.role,
      permissions: [...t.permissions].sort(),
    })),
    bossExclusive: [...BOSS_EXCLUSIVE],
  };
}

// ===================== Danh sách (UC-08) =====================

// Pipeline lọc dùng chung cho danh sách và xuất Excel
function filterPipeline({ q, template, status }, actor) {
  const stages = [
    { $match: scopeOf(actor) },
    { $lookup: { from: 'staffProfiles', localField: '_id', foreignField: 'userId', as: 'profile' } },
    { $addFields: { profile: { $first: '$profile' } } },
    {
      $addFields: {
        template: { $ifNull: ['$profile.template', '$role'] },
        employeeCode: '$profile.employeeCode',
      },
    },
  ];
  const match = {};
  if (q) {
    const re = new RegExp(escapeRegex(q.replace(/^#/, '')), 'i');
    const digits = q.replace(/\D/g, '');
    match.$or = [{ fullName: re }, { email: re }, { employeeCode: re }];
    if (digits.length >= 3) match.$or.push({ phone: new RegExp(escapeRegex(digits)) });
  }
  if (template) match.template = template;
  if (status) match.status = status === 'LOCKED' ? { $in: ['LOCKED', 'INACTIVE'] } : 'ACTIVE';
  if (Object.keys(match).length) stages.push({ $match: match });
  return stages;
}

const SORTS = {
  '-createdAt': { createdAt: -1 },
  createdAt: { createdAt: 1 },
  fullName: { fullName: 1 },
  '-fullName': { fullName: -1 },
  employeeCode: { employeeCode: 1 },
  '-employeeCode': { employeeCode: -1 },
  '-lastLoginAt': { lastLoginAt: -1 },
};

// Số liệu KPI + chip lọc nhanh: tính trên TOÀN BỘ nhân sự, không phụ thuộc bộ lọc đang chọn
async function summary(actor) {
  const vnMonthStart = (() => {
    const vn = new Date(Date.now() + 7 * 3600e3);
    return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - 7 * 3600e3);
  })();
  const [counts] = await User.aggregate([
    ...filterPipeline({}, actor),
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        active: { $sum: { $cond: [{ $eq: ['$status', 'ACTIVE'] }, 1, 0] } },
        locked: { $sum: { $cond: [{ $in: ['$status', ['LOCKED', 'INACTIVE']] }, 1, 0] } },
        boss: { $sum: { $cond: [{ $eq: ['$template', 'BOSS'] }, 1, 0] } },
        staff: { $sum: { $cond: [{ $eq: ['$template', 'STAFF'] }, 1, 0] } },
        manager: { $sum: { $cond: [{ $eq: ['$template', 'MANAGER'] }, 1, 0] } },
        newThisMonth: { $sum: { $cond: [{ $gte: ['$createdAt', vnMonthStart] }, 1, 0] } },
        ids: { $push: '$_id' },
      },
    },
  ]);
  if (!counts) {
    return { total: 0, active: 0, locked: 0, onShift: 0, newThisMonth: 0, byTemplate: { BOSS: 0, STAFF: 0, MANAGER: 0 } };
  }
  const idSet = new Set(counts.ids.map(String));
  const onShift = [...(await onShiftIds(counts.ids))].filter((id) => idSet.has(id)); // ca thu ngân có thể có người ngoài phạm vi
  return {
    total: counts.total,
    active: counts.active,
    locked: counts.locked,
    onShift: onShift.length,
    newThisMonth: counts.newThisMonth,
    byTemplate: { BOSS: counts.boss, STAFF: counts.staff, MANAGER: counts.manager },
  };
}

export async function listUsers({ page, limit, sort, ...filters }, viewer) {
  const [result] = await User.aggregate([
    ...filterPipeline(filters, viewer),
    {
      $facet: {
        items: [{ $sort: { ...SORTS[sort], _id: 1 } }, { $skip: (page - 1) * limit }, { $limit: limit }, { $project: { _id: 1 } }],
        total: [{ $count: 'n' }],
      },
    },
  ]);
  const ids = result.items.map((i) => i._id);
  const users = await User.find({ _id: { $in: ids } });
  const order = new Map(ids.map((id, i) => [String(id), i]));
  users.sort((a, b) => order.get(String(a._id)) - order.get(String(b._id)));

  const [items, stats, policy] = await Promise.all([toDTOs(users, viewer), summary(viewer), getSecurityPolicy()]);
  return {
    items,
    meta: { page, limit, total: result.total[0]?.n ?? 0, summary: stats, securityPolicy: policy },
  };
}

export async function getUser(id, viewer) {
  const { user } = await loadStaff(id, viewer);
  return oneDTO(user, viewer);
}

// ===================== Tạo tài khoản (UC-08) =====================

export const tempPasswordExpiry = (now, isOtp) => new Date(now.getTime() + (isOtp ? LOGIN_OTP_MINUTES * 60e3 : TEMP_PASSWORD_HOURS * 3600e3));

async function deliverCredentials(user, employeeCode, tempPassword, { mustChange, isReset }) {
  try {
    await sendStaffCredentialsMail(user.email, {
      fullName: user.fullName,
      employeeCode,
      tempPassword,
      expiresHours: TEMP_PASSWORD_HOURS,
      mustChange,
      isReset,
    });
    return true;
  } catch (err) {
    // Không rollback tài khoản: Boss vẫn thấy mật khẩu tạm trên màn hình và gửi lại bằng "Cấp mật khẩu tạm"
    console.error('[users] Gửi email thông tin đăng nhập thất bại:', err.message);
    return false;
  }
}

/**
 * Tạo User + StaffProfile trong 1 transaction, ghi audit. Mật khẩu tạm chỉ trả về 1 lần.
 * Không gửi tempPassword -> mã OTP 6 số, 10 phút, luôn bắt đổi mật khẩu, không gửi email (nhân viên quét mã QR).
 * @returns {{ user: object, tempPassword: string, credentialsSent: boolean }}
 */
export async function createUser(input, { actor, requestId }) {
  // Nhiều quán: chủ quán do Admin tạo cùng lúc mở quán (POST /stores); ở đây chỉ tạo nhân viên trong quán
  if (actor.role === ROLES.ADMIN) {
    throw new AppError('INVALID_STATE', 'Tài khoản chủ quán được tạo khi mở quán mới (màn Quản lý quán)', [{ reason: 'USE_STORE_API' }]);
  }
  if (input.template === 'BOSS') {
    const message = 'Chỉ quản trị hệ thống mới tạo được tài khoản chủ quán';
    throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.template', message }]);
  }
  const tpl = ROLE_TEMPLATES[input.template];
  const role = tpl.role;
  const desired = input.permissions ?? tpl.permissions;
  assertStaffPermissionsAllowed(role, desired);
  // Quản lý: chỉ tạo tài khoản nhân viên thường, không cấp thêm quyền ngoài bộ mặc định
  if (isLimitedManager(actor)) {
    const extra = desired.filter((p) => !ROLE_TEMPLATES.STAFF.permissions.includes(p));
    if (input.template !== 'STAFF' || extra.length) {
      throw new AppError('FORBIDDEN', 'Quản lý chỉ tạo được tài khoản nhân viên thường (không tạo quản lý, không cấp thêm quyền). Hãy nhờ chủ quán.');
    }
  }
  // BOSS luôn đủ quyền: không lưu quyền cấp thêm / thu hồi
  const perms = role === ROLES.BOSS ? { permissions: [], revokedPermissions: [] } : diffPermissions(role, desired);

  await assertUniqueContact(input);

  if (!input.email) await allowAccountsWithoutEmail();

  const isOtp = !input.tempPassword;
  const tempPassword = input.tempPassword ?? generateLoginOtp();
  const mustChange = isOtp || input.requirePasswordChange;
  const passwordHash = await bcrypt.hash(tempPassword, bcryptRounds());
  const now = new Date();

  let user;
  let profile;
  try {
    await mongoose.connection.transaction(async (session) => {
      const employeeCode = await nextEmployeeCode(session);
      [user] = await User.create(
        [
          {
            fullName: input.fullName,
            email: input.email,
            phone: input.phone,
            passwordHash,
            role,
            ...perms,
            staffType: role === ROLES.STAFF ? input.staffType : null,
            // Nhân viên thuộc quán của người tạo
            storeId: actor.storeId ?? null,
            status: 'ACTIVE',
            emailVerifiedAt: input.email ? now : null, // email công việc do Boss cấp, không qua bước OTP
            mustChangePassword: mustChange,
            tempPasswordExpiresAt: mustChange ? tempPasswordExpiry(now, isOtp) : null,
          },
        ],
        { session },
      );
      [profile] = await StaffProfile.create(
        [{ userId: user._id, storeId: actor.storeId ?? null, employeeCode, template: input.template, position: input.position ?? null, createdBy: actor.id }],
        { session },
      );
      // Audit: không lưu email/SĐT/mật khẩu (mục 16)
      await AuditLog.create(
        [
          {
            actorId: actor.id,
            action: 'USER_CREATE',
            entityType: 'User',
            entityId: user._id,
            after: { employeeCode, role, template: input.template, staffType: staffTypeOf(user), permissions: effectivePermissions(user) },
            requestId,
          },
        ],
        { session },
      );
    });
  } catch (err) {
    if (isDuplicateKey(err)) throw new AppError('DUPLICATE', 'Email hoặc số điện thoại đã được dùng cho tài khoản khác');
    throw err;
  }

  const credentialsSent = !isOtp && user.email && input.sendCredentials
    ? await deliverCredentials(user, profile.employeeCode, tempPassword, { mustChange, isReset: false })
    : false;

  return { user: await oneDTO(user, actor), tempPassword, credentialsSent };
}

// ===================== Sửa hồ sơ =====================

export async function updateUser(id, input, { actor, requestId }) {
  const { user, profile } = await loadStaff(id, actor);
  await assertUniqueContact({ phone: input.phone }, user._id);

  const changedFields = [];
  if (input.fullName !== undefined && input.fullName !== user.fullName) changedFields.push('fullName');
  if (input.phone !== undefined && input.phone !== user.phone) changedFields.push('phone');
  const positionChanged = input.position !== undefined && (input.position || null) !== (profile?.position ?? null);
  if (positionChanged) changedFields.push('position');
  // Loại tài khoản (chỉ nhân viên): đổi → đăng xuất mọi phiên để lần đăng nhập sau vào đúng dashboard
  const staffTypeChanged = input.staffType !== undefined && user.role === ROLES.STAFF && input.staffType !== staffTypeOf(user);
  if (input.staffType !== undefined && user.role !== ROLES.STAFF) {
    const message = 'Chỉ tài khoản nhân viên mới có loại tài khoản';
    throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.staffType', message }]);
  }
  if (staffTypeChanged) changedFields.push('staffType');
  if (!changedFields.length) return { user: await oneDTO(user, actor), changed: false };

  const before = { position: profile?.position ?? null, staffType: staffTypeOf(user) };
  try {
    await mongoose.connection.transaction(async (session) => {
      const set = {};
      if (changedFields.includes('fullName')) set.fullName = input.fullName;
      if (changedFields.includes('phone')) set.phone = input.phone;
      if (staffTypeChanged) set.staffType = input.staffType;
      if (Object.keys(set).length) await User.updateOne({ _id: user._id }, { $set: set }, { session });
      if (staffTypeChanged) {
        await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date(), revokeReason: 'STAFF_TYPE_CHANGED' } }, { session });
      }
      if (positionChanged && profile) {
        await StaffProfile.updateOne({ _id: profile._id }, { $set: { position: input.position || null } }, { session });
      }
      await AuditLog.create(
        [
          {
            actorId: actor.id,
            action: 'USER_UPDATE',
            entityType: 'User',
            entityId: user._id,
            // Không ghi giá trị họ tên / SĐT, chỉ ghi trường nào đổi
            before: { ...before, changedFields },
            after: {
              position: positionChanged ? input.position || null : before.position,
              staffType: staffTypeChanged ? input.staffType : before.staffType,
              changedFields,
            },
            requestId,
          },
        ],
        { session },
      );
    });
  } catch (err) {
    if (isDuplicateKey(err)) throw new AppError('DUPLICATE', 'Số điện thoại đã được dùng cho tài khoản khác');
    throw err;
  }

  return { user: await oneDTO(await User.findById(user._id), actor), changed: true };
}

// ===================== Phân quyền (UC-08) =====================

export async function updatePermissions(id, { permissions, template }, { actor, requestId }) {
  const { user, profile } = await loadStaff(id, actor);
  if (user.role === ROLES.BOSS) {
    throw new AppError('INVALID_STATE', 'Tài khoản BOSS luôn có toàn quyền, không chỉnh ma trận quyền', [{ reason: 'BOSS_FULL_ACCESS' }]);
  }
  assertStaffPermissionsAllowed(user.role, permissions);

  const before = effectivePermissions(user);
  const next = diffPermissions(user.role, permissions);
  const after = [...resolvePermissions(user.role, next.permissions, next.revokedPermissions)].sort();
  const templateChanged = template && profile && profile.template !== template;
  if (before.join() === after.join() && !templateChanged) {
    return { user: await oneDTO(user, actor), changed: false };
  }

  await mongoose.connection.transaction(async (session) => {
    await User.updateOne({ _id: user._id }, { $set: next }, { session });
    if (templateChanged) await StaffProfile.updateOne({ _id: profile._id }, { $set: { template } }, { session });
    await AuditLog.create(
      [
        {
          actorId: actor.id,
          action: 'USER_PERMISSIONS_UPDATE',
          entityType: 'User',
          entityId: user._id,
          before: { permissions: before, template: profile?.template ?? null },
          after: { permissions: after, template: templateChanged ? template : (profile?.template ?? null) },
          requestId,
        },
      ],
      { session },
    );
  });

  return { user: await oneDTO(await User.findById(user._id), actor), changed: true };
}

// ===================== Khóa / mở khóa (UC-09) =====================

export async function updateStatus(id, { status, reason }, { actor, requestId }) {
  if (String(id) === String(actor.id)) {
    throw new AppError('INVALID_STATE', 'Bạn không thể tự khóa tài khoản của chính mình', [{ reason: 'SELF_LOCK' }]);
  }
  const { user } = await loadStaff(id, actor);
  // Chủ quán cũ đã bị thay (đổi chủ quán): khoá vĩnh viễn, không mở lại
  if (status === 'ACTIVE' && user.status === 'INACTIVE') {
    throw new AppError('INVALID_STATE', 'Tài khoản đã ngừng hoạt động vĩnh viễn (đã đổi chủ quán), không thể mở khoá', [{ reason: 'ACCOUNT_RETIRED' }]);
  }
  const currentlyLocked = ['LOCKED', 'INACTIVE'].includes(user.status);
  if ((status === 'LOCKED' && currentlyLocked) || (status === 'ACTIVE' && user.status === 'ACTIVE')) {
    // Đặc tả UC-09: tài khoản đã ở trạng thái đích -> báo không có thay đổi
    return { user: await oneDTO(user, actor), changed: false, revokedSessions: 0 };
  }

  const now = new Date();
  let revokedSessions = 0;
  let held = []; // khoá: các ca sắp tới đã gỡ
  let back = { restored: [], lost: [] }; // mở khoá: ca trả lại / đã có người khác nhận
  await mongoose.connection.transaction(async (session) => {
    // Update có điều kiện theo trạng thái cũ: 2 Boss bấm cùng lúc chỉ 1 người đổi được
    const updated =
      status === 'LOCKED'
        ? await User.findOneAndUpdate(
            { _id: user._id, status: user.status },
            { $set: { status: 'LOCKED', lockReason: reason, lockedAt: now, lockedBy: actor.id } },
            { session },
          )
        : await User.findOneAndUpdate(
            { _id: user._id, status: user.status },
            { $set: { status: 'ACTIVE', lockReason: null, lockedAt: null, lockedBy: null, failedLoginCount: 0, lockedUntil: null } },
            { session },
          );
    if (!updated) throw new AppError('INVALID_STATE', 'Trạng thái tài khoản vừa thay đổi, vui lòng tải lại', [{ reason: 'CONCURRENT_UPDATE' }]);

    if (status === 'LOCKED') {
      // UC-09 bước 4: thu hồi ngay mọi phiên đăng nhập (POS, app, web)
      const res = await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: now } }, { session });
      revokedSessions = res.modifiedCount;
      if (user.role === ROLES.STAFF) held = await holdShifts(user._id, session, now);
    } else if (user.role === ROLES.STAFF) {
      back = await restoreShifts(user._id, session, now, { canWork: staffTypeOf(user) !== 'COUNTER' });
    }
    await AuditLog.create(
      [
        {
          actorId: actor.id,
          action: status === 'LOCKED' ? 'USER_LOCK' : 'USER_UNLOCK',
          entityType: 'User',
          entityId: user._id,
          before: { status: user.status },
          after: { status, revokedSessions, ...(status === 'LOCKED' ? { heldShifts: held.length } : { restoredShifts: back.restored.length, lostShifts: back.lost.length }) },
          reason: reason ?? null,
          requestId,
        },
      ],
      { session },
    );
  });

  if (status === 'LOCKED' && user.role === ROLES.STAFF) {
    await notifyHeldShifts(user._id, held);
    await cancelSwapsOf(user._id);
  } else await notifyRestoredShifts(user._id, back);

  return {
    user: await oneDTO(await User.findById(user._id), actor), changed: true, revokedSessions,
    heldShifts: held.length, restoredShifts: back.restored.length, lostShifts: back.lost.length,
  };
}

// ===================== Cấp lại mật khẩu tạm =====================

// Nhân viên: mã OTP 6 số, 10 phút, luôn bắt đổi mật khẩu (hiện mã QR). Chủ quán: mật khẩu tạm 24h, gửi email.
export async function resetTempPassword(id, { requirePasswordChange, sendCredentials }, { actor, requestId }) {
  if (String(id) === String(actor.id)) {
    throw new AppError('INVALID_STATE', 'Hãy đổi mật khẩu của bạn ở trang Tài khoản của tôi', [{ reason: 'SELF_RESET' }]);
  }
  const { user, profile } = await loadStaff(id, actor);
  if (user.status !== 'ACTIVE') {
    throw new AppError('INVALID_STATE', 'Tài khoản đang bị khóa, hãy mở khóa trước khi cấp mật khẩu tạm', [{ reason: 'ACCOUNT_LOCKED' }]);
  }

  const isOtp = user.role === ROLES.STAFF;
  if (isOtp && !user.phone) {
    throw new AppError('INVALID_STATE', 'Nhân viên chưa có số điện thoại để đăng nhập, hãy bổ sung số điện thoại trước', [{ reason: 'NO_PHONE' }]);
  }
  const mustChange = isOtp || requirePasswordChange;
  const tempPassword = isOtp ? generateLoginOtp() : generateTempPassword();
  const passwordHash = await bcrypt.hash(tempPassword, bcryptRounds());
  const now = new Date();
  let revokedSessions = 0;
  await mongoose.connection.transaction(async (session) => {
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordHash,
          passwordChangedAt: now,
          mustChangePassword: mustChange,
          tempPasswordExpiresAt: mustChange ? tempPasswordExpiry(now, isOtp) : null,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      },
      { session },
    );
    // Mật khẩu cũ mất hiệu lực -> các phiên cũ cũng bị thu hồi
    const res = await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: now } }, { session });
    revokedSessions = res.modifiedCount;
    await AuditLog.create(
      [
        {
          actorId: actor.id,
          action: 'USER_RESET_PASSWORD',
          entityType: 'User',
          entityId: user._id,
          after: { mustChangePassword: mustChange, revokedSessions },
          requestId,
        },
      ],
      { session },
    );
  });

  const fresh = await User.findById(user._id);
  const credentialsSent = !isOtp && sendCredentials
    ? await deliverCredentials(fresh, profile?.employeeCode ?? '—', tempPassword, { mustChange, isReset: true })
    : false;
  return { user: await oneDTO(fresh, actor), tempPassword, credentialsSent, revokedSessions };
}

// ===================== Nhật ký truy cập =====================

export async function listSessions(id, actor) {
  const { user } = await loadStaff(id, actor);
  const now = new Date();
  const sessions = await Session.find({ userId: user._id }).sort({ createdAt: -1 }).limit(50).lean();
  return sessions.map((s) => ({
    id: s._id.toString(),
    ip: s.ip ?? null,
    device: describeDevice(s.userAgent),
    userAgent: s.userAgent ?? null,
    createdAt: s.createdAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
    revokedAt: s.revokedAt ? s.revokedAt.toISOString() : null,
    active: !s.revokedAt && s.expiresAt > now,
  }));
}

/**
 * Đăng xuất từ xa (C3): thu hồi 1 phiên (refresh token) hoặc mọi phiên của tài khoản trong phạm vi quản lý
 * (ADMIN: chủ quán; chủ quán: nhân viên quán mình). Access token đã cấp hết hạn tối đa sau JWT_ACCESS_EXPIRES_IN;
 * muốn chặn ngay thì khoá tài khoản.
 */
export async function revokeSessions(id, sessionId, { actor, requestId }) {
  if (String(id) === String(actor.id)) {
    throw new AppError('INVALID_STATE', 'Không thể tự đăng xuất từ xa phiên của chính mình ở đây', [{ reason: 'SELF_REVOKE' }]);
  }
  const { user } = await loadStaff(id, actor);
  const now = new Date();
  const filter = { userId: user._id, revokedAt: null, ...(sessionId ? { _id: sessionId } : {}) };
  if (sessionId && !(await Session.exists({ _id: sessionId, userId: user._id }))) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy phiên đăng nhập');
  }
  const res = await Session.updateMany(filter, { $set: { revokedAt: now, revokeReason: 'REMOTE_LOGOUT' } });
  if (res.modifiedCount) {
    await AuditLog.create({
      actorId: actor.id,
      action: sessionId ? 'USER_SESSION_REVOKE' : 'USER_SESSIONS_REVOKE_ALL',
      entityType: 'User',
      entityId: user._id,
      after: { revokedSessions: res.modifiedCount },
      requestId,
    });
  }
  return { revokedSessions: res.modifiedCount };
}

// ===================== Xuất Excel =====================

const fmtVN = (d) =>
  d
    ? new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' }).format(d)
    : '';
const PRESENCE_LABEL = { ONLINE: 'Đang trực tuyến', ON_SHIFT: 'Đang trực ca', OFFLINE: 'Ngoại tuyến', LOCKED: 'Đã khóa' };

export async function exportUsers({ sort, ...filters }, { actor, requestId }) {
  const rows = await User.aggregate([...filterPipeline(filters, actor), { $sort: { ...SORTS[sort], _id: 1 } }, { $limit: 5000 }, { $project: { _id: 1 } }]);
  const ids = rows.map((r) => r._id);
  const users = await User.find({ _id: { $in: ids } });
  const order = new Map(ids.map((id, i) => [String(id), i]));
  users.sort((a, b) => order.get(String(a._id)) - order.get(String(b._id)));
  const items = await toDTOs(users, actor);

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Nhân viên');
  ws.columns = [
    { header: 'Mã NV', key: 'code', width: 12 },
    { header: 'Họ tên', key: 'name', width: 28 },
    { header: 'Email', key: 'email', width: 32 },
    { header: 'Số điện thoại', key: 'phone', width: 16 },
    { header: 'Vai trò', key: 'role', width: 22 },
    { header: 'Chức danh', key: 'position', width: 22 },
    { header: 'Trạng thái', key: 'state', width: 18 },
    { header: 'Đăng nhập gần nhất', key: 'lastLogin', width: 20 },
    { header: 'Lý do khóa', key: 'lockReason', width: 30 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const u of items) {
    ws.addRow({
      code: u.employeeCode ?? '',
      name: u.fullName,
      email: u.email ?? '',
      phone: u.phone ?? '',
      role: u.templateLabel,
      position: u.position ?? '',
      state: PRESENCE_LABEL[u.presence],
      lastLogin: fmtVN(u.lastLoginAt ? new Date(u.lastLoginAt) : null),
      lockReason: u.lockReason ?? '',
    });
  }

  await AuditLog.create({
    actorId: actor.id,
    action: 'USER_EXPORT',
    entityType: 'User',
    entityId: new mongoose.Types.ObjectId(actor.id),
    after: { rows: items.length, filters },
    requestId,
  });

  const vnDate = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10).replaceAll('-', '');
  return {
    buffer: Buffer.from(await wb.xlsx.writeBuffer()),
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `nhan-vien-${vnDate}.xlsx`,
  };
}

// ===================== Chính sách bảo mật (2FA bắt buộc Boss) =====================

export { getSecurityPolicy };

export async function updateSecurityPolicy(input, { actor, requestId }) {
  const before = await getSecurityPolicy();
  const after = { ...before, ...input };
  if (before.bossTwoFactorRequired === after.bossTwoFactorRequired) return { policy: before, changed: false };
  await Setting.updateOne({ _id: SECURITY_POLICY_KEY }, { $set: { value: after, updatedBy: actor.id } }, { upsert: true });
  await AuditLog.create({
    actorId: actor.id,
    action: 'SECURITY_POLICY_UPDATE',
    entityType: 'Setting',
    entityId: new mongoose.Types.ObjectId(actor.id),
    before,
    after,
    requestId,
  });
  return { policy: after, changed: true };
}

// Bộ quyền mặc định theo role (dùng cho test / seed)
export const defaultPermissionsOf = (role) => [...(ROLE_PERMISSIONS[role] || [])].sort();
