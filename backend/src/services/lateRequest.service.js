import mongoose from 'mongoose';
import { forEachStore } from '../jobs/perStore.js';
import { Attendance } from '../models/Attendance.js';
import { AuditLog } from '../models/AuditLog.js';
import { LateRequest } from '../models/LateRequest.js';
import { Shift } from '../models/Shift.js';
import { User } from '../models/User.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { AppError } from '../utils/AppError.js';
import { currentStoreId, storeFilter } from '../utils/tenant.js';
import { LATE_GRACE_MINUTES, PAY_GRACE_MINUTES, reviewersOf } from './attendance.service.js';
import { notifySafe } from './notification.service.js';
import { endOf, slotLabel } from './roster.service.js';

// Xin đến trễ (28/12/2026):
// - Nhân viên chọn ca + giờ sẽ đến, gửi trước giờ vào ca. Còn dưới 6 tiếng → vẫn nhận nhưng gắn nhãn "Báo gấp".
// - Trễ tối đa 2 tiếng: có phép ngay. Hơn 2 tiếng: phải có quản lý / chủ quán duyệt.
// - Quản lý ca trước chọn người ở lại hỗ trợ (chỉ nhận thông báo, quản lý đã trao đổi riêng); không xếp được → chuyển quản lý
//   của ca này: chọn người hoặc tự sắp xếp / chấp nhận thiếu người.
// - Vào ca, giờ công và báo "đã đến" cho người ở lại nằm ở attendance.service.js.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const VN = 7 * HOUR;
export const LATE_NOTICE_HOURS = 6; // gửi trước ít nhất 6 tiếng, muộn hơn = báo gấp
export const LATE_MAX_MINUTES = 120; // trễ hơn mức này phải được duyệt
const OVERDUE_MINUTES = 5; // quá giờ xin 5 phút mà chưa vào ca → báo quản lý
const NEAR_END_MS = HOUR; // ca trước = ca kết thúc sớm nhất 1 tiếng trước giờ vào ca của người xin trễ
const LOOK_AHEAD_DAYS = 14;
const JOB_MS = 5 * MINUTE;

const iso = (d) => (d ? new Date(d).toISOString() : null);
const same = (a, b) => String(a) === String(b);
const startOf = (s) => new Date(s.plannedStartAt ?? s.startAt);
const has = (s, userId) => (s?.staffIds ?? []).some((x) => same(x, userId));
const hhmm = (d) => new Date(new Date(d).getTime() + VN).toISOString().slice(11, 16);
const lateMinutesOf = (r) => Math.round((new Date(r.arriveAt) - new Date(r.startAt)) / MINUTE);
const fmtLate = (m) => (m < 60 ? `${m} phút` : `${Math.floor(m / 60)} tiếng${m % 60 ? ` ${m % 60} phút` : ''}`);
const lateEnd = (r) => endOf({ plannedEndAt: r.endAt, startAt: r.startAt });

function positionOf(s, userId) {
  const a = (s?.assignments ?? []).find((x) => same(x.userId, userId));
  return (a && (s.slots ?? []).find((x) => same(x.positionId, a.positionId))) ?? null;
}
const briefShift = (s, userId) => ({ id: String(s._id), name: s.name, startAt: iso(startOf(s)), endAt: iso(s.plannedEndAt), positionName: positionOf(s, userId)?.positionName ?? null });
const label = (r) =>
  slotLabel({ name: r.shiftName, startAt: r.startAt, plannedEndAt: r.endAt, untilClose: !r.endAt, shiftDate: new Date(new Date(r.startAt).getTime() + VN).toISOString().slice(0, 10) }, r.positionName ?? 'nhân viên');

const tell = (userId, r, title, message, type = 'SYSTEM') =>
  notifySafe(userId, { type, title, message: message.slice(0, 1000), referenceType: 'LATE_REQUEST', referenceId: r._id });
const changed = () => emitToStoreStaff(currentStoreId(), 'roster:changed', { late: true });
const nameOfUser = async (id) => (await User.findById(id, { fullName: 1 }).lean())?.fullName ?? 'Nhân viên';
const invalid = (message, reason) => new AppError('INVALID_STATE', message, [{ reason }]);

function assertEmployee(actor) {
  if (actor.role !== 'STAFF' || (actor.staffType ?? 'EMPLOYEE') !== 'EMPLOYEE') throw new AppError('FORBIDDEN', 'Chỉ tài khoản nhân viên mới xin đến trễ');
}

