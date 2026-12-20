import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB } from './setup.js';
import app from '../src/app.js';
import { outbox } from '../src/utils/mailer.js';
import { User } from '../src/models/User.js';
import { Session } from '../src/models/Session.js';
import { VerificationCode } from '../src/models/VerificationCode.js';
import { AuditLog } from '../src/models/AuditLog.js';

// UC-06: Quên và đặt lại mật khẩu bằng mã 6 số gửi qua Gmail
const EMAIL = 'nguyenvana@gmail.com';
const OLD_PASSWORD = 'Matkhau1!';
const NEW_PASSWORD = 'Matkhaumoi2@';

const forgot = (email = EMAIL) => request(app).post('/api/v1/auth/forgot-password').send({ email });
const reset = (body) =>
  request(app)
    .post('/api/v1/auth/reset-password')
    .send({ email: EMAIL, newPassword: NEW_PASSWORD, ...body });
const login = (password, email = EMAIL) => request(app).post('/api/v1/auth/login').send({ email, password });

// Mã trong email cuối cùng gửi tới địa chỉ này, theo tiêu đề
const lastCode = (subject = /đặt lại mật khẩu/, to = EMAIL) => {
  const mail = outbox.filter((m) => m.to === to && subject.test(m.subject)).at(-1);
  return mail?.text.match(/\b(\d{6})\b/)[1];
};
const wrongCode = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
const resetMails = () => outbox.filter((m) => /đặt lại mật khẩu/.test(m.subject));
// Giả lập đã qua 60 giây chờ gửi lại
const skipCooldown = () =>
  VerificationCode.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 61_000) } });

// Tạo tài khoản ACTIVE đúng luồng thật: đăng ký → mã xác thực → verify
async function createActiveUser(email = EMAIL, phone = '0912345678') {
  await request(app)
    .post('/api/v1/auth/register')
    .send({ fullName: 'Nguyễn Văn A', email, phone, password: OLD_PASSWORD, acceptTerms: true });
  const res = await request(app)
    .post('/api/v1/auth/verify-email')
    .send({ email, code: lastCode(/xác thực/, email) });
  assert.equal(res.status, 200);
  return res.body.data; // AuthTokens
}

describe('POST /api/v1/auth/forgot-password (UC-06)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  it('200: tài khoản ACTIVE -> gửi mã 6 số về Gmail, mã chỉ lưu dạng hash', async () => {
    await createActiveUser();
    const res = await forgot('  NguyenVanA@Gmail.com ');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, {
      message: 'Nếu email đã đăng ký, mã đặt lại mật khẩu đã được gửi',
      codeExpiresIn: 600,
      resendAfter: 60,
    });
    assert.equal(resetMails().length, 1);
    const code = lastCode();
    assert.match(code, /^\d{6}$/);
    const record = await VerificationCode.findOne({ purpose: 'PASSWORD_RESET' });
    assert.notEqual(record.codeHash, code);
    assert.ok(record.expiresAt - Date.now() > 9 * 60e3); // ~10 phút
  });

  it('email không tồn tại -> vẫn 200 cùng nội dung, không gửi mail (không lộ thông tin)', async () => {
    await createActiveUser();
    const known = await forgot();
    outbox.length = 0;
    const unknown = await forgot('khongco@gmail.com');
    assert.equal(unknown.status, 200);
    assert.deepEqual(unknown.body.data, known.body.data);
    assert.equal(resetMails().length, 0);
  });

  it('tài khoản chưa xác thực email (PENDING_VERIFICATION) -> 200, không gửi mã đặt lại', async () => {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ fullName: 'Nguyễn Văn A', email: EMAIL, phone: '0912345678', password: OLD_PASSWORD, acceptTerms: true });
    const res = await forgot();
    assert.equal(res.status, 200);
    assert.equal(resetMails().length, 0);
  });

  it('tài khoản bị khoá (LOCKED) -> 200, không gửi mã', async () => {
    await createActiveUser();
    await User.updateOne({ email: EMAIL }, { $set: { status: 'LOCKED' } });
    const res = await forgot();
    assert.equal(res.status, 200);
    assert.equal(resetMails().length, 0);
  });

  it('bấm lại trong 60 giây -> vẫn 200 nhưng không gửi thêm; sau 60 giây gửi mã mới, mã cũ hết hiệu lực', async () => {
    await createActiveUser();
    await forgot();
    const firstCode = lastCode();
    const again = await forgot();
    assert.equal(again.status, 200);
    assert.equal(resetMails().length, 1);

    await skipCooldown();
    await forgot();
    assert.equal(resetMails().length, 2);
    assert.equal(await VerificationCode.countDocuments({ purpose: 'PASSWORD_RESET' }), 1);
    if (firstCode !== lastCode()) {
      assert.equal((await reset({ code: firstCode })).status, 400);
    }
  });

  it('400 VALIDATION_ERROR: email sai định dạng', async () => {
    const res = await forgot('khong-phai-email');
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'body.email');
  });
});

