import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { ShiftTemplate } from '../models/ShiftTemplate.js';
import { WorkPosition } from '../models/WorkPosition.js';
import { AppError } from '../utils/AppError.js';

// Thiết lập lịch tuần (Đợt 2, 23/12/2026): chủ quán / quản lý (shift.manage) đặt
// - vị trí làm việc (Quầy, Chạy khu…),
// - ca mẫu (giờ bắt đầu / kết thúc; không có giờ kết thúc = tới hết khách),
// - định biên: mỗi ca, mỗi thứ cần bao nhiêu người ở từng vị trí (vd thứ 2 ca tối: 1 Quầy + 3 Chạy khu).
// Lịch tuần sau (thứ 7 nhân viên đăng ký, chủ nhật quản lý xếp chỗ trống) tạo chỗ theo định biên này (Đợt 3–4).
// Quán chưa có ca mẫu nào → tự tạo 3 ca mặc định khi mở màn lần đầu.

export const MAX_POSITIONS = 20;
export const MAX_TEMPLATES = 10;
export const DEFAULT_TEMPLATES = [
  { defaultKey: 'MORNING', name: 'Ca sáng', startTime: '08:00', endTime: '16:00' },
  { defaultKey: 'EVENING', name: 'Ca tối', startTime: '16:00', endTime: '23:00' },
  { defaultKey: 'NIGHT', name: 'Ca khuya', startTime: '22:00', endTime: null },
];

const ACTIVE = { archivedAt: null };
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const sameName = (a, b) => a.trim().toLocaleLowerCase('vi') === b.trim().toLocaleLowerCase('vi');

const toPositionDTO = (p) => ({ id: String(p._id), name: p.name, sortOrder: p.sortOrder });

export function toTemplateDTO(t, activeIds = null) {
  const end = t.endTime ?? null;
  const duration = end === null ? null : (minutesOf(end) - minutesOf(t.startTime) + 1440) % 1440;
  return {
    id: String(t._id),
    name: t.name,
    startTime: t.startTime,
    endTime: end,
    untilClose: end === null, // tới hết khách
    overnight: end !== null && minutesOf(end) < minutesOf(t.startTime), // kết thúc hôm sau
    durationMinutes: duration,
    staffing: (t.staffing ?? [])
      .filter((s) => !activeIds || activeIds.has(String(s.positionId)))
      .map((s) => ({ weekday: s.weekday, positionId: String(s.positionId), count: s.count }))
      .sort((a, b) => a.weekday - b.weekday),
  };
}

async function ensureDefaultTemplates(actor) {
  if (await ShiftTemplate.exists({})) return;
  try {
    await ShiftTemplate.insertMany(
      DEFAULT_TEMPLATES.map((t) => ({ ...t, createdBy: actor?.id ?? null })),
      { ordered: false },
    );
  } catch (err) {
    // 2 người mở màn cùng lúc: bản kia đã tạo (unique defaultKey theo quán)
    if (err?.code !== 11000 && !err?.writeErrors?.every?.((e) => e.code === 11000)) throw err;
  }
}

/** GET /roster/setup: ca mẫu + vị trí + định biên của quán. */
export async function getSetup(actor) {
  await ensureDefaultTemplates(actor);
  const [positions, templates] = await Promise.all([
    WorkPosition.find(ACTIVE).sort({ sortOrder: 1, createdAt: 1 }).lean(),
    ShiftTemplate.find(ACTIVE).sort({ startTime: 1, createdAt: 1 }).lean(),
  ]);
  const activeIds = new Set(positions.map((p) => String(p._id)));
  return {
    positions: positions.map(toPositionDTO),
    templates: templates.map((t) => toTemplateDTO(t, activeIds)),
    limits: { positions: MAX_POSITIONS, templates: MAX_TEMPLATES },
  };
}

const audit = (ctx, action, entityType, entityId, before, after) =>
  AuditLog.create({ actorId: ctx.actor.id, action, entityType, entityId, before, after, requestId: ctx.requestId ?? null });

// ---------------- Vị trí ----------------

async function assertPositionNameFree(name, exceptId = null) {
  const list = await WorkPosition.find(ACTIVE, { name: 1 }).lean();
  if (list.some((p) => String(p._id) !== String(exceptId) && sameName(p.name, name))) {
    throw new AppError('DUPLICATE', `Đã có vị trí "${name}"`, [{ field: 'name', reason: 'POSITION_EXISTS' }]);
  }
  return list;
}

async function findPosition(id) {
  const p = await WorkPosition.findOne({ _id: id, ...ACTIVE });
  if (!p) throw new AppError('NOT_FOUND', 'Không tìm thấy vị trí');
  return p;
}

/** POST /roster/positions */
export async function createPosition({ name }, ctx) {
  const list = await assertPositionNameFree(name);
  if (list.length >= MAX_POSITIONS) throw new AppError('INVALID_STATE', `Quán đã có đủ ${MAX_POSITIONS} vị trí`, [{ reason: 'POSITION_LIMIT' }]);
  const last = await WorkPosition.findOne(ACTIVE, { sortOrder: 1 }).sort({ sortOrder: -1 }).lean();
  const p = await WorkPosition.create({ name, sortOrder: (last?.sortOrder ?? 0) + 1, createdBy: ctx.actor.id });
  await audit(ctx, 'ROSTER_POSITION_CREATE', 'WorkPosition', p._id, null, { name });
  return getSetup(ctx.actor);
}

