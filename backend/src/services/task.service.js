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
import { isShiftManager } from '../utils/permissions.js';
import { reviewersOf } from './attendance.service.js';
import { notifySafe } from './notification.service.js';
import { endOf } from './roster.service.js';

// Nhiệm vụ của nhân viên (28/12/2026). Mỗi việc nằm ở đúng 1 ngày + 1 ca. Có 3 loại (cách gắn sửa 01/01/2027):
// - MẶC ĐỊNH (mandatory + DAILY): quản lý chọn các ca và các khu vực (bao nhiêu khu cũng được). Ai đứng khu đó trong ca đó thì TỰ CÓ việc, đổi / huỷ ca thì việc đi theo người thay (syncTakers).
//   Hai người cùng khu thì cả hai đều có. Không chọn khu = mọi người trong ca.
//   DB chỉ ghi việc của hôm nay; ngày chưa tới tính thẳng từ lịch làm (previewOf), không ghi.
// - QUẢN LÝ GIAO (mandatory + MANUAL): kéo vào 1 ngày + 1 ca rồi chọn nhân viên trong lịch làm của ca đó (plannedAt). Làm xong thì thôi, tuần sau không hiện lại;
//   hết ca chưa xong → ô đó MISSED kèm tên, nhiệm vụ quay lại "Chưa phân" (progressOf).
// - NHIỆM VỤ THÊM, CÓ THƯỞNG (mandatory = false): quản lý đặt vào 1 ngày + 1 ca, nhân viên có ca đó tự bấm nhận. Nhân viên chỉ thấy việc của hôm nay và ngày mai,
//   tối đa maxPerDay việc mỗi ngày. Hết ca không ai nhận → quay lại danh sách "Chưa ai nhận" để đặt ngày khác hoặc giao thẳng.
// - Việc nhiều người là VIỆC CHUNG: 1 người bấm "Báo xong" là xong cho cả nhóm đã vào ca, quản lý đánh giá 1 lần, mỗi người nhận đủ thưởng × %.
//   Người chưa vào ca lúc đó thì không được tính, cũng không bị tính là chưa làm. Có người báo xong rồi thì không gắn / nhận thêm người.
// - Thiếu người (cần 2 mà chỉ có 1) thì người có mặt vẫn làm và báo xong; bên quản lý ghi thêm "Chỉ có 1 người làm" (short, missing).
// - Hết ca chưa làm việc bắt buộc → ghi vào misses, tính vào chỉ tiêu tháng; khách đông không kịp thì xin quản lý bỏ qua (EXCUSE).
// - Làm xong bấm "Báo xong" (đã vào ca); quản lý đánh giá % hoàn thành → thưởng × % vào lương (payroll.service), 0% = huỷ thưởng.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const VN = 7 * HOUR;
export const REPORT_GRACE_HOURS = 2; // hết ca 2 tiếng mà chưa báo xong → chốt là chưa làm
const CLOSE_HOUR = 6; // ca khuya tính tới 6h sáng hôm sau
const TAKE_AHEAD_DAYS = 7; // việc theo khu xem trước 7 ngày
const FREE_AHEAD_DAYS = 1; // nhiệm vụ thêm: nhân viên thấy hôm nay và ngày mai
const PLAN_AHEAD_DAYS = 56; // xếp lịch trước tối đa 8 tuần
const MAX_TEMPLATES = 100;
const TELL_HOUR = 5; // báo việc trong ngày từ 5h sáng, không báo lúc nửa đêm
const ATTACH_MIN_LEFT = HOUR; // ca còn dưới 1 tiếng thì không gắn thêm việc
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
/** Nhiệm vụ mặc định: ngày nào cũng làm, gắn sẵn vào ca + khu vực. */
const isDefault = (t) => t.mandatory && t.repeat === 'DAILY';
const isFull = (t) => t.takers.length >= t.needed;
/** Việc chung đã có người báo xong (hoặc đã đánh giá): coi như đã làm, không cần thêm người. */
const isReported = (t) => t.takers.some((x) => x.status === 'REPORTED' || x.status === 'APPROVED');
const areasOf = (t) => (t.positions ?? []).map((p) => p.name).join(', ');
/** Mặc định: mỗi khu ít nhất 1 người. Còn lại: số người quản lý chọn. */
const neededOf = (t) => (isDefault(t) ? Math.max(1, t.positions?.length ?? 0) : t.needed);
const shiftOver = (s, now) => now >= new Date(endOf(s).getTime() + REPORT_GRACE_HOURS * HOUR);
const cellKey = (date, shiftTemplateId) => `${date}|${shiftTemplateId}`;

const changed = () => emitToStoreStaff(currentStoreId(), 'task:changed', {});
const tell = (userId, task, title, message, type = 'SYSTEM') => notifySafe(userId, { type, title, message: message.slice(0, 1000), referenceType: 'TASK', referenceId: task._id });
const nameOfUser = async (id) => (await User.findById(id, { fullName: 1 }).lean())?.fullName ?? 'Nhân viên';
const audit = (ctx, action, entityType, entityId, before, after) => AuditLog.create({ actorId: ctx.actor.id, action, entityType, entityId, before, after, requestId: ctx.requestId ?? null });

function assertEmployee(actor) {
  if (actor.role !== 'STAFF' || (actor.staffType ?? 'EMPLOYEE') !== 'EMPLOYEE') throw new AppError('FORBIDDEN', 'Chỉ tài khoản nhân viên mới nhận nhiệm vụ');
  if (isShiftManager(actor)) throw new AppError('FORBIDDEN', 'Quản lý không nhận nhiệm vụ, chỉ đặt và đánh giá');
}

// ---------------- Sinh việc + gắn người + dọn trạng thái ----------------

/** Giờ hết của 1 ca mẫu trong 1 ngày. Ca qua đêm / tới hết khách: tính tới 6h sáng hôm sau. */
const slotEnd = (date, s) => (s?.endTime && s.endTime > s.startTime ? new Date(`${date}T${s.endTime}:00+07:00`) : new Date(vnMidnight(addDays(date, 1)).getTime() + CLOSE_HOUR * HOUR));
const activeShifts = () => ShiftTemplate.find({ archivedAt: null }).sort({ startTime: 1 }).lean();
/** Các ca của nhiệm vụ mặc định. Chưa chọn ca nào = ca nào cũng làm. */
const shiftsOf = (t, shifts) => {
  const ids = (t.shiftTemplateIds ?? []).map(String);
  return ids.length ? shifts.filter((s) => ids.includes(String(s._id))) : shifts;
};
const contentOf = (t) => ({ name: t.name, description: t.description ?? null, reward: t.reward, needed: neededOf(t), positions: t.positions ?? [] });
/** Người nhận được nhiệm vụ: nhân viên đang làm, không gồm tài khoản quầy và quản lý (quản lý không có nhiệm vụ của mình, 30/12/2026). */
const workers = async (filter = {}) =>
  (await User.find({ ...filter, ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }, { fullName: 1, role: 1, staffType: 1, permissions: 1, revokedPermissions: 1 }).sort({ fullName: 1 }).lean()).filter((u) => !isShiftManager(u));

/** Việc của khu vực nào thì người làm phải đứng 1 trong các khu đó. */
const inArea = (t, s, userId) => !t.positions?.length || (s.assignments ?? []).some((a) => same(a.userId, userId) && t.positions.some((p) => same(p.positionId, a.positionId)));
/** Người tự có việc mặc định trong 1 ca: đứng đúng khu, là nhân viên, không bị quản lý loại ra. */
const holdersOf = (t, s, usable) => [...new Set((s.staffIds ?? []).map(String))].filter((id) => usable.has(id) && inArea(t, s, id));

async function loadSettings() {
  const v = (await Setting.findById(storeSettingKey(SETTINGS_KEY)).lean())?.value;
  return { maxPerDay: v?.maxPerDay ?? DEFAULT_MAX_PER_DAY, excludedIds: (v?.excludedIds ?? []).map(String) };
}
/** Nhân viên trong các ca này được tự gắn việc. */
async function usableIn(shifts) {
  if (!shifts.length) return new Set();
  const [{ excludedIds }, users] = await Promise.all([loadSettings(), workers({ _id: { $in: shifts.flatMap((s) => s.staffIds ?? []) } })]);
  return new Set(users.map((u) => String(u._id)).filter((id) => !excludedIds.includes(id)));
}

