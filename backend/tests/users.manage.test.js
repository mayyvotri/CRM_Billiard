import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import ExcelJS from 'exceljs';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { Attendance } from '../src/models/Attendance.js';
import { Shift } from '../src/models/Shift.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { StaffProfile } from '../src/models/StaffProfile.js';
import { outbox } from '../src/utils/mailer.js';

// M32 – Tài khoản nhân viên (UC-08, UC-09). Tên test ghi mã TC-M32-xx trong docs/UC_va_TestCase.txt
const URL = '/api/v1/users';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

let boss;
let BOSS;

const auth = (t) => ['Authorization', t];
const create = (body, token = BOSS) => request(app).post(URL).set(...auth(token)).send(body);
const login = (email, password) => request(app).post('/api/v1/auth/login').set('User-Agent', UA).send({ email, password });

let seq = 0;
const staffBody = (over = {}) => {
  seq += 1;
  return {
    fullName: `Nhân viên ${seq}`,
    phone: `0912${String(100000 + seq).slice(-6)}`,
    email: `nv${seq}@diemhen.vn`,
    template: 'STAFF',
    // Ma trận quyền nói về việc quầy → mặc định tài khoản quầy (EMPLOYEE không dùng quyền quầy, xem users.staff-type.test.js)
    staffType: 'COUNTER',
    tempPassword: 'Tam@12345',
    requirePasswordChange: false,
    sendCredentials: false,
    ...over,
  };
};

