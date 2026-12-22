import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { ShiftTemplate } from '../src/models/ShiftTemplate.js';
import { Store } from '../src/models/Store.js';
import { User } from '../src/models/User.js';
import { WorkPosition } from '../src/models/WorkPosition.js';

// Lịch tuần – Đợt 2 (23/12/2026): ca mẫu (mặc định Sáng 08–16, Tối 16–23, Khuya 22–hết khách), vị trí, định biên theo thứ.
// Chủ quán + quản lý (shift.manage); nhân viên thường → 403.
const URL = '/api/v1/roster';
let boss;
let manager;
let staff;
let BOSS;
let MGR;

const as = (token) => ({
  get: (path) => request(app).get(`${URL}${path}`).set('Authorization', token),
  post: (path, body = {}) => request(app).post(`${URL}${path}`).set('Authorization', token).send(body),
  patch: (path, body = {}) => request(app).patch(`${URL}${path}`).set('Authorization', token).send(body),
  put: (path, body = {}) => request(app).put(`${URL}${path}`).set('Authorization', token).send(body),
  del: (path) => request(app).delete(`${URL}${path}`).set('Authorization', token),
});
const tok = (u, permissions) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
const byName = (list, name) => list.find((x) => x.name === name);

describe('Lịch tuần: thiết lập ca mẫu, vị trí, định biên', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
    manager = await User.create({ fullName: 'Quản lý', email: 'ql@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE', permissions: ['shift.manage'] });
    staff = await User.create({ fullName: 'Nhân viên', email: 'nv@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE' });
    BOSS = as(tok(boss, ['shift.manage']));
    MGR = as(tok(manager, ['shift.manage']));
  });

  it('mở lần đầu: tự tạo 3 ca mặc định (Khuya = tới hết khách); mở lại / 2 người mở cùng lúc không tạo trùng', async () => {
    const [a, b] = await Promise.all([BOSS.get('/setup'), MGR.get('/setup')]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(await ShiftTemplate.countDocuments(), 3);
    const t = (await BOSS.get('/setup')).body.data.templates;
    assert.deepEqual(t.map((x) => [x.name, x.startTime, x.endTime, x.untilClose]), [
      ['Ca sáng', '08:00', '16:00', false],
      ['Ca tối', '16:00', '23:00', false],
      ['Ca khuya', '22:00', null, true],
    ]);
    assert.equal(byName(t, 'Ca sáng').durationMinutes, 480);
    assert.equal(byName(t, 'Ca khuya').durationMinutes, null);
    assert.deepEqual((await BOSS.get('/setup')).body.data.positions, []);
    assert.deepEqual((await BOSS.get('/setup')).body.data.limits, { positions: 20, templates: 10 });
  });

  it('nhân viên thường → 403; chưa đăng nhập → 401', async () => {
    assert.equal((await as(tok(staff, [])).get('/setup')).status, 403);
    assert.equal((await as(tok(staff, [])).post('/positions', { name: 'Quầy' })).status, 403);
    assert.equal((await request(app).get(`${URL}/setup`)).status, 401);
  });

  it('vị trí: tạo (có audit), trùng tên không phân biệt hoa thường → 409, đổi tên, thiếu tên → 400', async () => {
    const res = await MGR.post('/positions', { name: 'Quầy' });
    assert.equal(res.status, 201);
    await MGR.post('/positions', { name: 'Chạy khu' });
    const list = (await MGR.get('/setup')).body.data.positions;
    assert.deepEqual(list.map((p) => p.name), ['Quầy', 'Chạy khu']);
    assert.ok(await AuditLog.exists({ action: 'ROSTER_POSITION_CREATE', actorId: manager._id }));

    const dup = await MGR.post('/positions', { name: '  quầy ' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.details[0].reason, 'POSITION_EXISTS');
    assert.equal((await MGR.post('/positions', { name: '  ' })).status, 400);

    const quay = byName(list, 'Quầy');
    const ren = await MGR.patch(`/positions/${quay.id}`, { name: 'Thu ngân' });
    assert.equal(ren.status, 200);
    assert.ok(byName(ren.body.data.positions, 'Thu ngân'));
    assert.equal((await MGR.patch(`/positions/${quay.id}`, { name: 'Chạy khu' })).status, 409);
    assert.equal((await MGR.patch('/positions/6740f1c2a9b3e5d4c2a10001', { name: 'X' })).status, 404);
  });

  it('ca mẫu: thêm ca qua đêm, đổi giờ thành tới hết khách, giờ sai / bắt đầu = kết thúc → 400, trùng tên → 409, xoá (lưu trữ)', async () => {
    await BOSS.get('/setup');
    const add = await BOSS.post('/templates', { name: 'Ca đêm', startTime: '20:00', endTime: '02:00' });
    assert.equal(add.status, 201);
    const dem = byName(add.body.data.templates, 'Ca đêm');
    assert.equal(dem.overnight, true);
    assert.equal(dem.durationMinutes, 360);

    assert.equal((await BOSS.post('/templates', { name: 'Ca lạ', startTime: '25:00', endTime: '02:00' })).status, 400);
    assert.equal((await BOSS.post('/templates', { name: 'Ca lạ', startTime: '10:00', endTime: '10:00' })).status, 400);
    assert.equal((await BOSS.post('/templates', { name: 'ca đêm', startTime: '10:00', endTime: '12:00' })).status, 409);

    const upd = await BOSS.patch(`/templates/${dem.id}`, { endTime: null, startTime: '21:00' });
    assert.equal(upd.status, 200);
    assert.deepEqual(
      (({ startTime, endTime, untilClose }) => ({ startTime, endTime, untilClose }))(byName(upd.body.data.templates, 'Ca đêm')),
      { startTime: '21:00', endTime: null, untilClose: true },
    );
    // Đổi giờ bắt đầu trùng giờ kết thúc
    const sang = byName(upd.body.data.templates, 'Ca sáng');
    const same = await BOSS.patch(`/templates/${sang.id}`, { startTime: '16:00' });
    assert.equal(same.status, 400);
    assert.equal(same.body.error.details[0].reason, 'SAME_TIME');

    const del = await BOSS.del(`/templates/${dem.id}`);
    assert.equal(del.status, 200);
    assert.equal(byName(del.body.data.templates, 'Ca đêm'), undefined);
    assert.ok(await ShiftTemplate.exists({ name: 'Ca đêm', archivedAt: { $ne: null } }), 'lưu trữ, không xoá hẳn');
    assert.ok(await AuditLog.exists({ action: 'ROSTER_TEMPLATE_ARCHIVE' }));
    // Xoá hết ca mẫu cũng không tự tạo lại ca mặc định
    for (const t of del.body.data.templates) await BOSS.del(`/templates/${t.id}`);
    assert.deepEqual((await BOSS.get('/setup')).body.data.templates, []);
  });

  it('định biên: thứ 2 ca tối 1 Quầy + 3 Chạy khu; dòng 0 người bị bỏ; trùng dòng / vị trí lạ → 400; xoá vị trí → bỏ khỏi định biên', async () => {
    const setup = (await BOSS.get('/setup')).body.data;
    const toi = byName(setup.templates, 'Ca tối');
    await BOSS.post('/positions', { name: 'Quầy' });
    const pos = (await BOSS.post('/positions', { name: 'Chạy khu' })).body.data.positions;
    const quay = byName(pos, 'Quầy').id;
    const khu = byName(pos, 'Chạy khu').id;

    const res = await BOSS.put(`/templates/${toi.id}/staffing`, {
      staffing: [
        { weekday: 1, positionId: quay, count: 1 },
        { weekday: 1, positionId: khu, count: 3 },
        { weekday: 7, positionId: khu, count: 5 },
        { weekday: 2, positionId: khu, count: 0 },
      ],
    });
    assert.equal(res.status, 200);
    assert.deepEqual(byName(res.body.data.templates, 'Ca tối').staffing, [
      { weekday: 1, positionId: quay, count: 1 },
      { weekday: 1, positionId: khu, count: 3 },
      { weekday: 7, positionId: khu, count: 5 },
    ]);
    const log = await AuditLog.findOne({ action: 'ROSTER_STAFFING_UPDATE' }).lean();
    assert.equal(log.after.staffing.length, 3);

    const dup = await BOSS.put(`/templates/${toi.id}/staffing`, { staffing: [{ weekday: 1, positionId: quay, count: 1 }, { weekday: 1, positionId: quay, count: 2 }] });
    assert.equal(dup.body.error.details[0].reason, 'DUPLICATE_ROW');
    const ghost = await BOSS.put(`/templates/${toi.id}/staffing`, { staffing: [{ weekday: 1, positionId: '6740f1c2a9b3e5d4c2a10001', count: 1 }] });
    assert.equal(ghost.status, 400);
    assert.equal(ghost.body.error.details[0].reason, 'POSITION_NOT_FOUND');
    assert.equal((await BOSS.put(`/templates/${toi.id}/staffing`, { staffing: [{ weekday: 8, positionId: quay, count: 1 }] })).status, 400);
    assert.equal((await BOSS.put(`/templates/${toi.id}/staffing`, { staffing: [{ weekday: 1, positionId: quay, count: 21 }] })).status, 400);

    const after = (await BOSS.del(`/positions/${quay}`)).body.data;
    assert.deepEqual(after.positions.map((p) => p.name), ['Chạy khu']);
    assert.deepEqual(byName(after.templates, 'Ca tối').staffing.map((s) => s.positionId), [khu, khu]);
    assert.ok(await WorkPosition.exists({ _id: quay, archivedAt: { $ne: null } }));
  });

  it('mỗi quán thiết lập riêng: quán B không thấy vị trí / ca mẫu của quán A', async () => {
    const [a, b] = await Store.create([{ code: 'CH001', name: 'Quán A' }, { code: 'CH002', name: 'Quán B' }]);
    await User.updateOne({ _id: boss._id }, { storeId: a._id });
    const bossB = await User.create({ fullName: 'Chủ quán B', email: 'bossb@t.vn', role: 'BOSS', status: 'ACTIVE', storeId: b._id });
    const B = as(tok(bossB, ['shift.manage']));
    await BOSS.post('/positions', { name: 'Quầy' });
    await BOSS.post('/templates', { name: 'Ca đêm', startTime: '20:00', endTime: '02:00' });
    const setupB = (await B.get('/setup')).body.data;
    assert.deepEqual(setupB.positions, []);
    assert.deepEqual(setupB.templates.map((t) => t.name), ['Ca sáng', 'Ca tối', 'Ca khuya']);
    assert.equal(await ShiftTemplate.countDocuments({ storeId: b._id }), 3);
    assert.equal(await ShiftTemplate.countDocuments({ storeId: a._id }), 4);
  });
});
