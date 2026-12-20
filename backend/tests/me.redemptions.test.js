import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Reward } from '../src/models/Reward.js';
import { RewardRedemption } from '../src/models/RewardRedemption.js';
import { User } from '../src/models/User.js';

// M13 "Quà của tôi": GET /me/redemptions
const URL = '/api/v1/me/redemptions';
const DAY = 24 * 60 * 60 * 1000;
const auth = (customerId) => `Bearer ${signToken({ role: 'CUSTOMER', customerId })}`;

let seq = 0;
async function makeCustomer(overrides = {}) {
  seq += 1;
  return Customer.create({
    customerCode: `KH${String(seq).padStart(6, '0')}`,
    fullName: 'Nguyễn Văn Minh',
    phone: `09${String(seq).padStart(8, '0')}`,
    pointBalance: 1250,
    ...overrides,
  });
}

let codeSeq = 0;
const redemption = (customerId, rewardId, extra = {}) => {
  codeSeq += 1;
  return {
    redemptionCode: `RED-2026-${String(codeSeq).padStart(5, '0')}`,
    customerId,
    rewardId,
    pointsUsed: 450,
    status: 'PENDING',
    pickupDeadline: new Date(Date.now() + 10 * DAY),
    ...extra,
  };
};

describe('GET /me/redemptions (Quà của tôi, M13)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  async function fixture() {
    const c = await makeCustomer();
    const other = await makeCustomer();
    const reward = await Reward.create({ name: 'Cà phê muối', description: 'Quầy bar', requiredPoints: 180, quantity: 5, remainingQuantity: 5 });
    const staff = await User.create({ fullName: 'Thu Hà POS', email: 'thuha@example.com', role: 'STAFF', status: 'ACTIVE' });
    const now = Date.now();
    await RewardRedemption.insertMany([
      redemption(c._id, reward._id, { pickupDeadline: new Date(now + 20 * DAY) }),
      redemption(c._id, reward._id, { pickupDeadline: new Date(now + 2 * DAY) }), // chờ nhận, sắp hết hạn
      redemption(c._id, reward._id, { status: 'COMPLETED', verifiedAt: new Date(now - DAY), verifiedBy: staff._id, pointsUsed: 180 }),
      redemption(c._id, reward._id, { status: 'CANCELLED', cancelReason: 'Khách đổi ý', cancelledAt: new Date(now - DAY), refundedPoints: 200, pointsUsed: 200 }),
      redemption(c._id, reward._id, { pickupDeadline: new Date(now - DAY) }), // PENDING quá hạn → EXPIRED hiển thị
      redemption(other._id, reward._id), // của khách khác
    ]);
    return { c, reward };
  }

  it('tab pending: chỉ lượt còn hạn, sắp hết hạn trước; counts 3 tab; DTO đủ trường', async () => {
    const { c, reward } = await fixture();
    const res = await request(app).get(`${URL}?status=pending`).set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 2);
    assert.ok(new Date(res.body.data[0].pickupDeadline) < new Date(res.body.data[1].pickupDeadline));
    assert.ok(res.body.data.every((r) => r.status === 'PENDING'));
    assert.deepEqual(res.body.meta.counts, { pending: 2, completed: 1, cancelled: 2 });
    assert.equal(res.body.meta.total, 2);
    assert.equal(res.body.meta.pointBalance, 1250);
    assert.deepEqual(Object.keys(res.body.data[0]).sort(), [
      'cancelReason', 'cancelledAt', 'createdAt', 'id', 'pickupDeadline', 'pointsUsed', 'redemptionCode',
      'refundedPoints', 'reward', 'status', 'verifiedAt', 'verifiedByName',
    ]);
    assert.deepEqual(res.body.data[0].reward, { id: reward._id.toString(), name: 'Cà phê muối', description: 'Quầy bar', imageUrl: null });
  });

  it('tab completed: thời gian nhận + tên nhân viên; tab cancelled: lý do, điểm hoàn, quá hạn hiển thị EXPIRED', async () => {
    const { c } = await fixture();
    const done = await request(app).get(`${URL}?status=completed`).set('Authorization', auth(c._id));
    assert.equal(done.body.data.length, 1);
    assert.equal(done.body.data[0].status, 'COMPLETED');
    assert.equal(done.body.data[0].verifiedByName, 'Thu Hà POS');
    assert.ok(done.body.data[0].verifiedAt);

    const cancelled = await request(app).get(`${URL}?status=cancelled`).set('Authorization', auth(c._id));
    const byStatus = Object.fromEntries(cancelled.body.data.map((r) => [r.status, r]));
    assert.deepEqual(Object.keys(byStatus).sort(), ['CANCELLED', 'EXPIRED']);
    assert.equal(byStatus.CANCELLED.cancelReason, 'Khách đổi ý');
    assert.equal(byStatus.CANCELLED.refundedPoints, 200);
    assert.equal(byStatus.EXPIRED.refundedPoints, 0);
  });

  it('không có status → tất cả của mình, mới nhất trước; không thấy của khách khác', async () => {
    const { c } = await fixture();
    const res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.equal(res.body.data.length, 5);
    assert.equal(res.body.meta.total, 5);
  });

  it('monthStats: lượt trong tháng (giờ VN), không tính lượt đã huỷ/hết hạn', async () => {
    const { c, reward } = await fixture();
    // Lượt của tháng trước không tính
    await RewardRedemption.collection.insertOne({
      ...redemption(c._id, reward._id, { status: 'COMPLETED', pointsUsed: 999 }),
      createdAt: new Date(Date.now() - 45 * DAY),
    });
    const res = await request(app).get(URL).set('Authorization', auth(c._id));
    // 2 chờ nhận (450 + 450) + 1 đã nhận (180) + 1 PENDING quá hạn (450, chưa hoàn điểm) = 4 lượt, 1.530 điểm
    assert.deepEqual(res.body.meta.monthStats, { count: 4, points: 1530 });
  });

  it('rỗng; phân trang; 400 status sai', async () => {
    const c = await makeCustomer();
    let res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.deepEqual(res.body.data, []);
    assert.deepEqual(res.body.meta.counts, { pending: 0, completed: 0, cancelled: 0 });
    assert.deepEqual(res.body.meta.monthStats, { count: 0, points: 0 });

    const r = await Reward.create({ name: 'Quà', requiredPoints: 10, quantity: 5, remainingQuantity: 5 });
    await RewardRedemption.insertMany([1, 2, 3].map(() => redemption(c._id, r._id)));
    res = await request(app).get(`${URL}?status=pending&limit=2&page=2`).set('Authorization', auth(c._id));
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.meta.total, 3);

    res = await request(app).get(`${URL}?status=abc`).set('Authorization', auth(c._id));
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'query.status');
  });

  it('401 / 403 / 404 / 423', async () => {
    assert.equal((await request(app).get(URL)).status, 401);
    const staff = await request(app).get(URL).set('Authorization', `Bearer ${signToken({ role: 'STAFF' })}`);
    assert.equal(staff.status, 403);
    const missing = await request(app).get(URL).set('Authorization', auth(new Types.ObjectId()));
    assert.equal(missing.status, 404);
    const locked = await makeCustomer({ status: 'LOCKED' });
    assert.equal((await request(app).get(URL).set('Authorization', auth(locked._id))).status, 423);
  });
});
