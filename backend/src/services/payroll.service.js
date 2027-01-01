import mongoose from 'mongoose';
import { Attendance } from '../models/Attendance.js';
import { AuditLog } from '../models/AuditLog.js';
import { Penalty } from '../models/Penalty.js';
import { PayrollSheet } from '../models/PayrollSheet.js';
import { Setting } from '../models/Setting.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { resolvePermissions, staffTypeOf } from '../utils/permissions.js';
import { storeFilter, storeSettingKey } from '../utils/tenant.js';
import { forEachStore } from '../jobs/perStore.js';
import { awaitsClose, payCapOf, payStartOf, remindClosings, reviewersOf } from './attendance.service.js';
import { notifySafe } from './notification.service.js';
import { bonusOf } from './task.service.js';

// Lương theo giờ (Đợt 5, 23/12/2026). Không thêm collection: lương từng người ở staffProfiles.wageHistory,
// mức chung của quán ở settings storeSettingKey('payrollRates') = { history: [{ effectiveFrom, eveningRate, nightStart, nightEnd }] },
// mức tăng ca chung cho mọi nhân viên ở storeSettingKey('payrollOvertime') = { history: [{ effectiveFrom, rate }] } (quản lý cũng đặt được, 31/12/2026).
//
// Cách tính mỗi lượt chấm công đã tan ca (CLOSED):
// - Giờ công = workedMinutes hệ thống đã tính (trong khung ca, tăng ca ĐÃ duyệt, ca tới hết khách tính tới lúc tan ca).
// - Nhân viên thường: giờ công × lương của người đó.
// - Nhân viên khuya (nightShift): giờ trong giờ khuya của quán (mặc định 22:00 → 06:00) × lương của người đó,
//   giờ trước đó × "mức ca tối thường" của quán (chưa đặt thì tạm dùng lương của người đó + cảnh báo).
// - Mức lương lấy theo NGÀY CÔNG (dòng lịch sử mới nhất có effectiveFrom ≤ ngày công): đổi lương không đổi tháng cũ.
// - Tiền = số nguyên VND, làm tròn theo từng mức (giờ thường, giờ khuya) của từng lượt.
// - Thưởng nhiệm vụ đã duyệt (bonus, 28/12/2026) tính riêng, không nằm trong summary.amount: tổng nhận = amount + bonus.amount.
// - Tăng ca đã duyệt: lấy mức đầu tiên có trong: giá riêng của lượt đó (payrollSheets.overtimeRates) → mức riêng của nhân viên
//   (wageHistory.overtimeRate) → mức tăng ca chung của quán → tính như giờ thường.
// - Làm 2 ca trong ngày (02/01/2027): chấm công tách mỗi ca 1 lượt, ca sau tính cả lượt theo mức tăng ca.
// - Bảng chốt lương (30/12/2026, payrollSheets): thực nhận = lương + thưởng − giữ áo + trả áo − phạt − âm quầy/kho − ứng.
//   Quản lý (tài khoản Nhân viên có shift.manage) xem, nhập khoản, đặt lương nhân viên thường; chủ quán chốt + đặt hạn nhập.
// - Tiền phạt bỏ ca (31/12/2026, attendances.walkout.penalty) và các khoản phạt nhân viên (penalties, penalty.service.js)
//   tự cộng vào cột phạt, cùng khoản phạt nhập tay.
// - Chưa tính: lượt đang làm, quên tan ca (chờ sửa công), phút tăng ca chờ duyệt → báo riêng để chủ quán xử lý.

const MINUTE = 60_000;
const VN_MS = 7 * 3_600_000;
const RATES_KEY = () => storeSettingKey('payrollRates');
const OVERTIME_KEY = () => storeSettingKey('payrollOvertime');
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
  const cap = payCapOf(a); // có người vào thay / ở lại hỗ trợ người đến trễ: khung ca đổi theo
  if (!cap) return [[inAt, outAt]];
  const start = payStartOf(a); // vào ca sớm được đồng ý: tính từ lúc vào ca
  const stop = outAt < cap ? outAt : cap;
  return stop > start ? [[start, stop]] : [];
}

/** Các đoạn tăng ca: ở lại sau khung ca. Lượt cũ (trước 31/12/2026) còn gồm cả phần đến sớm trước giờ bắt đầu. */
function overtimeSegments(a) {
  const inAt = new Date(a.checkInAt);
  const outAt = new Date(a.checkOutAt);
  const start = a.plannedStartAt ? new Date(a.plannedStartAt) : inAt;
  const cap = payCapOf(a);
  const early = start < outAt ? start : outAt;
  const late = cap > inAt ? cap : inAt;
  const after = outAt > late ? [[late, outAt]] : [];
  if (after.length && Math.floor((outAt - late) / MINUTE) >= (a.overtimeMinutes ?? 0)) return after;
  return [...(early > inAt ? [[inAt, early]] : []), ...after];
}

/** Cắt các đoạn tại mốc giờ khuya → [{ from, to, night }]. */
function cutByNight(segments, { nightStart, nightEnd }) {
  const out = [];
  for (const [s, e] of segments) {
    const windows = [];
    for (let d = addDays(vnDate(s), -1); d <= vnDate(e); d = addDays(d, 1)) windows.push([vnAt(d, nightStart), nightEnd <= nightStart ? vnAt(addDays(d, 1), nightEnd) : vnAt(d, nightEnd)]);
    const cuts = [s, ...windows.flat().filter((t) => t > s && t < e).sort((a, b) => a - b), e];
    for (let i = 0; i < cuts.length - 1; i += 1) {
      const [from, to] = [cuts[i], cuts[i + 1]];
      if (to > from) out.push({ from, to, night: windows.some(([ns, ne]) => from >= ns && to <= ne) });
    }
  }
  return out;
}

