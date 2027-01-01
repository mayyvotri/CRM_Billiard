import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { User } from '../src/models/User.js';
import { Voucher } from '../src/models/Voucher.js';
import { resolveLedgerPeriod } from '../src/services/point-ledger.service.js';

// M21: GET /points/transactions, GET /points/summary
const LIST = '/api/v1/points/transactions';
const SUMMARY = '/api/v1/points/summary';
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const BOSS = `Bearer ${signToken({ role: 'BOSS' })}`;
const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
const STAFF_VIEW = `Bearer ${signToken({ role: 'STAFF', permissions: ['point.view'] })}`;
const get = (url, token = BOSS) => request(app).get(url).set('Authorization', token);
const vn = (s) => new Date(Date.parse(`${s}:00Z`) - 7 * HOUR); // "YYYY-MM-DDTHH:mm" giờ VN

let seq = 0;
const make = (extra = {}) => {
  seq += 1;
  return Customer.create({ customerCode: `KH${String(seq).padStart(6, '0')}`, fullName: `Khách ${seq}`, phone: `09${String(30000000 + seq)}`, ...extra });
};
async function tx(c, type, points, createdAt = new Date(), extra = {}) {
  seq += 1;
  const doc = {
    transactionCode: `PT${String(seq).padStart(8, '0')}`,
    customerId: c._id,
    type,
    points,
    balanceBefore: 1000,
    balanceAfter: 1000 + points,
    description: `GD ${seq}`,
    invoiceId: type === 'EARN' ? new Types.ObjectId() : null,
    performedBy: null,
    createdAt,
    updatedAt: createdAt,
    ...extra,
  };
  await PointTransaction.collection.insertOne(doc);
  return doc;
}

