import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { outbox } from '../src/utils/mailer.js';
import { setGoogleVerifierForTest } from '../src/utils/googleAuth.js';
import { User } from '../src/models/User.js';
import { Customer } from '../src/models/Customer.js';
import { Consent } from '../src/models/Consent.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { VerificationCode } from '../src/models/VerificationCode.js';

// UC-03: Đăng ký/đăng nhập bằng Google.
// Không có token Google thật trong test: thay hàm xác minh bằng bảng token giả -> profile.
process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';

const PROFILES = {
  'tok-a': { sub: 'google-sub-a', email: 'NguyenVanA@gmail.com', emailVerified: true, name: 'Nguyễn Văn A' },
  'tok-a-other-sub': { sub: 'google-sub-zzz', email: 'nguyenvana@gmail.com', emailVerified: true, name: 'Kẻ Khác' },
  'tok-b': { sub: 'google-sub-b', email: 'tranthib@gmail.com', emailVerified: true, name: 'Trần Thị B' },
  'tok-workspace': { sub: 'google-sub-w', email: 'nhanvien@diemhen.vn', emailVerified: true, name: 'Nhân Viên' },
  'tok-unverified': { sub: 'google-sub-u', email: 'chuaxacminh@gmail.com', emailVerified: false, name: 'U' },
};
setGoogleVerifierForTest(async (token) => {
  const profile = PROFILES[token];
  if (!profile) throw new Error('Wrong number of segments in token');
  return profile;
});

const google = (body) => request(app).post('/api/v1/auth/google').send(body);
const newProfile = (credential = 'tok-a', extra = {}) =>
  google({ credential, phone: '0912345678', acceptTerms: true, ...extra });
const login = (email, password) => request(app).post('/api/v1/auth/login').send({ email, password });

const lastCode = (to) => outbox.filter((m) => m.to === to).at(-1)?.text.match(/\b(\d{6})\b/)[1];
async function registerEmail(email = 'nguyenvana@gmail.com', phone = '0912345678', { verify = true } = {}) {
  await request(app)
    .post('/api/v1/auth/register')
    .send({ fullName: 'Nguyễn Văn A', email, phone, password: 'Matkhau1!', acceptTerms: true });
  if (verify) {
    await request(app).post('/api/v1/auth/verify-email').send({ email, code: lastCode(email) });
  }
}

