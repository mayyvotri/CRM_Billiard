import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { startTestDB, stopTestDB, clearDB } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';

// UC-02: Đăng nhập + làm mới token
const PASSWORD = 'Matkhau1!';
const login = (email = 'a@gmail.com', password = PASSWORD) =>
  request(app).post('/api/v1/auth/login').send({ email, password });
const refresh = (refreshToken) => request(app).post('/api/v1/auth/refresh').send({ refreshToken });

async function createUser(overrides = {}) {
  return User.create({
    fullName: 'Người Dùng',
    email: 'a@gmail.com',
    phone: '0912345678',
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    role: 'CUSTOMER',
    status: 'ACTIVE',
    ...overrides,
  });
}

describe('POST /api/v1/auth/login – đăng nhập (UC-02)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('200: trả JWT access token (sống 2 giờ) + refresh token, cập nhật lastLoginAt', async () => {
    const user = await createUser();
    const res = await login('  A@Gmail.com ');

    assert.equal(res.status, 200);
    const { data } = res.body;
    assert.equal(data.tokenType, 'Bearer');
    assert.equal(data.expiresIn, 7200);
    assert.equal(data.user.email, 'a@gmail.com');
    assert.ok(!JSON.stringify(res.body).includes('passwordHash'));

    const payload = jwt.verify(data.accessToken, process.env.JWT_ACCESS_SECRET);
    assert.equal(payload.sub, user._id.toString());
    assert.equal(payload.role, 'CUSTOMER');
    assert.equal(payload.exp - payload.iat, 2 * 60 * 60);

    // Refresh token chỉ lưu hash trong DB
    const session = await Session.findOne();
    assert.ok(session);
    assert.ok(!data.refreshToken.includes(session.refreshTokenHash));
    assert.ok((await User.findById(user._id)).lastLoginAt);
  });

  it('access token dùng được để gọi API cần đăng nhập (Staff tạo khách)', async () => {
    await createUser({ role: 'STAFF', staffType: 'COUNTER', email: 'staff@gmail.com' });
    const { body } = await login('staff@gmail.com');
    const res = await request(app)
      .post('/api/v1/customers')
      .set('Authorization', `Bearer ${body.data.accessToken}`)
      .send({ fullName: 'Khách', phone: '0987654321' });
    assert.equal(res.status, 201);
  });

  it('401 UNAUTHENTICATED: sai mật khẩu và sai email trả CÙNG một thông báo', async () => {
    await createUser();
    const wrongPassword = await login('a@gmail.com', 'Saimatkhau1!');
    const wrongEmail = await login('khongco@gmail.com');

    assert.equal(wrongPassword.status, 401);
    assert.equal(wrongEmail.status, 401);
    assert.equal(wrongPassword.body.error.code, 'UNAUTHENTICATED');
    assert.equal(wrongPassword.body.error.message, wrongEmail.body.error.message);
  });

  it('423 ACCOUNT_LOCKED: sai 5 lần liên tiếp -> khoá 15 phút, đúng mật khẩu cũng bị chặn', async () => {
    await createUser();
    for (let i = 0; i < 4; i++) assert.equal((await login('a@gmail.com', 'Sai1!xxxx')).status, 401);

    const fifth = await login('a@gmail.com', 'Sai1!xxxx');
    assert.equal(fifth.status, 423);
    assert.equal(fifth.body.error.code, 'ACCOUNT_LOCKED');
    const lockedUntil = new Date(fifth.body.error.details[0].lockedUntil);
    const minutes = (lockedUntil - Date.now()) / 60000;
    assert.ok(minutes > 14 && minutes <= 15);

    assert.equal((await login()).status, 423);
  });

  it('hết thời gian khoá thì đăng nhập lại được', async () => {
    await createUser({ lockedUntil: new Date(Date.now() - 1000) });
    assert.equal((await login()).status, 200);
  });

  it('đăng nhập đúng sẽ reset bộ đếm sai', async () => {
    await createUser();
    for (let i = 0; i < 3; i++) await login('a@gmail.com', 'Sai1!xxxx');
    await login();
    assert.equal((await User.findOne()).failedLoginCount, 0);
  });

  it('409 INVALID_STATE: email chưa xác thực', async () => {
    await createUser({ status: 'PENDING_VERIFICATION' });
    const res = await login();
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].reason, 'EMAIL_NOT_VERIFIED');
  });

  it('423 ACCOUNT_LOCKED: tài khoản bị Boss khoá (LOCKED)', async () => {
    await createUser({ status: 'LOCKED' });
    const res = await login();
    assert.equal(res.status, 423);
    assert.equal(res.body.error.details[0].reason, 'ACCOUNT_DISABLED');
  });

  it('400 VALIDATION_ERROR: thiếu email/mật khẩu', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({});
    assert.equal(res.status, 400);
  });
});

