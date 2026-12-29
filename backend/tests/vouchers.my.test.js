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
      tableTypes: [],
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

// OTP 6 số cho voucher (21/12/2026): POST /vouchers/my/:id/otp (khách) + GET /vouchers/by-otp/:otp (thu ngân)
describe('OTP voucher: POST /vouchers/my/:id/otp + GET /vouchers/by-otp/:otp', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  const STAFF = `Bearer ${signToken({ role: 'STAFF', permissions: ['customer.read'] })}`;
  const otpOf = (id, token) => request(app).post(`/api/v1/vouchers/my/${id}/otp`).set('Authorization', token);
  const byOtp = (otp, token = STAFF) => request(app).get(`/api/v1/vouchers/by-otp/${otp}`).set('Authorization', token);

  async function seedOne(extra = {}) {
    const c = await makeCustomer();
    const v = await Voucher.create({ name: 'Giảm 20.000đ', discountType: 'FIXED', discountValue: 20000, minInvoiceAmount: 150000, validDurationDays: 7 });
    const doc = await CustomerVoucher.create(cv(c._id, v._id, extra));
    return { c, v, doc };
  }

  it('201: OTP đúng 6 chữ số, sống 10 phút; DB chỉ lưu bản băm; thu ngân tra ra đúng voucher', async () => {
    const { c, doc } = await seedOne();
    const res = await otpOf(doc._id, auth(c._id));
    assert.equal(res.status, 201);
    const { otp, expiresAt, ttlSeconds } = res.body.data;
    assert.match(otp, /^\d{6}$/);
    assert.equal(ttlSeconds, 600);
    assert.ok(Math.abs(new Date(expiresAt).getTime() - (Date.now() + 600_000)) < 5000);
    const saved = await CustomerVoucher.findById(doc._id).lean();
    assert.ok(saved.otpHash && saved.otpHash !== otp && !saved.otpHash.includes(otp));

    const found = await byOtp(otp);
    assert.equal(found.status, 200);
    assert.equal(found.body.data.id, doc._id.toString());
    assert.equal(found.body.data.voucherCode, doc.voucherCode);
    assert.equal(found.body.data.status, 'AVAILABLE');
    assert.equal(found.body.data.customer.customerCode, c.customerCode);
  });

  it('lấy OTP mới → OTP cũ hết hiệu lực', async () => {
    const { c, doc } = await seedOne();
    const first = (await otpOf(doc._id, auth(c._id))).body.data.otp;
    let second = (await otpOf(doc._id, auth(c._id))).body.data.otp;
    while (second === first) second = (await otpOf(doc._id, auth(c._id))).body.data.otp;
    assert.equal((await byOtp(first)).status, 404);
    assert.equal((await byOtp(second)).status, 200);
  });

  it('OTP hết hạn → 404; voucher đã dùng → OTP bị xoá khỏi tra cứu', async () => {
    const { c, doc } = await seedOne();
    const otp = (await otpOf(doc._id, auth(c._id))).body.data.otp;
    await CustomerVoucher.updateOne({ _id: doc._id }, { $set: { otpExpiresAt: new Date(Date.now() - 1000) } });
    const r = await byOtp(otp);
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, 'NOT_FOUND');
  });

  it('409 voucher không còn dùng được (đã dùng / quá hạn / khoá)', async () => {
    for (const extra of [{ status: 'REDEEMED', usedAt: new Date() }, { expiresInDays: -1 }, { status: 'LOCKED' }]) {
      await clearDB();
      const { c, doc } = await seedOne(extra);
      const res = await otpOf(doc._id, auth(c._id));
      assert.equal(res.status, 409);
      assert.equal(res.body.error.details[0].reason, 'VOUCHER_NOT_USABLE');
    }
  });

  it('404 voucher của khách khác (chặn IDOR); 400 id sai; 401; 403 không phải khách', async () => {
    const { doc } = await seedOne();
    const other = await makeCustomer();
    assert.equal((await otpOf(doc._id, auth(other._id))).status, 404);
    assert.equal((await otpOf('abc', auth(other._id))).status, 400);
    assert.equal((await request(app).post(`/api/v1/vouchers/my/${doc._id}/otp`)).status, 401);
    assert.equal((await otpOf(doc._id, STAFF)).status, 403);
  });

  it('tra theo OTP: 400 không đủ 6 số; 401; 403 khách; 404 không có', async () => {
    assert.equal((await byOtp('12345')).status, 400);
    assert.equal((await byOtp('12a456')).status, 400);
    assert.equal((await request(app).get('/api/v1/vouchers/by-otp/123456')).status, 401);
    assert.equal((await byOtp('123456', auth(new Types.ObjectId()))).status, 403);
    assert.equal((await byOtp('123456')).status, 404);
  });

  it('GET /vouchers/my/:id: voucher của chính mình (trạng thái hiệu lực); 404 của khách khác; 403 không phải khách; 401', async () => {
    const { c, doc } = await seedOne();
    const res = await request(app).get(`/api/v1/vouchers/my/${doc._id}`).set('Authorization', auth(c._id));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.id, doc._id.toString());
    assert.equal(res.body.data.status, 'AVAILABLE');
    assert.equal(res.body.data.usedDiscountAmount, null);
    const other = await makeCustomer();
    assert.equal((await request(app).get(`/api/v1/vouchers/my/${doc._id}`).set('Authorization', auth(other._id))).status, 404);
    assert.equal((await request(app).get(`/api/v1/vouchers/my/${doc._id}`).set('Authorization', STAFF)).status, 403);
    assert.equal((await request(app).get(`/api/v1/vouchers/my/${doc._id}`)).status, 401);
    assert.equal((await request(app).get('/api/v1/vouchers/my/abc').set('Authorization', auth(c._id))).status, 400);
  });
});