describe('POST /api/v1/auth/google (UC-03)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  // ---- Tạo tài khoản mới ----
  it('200: email mới chỉ cần credential -> tạo ngay User + Customer chưa có SĐT, ghi consents bắt buộc, cấp token', async () => {
    const res = await google({ credential: 'tok-a' });
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.isNewUser, true);
    const data = res.body.data;
    assert.ok(data.accessToken && data.refreshToken);
    assert.equal(data.user.email, 'nguyenvana@gmail.com');
    assert.equal(data.user.fullName, 'Nguyễn Văn A');
    assert.equal(data.user.phone, null);
    assert.equal(data.user.role, 'CUSTOMER');
    assert.match(data.user.customerCode, /^KH\d{6}$/);

    const user = await User.findOne({ email: 'nguyenvana@gmail.com' }).lean();
    assert.equal(user.status, 'ACTIVE');
    assert.equal(user.phone, null);
    const customer = await Customer.findOne({ userId: user._id }).lean();
    assert.equal(customer.phone, null);
    assert.equal(customer.status, 'ACTIVE');
    // Bấm "Tiếp tục với Google" = đồng ý điều khoản (chú thích dưới nút); không tự đăng ký nhận khuyến mãi
    assert.deepEqual((await Consent.find({ userId: user._id })).map((c) => c.type).sort(), ['LOYALTY_RULES', 'PRIVACY', 'TERMS']);
    const log = await AuditLog.findOne({ action: 'USER_REGISTER' }).lean();
    assert.equal(log.after.hasPhone, false);
    assert.ok(!JSON.stringify(log).includes('nguyenvana@gmail.com'));
  });

  it('nhiều khách Google chưa có SĐT trong cùng quán -> đều tạo được (unique SĐT chỉ xét hồ sơ có số)', async () => {
    await Customer.init(); // đảm bảo index unique {storeId, phone} đã dựng
    const a = await google({ credential: 'tok-a' });
    const b = await google({ credential: 'tok-b' });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(await Customer.countDocuments({ phone: null }), 2);
  });

  it('200: email mới + SĐT + đồng ý -> tạo User ACTIVE (không mật khẩu) + Customer + consents + audit, cấp token', async () => {
    const res = await newProfile('tok-a', { phone: '+84 912 345 678', marketingOptIn: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.isNewUser, true);
    const data = res.body.data;
    assert.equal(data.tokenType, 'Bearer');
    assert.equal(data.expiresIn, 7200);
    assert.ok(data.refreshToken);
    assert.equal(data.user.email, 'nguyenvana@gmail.com');
    assert.equal(data.user.fullName, 'Nguyễn Văn A');
    assert.equal(data.user.phone, '0912345678'); // SĐT đã chuẩn hoá
    assert.equal(data.user.role, 'CUSTOMER');
    assert.match(data.user.customerCode, /^KH\d{6}$/);

    const payload = jwt.verify(data.accessToken, process.env.JWT_ACCESS_SECRET);
    assert.equal(payload.customerId, data.user.customerId);

    const user = await User.findOne({ email: 'nguyenvana@gmail.com' }).select('+passwordHash').lean();
    assert.equal(user.status, 'ACTIVE');
    assert.ok(user.emailVerifiedAt);
    assert.equal(user.passwordHash, null);
    assert.deepEqual(user.authProviders, [{ provider: 'google', providerId: 'google-sub-a' }]);

    const customer = await Customer.findOne({ userId: user._id });
    assert.equal(customer.pointBalance, 0);
    assert.deepEqual((await Consent.find({ userId: user._id })).map((c) => c.type).sort(), [
      'LOYALTY_RULES',
      'MARKETING',
      'PRIVACY',
      'TERMS',
    ]);
    const log = await AuditLog.findOne({ action: 'USER_REGISTER' }).lean();
    assert.equal(log.after.provider, 'google');
    assert.ok(!JSON.stringify(log).includes('nguyenvana@gmail.com')); // không lưu email
  });

  it('lần sau đăng nhập lại bằng Google -> cùng user, isNewUser=false, không tạo thêm', async () => {
    await newProfile();
    const res = await google({ credential: 'tok-a' });
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.isNewUser, false);
    assert.equal(await User.countDocuments(), 1);
    assert.equal(await Customer.countDocuments(), 1);
  });

  it('tài khoản tạo bằng Google: đăng nhập bằng mật khẩu bị từ chối 401 (không lỗi 500)', async () => {
    await newProfile();
    const res = await login('nguyenvana@gmail.com', 'Matkhau1!');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHENTICATED');
  });

  it('tài khoản tạo bằng Google đặt mật khẩu qua "Quên mật khẩu" rồi đăng nhập bằng mật khẩu được', async () => {
    await newProfile();
    await request(app).post('/api/v1/auth/forgot-password').send({ email: 'nguyenvana@gmail.com' });
    const code = lastCode('nguyenvana@gmail.com');
    const reset = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ email: 'nguyenvana@gmail.com', code, newPassword: 'Matkhaumoi2@' });
    assert.equal(reset.status, 200);
    assert.equal((await login('nguyenvana@gmail.com', 'Matkhaumoi2@')).status, 200);
  });

  // ---- Liên kết tài khoản đã đăng ký bằng Gmail + OTP ----
  it('email @gmail.com đã đăng ký + xác thực OTP -> tự liên kết Google, giữ nguyên Customer/điểm', async () => {
    await registerEmail();
    const before = await Customer.findOne();
    await Customer.updateOne({ _id: before._id }, { $set: { pointBalance: 150 } });

    const res = await google({ credential: 'tok-a' }); // không cần SĐT
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.isNewUser, false);
    assert.equal(res.body.data.user.customerId, before._id.toString());
    assert.equal(await Customer.countDocuments(), 1);
    assert.equal((await Customer.findById(before._id)).pointBalance, 150);

    const user = await User.findOne().lean();
    assert.deepEqual(user.authProviders, [{ provider: 'google', providerId: 'google-sub-a' }]);
    assert.ok(await AuditLog.findOne({ action: 'USER_GOOGLE_LINK' }));
    // Vẫn đăng nhập được bằng mật khẩu cũ
    assert.equal((await login('nguyenvana@gmail.com', 'Matkhau1!')).status, 200);
  });

  it('email @gmail.com đã đăng ký nhưng CHƯA nhập OTP -> Google xác minh thay OTP: kích hoạt, tạo Customer', async () => {
    await registerEmail('nguyenvana@gmail.com', '0912345678', { verify: false });
    const res = await google({ credential: 'tok-a' });
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.isNewUser, true);

    const user = await User.findOne().lean();
    assert.equal(user.status, 'ACTIVE');
    assert.ok(user.emailVerifiedAt);
    const customer = await Customer.findOne({ userId: user._id });
    assert.equal(customer.phone, '0912345678'); // SĐT lúc đăng ký
    assert.equal(await VerificationCode.countDocuments({ purpose: 'EMAIL_VERIFY', usedAt: null }), 0);
    assert.ok(await AuditLog.findOne({ action: 'USER_REGISTER' }));
  });

  it('409 DUPLICATE EMAIL_TAKEN: email không phải @gmail.com đã có tài khoản -> không tự liên kết', async () => {
    await registerEmail('nhanvien@diemhen.vn', '0987654321');
    const res = await google({ credential: 'tok-workspace' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'DUPLICATE');
    assert.equal(res.body.error.details[0].reason, 'EMAIL_TAKEN');
    assert.deepEqual((await User.findOne().lean()).authProviders, []);
  });

  it('409 DUPLICATE GOOGLE_ACCOUNT_CONFLICT: email đã gắn một tài khoản Google khác', async () => {
    await newProfile('tok-a');
    const res = await google({ credential: 'tok-a-other-sub' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].reason, 'GOOGLE_ACCOUNT_CONFLICT');
  });

  // ---- Token / trạng thái ----
  it('401 GOOGLE_TOKEN_INVALID: token giả / hết hạn', async () => {
    const res = await google({ credential: 'token-gia' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHENTICATED');
    assert.equal(res.body.error.details[0].reason, 'GOOGLE_TOKEN_INVALID');
  });

  it('401 GOOGLE_EMAIL_NOT_VERIFIED: Google báo email chưa xác minh', async () => {
    const res = await newProfile('tok-unverified');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.details[0].reason, 'GOOGLE_EMAIL_NOT_VERIFIED');
    assert.equal(await User.countDocuments(), 0);
  });

  it('423 ACCOUNT_LOCKED ACCOUNT_DISABLED: tài khoản Google đã liên kết bị khoá', async () => {
    await newProfile();
    await User.updateOne({}, { $set: { status: 'LOCKED' } });
    const res = await google({ credential: 'tok-a' });
    assert.equal(res.status, 423);
    assert.equal(res.body.error.details[0].reason, 'ACCOUNT_DISABLED');
  });

  it('423 ACCOUNT_DISABLED: email @gmail.com đã có tài khoản bị khoá -> không liên kết', async () => {
    await registerEmail();
    await User.updateOne({}, { $set: { status: 'LOCKED' } });
    const res = await google({ credential: 'tok-a' });
    assert.equal(res.status, 423);
  });

  it('đăng nhập Google được cả khi đang tạm khoá do sai mật khẩu 5 lần', async () => {
    await registerEmail();
    for (let i = 0; i < 5; i += 1) await login('nguyenvana@gmail.com', 'SaiMatKhau1!');
    assert.equal((await login('nguyenvana@gmail.com', 'Matkhau1!')).status, 423);
    assert.equal((await google({ credential: 'tok-a' })).status, 200);
  });

  // ---- SĐT ----
  it('409 DUPLICATE PHONE_TAKEN: SĐT đã thuộc tài khoản khác', async () => {
    await registerEmail('khac@gmail.com', '0912345678');
    const res = await newProfile('tok-b');
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].reason, 'PHONE_TAKEN');
    assert.equal(await User.countDocuments({ email: 'tranthib@gmail.com' }), 0);
  });

  it('409 DUPLICATE PHONE_HAS_COUNTER_PROFILE: SĐT có hồ sơ tạo tại quầy', async () => {
    await request(app)
      .post('/api/v1/customers')
      .set('Authorization', `Bearer ${signToken({ role: 'STAFF' })}`)
      .send({ fullName: 'Khách quầy', phone: '0912345678' });
    const res = await newProfile('tok-b');
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].reason, 'PHONE_HAS_COUNTER_PROFILE');
  });

  // ---- Validation ----
  it('400 VALIDATION_ERROR: thiếu credential', async () => {
    const res = await google({});
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'body.credential');
  });

  it('400 VALIDATION_ERROR: SĐT sai, acceptTerms=false', async () => {
    const res = await google({ credential: 'tok-a', phone: '123', acceptTerms: false });
    assert.equal(res.status, 400);
    const fields = res.body.error.details.map((d) => d.field).sort();
    assert.deepEqual(fields, ['body.acceptTerms', 'body.phone']);
  });

  // ---- Race ----
  it('2 request tạo mới cùng tài khoản Google đồng thời -> chỉ 1 user, 1 customer', async () => {
    const results = await Promise.all([newProfile(), newProfile(), newProfile()]);
    assert.ok(results.some((r) => r.status === 200));
    assert.ok(results.every((r) => [200, 409].includes(r.status)));
    assert.equal(await User.countDocuments(), 1);
    assert.equal(await Customer.countDocuments(), 1);
  });
});
