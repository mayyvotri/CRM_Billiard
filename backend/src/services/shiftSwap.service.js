import mongoose from 'mongoose';
import { forEachStore } from '../jobs/perStore.js';
import { AuditLog } from '../models/AuditLog.js';
import { Shift } from '../models/Shift.js';
import { ShiftSwap } from '../models/ShiftSwap.js';
import { User } from '../models/User.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { AppError } from '../utils/AppError.js';
import { currentStoreId, storeFilter } from '../utils/tenant.js';
import { reviewersOf } from './attendance.service.js';
import { isShiftManager } from '../utils/permissions.js';
import { notifySafe } from './notification.service.js';
import { endOf, mondayOf, publishedOf, sameDayShifts, slotLabel } from './roster.service.js';

// Đổi ca giữa 2 nhân viên (26/12/2026): A chọn ca của mình + ca của B → B đồng ý → lịch đổi. Có cần quản lý duyệt không là tuỳ lịch tuần (01/01/2027):
// - Quản lý CHƯA bấm "Chốt lịch tuần": đổi / nhường tự do, B đồng ý là lịch đổi luôn. Riêng lượt làm ai có 2 ca trong 1 ngày vẫn chờ quản lý duyệt.
// - ĐÃ chốt: B đồng ý → quản lý / chủ quán duyệt → lịch mới đổi. Mỗi người gửi tối đa SWAPS_PER_WEEK lượt mỗi tuần (đổi + nhường);
//   lượt bị từ chối / huỷ / quá hạn không tính. Một trong hai ca thuộc tuần đã chốt là tính như đã chốt. Chốt trong lúc đang chờ B → theo luật đã chốt.
// - Nhường ca (29/12/2026): không có ca của B (targetShift = null) → B xác nhận làm thay → quản lý duyệt → B thay A trong ca. Cùng hạn, cùng luật.
// - Gửi: chậm nhất là ngày hôm trước (trước 0h giờ VN của ngày có ca sớm hơn) và còn trước hạn duyệt.
// - Duyệt: trước giờ bắt đầu của ca sớm hơn ít nhất 9 tiếng. Quá hạn → EXPIRED, lịch giữ nguyên, báo cả hai đi làm bình thường.
// - Không đổi nếu ai đó bị trùng giờ với ca khác. Người có tên trong lượt đổi không tự duyệt.
// - Chỉ nhân viên với nhân viên: quản lý không có lịch nên không gửi, không được mời, không nhận ca (30/12/2026). Đang chờ mà có người lên quản lý → tự huỷ.
// - Duyệt trong transaction, kiểm tra lại lịch lúc duyệt (có thể đã bị quản lý đổi người).

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const VN = 7 * HOUR;
export const SWAP_APPROVE_HOURS = 9;
export const SWAPS_PER_WEEK = 2; // lịch đã chốt: số lượt đổi / nhường mỗi nhân viên được gửi trong 1 tuần
const LOOK_AHEAD_DAYS = 21;
const JOB_MS = 5 * 60 * 1000;

const iso = (d) => (d ? new Date(d).toISOString() : null);
const startOf = (s) => new Date(s.plannedStartAt ?? s.startAt);
const has = (s, userId) => (s.staffIds ?? []).some((x) => String(x) === String(userId));
const overlaps = (a, b) => startOf(a) < endOf(b) && startOf(b) < endOf(a);

function positionOf(s, userId) {
  const a = (s.assignments ?? []).find((x) => String(x.userId) === String(userId));
  return (a && (s.slots ?? []).find((x) => String(x.positionId) === String(a.positionId))?.positionName) ?? null;
}
const snapshot = (s, userId) => ({ shiftId: s._id, name: s.name, startAt: startOf(s), endAt: s.plannedEndAt ?? null, positionName: positionOf(s, userId) });
const toShift = (x) => ({ id: String(x.shiftId), name: x.name, startAt: iso(x.startAt), endAt: iso(x.endAt), positionName: x.positionName ?? null });

/** Hạn gửi + hạn duyệt, tính theo ca sớm hơn. */
export function swapDeadlines(startA, startB) {
  const first = Math.min(new Date(startA).getTime(), new Date(startB).getTime());
  const deadlineAt = new Date(first - SWAP_APPROVE_HOURS * HOUR);
  const dayStart = Math.floor((first + VN) / DAY) * DAY - VN;
  return { deadlineAt, submitBy: new Date(Math.min(dayStart, deadlineAt.getTime())) };
}

