import { Customer } from '../models/Customer.js';
import { Setting } from '../models/Setting.js';
import { AuditLog } from '../models/AuditLog.js';
import { AppError } from '../utils/AppError.js';
import { storeSettingKey } from '../utils/tenant.js';
import { notifySafe } from './notification.service.js';

// Hạng thành viên theo từng quán (chốt 14/12/2026):
// - 4 hạng cố định MEMBER / SILVER / GOLD / PLATINUM (tên hiển thị Member / Bạc / Vàng / Bạch kim).
// - Chủ quán đặt ngưỡng điểm xét hạng, số ngày không hoạt động trước khi tụt hạng, quyền lợi (văn bản, cập nhật sau).
// - Lên hạng: điểm xét hạng (tierPoints, tăng theo điểm tích luỹ) đạt ngưỡng -> lên ngay.
// - Tụt hạng: không có hoá đơn tích điểm trong N ngày (tính từ lần hoạt động / đổi hạng gần nhất) -> tụt 1 hạng,
//   điểm xét hạng hạ về mức sàn của hạng mới; N ngày tiếp vẫn không hoạt động -> tụt tiếp. N = 0: không tụt hạng.
// - Không ảnh hưởng cách tính điểm và số dư điểm đổi quà.

export const TIER_CODES = ['MEMBER', 'SILVER', 'GOLD', 'PLATINUM'];
export const TIER_NAMES = { MEMBER: 'Member', SILVER: 'Bạc', GOLD: 'Vàng', PLATINUM: 'Bạch kim' };
const CONFIG_KEY = 'tierConfig';
const DAY_MS = 86400e3;
const LIVE = ['ACTIVE', 'LOCKED'];

export const DEFAULT_TIER_CONFIG = Object.freeze({
  tiers: [
    { code: 'MEMBER', minPoints: 0, benefits: '' },
    { code: 'SILVER', minPoints: 1000, benefits: '' },
    { code: 'GOLD', minPoints: 3000, benefits: '' },
    { code: 'PLATINUM', minPoints: 5000, benefits: '' },
  ],
  inactivityDays: 90,
});

const withNames = (cfg) => ({
  tiers: TIER_CODES.map((code) => {
    const t = cfg.tiers.find((x) => x.code === code) ?? DEFAULT_TIER_CONFIG.tiers.find((x) => x.code === code);
    return { code, name: TIER_NAMES[code], minPoints: t.minPoints, benefits: t.benefits ?? '' };
  }),
  inactivityDays: cfg.inactivityDays ?? DEFAULT_TIER_CONFIG.inactivityDays,
});

/** Cấu hình hạng của quán đang làm việc (chưa cấu hình -> mặc định). */
export async function getTierConfig(session = null) {
  const doc = await Setting.findById(storeSettingKey(CONFIG_KEY)).session(session).lean();
  const value = doc?.value ?? DEFAULT_TIER_CONFIG;
  return { ...withNames(value), updatedAt: doc?.updatedAt ? doc.updatedAt.toISOString() : null };
}

/** Hạng cao nhất có ngưỡng <= điểm. */
export function tierFor(config, points) {
  let found = config.tiers[0];
  for (const t of config.tiers) if ((points ?? 0) >= t.minPoints) found = t;
  return found;
}

const indexOf = (code) => Math.max(0, TIER_CODES.indexOf(code));

/**
 * Đưa hạng của 1 khách về đúng theo điểm xét hạng hiện tại (gọi sau mọi thay đổi tierPoints, trong cùng transaction).
 * Update có điều kiện theo hạng cũ (an toàn khi chạy song song). Ghi audit khi đổi hạng.
 * @returns {Promise<null | { from: string, to: string, upgraded: boolean }>}
 */
