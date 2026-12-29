import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Campaign, NO_END_DATE } from '../models/Campaign.js';
import { CampaignClaim } from '../models/CampaignClaim.js';
import { CampaignVoucher } from '../models/CampaignVoucher.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { Voucher } from '../models/Voucher.js';
import { AppError } from '../utils/AppError.js';
import { campaignPublishSchema } from '../validators/campaign.validator.js';
import { displayStatusOf } from './campaign.service.js';

// Màn M26 "Danh sách chiến dịch" + M27 "Wizard tạo chiến dịch" (UC-40, UC-41, UC-42, UC-51), quyền campaign.manage.
// - Trạng thái hiển thị tính theo giờ server (không lưu): DRAFT, UPCOMING (Sắp mở), ACTIVE (Đang mở),
//   SOLD_OUT (Hết lượt), ENDED (Đã kết thúc), CANCELLED → chiến dịch tự chuyển đúng giờ (TC-M26-02).
// - Wizard lưu nháp (DRAFT) liên tục; "Công bố" kiểm tra đủ dữ liệu, mẫu voucher phải đang bật (TC-M25-08/10),
//   rồi sinh campaignVouchers (tồn kho suất nhận).
// - Số chiến dịch của 1 câu lạc bộ nhỏ → lọc theo trạng thái hiển thị trong bộ nhớ.

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isoOrNull = (d) => (d ? d.toISOString() : null);
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);

function vnDayStart(now) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate()) - VN_OFFSET_MS);
}
function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  return [new Date(Date.UTC(y, m - 1, 1) - VN_OFFSET_MS), new Date(Date.UTC(y, m, 1) - VN_OFFSET_MS)];
}

