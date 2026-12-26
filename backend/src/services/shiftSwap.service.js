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
import { notifySafe } from './notification.service.js';
import { endOf, sameDayShifts, slotLabel } from './roster.service.js';

// Đổi ca giữa 2 nhân viên (26/12/2026): A chọn ca của mình + ca của B → B đồng ý → quản lý / chủ quán duyệt → lịch mới đổi.
// - Gửi: chậm nhất là ngày hôm trước (trước 0h giờ VN của ngày có ca sớm hơn) và còn trước hạn duyệt.
// - Duyệt: trước giờ bắt đầu của ca sớm hơn ít nhất 9 tiếng. Quá hạn → EXPIRED, lịch giữ nguyên, báo cả hai đi làm bình thường.
// - Không đổi nếu ai đó bị trùng giờ với ca khác. Người có tên trong lượt đổi không tự duyệt.
// - Duyệt trong transaction, kiểm tra lại lịch lúc duyệt (có thể đã bị quản lý đổi người).

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const VN = 7 * HOUR;
export const SWAP_APPROVE_HOURS = 9;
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
}

const activeEmployees = (ids, session = null) =>
  User.find({ _id: { $in: ids }, ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }, { fullName: 1 }).session(session).lean();

const swappable = { status: 'SCHEDULED', scheduledBy: { $ne: null } };