export async function syncTier(customer, { session = null, config = null, reason = 'POINTS', now = new Date() } = {}) {
  if (!customer) return null;
  const cfg = config ?? (await getTierConfig(session));
  const target = tierFor(cfg, customer.tierPoints).code;
  const from = customer.customerTier ?? 'MEMBER';
  if (target === from) return null;
  const updated = await Customer.findOneAndUpdate(
    { _id: customer._id, customerTier: customer.customerTier },
    { $set: { customerTier: target, tierChangedAt: now } },
    { returnDocument: 'after', session },
  );
  if (!updated) return null;
  await AuditLog.create(
    [
      {
        actorId: null,
        action: 'CUSTOMER_TIER_CHANGE',
        entityType: 'Customer',
        entityId: customer._id,
        before: { customerTier: from },
        after: { customerTier: target, tierPoints: customer.tierPoints },
        reason,
      },
    ],
    { session },
  );
  return { from, to: target, upgraded: indexOf(target) > indexOf(from) };
}

/** Thông báo đổi hạng cho khách (gọi SAU khi transaction commit). */
export async function notifyTierChange(userId, change) {
  if (!userId || !change) return null;
  const name = TIER_NAMES[change.to] ?? change.to;
  return notifySafe(userId, {
    type: 'SYSTEM',
    title: change.upgraded ? `Chúc mừng bạn lên hạng ${name}` : `Hạng thành viên của bạn đã chuyển về ${name}`,
    message: change.upgraded
      ? `Bạn đã đạt hạng ${name}. Cảm ơn bạn đã gắn bó với quán!`
      : `Do chưa phát sinh hoạt động trong thời gian quy định, hạng thành viên của bạn đã chuyển về ${name}. Tích thêm điểm để lên lại hạng nhé!`,
    referenceType: 'CUSTOMER',
  });
}

// ===================== API chủ quán =====================

/**
 * Lưu cấu hình hạng của quán rồi xếp lại hạng cho mọi khách của quán theo điểm xét hạng.
 * @returns {{ config, changed: boolean, recalculated: number }}
 */
export async function updateTierConfig(input, { actor, requestId }, now = new Date()) {
  const before = await getTierConfig();
  const value = {
    tiers: TIER_CODES.map((code) => {
      const t = input.tiers.find((x) => x.code === code);
      return { code, minPoints: t.minPoints, benefits: t.benefits ?? '' };
    }),
    inactivityDays: input.inactivityDays,
  };
  const plain = (c) => JSON.stringify({ tiers: c.tiers.map(({ code, minPoints, benefits }) => ({ code, minPoints, benefits })), inactivityDays: c.inactivityDays });
  if (plain(before) === plain(value)) return { config: before, changed: false, recalculated: 0 };

  await Setting.updateOne({ _id: storeSettingKey(CONFIG_KEY) }, { $set: { value, updatedBy: actor.id } }, { upsert: true });
  const config = await getTierConfig();

  // Xếp lại hạng theo khoảng điểm của từng hạng (khách đang ở hạng khác với khoảng điểm của mình)
  let recalculated = 0;
  for (let i = 0; i < config.tiers.length; i += 1) {
    const t = config.tiers[i];
    const next = config.tiers[i + 1];
    const range = i === 0 ? { $lt: next.minPoints } : next ? { $gte: t.minPoints, $lt: next.minPoints } : { $gte: t.minPoints };
    const res = await Customer.updateMany(
      { status: { $in: LIVE }, tierPoints: range, customerTier: { $ne: t.code } },
      { $set: { customerTier: t.code, tierChangedAt: now } },
    );
    recalculated += res.modifiedCount;
  }

  await AuditLog.create({
    actorId: actor.id,
    action: 'TIER_CONFIG_UPDATE',
    entityType: 'Setting',
    entityId: actor.id,
    before: { tiers: before.tiers.map(({ code, minPoints }) => ({ code, minPoints })), inactivityDays: before.inactivityDays },
    after: { tiers: config.tiers.map(({ code, minPoints }) => ({ code, minPoints })), inactivityDays: config.inactivityDays, recalculated },
    requestId,
  });
  return { config, changed: true, recalculated };
}

// ===================== Khách hàng =====================

