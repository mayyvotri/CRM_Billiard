import mongoose from 'mongoose';
import { Attendance } from '../models/Attendance.js';
import { AuditLog } from '../models/AuditLog.js';
import { Setting } from '../models/Setting.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { resolvePermissions, staffTypeOf } from '../utils/permissions.js';
import { storeFilter, storeSettingKey } from '../utils/tenant.js';
import { payCapOf } from './attendance.service.js';
import { bonusOf } from './task.service.js';

// Lương theo giờ (Đợt 5, 23/12/2026). Không thêm collection: lương từng người ở staffProfiles.wageHistory,
// mức chung của quán ở settings storeSettingKey('payrollRates') = { history: [{ effectiveFrom, eveningRate, nightStart, nightEnd }] }.
//
// Cách tính mỗi lượt chấm công đã tan ca (CLOSED):
// - Giờ công = workedMinutes hệ thống đã tính (trong khung ca, tăng ca ĐÃ duyệt, ca tới hết khách tính tới lúc tan ca).
// - Nhân viên thường: giờ công × lương của người đó.
// - Nhân viên khuya (nightShift): giờ trong giờ khuya của quán (mặc định 22:00 → 06:00) × lương của người đó,
//   giờ trước đó × "mức ca tối thường" của quán (chưa đặt thì tạm dùng lương của người đó + cảnh báo).
// - Mức lương lấy theo NGÀY CÔNG (dòng lịch sử mới nhất có effectiveFrom ≤ ngày công): đổi lương không đổi tháng cũ.
// - Tiền = số nguyên VND, làm tròn theo từng mức (giờ thường, giờ khuya) của từng lượt.
// - Thưởng nhiệm vụ đã duyệt (bonus, 28/12/2026) tính riêng, không nằm trong summary.amount: tổng nhận = amount + bonus.amount.
// - Chưa tính: lượt đang làm, quên tan ca (chờ sửa công), phút tăng ca chờ duyệt → báo riêng để chủ quán xử lý.

const MINUTE = 60_000;
const VN_MS = 7 * 3_600_000;
const RATES_KEY = () => storeSettingKey('payrollRates');
const DEFAULT_NIGHT = { nightStart: '22:00', nightEnd: '06:00' };
const MAX_HISTORY = 24;

const iso = (d) => (d ? new Date(d).toISOString() : null);
const vnDate = (t) => new Date(new Date(t).getTime() + VN_MS).toISOString().slice(0, 10);
const vnAt = (day, hhmm) => new Date(`${day}T${hhmm}:00+07:00`);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const monthOf = (now) => vnDate(now).slice(0, 7);
const lastDayOf = (m) => addDays(`${m === '9999-12' ? m : nextMonth(m)}-01`, -1);
function nextMonth(m) {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
}
function prevMonth(m) {
  const [y, mo] = m.split('-').map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
}
/** Dòng lịch sử đang áp dụng cho ngày day (YYYY-MM-DD). */
const effectiveAt = (history, day) => [...(history ?? [])].filter((h) => h.effectiveFrom <= day).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0] ?? null;
const upcomingOf = (history, day) => [...(history ?? [])].filter((h) => h.effectiveFrom > day).sort((a, b) => (a.effectiveFrom > b.effectiveFrom ? 1 : -1))[0] ?? null;

/** Ngày bắt đầu áp dụng: không sớm hơn ngày 1 tháng trước (để chốt lương tháng trước), không quá 1 năm tới. */
function assertEffectiveFrom(day, now) {
  const min = `${prevMonth(monthOf(now))}-01`;
  if (day < min) {
    throw new AppError('VALIDATION_ERROR', `Chỉ đặt được mức áp dụng từ ${min.slice(8)}/${min.slice(5, 7)}/${min.slice(0, 4)} trở đi (không sửa lương các tháng đã qua)`, [
      { field: 'effectiveFrom', reason: 'EFFECTIVE_TOO_OLD' },
    ]);
  }
  if (day > addDays(vnDate(now), 366)) throw new AppError('VALIDATION_ERROR', 'Ngày áp dụng quá xa', [{ field: 'effectiveFrom', reason: 'EFFECTIVE_TOO_FAR' }]);
}

// ---------------- Chia giờ khuya ----------------

/** Các đoạn giờ được trả lương của 1 lượt (đã tan ca), giống cách attendance.service tính workedMinutes. */
function paidSegments(a) {
  const inAt = new Date(a.checkInAt);
  const outAt = new Date(a.checkOutAt);
  if (!a.plannedEndAt || (a.flags ?? []).includes('OVERTIME_APPROVED')) return [[inAt, outAt]];
  const start = a.plannedStartAt && new Date(a.plannedStartAt) > inAt ? new Date(a.plannedStartAt) : inAt;
  const cap = payCapOf(a); // ở lại hỗ trợ người đến trễ: khung ca kéo dài theo
  const stop = outAt < cap ? outAt : cap;
  return stop > start ? [[start, stop]] : [];
}

