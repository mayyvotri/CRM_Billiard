import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { Shift } from '../src/models/Shift.js';
import { Store } from '../src/models/Store.js';
import { User } from '../src/models/User.js';
import { currentQr, getDayBoard, getQr, scan } from '../src/services/attendance.service.js';
import { runWithStore } from '../src/utils/tenant.js';

// Chấm công: /api/v1/attendance
const MIN = 60_000;
const HOUR = 60 * MIN;
let staff;
let other;
let boss;
const auth = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
const get = (url, u, perms) => request(app).get(`/api/v1/attendance${url}`).set('Authorization', auth(u, perms));
// Chống gian lận (22/12/2026): phải cùng mạng với máy hiện mã (máy hiện mã lấy mã trước) + dùng máy đã gắn
const IP = '203.0.113.7';
const dev = (u) => `device-${u._id}`;
const kioskSeen = (by = boss) => request(app).get('/api/v1/attendance/qr').set('Authorization', auth(by));
const post = async (u, body, by = boss) => {
  await kioskSeen(by);
  return request(app).post('/api/v1/attendance/scan').set('Authorization', auth(u)).set('X-Device-Id', dev(u)).send(body);
};
const actor = (u) => ({ id: u._id.toString(), role: u.role });
const at = (iso) => new Date(iso);
// Quét bằng mã đúng tại thời điểm cho trước (gọi thẳng service để điều khiển đồng hồ)
const scanAt = async (u, action, t) => {
  await getQr(t, { actor: actor(boss), ip: IP });
  return scan(actor(u), { token: currentQr(t).token, action }, t, { ip: IP, deviceId: dev(u) });
};
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const plan = (start, end, staffIds, o = {}) =>
  Shift.create({ name: 'Ca tối', shiftDate: new Date(start.getTime() + 7 * HOUR).toISOString().slice(0, 10), startAt: start, plannedStartAt: start, plannedEndAt: end, staffIds, scheduledBy: boss._id, status: 'SCHEDULED', ...o });

