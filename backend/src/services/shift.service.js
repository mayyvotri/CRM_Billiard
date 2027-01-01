import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { Invoice, PAID_STATUSES } from '../models/Invoice.js';
import { Shift } from '../models/Shift.js';
import { User } from '../models/User.js';
import { currentStoreId, storeFilter } from '../utils/tenant.js';
import { AppError } from '../utils/AppError.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { notifySafe } from './notification.service.js';
import { isShiftManager } from '../utils/permissions.js';
import { doubleShiftError, managerNoShift, sameDayShifts, SELF_DOUBLE_MESSAGE, slotLabel } from './roster.service.js';

// UC-70 Quản lý ca làm việc + UC-B03 Kết ca & bàn giao tiền (M36 nút F4, lịch ca tuần).
// - Boss (shift.manage) xếp ca SCHEDULED cho nhân viên.
// - Nhân viên mở ca: nhận ca SCHEDULED của mình gần nhất trong ngày, không có thì tạo ca mới. Tối đa 1 ca OPEN / người.
// - Hóa đơn tạo khi đang mở ca được gắn shiftId (module hóa đơn) → kết ca tổng hợp theo shiftId.
// - Kết ca: còn HĐ lưu tạm → 409 PENDING_INVOICES trừ khi force = true (TC-M36-18); lưu tổng kết + chênh lệch tiền mặt.

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
export const DEFAULT_SHIFT_HOURS = 8;
const iso = (d) => (d ? new Date(d).toISOString() : null);
const vnDate = (t) => new Date(t.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
const vnHour = (t) => new Date(t.getTime() + VN_OFFSET_MS).getUTCHours();
export const defaultShiftName = (t) => {
  const h = vnHour(t);
  return h < 12 ? 'Ca sáng' : h < 17 ? 'Ca chiều' : 'Ca tối';
};

async function nextShiftCode(at) {
  const day = vnDate(at).replaceAll('-', '');
  const c = await mongoose.connection.db.collection('counters').findOneAndUpdate({ _id: `shift-${day}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return `CA-${day}-${String(c.seq).padStart(2, '0')}`;
}

/** Vị trí của 1 người trong ca lịch tuần (ca xếp tay không có vị trí → bỏ trường). */
function positionOf(s, userId) {
  const a = (s.assignments ?? []).find((x) => x.userId.toString() === userId);
  const slot = a && (s.slots ?? []).find((x) => x.positionId.toString() === a.positionId.toString());
  return slot ? { positionName: slot.positionName } : {};
}

export function toShiftDTO(s, staffById = new Map()) {
  return {
    id: s._id.toString(),
    code: s.code ?? null,
    name: s.name,
    shiftDate: s.shiftDate,
    status: s.status,
    startAt: iso(s.startAt),
    plannedStartAt: iso(s.plannedStartAt),
    plannedEndAt: iso(s.plannedEndAt),
    endAt: iso(s.endAt),
    staff: (s.staffIds ?? []).map((id) => ({ id: id.toString(), fullName: staffById.get(id.toString()) ?? null, ...positionOf(s, id.toString()) })),
    closingSummary: s.closingSummary ?? null,
  };
}

async function staffNames(shifts) {
  const ids = [...new Set(shifts.flatMap((s) => (s.staffIds ?? []).map((x) => x.toString())))];
  if (!ids.length) return new Map();
  const users = await User.find({ _id: { $in: ids } }, { fullName: 1 }).lean();
  return new Map(users.map((u) => [u._id.toString(), u.fullName]));
}

/** Ca OPEN của nhân viên (hoặc null) – dùng chung cho module hóa đơn (gắn shiftId). */
export function findOpenShift(staffId, session = null) {
  return Shift.findOne({ status: 'OPEN', staffIds: staffId }).sort({ startAt: -1 }).session(session);
}

// ---------------- Tổng kết ca ----------------

/** Tổng thu theo phương thức của các HĐ đã thanh toán gắn ca, trừ phần đã hoàn (TC-M15-07, TC-B03-01). */
export async function computeShiftSummary(shift) {
  const [paid, pending] = await Promise.all([
    Invoice.find({ shiftId: shift._id, status: { $in: PAID_STATUSES } }, { totalAmount: 1, refundedAmount: 1, paymentMethod: 1 }).lean(),
    Invoice.find({ status: 'PENDING', earnQr: null, $or: [{ shiftId: shift._id }, { staffId: { $in: shift.staffIds } }] }, { invoiceCode: 1, tableCode: 1, totalAmount: 1 }).lean(),
  ]);
  const sum = { invoiceCount: paid.length, totalRevenue: 0, cash: 0, transfer: 0, card: 0, other: 0 };
  for (const inv of paid) {
    const net = (inv.totalAmount ?? 0) - (inv.refundedAmount ?? 0);
    sum.totalRevenue += net;
    if (inv.paymentMethod === 'CASH') sum.cash += net;
    else if (inv.paymentMethod === 'TRANSFER') sum.transfer += net;
    else if (inv.paymentMethod === 'CARD') sum.card += net;
    else sum.other += net;
  }
  return {
    ...sum,
    pendingInvoices: pending.map((p) => ({ id: p._id.toString(), invoiceCode: p.invoiceCode, tableCode: p.tableCode ?? null, totalAmount: p.totalAmount ?? 0 })),
  };
}

function assertMember(shift, actor) {
  const member = shift.staffIds.some((id) => id.toString() === actor.id);
  if (!member && !actor.permissions.has('shift.manage')) throw new AppError('NOT_FOUND', 'Không tìm thấy ca làm việc');
}

async function findShiftOr404(id) {
  const s = await Shift.findById(id);
  if (!s) throw new AppError('NOT_FOUND', 'Không tìm thấy ca làm việc');
  return s;
}

// ---------------- Nhân viên ----------------

/** GET /shifts/current: ca đang mở của tôi + tổng kết tạm (null nếu chưa mở ca). */
export async function getCurrentShift(actor, now = new Date()) {
  const s = await findOpenShift(actor.id);
  if (!s) return { shift: null, summary: null };
  const names = await staffNames([s]);
  return {
    shift: { ...toShiftDTO(s, names), workedMinutes: Math.max(0, Math.floor((now - s.startAt) / 60000)) },
    summary: await computeShiftSummary(s),
  };
}

/** POST /shifts/open: mở ca. Đã có ca mở → 409 SHIFT_ALREADY_OPEN. */
export async function openShift(actor, { name } = {}, { requestId } = {}, now = new Date()) {
  const existing = await findOpenShift(actor.id);
  if (existing) {
    throw new AppError('INVALID_STATE', 'Bạn đang có ca làm việc chưa kết thúc', [{ reason: 'SHIFT_ALREADY_OPEN', shiftId: existing._id.toString() }]);
  }
  const staffId = new mongoose.Types.ObjectId(actor.id);
  // Nhận ca Boss đã xếp: SCHEDULED của tôi, bắt đầu trong khoảng −4h … +2h quanh hiện tại
  let shift = await Shift.findOneAndUpdate(
    { status: 'SCHEDULED', staffIds: staffId, startAt: { $gte: new Date(now - 4 * HOUR), $lte: new Date(now.getTime() + 2 * HOUR) } },
    { $set: { status: 'OPEN', startAt: now, openedBy: staffId } },
    { sort: { startAt: 1 }, returnDocument: 'after' },
  );
  if (!shift) {
    shift = await Shift.create({
      code: await nextShiftCode(now),
      shiftDate: vnDate(now),
      name: name || defaultShiftName(now),
      startAt: now,
      plannedEndAt: new Date(now.getTime() + DEFAULT_SHIFT_HOURS * HOUR),
      staffIds: [staffId],
      openedBy: staffId,
      status: 'OPEN',
    });
  }
  await AuditLog.create({ actorId: actor.id, action: 'SHIFT_OPEN', entityType: 'Shift', entityId: shift._id, after: { code: shift.code, name: shift.name }, requestId });
  return getCurrentShift(actor, now);
}

/** GET /shifts/:id/summary: xem trước tổng kết trước khi kết ca. */
export async function getShiftSummary(id, actor) {
  const s = await findShiftOr404(id);
  assertMember(s, actor);
  return { shift: toShiftDTO(s, await staffNames([s])), summary: s.status === 'CLOSED' && s.closingSummary ? s.closingSummary : await computeShiftSummary(s) };
}

/** POST /shifts/:id/close: kết ca & bàn giao (UC-B03). */
export async function closeShift(id, { countedCash, note, force }, { actor, requestId }, now = new Date()) {
  const s = await findShiftOr404(id);
  assertMember(s, actor);
  if (s.status !== 'OPEN') throw new AppError('INVALID_STATE', 'Ca này không ở trạng thái đang mở', [{ reason: 'SHIFT_NOT_OPEN', status: s.status }]);
  const summary = await computeShiftSummary(s);
  if (summary.pendingInvoices.length && !force) {
    throw new AppError('INVALID_STATE', `Còn ${summary.pendingInvoices.length} hóa đơn đang lưu tạm, xử lý hoặc xác nhận vẫn kết ca`, [
      { reason: 'PENDING_INVOICES', count: summary.pendingInvoices.length, invoices: summary.pendingInvoices },
    ]);
  }
  const closingSummary = {
    invoiceCount: summary.invoiceCount,
    totalRevenue: summary.totalRevenue,
    cash: summary.cash,
    transfer: summary.transfer,
    card: summary.card,
    other: summary.other,
    countedCash,
    cashDifference: countedCash - summary.cash,
    pendingInvoices: summary.pendingInvoices.length,
    note: note ?? '',
  };
  // Cập nhật có điều kiện: 2 lần bấm kết ca chỉ 1 lần thành công
  const closed = await Shift.findOneAndUpdate(
    { _id: s._id, status: 'OPEN' },
    { $set: { status: 'CLOSED', endAt: now, closedBy: actor.id, closingSummary } },
    { returnDocument: 'after' },
  );
  if (!closed) throw new AppError('INVALID_STATE', 'Ca đã được kết trước đó', [{ reason: 'SHIFT_NOT_OPEN' }]);
  await AuditLog.create({ actorId: actor.id, action: 'SHIFT_CLOSE', entityType: 'Shift', entityId: s._id, before: { status: 'OPEN' }, after: { status: 'CLOSED', ...closingSummary }, reason: note || null, requestId });
  return toShiftDTO(closed, await staffNames([closed]));
}

/** Đầu tuần (Thứ 2 00:00 giờ VN) chứa ngày YYYY-MM-DD */
function weekStartOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  const dow = (d.getUTCDay() + 6) % 7; // 0 = Thứ 2
  return new Date(d.getTime() - dow * DAY - VN_OFFSET_MS);
}

/** GET /shifts/my-week?date=: lịch ca của tôi trong tuần (Thứ 2 → CN, giờ VN), kèm tên người làm cùng ca. */
export async function getMyWeek(actor, { date }, now = new Date()) {
  if (!['STAFF', 'BOSS'].includes(actor.role)) throw new AppError('FORBIDDEN', 'Chức năng này chỉ dành cho nhân viên');
  const from = weekStartOf(date ?? vnDate(now));
  const to = new Date(from.getTime() + 7 * DAY);
  const shifts = await Shift.find({ staffIds: new mongoose.Types.ObjectId(actor.id), startAt: { $gte: from, $lt: to } }).sort({ startAt: 1 }).lean();
  const names = await staffNames(shifts);
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = vnDate(new Date(from.getTime() + i * DAY));
    const list = shifts.filter((s) => vnDate(s.startAt) === day);
    return { date: day, isToday: day === vnDate(now), shifts: list.map((s) => toShiftDTO(s, names)) };
  });
  // Tổng giờ: ca đã kết theo giờ thực; ca đang mở / đã xếp theo giờ dự kiến
  const minutes = shifts.reduce((m, s) => {
    const end = s.endAt ?? s.plannedEndAt ?? new Date(s.startAt.getTime() + DEFAULT_SHIFT_HOURS * HOUR);
    return m + Math.max(0, Math.round((end - s.startAt) / 60000));
  }, 0);
  return { weekStart: vnDate(from), weekEnd: vnDate(new Date(to.getTime() - 1)), totalMinutes: minutes, days };
}

// ---------------- Boss: xếp ca ----------------

/** Báo nhân viên trong ca khi quản lý xếp / huỷ ca (trừ chính người thao tác). Ca đã kết thúc thì không báo. */
async function tellStaff(shift, actor, title, text, now = new Date()) {
  emitToStoreStaff(currentStoreId(), 'roster:changed', { shiftId: String(shift._id) });
  const end = shift.plannedEndAt ?? new Date(new Date(shift.startAt).getTime() + DEFAULT_SHIFT_HOURS * HOUR);
  if (end <= now) return;
  const plain = shift.toObject?.() ?? shift;
  for (const id of plain.staffIds ?? []) {
    if (String(id) === String(actor.id)) continue;
    const label = slotLabel(plain, positionOf(plain, String(id)).positionName ?? 'nhân viên');
    await notifySafe(id, { type: 'SYSTEM', title, message: text(label), referenceType: 'WORK_SHIFT', referenceId: plain._id });
  }
}

/** GET /shifts?from&to&status: danh sách ca (shift.manage). */
export async function listShifts({ from, to, status }) {
  const filter = {};
  if (from || to) filter.startAt = { ...(from ? { $gte: new Date(from) } : {}), ...(to ? { $lt: new Date(to) } : {}) };
  if (status) filter.status = status;
  const shifts = await Shift.find(filter).sort({ startAt: -1 }).limit(200).lean();
  const names = await staffNames(shifts);
  return shifts.map((s) => toShiftDTO(s, names));
}

/** POST /shifts: Boss xếp ca cho nhân viên (UC-70, TC-70-01). */
export async function scheduleShift({ name, startAt, plannedEndAt, staffIds, allowDouble = false }, { actor, requestId }) {
  const start = new Date(startAt);
  const end = new Date(plannedEndAt);
  if (end <= start) throw new AppError('VALIDATION_ERROR', 'Giờ kết thúc phải sau giờ bắt đầu', [{ field: 'body.plannedEndAt', message: 'Giờ kết thúc phải sau giờ bắt đầu' }]);
  const users = await User.find({ _id: { $in: staffIds }, role: { $in: ['STAFF', 'BOSS'] }, ...storeFilter() }, { role: 1, fullName: 1, staffType: 1, permissions: 1, revokedPermissions: 1 }).lean();
  if (users.length !== new Set(staffIds).size) throw new AppError('VALIDATION_ERROR', 'Có nhân viên không hợp lệ', [{ field: 'body.staffIds', message: 'Có nhân viên không tồn tại' }]);
  const boss = users.find(isShiftManager);
  if (boss) throw managerNoShift(boss.fullName);
  // Mỗi nhân viên 1 ca / ngày: xếp ca thứ 2 phải xác nhận; quản lý không tự xếp ca thứ 2 cho mình
  const doubles = [];
  for (const u of users) if (u.role === 'STAFF' && (await sameDayShifts(u._id, vnDate(start))).length) doubles.push(u);
  if (doubles.some((u) => String(u._id) === String(actor.id))) throw new AppError('FORBIDDEN', SELF_DOUBLE_MESSAGE);
  if (doubles.length && !allowDouble) throw doubleShiftError(`${doubles.map((u) => u.fullName).join(', ')} đã có ca trong ngày này. Xác nhận nếu vẫn muốn xếp ca thứ 2`);
  const s = await Shift.create({
    code: await nextShiftCode(start),
    shiftDate: vnDate(start),
    name,
    startAt: start,
    plannedStartAt: start,
    plannedEndAt: end,
    staffIds,
    scheduledBy: actor.id,
    status: 'SCHEDULED',
  });
  await AuditLog.create({ actorId: actor.id, action: 'SHIFT_SCHEDULE', entityType: 'Shift', entityId: s._id, after: { code: s.code, name, startAt: iso(start), plannedEndAt: iso(end), staffCount: staffIds.length, ...(doubles.length ? { doubleShift: doubles.length } : {}) }, requestId });
  await tellStaff(s, actor, 'Bạn được xếp thêm ca', (label) => `Quản lý đã xếp bạn vào ${label}. Xem trong Lịch làm việc.`);
  return toShiftDTO(s, await staffNames([s]));
}

/** DELETE /shifts/:id: huỷ ca đã xếp (chỉ SCHEDULED). */
export async function cancelScheduledShift(id, { actor, requestId }) {
  const s = await Shift.findOneAndDelete({ _id: id, status: 'SCHEDULED' });
  if (!s) {
    const exists = await Shift.exists({ _id: id });
    if (!exists) throw new AppError('NOT_FOUND', 'Không tìm thấy ca làm việc');
    throw new AppError('INVALID_STATE', 'Chỉ huỷ được ca chưa mở', [{ reason: 'SHIFT_NOT_SCHEDULED' }]);
  }
  await AuditLog.create({ actorId: actor.id, action: 'SHIFT_CANCEL', entityType: 'Shift', entityId: s._id, before: { code: s.code, name: s.name, startAt: iso(s.startAt) }, requestId });
  await tellStaff(s, actor, 'Ca làm của bạn đã bị huỷ', (label) => `Quản lý đã huỷ ${label}. Thắc mắc hãy hỏi quản lý.`);
  return { id: s._id.toString(), deleted: true };
}
