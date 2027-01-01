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
import { Setting } from '../src/models/Setting.js';
import { WorkPosition } from '../src/models/WorkPosition.js';
import { scheduleShift } from '../src/services/shift.service.js';
import { approveDouble, assignStaff, cancelSignUp, ensureWeek, getSignup, getWeekBoard, listDoubleRequests, publishWeek, rejectDouble, setSignupOpen, signUp, unassignStaff } from '../src/services/roster.service.js';

// Lịch tuần – Đợt 4 (23/12/2026): chủ nhật quản lý xếp chỗ còn trống, bỏ / đổi người, chốt lịch → báo cho nhân viên.
const at = (s) => new Date(s);
const NOW = at('2026-12-28T01:00:00+07:00');
const LATER = at('2026-12-28T02:00:00+07:00');
const WEEK = '2026-12-28';
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const actor = (u) => ({ id: String(u._id), role: u.role, staffType: u.staffType ?? undefined, permissions: u.permissions });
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
    await Setting.create({ _id: `rosterSignup:${WEEK}`, value: { open: true } });
  });

  it('quản lý xếp ca khi chưa mở đăng ký: vào lịch ngay, không cần nhân viên xác nhận, có thông báo mở Lịch làm việc', async () => {
    await Setting.deleteMany({});
    const b = await getWeekBoard(actor(manager), {}, NOW);
    assert.equal(b.signupStatus, 'NOT_OPEN');
    const toi = shiftOf(b, WEEK, 'Ca tối');
    await assignStaff(toi.id, { userId: String(mai._id), positionId: pos.quay }, MGR, NOW);
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds.map(String), [String(mai._id)]);
    const note = await Notification.findOne({ userId: mai._id }).lean();
    assert.deepEqual([note.title, note.referenceType], ['Bạn được xếp thêm ca', 'WORK_SHIFT']);
  });

  it('quản lý xếp trước cho tuần sau: tự tạo ca, mở đăng ký được; tuần xa hơn chỉ xem', async () => {
    const next = await getWeekBoard(actor(manager), { weekStart: '2027-01-04' }, NOW);
    assert.deepEqual([next.signupStatus, next.canSetSignup, next.planned, next.summary.slots], ['NOT_OPEN', true, true, 5]);
    const far = await getWeekBoard(actor(manager), { weekStart: '2027-01-11' }, NOW);
    assert.deepEqual([far.signupStatus, far.canSetSignup, far.planned, far.summary.slots], ['UPCOMING', false, false, 0]);
    assert.equal((await getWeekBoard(actor(manager), { weekStart: '2026-12-21' }, NOW)).signupStatus, 'PAST');
  });

  it('đã khoá: lưới tuần này có chỗ trống / đã đủ, người tự đăng ký; mặc định tuần này', async () => {
    const toi = shiftOf(await getSignup(actor(mai), NOW), WEEK, 'Ca tối');
    await signUp(actor(mai), { shiftId: toi.id, positionId: pos.quay }, NOW);
    await setSignupOpen({ weekStart: WEEK, open: false }, MGR, NOW);
    const b = await getWeekBoard(actor(manager), {}, LATER);
    assert.equal(b.weekStart, WEEK);
    assert.equal(b.signupStatus, 'CLOSED');
    assert.equal(b.published, null);
    assert.deepEqual(b.summary, { slots: 5, filled: 1, missing: 4 });
    const q = slotOf(shiftOf(b, WEEK, 'Ca tối'), pos.quay);
    assert.deepEqual(q.taken.map((t) => [t.fullName, t.source]), [['Lê Mai', 'SIGNUP']]);
    assert.equal(shiftOf(b, WEEK, 'Ca tối').started, false);
    await assert.rejects(getWeekBoard(actor(manager), { weekStart: '2026-12-29' }, LATER), reasonIs('NOT_MONDAY'));
  });

  it('xếp người vào chỗ trống: ghi nguồn MANAGER, báo cho nhân viên, có audit; đủ chỗ / đã có / trùng giờ / tài khoản quầy → lỗi', async () => {
    const b = await getWeekBoard(actor(manager), {}, LATER);
    const toi = shiftOf(b, WEEK, 'Ca tối');
    const after = await assignStaff(toi.id, { userId: String(phat._id), positionId: pos.khu }, MGR, LATER);
    const khu = slotOf(shiftOf(after, WEEK, 'Ca tối'), pos.khu);
    assert.deepEqual(khu.taken.map((t) => [t.fullName, t.source]), [['Võ Phát', 'MANAGER']]);
    assert.equal(khu.left, 2);
    assert.equal(after.summary.filled, 1);
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds.map(String), [String(phat._id)]);
    const note = await Notification.findOne({ userId: phat._id }).lean();
    assert.equal(note.title, 'Bạn được xếp thêm ca');
    assert.match(note.message, /Ca tối thứ 2 28\/12 \(Chạy khu, 16:00 – 23:00\)/);
    assert.ok(await AuditLog.exists({ action: 'ROSTER_ASSIGN', actorId: manager._id }));

    await assignStaff(toi.id, { userId: String(mai._id), positionId: pos.quay }, MGR, LATER);
    const other = await newStaff();
    await assert.rejects(assignStaff(toi.id, { userId: String(other._id), positionId: pos.quay }, MGR, LATER), reasonIs('SLOT_FULL'));
    await assert.rejects(assignStaff(toi.id, { userId: String(phat._id), positionId: pos.quay }, MGR, LATER), reasonIs('ALREADY_SIGNED'));
    const khuya = shiftOf(b, WEEK, 'Ca khuya');
    // Khuya gối 1 tiếng cuối ca Tối: làm nối được, phải xác nhận ca thứ 2. Ca chồng gần hết giờ thì vẫn chặn
    await assert.rejects(assignStaff(khuya.id, { userId: String(phat._id), positionId: pos.quay }, MGR, LATER), reasonIs('DOUBLE_SHIFT'));
    const trung = await Shift.create({ name: 'Ca 21h', shiftDate: '2026-12-28', startAt: new Date('2026-12-28T21:00:00+07:00'), plannedStartAt: new Date('2026-12-28T21:00:00+07:00'), untilClose: true, staffIds: [other._id], scheduledBy: manager._id, status: 'SCHEDULED' });
    await assert.rejects(assignStaff(khuya.id, { userId: String(other._id), positionId: pos.quay, allowDouble: true }, MGR, LATER), reasonIs('SHIFT_OVERLAP'));
    await Shift.deleteOne({ _id: trung._id });
    await assert.rejects(assignStaff(khuya.id, { userId: String(other._id), positionId: pos.khu }, MGR, LATER), reasonIs('POSITION_NOT_IN_SHIFT'));
    const counter = await newStaff({ staffType: 'COUNTER' });
    await assert.rejects(assignStaff(khuya.id, { userId: String(counter._id), positionId: pos.quay }, MGR, LATER), reasonIs('STAFF_NOT_FOUND'));
  });

  it('bỏ người (kể cả người tự đăng ký): trả chỗ, báo cho người đó; ca đã bắt đầu → SHIFT_STARTED', async () => {
    const toi = shiftOf(await getSignup(actor(mai), NOW), WEEK, 'Ca tối');
    await signUp(actor(mai), { shiftId: toi.id, positionId: pos.quay }, NOW);
    const after = await unassignStaff(toi.id, String(mai._id), MGR, LATER);
    assert.equal(slotOf(shiftOf(after, WEEK, 'Ca tối'), pos.quay).left, 1);
    assert.deepEqual((await Shift.findById(toi.id).lean()).staffIds, []);
    assert.equal((await Notification.findOne({ userId: mai._id }).lean()).title, 'Lịch làm việc thay đổi');
    await assert.rejects(unassignStaff(toi.id, String(mai._id), MGR, LATER), (e) => e.code === 'NOT_FOUND');
    // Giữa tuần: ca đã bắt đầu thì không đổi người
    const started = at('2026-12-28T16:30:00+07:00');
    await assert.rejects(assignStaff(toi.id, { userId: String(phat._id), positionId: pos.khu }, MGR, started), reasonIs('SHIFT_STARTED'));
    // Ca chưa bắt đầu (Ca khuya 22:00) vẫn xếp được giữa tuần
    const khuya = shiftOf(await getWeekBoard(actor(manager), { weekStart: WEEK }, started), WEEK, 'Ca khuya');
    assert.equal(slotOf(shiftOf(await assignStaff(khuya.id, { userId: String(phat._id), positionId: pos.quay }, MGR, started), WEEK, 'Ca khuya'), pos.quay).left, 0);
  });

  it('chốt lịch: báo mỗi người 1 lần kèm lịch của họ; chốt lại → "đã cập nhật"; nhân viên thấy đã chốt; tuần trống / đã qua → lỗi', async () => {
    const b = await getWeekBoard(actor(manager), {}, LATER);
    const toi = shiftOf(b, WEEK, 'Ca tối');
    const khuya = shiftOf(b, WEEK, 'Ca khuya');
    await assignStaff(toi.id, { userId: String(mai._id), positionId: pos.quay }, MGR, LATER);
    await assignStaff(khuya.id, { userId: String(phat._id), positionId: pos.quay }, MGR, LATER);
    await Notification.deleteMany({});

    const res = await publishWeek({ weekStart: WEEK }, MGR, LATER);
    assert.equal(res.notified, 2);
    assert.equal(res.published.by, 'Quản lý Quân');
    const notes = await Notification.find({ userId: phat._id }).lean();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, 'Lịch tuần 28/12 – 03/01 đã chốt');
    assert.match(notes[0].message, /Bạn có 1 ca: Ca khuya thứ 2 28\/12 \(Quầy, 22:00 – hết khách\)/);
    assert.ok(await AuditLog.exists({ action: 'ROSTER_WEEK_PUBLISH' }));
    assert.equal((await getSignup(actor(mai), LATER)).published, true);

    await publishWeek({ weekStart: WEEK }, MGR, LATER);
    assert.equal((await Notification.findOne({ userId: mai._id }).sort({ createdAt: -1 }).lean()).title, 'Lịch tuần 28/12 – 03/01 đã cập nhật');
    assert.equal((await getWeekBoard(actor(manager), {}, LATER)).published.count, 2);

    await assert.rejects(publishWeek({ weekStart: '2027-01-04' }, MGR, LATER), reasonIs('EMPTY_WEEK'));
    await assert.rejects(publishWeek({ weekStart: WEEK }, MGR, at('2027-01-04T08:00:00+07:00')), reasonIs('WEEK_PASSED'));
  });

  describe('mỗi ngày 1 ca, ca thứ 2 phải được duyệt', () => {
    let boss, BOSS, toi, sang;
    const titles = async (u) => (await Notification.find({ userId: u._id }).sort({ createdAt: 1 }).lean()).map((x) => x.title);
    const staffOf = async (s) => (await Shift.findById(s.id).lean()).staffIds.map(String);
    const ask = (u, o = {}) => signUp(actor(u), { shiftId: sang.id, positionId: pos.khu, requestDouble: true, ...o }, NOW);
    beforeEach(async () => {
      boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
      BOSS = { actor: actor(boss), requestId: 'r' };
      await ShiftTemplate.create({ name: 'Ca sáng', startTime: '08:00', endTime: '16:00', staffing: [1, 2].map((weekday) => ({ weekday, positionId: pos.khu, count: 1 })) });
      const v = await getSignup(actor(mai), NOW);
      toi = shiftOf(v, WEEK, 'Ca tối');
      sang = shiftOf(v, WEEK, 'Ca sáng');
      for (const u of [mai]) await signUp(actor(u), { shiftId: toi.id, positionId: pos.khu }, NOW);
    });

    it('ca thứ 2 cùng ngày → DOUBLE_SHIFT, ngày khác vẫn đăng ký được; gửi yêu cầu → chưa có lịch, chưa giữ chỗ, báo quản lý + chủ quán', async () => {
      await assert.rejects(signUp(actor(mai), { shiftId: sang.id, positionId: pos.khu }, NOW), reasonIs('DOUBLE_SHIFT'));
      const v = await getSignup(actor(mai), NOW);
      await signUp(actor(mai), { shiftId: shiftOf(v, '2026-12-29', 'Ca sáng').id, positionId: pos.khu }, NOW);
      const mine = shiftOf(await ask(mai, { reason: 'Cần thêm giờ' }), WEEK, 'Ca sáng');
      assert.deepEqual([mine.myPositionId, mine.myRequestPositionId, mine.slots[0].left], [null, pos.khu, 1]);
      assert.deepEqual(await staffOf(sang), []);
      await assert.rejects(ask(mai), reasonIs('DOUBLE_PENDING'));
      for (const r of [boss, manager]) assert.deepEqual(await titles(r), ['Xin làm 2 ca trong ngày']);
      assert.deepEqual(await titles(mai), []);
      const [r] = await listDoubleRequests(actor(manager), NOW);
      assert.deepEqual([r.user.fullName, r.shift.name, r.shift.positionName, r.sameDay.map((s) => s.name), r.left, r.reason, r.mine], ['Lê Mai', 'Ca sáng', 'Chạy khu', ['Ca tối'], 1, 'Cần thêm giờ', false]);
      // Quản lý bỏ hết số người của ca: ca đang có yêu cầu chờ duyệt vẫn giữ
      await ShiftTemplate.updateOne({ name: 'Ca sáng' }, { $set: { staffing: [] } });
      await ensureWeek(WEEK, actor(boss), NOW);
      assert.ok(await Shift.exists({ _id: sang.id }));
    });

    it('duyệt → vào lịch, báo nhân viên; duyệt lại → ALREADY_REVIEWED; ca đã bắt đầu → không duyệt được', async () => {
      await ask(mai);
      await assert.rejects(approveDouble(sang.id, String(mai._id), MGR, at('2026-12-28T08:30:00+07:00')), reasonIs('SHIFT_STARTED'));
      assert.equal((await listDoubleRequests(actor(boss), at('2026-12-28T08:30:00+07:00'))).length, 0);
      assert.deepEqual(await approveDouble(sang.id, String(mai._id), MGR, LATER), []);
      assert.deepEqual(await staffOf(sang), [String(mai._id)]);
      assert.deepEqual(await titles(mai), ['Được duyệt làm 2 ca trong ngày']);
      assert.equal((await AuditLog.findOne({ action: 'ROSTER_ASSIGN' }).lean()).after.doubleShift, true);
      await assert.rejects(approveDouble(sang.id, String(mai._id), MGR, LATER), reasonIs('ALREADY_REVIEWED'));
    });

    it('từ chối / rút lại → lịch giữ nguyên, gửi lại được; chỗ đã có người khác → duyệt báo SLOT_FULL', async () => {
      await ask(mai);
      await rejectDouble(sang.id, String(mai._id), { note: 'Đủ người rồi' }, MGR, NOW);
      assert.match((await Notification.findOne({ userId: mai._id }).lean()).message, /Đủ người rồi\. Các ca khác của bạn giữ nguyên/);
      await ask(mai);
      assert.equal(shiftOf(await cancelSignUp(actor(mai), sang.id, at('2026-12-28T03:00:00+07:00')), WEEK, 'Ca sáng').myRequestPositionId, null);
      assert.deepEqual([await staffOf(sang), (await staffOf(toi)).includes(String(mai._id))], [[], true]);
      await ask(mai);
      await signUp(actor(phat), { shiftId: sang.id, positionId: pos.khu }, NOW);
      assert.equal((await listDoubleRequests(actor(boss), NOW))[0].left, 0);
      await assert.rejects(approveDouble(sang.id, String(mai._id), MGR, LATER), reasonIs('SLOT_FULL'));
    });

    it('quản lý không có lịch: không đăng ký, không được xếp ca, không báo mở đăng ký; còn ca cũ thì được rút khỏi lịch', async () => {
      await assert.rejects(signUp(actor(manager), { shiftId: sang.id, positionId: pos.khu }, NOW), (e) => e.code === 'FORBIDDEN');
      await assert.rejects(getSignup(actor(manager), NOW), (e) => e.code === 'FORBIDDEN');
      await assert.rejects(assignStaff(sang.id, { userId: String(manager._id), positionId: pos.khu }, BOSS, LATER), reasonIs('MANAGER_NO_SHIFT'));
      // Phát đã có ca rồi được lên quản lý
      await signUp(actor(phat), { shiftId: sang.id, positionId: pos.khu }, NOW);
      await User.updateOne({ _id: phat._id }, { $set: { permissions: ['shift.manage'] } });
      const v = await getWeekBoard(actor(boss), { weekStart: WEEK }, NOW);
      assert.equal(shiftOf(v, WEEK, 'Ca sáng').slots[0].left, 1);
      assert.deepEqual(await staffOf(sang), []);
      assert.deepEqual(await staffOf(toi), [String(mai._id)]);
    });

    it('quản lý xếp ca thứ 2 (lịch tuần, ca xếp tay) phải xác nhận', async () => {
      const input = { userId: String(mai._id), positionId: pos.khu };
      await assert.rejects(assignStaff(sang.id, input, MGR, LATER), reasonIs('DOUBLE_SHIFT'));
      await assignStaff(sang.id, { ...input, allowDouble: true }, MGR, LATER);
      assert.deepEqual(await staffOf(sang), [String(mai._id)]);

      const hand = { name: 'Ca phụ', startAt: '2026-12-28T06:00:00+07:00', plannedEndAt: '2026-12-28T07:30:00+07:00', staffIds: [String(mai._id), String(phat._id)] };
      await assert.rejects(scheduleShift(hand, BOSS), (e) => reasonIs('DOUBLE_SHIFT')(e) && /^Lê Mai đã có ca/.test(e.message));
      assert.equal((await scheduleShift({ ...hand, allowDouble: true }, BOSS)).staff.length, 2);
      await assert.rejects(scheduleShift({ ...hand, staffIds: [String(manager._id)], allowDouble: true }, BOSS), reasonIs('MANAGER_NO_SHIFT'));
    });

    it('bấm 2 ca cùng ngày cùng lúc → không bao giờ có 2 ca', async () => {
      const both = await Promise.allSettled([[sang.id, pos.khu], [toi.id, pos.quay]].map(([shiftId, positionId]) => signUp(actor(phat), { shiftId, positionId }, NOW)));
      assert.ok(both.filter((r) => r.status === 'fulfilled').length <= 1);
      assert.ok((await Shift.countDocuments({ staffIds: phat._id })) <= 1);
    });

    it('API: nhân viên thường không xem / duyệt được; từ chối thiếu lý do → 400', async () => {
      const tok = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
      const url = `/api/v1/roster/double-shifts/${sang.id}/${mai._id}`;
      assert.equal((await request(app).get('/api/v1/roster/double-shifts').set('Authorization', tok(mai))).status, 403);
      assert.equal((await request(app).post(`${url}/approve`).set('Authorization', tok(mai))).status, 403);
      assert.equal((await request(app).get('/api/v1/roster/double-shifts').set('Authorization', tok(manager, ['shift.manage']))).status, 200);
      assert.equal((await request(app).post(`${url}/reject`).set('Authorization', tok(manager, ['shift.manage'])).send({})).status, 400);
    });
  });

  it('API: nhân viên thường 403; quản lý xem lưới 200; body sai 400', async () => {
    const tok = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
    assert.equal((await request(app).get('/api/v1/roster/week').set('Authorization', tok(mai))).status, 403);
    const ok = await request(app).get('/api/v1/roster/week').set('Authorization', tok(manager, ['shift.manage']));
    assert.equal(ok.status, 200);
    assert.match(ok.body.data.weekStart, /^\d{4}-\d{2}-\d{2}$/);
    const bad = await request(app).post('/api/v1/roster/week/shifts/6740f1c2a9b3e5d4c2a10001/staff').set('Authorization', tok(manager, ['shift.manage'])).send({ userId: 'x' });
    assert.equal(bad.status, 400);
    const lock = (u, perms, body) => request(app).put('/api/v1/roster/week/signup').set('Authorization', tok(u, perms)).send(body);
    assert.equal((await lock(mai, [], { weekStart: WEEK, open: true })).status, 403);
    assert.equal((await lock(manager, ['shift.manage'], { weekStart: WEEK })).status, 400);
    assert.equal((await lock(manager, ['shift.manage'], { weekStart: ok.body.data.weekStart, open: false })).body.data.signupStatus, 'CLOSED');
    assert.equal((await request(app).post('/api/v1/roster/week/publish').set('Authorization', tok(mai)).send({ weekStart: WEEK })).status, 403);
  });
});
