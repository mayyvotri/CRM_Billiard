import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { PointConfig } from '../src/models/PointConfig.js';
import { Customer } from '../src/models/Customer.js';
import { Invoice } from '../src/models/Invoice.js';
import { Notification } from '../src/models/Notification.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { Reward } from '../src/models/Reward.js';
import { RewardRedemption } from '../src/models/RewardRedemption.js';
import { User } from '../src/models/User.js';

// Màn "Tích & Đổi điểm": POST /customers/:id/redemptions – chủ quán đổi quà hộ khách tại quầy (UC-36)
const url = (id) => `/api/v1/customers/${id}/redemptions`;
const newKey = () => crypto.randomUUID();
const bossId = new Types.ObjectId();
const BOSS = `Bearer ${signToken({ role: 'BOSS', userId: bossId, permissions: ['customer.read', 'reward.verify'] })}`;

let seq = 0;
async function makeCustomer(overrides = {}) {
  seq += 1;
  return Customer.create({
    customerCode: `KH${String(seq).padStart(6, '0')}`,
    fullName: 'Nguyễn Văn Minh',
    phone: `09${String(seq).padStart(8, '0')}`,
    userId: new Types.ObjectId(),
    ...overrides,
  });
}
const makeReward = (extra = {}) =>
  Reward.create({ name: '01 Giờ chơi Pocket', requiredPoints: 450, quantity: 10, remainingQuantity: 10, pickupDays: 7, ...extra });

const redeem = (customerId, body, { token = BOSS, key = newKey() } = {}) =>
  request(app).post(url(customerId)).set('Authorization', token).set('Idempotency-Key', key).send(body);