describe('M21 – Nhật ký giao dịch điểm', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  describe('GET /points/transactions', () => {
    it('200: mới → cũ, đủ trường; số dư sau; người thực hiện; chứng từ liên quan; Boss thấy đủ SĐT', async () => {
      const c = await make({ fullName: 'Nguyễn Văn An', phone: '0912883992' });
      const boss = await User.create({ fullName: 'Trần Hoàng Long', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE' });
      const v = await Voucher.create({ name: 'Giảm 50k', discountType: 'FIXED', discountValue: 50000, validDurationDays: 7 });
      const cv = await CustomerVoucher.create({ voucherCode: 'VCABCDEFGHJK', customerId: c._id, voucherId: v._id, issuedAt: new Date(), expiresAt: new Date(Date.now() + DAY) });
      await tx(c, 'EARN', 150, new Date(Date.now() - 2 * HOUR));
      await tx(c, 'CLAIM_VOUCHER', -300, new Date(Date.now() - HOUR), { customerVoucherId: cv._id });
      await tx(c, 'ADJUSTMENT', 200, new Date(), { performedBy: boss._id, description: '[Bù sự cố] Lỗi quét QR' });

      const res = await get(LIST);
      assert.equal(res.status, 200);
      const [adj, claim, earn] = res.body.data;
      assert.deepEqual(Object.keys(adj).sort(), ['actor', 'balanceAfter', 'balanceBefore', 'createdAt', 'customer', 'description', 'id', 'points', 'reference', 'transactionCode', 'type']);
      assert.deepEqual(adj.actor, { type: 'BOSS', id: boss._id.toString(), name: 'Trần Hoàng Long' });
      assert.equal(adj.balanceAfter, 1200);
      assert.deepEqual(adj.customer, { id: c._id.toString(), customerCode: c.customerCode, fullName: 'Nguyễn Văn An', phone: '0912883992', status: 'ACTIVE' });
      assert.deepEqual(claim.reference, { kind: 'VOUCHER', code: 'VCABCDEFGHJK' });
      assert.deepEqual(claim.actor, { type: 'SYSTEM', name: null });
      assert.deepEqual(earn.reference, { kind: 'INVOICE', code: null });
      assert.deepEqual(res.body.meta, { page: 1, limit: 20, total: 3, counts: { all: 3, EARN: 1, CLAIM_VOUCHER: 1, ADJUSTMENT: 1 }, canAdjust: true });
    });

    it('TC-M21-03: lọc loại; counts không đổi theo type', async () => {
      const c = await make();
      for (const [type, p] of [['EARN', 10], ['EARN', 20], ['REDEEM', -5], ['REVERSAL', -3], ['MERGE_IN', 50], ['ADJUSTMENT', 7]]) await tx(c, type, p);
      const res = await get(`${LIST}?type=EARN`);
      assert.equal(res.body.meta.total, 2);
      assert.ok(res.body.data.every((t) => t.type === 'EARN'));
      assert.equal(res.body.meta.counts.all, 6);
      assert.equal(res.body.meta.counts.REVERSAL, 1);
      assert.equal((await get(`${LIST}?type=MERGE_IN`)).body.meta.total, 1);
    });

    it('TC-M21-04: lọc người tạo STAFF / BOSS / CUSTOMER / SYSTEM', async () => {
      const c = await make();
      const staff = await User.create({ fullName: 'Lê Thị Mai', email: 'mai@gmail.com', role: 'STAFF', status: 'ACTIVE' });
      const boss = await User.create({ fullName: 'Boss', email: 'b@gmail.com', role: 'BOSS', status: 'ACTIVE' });
      const cu = await User.create({ fullName: 'Khách', email: 'k@gmail.com', role: 'CUSTOMER', status: 'ACTIVE' });
      await tx(c, 'ADJUSTMENT', 5, new Date(), { performedBy: staff._id });
      await tx(c, 'ADJUSTMENT', 6, new Date(), { performedBy: boss._id });
      await tx(c, 'REDEEM', -7, new Date(), { performedBy: cu._id });
      await tx(c, 'EARN', 8);
      const pts = async (actor) => (await get(`${LIST}?actor=${actor}`)).body.data.map((t) => t.points);
      assert.deepEqual(await pts('STAFF'), [5]);
      assert.deepEqual(await pts('BOSS'), [6]);
      assert.deepEqual(await pts('CUSTOMER'), [-7]);
      assert.deepEqual(await pts('SYSTEM'), [8]);
      const one = (await get(`${LIST}?actor=CUSTOMER`)).body.data[0];
      assert.deepEqual(one.actor, { type: 'CUSTOMER', name: 'Khách' });
    });

    it('TC-M21-05: tìm theo tên không dấu / SĐT / mã KH; khoảng ngày theo giờ VN (23:30 thuộc đúng ngày)', async () => {
      const a = await make({ fullName: 'Hoàng Quang Huy', phone: '0903111902' });
      const b = await make({ fullName: 'Vũ Khắc Tiệp' });
      await tx(a, 'EARN', 1, vn('2026-11-20T23:30'));
      await tx(b, 'EARN', 2, vn('2026-11-21T00:10'));
      const pts = async (q) => (await get(`${LIST}${q}`)).body.data.map((t) => t.points);
      assert.deepEqual(await pts('?q=hoang quang'), [1]);
      assert.deepEqual(await pts('?q=0903111'), [1]);
      assert.deepEqual(await pts(`?q=${b.customerCode}`), [2]);
      assert.deepEqual(await pts('?q=khongco'), []);
      assert.deepEqual(await pts('?from=2026-11-20&to=2026-11-20'), [1]);
      assert.deepEqual(await pts('?from=2026-11-21'), [2]);
      assert.deepEqual(await pts('?to=2026-11-20'), [1]);
    });

    it('TC-M21-08: phân trang 20/50/100; limit khác → 400', async () => {
      const c = await make();
      for (let i = 0; i < 25; i += 1) await tx(c, 'EARN', i + 1, new Date(Date.now() - (25 - i) * 60_000));
      const p2 = await get(`${LIST}?page=2`);
      assert.equal(p2.body.data.length, 5);
      assert.equal(p2.body.meta.total, 25);
      assert.equal((await get(`${LIST}?limit=50`)).body.data.length, 25);
      const bad = await get(`${LIST}?limit=30&type=X&actor=Y`);
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.body.error.details.map((d) => d.field).sort(), ['query.actor', 'query.limit', 'query.type']);
      // Ngày ngược (kiểm tra riêng: Zod chỉ chạy điều kiện liên trường khi các trường đã hợp lệ)
      const range = await get(`${LIST}?from=2026-11-10&to=2026-11-01`);
      assert.deepEqual(range.body.error.details.map((d) => d.field), ['query.to']);
    });

    it('TC-M21-14: Customer 403; Staff thường 403; Staff được cấp point.view xem được, SĐT bị che, canAdjust=false', async () => {
      const c = await make({ phone: '0912345678' });
      await tx(c, 'EARN', 1);
      const cust = `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id })}`;
      assert.equal((await get(LIST, cust)).status, 403);
      assert.equal((await get(LIST, STAFF)).status, 403);
      const ok = await get(LIST, STAFF_VIEW);
      assert.equal(ok.status, 200);
      assert.equal(ok.body.data[0].customer.phone, '0912***678');
      assert.equal(ok.body.meta.canAdjust, false);
      assert.equal((await request(app).get(LIST)).status, 401);
    });

    it('TC-M21-09: không có API sửa / xoá giao dịch', async () => {
      const c = await make();
      const t = await tx(c, 'EARN', 1);
      for (const method of ['put', 'patch', 'delete']) {
        const res = await request(app)[method](`${LIST}/${t._id}`).set('Authorization', BOSS);
        assert.equal(res.status, 404);
      }
    });
  });

  describe('GET /points/summary', () => {
    it('resolveLedgerPeriod: 7/14/30 ngày theo ngày; quý theo tuần', () => {
      const now = new Date('2026-11-21T17:30:00Z'); // 22/11 00:30 VN
      const p14 = resolveLedgerPeriod('14d', now);
      assert.equal(p14.to.toISOString(), '2026-11-22T17:00:00.000Z');
      assert.equal(p14.from.toISOString(), '2026-11-08T17:00:00.000Z');
      assert.equal(p14.bucketCount, 14);
      const q = resolveLedgerPeriod('quarter', now);
      assert.equal(q.from.toISOString(), '2026-09-30T17:00:00.000Z'); // 01/10 VN
      assert.equal(q.bucket, 'week');
      assert.equal(q.bucketCount, 8);
    });

    it('TC-M21-01: KPI khớp sổ cái theo kỳ; đang lưu hành = tổng số dư khách hiệu lực', async () => {
      const a = await make({ pointBalance: 1000 });
      await make({ pointBalance: 500 });
      await make({ pointBalance: 999, status: 'MERGED' });
      await tx(a, 'EARN', 150);
      await tx(a, 'ADJUSTMENT', 200);
      await tx(a, 'ADJUSTMENT', -30);
      await tx(a, 'REDEEM', -100);
      await tx(a, 'CLAIM_VOUCHER', -300);
      await tx(a, 'REVERSAL', -50);
      await tx(a, 'EARN', 999, new Date(Date.now() - 40 * DAY)); // ngoài kỳ 14 ngày
      const res = await get(SUMMARY);
      assert.equal(res.status, 200);
      const k = res.body.data.kpi;
      assert.equal(k.issued, 350);
      assert.equal(k.spent, 400);
      assert.equal(k.revoked, 80);
      assert.equal(k.transactionCount, 6);
      assert.equal(k.outstanding, 1500);
      assert.equal(k.revokedRate, 22.9);
      assert.equal(res.body.data.range, '14d');
      assert.equal(res.body.data.buckets.length, 14);
      const today = res.body.data.buckets.at(-1);
      assert.deepEqual({ earn: today.earn, redeem: today.redeem, adjust: today.adjust, count: today.count }, { earn: 150, redeem: 400, adjust: 170, count: 6 });
    });

    it('TC-M21-02: đổi kỳ → số cột và số liệu đổi theo', async () => {
      const a = await make();
      await tx(a, 'EARN', 10, new Date(Date.now() - 10 * DAY));
      assert.equal((await get(`${SUMMARY}?range=7d`)).body.data.kpi.issued, 0);
      assert.equal((await get(`${SUMMARY}?range=14d`)).body.data.kpi.issued, 10);
      const d30 = (await get(`${SUMMARY}?range=30d`)).body.data;
      assert.equal(d30.buckets.length, 30);
      assert.equal(d30.buckets.reduce((s, b) => s + b.earn, 0), 10);
      const q = (await get(`${SUMMARY}?range=quarter`)).body.data;
      assert.equal(q.bucket, 'week');
      assert.equal((await get(`${SUMMARY}?range=year`)).status, 400);
      assert.equal((await get(SUMMARY, STAFF)).status, 403);
    });
  });
});