/** Số phút của các đoạn nằm trong giờ khuya (nightStart → nightEnd, qua 0h nếu nightEnd ≤ nightStart), giờ VN. */
export function nightMinutesOf(segments, { nightStart, nightEnd }) {
  let ms = 0;
  for (const [s, e] of segments) {
    for (let d = addDays(vnDate(s), -1); d <= vnDate(e); d = addDays(d, 1)) {
      const ns = vnAt(d, nightStart);
      const ne = nightEnd <= nightStart ? vnAt(addDays(d, 1), nightEnd) : vnAt(d, nightEnd);
      ms += Math.max(0, Math.min(e, ne) - Math.max(s, ns));
    }
  }
  return Math.floor(ms / MINUTE);
}

const payPart = (minutes, rate) => Math.round((minutes * rate) / 60);

/** Tính 1 lượt chấm công. storeHistory / wageHistory: lịch sử mức lương. */
function payLine(a, wageHistory, storeHistory) {
  const store = effectiveAt(storeHistory, a.workDate);
  const wage = effectiveAt(wageHistory, a.workDate);
  const night = { nightStart: store?.nightStart ?? DEFAULT_NIGHT.nightStart, nightEnd: store?.nightEnd ?? DEFAULT_NIGHT.nightEnd };
  const minutes = a.workedMinutes ?? 0;
  const warnings = [];
  if (!wage) {
    warnings.push('NO_WAGE');
    return { minutes, dayMinutes: minutes, nightMinutes: 0, dayRate: null, nightRate: null, amount: null, nightShift: false, warnings };
  }
  if (!wage.nightShift) {
    return { minutes, dayMinutes: minutes, nightMinutes: 0, dayRate: wage.hourlyRate, nightRate: null, amount: payPart(minutes, wage.hourlyRate), nightShift: false, warnings };
  }
  const nightMinutes = Math.min(minutes, nightMinutesOf(paidSegments(a), night));
  const dayMinutes = minutes - nightMinutes;
  if (dayMinutes > 0 && !store?.eveningRate) warnings.push('NO_STORE_RATE');
  const dayRate = store?.eveningRate ?? wage.hourlyRate;
  return { minutes, dayMinutes, nightMinutes, dayRate, nightRate: wage.hourlyRate, amount: payPart(dayMinutes, dayRate) + payPart(nightMinutes, wage.hourlyRate), nightShift: true, warnings };
}

async function loadStoreHistory() {
  const doc = await Setting.findById(RATES_KEY()).lean();
  return doc?.value?.history ?? [];
}
const storeDTO = (h) => (h ? { effectiveFrom: h.effectiveFrom, eveningRate: h.eveningRate ?? null, nightStart: h.nightStart, nightEnd: h.nightEnd } : null);
const wageDTO = (h) => (h ? { effectiveFrom: h.effectiveFrom, hourlyRate: h.hourlyRate, nightShift: !!h.nightShift } : null);

/** Bảng lương 1 người trong 1 tháng (dùng cho chủ quán xem chi tiết và nhân viên xem lương của mình). */
async function monthOfUser(userId, month, storeHistory, profile, now, bonuses = null) {
  const bonus = (bonuses ?? (await bonusOf([userId], month))).get(String(userId)) ?? { amount: 0, pending: 0, items: [] };
  const rows = await Attendance.find({ userId, workDate: { $gte: `${month}-01`, $lte: `${month}-31` } }).sort({ checkInAt: 1 }).lean();
  const items = [];
  const pending = { open: 0, missingOut: 0, overtimePending: 0, overtimeMinutes: 0 };
  const warnings = new Set();
  const sum = { minutes: 0, dayMinutes: 0, nightMinutes: 0, amount: 0 };
  for (const a of rows) {
    if (a.status === 'OPEN' && new Date(a.checkInAt) > new Date(now - 24 * 3_600_000)) {
      pending.open += 1;
      continue;
    }
    if (a.status !== 'CLOSED') {
      pending.missingOut += 1;
      items.push({ id: String(a._id), workDate: a.workDate, shiftName: a.shiftName ?? null, checkInAt: iso(a.checkInAt), checkOutAt: null, status: 'MISSING_OUT', minutes: 0, dayMinutes: 0, nightMinutes: 0, dayRate: null, nightRate: null, amount: 0, note: 'Quên tan ca: chưa tính, chờ duyệt sửa công' });
      continue;
    }
    if ((a.flags ?? []).includes('OVERTIME_PENDING')) {
      pending.overtimePending += 1;
      pending.overtimeMinutes += a.overtimeMinutes ?? 0;
    }
    const line = payLine(a, profile?.wageHistory, storeHistory);
    line.warnings.forEach((w) => warnings.add(w));
    sum.minutes += line.minutes;
    sum.dayMinutes += line.dayMinutes;
    sum.nightMinutes += line.nightMinutes;
    sum.amount += line.amount ?? 0;
    items.push({
      id: String(a._id), workDate: a.workDate, shiftName: a.shiftName ?? null, checkInAt: iso(a.checkInAt), checkOutAt: iso(a.checkOutAt), status: 'CLOSED',
      minutes: line.minutes, dayMinutes: line.dayMinutes, nightMinutes: line.nightMinutes, dayRate: line.dayRate, nightRate: line.nightRate, amount: line.amount,
      note: (a.flags ?? []).includes('OVERTIME_PENDING') ? `Có ${a.overtimeMinutes} phút tăng ca chờ duyệt (chưa tính)` : (a.flags ?? []).includes('OVERTIME_APPROVED') ? 'Đã gồm tăng ca được duyệt' : null,
    });
  }
  const today = vnDate(now);
  const asOf = lastDayOf(month) < today ? lastDayOf(month) : today;
  return {
    month,
    wage: wageDTO(effectiveAt(profile?.wageHistory, asOf)),
    upcomingWage: wageDTO(upcomingOf(profile?.wageHistory, today)),
    store: storeDTO(effectiveAt(storeHistory, asOf)),
    summary: { ...sum, days: new Set(items.filter((i) => i.status === 'CLOSED').map((i) => i.workDate)).size },
    bonus, // thưởng nhiệm vụ: amount đã duyệt, pending chờ duyệt
    pending,
    warnings: [...warnings],
    items,
  };
}