/** Việc mặc định của hôm nay: mỗi ca (chưa hết giờ) của mỗi nhiệm vụ 1 việc. */
async function ensureTasks(now) {
  const today = vnDay(now);
  const [templates, shifts] = await Promise.all([TaskTemplate.find({ archivedAt: null, mandatory: true, repeat: 'DAILY' }).lean(), activeShifts()]);
  const wanted = templates.flatMap((t) => shiftsOf(t, shifts).filter((s) => slotEnd(today, s) - now >= ATTACH_MIN_LEFT).map((s) => ({ t, s, periodKey: `day:${today}:${s._id}` })));
  if (!wanted.length) return false;
  const rows = await Task.find({ templateId: { $in: templates.map((t) => t._id) }, periodKey: { $in: wanted.map((x) => x.periodKey) } }, { templateId: 1, periodKey: 1 }).lean();
  const have = new Set(rows.map((r) => `${r.templateId}|${r.periodKey}`));
  let made = false;
  for (const { t, s, periodKey } of wanted) {
    if (have.has(`${t._id}|${periodKey}`)) continue;
    try {
      await Task.create({ templateId: t._id, repeat: t.repeat, mandatory: true, ...contentOf(t), periodKey, fromDate: today, toDate: today, shiftTemplateId: s._id, shiftTemplateName: s.name });
      made = true;
    } catch (err) {
      if (err?.code !== 11000) throw err; // người khác vừa tạo
    }
  }
  return made;
}

/** Việc mặc định của các ca chưa tới ngày: tính từ lịch làm, không ghi DB. cells: [{ date, tpl (ca mẫu), shift (ca thật, có thể chưa có) }]. */
function previewOf(templates, cells, usable) {
  return cells.flatMap(({ date, tpl, shift }) =>
    templates.filter((t) => shiftsOf(t, [tpl]).length).map((t) => {
      const takers = shift ? holdersOf(t, shift, usable).map((id) => ({ userId: id, status: 'TAKEN', auto: true })) : [];
      return {
        ...contentOf(t), _id: `preview:${t._id}:${date}:${tpl._id}`, templateId: t._id, repeat: t.repeat, mandatory: true, status: 'OPEN', fromDate: date, toDate: date, shiftTemplateId: tpl._id, shiftTemplateName: tpl.name,
        ...(takers.length ? { shiftId: shift._id, shiftDate: date, shiftName: shift.name } : {}), takers, misses: [], preview: true,
      };
    }));
}

/**
 * Chạy trước mỗi lần xem / thao tác, sau mỗi lần đổi lịch làm + định kỳ:
 * sinh việc mặc định hôm nay · gắn việc cho người đứng đúng khu, gỡ người không còn làm ca / khu đó · chốt việc đã hết ca.
 */
export async function refreshTasks(now = new Date()) {
  let touched = await ensureTasks(now);
  const rows = await Task.find({ status: 'OPEN' }).lean();
  if (rows.length) {
    const [shifts, tpls, live] = await Promise.all([
      Shift.find({ templateId: { $in: rows.map((r) => r.shiftTemplateId) }, shiftDate: { $in: [...new Set(rows.map((r) => r.fromDate))] }, scheduledBy: { $ne: null } }).lean(),
      ShiftTemplate.find({ _id: { $in: rows.map((r) => r.shiftTemplateId) } }).lean(),
      TaskTemplate.find({ archivedAt: null, mandatory: true, repeat: 'DAILY' }, { _id: 1 }).lean(),
    ]);
    const shiftAt = new Map(shifts.map((s) => [cellKey(s.shiftDate, s.templateId), s]));
    const tplOf = new Map(tpls.map((s) => [String(s._id), s]));
    const liveIds = new Set(live.map((t) => String(t._id)));
    const [usable, clocked] = await Promise.all([
      usableIn(shifts),
      Attendance.find({ shiftId: { $in: shifts.filter((s) => shiftOver(s, now)).map((s) => s._id) } }, { userId: 1, shiftId: 1 }).lean(),
    ]);
    const worked = new Set(clocked.map((a) => `${a.shiftId}|${a.userId}`));
    const canTell = now >= new Date(vnMidnight(vnDay(now)).getTime() + TELL_HOUR * HOUR);
    const digest = new Map(); // userId → việc vừa tự gắn, gộp 1 thông báo
    for (const r of rows) {
      const s = shiftAt.get(cellKey(r.fromDate, r.shiftTemplateId));
      const over = s ? shiftOver(s, now) : now >= new Date(slotEnd(r.fromDate, tplOf.get(String(r.shiftTemplateId))).getTime() + REPORT_GRACE_HOURS * HOUR);
      const stays = (x) => !!s && (s.staffIds ?? []).some((u) => same(u, x.userId)) && inArea(r, s, x.userId);
      const gone = r.takers.filter((x) => x.status === 'TAKEN' && (over || !stays(x)));
      const due = r.mandatory && over ? gone.filter((x) => stays(x) && (!isReported(r) || x.excuseReason)) : []; // đồng nghiệp đã báo xong việc chung → không tính là chưa làm
      const missed = due.filter((x) => worked.has(`${s._id}|${x.userId}`)); // có đi làm mà chưa làm việc này → tính chỉ tiêu
      const absent = due.filter((x) => !missed.includes(x));
      const attach = isDefault(r) && !isReported(r) && liveIds.has(String(r.templateId)) && s && s.status !== 'CLOSED' && endOf(s) - now >= ATTACH_MIN_LEFT;
      const out = [...r.takers, ...(r.misses ?? [])].map((x) => String(x.userId)).concat((r.noAuto ?? []).map(String));
      const joins = attach ? holdersOf(r, s, usable).filter((id) => !out.includes(id)).map((id) => ({ userId: new mongoose.Types.ObjectId(id), status: 'TAKEN', at: now, auto: true })) : [];
      const takers = [...r.takers.filter((x) => !gone.includes(x)), ...joins];
      const news = canTell ? takers.filter((x) => x.auto && !x.told && x.status === 'TAKEN') : [];
      const set = {};
      if (gone.length || joins.length || news.length) set.takers = takers.map((x) => (news.includes(x) ? { ...x, told: true } : x));
      const stamp = (x) => ({ userId: x.userId, shiftDate: s.shiftDate, shiftName: s.name });
      if (absent.length) set.dropped = [...(r.dropped ?? []), ...absent.map(stamp)];
      if (missed.length) set.misses = [...(r.misses ?? []), ...missed.map((x) => ({ ...stamp(x), state: 'MISSED', shiftId: s._id, at: now, reason: x.excuseReason ?? null, reviewedBy: x.reviewedBy ?? null }))];
      if (r.shiftId && !takers.length) Object.assign(set, { shiftId: null, shiftDate: null, shiftName: null });
      if (joins.length && !r.shiftId) Object.assign(set, { shiftId: s._id, shiftDate: s.shiftDate, shiftName: s.name });
      if (over && takers.every((x) => x.status === 'APPROVED')) Object.assign(set, { status: takers.length ? 'DONE' : 'MISSED', closedAt: now });
      if (!Object.keys(set).length) continue;
      const res = await Task.updateOne({ _id: r._id, status: 'OPEN', rev: r.rev }, { $set: set, $inc: { rev: 1 } });
      if (!res.modifiedCount) continue; // vừa có thao tác khác, lần sau dọn tiếp
      touched = true;
      for (const x of news) digest.set(String(x.userId), [...(digest.get(String(x.userId)) ?? []), { r, s }]);
      for (const x of gone) {
        if (missed.includes(x)) await tell(x.userId, r, 'Nhiệm vụ bắt buộc chưa hoàn thành', `Hết ${s.name} ngày ${ddmm(s.shiftDate)} mà "${r.name}" chưa báo xong, tính là chưa hoàn thành trong chỉ tiêu tháng.`);
        else if (over) await tell(x.userId, r, 'Nhiệm vụ đã đóng', `Hết ca mà "${r.name}" ngày ${ddmm(r.fromDate)} chưa được báo xong nên việc đã đóng.`);
        else if (!x.auto || x.told) await tell(x.userId, r, 'Bạn không còn nhiệm vụ này', `Bạn không còn làm ca hoặc khu vực của "${r.name}" ngày ${ddmm(r.fromDate)} nên không phải làm việc này nữa.`);
      }
      if (set.status === 'MISSED' && r.plannedAt) {
        const [title, why] = r.mandatory ? ['Nhiệm vụ bắt buộc chưa phân', 'chưa làm xong. Mở Quản lý nhiệm vụ, mục "Chưa phân" để giao lại.'] : ['Nhiệm vụ thêm chưa ai nhận', 'đã hết ca mà chưa có người làm. Mở Quản lý nhiệm vụ để đặt sang ngày khác hoặc giao thẳng cho nhân viên.'];
        for (const m of await reviewersOf(null)) await tell(m._id, r, title, `"${r.name}" (${r.shiftTemplateName} ${ddmm(r.fromDate)}) ${why}`, 'APPROVAL');
      }
    }
    for (const [id, list] of digest) {
      await tell(id, list[0].r, `Bạn có ${list.length} nhiệm vụ bắt buộc`, `${list.map(({ r, s }) => `"${r.name}" (${r.positions?.length ? `${areasOf(r)}, ` : ''}${s.name} ${ddmm(s.shiftDate)})`).join(', ')}. Làm xong bấm "Báo xong", không kịp thì báo quản lý trước khi hết ca.`);
    }
  }
  if (touched) changed();
}

