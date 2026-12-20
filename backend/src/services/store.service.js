import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { Store } from '../models/Store.js';
import { User } from '../models/User.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { Session } from '../models/Session.js';
import { Customer } from '../models/Customer.js';
import { Invoice } from '../models/Invoice.js';
import { AuditLog } from '../models/AuditLog.js';
import { AppError } from '../utils/AppError.js';
import { ROLES } from '../utils/permissions.js';
import { runWithStore } from '../utils/tenant.js';
import { assertUniqueContact, generateTempPassword, nextEmployeeCode } from './user.service.js';

// Nhiều quán (chốt 14/12/2026):
// - Admin mở quán (kèm tài khoản chủ quán), sửa thông tin, khóa / mở khóa quán, xem thống kê tổng hợp.
// - Admin KHÔNG thao tác nghiệp vụ (điểm, hóa đơn...) của quán.
// - Khách xem danh sách quán để tham gia / chuyển quán.
// Các hàm Admin chạy ngoài ngữ cảnh quán (runWithStore(null)) và tự lọc theo storeId khi cần.

const TEMP_PASSWORD_HOURS = 24;
const bcryptRounds = () => Number(process.env.BCRYPT_ROUNDS) || 12;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LIVE_CUSTOMER = ['ACTIVE', 'LOCKED'];
const REVENUE_STATUSES = ['PAID', 'PARTIALLY_REFUNDED'];

const notFound = () => new AppError('NOT_FOUND', 'Không tìm thấy quán');

async function nextStoreCode(session) {
  const counter = await mongoose.connection.db
    .collection('counters')
    .findOneAndUpdate({ _id: 'storeCode' }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
  return 'CH' + String(counter.seq).padStart(3, '0');
}

// Đầu tháng hiện tại theo giờ Việt Nam (UTC)
function vnMonthStart(now = new Date()) {
  const vn = new Date(now.getTime() + 7 * 3600e3);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - 7 * 3600e3);
}

// ===================== DTO =====================

function toOwnerDTO(user) {
  if (!user) return null;
  return {
    id: user._id.toString(),
    fullName: user.fullName,
    email: user.email,
    phone: user.phone ?? null,
    status: user.status,
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    mustChangePassword: Boolean(user.mustChangePassword),
  };
}

export function toStoreDTO(store, { owner = null, stats = null } = {}) {
  return {
    id: store._id.toString(),
    code: store.code,
    name: store.name,
    address: store.address ?? null,
    phone: store.phone ?? null,
    logoUrl: store.logoUrl ?? null,
    status: store.status,
    lockReason: store.lockReason ?? null,
    lockedAt: store.lockedAt ? store.lockedAt.toISOString() : null,
    owner: toOwnerDTO(owner),
    // Thống kê tổng hợp cho Admin (không có dữ liệu cá nhân của khách)
    stats: stats ?? { customers: 0, staff: 0, revenueThisMonth: 0, invoicesThisMonth: 0 },
    createdAt: store.createdAt.toISOString(),
  };
}

/** Chủ quán + số liệu tổng hợp của nhiều quán cùng lúc. */
async function enrich(stores, now = new Date()) {
  const ids = stores.map((s) => s._id);
  if (!ids.length) return [];
  const monthStart = vnMonthStart(now);
  const [owners, customers, staff, revenue] = await Promise.all([
    // Chủ cũ đã bị thay (INACTIVE, đổi chủ quán) không còn là chủ quán
    User.find({ role: ROLES.BOSS, storeId: { $in: ids }, status: { $ne: 'INACTIVE' } }).sort({ createdAt: 1 }),
    Customer.aggregate([
      { $match: { storeId: { $in: ids }, status: { $in: LIVE_CUSTOMER } } },
      { $group: { _id: '$storeId', n: { $sum: 1 } } },
    ]),
    User.aggregate([{ $match: { role: ROLES.STAFF, storeId: { $in: ids } } }, { $group: { _id: '$storeId', n: { $sum: 1 } } }]),
    Invoice.aggregate([
      { $match: { storeId: { $in: ids }, status: { $in: REVENUE_STATUSES }, paidAt: { $gte: monthStart } } },
      { $group: { _id: '$storeId', total: { $sum: '$totalAmount' }, n: { $sum: 1 } } },
    ]),
  ]);
  const ownerOf = new Map();
  for (const o of owners) if (!ownerOf.has(String(o.storeId))) ownerOf.set(String(o.storeId), o);
  const count = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  const [c, s, r] = [count(customers), count(staff), count(revenue)];
  return stores.map((store) => {
    const k = String(store._id);
    return toStoreDTO(store, {
      owner: ownerOf.get(k) ?? null,
      stats: {
        customers: c.get(k)?.n ?? 0,
        staff: s.get(k)?.n ?? 0,
        revenueThisMonth: r.get(k)?.total ?? 0,
        invoicesThisMonth: r.get(k)?.n ?? 0,
      },
    });
  });
}