/**
 * Người cần được báo. outgoing = quản lý đang làm ca trước; incoming = quản lý của chính ca này + chủ quán.
 * Hôm đó không có quản lý ca trước → báo thẳng nhóm incoming.
 */
async function managersOf(r, side) {
  const all = await reviewersOf(r.userId);
  const start = new Date(r.startAt);
  const shifts = await Shift.find({ staffIds: { $in: all.map((u) => u._id) }, scheduledBy: { $ne: null }, startAt: { $gt: new Date(start - DAY), $lt: new Date(start.getTime() + DAY) } }).lean();
  const on = (test) => all.filter((u) => shifts.some((s) => has(s, u._id) && test(s)));
  if (side === 'outgoing') {
    const before = on((s) => !same(s._id, r.shiftId) && startOf(s) < start && endOf(s) >= start - NEAR_END_MS);
    if (before.length) return before;
  }
  const team = on((s) => same(s._id, r.shiftId) || (startOf(s) >= start - NEAR_END_MS && startOf(s) <= new Date(r.arriveAt)));
  const bosses = all.filter((u) => u.role === 'BOSS');
  const list = [...new Map([...team, ...bosses].map((u) => [String(u._id), u])).values()];
  return list.length ? list : all;
}
async function tellManagers(r, side, title, message, except = null) {
  for (const m of await managersOf(r, side)) if (!same(m._id, except)) await tell(m._id, r, title, message, 'APPROVAL');
}

/** Dọn trạng thái trước mỗi lần xem / thao tác và theo định kỳ: quá giờ chưa duyệt, đổi lịch, quá giờ xin mà chưa đến. */
export async function refreshLate(now = new Date()) {
  const rows = await LateRequest.find({ open: true, startAt: { $gt: new Date(now - 2 * DAY) } }).lean();
  if (!rows.length) return;
  const shifts = await Shift.find({ _id: { $in: rows.flatMap((r) => [r.shiftId, ...(r.cover ? [r.cover.shiftId] : [])]) } }, { staffIds: 1 }).lean();
  const shiftOf = new Map(shifts.map((s) => [String(s._id), s]));
  let touched = false;
  for (const r of rows) {
    const update = (filter, set) => LateRequest.updateOne({ _id: r._id, open: true, status: r.status, ...filter }, { $set: set }).then((x) => (x.modifiedCount ? (touched = true) : false));
    if (!has(shiftOf.get(String(r.shiftId)), r.userId)) {
      // Đã đổi ca / bị bỏ khỏi ca → đơn không còn ý nghĩa
      if ((await update({}, { status: 'CANCELLED', open: false, reviewNote: 'Không còn làm ca này' })) && r.cover) await tellCoverFree(r);
      continue;
    }
    if (r.status === 'PENDING') {
      if (now >= r.arriveAt) await update({}, { status: 'EXPIRED', open: false });
      continue;
    }
    if (now >= lateEnd(r)) {
      await update({}, { open: false }); // hết ca mà không đến (bảng công ghi Vắng)
      continue;
    }
    if (r.cover && !has(shiftOf.get(String(r.cover.shiftId)), r.cover.userId)) {
      if (await update({ 'cover.userId': r.cover.userId }, { cover: null })) {
        await tellManagers(r, 'outgoing', 'Cần xếp lại người ở lại hỗ trợ', `${await nameOfUser(r.cover.userId)} không còn ca trước nên không ở lại thay ${await nameOfUser(r.userId)} được. Hãy chọn người khác cho ${label(r)}.`);
      }
    }
    if (!r.overdueAt && now >= new Date(r.arriveAt.getTime() + OVERDUE_MINUTES * MINUTE)) {
      if (await update({ overdueAt: null }, { overdueAt: now })) {
        const [who, cover] = await Promise.all([nameOfUser(r.userId), r.cover ? nameOfUser(r.cover.userId) : null]);
        await tellManagers(r, 'incoming', 'Quá giờ xin trễ mà chưa đến', `${who} xin đến lúc ${hhmm(r.arriveAt)} (${label(r)}) nhưng chưa vào ca.${cover ? ` ${cover} đang ở lại hỗ trợ.` : ''} Hãy liên hệ hoặc tìm người thay.`);
      }
    }
  }
  if (touched) changed();
}

