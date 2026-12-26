import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Shift } from '../models/Shift.js';
import { ShiftTemplate } from '../models/ShiftTemplate.js';
import { User } from '../models/User.js';
import { WorkPosition } from '../models/WorkPosition.js';
import { Setting } from '../models/Setting.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { AppError } from '../utils/AppError.js';
import { currentStoreId, storeFilter, storeSettingKey } from '../utils/tenant.js';
import { reviewersOf } from './attendance.service.js';
import { notifySafe } from './notification.service.js';

// Thiết lập lịch tuần (Đợt 2, 23/12/2026): chủ quán / quản lý (shift.manage) đặt
// - vị trí làm việc (Quầy, Chạy khu…),
// - ca mẫu (giờ bắt đầu / kết thúc; không có giờ kết thúc = tới hết khách),
// - định biên: mỗi ca, mỗi thứ cần bao nhiêu người ở từng vị trí (vd thứ 2 ca tối: 1 Quầy + 3 Chạy khu).
// Lịch tuần sau (thứ 2 – thứ 7 nhân viên đăng ký, chủ nhật quản lý xếp chỗ trống) tạo chỗ theo định biên này (Đợt 3–4).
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

// =====================================================================================
// Đợt 3: thứ 2 – thứ 7 nhân viên đăng ký lịch tuần sau
// =====================================================================================
// - Tuần = thứ 2 → chủ nhật (giờ VN). Lịch đang đăng ký luôn là TUẦN SAU; mở đăng ký từ thứ 2 tới hết thứ 7 của tuần trước đó
//   (00:00 → 24:00 giờ VN). Chủ nhật khoá: quản lý xếp người vào chỗ còn trống (Đợt 4).
// - Lúc mở đăng ký, hệ thống tạo các ca của tuần từ ca mẫu + số người theo thứ (mỗi ca mẫu 1 ca / ngày có cần người).
//   Tới trước thứ 2, ca CHƯA ai đăng ký được cập nhật theo thiết lập mới nhất (ca có người rồi thì giữ nguyên).
// - Đăng ký = có lịch chính thức luôn, ai trước được trước theo từng chỗ (Quầy, Chạy khu…). Hết chỗ → 409 SLOT_FULL
//   (update có điều kiện: 2 người bấm cùng lúc vào chỗ cuối chỉ 1 người được).
// - Không đăng ký 2 ca chồng giờ (ca tới hết khách tính là 8 tiếng).
// - Mỗi người 1 ca / ngày (27/12/2026, tính theo ngày bắt đầu ca): muốn làm ca thứ 2 phải gửi yêu cầu, quản lý duyệt mới có lịch.
// - Đổi ý (26/12/2026): tự huỷ được trong 10 phút kể từ lúc đăng ký (đăng ký 23:55 thứ 7 vẫn đủ 10 phút); quá 10 phút giữ nguyên, chỉ quản lý đổi được.
// - Chỉ tài khoản loại Nhân viên (kể cả quản lý) đăng ký; tài khoản quầy / chủ quán không.

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const VN_MS = 7 * HOUR_MS;
export const SIGNUP_CHANGE_MS = 10 * MINUTE_MS; // tự huỷ chỗ vừa đăng ký trong 10 phút
export const UNTIL_CLOSE_ASSUMED_HOURS = 8; // ca tới hết khách: coi như 8 tiếng khi xét chồng giờ

const vnDay = (t) => new Date(t.getTime() + VN_MS).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const mondayOf = (day) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const vnAt = (day, hhmm) => new Date(`${day}T${hhmm}:00+07:00`);
const iso = (d) => (d ? new Date(d).toISOString() : null);

/** Tuần đang đăng ký (tuần sau) + khung giờ đăng ký (00:00 thứ 2 → 24:00 thứ 7 của tuần trước đó; 26/12/2026, trước đây chỉ thứ 7). */
export function signupWindow(now = new Date()) {
  const weekStart = addDays(mondayOf(vnDay(now)), 7);
  const opensAt = vnAt(addDays(weekStart, -7), '00:00');
  const closesAt = vnAt(addDays(weekStart, -1), '00:00');
  const status = now < opensAt ? 'NOT_OPEN' : now < closesAt ? 'OPEN' : 'CLOSED';
  return { weekStart, weekEnd: addDays(weekStart, 6), opensAt, closesAt, status };
}

function assertSignupUser(actor) {
  if (actor.role !== 'STAFF' || (actor.staffType ?? 'EMPLOYEE') !== 'EMPLOYEE') {
    throw new AppError('FORBIDDEN', 'Chỉ tài khoản nhân viên mới đăng ký lịch làm việc');
  }
}