// ===================== Admin =====================

export function listStores({ page, limit, q, status }) {
  return runWithStore(null, async () => {
    const filter = {};
    if (q) {
      const re = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ name: re }, { code: re }, { address: re }];
    }
    if (status) filter.status = status;
    const [stores, total, active, locked] = await Promise.all([
      Store.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit),
      Store.countDocuments(filter),
      Store.countDocuments({ status: 'ACTIVE' }),
      Store.countDocuments({ status: 'LOCKED' }),
    ]);
    return {
      items: await enrich(stores),
      meta: { page, limit, total, summary: { total: active + locked, active, locked } },
    };
  });
}

export function getStore(id) {
  return runWithStore(null, async () => {
    const store = await Store.findById(id);
    if (!store) throw notFound();
    const [dto] = await enrich([store]);
    return dto;
  });
}

/**
 * Mở quán mới + tài khoản chủ quán (BOSS) + hồ sơ nhân sự (NV-xxxx) trong 1 transaction.
 * Mật khẩu tạm (khi Admin không đặt) chỉ trả về 1 lần.
 */
export function createStore(input, { actor, requestId }) {
  return runWithStore(null, async () => {
    const owner = input.owner;
    await assertUniqueContact({ email: owner.email, phone: owner.phone });

    const generated = !owner.password;
    const password = owner.password ?? generateTempPassword();
    const passwordHash = await bcrypt.hash(password, bcryptRounds());
    const now = new Date();

    let store;
    let user;
    try {
      await mongoose.connection.transaction(async (session) => {
        const code = await nextStoreCode(session);
        [store] = await Store.create(
          [{ code, name: input.name, address: input.address ?? null, phone: input.phone ?? null, createdBy: actor.id }],
          { session },
        );
        [user] = await User.create(
          [
            {
              fullName: owner.fullName,
              email: owner.email,
              phone: owner.phone,
              passwordHash,
              role: ROLES.BOSS,
              storeId: store._id,
              status: 'ACTIVE',
              emailVerifiedAt: now, // email do Admin cấp, không qua bước OTP
              mustChangePassword: generated,
              tempPasswordExpiresAt: generated ? new Date(now.getTime() + TEMP_PASSWORD_HOURS * 3600e3) : null,
            },
          ],
          { session },
        );
        const employeeCode = await nextEmployeeCode(session);
        await StaffProfile.create(
          [{ userId: user._id, storeId: store._id, employeeCode, template: 'BOSS', position: 'Chủ quán', createdBy: actor.id }],
          { session },
        );
        // Audit: không lưu email / SĐT / mật khẩu của chủ quán (mục 16)
        await AuditLog.create(
          [
            {
              actorId: actor.id,
              action: 'STORE_CREATE',
              entityType: 'Store',
              entityId: store._id,
              storeId: store._id,
              after: { code, name: store.name, ownerId: user._id.toString(), ownerEmployeeCode: employeeCode },
              requestId,
            },
          ],
          { session },
        );
      });
    } catch (err) {
      if (err?.code === 11000) throw new AppError('DUPLICATE', 'Email hoặc số điện thoại chủ quán đã được dùng cho tài khoản khác');
      throw err;
    }

    const [dto] = await enrich([store]);
    return { store: dto, tempPassword: generated ? password : null };
  });
}

