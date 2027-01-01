import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { StaffProfile } from '../src/models/StaffProfile.js';
import { User } from '../src/models/User.js';
import { getMyPay, getPayroll, getStaffPay, notifyMonthEnd, setClosed, setCloseDay, setDefaultOvertime, setEntry, setOvertimeRate, setStaffWage, setStoreRates } from '../src/services/payroll.service.js';
import { addAttendance, fixAttendance } from '../src/services/attendance.service.js';
import { Shift } from '../src/models/Shift.js';
import { exportPayroll } from '../src/services/payrollExport.service.js';

// Bảng chốt lương tháng (30/12/2026)
const at = (s) => new Date(s);
const NOW = at('2026-12-03T10:00:00+07:00'); // lương tháng 11
const M = '2026-11';
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
let boss, quan, quan2, huy, BOSS, QUAN;
let n = 0;
async function staff(fullName, over = {}) {
  const u = await User.create({ fullName, email: `s${++n}@t.vn`, role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE', ...over });
  await StaffProfile.create({ userId: u._id, employeeCode: `NV-${String(n).padStart(4, '0')}`, template: 'STAFF' });
  return u;
}
const work = (u, workDate, inAt, outAt, over = {}) =>
  Attendance.create({ userId: u._id, workDate, checkInAt: at(inAt), checkOutAt: at(outAt), status: 'CLOSED', workedMinutes: Math.floor((at(outAt) - at(inAt)) / 60000), ...over });
// Ca 08–16, về 18:15: 8h15 trong khung + 2 giờ tăng ca đã duyệt
const withOt = (u) =>
  work(u, '2026-11-10', '2026-11-10T08:00:00+07:00', '2026-11-10T18:15:00+07:00', {
    plannedStartAt: at('2026-11-10T08:00:00+07:00'), plannedEndAt: at('2026-11-10T16:00:00+07:00'), overtimeMinutes: 120, flags: ['OVERTIME_APPROVED'],
  });
const wage = (u, body, who = BOSS) => setStaffWage(String(u._id), { effectiveFrom: '2026-11-01', ...body }, who, NOW);
const rowOf = (p, u) => p.rows.find((r) => r.id === String(u._id));

describe('Bảng chốt lương tháng', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
    BOSS = { actor: { id: String(boss._id), role: 'BOSS' } };
    quan = await staff('Quân', { permissions: ['shift.manage', 'staff.manage'] });
    quan2 = await staff('Quỳnh', { permissions: ['shift.manage'] });
    huy = await staff('Đặng Huy');
    QUAN = { actor: { id: String(quan._id), role: 'STAFF', staffType: 'EMPLOYEE', permissions: new Set(['shift.manage', 'staff.manage']) } };
  });

  it('quản lý tự đặt lương cho mình: có hiệu lực, chỉ báo chủ quán; khoản tháng của mình và lương quản lý khác vẫn không sửa được', async () => {
    await wage(quan, { hourlyRate: 30000 });
    await wage(quan, { hourlyRate: 35000, overtimeRate: 50000 }, QUAN);
    assert.equal((await getMyPay(QUAN.actor, { month: M }, NOW)).wage.hourlyRate, 35000);
    const p = await getPayroll({ month: M }, NOW, QUAN.actor);
    assert.deepEqual([rowOf(p, quan).canEditWage, rowOf(p, quan).canEdit, rowOf(p, quan2).canEditWage], [true, false, false]);
    const notes = await Notification.find({ title: 'Quản lý tự đổi mức lương' }).lean();
    assert.deepEqual(notes.map((x) => String(x.userId)), [String(boss._id)]);
    assert.match(notes[0].message, /Quân: từ 30\.000đ\/giờ thành 35\.000đ\/giờ, tăng ca 50\.000đ\/giờ, áp dụng từ 01\/11\/2026/);
    await assert.rejects(setStaffWage(String(huy._id), { hourlyRate: 90000, effectiveFrom: '2026-11-01' }, { actor: { id: String(huy._id), role: 'STAFF', staffType: 'EMPLOYEE', permissions: new Set() } }, NOW), (e) => e.code === 'FORBIDDEN');
  });

  it('tăng ca theo mức riêng của nhân viên, giá riêng từng lượt đè lên; bảng chi tiết đủ 30 ngày, tách 2 bên', async () => {
    await withOt(huy);
    await wage(huy, { hourlyRate: 24000 });
    assert.equal((await getStaffPay(String(huy._id), { month: M }, NOW)).summary.amount, 615 * 400); // chưa cài: như giờ thường
    await wage(huy, { hourlyRate: 24000, overtimeRate: 50000 }, QUAN);
    let d = await getStaffPay(String(huy._id), { month: M }, NOW);
    assert.equal(d.summary.amount, 495 * 400 + 100000);
    assert.deepEqual(d.items[0].overtime, { minutes: 120, rate: 50000, amount: 100000 });
    assert.equal(d.table.rows.length, 30);
    const r = d.table.rows[9];
    assert.deepEqual([r.work.minutes, r.work.rate, r.work.outAt], [495, 24000, '2026-11-10T09:15:00.000Z']);
    assert.deepEqual([r.overtime.inAt, r.overtime.outAt, r.overtime.minutes], ['2026-11-10T09:15:00.000Z', '2026-11-10T11:15:00.000Z', 120]);
    assert.deepEqual(d.table.total, { workMinutes: 495, workAmount: 198000, overtimeMinutes: 120, overtimeAmount: 100000 });
    d = await setOvertimeRate(String(huy._id), { attendanceId: r.overtime.attendanceId, rate: 75000 }, QUAN, NOW);
    assert.equal(d.table.total.overtimeAmount, 150000);
    d = await setOvertimeRate(String(huy._id), { attendanceId: r.overtime.attendanceId, rate: null }, QUAN, NOW);
    assert.equal(d.table.total.overtimeAmount, 100000);
    // Đổi lương mà không gửi mức tăng ca → giữ mức đang có
    await wage(huy, { hourlyRate: 30000 });
    assert.equal((await getStaffPay(String(huy._id), { month: M }, NOW)).wage.overtimeRate, 50000);
  });

  it('giá tiền/h ghi đủ mọi ngày kể cả ngày nghỉ, đổi theo ngày áp dụng, không làm đổi tiền', async () => {
    await withOt(huy);
    await wage(huy, { hourlyRate: 24000 });
    await wage(huy, { hourlyRate: 30000, overtimeRate: 50000, effectiveFrom: '2026-11-16' });
    const d = await getStaffPay(String(huy._id), { month: M }, NOW);
    assert.deepEqual([1, 15, 16, 30].map((x) => [d.table.rows[x - 1].rate, d.table.rows[x - 1].overtimeRate]), [[24000, 24000], [24000, 24000], [30000, 50000], [30000, 50000]]);
    assert.equal(d.table.total.workAmount + d.table.total.overtimeAmount, d.summary.amount);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await exportPayroll({ month: M }, BOSS, NOW)).buffer);
    const ws = wb.worksheets.find((w) => String(w.getCell('A1').value).includes('Đặng Huy'));
    assert.deepEqual([ws.getCell('E3').value, ws.getCell('E32').value, ws.getCell('F3').value.result ?? 0], [24000, 30000, 0]);
  });

  it('quản lý sửa công trực tiếp: tính lại giờ, trễ, tăng ca; ghi nhật ký, báo nhân viên + chủ quán; chặn đúng chỗ', async () => {
    const plan = { plannedStartAt: at('2026-11-10T08:00:00+07:00'), plannedEndAt: at('2026-11-10T16:00:00+07:00') };
    const a = await work(huy, '2026-11-10', '2026-11-10T08:30:00+07:00', '2026-11-10T16:00:00+07:00', { ...plan, lateMinutes: 30 });
    await wage(huy, { hourlyRate: 24000 });
    const fix = (inAt, outAt, o = {}, who = QUAN, id = a._id) => fixAttendance(String(id), { checkInAt: `2026-11-10T${inAt}:00+07:00`, checkOutAt: `2026-11-10T${outAt}:00+07:00`, reason: 'Máy hết pin', ...o }, who, NOW);
    let r = await fix('08:00', '18:15');
    assert.deepEqual([r.workedMinutes, r.lateMinutes, r.overtimeMinutes, r.flags], [495, 0, 0, ['CORRECTED']]);
    r = await fix('08:00', '18:15', { overtime: true });
    assert.deepEqual([r.workedMinutes, r.overtimeMinutes, r.flags], [615, 120, ['OVERTIME_APPROVED', 'CORRECTED']]);
    const d = await getStaffPay(String(huy._id), { month: M }, NOW);
    assert.deepEqual(d.table.rows[9].work.fix, { reason: 'Máy hết pin', added: false });
    assert.equal(d.table.rows[9].work.attendanceId, String(a._id));
    assert.equal(d.summary.amount, 615 * 400);
    r = await fix('08:00', '08:00'); // chấm nhầm: 0 phút, vẫn còn dòng để sửa lại
    assert.equal(r.workedMinutes, 0);
    assert.equal((await getStaffPay(String(huy._id), { month: M }, NOW)).table.rows[9].work.minutes, 0);
    const log = await AuditLog.findOne({ action: 'ATTENDANCE_FIX' }).sort({ _id: 1 }).lean();
    assert.deepEqual([log.before.workedMinutes, log.after.workedMinutes, log.after.reason], [450, 495, 'Máy hết pin']);
    assert.match((await Notification.findOne({ userId: huy._id }).sort({ _id: 1 }).lean()).message, /ngày 10\/11: từ .*08:30.* thành .*08:00.*Lý do: Máy hết pin/);
    assert.equal(await Notification.countDocuments({ userId: boss._id, title: 'Quản lý sửa công nhân viên' }), 3);

    await work(huy, '2026-11-10', '2026-11-10T17:00:00+07:00', '2026-11-10T20:00:00+07:00');
    await assert.rejects(fix('08:00', '17:30'), reasonIs('OVERLAP'));
    await assert.rejects(fix('16:00', '08:00'), reasonIs('TIME_INVALID'));
    await assert.rejects(fixAttendance(String(a._id), { checkInAt: '2026-11-12T08:00:00+07:00', checkOutAt: '2026-11-12T09:00:00+07:00', reason: 'Sai ngày' }, QUAN, NOW), reasonIs('WRONG_DAY'));
    const mine = await work(quan, '2026-11-10', '2026-11-10T08:00:00+07:00', '2026-11-10T09:00:00+07:00');
    const other = await work(quan2, '2026-11-10', '2026-11-10T08:00:00+07:00', '2026-11-10T09:00:00+07:00');
    await assert.rejects(fix('08:00', '10:00', {}, QUAN, mine._id), reasonIs('OWN_ATTENDANCE'));
    await assert.rejects(fix('08:00', '10:00', {}, QUAN, other._id), reasonIs('MANAGER_ATTENDANCE'));
    assert.equal((await fix('08:00', '10:00', {}, BOSS, mine._id)).workedMinutes, 120);
    await setCloseDay({ day: 2, month: M }, BOSS, NOW);
    await assert.rejects(fix('08:00', '16:00'), reasonIs('PAYROLL_DEADLINE'));
    await setClosed({ month: M, closed: true }, BOSS, NOW);
    await assert.rejects(fix('08:00', '16:00', {}, BOSS), reasonIs('PAYROLL_CLOSED'));
  });

  it('sửa lượt quên tan ca; thêm công bị thiếu: gắn đúng ca trong lịch, không có ca thì tính đủ giờ', async () => {
    const miss = await Attendance.create({ userId: huy._id, workDate: '2026-11-11', checkInAt: at('2026-11-11T08:00:00+07:00'), status: 'MISSING_OUT' });
    const r = await fixAttendance(String(miss._id), { checkInAt: '2026-11-11T08:00:00+07:00', checkOutAt: '2026-11-11T12:00:00+07:00', reason: 'Quên bấm' }, QUAN, NOW);
    assert.deepEqual([r.status, r.workedMinutes], ['CLOSED', 240]);

    await Shift.create({ name: 'Ca khuya', shiftDate: '2026-11-12', startAt: at('2026-11-12T22:00:00+07:00'), plannedStartAt: at('2026-11-12T22:00:00+07:00'), plannedEndAt: at('2026-11-13T06:00:00+07:00'), staffIds: [huy._id], scheduledBy: boss._id });
    const add = (inAt, outAt, who = QUAN, u = huy) => addAttendance({ userId: String(u._id), checkInAt: inAt, checkOutAt: outAt, reason: 'Điện thoại hỏng' }, who, NOW);
    const night = await add('2026-11-13T00:10:00+07:00', '2026-11-13T07:00:00+07:00'); // vào sau 0h: vẫn là công ngày 12
    assert.deepEqual([night.workDate, night.shiftName, night.lateMinutes, night.workedMinutes], ['2026-11-12', 'Ca khuya', 130, 365]);
    await assert.rejects(add('2026-11-13T05:00:00+07:00', '2026-11-13T08:00:00+07:00'), reasonIs('OVERLAP'));
    const free = await add('2026-11-20T09:00:00+07:00', '2026-11-20T11:00:00+07:00');
    assert.deepEqual([free.shiftId, free.workedMinutes], [null, 120]);
    await assert.rejects(add('2026-11-21T09:00:00+07:00', '2026-11-21T11:00:00+07:00', QUAN, quan), reasonIs('OWN_ATTENDANCE'));
    await assert.rejects(add('2026-12-04T09:00:00+07:00', '2026-12-04T11:00:00+07:00'), reasonIs('TIME_INVALID'));
    // Qua API: nhân viên thường không có quyền
    const body = { userId: String(huy._id), checkInAt: '2026-11-22T09:00:00+07:00', checkOutAt: '2026-11-22T11:00:00+07:00', reason: 'Thử' };
    const call = (perms) => request(app).post('/api/v1/attendance/manual').set('Authorization', `Bearer ${signToken({ role: 'STAFF', permissions: perms })}`).send(body);
    assert.equal((await call([])).status, 403);
    assert.equal((await request(app).put(`/api/v1/attendance/${miss._id}/times`).set('Authorization', `Bearer ${signToken({ role: 'BOSS' })}`).send({ checkInAt: 'x', reason: 'ab' })).status, 400);
  });

  it('mức tăng ca chung: quản lý đặt, áp dụng cho mọi người theo ngày; mức riêng và giá từng lượt đè lên; bỏ thì về giờ thường', async () => {
    await withOt(huy);
    await wage(huy, { hourlyRate: 24000 });
    const pay = () => getStaffPay(String(huy._id), { month: M }, NOW);
    const set = (rate, effectiveFrom, who = QUAN) => setDefaultOvertime({ rate, effectiveFrom }, who, NOW);
    await set(40000, '2026-11-11'); // ngày công 10/11 chưa áp dụng
    assert.equal((await pay()).table.total.overtimeAmount, 0 + 2 * 24000);
    const p = await set(36000, '2026-11-01');
    assert.deepEqual(p.overtime.current, { effectiveFrom: '2026-11-11', rate: 40000 });
    let d = await pay();
    assert.deepEqual([d.table.total.workAmount, d.table.total.overtimeAmount, d.overtimeRate], [198000, 72000, 40000]);
    assert.equal((await getMyPay({ id: String(huy._id), role: 'STAFF', staffType: 'EMPLOYEE' }, { month: M }, NOW)).table.total.overtimeAmount, 72000);
    await wage(huy, { hourlyRate: 24000, overtimeRate: 50000 });
    d = await pay();
    assert.deepEqual([d.table.total.overtimeAmount, d.overtimeRate], [100000, 50000]);
    await wage(huy, { hourlyRate: 24000, overtimeRate: null });
    await set(null, '2026-11-01', BOSS);
    assert.equal((await pay()).table.total.overtimeAmount, 48000);
    assert.equal(await AuditLog.countDocuments({ action: 'PAYROLL_DEFAULT_OVERTIME_SET' }), 3);
    // Tháng đã chốt thì không đặt lùi vào được; nhân viên thường không đặt được
    await setClosed({ month: M, closed: true }, BOSS, NOW);
    await assert.rejects(set(30000, '2026-11-05'), reasonIs('PAYROLL_CLOSED'));
    const send = (u, permissions, body) => request(app).put('/api/v1/payroll/default-overtime').set('Authorization', `Bearer ${signToken({ role: 'STAFF', userId: u._id, permissions })}`).send(body);
    assert.equal((await send(huy, [], { rate: 30000 })).status, 403);
    assert.equal((await send(quan, ['shift.manage'], { rate: 500 })).status, 400);
  });

  it('nhân viên khuya: 1 ca 2 mức = 2 dòng; tổng dòng = lương', async () => {
    await setStoreRates({ eveningRate: 25000, effectiveFrom: '2026-11-01' }, BOSS, NOW);
    await wage(huy, { hourlyRate: 30000, nightShift: true });
    await work(huy, '2026-11-10', '2026-11-10T18:00:00+07:00', '2026-11-11T02:00:00+07:00');
    const d = await getStaffPay(String(huy._id), { month: M }, NOW);
    assert.equal(d.table.rows.length, 31);
    assert.deepEqual(d.table.rows.slice(9, 11).map((r) => [r.day, r.work.minutes, r.work.rate]), [[10, 240, 25000], [10, 240, 30000]]);
    assert.equal(d.table.total.workAmount, d.summary.amount);
  });

  it('thực nhận đúng công thức của quán (có thể âm); quản lý không sửa được của mình và quản lý khác', async () => {
    await work(huy, '2026-11-10', '2026-11-10T08:00:00+07:00', '2026-11-10T18:00:00+07:00');
    await wage(huy, { hourlyRate: 24000 });
    let p = await setEntry(String(huy._id), { month: M, bonusExtra: 50000, penalty: 10000, shortage: 20000, shirtHold: 100000, shirtReturn: 30000, advance: 200000, note: 'thế ca' }, QUAN, NOW);
    let r = rowOf(p, huy);
    assert.deepEqual(r.pay, { salary: 240000, bonus: 50000, penalty: 10000, shortage: 20000, shirtHold: 100000, shirtReturn: 30000, advance: 200000, net: -10000 });
    assert.equal(p.totals.pay.net, -10000);
    assert.equal(r.canEdit, true);
    // Chỉ gửi 1 khoản → các khoản khác giữ nguyên
    p = await setEntry(String(huy._id), { month: M, advance: 0 }, QUAN, NOW);
    r = rowOf(p, huy);
    assert.deepEqual([r.pay.net, r.entry.note], [190000, 'thế ca']);
    assert.equal(await AuditLog.countDocuments({ action: 'PAYROLL_ENTRY_SET' }), 2);
    for (const u of [quan, quan2]) {
      assert.equal(rowOf(p, u).canEdit, false);
      await assert.rejects(setEntry(String(u._id), { month: M, advance: 1 }, QUAN, NOW), reasonIs('MANAGER_PAY'));
    }
    await assert.rejects(wage(quan2, { hourlyRate: 90000 }, QUAN), reasonIs('MANAGER_PAY'));
    await setEntry(String(quan._id), { month: M, advance: 1000 }, BOSS, NOW);
    await assert.rejects(setEntry(String(huy._id), { month: '2027-01', advance: 1 }, BOSS, NOW), reasonIs('FUTURE_MONTH'));
  });

  it('chốt: đóng băng số liệu, không sửa được; mở lại thì tính theo số mới; chưa hết tháng không chốt', async () => {
    const a = await work(huy, '2026-11-10', '2026-11-10T08:00:00+07:00', '2026-11-10T18:00:00+07:00');
    await wage(huy, { hourlyRate: 24000 });
    await setEntry(String(huy._id), { month: M, advance: 40000 }, QUAN, NOW);
    await assert.rejects(setClosed({ month: '2026-12', closed: true }, BOSS, NOW), reasonIs('MONTH_NOT_OVER'));
    const p = await setClosed({ month: M, closed: true }, BOSS, NOW);
    assert.equal(p.sheet.lock, 'CLOSED');
    await Attendance.updateOne({ _id: a._id }, { $set: { workedMinutes: 60 } });
    assert.equal(rowOf(await getPayroll({ month: M }, NOW), huy).pay.net, 200000);
    assert.equal((await getStaffPay(String(huy._id), { month: M }, NOW)).summary.amount, 240000);
    const mine = await getMyPay({ id: String(huy._id), role: 'STAFF', staffType: 'EMPLOYEE' }, { month: M }, NOW);
    assert.deepEqual([mine.slip.net, mine.slip.advance, mine.summary.amount], [200000, 40000, 240000]);
    await assert.rejects(setEntry(String(huy._id), { month: M, advance: 1 }, BOSS, NOW), reasonIs('PAYROLL_CLOSED'));
    await assert.rejects(wage(huy, { hourlyRate: 30000 }), reasonIs('PAYROLL_CLOSED'));
    await assert.rejects(setClosed({ month: M, closed: true }, BOSS, NOW), reasonIs('PAYROLL_CLOSED'));
    const open = await setClosed({ month: M, closed: false }, BOSS, NOW);
    assert.equal(rowOf(open, huy).pay.salary, 24000);
    assert.equal(await AuditLog.countDocuments({ action: { $in: ['PAYROLL_CLOSE', 'PAYROLL_REOPEN'] } }), 2);
  });

  it('hạn nhập: quá hạn quản lý không sửa được, chủ quán vẫn sửa', async () => {
    const p = await setCloseDay({ day: 2, month: M }, BOSS, NOW);
    assert.deepEqual([p.sheet.deadline, p.sheet.lock], ['2026-12-02', null]);
    assert.equal((await getPayroll({ month: M }, NOW, QUAN.actor)).sheet.lock, 'DEADLINE');
    await assert.rejects(setEntry(String(huy._id), { month: M, advance: 1 }, QUAN, NOW), reasonIs('PAYROLL_DEADLINE'));
    await assert.rejects(wage(huy, { hourlyRate: 30000 }, QUAN), reasonIs('PAYROLL_DEADLINE'));
    await setEntry(String(huy._id), { month: M, advance: 1 }, BOSS, NOW);
    await setCloseDay({ day: 3, month: M }, BOSS, NOW); // hết ngày 3 mới quá hạn
    await setEntry(String(huy._id), { month: M, advance: 2 }, QUAN, NOW);
  });

  it('đầu tháng báo chủ quán + quản lý đúng 1 lần, từ 7h sáng', async () => {
    await work(huy, '2026-11-10', '2026-11-10T08:00:00+07:00', '2026-11-10T18:00:00+07:00');
    assert.equal(await notifyMonthEnd(at('2026-12-01T06:00:00+07:00')), 0);
    assert.equal(await notifyMonthEnd(at('2026-12-01T07:10:00+07:00')), 3);
    assert.equal(await notifyMonthEnd(at('2026-12-01T07:40:00+07:00')), 0);
    assert.equal(await Notification.countDocuments({ referenceType: 'PAYROLL', referenceCode: M }), 3);
    assert.equal(await Notification.countDocuments({ userId: huy._id }), 0);
  });

  it('Excel: trang tổng đúng cột + công thức, bấm tên tới trang chi tiết; tên trùng / ký tự lạ vẫn mở được; API tải file', async () => {
    const twin = await staff('Đặng Huy');
    await staff("A/B: [x]'");
    await withOt(huy);
    await wage(huy, { hourlyRate: 24000, overtimeRate: 50000 });
    await setEntry(String(huy._id), { month: M, penalty: 8000, note: 'thế ca' }, BOSS, NOW);
    const f = await exportPayroll({ month: M }, BOSS, NOW);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(f.buffer);
    const ws = wb.worksheets[0];
    assert.equal(ws.getCell('A1').value, 'BẢNG CHỐT LƯƠNG THƯỞNG PHẠT NHÂN VIÊN THÁNG 11');
    assert.deepEqual(ws.getRow(2).values.slice(1, 10), ['TÊN NV', 'LƯƠNG', 'THƯỞNG', 'PHẠT', 'ÂM QUẦY/KHO', 'Giữ Áo', 'Trả Áo', 'ỨNG', 'THỰC NHẬN']);
    let row = 0;
    ws.eachRow((r, i) => { if (r.getCell(10).value === 'thế ca') row = i; });
    assert.deepEqual(ws.getCell(row, 9).value, { formula: `(B${row}+C${row})-F${row}+G${row}-D${row}-E${row}-H${row}`, result: 290000 });
    assert.match(ws.getCell(row, 1).value.hyperlink, /^#'Đặng Huy( \(2\))?'!A1$/);
    assert.equal(wb.worksheets.length, 1 + (await User.countDocuments({ role: 'STAFF' })));
    assert.equal(wb.worksheets.filter((s) => s.name.startsWith('Đặng Huy')).length, 2);
    const d = wb.getWorksheet(/'(.+)'/.exec(ws.getCell(row, 1).value.hyperlink)[1]);
    assert.equal(d.getCell('A1').value, 'Tên nhân viên: Đặng Huy');
    assert.equal(d.getCell('F12').value.result, 198000);
    assert.equal(d.getCell('M12').value.result, 100000);
    const inCell = d.getCell('B12').value; // exceljs đọc ô giờ thành Date tính từ 30/12/1899
    assert.equal(inCell instanceof Date ? inCell.toISOString().slice(11, 16) : inCell, inCell instanceof Date ? '08:00' : 8 / 24);
    const tok = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
    const res = await request(app).get(`/api/v1/payroll/export?month=${M}`).set('Authorization', tok);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-disposition'], /bang-luong-2026-11\.xlsx/);
    assert.equal((await request(app).put(`/api/v1/payroll/staff/${twin._id}/entry`).set('Authorization', tok).send({ month: M, advance: -5 })).status, 400);
    assert.equal((await request(app).get('/api/v1/payroll/export').set('Authorization', `Bearer ${signToken({ role: 'STAFF', userId: huy._id })}`)).status, 403);
  });
});
