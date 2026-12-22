import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { Shift } from '../src/models/Shift.js';
import { ShiftTemplate } from '../src/models/ShiftTemplate.js';
import { User } from '../src/models/User.js';
import { WorkPosition } from '../src/models/WorkPosition.js';
import { assignStaff, getSignup, getWeekBoard, publishWeek, signUp, unassignStaff } from '../src/services/roster.service.js';

// Lịch tuần – Đợt 4 (23/12/2026): chủ nhật quản lý xếp chỗ còn trống, bỏ / đổi người, chốt lịch → báo cho nhân viên.
const at = (s) => new Date(s);
const SAT = at('2026-12-26T10:00:00+07:00');
const SUN = at('2026-12-27T10:00:00+07:00');
const WEEK = '2026-12-28';
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const actor = (u) => ({ id: String(u._id), role: u.role, staffType: u.staffType ?? undefined });
let manager;
let mai;
let phat;
let pos;
let MGR;
let n = 0;
const newStaff = (over = {}) => User.create({ fullName: `NV ${++n}`, email: `nv${n}@t.vn`, role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE', ...over });
const shiftOf = (view, date, name) => view.days.find((d) => d.date === date).shifts.find((s) => s.name === name);
const slotOf = (shift, positionId) => shift.slots.find((s) => s.positionId === positionId);

describe('Lịch tuần: quản lý xếp chỗ trống và chốt lịch', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    manager = await newStaff({ fullName: 'Quản lý Quân', permissions: ['shift.manage'] });
    MGR = { actor: actor(manager), requestId: 'req-test' };
    mai = await newStaff({ fullName: 'Lê Mai' });
    phat = await newStaff({ fullName: 'Võ Phát' });
    const [quay, khu] = await WorkPosition.create([{ name: 'Quầy', sortOrder: 1 }, { name: 'Chạy khu', sortOrder: 2 }]);
    pos = { quay: String(quay._id), khu: String(khu._id) };
    await ShiftTemplate.create([
      { name: 'Ca tối', startTime: '16:00', endTime: '23:00', staffing: [{ weekday: 1, positionId: quay._id, count: 1 }, { weekday: 1, positionId: khu._id, count: 3 }] },
      { name: 'Ca khuya', startTime: '22:00', endTime: null, staffing: [{ weekday: 1, positionId: quay._id, count: 1 }] },
    ]);
  });

  it('chủ nhật: lưới tuần sau có chỗ trống / đã đủ, người tự đăng ký; mặc định tuần sau', async () => {
    const toi = shiftOf(await getSignup(actor(mai), SAT), WEEK, 'Ca tối');
    await signUp(actor(mai), { shiftId: toi.id, positionId: pos.quay }, SAT);
    const b = await getWeekBoard(actor(manager), {}, SUN);
    assert.equal(b.weekStart, WEEK);
    assert.equal(b.signupStatus, 'CLOSED');
    assert.equal(b.published, null);
    assert.deepEqual(b.summary, { slots: 5, filled: 1, missing: 4 });
    const q = slotOf(shiftOf(b, WEEK, 'Ca tối'), pos.quay);
    assert.deepEqual(q.taken.map((t) => [t.fullName, t.source]), [['Lê Mai', 'SIGNUP']]);
    assert.equal(shiftOf(b, WEEK, 'Ca tối').started, false);
    await assert.rejects(getWeekBoard(actor(manager), { weekStart: '2026-12-29' }, SUN), reasonIs('NOT_MONDAY'));
  });

  it('xếp người vào chỗ trống: ghi nguồn MANAGER, báo cho nhân viên, có audit; đủ chỗ / đã có / trùng giờ / tài khoản quầy → lỗi', async () => {
    const b = await getWeekBoard(actor(manager), {}, SUN);
    const toi = shiftOf(b, WEEK, 'Ca tối');
    const after = await assignStaff(toi.id, { userId: String(phat._id), positionId: pos.khu }, MGR, SUN);
    const khu = slotOf(shiftOf(after, WEEK, 'Ca tối'), pos.khu);
    assert.deepEqual(khu.taken.map((t) => [t.fullName, t.source]), [['Võ Phát', 'MANAGER']]);
    assert.equal(khu.left, 2);
    assert.equal(after.summary.filled, 1);
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds.map(String), [String(phat._id)]);
    const note = await Notification.findOne({ userId: phat._id }).lean();
    assert.equal(note.title, 'Bạn được xếp thêm ca');
    assert.match(note.message, /Ca tối thứ 2 28\/12 \(Chạy khu, 16:00 – 23:00\)/);
    assert.ok(await AuditLog.exists({ action: 'ROSTER_ASSIGN', actorId: manager._id }));

    await assignStaff(toi.id, { userId: String(mai._id), positionId: pos.quay }, MGR, SUN);
    const other = await newStaff();
    await assert.rejects(assignStaff(toi.id, { userId: String(other._id), positionId: pos.quay }, MGR, SUN), reasonIs('SLOT_FULL'));
    await assert.rejects(assignStaff(toi.id, { userId: String(phat._id), positionId: pos.quay }, MGR, SUN), reasonIs('ALREADY_SIGNED'));
    const khuya = shiftOf(b, WEEK, 'Ca khuya');
    await assert.rejects(assignStaff(khuya.id, { userId: String(phat._id), positionId: pos.quay }, MGR, SUN), reasonIs('SHIFT_OVERLAP'));
    await assert.rejects(assignStaff(khuya.id, { userId: String(other._id), positionId: pos.khu }, MGR, SUN), reasonIs('POSITION_NOT_IN_SHIFT'));
    const counter = await newStaff({ staffType: 'COUNTER' });
    await assert.rejects(assignStaff(khuya.id, { userId: String(counter._id), positionId: pos.quay }, MGR, SUN), reasonIs('STAFF_NOT_FOUND'));
  });

  it('bỏ người (kể cả người tự đăng ký): trả chỗ, báo cho người đó; ca đã bắt đầu → SHIFT_STARTED', async () => {
    const toi = shiftOf(await getSignup(actor(mai), SAT), WEEK, 'Ca tối');
    await signUp(actor(mai), { shiftId: toi.id, positionId: pos.quay }, SAT);
    const after = await unassignStaff(toi.id, String(mai._id), MGR, SUN);
    assert.equal(slotOf(shiftOf(after, WEEK, 'Ca tối'), pos.quay).left, 1);
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds, []);
    assert.equal((await Notification.findOne({ userId: mai._id }).lean()).title, 'Lịch làm việc thay đổi');
    await assert.rejects(unassignStaff(toi.id, String(mai._id), MGR, SUN), (e) => e.code === 'NOT_FOUND');
    // Giữa tuần: ca đã bắt đầu thì không đổi người
    const started = at('2026-12-28T16:30:00+07:00');
    await assert.rejects(assignStaff(toi.id, { userId: String(phat._id), positionId: pos.khu }, MGR, started), reasonIs('SHIFT_STARTED'));
    // Ca chưa bắt đầu (Ca khuya 22:00) vẫn xếp được giữa tuần
    const khuya = shiftOf(await getWeekBoard(actor(manager), { weekStart: WEEK }, started), WEEK, 'Ca khuya');
    assert.equal(slotOf(shiftOf(await assignStaff(khuya.id, { userId: String(phat._id), positionId: pos.quay }, MGR, started), WEEK, 'Ca khuya'), pos.quay).left, 0);
  });

  it('chốt lịch: báo mỗi người 1 lần kèm lịch của họ; chốt lại → "đã cập nhật"; nhân viên thấy đã chốt; tuần trống / đã qua → lỗi', async () => {
    const b = await getWeekBoard(actor(manager), {}, SUN);
    const toi = shiftOf(b, WEEK, 'Ca tối');
    const khuya = shiftOf(b, WEEK, 'Ca khuya');
    await assignStaff(toi.id, { userId: String(mai._id), positionId: pos.quay }, MGR, SUN);
    await assignStaff(khuya.id, { userId: String(phat._id), positionId: pos.quay }, MGR, SUN);
    await Notification.deleteMany({});

    const res = await publishWeek({ weekStart: WEEK }, MGR, SUN);
    assert.equal(res.notified, 2);
    assert.equal(res.published.by, 'Quản lý Quân');
    const notes = await Notification.find({ userId: phat._id }).lean();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, 'Lịch tuần 28/12 – 03/01 đã chốt');
    assert.match(notes[0].message, /Bạn có 1 ca: Ca khuya thứ 2 28\/12 \(Quầy, 22:00 – hết khách\)/);
    assert.ok(await AuditLog.exists({ action: 'ROSTER_WEEK_PUBLISH' }));
    assert.equal((await getSignup(actor(mai), SUN)).published, true);

    await publishWeek({ weekStart: WEEK }, MGR, SUN);
    assert.equal((await Notification.findOne({ userId: mai._id }).sort({ createdAt: -1 }).lean()).title, 'Lịch tuần 28/12 – 03/01 đã cập nhật');
    assert.equal((await getWeekBoard(actor(manager), {}, SUN)).published.count, 2);

    await assert.rejects(publishWeek({ weekStart: '2027-01-04' }, MGR, SUN), reasonIs('EMPTY_WEEK'));
    await assert.rejects(publishWeek({ weekStart: WEEK }, MGR, at('2027-01-04T08:00:00+07:00')), reasonIs('WEEK_PASSED'));
  });

  it('API: nhân viên thường 403; quản lý xem lưới 200; body sai 400', async () => {
    const tok = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
    assert.equal((await request(app).get('/api/v1/roster/week').set('Authorization', tok(mai))).status, 403);
    const ok = await request(app).get('/api/v1/roster/week').set('Authorization', tok(manager, ['shift.manage']));
    assert.equal(ok.status, 200);
    assert.match(ok.body.data.weekStart, /^\d{4}-\d{2}-\d{2}$/);
    const bad = await request(app).post('/api/v1/roster/week/shifts/6740f1c2a9b3e5d4c2a10001/staff').set('Authorization', tok(manager, ['shift.manage'])).send({ userId: 'x' });
    assert.equal(bad.status, 400);
    assert.equal((await request(app).post('/api/v1/roster/week/publish').set('Authorization', tok(mai)).send({ weekStart: WEEK })).status, 403);
  });
});