/** Chia đúng total phút cho các đoạn (đoạn cuối nhận phần lẻ), bỏ đoạn 0 phút. */
function spread(parts, total) {
  let left = total;
  return parts
    .map((p, i) => {
      const minutes = i === parts.length - 1 ? left : Math.min(left, Math.floor((p.to - p.from) / MINUTE));
      left -= minutes;
      return { ...p, minutes };
    })
    .filter((p) => p.minutes > 0);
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

/** Lượt của ca thứ 2 (trở đi) trong ngày: cùng ngày công còn lượt của một ca khác bắt đầu trước. */
const isSecondShift = (a, rows) =>
  !!a.shiftId && !!a.plannedStartAt && rows.some((r) => r.workDate === a.workDate && r.shiftId && String(r.shiftId) !== String(a.shiftId) && r.plannedStartAt && new Date(r.plannedStartAt) < new Date(a.plannedStartAt));

const payPart = (minutes, rate) => Math.round((minutes * rate) / 60);

/**
 * Tính 1 lượt chấm công. rates: mức chung của quán (loadRates); wageHistory: lịch sử lương của người đó; otOverride: giá tăng ca riêng của lượt này; second: ca thứ 2 trong ngày, cả lượt tính mức tăng ca.
 * parts = các dòng của bảng chi tiết (giờ làm / tăng ca, mỗi mức 1 dòng); tiền của lượt = tổng các dòng.
 * overtime chỉ có khi tăng ca tính theo mức riêng; không thì phút tăng ca nằm trong dayMinutes / nightMinutes.
 */
function payLine(a, wageHistory, rates, otOverride = null, second = false) {
  const store = effectiveAt(rates.store, a.workDate);
  const wage = effectiveAt(wageHistory, a.workDate);
  const night = { nightStart: store?.nightStart ?? DEFAULT_NIGHT.nightStart, nightEnd: store?.nightEnd ?? DEFAULT_NIGHT.nightEnd };
  const minutes = a.workedMinutes ?? 0;
  const warnings = [];
  const otMinutes = payCapOf(a) && (a.flags ?? []).includes('OVERTIME_APPROVED') ? Math.min(minutes, a.overtimeMinutes ?? 0) : 0;
  const nightShift = !!wage?.nightShift;
  const nightRate = nightShift ? wage.hourlyRate : null;
  const dayRate = !wage ? null : nightShift ? (store?.eveningRate ?? wage.hourlyRate) : wage.hourlyRate;
  const otRate = wage ? (otOverride ?? wage.overtimeRate ?? effectiveAt(rates.overtime, a.workDate)?.rate ?? null) : null;
  const whole = [[new Date(a.checkInAt), new Date(a.checkOutAt)]];
  const cut = (segments, flat) => (nightShift && !flat ? cutByNight(segments, night) : segments.map(([from, to]) => ({ from, to, night: false })));
  const partsOf = (segments, total, overtime) =>
    spread(cut(segments.length ? segments : whole, overtime && otRate != null), total).map((p) => {
      const rate = overtime && otRate != null ? otRate : p.night ? nightRate : dayRate;
      return { overtime, night: p.night, inAt: iso(p.from), outAt: iso(p.to), minutes: p.minutes, rate, amount: rate == null ? 0 : payPart(p.minutes, rate) };
    });
  const parts = [...partsOf(paidSegments(a), minutes - otMinutes, second), ...(otMinutes ? partsOf(overtimeSegments(a), otMinutes, true) : [])];
  const own = (p) => p.overtime && otRate != null;
  const sum = (list, key) => list.reduce((n, p) => n + p[key], 0);
  const nightMinutes = sum(parts.filter((p) => p.night), 'minutes');
  const dayMinutes = sum(parts.filter((p) => !p.night && !own(p)), 'minutes');
  if (!wage) warnings.push('NO_WAGE');
  if (nightShift && dayMinutes > 0 && !store?.eveningRate) warnings.push('NO_STORE_RATE');
  if (second && minutes && wage && otRate == null) warnings.push('NO_OVERTIME_RATE');
  const otTotal = second ? minutes : otMinutes;
  const overtime = otTotal && otRate != null ? { minutes: otTotal, rate: otRate, amount: sum(parts.filter(own), 'amount') } : null;
  return { minutes, dayMinutes, nightMinutes, dayRate, nightRate, overtime, parts, amount: wage ? sum(parts, 'amount') : null, warnings };
}

/** Lịch sử các mức chung của quán: store (ca tối thường, giờ khuya) + overtime (tăng ca). */
async function loadRates() {
  const docs = await Setting.find({ _id: { $in: [RATES_KEY(), OVERTIME_KEY()] } }).lean();
  const of = (key) => docs.find((d) => d._id === key)?.value?.history ?? [];
  return { store: of(RATES_KEY()), overtime: of(OVERTIME_KEY()) };
}
const overtimeDTO = (h) => (h ? { effectiveFrom: h.effectiveFrom, rate: h.rate ?? null } : null);
const storeDTO = (h) => (h ? { effectiveFrom: h.effectiveFrom, eveningRate: h.eveningRate ?? null, nightStart: h.nightStart, nightEnd: h.nightEnd } : null);
const wageDTO = (h) => (h ? { effectiveFrom: h.effectiveFrom, hourlyRate: h.hourlyRate, overtimeRate: h.overtimeRate ?? null, nightShift: !!h.nightShift } : null);

/** Bảng lương 1 người trong 1 tháng (dùng cho chủ quán xem chi tiết và nhân viên xem lương của mình). */
/** Các khoản phạt còn hiệu lực trong tháng (penalties), Map theo nhân viên. userIds null = cả quán. */
async function finesOf(userIds, month) {
  const rows = await Penalty.find({ ...(userIds ? { userId: { $in: userIds } } : {}), date: { $gte: `${month}-01`, $lte: `${month}-31` }, cancelledAt: null }).sort({ date: 1, createdAt: 1 }).lean();
  const byIds = await User.find({ _id: { $in: rows.map((r) => r.createdBy) } }, { fullName: 1 }).lean();
  const nameOf = new Map(byIds.map((u) => [String(u._id), u.fullName ?? null]));
  const out = new Map();
  for (const r of rows) {
    const key = String(r.userId);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ id: String(r._id), kind: 'FINE', date: r.date, amount: r.amount, reason: r.reason, byId: String(r.createdBy), by: nameOf.get(String(r.createdBy)) ?? null });
  }
  return out;
}

