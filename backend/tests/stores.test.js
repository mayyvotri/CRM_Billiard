import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { Customer } from '../src/models/Customer.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Voucher } from '../src/models/Voucher.js';
import { StaffProfile } from '../src/models/StaffProfile.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Session } from '../src/models/Session.js';
import { outbox } from '../src/utils/mailer.js';

// Nhiều quán (chốt 14/12/2026): Admin quản lý quán + chủ quán; dữ liệu nghiệp vụ tách theo quán;
// khách có 1 tài khoản, mỗi quán 1 thẻ hội viên riêng.
const ADMIN = `Bearer ${signToken({ role: 'ADMIN' })}`;
const auth = (t) => ['Authorization', t];
const PASS = 'Chuquan@123';

const login = (email, password = PASS) => request(app).post('/api/v1/auth/login').send({ email, password });
const bearer = (res) => `Bearer ${res.body.data.accessToken}`;

let seq = 0;
async function openStore(name, over = {}) {
  seq += 1;
  const body = {
    name,
    address: `${seq} Lê Lợi, Q1`,
    owner: { fullName: `Chủ ${name}`, email: `owner${seq}@diemhen.vn`, phone: `0911${String(100000 + seq).slice(-6)}`, password: PASS },
    ...over,
  };
  const res = await request(app).post('/api/v1/stores').set(...auth(ADMIN)).send(body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const lg = await login(body.owner.email);
  assert.equal(lg.status, 200, JSON.stringify(lg.body));
  return { store: res.body.data.store, ownerEmail: body.owner.email, token: bearer(lg) };
}

const createCustomer = (token, body) => request(app).post('/api/v1/customers').set(...auth(token)).send(body);

describe('Nhiều quán – Admin quản lý quán (/stores)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  it('mở quán → 201: mã CH tự sinh, chủ quán BOSS gắn quán + hồ sơ NV, audit không chứa email/SĐT', async () => {
    const res = await request(app)
      .post('/api/v1/stores')
      .set(...auth(ADMIN))
      .send({ name: 'Điểm Hẹn Quận 1', owner: { fullName: 'Nguyễn Chủ', email: 'Chu1@Diemhen.vn', phone: '0911000001', password: PASS } });
    assert.equal(res.status, 201);
    const { store, tempPassword } = res.body.data;
    assert.equal(store.code, 'CH001');
    assert.equal(store.status, 'ACTIVE');
    assert.equal(store.owner.email, 'chu1@diemhen.vn');
    assert.equal(tempPassword, null);
    assert.deepEqual(store.stats, { customers: 0, staff: 0, revenueThisMonth: 0, invoicesThisMonth: 0 });

    const owner = await User.findOne({ email: 'chu1@diemhen.vn' });
    assert.equal(owner.role, 'BOSS');
    assert.equal(String(owner.storeId), store.id);
    const profile = await StaffProfile.findOne({ userId: owner._id });
    assert.equal(String(profile.storeId), store.id);
    assert.equal(profile.template, 'BOSS');

    const audit = await AuditLog.findOne({ action: 'STORE_CREATE' }).lean();
    assert.ok(audit);
    assert.ok(!JSON.stringify(audit).includes('chu1@diemhen.vn'));
    assert.ok(!JSON.stringify(audit).includes('0911000001'));

    const second = await openStore('Điểm Hẹn Quận 3');
    assert.equal(second.store.code, 'CH002');
  });

  it('không đặt mật khẩu → trả mật khẩu tạm 1 lần, chủ quán phải đổi khi đăng nhập lần đầu', async () => {
    const res = await request(app)
      .post('/api/v1/stores')
      .set(...auth(ADMIN))
      .send({ name: 'Quán Tạm', owner: { fullName: 'Chủ Tạm', email: 'tam@diemhen.vn', phone: '0911000002' } });
    assert.equal(res.status, 201);
    const temp = res.body.data.tempPassword;
    assert.ok(temp && temp.length >= 8);
    const lg = await login('tam@diemhen.vn', temp);
    assert.equal(lg.status, 409);
    assert.equal(lg.body.error.details[0].reason, 'PASSWORD_CHANGE_REQUIRED');
  });

  it('validation 400; email chủ quán trùng → 409, không tạo quán', async () => {
    const bad = await request(app).post('/api/v1/stores').set(...auth(ADMIN)).send({ name: 'A', owner: { email: 'x' } });
    assert.equal(bad.status, 400);
    const fields = bad.body.error.details.map((d) => d.field);
    assert.ok(fields.includes('body.name'));
    assert.ok(fields.includes('body.owner.email'));

    await openStore('Quán 1');
    const dup = await request(app)
      .post('/api/v1/stores')
      .set(...auth(ADMIN))
      .send({ name: 'Quán 2', owner: { fullName: 'Chủ 2', email: `owner${seq}@diemhen.vn`, phone: '0911999999', password: PASS } });
    assert.equal(dup.status, 409);
    const list = await request(app).get('/api/v1/stores').set(...auth(ADMIN));
    assert.equal(list.body.meta.total, 1);
  });

  it('401 khi chưa đăng nhập; chủ quán / nhân viên / khách → 403', async () => {
    assert.equal((await request(app).get('/api/v1/stores')).status, 401);
    for (const role of ['BOSS', 'STAFF', 'CUSTOMER']) {
      const res = await request(app).get('/api/v1/stores').set('Authorization', `Bearer ${signToken({ role })}`);
      assert.equal(res.status, 403, role);
    }
  });

  it('danh sách: thống kê khách / nhân viên từng quán, lọc theo tên & trạng thái; /stores/public chỉ quán đang mở', async () => {
    const a = await openStore('Điểm Hẹn A');
    const b = await openStore('Điểm Hẹn B');
    assert.equal((await createCustomer(a.token, { fullName: 'Khách A1', phone: '0901000001' })).status, 201);
    assert.equal((await createCustomer(a.token, { fullName: 'Khách A2', phone: '0901000002' })).status, 201);
    const staff = await request(app).post('/api/v1/users').set(...auth(a.token)).send({
      fullName: 'Nhân viên A', phone: '0912000001', email: 'nva@diemhen.vn', tempPassword: 'Tam@12345', requirePasswordChange: false, sendCredentials: false,
    });
    assert.equal(staff.status, 201);

    const list = await request(app).get('/api/v1/stores').set(...auth(ADMIN));
    const byCode = Object.fromEntries(list.body.data.map((s) => [s.code, s]));
    assert.deepEqual([byCode[a.store.code].stats.customers, byCode[a.store.code].stats.staff], [2, 1]);
    assert.deepEqual([byCode[b.store.code].stats.customers, byCode[b.store.code].stats.staff], [0, 0]);

    const q = await request(app).get('/api/v1/stores?q=hẹn b').set(...auth(ADMIN));
    assert.deepEqual(q.body.data.map((s) => s.code), [b.store.code]);

    await request(app).patch(`/api/v1/stores/${b.store.id}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED', reason: 'Tạm ngừng kinh doanh' });
    const locked = await request(app).get('/api/v1/stores?status=LOCKED').set(...auth(ADMIN));
    assert.deepEqual(locked.body.data.map((s) => s.code), [b.store.code]);
    assert.deepEqual(locked.body.meta.summary, { total: 2, active: 1, locked: 1 });

    const pub = await request(app).get('/api/v1/stores/public');
    assert.equal(pub.status, 200);
    assert.deepEqual(pub.body.data.map((s) => s.code), [a.store.code]);
    assert.ok(!('owner' in pub.body.data[0]));
  });

  it('sửa thông tin quán → audit before/after; gửi y nguyên → changed=false', async () => {
    const a = await openStore('Quán Cũ');
    const res = await request(app).patch(`/api/v1/stores/${a.store.id}`).set(...auth(ADMIN)).send({ name: 'Quán Mới', address: null });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.name, 'Quán Mới');
    assert.equal(res.body.data.address, null);
    assert.equal(res.body.meta.changed, true);
    const audit = await AuditLog.findOne({ action: 'STORE_UPDATE' }).lean();
    assert.equal(audit.before.name, 'Quán Cũ');
    assert.equal(audit.after.name, 'Quán Mới');
    const same = await request(app).patch(`/api/v1/stores/${a.store.id}`).set(...auth(ADMIN)).send({ name: 'Quán Mới' });
    assert.equal(same.body.meta.changed, false);
    assert.equal((await request(app).get('/api/v1/stores/0123456789abcdef01234567').set(...auth(ADMIN))).status, 404);
  });

  it('khóa quán (cần lý do): chủ quán + nhân viên bị đá ra ngay (401 STORE_LOCKED), không đăng nhập / làm mới được; mở khóa → vào lại được', async () => {
    const a = await openStore('Quán Khóa');
    const lg = await login(a.ownerEmail);
    const noReason = await request(app).patch(`/api/v1/stores/${a.store.id}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED' });
    assert.equal(noReason.status, 400);

    const lock = await request(app).patch(`/api/v1/stores/${a.store.id}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED', reason: 'Vi phạm hợp đồng' });
    assert.equal(lock.status, 200);
    assert.equal(lock.body.data.status, 'LOCKED');
    assert.ok(lock.body.meta.revokedSessions >= 2);
    assert.equal(await Session.countDocuments({ revokedAt: null }), 0);

    const blocked = await request(app).get('/api/v1/customers').set(...auth(a.token));
    assert.equal(blocked.status, 401);
    assert.equal(blocked.body.error.details[0].reason, 'STORE_LOCKED');
    const relog = await login(a.ownerEmail);
    assert.equal(relog.status, 423);
    assert.equal(relog.body.error.details[0].reason, 'STORE_LOCKED');
    const refresh = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: lg.body.data.refreshToken });
    assert.equal(refresh.status, 401);

    const again = await request(app).patch(`/api/v1/stores/${a.store.id}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED', reason: 'Lần 2' });
    assert.equal(again.body.meta.changed, false);
    const unlock = await request(app).patch(`/api/v1/stores/${a.store.id}/status`).set(...auth(ADMIN)).send({ status: 'ACTIVE' });
    assert.equal(unlock.body.data.status, 'ACTIVE');
    assert.equal((await login(a.ownerEmail)).status, 200);
    assert.equal(await AuditLog.countDocuments({ action: { $in: ['STORE_LOCK', 'STORE_UNLOCK'] } }), 2);
  });

  it('Admin quản lý tài khoản chủ quán qua /users: chỉ thấy BOSS của mọi quán (kèm quán), khóa được chủ quán; không tạo tài khoản ở /users', async () => {
    const a = await openStore('Quán A');
    const b = await openStore('Quán B');
    await request(app).post('/api/v1/users').set(...auth(a.token)).send({
      fullName: 'Nhân viên A', phone: '0912000002', email: 'nva2@diemhen.vn', tempPassword: 'Tam@12345', requirePasswordChange: false, sendCredentials: false,
    });
    const list = await request(app).get('/api/v1/users').set(...auth(ADMIN));
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.map((u) => u.role), ['BOSS', 'BOSS']);
    assert.deepEqual(list.body.data.map((u) => u.store.code).sort(), [a.store.code, b.store.code].sort());

    const ownerA = list.body.data.find((u) => u.store.code === a.store.code);
    const lock = await request(app).patch(`/api/v1/users/${ownerA.id}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED', reason: 'Chuyển nhượng quán' });
    assert.equal(lock.status, 200);
    assert.equal((await request(app).get('/api/v1/customers').set(...auth(a.token))).status, 401);

    const create = await request(app).post('/api/v1/users').set(...auth(ADMIN)).send({
      fullName: 'Ai đó', phone: '0912000003', email: 'x@diemhen.vn', template: 'STAFF',
    });
    assert.equal(create.status, 409);
    assert.equal(create.body.error.details[0].reason, 'USE_STORE_API');
  });
});

describe('Nhiều quán – tách dữ liệu giữa các quán', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  it('khách của quán A: quán B không thấy trong danh sách, không xem / sửa được theo id (404)', async () => {
    const a = await openStore('Quán A');
    const b = await openStore('Quán B');
    const created = await createCustomer(a.token, { fullName: 'Khách Của A', phone: '0901000010' });
    assert.equal(created.status, 201);
    const id = created.body.data.id;

    const listB = await request(app).get('/api/v1/customers').set(...auth(b.token));
    assert.equal(listB.status, 200);
    assert.equal(listB.body.data.length, 0);
    assert.equal((await request(app).get(`/api/v1/customers/${id}`).set(...auth(b.token))).status, 404);
    const listA = await request(app).get('/api/v1/customers').set(...auth(a.token));
    assert.deepEqual(listA.body.data.map((c) => c.id), [id]);
    assert.equal((await Customer.findById(id)).storeId.toString(), a.store.id);
  });

  it('tra voucher theo mã: quán B không thấy voucher của quán A (404)', async () => {
    const a = await openStore('Quán A');
    const b = await openStore('Quán B');
    const storeId = a.store.id;
    const c = await Customer.create({ storeId, customerCode: 'KH000001', fullName: 'Khách Của A', phone: '0901000030' });
    const v = await Voucher.create({ storeId, name: 'Giảm 10%', discountType: 'PERCENT', discountValue: 10, validDurationDays: 30 });
    await CustomerVoucher.create({ storeId, voucherCode: 'A-CODE01', customerId: c._id, voucherId: v._id, issuedAt: new Date(), expiresAt: new Date(Date.now() + 86400000) });
    assert.equal((await request(app).get('/api/v1/vouchers/by-code/A-CODE01').set(...auth(b.token))).status, 404);
    const okA = await request(app).get('/api/v1/vouchers/by-code/A-CODE01').set(...auth(a.token));
    assert.equal(okA.status, 200);
    assert.equal(okA.body.data.customer.fullName, 'Khách Của A');
  });

  it('SĐT chỉ cần không trùng trong cùng quán: quán B tạo hồ sơ mới cùng SĐT; quán A trả lại hồ sơ cũ (UC-12)', async () => {
    const a = await openStore('Quán A');
    const b = await openStore('Quán B');
    const inA = await createCustomer(a.token, { fullName: 'Khách 1', phone: '0901000020' });
    assert.equal(inA.status, 201);
    const inB = await createCustomer(b.token, { fullName: 'Khách 1', phone: '0901000020' });
    assert.equal(inB.status, 201);
    assert.notEqual(inB.body.data.id, inA.body.data.id);
    // UC-12: SĐT đã có hồ sơ trong quán -> trả hồ sơ hiện có, không tạo trùng
    const dup = await createCustomer(a.token, { fullName: 'Khách trùng', phone: '0901000020' });
    assert.equal(dup.status, 200);
    assert.equal(dup.body.data.id, inA.body.data.id);
  });

  it('nhân viên do chủ quán tạo thuộc quán đó; chủ quán khác không thấy / không khóa được (404)', async () => {
    const a = await openStore('Quán A');
    const b = await openStore('Quán B');
    const staff = await request(app).post('/api/v1/users').set(...auth(a.token)).send({
      fullName: 'Nhân viên A', phone: '0912000010', email: 'nv-a@diemhen.vn', staffType: 'COUNTER', tempPassword: 'Tam@12345', requirePasswordChange: false, sendCredentials: false,
    });
    assert.equal(staff.status, 201);
    assert.equal(staff.body.data.user.store.code, a.store.code);

    const listB = await request(app).get('/api/v1/users').set(...auth(b.token));
    assert.ok(!listB.body.data.some((u) => u.id === staff.body.data.user.id));
    assert.equal(listB.body.meta.summary.total, 1); // chỉ chủ quán B
    const lock = await request(app).patch(`/api/v1/users/${staff.body.data.user.id}/status`).set(...auth(b.token)).send({ status: 'LOCKED', reason: 'Thử' });
    assert.equal(lock.status, 404);

    // Nhân viên A đăng nhập: chỉ thấy khách quán A
    await createCustomer(b.token, { fullName: 'Khách B', phone: '0901000030' });
    const lg = await login('nv-a@diemhen.vn', 'Tam@12345');
    const list = await request(app).get('/api/v1/customers').set(...auth(bearer(lg)));
    assert.equal(list.body.data.length, 0);
  });

  it('đã có quán mà tài khoản nội bộ chưa gắn quán → 403 NO_STORE (không lộ dữ liệu mọi quán)', async () => {
    await openStore('Quán A');
    const orphan = await User.create({ fullName: 'NV lạc', email: 'lac@diemhen.vn', role: 'STAFF', status: 'ACTIVE' });
    const res = await request(app)
      .get('/api/v1/customers')
      .set('Authorization', `Bearer ${signToken({ role: 'STAFF', userId: orphan._id, permissions: ['customer.read'] })}`);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.details[0].reason, 'NO_STORE');
  });
});

describe('Nhiều quán – khách hàng: 1 tài khoản, mỗi quán 1 thẻ hội viên', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
  });

  const register = async (storeId) => {
    const body = { fullName: 'Nguyễn Văn Khách', email: 'khach@gmail.com', phone: '0909000001', password: 'Khach@123', acceptTerms: true, storeId };
    const reg = await request(app).post('/api/v1/auth/register').send(body);
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    const code = outbox.filter((m) => m.to === body.email).at(-1).text.match(/\b(\d{6})\b/)[1];
    return request(app).post('/api/v1/auth/verify-email').send({ email: body.email, code });
  };

  it('đăng ký chọn quán A → thẻ hội viên ở quán A; token + user.store là quán A', async () => {
    const a = await openStore('Quán A');
    await openStore('Quán B');
    const res = await register(a.store.id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.user.store.id, a.store.id);
    const c = await Customer.findById(res.body.data.user.customerId);
    assert.equal(String(c.storeId), a.store.id);
    // Quán A thấy khách vừa đăng ký
    const listA = await request(app).get('/api/v1/customers').set(...auth(a.token));
    assert.equal(listA.body.data.length, 1);
  });

  it('nhiều quán mà không chọn quán → tài khoản chưa có thẻ, chọn quán sau; storeId sai → 400', async () => {
    await openStore('Quán A');
    await openStore('Quán B');
    const bad = await request(app).post('/api/v1/auth/register').send({
      fullName: 'Khách', email: 'k2@gmail.com', phone: '0909000002', password: 'Khach@123', acceptTerms: true, storeId: '0123456789abcdef01234567',
    });
    assert.equal(bad.status, 400);
    const res = await register(undefined);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.customerId, null);
    assert.equal(res.body.data.user.store, null);
    assert.equal(await Customer.countDocuments(), 0);
  });

  it('chỉ có 1 quán đang mở → tự vào quán đó khi không chọn', async () => {
    const a = await openStore('Quán Duy Nhất');
    const res = await register(undefined);
    assert.equal(res.body.data.user.store.id, a.store.id);
  });

  it('tham gia quán B → thẻ mới (0 điểm) ở quán B, token chuyển sang B; danh sách quán của tôi; chuyển qua lại; điểm không dùng chung', async () => {
    const a = await openStore('Quán A');
    const b = await openStore('Quán B');
    const c = await openStore('Quán C');
    const reg = await register(a.store.id);
    const tokenA = bearer(reg);
    const customerA = reg.body.data.user.customerId;
    await Customer.updateOne({ _id: customerA }, { $set: { pointBalance: 500 } });

    const join = await request(app).post(`/api/v1/me/stores/${b.store.id}/join`).set(...auth(tokenA));
    assert.equal(join.status, 201, JSON.stringify(join.body));
    assert.equal(join.body.data.user.store.id, b.store.id);
    const customerB = join.body.data.user.customerId;
    assert.notEqual(customerB, customerA);
    const tokenB = bearer(join);

    const dashB = await request(app).get('/api/v1/me/dashboard').set(...auth(tokenB));
    assert.equal(dashB.status, 200);
    assert.equal(JSON.stringify(dashB.body.data).includes('"pointBalance":500'), false);

    const mine = await request(app).get('/api/v1/me/stores').set(...auth(tokenB));
    const byCode = Object.fromEntries(mine.body.data.map((s) => [s.code, s]));
    assert.equal(byCode[a.store.code].isMember, true);
    assert.equal(byCode[a.store.code].membership.pointBalance, 500);
    assert.equal(byCode[b.store.code].isCurrent, true);
    assert.equal(byCode[c.store.code].isMember, false);

    const again = await request(app).post(`/api/v1/me/stores/${b.store.id}/join`).set(...auth(tokenB));
    assert.equal(again.status, 409);
    const notMember = await request(app).post(`/api/v1/me/stores/${c.store.id}/switch`).set(...auth(tokenB));
    assert.equal(notMember.status, 404);
    assert.equal(notMember.body.error.details[0].reason, 'NOT_MEMBER');

    const back = await request(app).post(`/api/v1/me/stores/${a.store.id}/switch`).set(...auth(tokenB));
    assert.equal(back.status, 200);
    assert.equal(back.body.data.user.customerId, customerA);
    // Tham gia / chuyển quán không kéo dài phiên: giữ hạn 2 ngày của lần đăng nhập (đăng ký)
    assert.equal(join.body.data.refreshExpiresAt, reg.body.data.refreshExpiresAt);
    assert.equal(back.body.data.refreshExpiresAt, reg.body.data.refreshExpiresAt);
    // Đăng nhập lại: vào quán chọn gần nhất (A)
    const relog = await login('khach@gmail.com', 'Khach@123');
    assert.equal(relog.body.data.user.store.id, a.store.id);

    // Chủ quán B thấy khách này, quán C thì không
    assert.equal((await request(app).get('/api/v1/customers').set(...auth(b.token))).body.data.length, 1);
    assert.equal((await request(app).get('/api/v1/customers').set(...auth(c.token))).body.data.length, 0);

    // Nhân viên không dùng được API của khách
    assert.equal((await request(app).get('/api/v1/me/stores').set(...auth(a.token))).status, 403);
  });

  it('quán bị khóa: khách không vào được quán đó, đăng nhập tự chọn thẻ ở quán khác còn mở', async () => {
    const a = await openStore('Quán A');
    const b = await openStore('Quán B');
    const reg = await register(a.store.id);
    await request(app).post(`/api/v1/me/stores/${b.store.id}/join`).set(...auth(bearer(reg)));
    await request(app).post(`/api/v1/me/stores/${a.store.id}/switch`).set(...auth(bearer(reg)));
    await request(app).patch(`/api/v1/stores/${a.store.id}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED', reason: 'Tạm đóng cửa' });

    const lg = await login('khach@gmail.com', 'Khach@123');
    assert.equal(lg.body.data.user.store.id, b.store.id);
    const sw = await request(app).post(`/api/v1/me/stores/${a.store.id}/switch`).set(...auth(bearer(lg)));
    assert.equal(sw.status, 404);
  });
});