const tellCoverFree = async (r) => tell(r.cover.userId, r, 'Không cần ở lại hỗ trợ nữa', `${await nameOfUser(r.userId)} không còn xin đến trễ. Bạn tan ca đúng giờ như lịch.`);

async function toDTOs(rows, meId) {
  const ids = [...new Set(rows.flatMap((r) => [String(r.userId), ...(r.cover ? [String(r.cover.userId)] : [])]))];
  const users = ids.length ? await User.find({ _id: { $in: ids } }, { fullName: 1 }).lean() : [];
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const person = (id) => ({ id: String(id), fullName: nameOf.get(String(id)) ?? null });
  return rows.map((r) => ({
    id: String(r._id),
    status: r.status,
    user: person(r.userId),
    shift: { id: String(r.shiftId), name: r.shiftName, startAt: iso(r.startAt), endAt: iso(r.endAt), positionName: r.positionName ?? null },
    arriveAt: iso(r.arriveAt),
    lateMinutes: lateMinutesOf(r),
    urgent: r.urgent,
    reason: r.reason,
    cover: r.cover ? person(r.cover.userId) : null,
    escalated: !!r.escalatedAt,
    escalateNote: r.escalateNote ?? null,
    settled: !!r.settledAt,
    settleNote: r.settleNote ?? null,
    reviewNote: r.reviewNote ?? null,
    arrivedAt: iso(r.arrivedAt),
    createdAt: iso(r.createdAt),
    mine: same(r.userId, meId),
  }));
}

// ---------------- Nhân viên ----------------

/** GET /roster/late: ca của tôi còn xin trễ được, đơn của tôi (20 đơn mới nhất), các lần tôi được nhờ ở lại chưa xong. */
export async function getMyLate(actor, now = new Date()) {
  assertEmployee(actor);
  await refreshLate(now);
  const [shifts, rows, support] = await Promise.all([
    Shift.find({ staffIds: actor.id, scheduledBy: { $ne: null }, status: { $ne: 'CLOSED' }, startAt: { $gt: now, $lt: new Date(now.getTime() + LOOK_AHEAD_DAYS * DAY) } }).sort({ startAt: 1 }).lean(),
    LateRequest.find({ userId: actor.id }).sort({ open: -1, createdAt: -1 }).limit(20).lean(),
    LateRequest.find({ 'cover.userId': actor.id, status: 'APPROVED', open: true }).sort({ startAt: 1 }).lean(),
  ]);
  const waiting = new Set(rows.filter((r) => r.open).map((r) => String(r.shiftId)));
  return {
    shifts: shifts.filter((s) => startOf(s) > now && !waiting.has(String(s._id))).map((s) => briefShift(s, actor.id)),
    items: await toDTOs(rows, actor.id),
    support: await toDTOs(support, actor.id),
    rules: { noticeHours: LATE_NOTICE_HOURS, maxMinutes: LATE_MAX_MINUTES },
  };
}

/** POST /roster/late: xin đến trễ 1 ca của mình. */
export async function createLate(actor, { shiftId, arriveAt, reason }, now = new Date()) {
  assertEmployee(actor);
  const s = await Shift.findOne({ _id: shiftId, staffIds: actor.id, scheduledBy: { $ne: null }, status: { $ne: 'CLOSED' } }).lean();
  if (!s) throw new AppError('NOT_FOUND', 'Bạn không có ca này trong lịch');
  const start = startOf(s);
  if (now >= start) throw invalid('Ca đã bắt đầu, không xin đến trễ được nữa. Hãy gọi cho quản lý.', 'SHIFT_STARTED');
  if (await Attendance.exists({ userId: actor.id, shiftId: s._id })) throw invalid('Bạn đã vào ca này rồi', 'ALREADY_CHECKED_IN');
  const arrive = new Date(arriveAt);
  const minutes = Math.round((arrive - start) / MINUTE);
  if (minutes <= LATE_GRACE_MINUTES || arrive >= endOf(s)) {
    const message = `Giờ đến phải sau giờ bắt đầu ca (${hhmm(start)}) hơn ${LATE_GRACE_MINUTES} phút và trước khi hết ca`;
    throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.arriveAt', message, reason: 'BAD_ARRIVE_TIME' }]);
  }
  const needsApproval = minutes > LATE_MAX_MINUTES;
  const urgent = start - now < LATE_NOTICE_HOURS * HOUR;
  let r;
  try {
    r = await LateRequest.create({
      userId: actor.id, shiftId: s._id, shiftName: s.name, startAt: start, endAt: s.plannedEndAt ?? null, positionName: positionOf(s, actor.id)?.positionName ?? null,
      arriveAt: arrive, reason, urgent, status: needsApproval ? 'PENDING' : 'APPROVED',
    });
  } catch (err) {
    if (err?.code === 11000) throw invalid('Ca này đã có đơn xin đến trễ, hãy rút đơn cũ nếu muốn đổi giờ', 'LATE_EXISTS');
    throw err;
  }
  const what = `${await nameOfUser(actor.id)} xin đến lúc ${hhmm(arrive)}, trễ ${fmtLate(minutes)} (${label(r)}) – "${reason}".`;
  await tellManagers(
    r, 'outgoing', `${urgent ? 'Báo gấp: ' : ''}${needsApproval ? 'Xin đến trễ chờ duyệt' : 'Có người xin đến trễ'}`,
    `${what} ${needsApproval ? `Trễ hơn ${LATE_MAX_MINUTES / 60} tiếng nên cần bạn duyệt.` : 'Hãy xếp người ca trước ở lại hỗ trợ.'}`,
  );
  changed();
  return getMyLate(actor, now);
}

