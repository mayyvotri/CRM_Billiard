import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { AttendanceRequest } from '../src/models/AttendanceRequest.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { LateRequest } from '../src/models/LateRequest.js';
import { Notification } from '../src/models/Notification.js';
import { Setting } from '../src/models/Setting.js';
import { Shift } from '../src/models/Shift.js';
import { User } from '../src/models/User.js';
import { approveRequest, clock, createCorrection, getDayBoard } from '../src/services/attendance.service.js';
import { approveLate, assignCover, cancelLate, createLate, escalateLate, getMyLate, listLateReviews, refreshLate, rejectLate, settleLate } from '../src/services/lateRequest.service.js';
import { storeSettingKey } from '../src/utils/tenant.js';

// Xin đến trễ: ≤ 2 tiếng có phép ngay, hơn thì chờ duyệt; người ca trước ở lại chỉ nhận thông báo, giờ công tự kéo dài.
const at = (t, day = '2026-12-30') => new Date(`${day}T${t}:00+07:00`);
const NOW = at('08:30');
const IP = '203.0.113.7';
const actor = (u) => ({ id: String(u._id), role: u.role, staffType: u.staffType ?? undefined });
const ctx = (u) => ({ actor: actor(u), requestId: 'r1' });
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const POS = { quay: '6740f1c2a9b3e5d4c2a1aa01', khu: '6740f1c2a9b3e5d4c2a1aa02' };
let an, binh, chi, dung, qSang, qToi, boss, sang, toi;

const roster = (name, start, end, list) =>
  Shift.create({
    name, shiftDate: '2026-12-30', startAt: start, plannedStartAt: start, plannedEndAt: end, scheduledBy: boss._id, status: 'SCHEDULED',
    slots: [{ positionId: POS.quay, positionName: 'Quầy', count: 2 }, { positionId: POS.khu, positionName: 'Chạy khu', count: 3 }],
    assignments: list.map(([u, p]) => ({ userId: u._id, positionId: p })), staffIds: list.map(([u]) => u._id),
  });
const ask = (time = '17:00', now = NOW, u = an) => createLate(actor(u), { shiftId: String(toi._id), arriveAt: at(time).toISOString(), reason: 'Bận việc nhà' }, now);
const clockAt = (u, action, t) => clock(actor(u), { action }, t, { ip: IP, deviceId: `device-${u._id}` });
const titles = async (u) => (await Notification.find({ userId: u._id }).sort({ createdAt: 1 }).lean()).map((n) => n.title);
const cover = (id, u = binh, by = qSang, now = NOW) => assignCover(id, { userId: String(u._id), shiftId: String(sang._id) }, ctx(by), now);