async function monthOfUser(userId, month, rates, profile, now, bonuses = null, otRates = {}, finesMap = null) {
  const fined = (finesMap ?? (await finesOf([userId], month))).get(String(userId)) ?? [];
  const penaltyItems = [...fined]; // từng khoản phạt kèm lý do, gồm cả bỏ ca (amount null = chưa định mức)
  const bonus = (bonuses ?? (await bonusOf([userId], month))).get(String(userId)) ?? { amount: 0, pending: 0, items: [] };
  const rows = await Attendance.find({ userId, workDate: { $gte: `${month}-01`, $lte: `${month}-31` } }).sort({ checkInAt: 1 }).lean();
  const items = [];
  const pending = { open: 0, missingOut: 0, closing: 0, overtimePending: 0, overtimeMinutes: 0 };
  const warnings = new Set();
  const walkout = { count: 0, pending: 0, penalty: 0 }; // bỏ ca: pending = chưa đánh giá mức phạt
  const sum = { minutes: 0, dayMinutes: 0, nightMinutes: 0, amount: 0 };
  for (const a of rows) {
    const second = isSecondShift(a, rows);
    if (a.status === 'OPEN' && new Date(a.checkInAt) > new Date(now - 24 * 3_600_000)) {
      pending.open += 1;
      continue;
    }
    if (a.status !== 'CLOSED') {
      const closing = awaitsClose(a); // ca tới hết khách: chờ quản lý duyệt giờ ra, không cần sửa công
      pending[closing ? 'closing' : 'missingOut'] += 1;
      items.push({ id: String(a._id), workDate: a.workDate, shiftName: a.shiftName ?? null, checkInAt: iso(a.checkInAt), checkOutAt: null, status: 'MISSING_OUT', minutes: 0, dayMinutes: 0, nightMinutes: 0, dayRate: null, nightRate: null, amount: 0, overtime: null, parts: [], overtimeApproved: false, second, fix: null, note: closing ? 'Chờ quản lý duyệt giờ ra: chưa tính' : 'Quên tan ca: chưa tính, chờ duyệt sửa công' });
      continue;
    }
    if (awaitsClose(a)) pending.closing += 1;
    if ((a.flags ?? []).includes('OVERTIME_PENDING')) {
      pending.overtimePending += 1;
      pending.overtimeMinutes += a.overtimeMinutes ?? 0;
    }
    if (a.walkout) {
      walkout.count += 1;
      walkout.penalty += a.walkout.penalty ?? 0;
      if (a.walkout.penalty == null) walkout.pending += 1;
      if (a.walkout.penalty !== 0) penaltyItems.push({ id: String(a._id), kind: 'WALKOUT', date: a.workDate, amount: a.walkout.penalty ?? null, reason: a.walkout.reason, by: null });
    }
    const line = payLine(a, profile?.wageHistory, rates, otRates[String(a._id)] ?? null, second);
    line.warnings.forEach((w) => warnings.add(w));
    sum.minutes += line.minutes;
    sum.dayMinutes += line.dayMinutes;
    sum.nightMinutes += line.nightMinutes;
    sum.amount += line.amount ?? 0;
    items.push({
      id: String(a._id), workDate: a.workDate, shiftName: a.shiftName ?? null, checkInAt: iso(a.checkInAt), checkOutAt: iso(a.checkOutAt), status: 'CLOSED',
      minutes: line.minutes, dayMinutes: line.dayMinutes, nightMinutes: line.nightMinutes, dayRate: line.dayRate, nightRate: line.nightRate, amount: line.amount,
      overtime: line.overtime, parts: line.parts, overtimeApproved: (a.flags ?? []).includes('OVERTIME_APPROVED'), second,
      fix: a.fix ? { reason: a.fix.reason, added: !!a.fix.added } : null, // quản lý đã sửa / thêm lượt này
      note: a.walkout ? `Bỏ ca: ${a.walkout.penalty == null ? 'chờ đánh giá mức phạt' : a.walkout.penalty ? `phạt ${a.walkout.penalty.toLocaleString('vi-VN')}đ` : 'không phạt'}` : (a.flags ?? []).includes('OVERTIME_PENDING') ? `Có ${a.overtimeMinutes} phút tăng ca chờ duyệt (chưa tính)` : (a.flags ?? []).includes('OVERTIME_APPROVED') ? 'Đã gồm tăng ca được duyệt' : awaitsClose(a) ? 'Chờ quản lý duyệt giờ ra: chưa tính' : (a.flags ?? []).includes('EARLY_PENDING') ? 'Vào ca sớm chờ duyệt (phần vào sớm chưa tính)' : (a.flags ?? []).includes('EARLY_APPROVED') ? 'Đã gồm phần vào ca sớm được đồng ý' : second ? 'Ca thứ 2 trong ngày: tính mức tăng ca' : null,
    });
  }
  const today = vnDate(now);
  const asOf = lastDayOf(month) < today ? lastDayOf(month) : today;
  return {
    month,
    wage: wageDTO(effectiveAt(profile?.wageHistory, asOf)),
    overtimeRate: effectiveAt(profile?.wageHistory, asOf)?.overtimeRate ?? effectiveAt(rates.overtime, asOf)?.rate ?? null, // mức tăng ca đang áp dụng (riêng hoặc chung)
    upcomingWage: wageDTO(upcomingOf(profile?.wageHistory, today)),
    store: storeDTO(effectiveAt(rates.store, asOf)),
    summary: { ...sum, days: new Set(items.filter((i) => i.status === 'CLOSED').map((i) => i.workDate)).size },
    bonus, // thưởng nhiệm vụ: amount đã duyệt, pending chờ duyệt
    walkout,
    fines: { count: fined.length, amount: fined.reduce((n, f) => n + f.amount, 0) }, // phạt nhân viên, không gồm bỏ ca
    penaltyItems: penaltyItems.sort((x, y) => x.date.localeCompare(y.date)),
    pending,
    warnings: [...warnings],
    items,
    table: tableOf(month, items, (day) => {
      const own = effectiveAt(profile?.wageHistory, day);
      return own ? { rate: own.hourlyRate, overtimeRate: own.overtimeRate ?? effectiveAt(rates.overtime, day)?.rate ?? own.hourlyRate } : { rate: null, overtimeRate: null };
    }),
  };
}