/** POST /roster/late/:id/cancel: rút đơn (trước giờ vào ca) → đi làm đúng giờ, báo người ở lại + quản lý. */
export async function cancelLate(id, actor, now = new Date()) {
  assertEmployee(actor);
  const r = await LateRequest.findOneAndUpdate({ _id: id, userId: actor.id, open: true, startAt: { $gt: now } }, { $set: { status: 'CANCELLED', open: false } }).lean();
  if (!r) {
    if (!(await LateRequest.exists({ _id: id, userId: actor.id }))) throw new AppError('NOT_FOUND', 'Không tìm thấy đơn xin đến trễ');
    throw invalid('Ca đã bắt đầu hoặc đơn đã được xử lý, không rút được nữa', 'LATE_CLOSED');
  }
  if (r.cover) await tellCoverFree(r);
  await tellManagers(r, 'outgoing', 'Đã rút đơn xin đến trễ', `${await nameOfUser(actor.id)} sẽ đến đúng giờ ${label(r)}. Không cần người ở lại hỗ trợ.`);
  changed();
  return getMyLate(actor, now);
}

// ---------------- Quản lý / chủ quán (shift.manage) ----------------

/** Người ca trước có thể ở lại tới khi người xin trễ đến: ca kết thúc quanh giờ đó, chưa tan ca, không vướng ca khác. Cùng vị trí xếp trước. */
async function candidatesOf(r, actorId, now) {
  const start = new Date(r.startAt);
  const near = await Shift.find({ scheduledBy: { $ne: null }, startAt: { $gt: new Date(start - DAY), $lt: new Date(r.arriveAt) } }).lean();
  const late = near.find((s) => same(s._id, r.shiftId));
  const pos = positionOf(late, r.userId)?.positionId;
  const before = near.filter((s) => !same(s._id, r.shiftId) && s.plannedEndAt && startOf(s) < start && s.plannedEndAt >= start - NEAR_END_MS && s.plannedEndAt < r.arriveAt);
  const pairs = before
    .flatMap((s) => (s.staffIds ?? []).map((userId) => ({ s, userId })))
    .filter(({ s, userId }) => !same(userId, r.userId) && !same(userId, actorId) && !near.some((o) => !same(o._id, s._id) && has(o, userId) && startOf(o) < r.arriveAt && endOf(o) > s.plannedEndAt));
  if (!pairs.length) return [];
  const [users, atts] = await Promise.all([
    User.find({ _id: { $in: pairs.map((p) => p.userId) }, ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }, { fullName: 1 }).lean(),
    Attendance.find({ shiftId: { $in: before.map((s) => s._id) } }, { userId: 1, shiftId: 1, status: 1 }).lean(),
  ]);
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  // Đã tan ca, hoặc hết ca mà không thấy vào ca → không còn ở quán
  const gone = ({ s, userId }) => {
    const mine = atts.filter((a) => same(a.userId, userId) && same(a.shiftId, s._id));
    return !mine.some((a) => a.status === 'OPEN') && (mine.length > 0 || now >= s.plannedEndAt);
  };
  return pairs
    .filter((p) => nameOf.has(String(p.userId)) && !gone(p))
    .map(({ s, userId }) => ({ user: { id: String(userId), fullName: nameOf.get(String(userId)) ?? null }, shift: briefShift(s, userId), samePosition: !!pos && same(positionOf(s, userId)?.positionId, pos) }))
    .sort((a, b) => Number(b.samePosition) - Number(a.samePosition) || (a.user.fullName ?? '').localeCompare(b.user.fullName ?? '', 'vi'));
}

