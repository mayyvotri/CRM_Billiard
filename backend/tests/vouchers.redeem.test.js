import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Voucher } from '../src/models/Voucher.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';

// POST /vouchers/:id/redeem – thu ngân xác nhận khách đã dùng voucher tại quầy (sau khi quét QR / nhập OTP)
const DAY = 24 * 60 * 60 * 1000;
const url = (id) => `/api/v1/vouchers/${id}/redeem`;
const staffId = new Types.ObjectId();
const STAFF = `Bearer ${signToken({ role: 'STAFF', userId: staffId })}`;
const newKey = () => crypto.randomUUID();
const redeem = (id, body = {}, { token = STAFF, key = newKey() } = {}) => {
  const r = request(app).post(url(id)).set('Authorization', token);
  if (key) r.set('Idempotency-Key', key);
  return r.send(body);
};

let seq = 0;
async function seed({ minInvoiceAmount = 0, discountType = 'FIXED', discountValue = 20000, maxDiscountAmount = null, userId = null } = {}) {
  seq += 1;
  const c = await Customer.create({ customerCode: `KH${String(seq).padStart(6, '0')}`, fullName: 'Nguyễn Văn Minh', phone: `09${String(seq).padStart(8, '0')}`, userId });
  const v = await Voucher.create({ name: 'Giảm 20.000đ', discountType, discountValue, maxDiscountAmount, minInvoiceAmount, validDurationDays: 30 });
  const make = (extra = {}) =>
    CustomerVoucher.create({
      voucherCode: `VC${String(++seq).padStart(6, '0')}`,
      customerId: c._id,
      voucherId: v._id,
      issuedAt: new Date(Date.now() - DAY),
      expiresAt: new Date(Date.now() + 10 * DAY),
      ...extra,
    });
  return { c, v, make };
}