/** Bảng chi tiết theo mẫu của quán: đủ ngày trong tháng, bên trái giờ làm, bên phải tăng ca; ngày nhiều ca / nhiều mức có thêm dòng.
 * rateOn(ngày) = giá tiền/h đang áp dụng ngày đó, ghi cho mọi ngày kể cả ngày nghỉ (01/01/2027). Chỉ để xem, tiền vẫn tính theo từng lượt. */
function tableOf(month, items, rateOn) {
  const rows = [];
  const total = { workMinutes: 0, workAmount: 0, overtimeMinutes: 0, overtimeAmount: 0 };
  const lastDay = Number(lastDayOf(month).slice(8));
  for (let d = 1; d <= lastDay; d += 1) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    const work = [];
    const overtime = [];
    for (const i of items.filter((x) => x.workDate === date)) {
      const side = i.second ? overtime : work; // ca thứ 2 trong ngày nằm bên tăng ca
      const mark = { ...(i.second ? { second: true } : {}), ...(i.fix ? { fix: i.fix } : {}) };
      if (i.status !== 'CLOSED') side.push({ inAt: i.checkInAt, outAt: null, minutes: 0, rate: null, amount: 0, attendanceId: i.id, ...mark });
      else if (i.second ? !i.parts.length : !i.parts.some((p) => !p.overtime)) side.push({ inAt: i.checkInAt, outAt: i.checkOutAt, minutes: 0, rate: null, amount: 0, attendanceId: i.id, ...mark }); // 0 phút vẫn hiện để sửa được
      for (const { overtime: isOt, inAt, outAt, minutes, rate, amount } of i.parts) {
        (isOt ? overtime : work).push({ inAt, outAt, minutes, rate, amount, attendanceId: i.id, ...(i.second || !isOt ? mark : {}) });
        total[isOt ? 'overtimeMinutes' : 'workMinutes'] += minutes;
        total[isOt ? 'overtimeAmount' : 'workAmount'] += amount;
      }
    }
    const day = rateOn(date);
    for (let k = 0; k < Math.max(1, work.length, overtime.length); k += 1) {
      rows.push({ day: d, date, rate: k === 0 || work[k] ? day.rate : null, overtimeRate: k === 0 || overtime[k] ? day.overtimeRate : null, work: work[k] ?? null, overtime: overtime[k] ?? null });
    }
  }
  return { rows, total };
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
  const [profile, rates] = await Promise.all([StaffProfile.findOne({ userId: uid }, { wageHistory: 1 }).lean(), loadRates()]);
  const sheet = await loadSheet(m);
  if (sheet?.closedAt) {
    // Tháng đã chốt: số liệu đóng băng + các khoản thưởng phạt, thực nhận
    const row = sheet.snapshot.rows.find((r) => r.id === String(uid));
    const frozen = sheet.snapshot.details[String(uid)];
    if (row && frozen) return { ...frozen, slip: { ...row.pay, closedAt: iso(sheet.closedAt) } };
  }
  return { ...(await monthOfUser(uid, m, rates, profile, now, null, sheet?.overtimeRates)), slip: null };
}

// ---------------- Quyền + bảng chốt lương tháng ----------------

const MANAGER_KEYS = ['shift.manage', 'staff.manage', 'user.manage'];
const CLOSE_DAY_KEY = () => storeSettingKey('payrollCloseDay');
const ENTRY_KEYS = ['bonusExtra', 'penalty', 'shortage', 'shirtHold', 'shirtReturn', 'advance'];
const locked = (message, reason) => new AppError('INVALID_STATE', message, [{ reason }]);

/** Quản lý = tài khoản Nhân viên có shift.manage, không có payroll.manage. actor null = gọi nội bộ (như chủ quán). */
const isManagerActor = (actor) => actor?.role === 'STAFF' && !actor.permissions?.has?.('payroll.manage');
function assertViewer(actor) {
  if (isManagerActor(actor) && (actor.staffType === 'COUNTER' || !actor.permissions?.has?.('shift.manage'))) throw new AppError('FORBIDDEN', 'Bạn không có quyền xem bảng lương');
}
const isManagerUser = (u) => {
  const p = resolvePermissions(u.role, u.permissions, u.revokedPermissions, staffTypeOf(u));
  return MANAGER_KEYS.some((k) => p.has(k));
};
/** Quản lý chỉ sửa lương / khoản của nhân viên thường, không sửa của mình và quản lý khác. ownWage: riêng mức lương thì tự đặt cho mình được. */
function assertCanEdit(actor, user, { ownWage = false } = {}) {
  assertViewer(actor);
  if (ownWage && String(user._id) === String(actor?.id)) return;
  if (isManagerActor(actor) && (String(user._id) === String(actor.id) || isManagerUser(user))) {
    throw new AppError('FORBIDDEN', 'Lương của quản lý do chủ quán nhập', [{ reason: 'MANAGER_PAY' }]);
  }
}

