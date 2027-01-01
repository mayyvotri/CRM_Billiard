import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { StaffProfile } from '../src/models/StaffProfile.js';
import { User } from '../src/models/User.js';
import { getMyPay, getPayroll, getStaffPay, nightMinutesOf, setStaffWage, setStoreRates } from '../src/services/payroll.service.js';

// Lương theo giờ – Đợt 5 (23/12/2026)
const at = (s) => new Date(s);
const NOW = at('2026-12-23T10:00:00+07:00');
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
let boss;
let huy; // nhân viên thường
let khoa; // nhân viên khuya
let BOSS;
let n = 0;
async function staff(fullName, over = {}) {
  const u = await User.create({ fullName, email: `p${++n}@t.vn`, role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE', ...over });
  await StaffProfile.create({ userId: u._id, employeeCode: `NV-${String(n).padStart(4, '0')}`, template: 'STAFF' });
  return u;
}
// 1 lượt chấm công đã tan ca (giờ công như attendance.service đã tính)
const work = (u, workDate, inAt, outAt, over = {}) =>
  Attendance.create({
    userId: u._id, workDate, checkInAt: at(inAt), checkOutAt: at(outAt), status: 'CLOSED',
    workedMinutes: Math.floor((at(outAt) - at(inAt)) / 60000), ...over,
  });
const me = (u) => ({ id: String(u._id), role: 'STAFF', staffType: 'EMPLOYEE' });

describe('Lương theo giờ', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
    BOSS = { actor: { id: String(boss._id), role: 'BOSS' }, requestId: 'req-p' };
    huy = await staff('Đặng Huy');
    khoa = await staff('Trần Khoa');
  });

  it('chia giờ khuya: 18:00 → 02:00 có 4 giờ khuya (22–06), đoạn ban ngày 0', () => {
    const night = { nightStart: '22:00', nightEnd: '06:00' };
    assert.equal(nightMinutesOf([[at('2026-12-21T18:00:00+07:00'), at('2026-12-22T02:00:00+07:00')]], night), 240);
    assert.equal(nightMinutesOf([[at('2026-12-21T08:00:00+07:00'), at('2026-12-21T16:00:00+07:00')]], night), 0);
    // sáng sớm (05:00 → 07:00) thuộc giờ khuya của đêm hôm trước
    assert.equal(nightMinutesOf([[at('2026-12-21T05:00:00+07:00'), at('2026-12-21T07:00:00+07:00')]], night), 60);
  });

  it('nhân viên khuya lên sớm: giờ trước 22:00 theo mức ca tối thường của quán, từ 22:00 theo lương riêng', async () => {
    await setStoreRates({ eveningRate: 25000, effectiveFrom: '2026-12-01' }, BOSS, NOW);
    await setStaffWage(String(khoa._id), { hourlyRate: 30000, nightShift: true, effectiveFrom: '2026-12-01' }, BOSS, NOW);
    await setStaffWage(String(huy._id), { hourlyRate: 22000, effectiveFrom: '2026-12-01' }, BOSS, NOW);
    // Khoa: 18:00 → 02:00 (ca tới hết khách) = 4h × 25k + 4h × 30k
    await work(khoa, '2026-12-21', '2026-12-21T18:00:00+07:00', '2026-12-22T02:00:00+07:00');
    // Huy: 16:00 → 23:00 = 7h × 22k, kể cả 1 giờ sau 22:00 (nhân viên thường không chia giờ khuya)
    await work(huy, '2026-12-21', '2026-12-21T16:00:00+07:00', '2026-12-21T23:00:00+07:00');

    const k = await getMyPay(me(khoa), {}, NOW);
    assert.deepEqual(k.summary, { minutes: 480, dayMinutes: 240, nightMinutes: 240, amount: 220000, days: 1 });
    assert.deepEqual([k.items[0].dayRate, k.items[0].nightRate], [25000, 30000]);
    assert.deepEqual(k.wage, { effectiveFrom: '2026-12-01', hourlyRate: 30000, overtimeRate: null, nightShift: true });
    const h = await getMyPay(me(huy), { month: '2026-12' }, NOW);
    assert.deepEqual(h.summary, { minutes: 420, dayMinutes: 420, nightMinutes: 0, amount: 154000, days: 1 });

    const all = await getPayroll({ month: '2026-12' }, NOW);
    assert.equal(all.totals.amount, 374000);
    assert.equal(all.totals.staff, 2);
    assert.deepEqual(all.store.current, { effectiveFrom: '2026-12-01', eveningRate: 25000, nightStart: '22:00', nightEnd: '06:00' });
    assert.ok(await AuditLog.exists({ action: 'PAYROLL_WAGE_SET' }));
    assert.ok(await AuditLog.exists({ action: 'PAYROLL_STORE_RATES_SET' }));
  });

  it('giờ công theo khung ca: về muộn chưa duyệt tăng ca không tính phần khuya ngoài ca; tăng ca đã duyệt thì tính', async () => {
    await setStoreRates({ eveningRate: 25000, effectiveFrom: '2026-12-01' }, BOSS, NOW);
    await setStaffWage(String(khoa._id), { hourlyRate: 30000, nightShift: true, effectiveFrom: '2026-12-01' }, BOSS, NOW);
    const shift = { plannedStartAt: at('2026-12-21T16:00:00+07:00'), plannedEndAt: at('2026-12-21T23:00:00+07:00') };
    // Ca tối 16–23, về 01:00: giờ công 7h15 (tới 23:15), 105 phút tăng ca chờ duyệt
    await work(khoa, '2026-12-21', '2026-12-21T16:00:00+07:00', '2026-12-22T01:00:00+07:00', { ...shift, workedMinutes: 435, overtimeMinutes: 105, flags: ['OVERTIME_PENDING'] });
    let k = await getMyPay(me(khoa), {}, NOW);
    assert.deepEqual([k.summary.dayMinutes, k.summary.nightMinutes], [360, 75]); // 16–22 thường, 22:00–23:15 khuya
    assert.deepEqual(k.pending, { open: 0, missingOut: 0, closing: 0, overtimePending: 1, overtimeMinutes: 105 });
    assert.match(k.items[0].note, /105 phút tăng ca chờ duyệt/);
    await Attendance.updateMany({}, { $set: { workedMinutes: 540, flags: ['OVERTIME_APPROVED'] } });
    k = await getMyPay(me(khoa), {}, NOW);
    assert.deepEqual([k.summary.dayMinutes, k.summary.nightMinutes, k.summary.amount], [360, 180, 6 * 25000 + 3 * 30000]);
  });

  it('đổi lương giữa tháng: ngày trước vẫn mức cũ; chưa đặt lương → cảnh báo; quên tan ca / đang làm → chưa tính', async () => {
    await setStaffWage(String(huy._id), { hourlyRate: 20000, effectiveFrom: '2026-12-01' }, BOSS, NOW);
    await setStaffWage(String(huy._id), { hourlyRate: 24000, effectiveFrom: '2026-12-15' }, BOSS, NOW);
    await work(huy, '2026-12-10', '2026-12-10T08:00:00+07:00', '2026-12-10T12:00:00+07:00');
    await work(huy, '2026-12-16', '2026-12-16T08:00:00+07:00', '2026-12-16T12:00:00+07:00');
    await Attendance.create({ userId: huy._id, workDate: '2026-12-20', checkInAt: at('2026-12-20T08:00:00+07:00'), status: 'MISSING_OUT' });
    await Attendance.create({ userId: huy._id, workDate: '2026-12-23', checkInAt: at('2026-12-23T08:00:00+07:00'), status: 'OPEN' });
    const h = await getStaffPay(String(huy._id), { month: '2026-12' }, NOW);
    assert.equal(h.summary.amount, 4 * 20000 + 4 * 24000);
    assert.deepEqual(h.history.map((x) => x.hourlyRate), [24000, 20000]);
    assert.equal(h.pending.missingOut, 1);
    assert.equal(h.pending.open, 1);
    assert.equal(h.items.find((i) => i.status === 'MISSING_OUT').amount, 0);

    await work(khoa, '2026-12-16', '2026-12-16T08:00:00+07:00', '2026-12-16T12:00:00+07:00');
    const row = (await getPayroll({}, NOW)).rows.find((r) => r.id === String(khoa._id));
    assert.deepEqual(row.warnings, ['NO_WAGE']);
    assert.equal(row.summary.amount, 0);
    // Khuya chưa có mức ca tối thường của quán → tạm tính theo lương riêng + cảnh báo
    await setStaffWage(String(khoa._id), { hourlyRate: 30000, nightShift: true, effectiveFrom: '2026-12-01' }, BOSS, NOW);
    const k = await getMyPay(me(khoa), {}, NOW);
    assert.deepEqual(k.warnings, ['NO_STORE_RATE']);
    assert.equal(k.summary.amount, 120000);
  });

  it('không sửa lương tháng đã qua (trước tháng trước); tài khoản quầy không có lương; cùng ngày áp dụng → thay', async () => {
    await assert.rejects(setStaffWage(String(huy._id), { hourlyRate: 20000, effectiveFrom: '2026-10-31' }, BOSS, NOW), reasonIs('EFFECTIVE_TOO_OLD'));
    await assert.rejects(setStoreRates({ eveningRate: 25000, effectiveFrom: '2026-10-01' }, BOSS, NOW), reasonIs('EFFECTIVE_TOO_OLD'));
    await assert.rejects(setStoreRates({ eveningRate: 25000, nightStart: '22:00', nightEnd: '22:00' }, BOSS, NOW), reasonIs('SAME_TIME'));
    const counter = await staff('Máy quầy', { staffType: 'COUNTER' });
    await assert.rejects(setStaffWage(String(counter._id), { hourlyRate: 20000 }, BOSS, NOW), reasonIs('COUNTER_ACCOUNT'));
    await setStaffWage(String(huy._id), { hourlyRate: 20000, effectiveFrom: '2026-11-01' }, BOSS, NOW);
    await setStaffWage(String(huy._id), { hourlyRate: 21000, effectiveFrom: '2026-11-01' }, BOSS, NOW);
    const p = await StaffProfile.findOne({ userId: huy._id }).lean();
    assert.deepEqual(p.wageHistory.map((w) => w.hourlyRate), [21000]);
    // Áp dụng từ tháng sau: hiện "sắp áp dụng"
    await setStaffWage(String(huy._id), { hourlyRate: 26000, effectiveFrom: '2027-01-01' }, BOSS, NOW);
    const row = (await getPayroll({}, NOW)).rows.find((r) => r.id === String(huy._id));
    assert.equal(row.wage.hourlyRate, 21000);
    assert.equal(row.upcomingWage.hourlyRate, 26000);
  });

  it('API: chủ quán xem / đặt được; quản lý xem được, không đổi mức quán; nhân viên và tài khoản quầy 403; nhân viên chỉ xem /me; lương không lộ trong danh sách tài khoản', async () => {
    const tok = (u, permissions) => `Bearer ${signToken({ role: u.role, userId: u._id, ...(permissions ? { permissions } : {}) })}`;
    const B = tok(boss);
    const put = await request(app).put(`/api/v1/payroll/staff/${huy._id}/wage`).set('Authorization', B).send({ hourlyRate: 25000 });
    assert.equal(put.status, 200);
    assert.equal(put.body.data.wage.hourlyRate, 25000);
    assert.equal((await request(app).put(`/api/v1/payroll/staff/${huy._id}/wage`).set('Authorization', B).send({ hourlyRate: 25000.5 })).status, 400);
    assert.equal((await request(app).put('/api/v1/payroll/store-rates').set('Authorization', B).send({ eveningRate: 500 })).status, 400);
    const list = await request(app).get('/api/v1/payroll?month=2026-12').set('Authorization', B);
    assert.equal(list.status, 200);
    assert.equal(list.headers['cache-control'], 'no-store');
    const manager = await staff('Quản lý', { permissions: ['shift.manage', 'payroll.manage'] });
    const M = tok(manager, ['shift.manage', 'payroll.manage']); // tài khoản Nhân viên luôn bị bỏ payroll.manage
    assert.equal((await request(app).get('/api/v1/payroll').set('Authorization', M)).status, 200);
    assert.equal((await request(app).put('/api/v1/payroll/store-rates').set('Authorization', M).send({ eveningRate: 25000 })).status, 403);
    assert.equal((await request(app).put('/api/v1/payroll/close').set('Authorization', M).send({ month: '2026-11', closed: true })).status, 403);
    assert.equal((await request(app).put('/api/v1/payroll/close-day').set('Authorization', M).send({ day: 5 })).status, 403);
    const desk = await staff('Quầy', { staffType: 'COUNTER', permissions: ['shift.manage'] });
    assert.equal((await request(app).get('/api/v1/payroll').set('Authorization', tok(desk, ['shift.manage']))).status, 403);
    assert.equal((await request(app).get('/api/v1/payroll').set('Authorization', tok(huy))).status, 403);
    const mine = await request(app).get('/api/v1/payroll/me').set('Authorization', tok(huy));
    assert.equal(mine.status, 200);
    assert.equal(mine.body.data.wage.hourlyRate, 25000);
    assert.equal((await request(app).get('/api/v1/payroll/me').set('Authorization', B)).status, 403);
    const users = await request(app).get('/api/v1/users').set('Authorization', B);
    assert.equal(users.status, 200);
    assert.doesNotMatch(JSON.stringify(users.body), /wageHistory|hourlyRate/);
  });
});