describe('POST /customers/:id/redemptions (đổi quà tại quầy)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('201: trừ điểm khách, tồn kho −1, lượt PENDING + mã nhận quà; sổ cái REDEEM ghi người thực hiện; audit + báo khách', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward();
    const res = await redeem(c._id, { rewardId: r._id.toString(), pointsUsed: 1 }); // pointsUsed bị bỏ qua

    assert.equal(res.status, 201);
    const d = res.body.data;
    assert.equal(d.pointBalance, 550);
    assert.equal(d.remainingQuantity, 9);
    assert.equal(d.redemption.status, 'PENDING');
    assert.equal(d.redemption.pointsUsed, 450);
    assert.match(d.redemption.redemptionCode, /^RED-\d{4}-00001$/);

    assert.equal((await Customer.findById(c._id)).pointBalance, 550);
    const pt = await PointTransaction.findOne({ customerId: c._id });
    assert.equal(pt.type, 'REDEEM');
    assert.equal(pt.points, -450);
    assert.equal(pt.performedBy.toString(), bossId.toString());

    const log = await AuditLog.findOne({ action: 'REWARD_REDEEM_AT_COUNTER' });
    assert.equal(log.actorId.toString(), bossId.toString());
    assert.equal(log.after.customerCode, c.customerCode);
    assert.equal(log.after.fullName, undefined); // không chép dữ liệu cá nhân

    const notes = await Notification.find({ userId: c.userId });
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, 'Đổi quà thành công');
  });

  it('khách chưa có tài khoản → vẫn đổi được, không tạo thông báo', async () => {
    const c = await makeCustomer({ pointBalance: 500, userId: null });
    const r = await makeReward();
    const res = await redeem(c._id, { rewardId: r._id.toString() });
    assert.equal(res.status, 201);
    assert.equal(await Notification.countDocuments(), 0);
  });

  it('không đủ điểm → 422 INSUFFICIENT_POINTS, không trừ gì', async () => {
    const c = await makeCustomer({ pointBalance: 100 });
    const r = await makeReward();
    const res = await redeem(c._id, { rewardId: r._id.toString() });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'INSUFFICIENT_POINTS');
    assert.equal((await Customer.findById(c._id)).pointBalance, 100);
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 10);
    assert.equal(await RewardRedemption.countDocuments(), 0);
    assert.equal(await AuditLog.countDocuments({ action: 'REWARD_REDEEM_AT_COUNTER' }), 0);
  });

  it('hết quà → 409 SOLD_OUT; quà không tồn tại → 404', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward({ remainingQuantity: 0 });
    const sold = await redeem(c._id, { rewardId: r._id.toString() });
    assert.equal(sold.status, 409);
    assert.equal(sold.body.error.code, 'SOLD_OUT');
    const none = await redeem(c._id, { rewardId: new Types.ObjectId().toString() });
    assert.equal(none.status, 404);
    assert.equal((await Customer.findById(c._id)).pointBalance, 1000);
  });

  it('khách không tồn tại / đã gộp → 404; khách bị khoá → 423 ACCOUNT_LOCKED', async () => {
    const r = await makeReward();
    const missing = await redeem(new Types.ObjectId(), { rewardId: r._id.toString() });
    assert.equal(missing.status, 404);
    const merged = await makeCustomer({ pointBalance: 1000, status: 'MERGED' });
    assert.equal((await redeem(merged._id, { rewardId: r._id.toString() })).status, 404);
    const locked = await makeCustomer({ pointBalance: 1000, status: 'LOCKED' });
    const res = await redeem(locked._id, { rewardId: r._id.toString() });
    assert.equal(res.body.error.code, 'ACCOUNT_LOCKED');
    assert.equal((await Customer.findById(locked._id)).pointBalance, 1000);
  });

  it('cùng Idempotency-Key gửi 2 lần → chỉ trừ điểm 1 lần, trả lại đúng kết quả cũ', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward();
    const key = newKey();
    const a = await redeem(c._id, { rewardId: r._id.toString() }, { key });
    const b = await redeem(c._id, { rewardId: r._id.toString() }, { key });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(b.headers['idempotent-replay'], 'true');
    assert.equal(b.body.data.redemption.id, a.body.data.redemption.id);
    assert.equal((await Customer.findById(c._id)).pointBalance, 550);
    assert.equal(await RewardRedemption.countDocuments(), 1);
  });

  it('tồn kho 1, đổi cho 2 khách cùng lúc → chỉ 1 thành công, tồn kho không âm', async () => {
    const c1 = await makeCustomer({ pointBalance: 1000 });
    const c2 = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward({ quantity: 1, remainingQuantity: 1 });
    const res = await Promise.all([redeem(c1._id, { rewardId: r._id.toString() }), redeem(c2._id, { rewardId: r._id.toString() })]);
    assert.deepEqual(res.map((x) => x.status).sort(), [201, 409]);
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 0);
    assert.equal(await RewardRedemption.countDocuments(), 1);
  });

  it('thiếu Idempotency-Key / rewardId sai → 400; thiếu token → 401; thiếu quyền → 403', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward();
    const noKey = await request(app).post(url(c._id)).set('Authorization', BOSS).send({ rewardId: r._id.toString() });
    assert.equal(noKey.status, 400);
    const bad = await redeem(c._id, { rewardId: 'abc' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
    assert.equal((await request(app).post(url(c._id)).send({ rewardId: r._id.toString() })).status, 401);
    const cus = `Bearer ${signToken({ role: 'CUSTOMER', permissions: [] })}`;
    assert.equal((await redeem(c._id, { rewardId: r._id.toString() }, { token: cus })).status, 403);
    // Có xem khách nhưng thiếu reward.verify → 403
    const readOnly = `Bearer ${signToken({ role: 'CUSTOMER', permissions: ['customer.read'] })}`;
    assert.equal((await redeem(c._id, { rewardId: r._id.toString() }, { token: readOnly })).status, 403);
  });
});

// Tích điểm tại quầy: chỉ nhập tổng tiền → 1 dòng nhập tự do (có thể là tiền giờ chơi TABLE_POCKET / TABLE_CARAM),
// tạo hóa đơn rồi thanh toán; backend tự cộng điểm theo cấu hình đang chạy.
describe('Tích điểm tại quầy: POST /invoices (dòng tổng tiền) + /pay', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  const BOSS_INV = `Bearer ${signToken({ role: 'BOSS', permissions: ['invoice.create', 'invoice.pay'] })}`;

  it('dòng TABLE_POCKET nhập tổng tiền → thanh toán cộng điểm theo cấu hình chỉ tính giờ chơi', async () => {
    await PointConfig.create({ name: 'Giờ chơi', conversionAmount: 10000, pointsPerUnit: 1, eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM'], startAt: new Date(Date.now() - 86400000), status: 'ACTIVE' });
    const c = await makeCustomer({ pointBalance: 10 });
    const created = await request(app)
      .post('/api/v1/invoices')
      .set('Authorization', BOSS_INV)
      .set('Idempotency-Key', newKey())
      .send({ customerId: c._id.toString(), area: 'POCKET', items: [{ name: 'Tiền giờ chơi Pocket', category: 'TABLE_POCKET', quantity: 1, unitPrice: 255000 }] });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.totalAmount, 255000);
    assert.equal(created.body.data.pointsPreview, 25);
    assert.equal(created.body.data.items[0].isTableTime, true);

    const paid = await request(app).post(`/api/v1/invoices/${created.body.data.id}/pay`).set('Authorization', BOSS_INV).set('Idempotency-Key', newKey()).send({ paymentMethod: 'CASH' });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.data.status, 'PAID');
    assert.equal(paid.body.data.pointsEarned, 25);
    assert.equal((await Customer.findById(c._id)).pointBalance, 35);
  });

  it('nhóm không hợp lệ → 400 VALIDATION_ERROR', async () => {
    const res = await request(app)
      .post('/api/v1/invoices')
      .set('Authorization', BOSS_INV)
      .set('Idempotency-Key', newKey())
      .send({ items: [{ name: 'x', category: 'TABLE_VIP', quantity: 1, unitPrice: 1000 }] });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  });
});