const loadSheet = (month) => PayrollSheet.findOne({ month }).lean();
async function loadCloseDay() {
  return (await Setting.findById(CLOSE_DAY_KEY()).lean())?.value?.day ?? null;
}
/** Ngày cuối quản lý còn nhập được cho tháng này (chủ quán đặt), null = không giới hạn. */
const deadlineOf = (month, closeDay) => (closeDay ? `${nextMonth(month)}-${String(closeDay).padStart(2, '0')}` : null);
/** null = sửa được; CLOSED = đã chốt; DEADLINE = quá hạn nhập (chỉ quản lý). */
function lockOf(sheet, month, closeDay, actor, now) {
  if (sheet?.closedAt) return 'CLOSED';
  const deadline = deadlineOf(month, closeDay);
  return isManagerActor(actor) && deadline && vnDate(now) > deadline ? 'DEADLINE' : null;
}
async function assertOpen(month, actor, now) {
  const [sheet, closeDay] = await Promise.all([loadSheet(month), loadCloseDay()]);
  const lock = lockOf(sheet, month, closeDay, actor, now);
  if (lock === 'CLOSED') throw locked('Lương tháng này đã chốt', 'PAYROLL_CLOSED');
  if (lock === 'DEADLINE') throw locked('Đã quá hạn nhập lương tháng này, hãy báo chủ quán', 'PAYROLL_DEADLINE');
  return sheet;
}
/** Sửa bảng tháng khi chưa chốt (tạo nếu chưa có). */
async function patchSheet(month, update) {
  try {
    await PayrollSheet.updateOne({ month }, { $setOnInsert: { month } }, { upsert: true });
  } catch (err) {
    if (err?.code !== 11000) throw err; // 2 người mở cùng lúc: đã có bảng
  }
  const res = await PayrollSheet.updateOne({ month, closedAt: null }, { ...update, $inc: { rev: 1 } });
  if (!res.matchedCount) throw locked('Lương tháng này đã chốt', 'PAYROLL_CLOSED');
}

/** Sửa công làm đổi lương tháng (bỏ ca, tiền phạt): chỉ khi tháng chưa chốt; tăng rev trong cùng transaction để chốt lương cùng lúc không bỏ sót. */
export async function withOpenPayroll(month, actor, now, fn) {
  await assertOpen(month, actor, now);
  await patchSheet(month, {}); // có bảng của tháng
  return mongoose.connection.transaction(async (session) => {
    const res = await PayrollSheet.updateOne({ month, closedAt: null }, { $inc: { rev: 1 } }, { session });
    if (!res.matchedCount) throw locked('Lương tháng này đã chốt', 'PAYROLL_CLOSED');
    return fn(session);
  });
}
/** Lương tháng này còn sửa được không: null / CLOSED / DEADLINE. */
export async function payrollLock(month, actor, now) {
  const [sheet, closeDay] = await Promise.all([loadSheet(month), loadCloseDay()]);
  return lockOf(sheet, month, closeDay, actor, now);
}

const entryDTO = (e) => ({ ...Object.fromEntries(ENTRY_KEYS.map((k) => [k, e?.[k] ?? 0])), note: e?.note ?? '' });
/** Các cột của bảng lương tổng. Thực nhận theo đúng công thức của quán, có thể âm. */
function payOfRow(salary, taskBonus, entry, autoPenalty = 0) {
  const bonus = taskBonus + entry.bonusExtra;
  const penalty = entry.penalty + autoPenalty; // nhập tay + bỏ ca + phạt nhân viên
  const { shortage, shirtHold, shirtReturn, advance } = entry;
  return { salary, bonus, penalty, shortage, shirtHold, shirtReturn, advance, net: salary + bonus - shirtHold + shirtReturn - penalty - shortage - advance };
}
const PAY_KEYS = ['salary', 'bonus', 'penalty', 'shortage', 'shirtHold', 'shirtReturn', 'advance', 'net'];

// ---------------- Bảng lương (chủ quán, quản lý) ----------------

/** Tính cả quán trong 1 tháng: rows (bảng tổng) + details (bảng chi tiết từng người). */
async function computeMonth(m, sheet, rates, now) {
  const today = vnDate(now);
  const [bonuses, fines, workedIds] = await Promise.all([bonusOf(null, m), finesOf(null, m), Attendance.distinct('userId', { workDate: { $gte: `${m}-01`, $lte: `${m}-31` } })]);
  const users = await User.find(
    { ...storeFilter(), role: 'STAFF', $or: [{ _id: { $in: [...workedIds, ...bonuses.keys(), ...fines.keys(), ...Object.keys(sheet?.entries ?? {})] } }, { status: 'ACTIVE', staffType: { $ne: 'COUNTER' } }] },
    { fullName: 1, status: 1, role: 1, staffType: 1, permissions: 1, revokedPermissions: 1 },
  )
    .sort({ fullName: 1 })
    .lean();
  const profiles = await StaffProfile.find({ userId: { $in: users.map((u) => u._id) } }, { userId: 1, employeeCode: 1, position: 1, wageHistory: 1 }).lean();
  const profileOf = new Map(profiles.map((p) => [String(p.userId), p]));
  const rows = [];
  const details = {};
  for (const u of users) {
    const id = String(u._id);
    const p = profileOf.get(id);
    const mo = await monthOfUser(u._id, m, rates, p, now, bonuses, sheet?.overtimeRates, fines);
    details[id] = mo;
    const entry = entryDTO(sheet?.entries?.[id]);
    rows.push({
      id,
      fullName: u.fullName ?? null,
      employeeCode: p?.employeeCode ?? null,
      position: p?.position ?? null,
      isManager: isManagerUser(u),
      active: u.status === 'ACTIVE',
      hasProfile: !!p,
      wage: wageDTO(effectiveAt(p?.wageHistory, today)),
      upcomingWage: mo.upcomingWage,
      summary: mo.summary,
      bonus: { amount: mo.bonus.amount, pending: mo.bonus.pending },
      pending: mo.pending,
      warnings: mo.warnings,
      entry,
      walkout: mo.walkout,
      fines: mo.fines,
      pay: payOfRow(mo.summary.amount, mo.bonus.amount, entry, mo.walkout.penalty + mo.fines.amount),
    });
  }
  return { rows, details };
}