// ---------------- Dữ liệu trả ra ----------------

const briefShift = (s) => ({ id: String(s._id), name: s.name, date: s.shiftDate, startAt: iso(startOf(s)), endAt: iso(s.plannedEndAt) });

async function toDTOs(rows, meId) {
  const ids = [...new Set(rows.flatMap((r) => [...r.takers, ...(r.misses ?? [])].map((x) => String(x.userId))))];
  const withAreas = rows.filter((r) => isDefault(r) && r.shiftId && r.positions?.length > 1);
  const [users, shifts] = await Promise.all([
    ids.length ? User.find({ _id: { $in: ids } }, { fullName: 1 }).lean() : [],
    withAreas.length ? Shift.find({ _id: { $in: withAreas.map((r) => r.shiftId) } }, { assignments: 1 }).lean() : [],
  ]);
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const shiftOf = new Map(shifts.map((s) => [String(s._id), s]));
  return rows.map((r) => {
    // Người làm = đang có trong việc + cùng ca được quản lý cho bỏ qua
    const people = [...r.takers, ...(r.misses ?? [])].map((x) => String(x.userId));
    const spots = shiftOf.get(String(r.shiftId))?.assignments;
    const missing = spots && r.takers.length ? r.positions.filter((p) => !spots.some((a) => same(a.positionId, p.positionId) && people.includes(String(a.userId)))).map((p) => p.name) : [];
    return {
      id: String(r._id),
      name: r.name,
      description: r.description ?? null,
      repeat: r.repeat,
      reward: r.reward,
      needed: r.needed,
      left: isReported(r) ? 0 : Math.max(0, r.needed - r.takers.length),
      short: r.takers.length > 0 && (people.length < r.needed || missing.length > 0), // có người làm nhưng thiếu: vẫn làm và báo xong được, chỉ báo cho quản lý biết
      missing, // khu vực chưa có ai (việc mặc định cần nhiều khu)
      mandatory: r.mandatory,
      fromDate: r.fromDate,
      toDate: r.toDate,
      status: r.status,
      shift: r.shiftId ? { id: String(r.shiftId), name: r.shiftName, date: r.shiftDate } : null,
      takers: r.takers.map((x) => ({ id: String(x.userId), fullName: nameOf.get(String(x.userId)) ?? null, status: x.status, assigned: !!x.assignedBy || !!x.auto, auto: !!x.auto, percent: x.percent ?? null, amount: x.amount ?? null, excuseReason: x.excuseReason ?? null, reportedAt: iso(x.reportedAt), note: x.note ?? null, mine: same(x.userId, meId) })),
      misses: (r.misses ?? []).map((x) => ({ id: String(x.userId), fullName: nameOf.get(String(x.userId)) ?? null, state: x.state, shiftName: x.shiftName ?? null, shiftDate: x.shiftDate, reason: x.reason ?? null, mine: same(x.userId, meId) })),
      positions: (r.positions ?? []).map((p) => ({ id: String(p.positionId), name: p.name })),
      onlyShift: { id: String(r.shiftTemplateId), name: r.shiftTemplateName ?? null },
      planned: !!r.plannedAt, // quản lý đặt trên lịch tuần
      preview: !!r.preview, // việc mặc định của ngày chưa tới, chỉ xem trước
      closedAt: iso(r.closedAt),
    };
  });
}

/** Ca này dùng để làm việc này được không: chưa hết, đúng ngày + ca của việc. */
const fits = (t, s, now) => endOf(s) > now && s.status !== 'CLOSED' && same(t.shiftTemplateId, s.templateId) && s.shiftDate === t.fromDate;
const upcoming = (filter, now, days = TAKE_AHEAD_DAYS) =>
  Shift.find({ ...filter, scheduledBy: { $ne: null }, startAt: { $gt: new Date(now - DAY), $lt: new Date(now.getTime() + days * DAY) } }).sort({ startAt: 1 }).lean();

// ---------------- Nhân viên ----------------

