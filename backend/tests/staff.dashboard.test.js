import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Campaign } from '../src/models/Campaign.js';
import { CampaignVoucher } from '../src/models/CampaignVoucher.js';
import { Customer } from '../src/models/Customer.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Invoice } from '../src/models/Invoice.js';
import { PointAdjustmentRequest } from '../src/models/PointAdjustmentRequest.js';
import { Reward } from '../src/models/Reward.js';
import { RewardRedemption } from '../src/models/RewardRedemption.js';
import { Shift } from '../src/models/Shift.js';
import { StaffProfile } from '../src/models/StaffProfile.js';
import { Table } from '../src/models/Table.js';
import { User } from '../src/models/User.js';
import { Voucher } from '../src/models/Voucher.js';
import { changePercent } from '../src/services/staff-dashboard.service.js';

// M36 Dashboard nhân viên (UC-B09): GET /api/v1/staff/dashboard
const URL = '/api/v1/staff/dashboard';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms);

let me;
let other;
const bearer = (user) => `Bearer ${signToken({ role: user.role, userId: user._id })}`;
const get = (user, query = '') => request(app).get(URL + query).set('Authorization', bearer(user));

let invSeq = 0;
function makeInvoice(staffId, overrides = {}) {
  invSeq += 1;
  const total = overrides.totalAmount ?? 100_000;
  return Invoice.create({
    invoiceCode: `HD-T-${String(invSeq).padStart(4, '0')}`,
    source: 'MANUAL',
    staffId,
    area: 'POCKET',
    tableCode: 'P06',
    items: [
      { name: 'Giờ chơi Pocket', category: 'TABLE_POCKET', quantity: 1, unitPrice: total, lineAmount: total },
    ],
    subtotal: total,
    totalAmount: total,
    paidAmount: total,
    status: 'PAID',
    paidAt: ago(30 * MIN),
    paymentMethod: 'CASH',
    ...overrides,
  });
}

let custSeq = 0;
function makeCustomer(overrides = {}) {
  custSeq += 1;
  return Customer.create({
    customerCode: `KH${String(900 + custSeq).padStart(6, '0')}`,
    fullName: `Khách ${custSeq}`,
    phone: `09120000${String(custSeq).padStart(2, '0')}`,
    ...overrides,
  });
}

// Ca đang mở của "me", bắt đầu 3 giờ trước → kỳ trước = 6h → 3h trước
const openShift = (staffIds, startAt = ago(3 * HOUR)) =>
  Shift.create({ shiftDate: '2026-11-23', name: 'Ca tối', startAt, staffIds, status: 'OPEN' });

