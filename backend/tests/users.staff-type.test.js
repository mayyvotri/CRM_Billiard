import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { resolvePermissions, staffTypeOf } from '../src/utils/permissions.js';
import { Session } from '../src/models/Session.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Customer } from '../src/models/Customer.js';
import { Voucher } from '../src/models/Voucher.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';

// Loại tài khoản nhân viên (22/12/2026): COUNTER = tài khoản quầy, EMPLOYEE = nhân viên (mặc định).
// Tài khoản EMPLOYEE không làm được việc quầy (chặn ở máy chủ); đổi loại → đăng xuất mọi phiên.
const URL = '/api/v1/users';
const DAY = 24 * 60 * 60 * 1000;
let BOSS;
let seq = 0;

const create = (over = {}) => {
  seq += 1;
  return request(app)
    .post(URL)
    .set('Authorization', BOSS)
    .send({
      fullName: `Nhân viên ${seq}`,
      phone: `0913${String(100000 + seq).slice(-6)}`,
      email: `nv${seq}@diemhen.vn`,
      template: 'STAFF',
      tempPassword: 'Tam@12345',
      requirePasswordChange: false,
      sendCredentials: false,
      ...over,
    });
};
const login = (email) => request(app).post('/api/v1/auth/login').send({ email, password: 'Tam@12345' });

async function staff(staffType) {
  const res = await create(staffType ? { staffType } : {});
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const lg = await login(res.body.data.user.email);
  assert.equal(lg.status, 200, JSON.stringify(lg.body));
  return { id: res.body.data.user.id, dto: res.body.data.user, auth: lg.body.data.user, token: `Bearer ${lg.body.data.accessToken}` };
}

async function voucherFor() {
  seq += 1;
  const c = await Customer.create({ customerCode: `KH${String(seq).padStart(6, '0')}`, fullName: 'Khách', phone: `09${String(seq).padStart(8, '0')}` });
  const v = await Voucher.create({ name: 'Giảm 20.000đ', discountType: 'FIXED', discountValue: 20000, minInvoiceAmount: 0, validDurationDays: 30 });
  return CustomerVoucher.create({ voucherCode: `VC${String(seq).padStart(6, '0')}`, customerId: c._id, voucherId: v._id, issuedAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + 10 * DAY) });
}
const redeem = (id, token) => request(app).post(`/api/v1/vouchers/${id}/redeem`).set('Authorization', token).set('Idempotency-Key', crypto.randomUUID()).send({});

describe('Loại tài khoản nhân viên: tài khoản quầy / nhân viên', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    const boss = await User.create({ fullName: 'Chủ quán', email: 'boss@diemhen.vn', phone: '0903888999', passwordHash: await bcrypt.hash('Boss@1234', 4), role: 'BOSS', status: 'ACTIVE' });
    BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
  });

  it('tạo không gửi staffType → EMPLOYEE; gửi COUNTER → COUNTER; đăng nhập trả staffType; audit ghi staffType', async () => {
    const e = await staff();
    assert.equal(e.dto.staffType, 'EMPLOYEE');
    assert.equal(e.auth.staffType, 'EMPLOYEE');
    const c = await staff('COUNTER');
    assert.equal(c.dto.staffType, 'COUNTER');
    assert.equal(c.auth.staffType, 'COUNTER');
    assert.equal((await User.findById(c.id)).staffType, 'COUNTER');
    const log = await AuditLog.findOne({ action: 'USER_CREATE', entityId: c.id });
    assert.equal(log.after.staffType, 'COUNTER');
    // Tài khoản chủ quán không có loại
    const me = await request(app).post('/api/v1/auth/login').send({ email: 'boss@diemhen.vn', password: 'Boss@1234' });
    assert.equal(me.body.data.user.staffType, null);
  });

  it('bỏ loại Máy chấm công (23/12/2026): KIOSK → 400; giá trị KIOSK cũ được coi như Nhân viên', async () => {
    const res = await create({ staffType: 'KIOSK' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'body.staffType');
    assert.equal(staffTypeOf({ role: 'STAFF', staffType: 'KIOSK' }), 'EMPLOYEE');
    // Quản lý sảnh (Nhân viên + quyền quản lý) giữ shift.manage + staff.manage; tài khoản quầy không quản lý nhân viên
    assert.deepEqual([...resolvePermissions('STAFF', ['shift.manage', 'staff.manage'], [], 'EMPLOYEE')].sort(), ['shift.manage', 'staff.manage']);
    assert.ok(!resolvePermissions('STAFF', ['staff.manage'], [], 'COUNTER').has('staff.manage'));
  });

  it('400 staffType sai', async () => {
    const res = await create({ staffType: 'MANAGER' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'body.staffType');
  });

  it('nhân viên (EMPLOYEE) không làm được việc quầy → 403; tài khoản quầy làm được; tài khoản cũ chưa đặt loại = nhân viên', async () => {
    const e = await staff('EMPLOYEE');
    const c = await staff('COUNTER');
    const v1 = await voucherFor();
    assert.equal((await redeem(v1._id, e.token)).status, 403);
    assert.equal((await request(app).get('/api/v1/staff/dashboard').set('Authorization', e.token)).status, 403);
    assert.equal((await request(app).get('/api/v1/customers').set('Authorization', e.token)).status, 403);
    assert.equal((await redeem(v1._id, c.token)).status, 200);
    assert.equal((await request(app).get('/api/v1/staff/dashboard').set('Authorization', c.token)).status, 200);
    // Việc của nhân viên vẫn dùng được: chấm công của tôi
    assert.equal((await request(app).get('/api/v1/attendance/me/today').set('Authorization', e.token)).status, 200);
    // Tài khoản cũ (không có trường staffType) → coi là nhân viên
    await User.updateOne({ _id: c.id }, { $unset: { staffType: 1 } });
    const v2 = await voucherFor();
    assert.equal((await redeem(v2._id, c.token)).status, 403);
  });

  it('chủ quán đổi loại tài khoản → có hiệu lực ngay, đăng xuất mọi phiên, ghi audit; không đổi thì changed=false', async () => {
    const e = await staff('EMPLOYEE');
    const patch = (body) => request(app).patch(`${URL}/${e.id}`).set('Authorization', BOSS).send(body);
    const same = await patch({ staffType: 'EMPLOYEE' });
    assert.equal(same.status, 200);
    assert.equal(same.body.meta.changed, false);
    const res = await patch({ staffType: 'COUNTER' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.staffType, 'COUNTER');
    assert.equal(res.body.meta.changed, true);
    assert.equal(await Session.countDocuments({ userId: e.id, revokedAt: null }), 0);
    const log = await AuditLog.findOne({ action: 'USER_UPDATE', entityId: e.id });
    assert.deepEqual([log.before.staffType, log.after.staffType], ['EMPLOYEE', 'COUNTER']);
    assert.deepEqual(log.after.changedFields, ['staffType']);
    // Quyền tính theo DB mỗi request → access token cũ làm được việc quầy ngay
    assert.equal((await request(app).get('/api/v1/staff/dashboard').set('Authorization', e.token)).status, 200);
  });

  it('400 đổi loại cho tài khoản chủ quán', async () => {
    const boss2 = await User.create({ fullName: 'Chủ phụ', email: 'boss2@diemhen.vn', phone: '0903888000', role: 'BOSS', status: 'ACTIVE' });
    const res = await request(app).patch(`${URL}/${boss2._id}`).set('Authorization', BOSS).send({ staffType: 'COUNTER' });
    assert.ok([400, 403, 404].includes(res.status), String(res.status));
  });
});
