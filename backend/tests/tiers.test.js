import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { Customer } from '../src/models/Customer.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { downgradeInactive, DEFAULT_TIER_CONFIG } from '../src/services/tier.service.js';

// Hạng thành viên theo quán (chốt 14/12/2026): chủ quán đặt ngưỡng; lên hạng theo điểm tích luỹ;
// không hoạt động N ngày -> tụt 1 hạng, điểm xét hạng hạ về mức sàn hạng mới.
const URL = '/api/v1/tiers';
const DAY = 86400e3;
const auth = (t) => ['Authorization', t];
let BOSS;
let boss;

const body = (min = [0, 1000, 3000, 5000], inactivityDays = 90, benefits = {}) => ({
  tiers: ['MEMBER', 'SILVER', 'GOLD', 'PLATINUM'].map((code, i) => ({ code, minPoints: min[i], ...(benefits[code] ? { benefits: benefits[code] } : {}) })),
  inactivityDays,
});

let seq = 0;
async function makeCustomer(over = {}) {
  seq += 1;
  return Customer.create({ customerCode: `KH9${String(seq).padStart(5, '0')}`, fullName: `Khách ${seq}`, phone: `0903${String(100000 + seq).slice(-6)}`, ...over });
}
// createdAt / mốc thời gian trong quá khứ (bỏ qua timestamps của mongoose)
const backdate = (id, fields) => Customer.collection.updateOne({ _id: id }, { $set: fields });