describe('POST /api/v1/auth/reset-password (UC-06)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  it('200: mã đúng -> đổi mật khẩu, thu hồi mọi phiên, ghi audit log, mật khẩu cũ không dùng được', async () => {
    const tokens = await createActiveUser();
    await login(OLD_PASSWORD); // phiên thứ 2
    await forgot();

    const res = await reset({ code: lastCode() });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.message, 'Đặt lại mật khẩu thành công, vui lòng đăng nhập lại');
    assert.equal(res.body.data.accessToken, undefined); // không cấp token

    assert.equal((await login(OLD_PASSWORD)).status, 401);
    assert.equal((await login(NEW_PASSWORD)).status, 200);

    // 2 phiên cũ đều bị thu hồi -> refresh token cũ không dùng được
    const user = await User.findOne({ email: EMAIL });
    const revokedOld = await Session.countDocuments({ userId: user._id, revokedAt: { $ne: null } });
    assert.ok(revokedOld >= 2);
    const refreshOld = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: tokens.refreshToken });
    assert.equal(refreshOld.status, 401);

    assert.ok(user.passwordChangedAt instanceof Date);
    const log = await AuditLog.findOne({ action: 'USER_PASSWORD_RESET' }).lean();
    assert.ok(log);
    assert.equal(log.after.revokedSessions, 2);
    const logText = JSON.stringify(log);
    assert.ok(!logText.includes(EMAIL) && !logText.includes(NEW_PASSWORD)); // không lưu dữ liệu nhạy cảm
  });

  it('gỡ tạm khoá do đăng nhập sai 5 lần', async () => {
    await createActiveUser();
    for (let i = 0; i < 5; i += 1) await login('SaiMatKhau1!');
    assert.equal((await login(OLD_PASSWORD)).status, 423);

    await forgot();
    assert.equal((await reset({ code: lastCode() })).status, 200);
    assert.equal((await login(NEW_PASSWORD)).status, 200);
  });

  it('400 VALIDATION_ERROR: mã sai -> báo số lần thử còn lại, mật khẩu không đổi', async () => {
    await createActiveUser();
    await forgot();
    const res = await reset({ code: wrongCode(lastCode()) });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'body.code');
    assert.equal(res.body.error.details[0].remainingAttempts, 4);
    assert.equal((await login(OLD_PASSWORD)).status, 200);
  });

  it('429 RATE_LIMITED: sai 5 lần -> mã bị vô hiệu kể cả khi nhập đúng sau đó', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    for (let i = 0; i < 4; i += 1) assert.equal((await reset({ code: wrongCode(code) })).status, 400);
    assert.equal((await reset({ code: wrongCode(code) })).status, 429);
    const correct = await reset({ code });
    assert.equal(correct.status, 429);
    assert.equal(correct.body.error.code, 'RATE_LIMITED');
  });

  it('đoán mã song song cũng không vượt quá 5 lần thử', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    await Promise.all(Array.from({ length: 10 }, () => reset({ code: wrongCode(code) })));
    const record = await VerificationCode.findOne({ purpose: 'PASSWORD_RESET' });
    assert.ok(record.attempts <= 5);
  });

  it('400 VALIDATION_ERROR: mã hết hạn (quá 10 phút)', async () => {
    await createActiveUser();
    await forgot();
    await VerificationCode.updateMany({ purpose: 'PASSWORD_RESET' }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await reset({ code: lastCode() });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /hết hạn/);
  });

  it('400 VALIDATION_ERROR: email không có mã / không tồn tại -> cùng thông báo hết hạn', async () => {
    const res = await reset({ email: 'khongco@gmail.com', code: '123456' });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /hết hạn hoặc không tồn tại/);
  });

  it('mã xác thực email (EMAIL_VERIFY) không dùng để đặt lại mật khẩu được', async () => {
    await request(app)
      .post('/api/v1/auth/register')
      .send({ fullName: 'Nguyễn Văn A', email: EMAIL, phone: '0912345678', password: OLD_PASSWORD, acceptTerms: true });
    const res = await reset({ code: lastCode(/xác thực/) });
    assert.equal(res.status, 400);
  });

  it('mã đã dùng không dùng lại được', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    assert.equal((await reset({ code })).status, 200);
    assert.equal((await reset({ code, newPassword: 'Matkhauthu3#' })).status, 400);
    assert.equal((await login(NEW_PASSWORD)).status, 200);
  });

  it('2 request mã đúng cùng lúc -> chỉ 1 request thành công', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    const results = await Promise.all([reset({ code }), reset({ code, newPassword: 'Matkhauthu3#' })]);
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal(await AuditLog.countDocuments({ action: 'USER_PASSWORD_RESET' }), 1);
  });

  for (const [password, message] of [
    ['Abc1!', 'Mật khẩu tối thiểu 8 ký tự'],
    ['matkhau1!', 'Ký tự đầu tiên phải là chữ in hoa'],
    ['Matkhau!!', 'Mật khẩu phải có ít nhất 1 chữ số'],
    ['Matkhau12', 'Mật khẩu phải có ít nhất 1 ký tự đặc biệt'],
  ]) {
    it(`400 VALIDATION_ERROR: mật khẩu mới "${password}" -> ${message}`, async () => {
      const res = await reset({ code: '123456', newPassword: password });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.details.some((d) => d.field === 'body.newPassword' && d.message === message));
    });
  }

  it('400 VALIDATION_ERROR: mã không phải 6 chữ số', async () => {
    const res = await reset({ code: '12ab' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'body.code');
  });
});

