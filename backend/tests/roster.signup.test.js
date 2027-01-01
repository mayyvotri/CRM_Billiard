import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Shift } from '../src/models/Shift.js';
import { ShiftTemplate } from '../src/models/ShiftTemplate.js';
import { User } from '../src/models/User.js';
import { WorkPosition } from '../src/models/WorkPosition.js';
import { cancelSignUp, getSignup, setSignupOpen, signUp, signupWindow } from '../src/services/roster.service.js';
import { getMyWeek } from '../src/services/shift.service.js';
import { Setting } from '../src/models/Setting.js';
import { Notification } from '../src/models/Notification.js';
import { ShiftSwap } from '../src/models/ShiftSwap.js';
import { updateStatus } from '../src/services/user.service.js';
import { clock as clockIn } from '../src/services/attendance.service.js';

// Lịch tuần – Đợt 3 (23/12/2026; 29/12/2026 quản lý mở / khoá): nhân viên đăng ký lịch tuần này theo chỗ (ca + vị trí), ai trước được trước.
const at = (s) => new Date(s);
const MON = at('2026-12-28T00:00:00+07:00');
const NOW = at('2026-12-28T01:00:00+07:00');
const LATER = at('2026-12-28T02:00:00+07:00');
const WEEK = '2026-12-28'; // thứ 2 tuần này
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const actor = (u) => ({ id: String(u._id), role: u.role, staffType: u.staffType ?? undefined, permissions: u.permissions });
let boss;
let staff;
let pos;
let n = 0;
const newStaff = (over = {}) => User.create({ fullName: `NV ${++n}`, email: `nv${n}@t.vn`, role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE', ...over });
const shiftOf = (view, date, name) => view.days.find((d) => d.date === date).shifts.find((s) => s.name === name);
const slotOf = (shift, positionId) => shift.slots.find((s) => s.positionId === positionId);

const setOpen = (open, t = NOW) => setSignupOpen({ weekStart: WEEK, open }, { actor: actor(boss), requestId: 't' }, t);

describe('Lịch tuần: nhân viên đăng ký lịch tuần này khi quản lý mở', () => {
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
    await Setting.create({ _id: `rosterSignup:${WEEK}`, value: { open: true } });
  });

  it('tuần đăng ký là tuần đang diễn ra; tuần mới bắt đầu ở trạng thái chưa mở', async () => {
    assert.deepEqual([MON, NOW, LATER].map((t) => signupWindow(t).weekStart), [WEEK, WEEK, WEEK]);
    const next = at('2027-01-04T08:00:00+07:00');
    assert.equal(signupWindow(next).weekStart, '2027-01-04');
    const v = await getSignup(actor(staff), next);
    assert.deepEqual([v.status, v.days], ['NOT_OPEN', []]);
  });

  it('quản lý mở → báo nhân viên 1 lần, đăng ký được ngay; khoá → không báo; sai tuần / chưa nhập số người → lỗi', async () => {
    await Setting.deleteMany({});
    const manager = await newStaff({ permissions: ['shift.manage'] });
    await newStaff({ staffType: 'COUNTER' });
    const ctx = { actor: actor(manager), requestId: 't' };
    const [shift] = await Shift.find({}).lean();
    assert.equal(shift, undefined);
    assert.equal((await getSignup(actor(staff), LATER)).status, 'NOT_OPEN');
    const boards = await Promise.all([1, 2].map(() => setSignupOpen({ weekStart: WEEK, open: true }, ctx, LATER).catch(() => setSignupOpen({ weekStart: WEEK, open: true }, ctx, LATER))));
    assert.deepEqual([boards[0].signupStatus, boards[0].canSetSignup], ['OPEN', true]);
    const notes = await Notification.find({}).lean();
    assert.deepEqual(notes.map((x) => [String(x.userId), x.title, x.referenceType]), [[String(staff._id), 'Đã mở đăng ký lịch tuần', 'OPEN_SHIFT']]);
    const toi = shiftOf(await getSignup(actor(staff), LATER), WEEK, 'Ca tối');
    await signUp(actor(staff), { shiftId: toi.id, positionId: pos.quay }, LATER);
    assert.equal((await setSignupOpen({ weekStart: WEEK, open: false }, ctx, LATER)).signupStatus, 'CLOSED');
    assert.equal(await Notification.countDocuments({}), 1);
    await setSignupOpen({ weekStart: WEEK, open: true }, ctx, LATER);
    assert.equal((await Notification.findOne({}).sort({ _id: -1 }).lean()).title, 'Mở lại đăng ký lịch tuần');
    assert.deepEqual((await AuditLog.find({}).sort({ _id: 1 }).lean()).map((x) => x.action), ['ROSTER_SIGNUP_OPEN', 'ROSTER_SIGNUP_LOCK', 'ROSTER_SIGNUP_OPEN']);
    await assert.rejects(setSignupOpen({ weekStart: '2027-01-11', open: true }, ctx, LATER), reasonIs('NOT_SIGNUP_WEEK'));
    await setSignupOpen({ weekStart: WEEK, open: false }, ctx, LATER);
    await Shift.deleteMany({});
    await ShiftTemplate.updateMany({}, { $set: { staffing: [] } });
    await assert.rejects(setSignupOpen({ weekStart: WEEK, open: true }, ctx, LATER), reasonIs('EMPTY_WEEK'));
  });

  it('mở tuần sau riêng với tuần này: nhân viên chuyển sang tuần sau đăng ký, huỷ được; tuần chưa mở vẫn bị chặn', async () => {
    const NEXT = '2027-01-04';
    const ctx = { actor: actor(boss), requestId: 't' };
    const board = await setSignupOpen({ weekStart: NEXT, open: true }, ctx, NOW);
    assert.deepEqual([board.weekStart, board.signupStatus, board.canSetSignup], [NEXT, 'OPEN', true]);
    assert.match((await Notification.findOne({ userId: staff._id }).lean()).message, /04\/01 – 10\/01/);
    // Cả 2 tuần mở → mặc định tuần này; chọn được tuần sau; tuần xa hơn → lỗi
    const first = await getSignup(actor(staff), NOW);
    assert.equal(first.weekStart, WEEK);
    assert.deepEqual(first.weeks.map((w) => [w.weekStart, w.weekEnd, w.status]), [[WEEK, '2027-01-03', 'OPEN'], [NEXT, '2027-01-10', 'OPEN']]);
    await assert.rejects(getSignup(actor(staff), NOW, '2027-01-11'), reasonIs('NOT_SIGNUP_WEEK'));
    const toi = shiftOf(await getSignup(actor(staff), NOW, NEXT), NEXT, 'Ca tối');
    const input = { shiftId: toi.id, positionId: pos.quay };
    const signed = await signUp(actor(staff), input, NOW);
    assert.deepEqual([signed.weekStart, shiftOf(signed, NEXT, 'Ca tối').myPositionId, signed.mine.count], [NEXT, pos.quay, 1]);
    assert.equal((await getSignup(actor(staff), NOW, WEEK)).mine.count, 0);
    const back = await cancelSignUp(actor(staff), toi.id, NOW);
    assert.deepEqual([back.weekStart, back.mine.count], [NEXT, 0]);
    // Khoá tuần này không ảnh hưởng tuần sau; màn tự mở tuần đang mở
    await setOpen(false);
    assert.equal((await getSignup(actor(staff), NOW)).weekStart, NEXT);
    await signUp(actor(staff), input, NOW);
    await setSignupOpen({ weekStart: NEXT, open: false }, ctx, NOW);
    await setOpen(true);
    await assert.rejects(signUp(actor(await newStaff()), { ...input, positionId: pos.khu }, NOW), reasonIs('SIGNUP_CLOSED'));
    // API nhận ?weekStart=, sai dạng → 400
    const get = (qs) => request(app).get(`/api/v1/roster/signup${qs}`).set('Authorization', `Bearer ${signToken({ role: 'STAFF', userId: staff._id })}`);
    assert.equal((await get('?weekStart=abc')).status, 400);
    const now = (await get('')).body.data;
    assert.equal((await get(`?weekStart=${now.weeks[1].weekStart}`)).body.data.weekStart, now.weeks[1].weekStart);
  });

  it('giữa tuần: ca đã bắt đầu không tạo bù, không đăng ký / huỷ được; ca sau đó vẫn đăng ký được', async () => {
    const mid = at('2026-12-28T17:00:00+07:00');
    const v = await getSignup(actor(staff), mid);
    assert.deepEqual(v.days.map((d) => d.shifts.map((s) => s.name)).slice(0, 2), [['Ca khuya'], ['Ca sáng']]);
    const khuya = shiftOf(v, WEEK, 'Ca khuya');
    const input = { shiftId: khuya.id, positionId: pos.quay };
    const near = at('2026-12-28T21:57:00+07:00');
    const mine = shiftOf(await signUp(actor(staff), input, near), WEEK, 'Ca khuya');
    assert.equal(slotOf(mine, pos.quay).taken[0].changeLeftMs, 3 * 60 * 1000); // chỉ huỷ được tới lúc ca bắt đầu
    const started = at('2026-12-28T22:01:00+07:00');
    await assert.rejects(cancelSignUp(actor(staff), khuya.id, started), reasonIs('CHANGE_LOCKED'));
    await assert.rejects(signUp(actor(await newStaff()), input, started), reasonIs('SHIFT_STARTED'));
    assert.equal(shiftOf(await getSignup(actor(staff), started), WEEK, 'Ca khuya').started, true);
  });

  it('chưa mở: đăng ký bị chặn (SIGNUP_NOT_OPEN)', async () => {
    const toi = shiftOf(await getSignup(actor(staff), NOW), WEEK, 'Ca tối');
    await Setting.deleteMany({});
    await assert.rejects(signUp(actor(staff), { shiftId: toi.id, positionId: pos.quay }, NOW), reasonIs('SIGNUP_NOT_OPEN'));
  });

  it('đang mở: tạo các ca tuần này từ ca mẫu (chỉ ngày có cần người), mở cùng lúc không tạo trùng', async () => {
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
    const v = await getSignup(actor(staff), NOW);
    const toi = shiftOf(v, WEEK, 'Ca tối');
    const after = await signUp(actor(staff), { shiftId: toi.id, positionId: pos.quay }, NOW);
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
    await assert.rejects(signUp(actor(other), { shiftId: toi.id, positionId: pos.quay }, NOW), reasonIs('SLOT_FULL'));
    await assert.rejects(signUp(actor(staff), { shiftId: toi.id, positionId: pos.khu }, NOW), reasonIs('ALREADY_SIGNED'));
    const khuya = shiftOf(v, WEEK, 'Ca khuya');
    await assert.rejects(signUp(actor(staff), { shiftId: khuya.id, positionId: pos.quay }, NOW), reasonIs('SHIFT_OVERLAP'));
    await assert.rejects(signUp(actor(other), { shiftId: khuya.id, positionId: pos.khu }, NOW), reasonIs('POSITION_NOT_IN_SHIFT'));
    // Người khác vẫn đăng ký Ca khuya được
    assert.equal(shiftOf(await signUp(actor(other), { shiftId: khuya.id, positionId: pos.quay }, NOW), WEEK, 'Ca khuya').myPositionId, pos.quay);
  });

  it('chưa nhập số người → không có ca nhưng vẫn trả ca mẫu để vẽ khung bảng; Lịch làm việc có vị trí từng người', async () => {
    const v = await getSignup(actor(staff), NOW);
    await signUp(actor(staff), { shiftId: shiftOf(v, WEEK, 'Ca tối').id, positionId: pos.quay }, NOW);
    const mine = await getMyWeek(actor(staff), { date: WEEK }, NOW);
    assert.deepEqual(mine.days[0].shifts[0].staff, [{ id: String(staff._id), fullName: 'Lê Mai', positionName: 'Quầy' }]);

    await Shift.deleteMany({});
    await ShiftTemplate.updateMany({}, { $set: { staffing: [] } });
    const empty = await getSignup(actor(staff), NOW);
    assert.ok(empty.days.every((d) => d.shifts.length === 0));
    assert.equal(empty.templates.length, 3);
  });

  it('5 người bấm cùng lúc vào 3 chỗ Chạy khu → đúng 3 người được, 2 người SLOT_FULL', async () => {
    const toi = shiftOf(await getSignup(actor(staff), NOW), WEEK, 'Ca tối');
    const people = await Promise.all(Array.from({ length: 5 }, () => newStaff()));
    const results = await Promise.allSettled(people.map((p) => signUp(actor(p), { shiftId: toi.id, positionId: pos.khu }, NOW)));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 3);
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.details[0].reason === 'SLOT_FULL'));
    const doc = await Shift.findById(toi.id).lean();
    assert.equal(doc.assignments.length, 3);
    assert.equal(doc.staffIds.length, 3);
  });

  it('huỷ → trả chỗ; huỷ lại → 404; quản lý khoá → SIGNUP_CLOSED, vẫn xem được', async () => {
    const toi = shiftOf(await getSignup(actor(staff), NOW), WEEK, 'Ca tối');
    await signUp(actor(staff), { shiftId: toi.id, positionId: pos.quay }, NOW);
    const back = await cancelSignUp(actor(staff), toi.id, NOW);
    assert.equal(slotOf(shiftOf(back, WEEK, 'Ca tối'), pos.quay).left, 1);
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds, []);
    await assert.rejects(cancelSignUp(actor(staff), toi.id, NOW), (e) => e.code === 'NOT_FOUND');

    await signUp(actor(staff), { shiftId: toi.id, positionId: pos.quay }, NOW);
    await assert.rejects(cancelSignUp(actor(staff), toi.id, LATER), reasonIs('CHANGE_LOCKED'));
    const other = await newStaff();
    assert.equal(shiftOf(await signUp(actor(other), { shiftId: toi.id, positionId: pos.khu }, MON), WEEK, 'Ca tối').myPositionId, pos.khu);
    await setOpen(false, LATER);
    await assert.rejects(signUp(actor(await newStaff()), { shiftId: toi.id, positionId: pos.khu }, LATER), reasonIs('SIGNUP_CLOSED'));
    // Đã khoá vẫn xem được lịch đã đăng ký
    const sun = await getSignup(actor(staff), LATER);
    assert.equal(sun.status, 'CLOSED');
    assert.equal(shiftOf(sun, WEEK, 'Ca tối').myPositionId, pos.quay);
  });

  it('đổi ý trong 10 phút: còn hạn huỷ được (kể cả khi quản lý vừa khoá), quá hạn / quản lý xếp → CHANGE_LOCKED', async () => {
    const plus = (t, min) => new Date(t.getTime() + min * 60 * 1000);
    const toi = shiftOf(await getSignup(actor(staff), NOW), WEEK, 'Ca tối');
    const input = { shiftId: toi.id, positionId: pos.quay };
    const takenAt = async (t) => slotOf(shiftOf(await getSignup(actor(staff), t), WEEK, 'Ca tối'), pos.quay).taken[0];
    await signUp(actor(staff), input, NOW);
    assert.equal((await takenAt(plus(NOW, 4))).changeLeftMs, 6 * 60 * 1000);
    assert.equal((await takenAt(plus(NOW, 10))).changeLeftMs, null);
    await assert.rejects(cancelSignUp(actor(staff), toi.id, plus(NOW, 10)), reasonIs('CHANGE_LOCKED'));
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds.map(String), [String(staff._id)]); // vẫn giữ ca

    const other = await newStaff();
    const late = at('2026-12-28T15:45:00+07:00');
    await signUp(actor(other), { shiftId: toi.id, positionId: pos.khu }, late);
    await setOpen(false, late);
    assert.equal(slotOf(shiftOf(await cancelSignUp(actor(other), toi.id, plus(late, 9)), WEEK, 'Ca tối'), pos.khu).left, 3);

    await Shift.updateOne({ _id: toi.id }, { $set: { 'assignments.0.source': 'MANAGER', 'assignments.0.at': NOW } });
    assert.equal((await takenAt(NOW)).changeLeftMs, null);
    await assert.rejects(cancelSignUp(actor(staff), toi.id, NOW), reasonIs('CHANGE_LOCKED'));
  });

  it('chỉ tài khoản Nhân viên đăng ký: tài khoản quầy / chủ quán → 403', async () => {
    const counter = await newStaff({ staffType: 'COUNTER' });
    await assert.rejects(getSignup(actor(counter), NOW), (e) => e.code === 'FORBIDDEN');
    await assert.rejects(getSignup(actor(boss), NOW), (e) => e.code === 'FORBIDDEN');
    // Quản lý không có lịch làm việc nên không đăng ký
    const manager = await newStaff({ permissions: ['shift.manage'] });
    await assert.rejects(getSignup(actor(manager), NOW), (e) => e.code === 'FORBIDDEN');
  });

  it('ca chưa bắt đầu, chưa ai đăng ký cập nhật theo thiết lập mới (đổi số người, bỏ ngày); ca đã có người giữ nguyên', async () => {
    const v = await getSignup(actor(staff), NOW);
    await signUp(actor(staff), { shiftId: shiftOf(v, WEEK, 'Ca tối').id, positionId: pos.quay }, NOW);
    await ShiftTemplate.updateOne({ name: 'Ca sáng' }, { $set: { 'staffing.0.count': 2, startTime: '07:00' } });
    await ShiftTemplate.updateOne({ name: 'Ca tối' }, { $set: { staffing: [] } }); // bỏ hết: ca đã có người vẫn giữ
    await ShiftTemplate.updateOne({ name: 'Ca khuya' }, { $set: { staffing: [] } }); // chưa ai đăng ký → bỏ
    const v2 = await getSignup(actor(staff), NOW);
    assert.deepEqual(v2.days[0].shifts.map((s) => s.name), ['Ca tối']);
    const sang = shiftOf(v2, '2026-12-29', 'Ca sáng');
    assert.equal(sang.slots[0].count, 2);
    assert.equal(sang.startAt, '2026-12-29T00:00:00.000Z');
    // Ca đã bắt đầu: không đổi nữa
    await ShiftTemplate.updateOne({ name: 'Ca sáng' }, { $set: { 'staffing.0.count': 5 } });
    const { ensureWeek } = await import('../src/services/roster.service.js');
    await ensureWeek(WEEK, actor(staff), at('2026-12-29T07:30:00+07:00'));
    assert.equal((await Shift.findOne({ name: 'Ca sáng' }).lean()).slots[0].count, 2);
  });

  it('chấm công theo lịch đã đăng ký: ca tới hết khách khớp ca, tính trễ, công chờ quản lý chốt giờ, không có tăng ca', async () => {
    const other = await newStaff();
    const khuya = shiftOf(await getSignup(actor(other), NOW), WEEK, 'Ca khuya');
    await signUp(actor(other), { shiftId: khuya.id, positionId: pos.quay }, NOW);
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
    assert.deepEqual([out.workedMinutes, out.closePending], [0, true]);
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

  describe('Khoá / mở khoá tài khoản nhân viên: cất ca, trả lại ca còn trống', () => {
    const lock = (u, status = 'LOCKED') => updateStatus(String(u._id), { status, reason: 'Nghỉ việc' }, { actor: { id: String(boss._id), role: 'BOSS' }, requestId: 't' });
    const DAY = 24 * 3_600_000;
    // Khoá chạy theo giờ thật → dựng ca bắt đầu ngày mai (thuộc tuần nào không quan trọng với chỗ trống do khoá)
    const mkShift = async (u, over = {}) => {
      const startAt = new Date(Date.now() + DAY);
      const day = startAt.toISOString().slice(0, 10);
      return Shift.create({
        shiftDate: day, name: 'Ca tối', startAt, plannedStartAt: startAt, plannedEndAt: new Date(startAt.getTime() + 7 * 3_600_000), status: 'SCHEDULED', scheduledBy: boss._id,
        templateId: '64b000000000000000000001', weekStart: '2020-01-06', slots: [{ positionId: pos.quay, positionName: 'Quầy', count: 1 }],
        assignments: [{ userId: u._id, positionId: pos.quay, source: 'SIGNUP', at: new Date() }], staffIds: [u._id], ...over,
      });
    };

    it('khoá → gỡ khỏi ca sắp tới nhưng vẫn cất; ca đã bắt đầu giữ nguyên; huỷ đổi ca; báo nhân viên khác; mở khoá → trả lại ca', async () => {
      const other = await newStaff({ fullName: 'Võ Phát' });
      const s = await mkShift(staff);
      const started = await mkShift(staff, { startAt: new Date(Date.now() - DAY), plannedStartAt: new Date(Date.now() - DAY), templateId: '64b000000000000000000002' });
      const manual = await mkShift(staff, { templateId: undefined, weekStart: undefined, slots: undefined, assignments: undefined, name: 'Ca xếp tay' });
      const r = await lock(staff);
      assert.equal(r.heldShifts, 2);
      const held = await Shift.findById(s._id).lean();
      assert.deepEqual([held.staffIds.length, held.assignments.length, String(held.heldAssignments[0].userId)], [0, 0, String(staff._id)]);
      assert.equal((await Shift.findById(started._id).lean()).staffIds.length, 1);
      assert.equal((await Shift.findById(manual._id).lean()).staffIds.length, 0);
      const noti = await Notification.find({ userId: other._id, referenceType: 'OPEN_SHIFT' }).lean();
      assert.equal(noti.length, 1);
      assert.match(noti[0].message, /1 ca đang trống/); // ca xếp tay không tự đăng ký được nên không mời
      assert.equal(await Notification.countDocuments({ userId: staff._id, referenceType: 'OPEN_SHIFT' }), 0);

      const back = await lock(staff, 'ACTIVE');
      assert.deepEqual([back.restoredShifts, back.lostShifts], [2, 0]);
      const now = await Shift.findById(s._id).lean();
      assert.equal(String(now.assignments[0].userId), String(staff._id));
      assert.equal(now.heldAssignments.length, 0);
      assert.equal((await Shift.findById(manual._id).lean()).staffIds.length, 1);
      assert.match((await Notification.findOne({ userId: staff._id, referenceType: 'WORK_SHIFT' }).lean()).message, /trả lại 2 ca/);
    });

    it('người khác nhận chỗ trống ngoài khung đăng ký → mở khoá thì mất ca đó', async () => {
      const other = await newStaff();
      const s = await mkShift(staff);
      const body = { shiftId: String(s._id), positionId: pos.quay };
      await assert.rejects(signUp(actor(other), body)); // chưa khoá: không phải chỗ trống, ca không thuộc tuần đăng ký
      await lock(staff);
      const view = await getSignup(actor(other));
      assert.deepEqual(view.vacancies.map((v) => [v.id, v.slots[0].positionName, v.slots[0].left]), [[String(s._id), 'Quầy', 1]]);
      const after = await signUp(actor(other), body);
      assert.deepEqual(after.vacancies, []);
      await assert.rejects(signUp(actor(await newStaff()), body), reasonIs('SLOT_FULL'));
      const back = await lock(staff, 'ACTIVE');
      assert.deepEqual([back.restoredShifts, back.lostShifts], [0, 1]);
      const now = await Shift.findById(s._id).lean();
      assert.deepEqual(now.staffIds.map(String), [String(other._id)]);
      assert.equal(now.heldAssignments.length, 0);
    });

    it('đang có yêu cầu đổi ca → khoá thì huỷ yêu cầu và báo người kia', async () => {
      const other = await newStaff();
      const a = await mkShift(staff);
      const b = await mkShift(other, { templateId: '64b000000000000000000003' });
      const part = (x) => ({ shiftId: x._id, name: x.name, startAt: x.startAt, plannedStartAt: x.startAt, plannedEndAt: x.plannedEndAt, positionId: pos.quay, positionName: 'Quầy' });
      const swap = await ShiftSwap.create({ requesterId: other._id, targetId: staff._id, requesterShift: part(b), targetShift: part(a), status: 'WAITING_TARGET', open: true, deadlineAt: new Date(Date.now() + DAY) });
      await lock(staff);
      assert.equal((await ShiftSwap.findById(swap._id).lean()).status, 'CANCELLED');
      assert.equal(await Notification.countDocuments({ userId: other._id, referenceType: 'SHIFT_SWAP' }), 1);
    });
  });
});
