import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Campaign } from '../src/models/Campaign.js';
import { CampaignClaim } from '../src/models/CampaignClaim.js';
import { CampaignVoucher } from '../src/models/CampaignVoucher.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Notification } from '../src/models/Notification.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { Voucher } from '../src/models/Voucher.js';

// UC-44 / UC-45 / UC-46: POST /campaigns/:id/claim
const url = (id) => `/api/v1/campaigns/${id}/claim`;
const DAY = 24 * 60 * 60 * 1000;
const at = (days) => new Date(Date.now() + days * DAY);
const newKey = () => crypto.randomUUID();

let seq = 0;
// Mỗi khách có userId cố định để Idempotency-Key gắn đúng người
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

async function makeVoucher(overrides = {}) {
  return Voucher.create({ name: 'Giảm 50.000đ giờ chơi', discountType: 'FIXED', discountValue: 50000, validDurationDays: 7, ...overrides });
}

// Campaign đang mở + phân bổ voucher
async function makeCampaign({ quantity = 10, voucher, start = -1, end = 5, announce = -2, ...extra } = {}) {
  const v = voucher ?? (await makeVoucher());
  const c = await Campaign.create({
    name: 'Giờ vàng Pocket',
    claimMode: 'FREE',
    status: 'PUBLISHED',
    announceAt: at(announce),
    claimStartAt: at(start),
    claimEndAt: at(end),
    ...extra,
  });
  await CampaignVoucher.create({ campaignId: c._id, voucherId: v._id, totalQuantity: quantity, remainingQuantity: quantity });
  return { campaign: c, voucher: v };
}

const claim = (campaign, customer, key = newKey()) =>
  request(app).post(url(campaign._id)).set('Authorization', customer.token).set('Idempotency-Key', key);

const remaining = async (campaign) =>
  (await CampaignVoucher.find({ campaignId: campaign._id })).reduce((s, a) => s + a.remainingQuantity, 0);