function assertEmployee(actor) {
  if (actor.role !== 'STAFF' || (actor.staffType ?? 'EMPLOYEE') !== 'EMPLOYEE') throw new AppError('FORBIDDEN', 'Chỉ tài khoản nhân viên mới đổi ca');
  if (isShiftManager(actor)) throw new AppError('FORBIDDEN', 'Quản lý không có lịch làm việc nên không đổi ca');
}

const STAFF_FIELDS = { fullName: 1, role: 1, staffType: 1, permissions: 1, revokedPermissions: 1 };
// ids = null: mọi nhân viên đang làm của quán (không gồm quản lý: quản lý không có lịch)
const activeEmployees = async (ids, session = null) =>
  (await User.find({ ...(ids ? { _id: { $in: ids } } : {}), ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }, STAFF_FIELDS).session(session).lean()).filter((u) => !isShiftManager(u));

const swappable = { status: 'SCHEDULED', scheduledBy: { $ne: null } };

const isGive = (swap) => !swap.targetShift;
const word = (swap) => (isGive(swap) ? 'nhường ca' : 'đổi ca');
const Word = (swap) => (isGive(swap) ? 'Nhường ca' : 'Đổi ca');

const vnDayOf = (t) => new Date(new Date(t).getTime() + VN).toISOString().slice(0, 10);
const weekOf = (t) => mondayOf(vnDayOf(t));
/** Tuần đã chốt mà lượt đổi này đụng tới (ca của người gửi xét trước); null = cả hai ca đều thuộc tuần chưa chốt. */
async function lockedWeekOf(startA, startB) {
  for (const week of new Set([startA, startB].filter(Boolean).map(weekOf))) if (await publishedOf(week)) return week;
  return null;
}
/** Số lượt đã dùng trong tuần đã chốt: đang chờ + đã đổi. */
const usedIn = (requesterId, quotaWeek, exceptId = null) =>
  ShiftSwap.countDocuments({ requesterId, quotaWeek, status: { $in: ['WAITING_TARGET', 'WAITING_MANAGER', 'APPROVED'] }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
const limitError = (mine) =>
  new AppError('INVALID_STATE', `Lịch tuần đã chốt, mỗi người chỉ được đổi hoặc nhường ${SWAPS_PER_WEEK} ca trong tuần. ${mine ? 'Bạn' : 'Người gửi'} đã dùng hết lượt.`, [{ reason: 'SWAP_LIMIT' }]);

/** Đổi xong ai làm 2 ca trong 1 ngày: cần quản lý duyệt dù lịch chưa chốt. */
async function doublesOf(r) {
  const doubled = async (userId, take, give) => (await sameDayShifts(userId, vnDayOf(take.startAt), [take.shiftId, ...(give ? [give.shiftId] : [])])).length > 0;
  const [a, b] = await Promise.all([r.targetShift && doubled(r.requesterId, r.targetShift, r.requesterShift), doubled(r.targetId, r.requesterShift, r.targetShift)]);
  return { requester: a ? vnDayOf(r.targetShift.startAt) : null, target: b ? vnDayOf(r.requesterShift.startAt) : null };
}

/** Lý do không đổi được (null = đổi được). all = mọi ca khác của 2 người; sb = null: nhường ca. */
function conflictOf(sa, a, sb, b, all) {
  if (!sb) {
    if (has(sa, b)) return 'Người được nhường đang làm chính ca này';
    return all.some((s) => has(s, b) && String(s._id) !== String(sa._id) && overlaps(s, sa)) ? 'Người được nhường đã có ca khác trùng giờ' : null;
  }
  if (has(sa, b) || has(sb, a)) return 'Hai người đang làm chung một trong hai ca này';
  const clash = (userId, take, give) => all.find((s) => has(s, userId) && String(s._id) !== String(give._id) && String(s._id) !== String(take._id) && overlaps(s, take));
  if (clash(a, sb, sa)) return 'Người gửi đã có ca khác trùng giờ với ca muốn nhận';
  if (clash(b, sa, sb)) return 'Người được mời đã có ca khác trùng giờ với ca phải nhận';
  return null;
}

const around = (sa, sb) => ({
  $gt: new Date(Math.min(startOf(sa), startOf(sb)) - DAY),
  $lt: new Date(Math.max(endOf(sa), endOf(sb))),
});

/** Đọc lại 2 ca (nhường ca: 1 ca) + kiểm tra: vẫn đúng người, chưa mở, không trùng giờ. */
async function loadPair({ requesterId, targetId, requesterShiftId, targetShiftId }, session = null) {
  const shifts = await Shift.find({ _id: { $in: [requesterShiftId, targetShiftId].filter(Boolean) }, ...swappable }).session(session);
  const sa = shifts.find((s) => String(s._id) === String(requesterShiftId));
  const sb = targetShiftId ? shifts.find((s) => String(s._id) === String(targetShiftId)) : null;
  if (!sa || !has(sa, requesterId) || (targetShiftId && (!sb || !has(sb, targetId)))) {
    throw new AppError('INVALID_STATE', 'Lịch của một trong hai người đã thay đổi, không đổi ca này được nữa', [{ reason: 'SWAP_STALE' }]);
  }
  const people = await User.find({ _id: { $in: [requesterId, targetId] }, ...storeFilter() }, STAFF_FIELDS).session(session).lean();
  if (people.some(isShiftManager)) throw new AppError('INVALID_STATE', 'Nhân viên chỉ đổi ca, nhường ca với nhân viên, không đổi với quản lý', [{ reason: 'MANAGER_NO_SHIFT' }]);
  if ((await activeEmployees([requesterId, targetId], session)).length !== 2) {
    throw new AppError('INVALID_STATE', 'Chỉ đổi ca giữa 2 nhân viên đang làm việc của quán', [{ reason: 'STAFF_NOT_FOUND' }]);
  }
  const all = await Shift.find({ staffIds: { $in: [requesterId, targetId] }, startAt: around(sa, sb ?? sa) }).session(session).lean();
  const conflict = conflictOf(sa, requesterId, sb, targetId, all);
  if (conflict) throw new AppError('INVALID_STATE', conflict, [{ reason: 'SHIFT_OVERLAP' }]);
  return { sa, sb };
}

async function toDTOs(rows, meId) {
  const ids = [...new Set(rows.flatMap((r) => [String(r.requesterId), String(r.targetId)]))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }, { fullName: 1 }).lean() : [];
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const person = (id) => ({ id: String(id), fullName: nameOf.get(String(id)) ?? null });
  const open = new Map();
  for (const r of rows.filter((x) => x.open)) {
    const d = await doublesOf(r);
    open.set(String(r._id), r.status === 'WAITING_MANAGER' || !!d.requester || !!d.target || !!(await lockedWeekOf(r.requesterShift.startAt, r.targetShift?.startAt)));
  }
  return rows.map((r) => ({
    id: String(r._id),
    needsManager: open.get(String(r._id)) ?? false, // đang chờ: người kia đồng ý rồi còn phải chờ quản lý duyệt
    status: r.status,
    reason: r.reason ?? null,
    reviewNote: r.reviewNote ?? null,
    createdAt: iso(r.createdAt),
    deadlineAt: iso(r.deadlineAt),
    requester: person(r.requesterId),
    target: person(r.targetId),
    requesterShift: toShift(r.requesterShift),
    targetShift: r.targetShift ? toShift(r.targetShift) : null, // null = nhường ca
    myRole: String(r.requesterId) === String(meId) ? 'REQUESTER' : String(r.targetId) === String(meId) ? 'TARGET' : null,
  }));
}

const label = (x) => slotLabel({ ...(x.toObject?.() ?? x), untilClose: !x.endAt, plannedEndAt: x.endAt, shiftDate: new Date(new Date(x.startAt).getTime() + VN).toISOString().slice(0, 10) }, x.positionName ?? 'nhân viên');
const changed = () => emitToStoreStaff(currentStoreId(), 'roster:changed', { swap: true });
const tell = (userId, swap, title, message, type = 'SYSTEM') => notifySafe(userId, { type, title, message, referenceType: 'SHIFT_SWAP', referenceId: swap._id });
const nameOfUser = async (id) => (await User.findById(id, { fullName: 1 }).lean())?.fullName ?? 'Nhân viên';
const close = (status, extra = {}) => ({ $set: { status, open: false, ...extra } });

/** Câu báo lịch giữ nguyên; người đó đã bị bỏ khỏi ca trong lúc chờ thì không bảo đi làm ca đó. */
async function keepLine(userId, shift) {
  if (!shift) return 'Lịch của bạn không đổi.'; // người được nhường: chưa nhận ca nào
  const still = await Shift.exists({ _id: shift.shiftId, staffIds: userId });
  return still ? `Bạn đi làm bình thường: ${label(shift)}.` : 'Xem lại ca của bạn trong Lịch làm việc.';
}

/** Quá hạn duyệt → EXPIRED, lịch giữ nguyên, báo cả hai. Chạy định kỳ + trước mỗi lần xem / thao tác. */
export async function expireSwaps(now = new Date()) {
  const due = await ShiftSwap.find({ open: true, deadlineAt: { $lte: now } }).lean();
  let expired = 0;
  for (const s of due) {
    const res = await ShiftSwap.updateOne({ _id: s._id, open: true }, close('EXPIRED'));
    if (!res.modifiedCount) continue;
    expired += 1;
    for (const [userId, shift] of [[s.requesterId, s.requesterShift], [s.targetId, s.targetShift]]) {
      const noReply = s.status === 'WAITING_TARGET' && !s.quotaWeek;
      await tell(userId, s, `${Word(s)} không được ${noReply ? 'trả lời' : 'duyệt'} kịp`, `Yêu cầu ${word(s)} đã quá hạn ${noReply ? 'trả lời' : 'duyệt'} nên lịch giữ nguyên. ${await keepLine(userId, shift)}`);
    }
  }
  if (expired) changed();
  await dropManagerSwaps();
  return { expired };
}

/** Người trong yêu cầu vừa thành quản lý → huỷ yêu cầu đang chờ, báo người còn lại. */
async function dropManagerSwaps() {
  const rows = await ShiftSwap.find({ open: true }, { requesterId: 1, targetId: 1 }).lean();
  if (!rows.length) return;
  const people = await User.find({ _id: { $in: rows.flatMap((r) => [r.requesterId, r.targetId]) } }, STAFF_FIELDS).lean();
  for (const u of people.filter(isShiftManager)) await cancelSwapsOf(u._id, { note: 'Nhân viên chỉ đổi ca với nhân viên', why: 'Người trong yêu cầu đã thành quản lý, nhân viên chỉ đổi ca với nhân viên' });
}

/** GET /roster/swaps: yêu cầu của tôi (gửi đi + được mời), mới nhất trước. */
export async function listMySwaps(actor, now = new Date()) {
  assertEmployee(actor);
  await expireSwaps(now);
  const rows = await ShiftSwap.find({ $or: [{ requesterId: actor.id }, { targetId: actor.id }] }).sort({ open: -1, createdAt: -1 }).limit(30).lean();
  return toDTOs(rows, actor.id);
}

/** GET /roster/swaps/options?shiftId=: ca của tôi còn đổi được; có shiftId → các ca của người khác đổi được với ca đó (candidates) + người nhường được (receivers). */
export async function getSwapOptions(actor, { shiftId } = {}, now = new Date()) {
  assertEmployee(actor);
  const all = await Shift.find({ scheduledBy: { $ne: null }, startAt: { $gt: new Date(now - DAY), $lt: new Date(now.getTime() + LOOK_AHEAD_DAYS * DAY) } }).sort({ startAt: 1 }).lean();
  const free = all.filter((s) => s.status === 'SCHEDULED' && now < swapDeadlines(startOf(s), startOf(s)).submitBy);
  const mine = free.filter((s) => has(s, actor.id));
  const waiting = await ShiftSwap.find({ requesterId: actor.id, open: true }, { 'requesterShift.shiftId': 1 }).lean();
  const busy = new Set(waiting.map((w) => String(w.requesterShift.shiftId)));
  // Tuần đã chốt: còn bao nhiêu lượt; tuần chưa chốt: left = null (không giới hạn)
  const locked = new Map();
  for (const week of new Set(free.map((s) => weekOf(startOf(s))))) locked.set(week, !!(await publishedOf(week)));
  const isLocked = (s) => locked.get(weekOf(startOf(s)));
  const leftOf = new Map();
  for (const [week, yes] of locked) leftOf.set(week, yes ? Math.max(0, SWAPS_PER_WEEK - (await usedIn(actor.id, week))) : null);
  const out = {
    perWeek: SWAPS_PER_WEEK,
    mine: mine.map((s) => ({ ...toShift(snapshot(s, actor.id)), waiting: busy.has(String(s._id)), left: leftOf.get(weekOf(startOf(s))) })),
    candidates: [], receivers: [],
  };
  if (!shiftId) return out;
  const my = mine.find((s) => String(s._id) === shiftId);
  if (!my) throw new AppError('INVALID_STATE', 'Ca này không đổi được nữa (phải gửi chậm nhất là ngày hôm trước)', [{ reason: 'SWAP_TOO_LATE' }]);
  const pairs = free.flatMap((s) => (s.staffIds ?? []).filter((u) => String(u) !== actor.id).map((u) => [s, u])).filter(([s, u]) => !conflictOf(my, actor.id, s, u, all));
  const busyDay = (userId, day, ...skip) => all.some((s) => has(s, userId) && s.shiftDate === day && !skip.some((x) => String(x._id) === String(s._id)));
  const nameOf = new Map((await activeEmployees([...new Set(pairs.map(([, u]) => String(u)))])).map((u) => [String(u._id), u.fullName]));
  out.candidates = pairs
    .filter(([s, u]) => nameOf.has(String(u)) && (isLocked(my) || leftOf.get(weekOf(startOf(s))) !== 0)) // ca của mình chưa chốt, ca kia đã chốt: tính lượt của tuần đó
    .map(([s, u]) => ({
      user: { id: String(u), fullName: nameOf.get(String(u)) ?? null }, shift: toShift(snapshot(s, u)),
      needsManager: isLocked(my) || isLocked(s) || busyDay(actor.id, s.shiftDate, my, s) || busyDay(u, my.shiftDate, my, s),
    }));
  out.receivers = (await activeEmployees(null))
    .filter((u) => String(u._id) !== actor.id && !conflictOf(my, actor.id, null, u._id, all))
    .map((u) => ({ user: { id: String(u._id), fullName: u.fullName ?? null }, sameDay: all.some((s) => has(s, u._id) && s.shiftDate === my.shiftDate) }))
    .sort((x, y) => x.sameDay - y.sameDay || (x.user.fullName ?? '').localeCompare(y.user.fullName ?? '', 'vi'));
  return out;
}

/** POST /roster/swaps: gửi lời mời đổi ca; không có targetShiftId = nhường ca cho người đó. */
export async function createSwap(actor, { shiftId, targetUserId, targetShiftId, reason }, now = new Date()) {
  assertEmployee(actor);
  if (targetUserId === actor.id) throw new AppError('VALIDATION_ERROR', 'Hãy chọn ca của người khác', [{ field: 'targetUserId', reason: 'SELF_SWAP' }]);
  const { sa, sb } = await loadPair({ requesterId: actor.id, targetId: targetUserId, requesterShiftId: shiftId, targetShiftId });
  const { deadlineAt, submitBy } = swapDeadlines(startOf(sa), startOf(sb ?? sa));
  if (now >= submitBy) {
    throw new AppError('INVALID_STATE', `Đã quá hạn xin đổi ca: phải gửi chậm nhất là ngày hôm trước và còn trước giờ vào ca hơn ${SWAP_APPROVE_HOURS} tiếng`, [{ reason: 'SWAP_TOO_LATE' }]);
  }
  const quotaWeek = await lockedWeekOf(startOf(sa), sb && startOf(sb));
  if (quotaWeek && (await usedIn(actor.id, quotaWeek)) >= SWAPS_PER_WEEK) throw limitError(true);
  let swap;
  try {
    swap = await ShiftSwap.create({
      quotaWeek,
      requesterId: actor.id, targetId: targetUserId, requesterShift: snapshot(sa, actor.id), targetShift: sb ? snapshot(sb, targetUserId) : null, reason: reason || null, deadlineAt,
    });
  } catch (err) {
    if (err?.code === 11000) throw new AppError('INVALID_STATE', 'Ca này đang có yêu cầu đổi chờ xử lý, hãy huỷ yêu cầu cũ trước', [{ reason: 'SWAP_PENDING' }]);
    throw err;
  }
  const me = await nameOfUser(actor.id);
  const ask = sb ? `${me} muốn đổi ${label(swap.requesterShift)} lấy ${label(swap.targetShift)} của bạn` : `${me} muốn nhường cho bạn ${label(swap.requesterShift)}`;
  await tell(targetUserId, swap, sb ? 'Có người muốn đổi ca với bạn' : 'Có người muốn nhường ca cho bạn', `${ask}${reason ? ` – "${reason}"` : ''}. Mở Lịch làm việc để trả lời.`);
  changed();
  return listMySwaps(actor, now);
}

async function findOpen(id, status, extra, now) {
  await expireSwaps(now);
  const swap = await ShiftSwap.findOne({ _id: id, ...extra }).lean();
  if (!swap) throw new AppError('NOT_FOUND', 'Không tìm thấy yêu cầu đổi ca');
  if (swap.status === 'EXPIRED') throw new AppError('INVALID_STATE', 'Yêu cầu đã quá hạn duyệt, lịch giữ nguyên', [{ reason: 'SWAP_EXPIRED' }]);
  if (![].concat(status).includes(swap.status)) throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ reason: 'ALREADY_REVIEWED', status: swap.status }]);
  return swap;
}
async function move(swap, update) {
  const res = await ShiftSwap.updateOne({ _id: swap._id, status: swap.status }, update);
  if (!res.modifiedCount) throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ reason: 'ALREADY_REVIEWED' }]);
}

