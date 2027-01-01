import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { AttendanceRequest } from '../src/models/AttendanceRequest.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { Setting } from '../src/models/Setting.js';
import { Shift } from '../src/models/Shift.js';
import { User } from '../src/models/User.js';
import { answerHandover, clock as clockIn, getMyToday, listRequests, payOf, refreshEarly, requestUnscheduled, setClosing } from '../src/services/attendance.service.js';
import { getStaffPay } from '../src/services/payroll.service.js';
import { toAuthUserDTO } from '../src/services/auth.service.js';
import { networkOf } from '../src/utils/clientIp.js';

// Chống chấm công gian lận: Wi-Fi quán đã lưu, 1 tài khoản 1 máy + 1 máy 1 tài khoản (sai → chặn + báo quản lý), giờ công trong khung ca,
// tăng ca + sửa công do chủ quán duyệt. 26/12/2026: bỏ mã QR.
const MIN = 60_000;
const HOUR = 60 * MIN;
const STORE_IP = '203.0.113.7';
const HOME_IP = '198.51.100.20';
let staff;
let boss;
const auth = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
const actor = (u) => ({ id: u._id.toString(), role: u.role, staffType: u.staffType ?? undefined });
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const PHONE = 'iphone-cua-mai-0001';
const clock = (u, action, t, { ip = STORE_IP, deviceId = PHONE, ...body } = {}) => clockIn(actor(u), { action, ...body }, t, { ip, deviceId });
const plan = (start, end, staffIds = [staff._id]) =>
  Shift.create({ name: 'Ca tối', shiftDate: new Date(start.getTime() + 7 * HOUR).toISOString().slice(0, 10), startAt: start, plannedStartAt: start, plannedEndAt: end, staffIds, scheduledBy: boss._id, status: 'SCHEDULED' });
// Mọi nhân viên đều có ca (chỉ người có lịch mới vào ca được)
const planAll = async () => plan(START, END, await User.distinct('_id', { role: 'STAFF' }));
const START = new Date('2026-12-22T09:00:00.000Z'); // 16:00 giờ VN
const END = new Date('2026-12-22T16:00:00.000Z'); // 23:00 giờ VN

