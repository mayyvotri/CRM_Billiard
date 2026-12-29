import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Campaign } from '../src/models/Campaign.js';
import { CampaignVoucher } from '../src/models/CampaignVoucher.js';
import { Customer } from '../src/models/Customer.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Invoice } from '../src/models/Invoice.js';
import { PointConfig } from '../src/models/PointConfig.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { Refund } from '../src/models/Refund.js';
import { Reward } from '../src/models/Reward.js';
import { RewardRedemption } from '../src/models/RewardRedemption.js';
import { Setting } from '../src/models/Setting.js';
import { Shift } from '../src/models/Shift.js';
import { User } from '../src/models/User.js';
import { Voucher } from '../src/models/Voucher.js';
import { tickReportSchedule } from '../src/services/report-export.service.js';
import { outbox } from '../src/utils/mailer.js';

// M31: báo cáo doanh thu, khách hàng, điểm & voucher, xuất dữ liệu (UC-55, UC-56, UC-57, UC-59, UC-40)
const BASE = '/api/v1/reports';
const DAY = 86_400_000;
const vn = (s) => new Date(`${s}+07:00`); // giờ VN → Date
const JUNE = '?from=2026-06-01&to=2026-06-30';
let BOSS;
let boss;
let seq = 0;
let A; // khách quen (đã ghé tháng 5)
let B; // khách mới tháng 6
let C; // khách ghé gần đây (không churn)
let sang;
let toi;

const item = (category, lineAmount, extra = {}) => ({ name: category, category, quantity: 1, unitPrice: lineAmount, lineAmount, ...extra });
async function inv(x) {
  seq += 1;
  const subtotal = x.items.reduce((s, l) => s + l.lineAmount, 0);
  return Invoice.create({ invoiceCode: `HD${seq}`, status: 'PAID', subtotal, discountAmount: 0, totalAmount: subtotal - (x.discountAmount ?? 0), paidAmount: subtotal - (x.discountAmount ?? 0), ...x });
}
async function customer(name, x = {}) {
  seq += 1;
  return Customer.create({ customerCode: `KH${String(seq).padStart(6, '0')}`, fullName: name, phone: `09${40000000 + seq}`, ...x });
}

// Dữ liệu chuẩn tháng 6/2026 (giờ VN)
async function seedJune() {
  A = await customer('Nguyễn Quốc Tuấn', { totalSpent: 45_200_000, pointBalance: 1000 });
  B = await customer('Phạm Thúy Hằng', { totalSpent: 28_600_000, pointBalance: 500, createdAt: vn('2026-06-05T10:00:00') });
  C = await customer('Vũ Đức Trọng', { totalSpent: 19_800_000, pointBalance: 300 });
  sang = await Shift.create({ shiftDate: '2026-06-10', name: 'Ca sáng', startAt: vn('2026-06-10T08:00:00'), endAt: vn('2026-06-10T16:00:00'), staffIds: [boss._id], status: 'CLOSED' });
  toi = await Shift.create({ shiftDate: '2026-06-10', name: 'Ca tối', startAt: vn('2026-06-10T16:00:00'), endAt: vn('2026-06-11T02:00:00'), status: 'CLOSED' });
  // Khách A đã ghé tháng 5 → quay lại
  await inv({ customerId: A._id, area: 'POCKET', items: [item('TABLE_POCKET', 100_000)], paidAt: vn('2026-05-20T10:00:00') });
  const i1 = await inv({
    customerId: A._id,
    area: 'POCKET',
    shiftId: sang._id,
    discountAmount: 25_000,
    items: [item('TABLE_POCKET', 200_000, { startAt: vn('2026-06-10T09:00:00'), endAt: vn('2026-06-10T11:00:00') }), item('DRINK', 50_000)],
    paidAt: vn('2026-06-10T11:05:00'),
  });
  const i2 = await inv({
    customerId: B._id,
    area: 'CARAM',
    shiftId: toi._id,
    items: [item('TABLE_CARAM', 150_000, { startAt: vn('2026-06-10T17:00:00'), endAt: vn('2026-06-10T18:30:00') }), item('FOOD', 40_000), item('OTHER', 10_000)],
    paidAt: vn('2026-06-10T18:35:00'),
  });
  await inv({ area: 'LOUNGE', shiftId: toi._id, items: [item('DRINK', 100_000)], paidAt: vn('2026-06-10T21:00:00') }); // khách vãng lai
  // Không tính: hủy, chưa thanh toán, ngoài kỳ
  await inv({ status: 'CANCELLED', area: 'POCKET', items: [item('TABLE_POCKET', 999_000)], paidAt: vn('2026-06-12T10:00:00') });
  await inv({ status: 'PENDING', area: 'POCKET', items: [item('TABLE_POCKET', 888_000)] });
  await inv({ customerId: C._id, area: 'POCKET', items: [item('TABLE_POCKET', 77_000)], paidAt: new Date(Date.now() - 5 * DAY) });
  // Hoàn 20.000 của HĐ 2 trong ca tối (phân bổ theo tỷ lệ 150/40/10)
  await Refund.create({ refundCode: 'RF1', invoiceId: i2._id, amount: 20_000, createdAt: vn('2026-06-10T22:00:00') });
  await Invoice.updateOne({ _id: i2._id }, { status: 'PARTIALLY_REFUNDED', refundedAmount: 20_000 });
  return { i1, i2 };
}
const get = (path) => request(app).get(`${BASE}${path}`).set('Authorization', BOSS);

