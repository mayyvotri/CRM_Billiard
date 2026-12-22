import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { AttendanceRequest } from '../src/models/AttendanceRequest.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { Shift } from '../src/models/Shift.js';
import { User } from '../src/models/User.js';
import { currentQr, getQr, payOf, scan } from '../src/services/attendance.service.js';
import { toAuthUserDTO } from '../src/services/auth.service.js';
import { networkOf } from '../src/utils/clientIp.js';

// Chống chấm công gian lận (22/12/2026): cùng mạng với máy của quán, gắn 1 máy, giờ công trong khung ca,
// tăng ca + sửa công do chủ quán duyệt. 23/12/2026: bỏ Máy chấm công, quản lý hiện mã; tự quét mã của mình → SELF_QR.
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
const kiosk = (t, ip = STORE_IP) => getQr(t, { actor: actor(boss), ip });
const clock = (u, action, t, { ip = STORE_IP, deviceId = PHONE } = {}) => scan(actor(u), { token: currentQr(t).token, action }, t, { ip, deviceId });
const plan = (start, end) =>
  Shift.create({ name: 'Ca tối', shiftDate: new Date(start.getTime() + 7 * HOUR).toISOString().slice(0, 10), startAt: start, plannedStartAt: start, plannedEndAt: end, staffIds: [staff._id], scheduledBy: boss._id, status: 'SCHEDULED' });
const START = new Date('2026-12-22T09:00:00.000Z'); // 16:00 giờ VN
const END = new Date('2026-12-22T16:00:00.000Z'); // 23:00 giờ VN

