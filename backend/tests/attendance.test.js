import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { Shift } from '../src/models/Shift.js';
import { Store } from '../src/models/Store.js';
import { StaffProfile } from '../src/models/StaffProfile.js';
import { User } from '../src/models/User.js';
import { AttendanceRequest } from '../src/models/AttendanceRequest.js';
import { Notification } from '../src/models/Notification.js';
import { getPayroll, getStaffPay, setClosed, setOvertimeRate } from '../src/services/payroll.service.js';
import { Setting } from '../src/models/Setting.js';
import { addAttendance, approveRequest, clock, createCorrection, endForWalkout, getDayBoard, getMyToday, listWalkouts, fixAttendance, listClosings, refreshEarly, remindClosings, requestUnscheduled, reviewWalkout, setClosing, undoWalkout } from '../src/services/attendance.service.js';
import { runWithStore, storeSettingKey } from '../src/utils/tenant.js';

// Chấm công: /api/v1/attendance
const MIN = 60_000;
const HOUR = 60 * MIN;
let staff;
let other;
let boss;
const auth = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
const get = (url, u, perms) => request(app).get(`/api/v1/attendance${url}`).set('Authorization', auth(u, perms));
// Phải dùng Wi-Fi quán đã lưu + điện thoại đã gắn
const IP = '203.0.113.7';
const dev = (u) => `device-${u._id}`;
const saveWifi = () => Setting.create({ _id: storeSettingKey('attendanceWifi'), value: [{ net: `v4:${IP}`, label: 'Wi-Fi quán', addedAt: new Date() }] });
const post = (u, body) =>
  request(app).post('/api/v1/attendance/clock').set('Authorization', auth(u)).set('X-Device-Id', dev(u)).set('CF-Connecting-IP', IP).send(body);
const actor = (u) => ({ id: u._id.toString(), role: u.role });
const at = (iso) => new Date(iso);
// Gọi thẳng service để điều khiển đồng hồ
const clockAt = (u, action, t) => clock(actor(u), { action }, t, { ip: IP, deviceId: dev(u) });
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const plan = (start, end, staffIds, o = {}) =>
  Shift.create({ name: 'Ca tối', shiftDate: new Date(start.getTime() + 7 * HOUR).toISOString().slice(0, 10), startAt: start, plannedStartAt: start, plannedEndAt: end, staffIds, scheduledBy: boss._id, status: 'SCHEDULED', ...o });
// Ca đang diễn ra theo giờ thật (cho test gọi API)
const planNow = (staffIds) => plan(new Date(Date.now() - HOUR), new Date(Date.now() + 5 * HOUR), staffIds);

