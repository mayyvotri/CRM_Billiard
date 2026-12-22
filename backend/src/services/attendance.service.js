import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Attendance } from '../models/Attendance.js';
import { Shift } from '../models/Shift.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { User } from '../models/User.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { AppError } from '../utils/AppError.js';
import { currentStoreId, storeFilter } from '../utils/tenant.js';

// Chấm công bằng mã QR đổi liên tục trên máy của quán.
// - Máy của quán (quyền attendance.kiosk) hiện mã; nhân viên quét bằng tài khoản của mình → vào ca / tan ca.
// - Mã = HMAC(quán + khung 30 giây), chấp nhận khung hiện tại và khung liền trước → ảnh chụp mã hết tác dụng sau tối đa 60 giây.
// - Giờ luôn lấy từ máy chủ, không nhận giờ từ client.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const VN_OFFSET_MS = 7 * HOUR;
export const QR_WINDOW_MS = 30 * 1000;
export const LATE_GRACE_MINUTES = 5; // trễ / về sớm trong 5 phút không tính
export const MAX_OPEN_HOURS = 16; // quá 16 giờ chưa tan ca = quên chấm
const EARLY_CHECKIN_HOURS = 2; // được vào ca sớm tối đa 2 giờ mà vẫn tính vào ca đã xếp

const iso = (d) => (d ? new Date(d).toISOString() : null);
const vnDate = (t) => new Date(new Date(t).getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
const diffMinutes = (a, b) => Math.max(0, Math.floor((new Date(a) - new Date(b)) / MINUTE));
const overGrace = (m) => (m > LATE_GRACE_MINUTES ? m : 0);
const plannedStart = (s) => s.plannedStartAt ?? s.startAt;
const isStale = (a, now) => now - a.checkInAt > MAX_OPEN_HOURS * HOUR;

// ---------------- Mã QR ----------------

function signWindow(store, window) {
  return crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET).update(`attendance-qr:${store}:${window}`).digest('base64url');
}

/** GET /attendance/qr: mã đang hiệu lực + còn bao lâu thì đổi. */
export function getQr(now = new Date()) {
  const store = currentStoreId() ?? 'none';
  const window = Math.floor(now.getTime() / QR_WINDOW_MS);
  return { token: `DHCC.${store}.${window}.${signWindow(store, window)}`, refreshInMs: (window + 1) * QR_WINDOW_MS - now.getTime() };
}

function assertQr(token, now) {
  const [prefix, store, win, sig, extra] = token.split('.');
  if (prefix !== 'DHCC' || !store || !/^\d+$/.test(win ?? '') || !sig || extra !== undefined) {
    throw new AppError('VALIDATION_ERROR', 'Đây không phải mã chấm công', [{ reason: 'QR_INVALID' }]);
  }
  const given = Buffer.from(sig);
  const expected = Buffer.from(signWindow(store, win));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    throw new AppError('VALIDATION_ERROR', 'Đây không phải mã chấm công', [{ reason: 'QR_INVALID' }]);
  }
  if (store !== (currentStoreId() ?? 'none')) throw new AppError('VALIDATION_ERROR', 'Mã chấm công này của quán khác', [{ reason: 'QR_OTHER_STORE' }]);
  const age = Math.floor(now.getTime() / QR_WINDOW_MS) - Number(win);
  if (age < 0 || age > 1) throw new AppError('INVALID_STATE', 'Mã đã đổi, hãy quét lại mã đang hiện trên máy của quán', [{ reason: 'QR_EXPIRED' }]);
}

// ---------------- Nhân viên ----------------

// Dữ liệu của chính mình: chỉ cần là nhân viên của quán, không phụ thuộc quyền Boss cấp / thu hồi
function assertEmployee(actor) {
  if (actor.role !== 'STAFF') throw new AppError('FORBIDDEN', 'Chức năng này chỉ dành cho nhân viên');
}

export function toAttendanceDTO(a) {
  return {
    id: a._id.toString(),
    workDate: a.workDate,
    shiftId: a.shiftId?.toString() ?? null,
    shiftName: a.shiftName ?? null,
    plannedStartAt: iso(a.plannedStartAt),
    plannedEndAt: iso(a.plannedEndAt),
    checkInAt: iso(a.checkInAt),
    checkOutAt: iso(a.checkOutAt),
    lateMinutes: a.lateMinutes,
    earlyMinutes: a.earlyMinutes,
    workedMinutes: a.workedMinutes,
    status: a.status,
  };
}