describe('Chấm công: chống gian lận', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    staff = await User.create({ fullName: 'Lê Mai', email: 'mai@t.vn', role: 'STAFF', status: 'ACTIVE' });
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
  });

  it('mạng: IPv4 cả địa chỉ, IPv6 theo /64, ::ffff:x = IPv4', () => {
    assert.equal(networkOf('::ffff:203.0.113.7'), 'v4:203.0.113.7');
    assert.equal(networkOf('2001:ee0:4f12:a1b0::1'), networkOf('2001:0ee0:4f12:a1b0:9c3d:1:2:3'));
    assert.notEqual(networkOf('2001:ee0:4f12:a1b0::1'), networkOf('2001:ee0:4f12:a1b1::1'));
    assert.equal(networkOf('abc'), null);
  });

  it('ở nhà (khác mạng máy của quán) → NOT_STORE_NETWORK, máy KHÔNG bị gắn; máy của quán không lấy mã quá 5 phút → chặn', async () => {
    const t = new Date(START.getTime() + 5 * MIN);
    await kiosk(t);
    await assert.rejects(clock(staff, 'IN', t, { ip: HOME_IP }), reasonIs('NOT_STORE_NETWORK'));
    assert.equal((await User.findById(staff._id)).attendanceDevice.hash, null);
    // Ảnh mã được gửi về nhà nhưng máy quán đã tắt 6 phút → cũng không chấm được dù đúng mạng
    await assert.rejects(clock(staff, 'IN', new Date(t.getTime() + 6 * MIN)), reasonIs('NOT_STORE_NETWORK'));
    await kiosk(t);
    assert.equal((await clock(staff, 'IN', t)).status, 'OPEN');
    // Tan ca ở nhà cũng bị chặn
    await assert.rejects(clock(staff, 'OUT', new Date(t.getTime() + HOUR), { ip: HOME_IP }), reasonIs('NOT_STORE_NETWORK'));
  });

  it('gắn máy: lần đầu gắn máy đang dùng; máy khác bị chặn; chủ quán đổi máy → máy mới gắn được (có audit)', async () => {
    const t = new Date(START.getTime() + 5 * MIN);
    await kiosk(t);
    await clock(staff, 'IN', t);
    const u = await User.findById(staff._id);
    assert.ok(u.attendanceDevice.hash && u.attendanceDevice.hash !== PHONE);
    await assert.rejects(clock(staff, 'OUT', new Date(t.getTime() + 2 * MIN), { deviceId: 'may-cua-ban-dong-nghiep' }), reasonIs('DEVICE_NOT_REGISTERED'));
    await assert.rejects(clock(staff, 'OUT', new Date(t.getTime() + 2 * MIN), { deviceId: 'ngan' }), reasonIs('DEVICE_REQUIRED'));
    const reset = await request(app).delete(`/api/v1/attendance/devices/${staff._id}`).set('Authorization', auth(boss));
    assert.equal(reset.status, 200);
    assert.ok(await AuditLog.exists({ action: 'ATTENDANCE_DEVICE_RESET', entityId: staff._id }));
    assert.equal((await clock(staff, 'OUT', new Date(t.getTime() + 3 * MIN), { deviceId: 'iphone-moi-cua-mai-02' })).status, 'CLOSED');
    // Nhân viên không tự đổi máy được
    assert.equal((await request(app).delete(`/api/v1/attendance/devices/${staff._id}`).set('Authorization', auth(staff))).status, 403);
  });

  it('chỉ tài khoản "Nhân viên" chấm công: tài khoản quầy → 403; loại "Máy chấm công" không còn', async () => {
    const u = await User.create({ fullName: 'Quầy', email: 'quay@t.vn', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    await assert.rejects(clock(u, 'IN', START), (e) => e.code === 'FORBIDDEN');
    await assert.rejects(User.create({ fullName: 'Máy', email: 'kiosk@t.vn', role: 'STAFF', staffType: 'KIOSK', status: 'ACTIVE' }), /staffType/);
  });

  it('giờ công chỉ trong khung ca (đến sớm / về muộn không tự cộng); ngoài khung ≥ 15 phút → yêu cầu tăng ca + báo chủ quán', async () => {
    await plan(START, END);
    const tIn = new Date(START.getTime() - 40 * MIN); // đến sớm 40 phút
    await kiosk(tIn);
    await clock(staff, 'IN', tIn);
    const tOut = new Date(END.getTime() + 2 * HOUR); // về nhà rồi mới tan ca (giả sử vẫn ở quán) → 2 giờ sau giờ kết thúc
    await kiosk(tOut);
    const a = await clock(staff, 'OUT', tOut);
    assert.equal(a.workedMinutes, 7 * 60 + 15); // 16:00 → 23:15
    assert.equal(a.overtimeMinutes, 40 + 105);
    assert.deepEqual(a.flags, ['OVERTIME_PENDING']);
    const req = await AttendanceRequest.findOne({ type: 'OVERTIME' });
    assert.equal(req.minutes, 145);
    assert.equal(req.status, 'PENDING');
    const n = await Notification.findOne({ userId: boss._id });
    assert.equal(n.title, 'Yêu cầu tăng ca chờ duyệt');
    assert.match(n.message, /Lê Mai xin tính 145 phút tăng ca/);
  });

  it('ngoài khung < 15 phút: không thành tăng ca; làm ngoài lịch: tính hết + cờ OFF_SCHEDULE', async () => {
    assert.deepEqual(payOf({ checkInAt: START, plannedStartAt: START, plannedEndAt: END }, new Date(END.getTime() + 20 * MIN)), { worked: 7 * 60 + 15, extra: 5 });
    const t = new Date(START.getTime() + 5 * MIN);
    await kiosk(t);
    const a = await clock(staff, 'IN', t);
    assert.deepEqual(a.flags, ['OFF_SCHEDULE']);
    const tOut = new Date(t.getTime() + 3 * HOUR);
    await kiosk(tOut);
    const out = await clock(staff, 'OUT', tOut);
    assert.equal(out.workedMinutes, 180);
    assert.equal(await AttendanceRequest.countDocuments(), 0);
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
      await kiosk(START);
      await clock(staff, 'IN', START);
      const tOut = new Date(END.getTime() + HOUR);
      await kiosk(tOut);
      await clock(staff, 'OUT', tOut);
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
      await kiosk(START);
      await clock(staff, 'IN', START);
      await kiosk(new Date(END.getTime() + HOUR));
      await clock(staff, 'OUT', new Date(END.getTime() + HOUR));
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
      await kiosk(START);
      await clock(staff, 'IN', START);
      const res = await request(app).get('/api/v1/attendance/staff').set('Authorization', MGR());
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data.map((u) => [u.fullName, u.isManager, u.device?.label ?? null]), [['Lê Mai', false, 'Thiết bị khác · Trình duyệt'], ['Nguyễn Quân', true, null]]);
      assert.equal((await request(app).get('/api/v1/attendance/staff').set('Authorization', auth(staff))).status, 403);
    });

    it('nhận thông báo đơn mới, duyệt đơn của nhân viên; đơn của chính mình thì không tự duyệt được', async () => {
      await plan(START, END);
      await kiosk(START);
      await clock(staff, 'IN', START);
      await kiosk(new Date(END.getTime() + HOUR));
      await clock(staff, 'OUT', new Date(END.getTime() + HOUR));
      assert.equal((await Notification.findOne({ userId: manager._id })).title, 'Yêu cầu tăng ca chờ duyệt');
      const req = await AttendanceRequest.findOne();
      const ok = await request(app).post(`/api/v1/attendance/requests/${req._id}/approve`).set('Authorization', MGR()).send({});
      assert.equal(ok.status, 200);
      assert.ok(await AuditLog.exists({ action: 'ATTENDANCE_OVERTIME_APPROVE', actorId: manager._id }));

      const own = await AttendanceRequest.create({ userId: manager._id, attendanceId: req.attendanceId, type: 'OVERTIME', minutes: 30 });
      const self = await request(app).post(`/api/v1/attendance/requests/${own._id}/approve`).set('Authorization', MGR()).send({});
      assert.equal(self.status, 403);
      assert.match(self.body.error.message, /chủ quán hoặc quản lý khác/);
    });

    it('hiện mã QR: quản lý được (ghi mạng của máy quản lý), nhân viên thường 403; nhân viên quét cùng mạng → không cờ', async () => {
      const qr = (u, perms) => request(app).get('/api/v1/attendance/qr').set('Authorization', auth(u, perms));
      const res = await qr(manager, ['shift.manage']);
      assert.equal(res.status, 200);
      assert.equal(res.body.data.network, '127.0.0.*');
      assert.equal((await User.findById(manager._id)).kioskNetworks.length, 1);
      assert.equal((await qr(staff)).status, 403);
      await getQr(START, { actor: actor(manager), ip: STORE_IP });
      const a = await clock(staff, 'IN', START);
      assert.deepEqual(a.flags, ['OFF_SCHEDULE']);
    });

    it('quản lý tự quét mã do chính mình hiện (không máy nào khác cùng mạng) → ghi nhận + cờ SELF_QR; có chủ quán cùng mạng → không cờ', async () => {
      const MPHONE = 'iphone-cua-quan-0001';
      await getQr(START, { actor: actor(manager), ip: HOME_IP });
      const a = await clock(manager, 'IN', START, { ip: HOME_IP, deviceId: MPHONE });
      assert.ok(a.flags.includes('SELF_QR'));
      const tOut = new Date(START.getTime() + 2 * HOUR);
      await getQr(tOut, { actor: actor(manager), ip: STORE_IP });
      await kiosk(tOut); // chủ quán cũng đang hiện mã ở quán
      const out = await clock(manager, 'OUT', tOut, { deviceId: MPHONE });
      assert.deepEqual(out.flags, ['OFF_SCHEDULE', 'SELF_QR']); // giữ cờ của lượt vào ca
      const board = await request(app).get('/api/v1/attendance').query({ date: a.workDate }).set('Authorization', auth(boss));
      assert.equal(board.body.data.summary.review, 1);
      // Lần sau quét khi chủ quán cũng hiện mã cùng mạng → không gắn cờ
      const t2 = new Date(START.getTime() + 3 * HOUR);
      await getQr(t2, { actor: actor(manager), ip: STORE_IP });
      await kiosk(t2);
      assert.deepEqual((await clock(manager, 'IN', t2, { deviceId: MPHONE })).flags, ['OFF_SCHEDULE']);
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

    it('đã lưu Wi-Fi: máy hiện mã dùng 4G vẫn chấm được; điện thoại ở nhà → NOT_STORE_NETWORK (FIXED_WIFI), không gắn máy; không gắn SELF_QR', async () => {
      await addWifi(wifi(boss));
      const t = new Date(START.getTime() + 5 * MIN);
      const qr = await kiosk(t, '100.64.9.9'); // quản lý / chủ quán đang dùng 4G
      assert.deepEqual(qr.fixedWifi, ['Wi-Fi quán']);
      await assert.rejects(clock(staff, 'IN', t, { ip: HOME_IP }), (e) => e.details?.[0]?.reason === 'NOT_STORE_NETWORK' && e.details[0].mode === 'FIXED_WIFI');
      assert.equal((await User.findById(staff._id)).attendanceDevice.hash, null);
      // Không cần máy hiện mã cùng mạng, cũng không cần lấy mã trong 5 phút gần nhất
      const a = await clock(staff, 'IN', new Date(t.getTime() + 20 * MIN));
      assert.equal(a.status, 'OPEN');
      assert.ok(!a.flags.includes('SELF_QR'));
    });

    it('tối đa 5 mạng; xoá hết → quay về cách cũ (cùng mạng với máy hiện mã); xoá mã lạ → 404', async () => {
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

      // Cách cũ: chưa có máy hiện mã trên mạng này → chặn; máy quán lấy mã → chấm được
      const t = new Date(START.getTime() + 5 * MIN);
      await assert.rejects(clock(staff, 'IN', t), reasonIs('NOT_STORE_NETWORK'));
      await kiosk(t);
      assert.equal((await clock(staff, 'IN', t)).status, 'OPEN');
    });
  });
});
