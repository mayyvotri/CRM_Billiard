import { Attendance } from '../models/Attendance.js';
import { AuditLog } from '../models/AuditLog.js';
import { Penalty } from '../models/Penalty.js';
import { User } from '../models/User.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { AppError } from '../utils/AppError.js';
import { currentStoreId, storeFilter } from '../utils/tenant.js';
import { mayEnd, reviewersOf } from './attendance.service.js';
import { notifySafe } from './notification.service.js';
import { payrollLock, withOpenPayroll } from './payroll.service.js';

// Phạt nhân viên (31/12/2026, shift.manage).
// - Có hiệu lực ngay, tự trừ vào lương tháng của ngày vi phạm. Báo người bị phạt + chủ quán + các quản lý khác.
// - Quản lý chỉ phạt nhân viên thường; phạt quản lý là việc của chủ quán; không ai tự phạt mình (mayEnd, cùng luật với bỏ ca).
// - Sửa / huỷ được tới khi chốt lương (withOpenPayroll). Huỷ thì giữ lại bản ghi.
// - Cùng người cùng ngày đã có khoản phạt (kể cả bỏ ca) → 409 ALREADY_FINED, gửi lại với confirm: true mới phạt thêm.

const USER_FIELDS = { fullName: 1, role: 1, permissions: 1, revokedPermissions: 1, staffType: 1 };
const vnDate = (t) => new Date(new Date(t).getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
const vnd = (n) => `${n.toLocaleString('vi-VN')}đ`;
const dm = (date) => `${date.slice(8)}/${date.slice(5, 7)}`;
const iso = (d) => (d ? new Date(d).toISOString() : null);
const monthRange = (m) => ({ $gte: `${m}-01`, $lte: `${m}-31` });
/** Tài khoản phạt được: nhân viên đang hoạt động, trừ tài khoản quầy (máy dùng chung). */
const staffFilter = () => ({ ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } });

/** GET /attendance/penalties?month= : các khoản phạt trong tháng (cả khoản đã huỷ) + những người mà người đang xem được phạt. */
export async function listPenalties({ month } = {}, actor, now = new Date()) {
  const m = month ?? vnDate(now).slice(0, 7);
  const [rows, staff, lock] = await Promise.all([
    Penalty.find({ date: monthRange(m) }).sort({ date: -1, createdAt: -1 }).lean(),
    User.find(staffFilter(), USER_FIELDS).sort({ fullName: 1 }).lean(),
    payrollLock(m, actor, now),
  ]);
  const users = await User.find({ ...storeFilter(), _id: { $in: rows.flatMap((r) => [r.userId, r.createdBy, r.editedBy, r.cancelledBy]).filter(Boolean) } }, USER_FIELDS).lean();
  const userOf = new Map(users.map((u) => [String(u._id), u]));
  const name = (id) => userOf.get(String(id))?.fullName ?? null;
  const idOf = (id) => (id ? String(id) : null); // để hiện ảnh đại diện
  return {
    month: m,
    lock,
    staff: staff.filter((u) => mayEnd(actor, u)).map((u) => ({ id: String(u._id), fullName: u.fullName ?? null })),
    items: rows.map((r) => ({
      id: String(r._id),
      staff: { id: String(r.userId), fullName: name(r.userId) },
      date: r.date, amount: r.amount, reason: r.reason,
      createdById: idOf(r.createdBy), editedById: idOf(r.editedBy), cancelledById: idOf(r.cancelledBy),
      createdBy: name(r.createdBy), createdAt: iso(r.createdAt),
      editedBy: name(r.editedBy), editedAt: iso(r.editedAt),
      cancelledBy: name(r.cancelledBy), cancelledAt: iso(r.cancelledAt),
      canEdit: !lock && !r.cancelledAt && !!userOf.get(String(r.userId)) && mayEnd(actor, userOf.get(String(r.userId))),
    })),
  };
}

function assertMayFine(actor, user) {
  if (mayEnd(actor, user)) return;
  const self = String(user._id) === String(actor.id);
  throw new AppError('FORBIDDEN', self ? 'Không tự làm với khoản phạt của mình' : 'Khoản phạt của quản lý do chủ quán xử lý', [{ reason: self ? 'OWN_PENALTY' : 'MANAGER_PENALTY' }]);
}