/** Lý do không đổi được (null = đổi được). others = mọi ca khác của 2 người. */
function conflictOf(sa, a, sb, b, all) {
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

/** Đọc lại 2 ca + kiểm tra: vẫn đúng người, chưa mở, không trùng giờ. */
async function loadPair({ requesterId, targetId, requesterShiftId, targetShiftId }, session = null) {
  const shifts = await Shift.find({ _id: { $in: [requesterShiftId, targetShiftId] }, ...swappable }).session(session);
  const sa = shifts.find((s) => String(s._id) === String(requesterShiftId));
  const sb = shifts.find((s) => String(s._id) === String(targetShiftId));
  if (!sa || !sb || !has(sa, requesterId) || !has(sb, targetId)) {
    throw new AppError('INVALID_STATE', 'Lịch của một trong hai người đã thay đổi, không đổi ca này được nữa', [{ reason: 'SWAP_STALE' }]);
  }
  if ((await activeEmployees([requesterId, targetId], session)).length !== 2) {
    throw new AppError('INVALID_STATE', 'Chỉ đổi ca giữa 2 nhân viên đang làm việc của quán', [{ reason: 'STAFF_NOT_FOUND' }]);
  }
  const all = await Shift.find({ staffIds: { $in: [requesterId, targetId] }, startAt: around(sa, sb) }).session(session).lean();
  const conflict = conflictOf(sa, requesterId, sb, targetId, all);
  if (conflict) throw new AppError('INVALID_STATE', conflict, [{ reason: 'SHIFT_OVERLAP' }]);
  return { sa, sb };
}

async function toDTOs(rows, meId) {
  const ids = [...new Set(rows.flatMap((r) => [String(r.requesterId), String(r.targetId)]))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }, { fullName: 1 }).lean() : [];
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const person = (id) => ({ id: String(id), fullName: nameOf.get(String(id)) ?? null });
  return rows.map((r) => ({
    id: String(r._id),
    status: r.status,
    reason: r.reason ?? null,
    reviewNote: r.reviewNote ?? null,
    createdAt: iso(r.createdAt),
    deadlineAt: iso(r.deadlineAt),
    requester: person(r.requesterId),
    target: person(r.targetId),
    requesterShift: toShift(r.requesterShift),
    targetShift: toShift(r.targetShift),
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
      await tell(userId, s, 'Đổi ca không được duyệt kịp', `Yêu cầu đổi ca đã quá hạn duyệt nên lịch giữ nguyên. ${await keepLine(userId, shift)}`);
    }
  }
  if (expired) changed();
  return { expired };
}

/** GET /roster/swaps: yêu cầu của tôi (gửi đi + được mời), mới nhất trước. */
export async function listMySwaps(actor, now = new Date()) {
  assertEmployee(actor);
  await expireSwaps(now);
  const rows = await ShiftSwap.find({ $or: [{ requesterId: actor.id }, { targetId: actor.id }] }).sort({ open: -1, createdAt: -1 }).limit(30).lean();
  return toDTOs(rows, actor.id);
}

/** GET /roster/swaps/options?shiftId=: ca của tôi còn đổi được; có shiftId → các ca của người khác đổi được với ca đó. */
export async function getSwapOptions(actor, { shiftId } = {}, now = new Date()) {
  assertEmployee(actor);
  const all = await Shift.find({ scheduledBy: { $ne: null }, startAt: { $gt: new Date(now - DAY), $lt: new Date(now.getTime() + LOOK_AHEAD_DAYS * DAY) } }).sort({ startAt: 1 }).lean();
  const free = all.filter((s) => s.status === 'SCHEDULED' && now < swapDeadlines(startOf(s), startOf(s)).submitBy);
  const mine = free.filter((s) => has(s, actor.id));
  const waiting = await ShiftSwap.find({ requesterId: actor.id, open: true }, { 'requesterShift.shiftId': 1 }).lean();
  const busy = new Set(waiting.map((w) => String(w.requesterShift.shiftId)));
  const out = { mine: mine.map((s) => ({ ...toShift(snapshot(s, actor.id)), waiting: busy.has(String(s._id)) })), candidates: [] };
  if (!shiftId) return out;
  const my = mine.find((s) => String(s._id) === shiftId);
  if (!my) throw new AppError('INVALID_STATE', 'Ca này không đổi được nữa (phải gửi chậm nhất là ngày hôm trước)', [{ reason: 'SWAP_TOO_LATE' }]);
  const pairs = free.flatMap((s) => (s.staffIds ?? []).filter((u) => String(u) !== actor.id).map((u) => [s, u])).filter(([s, u]) => !conflictOf(my, actor.id, s, u, all));
  const nameOf = new Map((await activeEmployees([...new Set(pairs.map(([, u]) => String(u)))])).map((u) => [String(u._id), u.fullName]));
  out.candidates = pairs
    .filter(([, u]) => nameOf.has(String(u)))
    .map(([s, u]) => ({ user: { id: String(u), fullName: nameOf.get(String(u)) ?? null }, shift: toShift(snapshot(s, u)) }));
  return out;
}

/** POST /roster/swaps: gửi lời mời đổi ca. */
export async function createSwap(actor, { shiftId, targetUserId, targetShiftId, reason }, now = new Date()) {
  assertEmployee(actor);
  if (targetUserId === actor.id) throw new AppError('VALIDATION_ERROR', 'Hãy chọn ca của người khác', [{ field: 'targetUserId', reason: 'SELF_SWAP' }]);
  const { sa, sb } = await loadPair({ requesterId: actor.id, targetId: targetUserId, requesterShiftId: shiftId, targetShiftId });
  const { deadlineAt, submitBy } = swapDeadlines(startOf(sa), startOf(sb));
  if (now >= submitBy) {
    throw new AppError('INVALID_STATE', `Đã quá hạn xin đổi ca: phải gửi chậm nhất là ngày hôm trước và còn trước giờ vào ca hơn ${SWAP_APPROVE_HOURS} tiếng`, [{ reason: 'SWAP_TOO_LATE' }]);
  }
  let swap;
  try {
    swap = await ShiftSwap.create({
      requesterId: actor.id, targetId: targetUserId, requesterShift: snapshot(sa, actor.id), targetShift: snapshot(sb, targetUserId), reason: reason || null, deadlineAt,
    });
  } catch (err) {
    if (err?.code === 11000) throw new AppError('INVALID_STATE', 'Ca này đang có yêu cầu đổi chờ xử lý, hãy huỷ yêu cầu cũ trước', [{ reason: 'SWAP_PENDING' }]);
    throw err;
  }
  const me = await nameOfUser(actor.id);
  await tell(targetUserId, swap, 'Có người muốn đổi ca với bạn', `${me} muốn đổi ${label(swap.requesterShift)} lấy ${label(swap.targetShift)} của bạn${reason ? ` – "${reason}"` : ''}. Mở "Đổi ca" để trả lời.`);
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

/** POST /roster/swaps/:id/accept: người được mời đồng ý → chờ quản lý duyệt. */
export async function acceptSwap(id, actor, now = new Date()) {
  assertEmployee(actor);
  const swap = await findOpen(id, 'WAITING_TARGET', { targetId: actor.id }, now);
  await loadPair({ ...swap, requesterShiftId: swap.requesterShift.shiftId, targetShiftId: swap.targetShift.shiftId });
  await move(swap, { $set: { status: 'WAITING_MANAGER', acceptedAt: now } });
  const [a, b] = await Promise.all([nameOfUser(swap.requesterId), nameOfUser(swap.targetId)]);
  const due = new Date(swap.deadlineAt.getTime() + VN).toISOString();
  for (const r of await reviewersOf(swap.requesterId)) {
    if (String(r._id) === String(swap.targetId)) continue;
    await tell(r._id, swap, 'Yêu cầu đổi ca chờ duyệt', `${a} đổi ${label(swap.requesterShift)} lấy ${label(swap.targetShift)} của ${b}. Cả hai đã đồng ý, cần duyệt trước ${due.slice(11, 16)} ${due.slice(8, 10)}/${due.slice(5, 7)}.`, 'APPROVAL');
  }
  await tell(swap.requesterId, swap, 'Đã đồng ý đổi ca', `${b} đồng ý đổi ca với bạn. Chờ quản lý duyệt, trong lúc chờ lịch vẫn như cũ.`);
  changed();
  return listMySwaps(actor, now);
}

/** POST /roster/swaps/:id/decline: người được mời không đồng ý. */
export async function declineSwap(id, actor, now = new Date()) {
  assertEmployee(actor);
  const swap = await findOpen(id, 'WAITING_TARGET', { targetId: actor.id }, now);
  await move(swap, close('DECLINED'));
  await tell(swap.requesterId, swap, 'Không đổi được ca', `${await nameOfUser(actor.id)} không đồng ý đổi ca. ${await keepLine(swap.requesterId, swap.requesterShift)}`);
  changed();
  return listMySwaps(actor, now);
}

/** POST /roster/swaps/:id/cancel: người gửi huỷ khi chưa được duyệt. */
export async function cancelSwap(id, actor, now = new Date()) {
  assertEmployee(actor);
  const swap = await findOpen(id, ['WAITING_TARGET', 'WAITING_MANAGER'], { requesterId: actor.id }, now);
  await move(swap, close('CANCELLED'));
  await tell(swap.targetId, swap, 'Yêu cầu đổi ca đã huỷ', `${await nameOfUser(actor.id)} đã huỷ yêu cầu đổi ca. Lịch của bạn giữ nguyên: ${label(swap.targetShift)}.`);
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
  const dayOf = (x) => new Date(new Date(x.startAt).getTime() + VN).toISOString().slice(0, 10);
  const doubled = async (userId, take, give) => (await sameDayShifts(userId, dayOf(take), [take.shiftId, give.shiftId])).length > 0;
  return Promise.all(
    list.map(async (dto, i) => {
      const r = rows[i];
      const [a, b] = await Promise.all([doubled(r.requesterId, r.targetShift, r.requesterShift), doubled(r.targetId, r.requesterShift, r.targetShift)]);
      return { ...dto, doubles: [...(a ? [{ user: dto.requester, date: dayOf(r.targetShift) }] : []), ...(b ? [{ user: dto.target, date: dayOf(r.requesterShift) }] : [])] };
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
}

/** POST /roster/swaps/:id/approve: duyệt → đổi người ở 2 ca. */
export async function approveSwap(id, { note }, { actor, requestId }, now = new Date()) {
  const swap = await findReview(id, actor, now);
  const pair = { ...swap, requesterShiftId: swap.requesterShift.shiftId, targetShiftId: swap.targetShift.shiftId };
  await mongoose.connection.transaction(async (session) => {
    const claimed = await ShiftSwap.updateOne(
      { _id: swap._id, status: 'WAITING_MANAGER', deadlineAt: { $gt: now } },
      close('APPROVED', { reviewedBy: actor.id, reviewedAt: now, reviewNote: note || null }),
      { session },
    );
    if (!claimed.modifiedCount) throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ reason: 'ALREADY_REVIEWED' }]);
    const { sa, sb } = await loadPair(pair, session);
    replaceStaff(sa, swap.requesterId, swap.targetId, now);
    replaceStaff(sb, swap.targetId, swap.requesterId, now);
    await sa.save({ session });
    await sb.save({ session });
    await AuditLog.create(
      [{
        actorId: actor.id, action: 'ROSTER_SWAP_APPROVE', entityType: 'ShiftSwap', entityId: swap._id,
        before: { [String(sa._id)]: String(swap.requesterId), [String(sb._id)]: String(swap.targetId) },
        after: { [String(sa._id)]: String(swap.targetId), [String(sb._id)]: String(swap.requesterId) }, requestId: requestId ?? null,
      }],
      { session },
    );
  });
  const extra = note ? ` Ghi chú: ${note}` : '';
  await tell(swap.requesterId, swap, 'Đổi ca đã được duyệt', `Ca mới của bạn: ${label(swap.targetShift)}. Bạn không còn làm ${label(swap.requesterShift)}.${extra}`);
  await tell(swap.targetId, swap, 'Đổi ca đã được duyệt', `Ca mới của bạn: ${label(swap.requesterShift)}. Bạn không còn làm ${label(swap.targetShift)}.${extra}`);
  await dropStale(swap);
  changed();
  return listSwapReviews(actor, now);
}

/** Sau khi đổi: các yêu cầu khác dùng 1 trong 2 suất làm vừa đổi không còn đúng → huỷ, báo người liên quan. */
async function dropStale(swap) {
  const seats = [[swap.requesterId, swap.requesterShift.shiftId], [swap.targetId, swap.targetShift.shiftId]];
  const rows = await ShiftSwap.find({
    open: true,
    $or: seats.flatMap(([u, s]) => [{ requesterId: u, 'requesterShift.shiftId': s }, { targetId: u, 'targetShift.shiftId': s }]),
  }).lean();
  for (const r of rows) {
    const res = await ShiftSwap.updateOne({ _id: r._id, open: true }, close('CANCELLED', { reviewNote: 'Lịch đã thay đổi do một lượt đổi ca khác' }));
    if (!res.modifiedCount) continue;
    for (const u of [r.requesterId, r.targetId]) await tell(u, r, 'Yêu cầu đổi ca đã huỷ', 'Lịch đã thay đổi do một lượt đổi ca khác vừa được duyệt. Xem lại trong Lịch làm việc.');
  }
}

/** POST /roster/swaps/:id/reject: từ chối kèm lý do, lịch giữ nguyên. */
export async function rejectSwap(id, { note }, { actor, requestId }, now = new Date()) {
  const swap = await findReview(id, actor, now);
  await move(swap, close('REJECTED', { reviewedBy: actor.id, reviewedAt: now, reviewNote: note }));
  await AuditLog.create({ actorId: actor.id, action: 'ROSTER_SWAP_REJECT', entityType: 'ShiftSwap', entityId: swap._id, before: { status: 'WAITING_MANAGER' }, after: { status: 'REJECTED' }, reason: note, requestId: requestId ?? null });
  for (const [u, s] of [[swap.requesterId, swap.requesterShift], [swap.targetId, swap.targetShift]]) {
    await tell(u, swap, 'Đổi ca không được duyệt', `Lý do: ${note}. Lịch giữ nguyên. ${await keepLine(u, s)}`);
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