describe('Mã QR tích điểm tại quầy (POST /invoices/earn-qr, POST /me/points/claim)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  const counterId = new Types.ObjectId();
  const COUNTER = `Bearer ${signToken({ role: 'STAFF', userId: counterId, permissions: ['invoice.create', 'invoice.pay', 'invoice.cancel'] })}`;
  const post = (path, token, body, key = newKey()) => request(app).post(`/api/v1${path}`).set('Authorization', token).set('Idempotency-Key', key).send(body);
  const qr = (amount, token = COUNTER) => post('/invoices/earn-qr', token, { amount });
  const asCustomer = (c) => `Bearer ${signToken({ role: 'CUSTOMER', userId: c.userId, customerId: c._id })}`;
  const claim = (c, code, key) => post('/me/points/claim', asCustomer(c), { code }, key);
  const rule = (extra = {}) => PointConfig.create({ name: 'Mặc định', conversionAmount: 10_000, pointsPerUnit: 1, minimumEligibleAmount: 0, startAt: new Date(Date.now() - 86_400_000), status: 'ACTIVE', createdBy: bossId, ...extra });
  const reasonOf = (res) => res.body.error.details[0].reason;

  it('quầy tạo mã, khách quét: hoá đơn PAID đúng khách, cộng điểm, báo khách; không lưu mã gốc', async () => {
    await rule({ eligibleCategories: ['DRINK'] });
    const c = await makeCustomer({ pointBalance: 5 });
    const made = await qr(125_000);
    assert.equal(made.status, 201);
    assert.equal(made.body.data.points, 12);
    const { code, invoiceId } = made.body.data;
    const pending = await Invoice.findById(invoiceId);
    assert.equal(pending.status, 'PENDING');
    assert.ok(!JSON.stringify(pending).includes(code));

    const res = await claim(c, code);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.points, 12);
    assert.equal(res.body.data.pointBalance, 17);
    const inv = await Invoice.findById(invoiceId);
    assert.deepEqual([inv.status, String(inv.customerId), inv.earnedPoints, String(inv.paidBy)], ['PAID', String(c._id), 12, String(counterId)]);
    const after = await Customer.findById(c._id);
    assert.deepEqual([after.pointBalance, after.totalSpent, after.totalVisits], [17, 125_000, 1]);
    assert.equal(await Notification.countDocuments({ userId: c.userId, type: 'POINT_EARN' }), 1);
  });

  it('mã chỉ dùng 1 lần: quét lại, người khác quét, 2 người quét cùng lúc', async () => {
    await rule();
    const [a, b] = [await makeCustomer(), await makeCustomer()];
    const { code } = (await qr(50_000)).body.data;
    const both = await Promise.all([claim(a, code), claim(b, code)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    const again = await Promise.all([claim(a, code), claim(b, code)]);
    assert.deepEqual(again.map(reasonOf), ['ALREADY_CLAIMED', 'ALREADY_CLAIMED']);
    assert.equal(await PointTransaction.countDocuments({ type: 'EARN' }), 1);
  });

  it('hết hạn / quầy đã huỷ / mã sai → không cộng; mã hết hạn được huỷ khi tạo mã mới', async () => {
    await rule();
    const c = await makeCustomer();
    const old = (await qr(50_000)).body.data;
    await Invoice.updateOne({ _id: old.invoiceId }, { $set: { 'earnQr.expiresAt': new Date(Date.now() - 1000) } });
    assert.equal(reasonOf(await claim(c, old.code)), 'EARN_QR_EXPIRED');
    const next = (await qr(60_000)).body.data;
    assert.equal((await Invoice.findById(old.invoiceId)).status, 'CANCELLED');
    await request(app).post(`/api/v1/invoices/${next.invoiceId}/cancel`).set('Authorization', COUNTER).send({ reason: 'Nhập sai số tiền' }).expect(200);
    assert.equal(reasonOf(await claim(c, next.code)), 'EARN_QR_CANCELLED');
    assert.equal((await claim(c, 'x'.repeat(24))).status, 404);
    assert.equal((await Customer.findById(c._id)).pointBalance, 0);
  });

  it('mã sống 24 giờ; hôm sau quét vẫn nhận đúng số điểm hiện trên mã dù quy tắc đã đổi', async () => {
    const cfg = await rule();
    const c = await makeCustomer();
    const { code, expiresAt } = (await qr(50_000)).body.data;
    assert.ok(Math.abs(new Date(expiresAt) - Date.now() - 24 * 3_600_000) < 60_000);
    await new Promise((r) => setTimeout(r, 20));
    await PointConfig.updateOne({ _id: cfg._id }, { $set: { status: 'INACTIVE', endAt: new Date() } });
    await rule({ pointsPerUnit: 9, startAt: new Date() });
    assert.equal((await claim(c, code)).body.data.points, 5);
  });

  it('danh sách trong ngày: tổng tiền / điểm không tính mã đã huỷ; chủ quán xem được nhưng không thấy mã QR, quản lý không xem được', async () => {
    await rule();
    const c = await makeCustomer();
    const [a, b, d, e] = [(await qr(50_000)).body.data, (await qr(20_000)).body.data, (await qr(900_000)).body.data, (await qr(30_000)).body.data];
    await claim(c, a.code);
    await request(app).post(`/api/v1/invoices/${d.invoiceId}/cancel`).set('Authorization', COUNTER).send({ reason: 'Nhập sai số tiền' }).expect(200);
    await Invoice.updateOne({ _id: e.invoiceId }, { $set: { 'earnQr.expiresAt': new Date(Date.now() - 1000) } });
    const day = (token, q = '') => request(app).get(`/api/v1/invoices/earn-qr${q}`).set('Authorization', token);
    const mine = (await day(COUNTER)).body.data;
    assert.deepEqual(mine.totals, {
      created: { count: 3, amount: 100_000, points: 10 },
      claimed: { count: 1, amount: 50_000, points: 5 },
      waiting: { count: 1, amount: 20_000, points: 2 },
      expired: { count: 1, amount: 30_000, points: 3 },
      cancelled: { count: 1, amount: 900_000, points: 90 },
    });
    assert.equal(mine.items.find((i) => i.invoiceId === b.invoiceId).code, b.code); // hiện lại được mã chưa quét
    assert.equal(mine.items.find((i) => i.status === 'CLAIMED').customer.fullName, c.fullName);
    const mgr = await User.create({ fullName: 'Quản lý', email: 'ql@test.vn', phone: '0911111111', role: 'STAFF', staffType: 'EMPLOYEE', permissions: ['shift.manage'], status: 'ACTIVE' });
    const manager = `Bearer ${signToken({ role: 'STAFF', userId: mgr._id, permissions: ['shift.manage'] })}`;
    assert.equal((await day(manager)).status, 403);
    const owner = `Bearer ${signToken({ role: 'BOSS', userId: bossId })}`;
    const seen = await day(owner);
    assert.equal(seen.status, 200);
    assert.ok(seen.body.data.items.every((i) => i.code === null));
    assert.equal((await day(owner, '?date=2026-01-01')).body.data.items.length, 0);
    assert.equal((await day(asCustomer(c))).status, 403);
  });

  it('chưa có quy tắc, số tiền quá nhỏ, khách bị khoá tích điểm, sai vai trò', async () => {
    assert.equal(reasonOf(await qr(50_000)), 'NO_CONFIG');
    await rule();
    assert.equal(reasonOf(await qr(9_000)), 'ZERO_POINTS');
    const c = await makeCustomer({ pointsLock: { locked: true } });
    const { code, invoiceId } = (await qr(50_000)).body.data;
    assert.equal(reasonOf(await claim(c, code)), 'POINTS_LOCKED');
    assert.equal((await Invoice.findById(invoiceId)).status, 'PENDING');
    assert.equal((await post('/me/points/claim', COUNTER, { code })).status, 403);
    assert.equal((await qr(50_000, asCustomer(c))).status, 403);
  });
});
