import mongoose from 'mongoose';
import { forEachStore } from '../jobs/perStore.js';
import { Attendance } from '../models/Attendance.js';
import { AuditLog } from '../models/AuditLog.js';
import { Setting } from '../models/Setting.js';
import { Shift } from '../models/Shift.js';
import { ShiftTemplate } from '../models/ShiftTemplate.js';
import { Task } from '../models/Task.js';
import { TaskTemplate } from '../models/TaskTemplate.js';
import { User } from '../models/User.js';
import { WorkPosition } from '../models/WorkPosition.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { AppError } from '../utils/AppError.js';
import { currentStoreId, storeFilter, storeSettingKey } from '../utils/tenant.js';
import { reviewersOf } from './attendance.service.js';
import { notifySafe } from './notification.service.js';
import { endOf } from './roster.service.js';

// Nhiệm vụ của nhân viên (28/12/2026):
// - Quản lý / chủ quán đặt nhiệm vụ: bắt buộc hay tự nguyện, mỗi ngày / mỗi tuần / 1 lần, thưởng cho MỖI người, cần mấy người;
//   chung cho mọi người hoặc riêng 1 khu vực (vị trí làm việc), 1 ca mẫu.
// - Tự nguyện: nhân viên nhận bằng 1 ca của mình, tối đa maxPerDay việc mỗi ngày. Nhiều người thì mọi người phải CÙNG CA với người đầu tiên.
//   Sau 3 ngày chưa đủ người → thành bắt buộc. Việc mở tới khi có người làm, chưa xong thì không sinh thêm việc mới.
// - Bắt buộc: hệ thống tự chia (autoSplit) cho người có ca, đúng khu vực, đang ít việc nhất; trừ người quản lý loại ra.
//   Hết ca chưa làm → ghi vào misses, tính vào chỉ tiêu tháng; khách đông không kịp thì xin quản lý bỏ qua (EXCUSE).
// - Làm xong bấm "Báo xong" (đủ người + đã vào ca); quản lý đánh giá % hoàn thành → thưởng × % vào lương (payroll.service), 0% = huỷ thưởng.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const VN = 7 * HOUR;
export const MANDATORY_AFTER_DAYS = 3;
export const REPORT_GRACE_HOURS = 2; // hết ca 2 tiếng mà chưa báo xong → trả việc lại
const CLOSE_HOUR = 6; // việc bắt buộc đóng lúc 6h sáng hôm sau (ca khuya còn làm qua 0h)
const TAKE_AHEAD_DAYS = 7;
const MAX_TEMPLATES = 100;
const SPLIT_HOUR = 5; // tự chia việc trong ngày từ 5h sáng (không báo lúc nửa đêm)
const SPLIT_MIN_LEFT = HOUR; // ca còn dưới 1 tiếng thì không chia thêm việc
const DEFAULT_MAX_PER_DAY = 3;
const SETTINGS_KEY = 'taskSettings';
const JOB_MS = 10 * 60 * 1000;

const iso = (d) => (d ? new Date(d).toISOString() : null);
const same = (a, b) => String(a) === String(b);
const vnDay = (t) => new Date(new Date(t).getTime() + VN).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const mondayOf = (day) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const vnMidnight = (day) => new Date(`${day}T00:00:00+07:00`);
const ddmm = (day) => `${day.slice(8)}/${day.slice(5, 7)}`;
const vnd = (n) => `${new Intl.NumberFormat('vi-VN').format(n)}đ`;
const startOf = (s) => new Date(s.plannedStartAt ?? s.startAt);
const invalid = (message, reason) => new AppError('INVALID_STATE', message, [{ reason }]);
const isMandatory = (t) => t.mandatory || !!t.mandatoryAt;
const isFull = (t) => t.takers.length >= t.needed;
/** Đủ người để làm: tính cả người cùng ca đã được quản lý cho bỏ qua (người còn lại vẫn báo xong được). */
const isStaffed = (t) => t.takers.length + (t.misses ?? []).filter((x) => t.shiftId && same(x.shiftId, t.shiftId)).length >= t.needed;
const shiftOver = (s, now) => !s || now >= new Date(endOf(s).getTime() + REPORT_GRACE_HOURS * HOUR);

const changed = () => emitToStoreStaff(currentStoreId(), 'task:changed', {});
const tell = (userId, task, title, message, type = 'SYSTEM') => notifySafe(userId, { type, title, message: message.slice(0, 1000), referenceType: 'TASK', referenceId: task._id });
const nameOfUser = async (id) => (await User.findById(id, { fullName: 1 }).lean())?.fullName ?? 'Nhân viên';
const audit = (ctx, action, entityType, entityId, before, after) => AuditLog.create({ actorId: ctx.actor.id, action, entityType, entityId, before, after, requestId: ctx.requestId ?? null });

function assertEmployee(actor) {
  if (actor.role !== 'STAFF' || (actor.staffType ?? 'EMPLOYEE') !== 'EMPLOYEE') throw new AppError('FORBIDDEN', 'Chỉ tài khoản nhân viên mới nhận nhiệm vụ');
}

// ---------------- Sinh việc + dọn trạng thái ----------------

/** Kỳ hiện tại của 1 nhiệm vụ. Đặt giữa tuần: tính từ hôm nay để đủ 3 ngày mới thành bắt buộc. null = không còn gì để sinh. */
function periodOf(t, today) {
  if (t.repeat === 'ONCE') return t.date >= today ? { periodKey: t.date, fromDate: t.date, toDate: t.date } : null;
  if (t.repeat === 'DAILY') return { periodKey: today, fromDate: today, toDate: today };
  const monday = mondayOf(today);
  return { periodKey: monday, fromDate: today, toDate: addDays(monday, 6) };
}
const contentOf = (t) => ({
  name: t.name, description: t.description ?? null, reward: t.reward, needed: t.needed,
  positionId: t.positionId ?? null, positionName: t.positionName ?? null, shiftTemplateId: t.shiftTemplateId ?? null, shiftTemplateName: t.shiftTemplateName ?? null,
});
const EMPLOYEES = () => ({ ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } });

async function loadSettings() {
  const v = (await Setting.findById(storeSettingKey(SETTINGS_KEY)).lean())?.value;
  return { maxPerDay: v?.maxPerDay ?? DEFAULT_MAX_PER_DAY, excludedIds: (v?.excludedIds ?? []).map(String) };
}

