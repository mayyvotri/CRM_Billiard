import { AuditLog } from '../models/AuditLog.js';
import { CampaignVoucher } from '../models/CampaignVoucher.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { Voucher, VOUCHER_AREAS } from '../models/Voucher.js';
import { AppError } from '../utils/AppError.js';

// Màn M25 "Quản lý mẫu voucher" (UC-39, UC-51 phần số liệu), quyền voucher.manage (Boss).
// - Tab khu vực: mẫu có khu đó HOẶC áp dụng tất cả khu (applicableAreas rỗng).
// - DRAFT (Lưu nháp) không gắn được vào chiến dịch; ACTIVE (Đang bật); INACTIVE (Tạm dừng):
//   không gắn được vào chiến dịch mới, chiến dịch đang chạy vẫn phát bình thường (TC-M25-10).
// - Mẫu đã phát voucher cho khách: chỉ sửa tên + mô tả (TC-M25-11), muốn đổi giá trị thì nhân bản.

// Các trường ảnh hưởng tới giá trị / điều kiện voucher → khoá khi đã phát
const LOCKED_FIELDS = ['discountType', 'discountValue', 'maxDiscountAmount', 'minInvoiceAmount', 'applicableCategories', 'applicableAreas', 'tableTypes', 'validDurationDays', 'codePrefix', 'stackingPolicy'];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function areaFilter(tab) {
  if (tab === 'all') return {};
  return { $or: [{ applicableAreas: tab }, { applicableAreas: { $size: 0 } }] };
}
function searchFilter(q) {
  if (!q) return {};
  const re = new RegExp(escapeRegex(q), 'i');
  return { $or: [{ name: re }, { codePrefix: new RegExp(`^${escapeRegex(q)}`, 'i') }] };
}
const SORTS = { newest: { createdAt: -1, _id: -1 }, oldest: { createdAt: 1, _id: 1 }, name: { name: 1, _id: 1 } };

async function statsOf(ids) {
  const [camp, issued] = await Promise.all([
    CampaignVoucher.aggregate([{ $match: { voucherId: { $in: ids } } }, { $group: { _id: '$voucherId', n: { $addToSet: '$campaignId' } } }]),
    CustomerVoucher.aggregate([
      { $match: { voucherId: { $in: ids } } },
      { $group: { _id: '$voucherId', issued: { $sum: 1 }, redeemed: { $sum: { $cond: [{ $eq: ['$status', 'REDEEMED'] }, 1, 0] } } } },
    ]),
  ]);
  const map = new Map(ids.map((id) => [id.toString(), { campaignCount: 0, issuedCount: 0, redeemedCount: 0 }]));
  for (const c of camp) map.get(c._id.toString()).campaignCount = c.n.length;
  for (const i of issued) Object.assign(map.get(i._id.toString()), { issuedCount: i.issued, redeemedCount: i.redeemed });
  return map;
}

export function toTemplateDTO(v, s = { campaignCount: 0, issuedCount: 0, redeemedCount: 0 }) {
  return {
    id: v._id.toString(),
    name: v.name,
    description: v.description ?? '',
    discountType: v.discountType,
    discountValue: v.discountValue,
    maxDiscountAmount: v.maxDiscountAmount ?? null,
    minInvoiceAmount: v.minInvoiceAmount ?? 0,
    applicableCategories: v.applicableCategories ?? [],
    applicableAreas: v.applicableAreas ?? [],
    tableTypes: v.tableTypes ?? [],
    validDurationDays: v.validDurationDays,
    codePrefix: v.codePrefix ?? null,
    stackingPolicy: v.stackingPolicy ?? 'NONE',
    status: v.status,
    campaignCount: s.campaignCount,
    issuedCount: s.issuedCount,
    redeemedCount: s.redeemedCount,
    // Tỷ lệ dùng (%), null khi chưa phát
    usageRate: s.issuedCount ? Math.round((s.redeemedCount / s.issuedCount) * 1000) / 10 : null,
    // Đã phát voucher → khoá giá trị (chỉ sửa tên, mô tả)
    locked: s.issuedCount > 0,
    createdAt: v.createdAt.toISOString(),
  };
}

/** Danh sách mẫu: tab khu vực, tìm theo tên / tiền tố, sắp xếp; meta.counts theo tab (áp q + status). */
export async function listTemplates({ tab, status, q, sort, page, limit }) {
  const base = { ...(status ? { status } : {}), ...searchFilter(q) };
  const and = (f) => ({ $and: [base, f] });
  const filter = and(areaFilter(tab));
  const [items, total, all, activeCount, ...areaCounts] = await Promise.all([
    Voucher.find(filter)
      .collation({ locale: 'vi' })
      .sort(SORTS[sort])
      .skip((page - 1) * limit)
      .limit(limit),
    Voucher.countDocuments(filter),
    Voucher.countDocuments(base),
    Voucher.countDocuments({ status: 'ACTIVE' }),
    ...VOUCHER_AREAS.map((a) => Voucher.countDocuments(and(areaFilter(a)))),
  ]);
  const stats = await statsOf(items.map((v) => v._id));
  return {
    items: items.map((v) => toTemplateDTO(v, stats.get(v._id.toString()))),
    meta: {
      page,
      limit,
      total,
      counts: { all, ...Object.fromEntries(VOUCHER_AREAS.map((a, i) => [a, areaCounts[i]])) },
      activeCount,
    },
  };
}

