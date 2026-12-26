import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { Customer } from '../src/models/Customer.js';
import { StaffProfile } from '../src/models/StaffProfile.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { VerificationCode } from '../src/models/VerificationCode.js';
import { outbox } from '../src/utils/mailer.js';

// Hồ sơ cá nhân (UC-07): GET/PATCH /me/profile, đổi SĐT qua mã email (/me/profile/phone/request|verify)
const lastCode = () => outbox.at(-1).subject.match(/(\d{6})$/)[1];
let cus;
let cusUser;
let CUS;

describe('Hồ sơ cá nhân (UC-07)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
    cusUser = await User.create({ fullName: 'Nguyễn Văn Minh', email: 'minh@gmail.com', phone: '0912345678', role: 'CUSTOMER', status: 'ACTIVE' });
    cus = await Customer.create({ customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0912345678', userId: cusUser._id, pointBalance: 120 });
    CUS = `Bearer ${signToken({ role: 'CUSTOMER', userId: cusUser._id, customerId: cus._id })}`;
  });

  it('khách xem hồ sơ: thông tin tài khoản + thẻ hội viên; chưa đăng nhập 401', async () => {
    const res = await request(app).get('/api/v1/me/profile').set('Authorization', CUS);
    assert.equal(res.status, 200);
    const p = res.body.data;
    assert.equal(p.email, 'minh@gmail.com');
    assert.equal(p.phone, '0912345678');
    assert.equal(p.address, null);
    assert.equal(p.role, 'CUSTOMER');
    assert.equal(p.customer.customerCode, 'KH000001');
    assert.equal(p.customer.pointBalance, 120);
    assert.equal(p.staff, null);
    assert.equal((await request(app).get('/api/v1/me/profile')).status, 401);
  });

  it('sửa họ tên + địa chỉ: lưu tài khoản + thẻ hội viên; nhật ký chỉ ghi tên trường; không cho tự sửa trường khác', async () => {
    const res = await request(app).patch('/api/v1/me/profile').set('Authorization', CUS).send({ fullName: '  Nguyễn Minh  ', address: '12 Lê Lợi, Q.1, TP.HCM' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.fullName, 'Nguyễn Minh');
    assert.deepEqual(res.body.meta.changedFields, ['fullName', 'address']);
    const c = await Customer.findById(cus._id);
    assert.equal(c.fullName, 'Nguyễn Minh');
    assert.equal(c.address, '12 Lê Lợi, Q.1, TP.HCM');
    const log = await AuditLog.findOne({ action: 'USER_PROFILE_UPDATE' }).lean();
    assert.deepEqual(log.after, { changedFields: ['fullName', 'address'] });
    assert.equal(JSON.stringify(log).includes('Lê Lợi'), false);

    // Xoá địa chỉ (chuỗi rỗng → null); gửi lại y hệt → không đổi gì
    assert.equal((await request(app).patch('/api/v1/me/profile').set('Authorization', CUS).send({ address: '' })).body.data.address, null);
    const same = await request(app).patch('/api/v1/me/profile').set('Authorization', CUS).send({ fullName: 'Nguyễn Minh' });
    assert.deepEqual(same.body.meta.changedFields, []);

    for (const body of [{ pointBalance: 99999 }, { role: 'ADMIN' }, {}, { fullName: 'A' }, { address: 'x'.repeat(256) }]) {
      const bad = await request(app).patch('/api/v1/me/profile').set('Authorization', CUS).send(body);
      assert.equal(bad.status, 400, JSON.stringify(body));
    }
    assert.equal((await Customer.findById(cus._id)).pointBalance, 120);
  });

  it('đổi SĐT: gửi mã về email → sai mã / sai số bị chặn → đúng mã thì đổi ở tài khoản + thẻ hội viên; mã chỉ dùng 1 lần', async () => {
    const r = await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', CUS).send({ phone: '+84 987 654 321' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.phone, '0987654321');
    assert.equal(outbox.at(-1).to, 'minh@gmail.com');
    assert.match(outbox.at(-1).text, /0987\*\*\*321/);
    const code = lastCode();

    const wrong = await request(app).post('/api/v1/me/profile/phone/verify').set('Authorization', CUS).send({ phone: '0987654321', code: code === '000000' ? '111111' : '000000' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error.details[0].remainingAttempts, 4);
    // Đúng mã nhưng khác số đã yêu cầu → không đổi được
    const otherPhone = await request(app).post('/api/v1/me/profile/phone/verify').set('Authorization', CUS).send({ phone: '0911111111', code });
    assert.equal(otherPhone.status, 400);

    const ok = await request(app).post('/api/v1/me/profile/phone/verify').set('Authorization', CUS).send({ phone: '0987654321', code });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.phone, '0987654321');
    assert.equal((await User.findById(cusUser._id)).phone, '0987654321');
    assert.equal((await Customer.findById(cus._id)).phone, '0987654321');
    const log = await AuditLog.findOne({ action: 'USER_PHONE_CHANGE' }).lean();
    assert.equal(JSON.stringify(log).includes('0987654321'), false);

    const again = await request(app).post('/api/v1/me/profile/phone/verify').set('Authorization', CUS).send({ phone: '0987654321', code });
    assert.equal(again.status, 400);
  });

  it('đổi SĐT: số đã có hội viên khác 409; trùng số hiện tại 400; số sai định dạng 400; gửi lại trong 60 giây 429; hết hạn 400', async () => {
    await Customer.create({ customerCode: 'KH000002', fullName: 'Trần Thị B', phone: '0977777777' });
    const taken = await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', CUS).send({ phone: '0977777777' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error.details[0].reason, 'PHONE_TAKEN');
    assert.equal((await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', CUS).send({ phone: '0912345678' })).status, 400);
    assert.equal((await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', CUS).send({ phone: '12345' })).status, 400);
    assert.equal(outbox.length, 0);

    assert.equal((await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', CUS).send({ phone: '0987654321' })).status, 200);
    const spam = await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', CUS).send({ phone: '0987654321' });
    assert.equal(spam.status, 429);
    const code = lastCode();
    await VerificationCode.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const exp = await request(app).post('/api/v1/me/profile/phone/verify').set('Authorization', CUS).send({ phone: '0987654321', code });
    assert.equal(exp.status, 400);
    assert.match(exp.body.error.message, /hết hạn/);
  });

  it('khách chưa có SĐT (Google) cập nhật lần đầu: không cần mã, lưu tài khoản + mọi thẻ hội viên, nhật ký không ghi số', async () => {
    const g = await User.create({ fullName: 'Trần Google', email: 'gg@gmail.com', phone: null, role: 'CUSTOMER', status: 'ACTIVE' });
    const gc = await Customer.create({ customerCode: 'KH000009', fullName: 'Trần Google', phone: null, userId: g._id });
    const G = `Bearer ${signToken({ role: 'CUSTOMER', userId: g._id, customerId: gc._id })}`;

    const res = await request(app).post('/api/v1/me/profile/phone').set('Authorization', G).send({ phone: '+84 933 222 111' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.phone, '0933222111');
    assert.equal((await User.findById(g._id)).phone, '0933222111');
    assert.equal((await Customer.findById(gc._id)).phone, '0933222111');
    assert.equal(outbox.length, 0); // không gửi mã
    const log = await AuditLog.findOne({ action: 'USER_PHONE_SET' }).lean();
    assert.deepEqual(log.after, { changedFields: ['phone'] });
    assert.equal(JSON.stringify(log).includes('0933222111'), false);

    // Đã có số rồi → không dùng lại được, phải đổi qua mã email
    const again = await request(app).post('/api/v1/me/profile/phone').set('Authorization', G).send({ phone: '0933222000' });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'INVALID_STATE');
    assert.equal(again.body.error.details[0].reason, 'PHONE_ALREADY_SET');
    assert.equal((await User.findById(g._id)).phone, '0933222111');
  });

  it('cập nhật SĐT lần đầu: trùng tài khoản khách khác / hội viên khác trong quán 409 PHONE_TAKEN; sai định dạng 400; chưa đăng nhập 401', async () => {
    const g = await User.create({ fullName: 'Trần Google', email: 'gg@gmail.com', phone: null, role: 'CUSTOMER', status: 'ACTIVE' });
    const gc = await Customer.create({ customerCode: 'KH000009', fullName: 'Trần Google', phone: null, userId: g._id });
    const G = `Bearer ${signToken({ role: 'CUSTOMER', userId: g._id, customerId: gc._id })}`;
    // Hồ sơ tạo tại quầy (chưa gắn tài khoản) trong cùng quán
    await Customer.create({ customerCode: 'KH000010', fullName: 'Khách quầy', phone: '0977777777' });

    for (const phone of ['0912345678', '0977777777']) {
      const taken = await request(app).post('/api/v1/me/profile/phone').set('Authorization', G).send({ phone });
      assert.equal(taken.status, 409, phone);
      assert.equal(taken.body.error.code, 'DUPLICATE');
      assert.equal(taken.body.error.details[0].reason, 'PHONE_TAKEN');
    }
    assert.equal((await request(app).post('/api/v1/me/profile/phone').set('Authorization', G).send({ phone: '12345' })).status, 400);
    assert.equal((await request(app).post('/api/v1/me/profile/phone').set('Authorization', G).send({})).status, 400);
    assert.equal((await User.findById(g._id)).phone, null);

    assert.equal((await request(app).post('/api/v1/me/profile/phone').send({ phone: '0933222111' })).status, 401);
  });

  it('cập nhật SĐT lần đầu – chủ quán / admin chưa có SĐT cũng cập nhật được; trùng tài khoản khác 409', async () => {
    const boss = await User.create({ fullName: 'Chủ quán', email: 'boss@gmail.com', phone: null, role: 'BOSS', status: 'ACTIVE' });
    const B = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
    // SĐT của khách thì dùng chung được (27/12/2026); chỉ chặn trùng tài khoản nội bộ khác
    await User.create({ fullName: 'Nhân viên', email: 'nvx@gmail.com', phone: '0901000008', role: 'STAFF', status: 'ACTIVE' });
    const taken = await request(app).post('/api/v1/me/profile/phone').set('Authorization', B).send({ phone: '0901000008' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error.details[0].reason, 'PHONE_TAKEN');
    const ok = await request(app).post('/api/v1/me/profile/phone').set('Authorization', B).send({ phone: '0901000009' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.data.phone, '0901000009');
    assert.equal((await User.findById(boss._id)).phone, '0901000009');

    const admin = await User.create({ fullName: 'Quản trị', email: 'ad@gmail.com', phone: null, role: 'ADMIN', status: 'ACTIVE' });
    const A = `Bearer ${signToken({ role: 'ADMIN', userId: admin._id })}`;
    assert.equal((await request(app).post('/api/v1/me/profile/phone').set('Authorization', A).send({ phone: '0901000010' })).status, 200);
  });

  it('cập nhật SĐT lần đầu: 2 request cùng lúc chỉ 1 request ghi được', async () => {
    const g = await User.create({ fullName: 'Trần Google', email: 'gg@gmail.com', phone: null, role: 'CUSTOMER', status: 'ACTIVE' });
    const gc = await Customer.create({ customerCode: 'KH000009', fullName: 'Trần Google', phone: null, userId: g._id });
    const G = `Bearer ${signToken({ role: 'CUSTOMER', userId: g._id, customerId: gc._id })}`;
    const rs = await Promise.all(['0933000001', '0933000002'].map((phone) => request(app).post('/api/v1/me/profile/phone').set('Authorization', G).send({ phone })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
    const saved = (await User.findById(g._id)).phone;
    assert.equal((await Customer.findById(gc._id)).phone, saved);
    assert.equal(await AuditLog.countDocuments({ action: 'USER_PHONE_SET' }), 1);
  });

  it('chủ quán / nhân viên: xem mã nhân viên, sửa họ tên; SĐT trùng tài khoản khác 409', async () => {
    const boss = await User.create({ fullName: 'Chủ Quán', email: 'owner@diemhen.vn', phone: '0901000001', role: 'BOSS', status: 'ACTIVE' });
    await StaffProfile.create({ userId: boss._id, employeeCode: 'NV-0001', template: 'BOSS', position: 'Chủ quán' });
    await User.create({ fullName: 'Thu Ngân', email: 'staff@diemhen.vn', phone: '0901000002', role: 'STAFF', status: 'ACTIVE' });
    const BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
    const p = await request(app).get('/api/v1/me/profile').set('Authorization', BOSS);
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.deepEqual(p.body.data.staff, { employeeCode: 'NV-0001', position: 'Chủ quán' });
    assert.equal(p.body.data.customer, null);
    assert.equal((await request(app).patch('/api/v1/me/profile').set('Authorization', BOSS).send({ fullName: 'Chủ Quán Mới' })).body.data.fullName, 'Chủ Quán Mới');
    assert.equal((await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', BOSS).send({ phone: '0901000002' })).status, 409);
    const ok = await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', BOSS).send({ phone: '0901000003' });
    assert.equal(ok.status, 200);
    const v = await request(app).post('/api/v1/me/profile/phone/verify').set('Authorization', BOSS).send({ phone: '0901000003', code: lastCode() });
    assert.equal(v.body.data.phone, '0901000003');
  });
});