/** POST /roster/swaps/:id/accept: người được mời đồng ý → lịch tuần chưa chốt: đổi luôn; đã chốt (hoặc thành 2 ca trong ngày): chờ quản lý duyệt. */
export async function acceptSwap(id, actor, now = new Date()) {
  assertEmployee(actor);
  const swap = await findOpen(id, 'WAITING_TARGET', { targetId: actor.id }, now);
  await loadPair({ ...swap, requesterShiftId: swap.requesterShift.shiftId, targetShiftId: swap.targetShift?.shiftId });
  const quotaWeek = swap.quotaWeek ?? (await lockedWeekOf(swap.requesterShift.startAt, swap.targetShift?.startAt));
  // Gửi lúc chưa chốt, giờ đã chốt: tính vào hạn mức như mọi lượt khác
  if (quotaWeek && !swap.quotaWeek && (await usedIn(swap.requesterId, quotaWeek)) >= SWAPS_PER_WEEK) throw limitError(false);
  const doubles = await doublesOf(swap);
  if (!quotaWeek && !doubles.requester && !doubles.target) {
    await applySwap(swap, { acceptedAt: now }, { actorId: actor.id, action: 'ROSTER_SWAP_DIRECT', requestId: null }, now);
    await tellDone(swap, 'xong');
    await dropStale(swap);
    changed();
    return listMySwaps(actor, now);
  }
  await move(swap, { $set: { status: 'WAITING_MANAGER', acceptedAt: now, quotaWeek } });
  const [a, b] = await Promise.all([nameOfUser(swap.requesterId), nameOfUser(swap.targetId)]);
  const due = new Date(swap.deadlineAt.getTime() + VN).toISOString();
  for (const r of await reviewersOf(swap.requesterId)) {
    if (String(r._id) === String(swap.targetId)) continue;
    await tell(r._id, swap, `Yêu cầu ${word(swap)} chờ duyệt`, `${isGive(swap) ? `${a} nhường ${label(swap.requesterShift)} cho ${b}` : `${a} đổi ${label(swap.requesterShift)} lấy ${label(swap.targetShift)} của ${b}`}. Cả hai đã đồng ý, cần duyệt trước ${due.slice(11, 16)} ${due.slice(8, 10)}/${due.slice(5, 7)}.`, 'APPROVAL');
  }
  await tell(swap.requesterId, swap, isGive(swap) ? 'Đã đồng ý nhận ca' : 'Đã đồng ý đổi ca', `${b} ${isGive(swap) ? `đồng ý làm thay bạn ${label(swap.requesterShift)}` : 'đồng ý đổi ca với bạn'}. Chờ quản lý duyệt, trong lúc chờ lịch vẫn như cũ.`);
  changed();
  return listMySwaps(actor, now);
}