describe('Hạng thành viên (/tiers, /me/tier)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@diemhen.vn', role: 'BOSS', status: 'ACTIVE' });
    BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
  });

  it('chưa cấu hình → mặc định Member 0 / Bạc 1.000 / Vàng 3.000 / Bạch kim 5.000, tụt hạng sau 90 ngày; mọi người đăng nhập xem được', async () => {
    for (const t of [BOSS, `Bearer ${signToken({ role: 'STAFF' })}`, `Bearer ${signToken({ role: 'CUSTOMER' })}`]) {
      const res = await request(app).get(URL).set(...auth(t));
      assert.equal(res.status, 200);
      assert.deepEqual(
        res.body.data.tiers.map((x) => [x.code, x.name, x.minPoints]),
        [['MEMBER', 'Member', 0], ['SILVER', 'Bạc', 1000], ['GOLD', 'Vàng', 3000], ['PLATINUM', 'Bạch kim', 5000]],
      );
      assert.equal(res.body.data.inactivityDays, 90);
    }
    assert.equal((await request(app).get(URL)).status, 401);
  });

  it('chủ quán lưu ngưỡng + quyền lợi → xếp lại hạng mọi khách theo điểm xét hạng, ghi audit; gửi y nguyên → changed=false', async () => {
    const a = await makeCustomer({ tierPoints: 1500 });
    const b = await makeCustomer({ tierPoints: 4200 });
    const c = await makeCustomer({ tierPoints: 200, customerTier: 'GOLD' });
    const res = await request(app).put(URL).set(...auth(BOSS)).send(body([0, 1000, 4000, 8000], 60, { GOLD: 'Giảm 10% giờ chơi' }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.meta.changed, true);
    assert.equal(res.body.meta.recalculated, 3);
    assert.equal(res.body.data.inactivityDays, 60);
    assert.equal(res.body.data.tiers.find((t) => t.code === 'GOLD').benefits, 'Giảm 10% giờ chơi');
    assert.deepEqual(
      (await Customer.find({ _id: { $in: [a._id, b._id, c._id] } }).sort({ customerCode: 1 })).map((x) => x.customerTier),
      ['SILVER', 'GOLD', 'MEMBER'],
    );
    const audit = await AuditLog.findOne({ action: 'TIER_CONFIG_UPDATE' }).lean();
    assert.equal(audit.before.tiers.find((t) => t.code === 'GOLD').minPoints, 3000);
    assert.equal(audit.after.tiers.find((t) => t.code === 'GOLD').minPoints, 4000);

    const same = await request(app).put(URL).set(...auth(BOSS)).send(body([0, 1000, 4000, 8000], 60, { GOLD: 'Giảm 10% giờ chơi' }));
    assert.equal(same.body.meta.changed, false);
    assert.equal(await AuditLog.countDocuments({ action: 'TIER_CONFIG_UPDATE' }), 1);
  });

  it('validation: thiếu hạng / Member khác 0 / ngưỡng không tăng dần / số ngày âm → 400', async () => {
    const missing = await request(app).put(URL).set(...auth(BOSS)).send({ tiers: body().tiers.slice(0, 3), inactivityDays: 90 });
    assert.equal(missing.status, 400);
    const notZero = await request(app).put(URL).set(...auth(BOSS)).send(body([10, 1000, 3000, 5000]));
    assert.equal(notZero.status, 400);
    assert.ok(notZero.body.error.details.some((d) => d.field === 'body.tiers.0.minPoints'));
    const notIncreasing = await request(app).put(URL).set(...auth(BOSS)).send(body([0, 3000, 3000, 5000]));
    assert.equal(notIncreasing.status, 400);
    assert.ok(notIncreasing.body.error.details.some((d) => d.field === 'body.tiers.2.minPoints'));
    const negDays = await request(app).put(URL).set(...auth(BOSS)).send(body(undefined, -1));
    assert.equal(negDays.status, 400);
  });

  it('nhân viên / khách / admin không sửa được ngưỡng (403)', async () => {
    for (const role of ['STAFF', 'CUSTOMER', 'ADMIN']) {
      const res = await request(app).put(URL).set('Authorization', `Bearer ${signToken({ role })}`).send(body());
      assert.equal(res.status, 403, role);
    }
  });

  it('cộng điểm (điều chỉnh) → điểm xét hạng tăng, đủ ngưỡng thì lên hạng ngay + audit CUSTOMER_TIER_CHANGE', async () => {
    const c = await makeCustomer();
    const res = await request(app)
      .post(`/api/v1/customers/${c._id}/point-adjustments`)
      .set(...auth(BOSS))
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ direction: 'PLUS', points: 3200, reasonType: 'PROMOTION', reason: 'Thưởng khai trương' });
    assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
    const fresh = await Customer.findById(c._id);
    assert.equal(fresh.tierPoints, 3200);
    assert.equal(fresh.customerTier, 'GOLD');
    const audit = await AuditLog.findOne({ action: 'CUSTOMER_TIER_CHANGE', entityId: c._id }).lean();
    assert.deepEqual([audit.before.customerTier, audit.after.customerTier, audit.reason], ['MEMBER', 'GOLD', 'ADJUSTMENT']);

    // Trừ điểm (đổi quà / điều chỉnh −) không làm giảm điểm xét hạng
    await request(app)
      .post(`/api/v1/customers/${c._id}/point-adjustments`)
      .set(...auth(BOSS))
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ direction: 'MINUS', points: 3000, reasonType: 'CORRECTION', reason: 'Điều chỉnh sai sót' });
    const after = await Customer.findById(c._id);
    assert.equal(after.pointBalance, 200);
    assert.equal(after.customerTier, 'GOLD');
  });

  it('không hoạt động quá N ngày → tụt 1 hạng, điểm xét hạng về mức sàn, báo khách; N ngày tiếp → tụt tiếp; có hoạt động gần đây thì giữ hạng', async () => {
    const user = await User.create({ fullName: 'Khách Vàng', email: 'vang@gmail.com', role: 'CUSTOMER', status: 'ACTIVE' });
    const now = new Date('2026-12-14T03:00:00Z');
    const old = new Date(now.getTime() - 120 * DAY);
    const idle = await makeCustomer({ userId: user._id, customerTier: 'GOLD', tierPoints: 3500 });
    await backdate(idle._id, { createdAt: old, lastActivityAt: old, tierChangedAt: old });
    const active = await makeCustomer({ customerTier: 'GOLD', tierPoints: 3500 });
    await backdate(active._id, { createdAt: old, lastActivityAt: new Date(now.getTime() - 10 * DAY), tierChangedAt: old });
    const member = await makeCustomer({ tierPoints: 50 });
    await backdate(member._id, { createdAt: old });

    assert.deepEqual(await downgradeInactive(now), { downgraded: 1 });
    let fresh = await Customer.findById(idle._id);
    assert.equal(fresh.customerTier, 'SILVER');
    assert.equal(fresh.tierPoints, DEFAULT_TIER_CONFIG.tiers[1].minPoints);
    assert.equal(fresh.pointBalance, 0); // số dư đổi quà không đổi
    assert.equal((await Customer.findById(active._id)).customerTier, 'GOLD');
    const n = await Notification.findOne({ userId: user._id }).lean();
    assert.match(n.title, /Bạc/);
    assert.equal((await AuditLog.findOne({ action: 'CUSTOMER_TIER_CHANGE', entityId: idle._id }).lean()).reason, 'INACTIVITY');

    // Chạy lại ngay: không tụt 2 lần
    assert.deepEqual(await downgradeInactive(now), { downgraded: 0 });
    // Thêm 91 ngày vẫn không hoạt động → Member
    await downgradeInactive(new Date(now.getTime() + 91 * DAY));
    fresh = await Customer.findById(idle._id);
    assert.equal(fresh.customerTier, 'MEMBER');
    assert.equal(fresh.tierPoints, 0);
  });

  it('chủ quán đặt số ngày = 0 → không tụt hạng', async () => {
    await request(app).put(URL).set(...auth(BOSS)).send(body(undefined, 0));
    const old = new Date(Date.now() - 400 * DAY);
    const c = await makeCustomer({ customerTier: 'PLATINUM', tierPoints: 9000 });
    await backdate(c._id, { createdAt: old, lastActivityAt: old, tierChangedAt: old });
    assert.deepEqual(await downgradeInactive(), { downgraded: 0 });
  });

  it('/me/tier: hạng hiện tại, hạng kế, điểm còn thiếu, ngày sẽ tụt hạng', async () => {
    const last = new Date('2026-12-01T00:00:00Z');
    const c = await makeCustomer({ customerTier: 'SILVER', tierPoints: 1800, lastActivityAt: last, tierChangedAt: new Date('2026-11-01T00:00:00Z') });
    await backdate(c._id, { createdAt: new Date('2026-10-01T00:00:00Z') });
    const res = await request(app).get('/api/v1/me/tier').set('Authorization', `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id })}`);
    assert.equal(res.status, 200);
    const d = res.body.data;
    assert.equal(d.current.code, 'SILVER');
    assert.equal(d.next.code, 'GOLD');
    assert.equal(d.tierPoints, 1800);
    assert.equal(d.pointsToNext, 1200);
    assert.equal(d.downgradeAt, new Date(last.getTime() + 90 * DAY).toISOString());
    assert.equal(d.tiers.length, 4);

    const staff = await request(app).get('/api/v1/me/tier').set('Authorization', `Bearer ${signToken({ role: 'STAFF' })}`);
    assert.equal(staff.status, 403);
    const noMember = await request(app).get('/api/v1/me/tier').set('Authorization', `Bearer ${signToken({ role: 'CUSTOMER' })}`);
    assert.equal(noMember.status, 404);
  });
});