/** Các ca của tuần theo thiết lập hiện tại (chưa ghi DB). */
async function desiredWeek(weekStart, actor) {
  const [templates, positions] = await Promise.all([ShiftTemplate.find(ACTIVE).lean(), WorkPosition.find(ACTIVE).lean()]);
  const posName = new Map(positions.map((p) => [String(p._id), p.name]));
  const out = [];
  for (const t of templates) {
    for (let i = 0; i < 7; i += 1) {
      const day = addDays(weekStart, i);
      const slots = (t.staffing ?? [])
        .filter((s) => s.weekday === i + 1 && posName.has(String(s.positionId)))
        .map((s) => ({ positionId: s.positionId, positionName: posName.get(String(s.positionId)), count: s.count }));
      if (!slots.length) continue;
      const start = vnAt(day, t.startTime);
      const end = t.endTime ? vnAt(t.endTime <= t.startTime ? addDays(day, 1) : day, t.endTime) : null;
      out.push({
        shiftDate: day, name: t.name, startAt: start, plannedStartAt: start, plannedEndAt: end, untilClose: !t.endTime,
        templateId: t._id, weekStart, slots, assignments: [], staffIds: [], scheduledBy: actor.id, status: 'SCHEDULED',
      });
    }
  }
  return out;
}

const shiftShape = (s) => JSON.stringify([s.name, iso(s.startAt), iso(s.plannedEndAt), !!s.untilClose, (s.slots ?? []).map((x) => [String(x.positionId), x.positionName, x.count])]);
const noAssignments = { 'assignments.0': { $exists: false }, 'doubleRequests.0': { $exists: false } };

/** Tạo / cập nhật các ca của tuần theo ca mẫu. Chỉ chạy trước khi tuần bắt đầu; ca đã có người đăng ký giữ nguyên. */
export async function ensureWeek(weekStart, actor, now = new Date()) {
  if (now >= vnAt(weekStart, '00:00')) return;
  const [desired, existing] = await Promise.all([desiredWeek(weekStart, actor), Shift.find({ weekStart, templateId: { $ne: null } }).lean()]);
  const key = (s) => `${s.templateId}:${s.shiftDate}`;
  const want = new Map(desired.map((s) => [key(s), s]));
  const have = new Map(existing.map((s) => [key(s), s]));
  const toInsert = desired.filter((s) => !have.has(key(s)));
  if (toInsert.length) {
    try {
      await Shift.insertMany(toInsert, { ordered: false });
    } catch (err) {
      // 2 người mở cùng lúc: bản kia đã tạo (unique ca mẫu + ngày)
      if (err?.code !== 11000 && !err?.writeErrors?.every?.((e) => e.code === 11000)) throw err;
    }
  }
  for (const s of existing) {
    if (s.assignments?.length || s.doubleRequests?.length) continue;
    const next = want.get(key(s));
    if (!next) await Shift.deleteOne({ _id: s._id, ...noAssignments });
    else if (shiftShape(next) !== shiftShape(s)) {
      const { name, startAt, plannedStartAt, plannedEndAt, untilClose, slots } = next;
      await Shift.updateOne({ _id: s._id, ...noAssignments }, { $set: { name, startAt, plannedStartAt, plannedEndAt, untilClose, slots } });
    }
  }
}

export const endOf = (s) => (s.plannedEndAt ? new Date(s.plannedEndAt) : new Date(new Date(s.startAt).getTime() + UNTIL_CLOSE_ASSUMED_HOURS * HOUR_MS));

/** Các ca khác đã xếp cho người này trong cùng ngày (theo ngày bắt đầu ca). */
export const sameDayShifts = (userId, shiftDate, exceptIds = []) =>
  Shift.find({ _id: { $nin: exceptIds }, shiftDate, staffIds: userId, scheduledBy: { $ne: null } }).sort({ startAt: 1 }).lean();
export const doubleShiftError = (message) => new AppError('INVALID_STATE', message, [{ reason: 'DOUBLE_SHIFT' }]);
export const SELF_DOUBLE_MESSAGE = 'Bạn không tự duyệt ca thứ 2 trong ngày cho mình, cần chủ quán hoặc quản lý khác duyệt';

/** Còn bao lâu (ms) người tự đăng ký được huỷ; null = đã giữ nguyên hoặc do quản lý xếp. Trả số ms còn lại để không phụ thuộc đồng hồ điện thoại. */
function changeLeftMs(a, now) {
  if ((a.source ?? 'SIGNUP') !== 'SIGNUP' || !a.at) return null;
  const left = new Date(a.at).getTime() + SIGNUP_CHANGE_MS - now.getTime();
  return left > 0 ? left : null;
}