/** POST /roster/swaps/:id/decline: người được mời không đồng ý. */
export async function declineSwap(id, actor, now = new Date()) {
  assertEmployee(actor);
  const swap = await findOpen(id, 'WAITING_TARGET', { targetId: actor.id }, now);
  await move(swap, close('DECLINED'));
  await tell(swap.requesterId, swap, isGive(swap) ? 'Không nhường được ca' : 'Không đổi được ca', `${await nameOfUser(actor.id)} không đồng ý ${isGive(swap) ? 'nhận ca' : 'đổi ca'}. ${await keepLine(swap.requesterId, swap.requesterShift)}`);
  changed();
  return listMySwaps(actor, now);
}

/** POST /roster/swaps/:id/cancel: người gửi huỷ khi chưa được duyệt. */
export async function cancelSwap(id, actor, now = new Date()) {
  assertEmployee(actor);
  const swap = await findOpen(id, ['WAITING_TARGET', 'WAITING_MANAGER'], { requesterId: actor.id }, now);
  await move(swap, close('CANCELLED'));
  await tell(swap.targetId, swap, `Yêu cầu ${word(swap)} đã huỷ`, `${await nameOfUser(actor.id)} đã huỷ yêu cầu ${word(swap)}. ${isGive(swap) ? `Bạn không phải làm thay ${label(swap.requesterShift)}` : `Lịch của bạn giữ nguyên: ${label(swap.targetShift)}`}.`);
  changed();
  return listMySwaps(actor, now);
}

