import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { toAuthUserDTO } from '../src/services/auth.service.js';

// Quản lý quản lý tài khoản nhân viên (23/12/2026): quyền staff.manage (mẫu Quản lý sảnh), phạm vi hẹp:
// chỉ nhân viên thường (không chủ quán, không quản lý khác, không chính mình), không tạo quản lý, không sửa ma trận quyền.
const URL = '/api/v1/users';
const MGR_PERMS = ['shift.manage', 'staff.manage'];
let boss;
let manager;
let other;
let plain;
let counter;
let MGR;
let seq = 0;

const as = (token) => ({
  get: (path, query = {}) => request(app).get(`${URL}${path}`).query(query).set('Authorization', token),
  post: (path, body = {}) => request(app).post(`${URL}${path}`).set('Authorization', token).send(body),
  patch: (path, body = {}) => request(app).patch(`${URL}${path}`).set('Authorization', token).send(body),
});
const newStaff = (over = {}) => {
  seq += 1;
  return {
    fullName: `Nhân viên ${seq}`,
    phone: `0914${String(100000 + seq).slice(-6)}`,
    email: `moi${seq}@diemhen.vn`,
    template: 'STAFF',
    tempPassword: 'Tam@12345',
    requirePasswordChange: false,
    sendCredentials: false,
    ...over,
  };
};

describe('Quản lý (staff.manage) quản lý tài khoản nhân viên', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
    manager = await User.create({ fullName: 'Quản lý A', email: 'qla@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', permissions: MGR_PERMS, status: 'ACTIVE' });
    other = await User.create({ fullName: 'Quản lý B', email: 'qlb@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', permissions: ['shift.manage'], status: 'ACTIVE' });
    plain = await User.create({ fullName: 'Nhân viên thường', email: 'nv@t.vn', role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE' });
    counter = await User.create({ fullName: 'Thu ngân', email: 'tn@t.vn', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    MGR = `Bearer ${signToken({ role: 'STAFF', userId: manager._id, permissions: MGR_PERMS })}`;
  });

  it('đăng nhập trả canManageStaff (quản lý true, nhân viên thường false)', () => {
    assert.equal(toAuthUserDTO(manager).canManageStaff, true);
    assert.equal(toAuthUserDTO(plain).canManageStaff, false);
    assert.equal(toAuthUserDTO(counter).canManageStaff, false);
  });

  it('danh sách chỉ gồm nhân viên thường (cả tài khoản quầy); không có chủ quán, quản lý khác, chính mình', async () => {
    const res = await as(MGR).get('', { limit: 50 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((u) => u.fullName).sort(), ['Nhân viên thường', 'Thu ngân']);
    assert.equal(res.body.meta.summary.total, 2);
    // Nhân viên không có quyền → 403
    const NV = `Bearer ${signToken({ role: 'STAFF', userId: plain._id })}`;
    assert.equal((await as(NV).get('')).status, 403);
  });

  it('tạo tài khoản nhân viên thường (Nhân viên / Quầy) được; tạo quản lý / cấp thêm quyền / chủ quán thì không', async () => {
    const created = await as(MGR).post('', newStaff());
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.user.staffType, 'EMPLOYEE');
    assert.ok(await AuditLog.exists({ action: 'USER_CREATE', actorId: manager._id }));
    assert.equal((await as(MGR).post('', newStaff({ staffType: 'COUNTER' }))).status, 201);
    const mgr = await as(MGR).post('', newStaff({ template: 'MANAGER' }));
    assert.equal(mgr.status, 403);
    assert.match(mgr.body.error.message, /nhờ chủ quán/);
    const extra = await as(MGR).post('', newStaff({ permissions: ['customer.read', 'point.view'] }));
    assert.equal(extra.status, 403);
    assert.equal((await as(MGR).post('', newStaff({ template: 'BOSS' }))).status, 400);
  });

  it('sửa hồ sơ / đổi loại / khoá / cấp mật khẩu tạm cho nhân viên thường được', async () => {
    const upd = await as(MGR).patch(`/${plain._id}`, { position: 'Phục vụ', staffType: 'COUNTER' });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.data.staffType, 'COUNTER');
    const lock = await as(MGR).patch(`/${counter._id}/status`, { status: 'LOCKED', reason: 'Nghỉ việc' });
    assert.equal(lock.status, 200);
    // Chưa có SĐT thì không đăng nhập bằng mã OTP được → phải bổ sung trước
    const noPhone = await as(MGR).post(`/${plain._id}/reset-password`, {});
    assert.equal(noPhone.status, 409);
    assert.equal(noPhone.body.error.details[0].reason, 'NO_PHONE');
    assert.equal((await as(MGR).patch(`/${plain._id}`, { phone: '0912000333' })).status, 200);
    const reset = await as(MGR).post(`/${plain._id}/reset-password`, {});
    assert.equal(reset.status, 200);
    assert.match(reset.body.data.tempPassword, /^\d{6}$/);
    assert.equal((await as(MGR).get(`/${plain._id}/sessions`)).status, 200);
  });

  it('chủ quán, quản lý khác, chính mình → 404 (ngoài phạm vi); ma trận quyền → 403', async () => {
    for (const u of [boss, other, manager]) {
      assert.equal((await as(MGR).get(`/${u._id}`)).status, 404, u.fullName);
      assert.equal((await as(MGR).patch(`/${u._id}`, { position: 'X' })).status, 404, u.fullName);
      // Chính mình: luật cũ "tự đổi mật khẩu ở trang của tôi" (409) chặn trước
      assert.equal((await as(MGR).post(`/${u._id}/reset-password`, { sendCredentials: false })).status, u === manager ? 409 : 404, u.fullName);
    }
    assert.equal((await as(MGR).patch(`/${other._id}/status`, { status: 'LOCKED', reason: 'Thử khoá' })).status, 404);
    assert.equal((await User.findById(other._id)).status, 'ACTIVE');
    const perms = await as(MGR).patch(`/${plain._id}/permissions`, { permissions: ['customer.read', 'point.view'] });
    assert.equal(perms.status, 403);
  });

  it('chủ quán vẫn thấy và quản lý mọi tài khoản (kể cả quản lý)', async () => {
    const BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
    const res = await as(BOSS).get('', { limit: 50 });
    assert.equal(res.body.data.length, 5);
    assert.equal((await as(BOSS).patch(`/${manager._id}`, { position: 'Quản lý sảnh' })).status, 200);
  });
});