/** Lưới đăng ký của tuần: từng ngày → từng ca → từng vị trí (số chỗ, ai đã đăng ký, còn mấy chỗ). */
async function weekView(weekStart, actor, now) {
  const shifts = await Shift.find({ weekStart, templateId: { $ne: null } }).sort({ startAt: 1 }).lean();
  const ids = [...new Set(shifts.flatMap((s) => (s.assignments ?? []).map((a) => String(a.userId))))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }, { fullName: 1 }).lean() : [];
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const me = String(actor.id);
  const mine = [];
  const dto = (s) => {
    const my = (s.assignments ?? []).find((a) => String(a.userId) === me);
    if (my) mine.push(s);
    return {
      id: String(s._id),
      templateId: String(s.templateId), // gom các ngày của cùng 1 ca thành 1 hàng trên bảng tuần
      name: s.name,
      startAt: iso(s.plannedStartAt ?? s.startAt),
      endAt: iso(s.plannedEndAt),
      untilClose: !!s.untilClose,
      myPositionId: my ? String(my.positionId) : null,
      myRequestPositionId: String((s.doubleRequests ?? []).find((r) => String(r.userId) === me)?.positionId ?? '') || null, // ca thứ 2 trong ngày, chờ duyệt
      slots: (s.slots ?? []).map((sl) => {
        const taken = (s.assignments ?? []).filter((a) => String(a.positionId) === String(sl.positionId));
        return {
          positionId: String(sl.positionId),
          positionName: sl.positionName,
          count: sl.count,
          left: Math.max(0, sl.count - taken.length),
          taken: taken.map((a) => ({ id: String(a.userId), fullName: nameOf.get(String(a.userId)) ?? null, mine: String(a.userId) === me, source: a.source ?? 'SIGNUP', changeLeftMs: changeLeftMs(a, now) })),
        };
      }),
    };
  };
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart, i);
    return { date, weekday: i + 1, shifts: shifts.filter((s) => s.shiftDate === date).map(dto) };
  });
  const minutes = mine.filter((s) => s.plannedEndAt).reduce((m, s) => m + Math.round((endOf(s) - new Date(s.startAt)) / MINUTE_MS), 0);
  const slots = shifts.reduce((n, s) => n + (s.slots ?? []).reduce((k, x) => k + x.count, 0), 0);
  const filled = shifts.reduce((n, s) => n + (s.slots ?? []).reduce((k, x) => k + Math.min(x.count, (s.assignments ?? []).filter((a) => String(a.positionId) === String(x.positionId)).length), 0), 0);
  return {
    days,
    mine: { count: mine.length, minutes, untilCloseCount: mine.filter((s) => s.untilClose).length },
    summary: { slots, filled, missing: slots - filled },
  };
}

/** Các ca mẫu đang dùng: vẽ sẵn khung bảng tuần khi chưa có chỗ nào (chưa nhập số người). */
async function templateRows() {
  const list = await ShiftTemplate.find(ACTIVE).sort({ startTime: 1 }).lean();
  return list.map((t) => ({ id: String(t._id), name: t.name, startTime: t.startTime, endTime: t.endTime ?? null }));
}

/** GET /roster/signup: lịch tuần sau để đăng ký (nhân viên). Chưa tới giờ mở → chỉ báo giờ mở. */
export async function getSignup(actor, now = new Date()) {
  assertSignupUser(actor);
  const w = signupWindow(now);
  if (w.status !== 'NOT_OPEN') await ensureWeek(w.weekStart, actor, now);
  const view =
    w.status === 'NOT_OPEN' ? { days: [], mine: { count: 0, minutes: 0, untilCloseCount: 0 }, summary: { slots: 0, filled: 0, missing: 0 } } : await weekView(w.weekStart, actor, now);
  const published = await publishedOf(w.weekStart);
  return { weekStart: w.weekStart, weekEnd: w.weekEnd, opensAt: iso(w.opensAt), closesAt: iso(w.closesAt), status: w.status, published: !!published, templates: await templateRows(), ...view };
}

function assertOpen(w) {
  if (w.status === 'NOT_OPEN') throw new AppError('INVALID_STATE', 'Chưa tới giờ đăng ký: lịch tuần sau mở đăng ký từ thứ 2', [{ reason: 'SIGNUP_NOT_OPEN' }]);
  if (w.status === 'CLOSED') throw new AppError('INVALID_STATE', 'Đã hết giờ đăng ký (hết thứ 7). Quản lý sẽ xếp các chỗ còn trống, cần đổi lịch hãy báo quản lý.', [{ reason: 'SIGNUP_CLOSED' }]);
}

const fmtShift = (s) => {
  const vn = new Date(new Date(s.startAt).getTime() + VN_MS);
  const wd = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'][vn.getUTCDay()];
  return `${s.name} ${wd.toLowerCase()} ${s.shiftDate.slice(8)}/${s.shiftDate.slice(5, 7)}`;
};

/**
 * POST /roster/signup: đăng ký 1 chỗ (ca + vị trí) của tuần sau.
 * Đã có ca trong ngày đó → DOUBLE_SHIFT; gửi lại với requestDouble = true → tạo yêu cầu chờ quản lý duyệt.
 */
