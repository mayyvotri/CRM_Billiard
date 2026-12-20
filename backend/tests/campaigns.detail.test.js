import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Campaign } from '../src/models/Campaign.js';
import { CampaignClaim } from '../src/models/CampaignClaim.js';
import { CampaignVoucher } from '../src/models/CampaignVoucher.js';
import { Customer } from '../src/models/Customer.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Invoice } from '../src/models/Invoice.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { User } from '../src/models/User.js';
import { Voucher } from '../src/models/Voucher.js';

// M28: chi tiết chiến dịch & quản lý voucher (UC-40, UC-42, UC-49, UC-51, UC-59)
const BASE = '/api/v1/campaigns/manage';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const key = () => crypto.randomUUID();
let boss;
let BOSS;
let tpl;
let camp;
let seq = 0;

async function setup({ total = 10, flash = null } = {}) {
  boss = await User.create({ fullName: 'Trần Hoàng Long', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE' });
  BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
  tpl = await Voucher.create({ name: 'Giảm 50k Pocket', discountType: 'FIXED', discountValue: 50000, validDurationDays: 14, codePrefix: 'PKT50', status: 'ACTIVE' });
  camp = await Campaign.create({
    code: 'CMP-2026-001',
    name: 'Giờ Vàng Mùa Hè 2026',
    claimMode: 'POINTS',
    pointsRequired: 200,
    voucherId: tpl._id,
    totalQuantity: total,
    status: 'PUBLISHED',
    announceAt: new Date(Date.now() - 2 * DAY),
    claimStartAt: new Date(Date.now() - 2 * DAY),
    claimEndAt: new Date(Date.now() + 10 * DAY),
    flashDrop: flash ?? { enabled: false, weekdays: [] },
    createdBy: boss._id,
  });
  await CampaignVoucher.create({ campaignId: camp._id, voucherId: tpl._id, totalQuantity: total, claimedQuantity: 0, remainingQuantity: total });
}
// Một khách nhận voucher (ghi đủ claim + voucher + tồn kho), trạng thái tuỳ chọn
async function claim({ name = 'Khách', phone, status = 'AVAILABLE', at = new Date(), expiresIn = 14 * DAY, userId = null } = {}) {
  seq += 1;
  const c = await Customer.create({ customerCode: `KH${String(seq).padStart(6, '0')}`, fullName: name, phone: phone ?? `09${40000000 + seq}`, pointBalance: 100, userId });
  const cv = await CustomerVoucher.create({ voucherCode: `PKT50-T${seq}`, customerId: c._id, voucherId: tpl._id, campaignId: camp._id, claimMode: 'POINTS', pointsUsed: 200, status, issuedAt: at, expiresAt: new Date(at.getTime() + expiresIn), usedAt: status === 'REDEEMED' ? at : null });
  await CampaignClaim.create({ campaignId: camp._id, customerId: c._id, claimSeq: 1, customerVoucherId: cv._id, claimedAt: at });
  await CampaignVoucher.updateOne({ campaignId: camp._id }, { $inc: { claimedQuantity: 1, remainingQuantity: -1 } });
  return { c, cv };
}
const get = (path) => request(app).get(`${BASE}/${camp._id}${path}`).set('Authorization', BOSS);
const lock = (cvId, body) => request(app).post(`${BASE}/${camp._id}/vouchers/${cvId}/lock`).set('Authorization', BOSS).set('Idempotency-Key', key()).send(body);
const customerToken = (c) => `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id, userId: c.userId ?? new Types.ObjectId() })}`;

describe('M28 – Chi tiết chiến dịch & quản lý voucher', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('TC-M28-01/02: KPI đã nhận a/b, còn lại, đã dùng, chi phí ước tính; còn ít → cảnh báo sắp hết', async () => {
    await setup({ total: 10 });
    for (let i = 0; i < 9; i += 1) await claim({ status: i < 3 ? 'REDEEMED' : 'AVAILABLE' });
    const res = await get('/overview');
    assert.equal(res.status, 200);
    const k = res.body.data.kpis;
    assert.deepEqual([k.claimedQuantity, k.totalQuantity, k.claimRate, k.remainingQuantity, k.redeemedCount, k.usageRate], [9, 10, 90, 1, 3, 33.3]);
    assert.equal(k.lowStock, true);
    assert.equal(k.estimatedCost, 150000);
    assert.equal(k.roi, null);
    assert.equal(res.body.data.createdByName, 'Trần Hoàng Long');
    // Khớp bảng người nhận
    const list = await get('/vouchers');
    assert.equal(list.body.meta.counts.all, 9);
    assert.equal(list.body.meta.counts.REDEEMED, 3);
  });

  it('TC-M28-13: biểu đồ lượt nhận theo khung giờ (giờ VN, ô 30 phút trong khung giờ vàng)', async () => {
    await setup({ flash: { enabled: true, openTime: '14:00', closeTime: '16:00', weekdays: [1, 2, 3, 4, 5, 6, 7] } });
    await claim({ at: new Date('2026-06-01T07:05:00Z') }); // 14:05 VN
    await claim({ at: new Date('2026-06-02T07:20:00Z') }); // 14:20
    await claim({ at: new Date('2026-06-02T08:40:00Z') }); // 15:40
    const chart = (await get('/overview')).body.data.chart;
    assert.equal(chart.stepMinutes, 30);
    assert.deepEqual(chart.slots, [
      { slot: '14:00', count: 2 },
      { slot: '14:30', count: 0 },
      { slot: '15:00', count: 0 },
      { slot: '15:30', count: 1 },
    ]);
    assert.deepEqual(chart.peak, { slot: '14:00', until: '14:30', count: 2 });
  });

  it('TC-M28-04: tạm dừng → khách không nhận được (PAUSED), voucher đã nhận vẫn còn; tiếp tục lại được', async () => {
    await setup();
    const { cv } = await claim();
    const p = await request(app).patch(`${BASE}/${camp._id}/pause`).set('Authorization', BOSS).send({ paused: true });
    assert.equal(p.status, 200);
    assert.equal(p.body.data.status, 'PAUSED');
    assert.equal((await request(app).patch(`${BASE}/${camp._id}/pause`).set('Authorization', BOSS).send({ paused: true })).status, 409);
    const cust = await Customer.create({ customerCode: 'KH999999', fullName: 'Mới', phone: '0912345678', pointBalance: 1000, userId: new Types.ObjectId() });
    const r = await request(app).post(`/api/v1/campaigns/${camp._id}/claim`).set('Authorization', customerToken(cust)).set('Idempotency-Key', key());
    assert.equal(r.status, 422);
    assert.equal(r.body.error.details[0].reason, 'PAUSED');
    assert.equal((await CustomerVoucher.findById(cv._id)).status, 'AVAILABLE');
    const list = await request(app).get(`${BASE}?tab=PAUSED`).set('Authorization', BOSS);
    assert.equal(list.body.meta.counts.PAUSED, 1);
    const resume = await request(app).patch(`${BASE}/${camp._id}/pause`).set('Authorization', BOSS).send({ paused: false });
    assert.equal(resume.body.data.status, 'ACTIVE');
    const ok = await request(app).post(`/api/v1/campaigns/${camp._id}/claim`).set('Authorization', customerToken(cust)).set('Idempotency-Key', key());
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
  });

  it('TC-M28-03: đóng chiến dịch ngay → thu hồi N voucher chưa phát, thông báo, khách không nhận thêm', async () => {
    await setup({ total: 10 });
    await claim();
    await claim();
    const r = await request(app).post(`${BASE}/${camp._id}/close`).set('Authorization', BOSS);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.revokedQuantity, 8);
    assert.equal(r.body.data.message, 'Chiến dịch CMP-2026-001 đã được đóng thành công.');
    assert.equal(r.body.data.campaign.status, 'ENDED');
    assert.deepEqual([r.body.data.campaign.kpis.totalQuantity, r.body.data.campaign.kpis.remainingQuantity], [2, 0]);
    assert.equal(await AuditLog.countDocuments({ action: 'CAMPAIGN_CLOSE' }), 1);
    const cust = await Customer.create({ customerCode: 'KH999999', fullName: 'Mới', phone: '0912345678', pointBalance: 1000, userId: new Types.ObjectId() });
    const c2 = await request(app).post(`/api/v1/campaigns/${camp._id}/claim`).set('Authorization', customerToken(cust)).set('Idempotency-Key', key());
    assert.equal(c2.status, 422);
    assert.equal((await request(app).post(`${BASE}/${camp._id}/close`).set('Authorization', BOSS)).status, 409);
  });

  it('TC-M28-14: sửa quy chế – tổng số lượng dưới số đã phát → chặn; hợp lệ → cập nhật tồn kho', async () => {
    await setup({ total: 10 });
    for (let i = 0; i < 4; i += 1) await claim();
    const rules = (b) => request(app).patch(`${BASE}/${camp._id}/rules`).set('Authorization', BOSS).send(b);
    const bad = await rules({ totalQuantity: 3 });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.details[0].reason, 'BELOW_CLAIMED');
    assert.match(bad.body.error.details[0].message, /không được nhỏ hơn số đã phát \(4\)/);
    const ok = await rules({ totalQuantity: 4, maxClaimsPerCustomer: 2, description: 'Mỗi khách tối đa 2 voucher' });
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.body.data.kpis.totalQuantity, ok.body.data.kpis.remainingQuantity, ok.body.data.maxClaimsPerCustomer], [4, 0, 2]);
    assert.equal(ok.body.data.status, 'SOLD_OUT');
    assert.equal((await rules({ maxClaimsPerCustomer: 0 })).status, 400);
  });

  it('TC-M28-05: người nhận – tìm theo tên / SĐT / mã voucher; lọc trạng thái; phân trang đúng tổng', async () => {
    await setup({ total: 20 });
    await claim({ name: 'Nguyễn Văn Minh', phone: '0903456882' });
    const { cv: lhn } = await claim({ name: 'Lê Hoàng Nam', status: 'REDEEMED' });
    await claim({ name: 'Trần Tuấn Hưng', status: 'LOCKED' });
    await claim({ name: 'Phạm Quỳnh Chi', status: 'CANCELLED' });
    await claim({ name: 'Vũ Đức Mạnh', at: new Date(Date.now() - 20 * DAY), expiresIn: 14 * DAY }); // hết hạn
    const names = async (qs) => (await get(`/vouchers${qs}`)).body.data.map((r) => r.customer.fullName).sort();
    assert.deepEqual(await names('?q=nguyen van minh'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names('?q=0903456'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names(`?q=${encodeURIComponent(`#${lhn.voucherCode}`)}`), ['Lê Hoàng Nam']);
    assert.deepEqual(await names('?status=AVAILABLE'), ['Nguyễn Văn Minh']);
    assert.deepEqual(await names('?status=REDEEMED'), ['Lê Hoàng Nam']);
    assert.deepEqual(await names('?status=LOCKED'), ['Trần Tuấn Hưng']);
    assert.deepEqual(await names('?status=CANCELLED'), ['Phạm Quỳnh Chi']);
    assert.deepEqual(await names('?status=EXPIRED'), ['Vũ Đức Mạnh']);
    const page = await get('/vouchers?limit=2&page=3');
    assert.equal(page.body.meta.total, 5);
    assert.equal(page.body.data.length, 1);
    assert.deepEqual(page.body.meta.counts, { all: 5, AVAILABLE: 1, REDEEMED: 1, LOCKED: 1, CANCELLED: 1, EXPIRED: 1 });
    const row = (await get('/vouchers?q=Minh')).body.data[0];
    assert.equal(row.customer.phone, '0903456882'); // Boss xem đủ SĐT
    assert.equal(row.usedInvoice, null);
    assert.equal(row.canLock, true);
  });

  it('TC-M28-06: khóa không chọn lý do → 400; lý do khác thiếu ghi chú → 400', async () => {
    await setup();
    const { cv } = await claim();
    const r = await lock(cv._id, { refundPoints: true });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.details[0].field, 'body.reasonType');
    const r2 = await lock(cv._id, { reasonType: 'OTHER', note: 'ab' });
    assert.equal(r2.body.error.details[0].field, 'body.note');
    assert.equal((await CustomerVoucher.findById(cv._id)).status, 'AVAILABLE');
  });

  it('TC-M28-07: khóa có hoàn điểm → CANCELLED, khách +N điểm (REDEEM_REFUND), thông báo; không mở khóa lại được', async () => {
    await setup();
    const userId = (await User.create({ fullName: 'Khách', email: 'k@gmail.com', role: 'CUSTOMER', status: 'ACTIVE' }))._id;
    const { c, cv } = await claim({ userId });
    const r = await lock(cv._id, { reasonType: 'CUSTOMER_REQUEST', note: 'Khách yêu cầu', refundPoints: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.message, `Đã khóa thành công voucher ${cv.voucherCode} và hoàn 200 điểm cho khách.`);
    assert.equal(r.body.data.status, 'CANCELLED');
    assert.equal((await Customer.findById(c._id)).pointBalance, 300);
    const tx = await PointTransaction.findOne({ customerId: c._id });
    assert.deepEqual([tx.type, tx.points, tx.balanceBefore, tx.balanceAfter], ['REDEEM_REFUND', 200, 100, 300]);
    // Khách thấy voucher "Đã hủy" ở M11
    const my = await request(app).get('/api/v1/vouchers/my').set('Authorization', `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id, userId })}`);
    assert.equal(my.body.data[0].status, 'CANCELLED');
    const un = await request(app).post(`${BASE}/${camp._id}/vouchers/${cv._id}/unlock`).set('Authorization', BOSS);
    assert.equal(un.status, 409);
    assert.equal(un.body.error.details[0].reason, 'NOT_LOCKED');
  });

  it('TC-M28-08/10: khóa không hoàn → LOCKED, không hoàn điểm; dòng hiện người khóa + lý do; mở khóa → Chưa sử dụng', async () => {
    await setup();
    const { c, cv } = await claim();
    const r = await lock(cv._id, { reasonType: 'FRAUD', note: 'Gian lận đa nick' });
    assert.equal(r.body.data.status, 'LOCKED');
    assert.equal(r.body.data.refundedPoints, 0);
    assert.equal((await Customer.findById(c._id)).pointBalance, 100);
    assert.equal(await PointTransaction.countDocuments(), 0);
    const row = (await get('/vouchers?status=LOCKED')).body.data[0];
    assert.equal(row.lock.byName, 'Trần Hoàng Long');
    assert.equal(row.lock.reasonLabel, 'Phát hiện gian lận đa tài khoản');
    assert.equal(row.lock.note, 'Gian lận đa nick');
    assert.equal(row.canUnlock, true);
    const un = await request(app).post(`${BASE}/${camp._id}/vouchers/${cv._id}/unlock`).set('Authorization', BOSS);
    assert.equal(un.body.data.status, 'AVAILABLE');
    const after = (await get('/vouchers')).body.data[0];
    assert.equal(after.status, 'AVAILABLE');
    assert.deepEqual(after.lockHistory.map((h) => h.action), ['LOCK', 'UNLOCK']);
    assert.equal(after.lockHistory[0].byName, 'Trần Hoàng Long');
  });

  it('mở khóa voucher đã quá hạn → về Hết hạn', async () => {
    await setup();
    const { cv } = await claim();
    await lock(cv._id, { reasonType: 'FRAUD' });
    await CustomerVoucher.updateOne({ _id: cv._id }, { expiresAt: new Date(Date.now() - 1000) });
    const un = await request(app).post(`${BASE}/${camp._id}/vouchers/${cv._id}/unlock`).set('Authorization', BOSS);
    assert.equal(un.body.data.status, 'EXPIRED');
  });

  it('TC-M28-09: khóa voucher đã sử dụng → 409 ALREADY_USED; voucher của chiến dịch khác → 404', async () => {
    await setup();
    const { cv } = await claim({ status: 'REDEEMED' });
    const r = await lock(cv._id, { reasonType: 'FRAUD' });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.details[0].reason, 'ALREADY_USED');
    const other = await CustomerVoucher.create({ voucherCode: 'X1', customerId: new Types.ObjectId(), voucherId: tpl._id, campaignId: new Types.ObjectId(), issuedAt: new Date(), expiresAt: new Date(Date.now() + DAY) });
    assert.equal((await lock(other._id, { reasonType: 'FRAUD' })).status, 404);
  });

  // Voucher đang giữ cho hóa đơn chưa thanh toán (RESERVED): nếu khóa/hủy được thì khách vừa được hoàn điểm
  // vừa được giảm giá khi hóa đơn thanh toán
  const pendingInvoiceOf = (c) =>
    Invoice.create({ invoiceCode: 'HD-20261220-0001', customerId: c._id, items: [{ name: 'Bia', category: 'DRINK', quantity: 2, unitPrice: 100000, lineAmount: 200000, isPointEligible: true }], subtotal: 200000, totalAmount: 200000 });
  const applyVoucher = (inv, code) => request(app).post(`/api/v1/invoices/${inv._id}/vouchers`).set('Authorization', BOSS).set('Idempotency-Key', key()).send({ code });
  const pay = (inv) => request(app).post(`/api/v1/invoices/${inv._id}/pay`).set('Authorization', BOSS).set('Idempotency-Key', key()).send({ paymentMethod: 'CASH' });

  it('khóa / hủy voucher đang giữ cho hóa đơn → 409 VOUCHER_RESERVED, không hoàn điểm, voucher vẫn giữ', async () => {
    await setup();
    const { c, cv } = await claim();
    const inv = await pendingInvoiceOf(c);
    assert.equal((await applyVoucher(inv, cv.voucherCode)).status, 200);

    for (const refundPoints of [true, false]) {
      const r = await lock(cv._id, { reasonType: 'FRAUD', refundPoints });
      assert.equal(r.status, 409);
      assert.equal(r.body.error.details[0].reason, 'VOUCHER_RESERVED');
      assert.equal(r.body.error.details[0].invoiceCode, 'HD-20261220-0001');
    }
    assert.equal((await CustomerVoucher.findById(cv._id)).status, 'RESERVED');
    assert.equal((await Customer.findById(c._id)).pointBalance, 100);
    assert.equal(await PointTransaction.countDocuments({ customerId: c._id }), 0);
  });

  it('thanh toán khi voucher trên hóa đơn không còn được giữ → 409, hóa đơn vẫn chờ thanh toán', async () => {
    await setup();
    const { c, cv } = await claim();
    const inv = await pendingInvoiceOf(c);
    assert.equal((await applyVoucher(inv, cv.voucherCode)).status, 200);
    // Voucher bị đổi trạng thái ngoài luồng hóa đơn (dữ liệu cũ / sửa tay)
    await CustomerVoucher.updateOne({ _id: cv._id }, { $set: { status: 'CANCELLED' } });

    const r = await pay(inv);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.details[0].reason, 'VOUCHER_NOT_RESERVED');
    assert.equal((await Invoice.findById(inv._id)).status, 'PENDING');
    assert.equal((await CustomerVoucher.findById(cv._id)).status, 'CANCELLED');
  });

  it('TC-M28-12: xuất Excel người nhận + log lượt nhận đúng dữ liệu', async () => {
    await setup();
    await claim({ name: 'Nguyễn Văn Minh', at: new Date('2026-06-01T07:15:00Z') });
    await claim({ name: 'Lê Hoàng Nam', status: 'REDEEMED', at: new Date('2026-06-01T08:00:00Z') });
    const x = await get('/vouchers/export?status=REDEEMED');
    assert.equal(x.status, 200);
    assert.match(x.headers['content-disposition'], /nguoi-nhan-CMP-2026-001\.csv/);
    assert.ok(x.text.startsWith('﻿Mã KH,Họ tên,SĐT,Mã voucher'));
    assert.match(x.text, /Lê Hoàng Nam,.*,PKT50-T\d+,2026-06-01 15:00,Đổi 200 điểm,.*,Đã sử dụng tại POS/);
    assert.doesNotMatch(x.text, /Nguyễn Văn Minh/);
    const log = await get('/claims/export');
    const lines = log.text.trim().split('\n');
    assert.equal(lines.length, 3);
    assert.match(lines[1], /^2026-06-01 14:15,KH\d+,Nguyễn Văn Minh,/);
  });

  it('TC-M28-15: Staff → 403; bản nháp / id lạ → 404', async () => {
    await setup();
    const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
    assert.equal((await request(app).get(`${BASE}/${camp._id}/overview`).set('Authorization', STAFF)).status, 403);
    assert.equal((await request(app).post(`${BASE}/${camp._id}/close`).set('Authorization', STAFF)).status, 403);
    const draft = await Campaign.create({ name: 'Nháp', claimMode: 'FREE', status: 'DRAFT' });
    assert.equal((await request(app).get(`${BASE}/${draft._id}/overview`).set('Authorization', BOSS)).status, 404);
  });
});