const assertMonth = (m) => {
  if (m && !/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new AppError('VALIDATION_ERROR', 'Tháng có dạng YYYY-MM', [{ field: 'month', reason: 'INVALID_MONTH' }]);
};

// ---------------- Nhân viên: lương của tôi ----------------

/** GET /payroll/me?month=: lương tạm tính của chính mình (tài khoản loại Nhân viên). */
export async function getMyPay(actor, { month } = {}, now = new Date()) {
  if (actor.role !== 'STAFF' || (actor.staffType ?? 'EMPLOYEE') !== 'EMPLOYEE') throw new AppError('FORBIDDEN', 'Chỉ tài khoản nhân viên xem được lương của mình');
  assertMonth(month);
  const m = month ?? monthOf(now);
  const uid = new mongoose.Types.ObjectId(actor.id);
  const [profile, storeHistory] = await Promise.all([StaffProfile.findOne({ userId: uid }, { wageHistory: 1 }).lean(), loadStoreHistory()]);
  return monthOfUser(uid, m, storeHistory, profile, now);
}

// ---------------- Chủ quán (payroll.manage) ----------------

/** GET /payroll?month=: bảng lương cả quán + mức lương hiện tại của quán và từng người. */
export async function getPayroll({ month } = {}, now = new Date()) {
  assertMonth(month);
  const m = month ?? monthOf(now);
  const today = vnDate(now);
  const [storeHistory, bonuses, workedIds] = await Promise.all([
    loadStoreHistory(),
    bonusOf(null, m),
    Attendance.distinct('userId', { workDate: { $gte: `${m}-01`, $lte: `${m}-31` } }),
  ]);
  const users = await User.find(
    { ...storeFilter(), role: 'STAFF', $or: [{ _id: { $in: [...workedIds, ...bonuses.keys()] } }, { status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }] },
    { fullName: 1, status: 1, role: 1, staffType: 1, permissions: 1, revokedPermissions: 1 },
  )
    .sort({ fullName: 1 })
    .lean();
  const profiles = await StaffProfile.find({ userId: { $in: users.map((u) => u._id) } }, { userId: 1, employeeCode: 1, position: 1, wageHistory: 1 }).lean();
  const profileOf = new Map(profiles.map((p) => [String(p.userId), p]));
  const rows = [];
  for (const u of users) {
    const p = profileOf.get(String(u._id));
    const mo = await monthOfUser(u._id, m, storeHistory, p, now, bonuses);
    rows.push({
      id: String(u._id),
      fullName: u.fullName ?? null,
      employeeCode: p?.employeeCode ?? null,
      position: p?.position ?? null,
      isManager: resolvePermissions(u.role, u.permissions, u.revokedPermissions, staffTypeOf(u)).has('shift.manage'),
      active: u.status === 'ACTIVE',
      hasProfile: !!p,
      wage: wageDTO(effectiveAt(p?.wageHistory, today)),
      upcomingWage: mo.upcomingWage,
      summary: mo.summary,
      bonus: { amount: mo.bonus.amount, pending: mo.bonus.pending },
      pending: mo.pending,
      warnings: mo.warnings,
    });
  }
  const current = effectiveAt(storeHistory, today);
  return {
    month: m,
    store: { current: storeDTO(current), upcoming: storeDTO(upcomingOf(storeHistory, today)), defaults: DEFAULT_NIGHT },
    rows,
    totals: {
      staff: rows.filter((r) => r.summary.minutes > 0).length,
      minutes: rows.reduce((n, r) => n + r.summary.minutes, 0),
      amount: rows.reduce((n, r) => n + r.summary.amount, 0),
      bonus: rows.reduce((n, r) => n + r.bonus.amount, 0),
      noWage: rows.filter((r) => r.warnings.includes('NO_WAGE')).length,
      pending: rows.reduce((n, r) => n + r.pending.missingOut + r.pending.overtimePending, 0),
    },
  };
}

async function loadStaffProfile(userId) {
  const user = await User.findOne({ _id: userId, ...storeFilter(), role: 'STAFF' }, { fullName: 1, role: 1, staffType: 1 }).lean();
  if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  const profile = await StaffProfile.findOne({ userId: user._id }, { userId: 1, employeeCode: 1, wageHistory: 1 }).lean();
  return { user, profile };
}

/** GET /payroll/staff/:userId?month=: chi tiết từng ngày của 1 nhân viên. */
export async function getStaffPay(userId, { month } = {}, now = new Date()) {
  assertMonth(month);
  const { user, profile } = await loadStaffProfile(userId);
  const out = await monthOfUser(user._id, month ?? monthOf(now), await loadStoreHistory(), profile, now);
  return { user: { id: String(user._id), fullName: user.fullName ?? null, employeeCode: profile?.employeeCode ?? null }, history: (profile?.wageHistory ?? []).map(wageDTO).reverse(), ...out };
}

/** Thêm / thay dòng lịch sử cùng ngày áp dụng, giữ tối đa MAX_HISTORY dòng mới nhất. */
const upsertHistory = (history, row) =>
  [...(history ?? []).filter((h) => h.effectiveFrom !== row.effectiveFrom), row].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1)).slice(-MAX_HISTORY);