export async function signUp(actor, { shiftId, positionId, requestDouble = false, reason }, now = new Date()) {
  assertSignupUser(actor);
  const w = signupWindow(now);
  assertOpen(w);
  await ensureWeek(w.weekStart, actor, now);
  const shift = await Shift.findOne({ _id: shiftId, weekStart: w.weekStart, templateId: { $ne: null } }).lean();
  if (!shift) throw new AppError('NOT_FOUND', 'Không tìm thấy ca này trong lịch tuần sau, hãy tải lại trang');
  const slot = (shift.slots ?? []).find((s) => String(s.positionId) === positionId);
  if (!slot) throw new AppError('VALIDATION_ERROR', 'Ca này không cần người ở vị trí đã chọn', [{ field: 'positionId', reason: 'POSITION_NOT_IN_SHIFT' }]);
  const uid = new mongoose.Types.ObjectId(actor.id);
  if ((shift.assignments ?? []).some((a) => a.userId.equals(uid))) {
    throw new AppError('INVALID_STATE', 'Bạn đã đăng ký ca này rồi', [{ reason: 'ALREADY_SIGNED' }]);
  }
  // Không chồng giờ với ca khác của mình trong tuần
  const others = await Shift.find({ weekStart: w.weekStart, 'assignments.userId': uid }).lean();
  const clash = others.find((o) => new Date(o.startAt) < endOf(shift) && new Date(shift.startAt) < endOf(o));
  if (clash) throw new AppError('INVALID_STATE', `Trùng giờ với ca bạn đã đăng ký: ${fmtShift(clash)}`, [{ reason: 'SHIFT_OVERLAP', shiftId: String(clash._id) }]);

  const pid = new mongoose.Types.ObjectId(positionId);
  const sameDay = await sameDayShifts(uid, shift.shiftDate, [shift._id]);
  if (sameDay.length) {
    if (!requestDouble) throw doubleShiftError(`Bạn đã có ${fmtShift(sameDay[0])}. Mỗi ngày chỉ làm 1 ca, muốn làm thêm ca thứ 2 phải được quản lý duyệt`);
    return requestDoubleShift(actor, { shift, slot, uid, sameDay, reason }, w, now);
  }
  // Có điều kiện: chưa có mình trong ca + vị trí còn chỗ → 2 người bấm cùng lúc vào chỗ cuối chỉ 1 người được
  const res = await Shift.updateOne(
    {
      _id: shift._id,
      'assignments.userId': { $ne: uid },
      $expr: { $lt: [{ $size: { $filter: { input: { $ifNull: ['$assignments', []] }, cond: { $eq: ['$$this.positionId', pid] } } } }, slot.count] },
    },
    { $push: { assignments: { userId: uid, positionId: pid, source: 'SIGNUP', at: now } }, $addToSet: { staffIds: uid }, $pull: { doubleRequests: { userId: uid } } },
  );
  if (!res.modifiedCount) {
    const again = await Shift.exists({ _id: shift._id, 'assignments.userId': uid });
    if (again) throw new AppError('INVALID_STATE', 'Bạn đã đăng ký ca này rồi', [{ reason: 'ALREADY_SIGNED' }]);
    throw new AppError('INVALID_STATE', `Chỗ ${slot.positionName} của ${fmtShift(shift)} vừa hết, hãy chọn chỗ khác`, [{ reason: 'SLOT_FULL' }]);
  }
  // Bấm 2 ca cùng ngày gần như cùng lúc (2 máy / bấm nhanh): kiểm tra lại sau khi ghi, trả chỗ nếu đã có ca khác
  if ((await sameDayShifts(uid, shift.shiftDate, [shift._id])).length) {
    await Shift.updateOne({ _id: shift._id }, { $pull: { assignments: { userId: uid, source: 'SIGNUP' }, staffIds: uid } });
    throw doubleShiftError('Bạn vừa đăng ký 2 ca trong cùng 1 ngày. Hãy tải lại trang và chọn lại 1 ca');
  }
  emitToStoreStaff(currentStoreId(), 'roster:changed', { weekStart: w.weekStart });
  return getSignup(actor, now);
}

/** Gửi yêu cầu làm ca thứ 2 trong ngày: chưa có lịch, chưa giữ chỗ; báo chủ quán + quản lý (trừ chính người gửi). */
async function requestDoubleShift(actor, { shift, slot, uid, sameDay, reason }, w, now) {
  const taken = (shift.assignments ?? []).filter((a) => String(a.positionId) === String(slot.positionId)).length;
  if (taken >= slot.count) throw new AppError('INVALID_STATE', `Chỗ ${slot.positionName} của ${fmtShift(shift)} vừa hết, hãy chọn chỗ khác`, [{ reason: 'SLOT_FULL' }]);
  const res = await Shift.updateOne(
    { _id: shift._id, 'doubleRequests.userId': { $ne: uid }, 'assignments.userId': { $ne: uid } },
    { $push: { doubleRequests: { userId: uid, positionId: slot.positionId, reason: reason || null, at: now } } },
  );
  if (!res.modifiedCount) throw new AppError('INVALID_STATE', 'Bạn đã gửi yêu cầu cho ca này, đang chờ quản lý duyệt', [{ reason: 'DOUBLE_PENDING' }]);
  const me = (await User.findById(uid, { fullName: 1 }).lean())?.fullName ?? 'Nhân viên';
  for (const r of await reviewersOf(actor.id)) {
    await notifySafe(r._id, {
      type: 'APPROVAL', title: 'Xin làm 2 ca trong ngày', referenceType: 'DOUBLE_SHIFT', referenceId: shift._id,
      message: `${me} đã có ${sameDay.map(fmtShift).join(', ')}, xin làm thêm ${slotLabel(shift, slot.positionName)}${reason ? ` – "${reason}"` : ''}. Duyệt thì ca này mới vào lịch.`.slice(0, 1000),
    });
  }
  emitToStoreStaff(currentStoreId(), 'roster:changed', { weekStart: w.weekStart });
  return getSignup(actor, now);
}