async function ensureTasks(now) {
  const today = vnDay(now);
  const templates = await TaskTemplate.find({ archivedAt: null }).lean();
  if (!templates.length) return false;
  const wanted = templates.map((t) => ({ t, p: periodOf(t, today) })).filter((x) => x.p);
  const rows = await Task.find({ templateId: { $in: templates.map((t) => t._id) }, $or: [{ status: 'OPEN' }, { periodKey: { $in: [...new Set(wanted.map((x) => x.p.periodKey))] } }] }, { templateId: 1, periodKey: 1, status: 1, takers: 1 }).lean();
  // Việc tự nguyện chưa làm xong thì chưa sinh việc mới (đã báo xong, chỉ còn chờ duyệt thì vẫn sinh)
  const unfinished = (r) => r.status === 'OPEN' && (!r.takers.length || r.takers.some((x) => x.status === 'TAKEN'));
  let made = false;
  for (const { t, p } of wanted) {
    const mine = rows.filter((r) => same(r.templateId, t._id));
    if (mine.some((r) => r.periodKey === p.periodKey) || (!t.mandatory && mine.some(unfinished))) continue;
    try {
      await Task.create({ templateId: t._id, repeat: t.repeat, mandatory: t.mandatory, ...contentOf(t), ...p, toDate: t.mandatory ? p.toDate : null });
      made = true;
    } catch (err) {
      if (err?.code !== 11000) throw err; // người khác vừa tạo
    }
  }
  return made;
}

/** Sinh việc của kỳ này + dọn: hết ca chưa làm, đổi ca, quá 3 ngày chưa đủ người, hết hạn; rồi chia việc bắt buộc. Chạy trước mỗi lần xem / thao tác + định kỳ. */
export async function refreshTasks(now = new Date()) {
  let touched = await ensureTasks(now);
  const today = vnDay(now);
  const rows = await Task.find({ status: 'OPEN' }).lean();
  const shifts = await Shift.find({ _id: { $in: rows.filter((r) => r.shiftId).map((r) => r.shiftId) } }).lean();
  const shiftOf = new Map(shifts.map((s) => [String(s._id), s]));
  const worked = new Set((await Attendance.find({ shiftId: { $in: shifts.filter((s) => shiftOver(s, now)).map((s) => s._id) } }, { userId: 1, shiftId: 1 }).lean()).map((a) => `${a.shiftId}|${a.userId}`));
  for (const r of rows) {
    const s = r.shiftId ? shiftOf.get(String(r.shiftId)) : null;
    const over = !!r.shiftId && shiftOver(s, now);
    const inShift = (x) => (s?.staffIds ?? []).some((u) => same(u, x.userId));
    const dropped = r.takers.filter((x) => x.status === 'TAKEN' && (over || !inShift(x)));
    // Tính là chưa hoàn thành: việc bắt buộc, đủ người để làm, có đi làm ca đó
    const missed = isMandatory(r) && isStaffed(r) && over ? dropped.filter((x) => inShift(x) && worked.has(`${r.shiftId}|${x.userId}`)) : [];
    const takers = r.takers.filter((x) => !dropped.includes(x));
    const set = {};
    if (dropped.length) set.takers = takers;
    if (missed.length) set.misses = [...(r.misses ?? []), ...missed.map((x) => ({ userId: x.userId, state: 'MISSED', shiftId: r.shiftId, shiftDate: r.shiftDate, shiftName: r.shiftName, at: now, reason: x.excuseReason ?? null, reviewedBy: x.reviewedBy ?? null }))];
    if (r.shiftId && !takers.length) Object.assign(set, { shiftId: null, shiftDate: null, shiftName: null });
    if (over && takers.length && takers.every((x) => x.status === 'APPROVED')) Object.assign(set, { status: 'DONE', closedAt: now });
    const turned = !isMandatory(r) && takers.length < r.needed && !(over && takers.length) && today >= addDays(r.fromDate, MANDATORY_AFTER_DAYS);
    if (turned) set.mandatoryAt = now;
    if (r.toDate && !takers.length && now >= new Date(vnMidnight(addDays(r.toDate, 1)).getTime() + CLOSE_HOUR * HOUR)) Object.assign(set, { status: 'MISSED', closedAt: now });
    if (!Object.keys(set).length) continue;
    const res = await Task.updateOne({ _id: r._id, status: 'OPEN', rev: r.rev }, { $set: set, $inc: { rev: 1 } });
    if (!res.modifiedCount) continue; // vừa có thao tác khác, lần sau dọn tiếp
    touched = true;
    for (const x of dropped) {
      if (missed.includes(x)) await tell(x.userId, r, 'Nhiệm vụ bắt buộc chưa hoàn thành', `Hết ${r.shiftName} ngày ${ddmm(r.shiftDate)} mà "${r.name}" chưa báo xong, tính là chưa hoàn thành trong chỉ tiêu tháng.`);
      else await tell(x.userId, r, 'Nhiệm vụ đã được trả lại', over ? `Hết ca mà bạn chưa báo xong "${r.name}" nên nhiệm vụ được trả lại cho người khác nhận.` : `Bạn không còn làm ca đã nhận "${r.name}" nên nhiệm vụ được trả lại.`);
    }
    if (turned && !set.status) {
      for (const m of await reviewersOf(null)) await tell(m._id, r, 'Nhiệm vụ thành bắt buộc', `"${r.name}" đã ${MANDATORY_AFTER_DAYS} ngày chưa đủ người nhận nên thành bắt buộc. Hệ thống tự chia cho người có ca, không đủ người thì bạn hãy giao.`, 'APPROVAL');
    }
  }
  if (await autoSplit(now)) touched = true;
  if (touched) changed();
}

/**
 * Tự chia việc bắt buộc còn thiếu người: đúng khu vực, cùng 1 ca, ưu tiên người đang ít việc bắt buộc nhất trong ngày rồi trong tháng.
 * Bỏ qua người quản lý loại ra, người quản lý vừa gỡ khỏi việc, người chưa vào ca dù ca đã bắt đầu. Không đủ người thì để quản lý giao.
 */
