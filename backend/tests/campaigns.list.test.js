import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Campaign } from '../src/models/Campaign.js';
import { CampaignVoucher } from '../src/models/CampaignVoucher.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Voucher } from '../src/models/Voucher.js';

// UC-43: GET /campaigns (phía khách)
const URL = '/api/v1/campaigns';
const auth = (customerId) => `Bearer ${signToken({ role: 'CUSTOMER', customerId })}`;
const DAY = 24 * 60 * 60 * 1000;

let seq = 0;
async function makeCustomer(overrides = {}) {
  seq += 1;
  return Customer.create({
    customerCode: `KH${String(seq).padStart(6, '0')}`,
    fullName: 'Nguyễn Văn Minh',
    phone: `09${String(seq).padStart(8, '0')}`,
    ...overrides,
  });
}

// Thời gian tương đối theo ngày so với hiện tại
const at = (days) => new Date(Date.now() + days * DAY);
const campaign = (name, { announce = -2, start = -1, end = 5, ...extra } = {}) => ({
  name,
  claimMode: 'FREE',
  status: 'PUBLISHED',
  announceAt: at(announce),
  claimStartAt: at(start),
  claimEndAt: at(end),
  ...extra,
});

describe('GET /campaigns (UC-43, khách hàng)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('200: chỉ PUBLISHED đã công bố và chưa kết thúc, trạng thái hiển thị, tồn kho, lượt đã nhận', async () => {
    const c = await makeCustomer({ pointBalance: 100 });
    const v = await Voucher.create({ name: 'Giảm 10%', discountType: 'PERCENT', discountValue: 10, validDurationDays: 7 });
    const [active, upcoming, soldOut, points, claimed] = await Campaign.insertMany([
      campaign('Đang mở', { end: 3 }),
      campaign('Sắp mở', { start: 1, end: 6 }),
      campaign('Hết suất', { end: 4 }),
      campaign('Đổi điểm', { end: 7, claimMode: 'POINTS', pointsRequired: 200 }),
      campaign('Đã nhận đủ', { end: 8, maxClaimsPerCustomer: 1 }),
      campaign('Nháp', { status: 'DRAFT' }),
      campaign('Đã huỷ', { status: 'CANCELLED' }),
      campaign('Chưa công bố', { announce: 1, start: 2, end: 9 }),
      campaign('Đã kết thúc', { announce: -10, start: -9, end: -1 }),
    ]);
    await CampaignVoucher.insertMany([
      { campaignId: active._id, voucherId: v._id, totalQuantity: 100, claimedQuantity: 40, remainingQuantity: 60 },
      { campaignId: upcoming._id, voucherId: v._id, totalQuantity: 50, remainingQuantity: 50 },
      { campaignId: soldOut._id, voucherId: v._id, totalQuantity: 10, claimedQuantity: 10, remainingQuantity: 0 },
      { campaignId: points._id, voucherId: v._id, totalQuantity: 20, remainingQuantity: 20 },
      { campaignId: claimed._id, voucherId: v._id, totalQuantity: 20, remainingQuantity: 19 },
    ]);
    await CustomerVoucher.create({
      voucherCode: 'VC000001',
      customerId: c._id,
      voucherId: v._id,
      campaignId: claimed._id,
      issuedAt: new Date(),
      expiresAt: at(7),
    });

    const res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    // Sắp theo claimEndAt tăng dần
    assert.deepEqual(res.body.data.map((x) => x.name), ['Đang mở', 'Hết suất', 'Sắp mở', 'Đổi điểm', 'Đã nhận đủ']);
    const by = Object.fromEntries(res.body.data.map((x) => [x.name, x]));

    assert.equal(by['Đang mở'].displayStatus, 'ACTIVE');
    assert.equal(by['Đang mở'].totalQuantity, 100);
    assert.equal(by['Đang mở'].remainingQuantity, 60);
    assert.equal(by['Đang mở'].canClaim, true);
    assert.equal(by['Sắp mở'].displayStatus, 'UPCOMING');
    assert.equal(by['Sắp mở'].canClaim, false);
    assert.equal(by['Hết suất'].displayStatus, 'SOLD_OUT');
    assert.equal(by['Hết suất'].canClaim, false);
    assert.equal(by['Đổi điểm'].displayStatus, 'ACTIVE');
    assert.equal(by['Đổi điểm'].canClaim, false); // thiếu điểm (100 < 200)
    assert.equal(by['Đã nhận đủ'].myClaimedCount, 1);
    assert.equal(by['Đã nhận đủ'].canClaim, false);

    assert.equal(res.body.meta.total, 5);
    assert.ok(Math.abs(new Date(res.body.meta.serverTime) - Date.now()) < 60_000);
    assert.equal(typeof by['Đang mở'].claimEndAt, 'string');
    assert.equal(by['Đang mở'].status, undefined); // không lộ trạng thái lưu nội bộ
  });

  it('chiến dịch chưa phân bổ voucher: tồn kho 0 → SOLD_OUT khi đang trong giờ nhận', async () => {
    const c = await makeCustomer();
    await Campaign.create(campaign('Trống'));
    const res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.equal(res.body.data[0].remainingQuantity, 0);
    assert.equal(res.body.data[0].displayStatus, 'SOLD_OUT');
  });

  it('200: không có chương trình → rỗng; phân trang', async () => {
    const c = await makeCustomer();
    let res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.deepEqual(res.body.data, []);

    await Campaign.insertMany([campaign('A', { end: 1 }), campaign('B', { end: 2 }), campaign('C', { end: 3 })]);
    res = await request(app).get(`${URL}?limit=2&page=2`).set('Authorization', auth(c._id));
    assert.deepEqual(res.body.data.map((x) => x.name), ['C']);
    assert.equal(res.body.meta.total, 3);
  });

  // M12: tab Đang mở / Sắp mở / Đã kết thúc + lọc FREE / Đổi điểm
  it('tab=active|upcoming|ended + claimMode; meta.counts theo tab (có áp claimMode); meta.pointBalance', async () => {
    const c = await makeCustomer({ pointBalance: 321 });
    await Campaign.insertMany([
      campaign('Mở FREE', { end: 3 }),
      campaign('Mở POINTS', { end: 2, claimMode: 'POINTS', pointsRequired: 100 }),
      campaign('Sắp mở', { start: 1, end: 6 }),
      campaign('Kết thúc cũ', { announce: -20, start: -19, end: -10 }),
      campaign('Kết thúc gần', { announce: -10, start: -9, end: -1, claimMode: 'POINTS', pointsRequired: 50 }),
      campaign('Nháp đã hết hạn', { announce: -10, start: -9, end: -1, status: 'DRAFT' }),
    ]);
    const get = (qs) => request(app).get(`${URL}?${qs}`).set('Authorization', auth(c._id));

    let res = await get('tab=active');
    assert.deepEqual(res.body.data.map((x) => x.name), ['Mở POINTS', 'Mở FREE']);
    assert.deepEqual(res.body.meta.counts, { active: 2, upcoming: 1, ended: 2 });
    assert.equal(res.body.meta.total, 2);
    assert.equal(res.body.meta.pointBalance, 321);

    res = await get('tab=upcoming');
    assert.deepEqual(res.body.data.map((x) => x.displayStatus), ['UPCOMING']);

    res = await get('tab=ended');
    // Kết thúc gần nhất trước, trạng thái ENDED, không cho nhận
    assert.deepEqual(res.body.data.map((x) => x.name), ['Kết thúc gần', 'Kết thúc cũ']);
    assert.ok(res.body.data.every((x) => x.displayStatus === 'ENDED' && x.canClaim === false));

    res = await get('tab=active&claimMode=FREE');
    assert.deepEqual(res.body.data.map((x) => x.name), ['Mở FREE']);
    assert.deepEqual(res.body.meta.counts, { active: 1, upcoming: 1, ended: 1 });

    res = await get('claimMode=POINTS');
    assert.deepEqual(res.body.data.map((x) => x.name), ['Mở POINTS']); // mặc định: chưa kết thúc

    res = await get('tab=abc&claimMode=x');
    assert.equal(res.status, 400);
    assert.deepEqual(res.body.error.details.map((d) => d.field).sort(), ['query.claimMode', 'query.tab']);
  });

  it('400 / 401 / 403 / 404 / 423', async () => {
    const c = await makeCustomer();
    let res = await request(app).get(`${URL}?page=0`).set('Authorization', auth(c._id));
    assert.equal(res.status, 400);
    assert.equal(res.body.error.details[0].field, 'query.page');

    res = await request(app).get(URL);
    assert.equal(res.status, 401);

    res = await request(app).get(URL).set('Authorization', `Bearer ${signToken({ role: 'STAFF' })}`);
    assert.equal(res.status, 403);

    res = await request(app).get(URL).set('Authorization', auth(new Types.ObjectId()));
    assert.equal(res.status, 404);

    const locked = await makeCustomer({ status: 'LOCKED' });
    res = await request(app).get(URL).set('Authorization', auth(locked._id));
    assert.equal(res.status, 423);
  });
});