/** Ca Boss đã xếp khớp với giờ vào ca: từ 2 giờ trước giờ bắt đầu tới giờ kết thúc; nhiều ca thì lấy ca gần giờ bắt đầu nhất. */
async function findPlannedShift(userId, now) {
  const near = { $gte: new Date(now - 24 * HOUR), $lte: new Date(now.getTime() + EARLY_CHECKIN_HOURS * HOUR) };
  const shifts = await Shift.find({
    staffIds: userId,
    scheduledBy: { $ne: null },
    plannedEndAt: { $gt: now },
    $or: [{ plannedStartAt: near }, { plannedStartAt: null, startAt: near }],
  }).lean();
  return shifts.sort((a, b) => Math.abs(plannedStart(a) - now) - Math.abs(plannedStart(b) - now))[0] ?? null;
}

const markMissing = (id) => Attendance.updateOne({ _id: id, status: 'OPEN' }, { $set: { status: 'MISSING_OUT' } });

async function checkIn(userId, now) {
  const open = await Attendance.findOne({ userId, status: 'OPEN' });
  if (open && !isStale(open, now)) throw new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
  if (open) await markMissing(open._id);

  const shift = await findPlannedShift(userId, now);
  // Vào lại cùng một ca (ra ngoài giữa ca): không tính trễ lần nữa, bỏ "về sớm" của lượt trước
  const again = shift ? await Attendance.exists({ userId, shiftId: shift._id }) : null;
  let created;
  try {
    created = await Attendance.create({
      userId,
      workDate: shift ? shift.shiftDate : vnDate(now),
      shiftId: shift?._id ?? null,
      shiftName: shift?.name ?? null,
      plannedStartAt: shift ? plannedStart(shift) : null,
      plannedEndAt: shift?.plannedEndAt ?? null,
      checkInAt: now,
      lateMinutes: shift && !again ? overGrace(diffMinutes(now, plannedStart(shift))) : 0,
    });
  } catch (err) {
    if (err?.code === 11000) throw new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
    throw err;
  }
  if (again) await Attendance.updateMany({ userId, shiftId: shift._id, _id: { $ne: created._id } }, { $set: { earlyMinutes: 0 } });
  return created;
}

async function checkOut(userId, now) {
  const open = await Attendance.findOne({ userId, status: 'OPEN' });
  if (!open) throw new AppError('INVALID_STATE', 'Bạn chưa vào ca', [{ reason: 'NOT_CHECKED_IN' }]);
  if (isStale(open, now)) {
    await markMissing(open._id);
    throw new AppError('INVALID_STATE', `Lượt vào ca trước đã quá ${MAX_OPEN_HOURS} giờ, được ghi là quên chấm tan ca. Hãy báo chủ quán.`, [{ reason: 'MISSING_OUT' }]);
  }
  const closed = await Attendance.findOneAndUpdate(
    { _id: open._id, status: 'OPEN' },
    {
      $set: {
        status: 'CLOSED',
        checkOutAt: now,
        workedMinutes: diffMinutes(now, open.checkInAt),
        earlyMinutes: open.plannedEndAt ? overGrace(diffMinutes(open.plannedEndAt, now)) : 0,
      },
    },
    { returnDocument: 'after' },
  );
  if (!closed) throw new AppError('INVALID_STATE', 'Bạn chưa vào ca', [{ reason: 'NOT_CHECKED_IN' }]);
  return closed;
}

/** POST /attendance/scan: vào ca (IN) / tan ca (OUT) bằng mã QR của quán. */
export async function scan(actor, { token, action }, now = new Date()) {
  assertEmployee(actor);
  assertQr(token, now);
  const userId = new mongoose.Types.ObjectId(actor.id);
  const a = action === 'IN' ? await checkIn(userId, now) : await checkOut(userId, now);
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
  return toAttendanceDTO(a);
}

/** GET /attendance/me/today: đang làm hay chưa, các lượt hôm nay, ca sắp tới. */
export async function getMyToday(actor, now = new Date()) {
  assertEmployee(actor);
  const userId = new mongoose.Types.ObjectId(actor.id);
  const today = vnDate(now);
  const [open, records, upcoming] = await Promise.all([
    Attendance.findOne({ userId, status: 'OPEN' }).lean(),
    Attendance.find({ userId, workDate: today }).sort({ checkInAt: 1 }).lean(),
    Shift.find({ staffIds: userId, scheduledBy: { $ne: null }, plannedEndAt: { $gt: now }, status: { $ne: 'CLOSED' } }).sort({ startAt: 1 }).limit(10).lean(),
  ]);
  const current = open && !isStale(open, now) ? open : null;
  // Ca kế tiếp: bỏ ca đang làm / đã chấm xong
  const done = new Set([...records, ...(current ? [current] : [])].map((r) => String(r.shiftId)));
  const next = upcoming.find((s) => !done.has(String(s._id))) ?? null;
  return {
    serverTime: iso(now),
    current: current ? { ...toAttendanceDTO(current), workedMinutes: diffMinutes(now, current.checkInAt) } : null,
    records: records.map(toAttendanceDTO),
    nextShift: next ? { id: next._id.toString(), name: next.name, startAt: iso(plannedStart(next)), endAt: iso(next.plannedEndAt) } : null,
  };
}

