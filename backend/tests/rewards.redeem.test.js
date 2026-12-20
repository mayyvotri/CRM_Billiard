import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Notification } from '../src/models/Notification.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { Reward } from '../src/models/Reward.js';
import { RewardRedemption } from '../src/models/RewardRedemption.js';
import { pickupDeadlineOf } from '../src/services/reward.service.js';

// UC-36: POST /rewards/:id/redeem
const url = (id) => `/api/v1/rewards/${id}/redeem`;
const DAY = 24 * 60 * 60 * 1000;
const newKey = () => crypto.randomUUID();

let seq = 0;
async function makeCustomer(overrides = {}) {
  seq += 1;
  const c = await Customer.create({
    customerCode: `KH${String(seq).padStart(6, '0')}`,
    fullName: 'Nguyễn Văn Minh',
    phone: `09${String(seq).padStart(8, '0')}`,
    ...overrides,
  });
  c.userId = new Types.ObjectId(); // tài khoản đăng nhập (nhận thông báo UC-52)
  c.token = `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id, userId: c.userId })}`;
  return c;
}

const makeReward = (extra = {}) =>
  Reward.create({ name: '01 Giờ chơi Pocket', requiredPoints: 450, quantity: 10, remainingQuantity: 10, pickupDays: 30, ...extra });

const redeem = (reward, customer, key = newKey(), body) => {
  const req = request(app).post(url(reward._id)).set('Authorization', customer.token).set('Idempotency-Key', key);
  return body ? req.send(body) : req;
};

