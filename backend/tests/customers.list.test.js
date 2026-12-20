import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { PointTransaction } from '../src/models/PointTransaction.js';

// UC-10 / UC-11: GET /customers (màn M19)
const URL_ = '/api/v1/customers';
const DAY = 24 * 3600_000;
const BOSS = `Bearer ${signToken({ role: 'BOSS' })}`;
const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
const get = (q = '', token = BOSS) => request(app).get(`${URL_}${q}`).set('Authorization', token);

let seq = 0;
async function make(extra = {}, createdAt = new Date()) {
  seq += 1;
  const c = await Customer.create({
    customerCode: `KH${String(seq).padStart(6, '0')}`,
    fullName: `Khách ${seq}`,
    phone: `09${String(10000000 + seq)}`,
    ...extra,
  });
  await Customer.collection.updateOne({ _id: c._id }, { $set: { createdAt } });
  return c;
}

describe('GET /customers (UC-10, UC-11)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('200 mặc định: 20 dòng/trang, mới nhất trước, meta.total/counts/stats; Boss thấy đủ SĐT', async () => {
    for (let i = 0; i < 25; i += 1) await make({}, new Date(Date.now() - (25 - i) * 60_000));
    const res = await get();
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 20);
    assert.equal(res.body.data[0].customerCode, 'KH000025');
    assert.deepEqual(Object.keys(res.body.data[0]).sort(), [
      'birthday', 'createdAt', 'customerCode', 'customerTier', 'favoriteGame', 'fullName', 'hasAccount', 'id', 'mergedIntoCode',
      'note', 'phone', 'pointBalance', 'status', 'totalSpent', 'totalVisits',
    ]);
    assert.match(res.body.data[0].phone, /^09\d{8}$/);
    assert.deepEqual(res.body.meta.counts, { all: 25, activated: 0, unactivated: 25, merged: 0, anonymized: 0 });
    assert.equal(res.body.meta.total, 25);
    assert.equal(res.body.meta.page, 1);
    assert.equal(res.body.meta.limit, 20);

    const p2 = await get('?page=2&limit=20');
    assert.equal(p2.body.data.length, 5);
    assert.equal((await get('?limit=50')).body.data.length, 25);
  });

  it('TC-M19-02: số trên các tab đúng; lọc theo tab', async () => {
    const main = await make({ userId: new Types.ObjectId(), fullName: 'Đã kích hoạt' });
    await make({ status: 'LOCKED', userId: new Types.ObjectId() });
    await make();
    await make({ status: 'MERGED', mergedInto: main._id, phone: main.phone, pointBalance: 0 });
    await make({ status: 'ANONYMIZED', fullName: 'Khách đã ẩn danh', phone: 'ANONYMIZED-X' });

    const all = await get();
    assert.deepEqual(all.body.meta.counts, { all: 5, activated: 2, unactivated: 1, merged: 1, anonymized: 1 });
    assert.equal((await get('?tab=activated')).body.meta.total, 2);
    assert.equal((await get('?tab=unactivated')).body.meta.total, 1);

    // TC-M19-08: đã gộp có mã hồ sơ đích; ẩn danh không có SĐT
    const merged = (await get('?tab=merged')).body.data[0];
    assert.equal(merged.mergedIntoCode, main.customerCode);
    assert.equal(merged.pointBalance, 0);
    const anon = (await get('?tab=anonymized')).body.data[0];
    assert.equal(anon.phone, null);
    assert.equal(anon.mergedIntoCode, null);
  });

  it('TC-M19-03: tìm SĐT đầy đủ / một phần / +84, tên có dấu / không dấu, mã KH; counts theo từ khoá', async () => {
    await make({ fullName: 'Nguyễn Văn Minh', phone: '0987654321' });
    await make({ fullName: 'Trần Đức Hùng', phone: '0912345678' });
    const ngoc = await make({ fullName: 'Lê Thị Ngọc', phone: '0903111222' });
    const names = async (q) => (await get(`?q=${encodeURIComponent(q)}`)).body.data.map((c) => c.fullName).sort();

    assert.deepEqual(await names('0987654321'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names('0987 654 321'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names('+84987654321'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names('654'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names('nguyen van'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names('Nguyễn'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names('duc hung'), ['Trần Đức Hùng']);
    assert.deepEqual(await names(ngoc.customerCode.toLowerCase()), ['Lê Thị Ngọc']);
    assert.deepEqual(await names('ngoc'), ['Lê Thị Ngọc']);
    assert.deepEqual(await names('xyz'), []);
    // Ký tự đặc biệt không làm lỗi regex
    assert.equal((await get(`?q=${encodeURIComponent('(.*')}`)).status, 200);

    const res = await get('?q=nguyen');
    assert.equal(res.body.meta.counts.all, 1);
    assert.equal(res.body.meta.stats.total, 3); // KPI không theo bộ lọc
  });

  it('TC-M19-04: lọc khoảng điểm, ngày tạo; kết hợp tab', async () => {
    await make({ pointBalance: 800 }, new Date(Date.now() - 5 * DAY));
    await make({ pointBalance: 501 }, new Date(Date.now() - 40 * DAY));
    await make({ pointBalance: 100 });
    assert.equal((await get('?minPoints=501')).body.meta.total, 2);
    assert.equal((await get('?minPoints=200&maxPoints=600')).body.meta.total, 1);
    assert.equal((await get('?createdWithinDays=30')).body.meta.total, 2);
    assert.equal((await get('?createdWithinDays=30&minPoints=501')).body.meta.total, 1);
  });

  it('TC-M19-05: sắp xếp theo tên (tiếng Việt), điểm, tổng chi tiêu', async () => {
    await make({ fullName: 'Đặng Bảo', pointBalance: 300, totalSpent: 1000 });
    await make({ fullName: 'An Khang', pointBalance: 900, totalSpent: 500 });
    await make({ fullName: 'Bình Minh', pointBalance: 100, totalSpent: 9000 });
    const order = async (sort, field = 'fullName') => (await get(`?sort=${sort}`)).body.data.map((c) => c[field]);
    assert.deepEqual(await order('fullName'), ['An Khang', 'Bình Minh', 'Đặng Bảo']);
    assert.deepEqual(await order('-fullName'), ['Đặng Bảo', 'Bình Minh', 'An Khang']);
    assert.deepEqual(await order('-pointBalance', 'pointBalance'), [900, 300, 100]);
    assert.deepEqual(await order('pointBalance', 'pointBalance'), [100, 300, 900]);
    assert.deepEqual(await order('-totalSpent', 'totalSpent'), [9000, 1000, 500]);
  });

  it('stats: tổng khách hiệu lực, khách mới 30 ngày, khách có giao dịch điểm 7 ngày', async () => {
    const a = await make();
    await make({}, new Date(Date.now() - 60 * DAY));
    await make({ status: 'MERGED', phone: a.phone });
    await PointTransaction.collection.insertOne({
      transactionCode: 'PT1', customerId: a._id, type: 'ADJUSTMENT', points: 5, balanceBefore: 0, balanceAfter: 5, createdAt: new Date(),
    });
    const { stats } = (await get()).body.meta;
    assert.deepEqual(stats, { total: 2, newLast30Days: 1, activeLast7Days: 1 });
  });

  it('TC-M19-07: Staff thấy SĐT bị che (0912***678)', async () => {
    await make({ phone: '0912345678' });
    const res = await get('', STAFF);
    assert.equal(res.status, 200);
    assert.equal(res.body.data[0].phone, '0912***678');
  });

  it('400: tab / sort / limit / createdWithinDays sai, maxPoints < minPoints', async () => {
    const res = await get('?tab=x&sort=phone&limit=30&createdWithinDays=10&minPoints=10&maxPoints=5');
    assert.equal(res.status, 400);
    assert.deepEqual(res.body.error.details.map((d) => d.field).sort(), [
      'query.createdWithinDays', 'query.limit', 'query.sort', 'query.tab',
    ]);
    const range = await get('?minPoints=10&maxPoints=5');
    assert.equal(range.body.error.details[0].field, 'query.maxPoints');
  });

  it('401 thiếu token; 403 khách hàng', async () => {
    assert.equal((await request(app).get(URL_)).status, 401);
    const customer = `Bearer ${signToken({ role: 'CUSTOMER', customerId: new Types.ObjectId() })}`;
    const res = await get('', customer);
    assert.equal(res.status, 403);
  });

  it('chưa có khách → danh sách rỗng', async () => {
    const res = await get();
    assert.deepEqual(res.body.data, []);
    assert.equal(res.body.meta.total, 0);
  });
});

describe('POST /customers: favoriteGame (M19 modal)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('lưu sở thích bộ môn; giá trị lạ → 400', async () => {
    const ok = await request(app)
      .post(URL_)
      .set('Authorization', STAFF)
      .send({ fullName: 'Nguyễn Văn Minh', phone: '0987654321', favoriteGame: 'POCKET' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.favoriteGame, 'POCKET');
    assert.equal((await Customer.findOne()).favoriteGame, 'POCKET');

    const none = await request(app).post(URL_).set('Authorization', STAFF).send({ fullName: 'Lê An', phone: '0912345678' });
    assert.equal(none.body.data.favoriteGame, null);

    const bad = await request(app)
      .post(URL_)
      .set('Authorization', STAFF)
      .send({ fullName: 'Lê Bình', phone: '0912345679', favoriteGame: 'SNOOKER' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.details[0].field, 'body.favoriteGame');
  });
});