describe('Chấm công bằng Wi-Fi quán', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    staff = await User.create({ fullName: 'Lê Mai', email: 'mai@t.vn', role: 'STAFF', status: 'ACTIVE' });
    other = await User.create({ fullName: 'Võ Phát', email: 'phat@t.vn', role: 'STAFF', status: 'ACTIVE' });
    boss = await User.create({ fullName: 'Boss', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
    await saveWifi();
  });

  it('mã QR đã bỏ: /qr và /scan không còn', async () => {
    assert.equal((await get('/qr', boss)).status, 404);
    assert.equal((await request(app).post('/api/v1/attendance/scan').set('Authorization', auth(staff)).send({ token: 'x', action: 'IN' })).status, 404);
  });

  it('API: vào ca → đang làm; vào lần nữa 409; tan ca → CLOSED; tan ca lần nữa 409', async () => {
    await planNow([staff._id]);
    const inRes = await post(staff, { action: 'IN' });
    assert.equal(inRes.status, 200);
    assert.equal(inRes.body.data.status, 'OPEN');
    assert.equal((await get('/me/today', staff)).body.data.current.id, inRes.body.data.id);
    const again = await post(staff, { action: 'IN' });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.details[0].reason, 'ALREADY_CHECKED_IN');
    assert.equal((await post(staff, { action: 'OUT' })).body.data.status, 'CLOSED');
    const outAgain = await post(staff, { action: 'OUT' });
    assert.equal(outAgain.status, 409);
    assert.equal(outAgain.body.error.details[0].reason, 'NOT_CHECKED_IN');
  });

  it('ca tới hết khách: tan ca chưa tính công, quản lý duyệt từng người (đúng giờ bấm / sửa giờ), duyệt lại được', async () => {
    const third = await User.create({ fullName: 'Trần An', email: 'an@t.vn', role: 'STAFF', status: 'ACTIVE' });
    const night = await plan(at('2026-12-22T22:00:00+07:00'), null, [staff._id, other._id, third._id], { name: 'Ca khuya', untilClose: true });
    const ctx = { actor: actor(boss) };
    const now = at('2026-12-25T09:00:00+07:00'); // duyệt sau vài ngày vẫn được
    await clockAt(staff, 'IN', at('2026-12-22T21:55:00+07:00'));
    await clockAt(other, 'IN', at('2026-12-22T22:12:00+07:00'));
    await clockAt(third, 'IN', at('2026-12-22T22:00:00+07:00'));
    const out = await clockAt(staff, 'OUT', at('2026-12-23T03:00:00+07:00'));
    assert.deepEqual([out.status, out.workedMinutes, out.closePending], ['CLOSED', 0, true]);
    await clockAt(other, 'OUT', at('2026-12-23T04:00:00+07:00')); // third quên bấm
    const mineOf = async (u, t = now) => (await getPayroll({ month: '2026-12' }, t)).rows.find((r) => r.id === String(u._id));
    const before = await mineOf(staff);
    assert.deepEqual([before.summary.minutes, before.pending.closing], [0, 1]);
    const row = (u) => Attendance.findOne({ userId: u._id }).lean();
    const ok = async (...list) => setClosing(night._id, { people: await Promise.all(list.map(async ([u, endAt]) => ({ attendanceId: String((await row(u))._id), endAt }))) }, ctx, now);

    // Nhắc 1 lần từ 12:00 trưa hôm sau
    assert.equal(await remindClosings(at('2026-12-23T11:50:00+07:00')), 0);
    assert.equal(await remindClosings(at('2026-12-23T12:05:00+07:00')), 1);
    assert.equal(await remindClosings(at('2026-12-23T12:35:00+07:00')), 0);

    const list = await listClosings(actor(boss), now);
    assert.deepEqual([list.pending, list.items[0].waiting], [1, 3]);
    assert.deepEqual(list.items[0].people.map((p) => p.lateMinutes), [0, 0, 12]); // theo giờ vào ca

    // Đúng giờ → duyệt 1 người, không cộng 15 phút; 2 người kia vẫn chờ
    const one = await ok([staff, '2026-12-23T03:00:00+07:00']);
    assert.deepEqual([one.pending, one.items[0].waiting, one.items[0].closedBy], [1, 2, 'Boss']);
    const paid = await mineOf(staff);
    assert.deepEqual([paid.summary.minutes, paid.pending.closing], [300, 0]);
    assert.equal((await Shift.findById(night._id).lean()).closing, undefined);

    await assert.rejects(ok([other, '2026-12-22T22:00:00+07:00']), reasonIs('TIME_INVALID'));
    await assert.rejects(ok([other, '2026-12-25T10:00:00+07:00']), reasonIs('TIME_INVALID'));
    // Sửa giờ ra (bấm 04:00 → 03:00) + nhập giờ cho người quên bấm
    const done = await ok([other, '2026-12-23T03:00:00+07:00'], [third, '2026-12-23T02:30:00+07:00']);
    assert.deepEqual([done.pending, done.items[0].status], [0, 'DONE']);
    const fixed = await row(other);
    assert.deepEqual([fixed.workedMinutes, fixed.checkOutAt.toISOString(), fixed.pressedOutAt.toISOString()], [288, '2026-12-22T20:00:00.000Z', '2026-12-22T21:00:00.000Z']);
    const forgot = await row(third);
    assert.deepEqual([forgot.status, forgot.workedMinutes, forgot.pressedOutAt], ['CLOSED', 270, null]);
    const notes = await Notification.find({ title: 'Đã duyệt giờ ca khuya' }).lean();
    assert.equal(notes.length, 3);
    assert.match(notes.find((n) => String(n.userId) === String(other._id)).message, /sửa giờ ra từ 04:00 23\/12 thành 03:00 23\/12/);

    // Duyệt lại: giờ nhân viên tự bấm vẫn giữ
    await ok([other, '2026-12-23T03:30:00+07:00']);
    assert.deepEqual([(await row(other)).workedMinutes, (await row(other)).pressedOutAt.toISOString()], [318, '2026-12-22T21:00:00.000Z']);

    // Đã sửa công riêng → không duyệt đè ở đây
    await fixAttendance(String((await row(other))._id), { checkInAt: '2026-12-22T22:00:00+07:00', checkOutAt: '2026-12-23T03:00:00+07:00', reason: 'Ở lại kiểm kho' }, ctx, now);
    await assert.rejects(ok([other, '2026-12-23T02:30:00+07:00']), reasonIs('ATTENDANCE_CHANGED'));

    // Tháng đã chốt lương → không đổi được
    await setClosed({ month: '2026-12', closed: true }, ctx, at('2027-01-02T09:00:00+07:00'));
    await assert.rejects(ok([staff, '2026-12-23T01:00:00+07:00']), reasonIs('PAYROLL_CLOSED'));
  });

  it('ca tới hết khách: vào ca không hỏi thay ai; duyệt khi còn đang làm → ra ca luôn, không vào lại; không phải gửi sửa công', async () => {
    await plan(at('2026-12-22T16:00:00+07:00'), at('2026-12-22T23:00:00+07:00'), [other._id]);
    const night = await plan(at('2026-12-22T22:00:00+07:00'), null, [staff._id], { name: 'Ca khuya', untilClose: true });
    const third = await User.create({ fullName: 'Trần An', email: 'an@t.vn', role: 'STAFF', status: 'ACTIVE' });
    await plan(at('2026-12-23T08:00:00+07:00'), at('2026-12-23T16:00:00+07:00'), [third._id], { name: 'Ca sáng' });
    const evening = await clockAt(other, 'IN', at('2026-12-22T16:00:00+07:00'));
    assert.deepEqual((await getMyToday(actor(staff), at('2026-12-22T22:00:00+07:00'))).reliefOptions, []);
    // Bản cũ của ứng dụng còn gửi người thay → bỏ qua, người ca tối không bị giao ca
    await clock(actor(staff), { action: 'IN', relieves: evening.id }, at('2026-12-22T22:00:00+07:00'), { ip: IP, deviceId: dev(staff) });
    assert.ok(!(await Attendance.findById(evening.id).lean()).relief);
    await clockAt(other, 'OUT', at('2026-12-22T23:00:00+07:00'));
    assert.deepEqual((await getMyToday(actor(third), at('2026-12-23T07:55:00+07:00'))).reliefOptions, []);

    const a0 = await Attendance.findOne({ userId: staff._id }).lean();
    await setClosing(night._id, { people: [{ attendanceId: String(a0._id), endAt: '2026-12-23T01:30:00+07:00' }] }, { actor: actor(boss) }, at('2026-12-23T01:31:00+07:00'));
    const a = await Attendance.findOne({ userId: staff._id }).lean();
    assert.deepEqual([a.status, a.workedMinutes], ['CLOSED', 210]);
    await assert.rejects(clockAt(staff, 'IN', at('2026-12-23T01:40:00+07:00')), reasonIs('NOT_SCHEDULED'));
    await Attendance.updateOne({ _id: a._id }, { $set: { status: 'MISSING_OUT', checkOutAt: null, closeAt: null } });
    await assert.rejects(createCorrection(actor(staff), { attendanceId: a._id, checkOutAt: '2026-12-23T01:30:00+07:00', reason: 'quên bấm' }, at('2026-12-23T20:00:00+07:00')), reasonIs('CLOSE_BY_MANAGER'));
  });

  it('làm 2 ca trong ngày: vào 1 lần, tan 1 lần, tự tách ở giờ bắt đầu ca thứ 2; ca sau tính mức tăng ca', async () => {
    const night = await plan(at('2026-12-22T21:00:00+07:00'), at('2026-12-23T02:00:00+07:00'), [staff._id], { name: 'Ca 21h' });
    await plan(at('2026-12-22T16:00:00+07:00'), at('2026-12-22T23:00:00+07:00'), [staff._id, other._id]);
    const close = await plan(at('2026-12-22T22:00:00+07:00'), null, [other._id], { name: 'Ca khuya', untilClose: true });
    for (const u of [staff, other]) await StaffProfile.create({ userId: u._id, employeeCode: `NV-${u.fullName}`, template: 'STAFF', wageHistory: [{ effectiveFrom: '2026-12-01', hourlyRate: 25000, overtimeRate: 40000 }] });
    await clockAt(staff, 'IN', at('2026-12-22T16:00:00+07:00'));
    await clockAt(other, 'IN', at('2026-12-22T16:00:00+07:00'));
    assert.deepEqual((await getMyToday(actor(staff), at('2026-12-22T18:00:00+07:00'))).secondShift, { name: 'Ca 21h', startAt: '2026-12-22T14:00:00.000Z' });
    // Tới giờ ca sau: tự chuyển, chạy nhiều lần cùng lúc vẫn chỉ 1 lượt
    const t = at('2026-12-22T22:04:00+07:00');
    await Promise.all([1, 2, 3].map(() => refreshEarly(t)));
    const rows = (u) => Attendance.find({ userId: u._id }).sort({ checkInAt: 1 }).lean();
    assert.deepEqual((await rows(staff)).map((r) => [r.shiftName, r.status, r.workedMinutes, r.earlyMinutes, r.lateMinutes]), [['Ca tối', 'CLOSED', 300, 0, 0], ['Ca 21h', 'OPEN', 0, 0, 0]]);
    assert.equal(String((await rows(staff))[1].shiftId), String(night._id));
    await clockAt(staff, 'OUT', at('2026-12-23T02:00:00+07:00'));
    await clockAt(other, 'OUT', at('2026-12-23T03:00:00+07:00'));
    const now = at('2026-12-23T10:00:00+07:00');
    const payOfUser = async (u) => (await getPayroll({ month: '2026-12' }, now)).rows.find((r) => r.id === String(u._id));
    // 16–21 = 5h × 25k, 21–02 = 5h × 40k
    assert.equal((await payOfUser(staff)).summary.amount, 125000 + 200000);
    // 16–22 cơ bản; 22–hết khách chờ quản lý duyệt rồi mới tính tăng ca
    assert.equal((await payOfUser(other)).summary.amount, 150000);
    await setClosing(close._id, { people: [{ attendanceId: String((await rows(other))[1]._id), endAt: '2026-12-23T03:00:00+07:00' }] }, { actor: actor(boss) }, now);
    assert.equal((await payOfUser(other)).summary.amount, 150000 + 200000);
    const day = (await getStaffPay(String(other._id), { month: '2026-12' }, now)).table.rows.find((r) => r.date === '2026-12-22');
    assert.deepEqual([day.work.minutes, day.work.rate, day.overtime.minutes, day.overtime.rate, day.overtime.second], [360, 25000, 300, 40000, true]);
    // Giá tăng ca riêng của 1 lượt: đặt được cho ca thứ 2, không đặt được cho ca đầu
    const [first, second] = await rows(other);
    await setOvertimeRate(String(other._id), { attendanceId: String(second._id), rate: 50000 }, { actor: actor(boss) }, now);
    assert.equal((await payOfUser(other)).summary.amount, 150000 + 250000);
    await assert.rejects(setOvertimeRate(String(other._id), { attendanceId: String(first._id), rate: 50000 }, { actor: actor(boss) }, now));
  });

  it('làm 2 ca: về trước ca thứ 2 thì không tách; thêm công tay qua 2 ca cũng tự tách', async () => {
    await plan(at('2026-12-22T16:00:00+07:00'), at('2026-12-22T23:00:00+07:00'), [staff._id, other._id]);
    await plan(at('2026-12-22T21:00:00+07:00'), at('2026-12-23T02:00:00+07:00'), [staff._id, other._id], { name: 'Ca 21h' });
    await clockAt(staff, 'IN', at('2026-12-22T16:00:00+07:00'));
    const out = await clockAt(staff, 'OUT', at('2026-12-22T20:58:00+07:00'));
    assert.deepEqual([out.workedMinutes, out.earlyMinutes], [298, 0]);
    await refreshEarly(at('2026-12-22T21:05:00+07:00'));
    assert.equal(await Attendance.countDocuments({ userId: staff._id }), 1);
    assert.equal((await clockAt(staff, 'IN', at('2026-12-22T20:59:00+07:00'))).shiftName, 'Ca 21h');

    await addAttendance({ userId: String(other._id), checkInAt: '2026-12-22T16:00:00+07:00', checkOutAt: '2026-12-23T02:00:00+07:00', reason: 'Điện thoại hỏng' }, { actor: actor(boss) }, at('2026-12-23T10:00:00+07:00'));
    const added = await Attendance.find({ userId: other._id }).sort({ checkInAt: 1 }).lean();
    assert.deepEqual(added.map((r) => [r.shiftName, r.workedMinutes, r.earlyMinutes]), [['Ca tối', 300, 0], ['Ca 21h', 300, 0]]);
  });

  it('API duyệt giờ ca khuya: cần quyền shift.manage, body sai 400, ca có giờ kết thúc 409', async () => {
    const day = await planNow([staff._id]);
    const put = (u, perms, body) => request(app).put(`/api/v1/attendance/closings/${day._id}`).set('Authorization', auth(u, perms)).send(body);
    assert.equal((await get('/closings', staff)).status, 403);
    assert.equal((await get('/closings', boss, ['shift.manage'])).status, 200);
    assert.equal((await put(boss, ['shift.manage'], {})).status, 400);
    assert.equal((await put(boss, ['shift.manage'], { people: [] })).status, 400);
    assert.equal((await put(boss, ['shift.manage'], { people: [{ attendanceId: String(staff._id), endAt: new Date().toISOString() }] })).body.error.details[0].reason, 'NOT_UNTIL_CLOSE');
  });

  it('bấm nhiều lần cùng lúc → chỉ 1 lượt vào ca', async () => {
    await planNow([staff._id]);
    const res = await Promise.all([1, 2, 3].map(() => post(staff, { action: 'IN' })));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 409, 409]);
    assert.equal(await Attendance.countDocuments(), 1);
  });

  it('khớp ca đã xếp: tính trễ, về sớm, giờ làm; trong 5 phút không tính trễ', async () => {
    const start = at('2026-12-22T09:00:00.000Z');
    const end = at('2026-12-22T16:00:00.000Z');
    const shift = await plan(start, end, [staff._id, other._id]);
    const a = await clockAt(staff, 'IN', new Date(start.getTime() + 12 * MIN));
    assert.equal(a.shiftId, shift._id.toString());
    assert.equal(a.lateMinutes, 12);
    assert.equal((await clockAt(other, 'IN', new Date(start.getTime() + 5 * MIN))).lateMinutes, 0);
    const out = await clockAt(staff, 'OUT', new Date(end.getTime() - 30 * MIN));
    assert.equal(out.earlyMinutes, 30);
    assert.equal(out.workedMinutes, 7 * 60 - 42);
  });

  it('thu ngân đã mở ca bán hàng (startAt đổi) → trễ vẫn tính theo giờ Boss xếp', async () => {
    const start = at('2026-12-22T09:00:00.000Z');
    const opened = new Date(start.getTime() + 20 * MIN);
    await plan(start, at('2026-12-22T16:00:00.000Z'), [staff._id], { startAt: opened, status: 'OPEN' });
    assert.equal((await clockAt(staff, 'IN', new Date(opened.getTime() + MIN))).lateMinutes, 21);
  });

  it('ra ngoài rồi vào lại cùng ca: không tính trễ lần 2, bỏ về sớm của lượt trước', async () => {
    const start = at('2026-12-22T09:00:00.000Z');
    await plan(start, at('2026-12-22T16:00:00.000Z'), [staff._id]);
    await clockAt(staff, 'IN', start);
    await clockAt(staff, 'OUT', new Date(start.getTime() + 2 * HOUR));
    const back = await clockAt(staff, 'IN', new Date(start.getTime() + 3 * HOUR));
    assert.equal(back.lateMinutes, 0);
    assert.deepEqual((await Attendance.find().lean()).map((x) => x.earlyMinutes), [0, 0]);
  });

  it('ca đêm qua 0h vẫn tính công cho ngày của ca', async () => {
    const start = at('2026-12-22T16:30:00.000Z'); // 23:30 giờ VN ngày 22
    await plan(start, at('2026-12-22T21:00:00.000Z'), [staff._id]);
    const a = await clockAt(staff, 'IN', new Date(start.getTime() + 40 * MIN));
    assert.equal(a.workDate, '2026-12-22');
  });

  it('quên tan ca quá 16 giờ: tan ca bị từ chối, hôm sau vẫn vào ca được, lượt cũ thành MISSING_OUT', async () => {
    const t = at('2026-12-21T02:00:00.000Z');
    await plan(t, new Date(t.getTime() + 7 * HOUR), [staff._id, other._id]);
    await plan(new Date(t.getTime() + 24 * HOUR), new Date(t.getTime() + 31 * HOUR), [other._id]);
    await clockAt(staff, 'IN', t);
    await assert.rejects(clockAt(staff, 'OUT', new Date(t.getTime() + 17 * HOUR)), reasonIs('MISSING_OUT'));
    await clockAt(other, 'IN', t);
    await clockAt(other, 'IN', new Date(t.getTime() + 24 * HOUR));
    assert.deepEqual((await Attendance.find({ userId: other._id }).sort({ checkInAt: 1 }).lean()).map((x) => x.status), ['MISSING_OUT', 'OPEN']);
  });

  it('lịch sử tháng: chỉ công của mình, có tổng hợp', async () => {
    const mk = (userId, d, o = {}) => Attendance.create({ userId, workDate: d, checkInAt: at(`${d}T02:00:00Z`), checkOutAt: at(`${d}T10:00:00Z`), workedMinutes: 480, status: 'CLOSED', ...o });
    await mk(staff._id, '2026-11-02');
    await mk(staff._id, '2026-11-03', { lateMinutes: 15 });
    await mk(staff._id, '2026-11-04', { status: 'MISSING_OUT', workedMinutes: 0, checkOutAt: null });
    await mk(staff._id, '2026-10-31');
    await mk(other._id, '2026-11-02');
    const { summary, items } = (await get('/me?month=2026-11', staff)).body.data;
    assert.equal(items.length, 3);
    assert.deepEqual(summary, { workDays: 2, workedMinutes: 960, lateCount: 1, lateMinutes: 15, earlyCount: 0, missingCount: 1 });
    assert.equal((await get('/me?month=2026-13', staff)).status, 400);
  });

  it('bảng công theo ngày: đang làm / chưa vào / vắng / chưa tới giờ', async () => {
    const now = at('2026-12-22T10:00:00.000Z');
    await plan(new Date(now - 3 * HOUR), new Date(now.getTime() + 3 * HOUR), [staff._id, other._id]);
    await plan(new Date(now - 6 * HOUR), new Date(now - 3 * HOUR), [other._id], { name: 'Ca sáng' });
    await plan(new Date(now.getTime() + 3 * HOUR), new Date(now.getTime() + 5 * HOUR), [other._id], { name: 'Ca khuya' });
    await clockAt(staff, 'IN', new Date(now - 3 * HOUR));
    const b = await getDayBoard({ date: '2026-12-22' }, now);
    assert.deepEqual(b.rows.map((r) => [r.staff.fullName, r.shiftName, r.status]).sort(), [
      ['Lê Mai', 'Ca tối', 'WORKING'],
      ['Võ Phát', 'Ca khuya', 'UPCOMING'],
      ['Võ Phát', 'Ca sáng', 'ABSENT'],
      ['Võ Phát', 'Ca tối', 'NOT_IN'],
    ]);
    assert.deepEqual(b.summary, { working: 1, closed: 0, late: 0, notIn: 2, missingOut: 0, review: 0 });
  });

  it('quản lý không cần có ca: vào / tan ca lúc nào cũng được, tính công theo giờ thật, không trễ, không tăng ca; vẫn phải dùng Wi-Fi quán', async () => {
    const boss2 = await User.create({ fullName: 'Quân', email: 'quan@t.vn', role: 'STAFF', status: 'ACTIVE', staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
    const me = { ...actor(boss2), permissions: boss2.permissions };
    const go = (action, t, ip = IP) => clock(me, { action }, at(t), { ip, deviceId: dev(boss2) });
    const today = await getMyToday(me, at('2026-12-22T02:00:00.000Z'));
    assert.deepEqual([today.freeClock, today.canCheckIn, today.nextShift], [true, true, null]);
    await assert.rejects(go('IN', '2026-12-22T02:00:00.000Z', '198.51.100.9'), reasonIs('NOT_STORE_NETWORK'));
    const a = await go('IN', '2026-12-22T02:00:00.000Z');
    assert.deepEqual([a.shiftName, a.workDate, a.plannedStartAt, a.lateMinutes], ['Quản lý', '2026-12-22', null, 0]);
    await assert.rejects(go('IN', '2026-12-22T03:00:00.000Z'), reasonIs('ALREADY_CHECKED_IN'));
    const b = await go('OUT', '2026-12-22T12:20:00.000Z');
    assert.deepEqual([b.status, b.workedMinutes, b.overtimeMinutes, b.earlyMinutes, b.flags], ['CLOSED', 620, 0, 0, []]);
    await assert.rejects(requestUnscheduled(me, { reason: 'Vào làm' }, at('2026-12-22T13:00:00.000Z'), { ip: IP, deviceId: dev(boss2) }), reasonIs('FREE_CLOCK'));
    // Quên tan ca: quá 16 giờ → sửa công như nhân viên, giờ công theo giờ khai
    const c = await go('IN', '2026-12-23T02:00:00.000Z');
    await assert.rejects(go('OUT', '2026-12-23T20:00:00.000Z'), reasonIs('MISSING_OUT'));
    const r = await createCorrection(me, { attendanceId: c.id, checkOutAt: '2026-12-23T10:00:00.000Z', reason: 'Quên bấm' }, at('2026-12-23T21:00:00.000Z'));
    await approveRequest(r.id, {}, { actor: { ...actor(boss), permissions: new Set(['shift.manage']) }, requestId: 'r' }, at('2026-12-23T22:00:00.000Z'));
    assert.equal((await Attendance.findById(c.id)).workedMinutes, 480);
  });

  it('bỏ ca: cho ra ca từ lúc rời đi, đánh dấu cuối tháng đánh giá; phạt vào bảng lương; chốt rồi không sửa được', async () => {
    const manager = await User.create({ fullName: 'Quân', email: 'quan@t.vn', role: 'STAFF', status: 'ACTIVE', staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
    const by = (u) => ({ actor: { ...actor(u), staffType: 'EMPLOYEE', permissions: new Set(u.role === 'BOSS' ? ['shift.manage', 'payroll.manage'] : u.permissions) }, requestId: 'r' });
    const now = at('2026-12-22T12:00:00.000Z');
    await plan(at('2026-12-22T09:00:00.000Z'), at('2026-12-22T16:00:00.000Z'), [staff._id, other._id]);
    const a = await clockAt(staff, 'IN', at('2026-12-22T09:00:00.000Z'));
    const m = await clock({ ...actor(manager), permissions: manager.permissions }, { action: 'IN' }, at('2026-12-22T09:00:00.000Z'), { ip: IP, deviceId: dev(manager) });
    const mark = (who, id, o = {}) => endForWalkout(id, { reason: 'Không thấy ở quán', ...o }, by(who), now);
    const board = await getDayBoard({}, now, by(manager).actor);
    assert.deepEqual(board.rows.filter((r) => r.status === 'WORKING').map((r) => [r.staff.fullName, r.canEnd]).sort(), [['Lê Mai', true], ['Quân', false]]);
    // Không tự làm cho mình; quản lý khác do chủ quán; giờ rời phải trong khoảng vào ca → bây giờ
    await assert.rejects(mark(manager, m.id), reasonIs('OWN_ATTENDANCE'));
    const manager2 = await User.create({ fullName: 'Quỳnh', email: 'quynh@t.vn', role: 'STAFF', status: 'ACTIVE', staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
    await assert.rejects(mark(manager2, m.id), reasonIs('MANAGER_ATTENDANCE'));
    for (const leftAt of ['2026-12-22T08:00:00.000Z', '2026-12-22T12:30:00.000Z']) await assert.rejects(mark(manager, a.id, { leftAt }), reasonIs('LEFT_AT_INVALID'));
    const out = await mark(manager, a.id, { leftAt: '2026-12-22T11:00:00.000Z' });
    assert.deepEqual([out.status, out.workedMinutes, out.earlyMinutes, out.flags], ['CLOSED', 120, 300, ['WALKOUT']]);
    await assert.rejects(mark(manager, a.id), reasonIs('ALREADY_CLOSED'));
    assert.match((await Notification.findOne({ userId: staff._id })).message, /từ 18:00 22\/12.*cuối tháng/);
    assert.equal(await Notification.countDocuments({ userId: boss._id, title: 'Nhân viên bỏ ca' }), 1);
    let list = await listWalkouts({}, by(manager).actor, now);
    assert.deepEqual([list.pending, list.items[0].penalty, list.items[0].markedBy, list.items[0].canEdit], [1, null, 'Quân', true]);
    const penalty = async () => { const p = await getPayroll({ month: '2026-12' }, now); const r = p.rows.find((x) => x.id === String(staff._id)); return [r.pay.penalty, r.pay.net, r.walkout.pending, p.totals.walkoutPending]; };
    assert.deepEqual(await penalty(), [0, 0, 1, 1]);
    list = await reviewWalkout(a.id, { penalty: 100000, note: 'Lần 2' }, by(boss), now);
    assert.deepEqual([list.pending, list.items[0].penalty, list.items[0].reviewedBy], [0, 100000, 'Boss']);
    assert.deepEqual(await penalty(), [100000, -100000, 0, 0]);
    // Chốt lương → khoá
    const jan = at('2027-01-02T03:00:00.000Z');
    await setClosed({ month: '2026-12', closed: true }, by(boss), jan);
    await assert.rejects(reviewWalkout(a.id, { penalty: 0 }, by(boss), jan), reasonIs('PAYROLL_CLOSED'));
    list = await listWalkouts({ month: '2026-12' }, by(boss).actor, jan);
    assert.deepEqual([list.lock, list.items[0].canEdit], ['CLOSED', false]);
  });

  it('bỏ ca: đánh dấu nhầm thì trở lại đang làm; đã vào ca lại thì không bỏ được; quên tan ca cũng ghi được', async () => {
    const ctx = { actor: { ...actor(boss), permissions: new Set(['shift.manage']) }, requestId: 'r' };
    const start = at('2026-12-22T09:00:00.000Z');
    await plan(start, at('2026-12-22T16:00:00.000Z'), [staff._id, other._id]);
    const a = await clockAt(staff, 'IN', start);
    const now = at('2026-12-22T12:00:00.000Z');
    await endForWalkout(a.id, { reason: 'Không thấy', penalty: 50000 }, ctx, now);
    await undoWalkout(a.id, ctx, now);
    let doc = await Attendance.findById(a.id).lean();
    assert.deepEqual([doc.status, doc.checkOutAt, doc.walkout, doc.flags], ['OPEN', null, undefined, []]);
    await endForWalkout(a.id, { reason: 'Không thấy', penalty: 50000 }, ctx, now);
    await clockAt(staff, 'IN', at('2026-12-22T13:00:00.000Z'));
    await assert.rejects(undoWalkout(a.id, ctx, at('2026-12-22T13:05:00.000Z')), reasonIs('ALREADY_BACK'));
    // Bỏ về không bấm tan ca: hôm sau vẫn ghi được, phải nêu giờ rời; đang có đơn sửa công thì xử lý đơn trước
    const b = await clockAt(other, 'IN', start);
    const next = at('2026-12-23T05:00:00.000Z');
    await assert.rejects(endForWalkout(b.id, { reason: 'Bỏ về' }, ctx, next), reasonIs('LEFT_AT_REQUIRED'));
    const req = await createCorrection(actor(other), { attendanceId: b.id, checkOutAt: '2026-12-22T16:00:00.000Z', reason: 'Quên bấm' }, next);
    await assert.rejects(endForWalkout(b.id, { reason: 'Bỏ về', leftAt: '2026-12-22T10:00:00.000Z' }, ctx, next), reasonIs('REQUEST_PENDING'));
    await AttendanceRequest.updateOne({ _id: req.id }, { $set: { status: 'REJECTED' } });
    assert.equal((await endForWalkout(b.id, { reason: 'Bỏ về', leftAt: '2026-12-22T10:00:00.000Z' }, ctx, next)).workedMinutes, 60);
    await undoWalkout(b.id, ctx, next);
    doc = await Attendance.findById(b.id).lean();
    assert.equal(doc.status, 'MISSING_OUT');
  });

  it('bảng công hôm nay: sau 0h vẫn thấy người ca khuya hôm qua đang làm', async () => {
    const start = at('2026-12-22T15:00:00.000Z'); // 22h
    await plan(start, at('2026-12-22T21:00:00.000Z'), [staff._id], { name: 'Ca khuya' });
    await clockAt(staff, 'IN', start);
    const night = at('2026-12-22T19:00:00.000Z'); // 2h sáng 23/12
    assert.deepEqual((await getDayBoard({}, night)).rows.map((r) => [r.staff.fullName, r.status]), [['Lê Mai', 'WORKING']]);
    assert.equal((await getDayBoard({ date: '2026-12-24' }, night)).rows.length, 0);
  });

  it('phân quyền: chưa đăng nhập 401; Boss không chấm công; Staff không xem bảng công; khách 403', async () => {
    assert.equal((await request(app).get('/api/v1/attendance/me')).status, 401);
    assert.equal((await post(boss, { action: 'IN' })).status, 403);
    assert.equal((await get('/', staff)).status, 403);
    assert.equal((await get('/', boss)).status, 200);
    assert.equal((await get('/walkouts', staff)).status, 403);
    assert.equal((await get('/walkouts', boss)).status, 200);
    const end = (u, body) => request(app).post(`/api/v1/attendance/${'a'.repeat(24)}/end`).set('Authorization', auth(u)).send(body);
    assert.equal((await end(staff, { reason: 'Không thấy' })).status, 403);
    assert.equal((await end(boss, { reason: 'Không thấy', penalty: -1 })).status, 400);
    assert.equal((await end(boss, { reason: 'Không thấy' })).status, 404);
    assert.equal((await get('/me/today', { role: 'CUSTOMER', _id: staff._id })).status, 403);
    assert.equal((await post(staff, { action: 'X' })).status, 400);
  });

  it('nhiều quán: bảng công chỉ thấy nhân viên quán mình', async () => {
    const [s1, s2] = await Store.create([{ code: 'CH001', name: 'A' }, { code: 'CH002', name: 'B' }]);
    await User.updateMany({ _id: { $in: [staff._id, boss._id] } }, { storeId: s1._id });
    await User.updateOne({ _id: other._id }, { storeId: s2._id });
    // Wi-Fi của quán nào chỉ dùng cho quán đó
    await runWithStore(s1._id, saveWifi);
    await runWithStore(s1._id, () => planNow([staff._id]));
    await runWithStore(s2._id, () => planNow([other._id]));
    assert.equal((await post(staff, { action: 'IN' })).status, 200);
    assert.equal((await post(other, { action: 'IN' })).body.error.details[0].reason, 'STORE_WIFI_NOT_SET');
    await runWithStore(s2._id, saveWifi);
    assert.equal((await post(other, { action: 'IN' })).status, 200);
    assert.deepEqual((await get('/', boss)).body.data.rows.map((r) => r.staff.fullName), ['Lê Mai']);
  });
});