describe('POST /api/v1/auth/verify-reset-code (UC-06, kiểm tra mã trước khi nhập mật khẩu mới)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  const verifyCode = (body) => request(app).post('/api/v1/auth/verify-reset-code').send({ email: EMAIL, ...body });

  it('200: mã đúng -> hợp lệ, mã chưa bị dùng, đổi mật khẩu bằng mã đó vẫn được', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    const res = await verifyCode({ code });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, { message: 'Mã xác minh hợp lệ, vui lòng đặt mật khẩu mới' });
    const record = await VerificationCode.findOne({ purpose: 'PASSWORD_RESET' });
    assert.equal(record.usedAt, null);
    assert.equal(record.attempts, 0); // mã đúng không tính là lần sai
    const login0 = await login(OLD_PASSWORD);
    assert.equal(login0.status, 200); // chỉ kiểm tra, chưa đổi mật khẩu

    const done = await reset({ code });
    assert.equal(done.status, 200);
    assert.equal((await login(NEW_PASSWORD)).status, 200);
  });

  it('400 VALIDATION_ERROR: mã sai -> báo số lần thử còn lại (dùng chung giới hạn với reset-password)', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    const res = await verifyCode({ code: wrongCode(code) });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.details[0].field, 'body.code');
    assert.equal(res.body.error.details[0].remainingAttempts, 4);
    const res2 = await reset({ code: wrongCode(code) });
    assert.equal(res2.body.error.details[0].remainingAttempts, 3);
  });

  it('4 lần sai rồi nhập đúng -> verify 200 và reset-password vẫn đổi được (không bị 429)', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    for (let i = 0; i < 4; i++) assert.equal((await verifyCode({ code: wrongCode(code) })).status, 400);
    assert.equal((await verifyCode({ code })).status, 200);
    assert.equal((await reset({ code })).status, 200);
  });

  it('429 RATE_LIMITED: sai 5 lần -> mã bị vô hiệu kể cả khi nhập đúng sau đó', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    for (let i = 0; i < 4; i++) await verifyCode({ code: wrongCode(code) });
    const fifth = await verifyCode({ code: wrongCode(code) });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.body.error.code, 'RATE_LIMITED');
    assert.equal((await verifyCode({ code })).status, 429);
    assert.equal((await reset({ code })).status, 429);
  });

  it('400 VALIDATION_ERROR: mã hết hạn / email không có mã -> thông báo hết hạn, không có remainingAttempts', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    await VerificationCode.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await verifyCode({ code });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /hết hạn/);
    assert.equal(res.body.error.details[0].remainingAttempts, undefined);
    const none = await verifyCode({ email: 'khongco@gmail.com', code });
    assert.equal(none.status, 400);
    assert.match(none.body.error.message, /hết hạn/);
  });

  it('mã đã dùng để đổi mật khẩu thì không kiểm tra lại được', async () => {
    await createActiveUser();
    await forgot();
    const code = lastCode();
    assert.equal((await reset({ code })).status, 200);
    const res = await verifyCode({ code });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /hết hạn/);
  });

  it('400 VALIDATION_ERROR: thiếu email / mã không phải 6 chữ số', async () => {
    const res = await request(app).post('/api/v1/auth/verify-reset-code').send({ code: '12ab' });
    assert.equal(res.status, 400);
    const fields = res.body.error.details.map((d) => d.field);
    assert.ok(fields.includes('body.email'));
    assert.ok(fields.includes('body.code'));
  });
});