/** PUT /payroll/staff/:userId/wage: đặt lương theo giờ của 1 nhân viên, áp dụng từ ngày effectiveFrom. */
export async function setStaffWage(userId, { hourlyRate, nightShift = false, effectiveFrom }, ctx, now = new Date()) {
  const day = effectiveFrom ?? vnDate(now);
  assertEffectiveFrom(day, now);
  const { user, profile } = await loadStaffProfile(userId);
  if (staffTypeOf(user) === 'COUNTER') throw new AppError('VALIDATION_ERROR', 'Tài khoản quầy không chấm công nên không có lương', [{ field: 'userId', reason: 'COUNTER_ACCOUNT' }]);
  if (!profile) throw new AppError('NOT_FOUND', 'Tài khoản này chưa có hồ sơ nhân viên');
  const before = wageDTO(effectiveAt(profile.wageHistory, day));
  const row = { effectiveFrom: day, hourlyRate, nightShift, setBy: ctx.actor.id, setAt: now };
  await StaffProfile.updateOne({ _id: profile._id }, { $set: { wageHistory: upsertHistory(profile.wageHistory, row) } });
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'PAYROLL_WAGE_SET', entityType: 'StaffProfile', entityId: profile._id,
    before, after: wageDTO(row), requestId: ctx.requestId ?? null,
  });
  return getStaffPay(userId, { month: monthOf(now) }, now);
}

/** PUT /payroll/store-rates: mức ca tối thường + giờ khuya của quán, áp dụng từ ngày effectiveFrom. */
export async function setStoreRates({ eveningRate, nightStart = DEFAULT_NIGHT.nightStart, nightEnd = DEFAULT_NIGHT.nightEnd, effectiveFrom }, ctx, now = new Date()) {
  const day = effectiveFrom ?? vnDate(now);
  assertEffectiveFrom(day, now);
  if (nightStart === nightEnd) throw new AppError('VALIDATION_ERROR', 'Giờ khuya bắt đầu và kết thúc phải khác nhau', [{ field: 'nightEnd', reason: 'SAME_TIME' }]);
  const history = await loadStoreHistory();
  const before = storeDTO(effectiveAt(history, day));
  const row = { effectiveFrom: day, eveningRate, nightStart, nightEnd, setBy: ctx.actor.id, setAt: now };
  await Setting.updateOne({ _id: RATES_KEY() }, { $set: { value: { history: upsertHistory(history, row) }, updatedBy: ctx.actor.id } }, { upsert: true });
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'PAYROLL_STORE_RATES_SET', entityType: 'Setting', entityId: new mongoose.Types.ObjectId(ctx.actor.id),
    before, after: storeDTO(row), requestId: ctx.requestId ?? null,
  });
  return getPayroll({ month: monthOf(now) }, now);
}