/** DELETE /roster/signup/:shiftId: huỷ chỗ mình đã đăng ký (trong 10 phút kể từ lúc đăng ký). */
export async function cancelSignUp(actor, shiftId, now = new Date()) {
  assertSignupUser(actor);
  const w = signupWindow(now);
  const uid = new mongoose.Types.ObjectId(actor.id);
  // Yêu cầu làm ca thứ 2 chưa được duyệt: rút lại lúc nào cũng được
  const pulled = await Shift.updateOne({ _id: shiftId, weekStart: w.weekStart, 'doubleRequests.userId': uid }, { $pull: { doubleRequests: { userId: uid } } });
  if (pulled.modifiedCount) {
    emitToStoreStaff(currentStoreId(), 'roster:changed', { weekStart: w.weekStart });
    return getSignup(actor, now);
  }
  // Không chặn theo thứ 7: đăng ký sát 24:00 vẫn đủ 10 phút để đổi ý
  const res = await Shift.updateOne(
    { _id: shiftId, weekStart: w.weekStart, assignments: { $elemMatch: { userId: uid, source: 'SIGNUP', at: { $gt: new Date(now.getTime() - SIGNUP_CHANGE_MS) } } } },
    { $pull: { assignments: { userId: uid }, staffIds: uid } },
  );
  if (!res.modifiedCount) {
    const kept = await Shift.exists({ _id: shiftId, weekStart: w.weekStart, 'assignments.userId': uid });
    if (kept) throw new AppError('INVALID_STATE', 'Ca này đã được giữ nguyên (chỉ tự huỷ được trong 10 phút sau khi đăng ký). Cần đổi hãy báo quản lý.', [{ reason: 'CHANGE_LOCKED' }]);
    throw new AppError('NOT_FOUND', 'Bạn chưa đăng ký ca này');
  }
  emitToStoreStaff(currentStoreId(), 'roster:changed', { weekStart: w.weekStart });
  return getSignup(actor, now);
}

// =====================================================================================
// Đợt 4: chủ nhật quản lý xếp chỗ còn trống, chốt lịch tuần
// =====================================================================================
// - Chủ quán / quản lý (shift.manage) xem lưới tuần (mặc định tuần sau), thấy chỗ trống, xếp nhân viên vào chỗ trống
//   hoặc bỏ người khỏi ca (cả người tự đăng ký). Làm được bất cứ lúc nào trước khi ca bắt đầu (vd giữa tuần thay người nghỉ).
// - Cùng luật như đăng ký: đúng vị trí ca cần, còn chỗ (cập nhật có điều kiện), không trùng ca, không chồng giờ.
// - Mỗi lần xếp / bỏ: báo cho nhân viên đó. "Chốt lịch tuần": báo cho mọi người có ca trong tuần (lịch của từng người);
//   chốt lại sau khi sửa → báo "lịch đã cập nhật". Chốt không khoá: vẫn sửa được, người bị đổi luôn nhận thông báo.