async function nextCampaignCode(now, session) {
  const year = new Date(now.getTime() + VN_OFFSET_MS).getUTCFullYear();
  for (;;) {
    const counter = await mongoose.connection.db
      .collection('counters')
      .findOneAndUpdate({ _id: `campaignCode-${year}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
    const code = `CMP-${year}-${String(counter.seq).padStart(3, '0')}`;
    // Bỏ qua mã đã được nhập tay trùng
    if (!(await Campaign.exists({ code }).session(session ?? null))) return code;
  }
}

export function adminStatusOf(c, remaining, now) {
  if (c.status === 'DRAFT') return 'DRAFT';
  if (c.status === 'CANCELLED') return 'CANCELLED';
  const st = displayStatusOf(c, remaining, now);
  // M28: tạm dừng phát hành (chưa kết thúc) → PAUSED
  return c.paused && st !== 'ENDED' ? 'PAUSED' : st;
}

async function statsOf(campaigns) {
  const ids = campaigns.map((c) => c._id);
  const [stock, redeemed, customers] = await Promise.all([
    CampaignVoucher.aggregate([
      { $match: { campaignId: { $in: ids } } },
      { $group: { _id: '$campaignId', total: { $sum: '$totalQuantity' }, claimed: { $sum: '$claimedQuantity' }, remaining: { $sum: '$remainingQuantity' } } },
    ]),
    CustomerVoucher.aggregate([{ $match: { campaignId: { $in: ids }, status: 'REDEEMED' } }, { $group: { _id: '$campaignId', n: { $sum: 1 } } }]),
    CampaignClaim.aggregate([{ $match: { campaignId: { $in: ids } } }, { $group: { _id: '$campaignId', c: { $addToSet: '$customerId' } } }]),
  ]);
  const map = new Map();
  for (const c of campaigns) map.set(c._id.toString(), { total: c.totalQuantity ?? 0, claimed: 0, remaining: c.totalQuantity ?? 0, redeemed: 0, customers: 0 });
  for (const s of stock) Object.assign(map.get(s._id.toString()), { total: s.total, claimed: s.claimed, remaining: s.remaining });
  for (const r of redeemed) map.get(r._id.toString()).redeemed = r.n;
  for (const r of customers) map.get(r._id.toString()).customers = r.c.length;
  return map;
}

function templateSummary(v) {
  if (!v) return null;
  return {
    id: v._id.toString(),
    name: v.name,
    codePrefix: v.codePrefix ?? null,
    discountType: v.discountType,
    discountValue: v.discountValue,
    maxDiscountAmount: v.maxDiscountAmount ?? null,
    minInvoiceAmount: v.minInvoiceAmount ?? 0,
    validDurationDays: v.validDurationDays,
    applicableAreas: v.applicableAreas ?? [],
    tableTypes: v.tableTypes ?? [],
    status: v.status,
  };
}

function toAdminDTO(c, s, voucher, now) {
  const status = adminStatusOf(c, s.remaining, now);
  return {
    id: c._id.toString(),
    code: c.code ?? null,
    name: c.name,
    description: c.description ?? '',
    claimMode: c.claimMode ?? null,
    pointsRequired: c.pointsRequired ?? 0,
    voucherId: c.voucherId ? c.voucherId.toString() : null,
    voucher: templateSummary(voucher),
    totalQuantity: c.totalQuantity ?? null,
    maxClaimsPerCustomer: c.maxClaimsPerCustomer ?? 1,
    claimStartAt: isoOrNull(c.claimStartAt),
    claimEndAt: c.noEndDate ? null : isoOrNull(c.claimEndAt),
    noEndDate: Boolean(c.noEndDate),
    flashDrop: {
      enabled: Boolean(c.flashDrop?.enabled),
      openTime: c.flashDrop?.openTime ?? null,
      closeTime: c.flashDrop?.closeTime ?? null,
      weekdays: c.flashDrop?.weekdays ?? [],
    },
    status,
    publishedAt: isoOrNull(c.publishedAt),
    stats: {
      totalQuantity: s.total,
      claimedQuantity: s.claimed,
      remainingQuantity: s.remaining,
      claimRate: pct(s.claimed, s.total),
      redeemedCount: s.redeemed,
      burnRate: pct(s.redeemed, s.claimed),
      customerCount: s.customers,
    },
    // M26: "Chỉnh sửa" chỉ với Sắp mở (và bản nháp qua wizard); "Tăng ngân sách" với Hết lượt
    canEdit: status === 'DRAFT' || status === 'UPCOMING',
    canAddBudget: status === 'SOLD_OUT' || status === 'ACTIVE',
    paused: Boolean(c.paused),
    audience: c.audience ?? 'ALL',
    targetCustomerCount: c.targetCustomerIds?.length ?? 0,
    closedAt: isoOrNull(c.closedAt),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

async function buildDTOs(campaigns, now) {
  const [stats, vouchers] = await Promise.all([statsOf(campaigns), Voucher.find({ _id: { $in: campaigns.map((c) => c.voucherId).filter(Boolean) } })]);
  const vmap = new Map(vouchers.map((v) => [v._id.toString(), v]));
  return campaigns.map((c) => toAdminDTO(c, stats.get(c._id.toString()), c.voucherId ? vmap.get(c.voucherId.toString()) : null, now));
}

async function filteredDTOs({ tab, q, claimMode, month }, now) {
  const filter = { status: { $ne: 'CANCELLED' } };
  if (claimMode) filter.claimMode = claimMode;
  if (q) {
    const re = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: re }, { code: re }];
  }
  if (month) {
    const [from, to] = monthRange(month);
    Object.assign(filter, { claimStartAt: { $lt: to }, claimEndAt: { $gt: from } });
  }
  const campaigns = await Campaign.find(filter).sort({ createdAt: -1, _id: -1 });
  const all = await buildDTOs(campaigns, now);
  const counts = { all: all.length, DRAFT: 0, ACTIVE: 0, UPCOMING: 0, SOLD_OUT: 0, ENDED: 0, PAUSED: 0 };
  for (const d of all) if (d.status in counts) counts[d.status] += 1;
  return { items: tab === 'all' ? all : all.filter((d) => d.status === tab), counts };
}

async function kpis(now) {
  const published = await Campaign.find({ status: 'PUBLISHED' });
  const stats = await statsOf(published);
  let active = 0;
  let upcoming = 0;
  for (const c of published) {
    const st = displayStatusOf(c, stats.get(c._id.toString()).remaining, now);
    if (st === 'ACTIVE') active += 1;
    if (st === 'UPCOMING') upcoming += 1;
  }
  const [claimsToday, [burn]] = await Promise.all([
    CampaignClaim.countDocuments({ claimedAt: { $gte: vnDayStart(now) } }),
    CustomerVoucher.aggregate([
      { $match: { campaignId: { $ne: null } } },
      { $group: { _id: null, issued: { $sum: 1 }, redeemed: { $sum: { $cond: [{ $eq: ['$status', 'REDEEMED'] }, 1, 0] } } } },
    ]),
  ]);
  return { activeCount: active, upcomingCount: upcoming, claimsToday, burnRate: pct(burn?.redeemed ?? 0, burn?.issued ?? 0) };
}

/** M26: danh sách + số đếm tab + KPI. */
export async function listCampaigns(query, now = new Date()) {
  const { items, counts } = await filteredDTOs(query, now);
  const { page, limit } = query;
  return {
    items: items.slice((page - 1) * limit, page * limit),
    meta: { page, limit, total: items.length, counts, kpis: await kpis(now), serverTime: now.toISOString() },
  };
}

const STATUS_LABEL = { DRAFT: 'Nháp', UPCOMING: 'Sắp mở', ACTIVE: 'Đang mở', SOLD_OUT: 'Hết lượt', ENDED: 'Đã kết thúc', CANCELLED: 'Đã huỷ', PAUSED: 'Tạm dừng' };
const vnDateTime = (iso) => (iso ? new Date(new Date(iso).getTime() + VN_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ') : '');

/** TC-M26-10: xuất báo cáo hiệu quả (CSV UTF-8 có BOM) theo bộ lọc hiện tại. */
export async function exportCampaigns(query, now = new Date()) {
  const { items } = await filteredDTOs(query, now);
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['Mã chiến dịch', 'Tên chiến dịch', 'Trạng thái', 'Hình thức', 'Điểm đổi', 'Mẫu voucher', 'Bắt đầu', 'Kết thúc', 'Tổng phát hành', 'Đã phát', 'Tỷ lệ phát (%)', 'Đã sử dụng', 'Tỷ lệ sử dụng (%)', 'Số khách nhận'];
  const rows = items.map((d) =>
    [
      d.code,
      d.name,
      STATUS_LABEL[d.status] ?? d.status,
      d.claimMode === 'POINTS' ? 'Đổi bằng điểm' : d.claimMode === 'FREE' ? 'Nhận miễn phí' : '',
      d.claimMode === 'POINTS' ? d.pointsRequired : '',
      d.voucher?.name ?? '',
      vnDateTime(d.claimStartAt),
      d.noEndDate ? 'Không thời hạn' : vnDateTime(d.claimEndAt),
      d.stats.totalQuantity,
      d.stats.claimedQuantity,
      d.stats.claimRate ?? '',
      d.stats.redeemedCount,
      d.stats.burnRate ?? '',
      d.stats.customerCount,
    ]
      .map(esc)
      .join(','),
  );
  const stamp = vnDateTime(now.toISOString()).replace(/[: ]/g, '-');
  return { filename: `bao-cao-chien-dich-${stamp}.csv`, body: `﻿${[head.join(','), ...rows].join('\n')}\n` };
}

async function findOr404(id) {
  const c = await Campaign.findById(id);
  if (!c) throw new AppError('NOT_FOUND', 'Không tìm thấy chiến dịch');
  return c;
}

export async function getCampaign(id, now = new Date()) {
  const [dto] = await buildDTOs([await findOr404(id)], now);
  return dto;
}

const dupCodeError = (code) => new AppError('DUPLICATE', 'Mã chiến dịch đã tồn tại', [{ field: 'body.code', message: `Mã "${code}" đã được dùng cho chiến dịch khác` }]);
async function assertCodeFree(code, excludeId = null) {
  if (!code) return;
  if (await Campaign.exists({ code, ...(excludeId ? { _id: { $ne: excludeId } } : {}) })) throw dupCodeError(code);
}

// Gộp body vào document (chỉ các trường được gửi); không thời hạn → claimEndAt = mốc NO_END_DATE
function applyInput(c, input) {
  const keys = ['name', 'description', 'claimMode', 'pointsRequired', 'voucherId', 'totalQuantity', 'maxClaimsPerCustomer', 'noEndDate', 'audience', 'targetCustomerIds'];
  for (const k of keys) if (input[k] !== undefined) c[k] = input[k];
  if (input.code !== undefined && input.code !== null) c.code = input.code;
  if (input.claimStartAt !== undefined) c.claimStartAt = input.claimStartAt ? new Date(input.claimStartAt) : null;
  if (input.claimEndAt !== undefined) c.claimEndAt = input.claimEndAt ? new Date(input.claimEndAt) : null;
  if (input.flashDrop !== undefined) c.flashDrop = { openTime: null, closeTime: null, weekdays: [], ...input.flashDrop };
  if (c.claimMode === 'FREE') c.pointsRequired = 0;
  if (c.noEndDate) c.claimEndAt = NO_END_DATE;
  else if (c.claimEndAt && c.claimEndAt.getTime() === NO_END_DATE.getTime()) c.claimEndAt = null;
}

// Kiểm tra đủ điều kiện công bố trên dữ liệu đã gộp (TC-M27-04/05/07/09)
async function assertPublishable(c) {
  const candidate = {
    name: c.name,
    claimMode: c.claimMode ?? undefined,
    pointsRequired: c.pointsRequired ?? null,
    voucherId: c.voucherId ? c.voucherId.toString() : null,
    totalQuantity: c.totalQuantity ?? undefined,
    maxClaimsPerCustomer: c.maxClaimsPerCustomer ?? undefined,
    claimStartAt: c.claimStartAt ?? undefined,
    claimEndAt: c.noEndDate ? null : (c.claimEndAt ?? null),
    noEndDate: Boolean(c.noEndDate),
    flashDrop: { enabled: Boolean(c.flashDrop?.enabled), openTime: c.flashDrop?.openTime ?? null, closeTime: c.flashDrop?.closeTime ?? null, weekdays: c.flashDrop?.weekdays ?? [] },
  };
  const r = campaignPublishSchema.safeParse(candidate);
  if (c.audience === 'CUSTOMER_LIST' && !(c.targetCustomerIds?.length > 0)) {
    throw new AppError('VALIDATION_ERROR', 'Chiến dịch chưa đủ thông tin để công bố', [{ field: 'body.targetCustomerIds', message: 'Danh sách khách mục tiêu đang trống' }]);
  }
  if (!r.success) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Chiến dịch chưa đủ thông tin để công bố',
      r.error.issues.map((i) => ({ field: `body.${i.path.join('.')}`, message: i.message })),
    );
  }
  // Chỉ mẫu đang bật (không nháp / tạm dừng) – TC-M25-08/10, TC-M27-06
  const voucher = await Voucher.findOne({ _id: c.voucherId, status: 'ACTIVE' });
  if (!voucher) throw new AppError('VALIDATION_ERROR', 'Mẫu voucher không còn hoạt động', [{ field: 'body.voucherId', message: 'Mẫu voucher đang nháp hoặc tạm dừng, chọn mẫu đang bật' }]);
}

const snapshot = (c) => ({ code: c.code, name: c.name, status: c.status, claimMode: c.claimMode, pointsRequired: c.pointsRequired, totalQuantity: c.totalQuantity, voucherId: c.voucherId, claimStartAt: c.claimStartAt, claimEndAt: c.claimEndAt });

/** M27: tạo bản nháp (tự lưu lần đầu). Mã bỏ trống → tự sinh; trùng → 409 (TC-M27-03). */
export async function createDraft(input, { actor, requestId }, now = new Date()) {
  await assertCodeFree(input.code);
  const c = new Campaign({ status: 'DRAFT', claimMode: input.claimMode ?? 'FREE', createdBy: actor.id });
  applyInput(c, input);
  if (!c.code) c.code = await nextCampaignCode(now);
  try {
    await c.save();
  } catch (err) {
    if (err?.code === 11000) throw dupCodeError(c.code);
    throw err;
  }
  await AuditLog.create({ actorId: actor.id, action: 'CAMPAIGN_DRAFT_CREATE', entityType: 'Campaign', entityId: c._id, after: snapshot(c), requestId });
  return getCampaign(c._id, now);
}

// Đồng bộ tồn kho suất nhận với mẫu + tổng số lượng (chỉ khi chưa có lượt nhận)
async function syncAllocation(c, session) {
  await CampaignVoucher.deleteMany({ campaignId: c._id }, { session });
  await CampaignVoucher.create([{ campaignId: c._id, voucherId: c.voucherId, totalQuantity: c.totalQuantity, claimedQuantity: 0, remainingQuantity: c.totalQuantity }], { session });
}

/**
 * M27 lưu nháp / M26 "Chỉnh sửa" (TC-M26-05): DRAFT → lưu tự do; PUBLISHED chưa mở (Sắp mở) → phải hợp lệ đủ;
 * đang mở / hết lượt / kết thúc → 409 NOT_EDITABLE.
 */
export async function updateCampaign(id, input, { actor, requestId }, now = new Date()) {
  const c = await findOr404(id);
  const before = snapshot(c);
  if (c.status !== 'DRAFT') {
    const [dto] = await buildDTOs([c], now);
    if (dto.status !== 'UPCOMING') {
      throw new AppError('INVALID_STATE', 'Chỉ chỉnh sửa được chiến dịch sắp mở', [{ field: 'status', reason: 'NOT_EDITABLE', status: dto.status }]);
    }
  }
  if (input.code) await assertCodeFree(input.code, c._id);
  applyInput(c, input);
  if (c.status === 'DRAFT') {
    try {
      await c.save();
    } catch (err) {
      if (err?.code === 11000) throw dupCodeError(c.code);
      throw err;
    }
  } else {
    await assertPublishable(c);
    await mongoose.connection.transaction(async (session) => {
      await c.save({ session });
      await syncAllocation(c, session);
    });
  }
  await AuditLog.create({ actorId: actor.id, action: c.status === 'DRAFT' ? 'CAMPAIGN_DRAFT_UPDATE' : 'CAMPAIGN_UPDATE', entityType: 'Campaign', entityId: c._id, before, after: snapshot(c), requestId });
  return getCampaign(c._id, now);
}

/** M27 bước 4 "Công bố": DRAFT đủ dữ liệu → PUBLISHED, công bố ngay (announceAt = now), sinh tồn kho. */
export async function publishCampaign(id, { actor, requestId }, now = new Date()) {
  const c = await findOr404(id);
  if (c.status !== 'DRAFT') throw new AppError('INVALID_STATE', 'Chiến dịch đã được công bố', [{ field: 'status', reason: 'ALREADY_PUBLISHED' }]);
  await assertPublishable(c);
  await mongoose.connection.transaction(async (session) => {
    const updated = await Campaign.findOneAndUpdate(
      { _id: c._id, status: 'DRAFT' },
      { $set: { status: 'PUBLISHED', publishedAt: now, announceAt: c.claimStartAt < now ? c.claimStartAt : now } },
      { returnDocument: 'after', session },
    );
    if (!updated) throw new AppError('INVALID_STATE', 'Chiến dịch đã được công bố', [{ field: 'status', reason: 'ALREADY_PUBLISHED' }]);
    await syncAllocation(updated, session);
    await AuditLog.create([{ actorId: actor.id, action: 'CAMPAIGN_PUBLISH', entityType: 'Campaign', entityId: c._id, before: { status: 'DRAFT' }, after: snapshot(updated), requestId }], { session });
  });
  return getCampaign(c._id, now);
}

/** TC-M26-06/07: tăng ngân sách (số lượng) – chiến dịch đã công bố, chưa kết thúc. Hết lượt → về Đang mở. */
export async function addBudget(id, { quantity }, { actor, requestId }, now = new Date()) {
  const c = await findOr404(id);
  const [dto] = await buildDTOs([c], now);
  if (!['ACTIVE', 'SOLD_OUT'].includes(dto.status)) {
    throw new AppError('INVALID_STATE', 'Chỉ tăng ngân sách cho chiến dịch đang mở hoặc hết lượt', [{ field: 'status', reason: 'NOT_RUNNING', status: dto.status }]);
  }
  await mongoose.connection.transaction(async (session) => {
    const alloc = await CampaignVoucher.findOneAndUpdate(
      { campaignId: c._id },
      { $inc: { totalQuantity: quantity, remainingQuantity: quantity } },
      { sort: { _id: 1 }, returnDocument: 'after', session },
    );
    if (!alloc) throw new AppError('INVALID_STATE', 'Chiến dịch chưa có tồn kho voucher', [{ field: 'status', reason: 'NO_ALLOCATION' }]);
    await Campaign.updateOne({ _id: c._id }, { $inc: { totalQuantity: quantity } }, { session });
    await AuditLog.create(
      [{ actorId: actor.id, action: 'CAMPAIGN_ADD_BUDGET', entityType: 'Campaign', entityId: c._id, before: { totalQuantity: dto.stats.totalQuantity }, after: { totalQuantity: dto.stats.totalQuantity + quantity, added: quantity }, requestId }],
      { session },
    );
  });
  return getCampaign(c._id, now);
}

/** TC-M26-08: nhân bản → bản nháp mới đủ dữ liệu (tên + "(bản sao)", mã mới tự sinh). */
export async function cloneCampaign(id, { actor, requestId }, now = new Date()) {
  const src = await findOr404(id);
  const c = new Campaign({
    name: `${src.name} (bản sao)`.slice(0, 100),
    description: src.description,
    claimMode: src.claimMode,
    pointsRequired: src.pointsRequired,
    voucherId: src.voucherId,
    totalQuantity: src.totalQuantity,
    maxClaimsPerCustomer: src.maxClaimsPerCustomer,
    claimStartAt: src.claimStartAt,
    claimEndAt: src.claimEndAt,
    noEndDate: src.noEndDate,
    audience: src.audience ?? 'ALL',
    targetCustomerIds: [...(src.targetCustomerIds ?? [])],
    flashDrop: src.flashDrop ? { enabled: src.flashDrop.enabled, openTime: src.flashDrop.openTime, closeTime: src.flashDrop.closeTime, weekdays: [...(src.flashDrop.weekdays ?? [])] } : undefined,
    status: 'DRAFT',
    createdBy: actor.id,
  });
  c.code = await nextCampaignCode(now);
  await c.save();
  await AuditLog.create({ actorId: actor.id, action: 'CAMPAIGN_CLONE', entityType: 'Campaign', entityId: c._id, before: { sourceId: src._id.toString() }, after: snapshot(c), requestId });
  return getCampaign(c._id, now);
}