// ---------------- Quản lý / chủ quán (shift.manage) ----------------

/** GET /roster/swaps/review: các yêu cầu đã có đủ 2 bên đồng ý, chờ duyệt (hạn gần nhất trước). */
export async function listSwapReviews(actor, now = new Date()) {
  await expireSwaps(now);
  const rows = await ShiftSwap.find({ status: 'WAITING_MANAGER' }).sort({ deadlineAt: 1 }).limit(100).lean();
  const list = await toDTOs(rows, actor.id);
  // Đổi xong ai làm 2 ca trong 1 ngày → nói rõ cho người duyệt (duyệt đổi ca = duyệt luôn việc này)
  return Promise.all(
    list.map(async (dto, i) => {
      const d = await doublesOf(rows[i]);
      return { ...dto, doubles: [...(d.requester ? [{ user: dto.requester, date: d.requester }] : []), ...(d.target ? [{ user: dto.target, date: d.target }] : [])] };
    }),
  );
}

async function findReview(id, actor, now) {
  const swap = await findOpen(id, 'WAITING_MANAGER', {}, now);
  if ([swap.requesterId, swap.targetId].some((x) => String(x) === String(actor.id))) {
    throw new AppError('FORBIDDEN', 'Bạn có tên trong lượt đổi ca này, cần chủ quán hoặc quản lý khác duyệt');
  }
  return swap;
}