/** Bảng tổng + chi tiết từng người (dùng cho màn lương và file Excel). Tháng đã chốt đọc bản đóng băng. */
export async function getPayrollBook({ month } = {}, now = new Date(), actor = null) {
  assertViewer(actor);
  assertMonth(month);
  const m = month ?? monthOf(now);
  const today = vnDate(now);
  const [sheet, rates, closeDay] = await Promise.all([loadSheet(m), loadRates(), loadCloseDay()]);
  const { rows: base, details } = sheet?.closedAt ? sheet.snapshot : await computeMonth(m, sheet, rates, now);
  const lock = lockOf(sheet, m, closeDay, actor, now);
  const manager = isManagerActor(actor);
  const rows = base.map((r) => {
    const mayEdit = !manager || (!r.isManager && r.id !== String(actor.id));
    return { ...r, canEditWage: (mayEdit || r.id === String(actor.id)) && r.hasProfile, canEdit: mayEdit && !lock };
  });
  return {
    details,
    payroll: {
      month: m,
      store: { current: storeDTO(effectiveAt(rates.store, today)), upcoming: storeDTO(upcomingOf(rates.store, today)), defaults: DEFAULT_NIGHT },
      overtime: { current: overtimeDTO(effectiveAt(rates.overtime, today)), upcoming: overtimeDTO(upcomingOf(rates.overtime, today)) },
      sheet: { lock, closedAt: iso(sheet?.closedAt), closeDay, deadline: deadlineOf(m, closeDay), monthOver: m < monthOf(now) },
      rows,
      totals: {
        staff: rows.filter((r) => r.summary.minutes > 0).length,
        minutes: rows.reduce((n, r) => n + r.summary.minutes, 0),
        amount: rows.reduce((n, r) => n + r.summary.amount, 0),
        bonus: rows.reduce((n, r) => n + r.bonus.amount, 0),
        noWage: rows.filter((r) => r.warnings.includes('NO_WAGE')).length,
        pending: rows.reduce((n, r) => n + r.pending.missingOut + (r.pending.closing ?? 0) + r.pending.overtimePending, 0),
        walkoutPending: rows.reduce((n, r) => n + (r.walkout?.pending ?? 0), 0), // lần bỏ ca chưa đánh giá
        pay: Object.fromEntries(PAY_KEYS.map((k) => [k, rows.reduce((n, r) => n + r.pay[k], 0)])),
      },
    },
  };
}

/** GET /payroll?month=: bảng lương cả quán + mức lương hiện tại của quán và từng người. */
export async function getPayroll(query = {}, now = new Date(), actor = null) {
  return (await getPayrollBook(query, now, actor)).payroll;
}

async function loadStaffProfile(userId) {
  const user = await User.findOne({ _id: userId, ...storeFilter(), role: 'STAFF' }, { fullName: 1, role: 1, staffType: 1, permissions: 1, revokedPermissions: 1 }).lean();
  if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  const profile = await StaffProfile.findOne({ userId: user._id }, { userId: 1, employeeCode: 1, wageHistory: 1 }).lean();
  return { user, profile };
}

/** GET /payroll/staff/:userId?month=: bảng chi tiết từng ngày của 1 nhân viên. */
export async function getStaffPay(userId, { month } = {}, now = new Date(), actor = null) {
  assertViewer(actor);
  assertMonth(month);
  const m = month ?? monthOf(now);
  const { user, profile } = await loadStaffProfile(userId);
  const sheet = await loadSheet(m);
  const out = (sheet?.closedAt && sheet.snapshot.details[String(user._id)]) || (await monthOfUser(user._id, m, await loadRates(), profile, now, null, sheet?.overtimeRates));
  return { user: { id: String(user._id), fullName: user.fullName ?? null, employeeCode: profile?.employeeCode ?? null }, history: (profile?.wageHistory ?? []).map(wageDTO).reverse(), ...out };
}

/** PUT /payroll/staff/:userId/entry: nhập các khoản tháng của 1 nhân viên (thưởng thêm, phạt, âm quầy, áo, ứng, ghi chú). */
export async function setEntry(userId, { month, ...input }, ctx, now = new Date()) {
  assertMonth(month);
  if (month > monthOf(now)) throw new AppError('VALIDATION_ERROR', 'Chưa tới tháng này', [{ field: 'month', reason: 'FUTURE_MONTH' }]);
  const { user } = await loadStaffProfile(userId);
  assertCanEdit(ctx.actor, user);
  const before = entryDTO((await assertOpen(month, ctx.actor, now))?.entries?.[String(user._id)]);
  const after = { ...before, ...input };
  await patchSheet(month, { $set: { [`entries.${user._id}`]: { ...after, updatedBy: ctx.actor.id, updatedAt: now } } });
  await AuditLog.create({ actorId: ctx.actor.id, action: 'PAYROLL_ENTRY_SET', entityType: 'User', entityId: user._id, before: { month, ...before }, after: { month, ...after }, requestId: ctx.requestId ?? null });
  return getPayroll({ month }, now, ctx.actor);
}

/** PUT /payroll/staff/:userId/overtime-rate: giá tăng ca riêng của 1 lượt (vd ngày lễ); rate null = về mức của nhân viên. */
export async function setOvertimeRate(userId, { attendanceId, rate }, ctx, now = new Date()) {
  const { user } = await loadStaffProfile(userId);
  assertCanEdit(ctx.actor, user);
  const a = await Attendance.findOne({ _id: attendanceId, userId: user._id }, { workDate: 1, flags: 1, shiftId: 1, plannedStartAt: 1 }).lean();
  const sameDay = a ? await Attendance.find({ userId: user._id, workDate: a.workDate }, { workDate: 1, shiftId: 1, plannedStartAt: 1 }).lean() : [];
  if (!a || !((a.flags ?? []).includes('OVERTIME_APPROVED') || isSecondShift(a, sameDay))) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt tăng ca đã duyệt');
  const month = a.workDate.slice(0, 7);
  const before = (await assertOpen(month, ctx.actor, now))?.overtimeRates?.[String(a._id)] ?? null;
  const key = `overtimeRates.${a._id}`;
  await patchSheet(month, rate == null ? { $unset: { [key]: 1 } } : { $set: { [key]: rate } });
  await AuditLog.create({ actorId: ctx.actor.id, action: 'PAYROLL_OVERTIME_RATE_SET', entityType: 'Attendance', entityId: a._id, before: { rate: before }, after: { rate: rate ?? null }, requestId: ctx.requestId ?? null });
  return getStaffPay(userId, { month }, now, ctx.actor);
}

