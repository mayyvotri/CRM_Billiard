import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { outbox } from '../src/utils/mailer.js';
import { User } from '../src/models/User.js';
import { Customer } from '../src/models/Customer.js';
import { VerificationCode } from '../src/models/VerificationCode.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Consent } from '../src/models/Consent.js';

// UC-01: Đăng ký bằng email + xác thực mã
const valid = () => ({
  fullName: 'Nguyễn Văn A',
  email: 'NguyenVanA@Gmail.com ',
  phone: '0912345678',
  password: 'Matkhau1!',
  acceptTerms: true, // UC-65: bắt buộc
});
const register = (body = valid()) => request(app).post('/api/v1/auth/register').send(body);
const verify = (code, email = 'nguyenvana@gmail.com') =>
  request(app).post('/api/v1/auth/verify-email').send({ email, code });
// Lấy mã 6 số từ email cuối cùng gửi tới địa chỉ này
const lastCode = (to = 'nguyenvana@gmail.com') => {
  const mail = outbox.filter((m) => m.to === to).at(-1);
  return mail?.text.match(/\b(\d{6})\b/)[1];
};
const wrongCode = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

describe('POST /api/v1/auth/register – đăng ký (UC-01)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  it('201: tạo user PENDING_VERIFICATION, mật khẩu được hash + salt, gửi mã 6 số qua email', async () => {
    const res = await register();

    assert.equal(res.status, 201);
    assert.equal(res.body.data.email, 'nguyenvana@gmail.com'); // email chuẩn hoá chữ thường
    assert.equal(res.body.data.codeExpiresIn, 600);
    assert.equal(res.body.data.accessToken, undefined); // chưa xác thực -> chưa cấp token

    const user = await User.findOne({ email: 'nguyenvana@gmail.com' }).select('+passwordHash');
    assert.equal(user.status, 'PENDING_VERIFICATION');
    assert.equal(user.role, 'CUSTOMER');
    assert.notEqual(user.passwordHash, 'Matkhau1!');
    assert.match(user.passwordHash, /^\$2[aby]\$\d{2}\$/); // định dạng bcrypt (có salt bên trong)
    assert.ok(await bcrypt.compare('Matkhau1!', user.passwordHash));

    assert.equal(outbox.length, 1);
    assert.match(lastCode(), /^\d{6}$/);
    // Mã chỉ lưu dạng hash
    const record = await VerificationCode.findOne({ target: 'nguyenvana@gmail.com' });
    assert.notEqual(record.codeHash, lastCode());
    assert.equal(await Customer.countDocuments(), 0); // Customer chỉ tạo sau khi xác thực
  });

  it('cùng 1 mật khẩu nhưng 2 user có hash khác nhau (salt riêng)', async () => {
    await register();
    await register({ ...valid(), email: 'b@gmail.com', phone: '0987654321' });
    const users = await User.find().select('+passwordHash');
    assert.notEqual(users[0].passwordHash, users[1].passwordHash);
  });

  it('không trả passwordHash trong bất kỳ response nào', async () => {
    const res = await register();
    assert.ok(!JSON.stringify(res.body).includes('passwordHash'));
  });

  // ---- Quy tắc mật khẩu ----
  const passwordCases = [
    ['Ab1!xyz', 'Mật khẩu tối thiểu 8 ký tự'],
    ['matkhau1!', 'Ký tự đầu tiên phải là chữ in hoa'],
    ['1Matkhau!', 'Ký tự đầu tiên phải là chữ in hoa'],
    ['Matkhaumot!', 'Mật khẩu phải có ít nhất 1 chữ số'],
    ['Matkhau12', 'Mật khẩu phải có ít nhất 1 ký tự đặc biệt'],
  ];
  for (const [password, message] of passwordCases) {
    it(`400 VALIDATION_ERROR: mật khẩu "${password}" -> ${message}`, async () => {
      const res = await register({ ...valid(), password });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      const messages = res.body.error.details.filter((d) => d.field === 'body.password').map((d) => d.message);
      assert.ok(messages.includes(message), `nhận được: ${messages}`);
    });
  }

  it('mật khẩu đúng 8 ký tự hợp lệ được chấp nhận (Abcdef1!)', async () => {
    const res = await register({ ...valid(), password: 'Abcdef1!' });
    assert.equal(res.status, 201);
  });

  it('400 VALIDATION_ERROR: email sai, thiếu họ tên, SĐT sai', async () => {
    const res = await register({ email: 'khong-phai-email', phone: '123', password: 'Matkhau1!', acceptTerms: true });
    assert.equal(res.status, 400);
    const fields = [...new Set(res.body.error.details.map((d) => d.field))].sort();
    assert.deepEqual(fields, ['body.email', 'body.fullName', 'body.phone']);
  });

  // ---- Trùng dữ liệu ----
  it('409 DUPLICATE: email đã xác thực', async () => {
    await register();
    await verify(lastCode());
    const res = await register({ ...valid(), phone: '0999999999' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'DUPLICATE');
    assert.equal(res.body.error.details[0].reason, 'EMAIL_TAKEN');
  });

  it('409 DUPLICATE: SĐT đã thuộc tài khoản khác', async () => {
    await register();
    await verify(lastCode());
    const res = await register({ ...valid(), email: 'khac@gmail.com' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].reason, 'PHONE_TAKEN');
  });

  it('409 DUPLICATE: SĐT có hồ sơ tạo tại quầy -> không tự gắn, yêu cầu kích hoạt tại quầy', async () => {
    await request(app)
      .post('/api/v1/customers')
      .set('Authorization', `Bearer ${signToken({ role: 'STAFF' })}`)
      .send({ fullName: 'Khách quầy', phone: '0912345678' });

    const res = await register();
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].reason, 'PHONE_HAS_COUNTER_PROFILE');
    assert.equal(await User.countDocuments(), 0);
  });

  it('đăng ký lại email chưa xác thực (sau 60 giây) -> cập nhật thông tin, mã cũ hết hiệu lực', async () => {
    await register();
    const oldCode = lastCode();
    // Giả lập đã qua 60 giây cooldown
    await VerificationCode.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 61_000) } });

    const res = await register({ ...valid(), fullName: 'Tên Mới', password: 'Matkhaumoi2@' });
    assert.equal(res.status, 201);
    assert.equal(await User.countDocuments(), 1);
    assert.equal((await User.findOne()).fullName, 'Tên Mới');
    assert.equal(await VerificationCode.countDocuments(), 1);
    if (oldCode !== lastCode()) {
      assert.equal((await verify(oldCode)).status, 400);
    }
  });

  it('429 RATE_LIMITED: đăng ký lại / gửi lại mã trong vòng 60 giây', async () => {
    await register();
    const again = await register();
    assert.equal(again.status, 429);
    assert.ok(again.body.error.details[0].retryAfter > 0);

    const resend = await request(app).post('/api/v1/auth/resend-code').send({ email: 'nguyenvana@gmail.com' });
    assert.equal(resend.status, 429);
  });

  it('2 request đăng ký đồng thời cùng email -> chỉ 1 user', async () => {
    const results = await Promise.all([register(), register(), register()]);
    assert.ok(results.some((r) => r.status === 201));
    assert.ok(results.every((r) => [201, 409, 429].includes(r.status)));
    assert.equal(await User.countDocuments(), 1);
  });
});