describe('Hạng thành viên – mỗi quán một cấu hình', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('chủ quán A đổi ngưỡng không ảnh hưởng quán B', async () => {
    const ADMIN = `Bearer ${signToken({ role: 'ADMIN' })}`;
    const tokens = [];
    for (const [i, name] of ['Quán A', 'Quán B'].entries()) {
      const email = `o${i}@diemhen.vn`;
      const res = await request(app).post('/api/v1/stores').set(...auth(ADMIN)).send({ name, owner: { fullName: `Chủ ${name}`, email, phone: `091100000${i}`, password: 'Chuquan@123' } });
      assert.equal(res.status, 201);
      const lg = await request(app).post('/api/v1/auth/login').send({ email, password: 'Chuquan@123' });
      tokens.push(`Bearer ${lg.body.data.accessToken}`);
    }
    const put = await request(app).put(URL).set(...auth(tokens[0])).send(body([0, 500, 900, 2000], 30));
    assert.equal(put.status, 200);
    const a = await request(app).get(URL).set(...auth(tokens[0]));
    const b = await request(app).get(URL).set(...auth(tokens[1]));
    assert.equal(a.body.data.tiers[1].minPoints, 500);
    assert.equal(b.body.data.tiers[1].minPoints, 1000);
    assert.equal(b.body.data.inactivityDays, 90);
  });
});