describe('Chấm công bằng mã QR', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    staff = await User.create({ fullName: 'Lê Mai', email: 'mai@t.vn', role: 'STAFF', status: 'ACTIVE' });
    other = await User.create({ fullName: 'Võ Phát', email: 'phat@t.vn', role: 'STAFF', status: 'ACTIVE' });
    boss = await User.create({ fullName: 'Boss', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
  });

  it('mã QR: chủ quán + quản lý (shift.manage) xem được; nhân viên thường 403', async () => {
    const res = await get('/qr', boss);
    assert.equal(res.status, 200);
    assert.match(res.body.data.token, /^DHCC\.none\.\d+\./);
    assert.ok(res.body.data.refreshInMs > 0 && res.body.data.refreshInMs <= 30_000);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal((await get('/qr', staff)).status, 403);
    const manager = await User.create({ fullName: 'Quản lý', email: 'ql@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', permissions: ['shift.manage'], status: 'ACTIVE' });
    const m = await get('/qr', manager, ['shift.manage']);
    assert.equal(m.status, 200);
    assert.equal(m.body.data.network, '127.0.0.*');
  });

  it('mã đúng dạng nhưng do máy chủ khác tạo (khác khoá ký) → 400 QR_WRONG_SERVER, báo mở mã trên cùng trang web', async () => {
    const parts = currentQr().token.split('.');
    parts[3] = 'A'.repeat(parts[3].length); // chữ ký của máy chủ khác
    const res = await post(staff, { token: parts.join('.'), action: 'IN' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].reason, 'QR_WRONG_SERVER');
    assert.match(res.body.error.message, /cùng trang web/);
    // Không phải mã chấm công
    const bad = await post(staff, { token: 'https://example.com', action: 'IN' });
    assert.equal(bad.body.error.details[0].reason, 'QR_INVALID');
  });

  it('API: quét vào ca → đang làm; vào lần nữa 409; tan ca → CLOSED; tan ca lần nữa 409', async () => {
    const token = () => currentQr().token;
    const inRes = await post(staff, { token: token(), action: 'IN' });
    assert.equal(inRes.status, 200);
    assert.equal(inRes.body.data.status, 'OPEN');
    assert.equal((await get('/me/today', staff)).body.data.current.id, inRes.body.data.id);
    const again = await post(staff, { token: token(), action: 'IN' });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.details[0].reason, 'ALREADY_CHECKED_IN');
    assert.equal((await post(staff, { token: token(), action: 'OUT' })).body.data.status, 'CLOSED');
    const outAgain = await post(staff, { token: token(), action: 'OUT' });
    assert.equal(outAgain.status, 409);
    assert.equal(outAgain.body.error.details[0].reason, 'NOT_CHECKED_IN');
  });

  it('quét 2 lần cùng lúc → chỉ 1 lượt vào ca', async () => {
    const token = currentQr().token;
    await kioskSeen();
    const res = await Promise.all([1, 2, 3].map(() => post(staff, { token, action: 'IN' })));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 409, 409]);
    assert.equal(await Attendance.countDocuments(), 1);
  });

  it('mã sai / bị sửa / hết hạn / ở tương lai / của quán khác đều bị từ chối', async () => {
    const t = at('2026-12-22T10:00:10.000Z');
    const { token } = currentQr(t);
    const go = async (tk, now = t) => {
      await getQr(now, { actor: actor(boss), ip: IP });
      return scan(actor(staff), { token: tk, action: 'IN' }, now, { ip: IP, deviceId: dev(staff) });
    };
    await assert.rejects(go('VOUCHER-123'), reasonIs('QR_INVALID'));
    // Đúng dạng nhưng sai chữ ký (bị sửa / máy chủ khác tạo)
    await assert.rejects(go(`${token}x`), reasonIs('QR_WRONG_SERVER'));
    const [p, s, w, sig] = token.split('.');
    await assert.rejects(go([p, s, Number(w) + 1, sig].join('.')), reasonIs('QR_WRONG_SERVER'));
    await assert.rejects(go(token, new Date(t.getTime() + 60_000)), reasonIs('QR_EXPIRED'));
    await assert.rejects(go(token, new Date(t.getTime() - 60_000)), reasonIs('QR_EXPIRED'));
    const store = await Store.create({ code: 'CH009', name: 'Quán khác' });
    const foreign = runWithStore(store._id, () => currentQr(t).token);
    await assert.rejects(go(foreign), reasonIs('QR_OTHER_STORE'));
    assert.equal(await Attendance.countDocuments(), 0);
    await go(token, new Date(t.getTime() + 30_000)); // khung liền trước vẫn dùng được
  });

  it('khớp ca đã xếp: tính trễ, về sớm, giờ làm; trong 5 phút không tính trễ', async () => {
    const start = at('2026-12-22T09:00:00.000Z');
    const end = at('2026-12-22T16:00:00.000Z');
    const shift = await plan(start, end, [staff._id, other._id]);
    const a = await scanAt(staff, 'IN', new Date(start.getTime() + 12 * MIN));
    assert.equal(a.shiftId, shift._id.toString());
    assert.equal(a.lateMinutes, 12);
    assert.equal((await scanAt(other, 'IN', new Date(start.getTime() + 5 * MIN))).lateMinutes, 0);
    const out = await scanAt(staff, 'OUT', new Date(end.getTime() - 30 * MIN));
    assert.equal(out.earlyMinutes, 30);
    assert.equal(out.workedMinutes, 7 * 60 - 42);
  });

  it('thu ngân đã mở ca bán hàng (startAt đổi) → trễ vẫn tính theo giờ Boss xếp', async () => {
    const start = at('2026-12-22T09:00:00.000Z');
    const opened = new Date(start.getTime() + 20 * MIN);
    await plan(start, at('2026-12-22T16:00:00.000Z'), [staff._id], { startAt: opened, status: 'OPEN' });
    assert.equal((await scanAt(staff, 'IN', new Date(opened.getTime() + MIN))).lateMinutes, 21);
  });

  it('ra ngoài rồi vào lại cùng ca: không tính trễ lần 2, bỏ về sớm của lượt trước', async () => {
    const start = at('2026-12-22T09:00:00.000Z');
    await plan(start, at('2026-12-22T16:00:00.000Z'), [staff._id]);
    await scanAt(staff, 'IN', start);
    await scanAt(staff, 'OUT', new Date(start.getTime() + 2 * HOUR));
    const back = await scanAt(staff, 'IN', new Date(start.getTime() + 3 * HOUR));
    assert.equal(back.lateMinutes, 0);
    assert.deepEqual((await Attendance.find().lean()).map((x) => x.earlyMinutes), [0, 0]);
  });

  it('ca đêm qua 0h vẫn tính công cho ngày của ca; làm ngoài lịch thì shiftId = null', async () => {
    const start = at('2026-12-22T16:30:00.000Z'); // 23:30 giờ VN ngày 22
    await plan(start, at('2026-12-22T21:00:00.000Z'), [staff._id]);
    const a = await scanAt(staff, 'IN', new Date(start.getTime() + 40 * MIN));
    assert.equal(a.workDate, '2026-12-22');
    const b = await scanAt(other, 'IN', new Date(start.getTime() + 40 * MIN));
    assert.equal(b.workDate, '2026-12-23');
    assert.equal(b.shiftId, null);
  });

  it('quên tan ca quá 16 giờ: tan ca bị từ chối, hôm sau vẫn vào ca được, lượt cũ thành MISSING_OUT', async () => {
    const t = at('2026-12-21T02:00:00.000Z');
    await scanAt(staff, 'IN', t);
    await assert.rejects(scanAt(staff, 'OUT', new Date(t.getTime() + 17 * HOUR)), reasonIs('MISSING_OUT'));
    await scanAt(other, 'IN', t);
    await scanAt(other, 'IN', new Date(t.getTime() + 24 * HOUR));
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
    await scanAt(staff, 'IN', new Date(now - 3 * HOUR));
    const b = await getDayBoard({ date: '2026-12-22' }, now);
    assert.deepEqual(b.rows.map((r) => [r.staff.fullName, r.shiftName, r.status]).sort(), [
      ['Lê Mai', 'Ca tối', 'WORKING'],
      ['Võ Phát', 'Ca khuya', 'UPCOMING'],
      ['Võ Phát', 'Ca sáng', 'ABSENT'],
      ['Võ Phát', 'Ca tối', 'NOT_IN'],
    ]);
    assert.deepEqual(b.summary, { working: 1, closed: 0, late: 0, notIn: 2, missingOut: 0, review: 0 });
  });

  it('phân quyền: chưa đăng nhập 401; Boss không chấm công; Staff không xem bảng công; khách 403', async () => {
    assert.equal((await request(app).get('/api/v1/attendance/me')).status, 401);
    assert.equal((await post(boss, { token: currentQr().token, action: 'IN' })).status, 403);
    assert.equal((await get('/', staff)).status, 403);
    assert.equal((await get('/', boss)).status, 200);
    assert.equal((await get('/me/today', { role: 'CUSTOMER', _id: staff._id })).status, 403);
    assert.equal((await post(staff, { token: currentQr().token, action: 'X' })).status, 400);
  });

  it('nhiều quán: bảng công chỉ thấy nhân viên quán mình', async () => {
    const [s1, s2] = await Store.create([{ code: 'CH001', name: 'A' }, { code: 'CH002', name: 'B' }]);
    await User.updateMany({ _id: { $in: [staff._id, boss._id] } }, { storeId: s1._id });
    await User.updateOne({ _id: other._id }, { storeId: s2._id });
    const boss2 = await User.create({ fullName: 'Boss B', email: 'boss2@t.vn', role: 'BOSS', status: 'ACTIVE', storeId: s2._id });
    const scanIn = async (u, s) => post(u, { token: runWithStore(s._id, () => currentQr().token), action: 'IN' }, s === s1 ? boss : boss2);
    assert.equal((await scanIn(staff, s1)).status, 200);
    assert.equal((await scanIn(other, s1)).body.error.details[0].reason, 'QR_OTHER_STORE');
    assert.equal((await scanIn(other, s2)).status, 200);
    assert.deepEqual((await get('/', boss)).body.data.rows.map((r) => r.staff.fullName), ['Lê Mai']);
  });
});
