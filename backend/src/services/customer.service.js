import mongoose from 'mongoose';
import { Customer } from '../models/Customer.js';
import { AuditLog } from '../models/AuditLog.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { maskPhone, normalizePhone } from '../utils/phone.js';

const ACTIVE_STATUSES = ['ACTIVE', 'LOCKED'];

// Chỉ trả ra các trường frontend được xem (không bao giờ trả thẳng document Mongoose).
// Số điện thoại bị che nếu người xem không có quyền customer.viewFullPhone (mục 3.1).
export function toCustomerDTO(customer, viewer) {
  const canViewPhone = viewer?.permissions?.has('customer.viewFullPhone');
  // Hồ sơ đã ẩn danh (UC-64): không còn SĐT thật
  const anonymized = customer.status === 'ANONYMIZED';
  return {
    id: customer._id.toString(),
    customerCode: customer.customerCode,
    fullName: customer.fullName,
    phone: anonymized ? null : canViewPhone ? customer.phone : maskPhone(customer.phone),
    birthday: customer.birthday ? customer.birthday.toISOString().slice(0, 10) : null,
    note: customer.note,
    favoriteGame: customer.favoriteGame ?? null,
    pointBalance: customer.pointBalance,
    totalSpent: customer.totalSpent,
    totalVisits: customer.totalVisits,
    customerTier: customer.customerTier,
    status: customer.status,
    hasAccount: Boolean(customer.userId),
    createdAt: customer.createdAt.toISOString(),
  };
}

// Sinh mã khách tăng dần KH000001, KH000002... bằng bộ đếm nguyên tử trong collection counters.
// Dùng chung cho tạo khách tại quầy (UC-12) và khách tự đăng ký (UC-01).
export async function nextCustomerCode(session) {
  const counter = await mongoose.connection.db
    .collection('counters')
    .findOneAndUpdate(
      { _id: 'customerCode' },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after', session },
    );
  return 'KH' + String(counter.seq).padStart(6, '0');
}

function isDuplicatePhoneError(err) {
  return err?.code === 11000 && Object.hasOwn(err.keyPattern || {}, 'phone');
}

/**
 * UC-12: Tạo hồ sơ khách hàng tại quầy.
 * @param {object} input  dữ liệu đã validate: { phone (đã chuẩn hoá), fullName?, birthday?, note? }
 * @param {object} ctx    { actor: req.user, requestId: req.id }
 * @returns {{ customer, created: boolean }} created = false khi SĐT đã có hồ sơ
 */
export async function createCustomer(input, { actor, requestId }) {
  // Luồng ngoại lệ UC-12: SĐT đã tồn tại -> trả hồ sơ hiện có, không tạo trùng.
  const existing = await Customer.findOne({ phone: input.phone, status: { $in: ACTIVE_STATUSES } });
  if (existing) return { customer: existing, created: false };

  try {
    let customer;
    // Tạo khách + ghi audit log nguyên tử: thất bại một bước thì không lưu gì.
    await mongoose.connection.transaction(async (session) => {
      const customerCode = await nextCustomerCode(session);
      [customer] = await Customer.create(
        [
          {
            customerCode,
            fullName: input.fullName ?? `Khách ${input.phone.slice(-3)}`, // chỉ 3 số cuối: SĐT vẫn bị che với nhân viên quầy
            phone: input.phone,
            birthday: input.birthday ? new Date(input.birthday) : null,
            note: input.note ?? '',
            favoriteGame: input.favoriteGame ?? null,
            userId: null,
            createdBy: actor.id,
          },
        ],
        { session },
      );

      await AuditLog.create(
        [
          {
            actorId: actor.id,
            action: 'CUSTOMER_CREATE',
            entityType: 'Customer',
            entityId: customer._id,
            after: { customerCode, fullName: customer.fullName, phone: customer.phone },
            requestId,
          },
        ],
        { session },
      );
    });
    return { customer, created: true };
  } catch (err) {
    // Hai nhân viên tạo cùng SĐT cùng lúc: unique index chặn request sau -> trả hồ sơ đã tạo.
    if (isDuplicatePhoneError(err)) {
      const winner = await Customer.findOne({ phone: input.phone, status: { $in: ACTIVE_STATUSES } });
      if (winner) return { customer: winner, created: false };
    }
    throw err;
  }
}

// ---------------- UC-10 / UC-11: danh sách, tìm kiếm, lọc ----------------

const DAY_MS = 24 * 60 * 60 * 1000;
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Mỗi chữ cái gốc → mọi biến thể có dấu (tìm tên có dấu / không dấu đều khớp)
const VN_GROUPS = [
  'aàáạảãâầấậẩẫăằắặẳẵ',
  'eèéẹẻẽêềếệểễ',
  'iìíịỉĩ',
  'oòóọỏõôồốộổỗơờớợởỡ',
  'uùúụủũưừứựửữ',
  'yỳýỵỷỹ',
  'dđ',
];
const VN_CLASS = new Map();
for (const g of VN_GROUPS) {
  const cls = `[${g}${g.toUpperCase()}]`;
  for (const ch of g) VN_CLASS.set(ch, cls);
}
// Bỏ dấu: "Nguyễn Đức" → "nguyen duc"
const stripAccents = (str) => str.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

/** Regex tìm tên bỏ qua dấu và hoa/thường. Xuất để test. */
export function accentInsensitiveRegex(q) {
  const pattern = [...stripAccents(q)].map((ch) => VN_CLASS.get(ch) ?? escapeRegex(ch)).join('');
  return new RegExp(pattern, 'i');
}