describe('POST /api/v1/auth/verify-email – xác thực mã (UC-01)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  it('200: mã đúng -> user ACTIVE, tạo Customer, ghi audit log, trả access + refresh token', async () => {
    await register();
    const res = await verify(lastCode());

    assert.equal(res.status, 200);
    const { data } = res.body;
    assert.equal(data.tokenType, 'Bearer');
    assert.ok(data.accessToken);
    assert.ok(data.refreshToken);
    assert.equal(data.expiresIn, 7200); // 2 giờ
    assert.equal(data.user.role, 'CUSTOMER');
    assert.equal(data.user.customerCode, 'KH000001');

    const user = await User.findOne();
    assert.equal(user.status, 'ACTIVE');
    assert.ok(user.emailVerifiedAt);

    const customer = await Customer.findOne();
    assert.equal(String(customer.userId), String(user._id));
    assert.equal(customer.phone, '0912345678');
    assert.equal(customer.pointBalance, 0);

    const log = await AuditLog.findOne({ action: 'USER_REGISTER' });
    assert.ok(log);
    assert.ok(!JSON.stringify(log.after).includes('Matkhau1!'));
  });

  it('400 VALIDATION_ERROR: mã sai -> báo số lần thử còn lại', async () => {
    await register();
    const res = await verify(wrongCode(lastCode()));
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.details[0].remainingAttempts, 4);
    assert.equal((await User.findOne()).status, 'PENDING_VERIFICATION');
  });

  it('429 RATE_LIMITED: sai 5 lần -> mã bị vô hiệu kể cả khi nhập đúng sau đó', async () => {
    await register();
    const code = lastCode();
    for (let i = 0; i < 4; i++) assert.equal((await verify(wrongCode(code))).status, 400);
    assert.equal((await verify(wrongCode(code))).status, 429);
    assert.equal((await verify(code)).status, 429);
  });

  it('đoán mã song song cũng không vượt quá 5 lần thử', async () => {
    await register();
    const code = lastCode();
    await Promise.all(Array.from({ length: 10 }, () => verify(wrongCode(code))));
    const record = await VerificationCode.findOne();
    assert.equal(record.attempts, 5);
  });

  it('400 VALIDATION_ERROR: mã hết hạn (quá 10 phút)', async () => {
    await register();
    await VerificationCode.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await verify(lastCode());
    assert.equal(res.status, 400);
  });

  it('400 VALIDATION_ERROR: mã không phải 6 chữ số', async () => {
    const res = await verify('12ab');
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'body.code');
  });

  it('409 INVALID_STATE: email đã xác thực rồi', async () => {
    await register();
    const code = lastCode();
    await verify(code);
    const res = await verify(code);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INVALID_STATE');
  });

  it('2 request mã đúng cùng lúc -> chỉ tạo 1 Customer', async () => {
    await register();
    const code = lastCode();
    const results = await Promise.all([verify(code), verify(code), verify(code)]);
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal(await Customer.countDocuments(), 1);
  });

  it('resend-code: email không tồn tại vẫn trả 200 (không lộ thông tin)', async () => {
    const res = await request(app).post('/api/v1/auth/resend-code').send({ email: 'khongco@gmail.com' });
    assert.equal(res.status, 200);
    assert.equal(outbox.length, 0);
  });

  it('resend-code: sau 60 giây gửi mã mới, mã mới dùng được', async () => {
    await register();
    await VerificationCode.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 61_000) } });
    const res = await request(app).post('/api/v1/auth/resend-code').send({ email: 'nguyenvana@gmail.com' });
    assert.equal(res.status, 200);
    assert.equal(outbox.length, 2);
    assert.equal((await verify(lastCode())).status, 200);
  });
});