describe('GET /api/v1/staff/dashboard – Dashboard nhân viên (M36, UC-B09)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    me = await User.create({ fullName: 'Trần Thảo', email: 'thao@test.vn', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    other = await User.create({ fullName: 'Lê Mai', email: 'mai@test.vn', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    await StaffProfile.create({ userId: me._id, employeeCode: 'NV-0904', template: 'STAFF', position: 'Thu ngân ca tối' });
  });

  // ---- Bảo mật / phân quyền ----
  it('401: không có token', async () => {
    const res = await request(app).get(URL);
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHENTICATED');
  });

  it('403: Customer không vào được (TC-M36-23)', async () => {
    const res = await request(app)
      .get(URL)
      .set('Authorization', `Bearer ${signToken({ role: 'CUSTOMER', customerId: new Types.ObjectId() })}`);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  });

  it('403: Boss không có report.shift → dùng Dashboard M30 (TC-M36-23)', async () => {
    const boss = await User.create({ fullName: 'Boss', email: 'boss@test.vn', role: 'BOSS', status: 'ACTIVE' });
    const res = await get(boss);
    assert.equal(res.status, 403);
  });

  it('403: Staff bị Boss thu hồi report.shift', async () => {
    // signToken() không hỗ trợ revoked → ký trực tiếp đúng payload auth.service cấp
    const token = jwt.sign({ sub: me._id.toString(), role: 'STAFF', permissions: [], revoked: ['report.shift'] }, process.env.JWT_ACCESS_SECRET, { expiresIn: '15m' });
    const res = await request(app).get(URL).set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 403);
  });

  it('400: range không hợp lệ', async () => {
    const res = await get(me, '?range=month');
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.details[0].field, 'query.range');
  });

  it('TC-M36-02: chỉ số liệu của Staff trong token; ?staffId của người khác bị bỏ qua', async () => {
    await makeInvoice(me._id);
    await makeInvoice(other._id);
    await makeInvoice(other._id);
    const res = await get(me, `?range=today&staffId=${other._id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.staff.id, me._id.toString());
    assert.equal(res.body.data.kpis.paidInvoices.value, 1);
    assert.ok(res.headers['x-request-id']);
  });

  // ---- Hero ----
  it('hero: tên, mã nhân viên, ca đang mở và số phút đã làm', async () => {
    await openShift([me._id]);
    const res = await get(me);
    const { staff, shift, period } = res.body.data;
    assert.deepEqual(staff, { id: me._id.toString(), fullName: 'Trần Thảo', employeeCode: 'NV-0904', position: 'Thu ngân ca tối' });
    assert.equal(shift.name, 'Ca tối');
    assert.equal(shift.status, 'OPEN');
    assert.ok(shift.workedMinutes >= 179 && shift.workedMinutes <= 181);
    assert.equal(period.range, 'shift');
    assert.equal(period.effectiveRange, 'shift');
  });

  it('chưa mở ca: shift = null, phạm vi "shift" tính theo hôm nay', async () => {
    await openShift([other._id]); // ca của người khác không tính
    const res = await get(me);
    assert.equal(res.body.data.shift, null);
    assert.equal(res.body.data.period.effectiveRange, 'today');
  });

  // ---- KPI ----
  it('TC-M36-03: HĐ đã thanh toán trong phạm vi + số HĐ đang lưu tạm', async () => {
    await openShift([me._id]);
    await makeInvoice(me._id, { paidAt: ago(1 * HOUR) });
    await makeInvoice(me._id, { paidAt: ago(2 * HOUR), status: 'PARTIALLY_REFUNDED', refundedAmount: 20_000 });
    await makeInvoice(me._id, { paidAt: ago(4 * HOUR) }); // trước ca → kỳ trước
    await makeInvoice(me._id, { status: 'PENDING', paidAt: null });
    await makeInvoice(me._id, { status: 'PENDING', paidAt: null });
    await makeInvoice(me._id, { status: 'CANCELLED', paidAt: null });

    const k = (await get(me)).body.data.kpis.paidInvoices;
    assert.equal(k.value, 2);
    assert.equal(k.previous, 1);
    assert.equal(k.pendingCount, 2);
    assert.equal(k.changePercent, 100);
  });

  it('TC-M36-04: tiền đã thu = tổng HĐ trừ hoàn tiền; TM + CK (+ khác) = tổng', async () => {
    await openShift([me._id]);
    await makeInvoice(me._id, { totalAmount: 5_200_000, paymentMethod: 'CASH' });
    await makeInvoice(me._id, { totalAmount: 9_700_000, paymentMethod: 'TRANSFER', status: 'PARTIALLY_REFUNDED', refundedAmount: 50_000 });
    await makeInvoice(me._id, { totalAmount: 300_000, paymentMethod: 'CARD' });

    const r = (await get(me)).body.data.kpis.revenue;
    assert.equal(r.cash, 5_200_000);
    assert.equal(r.transfer, 9_650_000);
    assert.equal(r.other, 300_000);
    assert.equal(r.value, 15_150_000);
    assert.equal(r.cash + r.transfer + r.other, r.value);
    assert.equal(r.previous, 0);
    assert.equal(r.changePercent, null); // kỳ trước 0 → không hiện %
  });

  it('TC-M36-05: hội viên đã phục vụ (khách khác nhau) + hội viên mới tạo tại quầy', async () => {
    await openShift([me._id]);
    const a = await makeCustomer();
    const b = await makeCustomer();
    await makeInvoice(me._id, { customerId: a._id });
    await makeInvoice(me._id, { customerId: a._id });
    await makeInvoice(me._id, { customerId: b._id });
    await makeInvoice(me._id, { customerId: null }); // vãng lai không tính
    await makeCustomer({ createdBy: me._id });
    await makeCustomer({ createdBy: me._id });
    await makeCustomer({ createdBy: other._id });

    const m = (await get(me)).body.data.kpis.membersServed;
    assert.equal(m.value, 2);
    assert.equal(m.newMembers, 2);
  });

  it('TC-M36-06: voucher & quà đã giao = voucher REDEEMED + quà COMPLETED do mình xác nhận', async () => {
    await openShift([me._id]);
    const c = await makeCustomer();
    const voucher = await Voucher.create({ name: 'Giảm 20%', discountType: 'PERCENT', discountValue: 20, validDurationDays: 30 });
    const reward = await Reward.create({ name: 'Cà phê muối', requiredPoints: 100, quantity: 10, remainingQuantity: 10 });
    const cv = (code, verifiedBy, usedAt, status = 'REDEEMED') =>
      CustomerVoucher.create({ voucherCode: code, customerId: c._id, voucherId: voucher._id, status, issuedAt: ago(DAY), expiresAt: new Date(Date.now() + DAY), usedAt, verifiedBy });
    await cv('V1', me._id, ago(HOUR));
    await cv('V2', me._id, ago(2 * HOUR));
    await cv('V3', other._id, ago(HOUR));
    await cv('V4', me._id, ago(5 * HOUR)); // kỳ trước
    const red = (code, verifiedBy, verifiedAt, status = 'COMPLETED') =>
      RewardRedemption.create({ redemptionCode: code, customerId: c._id, rewardId: reward._id, pointsUsed: 100, status, pickupDeadline: new Date(Date.now() + DAY), verifiedBy, verifiedAt });
    await red('RED-1', me._id, ago(HOUR));
    await red('RED-2', null, null, 'PENDING');

    const h = (await get(me)).body.data.kpis.handedOut;
    assert.deepEqual({ value: h.value, vouchers: h.vouchers, gifts: h.gifts, previous: h.previous }, { value: 3, vouchers: 2, gifts: 1, previous: 1 });
    assert.equal(h.changePercent, 200);
  });

  it('TC-M36-07: % thay đổi làm tròn 1 chữ số; kỳ trước 0 → null', () => {
    assert.equal(changePercent(28, 25), 12);
    assert.equal(changePercent(1, 3), -66.7);
    assert.equal(changePercent(5, 0), null);
    assert.equal(changePercent(0, 0), null);
  });

  it('TC-M36-08: đổi phạm vi hôm nay / 7 ngày tính lại KPI', async () => {
    await makeInvoice(me._id, { paidAt: ago(MIN) });
    await makeInvoice(me._id, { paidAt: ago(3 * DAY) });
    await makeInvoice(me._id, { paidAt: ago(10 * DAY) }); // kỳ trước của 7 ngày

    const today = (await get(me, '?range=today')).body.data;
    assert.equal(today.kpis.paidInvoices.value, 1);
    // Mốc "hôm nay" = 00:00 giờ VN = 17:00 UTC hôm trước
    assert.equal(new Date(today.period.from).getUTCHours(), 17);

    const week = (await get(me, '?range=7d')).body.data;
    assert.equal(week.kpis.paidInvoices.value, 2);
    assert.equal(week.kpis.paidInvoices.previous, 1);
    assert.equal(week.chart.granularity, 'day');
    assert.equal(week.chart.buckets.length, 8); // 7 ngày tròn trải trên 8 ngày lịch
  });

  it('TC-M36-09: tổng các cột biểu đồ = KPI HĐ đã thanh toán; giờ chưa tới đánh dấu future', async () => {
    await openShift([me._id]);
    for (const h of [0.2, 0.4, 1.5, 2.5, 2.6]) await makeInvoice(me._id, { paidAt: ago(h * HOUR) });

    const d = (await get(me)).body.data;
    const sum = d.chart.buckets.reduce((s, b) => s + b.invoices, 0);
    assert.equal(sum, d.kpis.paidInvoices.value);
    assert.equal(sum, 5);
    assert.equal(d.chart.granularity, 'hour');
    assert.equal(d.chart.buckets.length, 8); // tối thiểu 8 khung giờ cho ca
    assert.ok(d.chart.buckets.some((b) => b.future));
    assert.equal(d.chart.buckets.filter((b) => b.current).length, 1);
    assert.ok(d.chart.peakStartAt);
    assert.match(d.chart.buckets[0].label, /^\d{2}:00$/);

    const today = (await get(me, '?range=today')).body.data.chart;
    assert.equal(today.buckets.length, 24);
  });

  // ---- Việc cần làm ----
  it('TC-M36-11/12/16: HĐ lưu tạm + HĐ chưa gắn khách < 24h (có hạn chót); quá 24h hoặc đã có khách thì biến mất', async () => {
    const c = await makeCustomer();
    const pending = await makeInvoice(me._id, {
      status: 'PENDING',
      paidAt: null,
      items: [
        { name: 'Giờ chơi Pocket', category: 'TABLE_POCKET', quantity: 1, unitPrice: 80_000, lineAmount: 80_000 },
        { name: 'Monster lon', category: 'DRINK', quantity: 2, unitPrice: 30_000, lineAmount: 60_000 },
      ],
    });
    const paidAt = ago(5 * HOUR);
    const unattached = await makeInvoice(me._id, { paidAt });
    await makeInvoice(me._id, { paidAt: ago(25 * HOUR) }); // quá 24h
    await makeInvoice(me._id, { paidAt: ago(HOUR), customerId: c._id }); // đã có khách
    await makeInvoice(other._id, { status: 'PENDING', paidAt: null }); // của người khác

    const { tasks } = (await get(me)).body.data;
    assert.equal(tasks.length, 2);
    const p = tasks.find((t) => t.type === 'PENDING_INVOICE');
    assert.equal(p.id, pending._id.toString());
    assert.equal(p.summary, 'Giờ chơi Pocket + 2 Monster lon');
    const u = tasks.find((t) => t.type === 'UNATTACHED_INVOICE');
    assert.equal(u.id, unattached._id.toString());
    assert.equal(u.attachDeadline, new Date(paidAt.getTime() + 24 * HOUR).toISOString());
  });

  it('TC-M36-13/15: quà chờ trao (của quán) + yêu cầu điều chỉnh điểm của mình; SĐT bị che', async () => {
    const c = await makeCustomer({ phone: '0912345456' });
    const reward = await Reward.create({ name: 'Cà phê muối', requiredPoints: 100, quantity: 10, remainingQuantity: 10 });
    await RewardRedemption.create({ redemptionCode: 'RED-992', customerId: c._id, rewardId: reward._id, pointsUsed: 100, pickupDeadline: new Date(Date.now() + DAY) });
    await RewardRedemption.create({ redemptionCode: 'RED-OLD', customerId: c._id, rewardId: reward._id, pointsUsed: 100, pickupDeadline: ago(MIN) }); // quá hạn
    await PointAdjustmentRequest.create({ customerId: c._id, points: 200, reasonType: 'INCIDENT', reason: 'Lỗi tích giờ bàn P.04', requestedBy: me._id });
    await PointAdjustmentRequest.create({ customerId: c._id, points: 50, reasonType: 'OTHER', reason: 'Đã duyệt hôm nay', requestedBy: me._id, status: 'APPROVED', reviewedAt: ago(HOUR) });
    await PointAdjustmentRequest.create({ customerId: c._id, points: 30, reasonType: 'OTHER', reason: 'Cũ', requestedBy: me._id, status: 'REJECTED', reviewedAt: ago(3 * DAY) });
    await PointAdjustmentRequest.create({ customerId: c._id, points: 10, reasonType: 'OTHER', reason: 'Người khác', requestedBy: other._id });

    const { tasks } = (await get(me)).body.data;
    const pickups = tasks.filter((t) => t.type === 'REDEMPTION_PICKUP');
    assert.equal(pickups.length, 1);
    assert.equal(pickups[0].redemptionCode, 'RED-992');
    assert.equal(pickups[0].rewardName, 'Cà phê muối');
    assert.equal(pickups[0].customer.phone, '0912***456');
    const adj = tasks.filter((t) => t.type === 'ADJUSTMENT_REQUEST');
    assert.deepEqual(adj.map((a) => a.status).sort(), ['APPROVED', 'PENDING_APPROVAL']);
  });

  it('TC-M36-16: không có việc → danh sách rỗng', async () => {
    const { tasks } = (await get(me)).body.data;
    assert.deepEqual(tasks, []);
  });

  // ---- Hoạt động gần đây ----
  it('TC-M36-17: hoạt động gần đây chỉ của mình, mới → cũ, SĐT luôn che', async () => {
    const c = await makeCustomer({ phone: '0908000812', createdBy: me._id, createdAt: ago(3 * HOUR) });
    await makeInvoice(me._id, { paidAt: ago(HOUR), invoiceCode: 'HD-9088', totalAmount: 340_000, paymentMethod: 'TRANSFER' });
    await makeInvoice(other._id, { paidAt: ago(MIN) });
    const reward = await Reward.create({ name: 'Cà phê muối', requiredPoints: 100, quantity: 10, remainingQuantity: 10 });
    await RewardRedemption.create({ redemptionCode: 'RED-882', customerId: c._id, rewardId: reward._id, pointsUsed: 100, status: 'COMPLETED', pickupDeadline: new Date(Date.now() + DAY), verifiedBy: me._id, verifiedAt: ago(2 * HOUR) });

    const { activities } = (await get(me)).body.data;
    assert.deepEqual(activities.map((a) => a.type), ['INVOICE_PAID', 'GIFT_HANDED', 'CUSTOMER_CREATED']);
    assert.equal(activities[0].referenceCode, 'HD-9088');
    assert.equal(activities[0].amount, 340_000);
    assert.equal(activities[1].name, 'Cà phê muối');
    assert.equal(activities[2].customer.phone, '0908***812');
    for (const a of activities) if (a.customer) assert.ok(a.customer.phone.includes('***'));
  });

  // ---- Chiến dịch đang chạy ----
  it('TC-M36-21: chỉ chiến dịch đang mở còn mã; "Còn N mã" = remainingQuantity thật', async () => {
    const voucher = await Voucher.create({ name: 'Giảm 20% bàn Pocket', discountType: 'PERCENT', discountValue: 20, validDurationDays: 30 });
    const camp = (name, o = {}) =>
      Campaign.create({ name, claimMode: 'FREE', status: 'PUBLISHED', announceAt: ago(2 * DAY), claimStartAt: ago(DAY), claimEndAt: new Date(Date.now() + DAY), voucherId: voucher._id, ...o });
    const open = await camp('Săn Giờ Vàng');
    const soldOut = await camp('Hết suất');
    const upcoming = await camp('Sắp mở', { claimStartAt: new Date(Date.now() + HOUR) });
    const paused = await camp('Tạm dừng', { paused: true });
    await camp('Nháp', { status: 'DRAFT' });
    for (const [c, remaining] of [[open, 72], [soldOut, 0], [upcoming, 10], [paused, 5]]) {
      await CampaignVoucher.create({ campaignId: c._id, voucherId: voucher._id, totalQuantity: 100, remainingQuantity: remaining });
    }

    const { campaigns } = (await get(me)).body.data;
    assert.equal(campaigns.length, 1);
    assert.equal(campaigns[0].name, 'Săn Giờ Vàng');
    assert.equal(campaigns[0].remainingQuantity, 72);
    assert.equal(campaigns[0].voucher.discountValue, 20);
  });
  // ---- Tình trạng bàn chơi + bàn giữ chỗ ----
  it('TC-M36-10: tình trạng bàn = số trống / tổng từng khu, bỏ bàn ngừng dùng', async () => {
    const t = (tableCode, area, o = {}) => Table.create({ tableCode, area, hourlyRate: 60_000, ...o });
    await t('P01', 'POCKET');
    await t('P02', 'POCKET', { session: { startAt: ago(HOUR) } });
    await t('P03', 'POCKET', { status: 'MAINTENANCE' });
    await t('P04', 'POCKET', { status: 'INACTIVE' });
    await t('C01', 'CARAM');
    await t('C02', 'CARAM', { reservation: { customerName: 'Khách đặt', reserveAt: new Date(Date.now() + 3 * HOUR) } });

    const { tables } = (await get(me)).body.data;
    assert.equal(tables.total, 5);
    assert.equal(tables.available, 2);
    assert.deepEqual(tables.areas.POCKET, { total: 3, available: 1, playing: 1, reserved: 0, maintenance: 1 });
    assert.deepEqual(tables.areas.CARAM, { total: 2, available: 1, playing: 0, reserved: 1, maintenance: 0 });
  });

  it('TC-M36-14: bàn giữ chỗ tới giờ trong 60 phút → việc cần làm (kèm cọc, SĐT che); xa hơn / đang chơi thì không', async () => {
    const r = (minutes, o = {}) => ({ customerName: 'Hoàng Nam', phone: '0390091003', reserveAt: new Date(Date.now() + minutes * MIN), depositAmount: 100_000, ...o });
    await Table.create({ tableCode: 'P03', area: 'POCKET', hourlyRate: 60_000, reservation: r(40) });
    await Table.create({ tableCode: 'P05', area: 'POCKET', hourlyRate: 60_000, reservation: r(-10, { customerName: 'Trễ giờ' }) });
    await Table.create({ tableCode: 'C02', area: 'CARAM', hourlyRate: 60_000, reservation: r(120) });
    await Table.create({ tableCode: 'C03', area: 'CARAM', hourlyRate: 60_000, status: 'MAINTENANCE', reservation: r(20) });

    const { tasks } = (await get(me)).body.data;
    const res = tasks.filter((x) => x.type === 'RESERVATION_SOON');
    assert.deepEqual(res.map((x) => x.tableCode), ['P05', 'P03']); // tới giờ sớm nhất trước
    assert.equal(res[1].depositAmount, 100_000);
    assert.equal(res[1].phone, '0390***003');
    assert.equal(res[1].area, 'POCKET');
  });
});
