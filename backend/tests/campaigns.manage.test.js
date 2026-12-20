import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Campaign, NO_END_DATE } from '../src/models/Campaign.js';
import { CampaignClaim } from '../src/models/CampaignClaim.js';
import { CampaignVoucher } from '../src/models/CampaignVoucher.js';
import { Customer } from '../src/models/Customer.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Voucher } from '../src/models/Voucher.js';
import { inFlashWindow } from '../src/services/campaign.service.js';

// M26 danh sách chiến dịch + M27 wizard (UC-40, UC-41, UC-42, UC-51)
const BASE = '/api/v1/campaigns/manage';
const BOSS = `Bearer ${signToken({ role: 'BOSS', userId: new Types.ObjectId() })}`;
const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms) => new Date(Date.now() + ms).toISOString();
const key = () => crypto.randomUUID();

let tpl;
const full = (x = {}) => ({
  name: 'Giờ Vàng Mùa Hè 2026',
  description: 'Săn voucher giờ thấp điểm',
  claimMode: 'POINTS',
  pointsRequired: 200,
  voucherId: tpl._id.toString(),
  totalQuantity: 500,
  maxClaimsPerCustomer: 1,
  claimStartAt: at(-HOUR),
  claimEndAt: at(30 * DAY),
  noEndDate: false,
  flashDrop: { enabled: false },
  ...x,
});
const create = (b) => request(app).post(BASE).set('Authorization', BOSS).send(b);
const put = (id, b) => request(app).put(`${BASE}/${id}`).set('Authorization', BOSS).send(b);
const publish = (id) => request(app).post(`${BASE}/${id}/publish`).set('Authorization', BOSS);
const list = (qs = '') => request(app).get(`${BASE}${qs}`).set('Authorization', BOSS);
const fields = (res) => res.body.error.details.map((d) => d.field).sort();
async function published(x = {}) {
  const id = (await create(full(x))).body.data.id;
  const r = await publish(id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
}

describe('M26/M27 – Quản lý chiến dịch', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    tpl = await Voucher.create({ name: 'Giảm 50k Pocket', discountType: 'FIXED', discountValue: 50000, validDurationDays: 30, codePrefix: 'PKT50', status: 'ACTIVE' });
  });

  it('TC-M27-01: đi hết các bước (nháp → lưu → công bố) → chiến dịch Đang mở, có tồn kho, audit', async () => {
    const d = await create({ name: 'Giờ Vàng Mùa Hè 2026' });
    assert.equal(d.status, 201);
    assert.equal(d.body.data.status, 'DRAFT');
    assert.match(d.body.data.code, /^CMP-\d{4}-001$/);
    const id = d.body.data.id;
    const step2 = await put(id, { claimMode: 'POINTS', pointsRequired: 200, voucherId: tpl._id.toString(), totalQuantity: 500, maxClaimsPerCustomer: 1 });
    assert.equal(step2.body.data.voucher.codePrefix, 'PKT50');
    await put(id, { claimStartAt: at(-HOUR), claimEndAt: at(30 * DAY), noEndDate: false, flashDrop: { enabled: true, openTime: '14:00', closeTime: '18:00', weekdays: [1, 2, 3, 4, 5] } });
    const p = await publish(id);
    assert.equal(p.status, 200);
    assert.equal(p.body.data.status, 'ACTIVE');
    assert.deepEqual(p.body.data.flashDrop, { enabled: true, openTime: '14:00', closeTime: '18:00', weekdays: [1, 2, 3, 4, 5] });
    assert.deepEqual([p.body.data.stats.totalQuantity, p.body.data.stats.remainingQuantity], [500, 500]);
    const cv = await CampaignVoucher.findOne({ campaignId: id });
    assert.equal(cv.totalQuantity, 500);
    assert.ok((await Campaign.findById(id)).announceAt);
    assert.equal(await AuditLog.countDocuments({ action: 'CAMPAIGN_PUBLISH' }), 1);
    assert.equal((await publish(id)).status, 409);
  });

  it('TC-M27-02/03: thiếu tên → 400; mã bỏ trống → tự sinh tăng dần; mã trùng → 409', async () => {
    assert.deepEqual(fields(await create({ name: '' })), ['body.name']);
    const a = await create({ name: 'A', code: 'cmp-summer-2026' });
    assert.equal(a.body.data.code, 'CMP-SUMMER-2026');
    const dup = await create({ name: 'B', code: 'CMP-SUMMER-2026' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.details[0].field, 'body.code');
    assert.match((await create({ name: 'C' })).body.data.code, /-001$/);
    assert.match((await create({ name: 'D' })).body.data.code, /-002$/);
    assert.deepEqual(fields(await create({ name: 'E', code: 'a b' })), ['body.code']);
  });

  it('TC-M27-04/05/07/09: công bố thiếu / sai dữ liệu → 400 theo từng trường', async () => {
    const id = (await create({ name: 'Thiếu' })).body.data.id;
    const r = await publish(id);
    assert.equal(r.status, 400);
    // hạn mức mỗi khách mặc định 1 nên không thiếu
    assert.deepEqual(fields(r), ['body.claimStartAt', 'body.totalQuantity', 'body.voucherId']);
    // TC-M27-05: tổng số lượng ≤ 0 → lỗi ngay khi lưu bước 2
    assert.deepEqual(fields(await create(full({ totalQuantity: 0 }))), ['body.totalQuantity']);
    const id2 = (await create(full({ pointsRequired: 0, totalQuantity: 10 }))).body.data.id;
    assert.deepEqual(fields(await publish(id2)), ['body.pointsRequired']);
    // FREE: không cần điểm, pointsRequired về 0
    const free = await put(id2, { claimMode: 'FREE' });
    assert.equal(free.body.data.pointsRequired, 0);
    await put(id2, { claimStartAt: at(5 * DAY), claimEndAt: at(DAY) });
    assert.deepEqual(fields(await publish(id2)), ['body.claimEndAt']);
    await put(id2, { claimEndAt: at(10 * DAY), flashDrop: { enabled: true, openTime: '18:00', closeTime: '14:00', weekdays: [] } });
    assert.deepEqual(fields(await publish(id2)), ['body.flashDrop.closeTime', 'body.flashDrop.weekdays']);
    await put(id2, { flashDrop: { enabled: true, openTime: '14:00', closeTime: '18:00', weekdays: [6, 7] } });
    assert.equal((await publish(id2)).status, 200);
  });

  it('TC-M27-08: không thời hạn → claimEndAt null trong API, lưu mốc xa; luôn Đang mở', async () => {
    const d = await published({ noEndDate: true, claimEndAt: null });
    assert.equal(d.noEndDate, true);
    assert.equal(d.claimEndAt, null);
    assert.equal(d.status, 'ACTIVE');
    assert.equal((await Campaign.findById(d.id)).claimEndAt.getTime(), NO_END_DATE.getTime());
  });

  it('TC-M25-08/10, TC-M27-06: mẫu nháp / tạm dừng → không công bố được; chiến dịch đang chạy không ảnh hưởng', async () => {
    const running = await published();
    await Voucher.updateOne({ _id: tpl._id }, { status: 'INACTIVE' });
    const id = (await create(full({ name: 'Mới' }))).body.data.id;
    const r = await publish(id);
    assert.equal(r.status, 400);
    assert.equal(r.body.error.details[0].field, 'body.voucherId');
    assert.equal((await list()).body.data.find((c) => c.id === running.id).status, 'ACTIVE');
  });

  it('TC-M26-01/02: tab đếm đúng; trạng thái tự chuyển theo thời gian và tồn kho', async () => {
    await create({ name: 'Nháp' });
    const active = await published({ name: 'Đang mở' });
    const upcoming = await published({ name: 'Sắp mở', claimStartAt: at(2 * DAY), claimEndAt: at(9 * DAY) });
    const soldOut = await published({ name: 'Hết lượt', totalQuantity: 5 });
    await CampaignVoucher.updateOne({ campaignId: soldOut.id }, { remainingQuantity: 0, claimedQuantity: 5 });
    const ended = await published({ name: 'Kết thúc', claimEndAt: at(HOUR) });
    await Campaign.updateOne({ _id: ended.id }, { claimStartAt: new Date(Date.now() - 10 * DAY), claimEndAt: new Date(Date.now() - DAY) });
    const res = await list();
    assert.deepEqual(res.body.meta.counts, { all: 5, DRAFT: 1, ACTIVE: 1, UPCOMING: 1, SOLD_OUT: 1, ENDED: 1, PAUSED: 0 });
    const status = (id) => res.body.data.find((c) => c.id === id).status;
    assert.deepEqual([status(active.id), status(upcoming.id), status(soldOut.id), status(ended.id)], ['ACTIVE', 'UPCOMING', 'SOLD_OUT', 'ENDED']);
    assert.deepEqual((await list('?tab=UPCOMING')).body.data.map((c) => c.name), ['Sắp mở']);
    // Tới giờ → Đang mở (tính lại theo giờ server)
    await Campaign.updateOne({ _id: upcoming.id }, { claimStartAt: new Date(Date.now() - 1000) });
    assert.equal((await list('?tab=ACTIVE')).body.meta.counts.ACTIVE, 2);
    assert.equal(res.body.meta.kpis.activeCount, 1);
    assert.equal(res.body.meta.kpis.upcomingCount, 1);
  });

  it('TC-M26-03: tìm tên / mã, lọc hình thức, lọc tháng', async () => {
    await published({ name: 'Săn Pocket', claimMode: 'POINTS', claimStartAt: '2027-06-01T00:00:00+07:00', claimEndAt: '2027-06-30T23:59:00+07:00' });
    await published({ name: 'Happy Hour Lounge', claimMode: 'FREE', claimStartAt: '2027-07-01T00:00:00+07:00', claimEndAt: '2027-07-15T00:00:00+07:00' });
    const names = async (qs) => (await list(qs)).body.data.map((c) => c.name).sort();
    assert.deepEqual(await names('?q=pocket'), ['Săn Pocket']);
    assert.deepEqual(await names('?q=cmp-'), ['Happy Hour Lounge', 'Săn Pocket']);
    assert.deepEqual(await names('?claimMode=FREE'), ['Happy Hour Lounge']);
    assert.deepEqual(await names('?month=2027-06'), ['Săn Pocket']);
    assert.deepEqual(await names('?month=2027-08'), []);
    assert.equal((await list('?month=2027-13')).status, 400);
  });

  it('TC-M26-04 / KPI: đã phát a/b, đã dùng c, burn rate, lượt nhận hôm nay', async () => {
    const c = await published({ totalQuantity: 10 });
    await CampaignVoucher.updateOne({ campaignId: c.id }, { claimedQuantity: 4, remainingQuantity: 6 });
    for (let i = 0; i < 4; i += 1) {
      const customerId = new Types.ObjectId();
      await CampaignClaim.create({ campaignId: c.id, customerId, claimSeq: 1, claimedAt: new Date() });
      await CustomerVoucher.create({ voucherCode: `PKT50-T${i}`, customerId, voucherId: tpl._id, campaignId: c.id, status: i < 3 ? 'REDEEMED' : 'AVAILABLE', issuedAt: new Date(), expiresAt: new Date(Date.now() + DAY) });
    }
    const res = await list();
    const s = res.body.data[0].stats;
    assert.deepEqual([s.totalQuantity, s.claimedQuantity, s.claimRate, s.redeemedCount, s.burnRate, s.customerCount], [10, 4, 40, 3, 75, 4]);
    assert.deepEqual(res.body.meta.kpis, { activeCount: 1, upcomingCount: 0, claimsToday: 4, burnRate: 75 });
  });

  it('TC-M26-05: chỉnh sửa – Sắp mở được (đồng bộ tồn kho), Đang mở bị chặn NOT_EDITABLE', async () => {
    const up = await published({ claimStartAt: at(DAY), claimEndAt: at(9 * DAY) });
    assert.equal(up.canEdit, true);
    const ok = await put(up.id, { totalQuantity: 800, name: 'Đổi tên' });
    assert.equal(ok.status, 200);
    assert.equal((await CampaignVoucher.findOne({ campaignId: up.id })).totalQuantity, 800);
    // Sửa sai dữ liệu khi đã công bố → 400
    assert.equal((await put(up.id, { totalQuantity: 0 })).status, 400);
    const act = await published({ name: 'Đang chạy' });
    assert.equal(act.canEdit, false);
    const bad = await put(act.id, { name: 'x' });
    assert.equal(bad.status, 409);
    assert.equal(bad.body.error.details[0].reason, 'NOT_EDITABLE');
  });

  it('TC-M26-06/07: tăng ngân sách → Hết lượt về Đang mở; số ≤ 0 → 400; chiến dịch sắp mở → 409', async () => {
    const c = await published({ totalQuantity: 5 });
    await CampaignVoucher.updateOne({ campaignId: c.id }, { remainingQuantity: 0, claimedQuantity: 5 });
    const add = (id, b) => request(app).post(`${BASE}/${id}/budget`).set('Authorization', BOSS).set('Idempotency-Key', key()).send(b);
    assert.equal((await add(c.id, { quantity: 0 })).status, 400);
    assert.equal((await add(c.id, { quantity: -3 })).status, 400);
    const r = await add(c.id, { quantity: 20 });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.status, 'ACTIVE');
    assert.deepEqual([r.body.data.stats.totalQuantity, r.body.data.stats.remainingQuantity], [25, 20]);
    assert.equal(await AuditLog.countDocuments({ action: 'CAMPAIGN_ADD_BUDGET' }), 1);
    const up = await published({ name: 'Sắp mở', claimStartAt: at(DAY), claimEndAt: at(9 * DAY) });
    assert.equal((await add(up.id, { quantity: 5 })).status, 409);
  });

  it('TC-M26-08: nhân bản → bản nháp mới đủ dữ liệu, mã mới', async () => {
    const src = await published({ flashDrop: { enabled: true, openTime: '20:00', closeTime: '23:30', weekdays: [5, 6, 7] } });
    const r = await request(app).post(`${BASE}/${src.id}/clone`).set('Authorization', BOSS);
    assert.equal(r.status, 201);
    const d = r.body.data;
    assert.equal(d.status, 'DRAFT');
    assert.equal(d.name, 'Giờ Vàng Mùa Hè 2026 (bản sao)');
    assert.notEqual(d.code, src.code);
    assert.deepEqual([d.claimMode, d.pointsRequired, d.voucherId, d.totalQuantity], ['POINTS', 200, tpl._id.toString(), 500]);
    assert.deepEqual(d.flashDrop.weekdays, [5, 6, 7]);
    assert.equal(await CampaignVoucher.countDocuments({ campaignId: d.id }), 0);
  });

  it('TC-M26-10: xuất báo cáo CSV theo bộ lọc', async () => {
    await published({ name: 'Báo cáo A' });
    const r = await request(app).get(`${BASE}/export?claimMode=POINTS`).set('Authorization', BOSS);
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /text\/csv/);
    assert.match(r.headers['content-disposition'], /bao-cao-chien-dich-.*\.csv/);
    assert.ok(r.text.startsWith('﻿Mã chiến dịch,Tên chiến dịch'));
    assert.match(r.text, /Báo cáo A,Đang mở,Đổi bằng điểm,200,Giảm 50k Pocket/);
  });

  it('Flash Drop: ngoài khung giờ → khách không nhận được (CAMPAIGN_NOT_OPEN)', async () => {
    const c = { flashDrop: { enabled: true, openTime: '14:00', closeTime: '18:00', weekdays: [1, 2, 3, 4, 5] } };
    assert.equal(inFlashWindow(c, new Date('2026-11-23T08:00:00Z')), true); // T2 15:00 VN
    assert.equal(inFlashWindow(c, new Date('2026-11-23T11:00:00Z')), false); // T2 18:00 VN (đã đóng)
    assert.equal(inFlashWindow(c, new Date('2026-11-22T08:00:00Z')), false); // CN
    assert.equal(inFlashWindow({ flashDrop: { enabled: false } }, new Date()), true);
    // Qua API claim: tạo chiến dịch chỉ mở vào giờ không phải hiện tại
    const vnHour = new Date(Date.now() + 7 * HOUR).getUTCHours();
    const open = String((vnHour + 2) % 22).padStart(2, '0');
    const camp = await published({ claimMode: 'FREE', flashDrop: { enabled: true, openTime: `${open}:00`, closeTime: `${open}:30`, weekdays: [1, 2, 3, 4, 5, 6, 7] } });
    const cust = await Customer.create({ customerCode: 'KH000001', fullName: 'Khách', phone: '0912345678', userId: new Types.ObjectId() });
    const token = `Bearer ${signToken({ role: 'CUSTOMER', customerId: cust._id, userId: cust.userId })}`;
    const r = await request(app).post(`/api/v1/campaigns/${camp.id}/claim`).set('Authorization', token).set('Idempotency-Key', key());
    assert.equal(r.status, 422, JSON.stringify(r.body));
    assert.equal(r.body.error.code, 'CAMPAIGN_NOT_OPEN');
    assert.equal(r.body.error.details[0].reason, 'OUTSIDE_FLASH_WINDOW');
  });

  it('TC-M26-11 / TC-M27-16: Staff → 403; 404 id không tồn tại', async () => {
    assert.equal((await request(app).get(BASE).set('Authorization', STAFF)).status, 403);
    assert.equal((await request(app).post(BASE).set('Authorization', STAFF).send({ name: 'x' })).status, 403);
    assert.equal((await request(app).get(`${BASE}/${new Types.ObjectId()}`).set('Authorization', BOSS)).status, 404);
  });
});
