import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { CampaignVoucher } from '../src/models/CampaignVoucher.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Voucher } from '../src/models/Voucher.js';

// M25: mẫu voucher (UC-39)
const BASE = '/api/v1/vouchers/templates';
const BOSS = `Bearer ${signToken({ role: 'BOSS', userId: new Types.ObjectId() })}`;
const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
const body = (x = {}) => ({
  name: 'Voucher Giảm 50k Giờ Chơi Pocket',
  discountType: 'FIXED',
  discountValue: 50000,
  minInvoiceAmount: 150000,
  applicableCategories: ['TABLE_POCKET'],
  applicableAreas: ['POCKET'],
  validDurationDays: 14,
  codePrefix: 'PKT50',
  ...x,
});
const post = (b, token = BOSS) => request(app).post(BASE).set('Authorization', token).send(b);
const get = (qs = '') => request(app).get(`${BASE}${qs}`).set('Authorization', BOSS);
const fields = (res) => res.body.error.details.map((d) => d.field).sort();
const mk = (x = {}) => Voucher.create({ name: 'Mẫu', discountType: 'FIXED', discountValue: 10000, validDurationDays: 7, status: 'ACTIVE', ...x });

describe('M25 – Mẫu voucher', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('TC-M25-09/08: Lưu & Kích hoạt → ACTIVE; Lưu nháp → DRAFT; audit; chuẩn hoá tiền tố in hoa', async () => {
    const a = await post(body({ status: 'ACTIVE', codePrefix: 'pkt50' }));
    assert.equal(a.status, 201);
    assert.equal(a.body.data.status, 'ACTIVE');
    assert.equal(a.body.data.codePrefix, 'PKT50');
    assert.equal(a.body.data.maxDiscountAmount, null);
    assert.equal(a.body.data.locked, false);
    const d = await post(body({ name: 'Nháp', codePrefix: 'DRF10' }));
    assert.equal(d.body.data.status, 'DRAFT');
    assert.equal(await AuditLog.countDocuments({ action: 'VOUCHER_TEMPLATE_CREATE' }), 2);
    // TC-M27-06: chỉ mẫu đang bật khi lọc status=ACTIVE
    const act = await get('?status=ACTIVE');
    assert.deepEqual(act.body.data.map((t) => t.name), ['Voucher Giảm 50k Giờ Chơi Pocket']);
  });

  it('loại bàn áp dụng: lưu và trả về; phải khớp khu vực; không gửi → rỗng', async () => {
    const a = await post(body({ applicableAreas: ['CARAM'], applicableCategories: [], tableTypes: ['CAROM3'], codePrefix: 'BC3' }));
    assert.equal(a.status, 201);
    assert.deepEqual(a.body.data.tableTypes, ['CAROM3']);
    assert.deepEqual((await post(body())).body.data.tableTypes, []);
    assert.deepEqual(fields(await post(body({ tableTypes: ['LIBRE'], codePrefix: 'X1' }))), ['body.tableTypes']); // bàn líp thuộc Carom, khu đang chọn là Pocket
    assert.deepEqual(fields(await post(body({ tableTypes: ['SNOOKER'], codePrefix: 'X2' }))), ['body.tableTypes.0']);
  });

  it('TC-M25-03: PERCENT bắt buộc "Giảm tối đa"; FIXED không được có trần', async () => {
    const p1 = await post(body({ discountType: 'PERCENT', discountValue: 20, codePrefix: 'P20' }));
    assert.equal(p1.status, 400);
    assert.deepEqual(fields(p1), ['body.maxDiscountAmount']);
    const p2 = await post(body({ discountType: 'PERCENT', discountValue: 20, maxDiscountAmount: 100000, codePrefix: 'P20' }));
    assert.equal(p2.status, 201);
    const f = await post(body({ maxDiscountAmount: 10000, codePrefix: 'F10' }));
    assert.deepEqual(fields(f), ['body.maxDiscountAmount']);
  });

  it('TC-M25-04/05/06: thiếu tên / giá trị / hóa đơn tối thiểu; % > 100 hoặc ≤ 0; FIXED ≤ 0; tên > 60; thời hạn ≤ 0 → 400', async () => {
    const r1 = await post({ discountType: 'FIXED', validDurationDays: 7 });
    assert.deepEqual(fields(r1), ['body.discountValue', 'body.minInvoiceAmount', 'body.name']);
    assert.deepEqual(fields(await post(body({ discountType: 'PERCENT', discountValue: 101, maxDiscountAmount: 1 }))), ['body.discountValue']);
    assert.deepEqual(fields(await post(body({ discountType: 'PERCENT', discountValue: 0, maxDiscountAmount: 1 }))), ['body.discountValue']);
    assert.deepEqual(fields(await post(body({ discountValue: -5 }))), ['body.discountValue']);
    assert.deepEqual(fields(await post(body({ name: 'x'.repeat(61) }))), ['body.name']);
    assert.deepEqual(fields(await post(body({ validDurationDays: 0 }))), ['body.validDurationDays']);
    assert.deepEqual(fields(await post(body({ codePrefix: 'PK T' }))), ['body.codePrefix']);
    assert.deepEqual(fields(await post(body({ applicableAreas: ['SNOOKER'] }))), ['body.applicableAreas.0']);
    assert.equal(await Voucher.countDocuments(), 0);
  });

  it('TC-M25-07: tiền tố trùng mẫu khác → 409 DUPLICATE; voucher cấp từ mẫu dùng tiền tố', async () => {
    await post(body({ status: 'ACTIVE' }));
    const dup = await post(body({ name: 'Khác', codePrefix: 'pkt50' }));
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'DUPLICATE');
    assert.equal(dup.body.error.details[0].field, 'body.codePrefix');
    const { newVoucherCode } = await import('../src/services/campaign.service.js');
    assert.match(newVoucherCode('PKT50'), /^PKT50-[A-Z2-9]{6}$/);
    assert.match(newVoucherCode(), /^VC[A-Z2-9]{10}$/);
  });

  it('TC-M25-01/02: tab khu vực (mẫu "tất cả khu" có ở mọi tab), tìm tên / tiền tố, sắp xếp', async () => {
    await mk({ name: 'Pocket A', applicableAreas: ['POCKET'], codePrefix: 'PKA', createdAt: new Date('2026-01-01') });
    await mk({ name: 'Pocket B', applicableAreas: ['POCKET', 'CARAM'], codePrefix: 'PKB', createdAt: new Date('2026-02-01') });
    await mk({ name: 'Carom', applicableAreas: ['CARAM'], codePrefix: 'CRM50', createdAt: new Date('2026-03-01') });
    await mk({ name: 'Combo Lounge', applicableAreas: ['LOUNGE'], codePrefix: 'LGE', createdAt: new Date('2026-04-01') });
    await mk({ name: 'Toàn sàn', applicableAreas: [], createdAt: new Date('2026-05-01') });
    const all = await get();
    assert.deepEqual(all.body.meta.counts, { all: 5, POCKET: 3, CARAM: 3, LOUNGE: 2 });
    assert.deepEqual(all.body.data.map((t) => t.name), ['Toàn sàn', 'Combo Lounge', 'Carom', 'Pocket B', 'Pocket A']);
    assert.equal(all.body.meta.activeCount, 5);
    assert.deepEqual((await get('?tab=CARAM&sort=oldest')).body.data.map((t) => t.name), ['Pocket B', 'Carom', 'Toàn sàn']);
    assert.deepEqual((await get('?q=pk')).body.data.map((t) => t.name).sort(), ['Pocket A', 'Pocket B']);
    assert.deepEqual((await get('?q=lounge')).body.data.map((t) => t.name), ['Combo Lounge']);
    const q = await get('?q=crm');
    assert.deepEqual(q.body.meta.counts, { all: 1, POCKET: 0, CARAM: 1, LOUNGE: 0 });
    assert.equal((await get('?tab=SNOOKER')).status, 400);
  });

  it('UC-51: số chiến dịch, số đã cấp, tỷ lệ dùng trên thẻ mẫu', async () => {
    const v = await mk({ codePrefix: 'ST' });
    await CampaignVoucher.create([
      { campaignId: new Types.ObjectId(), voucherId: v._id, totalQuantity: 10, remainingQuantity: 10 },
      { campaignId: new Types.ObjectId(), voucherId: v._id, totalQuantity: 5, remainingQuantity: 5 },
    ]);
    const now = new Date();
    for (const [i, status] of ['AVAILABLE', 'REDEEMED', 'REDEEMED', 'EXPIRED'].entries()) {
      await CustomerVoucher.create({ voucherCode: `T${i}`, customerId: new Types.ObjectId(), voucherId: v._id, status, issuedAt: now, expiresAt: now });
    }
    const t = (await get()).body.data[0];
    assert.deepEqual([t.campaignCount, t.issuedCount, t.redeemedCount, t.usageRate, t.locked], [2, 4, 2, 50, true]);
  });

  it('TC-M25-11: mẫu đã phát → sửa giá trị bị chặn TEMPLATE_LOCKED; sửa tên / mô tả được', async () => {
    const id = (await post(body({ status: 'ACTIVE' }))).body.data.id;
    // Chưa phát: sửa thoải mái
    const ok = await request(app).put(`${BASE}/${id}`).set('Authorization', BOSS).send(body({ discountValue: 60000 }));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.discountValue, 60000);
    await CustomerVoucher.create({ voucherCode: 'PKT50-AAAAAA', customerId: new Types.ObjectId(), voucherId: id, issuedAt: new Date(), expiresAt: new Date() });
    const bad = await request(app).put(`${BASE}/${id}`).set('Authorization', BOSS).send(body({ discountValue: 70000 }));
    assert.equal(bad.status, 409);
    assert.equal(bad.body.error.details[0].reason, 'TEMPLATE_LOCKED');
    assert.deepEqual(bad.body.error.details[0].fields, ['discountValue']);
    const rename = await request(app).put(`${BASE}/${id}`).set('Authorization', BOSS).send(body({ discountValue: 60000, name: 'Tên mới', description: 'Mô tả' }));
    assert.equal(rename.status, 200);
    assert.equal(rename.body.data.name, 'Tên mới');
    assert.equal(await AuditLog.countDocuments({ action: 'VOUCHER_TEMPLATE_UPDATE' }), 2);
  });

  it('nháp → sửa kèm status ACTIVE thì bật; TC-M25-10 tạm dừng / bật lại', async () => {
    const id = (await post(body())).body.data.id;
    const on = await request(app).put(`${BASE}/${id}`).set('Authorization', BOSS).send(body({ status: 'ACTIVE' }));
    assert.equal(on.body.data.status, 'ACTIVE');
    const pause = await request(app).patch(`${BASE}/${id}/status`).set('Authorization', BOSS).send({ action: 'pause' });
    assert.equal(pause.body.data.status, 'INACTIVE');
    assert.equal((await request(app).patch(`${BASE}/${id}/status`).set('Authorization', BOSS).send({ action: 'pause' })).status, 409);
    const act = await request(app).patch(`${BASE}/${id}/status`).set('Authorization', BOSS).send({ action: 'activate' });
    assert.equal(act.body.data.status, 'ACTIVE');
    assert.equal(await AuditLog.countDocuments({ action: 'VOUCHER_TEMPLATE_PAUSE' }), 1);
  });

  it('TC-M25-14: Staff → 403; 404 id không tồn tại', async () => {
    assert.equal((await request(app).get(BASE).set('Authorization', STAFF)).status, 403);
    assert.equal((await post(body(), STAFF)).status, 403);
    assert.equal((await request(app).get(`${BASE}/${new Types.ObjectId()}`).set('Authorization', BOSS)).status, 404);
  });
});