describe('POST /vouchers/:id/redeem (xác nhận dùng voucher tại quầy)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('200: AVAILABLE → REDEEMED, xoá OTP, ghi verifiedBy/usedAt + audit; tính tiền giảm khi có số tiền HĐ', async () => {
    const { make } = await seed({ minInvoiceAmount: 150000 });
    const cv = await make({ otpHash: 'h'.repeat(64), otpExpiresAt: new Date(Date.now() + 60_000) });
    const res = await redeem(cv._id, { orderAmount: 180000 });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.voucher.status, 'REDEEMED');
    assert.equal(res.body.data.voucher.customer.fullName, 'Nguyễn Văn Minh');
    assert.equal(res.body.data.orderAmount, 180000);
    assert.equal(res.body.data.discountAmount, 20000);
    const db = await CustomerVoucher.findById(cv._id);
    assert.equal(db.status, 'REDEEMED');
    assert.equal(db.verifiedBy.toString(), staffId.toString());
    assert.ok(db.usedAt);
    assert.equal(db.otpHash, null);
    assert.equal(db.otpExpiresAt, null);
    const log = await AuditLog.findOne({ action: 'VOUCHER_REDEEM_AT_COUNTER' });
    assert.equal(log.entityId.toString(), cv._id.toString());
    assert.deepEqual(log.after, { status: 'REDEEMED', voucherCode: cv.voucherCode, orderAmount: 180000, discountAmount: 20000 });
    // Quét lại mã đã dùng → 409
    const again = await redeem(cv._id, { orderAmount: 180000 });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'VOUCHER_ALREADY_USED');
  });

  it('lưu số tiền HĐ + tiền giảm; khách nhận thông báo "Dùng voucher thành công"; GET /vouchers/my/:id thấy REDEEMED', async () => {
    const userId = new Types.ObjectId();
    const { c, make } = await seed({ userId });
    const cv = await make();
    const res = await redeem(cv._id, { orderAmount: 200000 });
    assert.equal(res.status, 200);
    const db = await CustomerVoucher.findById(cv._id);
    assert.equal(db.usedOrderAmount, 200000);
    assert.equal(db.usedDiscountAmount, 20000);
    const n = await Notification.findOne({ userId });
    assert.equal(n.title, 'Dùng voucher thành công');
    assert.equal(n.type, 'VOUCHER');
    assert.equal(n.referenceType, 'CUSTOMER_VOUCHER');
    assert.equal(n.referenceId.toString(), cv._id.toString());
    assert.match(n.message, new RegExp(`mã ${cv.voucherCode}\\), được giảm 20\\.000đ`));
    // Màn "Dùng voucher" của khách hỏi lặp → thấy đã dùng + tiền giảm
    const mine = await request(app)
      .get(`/api/v1/vouchers/my/${cv._id}`)
      .set('Authorization', `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id, userId })}`);
    assert.equal(mine.status, 200);
    assert.equal(mine.body.data.status, 'REDEEMED');
    assert.equal(mine.body.data.usedDiscountAmount, 20000);
    assert.ok(mine.body.data.usedAt);
  });

  it('không có HĐ tối thiểu: không cần số tiền (discountAmount null); giảm % có trần, không vượt quá HĐ', async () => {
    const a = await seed();
    const r1 = await redeem((await a.make())._id);
    assert.equal(r1.status, 200);
    assert.equal(r1.body.data.discountAmount, null);
    const r2 = await redeem((await a.make())._id, { orderAmount: 15000 });
    assert.equal(r2.body.data.discountAmount, 15000); // FIXED 20k nhưng HĐ chỉ 15k
    const b = await seed({ discountType: 'PERCENT', discountValue: 30, maxDiscountAmount: 60000 });
    const r3 = await redeem((await b.make())._id, { orderAmount: 150000 });
    assert.equal(r3.body.data.discountAmount, 45000);
    const r4 = await redeem((await b.make())._id, { orderAmount: 500000 });
    assert.equal(r4.body.data.discountAmount, 60000);
  });

  it('HĐ tối thiểu: thiếu số tiền → 400; chưa đủ mức → 422 VOUCHER_NOT_APPLICABLE (voucher vẫn còn dùng được)', async () => {
    const { make } = await seed({ minInvoiceAmount: 150000 });
    const cv = await make();
    const r1 = await redeem(cv._id);
    assert.equal(r1.status, 400);
    assert.equal(r1.body.error.details[0].field, 'body.orderAmount');
    const r2 = await redeem(cv._id, { orderAmount: 149999 });
    assert.equal(r2.status, 422);
    assert.equal(r2.body.error.code, 'VOUCHER_NOT_APPLICABLE');
    assert.equal((await CustomerVoucher.findById(cv._id)).status, 'AVAILABLE');
  });

  it('trạng thái không dùng được: hết hạn 422, đang giữ cho HĐ / khoá / huỷ 409, không có 404', async () => {
    const { make } = await seed();
    const expired = await make({ expiresAt: new Date(Date.now() - 1000) });
    const r1 = await redeem(expired._id);
    assert.equal(r1.status, 422);
    assert.equal(r1.body.error.code, 'VOUCHER_EXPIRED');
    for (const status of ['RESERVED', 'LOCKED', 'CANCELLED']) {
      const cv = await make({ status });
      const r = await redeem(cv._id);
      assert.equal(r.status, 409, status);
      assert.equal(r.body.error.code, 'INVALID_STATE');
      assert.equal(r.body.error.details[0].reason, `VOUCHER_${status}`);
    }
    const r404 = await redeem(new Types.ObjectId());
    assert.equal(r404.status, 404);
  });

  it('2 máy cùng xác nhận 1 voucher: chỉ 1 máy thành công', async () => {
    const { make } = await seed();
    const cv = await make();
    const rs = await Promise.all([redeem(cv._id), redeem(cv._id), redeem(cv._id)]);
    assert.equal(rs.filter((r) => r.status === 200).length, 1);
    assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.status === 409));
  });

  it('Idempotency-Key: gửi lại cùng key → trả lại đúng kết quả cũ; thiếu key → 400', async () => {
    const { make } = await seed();
    const cv = await make();
    const key = newKey();
    const r1 = await redeem(cv._id, {}, { key });
    const r2 = await redeem(cv._id, {}, { key });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r2.headers['idempotent-replay'], 'true');
    const noKey = await redeem((await make())._id, {}, { key: null });
    assert.equal(noKey.status, 400);
  });

  it('400 id / số tiền sai; 401 chưa đăng nhập; 403 tài khoản khách hàng (không có voucher.verify)', async () => {
    const { c, make } = await seed();
    const cv = await make();
    assert.equal((await redeem('abc')).status, 400);
    assert.equal((await redeem(cv._id, { orderAmount: -1 })).status, 400);
    assert.equal((await redeem(cv._id, { orderAmount: 1.5 })).status, 400);
    assert.equal((await redeem(cv._id, { foo: 1 })).status, 400);
    assert.equal((await request(app).post(url(cv._id)).set('Idempotency-Key', newKey()).send({})).status, 401);
    const customer = `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id })}`;
    assert.equal((await redeem(cv._id, {}, { token: customer })).status, 403);
    assert.equal((await CustomerVoucher.findById(cv._id)).status, 'AVAILABLE');
  });
});