/** Mốc tính "không hoạt động": lần hoạt động / đổi hạng / tạo hồ sơ gần nhất. */
const activityAnchor = (c) =>
  [c.lastActivityAt, c.tierChangedAt, c.createdAt].filter(Boolean).reduce((a, b) => (a > b ? a : b), new Date(0));

/** Hạng của tôi (khách, quán đang chọn): hạng hiện tại, hạng kế tiếp, điểm còn thiếu, hạn tụt hạng. */
export async function getMyTier(actor, now = new Date()) {
  if (actor.role !== 'CUSTOMER') throw new AppError('FORBIDDEN', 'Chức năng chỉ dành cho khách hàng');
  if (!actor.customerId) throw new AppError('NOT_FOUND', 'Bạn chưa là hội viên của quán nào', [{ reason: 'NO_MEMBERSHIP' }]);
  const c = await Customer.findById(actor.customerId).lean();
  if (!c) throw new AppError('NOT_FOUND', 'Không tìm thấy hồ sơ hội viên');
  const config = await getTierConfig();
  const idx = indexOf(c.customerTier);
  const current = config.tiers[idx];
  const next = config.tiers[idx + 1] ?? null;
  const tierPoints = c.tierPoints ?? 0;
  const canDrop = idx > 0 && config.inactivityDays > 0;
  return {
    current,
    next,
    tierPoints,
    pointsToNext: next ? Math.max(0, next.minPoints - tierPoints) : 0,
    inactivityDays: config.inactivityDays,
    lastActivityAt: c.lastActivityAt ? new Date(c.lastActivityAt).toISOString() : null,
    // Hết ngày này mà chưa có hoá đơn tích điểm thì tụt 1 hạng (null: hạng thấp nhất / quán tắt tụt hạng)
    downgradeAt: canDrop ? new Date(activityAnchor(c).getTime() + config.inactivityDays * DAY_MS).toISOString() : null,
    tiers: config.tiers,
  };
}

// ===================== Job tụt hạng =====================

/**
 * Tụt 1 hạng cho khách không hoạt động quá N ngày (chạy trong ngữ cảnh từng quán, jobs/tier-downgrade.job.js).
 * Điểm xét hạng hạ về mức sàn của hạng mới. Update có điều kiện theo hạng cũ: chạy chồng không tụt 2 lần.
 * @returns {{ downgraded: number }}
 */
export async function downgradeInactive(now = new Date()) {
  const config = await getTierConfig();
  if (!config.inactivityDays) return { downgraded: 0 };
  const cutoff = new Date(now.getTime() - config.inactivityDays * DAY_MS);
  const due = await Customer.find({
    status: { $in: LIVE },
    customerTier: { $ne: 'MEMBER' },
    createdAt: { $lte: cutoff },
    $and: [
      { $or: [{ lastActivityAt: null }, { lastActivityAt: { $lte: cutoff } }] },
      { $or: [{ tierChangedAt: null }, { tierChangedAt: { $lte: cutoff } }] },
    ],
  })
    .limit(500)
    .lean();

  let downgraded = 0;
  for (const c of due) {
    const lower = config.tiers[Math.max(0, indexOf(c.customerTier) - 1)];
    const updated = await Customer.findOneAndUpdate(
      { _id: c._id, customerTier: c.customerTier },
      { $set: { customerTier: lower.code, tierPoints: Math.min(c.tierPoints ?? 0, lower.minPoints), tierChangedAt: now } },
      { returnDocument: 'after' },
    );
    if (!updated) continue;
    downgraded += 1;
    await AuditLog.create({
      actorId: null,
      action: 'CUSTOMER_TIER_CHANGE',
      entityType: 'Customer',
      entityId: c._id,
      before: { customerTier: c.customerTier, tierPoints: c.tierPoints ?? 0 },
      after: { customerTier: lower.code, tierPoints: updated.tierPoints },
      reason: 'INACTIVITY',
    });
    await notifyTierChange(c.userId, { from: c.customerTier, to: lower.code, upgraded: false });
  }
  return { downgraded };
}