/** Thay người trong ca, giữ nguyên vị trí. source MANAGER: không tự huỷ được như lúc vừa đăng ký. */
function replaceStaff(shift, from, to, now) {
  const toId = new mongoose.Types.ObjectId(String(to));
  shift.staffIds = shift.staffIds.map((x) => (String(x) === String(from) ? toId : x));
  const a = (shift.assignments ?? []).find((x) => String(x.userId) === String(from));
  if (a) Object.assign(a, { userId: toId, source: 'MANAGER', at: now });
  // Người nhận đang xin làm thêm chính ca này (chờ duyệt 2 ca) → đã có ca, bỏ yêu cầu đó
  if (shift.doubleRequests?.length) shift.doubleRequests = shift.doubleRequests.filter((x) => String(x.userId) !== String(to));
}

/** Đổi người ở 2 ca (nhường ca: thay người ở 1 ca) + đóng yêu cầu, trong 1 transaction. Kiểm tra lại lịch lúc đổi. */
async function applySwap(swap, extra, { actorId, action, requestId }, now) {
  const pair = { ...swap, requesterShiftId: swap.requesterShift.shiftId, targetShiftId: swap.targetShift?.shiftId };
  await mongoose.connection.transaction(async (session) => {
    const claimed = await ShiftSwap.updateOne(
      { _id: swap._id, status: swap.status, deadlineAt: { $gt: now } },
      close('APPROVED', extra),
      { session },
    );
    if (!claimed.modifiedCount) throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ reason: 'ALREADY_REVIEWED' }]);
    const { sa, sb } = await loadPair(pair, session);
    replaceStaff(sa, swap.requesterId, swap.targetId, now);
    if (sb) replaceStaff(sb, swap.targetId, swap.requesterId, now);
    await sa.save({ session });
    if (sb) await sb.save({ session });
    await AuditLog.create(
      [{
        actorId, action, entityType: 'ShiftSwap', entityId: swap._id,
        before: { [String(sa._id)]: String(swap.requesterId), ...(sb ? { [String(sb._id)]: String(swap.targetId) } : {}) },
        after: { [String(sa._id)]: String(swap.targetId), ...(sb ? { [String(sb._id)]: String(swap.requesterId) } : {}) }, requestId: requestId ?? null,
      }],
      { session },
    );
  });
}