const WEEK_KEY = (weekStart) => storeSettingKey(`rosterWeek:${weekStart}`);
async function publishedOf(weekStart) {
  const doc = await Setting.findById(WEEK_KEY(weekStart)).lean();
  return doc?.value?.publishedAt ? doc.value : null;
}
const isMonday = (day) => /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T00:00:00Z`).getUTCDay() === 1;
export const slotLabel = (s, positionName) => `${fmtShift(s)} (${positionName}, ${new Date(new Date(s.plannedStartAt ?? s.startAt).getTime() + VN_MS).toISOString().slice(11, 16)}${s.untilClose ? ' – hết khách' : s.plannedEndAt ? ` – ${new Date(new Date(s.plannedEndAt).getTime() + VN_MS).toISOString().slice(11, 16)}` : ''})`;

/** GET /roster/week?weekStart=: lưới xếp lịch của 1 tuần cho quản lý (mặc định tuần sau). */
export async function getWeekBoard(actor, { weekStart } = {}, now = new Date()) {
  const w = signupWindow(now);
  const week = weekStart ?? w.weekStart;
  if (!isMonday(week)) throw new AppError('VALIDATION_ERROR', 'weekStart phải là ngày thứ 2 (YYYY-MM-DD)', [{ field: 'weekStart', reason: 'NOT_MONDAY' }]);
  // Chỉ tạo ca cho tuần sau (tuần đang / sắp đăng ký); tuần khác chỉ xem
  if (week === w.weekStart) await ensureWeek(week, actor, now);
  const view = await weekView(week, actor, now);
  const pub = await publishedOf(week);
  const by = pub?.publishedBy ? await User.findById(pub.publishedBy, { fullName: 1 }).lean() : null;
  return {
    weekStart: week,
    weekEnd: addDays(week, 6),
    signupStatus: week === w.weekStart ? w.status : vnAt(week, '00:00') <= now ? 'STARTED' : 'NOT_OPEN',
    opensAt: iso(vnAt(addDays(week, -7), '00:00')),
    published: pub ? { at: iso(pub.publishedAt), by: by?.fullName ?? null, count: pub.count ?? 0 } : null,
    days: view.days.map((d) => ({ ...d, shifts: d.shifts.map(({ myPositionId, myRequestPositionId, ...s }) => ({ ...s, started: new Date(s.startAt) <= now })) })),
    summary: view.summary,
    templates: await templateRows(),
  };
}

async function loadEditableShift(shiftId, now) {
  const shift = await Shift.findOne({ _id: shiftId, templateId: { $ne: null } }).lean();
  if (!shift) throw new AppError('NOT_FOUND', 'Không tìm thấy ca này trong lịch tuần');
  if (new Date(shift.plannedStartAt ?? shift.startAt) <= now) throw new AppError('INVALID_STATE', 'Ca này đã bắt đầu, không đổi người được nữa', [{ reason: 'SHIFT_STARTED' }]);
  return shift;
}

/**
 * POST /roster/week/shifts/:shiftId/staff: quản lý xếp 1 nhân viên vào 1 chỗ còn trống.
 * Người đó đã có ca trong ngày → DOUBLE_SHIFT, xác nhận bằng allowDouble = true (quản lý không tự xếp ca thứ 2 cho mình).
 * fromRequest: đang duyệt yêu cầu xin làm ca thứ 2 (yêu cầu phải còn chờ).
 */
export async function assignStaff(shiftId, { userId, positionId, allowDouble = false }, ctx, now = new Date(), { fromRequest = false } = {}) {
  const shift = await loadEditableShift(shiftId, now);
  const slot = (shift.slots ?? []).find((s) => String(s.positionId) === positionId);
  if (!slot) throw new AppError('VALIDATION_ERROR', 'Ca này không cần người ở vị trí đã chọn', [{ field: 'positionId', reason: 'POSITION_NOT_IN_SHIFT' }]);
  const staff = await User.findOne({ _id: userId, ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }, { fullName: 1 }).lean();
  if (!staff) throw new AppError('VALIDATION_ERROR', 'Chỉ xếp được tài khoản nhân viên đang hoạt động của quán', [{ field: 'userId', reason: 'STAFF_NOT_FOUND' }]);
  const uid = staff._id;
  if ((shift.assignments ?? []).some((a) => a.userId.equals(uid))) {
    throw new AppError('INVALID_STATE', `${staff.fullName} đã có trong ca này`, [{ reason: 'ALREADY_SIGNED' }]);
  }
  // Không chồng giờ với ca khác của người đó (mọi ca đã xếp, không chỉ lịch tuần)
  const near = await Shift.find({ _id: { $ne: shift._id }, staffIds: uid, startAt: { $gt: new Date(new Date(shift.startAt).getTime() - DAY_MS), $lt: endOf(shift) } }).lean();
  const clash = near.find((o) => endOf(o) > new Date(shift.startAt));
  if (clash) throw new AppError('INVALID_STATE', `${staff.fullName} đã có ca trùng giờ: ${fmtShift(clash)}`, [{ reason: 'SHIFT_OVERLAP', shiftId: String(clash._id) }]);
  const sameDay = await sameDayShifts(uid, shift.shiftDate, [shift._id]);
  if (sameDay.length) {
    if (String(uid) === String(ctx.actor.id)) throw new AppError('FORBIDDEN', SELF_DOUBLE_MESSAGE);
    if (!allowDouble) throw doubleShiftError(`${staff.fullName} đã có ${sameDay.map(fmtShift).join(', ')}. Xác nhận nếu vẫn muốn xếp ca thứ 2 trong ngày`);
  }
  const pid = new mongoose.Types.ObjectId(positionId);
  const res = await Shift.updateOne(
    {
      _id: shift._id,
      ...(fromRequest ? { 'doubleRequests.userId': uid } : {}),
      'assignments.userId': { $ne: uid },
      $expr: { $lt: [{ $size: { $filter: { input: { $ifNull: ['$assignments', []] }, cond: { $eq: ['$$this.positionId', pid] } } } }, slot.count] },
    },
    { $push: { assignments: { userId: uid, positionId: pid, source: 'MANAGER', at: now } }, $addToSet: { staffIds: uid }, $pull: { doubleRequests: { userId: uid } } },
  );
  if (!res.modifiedCount && fromRequest && !(await Shift.exists({ _id: shift._id, 'doubleRequests.userId': uid }))) throw doubleGone();
  if (!res.modifiedCount) throw new AppError('INVALID_STATE', `Chỗ ${slot.positionName} của ${fmtShift(shift)} đã đủ người`, [{ reason: 'SLOT_FULL' }]);
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'ROSTER_ASSIGN', entityType: 'Shift', entityId: shift._id,
    before: null, after: { userId: String(uid), position: slot.positionName, ...(sameDay.length ? { doubleShift: true } : {}) }, requestId: ctx.requestId ?? null,
  });
  await notifySafe(
    uid,
    fromRequest
      ? { type: 'SYSTEM', title: 'Được duyệt làm 2 ca trong ngày', message: `Quản lý đã duyệt: bạn làm thêm ${slotLabel(shift, slot.positionName)}. Xem trong Lịch làm việc.`, referenceType: 'DOUBLE_SHIFT', referenceId: shift._id }
      : { type: 'SYSTEM', title: 'Bạn được xếp thêm ca', message: `Quản lý đã xếp bạn vào ${slotLabel(shift, slot.positionName)}. Xem trong Lịch làm việc.` },
  );
  emitToStoreStaff(currentStoreId(), 'roster:changed', { weekStart: shift.weekStart });
  return getWeekBoard(ctx.actor, { weekStart: shift.weekStart }, now);
}

// ---------------- Duyệt làm 2 ca trong 1 ngày (27/12/2026) ----------------

const doubleGone = () => new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý hoặc nhân viên đã rút lại', [{ reason: 'ALREADY_REVIEWED' }]);
const briefShift = (s, userId) => {
  const a = (s.assignments ?? []).find((x) => String(x.userId) === String(userId));
  return {
    id: String(s._id), name: s.name, startAt: iso(s.plannedStartAt ?? s.startAt), endAt: iso(s.plannedEndAt),
    positionName: (a && (s.slots ?? []).find((x) => String(x.positionId) === String(a.positionId))?.positionName) ?? null,
  };
};

/** GET /roster/double-shifts: yêu cầu làm ca thứ 2 đang chờ duyệt, ca chưa bắt đầu (ca gần nhất trước). */
export async function listDoubleRequests(actor, now = new Date()) {
  const shifts = await Shift.find({ 'doubleRequests.0': { $exists: true }, plannedStartAt: { $gt: now } }).sort({ startAt: 1 }).lean();
  const rows = shifts.flatMap((s) => s.doubleRequests.map((r) => ({ s, r })));
  const users = rows.length ? await User.find({ _id: { $in: rows.map(({ r }) => r.userId) } }, { fullName: 1 }).lean() : [];
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  return Promise.all(
    rows.map(async ({ s, r }) => {
      const slot = (s.slots ?? []).find((x) => String(x.positionId) === String(r.positionId));
      const taken = (s.assignments ?? []).filter((a) => String(a.positionId) === String(r.positionId)).length;
      return {
        user: { id: String(r.userId), fullName: nameOf.get(String(r.userId)) ?? null },
        shift: { ...briefShift(s, null), positionName: slot?.positionName ?? null },
        sameDay: (await sameDayShifts(r.userId, s.shiftDate, [s._id])).map((x) => briefShift(x, r.userId)),
        left: Math.max(0, (slot?.count ?? 0) - taken),
        reason: r.reason ?? null,
        createdAt: iso(r.at),
        mine: String(r.userId) === String(actor.id),
      };
    }),
  );
}

async function findDouble(shiftId, userId, actor, now) {
  const shift = await loadEditableShift(shiftId, now);
  const r = (shift.doubleRequests ?? []).find((x) => String(x.userId) === userId);
  if (!r) throw doubleGone();
  if (userId === String(actor.id)) throw new AppError('FORBIDDEN', SELF_DOUBLE_MESSAGE);
  return { shift, r };
}

/** POST /roster/double-shifts/:shiftId/:userId/approve: duyệt → vào lịch (kiểm tra lại còn chỗ, trùng giờ). */
export async function approveDouble(shiftId, userId, ctx, now = new Date()) {
  const { r } = await findDouble(shiftId, userId, ctx.actor, now);
  await assignStaff(shiftId, { userId, positionId: String(r.positionId), allowDouble: true }, ctx, now, { fromRequest: true });
  return listDoubleRequests(ctx.actor, now);
}

/** POST /roster/double-shifts/:shiftId/:userId/reject: từ chối, lịch giữ nguyên. */
export async function rejectDouble(shiftId, userId, { note }, ctx, now = new Date()) {
  const { shift, r } = await findDouble(shiftId, userId, ctx.actor, now);
  const res = await Shift.updateOne({ _id: shift._id, 'doubleRequests.userId': r.userId }, { $pull: { doubleRequests: { userId: r.userId } } });
  if (!res.modifiedCount) throw doubleGone();
  const positionName = (shift.slots ?? []).find((x) => String(x.positionId) === String(r.positionId))?.positionName ?? '';
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'ROSTER_DOUBLE_REJECT', entityType: 'Shift', entityId: shift._id,
    before: { userId, position: positionName }, after: { note }, requestId: ctx.requestId ?? null,
  });
  await notifySafe(r.userId, {
    type: 'SYSTEM', title: 'Không được duyệt làm 2 ca trong ngày', referenceType: 'DOUBLE_SHIFT', referenceId: shift._id,
    message: `Quản lý từ chối cho bạn làm thêm ${slotLabel(shift, positionName)}: ${note}. Các ca khác của bạn giữ nguyên.`,
  });
  emitToStoreStaff(currentStoreId(), 'roster:changed', { weekStart: shift.weekStart });
  return listDoubleRequests(ctx.actor, now);
}

/** DELETE /roster/week/shifts/:shiftId/staff/:userId: bỏ 1 người khỏi ca (kể cả người tự đăng ký). */
export async function unassignStaff(shiftId, userId, ctx, now = new Date()) {
  const shift = await loadEditableShift(shiftId, now);
  const a = (shift.assignments ?? []).find((x) => String(x.userId) === userId);
  if (!a) throw new AppError('NOT_FOUND', 'Người này không có trong ca');
  const uid = a.userId;
  await Shift.updateOne({ _id: shift._id }, { $pull: { assignments: { userId: uid }, staffIds: uid } });
  const positionName = (shift.slots ?? []).find((s) => String(s.positionId) === String(a.positionId))?.positionName ?? '';
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'ROSTER_UNASSIGN', entityType: 'Shift', entityId: shift._id,
    before: { userId: String(uid), position: positionName, source: a.source ?? 'SIGNUP' }, after: null, requestId: ctx.requestId ?? null,
  });
  await notifySafe(uid, { type: 'SYSTEM', title: 'Lịch làm việc thay đổi', message: `Quản lý đã bỏ bạn khỏi ${slotLabel(shift, positionName)}. Thắc mắc hãy hỏi quản lý.` });
  emitToStoreStaff(currentStoreId(), 'roster:changed', { weekStart: shift.weekStart });
  return getWeekBoard(ctx.actor, { weekStart: shift.weekStart }, now);
}

/** POST /roster/week/publish: chốt lịch tuần → báo cho mọi người có ca (lịch riêng của từng người). */
export async function publishWeek({ weekStart }, ctx, now = new Date()) {
  if (!isMonday(weekStart)) throw new AppError('VALIDATION_ERROR', 'weekStart phải là ngày thứ 2 (YYYY-MM-DD)', [{ field: 'weekStart', reason: 'NOT_MONDAY' }]);
  if (now >= vnAt(addDays(weekStart, 7), '00:00')) throw new AppError('INVALID_STATE', 'Tuần này đã qua', [{ reason: 'WEEK_PASSED' }]);
  const shifts = await Shift.find({ weekStart, templateId: { $ne: null } }).sort({ startAt: 1 }).lean();
  if (!shifts.length) throw new AppError('INVALID_STATE', 'Tuần này chưa có ca nào để chốt', [{ reason: 'EMPTY_WEEK' }]);
  const before = await publishedOf(weekStart);
  const byUser = new Map();
  for (const s of shifts) {
    for (const a of s.assignments ?? []) {
      const name = (s.slots ?? []).find((x) => String(x.positionId) === String(a.positionId))?.positionName ?? '';
      const list = byUser.get(String(a.userId)) ?? [];
      list.push(slotLabel(s, name));
      byUser.set(String(a.userId), list);
    }
  }
  const range = `${weekStart.slice(8)}/${weekStart.slice(5, 7)} – ${addDays(weekStart, 6).slice(8)}/${addDays(weekStart, 6).slice(5, 7)}`;
  for (const [uid, list] of byUser) {
    const shown = list.slice(0, 8).join('; ');
    await notifySafe(uid, {
      type: 'SYSTEM',
      title: before ? `Lịch tuần ${range} đã cập nhật` : `Lịch tuần ${range} đã chốt`,
      message: `Bạn có ${list.length} ca: ${shown}${list.length > 8 ? '…' : ''}. Xem trong Lịch làm việc.`.slice(0, 1000),
    });
  }
  const view = await weekView(weekStart, ctx.actor, now);
  await Setting.updateOne(
    { _id: WEEK_KEY(weekStart) },
    { $set: { value: { publishedAt: now, publishedBy: ctx.actor.id, count: (before?.count ?? 0) + 1, missing: view.summary.missing }, updatedBy: ctx.actor.id } },
    { upsert: true },
  );
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'ROSTER_WEEK_PUBLISH', entityType: 'Setting', entityId: new mongoose.Types.ObjectId(ctx.actor.id),
    before: before ? { publishedAt: iso(before.publishedAt) } : null, after: { weekStart, staff: byUser.size, missing: view.summary.missing }, requestId: ctx.requestId ?? null,
  });
  emitToStoreStaff(currentStoreId(), 'roster:changed', { weekStart });
  return { ...(await getWeekBoard(ctx.actor, { weekStart }, now)), notified: byUser.size };
}
