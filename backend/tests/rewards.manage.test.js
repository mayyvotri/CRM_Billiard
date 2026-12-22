import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Customer } from '../src/models/Customer.js';
import { PointConfig } from '../src/models/PointConfig.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { Reward } from '../src/models/Reward.js';
import { RewardRedemption } from '../src/models/RewardRedemption.js';
import { User } from '../src/models/User.js';
import { expireRedemptions } from '../src/services/reward-admin.service.js';
import { setCloudinaryUploaderForTest } from '../src/utils/cloudinary.js';

// M29: quản lý quà tặng & lượt đổi (UC-33..UC-38, UC-59, UC-66)
const BASE = '/api/v1/rewards';
const DAY = 86_400_000;
const key = () => crypto.randomUUID();
let boss;
let staff;
let BOSS;
let STAFF;
let seq = 0;

const body = (x = {}) => ({
  name: '01 Giờ chơi Bida Pocket tiêu chuẩn',
  description: 'Áp dụng bàn Pocket 09:00–18:00',
  category: 'TABLE_TIME',
  requiredPoints: 450,
  quantity: 50,
  pickupDays: 30,
  autoRefundOnExpiry: true,
  redeemLimit: null,
  visible: true,
  ...x,
});
// PUT không nhận quantity (tồn kho đổi qua "Nhập thêm kho")
const editBody = (x = {}) => {
  const { quantity: _q, ...rest } = body(x);
  return rest;
};
const mkReward = (x = {}) => Reward.create({ name: 'Quà', requiredPoints: 100, quantity: 10, remainingQuantity: 10, category: 'DRINK', status: 'ACTIVE', ...x });
async function customer(x = {}) {
  seq += 1;
  const userId = (await User.create({ fullName: `Khách ${seq}`, email: `k${seq}@gmail.com`, role: 'CUSTOMER', status: 'ACTIVE' }))._id;
  return Customer.create({ customerCode: `KH${String(seq).padStart(6, '0')}`, fullName: `Khách ${seq}`, phone: `09${40000000 + seq}`, pointBalance: 1000, userId, ...x });
}
const cToken = (c) => `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id, userId: c.userId })}`;
// Khách đổi qua API thật (M13)
async function redeem(c, r) {
  const res = await request(app).post(`${BASE}/${r._id}/redeem`).set('Authorization', cToken(c)).set('Idempotency-Key', key());
  return res;
}
const list = (qs = '') => request(app).get(`${BASE}/manage${qs}`).set('Authorization', BOSS);
const fields = (res) => res.body.error.details.map((d) => d.field).sort();
// Ảnh PNG 1x1 hợp lệ
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('M29 – Quản lý quà tặng & lượt đổi', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Trần Hoàng Long', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE' });
    staff = await User.create({ fullName: 'T.Khoa', email: 'khoa@gmail.com', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
    STAFF = `Bearer ${signToken({ role: 'STAFF', userId: staff._id })}`;
  });
  afterEach(() => setCloudinaryUploaderForTest(null));

  it('TC-M29-03: tạo quà đủ thông tin, bật hiển thị → hiện ở M13; tắt hiển thị → không hiện; audit', async () => {
    const r = await request(app).post(`${BASE}/manage`).set('Authorization', BOSS).send(body());
    assert.equal(r.status, 201);
    const d = r.body.data;
    assert.deepEqual([d.quantity, d.remainingQuantity, d.visible, d.stockStatus, d.categoryLabel, d.canDelete], [50, 50, true, 'VISIBLE', 'Giờ chơi Bida', true]);
    assert.equal(await AuditLog.countDocuments({ action: 'REWARD_CREATE' }), 1);
    const hidden = await request(app).post(`${BASE}/manage`).set('Authorization', BOSS).send(body({ name: 'Quà ẩn', visible: false }));
    assert.equal(hidden.body.data.stockStatus, 'HIDDEN');
    const c = await customer();
    const m13 = await request(app).get(BASE).set('Authorization', cToken(c));
    assert.deepEqual(m13.body.data.map((x) => x.name), ['01 Giờ chơi Bida Pocket tiêu chuẩn']);
  });

  it('TC-M29-04: thiếu tên / số điểm; số điểm ≤ 0; tồn kho âm; hạn nhận ≤ 0 → 400', async () => {
    const post = (b) => request(app).post(`${BASE}/manage`).set('Authorization', BOSS).send(b);
    assert.deepEqual(fields(await post({ quantity: 1, pickupDays: 7 })), ['body.name', 'body.requiredPoints']);
    assert.deepEqual(fields(await post(body({ requiredPoints: 0 }))), ['body.requiredPoints']);
    assert.deepEqual(fields(await post(body({ quantity: -1 }))), ['body.quantity']);
    assert.deepEqual(fields(await post(body({ pickupDays: 0 }))), ['body.pickupDays']);
    assert.deepEqual(fields(await post(body({ imageUrl: 'http://x.com/a.png' }))), ['body.imageUrl']);
    assert.equal(await Reward.countDocuments(), 0);
  });

  it('TC-M29-05: ảnh > 3MB hoặc không phải JPG/PNG/WEBP → từ chối; ảnh hợp lệ → URL Cloudinary', async () => {
    let uploaded = 0;
    setCloudinaryUploaderForTest(async () => {
      uploaded += 1;
      return { url: 'https://res.cloudinary.com/demo/image/upload/v1/diem-hen-crm/rewards/a.png', publicId: 'diem-hen-crm/rewards/a' };
    });
    const up = (dataUrl) => request(app).post(`${BASE}/manage/images`).set('Authorization', BOSS).send({ dataUrl });
    const ok = await up(PNG);
    assert.equal(ok.status, 201);
    assert.match(ok.body.data.url, /^https:\/\/res\.cloudinary\.com\//);
    const gif = await up('data:image/gif;base64,R0lGODlhAQABAAAAACw=');
    assert.equal(gif.status, 400);
    assert.equal(gif.body.error.details[0].message, 'Chỉ nhận ảnh JPG, PNG hoặc WEBP');
    // Khai báo PNG nhưng nội dung không phải ảnh
    const fake = await up(`data:image/png;base64,${Buffer.from('hello world, not an image').toString('base64')}`);
    assert.equal(fake.body.error.details[0].message, 'Tệp không phải ảnh JPG, PNG hoặc WEBP');
    // > 3MB (vượt giới hạn 1mb chung nhưng route ảnh nhận tới 5mb)
    const big = Buffer.alloc(3 * 1024 * 1024 + 10);
    big[0] = 0xff;
    big[1] = 0xd8;
    const tooBig = await up(`data:image/jpeg;base64,${big.toString('base64')}`);
    assert.equal(tooBig.status, 400);
    assert.equal(tooBig.body.error.details[0].message.includes('3MB'), true);
    assert.equal(uploaded, 1);
  });

  it('TC-M29-01/02/06: KPI (quà hiển thị, lượt đổi tháng, chờ nhận) + giá trị điểm; lọc danh mục, trạng thái kho, tìm', async () => {
    await PointConfig.create({ name: 'Cấu hình', conversionAmount: 10000, pointsPerUnit: 1, pointValue: 100, startAt: new Date(Date.now() - DAY), status: 'ACTIVE' });
    const a = await mkReward({ name: 'Cà phê muối', category: 'DRINK', quantity: 100, remainingQuantity: 88 });
    await mkReward({ name: 'Găng tay Predator', category: 'ACCESSORY', quantity: 20, remainingQuantity: 3 }); // sắp hết
    await mkReward({ name: 'Bao gậy Limited', category: 'ACCESSORY', quantity: 5, remainingQuantity: 0 }); // hết hàng
    await mkReward({ name: 'Bia ẩn', category: 'DRINK', status: 'INACTIVE' });
    // 2 khách khác nhau (1 khách không giữ trùng quà chưa nhận)
    await redeem(await customer(), a);
    await redeem(await customer(), a);
    const res = await list();
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.meta.kpis, { visibleCount: 3, totalStock: 89, monthRedemptions: 2, monthPoints: 200, monthPointsValue: 20000, pendingCount: 2, urgentPendingCount: 0 });
    assert.equal(res.body.meta.pointValue, 100);
    const names = async (qs) => (await list(qs)).body.data.map((r) => r.name).sort();
    assert.deepEqual(await names('?category=ACCESSORY'), ['Bao gậy Limited', 'Găng tay Predator']);
    assert.deepEqual(await names('?stock=LOW_STOCK'), ['Găng tay Predator']);
    assert.deepEqual(await names('?stock=OUT_OF_STOCK'), ['Bao gậy Limited']);
    assert.deepEqual(await names('?stock=HIDDEN'), ['Bia ẩn']);
    assert.deepEqual(await names('?stock=VISIBLE'), ['Cà phê muối']);
    assert.deepEqual(await names('?q=cà phê'), ['Cà phê muối']);
  });

  it('TC-M29-07: tắt hiển thị → biến mất khỏi M13, lượt đổi cũ vẫn còn; sửa thông tin quà', async () => {
    const r = await mkReward({ name: 'Cà phê muối' });
    const c = await customer();
    await redeem(c, r);
    const off = await request(app).patch(`${BASE}/manage/${r._id}/visibility`).set('Authorization', BOSS).send({ visible: false });
    assert.equal(off.body.data.stockStatus, 'HIDDEN');
    assert.equal((await request(app).get(BASE).set('Authorization', cToken(c))).body.data.length, 0);
    assert.equal((await RewardRedemption.findOne()).status, 'PENDING');
    const up = await request(app).put(`${BASE}/manage/${r._id}`).set('Authorization', BOSS).send(editBody({ name: 'Cà phê muối (mới)', requiredPoints: 180, pickupDays: 7, visible: true, category: 'DRINK' }));
    assert.equal(up.status, 200);
    assert.deepEqual([up.body.data.name, up.body.data.requiredPoints, up.body.data.quantity, up.body.data.visible], ['Cà phê muối (mới)', 180, 10, true]);
  });

  it('TC-M29-08: nhập thêm kho cộng đúng; tồn = 0 → Hết hàng; số ≤ 0 → 400', async () => {
    const r = await mkReward({ quantity: 5, remainingQuantity: 0 });
    assert.equal((await list()).body.data[0].stockStatus, 'OUT_OF_STOCK');
    const add = (q) => request(app).post(`${BASE}/manage/${r._id}/restock`).set('Authorization', BOSS).send({ quantity: q });
    assert.equal((await add(0)).status, 400);
    const ok = await add(20);
    assert.deepEqual([ok.body.data.quantity, ok.body.data.remainingQuantity, ok.body.data.stockStatus], [25, 20, 'VISIBLE']);
  });

  it('TC-M29-09: xóa quà đã có lượt đổi → 409 HAS_REDEMPTIONS; chưa có → xóa được', async () => {
    const used = await mkReward();
    await redeem(await customer(), used);
    const r = await request(app).delete(`${BASE}/manage/${used._id}`).set('Authorization', BOSS);
    assert.equal(r.status, 409);
    assert.equal(r.body.error.details[0].reason, 'HAS_REDEMPTIONS');
    assert.equal((await list()).body.data[0].canDelete, false);
    const fresh = await mkReward({ name: 'Mới' });
    assert.equal((await request(app).delete(`${BASE}/manage/${fresh._id}`).set('Authorization', BOSS)).status, 200);
    assert.equal(await Reward.countDocuments(), 1);
  });

  it('TC-M29-10a: không giữ trùng quà – đang giữ quà chưa nhận thì không đổi thêm; nhận / hủy / hết hạn xong thì đổi tiếp', async () => {
    const r = await mkReward();
    const c = await customer();
    assert.equal((await redeem(c, r)).status, 201);
    const second = await redeem(c, r);
    assert.equal(second.status, 422, JSON.stringify(second.body));
    assert.equal(second.body.error.code, 'CLAIM_LIMIT_REACHED');
    assert.equal(second.body.error.details[0].reason, 'HOLDING_UNUSED');
    // Danh sách M13 báo đang giữ, khoá nút đổi
    const m13 = (await request(app).get(BASE).set('Authorization', cToken(c))).body.data[0];
    assert.deepEqual([m13.myUsage.holding, m13.blockedReason, m13.canRedeem, m13.redeemLimit], [true, 'HOLDING_UNUSED', false, null]);
    // Khách khác vẫn đổi được
    assert.equal((await redeem(await customer(), r)).status, 201);

    // Nhân viên trao quà → khách đổi tiếp được (không giới hạn số lần)
    await RewardRedemption.updateOne({ customerId: c._id }, { status: 'COMPLETED', verifiedAt: new Date() });
    assert.equal((await redeem(c, r)).status, 201);
    // Hủy → đổi tiếp được
    await RewardRedemption.updateOne({ customerId: c._id, status: 'PENDING' }, { status: 'CANCELLED' });
    assert.equal((await redeem(c, r)).status, 201);
    // Quá hạn nhận (job chưa chạy) → coi như hết hạn, đổi tiếp được
    await RewardRedemption.updateOne({ customerId: c._id, status: 'PENDING' }, { pickupDeadline: new Date(Date.now() - 1000) });
    assert.equal((await redeem(c, r)).status, 201);
  });

  it('TC-M29-10b: giới hạn N lần / chu kỳ – 2 lần/tháng: lần 3 bị chặn; lượt hủy không tính', async () => {
    const r = await mkReward({ limitCount: 2, limitPeriod: 'MONTH' });
    const c = await customer();
    const handOver = () => RewardRedemption.updateMany({ customerId: c._id, status: 'PENDING' }, { status: 'COMPLETED' });
    assert.equal((await redeem(c, r)).status, 201);
    await handOver();
    let m13 = (await request(app).get(BASE).set('Authorization', cToken(c))).body.data[0];
    assert.deepEqual([m13.redeemLimit, m13.myUsage.used, m13.canRedeem], [{ count: 2, period: 'MONTH' }, 1, true]);
    assert.equal((await redeem(c, r)).status, 201);
    await handOver();
    const third = await redeem(c, r);
    assert.equal(third.status, 422);
    assert.deepEqual(third.body.error.details[0], { field: 'reward', message: 'Đã đổi 2/2 lần trong tháng này', reason: 'PERIOD_LIMIT', limit: 2, period: 'MONTH', used: 2 });
    m13 = (await request(app).get(BASE).set('Authorization', cToken(c))).body.data[0];
    assert.deepEqual([m13.blockedReason, m13.canRedeem], ['PERIOD_LIMIT', false]);
    // Lượt tháng trước không tính vào tháng này
    await RewardRedemption.collection.updateOne({ customerId: c._id }, { $set: { createdAt: new Date(Date.now() - 40 * 24 * 3600_000) } });
    assert.equal((await redeem(c, r)).status, 201);
  });

  it('TC-M29-10c: 1 lần/ngày; đổi đồng thời 2 lượt cùng quà → chỉ 1 lượt thành công', async () => {
    const r = await mkReward({ limitCount: 1, limitPeriod: 'DAY' });
    const c = await customer();
    const results = await Promise.all([redeem(c, r), redeem(c, r)]);
    assert.deepEqual(results.map((x) => x.status).sort(), [201, 422]);
    assert.equal(await RewardRedemption.countDocuments({ customerId: c._id }), 1);
    assert.equal((await Customer.findById(c._id)).pointBalance, 900);
  });

  it('periodStartOf: mốc ngày / tuần (thứ Hai) / tháng theo giờ VN', async () => {
    const { periodStartOf } = await import('../src/services/reward.service.js');
    // 2026-11-25 (thứ Tư) 01:30 giờ VN = 2026-11-24T18:30Z
    const now = new Date('2026-11-24T18:30:00.000Z');
    assert.equal(periodStartOf('DAY', now).toISOString(), '2026-11-24T17:00:00.000Z');
    assert.equal(periodStartOf('WEEK', now).toISOString(), '2026-11-22T17:00:00.000Z');
    assert.equal(periodStartOf('MONTH', now).toISOString(), '2026-10-31T17:00:00.000Z');
    // Chủ nhật 2026-11-29 23:00 VN → tuần bắt đầu thứ Hai 23/11
    assert.equal(periodStartOf('WEEK', new Date('2026-11-29T16:00:00.000Z')).toISOString(), '2026-11-22T17:00:00.000Z');
  });

  it('Boss tạo / sửa giới hạn: redeemLimit {count, period} hoặc null; sai giá trị → 400', async () => {
    const created = await request(app).post(`${BASE}/manage`).set('Authorization', BOSS).send(body({ redeemLimit: { count: 2, period: 'MONTH' } }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(created.body.data.redeemLimit, { count: 2, period: 'MONTH' });
    const id = created.body.data.id;
    const put = (x) => request(app).put(`${BASE}/manage/${id}`).set('Authorization', BOSS).send(editBody(x));
    assert.deepEqual((await put({ redeemLimit: { count: 1, period: 'WEEK' } })).body.data.redeemLimit, { count: 1, period: 'WEEK' });
    assert.equal((await put({ redeemLimit: null })).body.data.redeemLimit, null);
    assert.equal((await Reward.findById(id)).limitCount, null);
    assert.deepEqual(fields(await put({ redeemLimit: { count: 0, period: 'MONTH' } })), ['body.redeemLimit.count']);
    assert.deepEqual(fields(await put({ redeemLimit: { count: 1, period: 'YEAR' } })), ['body.redeemLimit.period']);
    const audit = await AuditLog.findOne({ action: 'REWARD_UPDATE' }).sort({ createdAt: 1 }).lean();
    assert.deepEqual([audit.before.redeemLimit, audit.after.redeemLimit], [{ count: 2, period: 'MONTH' }, { count: 1, period: 'WEEK' }]);
  });

  it('TC-M29-11/12: bảng lượt đổi (mã RED, khách, quà, hạn nhận, trạng thái); trao quà → COMPLETED + nhân viên; Staff trao được', async () => {
    const r = await mkReward({ name: 'Găng tay', pickupDays: 7 });
    const c = await customer();
    const red = (await redeem(c, r)).body.data.redemption;
    const res = await request(app).get(`${BASE}/redemptions`).set('Authorization', STAFF);
    assert.equal(res.status, 200);
    const row = res.body.data[0];
    assert.match(row.redemptionCode, /^RED-\d{4}-00001$/);
    assert.deepEqual([row.customer.fullName, row.reward.name, row.status, row.pointsUsed, row.canVerify], [c.fullName, 'Găng tay', 'PENDING', 100, true]);
    assert.match(row.customer.phone, /\*\*\*/); // Staff không xem đủ SĐT
    assert.deepEqual(res.body.meta.counts, { all: 1, PENDING: 1, COMPLETED: 0, CANCELLED: 0, EXPIRED: 0 });
    // Quét QR: tra theo mã
    const found = await request(app).get(`${BASE}/redemptions/by-code/${encodeURIComponent(`#${red.redemptionCode.toLowerCase()}`)}`).set('Authorization', STAFF);
    assert.equal(found.body.data.id, red.id);
    const v = await request(app).post(`${BASE}/redemptions/${red.id}/verify`).set('Authorization', STAFF);
    assert.equal(v.status, 200);
    assert.deepEqual([v.body.data.status, v.body.data.verifiedByName], ['COMPLETED', 'T.Khoa']);
    assert.ok(v.body.data.verifiedAt);
    assert.equal((await request(app).post(`${BASE}/redemptions/${red.id}/verify`).set('Authorization', STAFF)).status, 409);
  });

  it('TC-M29-13/14: hủy & hoàn → CANCELLED, khách +N điểm, kho +1; hủy lượt đã trao → 409; lý do < 5 → 400', async () => {
    const r = await mkReward({ quantity: 10, remainingQuantity: 10 });
    const c = await customer();
    const red = (await redeem(c, r)).body.data.redemption;
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 9);
    const cancel = (id, reason, token = BOSS) => request(app).post(`${BASE}/redemptions/${id}/cancel`).set('Authorization', token).set('Idempotency-Key', key()).send({ reason });
    assert.equal((await cancel(red.id, 'abc')).status, 400);
    assert.equal((await cancel(red.id, 'Khách đổi ý', STAFF)).status, 403);
    const ok = await cancel(red.id, 'Khách đổi ý không lấy quà');
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.body.data.status, ok.body.data.refundedPoints, ok.body.data.pointBalance, ok.body.data.cancelledByName], ['CANCELLED', 100, 1000, 'Trần Hoàng Long']);
    assert.equal((await Reward.findById(r._id)).remainingQuantity, 10);
    const tx = await PointTransaction.findOne({ type: 'REDEEM_REFUND' });
    assert.deepEqual([tx.points, tx.balanceBefore, tx.balanceAfter], [100, 900, 1000]);
    // Đã trao → không hủy được
    const red2 = (await redeem(c, r)).body.data.redemption;
    await request(app).post(`${BASE}/redemptions/${red2.id}/verify`).set('Authorization', BOSS);
    const bad = await cancel(red2.id, 'Muốn hủy lượt đã trao');
    assert.equal(bad.status, 409);
    assert.equal(bad.body.error.details[0].reason, 'ALREADY_COMPLETED');
  });

  it('TC-M29-15: job hết hạn – quá hạn nhận → EXPIRED, tự hoàn điểm (quà bật), không trả kho; chạy lại không xử lý 2 lần', async () => {
    const auto = await mkReward({ name: 'Tự hoàn', quantity: 5, remainingQuantity: 5 });
    const noRefund = await mkReward({ name: 'Không hoàn', autoRefundOnExpiry: false, quantity: 5, remainingQuantity: 5 });
    const c = await customer();
    const a = (await redeem(c, auto)).body.data.redemption;
    const b = (await redeem(c, noRefund)).body.data.redemption;
    await RewardRedemption.updateMany({}, { pickupDeadline: new Date(Date.now() - 1000) });
    const r1 = await expireRedemptions();
    assert.deepEqual(r1, { expired: 2, refunded: 1 });
    assert.deepEqual(await expireRedemptions(), { expired: 0, refunded: 0 });
    assert.equal((await Customer.findById(c._id)).pointBalance, 900); // 1000 − 100 − 100 + 100
    assert.equal((await Reward.findById(auto._id)).remainingQuantity, 4); // không trả kho
    const rows = (await request(app).get(`${BASE}/redemptions?status=EXPIRED`).set('Authorization', BOSS)).body.data;
    const ra = rows.find((x) => x.id === a.id);
    assert.deepEqual([ra.status, ra.autoProcessed, ra.refundedPoints], ['EXPIRED', true, 100]);
    assert.equal(rows.find((x) => x.id === b.id).refundedPoints, 0);
    // Lượt quá hạn → không trao được
    assert.equal((await request(app).post(`${BASE}/redemptions/${a.id}/verify`).set('Authorization', BOSS)).status, 409);
  });

  it('TC-M29-16: xuất báo cáo đổi quà (CSV) đúng dữ liệu, theo bộ lọc', async () => {
    const r = await mkReward({ name: 'Cà phê muối' });
    const c = await customer();
    const red = (await redeem(c, r)).body.data.redemption;
    await request(app).post(`${BASE}/redemptions/${red.id}/verify`).set('Authorization', STAFF);
    const x = await request(app).get(`${BASE}/redemptions/export?status=COMPLETED`).set('Authorization', BOSS);
    assert.equal(x.status, 200);
    assert.match(x.headers['content-disposition'], /bao-cao-doi-qua-.*\.csv/);
    assert.ok(x.text.startsWith('﻿Mã nhận quà,Mã KH,Khách hàng'));
    assert.match(x.text, new RegExp(`${red.redemptionCode},${c.customerCode},${c.fullName},.*,Cà phê muối,100,.*,Đã trao cho khách,T.Khoa`));
  });

  it('TC-M29-17: Staff không tạo / sửa / xóa quà (403) nhưng xem & trao quà được; khách → 403', async () => {
    const r = await mkReward();
    assert.equal((await request(app).get(`${BASE}/manage`).set('Authorization', STAFF)).status, 403);
    assert.equal((await request(app).post(`${BASE}/manage`).set('Authorization', STAFF).send(body())).status, 403);
    assert.equal((await request(app).delete(`${BASE}/manage/${r._id}`).set('Authorization', STAFF)).status, 403);
    assert.equal((await request(app).post(`${BASE}/manage/images`).set('Authorization', STAFF).send({ dataUrl: PNG })).status, 403);
    assert.equal((await request(app).get(`${BASE}/redemptions`).set('Authorization', STAFF)).status, 200);
    const c = await customer();
    assert.equal((await request(app).get(`${BASE}/redemptions`).set('Authorization', cToken(c))).status, 403);
    assert.equal((await request(app).get(`${BASE}/redemptions/by-code/RED-2026-99999`).set('Authorization', STAFF)).status, 404);
    assert.equal((await request(app).put(`${BASE}/manage/${new Types.ObjectId()}`).set('Authorization', BOSS).send(editBody())).status, 404);
  });
});