/** GET /roster/late/review: đơn đang theo dõi (chờ duyệt, cần xếp người, đã xếp nhưng chưa đến), ca gần nhất trước. */
export async function listLateReviews(actor, now = new Date()) {
  await refreshLate(now);
  const rows = await LateRequest.find({ open: true }).sort({ startAt: 1 }).limit(100).lean();
  const live = rows.filter((r) => now < lateEnd(r));
  const list = await toDTOs(live, actor.id);
  return Promise.all(list.map(async (dto, i) => ({ ...dto, candidates: dto.status === 'APPROVED' && !dto.mine ? await candidatesOf(live[i], actor.id, now) : [] })));
}

async function findOpen(id, status, actor, now) {
  await refreshLate(now);
  const r = await LateRequest.findById(id).lean();
  if (!r) throw new AppError('NOT_FOUND', 'Không tìm thấy đơn xin đến trễ');
  if (same(r.userId, actor.id)) throw new AppError('FORBIDDEN', 'Đây là đơn của bạn, cần chủ quán hoặc quản lý khác xử lý');
  if (!r.open || r.status !== status) throw invalid(r.arrivedAt ? 'Nhân viên đã vào ca rồi' : 'Đơn đã được xử lý', 'ALREADY_REVIEWED');
  return r;
}
async function move(r, set, ctx, action, after) {
  const res = await LateRequest.updateOne({ _id: r._id, open: true, status: r.status, 'cover.userId': r.cover?.userId ?? null }, { $set: set });
  if (!res.modifiedCount) throw invalid('Đơn vừa được người khác xử lý, hãy tải lại', 'ALREADY_REVIEWED');
  await AuditLog.create({
    actorId: ctx.actor.id, action, entityType: 'LateRequest', entityId: r._id,
    before: { status: r.status, cover: r.cover ? String(r.cover.userId) : null }, after, requestId: ctx.requestId ?? null,
  });
}

/** POST /roster/late/:id/approve: duyệt đơn trễ hơn 2 tiếng → có phép, sau đó xếp người ở lại. */
export async function approveLate(id, { note }, ctx, now = new Date()) {
  const r = await findOpen(id, 'PENDING', ctx.actor, now);
  await move(r, { status: 'APPROVED', reviewedBy: ctx.actor.id, reviewedAt: now, reviewNote: note || null }, ctx, 'LATE_REQUEST_APPROVE', { status: 'APPROVED' });
  await tell(r.userId, r, 'Đơn xin đến trễ đã được duyệt', `Bạn được đến lúc ${hhmm(r.arriveAt)}: ${label(r)}.${note ? ` Ghi chú: ${note}` : ''}`);
  changed();
  return listLateReviews(ctx.actor, now);
}

/** POST /roster/late/:id/reject: từ chối đơn trễ hơn 2 tiếng → phải đến đúng giờ. */
export async function rejectLate(id, { note }, ctx, now = new Date()) {
  const r = await findOpen(id, 'PENDING', ctx.actor, now);
  await move(r, { status: 'REJECTED', open: false, reviewedBy: ctx.actor.id, reviewedAt: now, reviewNote: note }, ctx, 'LATE_REQUEST_REJECT', { status: 'REJECTED', note });
  await tell(r.userId, r, 'Đơn xin đến trễ không được duyệt', `Lý do: ${note}. Bạn đi làm đúng giờ: ${label(r)}.`);
  changed();
  return listLateReviews(ctx.actor, now);
}