/** Báo cả hai sau khi lịch đã đổi. how: "được duyệt" (quản lý) / "xong" (lịch chưa chốt, hai người tự đổi). */
async function tellDone(swap, how, note) {
  const extra = note ? ` Ghi chú: ${note}` : '';
  const title = `${Word(swap)} đã ${how}`;
  if (isGive(swap)) {
    await tell(swap.requesterId, swap, title, `${await nameOfUser(swap.targetId)} làm thay bạn. Bạn không còn làm ${label(swap.requesterShift)}.${extra}`);
    await tell(swap.targetId, swap, title, `Bạn có thêm ca: ${label(swap.requesterShift)}. Xem trong Lịch làm việc.${extra}`);
  } else {
    await tell(swap.requesterId, swap, title, `Ca mới của bạn: ${label(swap.targetShift)}. Bạn không còn làm ${label(swap.requesterShift)}.${extra}`);
    await tell(swap.targetId, swap, title, `Ca mới của bạn: ${label(swap.requesterShift)}. Bạn không còn làm ${label(swap.targetShift)}.${extra}`);
  }
}

/** POST /roster/swaps/:id/approve: quản lý / chủ quán duyệt → lịch đổi. */
export async function approveSwap(id, { note }, { actor, requestId }, now = new Date()) {
  const swap = await findReview(id, actor, now);
  await applySwap(swap, { reviewedBy: actor.id, reviewedAt: now, reviewNote: note || null }, { actorId: actor.id, action: 'ROSTER_SWAP_APPROVE', requestId: requestId ?? null }, now);
  await tellDone(swap, 'được duyệt', note);
  await dropStale(swap);
  changed();
  return listSwapReviews(actor, now);
}

