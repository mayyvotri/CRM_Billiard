import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { PointConfig } from '../src/models/PointConfig.js';
import { PointTransaction } from '../src/models/PointTransaction.js';

// UC-29 (phía khách), màn M10 Ví điểm: GET /me/points/summary, GET /me/points/transactions
const SUMMARY = '/api/v1/me/points/summary';
const LIST = '/api/v1/me/points/transactions';
const auth = (customerId) => `Bearer ${signToken({ role: 'CUSTOMER', customerId })}`;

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

// Tạo 1 giao dịch; createdAt là ISO (UTC). EARN luôn gắn hóa đơn riêng.
let txSeq = 0;
function tx(customerId, points, createdAt, extra = {}) {
  txSeq += 1;
  const type = extra.type ?? (points > 0 ? 'EARN' : 'REDEEM');
  return {
    transactionCode: `PT${String(txSeq).padStart(6, '0')}`,
    customerId,
    type,
    points,
    balanceBefore: 0,
    balanceAfter: 0,
    invoiceId: type === 'EARN' ? new Types.ObjectId() : null,
    description: extra.description ?? `Giao dịch ${txSeq}`,
    createdAt: new Date(createdAt),
  };
}

describe('Ví điểm khách hàng (UC-29, M10)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  // ---------------- summary ----------------
  describe('GET /me/points/summary', () => {
    it('200: hồ sơ + 12 tháng earned/spent theo giờ VN, tổng năm', async () => {
      const c = await makeCustomer({ pointBalance: 150 });
      const other = await makeCustomer();
      await PointTransaction.insertMany([
        tx(c._id, 100, '2026-01-10T03:00:00Z'),
        tx(c._id, -40, '2026-01-20T03:00:00Z'),
        // 31/01 18:00 UTC = 01/02 01:00 giờ VN → tính vào tháng 2
        tx(c._id, 90, '2026-01-31T18:00:00Z'),
        // 31/12/2025 17:30 UTC = 01/01/2026 00:30 giờ VN → thuộc năm 2026
        tx(c._id, 10, '2025-12-31T17:30:00Z'),
        // 31/12/2026 17:30 UTC = 01/01/2027 giờ VN → không thuộc 2026
        tx(c._id, 999, '2026-12-31T17:30:00Z'),
        tx(other._id, 500, '2026-03-01T03:00:00Z'), // của khách khác
        // Năm trước (2025 giờ VN): 31/12/2025 16:59 UTC = 23:59 giờ VN → vẫn là 2025
        tx(c._id, 70, '2025-06-01T03:00:00Z'),
        tx(c._id, -30, '2025-12-31T16:59:00Z'),
      ]);

      const res = await request(app).get(`${SUMMARY}?year=2026`).set('Authorization', auth(c._id));
      assert.equal(res.status, 200);
      const d = res.body.data;
      assert.equal(d.customer.id, c._id.toString());
      assert.equal(d.customer.pointBalance, 150);
      assert.equal(d.year, 2026);
      assert.equal(d.months.length, 12);
      assert.deepEqual(d.months[0], { month: 1, earned: 110, spent: 40 });
      assert.deepEqual(d.months[1], { month: 2, earned: 90, spent: 0 });
      assert.deepEqual(d.months[2], { month: 3, earned: 0, spent: 0 });
      assert.equal(d.yearEarned, 200);
      assert.equal(d.yearSpent, 40);
      assert.equal(d.previousYearEarned, 70);
      assert.equal(d.previousYearSpent, 30);
    });

    it('không có giao dịch → mọi tháng = 0 (không bịa dữ liệu)', async () => {
      const c = await makeCustomer();
      const res = await request(app).get(`${SUMMARY}?year=2026`).set('Authorization', auth(c._id));
      assert.equal(res.status, 200);
      assert.ok(res.body.data.months.every((m) => m.earned === 0 && m.spent === 0));
      assert.equal(res.body.data.yearEarned, 0);
    });

    it('year mặc định là năm hiện tại', async () => {
      const c = await makeCustomer();
      const res = await request(app).get(SUMMARY).set('Authorization', auth(c._id));
      const vnYear = new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
      assert.equal(res.body.data.year, vnYear);
    });

    it('400: year sai', async () => {
      const c = await makeCustomer();
      const res = await request(app).get(`${SUMMARY}?year=abc`).set('Authorization', auth(c._id));
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      assert.equal(res.body.error.details[0].field, 'query.year');
    });
  });

  // ---------------- hạn điểm (F-11: 365 ngày từ giao dịch gần nhất) ----------------
  describe('GET /me/points/summary → expiry', () => {
    const DAY = 24 * 3600_000;
    const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
    const get = async (c) => (await request(app).get(SUMMARY).set('Authorization', auth(c._id))).body.data;

    it('giao dịch gần nhất 10 ngày trước → hết hạn sau 355 ngày, chưa cảnh báo', async () => {
      const c = await makeCustomer({ pointBalance: 300 });
      await PointTransaction.insertMany([
        tx(c._id, 200, ago(100)),
        tx(c._id, -50, ago(40)),
        tx(c._id, 150, ago(10)),
      ]);
      const { expiry } = await get(c);
      assert.equal(expiry.points, 300);
      // lastActivityAt = giao dịch mới nhất (10 ngày trước), lệch vài ms do thời gian chạy test
      assert.ok(Math.abs(new Date(expiry.lastActivityAt) - new Date(ago(10))) < 5000);
      const expected = new Date(expiry.lastActivityAt).getTime() + 365 * DAY;
      assert.equal(new Date(expiry.expiresAt).getTime(), expected);
      assert.equal(expiry.daysLeft, 355);
      assert.equal(expiry.expiringSoon, false);
    });

    it('giao dịch trừ điểm cũng tính là hoạt động (mọi loại giao dịch)', async () => {
      const c = await makeCustomer({ pointBalance: 100 });
      await PointTransaction.insertMany([tx(c._id, 300, ago(400)), tx(c._id, -200, ago(5))]);
      const { expiry } = await get(c);
      assert.equal(expiry.daysLeft, 360);
    });

    it('không giao dịch 340 ngày → sắp hết hạn (còn ≤ 30 ngày)', async () => {
      const c = await makeCustomer({ pointBalance: 120 });
      await PointTransaction.insertMany([tx(c._id, 120, ago(340))]);
      const { expiry } = await get(c);
      assert.equal(expiry.daysLeft, 25);
      assert.equal(expiry.expiringSoon, true);
    });

    it('đã quá hạn nhưng job chưa trừ → daysLeft 0, vẫn cảnh báo', async () => {
      const c = await makeCustomer({ pointBalance: 80 });
      await PointTransaction.insertMany([tx(c._id, 80, ago(400))]);
      const { expiry } = await get(c);
      assert.equal(expiry.daysLeft, 0);
      assert.equal(expiry.expiringSoon, true);
    });

    it('số dư 0 → expiry = null (ẩn khối cảnh báo)', async () => {
      const c = await makeCustomer({ pointBalance: 0 });
      await PointTransaction.insertMany([tx(c._id, 100, ago(360)), tx(c._id, -100, ago(359))]);
      assert.equal((await get(c)).expiry, null);
    });

    it('có số dư nhưng chưa có giao dịch → tính từ ngày tạo hồ sơ', async () => {
      const c = await makeCustomer({ pointBalance: 50 });
      const { expiry } = await get(c);
      assert.equal(expiry.lastActivityAt, c.createdAt.toISOString());
      assert.equal(expiry.daysLeft, 365);
    });

    it('chỉ tính giao dịch của chính khách', async () => {
      const c = await makeCustomer({ pointBalance: 120 });
      const other = await makeCustomer({ pointBalance: 10 });
      await PointTransaction.insertMany([tx(c._id, 120, ago(340)), tx(other._id, 10, ago(1))]);
      assert.equal((await get(c)).expiry.daysLeft, 25);
    });
  });

  // ---------------- tỷ lệ quy đổi (UC-26) + giá trị điểm (F-03) ----------------
  describe('GET /me/points/summary → pointConfig, balanceValue', () => {
    const DAY = 24 * 3600_000;
    const at = (days) => new Date(Date.now() + days * DAY);
    const config = (overrides) => ({
      name: 'Cấu hình',
      conversionAmount: 10000,
      pointsPerUnit: 1,
      startAt: at(-30),
      status: 'ACTIVE',
      ...overrides,
    });
    const get = async (c) => (await request(app).get(SUMMARY).set('Authorization', auth(c._id))).body.data;

    it('trả cấu hình đang hiệu lực + giá trị quy đổi số dư', async () => {
      const c = await makeCustomer({ pointBalance: 1250 });
      await PointConfig.create([
        config({ name: 'Cũ 2025', conversionAmount: 20000, startAt: at(-400), endAt: at(-30), status: 'INACTIVE' }),
        config({ name: 'Mặc định 2026', minimumEligibleAmount: 50000, pointValue: 100 }),
        config({ name: 'Sắp áp dụng', conversionAmount: 5000, startAt: at(10), status: 'SCHEDULED' }),
      ]);
      const data = await get(c);
      assert.equal(data.pointConfig.name, 'Mặc định 2026');
      assert.equal(data.pointConfig.conversionAmount, 10000);
      assert.equal(data.pointConfig.pointsPerUnit, 1);
      assert.equal(data.pointConfig.minimumEligibleAmount, 50000);
      assert.equal(data.pointConfig.pointValue, 100);
      assert.equal(data.pointConfig.endAt, null);
      assert.deepEqual(Object.keys(data.pointConfig).sort(), [
        'conversionAmount', 'endAt', 'id', 'minimumEligibleAmount', 'name', 'pointValue', 'pointsPerUnit', 'startAt',
      ]);
      assert.equal(data.balanceValue, 125000);
    });

    it('chồng thời gian → lấy cấu hình bắt đầu muộn nhất; SCHEDULED đã tới startAt cũng hiệu lực', async () => {
      const c = await makeCustomer({ pointBalance: 10 });
      await PointConfig.create([
        config({ name: 'Nền' }),
        config({ name: 'Khung mới', startAt: at(-1), status: 'SCHEDULED', pointValue: 200 }),
      ]);
      const data = await get(c);
      assert.equal(data.pointConfig.name, 'Khung mới');
      assert.equal(data.balanceValue, 2000);
    });

    it('bỏ qua cấu hình INACTIVE, đã kết thúc hoặc chưa tới hạn → null', async () => {
      const c = await makeCustomer({ pointBalance: 10 });
      await PointConfig.create([
        config({ name: 'Ngừng', status: 'INACTIVE' }),
        config({ name: 'Hết', endAt: at(-1) }),
        config({ name: 'Tương lai', startAt: at(1), status: 'SCHEDULED' }),
      ]);
      const data = await get(c);
      assert.equal(data.pointConfig, null);
      assert.equal(data.balanceValue, null);
    });
  });

  // ---------------- transactions ----------------
  describe('GET /me/points/transactions', () => {
    it('200: mới → cũ, phân trang, meta đủ trường', async () => {
      const c = await makeCustomer();
      await PointTransaction.insertMany(
        Array.from({ length: 7 }, (_, i) => tx(c._id, i % 2 ? -10 : 20, Date.UTC(2026, 4, 1 + i))),
      );

      const res = await request(app).get(`${LIST}?limit=3&page=2`).set('Authorization', auth(c._id));
      assert.equal(res.status, 200);
      assert.equal(res.body.data.length, 3);
      // 7 giao dịch, mới nhất là ngày 07/05 → trang 2 là ngày 04, 03, 02
      assert.deepEqual(
        res.body.data.map((t) => t.createdAt.slice(0, 10)),
        ['2026-05-04', '2026-05-03', '2026-05-02'],
      );
      assert.deepEqual(res.body.meta, { page: 2, limit: 3, total: 7, counts: { all: 7, plus: 4, minus: 3 } });
      assert.ok(res.body.data[0].transactionCode);
    });

    it('limit mặc định 20', async () => {
      const c = await makeCustomer();
      const res = await request(app).get(LIST).set('Authorization', auth(c._id));
      assert.deepEqual(res.body.meta, { page: 1, limit: 20, total: 0, counts: { all: 0, plus: 0, minus: 0 } });
      assert.deepEqual(res.body.data, []);
    });

    it('direction=plus / minus lọc đúng dấu, counts giữ nguyên', async () => {
      const c = await makeCustomer();
      await PointTransaction.insertMany([
        tx(c._id, 50, '2026-05-01T03:00:00Z'),
        tx(c._id, -20, '2026-05-02T03:00:00Z'),
        tx(c._id, 30, '2026-05-03T03:00:00Z', { type: 'ADJUSTMENT' }),
      ]);
      const plus = await request(app).get(`${LIST}?direction=plus`).set('Authorization', auth(c._id));
      assert.ok(plus.body.data.every((t) => t.points > 0));
      assert.equal(plus.body.meta.total, 2);
      assert.deepEqual(plus.body.meta.counts, { all: 3, plus: 2, minus: 1 });

      const minus = await request(app).get(`${LIST}?direction=minus`).set('Authorization', auth(c._id));
      assert.equal(minus.body.meta.total, 1);
      assert.equal(minus.body.data[0].points, -20);
    });

    it('month lọc theo giờ VN', async () => {
      const c = await makeCustomer();
      await PointTransaction.insertMany([
        tx(c._id, 10, '2026-04-30T16:59:00Z'), // 30/04 23:59 VN → tháng 4
        tx(c._id, 20, '2026-04-30T17:00:00Z'), // 01/05 00:00 VN → tháng 5
        tx(c._id, 30, '2026-05-31T16:59:00Z'), // 31/05 23:59 VN → tháng 5
        tx(c._id, 40, '2026-05-31T17:00:00Z'), // 01/06 VN → tháng 6
      ]);
      const res = await request(app).get(`${LIST}?month=2026-05`).set('Authorization', auth(c._id));
      assert.deepEqual(res.body.data.map((t) => t.points).sort(), [20, 30]);
      assert.equal(res.body.meta.counts.all, 2);
    });

    it('q tìm theo mô tả hoặc mã giao dịch, không phân biệt hoa thường, an toàn ký tự regex', async () => {
      const c = await makeCustomer();
      const docs = await PointTransaction.insertMany([
        tx(c._id, 10, '2026-05-01T03:00:00Z', { description: 'Tích điểm hóa đơn HD-9088' }),
        tx(c._id, -5, '2026-05-02T03:00:00Z', { description: 'Đổi quà (cà phê)' }),
      ]);
      const r1 = await request(app).get(`${LIST}?q=hd-9088`).set('Authorization', auth(c._id));
      assert.equal(r1.body.data.length, 1);

      const r2 = await request(app).get(`${LIST}?q=${encodeURIComponent('(cà phê)')}`).set('Authorization', auth(c._id));
      assert.equal(r2.body.data.length, 1);

      const r3 = await request(app).get(`${LIST}?q=${docs[1].transactionCode}`).set('Authorization', auth(c._id));
      assert.equal(r3.body.data[0].points, -5);

      const r4 = await request(app).get(`${LIST}?q=.*`).set('Authorization', auth(c._id));
      assert.equal(r4.body.data.length, 0);
    });

    it('chặn IDOR: chỉ thấy giao dịch của mình, bỏ qua customerId trên query', async () => {
      const a = await makeCustomer();
      const b = await makeCustomer();
      await PointTransaction.insertMany([tx(b._id, 10, '2026-05-01T03:00:00Z')]);
      const res = await request(app).get(`${LIST}?customerId=${b._id}`).set('Authorization', auth(a._id));
      assert.equal(res.status, 200);
      assert.equal(res.body.meta.total, 0);
    });

    it('400: tham số sai → details theo từng trường', async () => {
      const c = await makeCustomer();
      const res = await request(app)
        .get(`${LIST}?direction=x&month=2026-13&page=0&limit=101`)
        .set('Authorization', auth(c._id));
      assert.equal(res.status, 400);
      const fields = res.body.error.details.map((d) => d.field).sort();
      assert.deepEqual(fields, ['query.direction', 'query.limit', 'query.month', 'query.page']);
    });
  });

  // ---------------- phân quyền / trạng thái hồ sơ (cả 2 API) ----------------
  for (const url of [SUMMARY, LIST]) {
    describe(`Ngoại lệ chung ${url}`, () => {
      it('401: thiếu token', async () => {
        const res = await request(app).get(url);
        assert.equal(res.status, 401);
        assert.equal(res.body.error.code, 'UNAUTHENTICATED');
      });

      it('403: Boss/Staff hoặc CUSTOMER không có customerId', async () => {
        for (const token of [signToken({ role: 'BOSS' }), signToken({ role: 'STAFF' }), signToken({ role: 'CUSTOMER' })]) {
          const res = await request(app).get(url).set('Authorization', `Bearer ${token}`);
          assert.equal(res.status, 403);
          assert.equal(res.body.error.code, 'FORBIDDEN');
        }
      });

      it('404: hồ sơ không tồn tại / MERGED / ANONYMIZED', async () => {
        const missing = await request(app).get(url).set('Authorization', auth(new Types.ObjectId()));
        assert.equal(missing.status, 404);
        for (const status of ['MERGED', 'ANONYMIZED']) {
          const c = await makeCustomer({ status });
          const res = await request(app).get(url).set('Authorization', auth(c._id));
          assert.equal(res.status, 404);
          assert.equal(res.body.error.code, 'NOT_FOUND');
        }
      });

      it('423: hồ sơ LOCKED', async () => {
        const c = await makeCustomer({ status: 'LOCKED' });
        const res = await request(app).get(url).set('Authorization', auth(c._id));
        assert.equal(res.status, 423);
        assert.equal(res.body.error.code, 'ACCOUNT_LOCKED');
      });
    });
  }
});