async function autoSplit(now) {
  const today = vnDay(now);
  if (now < new Date(vnMidnight(today).getTime() + SPLIT_HOUR * HOUR)) return false;
  const tasks = (await Task.find({ status: 'OPEN', $or: [{ mandatory: true }, { mandatoryAt: { $ne: null } }] }).sort({ needed: -1, fromDate: 1, createdAt: 1 }).lean()).filter((t) => !isFull(t));
  if (!tasks.length) return false;
  const shifts = (await upcoming({}, now)).filter((s) => endOf(s) - now >= SPLIT_MIN_LEFT);
  if (!shifts.length) return false;
  const month = today.slice(0, 7);
  const [settings, users, clocked, counted] = await Promise.all([
    loadSettings(),
    User.find({ _id: { $in: shifts.flatMap((s) => s.staffIds ?? []) }, ...EMPLOYEES() }, { _id: 1 }).lean(),
    Attendance.find({ shiftId: { $in: shifts.map((s) => s._id) }, status: 'OPEN' }, { userId: 1, shiftId: 1 }).lean(),
    Task.find({ shiftDate: { $gte: `${month}-01` }, 'takers.0': { $exists: true }, $or: [{ mandatory: true }, { mandatoryAt: { $ne: null } }] }, { shiftDate: 1, 'takers.userId': 1 }).lean(),
  ]);
  const usable = new Set(users.map((u) => String(u._id)).filter((id) => !settings.excludedIds.includes(id)));
  const working = new Set(clocked.map((a) => `${a.shiftId}|${a.userId}`));
  const load = new Map();
  const add = (key) => load.set(key, (load.get(key) ?? 0) + 1);
  const score = (id, day) => (load.get(`${day}|${id}`) ?? 0) * 1000 + (load.get(id) ?? 0);
  const count = (id, day) => (add(`${day}|${id}`), add(id));
  for (const t of counted) for (const x of t.takers) count(String(x.userId), t.shiftDate);

  const given = new Map(); // userId → [{ t, s }]
  for (const t of tasks) {
    const need = t.needed - t.takers.length;
    let best = null;
    for (const s of shifts) {
      if (!fits(t, s, now) || (!t.toDate && s.shiftDate !== today && !t.shiftId)) continue;
      const people = [...new Set((s.staffIds ?? []).map(String))]
        .filter((id) => usable.has(id) && inArea(t, s, id) && (startOf(s) > now || working.has(`${s._id}|${id}`)))
        .filter((id) => !t.takers.some((x) => same(x.userId, id)) && !(t.noAuto ?? []).some((x) => same(x, id)) && !(t.misses ?? []).some((x) => same(x.userId, id) && same(x.shiftId, s._id)))
        .sort((a, b) => score(a, s.shiftDate) - score(b, s.shiftDate) || a.localeCompare(b))
        .slice(0, need);
      if (people.length < need) continue;
      const total = people.reduce((n, id) => n + score(id, s.shiftDate), 0);
      if (!best || total < best.total) best = { s, people, total };
    }
    if (!best) continue;
    const { s, people } = best;
    const res = await Task.updateOne(
      { _id: t._id, status: 'OPEN', rev: t.rev },
      { $set: { shiftId: s._id, shiftDate: s.shiftDate, shiftName: s.name }, $push: { takers: { $each: people.map((id) => ({ userId: new mongoose.Types.ObjectId(id), status: 'TAKEN', at: now, auto: true })) } }, $inc: { rev: 1 } },
    );
    if (!res.modifiedCount) continue;
    for (const id of people) {
      count(id, s.shiftDate);
      given.set(id, [...(given.get(id) ?? []), { t, s }]);
    }
  }
  // Mỗi người 1 thông báo gộp, không gửi từng việc
  for (const [id, list] of given) {
    await tell(id, list[0].t, `Bạn được chia ${list.length} nhiệm vụ bắt buộc`, `${list.map(({ t, s }) => `"${t.name}" (${s.name} ${ddmm(s.shiftDate)})`).join(', ')}. Làm xong bấm "Báo xong", không kịp thì báo quản lý trước khi hết ca.`);
  }
  return given.size > 0;
}

// ---------------- Dữ liệu trả ra ----------------

const briefShift = (s) => ({ id: String(s._id), name: s.name, date: s.shiftDate, startAt: iso(startOf(s)), endAt: iso(s.plannedEndAt) });

async function toDTOs(rows, meId) {
  const ids = [...new Set(rows.flatMap((r) => [...r.takers, ...(r.misses ?? [])].map((x) => String(x.userId))))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }, { fullName: 1 }).lean() : [];
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const missName = (x) => nameOf.get(String(x.userId)) ?? null;
  return rows.map((r) => ({
    id: String(r._id),
    name: r.name,
    description: r.description ?? null,
    repeat: r.repeat,
    reward: r.reward,
    needed: r.needed,
    left: Math.max(0, r.needed - r.takers.length),
    staffed: isStaffed(r), // đủ người để báo xong
    mandatory: isMandatory(r),
    overdueFrom: r.mandatoryAt ? r.fromDate : null, // tự nguyện từ ngày này, không đủ người nên thành bắt buộc
    becomesMandatoryOn: isMandatory(r) ? null : addDays(r.fromDate, MANDATORY_AFTER_DAYS),
    fromDate: r.fromDate,
    toDate: r.toDate ?? null,
    status: r.status,
    shift: r.shiftId ? { id: String(r.shiftId), name: r.shiftName, date: r.shiftDate } : null,
    takers: r.takers.map((x) => ({ id: String(x.userId), fullName: nameOf.get(String(x.userId)) ?? null, status: x.status, assigned: !!x.assignedBy || !!x.auto, auto: !!x.auto, percent: x.percent ?? null, amount: x.amount ?? null, excuseReason: x.excuseReason ?? null, reportedAt: iso(x.reportedAt), note: x.note ?? null, mine: same(x.userId, meId) })),
    misses: (r.misses ?? []).map((x) => ({ id: String(x.userId), fullName: missName(x), state: x.state, shiftName: x.shiftName ?? null, shiftDate: x.shiftDate, reason: x.reason ?? null, mine: same(x.userId, meId) })),
    position: r.positionId ? { id: String(r.positionId), name: r.positionName } : null,
    onlyShift: r.shiftTemplateId ? { id: String(r.shiftTemplateId), name: r.shiftTemplateName } : null,
    closedAt: iso(r.closedAt),
  }));
}

/** Ca này dùng để nhận việc này được không: chưa hết, đúng ca đã khoá, nằm trong kỳ của việc. */
function fits(t, s, now) {
  if (endOf(s) <= now || s.status === 'CLOSED') return false;
  if (t.shiftTemplateId && !same(t.shiftTemplateId, s.templateId)) return false;
  if (t.shiftId) return same(t.shiftId, s._id);
  return s.shiftDate >= t.fromDate && (!t.toDate || s.shiftDate <= t.toDate);
}
/** Việc riêng của 1 khu vực: người này phải đứng khu vực đó trong ca. */
const inArea = (t, s, userId) => !t.positionId || (s.assignments ?? []).some((a) => same(a.userId, userId) && same(a.positionId, t.positionId));
const upcoming = (filter, now) =>
  Shift.find({ ...filter, scheduledBy: { $ne: null }, startAt: { $gt: new Date(now - DAY), $lt: new Date(now.getTime() + TAKE_AHEAD_DAYS * DAY) } }).sort({ startAt: 1 }).lean();