/** POST /attendance/penalties */
export async function createPenalty({ userId, date, amount, reason, confirm = false }, ctx, now = new Date()) {
  const user = await User.findOne({ ...staffFilter(), _id: userId }, USER_FIELDS).lean();
  if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  assertMayFine(ctx.actor, user);
  const today = vnDate(now);
  const day = date ?? today;
  const [y, mo] = today.split('-').map(Number);
  if (day > today || day < new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 10)) {
    throw new AppError('VALIDATION_ERROR', 'Ngày vi phạm từ đầu tháng trước tới hôm nay', [{ field: 'body.date', reason: 'DATE_INVALID' }]);
  }
  const created = await withOpenPayroll(day.slice(0, 7), ctx.actor, now, async (session) => {
    if (!confirm) {
      // Kiểm tra trong transaction (đã khoá bảng lương tháng): bấm 2 lần liền không thành 2 khoản
      const walkouts = await Attendance.find({ userId, workDate: day, walkout: { $exists: true }, 'walkout.penalty': { $ne: 0 } }, { walkout: 1 }).session(session).lean();
      const fines = await Penalty.find({ userId, date: day, cancelledAt: null }).session(session).lean();
      const had = [
        ...walkouts.map((a) => (a.walkout.penalty == null ? 'bỏ ca (chờ định mức phạt)' : `bỏ ca ${vnd(a.walkout.penalty)}`)),
        ...fines.map((f) => `${vnd(f.amount)} (${f.reason})`),
      ];
      if (had.length) throw new AppError('INVALID_STATE', `${user.fullName ?? 'Nhân viên'} đã bị phạt ngày ${dm(day)}: ${had.join(', ')}. Bạn vẫn muốn phạt thêm?`, [{ reason: 'ALREADY_FINED' }]);
    }
    const [p] = await Penalty.create([{ userId, date: day, amount, reason, createdBy: ctx.actor.id }], { session });
    await AuditLog.create([{ actorId: ctx.actor.id, action: 'STAFF_PENALTY_CREATE', entityType: 'Penalty', entityId: p._id, before: null, after: { userId: String(userId), date: day, amount }, requestId: ctx.requestId ?? null }], { session });
    return p;
  });
  const actor = await User.findById(ctx.actor.id, { fullName: 1 }).lean();
  const byName = actor?.fullName ?? 'Quản lý';
  const ref = { referenceType: 'PENALTY', referenceId: created._id };
  await notifySafe(userId, { type: 'SYSTEM', title: `Bạn bị phạt ${vnd(amount)}`, message: `Ngày ${dm(day)}. Lý do: ${reason}. Người phạt: ${byName}. Trừ vào lương tháng ${Number(day.slice(5, 7))}.`, ...ref });
  for (const r of await reviewersOf(ctx.actor.id)) {
    if (String(r._id) === String(userId)) continue;
    await notifySafe(r._id, { type: 'APPROVAL', title: 'Nhân viên bị phạt', message: `${byName} phạt ${user.fullName ?? 'nhân viên'} ${vnd(amount)}, ngày ${dm(day)}. Lý do: ${reason}.`, ...ref });
  }
  return done(day, ctx, now);
}

async function loadPenalty(id, ctx) {
  const p = await Penalty.findById(id).lean();
  const user = p && (await User.findOne({ ...storeFilter(), _id: p.userId }, USER_FIELDS).lean());
  if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy khoản phạt');
  assertMayFine(ctx.actor, user);
  if (p.cancelledAt) throw alreadyCancelled();
  return p;
}
const alreadyCancelled = () => new AppError('INVALID_STATE', 'Khoản phạt này đã huỷ', [{ reason: 'ALREADY_CANCELLED' }]);
async function change(p, set, action, after, ctx, now) {
  await withOpenPayroll(p.date.slice(0, 7), ctx.actor, now, async (session) => {
    const old = await Penalty.findOneAndUpdate({ _id: p._id, cancelledAt: null }, { $set: set }, { session, returnDocument: 'before', runValidators: true }).lean();
    if (!old) throw alreadyCancelled();
    await AuditLog.create([{ actorId: ctx.actor.id, action, entityType: 'Penalty', entityId: p._id, before: { amount: old.amount }, after, requestId: ctx.requestId ?? null }], { session });
  });
}
function done(date, ctx, now) {
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: date });
  return listPenalties({ month: date.slice(0, 7) }, ctx.actor, now);
}

/** PUT /attendance/penalties/:id : sửa số tiền, lý do. Nhầm người / nhầm ngày thì huỷ rồi phạt lại. */
export async function updatePenalty(id, { amount, reason }, ctx, now = new Date()) {
  const p = await loadPenalty(id, ctx);
  if (amount === p.amount && reason === p.reason) return listPenalties({ month: p.date.slice(0, 7) }, ctx.actor, now);
  await change(p, { amount, reason, editedBy: ctx.actor.id, editedAt: now }, 'STAFF_PENALTY_UPDATE', { amount }, ctx, now);
  await notifySafe(p.userId, { type: 'SYSTEM', title: 'Khoản phạt đã được sửa', message: `Ngày ${dm(p.date)}: ${amount === p.amount ? vnd(amount) : `từ ${vnd(p.amount)} thành ${vnd(amount)}`}. Lý do: ${reason}.`, referenceType: 'PENALTY', referenceId: p._id });
  return done(p.date, ctx, now);
}

/** DELETE /attendance/penalties/:id : huỷ khoản phạt, thôi trừ lương; bản ghi vẫn giữ. */
export async function cancelPenalty(id, ctx, now = new Date()) {
  const p = await loadPenalty(id, ctx);
  await change(p, { cancelledBy: ctx.actor.id, cancelledAt: now }, 'STAFF_PENALTY_CANCEL', { cancelled: true }, ctx, now);
  await notifySafe(p.userId, { type: 'SYSTEM', title: 'Đã huỷ khoản phạt', message: `Khoản phạt ${vnd(p.amount)} ngày ${dm(p.date)} đã được huỷ, không trừ vào lương.`, referenceType: 'PENALTY', referenceId: p._id });
  return done(p.date, ctx, now);
}
