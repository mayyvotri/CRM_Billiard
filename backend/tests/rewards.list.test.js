import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Reward } from '../src/models/Reward.js';

// UC-34 (phía khách): GET /rewards
const URL = '/api/v1/rewards';
const auth = (customerId) => `Bearer ${signToken({ role: 'CUSTOMER', customerId })}`;
const DAY = 24 * 60 * 60 * 1000;

let seq = 0;
async function makeCustomer(overrides = {}) {
  seq += 1;
  return Customer.create({
    customerCode: `KH${String(seq).padStart(6, '0')}`,
    fullName: 'Nguyễn Văn Minh',
    phone: `09${String(seq).padStart(8, '0')}`,
    pointBalance: 0,
    ...overrides,
  });
}

const reward = (name, requiredPoints, extra = {}) => ({
  name,
  requiredPoints,
  quantity: 10,
  remainingQuantity: 10,
  ...extra,
});

describe('GET /rewards (UC-34, khách hàng)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('200: chỉ quà ACTIVE trong thời gian hiệu lực, sắp theo điểm tăng dần, canRedeem theo số dư', async () => {
    const c = await makeCustomer({ pointBalance: 300 });
    const now = Date.now();
    await Reward.insertMany([
      reward('Cà phê muối', 180),
      reward('1 giờ Pocket', 450),
      reward('Voucher 50K', 200, { remainingQuantity: 0 }), // hết hàng
      reward('Quà ẩn', 100, { status: 'INACTIVE' }),
      reward('Chưa mở', 100, { startAt: new Date(now + DAY) }),
      reward('Đã hết hạn', 100, { endAt: new Date(now - DAY) }),
      reward('Trong khung', 250, { startAt: new Date(now - DAY), endAt: new Date(now + DAY) }),
    ]);

    const res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    assert.ok(res.headers['x-request-id']);
    assert.deepEqual(
      res.body.data.map((r) => r.name),
      ['Cà phê muối', 'Voucher 50K', 'Trong khung', '1 giờ Pocket'],
    );
    const byName = Object.fromEntries(res.body.data.map((r) => [r.name, r]));
    assert.equal(byName['Cà phê muối'].canRedeem, true);
    assert.equal(byName['Voucher 50K'].outOfStock, true);
    assert.equal(byName['Voucher 50K'].canRedeem, false); // đủ điểm nhưng hết quà
    assert.equal(byName['1 giờ Pocket'].canRedeem, false); // thiếu điểm
    assert.equal(byName['Trong khung'].canRedeem, true);
    assert.equal(typeof byName['Trong khung'].startAt, 'string');
    assert.equal(byName['Cà phê muối'].startAt, null);
    assert.deepEqual(res.body.meta, { page: 1, limit: 20, total: 4, pointBalance: 300 });
    // DTO không lộ trường nội bộ
    assert.equal(byName['Cà phê muối'].quantity, undefined);
    assert.equal(byName['Cà phê muối'].createdBy, undefined);
  });

  it('sort=-requiredPoints và phân trang', async () => {
    const c = await makeCustomer();
    await Reward.insertMany([reward('A', 100), reward('B', 200), reward('C', 300)]);
    const res = await request(app)
      .get(`${URL}?sort=-requiredPoints&page=2&limit=2`)
      .set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((r) => r.name), ['A']);
    assert.equal(res.body.meta.total, 3);
    assert.equal(res.body.meta.page, 2);
  });

  it('sort=-createdAt: mới nhất trước', async () => {
    const c = await makeCustomer();
    await Reward.create(reward('Cũ', 100));
    await Reward.create(reward('Mới', 200));
    const res = await request(app).get(`${URL}?sort=-createdAt`).set('Authorization', auth(c._id));
    assert.deepEqual(res.body.data.map((r) => r.name), ['Mới', 'Cũ']);
  });

  // M13: tìm theo tên, khoảng điểm, chỉ quà đủ điểm; DTO có pickupDays
  it('q / minPoints / maxPoints / affordable lọc đúng; pickupDays trong DTO', async () => {
    const c = await makeCustomer({ pointBalance: 500 });
    await Reward.insertMany([
      reward('Cà phê muối', 180, { pickupDays: 3 }),
      reward('Voucher Carom', 200),
      reward('Combo bia', 350),
      reward('Găng tay Predator', 850),
      reward('Gậy Fury', 3000),
    ]);
    const get = (qs) => request(app).get(`${URL}?${qs}`).set('Authorization', auth(c._id));
    const names = (res) => res.body.data.map((r) => r.name);

    assert.deepEqual(names(await get('q=GĂNG')), ['Găng tay Predator']);
    assert.deepEqual(names(await get('q=.*')), []); // ký tự regex được escape
    assert.deepEqual(names(await get('maxPoints=199')), ['Cà phê muối']);
    assert.deepEqual(names(await get('minPoints=200&maxPoints=500')), ['Voucher Carom', 'Combo bia']);
    assert.deepEqual(names(await get('minPoints=1001')), ['Gậy Fury']);
    const affordable = await get('affordable=true');
    assert.deepEqual(names(affordable), ['Cà phê muối', 'Voucher Carom', 'Combo bia']);
    assert.equal(affordable.body.meta.total, 3);
    assert.deepEqual(names(await get('affordable=true&minPoints=300')), ['Combo bia']);
    assert.equal(names(await get('affordable=false')).length, 5);

    const all = await get('');
    assert.equal(all.body.data[0].pickupDays, 3);
    assert.equal(all.body.data[1].pickupDays, 7); // mặc định 7 ngày (UC-66)

    const bad = await get('minPoints=500&maxPoints=100&affordable=yes');
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body.error.details.map((d) => d.field).sort(), ['query.affordable']);
    const bad2 = await get('minPoints=500&maxPoints=100');
    assert.equal(bad2.status, 400);
    assert.deepEqual(bad2.body.error.details.map((d) => d.field), ['query.maxPoints']);
  });

  it('200: không có quà → mảng rỗng', async () => {
    const c = await makeCustomer();
    const res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, []);
    assert.equal(res.body.meta.total, 0);
  });

  it('400 VALIDATION_ERROR: sort/limit không hợp lệ', async () => {
    const c = await makeCustomer();
    const res = await request(app).get(`${URL}?sort=name&limit=101`).set('Authorization', auth(c._id));
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    const fields = res.body.error.details.map((d) => d.field).sort();
    assert.deepEqual(fields, ['query.limit', 'query.sort']);
  });

  it('401 UNAUTHENTICATED: thiếu token', async () => {
    const res = await request(app).get(URL);
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHENTICATED');
  });

  it('403 FORBIDDEN: Staff/Boss (danh sách quản trị chưa làm)', async () => {
    const res = await request(app).get(URL).set('Authorization', `Bearer ${signToken({ role: 'STAFF' })}`);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  });

  it('404 NOT_FOUND: hồ sơ không tồn tại / đã gộp; 423 ACCOUNT_LOCKED: bị khoá', async () => {
    let res = await request(app).get(URL).set('Authorization', auth(new Types.ObjectId()));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');

    const merged = await makeCustomer({ status: 'MERGED' });
    res = await request(app).get(URL).set('Authorization', auth(merged._id));
    assert.equal(res.status, 404);

    const locked = await makeCustomer({ status: 'LOCKED' });
    res = await request(app).get(URL).set('Authorization', auth(locked._id));
    assert.equal(res.status, 423);
    assert.equal(res.body.error.code, 'ACCOUNT_LOCKED');
  });
});