// ---------------- Nhân viên ----------------

/** GET /tasks/me: việc của tôi, việc bắt buộc của ca tôi làm, việc nhận được, thưởng tháng này. */
export async function getMyTasks(actor, now = new Date()) {
  assertEmployee(actor);
  await refreshTasks(now);
  const month = vnDay(now).slice(0, 7);
  const [open, shifts, done, bonus, stats, settings] = await Promise.all([
    Task.find({ status: 'OPEN' }).sort({ fromDate: 1, createdAt: 1 }).limit(200).lean(),
    upcoming({ staffIds: actor.id }, now),
    Task.find({ status: 'DONE', 'takers.userId': actor.id }).sort({ closedAt: -1 }).limit(10).lean(),
    bonusOf([actor.id], month),
    statsOf(month, actor.id),
    loadSettings(),
  ]);
  const dtos = await toDTOs(open, actor.id);
  const list = dtos.map((dto, i) => ({ ...dto, myShifts: shifts.filter((s) => fits(open[i], s, now) && inArea(open[i], s, actor.id)).map(briefShift) }));
  const mine = list.filter((t) => t.takers.some((x) => x.mine));
  const free = list.filter((t) => !mine.includes(t) && t.left > 0);
  return {
    mine,
    mandatory: free.filter((t) => t.mandatory && t.myShifts.length),
    available: free.filter((t) => !t.mandatory),
    done: await toDTOs(done, actor.id),
    bonus: { month, ...(bonus.get(String(actor.id)) ?? { amount: 0, pending: 0 }) },
    stats: stats.get(String(actor.id)) ?? emptyStats(),
    rules: { maxPerDay: settings.maxPerDay, reportGraceHours: REPORT_GRACE_HOURS },
  };
}

async function loadOpen(id, now) {
  await refreshTasks(now);
  const t = await Task.findById(id).lean();
  if (!t) throw new AppError('NOT_FOUND', 'Không tìm thấy nhiệm vụ');
  if (t.status !== 'OPEN') throw invalid('Nhiệm vụ này đã đóng', 'TASK_CLOSED');
  return t;
}

/** Thêm 1 người vào việc bằng 1 lệnh có điều kiện: còn chỗ, chưa có tên, đúng ca đã khoá (2 người bấm cùng lúc không vượt số người, không lệch ca). */
async function addTaker(t, userId, shiftId, assignedBy, now) {
  const s = await Shift.findOne({ _id: shiftId, staffIds: userId, scheduledBy: { $ne: null } }).lean();
  if (!s) throw invalid(assignedBy ? 'Người này không làm ca đã chọn' : 'Bạn không làm ca này', 'NOT_IN_SHIFT');
  if (t.shiftId && !same(t.shiftId, s._id)) throw invalid(`Nhiệm vụ này phải làm cùng ${t.shiftName} ngày ${ddmm(t.shiftDate)}`, 'NOT_SAME_SHIFT');
  if (!inArea(t, s, userId)) throw invalid(`Nhiệm vụ này chỉ dành cho người đứng ${t.positionName}`, 'NOT_IN_AREA');
  if (!fits(t, s, now)) throw invalid('Ca này đã hết hoặc không nằm trong thời gian của nhiệm vụ', 'SHIFT_NOT_FIT');
  const uid = new mongoose.Types.ObjectId(String(userId));
  const res = await Task.updateOne(
    { _id: t._id, status: 'OPEN', 'takers.userId': { $ne: uid }, [`takers.${t.needed - 1}`]: { $exists: false }, shiftId: { $in: [null, s._id] } },
    { $set: { shiftId: s._id, shiftDate: s.shiftDate, shiftName: s.name }, $push: { takers: { userId: uid, status: 'TAKEN', at: now, assignedBy: assignedBy ?? null } }, $inc: { rev: 1 } },
  );
  if (!res.modifiedCount) {
    const cur = await Task.findById(t._id).lean();
    if (cur?.takers.some((x) => same(x.userId, userId))) throw invalid(assignedBy ? 'Người này đã có trong nhiệm vụ' : 'Bạn đã nhận nhiệm vụ này rồi', 'ALREADY_TAKEN');
    if (cur && isFull(cur)) throw invalid('Nhiệm vụ vừa đủ người', 'TASK_FULL');
    throw invalid('Nhiệm vụ vừa có người ca khác nhận, phải cùng ca mới làm chung được', 'NOT_SAME_SHIFT');
  }
  return s;
}

const unlockIfEmpty = (id) => Task.updateOne({ _id: id, 'takers.0': { $exists: false } }, { $set: { shiftId: null, shiftDate: null, shiftName: null }, $inc: { rev: 1 } });

/** Bỏ 1 người; không còn ai thì mở khoá ca. */
async function removeTaker(t, userId, filter) {
  const res = await Task.updateOne({ _id: t._id, status: 'OPEN', takers: { $elemMatch: { userId, ...filter } } }, { $pull: { takers: { userId } }, $inc: { rev: 1 } });
  if (res.modifiedCount) await unlockIfEmpty(t._id);
  return res.modifiedCount > 0;
}

/** POST /tasks/:id/take: nhận việc bằng 1 ca của mình. */
export async function takeTask(id, { shiftId }, actor, now = new Date()) {
  assertEmployee(actor);
  const t = await loadOpen(id, now);
  const s = await addTaker(t, actor.id, shiftId, null, now);
  // Giới hạn việc tự nguyện mỗi ngày: đếm SAU khi ghi, vượt thì trả lại ngay (bấm nhận 2 việc cùng lúc cũng không vượt được)
  if (!isMandatory(t)) {
    const { maxPerDay } = await loadSettings();
    const mine = await Task.countDocuments({ shiftDate: s.shiftDate, mandatory: false, mandatoryAt: null, takers: { $elemMatch: { userId: actor.id, assignedBy: null, auto: { $ne: true } } } });
    if (mine > maxPerDay) {
      await removeTaker(t, new mongoose.Types.ObjectId(String(actor.id)), { status: 'TAKEN' });
      throw invalid(`Mỗi ngày nhận tối đa ${maxPerDay} nhiệm vụ tự nguyện, ngày ${ddmm(s.shiftDate)} bạn đã nhận đủ`, 'TASK_LIMIT');
    }
  }
  changed();
  return getMyTasks(actor, now);
}

