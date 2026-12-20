import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Voucher } from '../src/models/Voucher.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';

// UC-47: GET /vouchers/my
const URL = '/api/v1/vouchers/my';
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

let codeSeq = 0;
function cv(customerId, voucherId, { status = 'AVAILABLE', issuedDaysAgo = 1, expiresInDays = 10, ...extra } = {}) {
  codeSeq += 1;
  const now = Date.now();
  return {
    voucherCode: `VC${String(codeSeq).padStart(6, '0')}`,
    customerId,
    voucherId,
    status,
    issuedAt: new Date(now - issuedDaysAgo * DAY),
    expiresAt: new Date(now + expiresInDays * DAY),
    ...extra,
  };
}

describe('GET /vouchers/my (UC-47)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  async function seed() {
    const c = await makeCustomer();
    const other = await makeCustomer();
    const v = await Voucher.create({
      name: 'Giảm 50.000đ giờ chơi',
      discountType: 'FIXED',
      discountValue: 50000,
      minInvoiceAmount: 200000,
      applicableAreas: ['POCKET'],
      validDurationDays: 30,
    });
    await CustomerVoucher.insertMany([
      cv(c._id, v._id, { expiresInDays: 10, issuedDaysAgo: 3 }), // AVAILABLE, còn 10 ngày
      cv(c._id, v._id, { expiresInDays: 2, issuedDaysAgo: 2, claimMode: 'POINTS', pointsUsed: 200 }), // sắp hết hạn
      cv(c._id, v._id, { expiresInDays: -1, issuedDaysAgo: 5 }), // AVAILABLE nhưng đã quá hạn → EXPIRED
      cv(c._id, v._id, { status: 'REDEEMED', issuedDaysAgo: 4, usedAt: new Date() }),
      cv(c._id, v._id, { status: 'RESERVED', expiresInDays: 5, issuedDaysAgo: 6 }),
      cv(other._id, v._id), // của khách khác
    ]);
    return { c, v };
  }

  it('200: chỉ voucher của mình, mới nhận trước, counts theo trạng thái hiệu lực', async () => {
    const { c, v } = await seed();
    const res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 5);
    // issuedAt giảm dần: 2, 3, 4, 5, 6 ngày trước
    assert.deepEqual(
      res.body.data.map((x) => x.status),
      ['AVAILABLE', 'AVAILABLE', 'REDEEMED', 'EXPIRED', 'RESERVED'],
    );
    assert.deepEqual(res.body.meta.counts, { AVAILABLE: 2, RESERVED: 1, REDEEMED: 1, EXPIRED: 1, CANCELLED: 0, LOCKED: 0 });
    assert.equal(res.body.meta.total, 5);

    const soon = res.body.data[0];
    assert.equal(soon.daysLeft, 2);
    assert.equal(soon.expiringSoon, true);
    assert.equal(soon.claimMode, 'POINTS');
    assert.equal(soon.pointsUsed, 200);
    assert.deepEqual(soon.voucher, {
      id: v._id.toString(),
      name: 'Giảm 50.000đ giờ chơi',
      description: '',
      discountType: 'FIXED',
      discountValue: 50000,
      maxDiscountAmount: null,
      minInvoiceAmount: 200000,
      applicableCategories: [],
      applicableAreas: ['POCKET'],
      stackingPolicy: 'NONE',
    });
    assert.equal(res.body.data[1].daysLeft, 10);
    assert.equal(res.body.data[1].expiringSoon, false);
    // Hết hạn / đã dùng: không có daysLeft
    assert.equal(res.body.data[2].daysLeft, null);
    assert.equal(typeof res.body.data[2].usedAt, 'string');
    assert.equal(res.body.data[3].daysLeft, null);

    // Không ghi lại DB khi tính EXPIRED
    assert.equal(await CustomerVoucher.countDocuments({ customerId: c._id, status: 'AVAILABLE' }), 3);
  });

  it('status=AVAILABLE: chỉ còn hạn, sắp theo hạn gần nhất; counts không đổi theo bộ lọc', async () => {
    const { c } = await seed();
    const res = await request(app).get(`${URL}?status=AVAILABLE`).set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((x) => x.daysLeft), [2, 10]);
    assert.equal(res.body.meta.total, 2);
    assert.equal(res.body.meta.counts.REDEEMED, 1);
  });

  it('status=EXPIRED: gồm cả AVAILABLE đã quá hạn', async () => {
    const { c } = await seed();
    const res = await request(app).get(`${URL}?status=EXPIRED`).set('Authorization', auth(c._id));
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].status, 'EXPIRED');
    assert.equal(res.body.meta.total, 1);
  });

  it('phân trang', async () => {
    const { c } = await seed();
    const res = await request(app).get(`${URL}?limit=2&page=3`).set('Authorization', auth(c._id));
    assert.equal(res.body.data.length, 1);
    assert.deepEqual(
      { page: res.body.meta.page, limit: res.body.meta.limit, total: res.body.meta.total },
      { page: 3, limit: 2, total: 5 },
    );
  });

  it('200: chưa có voucher → rỗng, counts đều 0', async () => {
    const c = await makeCustomer();
    const res = await request(app).get(URL).set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, []);
    assert.deepEqual(res.body.meta.counts, { AVAILABLE: 0, RESERVED: 0, REDEEMED: 0, EXPIRED: 0, CANCELLED: 0, LOCKED: 0 });
  });

  it('400 VALIDATION_ERROR: status lạ', async () => {
    const c = await makeCustomer();
    const res = await request(app).get(`${URL}?status=USED`).set('Authorization', auth(c._id));
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.details[0].field, 'query.status');
  });

  it('401 / 403 / 404 / 423', async () => {
    let res = await request(app).get(URL);
    assert.equal(res.status, 401);

    res = await request(app).get(URL).set('Authorization', `Bearer ${signToken({ role: 'BOSS' })}`);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');

    res = await request(app).get(URL).set('Authorization', auth(new Types.ObjectId()));
    assert.equal(res.status, 404);

    const locked = await makeCustomer({ status: 'LOCKED' });
    res = await request(app).get(URL).set('Authorization', auth(locked._id));
    assert.equal(res.status, 423);
  });
});