/** PUT /payroll/close (chủ quán): chốt (đóng băng số liệu) hoặc mở lại lương 1 tháng đã qua. */
export async function setClosed({ month, closed }, ctx, now = new Date()) {
  assertMonth(month);
  if (month >= monthOf(now)) throw locked('Chỉ chốt được khi đã hết tháng', 'MONTH_NOT_OVER');
  const sheet = await loadSheet(month);
  if (closed === !!sheet?.closedAt) throw locked(closed ? 'Lương tháng này đã chốt' : 'Lương tháng này chưa chốt', closed ? 'PAYROLL_CLOSED' : 'PAYROLL_NOT_CLOSED');
  if (closed) {
    await patchSheet(month, {}); // có bảng để chốt (tháng chưa nhập khoản nào)
    const cur = await loadSheet(month);
    const { rows, details } = await computeMonth(month, cur, await loadRates(), now);
    const res = await PayrollSheet.updateOne({ month, closedAt: null, rev: cur.rev }, { $set: { closedAt: now, closedBy: ctx.actor.id, snapshot: { rows, details } } });
    if (!res.matchedCount) throw locked('Bảng lương vừa có người sửa, hãy xem lại rồi chốt', 'PAYROLL_CHANGED');
  } else {
    const res = await PayrollSheet.updateOne({ month, closedAt: { $ne: null } }, { $set: { closedAt: null, closedBy: null, snapshot: null }, $inc: { rev: 1 } });
    if (!res.matchedCount) throw locked('Lương tháng này chưa chốt', 'PAYROLL_NOT_CLOSED');
  }
  const out = await getPayroll({ month }, now, ctx.actor);
  await AuditLog.create({
    actorId: ctx.actor.id, action: closed ? 'PAYROLL_CLOSE' : 'PAYROLL_REOPEN', entityType: 'PayrollSheet', entityId: (await loadSheet(month))._id,
    before: { month, closed: !closed }, after: { month, closed, totals: out.totals.pay }, requestId: ctx.requestId ?? null,
  });
  return out;
}

/** PUT /payroll/close-day (chủ quán): hạn nhập = hết ngày `day` của tháng sau; quá hạn quản lý không sửa được nữa. null = bỏ hạn. */
export async function setCloseDay({ day, month }, ctx, now = new Date()) {
  const before = await loadCloseDay();
  await Setting.updateOne({ _id: CLOSE_DAY_KEY() }, { $set: { value: { day }, updatedBy: ctx.actor.id } }, { upsert: true });
  await AuditLog.create({ actorId: ctx.actor.id, action: 'PAYROLL_CLOSE_DAY_SET', entityType: 'Setting', entityId: new mongoose.Types.ObjectId(ctx.actor.id), before: { day: before }, after: { day }, requestId: ctx.requestId ?? null });
  return getPayroll({ month }, now, ctx.actor);
}

/** Từ 7h sáng ngày 1 (tới ngày 7 nếu máy chủ nghỉ): báo chủ quán + quản lý có bảng lương tháng vừa xong, mỗi tháng 1 lần. */
export async function notifyMonthEnd(now = new Date()) {
  const vn = new Date(now.getTime() + VN_MS);
  if (vn.getUTCDate() > 7 || (vn.getUTCDate() === 1 && vn.getUTCHours() < 7)) return 0;
  const month = prevMonth(monthOf(now));
  if (!(await Attendance.exists({ workDate: { $gte: `${month}-01`, $lte: `${month}-31` } }))) return 0;
  const sheet = await loadSheet(month);
  if (sheet?.closedAt || sheet?.notifiedAt) return 0;
  try {
    await PayrollSheet.updateOne({ month }, { $setOnInsert: { month } }, { upsert: true });
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }
  const mine = await PayrollSheet.findOneAndUpdate({ month, notifiedAt: null }, { $set: { notifiedAt: now } }).lean();
  if (!mine) return 0;
  const deadline = deadlineOf(month, await loadCloseDay());
  const users = await reviewersOf(null);
  const walkouts = await Attendance.countDocuments({ workDate: { $gte: `${month}-01`, $lte: `${month}-31` }, walkout: { $exists: true }, 'walkout.penalty': null });
  for (const u of users) {
    await notifySafe(u._id, {
      type: 'APPROVAL', title: `Bảng lương tháng ${month.slice(5)}/${month.slice(0, 4)}`, referenceType: 'PAYROLL', referenceId: mine._id, referenceCode: month,
      message: `Đã có bảng lương tổng của nhân viên. Kiểm tra và nhập thưởng, phạt, ứng${deadline ? ` trước hết ngày ${deadline.slice(8)}/${deadline.slice(5, 7)}` : ''} để chủ quán chốt lương.${walkouts ? ` Còn ${walkouts} lần bỏ ca chưa đánh giá, xem ở Quản lý chấm công, mục "Phạt".` : ''}`,
    });
  }
  return users.length;
}
export function startPayrollJob() {
  const tick = () => forEachStore(async () => {
    await notifyMonthEnd();
    await remindClosings();
  }).catch((err) => console.error('[lương] Lỗi:', err?.message ?? err));
  const timer = setInterval(tick, 30 * MINUTE);
  timer.unref();
  setTimeout(tick, 60 * 1000).unref();
  return timer;
}