/** POST /tasks/:id/return: trả lại việc mình tự nhận, chưa báo xong. */
export async function returnTask(id, actor, now = new Date()) {
  assertEmployee(actor);
  const t = await loadOpen(id, now);
  const me = t.takers.find((x) => same(x.userId, actor.id));
  if (!me) throw invalid('Bạn không có trong nhiệm vụ này', 'NOT_TAKEN');
  if (me.assignedBy || me.auto) throw invalid('Việc này được giao cho bạn nên không tự trả lại được, không làm kịp hãy báo quản lý', 'ASSIGNED');
  if (isMandatory(t)) {
    const s = await Shift.findById(t.shiftId).lean();
    if (s && startOf(s) <= now) throw invalid('Việc bắt buộc đã vào ca thì không trả lại được, không làm kịp hãy báo quản lý', 'MANDATORY_STARTED');
  }
  if (!(await removeTaker(t, me.userId, { status: 'TAKEN' }))) throw invalid('Bạn đã báo xong nhiệm vụ này', 'ALREADY_REPORTED');
  changed();
  return getMyTasks(actor, now);
}

/** Đủ người và mọi người đều được duyệt → xong. */
const completeIfDone = (id, now) =>
  Task.updateOne({ _id: id, status: 'OPEN', 'takers.0': { $exists: true }, 'takers.status': { $nin: ['TAKEN', 'REPORTED', 'EXCUSE'] }, $expr: { $gte: [{ $size: '$takers' }, '$needed'] } }, { $set: { status: 'DONE', closedAt: now }, $inc: { rev: 1 } });

/** POST /tasks/:id/report: báo đã làm xong → chờ quản lý đánh giá mức hoàn thành. */
export async function reportTask(id, actor, now = new Date()) {
  assertEmployee(actor);
  const t = await loadOpen(id, now);
  const me = t.takers.find((x) => same(x.userId, actor.id));
  if (!me) throw invalid('Bạn không có trong nhiệm vụ này', 'NOT_TAKEN');
  if (me.status !== 'TAKEN') throw invalid('Bạn đã báo xong nhiệm vụ này', 'ALREADY_REPORTED');
  if (!isStaffed(t)) throw invalid(`Nhiệm vụ cần ${t.needed} người cùng ca, hiện mới có ${t.takers.length}`, 'NOT_ENOUGH_PEOPLE');
  if (!(await Attendance.exists({ userId: actor.id, shiftId: t.shiftId }))) throw invalid(`Bạn phải vào ca ${t.shiftName} rồi mới báo xong được`, 'NOT_CHECKED_IN');
  const res = await Task.updateOne(
    { _id: t._id, status: 'OPEN', takers: { $elemMatch: { userId: me.userId, status: 'TAKEN' } } },
    { $set: { 'takers.$.status': 'REPORTED', 'takers.$.reportedAt': now, 'takers.$.note': null }, $inc: { rev: 1 } },
  );
  if (!res.modifiedCount) throw invalid('Nhiệm vụ vừa thay đổi, hãy tải lại', 'TASK_CLOSED');
  const who = await nameOfUser(actor.id);
  for (const m of await reviewersOf(actor.id)) await tell(m._id, t, 'Nhiệm vụ chờ đánh giá', `${who} báo đã làm xong "${t.name}" (${t.shiftName} ${ddmm(t.shiftDate)}). Hãy xem và đánh giá mức hoàn thành.`, 'APPROVAL');
  changed();
  return getMyTasks(actor, now);
}

/** POST /tasks/:id/excuse: khách đông không làm kịp → xin quản lý bỏ qua. Chỉ xin 1 lần cho mỗi việc. */
export async function excuseTask(id, { reason }, actor, now = new Date()) {
  assertEmployee(actor);
  const t = await loadOpen(id, now);
  const me = t.takers.find((x) => same(x.userId, actor.id));
  if (!me) throw invalid('Bạn không có trong nhiệm vụ này', 'NOT_TAKEN');
  if (!isMandatory(t) && !me.assignedBy) throw invalid('Việc tự nguyện thì bấm "Trả lại"', 'NOT_MANDATORY');
  if (me.excuseReason) throw invalid('Quản lý đã xem xét lý do của bạn cho việc này rồi', 'EXCUSE_USED');
  const res = await Task.updateOne(
    { _id: t._id, status: 'OPEN', takers: { $elemMatch: { userId: me.userId, status: 'TAKEN', excuseReason: null } } },
    { $set: { 'takers.$.status': 'EXCUSE', 'takers.$.excuseReason': reason, 'takers.$.reportedAt': now }, $inc: { rev: 1 } },
  );
  if (!res.modifiedCount) throw invalid('Bạn đã báo nhiệm vụ này rồi', 'ALREADY_REPORTED');
  const who = await nameOfUser(actor.id);
  for (const m of await reviewersOf(actor.id)) await tell(m._id, t, 'Không làm kịp nhiệm vụ', `${who} không làm kịp "${t.name}" (${t.shiftName} ${ddmm(t.shiftDate)}): ${reason}. Đồng ý thì không tính là chưa hoàn thành.`, 'APPROVAL');
  changed();
  return getMyTasks(actor, now);
}

// ---------------- Quản lý / chủ quán (shift.manage) ----------------

const toTemplateDTO = (t) => ({ id: String(t._id), name: t.name, description: t.description ?? null, mandatory: t.mandatory, repeat: t.repeat, date: t.date ?? null, reward: t.reward, needed: t.needed, positionId: t.positionId ? String(t.positionId) : null, positionName: t.positionName ?? null, shiftTemplateId: t.shiftTemplateId ? String(t.shiftTemplateId) : null, shiftTemplateName: t.shiftTemplateName ?? null });