describe('POST /api/v1/auth/refresh – làm mới token (xoay vòng)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('200: đổi refresh token lấy cặp token mới, token cũ bị thu hồi', async () => {
    await createUser();
    const first = (await login()).body.data;

    const res = await refresh(first.refreshToken);
    assert.equal(res.status, 200);
    assert.notEqual(res.body.data.refreshToken, first.refreshToken);
    assert.equal(res.body.data.expiresIn, 7200);

    const sessions = await Session.find().sort({ createdAt: 1 });
    assert.equal(sessions.length, 2);
    assert.ok(sessions[0].revokedAt);
    assert.equal(sessions[1].revokedAt, null);
    assert.equal(sessions[0].familyId, sessions[1].familyId);
  });

  it('401: dùng lại refresh token cũ -> thu hồi TOÀN BỘ phiên của user', async () => {
    await createUser();
    const first = (await login()).body.data;
    const second = (await refresh(first.refreshToken)).body.data;

    const reuse = await refresh(first.refreshToken);
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.error.details[0].reason, 'TOKEN_REUSED');

    // Token mới nhất cũng bị vô hiệu
    assert.equal((await refresh(second.refreshToken)).status, 401);
    assert.equal(await Session.countDocuments({ revokedAt: null }), 0);
  });

  it('phiên sống 2 ngày kể từ lần đăng nhập; làm mới token giữ nguyên hạn (không kéo dài)', async () => {
    await createUser();
    const before = Date.now();
    const first = (await login()).body.data;
    const exp = new Date(first.refreshExpiresAt).getTime();
    const TWO_DAYS = 2 * 24 * 3600e3;
    assert.ok(exp >= before + TWO_DAYS - 5000 && exp <= Date.now() + TWO_DAYS + 5000, first.refreshExpiresAt);

    const second = (await refresh(first.refreshToken)).body.data;
    const third = (await refresh(second.refreshToken)).body.data;
    assert.equal(second.refreshExpiresAt, first.refreshExpiresAt);
    assert.equal(third.refreshExpiresAt, first.refreshExpiresAt);
    const live = await Session.findOne({ revokedAt: null });
    assert.equal(live.expiresAt.toISOString(), first.refreshExpiresAt);

    // Đăng nhập lại → phiên mới tính lại 2 ngày từ lúc đó
    await Session.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await refresh(third.refreshToken)).status, 401);
    const again = (await login()).body.data;
    assert.ok(new Date(again.refreshExpiresAt).getTime() > Date.now() + TWO_DAYS - 5000);
  });

  it('2 request refresh cùng token đồng thời -> chỉ 1 thành công', async () => {
    await createUser();
    const { refreshToken } = (await login()).body.data;
    const results = await Promise.all([refresh(refreshToken), refresh(refreshToken)]);
    assert.equal(results.filter((r) => r.status === 200).length, 1);
  });

  it('401: refresh token sai / giả mạo', async () => {
    await createUser();
    const { refreshToken } = (await login()).body.data;
    const [id] = refreshToken.split('.');
    assert.equal((await refresh(`${id}.chuoi-gia-mao`)).status, 401);
    assert.equal((await refresh('abc')).status, 401);
  });

  it('401: refresh token hết hạn', async () => {
    await createUser();
    const { refreshToken } = (await login()).body.data;
    await Session.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await refresh(refreshToken);
    assert.equal(res.status, 401);
    assert.equal(res.body.error.details[0].reason, 'TOKEN_EXPIRED');
  });

  it('401: user bị khoá sau khi đăng nhập thì không refresh được', async () => {
    await createUser();
    const { refreshToken } = (await login()).body.data;
    await User.updateMany({}, { $set: { status: 'LOCKED' } });
    assert.equal((await refresh(refreshToken)).status, 401);
  });
});
