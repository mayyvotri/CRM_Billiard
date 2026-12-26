import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Shift } from '../src/models/Shift.js';
import { ShiftTemplate } from '../src/models/ShiftTemplate.js';
import { User } from '../src/models/User.js';
import { WorkPosition } from '../src/models/WorkPosition.js';
import { cancelSignUp, getSignup, signUp, signupWindow } from '../src/services/roster.service.js';
import { getMyWeek } from '../src/services/shift.service.js';
import { Setting } from '../src/models/Setting.js';
import { clock as clockIn } from '../src/services/attendance.service.js';

// Lịch tuần – Đợt 3 (23/12/2026): thứ 2 – thứ 7 nhân viên đăng ký lịch tuần sau theo chỗ (ca + vị trí), ai trước được trước.
const at = (s) => new Date(s);
const MON = at('2026-12-21T00:00:00+07:00');
const SAT = at('2026-12-26T10:00:00+07:00');
const SUN = at('2026-12-27T10:00:00+07:00');
const WEEK = '2026-12-28'; // thứ 2 tuần sau
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const actor = (u) => ({ id: String(u._id), role: u.role, staffType: u.staffType ?? undefined });
let boss;
let staff;
let pos;
let n = 0;
const newStaff = (over = {}) => User.create({ fullName: `NV ${++n}`, email: `nv${n}@t.vn`, role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE', ...over });
const shiftOf = (view, date, name) => view.days.find((d) => d.date === date).shifts.find((s) => s.name === name);
const slotOf = (shift, positionId) => shift.slots.find((s) => s.positionId === positionId);

describe('Lịch tuần: thứ 2 – thứ 7 nhân viên đăng ký lịch tuần sau', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
    staff = await newStaff({ fullName: 'Lê Mai' });
    const [quay, khu] = await WorkPosition.create([{ name: 'Quầy', sortOrder: 1 }, { name: 'Chạy khu', sortOrder: 2 }]);
    pos = { quay: String(quay._id), khu: String(khu._id) };
    await ShiftTemplate.create([
      { name: 'Ca tối', startTime: '16:00', endTime: '23:00', staffing: [{ weekday: 1, positionId: quay._id, count: 1 }, { weekday: 1, positionId: khu._id, count: 3 }] },
      { name: 'Ca khuya', startTime: '22:00', endTime: null, staffing: [{ weekday: 1, positionId: quay._id, count: 1 }] },
      { name: 'Ca sáng', startTime: '08:00', endTime: '16:00', staffing: [{ weekday: 2, positionId: khu._id, count: 1 }] },
    ]);
  });

  it('khung đăng ký: mở từ 00:00 thứ 2 tới hết thứ 7, chủ nhật khoá (cùng tuần 28/12); thứ 2 chuyển sang tuần kế', () => {
    assert.deepEqual([MON, SAT, SUN].map((t) => [signupWindow(t).weekStart, signupWindow(t).status]), [
      [WEEK, 'OPEN'],
      [WEEK, 'OPEN'],
      [WEEK, 'CLOSED'],
    ]);
    assert.equal(signupWindow(at('2026-12-23T12:00:00+07:00')).status, 'OPEN');
    assert.equal(signupWindow(SAT).opensAt.toISOString(), MON.toISOString());
    assert.equal(signupWindow(at('2026-12-27T00:00:00+07:00')).status, 'CLOSED');
    assert.equal(signupWindow(at('2026-12-26T23:59:59+07:00')).status, 'OPEN');
    assert.equal(signupWindow(at('2026-12-28T08:00:00+07:00')).weekStart, '2027-01-04');
    assert.equal(signupWindow(SAT).closesAt.toISOString(), '2026-12-26T17:00:00.000Z');
  });

  it('thứ 2 đã tạo các ca tuần sau từ ca mẫu (chỉ ngày có cần người), mở cùng lúc không tạo trùng', async () => {
    const [v] = await Promise.all([getSignup(actor(staff), MON), getSignup(actor(staff), MON)]);
    assert.equal(await Shift.countDocuments(), 3);
    assert.equal(v.status, 'OPEN');
    assert.deepEqual(v.days.map((d) => d.shifts.map((s) => s.name)), [['Ca tối', 'Ca khuya'], ['Ca sáng'], [], [], [], [], []]);
    assert.deepEqual(v.templates.map((t) => [t.name, t.startTime, t.endTime]), [['Ca sáng', '08:00', '16:00'], ['Ca tối', '16:00', '23:00'], ['Ca khuya', '22:00', null]]);
    const toi = shiftOf(v, WEEK, 'Ca tối');
    assert.equal(toi.startAt, '2026-12-28T09:00:00.000Z');
    assert.equal(toi.endAt, '2026-12-28T16:00:00.000Z');
    assert.deepEqual(toi.slots.map((s) => [s.positionName, s.count, s.left]), [['Quầy', 1, 1], ['Chạy khu', 3, 3]]);
    const khuya = shiftOf(v, WEEK, 'Ca khuya');
    assert.equal(khuya.untilClose, true);
    assert.equal(khuya.endAt, null);
  });

  it('đăng ký = có lịch luôn; hết chỗ → SLOT_FULL; đã có trong ca → ALREADY_SIGNED; chồng giờ (Tối 16–23 với Khuya 22–) → SHIFT_OVERLAP', async () => {
    const v = await getSignup(actor(staff), SAT);
    const toi = shiftOf(v, WEEK, 'Ca tối');
    const after = await signUp(actor(staff), { shiftId: toi.id, positionId: pos.quay }, SAT);
    const mine = shiftOf(after, WEEK, 'Ca tối');
    assert.equal(mine.myPositionId, pos.quay);
    assert.equal(slotOf(mine, pos.quay).left, 0);
    assert.deepEqual(slotOf(mine, pos.quay).taken, [{ id: String(staff._id), fullName: 'Lê Mai', mine: true, source: 'SIGNUP', changeLeftMs: 10 * 60 * 1000 }]);
    assert.equal(after.mine.count, 1);
    assert.equal(after.mine.minutes, 420);
    const doc = await Shift.findById(toi.id).lean();
    assert.deepEqual(doc.staffIds.map(String), [String(staff._id)]);
    assert.equal(doc.assignments[0].source, 'SIGNUP');

    const other = await newStaff();
    await assert.rejects(signUp(actor(other), { shiftId: toi.id, positionId: pos.quay }, SAT), reasonIs('SLOT_FULL'));
    await assert.rejects(signUp(actor(staff), { shiftId: toi.id, positionId: pos.khu }, SAT), reasonIs('ALREADY_SIGNED'));
    const khuya = shiftOf(v, WEEK, 'Ca khuya');
    await assert.rejects(signUp(actor(staff), { shiftId: khuya.id, positionId: pos.quay }, SAT), reasonIs('SHIFT_OVERLAP'));
    await assert.rejects(signUp(actor(other), { shiftId: khuya.id, positionId: pos.khu }, SAT), reasonIs('POSITION_NOT_IN_SHIFT'));
    // Người khác vẫn đăng ký Ca khuya được
    assert.equal(shiftOf(await signUp(actor(other), { shiftId: khuya.id, positionId: pos.quay }, SAT), WEEK, 'Ca khuya').myPositionId, pos.quay);
  });

  it('chưa nhập số người → không có ca nhưng vẫn trả ca mẫu để vẽ khung bảng; Lịch làm việc có vị trí từng người', async () => {
    const v = await getSignup(actor(staff), SAT);
    await signUp(actor(staff), { shiftId: shiftOf(v, WEEK, 'Ca tối').id, positionId: pos.quay }, SAT);
    const mine = await getMyWeek(actor(staff), { date: WEEK }, SAT);
    assert.deepEqual(mine.days[0].shifts[0].staff, [{ id: String(staff._id), fullName: 'Lê Mai', positionName: 'Quầy' }]);

    await Shift.deleteMany({});
    await ShiftTemplate.updateMany({}, { $set: { staffing: [] } });
    const empty = await getSignup(actor(staff), SAT);
    assert.ok(empty.days.every((d) => d.shifts.length === 0));
    assert.equal(empty.templates.length, 3);
  });

  it('5 người bấm cùng lúc vào 3 chỗ Chạy khu → đúng 3 người được, 2 người SLOT_FULL', async () => {
    const toi = shiftOf(await getSignup(actor(staff), SAT), WEEK, 'Ca tối');
    const people = await Promise.all(Array.from({ length: 5 }, () => newStaff()));
    const results = await Promise.allSettled(people.map((p) => signUp(actor(p), { shiftId: toi.id, positionId: pos.khu }, SAT)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3);
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.details[0].reason === 'SLOT_FULL'));
    const doc = await Shift.findById(toi.id).lean();
    assert.equal(doc.assignments.length, 3);
    assert.equal(doc.staffIds.length, 3);
  });

  it('huỷ → trả chỗ; huỷ lại → 404; đăng ký được từ thứ 2; chủ nhật khoá đăng ký (SIGNUP_CLOSED)', async () => {
    const toi = shiftOf(await getSignup(actor(staff), SAT), WEEK, 'Ca tối');
    await signUp(actor(staff), { shiftId: toi.id, positionId: pos.quay }, SAT);
    const back = await cancelSignUp(actor(staff), toi.id, SAT);
    assert.equal(slotOf(shiftOf(back, WEEK, 'Ca tối'), pos.quay).left, 1);
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds, []);
    await assert.rejects(cancelSignUp(actor(staff), toi.id, SAT), (e) => e.code === 'NOT_FOUND');

    await signUp(actor(staff), { shiftId: toi.id, positionId: pos.quay }, SAT);
    await assert.rejects(cancelSignUp(actor(staff), toi.id, SUN), reasonIs('CHANGE_LOCKED'));
    const other = await newStaff();
    await assert.rejects(signUp(actor(other), { shiftId: toi.id, positionId: pos.khu }, SUN), reasonIs('SIGNUP_CLOSED'));
    assert.equal(shiftOf(await signUp(actor(other), { shiftId: toi.id, positionId: pos.khu }, MON), WEEK, 'Ca tối').myPositionId, pos.khu);
    // Chủ nhật vẫn xem được lịch đã đăng ký
    const sun = await getSignup(actor(staff), SUN);
    assert.equal(sun.status, 'CLOSED');
    assert.equal(shiftOf(sun, WEEK, 'Ca tối').myPositionId, pos.quay);
  });

  it('đổi ý trong 10 phút: còn hạn huỷ được (kể cả qua 24:00 thứ 7), quá hạn / quản lý xếp → CHANGE_LOCKED', async () => {
    const plus = (t, min) => new Date(t.getTime() + min * 60 * 1000);
    const toi = shiftOf(await getSignup(actor(staff), SAT), WEEK, 'Ca tối');
    const input = { shiftId: toi.id, positionId: pos.quay };
    const takenAt = async (t) => slotOf(shiftOf(await getSignup(actor(staff), t), WEEK, 'Ca tối'), pos.quay).taken[0];
    await signUp(actor(staff), input, SAT);
    assert.equal((await takenAt(plus(SAT, 4))).changeLeftMs, 6 * 60 * 1000);
    assert.equal((await takenAt(plus(SAT, 10))).changeLeftMs, null);
    await assert.rejects(cancelSignUp(actor(staff), toi.id, plus(SAT, 10)), reasonIs('CHANGE_LOCKED'));
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds.map(String), [String(staff._id)]); // vẫn giữ ca

    const other = await newStaff();
    const late = at('2026-12-26T23:55:00+07:00');
    await signUp(actor(other), { shiftId: toi.id, positionId: pos.khu }, late);
    assert.equal(slotOf(shiftOf(await cancelSignUp(actor(other), toi.id, plus(late, 9)), WEEK, 'Ca tối'), pos.khu).left, 3);

    await Shift.updateOne({ _id: toi.id }, { $set: { 'assignments.0.source': 'MANAGER', 'assignments.0.at': SAT } });
    assert.equal((await takenAt(SAT)).changeLeftMs, null);
    await assert.rejects(cancelSignUp(actor(staff), toi.id, SAT), reasonIs('CHANGE_LOCKED'));
  });

  it('chỉ tài khoản Nhân viên đăng ký: tài khoản quầy / chủ quán → 403', async () => {
    const counter = await newStaff({ staffType: 'COUNTER' });
    await assert.rejects(getSignup(actor(counter), SAT), (e) => e.code === 'FORBIDDEN');
    await assert.rejects(getSignup(actor(boss), SAT), (e) => e.code === 'FORBIDDEN');
    // Quản lý (Nhân viên có shift.manage) cũng đăng ký được
    const manager = await newStaff({ permissions: ['shift.manage'] });
    assert.equal((await getSignup(actor(manager), SAT)).status, 'OPEN');
  });

  it('trước thứ 2: ca chưa ai đăng ký cập nhật theo thiết lập mới (đổi số người, bỏ ngày); ca đã có người giữ nguyên', async () => {
    const v = await getSignup(actor(staff), SAT);
    await signUp(actor(staff), { shiftId: shiftOf(v, WEEK, 'Ca tối').id, positionId: pos.quay }, SAT);
    await ShiftTemplate.updateOne({ name: 'Ca sáng' }, { $set: { 'staffing.0.count': 2, startTime: '07:00' } });
    await ShiftTemplate.updateOne({ name: 'Ca tối' }, { $set: { staffing: [] } }); // bỏ hết: ca đã có người vẫn giữ
    await ShiftTemplate.updateOne({ name: 'Ca khuya' }, { $set: { staffing: [] } }); // chưa ai đăng ký → bỏ
    const v2 = await getSignup(actor(staff), SAT);
    assert.deepEqual(v2.days[0].shifts.map((s) => s.name), ['Ca tối']);
    const sang = shiftOf(v2, '2026-12-29', 'Ca sáng');
    assert.equal(sang.slots[0].count, 2);
    assert.equal(sang.startAt, '2026-12-29T00:00:00.000Z');
    // Tuần đã bắt đầu: không đổi nữa
    await ShiftTemplate.updateOne({ name: 'Ca sáng' }, { $set: { 'staffing.0.count': 5 } });
    const { ensureWeek } = await import('../src/services/roster.service.js');
    await ensureWeek(WEEK, actor(staff), at('2026-12-28T09:00:00+07:00'));
    assert.equal((await Shift.findOne({ name: 'Ca sáng' }).lean()).slots[0].count, 2);
  });

  it('chấm công theo lịch đã đăng ký: ca tới hết khách khớp ca, tính trễ, công tới lúc tan ca, không có tăng ca', async () => {
    const other = await newStaff();
    const khuya = shiftOf(await getSignup(actor(other), SAT), WEEK, 'Ca khuya');
    await signUp(actor(other), { shiftId: khuya.id, positionId: pos.quay }, SAT);
    const IP = '203.0.113.7';
    await Setting.create({ _id: 'attendanceWifi', value: [{ net: `v4:${IP}`, label: 'Wi-Fi quán', addedAt: new Date() }] });
    const clock = (action, t) => clockIn(actor(other), { action }, t, { ip: IP, deviceId: 'dien-thoai-cua-nv-0001' });
    const inAt = at('2026-12-28T22:12:00+07:00');
    const a = await clock('IN', inAt);
    assert.equal(a.shiftId, khuya.id);
    assert.equal(a.shiftName, 'Ca khuya');
    assert.equal(a.lateMinutes, 12);
    assert.ok(!a.flags.includes('OFF_SCHEDULE'));
    const out = await clock('OUT', at('2026-12-29T03:12:00+07:00'));
    assert.equal(out.workedMinutes, 300);
    assert.equal(out.overtimeMinutes, 0);
    assert.equal(out.earlyMinutes, 0);
  });

  it('API: GET /roster/signup cho nhân viên 200; tài khoản quầy 403; chưa đăng nhập 401; body sai → 400', async () => {
    const counter = await newStaff({ staffType: 'COUNTER' });
    const tok = (u) => `Bearer ${signToken({ role: u.role, userId: u._id })}`;
    const ok = await request(app).get('/api/v1/roster/signup').set('Authorization', tok(staff));
    assert.equal(ok.status, 200);
    assert.match(ok.body.data.weekStart, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal((await request(app).get('/api/v1/roster/signup').set('Authorization', tok(counter))).status, 403);
    assert.equal((await request(app).get('/api/v1/roster/signup')).status, 401);
    assert.equal((await request(app).post('/api/v1/roster/signup').set('Authorization', tok(staff)).send({ shiftId: 'x' })).status, 400);
  });
});