/** GET /tasks/board: việc đang mở, việc đã đóng 14 ngày qua, danh sách nhiệm vụ. */
export async function getTaskBoard(actor, now = new Date()) {
  await refreshTasks(now);
  const [open, closed, templates, settings, staff, positions, shiftTemplates] = await Promise.all([
    Task.find({ status: 'OPEN' }).sort({ fromDate: 1, createdAt: 1 }).limit(200).lean(),
    Task.find({ status: { $in: ['DONE', 'MISSED'] }, closedAt: { $gt: new Date(now - 14 * DAY) } }).sort({ closedAt: -1 }).limit(60).lean(),
    TaskTemplate.find({ archivedAt: null }).sort({ mandatory: -1, createdAt: 1 }).lean(),
    loadSettings(),
    User.find(EMPLOYEES(), { fullName: 1 }).sort({ fullName: 1 }).lean(),
    WorkPosition.find({ archivedAt: null }, { name: 1 }).sort({ sortOrder: 1 }).lean(),
    ShiftTemplate.find({ archivedAt: null }, { name: 1 }).sort({ startTime: 1 }).lean(),
  ]);
  return {
    open: await toDTOs(open, actor.id),
    closed: await toDTOs(closed, actor.id),
    templates: templates.map(toTemplateDTO),
    settings,
    staff: staff.map((u) => ({ id: String(u._id), fullName: u.fullName ?? null })),
    positions: positions.map((p) => ({ id: String(p._id), name: p.name })),
    shiftTemplates: shiftTemplates.map((s) => ({ id: String(s._id), name: s.name })),
    rules: { mandatoryAfterDays: MANDATORY_AFTER_DAYS },
  };
}

/** PUT /tasks/settings: số việc tự nguyện tối đa mỗi người mỗi ngày + người không được tự chia việc bắt buộc. */
export async function saveSettings({ maxPerDay, excludedIds }, ctx, now = new Date()) {
  const ids = [...new Set(excludedIds)];
  if ((await User.countDocuments({ _id: { $in: ids }, ...storeFilter(), role: 'STAFF' })) !== ids.length) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  const before = await loadSettings();
  const after = { maxPerDay, excludedIds: ids };
  await Setting.updateOne({ _id: storeSettingKey(SETTINGS_KEY) }, { $set: { value: after, updatedBy: ctx.actor.id } }, { upsert: true });
  await audit(ctx, 'TASK_SETTINGS', 'Store', currentStoreId() ?? ctx.actor.id, before, after);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** Khu vực + ca mẫu đã chọn (kèm tên); null = chung. */
async function placeOf(body) {
  const [p, s] = await Promise.all([
    body.positionId ? WorkPosition.findOne({ _id: body.positionId, archivedAt: null }).lean() : null,
    body.shiftTemplateId ? ShiftTemplate.findOne({ _id: body.shiftTemplateId, archivedAt: null }).lean() : null,
  ]);
  if (body.positionId && !p) throw new AppError('VALIDATION_ERROR', 'Khu vực này không còn trong Thiết lập ca, hãy chọn lại', [{ field: 'body.positionId', reason: 'POSITION_GONE' }]);
  if (body.shiftTemplateId && !s) throw new AppError('VALIDATION_ERROR', 'Ca này không còn trong Thiết lập ca, hãy chọn lại', [{ field: 'body.shiftTemplateId', reason: 'SHIFT_GONE' }]);
  return { positionId: p?._id ?? null, positionName: p?.name ?? null, shiftTemplateId: s?._id ?? null, shiftTemplateName: s?.name ?? null };
}

/** POST /tasks/templates */
export async function createTemplate(body, ctx, now = new Date()) {
  if (body.repeat === 'ONCE' && body.date < vnDay(now)) throw new AppError('VALIDATION_ERROR', 'Ngày làm phải từ hôm nay trở đi', [{ field: 'body.date', reason: 'DATE_PAST' }]);
  if ((await TaskTemplate.countDocuments({ archivedAt: null })) >= MAX_TEMPLATES) throw invalid(`Tối đa ${MAX_TEMPLATES} nhiệm vụ, hãy bỏ bớt nhiệm vụ không dùng nữa`, 'TEMPLATE_LIMIT');
  const t = await TaskTemplate.create({ ...body, ...(await placeOf(body)), date: body.repeat === 'ONCE' ? body.date : null, createdBy: ctx.actor.id });
  await audit(ctx, 'TASK_CREATE', 'TaskTemplate', t._id, null, toTemplateDTO(t));
  changed();
  return getTaskBoard(ctx.actor, now);
}

async function findTemplate(id) {
  const t = await TaskTemplate.findOne({ _id: id, archivedAt: null }).lean();
  if (!t) throw new AppError('NOT_FOUND', 'Không tìm thấy nhiệm vụ');
  return t;
}
const untaken = (templateId) => ({ templateId, status: 'OPEN', 'takers.0': { $exists: false } });

/** PUT /tasks/templates/:id: sửa. Việc đang mở chưa ai nhận theo nội dung mới; việc đã có người nhận giữ nguyên (cả tiền thưởng). */
export async function updateTemplate(id, body, ctx, now = new Date()) {
  const before = await findTemplate(id);
  const date = body.repeat === 'ONCE' ? body.date : null;
  if (date && date !== before.date && date < vnDay(now)) throw new AppError('VALIDATION_ERROR', 'Ngày làm phải từ hôm nay trở đi', [{ field: 'body.date', reason: 'DATE_PAST' }]);
  const after = { ...before, ...body, ...(await placeOf(body)), description: body.description ?? null, date };
  await TaskTemplate.updateOne({ _id: before._id }, { $set: { ...contentOf(after), mandatory: after.mandatory, repeat: after.repeat, date } });
  const reschedule = before.repeat !== after.repeat || before.mandatory !== after.mandatory || (before.date ?? null) !== date;
  // Đổi cách lặp / tính bắt buộc: bỏ việc chưa ai nhận để sinh lại theo kỳ mới. Chỉ đổi nội dung: giữ mốc 3 ngày
  if (reschedule) await Task.deleteMany({ ...untaken(before._id), 'misses.0': { $exists: false } });
  else await Task.updateMany(untaken(before._id), { $set: contentOf(after), $inc: { rev: 1 } });
  await audit(ctx, 'TASK_UPDATE', 'TaskTemplate', before._id, toTemplateDTO(before), toTemplateDTO(after));
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** DELETE /tasks/templates/:id: bỏ nhiệm vụ (lưu trữ). Việc đã có người nhận vẫn làm tiếp và tính thưởng. */
export async function archiveTemplate(id, ctx, now = new Date()) {
  const t = await findTemplate(id);
  await TaskTemplate.updateOne({ _id: t._id }, { $set: { archivedAt: now } });
  await Task.updateMany(untaken(t._id), { $set: { status: 'CANCELLED', closedAt: now }, $inc: { rev: 1 } });
  await audit(ctx, 'TASK_ARCHIVE', 'TaskTemplate', t._id, toTemplateDTO(t), null);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** GET /tasks/:id/candidates: các ca dùng được + nhân viên từng ca (để giao việc). */
export async function listCandidates(id, now = new Date()) {
  const t = await loadOpen(id, now);
  const shifts = (await upcoming(t.shiftId ? { _id: t.shiftId } : {}, now)).filter((s) => fits(t, s, now));
  const users = await User.find({ _id: { $in: shifts.flatMap((s) => s.staffIds ?? []) }, ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }, { fullName: 1 }).lean();
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName ?? null]));
  return shifts
    .map((s) => ({ ...briefShift(s), staff: (s.staffIds ?? []).map(String).filter((u) => nameOf.has(u) && inArea(t, s, u) && !t.takers.some((x) => same(x.userId, u))).map((u) => ({ id: u, fullName: nameOf.get(u) })) }))
    .filter((s) => s.staff.length);
}