/** Sau khi đổi: các yêu cầu khác dùng 1 trong 2 suất làm vừa đổi không còn đúng → huỷ, báo người liên quan. */
async function dropStale(swap) {
  const seats = [[swap.requesterId, swap.requesterShift.shiftId], ...(isGive(swap) ? [] : [[swap.targetId, swap.targetShift.shiftId]])];
  const rows = await ShiftSwap.find({
    open: true,
    $or: seats.flatMap(([u, s]) => [{ requesterId: u, 'requesterShift.shiftId': s }, { targetId: u, 'targetShift.shiftId': s }]),
  }).lean();
  for (const r of rows) {
    const res = await ShiftSwap.updateOne({ _id: r._id, open: true }, close('CANCELLED', { reviewNote: 'Lịch đã thay đổi do một lượt đổi ca khác' }));
    if (!res.modifiedCount) continue;
    for (const u of [r.requesterId, r.targetId]) await tell(u, r, 'Yêu cầu đổi ca đã huỷ', 'Lịch đã thay đổi do một lượt đổi ca khác vừa xong. Xem lại trong Lịch làm việc.');
  }
}

/** Khoá tài khoản nhân viên (hoặc lên quản lý: note + why): huỷ các lượt đổi ca đang chờ có tên người đó, báo người còn lại. */
export async function cancelSwapsOf(userId, { note = 'Tài khoản nhân viên đã bị khoá', why } = {}) {
  const rows = await ShiftSwap.find({ open: true, $or: [{ requesterId: userId }, { targetId: userId }] }).lean();
  for (const r of rows) {
    const res = await ShiftSwap.updateOne({ _id: r._id, open: true }, close('CANCELLED', { reviewNote: note }));
    if (!res.modifiedCount) continue;
    const mine = String(r.requesterId) === String(userId) ? [r.targetId, r.targetShift] : [r.requesterId, r.requesterShift];
    await tell(mine[0], r, 'Yêu cầu đổi ca đã huỷ', `${why ?? (isGive(r) ? 'Đồng nghiệp trong yêu cầu nhường ca không còn làm việc' : 'Người đổi ca với bạn không còn làm việc ở ca đó')}. ${await keepLine(...mine)}`);
  }
  if (rows.length) changed();
}

/** POST /roster/swaps/:id/reject: từ chối kèm lý do, lịch giữ nguyên. */
export async function rejectSwap(id, { note }, { actor, requestId }, now = new Date()) {
  const swap = await findReview(id, actor, now);
  await move(swap, close('REJECTED', { reviewedBy: actor.id, reviewedAt: now, reviewNote: note }));
  await AuditLog.create({ actorId: actor.id, action: 'ROSTER_SWAP_REJECT', entityType: 'ShiftSwap', entityId: swap._id, before: { status: 'WAITING_MANAGER' }, after: { status: 'REJECTED' }, reason: note, requestId: requestId ?? null });
  for (const [u, s] of [[swap.requesterId, swap.requesterShift], [swap.targetId, swap.targetShift]]) {
    await tell(u, swap, `${Word(swap)} không được duyệt`, `Lý do: ${note}. Lịch giữ nguyên. ${await keepLine(u, s)}`);
  }
  changed();
  return listSwapReviews(actor, now);
}

/** Mỗi 5 phút: huỷ các yêu cầu quá hạn duyệt của mọi quán (báo nhân viên kịp trước ca). Không chạy khi test. */
export function startShiftSwapJob() {
  const tick = () => forEachStore(() => expireSwaps()).catch((err) => console.error('[đổi ca] Lỗi:', err?.message ?? err));
  const timer = setInterval(tick, JOB_MS);
  timer.unref();
  setTimeout(tick, 30 * 1000).unref();
  return timer;
}
