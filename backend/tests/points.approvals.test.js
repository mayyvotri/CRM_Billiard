import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Customer } from '../src/models/Customer.js';
import { Notification } from '../src/models/Notification.js';
import { PointAdjustmentRequest } from '../src/models/PointAdjustmentRequest.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { User } from '../src/models/User.js';
import { outbox } from '../src/utils/mailer.js';

// M23: duyệt yêu cầu điều chỉnh điểm (UC-30)
const BASE = '/api/v1/points/adjustments';
const key = () => crypto.randomUUID();

let boss;
let boss2;
let staff;
let BOSS;
let BOSS2;
let STAFF_TOKEN;
let seq = 0;
async function setupUsers() {
  boss = await User.create({ fullName: 'Trần Hoàng Long', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE' });
  boss2 = await User.create({ fullName: 'Boss Hai', email: 'boss2@gmail.com', role: 'BOSS', status: 'ACTIVE' });
  staff = await User.create({ fullName: 'Lê Thị Mai', email: 'mai@gmail.com', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE', permissions: ['point.adjust'] });
  BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
  BOSS2 = `Bearer ${signToken({ role: 'BOSS', userId: boss2._id })}`;
  STAFF_TOKEN = `Bearer ${signToken({ role: 'STAFF', userId: staff._id, permissions: ['point.adjust'] })}`;
}
async function customer(extra = {}) {
  seq += 1;
  return Customer.create({ customerCode: `KH${String(seq).padStart(6, '0')}`, fullName: `Khách ${seq}`, phone: `09${String(40000000 + seq)}`, pointBalance: 1000, ...extra });
}
// Staff gửi yêu cầu qua API thật (M20 / M21)
async function staffRequest(c, points, reason = 'Bù điểm lỗi quét QR') {
  const res = await request(app)
    .post(`/api/v1/customers/${c._id}/point-adjustments`)
    .set('Authorization', STAFF_TOKEN)
    .set('Idempotency-Key', key())
    .send({ direction: points > 0 ? 'PLUS' : 'MINUS', points: Math.abs(points), reasonType: 'INCIDENT', reason });
  assert.equal(res.status, 202);
  return res.body.data.request.id;
}
const approve = (id, body = {}, token = BOSS) => request(app).post(`${BASE}/${id}/approve`).set('Authorization', token).set('Idempotency-Key', key()).send(body);
const reject = (id, body, token = BOSS) => request(app).post(`${BASE}/${id}/reject`).set('Authorization', token).send(body);
const lastOtp = () => outbox.at(-1).text.match(/là (\d{6})/)[1];

describe('M23 – Duyệt điều chỉnh điểm', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    outbox.length = 0;
    await setupUsers();
  });

  it('TC-M23-01: yêu cầu Staff gửi xuất hiện ở tab Chờ duyệt với nhân viên, khách, ±điểm, số dư hiện tại → dự kiến, lý do', async () => {
    const c = await customer({ pointBalance: 1050 });
    await staffRequest(c, 200, 'Khách bị lag mạng lúc quét QR');
    const res = await request(app).get(BASE).set('Authorization', BOSS);
    assert.equal(res.status, 200);
    const r = res.body.data[0];
    assert.equal(r.status, 'PENDING_APPROVAL');
    assert.equal(r.points, 200);
    assert.deepEqual(r.requester, { id: staff._id.toString(), fullName: 'Lê Thị Mai', role: 'STAFF' });
    assert.equal(r.customer.customerCode, c.customerCode);
    assert.equal(r.customer.pointBalance, 1050);
    assert.equal(r.projectedBalance, 1250);
    assert.equal(r.reason, 'Khách bị lag mạng lúc quét QR');
    assert.equal(r.reasonLabel, 'Bù sự cố');
    assert.equal(r.requiresOtp, false);
    assert.deepEqual(res.body.meta.counts, { PENDING_APPROVAL: 1, APPROVED: 0, REJECTED: 0 });
    assert.deepEqual(res.body.meta.requesters, [{ id: staff._id.toString(), fullName: 'Lê Thị Mai' }]);
    assert.deepEqual(res.body.meta.thresholds, { otp: 500, smallBatch: 100 });
  });

  it('TC-M23-02: phê duyệt → số dư đổi, ADJUSTMENT (performedBy Staff, approvedBy Boss), tab Đã duyệt, Staff + khách nhận thông báo', async () => {
    const userId = (await User.create({ fullName: 'Khách', email: 'k@gmail.com', role: 'CUSTOMER', status: 'ACTIVE' }))._id;
    const c = await customer({ pointBalance: 1050, userId });
    const id = await staffRequest(c, 200);
    const res = await approve(id);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.pointBalance, 1250);
    assert.equal(res.body.data.request.status, 'APPROVED');
    assert.equal(res.body.data.request.reviewer.fullName, 'Trần Hoàng Long');
    const tx = await PointTransaction.findOne({ customerId: c._id });
    assert.equal(tx.type, 'ADJUSTMENT');
    assert.equal(tx.balanceBefore, 1050);
    assert.equal(tx.balanceAfter, 1250);
    assert.equal(tx.performedBy.toString(), staff._id.toString());
    assert.equal(tx.approvedBy.toString(), boss._id.toString());
    assert.equal((await Notification.findOne({ userId: staff._id, title: 'Yêu cầu điều chỉnh điểm đã được duyệt' })) !== null, true);
    assert.equal((await Notification.findOne({ userId })).title, 'Điều chỉnh cộng điểm');
    assert.equal(await AuditLog.countDocuments({ action: 'POINT_ADJUST_APPROVE' }), 1);
    const tabs = await request(app).get(`${BASE}?status=APPROVED`).set('Authorization', BOSS);
    assert.equal(tabs.body.data.length, 1);
    assert.deepEqual(tabs.body.meta.counts, { PENDING_APPROVAL: 0, APPROVED: 1, REJECTED: 0 });
    // Duyệt lại → 409
    assert.equal((await approve(id)).status, 409);
  });

  it('TC-M23-03/04: từ chối không lý do → 400; có lý do → REJECTED, số dư giữ nguyên, Staff nhận lý do', async () => {
    const c = await customer({ pointBalance: 850 });
    const id = await staffRequest(c, -150);
    const bad = await reject(id, {});
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.details[0].field, 'body.reason');
    const ok = await reject(id, { reason: 'Thiếu chứng từ hủy hóa đơn' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.status, 'REJECTED');
    assert.equal(ok.body.data.reviewNote, 'Thiếu chứng từ hủy hóa đơn');
    assert.equal((await Customer.findById(c._id)).pointBalance, 850);
    assert.equal(await PointTransaction.countDocuments(), 0);
    const n = await Notification.findOne({ userId: staff._id, title: 'Yêu cầu điều chỉnh điểm bị từ chối' });
    assert.match(n.message, /Lý do: Thiếu chứng từ hủy hóa đơn/);
  });

  it('TC-M23-05/06: vượt ngưỡng (≥500) – thiếu OTP / chưa gửi / sai → lỗi; OTP đúng → duyệt; OTP chỉ dùng 1 lần', async () => {
    const c = await customer({ pointBalance: 4520 });
    const id = await staffRequest(c, 1000, 'Thưởng vô địch Mini Tournament');
    const list = await request(app).get(BASE).set('Authorization', BOSS);
    assert.equal(list.body.data[0].requiresOtp, true);
    const noOtp = await approve(id);
    assert.equal(noOtp.status, 400);
    assert.equal(noOtp.body.error.details[0].field, 'body.otp');
    const notSent = await approve(id, { otp: '123456' });
    assert.match(notSent.body.error.details[0].message, /hết hạn hoặc chưa được gửi/);

    const sent = await request(app).post(`${BASE}/${id}/otp`).set('Authorization', BOSS);
    assert.equal(sent.status, 200);
    assert.equal(sent.body.data.sentTo, 'bo***@gmail.com');
    assert.equal(outbox.at(-1).to, 'boss@gmail.com');
    const code = lastOtp();
    const wrong = await approve(id, { otp: code === '000000' ? '111111' : '000000' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error.details[0].message, 'Mã OTP không đúng');
    assert.equal((await Customer.findById(c._id)).pointBalance, 4520);

    const ok = await approve(id, { otp: code });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.pointBalance, 5520);
    // Yêu cầu nhỏ không cần OTP
    const small = await staffRequest(c, 50);
    assert.equal((await request(app).post(`${BASE}/${small}/otp`).set('Authorization', BOSS)).status, 409);
  });

  it('OTP của Boss này không dùng được cho Boss khác', async () => {
    const c = await customer();
    const id = await staffRequest(c, 600);
    await request(app).post(`${BASE}/${id}/otp`).set('Authorization', BOSS);
    const res = await approve(id, { otp: lastOtp() }, BOSS2);
    assert.equal(res.status, 400);
  });

  it('TC-M23-07: duyệt nhanh lô nhỏ chỉ duyệt |điểm| ≤ 100, bỏ qua yêu cầu lớn / trừ quá số dư', async () => {
    const a = await customer({ pointBalance: 100 });
    const id1 = await staffRequest(a, 50);
    const id2 = await staffRequest(a, -100);
    const id3 = await staffRequest(a, 150);
    const res = await request(app).post(`${BASE}/bulk-approve`).set('Authorization', BOSS).set('Idempotency-Key', key());
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.approved.map((x) => x.id).sort(), [id1, id2].sort());
    assert.deepEqual(res.body.data.skipped, [{ id: id3, reason: 'ABOVE_SMALL_BATCH' }]);
    assert.equal((await Customer.findById(a._id)).pointBalance, 50);
    assert.equal((await PointAdjustmentRequest.findById(id3)).status, 'PENDING_APPROVAL');

    // Trừ quá số dư → bỏ qua, vẫn chờ duyệt
    const b = await customer({ pointBalance: 100 }); // đủ điểm lúc gửi, sau đó khách tiêu bớt
    const id4 = await staffRequest(b, -50);
    await Customer.updateOne({ _id: b._id }, { $set: { pointBalance: 10 } });
    const res2 = await request(app).post(`${BASE}/bulk-approve`).set('Authorization', BOSS).set('Idempotency-Key', key());
    assert.deepEqual(res2.body.data.skipped.find((x) => x.id === id4), { id: id4, reason: 'INSUFFICIENT_POINTS' });
  });

  it('TC-M23-08: lọc nhân viên / chiều giảm / khoảng điểm', async () => {
    const c = await customer({ pointBalance: 5000 });
    await staffRequest(c, 50);
    await staffRequest(c, -150);
    await staffRequest(c, 800);
    const staff2 = await User.create({ fullName: 'Võ Nhật Linh', email: 'linh@gmail.com', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    await PointAdjustmentRequest.create({ customerId: c._id, points: 30, reasonType: 'OTHER', reason: 'Bù giờ đợi bàn', requestedBy: staff2._id });
    const pts = async (q) => (await request(app).get(`${BASE}${q}`).set('Authorization', BOSS)).body.data.map((r) => r.points).sort((x, y) => x - y);
    assert.deepEqual(await pts('?direction=MINUS'), [-150]);
    assert.deepEqual(await pts('?direction=PLUS'), [30, 50, 800]);
    assert.deepEqual(await pts(`?requestedBy=${staff2._id}`), [30]);
    assert.deepEqual(await pts('?minPoints=100&maxPoints=500'), [-150]);
    assert.deepEqual(await pts('?minPoints=500'), [800]);
    assert.equal((await request(app).get(`${BASE}?minPoints=9&maxPoints=1`).set('Authorization', BOSS)).status, 400);
  });

  it('TC-M23-10: trừ mà số dư hiện tại nhỏ hơn mức trừ → 422, yêu cầu vẫn chờ duyệt', async () => {
    const c = await customer({ pointBalance: 300 });
    const id = await staffRequest(c, -200);
    await Customer.updateOne({ _id: c._id }, { $set: { pointBalance: 100 } }); // khách đã tiêu điểm trước khi duyệt
    const res = await approve(id);
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'INSUFFICIENT_POINTS');
    assert.equal((await PointAdjustmentRequest.findById(id)).status, 'PENDING_APPROVAL');
    assert.equal(await PointTransaction.countDocuments(), 0);
  });

  it('TC-M23-11: hai Boss duyệt cùng lúc → chỉ cộng 1 lần', async () => {
    const c = await customer({ pointBalance: 1000 });
    const id = await staffRequest(c, 100);
    const results = await Promise.all([approve(id, {}, BOSS), approve(id, {}, BOSS2), approve(id, {}, BOSS)]);
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal((await Customer.findById(c._id)).pointBalance, 1100);
    assert.equal(await PointTransaction.countDocuments(), 1);
  });

  it('TC-M23-12: người gửi tự duyệt / tự từ chối → 409 SELF_APPROVAL', async () => {
    const c = await customer();
    const own = await PointAdjustmentRequest.create({ customerId: c._id, points: 20, reasonType: 'OTHER', reason: 'Tự gửi tự duyệt', requestedBy: boss._id });
    const r1 = await approve(own._id);
    assert.equal(r1.status, 409);
    assert.equal(r1.body.error.details[0].reason, 'SELF_APPROVAL');
    assert.equal((await reject(own._id, { reason: 'Tự từ chối thử' })).status, 409);
    // Boss khác duyệt được
    assert.equal((await approve(own._id, {}, BOSS2)).status, 200);
  });

  it('TC-M23-14: Staff (kể cả có point.adjust) → 403; 404 yêu cầu không tồn tại', async () => {
    assert.equal((await request(app).get(BASE).set('Authorization', STAFF_TOKEN)).status, 403);
    const c = await customer();
    const id = await staffRequest(c, 10);
    assert.equal((await approve(id, {}, STAFF_TOKEN)).status, 403);
    assert.equal((await approve('6740a1f2c3b4d5e6f7a8b9c0')).status, 404);
    const cust = `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id })}`;
    assert.equal((await request(app).get(BASE).set('Authorization', cust)).status, 403);
  });

  it('meta.stats: số duyệt / từ chối, tỷ lệ, tổng cộng / trừ trong tháng', async () => {
    const c = await customer({ pointBalance: 5000 });
    const a = await staffRequest(c, 200);
    const b = await staffRequest(c, -100);
    const d = await staffRequest(c, 70);
    await approve(a);
    await approve(b);
    await reject(d, { reason: 'Không đủ căn cứ' });
    const res = await request(app).get(BASE).set('Authorization', BOSS);
    const s = res.body.meta.stats;
    assert.equal(s.approved, 2);
    assert.equal(s.rejected, 1);
    assert.equal(s.approvalRate, 66.7);
    assert.equal(s.pointsAdded, 200);
    assert.equal(s.pointsDeducted, -100);
    assert.equal(typeof s.avgProcessingMinutes, 'number');
  });
});
