import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Campaign } from '../src/models/Campaign.js';
import { CampaignVoucher } from '../src/models/CampaignVoucher.js';
import { Customer } from '../src/models/Customer.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { PointConfig } from '../src/models/PointConfig.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { Voucher } from '../src/models/Voucher.js';
import { resolvePeriod } from '../src/services/report.service.js';
import { resolvePermissions } from '../src/utils/permissions.js';

// UC-54: GET /reports/dashboard (màn M30)
const URL = '/api/v1/reports/dashboard';
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const boss = () => `Bearer ${signToken({ role: 'BOSS', permissions: [...resolvePermissions('BOSS')] })}`;
const get = (query = '', token = boss()) => request(app).get(`${URL}${query}`).set('Authorization', token);

let seq = 0;
async function makeCustomer(extra = {}, createdAt = new Date()) {
  seq += 1;
  const c = await Customer.create({
    customerCode: `KH${String(seq).padStart(6, '0')}`,
    fullName: `Khách ${seq}`,
    phone: `09030${String(seq).padStart(5, '0')}`,
    ...extra,
  });
  await Customer.collection.updateOne({ _id: c._id }, { $set: { createdAt } });
  return c;
}

// Ghi giao dịch điểm với createdAt cố định
async function tx(customer, type, points, createdAt = new Date(), description = '') {
  seq += 1;
  await PointTransaction.collection.insertOne({
    transactionCode: `PT${String(seq).padStart(8, '0')}`,
    customerId: customer._id,
    type,
    points,
    balanceBefore: 0,
    balanceAfter: 0,
    // EARN luôn gắn 1 hoá đơn (unique { invoiceId, type: EARN })
    invoiceId: type === 'EARN' ? new Types.ObjectId() : null,
    description,
    createdAt,
    updatedAt: createdAt,
  });
}

// Mốc giờ VN: "YYYY-MM-DDTHH:mm" → Date UTC
const vn = (s) => new Date(Date.parse(`${s}:00Z`) - 7 * HOUR);