/** GET /tasks/me: việc của tôi (gồm việc của khu tôi đứng trong 7 ngày tới), nhiệm vụ thêm của hôm nay + ngày mai, thưởng tháng này. */
export async function getMyTasks(actor, now = new Date()) {
  assertEmployee(actor);
  await refreshTasks(now);
  const today = vnDay(now);
  const month = today.slice(0, 7);
  const [open, shifts, tpls, defaults, done, bonus, stats, settings] = await Promise.all([
    Task.find({ status: 'OPEN', $or: [{ 'takers.userId': actor.id }, { mandatory: false, fromDate: { $lte: addDays(today, FREE_AHEAD_DAYS) } }] }).sort({ fromDate: 1, createdAt: 1 }).limit(200).lean(),
    upcoming({ staffIds: actor.id }, now),
    activeShifts(),
    TaskTemplate.find({ archivedAt: null, mandatory: true, repeat: 'DAILY' }).sort({ createdAt: 1 }).lean(),
    Task.find({ status: 'DONE', 'takers.userId': actor.id }).sort({ closedAt: -1 }).limit(10).lean(),
    bonusOf([actor.id], month),
    statsOf(month, actor.id),
    loadSettings(),
  ]);
  const later = shifts.filter((s) => s.shiftDate > today && s.templateId).flatMap((s) => tpls.filter((x) => same(x._id, s.templateId)).map((tpl) => ({ date: s.shiftDate, tpl, shift: s })));
  const ahead = previewOf(defaults, later, await usableIn(later.map((x) => x.shift))).filter((t) => t.takers.some((x) => same(x.userId, actor.id)));
  const rows = [...open, ...ahead];
  const list = (await toDTOs(rows, actor.id)).map((dto, i) => ({ ...dto, myShifts: shifts.filter((s) => fits(rows[i], s, now) && inArea(rows[i], s, actor.id)).map(briefShift) }));
  const isMine = (t) => t.takers.some((x) => x.mine);
  return {
    mine: list.filter(isMine),
    available: list.filter((t) => !t.mandatory && !isMine(t) && t.left > 0 && t.myShifts.length),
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

/** Thêm 1 người vào việc bằng 1 lệnh có điều kiện: còn chỗ, chưa có tên (2 người bấm cùng lúc không vượt số người). */
async function addTaker(t, userId, shiftId, assignedBy, now) {
  const s = await Shift.findOne({ _id: shiftId, staffIds: userId, scheduledBy: { $ne: null } }).lean();
  if (!s) throw invalid(assignedBy ? 'Người này không làm ca đã chọn' : 'Bạn không làm ca này', 'NOT_IN_SHIFT');
  if (!fits(t, s, now)) throw invalid(`Nhiệm vụ này làm trong ${t.shiftTemplateName} ngày ${ddmm(t.fromDate)}`, 'SHIFT_NOT_FIT');
  if (!inArea(t, s, userId)) throw invalid(`Nhiệm vụ này chỉ dành cho người đứng ${areasOf(t)}`, 'NOT_IN_AREA');
  const uid = new mongoose.Types.ObjectId(String(userId));
  const res = await Task.updateOne(
    { _id: t._id, status: 'OPEN', 'takers.userId': { $ne: uid }, 'takers.status': { $nin: ['REPORTED', 'APPROVED'] }, [`takers.${t.needed - 1}`]: { $exists: false } },
    { $set: { shiftId: s._id, shiftDate: s.shiftDate, shiftName: s.name }, $push: { takers: { userId: uid, status: 'TAKEN', at: now, assignedBy: assignedBy ?? null } }, $inc: { rev: 1 } },
  );
  if (!res.modifiedCount) {
    const cur = await Task.findById(t._id).lean();
    if (cur?.takers.some((x) => same(x.userId, userId))) throw invalid(assignedBy ? 'Người này đã có trong nhiệm vụ' : 'Bạn đã nhận nhiệm vụ này rồi', 'ALREADY_TAKEN');
    if (cur && isReported(cur)) throw invalid('Đã có người báo xong nhiệm vụ này', 'ALREADY_DONE');
    if (cur && isFull(cur)) throw invalid('Nhiệm vụ vừa đủ người', 'TASK_FULL');
    throw invalid('Nhiệm vụ này vừa đóng, hãy tải lại', 'TASK_CLOSED');
  }
  return s;
}

const unlockIfEmpty = (id) => Task.updateOne({ _id: id, 'takers.0': { $exists: false } }, { $set: { shiftId: null, shiftDate: null, shiftName: null }, $inc: { rev: 1 } });

/** Bỏ 1 người; không còn ai thì việc về trạng thái chưa có người. */
async function removeTaker(t, userId, filter) {
  const res = await Task.updateOne({ _id: t._id, status: 'OPEN', takers: { $elemMatch: { userId, ...filter } } }, { $pull: { takers: { userId } }, $inc: { rev: 1 } });
  if (res.modifiedCount) await unlockIfEmpty(t._id);
  return res.modifiedCount > 0;
}

/** POST /tasks/:id/take: nhân viên nhận nhiệm vụ thêm bằng ca của mình; bấm nhận thì việc mới gắn vào mình. */
export async function takeTask(id, { shiftId }, actor, now = new Date()) {
  assertEmployee(actor);
  const t = await loadOpen(id, now);
  if (t.mandatory) throw invalid('Việc bắt buộc do khu vực hoặc quản lý giao, không tự nhận', 'NOT_FREE');
  if (t.fromDate > addDays(vnDay(now), FREE_AHEAD_DAYS)) throw invalid(`Nhiệm vụ ngày ${ddmm(t.fromDate)} chưa mở, chỉ nhận trước 1 ngày`, 'NOT_OPEN_YET');
  const s = await addTaker(t, actor.id, shiftId, null, now);
  // Giới hạn việc mỗi ngày: đếm SAU khi ghi, vượt thì trả lại ngay (bấm nhận 2 việc cùng lúc cũng không vượt được)
  const { maxPerDay } = await loadSettings();
  const mine = await Task.countDocuments({ shiftDate: s.shiftDate, mandatory: false, takers: { $elemMatch: { userId: actor.id, assignedBy: null } } });
  if (mine > maxPerDay) {
    await removeTaker(t, new mongoose.Types.ObjectId(String(actor.id)), { status: 'TAKEN' });
    throw invalid(`Mỗi ngày nhận tối đa ${maxPerDay} nhiệm vụ thêm, ngày ${ddmm(s.shiftDate)} bạn đã nhận đủ`, 'TASK_LIMIT');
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
  if (!(await removeTaker(t, me.userId, { status: 'TAKEN' }))) throw invalid('Bạn đã báo xong nhiệm vụ này', 'ALREADY_REPORTED');
  changed();
  return getMyTasks(actor, now);
}

/** Không còn ai phải làm hoặc chờ quản lý → xong. */
const completeIfDone = (id, now) =>
  Task.updateOne({ _id: id, status: 'OPEN', 'takers.0': { $exists: true }, 'takers.status': { $nin: ['TAKEN', 'REPORTED', 'EXCUSE'] } }, { $set: { status: 'DONE', closedAt: now }, $inc: { rev: 1 } });

/** POST /tasks/:id/report: báo đã làm xong → chờ quản lý đánh giá. Việc chung: 1 người báo là xong cho cả nhóm đã vào ca. */
export async function reportTask(id, actor, now = new Date()) {
  assertEmployee(actor);
  const t = await loadOpen(id, now);
  const me = t.takers.find((x) => same(x.userId, actor.id));
  if (!me) throw invalid('Bạn không có trong nhiệm vụ này', 'NOT_TAKEN');
  if (me.status !== 'TAKEN') throw invalid('Việc này đã được báo xong', 'ALREADY_REPORTED');
  const taking = t.takers.filter((x) => x.status === 'TAKEN');
  const clocked = (await Attendance.find({ userId: { $in: taking.map((x) => x.userId) }, shiftId: t.shiftId }, { userId: 1 }).lean()).map((a) => String(a.userId));
  if (!clocked.includes(String(actor.id))) throw invalid(`Bạn phải vào ca ${t.shiftName} rồi mới báo xong được`, 'NOT_CHECKED_IN');
  // Đồng nghiệp từng xin bỏ qua mà quản lý không đồng ý thì phải tự báo
  const group = taking.filter((x) => same(x.userId, me.userId) || (clocked.includes(String(x.userId)) && !x.excuseReason));
  const res = await Task.updateOne(
    { _id: t._id, status: 'OPEN', takers: { $elemMatch: { userId: me.userId, status: 'TAKEN' } } },
    { $set: { 'takers.$[x].status': 'REPORTED', 'takers.$[x].reportedAt': now, 'takers.$[x].note': null }, $inc: { rev: 1 } },
    { arrayFilters: [{ 'x.userId': { $in: group.map((x) => x.userId) }, 'x.status': 'TAKEN' }] },
  );
  if (!res.modifiedCount) {
    const cur = await Task.findById(t._id).lean();
    if (cur?.takers.some((x) => same(x.userId, me.userId) && x.status === 'REPORTED')) return getMyTasks(actor, now); // đồng nghiệp vừa bấm trước
    throw invalid('Nhiệm vụ vừa thay đổi, hãy tải lại', 'TASK_CLOSED');
  }
  const [who, [dto]] = await Promise.all([nameOfUser(actor.id), toDTOs([t], actor.id)]);
  const namesOf = (list) => list.map((x) => dto.takers.find((k) => k.id === String(x.userId))?.fullName ?? 'Nhân viên').join(', ');
  const others = group.filter((x) => x !== me);
  const team = others.length ? ` Cùng làm: ${namesOf(others)}.` : '';
  const alone = dto.short ? ` Việc này chỉ có ${t.takers.length} người làm${dto.missing.length ? `, thiếu ${dto.missing.join(', ')}` : ''}.` : '';
  for (const m of await reviewersOf(actor.id)) await tell(m._id, t, 'Nhiệm vụ chờ đánh giá', `${who} báo đã làm xong "${t.name}" (${t.shiftName} ${ddmm(t.shiftDate)}).${team}${alone} Hãy xem và đánh giá mức hoàn thành.`, 'APPROVAL');
  for (const x of others) await tell(x.userId, t, 'Việc chung đã được báo xong', `${who} đã báo xong "${t.name}" cho cả nhóm, bạn không cần báo lại.`);
  changed();
  return getMyTasks(actor, now);
}

/** POST /tasks/:id/excuse: khách đông không làm kịp → xin quản lý bỏ qua. Chỉ xin 1 lần cho mỗi việc. */
export async function excuseTask(id, { reason }, actor, now = new Date()) {
  assertEmployee(actor);
  const t = await loadOpen(id, now);
  const me = t.takers.find((x) => same(x.userId, actor.id));
  if (!me) throw invalid('Bạn không có trong nhiệm vụ này', 'NOT_TAKEN');
  if (!t.mandatory && !me.assignedBy) throw invalid('Việc tự nguyện thì bấm "Trả lại"', 'NOT_MANDATORY');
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

const toTemplateDTO = (t) => ({ id: String(t._id), name: t.name, description: t.description ?? null, mandatory: t.mandatory, repeat: t.repeat, reward: t.reward, needed: neededOf(t), positions: (t.positions ?? []).map((p) => ({ id: String(p.positionId), name: p.name })), shiftTemplateIds: isDefault(t) ? (t.shiftTemplateIds ?? []).map(String) : [] });

/**
 * Nhiệm vụ đặt trên lịch tuần đang ở đâu: TODO chưa đặt (date = lần gần nhất không ai làm / không ai nhận), DOING đang có trên lịch, DONE lần gần nhất đã xong.
 * Map templateId → { state, date của lần gần nhất }.
 */
async function progressOf(templates) {
  const ids = templates.filter((t) => !isDefault(t)).map((t) => t._id);
  const rows = ids.length
    ? await Task.aggregate([
        { $match: { templateId: { $in: ids }, status: { $ne: 'CANCELLED' } } },
        { $sort: { fromDate: 1, createdAt: 1 } },
        { $group: { _id: '$templateId', open: { $sum: { $cond: [{ $eq: ['$status', 'OPEN'] }, 1, 0] } }, last: { $last: '$status' }, date: { $last: '$fromDate' } } },
      ])
    : [];
  const of = new Map(rows.map((r) => [String(r._id), { state: r.open ? 'DOING' : r.last === 'DONE' ? 'DONE' : 'TODO', date: r.date }]));
  return new Map(ids.map((id) => [String(id), of.get(String(id)) ?? { state: 'TODO', date: null }]));
}

/** GET /tasks/board: việc đang mở, việc đã đóng 14 ngày qua, danh sách nhiệm vụ. */
export async function getTaskBoard(actor, now = new Date()) {
  await refreshTasks(now);
  const [open, closed, templates, settings, staff, positions, shiftTemplates] = await Promise.all([
    Task.find({ status: 'OPEN' }).sort({ fromDate: 1, createdAt: 1 }).limit(200).lean(),
    Task.find({ status: { $in: ['DONE', 'MISSED'] }, closedAt: { $gt: new Date(now - 14 * DAY) } }).sort({ closedAt: -1 }).limit(60).lean(),
    TaskTemplate.find({ archivedAt: null }).sort({ mandatory: -1, createdAt: 1 }).lean(),
    loadSettings(),
    workers(),
    WorkPosition.find({ archivedAt: null }, { name: 1 }).sort({ sortOrder: 1 }).lean(),
    ShiftTemplate.find({ archivedAt: null }, { name: 1 }).sort({ startTime: 1 }).lean(),
  ]);
  const progress = await progressOf(templates);
  return {
    open: await toDTOs(open, actor.id),
    closed: await toDTOs(closed, actor.id),
    templates: templates.map((t) => ({ ...toTemplateDTO(t), progress: progress.get(String(t._id)) ?? null })),
    // Cần quản lý xử lý: nhiệm vụ chưa giao / chưa làm xong, nhiệm vụ thêm hết ca không ai nhận, việc đã giao mà người đó không còn làm ca
    unassigned: open.filter((t) => t.mandatory && t.plannedAt && !t.takers.length).length + templates.filter((t) => ((p) => p?.state === 'TODO' && (t.mandatory || p.date >= addDays(vnDay(now), -7)))(progress.get(String(t._id)))).length,
    settings,
    staff: staff.map((u) => ({ id: String(u._id), fullName: u.fullName ?? null })),
    positions: positions.map((p) => ({ id: String(p._id), name: p.name })),
    shiftTemplates: shiftTemplates.map((s) => ({ id: String(s._id), name: s.name })),
  };
}

/** PUT /tasks/settings: số nhiệm vụ thêm tối đa mỗi người mỗi ngày + người không được tự gắn việc mặc định. */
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

/** Khu vực (kèm tên) + các ca của nhiệm vụ mặc định. */
async function placeOf(body) {
  const shiftIds = isDefault(body) ? [...new Set(body.shiftTemplateIds ?? [])] : [];
  const areaIds = [...new Set(body.positionIds ?? [])];
  const [areas, many] = await Promise.all([
    areaIds.length ? WorkPosition.find({ _id: { $in: areaIds }, archivedAt: null }, { name: 1 }).sort({ sortOrder: 1 }).lean() : [],
    shiftIds.length ? ShiftTemplate.countDocuments({ _id: { $in: shiftIds }, archivedAt: null }) : 0,
  ]);
  if (areas.length !== areaIds.length) throw new AppError('VALIDATION_ERROR', 'Có khu vực không còn trong Thiết lập ca, hãy chọn lại', [{ field: 'body.positionIds', reason: 'POSITION_GONE' }]);
  if (many !== shiftIds.length) throw new AppError('VALIDATION_ERROR', 'Có ca không còn trong Thiết lập ca, hãy chọn lại', [{ field: 'body.shiftTemplateIds', reason: 'SHIFT_GONE' }]);
  const positions = areas.map((p) => ({ positionId: p._id, name: p.name }));
  return { name: body.name, description: body.description ?? null, mandatory: body.mandatory, repeat: body.repeat, reward: body.reward, needed: neededOf({ ...body, positions }), positions, shiftTemplateIds: shiftIds };
}

/** POST /tasks/templates */
export async function createTemplate(body, ctx, now = new Date()) {
  if ((await TaskTemplate.countDocuments({ archivedAt: null })) >= MAX_TEMPLATES) throw invalid(`Tối đa ${MAX_TEMPLATES} nhiệm vụ, hãy bỏ bớt nhiệm vụ không dùng nữa`, 'TEMPLATE_LIMIT');
  const t = await TaskTemplate.create({ ...(await placeOf(body)), createdBy: ctx.actor.id });
  await audit(ctx, 'TASK_CREATE', 'TaskTemplate', t._id, null, toTemplateDTO(t));
  changed();
  return getTaskBoard(ctx.actor, now);
}

async function findTemplate(id) {
  const t = await TaskTemplate.findOne({ _id: id, archivedAt: null }).lean();
  if (!t) throw new AppError('NOT_FOUND', 'Không tìm thấy nhiệm vụ');
  return t;
}
/** Việc đang mở mà chưa ai tự nhận, chưa ai được giao tay, chưa ai báo xong (người tự gắn theo khu thì vẫn sửa / bỏ được). */
const untouched = (templateId) => ({ templateId, status: 'OPEN', 'misses.0': { $exists: false }, takers: { $not: { $elemMatch: { $or: [{ status: { $ne: 'TAKEN' } }, { auto: { $ne: true } }] } } } });

/** PUT /tasks/templates/:id: sửa. Việc đang mở chưa ai nhận / chỉ tự gắn theo khu thì theo nội dung mới; việc đã nhận, đã giao tay giữ nguyên (cả tiền thưởng). */
export async function updateTemplate(id, body, ctx, now = new Date()) {
  const before = await findTemplate(id);
  const after = { ...before, ...(await placeOf(body)) };
  await TaskTemplate.updateOne({ _id: before._id }, { $set: { ...contentOf(after), mandatory: after.mandatory, repeat: after.repeat, shiftTemplateIds: after.shiftTemplateIds } });
  if (isDefault(before) !== isDefault(after)) {
    await Task.deleteMany(untouched(before._id)); // đổi loại: bỏ việc cũ, loại mới tự sinh hoặc chờ quản lý đặt
  } else {
    // Bỏ bớt ca: việc của ca đó hôm nay cũng bỏ
    if (isDefault(after) && after.shiftTemplateIds.length) await Task.deleteMany({ ...untouched(before._id), shiftTemplateId: { $nin: after.shiftTemplateIds } });
    await Task.updateMany(untouched(before._id), { $set: { ...contentOf(after), mandatory: after.mandatory }, $inc: { rev: 1 } });
  }
  await audit(ctx, 'TASK_UPDATE', 'TaskTemplate', before._id, toTemplateDTO(before), toTemplateDTO(after));
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** DELETE /tasks/templates/:id: bỏ nhiệm vụ (lưu trữ). Việc đã nhận, đã giao tay, đã báo xong vẫn làm tiếp và tính thưởng. */
export async function archiveTemplate(id, ctx, now = new Date()) {
  const t = await findTemplate(id);
  await TaskTemplate.updateOne({ _id: t._id }, { $set: { archivedAt: now } });
  await Task.updateMany(untouched(t._id), { $set: { status: 'CANCELLED', closedAt: now, takers: [], shiftId: null, shiftDate: null, shiftName: null }, $inc: { rev: 1 } });
  await audit(ctx, 'TASK_ARCHIVE', 'TaskTemplate', t._id, toTemplateDTO(t), null);
  changed();
  return getTaskBoard(ctx.actor, now);
}

// ---------------- Lịch tuần: 3 ca × 7 ngày ----------------

/** Ai làm ca nào (chỉ ca theo mẫu, không gồm quản lý và tài khoản quầy); ca trống thì không có dòng. */
async function rosterOf(shifts) {
  const users = shifts.length ? await workers({ _id: { $in: shifts.flatMap((s) => s.staffIds) } }) : [];
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName ?? null]));
  return shifts
    .map((s) => ({
      date: s.shiftDate,
      shiftTemplateId: String(s.templateId),
      staff: s.staffIds.map(String).filter((id) => nameOf.has(id)).map((id) => ({ id, fullName: nameOf.get(id), positionIds: (s.assignments ?? []).filter((a) => same(a.userId, id) && a.positionId).map((a) => String(a.positionId)) })),
    }))
    .filter((s) => s.staff.length);
}

/** GET /tasks/week?week=: việc của 1 tuần, mỗi việc kèm ô (ngày + ca mẫu), và người làm từng ca (roster) để giao việc. */
export async function getTaskWeek({ week } = {}, actor, now = new Date()) {
  await refreshTasks(now);
  const today = vnDay(now);
  const from = mondayOf(week ?? today);
  const to = addDays(from, 6);
  const inWeek = { $gte: from, $lte: to };
  const [shown, shiftTemplates, defaults, shifts] = await Promise.all([
    Task.find({ status: { $ne: 'CANCELLED' }, fromDate: inWeek }).sort({ mandatory: -1, createdAt: 1 }).limit(1000).lean(),
    activeShifts(),
    TaskTemplate.find({ archivedAt: null, mandatory: true, repeat: 'DAILY' }).sort({ createdAt: 1 }).lean(),
    Shift.find({ shiftDate: inWeek, templateId: { $ne: null }, scheduledBy: { $ne: null }, 'staffIds.0': { $exists: true } }, { shiftDate: 1, templateId: 1, name: 1, staffIds: 1, assignments: 1 }).lean(),
  ]);
  const [roster, usable] = await Promise.all([rosterOf(shifts), usableIn(shifts)]);
  const shiftAt = new Map(shifts.map((s) => [cellKey(s.shiftDate, s.templateId), s]));
  // Việc mặc định của những ngày chưa tới: chỉ xem trước. Tuần sau trở đi phải có lịch làm rồi mới hiện
  const ahead = from <= today || roster.length ? Array.from({ length: 7 }, (_, i) => addDays(from, i)).filter((d) => d > today) : [];
  const cells = [...shown, ...previewOf(defaults, ahead.flatMap((date) => shiftTemplates.map((tpl) => ({ date, tpl, shift: shiftAt.get(cellKey(date, tpl._id)) }))), usable)];
  // Không vào ca nên việc chưa làm, không tính chỉ tiêu: chỉ quản lý thấy trên lịch này
  const droppedIds = shown.flatMap((r) => (r.dropped ?? []).map((x) => x.userId));
  const droppedName = new Map((droppedIds.length ? await User.find({ _id: { $in: droppedIds } }, { fullName: 1 }).lean() : []).map((u) => [String(u._id), u.fullName]));
  // Ca mẫu đã bỏ khỏi Thiết lập ca mà còn việc trong tuần: vẫn giữ hàng để không mất lịch sử
  const extra = await ShiftTemplate.find({ _id: { $in: shown.map((r) => r.shiftTemplateId) }, archivedAt: { $ne: null } }).lean();
  const dtos = await toDTOs(cells, actor.id);
  return {
    weekStart: from,
    today,
    lastDate: addDays(today, PLAN_AHEAD_DAYS),
    shifts: [...shiftTemplates, ...extra].map((s) => ({ id: String(s._id), name: s.name, startTime: s.startTime, endTime: s.endTime ?? null })),
    roster,
    tasks: dtos.map((dto, i) => {
      const r = cells[i];
      return {
        ...dto,
        templateId: String(r.templateId),
        place: { date: r.fromDate, shiftTemplateId: String(r.shiftTemplateId) },
        dropped: (r.dropped ?? []).map((x) => ({ id: String(x.userId), fullName: droppedName.get(String(x.userId)) ?? null, shiftName: x.shiftName ?? null, shiftDate: x.shiftDate })),
        nobody: r.mandatory && r.status === 'OPEN' && !r.takers.length && !r.misses?.length, // ca trống, thiếu người đứng khu vực, hoặc người được giao không còn làm ca
      };
    }),
  };
}

/** Kiểm tra ô được thả vào + người được chọn → các trường ngày, ca, người làm của việc. Nhiệm vụ thêm không chọn ai = để nhân viên tự nhận, ca chưa có lịch cũng đặt được. */
async function slotOf(t, { date, shiftTemplateId, userIds }, actorId, now) {
  const today = vnDay(now);
  if (date < today) throw invalid('Ngày này đã qua, hãy giao từ hôm nay trở đi', 'DATE_PAST');
  if (date > addDays(today, PLAN_AHEAD_DAYS)) throw invalid(`Chỉ giao trước tối đa ${PLAN_AHEAD_DAYS / 7} tuần`, 'TOO_FAR');
  const s = await ShiftTemplate.findOne({ _id: shiftTemplateId, archivedAt: null }).lean();
  if (!s) throw invalid('Ca này không còn trong Thiết lập ca, hãy tải lại', 'SHIFT_GONE');
  if (slotEnd(date, s) <= now) throw invalid(`${s.name} hôm nay đã hết giờ`, 'SHIFT_OVER');
  const cell = { periodKey: `plan:${date}:${s._id}`, fromDate: date, toDate: date, shiftTemplateId: s._id, shiftTemplateName: s.name, plannedAt: now, noAuto: [] };
  const shift = await Shift.findOne({ templateId: s._id, shiftDate: date, scheduledBy: { $ne: null } }).lean();
  if (!userIds.length) {
    if (t.mandatory) throw invalid('Chọn nhân viên làm nhiệm vụ này', 'NO_PEOPLE');
    if (shift && endOf(shift) <= now) throw invalid(`${s.name} ngày ${ddmm(date)} đã hết`, 'SHIFT_OVER');
    return { ...cell, shiftId: null, shiftDate: null, shiftName: null, takers: [] };
  }
  if (!shift?.staffIds?.length) throw invalid(`${s.name} ngày ${ddmm(date)} chưa có ai trong lịch làm, hãy xếp lịch trước`, 'NO_ROSTER');
  if (shift.status === 'CLOSED' || endOf(shift) <= now) throw invalid(`${s.name} ngày ${ddmm(date)} đã hết`, 'SHIFT_OVER');
  const ids = [...new Set(userIds.map(String))];
  if (ids.length > t.needed) throw invalid(`Nhiệm vụ này chỉ cần ${t.needed} người`, 'TOO_MANY');
  const people = await workers({ _id: { $in: ids } });
  if (people.length !== ids.length || ids.some((id) => !shift.staffIds.some((u) => same(u, id)))) throw invalid('Có người không làm ca này, hãy tải lại rồi chọn lại', 'NOT_IN_SHIFT');
  if (ids.some((id) => !inArea(t, shift, id))) throw invalid(`Nhiệm vụ này chỉ dành cho người đứng ${areasOf(t)}`, 'NOT_IN_AREA');
  return {
    ...cell, shiftId: shift._id, shiftDate: shift.shiftDate, shiftName: shift.name,
    takers: ids.map((id) => ({ userId: new mongoose.Types.ObjectId(id), status: 'TAKEN', at: now, assignedBy: actorId })),
  };
}
const tellAssigned = async (task, userIds) => {
  for (const id of userIds) await tell(id, task, 'Bạn được giao nhiệm vụ', `"${task.name}" trong ${task.shiftName} ngày ${ddmm(task.shiftDate)}${task.reward ? `, thưởng ${vnd(task.reward)}` : ''}. Làm xong nhớ bấm "Báo xong".`);
};
const EMPTY = { 'takers.0': { $exists: false }, 'misses.0': { $exists: false } };
/** Ghi việc vào ô; ô đó đang có đúng nhiệm vụ này thì báo lại. Việc đã bỏ khỏi ô (chưa ai làm) thì dọn trước để đặt lại được. */
async function putInSlot(templateId, slot, name, write) {
  await Task.deleteOne({ templateId, periodKey: slot.periodKey, status: 'CANCELLED', ...EMPTY });
  try {
    return await write();
  } catch (err) {
    if (err?.code === 11000) throw invalid(`"${name}" đã có trong ô này rồi`, 'ALREADY_PLANNED');
    throw err;
  }
}

/** POST /tasks/plan: đặt 1 nhiệm vụ vào 1 ca của 1 ngày: giao cho nhân viên, hoặc (nhiệm vụ thêm) để nhân viên tự nhận. */
export async function planTask({ templateId, ...place }, ctx, now = new Date()) {
  const t = await findTemplate(templateId);
  if (isDefault(t)) throw invalid('Nhiệm vụ mặc định đã có sẵn trong ca mỗi ngày, không cần giao', 'DAILY_AUTO');
  const slot = await slotOf(t, place, ctx.actor.id, now);
  await refreshTasks(now);
  const task = await putInSlot(t._id, slot, t.name, () => Task.create({ templateId: t._id, repeat: t.repeat, mandatory: t.mandatory, ...contentOf(t), ...slot }));
  await audit(ctx, 'TASK_PLAN', 'Task', task._id, null, { templateId, date: place.date, shiftTemplateId: slot.shiftTemplateId, userIds: place.userIds });
  await tellAssigned(task, place.userIds);
  changed();
  return getTaskWeek({ week: place.date }, ctx.actor, now);
}

/** PUT /tasks/:id/plan: dời việc đã đặt sang ô khác / đổi người khi chưa ai báo xong. */
export async function movePlanned(id, place, ctx, now = new Date()) {
  const t = await loadOpen(id, now);
  if (!t.plannedAt) throw invalid('Việc mặc định gắn sẵn với ca nên không dời được', 'NOT_PLANNED');
  if (t.takers.some((x) => x.status !== 'TAKEN') || t.misses?.length) throw invalid('Đã có người báo xong hoặc xin bỏ qua việc này nên không dời được', 'HAS_PEOPLE');
  const slot = await slotOf(t, place, ctx.actor.id, now);
  const write = () => Task.updateOne({ _id: t._id, status: 'OPEN', rev: t.rev }, { $set: slot, $inc: { rev: 1 } });
  const res = slot.periodKey === t.periodKey ? await write() : await putInSlot(t.templateId, slot, t.name, write);
  if (!res.modifiedCount) throw invalid('Việc này vừa thay đổi, hãy tải lại', 'TASK_CLOSED');
  const before = t.takers.map((x) => String(x.userId));
  await audit(ctx, 'TASK_PLAN_MOVE', 'Task', t._id, { date: t.fromDate, shiftTemplateId: t.shiftTemplateId, userIds: before }, { date: place.date, shiftTemplateId: slot.shiftTemplateId, userIds: place.userIds });
  for (const u of before) if (!place.userIds.includes(u)) await tell(u, t, 'Bạn không còn nhiệm vụ này', `Quản lý đã đổi "${t.name}" (${t.shiftName} ${ddmm(t.shiftDate)}) sang ca khác hoặc người khác.`);
  await tellAssigned({ ...t, ...slot }, slot.periodKey === t.periodKey ? place.userIds.filter((u) => !before.includes(u)) : place.userIds);
  changed();
  return getTaskWeek({ week: place.date }, ctx.actor, now);
}

/** DELETE /tasks/:id/plan: bỏ việc khỏi lịch. Có người báo xong / đã đánh giá thì không bỏ được; người đang làm được báo lại. */
export async function removeFromWeek(id, ctx, now = new Date()) {
  const t = await loadOpen(id, now);
  if (t.takers.some((x) => x.status !== 'TAKEN')) throw invalid('Đã có người báo xong hoặc xin bỏ qua việc này, hãy xem ở tab Chờ đánh giá', 'ALREADY_REPORTED');
  const current = { _id: t._id, status: 'OPEN', rev: t.rev };
  // Ngày chưa tới: xoá hẳn để việc tự lặp vẫn sinh như thường. Từ hôm nay: giữ dòng đã huỷ để hôm nay không tự sinh lại.
  const gone = t.plannedAt && t.fromDate > vnDay(now) && !t.misses?.length
    ? (await Task.deleteOne(current)).deletedCount
    : (await Task.updateOne(current, { $set: { status: 'CANCELLED', closedAt: now, takers: [], shiftId: null, shiftDate: null, shiftName: null }, $inc: { rev: 1 } })).modifiedCount;
  if (!gone) throw invalid('Việc này vừa thay đổi, hãy tải lại', 'TASK_CLOSED');
  await audit(ctx, 'TASK_UNPLAN', 'Task', t._id, { templateId: t.templateId, date: t.fromDate, userIds: t.takers.map((x) => x.userId) }, null);
  for (const x of t.takers) if (!same(x.userId, ctx.actor.id)) await tell(x.userId, t, 'Bạn không còn nhiệm vụ này', `Quản lý đã bỏ "${t.name}" (${t.shiftName} ${ddmm(t.shiftDate)}) khỏi lịch.`);
  changed();
  return getTaskWeek({ week: t.fromDate }, ctx.actor, now);
}

/** Việc mặc định trong tuần (positionIds rỗng = mọi người trong ca), để màn Đăng ký lịch báo trước "đứng khu này thì làm việc gì". */
export async function listAreaTasks(weekStart) {
  const [templates, shifts] = await Promise.all([TaskTemplate.find({ archivedAt: null, mandatory: true, repeat: 'DAILY' }).sort({ createdAt: 1 }).lean(), activeShifts()]);
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).flatMap((date) =>
    templates.flatMap((t) => shiftsOf(t, shifts).map((s) => ({ id: `${t._id}:${date}:${s._id}`, name: t.name, reward: t.reward, date, shiftTemplateId: String(s._id), positionIds: (t.positions ?? []).map((p) => String(p.positionId)) }))));
}

/** GET /tasks/:id/candidates: các ca dùng được + nhân viên từng ca (để giao việc). */
export async function listCandidates(id, now = new Date()) {
  const t = await loadOpen(id, now);
  const shifts = (await upcoming({ templateId: t.shiftTemplateId }, now, PLAN_AHEAD_DAYS + 2)).filter((s) => fits(t, s, now));
  const users = await workers({ _id: { $in: shifts.flatMap((s) => s.staffIds ?? []) } });
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName ?? null]));
  return shifts
    .map((s) => ({ ...briefShift(s), staff: (s.staffIds ?? []).map(String).filter((u) => nameOf.has(u) && inArea(t, s, u) && !t.takers.some((x) => same(x.userId, u))).map((u) => ({ id: u, fullName: nameOf.get(u) })) }))
    .filter((s) => s.staff.length);
}