describe('Xin đến trễ', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    const mk = (fullName, o = {}) => User.create({ fullName, email: `${Math.random().toString(36).slice(2)}@t.vn`, role: 'STAFF', status: 'ACTIVE', ...o });
    [an, binh, chi, dung] = [await mk('An'), await mk('Bình'), await mk('Chi'), await mk('Dung')];
    qSang = await mk('Quản Sáng', { staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
    qToi = await mk('Quản Tối', { staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
    boss = await mk('Chủ quán', { role: 'BOSS' });
    sang = await roster('Ca sáng', at('08:00'), at('16:00'), [[chi, POS.khu], [binh, POS.quay], [qSang, POS.khu]]);
    toi = await roster('Ca tối', at('16:00'), at('23:00'), [[an, POS.quay], [dung, POS.khu], [qToi, POS.khu]]);
    await Setting.create({ _id: storeSettingKey('attendanceWifi'), value: [{ net: `v4:${IP}`, label: 'Wi-Fi quán', addedAt: new Date() }] });
  });

  it('trễ tối đa 2 tiếng → có phép ngay, chỉ báo quản lý ca sáng; ca đó hết trong danh sách, gửi lại 409', async () => {
    assert.deepEqual((await getMyLate(actor(an), NOW)).shifts.map((s) => [s.name, s.positionName]), [['Ca tối', 'Quầy']]);
    const { items, shifts } = await ask('18:00');
    assert.deepEqual([items[0].status, items[0].lateMinutes, items[0].urgent, items[0].mine], ['APPROVED', 120, false, true]);
    assert.equal(shifts.length, 0);
    assert.deepEqual(await titles(qSang), ['Có người xin đến trễ']);
    assert.deepEqual([await titles(qToi), await titles(boss)], [[], []]);
    await assert.rejects(ask(), reasonIs('LATE_EXISTS'));
  });

  it('gửi khi còn đúng 6 tiếng: bình thường; dưới 6 tiếng: "Báo gấp" nhưng vẫn có phép', async () => {
    assert.equal((await ask('17:00', at('10:00'))).items[0].urgent, false);
    await cancelLate((await getMyLate(actor(an), at('10:00'))).items[0].id, actor(an), at('10:00'));
    const r = (await ask('17:00', at('10:01'))).items[0];
    assert.deepEqual([r.urgent, r.status], [true, 'APPROVED']);
    assert.ok((await titles(qSang)).includes('Báo gấp: Có người xin đến trễ'));
  });

  it('hơn 2 tiếng → chờ duyệt; duyệt mới xếp người được; từ chối → tính trễ như thường', async () => {
    const r = (await ask('18:01')).items[0];
    assert.equal(r.status, 'PENDING');
    assert.deepEqual(await titles(qSang), ['Xin đến trễ chờ duyệt']);
    await assert.rejects(cover(r.id), reasonIs('ALREADY_REVIEWED'));
    const [ok] = await approveLate(r.id, {}, ctx(qSang), NOW);
    assert.equal(ok.status, 'APPROVED');
    assert.ok(ok.candidates.length);
    assert.ok((await titles(an)).includes('Đơn xin đến trễ đã được duyệt'));
    await cancelLate(r.id, actor(an), NOW);
    const r2 = (await ask('19:00')).items.find((x) => x.status === 'PENDING');
    assert.deepEqual(await rejectLate(r2.id, { note: 'Tối đông khách' }, ctx(boss), NOW), []);
    const a = await clockAt(an, 'IN', at('18:30'));
    assert.deepEqual([a.lateMinutes, a.excusedLateMinutes], [150, 0]);
  });

  it('chưa duyệt mà đã vào ca / tới giờ xin → đơn hết hiệu lực, tính trễ không phép', async () => {
    await ask('19:00');
    const a = await clockAt(an, 'IN', at('17:00'));
    assert.deepEqual([a.lateMinutes, a.excusedLateMinutes], [60, 0]);
    assert.equal((await LateRequest.findOne()).status, 'EXPIRED');
    await LateRequest.updateOne({}, { $set: { status: 'PENDING', open: true } });
    await refreshLate(at('19:00'));
    assert.equal((await LateRequest.findOne()).status, 'EXPIRED');
  });

  it('không nhận: sau giờ vào ca, giờ đến sai, không có ca, tài khoản quầy', async () => {
    await assert.rejects(ask('17:00', at('16:00')), reasonIs('SHIFT_STARTED'));
    for (const t of ['15:00', '16:05', '23:00']) await assert.rejects(ask(t), reasonIs('BAD_ARRIVE_TIME'));
    await assert.rejects(ask('17:00', NOW, binh), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(getMyLate({ ...actor(an), staffType: 'COUNTER' }, NOW), (e) => e.code === 'FORBIDDEN');
  });

  it('chọn người ở lại: cùng vị trí lên đầu, không có mình / người vướng ca; người đó chỉ nhận thông báo; đổi người báo người cũ', async () => {
    const r = (await ask()).items[0];
    let [v] = await listLateReviews(actor(qSang), NOW);
    assert.deepEqual(v.candidates.map((c) => [c.user.fullName, c.samePosition]), [['Bình', true], ['Chi', false]]);
    await assert.rejects(cover(r.id, dung), reasonIs('COVER_NOT_AVAILABLE'));
    [v] = await cover(r.id);
    assert.equal(v.cover.fullName, 'Bình');
    assert.deepEqual(await titles(binh), ['Ở lại hỗ trợ tới 17:00']);
    assert.ok((await titles(an)).includes('Đã có người hỗ trợ'));
    assert.ok((await titles(qToi)).includes('Đã xếp người ở lại hỗ trợ'));
    assert.equal((await getMyLate(actor(binh), NOW)).support[0].user.fullName, 'An');
    await cover(r.id, chi);
    assert.ok((await titles(binh)).includes('Không cần ở lại hỗ trợ nữa'));
    assert.equal((await getMyLate(actor(binh), NOW)).support.length, 0);
    assert.equal(await AuditLog.countDocuments({ action: 'LATE_COVER_ASSIGN' }), 2);
    await Shift.updateOne({ _id: toi._id }, { $push: { staffIds: binh._id } }); // Bình cũng làm ca tối
    [v] = await listLateReviews(actor(qSang), NOW);
    assert.deepEqual(v.candidates.map((c) => c.user.fullName), ['Chi']);
  });

  it('người đã tan ca / không đi làm ca sáng không còn trong danh sách', async () => {
    await clockAt(binh, 'IN', at('08:00'));
    await clockAt(binh, 'OUT', at('15:58'));
    await ask('17:00', at('15:59'));
    assert.deepEqual((await listLateReviews(actor(boss), at('15:59')))[0].candidates.map((c) => c.user.fullName).sort(), ['Chi', 'Quản Sáng']);
    assert.equal((await listLateReviews(actor(boss), at('16:01')))[0].candidates.length, 0); // Chi, Quản Sáng chưa hề vào ca
  });

  it('ca sáng không có ai → chuyển quản lý tối + chủ quán; quản lý tối tự sắp xếp', async () => {
    const r = (await ask()).items[0];
    const [v] = await escalateLate(r.id, { note: 'Sáng chỉ có 3 người' }, ctx(qSang), NOW);
    assert.deepEqual([v.escalated, v.escalateNote], [true, 'Sáng chỉ có 3 người']);
    for (const u of [qToi, boss]) assert.deepEqual(await titles(u), ['Cần bạn sắp xếp người thay']);
    await assert.rejects(escalateLate(r.id, {}, ctx(qSang), NOW), reasonIs('ALREADY_ESCALATED'));
    const [s] = await settleLate(r.id, { note: 'Dung đứng quầy tạm' }, ctx(qToi), NOW);
    assert.deepEqual([s.settled, s.settleNote], [true, 'Dung đứng quầy tạm']);
  });

  it('không có quản lý ca sáng → báo thẳng quản lý tối + chủ quán; quản lý xin trễ không tự xử lý đơn mình', async () => {
    await Shift.updateOne({ _id: sang._id }, { $pull: { staffIds: qSang._id } });
    await ask();
    assert.deepEqual([(await titles(qSang)).length, (await titles(qToi)).length, (await titles(boss)).length], [0, 1, 1]);
    const mine = (await ask('19:00', NOW, qToi)).items[0];
    assert.equal((await titles(qToi)).length, 1);
    await assert.rejects(approveLate(mine.id, {}, ctx(qToi), NOW), (e) => e.code === 'FORBIDDEN');
  });

  it('An đến đúng giờ xin: có phép; Bình được báo, tan ca 17:10 tính đủ công, không cần duyệt tăng ca', async () => {
    const r = (await ask()).items[0];
    await cover(r.id);
    await clockAt(binh, 'IN', at('08:00'));
    const a = await clockAt(an, 'IN', at('17:00'));
    assert.deepEqual([a.lateMinutes, a.excusedLateMinutes], [0, 60]);
    const n = await Notification.findOne({ userId: binh._id, title: 'An đã đến' });
    assert.match(n.message, /giờ công tính tới 17:15/);
    const b = await clockAt(binh, 'OUT', at('17:10'));
    assert.deepEqual([b.workedMinutes, b.overtimeMinutes, b.flags], [550, 0, ['COVER']]);
    assert.equal(await AttendanceRequest.countDocuments(), 0);
    assert.equal((await listLateReviews(actor(boss), at('17:10'))).length, 0);
  });

  it('An đến sớm 16:40 → Bình tính tới 16:55, phần ở lại thêm phải xin tăng ca', async () => {
    await cover((await ask()).items[0].id);
    await clockAt(binh, 'IN', at('08:00'));
    assert.equal((await clockAt(an, 'IN', at('16:40'))).excusedLateMinutes, 40);
    const b = await clockAt(binh, 'OUT', at('17:15'));
    assert.deepEqual([b.workedMinutes, b.overtimeMinutes, b.flags], [535, 20, ['COVER', 'OVERTIME_PENDING']]);
  });

  it('An đến 17:20 (trễ hơn giờ xin) → 20 phút không phép; Bình tính tới 17:35', async () => {
    await cover((await ask()).items[0].id);
    await clockAt(binh, 'IN', at('08:00'));
    const a = await clockAt(an, 'IN', at('17:20'));
    assert.deepEqual([a.lateMinutes, a.excusedLateMinutes], [20, 60]);
    assert.equal((await clockAt(binh, 'OUT', at('17:35'))).workedMinutes, 575);
  });

  it('An không đến → báo quản lý đúng 1 lần, bảng công hết giờ xin mới ghi "Chưa vào ca"; Bình tính tới 17:15', async () => {
    await cover((await ask()).items[0].id);
    await clockAt(binh, 'IN', at('08:00'));
    const status = async (t) => (await getDayBoard({ date: '2026-12-30' }, t)).rows.find((x) => x.staff.fullName === 'An').status;
    assert.deepEqual([await status(at('16:30')), await status(at('17:01')), await status(at('23:01'))], ['UPCOMING', 'NOT_IN', 'ABSENT']);
    await refreshLate(at('17:04'));
    assert.ok(!(await titles(qToi)).includes('Quá giờ xin trễ mà chưa đến'));
    await refreshLate(at('17:05'));
    await refreshLate(at('17:30'));
    assert.equal((await titles(qToi)).filter((t) => t === 'Quá giờ xin trễ mà chưa đến').length, 1);
    const b = await clockAt(binh, 'OUT', at('17:45'));
    assert.deepEqual([b.workedMinutes, b.overtimeMinutes], [555, 30]);
  });

  it('Bình quên tan ca → sửa công vẫn tính giờ ở lại hỗ trợ', async () => {
    await cover((await ask()).items[0].id);
    await clockAt(binh, 'IN', at('08:00'));
    await clockAt(an, 'IN', at('17:00'));
    const att = await Attendance.findOne({ userId: binh._id });
    const req = await createCorrection(actor(binh), { attendanceId: String(att._id), checkOutAt: at('17:12').toISOString(), reason: 'Quên bấm' }, at('09:00', '2026-12-31'));
    await approveRequest(req.id, {}, ctx(boss));
    const fixed = await Attendance.findById(att._id);
    assert.deepEqual([fixed.workedMinutes, [...fixed.flags].sort()], [552, ['CORRECTED', 'COVER']]);
  });

  it('rút đơn → báo người ở lại; đổi lịch: An hết ca đó → đơn huỷ, Bình hết ca sáng → báo xếp lại', async () => {
    const r = (await ask()).items[0];
    await cover(r.id);
    await Shift.updateOne({ _id: sang._id }, { $pull: { staffIds: binh._id } });
    assert.equal((await listLateReviews(actor(boss), NOW))[0].cover, null);
    assert.ok((await titles(qSang)).includes('Cần xếp lại người ở lại hỗ trợ'));
    await cover(r.id, chi);
    await cancelLate(r.id, actor(an), NOW);
    assert.ok((await titles(chi)).includes('Không cần ở lại hỗ trợ nữa'));
    await assert.rejects(cancelLate(r.id, actor(an), NOW), reasonIs('LATE_CLOSED'));
    await ask();
    await Shift.updateOne({ _id: toi._id }, { $pull: { staffIds: an._id } });
    assert.equal((await listLateReviews(actor(boss), NOW)).length, 0);
    assert.equal(await LateRequest.countDocuments({ status: 'CANCELLED' }), 2);
  });

  it('API: gửi → xem → chọn người; nhân viên thường không vào được phần duyệt; kiểm tra dữ liệu gửi lên', async () => {
    const auth = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
    const start = new Date(Date.now() + 30 * 3600_000);
    const s = await Shift.create({ name: 'Ca tối', shiftDate: '2030-01-01', startAt: start, plannedStartAt: start, plannedEndAt: new Date(start.getTime() + 7 * 3600_000), staffIds: [an._id], scheduledBy: boss._id, status: 'SCHEDULED' });
    const call = (m, url, u, perms) => request(app)[m](`/api/v1/roster/late${url}`).set('Authorization', auth(u, perms));
    assert.equal((await call('post', '', an).send({ shiftId: String(s._id), arriveAt: 'x', reason: '' })).status, 400);
    const res = await call('post', '', an).send({ shiftId: String(s._id), arriveAt: new Date(start.getTime() + 3600_000).toISOString(), reason: 'Kẹt xe' });
    assert.equal(res.status, 201);
    const id = res.body.data.items[0].id;
    assert.equal((await call('get', '', an)).body.data.items.length, 1);
    assert.equal((await call('get', '/review', an)).status, 403);
    assert.equal((await call('get', '/review', boss)).body.data.length, 1);
    assert.equal((await call('post', `/${id}/settle`, boss).send({})).status, 200);
    assert.equal((await call('post', `/${id}/cancel`, an)).status, 200);
  });
});