describe('POST /rewards/:id/redeem (UC-36)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('201: trừ điểm, tồn kho −1, lượt PENDING có mã RED-năm-xxxxx + hạn nhận, sổ cái REDEEM', async () => {
    const c = await makeCustomer({ pointBalance: 1250, totalPointsSpent: 50 });
    const r = await makeReward();
    const res = await redeem(r, c);

    assert.equal(res.status, 201);
    const d = res.body.data;
    assert.equal(d.pointBalance, 800);
    assert.equal(d.remainingQuantity, 9);
    const year = new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
    assert.equal(d.redemption.redemptionCode, `RED-${year}-00001`);
    assert.equal(d.redemption.status, 'PENDING');
    assert.equal(d.redemption.pointsUsed, 450);
    assert.deepEqual(d.redemption.reward, { id: r._id.toString(), name: '01 Giờ chơi Pocket', description: '', imageUrl: null });
    assert.equal(d.redemption.verifiedAt, null);
    assert.equal(d.redemption.refundedPoints, 0);

    // Hạn nhận = 23:59:59.999 giờ VN của (hôm nay + 30 ngày)
    const deadline = new Date(d.redemption.pickupDeadline);
    const vn = new Date(deadline.getTime() + 7 * 3600_000);
    assert.equal(`${vn.getUTCHours()}:${vn.getUTCMinutes()}:${vn.getUTCSeconds()}`, '23:59:59');
    const days = Math.round((deadline - Date.now()) / DAY);
    assert.ok(days >= 30 && days <= 31);

    const customer = await Customer.findById(c._id);
    assert.equal(customer.pointBalance, 800);
    assert.equal(customer.totalPointsSpent, 500);
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 9);
    const pt = await PointTransaction.findOne({ customerId: c._id });
    assert.equal(pt.type, 'REDEEM');
    assert.equal(pt.points, -450);
    assert.equal(pt.balanceBefore, 1250);
    assert.equal(pt.balanceAfter, 800);
    assert.equal(pt.rewardRedemptionId.toString(), d.redemption.id);
    assert.match(pt.description, /01 Giờ chơi Pocket/);

    // Lượt sau tăng số thứ tự (khách khác: 1 khách không giữ trùng quà chưa nhận)
    const again = await redeem(r, await makeCustomer({ pointBalance: 1000 }));
    assert.equal(again.body.data.redemption.redemptionCode, `RED-${year}-00002`);
  });

  it('UC-52: thành công → 1 thông báo "Đổi quà thành công" cho tài khoản khách; lỗi/replay không tạo thêm', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward();
    const key = newKey();
    const res = await redeem(r, c, key);
    assert.equal(res.status, 201);
    const red = res.body.data.redemption;

    const list = await Notification.find({ userId: c.userId });
    assert.equal(list.length, 1);
    const n = list[0];
    assert.equal(n.type, 'POINT_SPEND');
    assert.equal(n.title, 'Đổi quà thành công');
    assert.equal(n.referenceType, 'REWARD_REDEMPTION');
    assert.equal(n.referenceId.toString(), red.id);
    assert.equal(n.referenceCode, red.redemptionCode);
    assert.equal(n.isRead, false);
    assert.match(n.message, /"01 Giờ chơi Pocket" với 450 điểm/);
    assert.match(n.message, new RegExp(red.redemptionCode));
    assert.match(n.message, /trước ngày \d{2}\/\d{2}\/\d{4}/);

    // Replay cùng key và lượt bị từ chối (không đủ điểm) không tạo thông báo mới
    await redeem(r, c, key);
    const poor = await makeCustomer({ pointBalance: 10 });
    assert.equal((await redeem(r, poor)).status, 422);
    assert.equal(await Notification.countDocuments(), 1);
  });

  it('UC-52: tạo thông báo lỗi → lượt đổi vẫn thành công (không rollback)', async (t) => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward();
    t.mock.method(Notification, 'create', async () => {
      throw new Error('mất kết nối giả lập');
    });
    t.mock.method(console, 'error', () => {});
    const res = await redeem(r, c);
    assert.equal(res.status, 201);
    assert.equal((await Customer.findById(c._id)).pointBalance, 550);
    assert.equal(await RewardRedemption.countDocuments(), 1);
    assert.equal(await Notification.countDocuments(), 0);
  });

  it('pickupDeadlineOf: tính theo ngày giờ VN (gần nửa đêm UTC)', () => {
    // 20/11/2026 18:30 UTC = 21/11/2026 01:30 VN → +7 ngày = 28/11 23:59:59.999 VN = 28/11 16:59:59.999 UTC
    assert.equal(pickupDeadlineOf(new Date('2026-11-20T18:30:00Z'), 7).toISOString(), '2026-11-28T16:59:59.999Z');
  });

  it('bỏ qua số điểm client gửi lên: luôn trừ theo requiredPoints trong DB', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward();
    const res = await redeem(r, c, newKey(), { points: 1, requiredPoints: 1, pointsUsed: 1 });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.redemption.pointsUsed, 450);
    assert.equal((await Customer.findById(c._id)).pointBalance, 550);
  });

  it('422 INSUFFICIENT_POINTS: details có điểm cần/số dư; không thay đổi gì', async () => {
    const c = await makeCustomer({ pointBalance: 120 });
    const r = await makeReward({ requiredPoints: 350 });
    const res = await redeem(r, c);
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'INSUFFICIENT_POINTS');
    assert.equal(res.body.error.details[0].pointsRequired, 350);
    assert.equal(res.body.error.details[0].pointBalance, 120);
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 10);
    assert.equal(await RewardRedemption.countDocuments(), 0);
    assert.equal(await PointTransaction.countDocuments(), 0);
  });

  it('409 SOLD_OUT: hết quà → không trừ điểm', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward({ remainingQuantity: 0 });
    const res = await redeem(r, c);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'SOLD_OUT');
    assert.equal((await Customer.findById(c._id)).pointBalance, 1000);
    assert.equal(await RewardRedemption.countDocuments(), 0);
  });

  it('404 NOT_FOUND: quà ẩn, chưa mở, đã hết hạn, không tồn tại; 400 id sai', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const hidden = await makeReward({ status: 'INACTIVE' });
    const notYet = await makeReward({ startAt: new Date(Date.now() + DAY) });
    const ended = await makeReward({ endAt: new Date(Date.now() - DAY) });
    for (const r of [hidden, notYet, ended, { _id: new Types.ObjectId() }]) {
      const res = await redeem(r, c);
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'NOT_FOUND');
    }
    const bad = await request(app).post(url('abc')).set('Authorization', c.token).set('Idempotency-Key', newKey());
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.details[0].field, 'params.id');
    assert.equal((await Customer.findById(c._id)).pointBalance, 1000);
  });

  it('rollback khi lỗi giữa chừng: điểm và tồn kho giữ nguyên', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward();
    // Giả lập lỗi ở bước tạo lượt đổi: mã RED kế tiếp đã bị chiếm → trùng unique
    const year = new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
    await RewardRedemption.collection.insertOne({
      redemptionCode: `RED-${year}-00001`,
      customerId: new Types.ObjectId(),
      rewardId: r._id,
      pointsUsed: 1,
      status: 'COMPLETED',
      pickupDeadline: new Date(),
    });
    const res = await redeem(r, c);
    assert.equal(res.status, 500);
    assert.equal((await Customer.findById(c._id)).pointBalance, 1000);
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 10);
    assert.equal(await PointTransaction.countDocuments(), 0);
  });

  it('Idempotency: cùng key → trả lại response cũ, trừ điểm 1 lần; thiếu key → 400', async () => {
    const c = await makeCustomer({ pointBalance: 1000 });
    const r = await makeReward();
    const key = newKey();
    const first = await redeem(r, c, key);
    const again = await redeem(r, c, key);
    assert.equal(first.status, 201);
    assert.equal(again.headers['idempotent-replay'], 'true');
    assert.deepEqual(again.body, first.body);
    assert.equal(await RewardRedemption.countDocuments(), 1);
    assert.equal((await Customer.findById(c._id)).pointBalance, 550);

    const missing = await request(app).post(url(r._id)).set('Authorization', c.token);
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.details[0].field, 'header.Idempotency-Key');
  });

  it('race: tồn kho 1, 6 khách đổi cùng lúc → đúng 1 thành công, tồn kho 0, người thua không bị trừ điểm', async () => {
    const customers = await Promise.all(Array.from({ length: 6 }, () => makeCustomer({ pointBalance: 500 })));
    const r = await makeReward({ remainingQuantity: 1 });
    const results = await Promise.all(customers.map((c) => redeem(r, c)));
    assert.equal(results.filter((x) => x.status === 201).length, 1);
    for (const x of results.filter((y) => y.status !== 201)) assert.equal(x.body.error.code, 'SOLD_OUT');
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 0);
    const balances = (await Customer.find({ _id: { $in: customers.map((c) => c._id) } })).map((c) => c.pointBalance).sort();
    assert.deepEqual(balances, [50, 500, 500, 500, 500, 500]);
    assert.equal(await PointTransaction.countDocuments(), 1);
  });

  it('race: 1 khách đủ điểm cho đúng 1 lần bấm đổi liên tục (key khác) → không âm điểm', async () => {
    const c = await makeCustomer({ pointBalance: 500 });
    const r = await makeReward();
    const results = await Promise.all(Array.from({ length: 4 }, () => redeem(r, c)));
    assert.equal(results.filter((x) => x.status === 201).length, 1);
    // Lượt thua: hết điểm, hoặc bị chặn vì đang giữ quà này chưa nhận (tuỳ lượt nào đọc sau khi lượt thắng commit)
    for (const x of results.filter((y) => y.status !== 201)) assert.ok(['INSUFFICIENT_POINTS', 'CLAIM_LIMIT_REACHED'].includes(x.body.error.code), x.body.error.code);
    assert.equal((await Customer.findById(c._id)).pointBalance, 50);
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 9);
  });

  it('401 / 403 Boss-Staff / 423 hồ sơ khoá', async () => {
    const r = await makeReward();
    const noAuth = await request(app).post(url(r._id)).set('Idempotency-Key', newKey());
    assert.equal(noAuth.status, 401);
    for (const role of ['BOSS', 'STAFF']) {
      const res = await request(app)
        .post(url(r._id))
        .set('Authorization', `Bearer ${signToken({ role })}`)
        .set('Idempotency-Key', newKey());
      assert.equal(res.status, 403);
    }
    const locked = await makeCustomer({ status: 'LOCKED', pointBalance: 1000 });
    const res = await redeem(r, locked);
    assert.equal(res.status, 423);
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 10);
  });
});