export function updateStore(id, input, { actor, requestId }) {
  return runWithStore(null, async () => {
    const store = await Store.findById(id);
    if (!store) throw notFound();
    const fields = ['name', 'address', 'phone'].filter((k) => k in input && (input[k] ?? null) !== (store[k] ?? null));
    if (!fields.length) {
      const [dto] = await enrich([store]);
      return { store: dto, changed: false };
    }
    const before = Object.fromEntries(fields.map((k) => [k, store[k] ?? null]));
    const after = Object.fromEntries(fields.map((k) => [k, input[k] ?? null]));
    store.set(after);
    await store.save();
    await AuditLog.create({
      actorId: actor.id,
      action: 'STORE_UPDATE',
      entityType: 'Store',
      entityId: store._id,
      storeId: store._id,
      before,
      after,
      requestId,
    });
    const [dto] = await enrich([store]);
    return { store: dto, changed: true };
  });
}

/**
 * Khóa / mở khóa quán. Khóa: chủ quán + nhân viên bị đá ra ngay (thu hồi mọi phiên, authenticate trả 401),
 * khách không chọn được quán này nữa. Dữ liệu của quán được giữ nguyên.
 */
export function updateStoreStatus(id, { status, reason }, { actor, requestId }) {
  return runWithStore(null, async () => {
    const store = await Store.findById(id);
    if (!store) throw notFound();
    if (store.status === status) {
      const [dto] = await enrich([store]);
      return { store: dto, changed: false, revokedSessions: 0 };
    }
    const now = new Date();
    let revokedSessions = 0;
    await mongoose.connection.transaction(async (session) => {
      // Update có điều kiện theo trạng thái cũ: 2 Admin bấm cùng lúc chỉ 1 người đổi được
      const updated = await Store.findOneAndUpdate(
        { _id: store._id, status: store.status },
        status === 'LOCKED'
          ? { $set: { status, lockReason: reason, lockedAt: now, lockedBy: actor.id } }
          : { $set: { status, lockReason: null, lockedAt: null, lockedBy: null } },
        { session },
      );
      if (!updated) throw new AppError('INVALID_STATE', 'Trạng thái quán vừa thay đổi, vui lòng tải lại', [{ reason: 'CONCURRENT_UPDATE' }]);
      if (status === 'LOCKED') {
        const staffIds = await User.distinct('_id', { storeId: store._id, role: { $in: [ROLES.BOSS, ROLES.STAFF] } }).session(session);
        const res = await Session.updateMany({ userId: { $in: staffIds }, revokedAt: null }, { $set: { revokedAt: now } }, { session });
        revokedSessions = res.modifiedCount;
      }
      await AuditLog.create(
        [
          {
            actorId: actor.id,
            action: status === 'LOCKED' ? 'STORE_LOCK' : 'STORE_UNLOCK',
            entityType: 'Store',
            entityId: store._id,
            storeId: store._id,
            before: { status: store.status },
            after: { status, revokedSessions },
            reason: reason ?? null,
            requestId,
          },
        ],
        { session },
      );
    });
    const [dto] = await enrich([await Store.findById(store._id)]);
    return { store: dto, changed: true, revokedSessions };
  });
}

// ===================== Công khai / khách hàng =====================

const publicDTO = (s) => ({ id: s._id.toString(), code: s.code, name: s.name, address: s.address ?? null, logoUrl: s.logoUrl ?? null });

/** Quán đang mở (đăng ký / tham gia quán). Không cần đăng nhập. */
export async function listPublicStores() {
  const stores = await Store.find({ status: 'ACTIVE' }).sort({ name: 1 }).lean();
  return stores.map(publicDTO);
}