/** PATCH /roster/positions/:id: đổi tên */
export async function renamePosition(id, { name }, ctx) {
  const p = await findPosition(id);
  await assertPositionNameFree(name, p._id);
  const before = { name: p.name };
  p.name = name;
  await p.save();
  await audit(ctx, 'ROSTER_POSITION_UPDATE', 'WorkPosition', p._id, before, { name });
  return getSetup(ctx.actor);
}

/** DELETE /roster/positions/:id: lưu trữ + bỏ vị trí khỏi định biên mọi ca mẫu */
export async function archivePosition(id, ctx) {
  const p = await findPosition(id);
  p.archivedAt = new Date();
  await p.save();
  await ShiftTemplate.updateMany({ 'staffing.positionId': p._id }, { $pull: { staffing: { positionId: p._id } } });
  await audit(ctx, 'ROSTER_POSITION_ARCHIVE', 'WorkPosition', p._id, { name: p.name }, null);
  return getSetup(ctx.actor);
}

// ---------------- Ca mẫu ----------------

async function findTemplate(id) {
  const t = await ShiftTemplate.findOne({ _id: id, ...ACTIVE });
  if (!t) throw new AppError('NOT_FOUND', 'Không tìm thấy ca mẫu');
  return t;
}

async function assertTemplateNameFree(name, exceptId = null) {
  const list = await ShiftTemplate.find(ACTIVE, { name: 1 }).lean();
  if (list.some((t) => String(t._id) !== String(exceptId) && sameName(t.name, name))) {
    throw new AppError('DUPLICATE', `Đã có ca "${name}"`, [{ field: 'name', reason: 'TEMPLATE_EXISTS' }]);
  }
  return list;
}

const templateSnapshot = (t) => ({ name: t.name, startTime: t.startTime, endTime: t.endTime ?? null });

/** POST /roster/templates */
export async function createTemplate({ name, startTime, endTime }, ctx) {
  await ensureDefaultTemplates(ctx.actor);
  const list = await assertTemplateNameFree(name);
  if (list.length >= MAX_TEMPLATES) throw new AppError('INVALID_STATE', `Quán đã có đủ ${MAX_TEMPLATES} ca mẫu`, [{ reason: 'TEMPLATE_LIMIT' }]);
  const t = await ShiftTemplate.create({ name, startTime, endTime, createdBy: ctx.actor.id });
  await audit(ctx, 'ROSTER_TEMPLATE_CREATE', 'ShiftTemplate', t._id, null, templateSnapshot(t));
  return getSetup(ctx.actor);
}

/** PATCH /roster/templates/:id: đổi tên / giờ */
export async function updateTemplate(id, patch, ctx) {
  const t = await findTemplate(id);
  if (patch.name !== undefined) await assertTemplateNameFree(patch.name, t._id);
  const next = { ...templateSnapshot(t), ...patch };
  if (next.endTime === next.startTime) {
    throw new AppError('VALIDATION_ERROR', 'Giờ kết thúc phải khác giờ bắt đầu', [{ field: 'endTime', reason: 'SAME_TIME' }]);
  }
  const before = templateSnapshot(t);
  Object.assign(t, next);
  await t.save();
  await audit(ctx, 'ROSTER_TEMPLATE_UPDATE', 'ShiftTemplate', t._id, before, templateSnapshot(t));
  return getSetup(ctx.actor);
}

/** DELETE /roster/templates/:id: lưu trữ */
export async function archiveTemplate(id, ctx) {
  const t = await findTemplate(id);
  t.archivedAt = new Date();
  await t.save();
  await audit(ctx, 'ROSTER_TEMPLATE_ARCHIVE', 'ShiftTemplate', t._id, templateSnapshot(t), null);
  return getSetup(ctx.actor);
}

/**
 * PUT /roster/templates/:id/staffing: thay toàn bộ định biên của 1 ca mẫu.
 * Dòng count = 0 bị bỏ; trùng (thứ, vị trí) → 400; vị trí phải là vị trí đang dùng của quán.
 */
export async function setStaffing(id, { staffing }, ctx) {
  const t = await findTemplate(id);
  const seen = new Set();
  for (const s of staffing) {
    const key = `${s.weekday}:${s.positionId}`;
    if (seen.has(key)) throw new AppError('VALIDATION_ERROR', 'Mỗi vị trí chỉ có 1 dòng cho mỗi thứ', [{ field: 'staffing', reason: 'DUPLICATE_ROW' }]);
    seen.add(key);
  }
  const rows = staffing.filter((s) => s.count > 0);
  const ids = [...new Set(rows.map((s) => s.positionId))];
  const found = await WorkPosition.countDocuments({ _id: { $in: ids }, ...ACTIVE });
  if (found !== ids.length) throw new AppError('VALIDATION_ERROR', 'Có vị trí không còn trong quán, hãy tải lại trang', [{ field: 'staffing', reason: 'POSITION_NOT_FOUND' }]);
  const before = toTemplateDTO(t).staffing;
  t.staffing = rows
    .map((s) => ({ weekday: s.weekday, positionId: new mongoose.Types.ObjectId(s.positionId), count: s.count }))
    .sort((a, b) => a.weekday - b.weekday);
  await t.save();
  await audit(ctx, 'ROSTER_STAFFING_UPDATE', 'ShiftTemplate', t._id, { staffing: before }, { staffing: toTemplateDTO(t).staffing });
  return getSetup(ctx.actor);
}