async function findOr404(id) {
  const v = await Voucher.findById(id);
  if (!v) throw new AppError('NOT_FOUND', 'Không tìm thấy mẫu voucher');
  return v;
}

export async function getTemplate(id) {
  const v = await findOr404(id);
  return toTemplateDTO(v, (await statsOf([v._id])).get(v._id.toString()));
}

async function assertPrefixFree(prefix, excludeId = null) {
  if (!prefix) return;
  const dup = await Voucher.findOne({ codePrefix: prefix, ...(excludeId ? { _id: { $ne: excludeId } } : {}) });
  if (dup) throw new AppError('DUPLICATE', 'Tiền tố mã đã được dùng cho mẫu khác', [{ field: 'body.codePrefix', message: `Tiền tố "${prefix}" đã dùng cho mẫu "${dup.name}"` }]);
}
const prefixDupError = (err, prefix) =>
  err?.code === 11000 ? new AppError('DUPLICATE', 'Tiền tố mã đã được dùng cho mẫu khác', [{ field: 'body.codePrefix', message: `Tiền tố "${prefix}" đã được dùng` }]) : err;
const snapshot = (v) => Object.fromEntries(['name', 'status', ...LOCKED_FIELDS].map((k) => [k, v[k]]));

export async function createTemplate(input, { actor, requestId }) {
  await assertPrefixFree(input.codePrefix);
  let v;
  try {
    v = await Voucher.create({ ...input, createdBy: actor.id });
  } catch (err) {
    throw prefixDupError(err, input.codePrefix);
  }
  await AuditLog.create({ actorId: actor.id, action: 'VOUCHER_TEMPLATE_CREATE', entityType: 'Voucher', entityId: v._id, after: snapshot(v), requestId });
  return toTemplateDTO(v);
}

/**
 * Sửa mẫu. Đã phát voucher → chỉ đổi được tên / mô tả, trường khác khác giá trị cũ → 409 TEMPLATE_LOCKED.
 * status trong body chỉ có tác dụng khi mẫu đang DRAFT (Lưu & Kích hoạt từ bản nháp).
 */
export async function updateTemplate(id, input, { actor, requestId }) {
  const v = await findOr404(id);
  const stats = (await statsOf([v._id])).get(v._id.toString());
  if (stats.issuedCount > 0) {
    const changed = LOCKED_FIELDS.filter((k) => !same(v[k], input[k]));
    if (changed.length) {
      throw new AppError('INVALID_STATE', 'Mẫu đã phát voucher cho khách: chỉ được sửa tên và mô tả. Hãy nhân bản để tạo mẫu mới.', [
        { field: `body.${changed[0]}`, reason: 'TEMPLATE_LOCKED', fields: changed },
      ]);
    }
  }
  await assertPrefixFree(input.codePrefix, v._id);
  const before = snapshot(v);
  const { status, ...rest } = input;
  Object.assign(v, rest);
  if (v.status === 'DRAFT' && status === 'ACTIVE') v.status = 'ACTIVE';
  try {
    await v.save();
  } catch (err) {
    throw prefixDupError(err, input.codePrefix);
  }
  await AuditLog.create({ actorId: actor.id, action: 'VOUCHER_TEMPLATE_UPDATE', entityType: 'Voucher', entityId: v._id, before, after: snapshot(v), requestId });
  return toTemplateDTO(v, stats);
}

/** Tạm dừng (ACTIVE → INACTIVE) / Bật (DRAFT | INACTIVE → ACTIVE). */
export async function setTemplateStatus(id, action, { actor, requestId }) {
  const v = await findOr404(id);
  const from = action === 'pause' ? ['ACTIVE'] : ['DRAFT', 'INACTIVE'];
  const to = action === 'pause' ? 'INACTIVE' : 'ACTIVE';
  const updated = await Voucher.findOneAndUpdate({ _id: v._id, status: { $in: from } }, { $set: { status: to } }, { returnDocument: 'after' });
  if (!updated) {
    throw new AppError('INVALID_STATE', action === 'pause' ? 'Chỉ tạm dừng được mẫu đang bật' : 'Mẫu đang bật', [{ field: 'status', reason: 'INVALID_TRANSITION', status: v.status }]);
  }
  await AuditLog.create({ actorId: actor.id, action: action === 'pause' ? 'VOUCHER_TEMPLATE_PAUSE' : 'VOUCHER_TEMPLATE_ACTIVATE', entityType: 'Voucher', entityId: v._id, before: { status: v.status }, after: { status: to }, requestId });
  return getTemplate(v._id);
}