/** Quán của tôi (khách): mọi quán đang mở, đánh dấu quán đã tham gia + thẻ hội viên ở quán đó + quán đang chọn. */
export function listMyStores(actor) {
  if (actor.role !== ROLES.CUSTOMER) throw new AppError('FORBIDDEN', 'Chức năng chỉ dành cho khách hàng');
  return runWithStore(null, async () => {
    const [stores, memberships] = await Promise.all([
      Store.find({ status: 'ACTIVE' }).sort({ name: 1 }).lean(),
      Customer.find({ userId: actor.id, status: { $in: LIVE_CUSTOMER } }).lean(),
    ]);
    const byStore = new Map(memberships.filter((m) => m.storeId).map((m) => [String(m.storeId), m]));
    return stores.map((s) => {
      const m = byStore.get(String(s._id));
      return {
        ...publicDTO(s),
        isMember: Boolean(m),
        isCurrent: String(s._id) === String(actor.storeId),
        membership: m
          ? { customerId: m._id.toString(), customerCode: m.customerCode, pointBalance: m.pointBalance, customerTier: m.customerTier }
          : null,
      };
    });
  });
}

/**
 * Đổi chủ quán (A4, chốt 14/12/2026): tạo tài khoản chủ mới + khoá VĨNH VIỄN chủ cũ (status INACTIVE,
 * đăng xuất mọi phiên, không mở khoá lại được). Lịch sử thao tác của chủ cũ giữ nguyên. 1 transaction.
 */
export function changeOwner(id, input, { actor, requestId }) {
  return runWithStore(null, async () => {
    const store = await Store.findById(id);
    if (!store) throw notFound();
    await assertUniqueContact({ email: input.email, phone: input.phone });

    const generated = !input.password;
    const password = input.password ?? generateTempPassword();
    const passwordHash = await bcrypt.hash(password, bcryptRounds());
    const now = new Date();
    let oldOwners = [];
    let user;
    try {
      await mongoose.connection.transaction(async (session) => {
        oldOwners = await User.find({ role: ROLES.BOSS, storeId: store._id, status: { $ne: 'INACTIVE' } }).session(session);
        const oldIds = oldOwners.map((o) => o._id);
        if (oldIds.length) {
          await User.updateMany(
            { _id: { $in: oldIds } },
            { $set: { status: 'INACTIVE', lockReason: `Đổi chủ quán: ${input.reason}`, lockedAt: now, lockedBy: actor.id } },
            { session },
          );
          await Session.updateMany({ userId: { $in: oldIds }, revokedAt: null }, { $set: { revokedAt: now } }, { session });
        }
        [user] = await User.create(
          [
            {
              fullName: input.fullName,
              email: input.email,
              phone: input.phone,
              passwordHash,
              role: ROLES.BOSS,
              storeId: store._id,
              status: 'ACTIVE',
              emailVerifiedAt: now,
              mustChangePassword: generated,
              tempPasswordExpiresAt: generated ? new Date(now.getTime() + TEMP_PASSWORD_HOURS * 3600e3) : null,
            },
          ],
          { session },
        );
        const employeeCode = await nextEmployeeCode(session);
        await StaffProfile.create(
          [{ userId: user._id, storeId: store._id, employeeCode, template: 'BOSS', position: 'Chủ quán', createdBy: actor.id }],
          { session },
        );
        // Audit: chỉ id + mã nhân viên, không email / SĐT
        await AuditLog.create(
          [
            {
              actorId: actor.id,
              action: 'STORE_OWNER_CHANGE',
              entityType: 'Store',
              entityId: store._id,
              storeId: store._id,
              before: { ownerIds: oldIds.map(String) },
              after: { ownerId: user._id.toString(), ownerEmployeeCode: employeeCode },
              reason: input.reason,
              requestId,
            },
          ],
          { session },
        );
      });
    } catch (err) {
      if (err?.code === 11000) throw new AppError('DUPLICATE', 'Email hoặc số điện thoại chủ quán đã được dùng cho tài khoản khác');
      throw err;
    }
    const [dto] = await enrich([store]);
    return { store: dto, tempPassword: generated ? password : null, previousOwners: oldOwners.length };
  });
}