// Tạo nhân viên đăng nhập được ngay, trả { id, email, token }
async function staffWithToken(over = {}) {
  const body = staffBody(over);
  const res = await create(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const lg = await login(body.email, body.tempPassword);
  assert.equal(lg.status, 200, JSON.stringify(lg.body));
  return { id: res.body.data.user.id, email: body.email, token: `Bearer ${lg.body.data.accessToken}`, refresh: lg.body.data.refreshToken };
}

describe('M32 – Quản lý tài khoản nhân viên (UC-08, UC-09)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
    boss = await User.create({
      fullName: 'Trần Hoàng Long',
      email: 'boss@diemhen.vn',
      phone: '0903888999',
      passwordHash: await bcrypt.hash('Boss@1234', 4),
      role: 'BOSS',
      status: 'ACTIVE',
    });
    BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
  });

  // ---------------- Tạo tài khoản ----------------
  describe('Tạo tài khoản (POST /users)', () => {
    it('TC-M32-06/20: 201, mã NV tự sinh tăng dần, trả mật khẩu tạm 1 lần, không lộ passwordHash, ghi audit không chứa email/SĐT', async () => {
      const r1 = await create(staffBody({ tempPassword: undefined, fullName: '  Lê Thị Mai ', position: 'Thu ngân ca tối' }));
      assert.equal(r1.status, 201);
      const u = r1.body.data.user;
      assert.equal(u.employeeCode, 'NV-0001');
      assert.equal(u.fullName, 'Lê Thị Mai');
      assert.equal(u.role, 'STAFF');
      assert.equal(u.template, 'STAFF');
      assert.equal(u.position, 'Thu ngân ca tối');
      assert.equal(u.status, 'ACTIVE');
      assert.equal(typeof r1.body.data.tempPassword, 'string');
      assert.equal(JSON.stringify(r1.body).includes('passwordHash'), false);

      const r2 = await create(staffBody());
      assert.equal(r2.body.data.user.employeeCode, 'NV-0002');

      const log = await AuditLog.findOne({ action: 'USER_CREATE', entityId: u.id });
      assert.ok(log);
      assert.equal(log.after.employeeCode, 'NV-0001');
      const logText = JSON.stringify(log);
      assert.equal(logText.includes('@diemhen.vn'), false);
      assert.equal(logText.includes('0912'), false);
    });

    it('TC-M32-20: client gửi employeeCode / role / status bị bỏ qua', async () => {
      const res = await create(staffBody({ employeeCode: 'NV-9999', role: 'BOSS', status: 'LOCKED' }));
      assert.equal(res.status, 201);
      assert.equal(res.body.data.user.employeeCode, 'NV-0001');
      assert.equal(res.body.data.user.role, 'STAFF');
      assert.equal(res.body.data.user.status, 'ACTIVE');
    });

    it('TC-M32-04/21: bỏ trống họ tên / SĐT / email, email sai định dạng → 400 kèm lỗi từng trường', async () => {
      const res = await create({ fullName: '', phone: '123', email: 'abc@' });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      const fields = res.body.error.details.map((d) => d.field);
      for (const f of ['body.fullName', 'body.phone', 'body.email']) assert.ok(fields.includes(f), `thiếu lỗi ${f}`);

      const missing = await create({});
      assert.equal(missing.status, 400);
      assert.equal(await User.countDocuments({ role: 'STAFF' }), 0);
    });

    it('TC-M32-05/21: email hoặc SĐT trùng tài khoản khác → 409 DUPLICATE', async () => {
      const first = staffBody();
      await create(first);
      const dupEmail = await create(staffBody({ email: first.email.toUpperCase() }));
      assert.equal(dupEmail.status, 409);
      assert.equal(dupEmail.body.error.code, 'DUPLICATE');
      assert.equal(dupEmail.body.error.details[0].field, 'body.email');

      const dupPhone = await create(staffBody({ phone: '+84 ' + first.phone.slice(1) }));
      assert.equal(dupPhone.status, 409);
      assert.equal(dupPhone.body.error.details[0].field, 'body.phone');
      assert.equal(await StaffProfile.countDocuments(), 1);
    });

    it('nhân viên cũng là khách: SĐT trùng tài khoản khách → vẫn tạo được', async () => {
      await User.create({ fullName: 'Khách', email: 'khach@gmail.com', phone: '0977000111', role: 'CUSTOMER', status: 'ACTIVE' });
      assert.equal((await create(staffBody({ phone: '0977000111' }))).status, 201);
    });

    it('TC-M32-07: không gửi mật khẩu tạm → mã OTP 6 số, 10 phút, luôn bắt đổi mật khẩu, không gửi email', async () => {
      const r = await create(staffBody({ tempPassword: undefined, requirePasswordChange: false, sendCredentials: true }));
      assert.equal(r.status, 201);
      assert.match(r.body.data.tempPassword, /^\d{6}$/);
      assert.equal(r.body.data.user.mustChangePassword, true);
      assert.ok(Math.abs(new Date(r.body.data.user.tempPasswordExpiresAt) - Date.now() - 10 * 60e3) < 60e3);
      assert.equal(r.body.meta.credentialsSent, false);
      assert.equal(outbox.length, 0);
    });

    it('nhân viên không có email: tạo được nhiều tài khoản (kể cả DB còn index email_1 cũ); email vẫn không được trùng', async () => {
      await User.collection.dropIndex('email_unique_when_set');
      await User.collection.createIndex({ email: 1 }, { name: 'email_1', unique: true });

      const [a, b] = [await create(staffBody({ email: undefined })), await create(staffBody({ email: undefined }))];
      assert.equal(a.status, 201, JSON.stringify(a.body));
      assert.equal(b.status, 201, JSON.stringify(b.body));
      assert.equal(a.body.data.user.email, null);

      const names = (await User.collection.indexes()).map((i) => i.name);
      assert.ok(names.includes('email_unique_when_set'));
      assert.equal(names.includes('email_1'), false);
      await assert.rejects(User.create({ fullName: 'Trùng email', email: 'boss@diemhen.vn', role: 'STAFF' }), (e) => e.code === 11000);
      // Tìm theo email vẫn dùng index
      const plan = await User.findOne({ email: 'boss@diemhen.vn' }).explain('queryPlanner');
      assert.match(JSON.stringify(plan.queryPlanner.winningPlan), /IXSCAN|EXPRESS_IXSCAN/);
      // Danh sách + tìm kiếm + xuất Excel không lỗi khi thiếu email
      const list = await request(app).get(URL).query({ q: a.body.data.user.phone }).set(...auth(BOSS));
      assert.equal(list.body.data[0].email, null);
      assert.equal((await request(app).get(`${URL}/export`).set(...auth(BOSS))).status, 200);
    });

    it('TC-M32-07: mật khẩu tạm tự nhập yếu → 400', async () => {
      const res = await create(staffBody({ tempPassword: 'abc' }));
      assert.equal(res.status, 400);
    });

    it('TC-M32-22: mẫu QUẢN LÝ = role STAFF + bộ quyền rộng hơn; chủ quán không tạo được tài khoản BOSS (nhiều quán)', async () => {
      const m = await create(staffBody({ template: 'MANAGER' }));
      assert.equal(m.body.data.user.role, 'STAFF');
      assert.equal(m.body.data.user.template, 'MANAGER');
      assert.equal(m.body.data.user.templateLabel, 'Quản lý sảnh');
      assert.ok(m.body.data.user.permissions.includes('point.adjust'));
      assert.ok(m.body.data.user.permissions.includes('customer.viewFullPhone'));

      // Nhiều quán (14/12/2026): tài khoản chủ quán chỉ do Admin tạo khi mở quán (POST /stores)
      const b = await create(staffBody({ template: 'BOSS' }));
      assert.equal(b.status, 400);
      assert.equal(b.body.error.details[0].field, 'body.template');
      assert.equal(await User.countDocuments({ role: 'BOSS' }), 1);
    });

    it('TC-M32-10: mẫu STAFF không có quyền cấu hình / quản lý tài khoản', async () => {
      const res = await create(staffBody());
      const p = res.body.data.user.permissions;
      for (const k of ['settings.manage', 'user.manage', 'point.config', 'point.approve']) assert.equal(p.includes(k), false, k);
    });

    it('TC-M32-23: cấp quyền "CHỈ BOSS" cho STAFF khi tạo → 400, không tạo tài khoản', async () => {
      const res = await create(staffBody({ permissions: ['customer.read', 'point.approve'] }));
      assert.equal(res.status, 400);
      assert.deepEqual(res.body.error.details[0].forbidden, ['point.approve']);
      assert.equal(await User.countDocuments({ role: 'STAFF' }), 0);
    });

    it('quyền không có trong danh mục → 400', async () => {
      const res = await create(staffBody({ permissions: ['hack.all'] }));
      assert.equal(res.status, 400);
    });
  });

  // ---------------- Gửi thông tin & mật khẩu tạm ----------------
  describe('Mật khẩu tạm & đăng nhập lần đầu', () => {
    it('TC-M32-25: "Tạo tài khoản & Gửi thông tin" → email chứa mã NV và mật khẩu tạm', async () => {
      const body = staffBody({ requirePasswordChange: true, sendCredentials: true });
      const res = await create(body);
      assert.equal(res.body.meta.credentialsSent, true);
      const mail = outbox.find((m) => m.to === body.email);
      assert.ok(mail);
      assert.ok(mail.text.includes('NV-0001'));
      assert.ok(mail.text.includes(res.body.data.tempPassword));
      assert.ok(mail.text.includes('24 giờ'));
    });

    it('TC-M32-08/25: đăng nhập bằng mật khẩu tạm → bắt đổi mật khẩu; đổi xong được cấp token', async () => {
      const body = staffBody({ requirePasswordChange: true });
      await create(body);
      const lg = await login(body.email, body.tempPassword);
      assert.equal(lg.status, 409);
      assert.equal(lg.body.error.code, 'INVALID_STATE');
      assert.equal(lg.body.error.details[0].reason, 'PASSWORD_CHANGE_REQUIRED');
      assert.equal(lg.body.data, undefined);

      const same = await request(app)
        .post('/api/v1/auth/change-temp-password')
        .send({ email: body.email, currentPassword: body.tempPassword, newPassword: body.tempPassword });
      assert.equal(same.status, 400);

      const wrong = await request(app)
        .post('/api/v1/auth/change-temp-password')
        .send({ email: body.email, currentPassword: 'Sai@1234', newPassword: 'Moi@12345' });
      assert.equal(wrong.status, 401);

      const ok = await request(app)
        .post('/api/v1/auth/change-temp-password')
        .send({ email: body.email, currentPassword: body.tempPassword, newPassword: 'Moi@12345' });
      assert.equal(ok.status, 200);
      assert.ok(ok.body.data.accessToken);

      const again = await login(body.email, 'Moi@12345');
      assert.equal(again.status, 200);
      assert.equal((await login(body.email, body.tempPassword)).status, 401);
      assert.equal(await AuditLog.countDocuments({ action: 'USER_TEMP_PASSWORD_CHANGED' }), 1);
    });

    it('TC-M32-09: mật khẩu tạm quá 24h → không đăng nhập / đổi được (423)', async () => {
      const body = staffBody({ requirePasswordChange: true });
      const res = await create(body);
      const u = await User.findById(res.body.data.user.id);
      assert.ok(Math.abs(u.tempPasswordExpiresAt - Date.now() - 24 * 3600e3) < 60e3);
      await User.updateOne({ _id: u._id }, { $set: { tempPasswordExpiresAt: new Date(Date.now() - 1000) } });

      const lg = await login(body.email, body.tempPassword);
      assert.equal(lg.status, 423);
      assert.equal(lg.body.error.details[0].reason, 'TEMP_PASSWORD_EXPIRED');
      const ch = await request(app)
        .post('/api/v1/auth/change-temp-password')
        .send({ email: body.email, currentPassword: body.tempPassword, newPassword: 'Moi@12345' });
      assert.equal(ch.status, 423);
    });

    describe('Nhân viên đăng nhập bằng SĐT + mã OTP (27/12/2026)', () => {
      const loginPhone = (phone, password) => request(app).post('/api/v1/auth/login').send({ phone, password });
      const change = (body) => request(app).post('/api/v1/auth/change-temp-password').send(body);
      const newStaff = async () => {
        const body = staffBody({ email: undefined, tempPassword: undefined });
        const res = await create(body);
        assert.equal(res.status, 201, JSON.stringify(res.body));
        return { phone: body.phone, otp: res.body.data.tempPassword, id: res.body.data.user.id };
      };
      const wrongOf = (otp) => (otp === '000000' ? '111111' : '000000');

      it('SĐT + OTP → bắt đổi mật khẩu, chưa cấp token; đổi xong vào được, OTP hết tác dụng', async () => {
        const s = await newStaff();
        const first = await loginPhone(s.phone, s.otp);
        assert.equal(first.status, 409);
        assert.equal(first.body.error.details[0].reason, 'PASSWORD_CHANGE_REQUIRED');

        const weak = await change({ phone: s.phone, currentPassword: s.otp, newPassword: '654321' });
        assert.equal(weak.status, 400);

        const ok = await change({ phone: s.phone, currentPassword: s.otp, newPassword: 'Moi@12345' });
        assert.equal(ok.status, 200, JSON.stringify(ok.body));
        assert.equal(ok.body.data.user.email, null);
        assert.equal(ok.body.data.user.phone, s.phone);

        assert.equal((await loginPhone('+84 ' + s.phone.slice(1), 'Moi@12345')).status, 200);
        assert.equal((await loginPhone(s.phone, s.otp)).status, 401);
      });

      it('OTP quá 10 phút → 423; cấp lại → OTP mới dùng được, OTP cũ không', async () => {
        const s = await newStaff();
        await User.updateOne({ _id: s.id }, { $set: { tempPasswordExpiresAt: new Date(Date.now() - 1000) } });
        assert.equal((await loginPhone(s.phone, s.otp)).body.error.details[0].reason, 'TEMP_PASSWORD_EXPIRED');
        assert.equal((await change({ phone: s.phone, currentPassword: s.otp, newPassword: 'Moi@12345' })).status, 423);

        const again = await request(app).post(`${URL}/${s.id}/reset-password`).set(...auth(BOSS)).send({});
        assert.match(again.body.data.tempPassword, /^\d{6}$/);
        assert.ok(Math.abs(new Date(again.body.data.user.tempPasswordExpiresAt) - Date.now() - 10 * 60e3) < 60e3);
        assert.equal((await loginPhone(s.phone, again.body.data.tempPassword)).status, 409);
      });

      it('dò OTP: sai 5 lần (cộng dồn cả đăng nhập lẫn đổi mật khẩu) → khoá, OTP đúng cũng không vào được', async () => {
        const s = await newStaff();
        const wrong = wrongOf(s.otp);
        for (let i = 0; i < 2; i += 1) assert.equal((await loginPhone(s.phone, wrong)).status, 401);
        for (let i = 0; i < 2; i += 1) assert.equal((await change({ phone: s.phone, currentPassword: wrong, newPassword: 'Moi@12345' })).status, 401);
        assert.equal((await change({ phone: s.phone, currentPassword: wrong, newPassword: 'Moi@12345' })).status, 423);
        assert.equal((await change({ phone: s.phone, currentPassword: s.otp, newPassword: 'Moi@12345' })).status, 423);
        assert.equal((await loginPhone(s.phone, s.otp)).status, 423);
      });

      it('đăng nhập bằng SĐT không dùng cho chủ quán / khách có email / số không tồn tại → 401; thiếu cả SĐT và email → 400', async () => {
        assert.equal((await loginPhone('0903888999', 'Boss@1234')).status, 401);
        await User.create({ fullName: 'Khách', email: 'khach@gmail.com', phone: '0977000111', role: 'CUSTOMER', status: 'ACTIVE', passwordHash: await bcrypt.hash('Khach@123', 4) });
        assert.equal((await loginPhone('0977000111', 'Khach@123')).status, 401);
        assert.equal((await loginPhone('0977000222', 'Khach@123')).status, 401);
        const none = await request(app).post('/api/v1/auth/login').send({});
        assert.equal(none.status, 400);
        assert.deepEqual(none.body.error.details.map((d) => d.field).sort(), ['body.email', 'body.password']);
        const bad = await request(app).post('/api/v1/auth/login').send({ phone: '123', password: 'x' });
        assert.deepEqual(bad.body.error.details.map((d) => d.field), ['body.phone']);
      });

      it('không có email → tự đổi SĐT báo NO_EMAIL (nhờ quản lý đổi)', async () => {
        const s = await newStaff();
        const token = (await change({ phone: s.phone, currentPassword: s.otp, newPassword: 'Moi@12345' })).body.data.accessToken;
        const res = await request(app).post('/api/v1/me/profile/phone/request').set('Authorization', `Bearer ${token}`).send({ phone: '0966111222' });
        assert.equal(res.status, 409);
        assert.equal(res.body.error.details[0].reason, 'NO_EMAIL');
      });
    });

    it('TC-M32-13: "Cấp mật khẩu tạm" → mật khẩu cũ mất hiệu lực, phiên cũ bị thu hồi', async () => {
      const s = await staffWithToken();
      const res = await request(app).post(`${URL}/${s.id}/reset-password`).set(...auth(BOSS)).send({});
      assert.equal(res.status, 200);
      assert.ok(res.body.data.tempPassword);
      assert.equal(res.body.data.user.mustChangePassword, true);
      assert.equal(res.body.meta.credentialsSent, false); // nhân viên quét mã QR, không gửi email
      assert.equal(res.body.meta.revokedSessions, 1);
      assert.equal((await login(s.email, 'Tam@12345')).status, 401);
      const lg = await login(s.email, res.body.data.tempPassword);
      assert.equal(lg.body.error.details[0].reason, 'PASSWORD_CHANGE_REQUIRED');
      assert.equal(await AuditLog.countDocuments({ action: 'USER_RESET_PASSWORD' }), 1);
      assert.equal(JSON.stringify(await AuditLog.findOne({ action: 'USER_RESET_PASSWORD' })).includes(res.body.data.tempPassword), false);
    });

    it('TC-M32-13: không cấp mật khẩu tạm cho chính mình hoặc tài khoản đang khóa', async () => {
      const self = await request(app).post(`${URL}/${boss._id}/reset-password`).set(...auth(BOSS)).send({});
      assert.equal(self.status, 409);
      const s = await staffWithToken();
      await request(app).patch(`${URL}/${s.id}/status`).set(...auth(BOSS)).send({ status: 'LOCKED', reason: 'Nghỉ việc' });
      const locked = await request(app).post(`${URL}/${s.id}/reset-password`).set(...auth(BOSS)).send({});
      assert.equal(locked.status, 409);
    });
  });

  // ---------------- Phân quyền ----------------
  describe('Ma trận quyền (PATCH /users/:id/permissions)', () => {
    it('TC-M32-11: tắt quyền → lần đăng nhập sau Staff không còn quyền đó (403)', async () => {
      const s = await staffWithToken();
      assert.equal((await request(app).get('/api/v1/customers').set(...auth(s.token))).status, 200);

      const catalog = await request(app).get(`${URL}/permission-catalog`).set(...auth(BOSS));
      const staffDefault = catalog.body.data.templates.find((t) => t.key === 'STAFF').permissions;
      const res = await request(app)
        .patch(`${URL}/${s.id}/permissions`)
        .set(...auth(BOSS))
        .send({ permissions: staffDefault.filter((p) => p !== 'customer.read') });
      assert.equal(res.status, 200);
      assert.equal(res.body.meta.changed, true);
      assert.deepEqual(res.body.data.revokedPermissions, ['customer.read']);
      assert.equal(res.body.data.permissions.includes('customer.read'), false);

      // Đăng nhập lại → token mới mang quyền mới
      const lg = await login(s.email, 'Tam@12345');
      const payload = jwt.decode(lg.body.data.accessToken);
      assert.deepEqual(payload.revoked, ['customer.read']);
      const after = await request(app).get('/api/v1/customers').set('Authorization', `Bearer ${lg.body.data.accessToken}`);
      assert.equal(after.status, 403);
    });

    it('TC-M32-11: cấp thêm quyền ngoài mặc định (point.view) → dùng được', async () => {
      const s = await staffWithToken();
      const cur = (await request(app).get(`${URL}/${s.id}`).set(...auth(BOSS))).body.data.permissions;
      const res = await request(app).patch(`${URL}/${s.id}/permissions`).set(...auth(BOSS)).send({ permissions: [...cur, 'point.view'] });
      assert.deepEqual(res.body.data.extraPermissions, ['point.view']);
      const lg = await login(s.email, 'Tam@12345');
      const ledger = await request(app).get('/api/v1/points/transactions').set('Authorization', `Bearer ${lg.body.data.accessToken}`);
      assert.notEqual(ledger.status, 403);
    });

    it('TC-M32-12/22: "Dùng quyền mặc định theo vai trò" → không còn quyền cấp thêm / thu hồi; đổi mẫu sang QUẢN LÝ', async () => {
      const s = await staffWithToken();
      await request(app).patch(`${URL}/${s.id}/permissions`).set(...auth(BOSS)).send({ permissions: ['customer.read'] });
      const catalog = (await request(app).get(`${URL}/permission-catalog`).set(...auth(BOSS))).body.data;
      const manager = catalog.templates.find((t) => t.key === 'MANAGER').permissions;
      const res = await request(app)
        .patch(`${URL}/${s.id}/permissions`)
        .set(...auth(BOSS))
        .send({ permissions: manager, template: 'MANAGER' });
      assert.equal(res.body.data.template, 'MANAGER');
      assert.deepEqual(res.body.data.permissions, manager);
      assert.deepEqual(res.body.data.revokedPermissions, []);

      const staffDefault = catalog.templates.find((t) => t.key === 'STAFF').permissions;
      const back = await request(app).patch(`${URL}/${s.id}/permissions`).set(...auth(BOSS)).send({ permissions: staffDefault, template: 'STAFF' });
      assert.deepEqual(back.body.data.extraPermissions, []);
      assert.deepEqual(back.body.data.revokedPermissions, []);
    });

    it('TC-M32-23: bật quyền "CHỈ BOSS" cho Staff → 400; catalog đánh dấu bossOnly', async () => {
      const s = await staffWithToken();
      const res = await request(app)
        .patch(`${URL}/${s.id}/permissions`)
        .set(...auth(BOSS))
        .send({ permissions: ['customer.read', 'user.manage', 'point.approve'] });
      assert.equal(res.status, 400);
      assert.deepEqual(res.body.error.details[0].forbidden.sort(), ['point.approve', 'user.manage']);

      const catalog = (await request(app).get(`${URL}/permission-catalog`).set(...auth(BOSS))).body.data;
      const approve = catalog.groups.flatMap((g) => g.permissions).find((p) => p.key === 'point.approve');
      assert.equal(approve.bossOnly, true);
      assert.equal(approve.flag, 'BOSS_ONLY');
    });

    it('tài khoản BOSS luôn toàn quyền → không chỉnh ma trận (409)', async () => {
      const b = await User.create({ fullName: 'Chủ quán phụ', email: 'boss2@diemhen.vn', phone: '0903888111', role: 'BOSS', status: 'ACTIVE' });
      const res = await request(app).patch(`${URL}/${b._id}/permissions`).set(...auth(BOSS)).send({ permissions: [] });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.details[0].reason, 'BOSS_FULL_ACCESS');
    });

    it('TC-M32-17: đổi quyền ghi audit before/after; gửi y nguyên → changed=false, không ghi audit', async () => {
      const s = await staffWithToken();
      const cur = (await request(app).get(`${URL}/${s.id}`).set(...auth(BOSS))).body.data.permissions;
      const same = await request(app).patch(`${URL}/${s.id}/permissions`).set(...auth(BOSS)).send({ permissions: cur });
      assert.equal(same.body.meta.changed, false);
      assert.equal(await AuditLog.countDocuments({ action: 'USER_PERMISSIONS_UPDATE' }), 0);

      await request(app).patch(`${URL}/${s.id}/permissions`).set(...auth(BOSS)).send({ permissions: [...cur, 'report.full'] });
      const log = await AuditLog.findOne({ action: 'USER_PERMISSIONS_UPDATE' });
      assert.equal(log.before.permissions.includes('report.full'), false);
      assert.equal(log.after.permissions.includes('report.full'), true);
      assert.equal(String(log.actorId), String(boss._id));
    });

    it('TC-M32-24: tắt "Xem đầy đủ SĐT khách" → API khách trả SĐT đã che', async () => {
      await request(app).post('/api/v1/customers').set(...auth(BOSS)).send({ fullName: 'Khách A', phone: '0908123812' });
      const m = await staffWithToken({ template: 'MANAGER' });
      const full = await request(app).get('/api/v1/customers').set(...auth(m.token));
      assert.equal(full.body.data[0].phone, '0908123812');

      const cur = (await request(app).get(`${URL}/${m.id}`).set(...auth(BOSS))).body.data.permissions;
      await request(app)
        .patch(`${URL}/${m.id}/permissions`)
        .set(...auth(BOSS))
        .send({ permissions: cur.filter((p) => p !== 'customer.viewFullPhone') });
      const lg = await login(m.email, 'Tam@12345');
      const masked = await request(app).get('/api/v1/customers').set('Authorization', `Bearer ${lg.body.data.accessToken}`);
      assert.equal(masked.body.data[0].phone, '0908***812');
    });
  });

  // ---------------- Khóa / mở khóa ----------------
  describe('Khóa / mở khóa (PATCH /users/:id/status)', () => {
    it('TC-M32-14/27: khóa có lý do → thu hồi mọi phiên, token đang dùng bị 401 ngay, không đăng nhập được, audit có lý do', async () => {
      const s = await staffWithToken();
      await login(s.email, 'Tam@12345'); // phiên thứ 2 (thiết bị khác)
      const res = await request(app)
        .patch(`${URL}/${s.id}/status`)
        .set(...auth(BOSS))
        .send({ status: 'LOCKED', reason: 'Nghỉ việc / Chấm dứt hợp đồng lao động' });
      assert.equal(res.status, 200);
      assert.equal(res.body.meta.changed, true);
      assert.equal(res.body.meta.revokedSessions, 2);
      assert.equal(res.body.data.status, 'LOCKED');
      assert.equal(res.body.data.presence, 'LOCKED');
      assert.equal(res.body.data.lockReason, 'Nghỉ việc / Chấm dứt hợp đồng lao động');
      assert.equal(await Session.countDocuments({ userId: s.id, revokedAt: null }), 0);

      const api = await request(app).get('/api/v1/customers').set(...auth(s.token));
      assert.equal(api.status, 401);
      assert.equal(api.body.error.details[0].reason, 'ACCOUNT_DISABLED');
      const rf = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: s.refresh });
      assert.equal(rf.status, 401);
      const lg = await login(s.email, 'Tam@12345');
      assert.equal(lg.status, 423);

      const log = await AuditLog.findOne({ action: 'USER_LOCK' });
      assert.equal(log.reason, 'Nghỉ việc / Chấm dứt hợp đồng lao động');
      assert.deepEqual(log.before, { status: 'ACTIVE' });
    });

    it('TC-M32-26: khóa không có lý do → 400', async () => {
      const s = await staffWithToken();
      const res = await request(app).patch(`${URL}/${s.id}/status`).set(...auth(BOSS)).send({ status: 'LOCKED' });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.details[0].field, 'body.reason');
      assert.equal((await User.findById(s.id)).status, 'ACTIVE');
    });

    it('TC-M32-15/28: tự khóa chính mình → 409 SELF_LOCK; dòng của mình có isSelf=true', async () => {
      const res = await request(app).patch(`${URL}/${boss._id}/status`).set(...auth(BOSS)).send({ status: 'LOCKED', reason: 'Thử' });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.details[0].reason, 'SELF_LOCK');
      assert.equal(res.body.error.message, 'Bạn không thể tự khóa tài khoản của chính mình');
      const list = await request(app).get(URL).set(...auth(BOSS));
      assert.equal(list.body.data.find((u) => u.id === String(boss._id)).isSelf, true);
    });

    it('TC-M32-16: mở khóa → đăng nhập lại được; audit USER_UNLOCK', async () => {
      const s = await staffWithToken();
      await request(app).patch(`${URL}/${s.id}/status`).set(...auth(BOSS)).send({ status: 'LOCKED', reason: 'Tạm đình chỉ' });
      const res = await request(app).patch(`${URL}/${s.id}/status`).set(...auth(BOSS)).send({ status: 'ACTIVE' });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.status, 'ACTIVE');
      assert.equal(res.body.data.lockReason, null);
      assert.equal((await login(s.email, 'Tam@12345')).status, 200);
      assert.equal(await AuditLog.countDocuments({ action: 'USER_UNLOCK' }), 1);
    });

    it('UC-09: tài khoản đã ở trạng thái đích → 200, changed=false, không ghi audit', async () => {
      const s = await staffWithToken();
      const res = await request(app).patch(`${URL}/${s.id}/status`).set(...auth(BOSS)).send({ status: 'ACTIVE' });
      assert.equal(res.status, 200);
      assert.equal(res.body.meta.changed, false);
      assert.equal(await AuditLog.countDocuments({ action: { $in: ['USER_LOCK', 'USER_UNLOCK'] } }), 0);
    });

    it('[R] hai Boss khóa cùng lúc → chỉ 1 lần khóa được ghi', async () => {
      const s = await staffWithToken();
      const boss2 = `Bearer ${signToken({ role: 'BOSS' })}`;
      const send = (t) => request(app).patch(`${URL}/${s.id}/status`).set(...auth(t)).send({ status: 'LOCKED', reason: 'Nghỉ việc' });
      const results = await Promise.all([send(BOSS), send(boss2)]);
      assert.ok(results.every((r) => [200, 409].includes(r.status)), results.map((r) => r.status).join());
      assert.equal(results.filter((r) => r.status === 200 && r.body.meta.changed).length, 1);
      assert.equal(await AuditLog.countDocuments({ action: 'USER_LOCK' }), 1);
    });

    it('khách hàng (role CUSTOMER) không quản lý được ở màn này → 404', async () => {
      const c = await User.create({ fullName: 'Khách', email: 'kh@x.vn', role: 'CUSTOMER', status: 'ACTIVE' });
      const res = await request(app).patch(`${URL}/${c._id}/status`).set(...auth(BOSS)).send({ status: 'LOCKED', reason: 'abc' });
      assert.equal(res.status, 404);
    });
  });

  // ---------------- Danh sách, tìm, lọc ----------------
  describe('Danh sách (GET /users)', () => {
    async function seedList() {
      await create(staffBody({ fullName: 'Nguyễn Quân', email: 'quan@diemhen.vn', phone: '0912345678', template: 'MANAGER' }));
      await create(staffBody({ fullName: 'Lê Thị Mai', email: 'mai@diemhen.vn', phone: '0987654321' }));
      const phat = await create(staffBody({ fullName: 'Võ Văn Phát', email: 'phat@diemhen.vn', phone: '0934112233' }));
      await request(app).patch(`${URL}/${phat.body.data.user.id}/status`).set(...auth(BOSS)).send({ status: 'LOCKED', reason: 'Nghỉ việc' });
    }

    it('TC-M32-01: bảng hiện tên, mã NV, email, SĐT, vai trò, trạng thái, đăng nhập gần nhất; không có khách hàng', async () => {
      await seedList();
      await User.create({ fullName: 'Khách', email: 'kh@x.vn', role: 'CUSTOMER', status: 'ACTIVE' });
      const res = await request(app).get(URL).set(...auth(BOSS));
      assert.equal(res.status, 200);
      assert.equal(res.body.meta.total, 4); // boss + 3 nhân viên
      const mai = res.body.data.find((u) => u.email === 'mai@diemhen.vn');
      for (const k of ['employeeCode', 'fullName', 'phone', 'templateLabel', 'status', 'presence', 'lastLoginAt', 'lastLogin', 'isSelf']) {
        assert.ok(k in mai, k);
      }
      assert.equal(mai.phone, '0987654321');
      assert.equal(res.body.data.some((u) => u.role === 'CUSTOMER'), false);
      assert.equal(JSON.stringify(res.body).includes('passwordHash'), false);
    });

    it('TC-M32-02: tìm theo tên (không phân biệt hoa thường), email, SĐT, mã NV có dấu #', async () => {
      await seedList();
      const q = (s) => request(app).get(URL).query({ q: s }).set(...auth(BOSS));
      assert.deepEqual((await q('lê thị')).body.data.map((u) => u.email), ['mai@diemhen.vn']);
      assert.deepEqual((await q('quan@')).body.data.map((u) => u.email), ['quan@diemhen.vn']);
      assert.deepEqual((await q('0934 112')).body.data.map((u) => u.email), ['phat@diemhen.vn']);
      assert.deepEqual((await q('#NV-0002')).body.data.map((u) => u.email), ['mai@diemhen.vn']);
    });

    it('TC-M32-02/29: lọc theo mẫu quyền và trạng thái; số đếm chip đúng, tổng chip vai trò = Tất cả', async () => {
      await seedList();
      const res = await request(app).get(URL).set(...auth(BOSS));
      const s = res.body.meta.summary;
      assert.equal(s.total, 4);
      assert.deepEqual(s.byTemplate, { BOSS: 1, STAFF: 2, MANAGER: 1 });
      assert.equal(s.byTemplate.BOSS + s.byTemplate.STAFF + s.byTemplate.MANAGER, s.total);
      assert.equal(s.active, 3);
      assert.equal(s.locked, 1);
      assert.equal(s.newThisMonth, 4);

      const mgr = await request(app).get(URL).query({ template: 'MANAGER' }).set(...auth(BOSS));
      assert.deepEqual(mgr.body.data.map((u) => u.fullName), ['Nguyễn Quân']);
      const locked = await request(app).get(URL).query({ status: 'LOCKED' }).set(...auth(BOSS));
      assert.deepEqual(locked.body.data.map((u) => u.fullName), ['Võ Văn Phát']);
      assert.equal(locked.body.data[0].lockReason, 'Nghỉ việc');
      // Số đếm chip không đổi theo bộ lọc đang chọn
      assert.equal(locked.body.meta.summary.total, 4);
    });

    it('TC-M32-03/29: không có kết quả → danh sách rỗng, total 0', async () => {
      await seedList();
      const res = await request(app).get(URL).query({ q: 'không-ai-tên-này' }).set(...auth(BOSS));
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data, []);
      assert.equal(res.body.meta.total, 0);
    });

    it('phân trang + sắp xếp theo mã NV', async () => {
      await seedList();
      const p1 = await request(app).get(URL).query({ limit: 2, page: 1, sort: 'employeeCode' }).set(...auth(BOSS));
      const p2 = await request(app).get(URL).query({ limit: 2, page: 2, sort: 'employeeCode' }).set(...auth(BOSS));
      assert.equal(p1.body.data.length, 2);
      assert.equal(p2.body.data.length, 2);
      assert.equal(new Set([...p1.body.data, ...p2.body.data].map((u) => u.id)).size, 4);
      const bad = await request(app).get(URL).query({ limit: 500 }).set(...auth(BOSS));
      assert.equal(bad.status, 400);
    });

    it('TC-M32-30: trạng thái "Đang trực ca" khi có ca mở, "Đang trực tuyến" khi có phiên, đăng nhập gần nhất có IP + thiết bị', async () => {
      const online = await staffWithToken({ fullName: 'Đang Online' });
      const shiftUser = await staffWithToken({ fullName: 'Trong Ca' });
      const offline = await create(staffBody({ fullName: 'Ngoại Tuyến' }));
      await Shift.create({ shiftDate: '2026-11-23', name: 'Ca tối', startAt: new Date(), staffIds: [shiftUser.id], status: 'OPEN' });
      await Shift.create({ shiftDate: '2026-11-22', name: 'Ca cũ', startAt: new Date(), staffIds: [online.id], status: 'CLOSED' });

      const res = await request(app).get(URL).set(...auth(BOSS));
      const by = (n) => res.body.data.find((u) => u.fullName === n);
      assert.equal(by('Đang Online').presence, 'ONLINE');
      assert.equal(by('Trong Ca').presence, 'ON_SHIFT');
      assert.equal(by('Ngoại Tuyến').presence, 'OFFLINE');
      assert.equal(by('Ngoại Tuyến').lastLoginAt, null);
      assert.equal(by('Đang Online').lastLogin.device, 'Chrome · macOS');
      assert.ok(by('Đang Online').lastLogin.ip);
      assert.ok(by('Đang Online').lastLoginAt);
      assert.equal(res.body.meta.summary.onShift, 1);
      assert.equal(offline.status, 201);
    });

    it('"Đang trực ca" theo chấm công: đã vào ca thì hiện, tan ca hoặc quên tan ca quá 16 giờ thì không', async () => {
      const [on, out, stale] = await Promise.all(['Đang Làm', 'Đã Về', 'Quên Tan Ca'].map((fullName) => create(staffBody({ fullName }))));
      const row = (r, hoursAgo, over = {}) => ({ userId: r.body.data.user.id, workDate: '2026-11-23', checkInAt: new Date(Date.now() - hoursAgo * 3_600_000), status: 'OPEN', ...over });
      await Attendance.create([row(on, 2), row(out, 5, { status: 'CLOSED', checkOutAt: new Date() }), row(stale, 20)]);
      const res = await request(app).get(URL).set(...auth(BOSS));
      const by = (n) => res.body.data.find((x) => x.fullName === n).presence;
      assert.equal(by('Đang Làm'), 'ON_SHIFT');
      assert.notEqual(by('Đã Về'), 'ON_SHIFT');
      assert.notEqual(by('Quên Tan Ca'), 'ON_SHIFT');
      assert.equal(res.body.meta.summary.onShift, 1);
    });

    it('GET /users/:id: id sai định dạng → 400, không tồn tại → 404', async () => {
      assert.equal((await request(app).get(`${URL}/abc`).set(...auth(BOSS))).status, 400);
      assert.equal((await request(app).get(`${URL}/64b000000000000000000000`).set(...auth(BOSS))).status, 404);
    });
  });

  // ---------------- Sửa hồ sơ ----------------
  describe('Sửa hồ sơ (PATCH /users/:id)', () => {
    it('đổi họ tên + chức danh → audit chỉ ghi trường đổi; SĐT trùng → 409; không đổi gì → changed=false', async () => {
      const s = await staffWithToken();
      const res = await request(app).patch(`${URL}/${s.id}`).set(...auth(BOSS)).send({ fullName: 'Tên Mới', position: 'Quản lý sàn' });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.fullName, 'Tên Mới');
      assert.equal(res.body.data.position, 'Quản lý sàn');
      const log = await AuditLog.findOne({ action: 'USER_UPDATE' });
      assert.deepEqual(log.after.changedFields, ['fullName', 'position']);
      assert.equal(JSON.stringify(log).includes('Tên Mới'), false);

      const dup = await request(app).patch(`${URL}/${s.id}`).set(...auth(BOSS)).send({ phone: '0903888999' });
      assert.equal(dup.status, 409);
      const same = await request(app).patch(`${URL}/${s.id}`).set(...auth(BOSS)).send({ fullName: 'Tên Mới' });
      assert.equal(same.body.meta.changed, false);
      assert.equal((await request(app).patch(`${URL}/${s.id}`).set(...auth(BOSS)).send({})).status, 400);
    });
  });

  // ---------------- Xuất Excel, nhật ký truy cập ----------------
  describe('Xuất danh sách & nhật ký truy cập', () => {
    it('TC-M32-18: "Xuất danh sách" → file xlsx đúng các dòng đang lọc, ghi audit', async () => {
      await create(staffBody({ fullName: 'Một', template: 'MANAGER' }));
      await create(staffBody({ fullName: 'Hai' }));
      const res = await request(app)
        .get(`${URL}/export`)
        .query({ template: 'STAFF' })
        .set(...auth(BOSS))
        .buffer(true)
        .parse((r, cb) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      assert.equal(res.status, 200);
      assert.match(res.headers['content-type'], /spreadsheetml/);
      assert.match(res.headers['content-disposition'], /nhan-vien-\d{8}\.xlsx/);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.body);
      const ws = wb.getWorksheet('Nhân viên');
      assert.equal(ws.rowCount, 2); // tiêu đề + 1 nhân viên STAFF
      assert.equal(ws.getRow(2).getCell(2).value, 'Hai');
      assert.equal(await AuditLog.countDocuments({ action: 'USER_EXPORT' }), 1);
    });

    it('TC-M32-31: "Nhật ký truy cập" liệt kê các phiên (IP, thiết bị, còn hiệu lực); Staff không xem được', async () => {
      const s = await staffWithToken();
      const res = await request(app).get(`${URL}/${s.id}/sessions`).set(...auth(BOSS));
      assert.equal(res.status, 200);
      assert.equal(res.body.data.length, 1);
      assert.equal(res.body.data[0].active, true);
      assert.equal(res.body.data[0].device, 'Chrome · macOS');
      assert.equal(JSON.stringify(res.body).includes('refreshTokenHash'), false);
      const staffTry = await request(app).get(`${URL}/${s.id}/sessions`).set(...auth(s.token));
      assert.equal(staffTry.status, 403);
    });
  });

  // ---------------- 2FA bắt buộc Boss ----------------
  describe('TC-M32-32: chính sách 2FA bắt buộc Boss', () => {
    it('mặc định tắt; bật → Boss đăng nhập phải nhập mã 6 số gửi email; Staff không bị ảnh hưởng', async () => {
      const get = await request(app).get(`${URL}/security-policy`).set(...auth(BOSS));
      assert.deepEqual(get.body.data, { bossTwoFactorRequired: false });
      assert.equal((await login('boss@diemhen.vn', 'Boss@1234')).status, 200);

      // Nhiều quán: chính sách áp dụng cho mọi quán -> chủ quán không tự đổi được, chỉ Admin hệ thống
      const byBoss = await request(app).patch(`${URL}/security-policy`).set(...auth(BOSS)).send({ bossTwoFactorRequired: true });
      assert.equal(byBoss.status, 403);
      const ADMIN = `Bearer ${signToken({ role: 'ADMIN' })}`;
      const on = await request(app).patch(`${URL}/security-policy`).set(...auth(ADMIN)).send({ bossTwoFactorRequired: true });
      assert.equal(on.body.data.bossTwoFactorRequired, true);
      assert.equal(await AuditLog.countDocuments({ action: 'SECURITY_POLICY_UPDATE' }), 1);
      const list = await request(app).get(URL).set(...auth(BOSS));
      assert.equal(list.body.meta.securityPolicy.bossTwoFactorRequired, true);

      outbox.length = 0;
      const step1 = await login('boss@diemhen.vn', 'Boss@1234');
      assert.equal(step1.status, 409);
      assert.equal(step1.body.error.details[0].reason, 'TWO_FACTOR_REQUIRED');
      assert.equal(step1.body.data, undefined);
      const code = outbox.at(-1).text.match(/\b(\d{6})\b/)[1];

      const wrong = await request(app).post('/api/v1/auth/login/2fa').send({ email: 'boss@diemhen.vn', code: code === '000000' ? '111111' : '000000' });
      assert.equal(wrong.status, 400);
      const ok = await request(app).post('/api/v1/auth/login/2fa').send({ email: 'boss@diemhen.vn', code });
      assert.equal(ok.status, 200);
      assert.ok(ok.body.data.accessToken);
      const reuse = await request(app).post('/api/v1/auth/login/2fa').send({ email: 'boss@diemhen.vn', code });
      assert.equal(reuse.status, 400);

      // Staff vẫn đăng nhập 1 bước
      const s = staffBody();
      await create(s);
      assert.equal((await login(s.email, s.tempPassword)).status, 200);
    });

    it('Staff không đổi được chính sách (403)', async () => {
      const res = await request(app)
        .patch(`${URL}/security-policy`)
        .set('Authorization', `Bearer ${signToken({ role: 'STAFF' })}`)
        .send({ bossTwoFactorRequired: true });
      assert.equal(res.status, 403);
    });
  });

  // ---------------- Phân quyền truy cập API ----------------
  describe('TC-M32-19: phân quyền truy cập', () => {
    it('không token → 401; Staff / Customer → 403 ở mọi endpoint', async () => {
      assert.equal((await request(app).get(URL)).status, 401);
      const staff = `Bearer ${signToken({ role: 'STAFF' })}`;
      const customer = `Bearer ${signToken({ role: 'CUSTOMER' })}`;
      for (const t of [staff, customer]) {
        assert.equal((await request(app).get(URL).set(...auth(t))).status, 403);
        assert.equal((await create(staffBody(), t)).status, 403);
        assert.equal((await request(app).patch(`${URL}/${boss._id}/status`).set(...auth(t)).send({ status: 'LOCKED', reason: 'abc' })).status, 403);
      }
      assert.ok((await request(app).get(URL).set(...auth(BOSS))).headers['x-request-id']);
    });

    it('Staff được Boss cấp user.manage? → không thể (quyền CHỈ BOSS), nên vẫn 403', async () => {
      const s = await staffWithToken();
      const cur = (await request(app).get(`${URL}/${s.id}`).set(...auth(BOSS))).body.data.permissions;
      const res = await request(app).patch(`${URL}/${s.id}/permissions`).set(...auth(BOSS)).send({ permissions: [...cur, 'user.manage'] });
      assert.equal(res.status, 400);
      assert.equal((await request(app).get(URL).set(...auth(s.token))).status, 403);
    });
  });
});