describe('POST /api/v1/auth/register – đồng ý điều khoản (UC-65)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  const consentsOf = async () => {
    const user = await User.findOne({ email: 'nguyenvana@gmail.com' });
    return Consent.find({ userId: user._id }).sort({ type: 1 }).lean();
  };
  // Giả lập đã qua 60 giây cooldown để được đăng ký lại
  const skipCooldown = () =>
    VerificationCode.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 61_000) } });

  it('201: lưu 3 consent bắt buộc (TERMS, PRIVACY, LOYALTY_RULES) theo phiên bản, không có MARKETING', async () => {
    const res = await register();
    assert.equal(res.status, 201);
    const consents = await consentsOf();
    assert.deepEqual(consents.map((c) => c.type), ['LOYALTY_RULES', 'PRIVACY', 'TERMS']);
    for (const c of consents) {
      assert.equal(c.version, '1.0');
      assert.ok(c.acceptedAt instanceof Date);
      assert.equal(c.withdrawnAt, null);
    }
  });

  it('201: marketingOptIn=true -> thêm consent MARKETING', async () => {
    await register({ ...valid(), marketingOptIn: true });
    const marketing = (await consentsOf()).find((c) => c.type === 'MARKETING');
    assert.ok(marketing);
    assert.equal(marketing.withdrawnAt, null);
  });

  for (const [label, body] of [
    ['thiếu acceptTerms', (() => { const { acceptTerms, ...rest } = valid(); return rest; })()],
    ['acceptTerms=false', { ...valid(), acceptTerms: false }],
    ['acceptTerms="true" (chuỗi)', { ...valid(), acceptTerms: 'true' }],
  ]) {
    it(`400 VALIDATION_ERROR: ${label} -> không tạo user, không gửi mail`, async () => {
      const res = await register(body);
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      const detail = res.body.error.details.find((d) => d.field === 'body.acceptTerms');
      assert.ok(detail);
      assert.match(detail.message, /Điều khoản/);
      assert.equal(await User.countDocuments(), 0);
      assert.equal(await Consent.countDocuments(), 0);
      assert.equal(outbox.length, 0);
    });
  }

  it('400 VALIDATION_ERROR: marketingOptIn không phải boolean', async () => {
    const res = await register({ ...valid(), marketingOptIn: 'yes' });
    assert.equal(res.status, 400);
    assert.ok(res.body.error.details.some((d) => d.field === 'body.marketingOptIn'));
  });

  it('đăng ký lại (chưa xác thực): giữ acceptedAt cũ, không tạo bản ghi trùng', async () => {
    await register();
    const before = await consentsOf();
    await skipCooldown();
    const res = await register({ ...valid(), fullName: 'Tên Mới' });
    assert.equal(res.status, 201);
    const afterRe = await consentsOf();
    assert.equal(afterRe.length, 3);
    assert.deepEqual(
      afterRe.map((c) => c.acceptedAt.getTime()),
      before.map((c) => c.acceptedAt.getTime()),
    );
  });

  it('đăng ký lại bỏ tick marketing -> đặt withdrawnAt (không xoá); tick lại -> hiệu lực lại', async () => {
    await register({ ...valid(), marketingOptIn: true });
    await skipCooldown();
    await register({ ...valid(), marketingOptIn: false });
    let marketing = (await consentsOf()).filter((c) => c.type === 'MARKETING');
    assert.equal(marketing.length, 1);
    assert.ok(marketing[0].withdrawnAt instanceof Date);

    await skipCooldown();
    await register({ ...valid(), marketingOptIn: true });
    marketing = (await consentsOf()).filter((c) => c.type === 'MARKETING');
    assert.equal(marketing.length, 1);
    assert.equal(marketing[0].withdrawnAt, null);
  });

  it('409 (email đã xác thực) -> không ghi thêm consent', async () => {
    await register();
    await verify(lastCode());
    const count = await Consent.countDocuments();
    const res = await register({ ...valid(), phone: '0999999999', marketingOptIn: true });
    assert.equal(res.status, 409);
    assert.equal(await Consent.countDocuments(), count);
  });

  it('2 request đăng ký đồng thời -> chỉ 1 user và đúng 3 consent', async () => {
    const results = await Promise.all([register(), register(), register()]);
    assert.ok(results.some((r) => r.status === 201));
    assert.equal(await User.countDocuments(), 1);
    assert.equal(await Consent.countDocuments(), 3);
  });
});