/** POST /tasks/:id/assign: giao việc cho 1 người trong ca. */
export async function assignTask(id, { userId, shiftId }, ctx, now = new Date()) {
  const t = await loadOpen(id, now);
  const [u] = await workers({ _id: userId });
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
  await Task.updateOne({ _id: t._id }, { $addToSet: { noAuto: x.userId } }); // không tự gắn lại cho người này
  await audit(ctx, 'TASK_UNASSIGN', 'Task', t._id, { userId, status: x.status }, null);
  if (!same(userId, ctx.actor.id)) await tell(userId, t, 'Bạn không còn nhiệm vụ này', `Quản lý đã bỏ bạn khỏi "${t.name}".`);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** Đổi trạng thái 1 người làm đang ở `from`; không ai tự duyệt việc của mình. */
async function review(id, userId, from, set, ctx, now) {
  if (same(userId, ctx.actor.id)) throw new AppError('FORBIDDEN', 'Không tự duyệt nhiệm vụ của mình, cần chủ quán hoặc quản lý khác duyệt');
  const t = await loadOpen(id, now);
  const uid = new mongoose.Types.ObjectId(userId);
  const fields = Object.fromEntries(Object.entries({ ...set, reviewedBy: ctx.actor.id, reviewedAt: now }).map(([k, v]) => [`takers.$.${k}`, v]));
  const res = await Task.updateOne({ _id: t._id, status: 'OPEN', takers: { $elemMatch: { userId: uid, status: from } } }, { $set: fields, $inc: { rev: 1 } });
  if (!res.modifiedCount) throw invalid('Việc này vừa được xử lý rồi', 'ALREADY_REVIEWED');
  return t;
}

/** Quản lý xử lý 1 lần cho mọi người đã báo xong của 1 việc. change(taker) → các trường đổi; others: xử lý những người còn lại. */
async function reviewGroup(id, ctx, now, change, { check, others = (list) => list, close = false } = {}) {
  const t = await loadOpen(id, now);
  const group = t.takers.filter((x) => x.status === 'REPORTED');
  if (!group.length) throw invalid('Việc này vừa được xử lý rồi', 'ALREADY_REVIEWED');
  if (group.some((x) => same(x.userId, ctx.actor.id))) throw new AppError('FORBIDDEN', 'Không tự duyệt nhiệm vụ của mình, cần chủ quán hoặc quản lý khác duyệt');
  await check?.(t);
  const reviewer = new mongoose.Types.ObjectId(String(ctx.actor.id));
  const rest = t.takers.filter((x) => !group.includes(x));
  const kept = others(rest);
  const takers = t.takers.filter((x) => group.includes(x) || kept.includes(x)).map((x) => (group.includes(x) ? { ...x, ...change(t), reviewedBy: reviewer, reviewedAt: now } : x));
  const done = close && takers.every((x) => x.status === 'APPROVED') ? { status: 'DONE', closedAt: now } : {};
  const res = await Task.updateOne({ _id: t._id, status: 'OPEN', rev: t.rev }, { $set: { takers, ...done }, $inc: { rev: 1 } });
  if (!res.modifiedCount) throw invalid('Việc này vừa thay đổi, hãy tải lại', 'TASK_CLOSED');
  return { t, group, freed: rest.filter((x) => !kept.includes(x)) };
}

/** POST /tasks/:id/approve: đánh giá % hoàn thành 1 lần cho cả nhóm → mỗi người nhận thưởng × % vào lương (làm tròn xuống); 0% = huỷ thưởng. */
export async function approveTask(id, { percent, note }, ctx, now = new Date()) {
  const amountOf = (t) => Math.floor((t.reward * percent) / 100);
  const { t, group, freed } = await reviewGroup(id, ctx, now, (task) => ({ status: 'APPROVED', percent, amount: amountOf(task), note: note || null }), {
    others: (list) => list.filter((x) => x.status !== 'TAKEN' || x.excuseReason), // việc đã xong: người chưa vào ca lúc báo không phải làm nữa
    close: true,
  });
  const amount = amountOf(t);
  await audit(ctx, 'TASK_APPROVE', 'Task', t._id, { status: 'REPORTED' }, { status: 'APPROVED', userIds: group.map((x) => x.userId), percent, reward: t.reward, amount });
  const money = !t.reward ? '' : amount ? `, cộng ${vnd(amount)} tiền thưởng vào lương tháng ${t.shiftDate.slice(5, 7)}/${t.shiftDate.slice(0, 4)}` : ', không được nhận thưởng';
  for (const x of group) await tell(x.userId, t, 'Nhiệm vụ đã được đánh giá', `"${t.name}": hoàn thành ${percent}%${money}.${note ? ` Ghi chú: ${note}` : ''}`);
  for (const x of freed) await tell(x.userId, t, 'Bạn không còn nhiệm vụ này', `"${t.name}" (${t.shiftName} ${ddmm(t.shiftDate)}) đã được đồng nghiệp làm xong.`);
  changed();
  return getTaskBoard(ctx.actor, now);
}

/** POST /tasks/:id/reject: chưa đạt → cả nhóm làm lại khi ca chưa hết. */
export async function rejectTask(id, { note }, ctx, now = new Date()) {
  const { t, group } = await reviewGroup(id, ctx, now, () => ({ status: 'TAKEN', reportedAt: null, note }), {
    check: async (task) => {
      const s = task.shiftId ? await Shift.findById(task.shiftId).lean() : null;
      if (!s || endOf(s) <= now) throw invalid('Ca này đã hết nên không làm lại được, hãy đánh giá theo phần trăm', 'SHIFT_OVER');
    },
  });
  await audit(ctx, 'TASK_REJECT', 'Task', t._id, { status: 'REPORTED' }, { status: 'TAKEN', userIds: group.map((x) => x.userId), note });
  for (const x of group) await tell(x.userId, t, 'Nhiệm vụ cần làm lại', `"${t.name}" chưa đạt: ${note}. Làm lại rồi bấm "Báo xong" trước khi hết ca.`);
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
  await completeIfDone(t._id, now); // đồng nghiệp đã được đánh giá trước đó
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
async function statsOf(month, userId = null, shiftTotals = null, items = null) {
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
  // Từng kết quả theo ngày để vẽ bảng lịch (chỉ màn quản lý cần)
  const add = (t, x, date, shiftName, state) =>
    items?.push({ taskId: String(t._id), userId: String(x.userId), date, name: t.name, shiftName: shiftName ?? null, mandatory: t.mandatory, state, percent: state === 'DONE' ? (x.percent ?? 100) : null });
  for (const t of rows) {
    if (t.shiftDate?.startsWith(month)) {
      for (const x of t.takers) {
        if (x.status !== 'APPROVED' || (userId && !same(x.userId, userId))) continue;
        const s = of(x.userId);
        add(t, x, t.shiftDate, t.shiftName, 'DONE');
        if (!t.mandatory) s.extra += 1;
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
      add(t, x, x.shiftDate, x.shiftName, x.state);
    }
  }
  for (const [id, { sum, ...s }] of out) out.set(id, { ...s, rate: s.done + s.missed ? Math.round(sum / (s.done + s.missed)) : null });
  return out;
}

/** GET /tasks/stats?month=: chỉ tiêu từng nhân viên, từng ca, kết quả từng ngày (items; userId null = việc bắt buộc hết hạn mà chưa xong). */
export async function getTaskStats({ month } = {}, now = new Date()) {
  await refreshTasks(now);
  const m = month ?? vnDay(now).slice(0, 7);
  const byShift = new Map();
  const items = [];
  const [stats, bonus, nobody] = await Promise.all([
    statsOf(m, null, byShift, items),
    bonusOf(null, m),
    Task.find({ status: 'MISSED', mandatory: true, toDate: { $gte: `${m}-01`, $lte: `${m}-31` }, 'misses.0': { $exists: false } }, { name: 1, toDate: 1, shiftTemplateName: 1 }).lean(),
  ]);
  const users = await User.find({ _id: { $in: [...stats.keys()] } }, { fullName: 1 }).lean();
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName ?? null]));
  return {
    month: m,
    rows: [...stats].map(([id, s]) => ({ id, fullName: nameOf.get(id) ?? null, ...s, bonus: bonus.get(id)?.amount ?? 0 })).sort((a, b) => b.done + b.extra - (a.done + a.extra) || a.missed - b.missed),
    shifts: [...byShift].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.missed - a.missed || a.name.localeCompare(b.name, 'vi')),
    nobody: nobody.length,
    items: [
      ...items,
      ...nobody.map((t) => ({ taskId: String(t._id), userId: null, date: t.toDate, name: t.name, shiftName: t.shiftTemplateName ?? null, mandatory: true, state: 'MISSED', percent: null })),
    ].sort((a, b) => a.date.localeCompare(b.date) || Number(b.mandatory) - Number(a.mandatory) || a.name.localeCompare(b.name, 'vi')),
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

/** Mỗi 10 phút, từng quán: sinh việc mặc định, gắn theo lịch làm, đóng việc hết ca. Không chạy khi test. */
export function startTaskJob() {
  const tick = () => forEachStore(() => refreshTasks()).catch((err) => console.error('[nhiệm vụ] Lỗi:', err?.message ?? err));
  const timer = setInterval(tick, JOB_MS);
  timer.unref();
  setTimeout(tick, 50 * 1000).unref();
  return timer;
}
