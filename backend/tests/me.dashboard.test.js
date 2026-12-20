import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { PointTransaction } from '../src/models/PointTransaction.js';

// §9.4 Trang chủ Customer: GET /api/v1/me/dashboard
const URL = '/api/v1/me/dashboard';
const customerToken = (customerId) => `Bearer ${signToken({ role: 'CUSTOMER', customerId })}`;

async function makeCustomer(overrides = {}) {
  return Customer.create({
    customerCode: overrides.customerCode ?? 'KH000001',
    fullName: 'Nguyễn Văn Minh',
    phone: overrides.phone ?? '0987654321',
    pointBalance: 1250,
    totalPointsEarned: 1450,
    totalPointsSpent: 200,
    totalSpent: 3500000,
    totalVisits: 12,
    ...overrides,
  });
}

// Tạo giao dịch với createdAt tăng dần theo i. EARN luôn gắn 1 hóa đơn riêng (unique EARN/invoice).
async function makeTransactions(customerId, count, prefix = 'PT') {
  const base = Date.UTC(2026, 10, 1);
  const docs = Array.from({ length: count }, (_, i) => ({
    transactionCode: `${prefix}${String(i + 1).padStart(4, '0')}`,
    customerId,
    type: i % 2 ? 'REDEEM' : 'EARN',
    points: i % 2 ? -100 : 50,
    balanceBefore: 1000,
    balanceAfter: i % 2 ? 900 : 1050,
    invoiceId: i % 2 ? null : new Types.ObjectId(),
    description: `Giao dịch ${i + 1}`,
    createdAt: new Date(base + i * 60_000),
  }));
  return PointTransaction.insertMany(docs);
}

describe('GET /api/v1/me/dashboard – trang chủ khách hàng (§9.4)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  // ---- Luồng chính ----
  it('200: trả hồ sơ thẻ hội viên của chính khách, SĐT đầy đủ', async () => {
    const c = await makeCustomer();
    const res = await request(app).get(URL).set('Authorization', customerToken(c._id));

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.ok(res.headers['x-request-id']);
    assert.deepEqual(res.body.data.customer, {
      id: c._id.toString(),
      customerCode: 'KH000001',
      fullName: 'Nguyễn Văn Minh',
      phone: '0987654321',
      customerTier: 'MEMBER',
      pointBalance: 1250,
      totalPointsEarned: 1450,
      totalPointsSpent: 200,
      totalSpent: 3500000,
      totalVisits: 12,
      status: 'ACTIVE',
    });
    assert.deepEqual(res.body.data.recentTransactions, []);
  });

  it('trả tối đa 5 giao dịch mới nhất, sắp xếp mới → cũ, đủ trường DTO', async () => {
    const c = await makeCustomer();
    await makeTransactions(c._id, 7);
    const res = await request(app).get(URL).set('Authorization', customerToken(c._id));

    const list = res.body.data.recentTransactions;
    assert.equal(list.length, 5);
    assert.deepEqual(
      list.map((t) => t.transactionCode),
      ['PT0007', 'PT0006', 'PT0005', 'PT0004', 'PT0003'],
    );
    assert.deepEqual(Object.keys(list[0]).sort(), [
      'balanceAfter', 'balanceBefore', 'createdAt', 'customerVoucherId', 'description',
      'id', 'invoiceId', 'points', 'rewardRedemptionId', 'transactionCode', 'type',
    ]);
    assert.equal(list[0].type, 'EARN');
    assert.equal(list[0].points, 50);
    assert.match(list[0].invoiceId, /^[0-9a-f]{24}$/);
    assert.equal(list[1].invoiceId, null);
    assert.match(list[0].createdAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  });

  it('chặn IDOR: không thấy giao dịch của khách khác', async () => {
    const a = await makeCustomer();
    const b = await makeCustomer({ customerCode: 'KH000002', phone: '0911111111' });
    await makeTransactions(b._id, 3, 'PB');
    const res = await request(app).get(URL).set('Authorization', customerToken(a._id));

    assert.equal(res.status, 200);
    assert.equal(res.body.data.customer.id, a._id.toString());
    assert.deepEqual(res.body.data.recentTransactions, []);
  });

  it('bỏ qua query customerId client gửi lên', async () => {
    const a = await makeCustomer();
    const b = await makeCustomer({ customerCode: 'KH000002', phone: '0911111111' });
    const res = await request(app)
      .get(`${URL}?customerId=${b._id}`)
      .set('Authorization', customerToken(a._id));
    assert.equal(res.body.data.customer.id, a._id.toString());
  });

  // ---- Ngoại lệ ----
  it('401: thiếu token', async () => {
    const res = await request(app).get(URL);
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHENTICATED');
  });

  it('401: token sai', async () => {
    const res = await request(app).get(URL).set('Authorization', 'Bearer abc.def.ghi');
    assert.equal(res.status, 401);
  });

  it('403: Boss/Staff không dùng được trang chủ khách', async () => {
    for (const role of ['BOSS', 'STAFF']) {
      const res = await request(app).get(URL).set('Authorization', `Bearer ${signToken({ role })}`);
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'FORBIDDEN');
    }
  });

  it('403: token CUSTOMER không có customerId', async () => {
    const res = await request(app).get(URL).set('Authorization', `Bearer ${signToken({ role: 'CUSTOMER' })}`);
    assert.equal(res.status, 403);
  });

  it('404: hồ sơ không tồn tại', async () => {
    const c = await makeCustomer();
    const id = c._id;
    await Customer.deleteMany({});
    const res = await request(app).get(URL).set('Authorization', customerToken(id));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  it('404: hồ sơ đã MERGED hoặc ANONYMIZED', async () => {
    for (const [i, status] of ['MERGED', 'ANONYMIZED'].entries()) {
      const c = await makeCustomer({ customerCode: `KH10000${i}`, phone: `091000000${i}`, status });
      const res = await request(app).get(URL).set('Authorization', customerToken(c._id));
      assert.equal(res.status, 404);
    }
  });

  it('423: hồ sơ đang LOCKED', async () => {
    const c = await makeCustomer({ status: 'LOCKED' });
    const res = await request(app).get(URL).set('Authorization', customerToken(c._id));
    assert.equal(res.status, 423);
    assert.equal(res.body.error.code, 'ACCOUNT_LOCKED');
  });
});