/** GET /attendance/me?month=YYYY-MM: lịch sử chấm công + tổng hợp tháng của tôi. */
export async function getMyMonth(actor, { month }, now = new Date()) {
  assertEmployee(actor);
  const m = month ?? vnDate(now).slice(0, 7);
  const rows = await Attendance.find({ userId: new mongoose.Types.ObjectId(actor.id), workDate: { $gte: `${m}-01`, $lte: `${m}-31` } })
    .sort({ checkInAt: -1 })
    .lean();
  const items = rows.map((r) => toAttendanceDTO(r.status === 'OPEN' && isStale(r, now) ? { ...r, status: 'MISSING_OUT' } : r));
  const sum = (key) => items.reduce((n, r) => n + r[key], 0);
  return {
    month: m,
    summary: {
      workDays: new Set(items.filter((r) => r.status !== 'MISSING_OUT').map((r) => r.workDate)).size,
      workedMinutes: sum('workedMinutes'),
      lateCount: items.filter((r) => r.lateMinutes > 0).length,
      lateMinutes: sum('lateMinutes'),
      earlyCount: items.filter((r) => r.earlyMinutes > 0).length,
      missingCount: items.filter((r) => r.status === 'MISSING_OUT').length,
    },
    items,
  };
}

// ---------------- Chủ quán ----------------

/**
 * GET /attendance?date=YYYY-MM-DD (shift.manage): bảng công cả quán trong 1 ngày.
 * Gồm các lượt đã chấm + người có ca mà chưa chấm (UPCOMING chưa tới giờ / NOT_IN tới giờ chưa vào / ABSENT hết ca không vào).
 */
export async function getDayBoard({ date }, now = new Date()) {
  const day = date ?? vnDate(now);
  const [records, shifts] = await Promise.all([
    Attendance.find({ workDate: day }).sort({ checkInAt: 1 }).lean(),
    Shift.find({ shiftDate: day, scheduledBy: { $ne: null } }).sort({ startAt: 1 }).lean(),
  ]);
  const ids = [...new Set([...records.map((r) => String(r.userId)), ...shifts.flatMap((s) => s.staffIds.map(String))])];
  const [users, profiles] = await Promise.all([
    User.find({ _id: { $in: ids }, ...storeFilter() }, { fullName: 1 }).lean(),
    StaffProfile.find({ userId: { $in: ids } }, { userId: 1, employeeCode: 1, position: 1 }).lean(),
  ]);
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const profileOf = new Map(profiles.map((p) => [String(p.userId), p]));
  const staffOf = (id) => ({ id: String(id), fullName: nameOf.get(String(id)) ?? null, employeeCode: profileOf.get(String(id))?.employeeCode ?? null, position: profileOf.get(String(id))?.position ?? null });

  const rows = records.map((r) => {
    const status = r.status === 'OPEN' ? (isStale(r, now) ? 'MISSING_OUT' : 'WORKING') : r.status;
    return {
      staff: staffOf(r.userId),
      shiftName: r.shiftName ?? null,
      plannedStartAt: iso(r.plannedStartAt),
      plannedEndAt: iso(r.plannedEndAt),
      checkInAt: iso(r.checkInAt),
      checkOutAt: iso(r.checkOutAt),
      lateMinutes: r.lateMinutes,
      earlyMinutes: r.earlyMinutes,
      workedMinutes: status === 'WORKING' ? diffMinutes(now, r.checkInAt) : r.workedMinutes,
      status,
    };
  });
  const checked = new Set(records.filter((r) => r.shiftId).map((r) => `${r.shiftId}:${r.userId}`));
  for (const s of shifts) {
    for (const id of s.staffIds) {
      if (checked.has(`${s._id}:${id}`)) continue;
      const start = plannedStart(s);
      rows.push({
        staff: staffOf(id),
        shiftName: s.name,
        plannedStartAt: iso(start),
        plannedEndAt: iso(s.plannedEndAt),
        checkInAt: null,
        checkOutAt: null,
        lateMinutes: 0,
        earlyMinutes: 0,
        workedMinutes: 0,
        status: now < start ? 'UPCOMING' : s.plannedEndAt && now >= s.plannedEndAt ? 'ABSENT' : 'NOT_IN',
      });
    }
  }
  const count = (...st) => rows.filter((r) => st.includes(r.status)).length;
  return {
    date: day,
    summary: { working: count('WORKING'), closed: count('CLOSED'), late: rows.filter((r) => r.lateMinutes > 0).length, notIn: count('NOT_IN', 'ABSENT'), missingOut: count('MISSING_OUT') },
    rows,
  };
}