/** POST /tasks/:id/assign: giao việc cho 1 người trong ca. */
export async function assignTask(id, { userId, shiftId }, ctx, now = new Date()) {
  const t = await loadOpen(id, now);
  const u = await User.findOne({ _id: userId, ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }, { _id: 1 }).lean();
  if (!u) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  const s = await addTaker(t, userId, shiftId, ctx.actor.id, now);
  await audit(ctx, 'TASK_ASSIGN', 'Task', t._id, null, { userId, shiftId });
  if (!same(userId, ctx.actor.id)) await tell(userId, t, 'Bạn được giao nhiệm vụ', `"${t.name}" trong ${s.name} ngày ${ddmm(s.shiftDate)}${t.reward ? `, thưởng ${vnd(t.reward)}` : ''}. Làm xong nhớ bấm "Báo xong".`);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** DELETE /tasks/:id/takers/:userId: bỏ 1 người khỏi việc (chưa được duyệt). */
export async function unassignTask(id, userId, ctx, now = new Date()) {
  const t = await loadOpen(id, now);
  const x = t.takers.find((k) => same(k.userId, userId));
  if (!x || !(await removeTaker(t, x.userId, { status: { $ne: 'APPROVED' } }))) throw invalid('Người này không còn trong nhiệm vụ hoặc đã được duyệt', 'NOT_TAKEN');
  await Task.updateOne({ _id: t._id }, { $addToSet: { noAuto: x.userId } }); // không tự chia lại cho người này
  await audit(ctx, 'TASK_UNASSIGN', 'Task', t._id, { userId, status: x.status }, null);
  if (!same(userId, ctx.actor.id)) await tell(userId, t, 'Bạn không còn nhiệm vụ này', `Quản lý đã bỏ bạn khỏi "${t.name}".`);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** Đổi trạng thái 1 người làm đang ở `from`; không ai tự duyệt việc của mình. */
async function review(id, userId, from, set, ctx, now, check) {
  if (same(userId, ctx.actor.id)) throw new AppError('FORBIDDEN', 'Không tự duyệt nhiệm vụ của mình, cần chủ quán hoặc quản lý khác duyệt');
  const t = await loadOpen(id, now);
  await check?.(t);
  const uid = new mongoose.Types.ObjectId(userId);
  const fields = Object.fromEntries(Object.entries({ ...(typeof set === 'function' ? set(t) : set), reviewedBy: ctx.actor.id, reviewedAt: now }).map(([k, v]) => [`takers.$.${k}`, v]));
  const res = await Task.updateOne({ _id: t._id, status: 'OPEN', takers: { $elemMatch: { userId: uid, status: from } } }, { $set: fields, $inc: { rev: 1 } });
  if (!res.modifiedCount) throw invalid('Việc này vừa được xử lý rồi', 'ALREADY_REVIEWED');
  return t;
}

/** POST /tasks/:id/takers/:userId/approve: đánh giá % hoàn thành → thưởng × % vào lương (làm tròn xuống); 0% = huỷ thưởng. */
export async function approveTaker(id, userId, { percent, note }, ctx, now = new Date()) {
  const amountOf = (t) => Math.floor((t.reward * percent) / 100);
  const t = await review(id, userId, 'REPORTED', (task) => ({ status: 'APPROVED', percent, amount: amountOf(task), note: note || null }), ctx, now);
  const amount = amountOf(t);
  await completeIfDone(t._id, now);
  await audit(ctx, 'TASK_APPROVE', 'Task', t._id, { status: 'REPORTED' }, { status: 'APPROVED', userId, percent, reward: t.reward, amount });
  const money = !t.reward ? '' : amount ? `, cộng ${vnd(amount)} tiền thưởng vào lương tháng ${t.shiftDate.slice(5, 7)}/${t.shiftDate.slice(0, 4)}` : ', không được nhận thưởng';
  await tell(userId, t, 'Nhiệm vụ đã được đánh giá', `"${t.name}": hoàn thành ${percent}%${money}.${note ? ` Ghi chú: ${note}` : ''}`);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** POST /tasks/:id/takers/:userId/reject: chưa đạt → làm lại khi ca chưa hết. */
export async function rejectTaker(id, userId, { note }, ctx, now = new Date()) {
  const t = await review(id, userId, 'REPORTED', { status: 'TAKEN', reportedAt: null, note }, ctx, now, async (task) => {
    const s = task.shiftId ? await Shift.findById(task.shiftId).lean() : null;
    if (!s || endOf(s) <= now) throw invalid('Ca này đã hết nên không làm lại được, hãy đánh giá theo phần trăm', 'SHIFT_OVER');
  });
  await audit(ctx, 'TASK_REJECT', 'Task', t._id, { status: 'REPORTED' }, { status: 'TAKEN', userId, note });
  await tell(userId, t, 'Nhiệm vụ cần làm lại', `"${t.name}" chưa đạt: ${note}. Làm lại rồi bấm "Báo xong" trước khi hết ca.`);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** POST /tasks/:id/takers/:userId/excuse/approve: đồng ý không kịp → không tính vào chỉ tiêu, việc mở lại cho người khác. */
export async function approveExcuse(id, userId, ctx, now = new Date()) {
  if (same(userId, ctx.actor.id)) throw new AppError('FORBIDDEN', 'Không tự duyệt nhiệm vụ của mình, cần chủ quán hoặc quản lý khác duyệt');
  const t = await loadOpen(id, now);
  const x = t.takers.find((k) => same(k.userId, userId) && k.status === 'EXCUSE');
  const res = x
    ? await Task.updateOne(
        { _id: t._id, status: 'OPEN', takers: { $elemMatch: { userId: x.userId, status: 'EXCUSE' } } },
        { $pull: { takers: { userId: x.userId } }, $push: { misses: { userId: x.userId, state: 'EXCUSED', shiftId: t.shiftId, shiftDate: t.shiftDate, shiftName: t.shiftName, at: now, reason: x.excuseReason, reviewedBy: ctx.actor.id } }, $inc: { rev: 1 } },
      )
    : null;
  if (!res?.modifiedCount) throw invalid('Việc này vừa được xử lý rồi', 'ALREADY_REVIEWED');
  await unlockIfEmpty(t._id);
  await audit(ctx, 'TASK_EXCUSE_APPROVE', 'Task', t._id, { status: 'EXCUSE' }, { state: 'EXCUSED', userId });
  await tell(userId, t, 'Quản lý đã đồng ý', `"${t.name}" (${t.shiftName} ${ddmm(t.shiftDate)}) không tính là chưa hoàn thành.`);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** POST /tasks/:id/takers/:userId/excuse/reject: không đồng ý → vẫn phải làm; hết ca chưa xong thì tính là chưa hoàn thành. */
export async function rejectExcuse(id, userId, { note }, ctx, now = new Date()) {
  const t = await review(id, userId, 'EXCUSE', { status: 'TAKEN', reportedAt: null, note }, ctx, now);
  await audit(ctx, 'TASK_EXCUSE_REJECT', 'Task', t._id, { status: 'EXCUSE' }, { status: 'TAKEN', userId, note });
  await tell(userId, t, 'Quản lý không đồng ý bỏ qua', `"${t.name}": ${note}. Hết ca mà chưa làm thì tính là chưa hoàn thành.`);
  changed();
  return getTaskBoard(ctx.actor, now);
}

// ---------------- Chỉ tiêu hoàn thành theo tháng ----------------

const emptyStats = () => ({ done: 0, missed: 0, excused: 0, rate: null, extra: 0 });

/** Chỉ tiêu của từng người (theo ngày của ca): rate = trung bình % các việc bắt buộc đã đánh giá, chưa làm = 0%, được bỏ qua không tính. */
async function statsOf(month, userId = null, shiftTotals = null) {
  const range = { $gte: `${month}-01`, $lte: `${month}-31` };
  const mine = (key) => (userId ? { [`${key}.userId`]: userId } : { [`${key}.0`]: { $exists: true } });
  const rows = await Task.find({ $or: [{ shiftDate: range, ...mine('takers') }, { 'misses.shiftDate': range, ...mine('misses') }] }).lean();
  const out = new Map();
  const of = (id) => out.get(String(id)) ?? out.set(String(id), { ...emptyStats(), sum: 0 }).get(String(id));
  const bump = (name, key) => {
    if (!shiftTotals) return;
    const cur = shiftTotals.get(name ?? 'Ca khác') ?? { done: 0, missed: 0, excused: 0 };
    cur[key] += 1;
    shiftTotals.set(name ?? 'Ca khác', cur);
  };
  for (const t of rows) {
    if (t.shiftDate?.startsWith(month)) {
      for (const x of t.takers) {
        if (x.status !== 'APPROVED' || (userId && !same(x.userId, userId))) continue;
        const s = of(x.userId);
        if (!isMandatory(t)) s.extra += 1;
        else {
          s.done += 1;
          s.sum += x.percent ?? 100;
          bump(t.shiftName, 'done');
        }
      }
    }
    for (const x of t.misses ?? []) {
      if (!x.shiftDate.startsWith(month) || (userId && !same(x.userId, userId))) continue;
      const key = x.state === 'EXCUSED' ? 'excused' : 'missed';
      of(x.userId)[key] += 1;
      bump(x.shiftName, key);
    }
  }
  for (const [id, { sum, ...s }] of out) out.set(id, { ...s, rate: s.done + s.missed ? Math.round(sum / (s.done + s.missed)) : null });
  return out;
}

/** GET /tasks/stats?month=: chỉ tiêu từng nhân viên, từng ca, số việc bắt buộc không có ai làm. */
export async function getTaskStats({ month } = {}, now = new Date()) {
  await refreshTasks(now);
  const m = month ?? vnDay(now).slice(0, 7);
  const byShift = new Map();
  const [stats, bonus, nobody] = await Promise.all([
    statsOf(m, null, byShift),
    bonusOf(null, m),
    Task.countDocuments({ status: 'MISSED', toDate: { $gte: `${m}-01`, $lte: `${m}-31` } }),
  ]);
  const users = await User.find({ _id: { $in: [...stats.keys()] } }, { fullName: 1 }).lean();
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName ?? null]));
  return {
    month: m,
    rows: [...stats].map(([id, s]) => ({ id, fullName: nameOf.get(id) ?? null, ...s, bonus: bonus.get(id)?.amount ?? 0 })).sort((a, b) => b.done + b.extra - (a.done + a.extra) || a.missed - b.missed),
    shifts: [...byShift].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.missed - a.missed || a.name.localeCompare(b.name, 'vi')),
    nobody,
  };
}

// ---------------- Thưởng vào lương ----------------

/** Thưởng nhiệm vụ trong tháng (theo ngày của ca): Map userId → { amount đã duyệt, pending chờ duyệt, items }. userIds null = cả quán. */
export async function bonusOf(userIds, month) {
  const rows = await Task.find({
    shiftDate: { $gte: `${month}-01`, $lte: `${month}-31` }, reward: { $gt: 0 }, ...(userIds ? { 'takers.userId': { $in: userIds } } : { 'takers.0': { $exists: true } }),
  }).sort({ shiftDate: 1 }).lean();
  const only = userIds ? new Set(userIds.map(String)) : null;
  const out = new Map();
  for (const r of rows) {
    for (const x of r.takers) {
      const id = String(x.userId);
      if ((only && !only.has(id)) || !['APPROVED', 'REPORTED'].includes(x.status)) continue;
      const cur = out.get(id) ?? { amount: 0, pending: 0, items: [] };
      if (x.status === 'APPROVED') {
        const amount = x.amount ?? r.reward;
        cur.amount += amount;
        cur.items.push({ id: String(r._id), name: r.name, workDate: r.shiftDate, percent: x.percent ?? 100, amount });
      } else cur.pending += r.reward;
      out.set(id, cur);
    }
  }
  return out;
}

/** Mỗi 10 phút, từng quán: sinh việc mới, chuyển bắt buộc, đóng việc hết hạn. Không chạy khi test. */
export function startTaskJob() {
  const tick = () => forEachStore(() => refreshTasks()).catch((err) => console.error('[nhiệm vụ] Lỗi:', err?.message ?? err));
  const timer = setInterval(tick, JOB_MS);
  timer.unref();
  setTimeout(tick, 50 * 1000).unref();
  return timer;
}