/** POST /roster/late/:id/cover: chọn (hoặc đổi) người ca trước ở lại. Người đó chỉ nhận thông báo, không phải xác nhận. */
export async function assignCover(id, { userId, shiftId }, ctx, now = new Date()) {
  const r = await findOpen(id, 'APPROVED', ctx.actor, now);
  if (r.cover && same(r.cover.userId, userId)) return listLateReviews(ctx.actor, now);
  const pick = (await candidatesOf(r, ctx.actor.id, now)).find((c) => c.user.id === userId && c.shift.id === shiftId);
  if (!pick) throw invalid('Người này không ở lại hỗ trợ được (đã tan ca hoặc vướng ca khác), hãy chọn người khác', 'COVER_NOT_AVAILABLE');
  const cover = { userId: new mongoose.Types.ObjectId(userId), shiftId: new mongoose.Types.ObjectId(shiftId), assignedBy: ctx.actor.id, assignedAt: now };
  await move(r, { cover, settledAt: null, settleNote: null }, ctx, 'LATE_COVER_ASSIGN', { cover: userId });
  const who = await nameOfUser(r.userId);
  if (r.cover) await tell(r.cover.userId, r, 'Không cần ở lại hỗ trợ nữa', `Quản lý đã xếp người khác ở lại thay ${who}. Bạn tan ca đúng giờ như lịch.`);
  await tell(
    userId, r, `Ở lại hỗ trợ tới ${hhmm(r.arriveAt)}`,
    `${who} đến trễ, bạn ở lại hỗ trợ ${label(r)} tới khoảng ${hhmm(r.arriveAt)}. Khi ${who} vào ca, bạn dọn dẹp rồi bấm "Tan ca". Giờ ở lại được tính công (thêm tối đa ${PAY_GRACE_MINUTES} phút dọn dẹp), không cần xin tăng ca.`,
  );
  const coverName = pick.user.fullName ?? 'Nhân viên ca trước';
  await tell(r.userId, r, 'Đã có người hỗ trợ', `${coverName} ở lại hỗ trợ tới khi bạn đến. Nhớ vào ca trước ${hhmm(r.arriveAt)}.`);
  await tellManagers(r, 'incoming', 'Đã xếp người ở lại hỗ trợ', `${coverName} ở lại thay ${who} tới ${hhmm(r.arriveAt)} (${label(r)}).`, ctx.actor.id);
  changed();
  return listLateReviews(ctx.actor, now);
}

/** POST /roster/late/:id/escalate: ca trước không có ai ở lại được → chuyển quản lý của ca này sắp xếp. */
export async function escalateLate(id, { note }, ctx, now = new Date()) {
  const r = await findOpen(id, 'APPROVED', ctx.actor, now);
  if (r.escalatedAt) throw invalid('Đơn này đã chuyển cho quản lý ca sau rồi', 'ALREADY_ESCALATED');
  await move(r, { escalatedAt: now, escalateNote: note || null }, ctx, 'LATE_ESCALATE', { escalated: true });
  await tellManagers(
    r, 'incoming', `${r.urgent ? 'Báo gấp: ' : ''}Cần bạn sắp xếp người thay`,
    `${await nameOfUser(r.userId)} đến lúc ${hhmm(r.arriveAt)} (${label(r)}), ca trước không có ai ở lại được.${note ? ` Ghi chú: ${note}.` : ''} Hãy sắp xếp trong ca của bạn.`, ctx.actor.id,
  );
  changed();
  return listLateReviews(ctx.actor, now);
}

/** POST /roster/late/:id/settle: quản lý tự sắp xếp trong ca / chấp nhận thiếu người, không cần ai ở lại. */
export async function settleLate(id, { note }, ctx, now = new Date()) {
  const r = await findOpen(id, 'APPROVED', ctx.actor, now);
  await move(r, { settledAt: now, settleNote: note || null, cover: null }, ctx, 'LATE_SETTLE', { settled: true });
  if (r.cover) await tell(r.cover.userId, r, 'Không cần ở lại hỗ trợ nữa', 'Quản lý đã tự sắp xếp trong ca sau. Bạn tan ca đúng giờ như lịch.');
  changed();
  return listLateReviews(ctx.actor, now);
}

/** Mỗi 5 phút, từng quán: báo quản lý khi quá giờ xin mà chưa đến, đóng đơn quá hạn. Không chạy khi test. */
export function startLateRequestJob() {
  const tick = () => forEachStore(() => refreshLate()).catch((err) => console.error('[xin đến trễ] Lỗi:', err?.message ?? err));
  const timer = setInterval(tick, JOB_MS);
  timer.unref();
  setTimeout(tick, 40 * 1000).unref();
  return timer;
}