describe('POST /campaigns/:id/claim (UC-44, UC-45, UC-46)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  // ---------------- Luồng chính ----------------
  it('201 FREE: cấp voucher, tồn kho −1, không trừ điểm, không ghi sổ cái', async () => {
    const cu = await makeCustomer({ pointBalance: 100 });
    const { campaign, voucher } = await makeCampaign({ quantity: 10 });
    const before = Date.now();

    const res = await claim(campaign, cu);
    assert.equal(res.status, 201);
    assert.ok(res.headers['x-request-id']);
    const d = res.body.data;
    assert.match(d.customerVoucher.voucherCode, /^VC[A-Z2-9]{10}$/);
    assert.equal(d.customerVoucher.status, 'AVAILABLE');
    assert.equal(d.customerVoucher.claimMode, 'FREE');
    assert.equal(d.customerVoucher.voucher.id, voucher._id.toString());
    assert.equal(d.customerVoucher.voucher.name, 'Giảm 50.000đ giờ chơi');
    const exp = new Date(d.customerVoucher.expiresAt).getTime() - new Date(d.customerVoucher.issuedAt).getTime();
    assert.equal(exp, 7 * DAY);
    assert.ok(new Date(d.customerVoucher.issuedAt).getTime() >= before - 1000);
    assert.equal(d.pointsUsed, 0);
    assert.equal(d.pointBalance, 100);
    assert.deepEqual(d.campaign, { id: campaign._id.toString(), remainingQuantity: 9, myClaimedCount: 1 });

    assert.equal(await remaining(campaign), 9);
    const alloc = await CampaignVoucher.findOne({ campaignId: campaign._id });
    assert.equal(alloc.claimedQuantity, 1);
    const cv = await CustomerVoucher.findOne({ customerId: cu._id });
    assert.equal(cv.voucherCode, d.customerVoucher.voucherCode);
    assert.equal(cv.campaignId.toString(), campaign._id.toString());
    const cl = await CampaignClaim.findOne({ customerId: cu._id });
    assert.equal(cl.claimSeq, 1);
    assert.equal(cl.customerVoucherId.toString(), cv._id.toString());
    assert.equal(await PointTransaction.countDocuments(), 0);
    assert.equal((await Customer.findById(cu._id)).pointBalance, 100);
  });

  it('201 POINTS: trừ điểm + cấp voucher + PointTransaction CLAIM_VOUCHER cùng lúc', async () => {
    const cu = await makeCustomer({ pointBalance: 1250, totalPointsSpent: 100 });
    const { campaign } = await makeCampaign({ claimMode: 'POINTS', pointsRequired: 200 });

    const res = await claim(campaign, cu);
    assert.equal(res.status, 201);
    assert.equal(res.body.data.pointsUsed, 200);
    assert.equal(res.body.data.pointBalance, 1050);
    assert.equal(res.body.data.customerVoucher.pointsUsed, 200);
    assert.equal(res.body.data.customerVoucher.claimMode, 'POINTS');

    const c = await Customer.findById(cu._id);
    assert.equal(c.pointBalance, 1050);
    assert.equal(c.totalPointsSpent, 300);
    const pt = await PointTransaction.findOne({ customerId: cu._id });
    assert.equal(pt.type, 'CLAIM_VOUCHER');
    assert.equal(pt.points, -200);
    assert.equal(pt.balanceBefore, 1250);
    assert.equal(pt.balanceAfter, 1050);
    assert.match(pt.transactionCode, /^PT\d{8}$/);
    assert.equal(pt.customerVoucherId.toString(), res.body.data.customerVoucher.id);
    assert.match(pt.description, /Giờ vàng Pocket/);
  });

  it('UC-52: nhận voucher → thông báo VOUCHER cho tài khoản khách (FREE không ghi trừ điểm, POINTS ghi số điểm)', async () => {
    const cu = await makeCustomer({ pointBalance: 1000 });
    const { campaign: free } = await makeCampaign();
    const { campaign: paid } = await makeCampaign({ claimMode: 'POINTS', pointsRequired: 1200, name: 'Đổi điểm' });
    const { campaign: paid2 } = await makeCampaign({ claimMode: 'POINTS', pointsRequired: 200 });

    const a = await claim(free, cu);
    assert.equal(a.status, 201);
    const n = await Notification.findOne({ userId: cu.userId });
    assert.equal(n.type, 'VOUCHER');
    assert.equal(n.title, 'Nhận voucher thành công');
    assert.equal(n.referenceType, 'CUSTOMER_VOUCHER');
    assert.equal(n.referenceId.toString(), a.body.data.customerVoucher.id);
    assert.equal(n.referenceCode, a.body.data.customerVoucher.voucherCode);
    assert.match(n.message, /^Bạn đã nhận voucher "Giảm 50.000đ giờ chơi"\. Mã VC/);
    assert.match(n.message, /hạn dùng đến ngày \d{2}\/\d{2}\/\d{4}\.$/);

    // Lượt bị từ chối không tạo thông báo; lượt đổi điểm ghi rõ số điểm
    assert.equal((await claim(paid, cu)).status, 422);
    assert.equal((await claim(paid2, cu)).status, 201);
    const all = await Notification.find({ userId: cu.userId }).sort({ createdAt: 1, _id: 1 });
    assert.equal(all.length, 2);
    assert.match(all[1].message, /\(trừ 200 điểm\)/);
  });

  it('UC-52: tạo thông báo lỗi → voucher vẫn được cấp', async (t) => {
    const cu = await makeCustomer();
    const { campaign } = await makeCampaign();
    t.mock.method(Notification, 'create', async () => {
      throw new Error('mất kết nối giả lập');
    });
    t.mock.method(console, 'error', () => {});
    const res = await claim(campaign, cu);
    assert.equal(res.status, 201);
    assert.equal(await CustomerVoucher.countDocuments(), 1);
    assert.equal(await Notification.countDocuments(), 0);
  });

  it('maxClaimsPerCustomer = 2: nhận được 2 lần, lần 3 → 422 CLAIM_LIMIT_REACHED', async () => {
    const cu = await makeCustomer();
    const { campaign } = await makeCampaign({ maxClaimsPerCustomer: 2 });
    assert.equal((await claim(campaign, cu)).status, 201);
    const second = await claim(campaign, cu);
    assert.equal(second.body.data.campaign.myClaimedCount, 2);
    const third = await claim(campaign, cu);
    assert.equal(third.status, 422);
    assert.equal(third.body.error.code, 'CLAIM_LIMIT_REACHED');
    assert.equal(third.body.error.details[0].maxClaimsPerCustomer, 2);
    assert.equal(await CustomerVoucher.countDocuments({ customerId: cu._id }), 2);
    assert.equal(await remaining(campaign), 8);
  });

  it('monthlyCapPerCustomer: đủ số lượt trong tháng → CLAIM_LIMIT_REACHED', async () => {
    const cu = await makeCustomer();
    const { campaign } = await makeCampaign({ maxClaimsPerCustomer: 5, monthlyCapPerCustomer: 1 });
    assert.equal((await claim(campaign, cu)).status, 201);
    const res = await claim(campaign, cu);
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'CLAIM_LIMIT_REACHED');
  });

  it('nhiều mẫu voucher: mẫu đầu hết suất thì cấp mẫu tiếp theo', async () => {
    const cu = await makeCustomer();
    const { campaign } = await makeCampaign({ quantity: 0 });
    const v2 = await makeVoucher({ name: 'Tặng nước' });
    await CampaignVoucher.create({ campaignId: campaign._id, voucherId: v2._id, totalQuantity: 3, remainingQuantity: 3 });
    const res = await claim(campaign, cu);
    assert.equal(res.status, 201);
    assert.equal(res.body.data.customerVoucher.voucher.name, 'Tặng nước');
    assert.equal(res.body.data.campaign.remainingQuantity, 2);
  });

  // ---------------- Ngoại lệ ----------------
  it('422 INSUFFICIENT_POINTS: details có điểm cần/đang có; không thay đổi dữ liệu', async () => {
    const cu = await makeCustomer({ pointBalance: 120 });
    const { campaign } = await makeCampaign({ claimMode: 'POINTS', pointsRequired: 350, quantity: 5 });
    const res = await claim(campaign, cu);
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'INSUFFICIENT_POINTS');
    assert.deepEqual(
      { pointsRequired: res.body.error.details[0].pointsRequired, pointBalance: res.body.error.details[0].pointBalance },
      { pointsRequired: 350, pointBalance: 120 },
    );
    assert.equal(await remaining(campaign), 5);
    assert.equal(await CampaignClaim.countDocuments(), 0);
    assert.equal(await CustomerVoucher.countDocuments(), 0);
    assert.equal((await Customer.findById(cu._id)).pointBalance, 120);
  });

  it('409 SOLD_OUT: hết suất; lượt nhận bị rollback, không trừ điểm', async () => {
    const cu = await makeCustomer({ pointBalance: 500 });
    const { campaign } = await makeCampaign({ quantity: 0, claimMode: 'POINTS', pointsRequired: 100 });
    const res = await claim(campaign, cu);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'SOLD_OUT');
    assert.equal(await CampaignClaim.countDocuments(), 0);
    assert.equal((await Customer.findById(cu._id)).pointBalance, 500);
    assert.equal(await PointTransaction.countDocuments(), 0);
  });

  it('422 CAMPAIGN_NOT_OPEN: sắp mở hoặc đã kết thúc', async () => {
    const cu = await makeCustomer();
    const { campaign: upcoming } = await makeCampaign({ start: 1, end: 3 });
    const { campaign: ended } = await makeCampaign({ announce: -10, start: -9, end: -1 });
    for (const c of [upcoming, ended]) {
      const res = await claim(c, cu);
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'CAMPAIGN_NOT_OPEN');
    }
    assert.equal(await CustomerVoucher.countDocuments(), 0);
  });

  it('404 NOT_FOUND: nháp, huỷ, chưa công bố hoặc không tồn tại; 400 khi id sai định dạng', async () => {
    const cu = await makeCustomer();
    const { campaign: draft } = await makeCampaign({ status: 'DRAFT' });
    const { campaign: cancelled } = await makeCampaign({ status: 'CANCELLED' });
    const { campaign: hidden } = await makeCampaign({ announce: 1, start: 2, end: 3 });
    for (const c of [draft, cancelled, hidden, { _id: new Types.ObjectId() }]) {
      const res = await claim(c, cu);
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'NOT_FOUND');
    }
    const bad = await request(app).post(url('abc')).set('Authorization', cu.token).set('Idempotency-Key', newKey());
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.details[0].field, 'params.id');
  });

  it('rollback: mẫu voucher không còn → lỗi, tồn kho/điểm/lượt nhận giữ nguyên', async () => {
    const cu = await makeCustomer({ pointBalance: 500 });
    const { campaign, voucher } = await makeCampaign({ claimMode: 'POINTS', pointsRequired: 100, quantity: 3 });
    await Voucher.deleteOne({ _id: voucher._id });
    const res = await claim(campaign, cu);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INVALID_STATE');
    assert.equal(await remaining(campaign), 3);
    assert.equal(await CampaignClaim.countDocuments(), 0);
    assert.equal((await Customer.findById(cu._id)).pointBalance, 500);
  });

  // ---------------- Idempotency-Key ----------------
  it('Idempotency: gửi lại cùng key → trả đúng response cũ, chỉ cấp 1 voucher, trừ điểm 1 lần', async () => {
    const cu = await makeCustomer({ pointBalance: 1000 });
    const { campaign } = await makeCampaign({ claimMode: 'POINTS', pointsRequired: 200, maxClaimsPerCustomer: 5 });
    const key = newKey();
    const first = await claim(campaign, cu, key);
    const again = await claim(campaign, cu, key);
    assert.equal(first.status, 201);
    assert.equal(again.status, 201);
    assert.equal(again.headers['idempotent-replay'], 'true');
    assert.deepEqual(again.body, first.body);
    assert.equal(await CustomerVoucher.countDocuments(), 1);
    assert.equal((await Customer.findById(cu._id)).pointBalance, 800);
  });

  it('Idempotency: thiếu/sai key → 400; cùng key cho chương trình khác → 400', async () => {
    const cu = await makeCustomer();
    const { campaign } = await makeCampaign();
    const { campaign: other } = await makeCampaign();
    const missing = await request(app).post(url(campaign._id)).set('Authorization', cu.token);
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.details[0].field, 'header.Idempotency-Key');
    const short = await claim(campaign, cu, 'abc');
    assert.equal(short.status, 400);

    const key = newKey();
    assert.equal((await claim(campaign, cu, key)).status, 201);
    const reused = await claim(other, cu, key);
    assert.equal(reused.status, 400);
    assert.equal(reused.body.error.code, 'VALIDATION_ERROR');
    assert.equal(await CustomerVoucher.countDocuments(), 1);
  });

  it('Idempotency: cùng key nhưng khác người dùng → xử lý độc lập', async () => {
    const a = await makeCustomer();
    const b = await makeCustomer();
    const { campaign } = await makeCampaign();
    const key = newKey();
    assert.equal((await claim(campaign, a, key)).status, 201);
    assert.equal((await claim(campaign, b, key)).status, 201);
    assert.equal(await CustomerVoucher.countDocuments(), 2);
  });

  // ---------------- Race ----------------
  it('race: còn 1 suất, 8 khách bấm cùng lúc → đúng 1 thành công, remaining = 0, người thua không bị trừ điểm', async () => {
    const customers = await Promise.all(Array.from({ length: 8 }, () => makeCustomer({ pointBalance: 500 })));
    const { campaign } = await makeCampaign({ quantity: 1, claimMode: 'POINTS', pointsRequired: 100 });

    const results = await Promise.all(customers.map((c) => claim(campaign, c)));
    const ok = results.filter((r) => r.status === 201);
    assert.equal(ok.length, 1);
    for (const r of results.filter((x) => x.status !== 201)) {
      assert.equal(r.status, 409);
      assert.equal(r.body.error.code, 'SOLD_OUT');
    }
    assert.equal(await remaining(campaign), 0);
    assert.equal(await CustomerVoucher.countDocuments(), 1);
    assert.equal(await PointTransaction.countDocuments(), 1);
    const balances = (await Customer.find({ _id: { $in: customers.map((c) => c._id) } })).map((c) => c.pointBalance).sort();
    assert.deepEqual(balances, [400, 500, 500, 500, 500, 500, 500, 500]);
  });

  it('race: 1 khách bấm liên tục (key khác nhau) → không vượt giới hạn, trừ điểm 1 lần', async () => {
    const cu = await makeCustomer({ pointBalance: 1000 });
    const { campaign } = await makeCampaign({ quantity: 10, claimMode: 'POINTS', pointsRequired: 100, maxClaimsPerCustomer: 1 });

    const results = await Promise.all(Array.from({ length: 5 }, () => claim(campaign, cu)));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    for (const r of results.filter((x) => x.status !== 201)) {
      assert.equal(r.body.error.code, 'CLAIM_LIMIT_REACHED');
    }
    assert.equal(await CustomerVoucher.countDocuments(), 1);
    assert.equal((await Customer.findById(cu._id)).pointBalance, 900);
    assert.equal(await remaining(campaign), 9);
  });

  // ---------------- Phân quyền / hồ sơ ----------------
  it('401 thiếu token; 403 Boss/Staff; 423 hồ sơ khoá', async () => {
    const { campaign } = await makeCampaign();
    const noAuth = await request(app).post(url(campaign._id)).set('Idempotency-Key', newKey());
    assert.equal(noAuth.status, 401);

    for (const role of ['BOSS', 'STAFF']) {
      const res = await request(app)
        .post(url(campaign._id))
        .set('Authorization', `Bearer ${signToken({ role })}`)
        .set('Idempotency-Key', newKey());
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'FORBIDDEN');
    }

    const locked = await makeCustomer({ status: 'LOCKED' });
    const res = await claim(campaign, locked);
    assert.equal(res.status, 423);
    assert.equal(await remaining(campaign), 10);
  });
});