describe('Chấm công: chống gian lận', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    staff = await User.create({ fullName: 'Lê Mai', email: 'mai@t.vn', role: 'STAFF', status: 'ACTIVE' });
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
    await Setting.create({ _id: 'attendanceWifi', value: [{ net: `v4:${STORE_IP}`, label: 'Wi-Fi quán', addedAt: new Date() }] });
  });

  it('mạng: IPv4 cả địa chỉ, IPv6 theo /64, ::ffff:x = IPv4', () => {
    assert.equal(networkOf('::ffff:203.0.113.7'), 'v4:203.0.113.7');
    assert.equal(networkOf('2001:ee0:4f12:a1b0::1'), networkOf('2001:0ee0:4f12:a1b0:9c3d:1:2:3'));
    assert.notEqual(networkOf('2001:ee0:4f12:a1b0::1'), networkOf('2001:ee0:4f12:a1b1::1'));
    assert.equal(networkOf('abc'), null);
  });

  it('ở nhà (mạng khác) → NOT_STORE_NETWORK, máy KHÔNG bị gắn; tan ca ở nhà cũng bị chặn', async () => {
    await planAll();
    const t = new Date(START.getTime() + 5 * MIN);
    await assert.rejects(clock(staff, 'IN', t, { ip: HOME_IP }), reasonIs('NOT_STORE_NETWORK'));
    assert.equal((await User.findById(staff._id)).attendanceDevice.hash, null);
    assert.equal((await clock(staff, 'IN', t)).status, 'OPEN');
    await assert.rejects(clock(staff, 'OUT', new Date(t.getTime() + HOUR), { ip: HOME_IP }), reasonIs('NOT_STORE_NETWORK'));
  });

  it('gắn máy lần đầu → báo chủ quán; máy lạ → chặn + báo (10 phút chỉ báo 1 lần); đổi máy → máy mới gắn được (có audit)', async () => {
    await planAll();
    const t = new Date(START.getTime() + 5 * MIN);
    await clock(staff, 'IN', t);
    const u = await User.findById(staff._id);
    assert.ok(u.attendanceDevice.hash && u.attendanceDevice.hash !== PHONE);
    const titles = async () => (await Notification.find({ userId: boss._id }).sort({ createdAt: 1 }).lean()).map((n) => n.title);
    assert.deepEqual(await titles(), ['Gắn điện thoại chấm công mới']);
    const t2 = new Date(t.getTime() + 2 * MIN);
    await assert.rejects(clock(staff, 'OUT', t2, { deviceId: 'dien-thoai-la-000001' }), reasonIs('DEVICE_NOT_REGISTERED'));
    await assert.rejects(clock(staff, 'OUT', t2, { deviceId: 'dien-thoai-la-000001' }), reasonIs('DEVICE_NOT_REGISTERED'));
    assert.deepEqual(await titles(), ['Gắn điện thoại chấm công mới', 'Chấm công bằng điện thoại lạ']);
    const n = await Notification.findOne({ userId: boss._id, title: 'Chấm công bằng điện thoại lạ' }).lean();
    assert.match(n.message, /Lê Mai vừa thử tan ca bằng điện thoại chưa đăng ký/);
    assert.equal(n.referenceType, 'ATTENDANCE_DEVICE');
    assert.equal(await Notification.countDocuments({ userId: staff._id }), 0);
    await assert.rejects(clock(staff, 'OUT', t2, { deviceId: 'ngan' }), reasonIs('DEVICE_REQUIRED'));
    const reset = await request(app).delete(`/api/v1/attendance/devices/${staff._id}`).set('Authorization', auth(boss));
    assert.equal(reset.status, 200);
    assert.ok(await AuditLog.exists({ action: 'ATTENDANCE_DEVICE_RESET', entityId: staff._id }));
    assert.equal((await clock(staff, 'OUT', new Date(t.getTime() + 3 * MIN), { deviceId: 'iphone-moi-cua-mai-02' })).status, 'CLOSED');
    // Nhân viên không tự đổi máy được
    assert.equal((await request(app).delete(`/api/v1/attendance/devices/${staff._id}`).set('Authorization', auth(staff))).status, 403);
  });

  describe('1 điện thoại chỉ thuộc 1 tài khoản', () => {
    let phat;
    const fraud = (userId) => Notification.find({ userId, title: 'Nghi chấm công hộ' }).lean();
    beforeEach(async () => {
      phat = await User.create({ fullName: 'Võ Phát', email: 'phat@t.vn', role: 'STAFF', status: 'ACTIVE' });
      await planAll();
    });

    it('chấm bằng máy của người khác (chưa gắn máy hoặc đã có máy riêng) → chặn, không ghi công, báo chủ quán + quản lý', async () => {
      const mgr = await User.create({ fullName: 'Nguyễn Quân', email: 'quan@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', permissions: ['shift.manage'], status: 'ACTIVE' });
      await clock(staff, 'IN', START);
      await assert.rejects(clock(phat, 'IN', START), reasonIs('DEVICE_OF_OTHER'));
      assert.equal((await User.findById(phat._id)).attendanceDevice.hash, null);
      assert.equal(await Attendance.countDocuments({ userId: phat._id }), 0);
      for (const who of [boss, mgr]) {
        const [n] = await fraud(who._id);
        assert.match(n.message, /Võ Phát vừa thử vào ca bằng điện thoại của Lê Mai/);
      }
      assert.equal((await fraud(phat._id)).length + (await fraud(staff._id)).length, 0);
      // Phát có máy riêng rồi vẫn không dùng được máy của Mai
      await clock(phat, 'IN', START, { deviceId: 'android-cua-phat-01' });
      await assert.rejects(clock(phat, 'OUT', new Date(START.getTime() + HOUR)), reasonIs('DEVICE_OF_OTHER'));
    });

    it('quản lý dùng máy của nhân viên → báo chủ quán, không báo chính quản lý', async () => {
      const mgr = await User.create({ fullName: 'Nguyễn Quân', email: 'quan@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', permissions: ['shift.manage'], status: 'ACTIVE' });
      await clock(staff, 'IN', START);
      await assert.rejects(clock(mgr, 'IN', START), reasonIs('DEVICE_OF_OTHER'));
      assert.equal((await fraud(boss._id)).length, 1);
      assert.equal((await fraud(mgr._id)).length, 0);
    });

    it('người cũ đã "Đổi máy" hoặc đã khoá tài khoản → máy đó gắn được cho người khác', async () => {
      await clock(staff, 'IN', START);
      await User.updateOne({ _id: staff._id }, { $set: { status: 'LOCKED' } });
      assert.equal((await clock(phat, 'IN', START)).status, 'OPEN');
    });

    it('dữ liệu cũ 2 người cùng gắn 1 máy → người gắn trước vẫn chấm được, người gắn sau bị chặn', async () => {
      await clock(staff, 'IN', START);
      const { attendanceDevice } = await User.findById(staff._id).lean();
      await User.updateOne({ _id: phat._id }, { $set: { attendanceDevice: { ...attendanceDevice, boundAt: new Date(START.getTime() + HOUR) } } });
      await assert.rejects(clock(phat, 'IN', START), reasonIs('DEVICE_OF_OTHER'));
      assert.equal((await clock(staff, 'OUT', new Date(START.getTime() + HOUR))).status, 'CLOSED');
    });

    it('2 người cùng gắn 1 máy cùng lúc → không bao giờ cả 2 cùng gắn được', async () => {
      await Promise.allSettled([clock(staff, 'IN', START), clock(phat, 'IN', START)]);
      assert.ok((await User.countDocuments({ 'attendanceDevice.hash': { $ne: null } })) <= 1);
      assert.ok((await Attendance.countDocuments()) <= 1);
    });
  });

  it('chỉ tài khoản "Nhân viên" chấm công: tài khoản quầy → 403; loại "Máy chấm công" không còn', async () => {
    const u = await User.create({ fullName: 'Quầy', email: 'quay@t.vn', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    await assert.rejects(clock(u, 'IN', START), (e) => e.code === 'FORBIDDEN');
    await assert.rejects(User.create({ fullName: 'Máy', email: 'kiosk@t.vn', role: 'STAFF', staffType: 'KIOSK', status: 'ACTIVE' }), /staffType/);
  });

  it('giờ công chỉ trong khung ca (đến sớm / về muộn không tự cộng); ghi lý do ở lại thêm → yêu cầu tăng ca + báo chủ quán', async () => {
    await plan(START, END);
    const tIn = new Date(START.getTime() - 4 * MIN); // đến sớm 4 phút
    await clock(staff, 'IN', tIn);
    const tOut = new Date(END.getTime() + 2 * HOUR); // về nhà rồi mới tan ca (giả sử vẫn ở quán) → 2 giờ sau giờ kết thúc
    const a = await clock(staff, 'OUT', tOut, { reason: 'Khách đông' });
    assert.equal(a.workedMinutes, 7 * 60 + 15); // 16:00 → 23:15
    assert.equal(a.overtimeMinutes, 105);
    assert.deepEqual(a.flags, ['OVERTIME_PENDING']);
    const req = await AttendanceRequest.findOne({ type: 'OVERTIME' });
    assert.equal(req.minutes, 105);
    assert.equal(req.status, 'PENDING');
    const n = await Notification.findOne({ userId: boss._id, referenceType: 'ATTENDANCE_REQUEST' });
    assert.equal(n.title, 'Yêu cầu tăng ca chờ duyệt');
    assert.match(n.message, /Lê Mai xin tính 105 phút tăng ca .*"Khách đông"/);
  });

  it('phần ở lại thêm tính từ hết khung ca', () => {
    assert.deepEqual(payOf({ checkInAt: START, plannedStartAt: START, plannedEndAt: END }, new Date(END.getTime() + 20 * MIN)), { worked: 7 * 60 + 15, extra: 5 });
  });

  it('chỉ người có ca mới vào ca: không có ca → NOT_SCHEDULED; sớm quá 5 phút / hết ca → chặn; đã vào ca thì tan ca trễ được', async () => {
    const mins = (d, n) => new Date(d.getTime() + n * MIN);
    await assert.rejects(clock(staff, 'IN', START), reasonIs('NOT_SCHEDULED'));
    await plan(START, END);
    await assert.rejects(clock(staff, 'IN', mins(START, -6)), (e) => reasonIs('EARLY_CHECKIN')(e) && /Ca tối bắt đầu 16:00/.test(e.message));
    await assert.rejects(clock(staff, 'IN', mins(END, 1)), reasonIs('NOT_SCHEDULED'));
    assert.equal(await Attendance.countDocuments(), 0);
    assert.equal((await clock(staff, 'IN', mins(START, -5))).lateMinutes, 0);
    assert.equal((await clock(staff, 'OUT', mins(END, 180))).status, 'CLOSED');
  });

  describe('vào ca sớm hơn 5 phút', () => {
    const mins = (d, n) => new Date(d.getTime() + n * MIN);
    // Ca sáng 08:00–16:00 của Mai, ca tối 16:00–23:00 của Phát; Phát vào lúc 15:00
    const MORNING = new Date(START.getTime() - 8 * HOUR);
    const SOON = mins(START, -60);
    let phat;
    let open;
    beforeEach(async () => {
      phat = await User.create({ fullName: 'Võ Phát', email: 'phat@t.vn', role: 'STAFF', status: 'ACTIVE' });
      await plan(MORNING, START);
      await plan(START, END, [phat._id]);
      open = await clock(staff, 'IN', MORNING);
    });
    const phatClock = (action, t, body = {}) => clock(phat, action, t, { deviceId: 'android-cua-phat-01', ...body });
    const ask = () => AttendanceRequest.findOne({ type: 'EARLY' }).lean();
    const answer = async (u, accept, t) => answerHandover((await ask())._id, { accept }, { actor: actor(u) }, t);
    const titles = (u) => Notification.distinct('title', { userId: u._id });

    it('thay người ca sáng: người đó xác nhận → công của họ tới lúc xác nhận + 15 phút, mình tính từ lúc vào, quản lý chỉ được báo', async () => {
      const today = await getMyToday(actor(phat), SOON);
      assert.deepEqual([today.canCheckIn, today.earlyShift.startAt, today.reliefOptions.length], [false, START.toISOString(), 1]);
      const a = await phatClock('IN', SOON, { early: true, relieves: open.id });
      assert.deepEqual([a.status, a.flags, a.lateMinutes], ['OPEN', ['EARLY_PENDING'], 0]);
      const mine = await getMyToday(actor(staff), mins(SOON, 1));
      assert.deepEqual([mine.handovers[0].staff.fullName, mine.current.payUntil], ['Võ Phát', mins(START, 15).toISOString()]); // chưa xác nhận: chưa đổi gì
      assert.deepEqual((await getMyToday(actor(phat), mins(SOON, 1))).early, { waiting: 'STAFF', minutes: 60, relieves: { id: String(staff._id), fullName: 'Lê Mai' } });
      await assert.rejects(answer(phat, true, mins(SOON, 5)), (e) => e.code === 'NOT_FOUND'); // không tự xác nhận hộ
      assert.equal((await answer(staff, true, mins(SOON, 5))).payUntil, mins(SOON, 20).toISOString());
      await assert.rejects(answer(staff, true, mins(SOON, 6)), reasonIs('HANDOVER_GONE'));
      assert.ok((await titles(boss)).includes('Giao ca sớm') && !(await titles(boss)).some((t) => /chờ duyệt/.test(t)));
      const out = await clock(staff, 'OUT', mins(SOON, 40)); // bấm muộn: chỉ tính tới 15:20
      assert.deepEqual([out.workedMinutes, out.earlyMinutes, out.overtimeMinutes], [7 * 60 + 20, 0, 0]);
      const end = await phatClock('OUT', END);
      assert.deepEqual([end.workedMinutes, end.flags], [8 * 60, ['EARLY_APPROVED']]);
      await User.updateOne({ _id: phat._id }, { $set: { staffType: 'EMPLOYEE' } });
      const pay = await getStaffPay(String(phat._id), { month: '2026-12' }, END);
      assert.equal(pay.summary.minutes, 480);
    });

    it('bấm trước giờ tính tới thì đúng giờ bấm; quên tan ca thì qua giờ hết ca tự chốt, không tính quên', async () => {
      await phatClock('IN', SOON, { early: true, relieves: open.id });
      await answer(staff, true, SOON);
      await refreshEarly(mins(START, 10));
      assert.equal((await Attendance.findById(open.id)).status, 'OPEN');
      await refreshEarly(mins(START, 15));
      const a = await Attendance.findById(open.id).lean();
      assert.deepEqual([a.status, a.checkOutAt.toISOString(), a.workedMinutes, a.earlyMinutes], ['CLOSED', mins(SOON, 15).toISOString(), 7 * 60 + 15, 0]);
      await Attendance.updateOne({ _id: open.id }, { $set: { status: 'OPEN', checkOutAt: null } });
      assert.equal((await clock(staff, 'OUT', mins(SOON, 7))).workedMinutes, 7 * 60 + 7);
    });

    it('không đồng ý, hoặc tới giờ ca chưa trả lời → ca của người đó giữ nguyên, chuyển quản lý duyệt', async () => {
      await phatClock('IN', SOON, { early: true, relieves: open.id });
      const id = (await ask())._id;
      const review = (act, body = {}) => request(app).post(`/api/v1/attendance/requests/${id}/${act}`).set('Authorization', auth(boss)).send(body);
      assert.equal((await review('approve')).body.error.details[0].reason, 'WAITING_STAFF');
      assert.deepEqual(await answer(staff, false, mins(SOON, 2)), { accepted: false, payUntil: null });
      const list = await listRequests({ status: 'PENDING' });
      assert.deepEqual([list.pending, list.items[0].handover, list.items[0].relieves.fullName], [1, 'DECLINED', 'Lê Mai']);
      assert.equal((await clock(staff, 'OUT', START)).workedMinutes, 480);
      assert.equal((await phatClock('OUT', END)).workedMinutes, 420); // chưa duyệt: từ 16:00
      assert.equal((await review('approve')).status, 200); // duyệt sau khi đã tan ca: tính lại
      assert.equal((await Attendance.findOne({ userId: phat._id })).workedMinutes, 480);
    });

    it('chưa trả lời: tới giờ bắt đầu ca thì chuyển quản lý, báo 1 lần; người đó không xác nhận được nữa', async () => {
      await phatClock('IN', SOON, { early: true, relieves: open.id });
      await refreshEarly(mins(START, -2));
      assert.equal((await ask()).waiting, 'STAFF');
      await refreshEarly(START);
      await refreshEarly(mins(START, 5));
      assert.deepEqual([(await ask()).waiting, (await ask()).handover], ['MANAGER', 'NO_REPLY']);
      assert.equal(await Notification.countDocuments({ userId: boss._id, title: 'Yêu cầu vào ca sớm chờ duyệt' }), 1);
      await assert.rejects(answer(staff, true, mins(START, 6)), reasonIs('HANDOVER_GONE'));
    });

    it('không thay ai → quản lý duyệt; từ chối thì tính từ giờ bắt đầu ca', async () => {
      await assert.rejects(phatClock('IN', SOON), reasonIs('EARLY_CHECKIN'));
      await assert.rejects(requestUnscheduled(actor(phat), { reason: 'Vào phụ' }, SOON, { ip: STORE_IP, deviceId: 'android-cua-phat-01' }), reasonIs('HAS_SHIFT'));
      await phatClock('IN', SOON, { early: true, reason: 'Khách đông' });
      const req = await ask();
      assert.deepEqual([req.waiting, req.minutes, req.reason], ['MANAGER', 60, 'Khách đông']);
      assert.ok((await titles(boss)).includes('Yêu cầu vào ca sớm chờ duyệt'));
      const res = await request(app).post(`/api/v1/attendance/requests/${req._id}/reject`).set('Authorization', auth(boss)).send({ note: 'Chưa cần vào sớm' });
      assert.equal(res.status, 200);
      const a = await phatClock('OUT', END);
      assert.deepEqual([a.workedMinutes, a.flags], [420, ['EARLY_REJECTED']]);
    });

    it('2 người cùng hỏi thay 1 người → chỉ 1 người được, người kia chưa vào ca', async () => {
      const an = await User.create({ fullName: 'An', email: 'an@t.vn', role: 'STAFF', status: 'ACTIVE' });
      await Shift.updateOne({ staffIds: phat._id }, { $push: { staffIds: an._id } });
      await phatClock('IN', SOON, { early: true, relieves: open.id });
      const anIn = (body) => clock(an, 'IN', mins(SOON, 1), { deviceId: 'android-cua-an-00001', early: true, ...body });
      assert.equal((await getMyToday(actor(an), mins(SOON, 1))).reliefOptions.length, 0);
      await assert.rejects(anIn({ relieves: open.id }), reasonIs('RELIEF_GONE'));
      assert.equal(await Attendance.countDocuments({ userId: an._id }), 0);
      assert.equal((await anIn()).status, 'OPEN');
    });

    it('ca tới hết khách vào sớm: được duyệt thì khi chốt giờ tính từ lúc vào', async () => {
      await Shift.updateOne({ staffIds: phat._id }, { $set: { untilClose: true, plannedEndAt: null } });
      await phatClock('IN', SOON, { early: true });
      await phatClock('OUT', END);
      await request(app).post(`/api/v1/attendance/requests/${(await ask())._id}/approve`).set('Authorization', auth(boss)).send({});
      assert.equal((await Attendance.findOne({ userId: phat._id })).workedMinutes, 0);
      await setClosing((await Shift.findOne({ staffIds: phat._id }))._id, { people: [{ attendanceId: String((await Attendance.findOne({ userId: phat._id }))._id), endAt: END.toISOString() }] }, { actor: actor(boss) }, mins(END, 600));
      assert.equal((await Attendance.findOne({ userId: phat._id })).workedMinutes, 480);
    });
  });

  describe('giao ca: người vào thay', () => {
    const mins = (d, n) => new Date(d.getTime() + n * MIN);
    const NEXT_END = new Date(END.getTime() + 8 * HOUR);
    const ids = { deviceId: 'android-cua-phat-01' };
    let phat;
    let open; // lượt đang mở của Mai
    beforeEach(async () => {
      phat = await User.create({ fullName: 'Võ Phát', email: 'phat@t.vn', role: 'STAFF', status: 'ACTIVE' });
      await plan(START, END);
      await plan(END, NEXT_END, [phat._id]);
      open = await clock(staff, 'IN', START);
    });
    const phatIn = (t, body = { relieves: open.id }) => clock(phat, 'IN', t, { ...ids, ...body });

    it('danh sách người đang làm; vào thay → người kia được báo, không ý kiến thì tính tới giờ vào thay + 15 phút, không gửi đơn', async () => {
      const at = mins(END, 5);
      const today = await getMyToday(actor(phat), at);
      assert.deepEqual(today.reliefOptions.map((o) => [o.attendanceId, o.fullName, o.shiftName]), [[open.id, 'Lê Mai', 'Ca tối']]);
      await phatIn(at);
      const n = await Notification.findOne({ userId: staff._id, referenceType: 'ATTENDANCE_RELIEF' });
      assert.equal(n.title, 'Võ Phát đã vào thay bạn');
      assert.match(n.message, /giờ công tính tới 23:20/);
      const mine = await getMyToday(actor(staff), mins(END, 6));
      assert.deepEqual([mine.relievedBy, mine.current.payUntil], ['Võ Phát', mins(END, 20).toISOString()]);
      const board = await request(app).get('/api/v1/attendance?date=2026-12-22').set('Authorization', auth(boss, ['shift.manage']));
      const row = (name) => board.body.data.rows.find((r) => r.staff.fullName === name);
      assert.equal(row('Lê Mai').relievedBy.fullName, 'Võ Phát');
      assert.equal(row('Võ Phát').relieves, 'Lê Mai');
      const a = await clock(staff, 'OUT', mins(END, 60));
      assert.deepEqual([a.workedMinutes, a.overtimeMinutes, a.flags], [7 * 60 + 20, 0, []]);
      assert.equal(await AttendanceRequest.countDocuments(), 0);
    });

    it('ra trong 15 phút: tính đúng giờ bấm; có ý kiến: phần sau đó chờ duyệt', async () => {
      await phatIn(mins(END, 5));
      const a = await clock(staff, 'OUT', mins(END, 60), { reason: 'Khách đông' });
      assert.deepEqual([a.workedMinutes, a.overtimeMinutes, a.flags], [440, 40, ['OVERTIME_PENDING']]);
      assert.equal((await AttendanceRequest.findOne()).reason, 'Khách đông');
      await Attendance.updateOne({ _id: open.id }, { $set: { status: 'OPEN', flags: [], checkOutAt: null } });
      const b = await clock(staff, 'OUT', mins(END, 12), { reason: 'Khách đông' });
      assert.deepEqual([b.workedMinutes, b.overtimeMinutes], [432, 0]);
    });

    it('vào thay sớm: vẫn tính tới hết ca; quên tan ca rồi sửa công cũng theo giờ vào thay', async () => {
      await phatIn(mins(END, -4));
      const planned = { checkInAt: START, plannedStartAt: START, plannedEndAt: END };
      assert.equal((await clock(staff, 'OUT', mins(END, 20))).workedMinutes, 431); // vào thay 22:56 + 15 phút
      assert.equal(payOf({ ...planned, relief: { at: mins(END, 30) } }, mins(END, 120)).worked, 465);
      assert.deepEqual(payOf({ checkInAt: START, plannedEndAt: null, relief: { at: mins(START, 60) } }, mins(START, 100)), { worked: 75, extra: 25 }); // ca không có giờ kết thúc
    });

    it('mỗi người chỉ 1 người vào thay; người đã tan ca / cùng ca / quản lý thì không chọn được; không thay ai vẫn vào ca', async () => {
      const an = await User.create({ fullName: 'An', email: 'an@t.vn', role: 'STAFF', status: 'ACTIVE' });
      const quan = await User.create({ fullName: 'Quân', email: 'quan2@t.vn', role: 'STAFF', status: 'ACTIVE', staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
      await Shift.updateOne({ staffIds: phat._id }, { $push: { staffIds: an._id } });
      await clockIn({ ...actor(quan), permissions: new Set(['shift.manage']) }, { action: 'IN' }, START, { ip: STORE_IP, deviceId: 'may-cua-quan-00001' });
      const anIn = (body) => clock(an, 'IN', END, { deviceId: 'may-cua-an-000001', ...body });
      const both = await Promise.allSettled([phatIn(END), anIn({ relieves: open.id })]);
      assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
      assert.ok(reasonIs('RELIEF_GONE')(both.find((r) => r.status === 'rejected').reason));
      const loser = both[0].status === 'rejected' ? phat : an;
      assert.equal(await Attendance.countDocuments({ userId: loser._id }), 0);
      assert.deepEqual((await getMyToday(actor(loser), END)).reliefOptions, []);
      const relief = (await Attendance.findById(open.id).lean()).relief;
      const again = loser === an ? anIn : (b) => phatIn(END, b);
      await assert.rejects(again({ relieves: String(relief.attendanceId) }), reasonIs('RELIEF_GONE')); // cùng ca
      await assert.rejects(again({ relieves: String((await Attendance.findOne({ userId: quan._id }))._id) }), reasonIs('RELIEF_GONE'));
      assert.equal((await again({ relieves: null })).status, 'OPEN');
    });

    it('lương: phút tăng ca được duyệt nằm sau giờ vào thay + 15 phút, kể cả khi đến sớm', async () => {
      await phatIn(mins(END, 5));
      await clock(staff, 'OUT', mins(END, 60), { reason: 'Khách đông' });
      await Attendance.updateOne({ _id: open.id }, { $set: { checkInAt: mins(START, -25), workedMinutes: 480, flags: ['OVERTIME_APPROVED'] } });
      const pay = await getStaffPay(String(staff._id), { month: '2026-12' }, new Date('2026-12-31T05:00:00Z'));
      const ot = pay.items[0].parts.filter((p) => p.overtime);
      assert.deepEqual(ot.map((p) => [p.inAt, p.minutes]), [[mins(END, 20).toISOString(), 40]]);
    });
  });

  describe('vào ca đột xuất (không có ca trong lịch)', () => {
    const send = (u, t, { ip = STORE_IP, deviceId = PHONE } = {}) => requestUnscheduled(actor(u), { reason: 'Thay người nghỉ ốm' }, t, { ip, deviceId });
    const review = (id, act, u, body = {}, perms) => request(app).post(`/api/v1/attendance/requests/${id}/${act}`).set('Authorization', auth(u, perms)).send(body);
    const recent = () => new Date(Date.now() - 20 * MIN); // duyệt qua API dùng giờ thật

    it('gửi → báo chủ quán, chưa tính công; duyệt → đang làm, giờ vào = lúc gửi; tan ca tính đủ giờ', async () => {
      const t = recent();
      const r = await send(staff, t);
      assert.equal(r.status, 'PENDING');
      assert.equal(await Attendance.countDocuments(), 0);
      await assert.rejects(send(staff, t), reasonIs('REQUEST_PENDING'));
      const today = await getMyToday(actor(staff));
      assert.equal(today.unscheduled.id, r.id);
      assert.equal(today.canCheckIn, false);
      const n = await Notification.findOne({ userId: boss._id, referenceType: 'ATTENDANCE_REQUEST' });
      assert.equal(n.title, 'Yêu cầu vào ca đột xuất chờ duyệt');
      assert.match(n.message, /Thay người nghỉ ốm/);

      assert.equal((await review(r.id, 'approve', staff, {}, ['shift.manage'])).status, 403); // không tự duyệt
      const ok = await review(r.id, 'approve', boss);
      assert.equal(ok.status, 200);
      const a = await Attendance.findOne({ userId: staff._id });
      assert.equal(a.status, 'OPEN');
      assert.equal(a.checkInAt.toISOString(), t.toISOString());
      assert.deepEqual(a.flags, ['UNSCHEDULED']);
      const out = await clock(staff, 'OUT', new Date(t.getTime() + 3 * HOUR));
      assert.equal(out.workedMinutes, 180);
      assert.equal(await AttendanceRequest.countDocuments({ type: 'OVERTIME' }), 0);
    });

    it('từ chối → không có lượt chấm công; gửi lại được', async () => {
      const r = await send(staff, recent());
      assert.equal((await review(r.id, 'reject', boss, { note: 'Đủ người rồi' })).status, 200);
      assert.equal(await Attendance.countDocuments(), 0);
      assert.match((await Notification.findOne({ userId: staff._id })).message, /Đủ người rồi/);
      assert.equal((await send(staff, new Date())).status, 'PENDING');
    });

    it('sai mạng / máy người khác / đang có ca / đang làm → không gửi được', async () => {
      await assert.rejects(send(staff, START, { ip: HOME_IP }), reasonIs('NOT_STORE_NETWORK'));
      await plan(START, END);
      await assert.rejects(send(staff, START), reasonIs('HAS_SHIFT'));
      await clock(staff, 'IN', START);
      await assert.rejects(send(staff, START), reasonIs('ALREADY_CHECKED_IN'));
      const phat = await User.create({ fullName: 'Võ Phát', email: 'phat@t.vn', role: 'STAFF', status: 'ACTIVE' });
      await assert.rejects(send(phat, START), reasonIs('DEVICE_OF_OTHER'));
      assert.equal(await AttendanceRequest.countDocuments(), 0);
    });

    it('duyệt quá trễ (hơn 16 giờ) → "Quên tan ca" để gửi sửa công; API thiếu lý do → 400', async () => {
      const r = await send(staff, new Date(Date.now() - 20 * HOUR));
      assert.equal((await review(r.id, 'approve', boss)).status, 200);
      assert.equal((await Attendance.findOne({ userId: staff._id })).status, 'MISSING_OUT');
      assert.equal((await request(app).post('/api/v1/attendance/unscheduled').set('Authorization', auth(staff)).send({})).status, 400);
    });
  });

  describe('duyệt sửa công / tăng ca (API)', () => {
    const STAFF = () => auth(staff);
    const BOSS = () => auth(boss);

    // Sửa công dùng giờ thật của máy chủ (không nhận giờ ở tương lai) → lượt quên tan ca phải nằm trong quá khứ
    const PS = new Date(Date.now() - 3 * 24 * HOUR);
    const PE = new Date(PS.getTime() + 7 * HOUR);
    async function missingOut() {
      await plan(PS, PE);
      return Attendance.create({ userId: staff._id, workDate: '2026-12-19', plannedStartAt: PS, plannedEndAt: PE, checkInAt: PS, status: 'MISSING_OUT' });
    }

    it('nhân viên gửi sửa công → chủ quán thấy + duyệt → CLOSED, giờ công theo khung ca, cờ CORRECTED, nhân viên nhận thông báo', async () => {
      const a = await missingOut();
      const send = (body) => request(app).post('/api/v1/attendance/requests').set('Authorization', STAFF()).send(body);
      const bad = await send({ attendanceId: a._id.toString(), checkOutAt: new Date(PS.getTime() - MIN).toISOString(), reason: 'Quên chấm' });
      assert.equal(bad.status, 400);
      const res = await send({ attendanceId: a._id.toString(), checkOutAt: new Date(PE.getTime() + HOUR).toISOString(), reason: 'Điện thoại hết pin' });
      assert.equal(res.status, 201);
      assert.equal(res.body.data.type, 'CORRECTION');
      const dup = await send({ attendanceId: a._id.toString(), checkOutAt: PE.toISOString(), reason: 'Gửi lại' });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.error.details[0].reason, 'REQUEST_PENDING');
      assert.equal((await Notification.findOne({ userId: boss._id })).title, 'Yêu cầu sửa công chờ duyệt');

      const list = await request(app).get('/api/v1/attendance/requests').set('Authorization', BOSS());
      assert.equal(list.status, 200);
      assert.equal(list.body.meta.pending, 1);
      assert.equal(list.body.data[0].staff.fullName, 'Lê Mai');
      assert.equal(list.body.data[0].attendance.status, 'MISSING_OUT');

      const ok = await request(app).post(`/api/v1/attendance/requests/${res.body.data.id}/approve`).set('Authorization', BOSS()).send({});
      assert.equal(ok.status, 200);
      assert.equal(ok.body.data.status, 'APPROVED');
      const after = await Attendance.findById(a._id);
      assert.equal(after.status, 'CLOSED');
      assert.equal(after.workedMinutes, 7 * 60 + 15); // về muộn 1 giờ nhưng chỉ tính tới hết ca + 15 phút
      assert.deepEqual(after.flags, ['CORRECTED']);
      assert.ok(await AuditLog.exists({ action: 'ATTENDANCE_CORRECTION_APPROVE' }));
      assert.equal((await Notification.findOne({ userId: staff._id })).title, 'Đơn sửa công đã được duyệt');
      const again = await request(app).post(`/api/v1/attendance/requests/${res.body.data.id}/approve`).set('Authorization', BOSS()).send({});
      assert.equal(again.status, 409);
      const mine = await request(app).get('/api/v1/attendance/requests/me').set('Authorization', STAFF());
      assert.equal(mine.body.data[0].status, 'APPROVED');
    });

    it('từ chối sửa công cần lý do; lượt vẫn "Quên tan ca"; lượt đã đóng không sửa công được', async () => {
      const a = await missingOut();
      const res = await request(app).post('/api/v1/attendance/requests').set('Authorization', STAFF()).send({ attendanceId: a._id.toString(), checkOutAt: PE.toISOString(), reason: 'Quên chấm' });
      const url = `/api/v1/attendance/requests/${res.body.data.id}/reject`;
      assert.equal((await request(app).post(url).set('Authorization', BOSS()).send({})).status, 400);
      const rj = await request(app).post(url).set('Authorization', BOSS()).send({ note: 'Camera thấy về lúc 22h' });
      assert.equal(rj.status, 200);
      assert.equal((await Attendance.findById(a._id)).status, 'MISSING_OUT');
      assert.equal((await Notification.findOne({ userId: staff._id })).message, 'Lý do: Camera thấy về lúc 22h');
      const closed = await Attendance.create({ userId: staff._id, workDate: '2026-12-18', checkInAt: new Date(PS - 24 * HOUR), checkOutAt: new Date(PE - 24 * HOUR), status: 'CLOSED' });
      const no = await request(app).post('/api/v1/attendance/requests').set('Authorization', STAFF()).send({ attendanceId: closed._id.toString(), checkOutAt: PE.toISOString(), reason: 'Thử' });
      assert.equal(no.status, 409);
      assert.equal(no.body.error.details[0].reason, 'NOT_MISSING_OUT');
    });

    it('duyệt tăng ca → cộng phút vào giờ công; từ chối → giữ nguyên; nhân viên không duyệt được, không tự duyệt của mình', async () => {
      await plan(START, END);
      await clock(staff, 'IN', START);
      const tOut = new Date(END.getTime() + HOUR);
      await clock(staff, 'OUT', tOut, { reason: 'Dọn kho' });
      const req = await AttendanceRequest.findOne({ type: 'OVERTIME' });
      assert.equal(req.minutes, 45);
      assert.equal((await request(app).post(`/api/v1/attendance/requests/${req._id}/approve`).set('Authorization', STAFF()).send({})).status, 403);
      const manager = auth(staff, ['shift.manage']);
      const self = await request(app).post(`/api/v1/attendance/requests/${req._id}/approve`).set('Authorization', manager).send({});
      assert.equal(self.status, 403);
      const ok = await request(app).post(`/api/v1/attendance/requests/${req._id}/approve`).set('Authorization', BOSS()).send({ note: 'Dọn kho' });
      assert.equal(ok.status, 200);
      const a = await Attendance.findById(req.attendanceId);
      assert.equal(a.workedMinutes, 7 * 60 + 15 + 45);
      assert.deepEqual(a.flags, ['OVERTIME_APPROVED']);
      assert.equal((await Notification.findOne({ userId: staff._id })).message, 'Đã cộng 45 phút tăng ca vào giờ công. Ghi chú: Dọn kho');
    });

    it('bảng công: cờ + số cần xem lại', async () => {
      await plan(START, END);
      await clock(staff, 'IN', START);
      await clock(staff, 'OUT', new Date(END.getTime() + HOUR), { reason: 'Khách đông' });
      const b = await request(app).get('/api/v1/attendance?date=2026-12-22').set('Authorization', BOSS());
      assert.equal(b.body.data.summary.review, 1);
      assert.deepEqual(b.body.data.rows[0].flags, ['OVERTIME_PENDING']);
      assert.equal(b.body.data.rows[0].overtimeMinutes, 45);
    });
  });

  describe('quản lý (nhân viên có quyền shift.manage) quản lý chấm công', () => {
    let manager;
    const MGR = () => auth(manager, ['shift.manage']);
    beforeEach(async () => {
      manager = await User.create({ fullName: 'Nguyễn Quân', email: 'quan@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', permissions: ['shift.manage'], status: 'ACTIVE' });
    });

    it('đăng nhập trả canManageShifts; danh sách nhân viên chấm công chỉ gồm loại Nhân viên, kèm máy đã gắn', async () => {
      assert.equal(toAuthUserDTO(manager).canManageShifts, true);
      assert.equal(toAuthUserDTO(staff).canManageShifts, false);
      assert.equal(toAuthUserDTO(boss).canManageShifts, true);
      await User.create({ fullName: 'Quầy', email: 'quay@t.vn', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
      await planAll();
      await clock(staff, 'IN', START);
      const res = await request(app).get('/api/v1/attendance/staff').set('Authorization', MGR());
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data.map((u) => [u.fullName, u.isManager, u.device?.label ?? null]), [['Lê Mai', false, 'Thiết bị khác · Trình duyệt'], ['Nguyễn Quân', true, null]]);
      assert.equal((await request(app).get('/api/v1/attendance/staff').set('Authorization', auth(staff))).status, 403);
    });

    it('nhận thông báo đơn mới, duyệt đơn của nhân viên; đơn của chính mình thì không tự duyệt được', async () => {
      await plan(START, END);
      await clock(staff, 'IN', START);
      await clock(staff, 'OUT', new Date(END.getTime() + HOUR), { reason: 'Khách đông' });
      assert.equal((await Notification.findOne({ userId: manager._id, referenceType: 'ATTENDANCE_REQUEST' })).title, 'Yêu cầu tăng ca chờ duyệt');
      const req = await AttendanceRequest.findOne();
      const ok = await request(app).post(`/api/v1/attendance/requests/${req._id}/approve`).set('Authorization', MGR()).send({});
      assert.equal(ok.status, 200);
      assert.ok(await AuditLog.exists({ action: 'ATTENDANCE_OVERTIME_APPROVE', actorId: manager._id }));

      const own = await AttendanceRequest.create({ userId: manager._id, attendanceId: req.attendanceId, type: 'OVERTIME', minutes: 30 });
      const self = await request(app).post(`/api/v1/attendance/requests/${own._id}/approve`).set('Authorization', MGR()).send({});
      assert.equal(self.status, 403);
      assert.match(self.body.error.message, /chủ quán hoặc quản lý khác/);
    });

    it('đổi máy chấm công cho nhân viên được; tự đổi máy của mình / đổi cho chủ quán thì không', async () => {
      await User.updateOne({ _id: manager._id }, { $set: { attendanceDevice: { hash: 'x', label: 'iPhone', boundAt: new Date() } } });
      await User.updateOne({ _id: staff._id }, { $set: { attendanceDevice: { hash: 'y', label: 'Android', boundAt: new Date() } } });
      const del = (id) => request(app).delete(`/api/v1/attendance/devices/${id}`).set('Authorization', MGR());
      assert.equal((await del(staff._id)).status, 200);
      assert.equal((await User.findById(staff._id)).attendanceDevice.hash, null);
      assert.equal((await del(manager._id)).status, 403);
      assert.equal((await User.findById(manager._id)).attendanceDevice.hash, 'x');
      assert.equal((await del(boss._id)).status, 404);
    });
  });

  describe('Wi-Fi cố định của quán', () => {
    beforeEach(() => Setting.deleteMany({}));
    const wifi = (u, perms = ['shift.manage'], ip = STORE_IP) => ({ ip, auth: auth(u, perms) });
    const addWifi = ({ ip, auth: a }, label = 'Wi-Fi quán') =>
      request(app).post('/api/v1/attendance/wifi').set('Authorization', a).set('CF-Connecting-IP', ip).send({ label });

    it('chủ quán / quản lý lưu mạng đang dùng: che bớt địa chỉ, có audit; lưu trùng → 409; nhân viên → 403; thiếu tên → 400', async () => {
      const res = await addWifi(wifi(boss), 'Wi-Fi tầng 1');
      assert.equal(res.status, 201);
      assert.equal(res.body.data.items.length, 1);
      assert.equal(res.body.data.items[0].label, 'Wi-Fi tầng 1');
      assert.equal(res.body.data.items[0].network, '203.0.113.*');
      assert.equal(res.body.data.items[0].isCurrent, true);
      assert.deepEqual(res.body.data.current, { network: '203.0.113.*', saved: true });
      assert.ok(!JSON.stringify(res.body).includes(STORE_IP), 'không trả địa chỉ đầy đủ');
      const log = await AuditLog.findOne({ action: 'STORE_WIFI_ADD' }).lean();
      assert.deepEqual(log.after, { label: 'Wi-Fi tầng 1', network: '203.0.113.*' });

      const dup = await addWifi(wifi(boss), 'Tên khác');
      assert.equal(dup.status, 409);
      assert.equal(dup.body.error.details[0].reason, 'WIFI_EXISTS');
      assert.equal((await addWifi(wifi(staff, []))).status, 403);
      assert.equal((await addWifi(wifi(boss), '   ')).status, 400);

      // Ở nhà xem danh sách: biết máy đang KHÔNG dùng Wi-Fi quán
      const home = await request(app).get('/api/v1/attendance/wifi').set('Authorization', auth(boss, ['shift.manage'])).set('CF-Connecting-IP', HOME_IP);
      assert.equal(home.status, 200);
      assert.deepEqual(home.body.data.current, { network: '198.51.100.*', saved: false });
      assert.equal(home.body.data.items[0].isCurrent, false);
    });

    it('chưa lưu Wi-Fi → STORE_WIFI_NOT_SET, không gắn máy; lưu xong thì chấm được', async () => {
      const t = new Date(START.getTime() + 5 * MIN);
      await assert.rejects(clock(staff, 'IN', t), reasonIs('STORE_WIFI_NOT_SET'));
      assert.equal((await User.findById(staff._id)).attendanceDevice.hash, null);
      await addWifi(wifi(boss));
      await planAll();
      assert.equal((await clock(staff, 'IN', t)).status, 'OPEN');
    });

    it('tối đa 5 mạng; xoá hết → chưa chấm công được; xoá mã lạ → 404', async () => {
      for (let i = 1; i <= 5; i += 1) assert.equal((await addWifi(wifi(boss, ['shift.manage'], `203.0.113.${i}`), `Wi-Fi ${i}`)).status, 201);
      const full = await addWifi(wifi(boss, ['shift.manage'], '203.0.113.6'), 'Wi-Fi 6');
      assert.equal(full.status, 409);
      assert.equal(full.body.error.details[0].reason, 'WIFI_LIMIT');

      const list = await request(app).get('/api/v1/attendance/wifi').set('Authorization', auth(boss, ['shift.manage'])).set('CF-Connecting-IP', '203.0.113.2');
      assert.equal(list.body.data.items.length, 5);
      assert.equal(list.body.data.items.find((w) => w.isCurrent).label, 'Wi-Fi 2');
      for (const w of list.body.data.items) {
        const del = await request(app).delete(`/api/v1/attendance/wifi/${w.id}`).set('Authorization', auth(boss, ['shift.manage']));
        assert.equal(del.status, 200);
      }
      assert.ok(await AuditLog.exists({ action: 'STORE_WIFI_REMOVE' }));
      assert.equal((await request(app).delete('/api/v1/attendance/wifi/abcdef123456').set('Authorization', auth(boss, ['shift.manage']))).status, 404);
      assert.equal((await request(app).delete('/api/v1/attendance/wifi/khong-hop-le').set('Authorization', auth(boss, ['shift.manage']))).status, 400);

      await assert.rejects(clock(staff, 'IN', new Date(START.getTime() + 5 * MIN)), reasonIs('STORE_WIFI_NOT_SET'));
    });
  });
});