// ---------------- Đặt mức lương ----------------

/** Thêm / thay dòng lịch sử cùng ngày áp dụng, giữ tối đa MAX_HISTORY dòng mới nhất. */
const upsertHistory = (history, row) =>
  [...(history ?? []).filter((h) => h.effectiveFrom !== row.effectiveFrom), row].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1)).slice(-MAX_HISTORY);

/** PUT /payroll/staff/:userId/wage: đặt lương theo giờ của 1 nhân viên, áp dụng từ ngày effectiveFrom. Quản lý tự đặt được cho mình (31/12/2026), chủ quán nhận thông báo. */
export async function setStaffWage(userId, { hourlyRate, overtimeRate, nightShift = false, effectiveFrom }, ctx, now = new Date()) {
  const day = effectiveFrom ?? vnDate(now);
  assertEffectiveFrom(day, now);
  const { user, profile } = await loadStaffProfile(userId);
  assertCanEdit(ctx.actor, user, { ownWage: true });
  if (staffTypeOf(user) === 'COUNTER') throw new AppError('VALIDATION_ERROR', 'Tài khoản quầy không chấm công nên không có lương', [{ field: 'userId', reason: 'COUNTER_ACCOUNT' }]);
  if (!profile) throw new AppError('NOT_FOUND', 'Tài khoản này chưa có hồ sơ nhân viên');
  await assertOpen(day.slice(0, 7), ctx.actor, now);
  const before = wageDTO(effectiveAt(profile.wageHistory, day));
  // Không gửi overtimeRate = giữ mức tăng ca đang có; null = tính như giờ thường
  const row = { effectiveFrom: day, hourlyRate, overtimeRate: overtimeRate === undefined ? (before?.overtimeRate ?? null) : overtimeRate, nightShift, setBy: ctx.actor.id, setAt: now };
  await StaffProfile.updateOne({ _id: profile._id }, { $set: { wageHistory: upsertHistory(profile.wageHistory, row) } });
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'PAYROLL_WAGE_SET', entityType: 'StaffProfile', entityId: profile._id,
    before, after: wageDTO(row), requestId: ctx.requestId ?? null,
  });
  if (String(user._id) === String(ctx.actor.id)) {
    const text = (w) => (w ? `${w.hourlyRate.toLocaleString('vi-VN')}đ/giờ${w.overtimeRate ? `, tăng ca ${w.overtimeRate.toLocaleString('vi-VN')}đ/giờ` : ''}${w.nightShift ? ', nhân viên khuya' : ''}` : 'chưa đặt');
    for (const r of (await reviewersOf(user._id)).filter((u) => u.role === 'BOSS')) {
      await notifySafe(r._id, { type: 'APPROVAL', title: 'Quản lý tự đổi mức lương', message: `${user.fullName ?? 'Quản lý'}: từ ${text(before)} thành ${text(row)}, áp dụng từ ${day.slice(8)}/${day.slice(5, 7)}/${day.slice(0, 4)}.`, referenceType: 'PAYROLL', referenceId: profile._id });
    }
  }
  return getStaffPay(userId, { month: monthOf(now) }, now, ctx.actor);
}

/** PUT /payroll/store-rates: mức ca tối thường + giờ khuya của quán, áp dụng từ ngày effectiveFrom. */
export async function setStoreRates({ eveningRate, nightStart = DEFAULT_NIGHT.nightStart, nightEnd = DEFAULT_NIGHT.nightEnd, effectiveFrom }, ctx, now = new Date()) {
  const day = effectiveFrom ?? vnDate(now);
  assertEffectiveFrom(day, now);
  if (nightStart === nightEnd) throw new AppError('VALIDATION_ERROR', 'Giờ khuya bắt đầu và kết thúc phải khác nhau', [{ field: 'nightEnd', reason: 'SAME_TIME' }]);
  const { store: history } = await loadRates();
  const before = storeDTO(effectiveAt(history, day));
  const row = { effectiveFrom: day, eveningRate, nightStart, nightEnd, setBy: ctx.actor.id, setAt: now };
  await Setting.updateOne({ _id: RATES_KEY() }, { $set: { value: { history: upsertHistory(history, row) }, updatedBy: ctx.actor.id } }, { upsert: true });
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'PAYROLL_STORE_RATES_SET', entityType: 'Setting', entityId: new mongoose.Types.ObjectId(ctx.actor.id),
    before, after: storeDTO(row), requestId: ctx.requestId ?? null,
  });
  return getPayroll({ month: monthOf(now) }, now);
}

/** PUT /payroll/default-overtime (chủ quán, quản lý): mức tăng ca chung cho mọi nhân viên từ ngày effectiveFrom. rate null = tính như giờ thường. Người có mức riêng vẫn theo mức riêng. */
export async function setDefaultOvertime({ rate, effectiveFrom }, ctx, now = new Date()) {
  assertViewer(ctx.actor);
  const day = effectiveFrom ?? vnDate(now);
  assertEffectiveFrom(day, now);
  await assertOpen(day.slice(0, 7), ctx.actor, now);
  const { overtime: history } = await loadRates();
  const before = overtimeDTO(effectiveAt(history, day));
  const row = { effectiveFrom: day, rate, setBy: ctx.actor.id, setAt: now };
  await Setting.updateOne({ _id: OVERTIME_KEY() }, { $set: { value: { history: upsertHistory(history, row) }, updatedBy: ctx.actor.id } }, { upsert: true });
  await AuditLog.create({
    actorId: ctx.actor.id, action: 'PAYROLL_DEFAULT_OVERTIME_SET', entityType: 'Setting', entityId: new mongoose.Types.ObjectId(ctx.actor.id),
    before, after: overtimeDTO(row), requestId: ctx.requestId ?? null,
  });
  return getPayroll({ month: monthOf(now) }, now, ctx.actor);
}
