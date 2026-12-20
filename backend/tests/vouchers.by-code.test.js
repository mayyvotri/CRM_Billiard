import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Voucher } from '../src/models/Voucher.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';

// GET /vouchers/by-code/:code – tra voucher đã phát theo mã (ô tìm nhanh / kiểm mã tại quầy)
const url = (code) => `/api/v1/vouchers/by-code/${encodeURIComponent(code)}`;
const DAY = 24 * 60 * 60 * 1000;
const BOSS = `Bearer ${signToken({ role: 'BOSS', permissions: ['customer.read', 'customer.viewFullPhone'] })}`;
const STAFF = `Bearer ${signToken({ role: 'STAFF', permissions: ['customer.read'] })}`;
const get = (code, token = BOSS) => request(app).get(url(code)).set('Authorization', token);

async function seed({ status = 'AVAILABLE', expiresInDays = 10, customer = {}, ...extra } = {}) {
  const c = await Customer.create({ customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0912345678', customerTier: 'GOLD', ...customer });
  const v = await Voucher.create({ name: 'Giảm 50.000đ giờ chơi', discountType: 'FIXED', discountValue: 50000, minInvoiceAmount: 200000, validDurationDays: 30 });
  const cv = await CustomerVoucher.create({
    voucherCode: 'SUMMER-7KQ2XA',
    customerId: c._id,
    voucherId: v._id,
    status,
    claimMode: 'POINTS',
    pointsUsed: 200,
    issuedAt: new Date(Date.now() - DAY),
    expiresAt: new Date(Date.now() + expiresInDays * DAY),
    ...extra,
  });
  return { c, v, cv };
}

describe('GET /vouchers/by-code/:code', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('200: voucher + mẫu + khách (Boss thấy SĐT đầy đủ); mã không phân biệt hoa thường, bỏ # đầu', async () => {
    const { c, v, cv } = await seed();
    const res = await get('#summer-7kq2xa');
    assert.equal(res.status, 200);
    const d = res.body.data;
    assert.equal(d.id, cv._id.toString());
    assert.equal(d.voucherCode, 'SUMMER-7KQ2XA');
    assert.equal(d.status, 'AVAILABLE');
    assert.equal(d.claimMode, 'POINTS');
    assert.equal(d.pointsUsed, 200);
    assert.equal(d.voucher.id, v._id.toString());
    assert.equal(d.voucher.name, 'Giảm 50.000đ giờ chơi');
    assert.equal(d.voucher.minInvoiceAmount, 200000);
    assert.equal(d.campaign, null);
    assert.deepEqual(d.customer, { id: c._id.toString(), customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0912345678', customerTier: 'GOLD', status: 'ACTIVE' });
  });

  it('Staff (không có customer.viewFullPhone) → SĐT bị che', async () => {
    await seed();
    const res = await get('SUMMER-7KQ2XA', STAFF);
    assert.equal(res.status, 200);
    assert.notEqual(res.body.data.customer.phone, '0912345678');
    assert.match(res.body.data.customer.phone, /\*/);
  });

  it('AVAILABLE đã quá hạn → EXPIRED; voucher đã huỷ / đang khoá vẫn tra được với đúng trạng thái', async () => {
    await seed({ expiresInDays: -1 });
    assert.equal((await get('SUMMER-7KQ2XA')).body.data.status, 'EXPIRED');
    await clearDB();
    await seed({ status: 'LOCKED', lockedAt: new Date() });
    const locked = (await get('SUMMER-7KQ2XA')).body.data;
    assert.equal(locked.status, 'LOCKED');
    assert.ok(locked.lockedAt);
    await clearDB();
    await seed({ status: 'CANCELLED' });
    assert.equal((await get('SUMMER-7KQ2XA')).body.data.status, 'CANCELLED');
  });

  it('khách đã ẩn danh → không trả SĐT', async () => {
    await seed({ customer: { status: 'ANONYMIZED' } });
    assert.equal((await get('SUMMER-7KQ2XA')).body.data.customer.phone, null);
  });

  it('404 không có mã; 400 mã sai định dạng; 401 thiếu token; 403 thiếu quyền', async () => {
    await seed();
    const missing = await get('KHONGCO-123');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'NOT_FOUND');
    const bad = await get('ab cd!');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
    assert.equal((await get('ab')).status, 400);
    assert.equal((await request(app).get(url('SUMMER-7KQ2XA'))).status, 401);
    const cus = `Bearer ${signToken({ role: 'CUSTOMER', permissions: [] })}`;
    assert.equal((await get('SUMMER-7KQ2XA', cus)).status, 403);
  });
});

describe('GET /vouchers/search?q= (gợi ý theo đoạn bất kỳ của mã)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  const search = (qs, token = BOSS) => request(app).get('/api/v1/vouchers/search' + qs).set('Authorization', token);

  async function seedMany() {
    const c = await Customer.create({ customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0912345678' });
    const v = await Voucher.create({ name: 'Giảm 10%', discountType: 'PERCENT', discountValue: 10, validDurationDays: 30 });
    const mk = (voucherCode, daysAgo) => ({ voucherCode, customerId: c._id, voucherId: v._id, issuedAt: new Date(Date.now() - daysAgo * DAY), expiresAt: new Date(Date.now() + 10 * DAY) })
    await CustomerVoucher.insertMany([mk('SUMMER-AAA111', 5), mk('SUMMER-BBB222', 1), mk('SUMMER', 9), mk('WINTER-CCC333', 0), mk('XSUMMER-1', 0)]);
  }

  it('khớp phần đầu (không phân biệt hoa thường) trước, rồi tới mã chứa đoạn gõ ở giữa; mỗi nhóm mới phát trước', async () => {
    await seedMany();
    const res = await search('?q=summer-');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((d) => d.voucherCode), ['SUMMER-BBB222', 'SUMMER-AAA111', 'XSUMMER-1']);
    assert.equal(res.body.data[0].customer.fullName, 'Nguyễn Văn Minh');
    assert.equal(res.body.data[0].voucher.name, 'Giảm 10%');
  });

  it('tìm được bằng đoạn giữa / cuối mã', async () => {
    await seedMany();
    assert.deepEqual((await search('?q=bb2')).body.data.map((d) => d.voucherCode), ['SUMMER-BBB222']);
    assert.deepEqual((await search('?q=CCC333')).body.data.map((d) => d.voucherCode), ['WINTER-CCC333']);
    assert.deepEqual((await search('?q=MER')).body.data.map((d) => d.voucherCode), ['XSUMMER-1', 'SUMMER-BBB222', 'SUMMER-AAA111', 'SUMMER']);
  });

  it('mã trùng khớp hoàn toàn luôn đứng đầu, kể cả khi vượt giới hạn; limit tối đa 10', async () => {
    await seedMany();
    const res = await search('?q=SUMMER&limit=2');
    assert.deepEqual(res.body.data.map((d) => d.voucherCode), ['SUMMER', 'SUMMER-BBB222']);
    assert.equal((await search('?q=SUMMER&limit=11')).status, 400);
  });

  it('ký tự đặc biệt regex không gây lỗi / khớp bừa; không có kết quả → mảng rỗng', async () => {
    await seedMany();
    const special = await search('?q=' + encodeURIComponent('S.*'));
    assert.equal(special.status, 200);
    assert.deepEqual(special.body.data, []);
    const none = await search('?q=ZZZ');
    assert.equal(none.status, 200);
    assert.deepEqual(none.body.data, []);
  });

  it('theo tên khách (không dấu), SĐT một phần, mã KH: voucher còn dùng được (hạn gần nhất) trước, rồi voucher khác mới phát trước', async () => {
    const v = await Voucher.create({ name: 'Giảm 10%', discountType: 'PERCENT', discountValue: 10, validDurationDays: 30 });
    const minh = await Customer.create({ customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0912345678' });
    const lan = await Customer.create({ customerCode: 'KH000002', fullName: 'Trần Thị Lan', phone: '0987654321' });
    const gone = await Customer.create({ customerCode: 'KH000003', fullName: 'Nguyễn Văn Minh Cũ', phone: '0911111111', status: 'MERGED' });
    const mk = (customerId, voucherCode, { status = 'AVAILABLE', daysAgo = 1, expiresInDays = 10 } = {}) => ({
      voucherCode, customerId, voucherId: v._id, status, issuedAt: new Date(Date.now() - daysAgo * DAY), expiresAt: new Date(Date.now() + expiresInDays * DAY),
    });
    await CustomerVoucher.insertMany([
      mk(minh._id, 'M-USED', { status: 'REDEEMED', daysAgo: 0 }),
      mk(minh._id, 'M-LATER', { expiresInDays: 20 }),
      mk(minh._id, 'M-SOON', { expiresInDays: 2 }),
      mk(minh._id, 'M-OLDEXP', { expiresInDays: -1, daysAgo: 40 }),
      mk(lan._id, 'L-1'),
      mk(gone._id, 'G-1'),
    ]);
    const codes = async (qs) => (await search(qs)).body.data.map((d) => d.voucherCode);
    assert.deepEqual(await codes('?q=' + encodeURIComponent('nguyen van minh')), ['M-SOON', 'M-LATER', 'M-USED', 'M-OLDEXP']);
    assert.deepEqual(await codes('?q=345678'), ['M-SOON', 'M-LATER', 'M-USED', 'M-OLDEXP']);
    assert.deepEqual(await codes('?q=' + encodeURIComponent('+84 987 654')), ['L-1']);
    assert.deepEqual(await codes('?q=KH000002'), ['L-1']);
    assert.deepEqual(await codes('?q=' + encodeURIComponent('Lan') + '&limit=1'), ['L-1']);
    const one = (await search('?q=lan')).body.data[0];
    assert.equal(one.customer.fullName, 'Trần Thị Lan');
  });

  it('khớp cả mã voucher lẫn tên khách → voucher khớp mã đứng trước', async () => {
    const v = await Voucher.create({ name: 'Giảm 10%', discountType: 'PERCENT', discountValue: 10, validDurationDays: 30 });
    const lan = await Customer.create({ customerCode: 'KH000001', fullName: 'Trần Thị Lan', phone: '0987654321' });
    const other = await Customer.create({ customerCode: 'KH000002', fullName: 'Lê Văn Bình', phone: '0901000000' });
    const mk = (customerId, voucherCode) => ({ voucherCode, customerId, voucherId: v._id, issuedAt: new Date(), expiresAt: new Date(Date.now() + 10 * DAY) });
    await CustomerVoucher.insertMany([mk(lan._id, 'X-111'), mk(other._id, 'LAN-2026')]);
    assert.deepEqual((await search('?q=lan')).body.data.map((d) => d.voucherCode), ['LAN-2026', 'X-111']);
  });

  it('400 thiếu / quá ngắn; 401; 403', async () => {
    assert.equal((await search('')).status, 400);
    assert.equal((await search('?q=s')).status, 400);
    assert.equal((await request(app).get('/api/v1/vouchers/search?q=SUM')).status, 401);
    const cus = `Bearer ${signToken({ role: 'CUSTOMER', permissions: [] })}`;
    assert.equal((await search('?q=SUM', cus)).status, 403);
  });
});