describe('M31 – Báo cáo & xuất dữ liệu', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
    boss = await User.create({ fullName: 'Lê Minh', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE' });
    BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
  });

  it('TC-M31-01: Tổng doanh thu thực nhận = Σ HĐ đã thanh toán − hoàn tiền trong kỳ; nhóm dịch vụ, AOV, giờ bàn', async () => {
    await seedJune();
    const r = await get(`/revenue${JUNE}`);
    assert.equal(r.status, 200);
    const k = r.body.data.kpis;
    assert.equal(k.netRevenue, 225_000 + 200_000 + 100_000 - 20_000);
    assert.deepEqual([k.grossRevenue, k.discountTotal, k.refundTotal, k.invoiceCount], [550_000, 25_000, 20_000, 3]);
    assert.deepEqual(k.byGroup, { TABLE: 180_000 + 135_000, FNB: 45_000 + 36_000 + 100_000, OTHER: 9_000 });
    assert.equal(k.averageOrderValue, Math.round(505_000 / 3));
    assert.equal(k.tableHours, 3.5);
    assert.equal(k.fnbQuantity, 3);
    assert.equal(k.tableShare, 62.4);
    assert.equal(r.body.data.isEmpty, false);
    assert.deepEqual(r.body.data.shiftOptions, ['Ca sáng', 'Ca tối']);
    const areas = Object.fromEntries(r.body.data.areas.map((a) => [a.area, a.revenue]));
    assert.deepEqual(areas, { POCKET: 225_000, CARAM: 180_000, LOUNGE: 100_000 });
  });

  it('TC-M31-02: bảng đối soát theo ca – Thực thu = Tiền bàn + F&B − Voucher − Hoàn; TỔNG CỘNG = tổng các dòng', async () => {
    await seedJune();
    const { rows, total } = (await get(`/revenue${JUNE}`)).body.data.shifts;
    const byName = Object.fromEntries(rows.map((x) => [x.name, x]));
    assert.deepEqual(
      ['invoiceCount', 'tableRevenue', 'fnbRevenue', 'discount', 'refund', 'netRevenue'].map((f) => byName['Ca sáng'][f]),
      [1, 200_000, 50_000, 25_000, 0, 225_000],
    );
    assert.deepEqual(
      ['invoiceCount', 'tableRevenue', 'fnbRevenue', 'discount', 'refund', 'netRevenue'].map((f) => byName['Ca tối'][f]),
      [2, 150_000, 150_000, 0, 20_000, 280_000],
    );
    assert.deepEqual(byName['Ca sáng'].staffNames, ['Lê Minh']);
    for (const row of rows) assert.equal(row.netRevenue, row.tableRevenue + row.fnbRevenue - row.discount - row.refund);
    for (const f of ['invoiceCount', 'tableRevenue', 'fnbRevenue', 'discount', 'refund', 'netRevenue']) assert.equal(total[f], rows.reduce((s, x) => s + x[f], 0));
    assert.equal(total.netRevenue, 505_000);
  });

  it('TC-M31-03: độ chi tiết Ngày / Tuần / Tháng, khu vực, ca, chip dịch vụ → số liệu đúng', async () => {
    await seedJune();
    const day = (await get(`/revenue${JUNE}&granularity=day`)).body.data.chart;
    assert.equal(day.buckets.length, 30);
    assert.equal(day.buckets.find((b) => b.start === '2026-06-10').net, 505_000);
    assert.deepEqual(day.peak.start, '2026-06-10');
    const week = (await get(`/revenue${JUNE}&granularity=week`)).body.data.chart.buckets;
    assert.equal(week[0].start, '2026-06-01'); // thứ Hai
    assert.equal(week.find((b) => b.start === '2026-06-08').net, 505_000);
    const month = (await get('/revenue?from=2026-05-01&to=2026-06-30&granularity=month')).body.data.chart.buckets;
    assert.deepEqual(month.map((b) => [b.start, b.net]), [['2026-05', 100_000], ['2026-06', 505_000]]);
    assert.equal((await get(`/revenue${JUNE}&area=CARAM`)).body.data.kpis.netRevenue, 180_000);
    assert.equal((await get(`/revenue${JUNE}&shift=Ca sáng`)).body.data.kpis.netRevenue, 225_000);
    assert.equal((await get(`/revenue${JUNE}&services=TABLE`)).body.data.kpis.netRevenue, 315_000);
    assert.equal((await get(`/revenue${JUNE}&services=FNB,OTHER`)).body.data.kpis.netRevenue, 190_000);
    assert.equal((await get(`/revenue${JUNE}&services=SPA`)).status, 400);
    assert.equal((await get('/revenue?from=2026-06-30&to=2026-06-01')).status, 400);
  });

  it('TC-M31-04/13: mặc định = tháng hiện tại; kỳ không có dữ liệu → isEmpty, 0 bill', async () => {
    await seedJune();
    const def = (await get('/revenue')).body.data;
    assert.match(def.range.from, /^\d{4}-\d{2}-01$/);
    assert.equal(def.range.granularity, 'day');
    const empty = (await get('/revenue?from=2025-01-01&to=2025-01-31')).body.data;
    assert.equal(empty.isEmpty, true);
    assert.deepEqual([empty.kpis.netRevenue, empty.kpis.invoiceCount, empty.shifts.rows.length], [0, 0, 0]);
  });

  it('kỳ trước: % thay đổi doanh thu so với kỳ liền trước cùng độ dài', async () => {
    await seedJune();
    const r = (await get('/revenue?from=2026-06-01&to=2026-06-30')).body.data;
    // kỳ trước 02/05–31/05: 100.000 → 505.000
    assert.equal(r.kpis.netChangePercent, 405);
  });

  it('TC-M31-05: khách mới vs quay lại đúng định nghĩa; churn chỉ gồm khách > 30 ngày không ghé', async () => {
    await seedJune();
    const r = (await get(`/customers${JUNE}`)).body.data;
    assert.deepEqual([r.kpis.activeCustomers, r.kpis.newCustomers, r.kpis.returningCustomers, r.kpis.retentionRate], [2, 1, 1, 50]);
    assert.equal(r.kpis.newRegistrations, 1);
    assert.equal(r.kpis.returningRevenueShare, Math.round((225_000 / 425_000) * 1000) / 10);
    const d10 = r.chart.find((b) => b.start === '2026-06-10');
    assert.deepEqual([d10.newCustomers, d10.returningCustomers], [1, 1]);
    assert.equal(r.churn.thresholdDays, 30);
    assert.deepEqual(r.churn.items.map((c) => c.fullName), ['Nguyễn Quốc Tuấn', 'Phạm Thúy Hằng']); // C ghé 5 ngày trước, D chưa ghé
    assert.ok(r.churn.items.every((c) => c.daysSinceVisit > 30));
    assert.equal(r.churn.items[0].phone, A.phone); // Boss xem đủ SĐT trên màn hình
  });

  it('TC-M31-06/07: công nợ điểm = điểm lưu hành × giá trị 1 điểm; burn rate voucher = đã dùng / đã phát; top quà', async () => {
    await seedJune();
    await PointConfig.create({ name: 'Cấu hình', conversionAmount: 10_000, pointsPerUnit: 1, pointValue: 100, startAt: vn('2026-01-01T00:00:00'), status: 'ACTIVE' });
    await PointTransaction.collection.insertMany([
      { transactionCode: 'P1', customerId: A._id, invoiceId: new Types.ObjectId(), type: 'EARN', points: 300, balanceBefore: 0, balanceAfter: 300, createdAt: vn('2026-06-10T11:05:00') },
      { transactionCode: 'P2', customerId: A._id, type: 'REDEEM', points: -120, balanceBefore: 300, balanceAfter: 180, createdAt: vn('2026-06-11T11:05:00') },
      { transactionCode: 'P3', customerId: A._id, invoiceId: new Types.ObjectId(), type: 'EARN', points: 999, balanceBefore: 0, balanceAfter: 999, createdAt: vn('2026-07-01T11:05:00') },
    ]);
    const reward = await Reward.create({ name: 'Cà phê muối', requiredPoints: 120, quantity: 10, remainingQuantity: 8 });
    for (const [i, status] of ['PENDING', 'COMPLETED', 'CANCELLED'].entries()) {
      await RewardRedemption.create({ redemptionCode: `R${i}`, customerId: A._id, rewardId: reward._id, pointsUsed: 120, status, pickupDeadline: vn('2026-06-20T00:00:00'), createdAt: vn('2026-06-11T10:00:00') });
    }
    const tpl = await Voucher.create({ name: 'Giảm 50k', discountType: 'FIXED', discountValue: 50_000, validDurationDays: 14 });
    const camp = await Campaign.create({ code: 'CMP-1', name: 'Giờ vàng', claimMode: 'FREE', status: 'PUBLISHED' });
    await CampaignVoucher.create({ campaignId: camp._id, voucherId: tpl._id, totalQuantity: 10, remainingQuantity: 6 });
    for (const [i, status] of ['REDEEMED', 'AVAILABLE', 'AVAILABLE', 'EXPIRED'].entries()) {
      await CustomerVoucher.create({ voucherCode: `V${i}`, customerId: A._id, voucherId: tpl._id, campaignId: camp._id, status, issuedAt: vn('2026-06-05T10:00:00'), expiresAt: vn('2026-06-19T10:00:00') });
    }
    await inv({ customerId: A._id, area: 'POCKET', discountAmount: 50_000, appliedVouchers: [{ voucherCode: 'V0', discountAmount: 50_000 }], items: [item('TABLE_POCKET', 400_000)], paidAt: vn('2026-06-15T10:00:00') });
    const r = (await get(`/points${JUNE}`)).body.data;
    assert.deepEqual(r.points, { outstanding: 1800, pointValue: 100, liability: 180_000, issued: 300, spent: 120, refunded: 0, reversed: 0 });
    assert.deepEqual(r.topRewards, [{ rank: 1, rewardId: reward._id.toString(), name: 'Cà phê muối', count: 2, points: 240 }]);
    assert.equal(r.redemptionTotal, 2);
    assert.deepEqual(r.vouchers, { issued: 4, redeemed: 1, burnRate: 25, discountTotal: 50_000, revenueWithVoucher: 350_000, roi: 7 });
    assert.deepEqual(r.campaigns, [{ campaignId: camp._id.toString(), code: 'CMP-1', name: 'Giờ vàng', issued: 4, redeemed: 1, burnRate: 25 }]);
  });

  async function waitDone(id) {
    for (let i = 0; i < 50; i += 1) {
      const s = (await get(`/exports/${id}`)).body.data;
      if (s.status !== 'PROCESSING') return s;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('Xuất báo cáo không xong');
  }
  const startExport = (body) => request(app).post(`${BASE}/exports`).set('Authorization', BOSS).send(body);
  const download = (id) =>
    request(app)
      .get(`${BASE}/exports/${id}/download`)
      .set('Authorization', BOSS)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

  it('TC-M31-08/09: xuất .xlsx chạy nền (tiến trình, số dòng) → chỉ có phạm vi đã chọn, tiếng Việt chuẩn, số khớp màn', async () => {
    await seedJune();
    const s = await startExport({ format: 'xlsx', scopes: ['CUSTOMERS', 'POINTS'], filters: { from: '2026-06-01', to: '2026-06-30' } });
    assert.equal(s.status, 202);
    assert.equal(s.body.data.status, 'PROCESSING');
    const done = await waitDone(s.body.data.id);
    assert.equal(done.status, 'DONE');
    assert.equal(done.progress, 100);
    assert.ok(done.rowCount > 0);
    assert.match(done.filename, /^bao-cao-diem-hen-.*\.xlsx$/);
    const file = await download(s.body.data.id);
    assert.equal(file.status, 200);
    assert.match(file.headers['content-type'], /spreadsheetml/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.body);
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['Khách mới & quay lại', 'Điểm thưởng']);
    const screen = (await get('/customers?from=2026-06-01&to=2026-06-30')).body.data.kpis;
    const total = wb.getWorksheet('Khách mới & quay lại').getSheetValues().find((r) => r && r[1] === 'Tổng khách có hóa đơn');
    assert.ok(screen.activeCustomers > 0);
    assert.equal(total[2], screen.activeCustomers);
  });

  it('TC-M31-08/14: xuất .csv – BOM UTF-8, chỉ phạm vi chọn; danh sách churn che SĐT, không có email', async () => {
    await seedJune();
    const s = await startExport({ format: 'csv', scopes: ['CHURN'], filters: {} });
    await waitDone(s.body.data.id);
    const file = await download(s.body.data.id);
    const text = file.body.toString('utf8');
    assert.ok(text.startsWith('﻿# Khách lâu không ghé'));
    assert.match(text, /Nguyễn Quốc Tuấn/);
    assert.ok(!text.includes(A.phone));
    assert.match(text, /\*\*\*/);
    assert.ok(!text.includes('@'));
    assert.doesNotMatch(text, /# Doanh thu/);
  });

  it('TC-M31-10: không chọn phạm vi nào → 400; định dạng lạ → 400; lượt xuất của người khác → 404', async () => {
    assert.equal((await startExport({ format: 'xlsx', scopes: [] })).body.error.details[0].field, 'body.scopes');
    assert.equal((await startExport({ format: 'pdf', scopes: ['POINTS'] })).status, 400);
    // Doanh thu đã bỏ (KiotViet tính)
    assert.equal((await startExport({ format: 'csv', scopes: ['REVENUE'] })).status, 400);
    assert.equal((await startExport({ format: 'csv', scopes: ['SHIFTS'] })).status, 400);
    const s = await startExport({ format: 'csv', scopes: ['POINTS'] });
    await waitDone(s.body.data.id);
    const other = `Bearer ${signToken({ role: 'BOSS', userId: new Types.ObjectId() })}`;
    assert.equal((await request(app).get(`${BASE}/exports/${s.body.data.id}`).set('Authorization', other)).status, 404);
  });

  it('TC-M31-11: lập lịch 23:00 → đúng giờ gửi Gmail kèm file, không gửi trùng trong ngày', async () => {
    await seedJune();
    const def = (await get('/schedule')).body.data;
    assert.deepEqual([def.enabled, def.time, def.recipients], [false, '23:00', ['boss@gmail.com']]);
    const bad = await request(app).put(`${BASE}/schedule`).set('Authorization', BOSS).send({ enabled: true, time: '23:00', frequency: 'DAILY', recipients: [], format: 'xlsx', scopes: ['CUSTOMERS'] });
    assert.equal(bad.status, 400);
    const ok = await request(app).put(`${BASE}/schedule`).set('Authorization', BOSS).send({ enabled: true, time: '23:00', frequency: 'DAILY', recipients: ['boss@gmail.com', 'ketoan@gmail.com'], format: 'csv', scopes: ['CUSTOMERS'] });
    assert.equal(ok.status, 200);
    assert.equal(await tickReportSchedule(vn('2026-06-10T22:59:00')), null);
    const sent = await tickReportSchedule(vn('2026-06-10T23:01:00'));
    assert.deepEqual(sent.filters, { from: '2026-06-10', to: '2026-06-10' });
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].to, 'boss@gmail.com,ketoan@gmail.com');
    assert.match(outbox[0].subject, /Báo cáo Điểm Hẹn 2026-06-10/);
    const csv = outbox[0].attachments[0].content.toString('utf8');
    assert.match(csv, /# Khách mới & quay lại/);
    assert.doesNotMatch(csv, /doanh thu/i);
    assert.equal(await tickReportSchedule(vn('2026-06-10T23:30:00')), null);
    assert.ok(await tickReportSchedule(vn('2026-06-11T23:05:00')));
  });

  it('lịch gửi lưu từ trước còn phạm vi doanh thu → tự bỏ, vẫn gửi phần còn lại', async () => {
    await seedJune();
    const old = { enabled: true, time: '23:00', frequency: 'DAILY', recipients: ['boss@gmail.com'], format: 'csv' };
    await Setting.create({ _id: 'reportSchedule', value: { ...old, scopes: ['REVENUE', 'SHIFTS', 'VOUCHERS'] } });
    assert.deepEqual((await get('/schedule')).body.data.scopes, ['VOUCHERS']);
    await tickReportSchedule(vn('2026-06-10T23:01:00'));
    const csv = outbox[0].attachments[0].content.toString('utf8');
    assert.match(csv, /# Hiệu quả voucher/);
    assert.doesNotMatch(csv, /doanh thu/i);
    await Setting.updateOne({ _id: 'reportSchedule' }, { $set: { 'value.scopes': ['REVENUE', 'SHIFTS'] } });
    assert.deepEqual((await get('/schedule')).body.data.scopes, ['CUSTOMERS', 'POINTS']);
  });

  it('TC-M31-12: "Tạo Campaign Kích Cầu" → bản nháp với đối tượng = danh sách churn; chỉ khách trong danh sách thấy & nhận được', async () => {
    await seedJune();
    const r = await request(app).post(`${BASE}/churn/campaign`).set('Authorization', BOSS);
    assert.equal(r.status, 201);
    assert.equal(r.body.data.status, 'DRAFT');
    assert.equal(r.body.data.audience, 'CUSTOMER_LIST');
    assert.equal(r.body.data.targetCustomerCount, 2);
    assert.match(r.body.data.name, /Kích cầu khách lâu không ghé \(2 khách\)/);
    // Hoàn tất & công bố
    const tpl = await Voucher.create({ name: 'Giảm 30%', discountType: 'PERCENT', discountValue: 30, maxDiscountAmount: 100_000, validDurationDays: 14, status: 'ACTIVE' });
    await request(app).put(`/api/v1/campaigns/manage/${r.body.data.id}`).set('Authorization', BOSS).send({ claimMode: 'FREE', voucherId: tpl._id.toString(), totalQuantity: 10, claimStartAt: new Date(Date.now() - 1000).toISOString(), claimEndAt: new Date(Date.now() + 10 * DAY).toISOString() });
    const pub = await request(app).post(`/api/v1/campaigns/manage/${r.body.data.id}/publish`).set('Authorization', BOSS);
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
    const asCustomer = async (c) => {
      const u = await User.create({ fullName: c.fullName, email: `${c.customerCode}@gmail.com`, role: 'CUSTOMER', status: 'ACTIVE' });
      await Customer.updateOne({ _id: c._id }, { userId: u._id });
      return `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id, userId: u._id })}`;
    };
    const tA = await asCustomer(A);
    const tC = await asCustomer(C);
    assert.equal((await request(app).get('/api/v1/campaigns').set('Authorization', tA)).body.data.length, 1);
    assert.equal((await request(app).get('/api/v1/campaigns').set('Authorization', tC)).body.data.length, 0);
    const claimC = await request(app).post(`/api/v1/campaigns/${r.body.data.id}/claim`).set('Authorization', tC).set('Idempotency-Key', crypto.randomUUID());
    assert.equal(claimC.status, 404);
    const claimA = await request(app).post(`/api/v1/campaigns/${r.body.data.id}/claim`).set('Authorization', tA).set('Idempotency-Key', crypto.randomUUID());
    assert.equal(claimA.status, 201);
  });

  it('không có khách churn → tạo chiến dịch kích cầu báo 409', async () => {
    const r = await request(app).post(`${BASE}/churn/campaign`).set('Authorization', BOSS);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.details[0].reason, 'EMPTY');
  });

  it('TC-M31-14: Staff → 403 mọi API báo cáo / xuất / lập lịch', async () => {
    const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
    for (const p of ['/revenue', '/customers', '/points', '/schedule']) assert.equal((await request(app).get(`${BASE}${p}`).set('Authorization', STAFF)).status, 403, p);
    assert.equal((await request(app).post(`${BASE}/exports`).set('Authorization', STAFF).send({ format: 'csv', scopes: ['POINTS'] })).status, 403);
    assert.equal((await request(app).post(`${BASE}/churn/campaign`).set('Authorization', STAFF)).status, 403);
  });
});