describe('GET /reports/dashboard (UC-54)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('resolvePeriod: theo ngày giờ VN; kỳ trước cùng độ dài', () => {
    // 22/11/2026 00:30 VN = 21/11 17:30 UTC
    const now = new Date('2026-11-21T17:30:00Z');
    const today = resolvePeriod({ range: 'today' }, now);
    assert.equal(today.from.toISOString(), '2026-11-21T17:00:00.000Z'); // 22/11 00:00 VN
    assert.equal(today.to.toISOString(), '2026-11-22T17:00:00.000Z');
    assert.equal(today.previousFrom.toISOString(), '2026-11-20T17:00:00.000Z');
    assert.equal(today.days, 1);

    const week = resolvePeriod({ range: '7d' }, now);
    assert.equal(week.from.toISOString(), '2026-11-15T17:00:00.000Z'); // 16/11 00:00 VN
    assert.equal(week.days, 7);
    assert.equal(resolvePeriod({ range: '30d' }, now).days, 30);

    const custom = resolvePeriod({ range: 'custom', from: '2026-11-01', to: '2026-11-10' }, now);
    assert.equal(custom.from.toISOString(), '2026-10-31T17:00:00.000Z');
    assert.equal(custom.to.toISOString(), '2026-11-10T17:00:00.000Z');
    assert.equal(custom.days, 10);
    assert.equal(custom.previousFrom.toISOString(), '2026-10-21T17:00:00.000Z');
  });

  it('chưa có dữ liệu: KPI = 0, isEmpty = true, revenue.available = false, checklist 0/3', async () => {
    const res = await get();
    assert.equal(res.status, 200);
    const d = res.body.data;
    assert.equal(d.isEmpty, true);
    assert.equal(d.period.range, 'today');
    assert.deepEqual(d.customers, {
      total: 0, new: 0, newPrevious: 0, newChangePercent: null, active: 0, activePrevious: 0, activeChangePercent: null,
    });
    assert.deepEqual(d.revenue, {
      available: false, total: 0, invoiceCount: 0, averagePerInvoice: 0, previousTotal: 0, changePercent: null, hourly: [], breakdown: [], byArea: [],
    });
    assert.equal(d.points.issued, 0);
    assert.equal(d.points.spent, 0);
    assert.deepEqual(d.campaigns, []);
    assert.deepEqual(d.topCustomers, []);
    assert.deepEqual(d.recentActivities, []);
    assert.deepEqual(d.setup, { pointConfig: false, pos: false, campaign: false, done: 0, total: 3 });
  });

  it('có dữ liệu: khách, điểm phát hành/đã tiêu khớp DB; so sánh kỳ trước', async () => {
    const now = Date.now();
    const a = await makeCustomer({ customerTier: 'GOLD', totalSpent: 1850000, pointBalance: 300 });
    const b = await makeCustomer();
    await makeCustomer({}, new Date(now - 1.5 * DAY)); // khách mới kỳ trước (7d: vẫn trong kỳ)
    await makeCustomer({ status: 'MERGED' }); // gộp → không tính

    await tx(a, 'EARN', 185);
    await tx(a, 'ADJUSTMENT', 20);
    await tx(a, 'ADJUSTMENT', -5); // điều chỉnh trừ: không tính phát hành / tiêu
    await tx(b, 'EARN', 92);
    await tx(b, 'REDEEM', -450);
    await tx(b, 'CLAIM_VOUCHER', -200);
    await tx(b, 'REDEEM_REFUND', 450); // hoàn điểm: không tính phát hành
    await tx(a, 'EARN', 100, new Date(now - 30 * DAY)); // ngoài kỳ

    const d = (await get('?range=today')).body.data;
    assert.equal(d.isEmpty, false);
    assert.equal(d.customers.total, 3);
    assert.equal(d.customers.new, 2);
    assert.equal(d.customers.active, 2);
    assert.equal(d.points.issued, 297); // 185 + 20 + 92
    assert.equal(d.points.spent, 650); // 450 + 200
    assert.equal(d.points.transactionCount, 7);

    const week = (await get('?range=7d')).body.data;
    assert.equal(week.customers.new, 3);
    assert.equal(week.period.days, 7);
  });

  it('% thay đổi so với kỳ trước (khách mới)', async () => {
    const now = Date.now();
    await makeCustomer({}, new Date(now - 10 * DAY));
    await makeCustomer({}, new Date(now - 9 * DAY));
    await makeCustomer();
    await makeCustomer();
    await makeCustomer();
    // 7d: kỳ này 3 khách, kỳ trước (8–14 ngày trước) 2 khách → +50%
    const d = (await get('?range=7d')).body.data;
    assert.equal(d.customers.new, 3);
    assert.equal(d.customers.newPrevious, 2);
    assert.equal(d.customers.newChangePercent, 50);
  });

  it('TC-M30-05: giao dịch 23:30 giờ VN thuộc đúng ngày khi lọc custom', async () => {
    const c = await makeCustomer({}, vn('2026-01-01T08:00'));
    await tx(c, 'EARN', 40, vn('2026-11-20T23:30')); // 20/11 VN (16:30 UTC)
    await tx(c, 'EARN', 7, vn('2026-11-21T00:10')); // 21/11 VN (20/11 17:10 UTC)
    const d20 = (await get('?range=custom&from=2026-11-20&to=2026-11-20')).body.data;
    assert.equal(d20.points.issued, 40);
    const d21 = (await get('?range=custom&from=2026-11-21&to=2026-11-21')).body.data;
    assert.equal(d21.points.issued, 7);
    assert.equal(d21.points.issuedPrevious, 40);
    assert.equal(d21.points.issuedChangePercent, -82.5);
  });

  it('khách nổi bật: top theo điểm tích trong kỳ, SĐT che, bỏ khách đã gộp', async () => {
    const a = await makeCustomer({ fullName: 'Nguyễn Văn Minh', phone: '0903123882', customerTier: 'GOLD', totalSpent: 1850000 });
    const b = await makeCustomer({ fullName: 'Trần Tuấn Hưng' });
    const merged = await makeCustomer({ status: 'MERGED' });
    await tx(a, 'EARN', 185);
    await tx(b, 'EARN', 245);
    await tx(merged, 'EARN', 999);
    await tx(a, 'REDEEM', -100); // trừ điểm không ảnh hưởng xếp hạng
    const d = (await get()).body.data;
    assert.deepEqual(d.topCustomers.map((c) => c.fullName), ['Trần Tuấn Hưng', 'Nguyễn Văn Minh']);
    assert.deepEqual(d.topCustomers[1], {
      id: a._id.toString(),
      customerCode: a.customerCode,
      fullName: 'Nguyễn Văn Minh',
      phone: '0903***882',
      customerTier: 'GOLD',
      pointsEarned: 185,
      pointBalance: 0,
      totalSpent: 1850000,
    });
  });

  it('hoạt động gần đây: mới → cũ, tối đa 8, kèm khách (không SĐT)', async () => {
    const c = await makeCustomer({ fullName: 'Lê Hoàng Nam' });
    for (let i = 0; i < 10; i += 1) await tx(c, 'EARN', i + 1, new Date(Date.now() - (10 - i) * HOUR), `GD ${i}`);
    const d = (await get()).body.data;
    assert.equal(d.recentActivities.length, 8);
    assert.deepEqual(d.recentActivities.map((a) => a.description).slice(0, 3), ['GD 9', 'GD 8', 'GD 7']);
    assert.deepEqual(d.recentActivities[0].customer, { id: c._id.toString(), fullName: 'Lê Hoàng Nam', customerCode: c.customerCode });
    assert.equal(d.recentActivities[0].points, 10);
    assert.equal(d.recentActivities[0].type, 'EARN');
    assert.ok(!('phone' in d.recentActivities[0].customer));
  });

  it('chiến dịch đang chạy (UC-51): số phát / dùng / tỷ lệ dùng; bỏ nháp, hết hạn', async () => {
    const v = await Voucher.create({ name: 'Giảm 50k', discountType: 'FIXED', discountValue: 50000, validDurationDays: 7 });
    const mk = (name, extra) =>
      Campaign.create({
        name,
        claimMode: 'FREE',
        status: 'PUBLISHED',
        announceAt: new Date(Date.now() - 2 * DAY),
        claimStartAt: new Date(Date.now() - DAY),
        claimEndAt: new Date(Date.now() + 5 * DAY),
        ...extra,
      });
    const running = await mk('Giờ vàng mùa hè');
    await mk('Nháp', { status: 'DRAFT' });
    await mk('Đã kết thúc', { claimEndAt: new Date(Date.now() - HOUR) });
    await CampaignVoucher.create({ campaignId: running._id, voucherId: v._id, totalQuantity: 450, remainingQuantity: 446 });
    const c = await makeCustomer();
    const cv = (status) =>
      CustomerVoucher.create({
        voucherCode: `VC${Math.random().toString(36).slice(2, 12).toUpperCase()}`,
        customerId: c._id,
        voucherId: v._id,
        campaignId: running._id,
        status,
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 7 * DAY),
      });
    await cv('REDEEMED');
    await cv('REDEEMED');
    await cv('REDEEMED');
    await cv('AVAILABLE');

    const d = (await get()).body.data;
    assert.equal(d.campaigns.length, 1);
    const k = d.campaigns[0];
    assert.equal(k.name, 'Giờ vàng mùa hè');
    assert.equal(k.totalQuantity, 450);
    assert.equal(k.remainingQuantity, 446);
    assert.equal(k.issuedCount, 4);
    assert.equal(k.usedCount, 3);
    assert.equal(k.usageRate, 75);
    assert.equal(d.setup.campaign, true);
  });

  it('checklist khởi động: có cấu hình điểm ACTIVE → 1/3', async () => {
    await PointConfig.create({ name: 'Chuẩn', conversionAmount: 10000, pointsPerUnit: 1, startAt: new Date(), status: 'ACTIVE' });
    const d = (await get()).body.data;
    assert.deepEqual(d.setup, { pointConfig: true, pos: false, campaign: false, done: 1, total: 3 });
  });

  it('400: range sai, custom thiếu/ngược ngày, vượt 366 ngày, ngày không tồn tại', async () => {
    const fields = async (q) => {
      const res = await get(q);
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      return res.body.error.details.map((d) => d.field).sort();
    };
    assert.deepEqual(await fields('?range=year'), ['query.range']);
    assert.deepEqual(await fields('?range=custom'), ['query.from', 'query.to']);
    assert.deepEqual(await fields('?range=custom&from=2026-11-10&to=2026-11-01'), ['query.to']);
    assert.deepEqual(await fields('?range=custom&from=2025-01-01&to=2026-11-01'), ['query.to']);
    assert.deepEqual(await fields('?range=custom&from=2026-02-30&to=2026-03-01'), ['query.from']);
  });

  it('401 thiếu token; 403 Staff / Customer (TC-M30-14)', async () => {
    assert.equal((await request(app).get(URL)).status, 401);
    const staff = `Bearer ${signToken({ role: 'STAFF', permissions: [...resolvePermissions('STAFF')] })}`;
    const customer = `Bearer ${signToken({ role: 'CUSTOMER', customerId: new Types.ObjectId() })}`;
    for (const t of [staff, customer]) {
      const res = await get('', t);
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'FORBIDDEN');
    }
  });
});