// Điều kiện tìm theo từ khoá: tên (bỏ dấu), mã KH, SĐT (đầy đủ / một phần, chấp nhận +84, dấu cách, dấu chấm)
export function customerSearchFilter(q) {
  const or = [{ fullName: accentInsensitiveRegex(q) }, { customerCode: new RegExp(escapeRegex(q.replace(/\s+/g, '')), 'i') }];
  const compact = q.replace(/[\s.\-()]/g, '');
  if (/^\+?\d{3,}$/.test(compact)) {
    const digits = normalizePhone(compact) ?? (compact.startsWith('+84') ? `0${compact.slice(3)}` : compact.replace(/^\+/, ''));
    or.push({ phone: new RegExp(escapeRegex(digits)) });
  }
  return { $or: or };
}

const LIVE = ['ACTIVE', 'LOCKED'];
const TAB_FILTERS = {
  all: {},
  activated: { status: { $in: LIVE }, userId: { $ne: null } },
  unactivated: { status: { $in: LIVE }, userId: null },
  merged: { status: 'MERGED' },
  anonymized: { status: 'ANONYMIZED' },
};

const SORTS = {
  '-createdAt': { createdAt: -1, _id: -1 },
  createdAt: { createdAt: 1, _id: 1 },
  fullName: { fullName: 1, _id: 1 },
  '-fullName': { fullName: -1, _id: -1 },
  pointBalance: { pointBalance: 1, _id: 1 },
  '-pointBalance': { pointBalance: -1, _id: -1 },
  totalSpent: { totalSpent: 1, _id: 1 },
  '-totalSpent': { totalSpent: -1, _id: -1 },
};

// Bộ lọc chung (tìm + lọc nhanh), chưa gồm tab: dùng cho cả danh sách và số đếm trên các tab
function baseFilter({ q, minPoints, maxPoints, createdWithinDays }, now) {
  const and = [];
  if (q) and.push(customerSearchFilter(q));
  if (minPoints !== undefined || maxPoints !== undefined) {
    const range = {};
    if (minPoints !== undefined) range.$gte = minPoints;
    if (maxPoints !== undefined) range.$lte = maxPoints;
    and.push({ pointBalance: range });
  }
  if (createdWithinDays) and.push({ createdAt: { $gte: new Date(now.getTime() - createdWithinDays * DAY_MS) } });
  return and.length ? { $and: and } : {};
}

async function tabCounts(base) {
  const [row] = await Customer.aggregate([
    { $match: base },
    {
      $group: {
        _id: null,
        all: { $sum: 1 },
        activated: { $sum: { $cond: [{ $and: [{ $in: ['$status', LIVE] }, { $ne: [{ $ifNull: ['$userId', null] }, null] }] }, 1, 0] } },
        unactivated: { $sum: { $cond: [{ $and: [{ $in: ['$status', LIVE] }, { $eq: [{ $ifNull: ['$userId', null] }, null] }] }, 1, 0] } },
        merged: { $sum: { $cond: [{ $eq: ['$status', 'MERGED'] }, 1, 0] } },
        anonymized: { $sum: { $cond: [{ $eq: ['$status', 'ANONYMIZED'] }, 1, 0] } },
      },
    },
  ]);
  return { all: row?.all ?? 0, activated: row?.activated ?? 0, unactivated: row?.unactivated ?? 0, merged: row?.merged ?? 0, anonymized: row?.anonymized ?? 0 };
}

// KPI đầu trang (không theo bộ lọc): tổng khách còn hiệu lực, khách mới 30 ngày, khách có giao dịch điểm 7 ngày
async function listStats(now) {
  const [total, newLast30Days, active] = await Promise.all([
    Customer.countDocuments({ status: { $in: LIVE } }),
    Customer.countDocuments({ status: { $in: LIVE }, createdAt: { $gte: new Date(now.getTime() - 30 * DAY_MS) } }),
    PointTransaction.distinct('customerId', { createdAt: { $gte: new Date(now.getTime() - 7 * DAY_MS) } }),
  ]);
  return { total, newLast30Days, activeLast7Days: active.length };
}

/**
 * UC-10 + UC-11: danh sách khách cho Boss / Staff.
 * SĐT che theo quyền customer.viewFullPhone (Staff luôn bị che); hồ sơ ẩn danh không trả SĐT.
 * meta.counts: số khách mỗi tab theo đúng từ khoá + bộ lọc hiện tại. meta.stats: KPI toàn bộ.
 * @param {object} query đã validate
 * @param {object} viewer req.user
 */
export async function listCustomers(query, viewer, now = new Date()) {
  const base = baseFilter(query, now);
  const filter = { ...base, ...TAB_FILTERS[query.tab] };
  const { page, limit } = query;

  const [items, total, counts, stats] = await Promise.all([
    Customer.find(filter)
      .collation({ locale: 'vi' }) // sắp tên theo bảng chữ cái tiếng Việt
      .sort(SORTS[query.sort])
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('mergedInto', 'customerCode'),
    Customer.countDocuments(filter),
    tabCounts(base),
    listStats(now),
  ]);

  return {
    items: items.map((c) => ({
      ...toCustomerDTO(c, viewer),
      mergedIntoCode: c.mergedInto?.customerCode ?? null,
    })),
    meta: { page, limit, total, counts, stats },
  };
}
