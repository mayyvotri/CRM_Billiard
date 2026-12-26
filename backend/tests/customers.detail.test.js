import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Campaign } from '../src/models/Campaign.js';
import { CampaignClaim } from '../src/models/CampaignClaim.js';
import { Consent } from '../src/models/Consent.js';
import { Customer } from '../src/models/Customer.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Notification } from '../src/models/Notification.js';
import { PointAdjustmentRequest } from '../src/models/PointAdjustmentRequest.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { Reward } from '../src/models/Reward.js';
import { RewardRedemption } from '../src/models/RewardRedemption.js';
import { Session } from '../src/models/Session.js';
import { User } from '../src/models/User.js';
import { Voucher } from '../src/models/Voucher.js';

// Màn M20: UC-14, UC-13, UC-16, UC-30, khoá tích điểm, UC-76, UC-61
const BASE = '/api/v1/customers';
const DAY = 24 * 3600_000;
const BOSS_ID = new Types.ObjectId();
const BOSS = `Bearer ${signToken({ role: 'BOSS', userId: BOSS_ID })}`;
const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
// Staff được cấp thêm point.adjust (UC-30: chỉ tạo yêu cầu)
const STAFF_ADJ = `Bearer ${signToken({ role: 'STAFF', permissions: ['point.adjust'] })}`;
const key = () => crypto.randomUUID();

let seq = 0;
async function make(extra = {}) {
  seq += 1;
  return Customer.create({
    customerCode: `KH${String(seq).padStart(6, '0')}`,
    fullName: `Khách ${seq}`,
    phone: `09${String(20000000 + seq)}`,
    ...extra,
  });
}
let txSeq = 0;
async function tx(c, type, points, balanceAfter, createdAt = new Date(), extra = {}) {
  txSeq += 1;
  await PointTransaction.collection.insertOne({
    transactionCode: `PTX${txSeq}`,
    customerId: c._id,
    type,
    points,
    balanceBefore: balanceAfter - points,
    balanceAfter,
    description: `GD ${txSeq}`,
    invoiceId: type === 'EARN' ? new Types.ObjectId() : null,
    createdAt,
    updatedAt: createdAt,
    ...extra,
  });
}
const voucherTpl = (extra = {}) =>
  Voucher.create({ name: 'Giảm 50.000đ giờ chơi', discountType: 'FIXED', discountValue: 50000, validDurationDays: 30, ...extra });
const cv = (c, v, extra = {}) =>
  CustomerVoucher.create({
    voucherCode: `VC${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
    customerId: c._id,
    voucherId: v._id,
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 10 * DAY),
    ...extra,
  });

describe('M20 – Chi tiết khách hàng', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  describe('GET /customers/:id (UC-14)', () => {
    it('200: hồ sơ + KPI khớp DB; balanceHistory 6 tháng; hoạt động gần đây', async () => {
      const c = await make({ pointBalance: 1250, totalPointsEarned: 1500, totalPointsSpent: 250, totalSpent: 2800000, totalVisits: 46, favoriteGame: 'POCKET', userId: new Types.ObjectId() });
      const v = await voucherTpl();
      await cv(c, v);
      await cv(c, v, { status: 'REDEEMED' });
      await cv(c, v, { expiresAt: new Date(Date.now() - DAY) }); // AVAILABLE đã quá hạn
      await tx(c, 'EARN', 200, 200, new Date(Date.now() - 70 * DAY));
      await tx(c, 'EARN', 1050, 1250, new Date(Date.now() - 1 * DAY));

      const res = await request(app).get(`${BASE}/${c._id}`).set('Authorization', BOSS);
      assert.equal(res.status, 200);
      const d = res.body.data;
      assert.equal(d.customerCode, c.customerCode);
      assert.equal(d.phone, c.phone);
      assert.equal(d.pointBalance, 1250);
      assert.equal(d.totalPointsEarned, 1500);
      assert.equal(d.totalPointsSpent, 250);
      assert.equal(d.totalVisits, 46);
      assert.equal(d.favoriteGame, 'POCKET');
      assert.equal(d.hasAccount, true);
      assert.deepEqual(d.pointsLock, { locked: false, reason: '', lockedAt: null });
      assert.equal(d.mergedInto, null);
      assert.deepEqual(d.stats, {
        availableVoucherCount: 1, voucherCount: 3, redemptionCount: 0, pendingRedemptionCount: 0,
        pointTransactionCount: 2, pendingAdjustmentCount: 0, invoiceCount: 0, lastVisitAt: null,
      });
      assert.equal(d.balanceHistory.length, 6);
      assert.equal(d.balanceHistory.at(-1).balance, 1250);
      assert.match(d.balanceHistory[0].month, /^\d{4}-\d{2}$/);
      assert.equal(d.recentActivities.length, 2);
      assert.equal(d.recentActivities[0].points, 1050);
    });

    it('Staff thấy SĐT bị che (TC-M20-01)', async () => {
      const c = await make({ phone: '0912345678' });
      const res = await request(app).get(`${BASE}/${c._id}`).set('Authorization', STAFF);
      assert.equal(res.body.data.phone, '0912***678');
    });

    it('TC-M20-19: id không tồn tại → 404; hồ sơ đã gộp → trả mergedInto; id sai → 400; khách hàng → 403', async () => {
      assert.equal((await request(app).get(`${BASE}/${new Types.ObjectId()}`).set('Authorization', BOSS)).status, 404);
      const main = await make();
      const old = await make({ status: 'MERGED', mergedInto: main._id, phone: main.phone });
      const res = await request(app).get(`${BASE}/${old._id}`).set('Authorization', BOSS);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data.mergedInto, { id: main._id.toString(), customerCode: main.customerCode });
      assert.equal((await request(app).get(`${BASE}/abc`).set('Authorization', BOSS)).status, 400);
      const cust = `Bearer ${signToken({ role: 'CUSTOMER', customerId: main._id })}`;
      assert.equal((await request(app).get(`${BASE}/${main._id}`).set('Authorization', cust)).status, 403);
    });
  });

  describe('PATCH /customers/:id (UC-13)', () => {
    it('TC-M20-03: sửa tên / ngày sinh / ghi chú / sở thích → lưu + audit; không sửa được điểm (TC-M20-04)', async () => {
      const c = await make({ pointBalance: 100, totalSpent: 500 });
      const res = await request(app)
        .patch(`${BASE}/${c._id}`)
        .set('Authorization', STAFF)
        .send({ fullName: 'Nguyễn Văn Minh', birthday: '1992-08-15', note: 'Khách VIP', favoriteGame: 'CARAM', pointBalance: 99999, totalSpent: 1, status: 'LOCKED' });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.meta.changed.sort(), ['birthday', 'favoriteGame', 'fullName', 'note']);
      const saved = await Customer.findById(c._id);
      assert.equal(saved.fullName, 'Nguyễn Văn Minh');
      assert.equal(saved.birthday.toISOString().slice(0, 10), '1992-08-15');
      assert.equal(saved.favoriteGame, 'CARAM');
      assert.equal(saved.pointBalance, 100);
      assert.equal(saved.totalSpent, 500);
      assert.equal(saved.status, 'ACTIVE');
      const audit = await AuditLog.findOne({ action: 'CUSTOMER_UPDATE' });
      assert.deepEqual(audit.after.fullName, 'Nguyễn Văn Minh');

      // Xoá ngày sinh / sở thích bằng null; không đổi gì → changed rỗng
      const clear = await request(app).patch(`${BASE}/${c._id}`).set('Authorization', STAFF).send({ birthday: null, favoriteGame: null });
      assert.deepEqual(clear.body.meta.changed.sort(), ['birthday', 'favoriteGame']);
      const same = await request(app).patch(`${BASE}/${c._id}`).set('Authorization', STAFF).send({ note: 'Khách VIP' });
      assert.deepEqual(same.body.meta.changed, []);
    });

    it('SĐT: Boss sửa được (audit che SĐT), trùng → 409 DUPLICATE; Staff sửa SĐT → 403', async () => {
      const a = await make({ phone: '0911111111' });
      await make({ phone: '0922222222' });
      const dup = await request(app).patch(`${BASE}/${a._id}`).set('Authorization', BOSS).send({ phone: '0922 222 222' });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.error.code, 'DUPLICATE');
      const ok = await request(app).patch(`${BASE}/${a._id}`).set('Authorization', BOSS).send({ phone: '+84933333333' });
      assert.equal(ok.status, 200);
      assert.equal((await Customer.findById(a._id)).phone, '0933333333');
      const audit = await AuditLog.findOne({ action: 'CUSTOMER_UPDATE' });
      assert.equal(audit.after.phone, '0933***333');
      const staff = await request(app).patch(`${BASE}/${a._id}`).set('Authorization', STAFF).send({ phone: '0944444444' });
      assert.equal(staff.status, 403);
    });

    it('400 dữ liệu sai; 409 hồ sơ đã gộp', async () => {
      const c = await make();
      const bad = await request(app).patch(`${BASE}/${c._id}`).set('Authorization', STAFF).send({ fullName: 'A', birthday: '2999-01-01' });
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.body.error.details.map((d) => d.field).sort(), ['body.birthday', 'body.fullName']);
      const merged = await make({ status: 'MERGED' });
      assert.equal((await request(app).patch(`${BASE}/${merged._id}`).set('Authorization', STAFF).send({ note: 'x' })).status, 409);
    });
  });

  describe('Tab lịch sử (UC-16)', () => {
    it('TC-M20-06: giao dịch điểm mới → cũ, lọc type, phân trang đúng tổng; người thực hiện', async () => {
      const c = await make();
      const staff = await User.create({ fullName: 'Lê Thị Mai', email: 'mai@gmail.com', role: 'STAFF', status: 'ACTIVE' });
      for (let i = 0; i < 12; i += 1) await tx(c, 'EARN', 10, 10 * (i + 1), new Date(Date.now() - (12 - i) * 3600_000));
      await tx(c, 'ADJUSTMENT', 5, 125, new Date(), { performedBy: staff._id });
      const p1 = await request(app).get(`${BASE}/${c._id}/point-transactions`).set('Authorization', STAFF);
      assert.equal(p1.body.data.length, 10);
      assert.equal(p1.body.meta.total, 13);
      assert.equal(p1.body.data[0].type, 'ADJUSTMENT');
      assert.equal(p1.body.data[0].performedByName, 'Lê Thị Mai');
      assert.equal(p1.body.data[0].balanceBefore, 120);
      assert.equal(p1.body.data[0].balanceAfter, 125);
      const p2 = await request(app).get(`${BASE}/${c._id}/point-transactions?page=2`).set('Authorization', STAFF);
      assert.equal(p2.body.data.length, 3);
      const adj = await request(app).get(`${BASE}/${c._id}/point-transactions?type=ADJUSTMENT`).set('Authorization', STAFF);
      assert.equal(adj.body.meta.total, 1);
      assert.equal((await request(app).get(`${BASE}/${c._id}/point-transactions?type=X`).set('Authorization', STAFF)).status, 400);
    });

    it('voucher (lọc trạng thái hiệu lực) và đổi quà của khách', async () => {
      const c = await make();
      const v = await voucherTpl();
      await cv(c, v);
      await cv(c, v, { expiresAt: new Date(Date.now() - DAY) });
      const vs = await request(app).get(`${BASE}/${c._id}/vouchers`).set('Authorization', STAFF);
      assert.equal(vs.body.meta.total, 2);
      assert.equal(vs.body.data[0].voucher.name, 'Giảm 50.000đ giờ chơi');
      const avail = await request(app).get(`${BASE}/${c._id}/vouchers?status=AVAILABLE`).set('Authorization', STAFF);
      assert.equal(avail.body.meta.total, 1);
      const exp = await request(app).get(`${BASE}/${c._id}/vouchers?status=EXPIRED`).set('Authorization', STAFF);
      assert.equal(exp.body.data[0].status, 'EXPIRED');

      const r = await Reward.create({ name: 'Cà phê muối', requiredPoints: 100, quantity: 5, remainingQuantity: 5 });
      await RewardRedemption.create({ redemptionCode: 'RED-2026-00001', customerId: c._id, rewardId: r._id, pointsUsed: 100, pickupDeadline: new Date(Date.now() + DAY) });
      const rd = await request(app).get(`${BASE}/${c._id}/redemptions`).set('Authorization', STAFF);
      assert.equal(rd.body.meta.total, 1);
      assert.equal(rd.body.data[0].reward.name, 'Cà phê muối');
    });
  });

  describe('POST /customers/:id/point-adjustments (UC-30)', () => {
    it('TC-M20-10 Boss: áp dụng ngay → ADJUSTMENT, số dư đổi, audit, thông báo khách', async () => {
      const userId = new Types.ObjectId();
      const c = await make({ pointBalance: 1000, totalPointsEarned: 1000, userId });
      const res = await request(app)
        .post(`${BASE}/${c._id}/point-adjustments`)
        .set('Authorization', BOSS)
        .set('Idempotency-Key', key())
        .send({ direction: 'PLUS', points: 200, reasonType: 'INCIDENT', reason: 'Lỗi quét QR ca tối' });
      assert.equal(res.status, 201);
      assert.equal(res.body.data.applied, true);
      assert.equal(res.body.data.pointBalance, 1200);
      assert.equal(res.body.data.transaction.type, 'ADJUSTMENT');
      assert.equal(res.body.data.transaction.balanceBefore, 1000);
      assert.equal(res.body.data.transaction.balanceAfter, 1200);
      assert.equal(res.body.data.transaction.description, '[Bù sự cố] Lỗi quét QR ca tối');
      const saved = await Customer.findById(c._id);
      assert.equal(saved.pointBalance, 1200);
      assert.equal(saved.totalPointsEarned, 1200);
      const t = await PointTransaction.findOne({ customerId: c._id });
      assert.equal(t.approvedBy.toString(), BOSS_ID.toString());
      assert.equal(await AuditLog.countDocuments({ action: 'POINT_ADJUST' }), 1);
      assert.equal((await Notification.findOne({ userId })).title, 'Điều chỉnh cộng điểm');

      const minus = await request(app)
        .post(`${BASE}/${c._id}/point-adjustments`)
        .set('Authorization', BOSS)
        .set('Idempotency-Key', key())
        .send({ direction: 'MINUS', points: 50, reasonType: 'CORRECTION', reason: 'Cộng trùng hóa đơn' });
      assert.equal(minus.body.data.pointBalance, 1150);
      assert.equal((await Customer.findById(c._id)).totalPointsEarned, 1200); // trừ không giảm điểm đã tích
    });

    it('TC-M20-09: trừ quá số dư → 422, không đổi gì; TC-M20-08: thiếu lý do / điểm ≤ 0 → 400', async () => {
      const c = await make({ pointBalance: 100 });
      const res = await request(app)
        .post(`${BASE}/${c._id}/point-adjustments`)
        .set('Authorization', BOSS)
        .set('Idempotency-Key', key())
        .send({ direction: 'MINUS', points: 101, reasonType: 'OTHER', reason: 'Trừ thử nghiệm' });
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'INSUFFICIENT_POINTS');
      assert.equal(res.body.error.details[0].pointBalance, 100);
      assert.equal(await PointTransaction.countDocuments(), 0);

      const bad = await request(app)
        .post(`${BASE}/${c._id}/point-adjustments`)
        .set('Authorization', BOSS)
        .set('Idempotency-Key', key())
        .send({ direction: 'PLUS', points: 0, reasonType: 'OTHER', reason: '' });
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.body.error.details.map((d) => d.field).sort(), ['body.points', 'body.reason']);
    });

    it('TC-M20-11 Staff có point.adjust: tạo yêu cầu chờ duyệt (202), số dư chưa đổi, báo Boss; Staff thường → 403', async () => {
      const boss = await User.create({ fullName: 'Boss', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE' });
      const c = await make({ pointBalance: 300 });
      const res = await request(app)
        .post(`${BASE}/${c._id}/point-adjustments`)
        .set('Authorization', STAFF_ADJ)
        .set('Idempotency-Key', key())
        .send({ direction: 'MINUS', points: 100, reasonType: 'RECONCILIATION', reason: 'Đối soát cuối ngày' });
      assert.equal(res.status, 202);
      assert.equal(res.body.data.applied, false);
      assert.equal(res.body.data.request.status, 'PENDING_APPROVAL');
      assert.equal(res.body.data.request.points, -100);
      assert.equal(res.body.data.pointBalance, 300);
      assert.equal((await Customer.findById(c._id)).pointBalance, 300);
      assert.equal(await PointTransaction.countDocuments(), 0);
      assert.equal(await PointAdjustmentRequest.countDocuments(), 1);
      assert.equal((await Notification.findOne({ userId: boss._id })).title, '[Cần duyệt] Yêu cầu điều chỉnh điểm');
      assert.equal((await request(app).get(`${BASE}/${c._id}`).set('Authorization', STAFF)).body.data.stats.pendingAdjustmentCount, 1);

      const plain = await request(app)
        .post(`${BASE}/${c._id}/point-adjustments`)
        .set('Authorization', STAFF)
        .set('Idempotency-Key', key())
        .send({ direction: 'PLUS', points: 10, reasonType: 'OTHER', reason: 'Không có quyền' });
      assert.equal(plain.status, 403);
    });

    it('Idempotency: cùng key → 1 lần cộng; race trừ song song không âm điểm', async () => {
      const c = await make({ pointBalance: 100 });
      const k = key();
      const body = { direction: 'PLUS', points: 10, reasonType: 'PROMOTION', reason: 'Tặng điểm khai trương' };
      const first = await request(app).post(`${BASE}/${c._id}/point-adjustments`).set('Authorization', BOSS).set('Idempotency-Key', k).send(body);
      const again = await request(app).post(`${BASE}/${c._id}/point-adjustments`).set('Authorization', BOSS).set('Idempotency-Key', k).send(body);
      assert.equal(again.headers['idempotent-replay'], 'true');
      assert.deepEqual(again.body, first.body);
      assert.equal((await Customer.findById(c._id)).pointBalance, 110);

      const minus = { direction: 'MINUS', points: 60, reasonType: 'CORRECTION', reason: 'Trừ song song' };
      const results = await Promise.all(
        [1, 2, 3].map(() => request(app).post(`${BASE}/${c._id}/point-adjustments`).set('Authorization', BOSS).set('Idempotency-Key', key()).send(minus)),
      );
      assert.equal(results.filter((r) => r.status === 201).length, 1);
      assert.equal((await Customer.findById(c._id)).pointBalance, 50);
    });
  });

  describe('PATCH /customers/:id/points-lock', () => {
    it('Boss khoá (cần lý do) / mở khoá; đã ở trạng thái đích → changed=false; Staff → 403', async () => {
      const c = await make();
      const noReason = await request(app).patch(`${BASE}/${c._id}/points-lock`).set('Authorization', BOSS).send({ locked: true });
      assert.equal(noReason.status, 400);
      assert.equal(noReason.body.error.details[0].field, 'body.reason');

      const lock = await request(app).patch(`${BASE}/${c._id}/points-lock`).set('Authorization', BOSS).send({ locked: true, reason: 'Nghi gian lận tích điểm' });
      assert.equal(lock.status, 200);
      assert.equal(lock.body.data.locked, true);
      assert.equal(lock.body.meta.changed, true);
      assert.equal((await request(app).get(`${BASE}/${c._id}`).set('Authorization', BOSS)).body.data.pointsLock.reason, 'Nghi gian lận tích điểm');
      const again = await request(app).patch(`${BASE}/${c._id}/points-lock`).set('Authorization', BOSS).send({ locked: true, reason: 'Khoá lần nữa' });
      assert.equal(again.body.meta.changed, false);
      const unlock = await request(app).patch(`${BASE}/${c._id}/points-lock`).set('Authorization', BOSS).send({ locked: false });
      assert.equal(unlock.body.data.locked, false);
      assert.deepEqual((await AuditLog.find({ entityId: c._id })).map((a) => a.action).sort(), ['CUSTOMER_POINTS_LOCK', 'CUSTOMER_POINTS_UNLOCK']);
      assert.equal((await request(app).patch(`${BASE}/${c._id}/points-lock`).set('Authorization', STAFF).send({ locked: false })).status, 403);
    });
  });

  describe('UC-76: gán voucher thủ công', () => {
    it('GET voucher-templates chỉ mẫu ACTIVE; POST tặng → AVAILABLE + hạn + thông báo + audit; trùng → 409', async () => {
      const userId = new Types.ObjectId();
      const c = await make({ userId });
      const v = await voucherTpl({ validDurationDays: 7 });
      await voucherTpl({ name: 'Mẫu tắt', status: 'INACTIVE' });
      const tpl = await request(app).get(`${BASE}/voucher-templates`).set('Authorization', STAFF);
      assert.deepEqual(tpl.body.data.map((t) => t.name), ['Giảm 50.000đ giờ chơi']);

      const res = await request(app).post(`${BASE}/${c._id}/vouchers`).set('Authorization', STAFF).set('Idempotency-Key', key()).send({ voucherId: v._id.toString() });
      assert.equal(res.status, 201);
      assert.equal(res.body.data.status, 'AVAILABLE');
      assert.match(res.body.data.voucherCode, /^VC[A-Z2-9]{10}$/);
      assert.equal(res.body.data.voucher.name, 'Giảm 50.000đ giờ chơi');
      const days = Math.round((Date.parse(res.body.data.expiresAt) - Date.now()) / DAY);
      assert.equal(days, 7);
      assert.equal((await Notification.findOne({ userId })).title, 'Bạn được tặng voucher');
      assert.equal(await AuditLog.countDocuments({ action: 'VOUCHER_ASSIGN' }), 1);

      const dup = await request(app).post(`${BASE}/${c._id}/vouchers`).set('Authorization', STAFF).set('Idempotency-Key', key()).send({ voucherId: v._id.toString() });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.error.code, 'DUPLICATE');
      const missing = await request(app).post(`${BASE}/${c._id}/vouchers`).set('Authorization', STAFF).set('Idempotency-Key', key()).send({ voucherId: new Types.ObjectId().toString() });
      assert.equal(missing.status, 404);
      const locked = await make({ status: 'LOCKED' });
      const lockedRes = await request(app).post(`${BASE}/${locked._id}/vouchers`).set('Authorization', STAFF).set('Idempotency-Key', key()).send({ voucherId: v._id.toString() });
      assert.equal(lockedRes.status, 409);
    });
  });

  describe('POST /customers/merge (UC-61)', () => {
    async function setup() {
      const p = await make({ pointBalance: 1000, totalPointsEarned: 1200, totalPointsSpent: 200, totalSpent: 5000000, totalVisits: 10 });
      const s = await make({ pointBalance: 300, totalPointsEarned: 400, totalPointsSpent: 100, totalSpent: 1000000, totalVisits: 3, userId: new Types.ObjectId() });
      return { p, s };
    }
    const merge = (body, token = BOSS) => request(app).post(`${BASE}/merge`).set('Authorization', token).set('Idempotency-Key', key()).send(body);

    it('TC-M20-14: gộp → số dư = tổng, MERGE_OUT/MERGE_IN, chuyển voucher/đổi quà/lượt nhận, hồ sơ phụ MERGED', async () => {
      const { p, s } = await setup();
      const v = await voucherTpl();
      await cv(s, v);
      const r = await Reward.create({ name: 'Quà', requiredPoints: 100, quantity: 5, remainingQuantity: 5 });
      await RewardRedemption.create({ redemptionCode: 'RED-2026-00009', customerId: s._id, rewardId: r._id, pointsUsed: 100, pickupDeadline: new Date(Date.now() - DAY), status: 'COMPLETED' });
      const camp = await Campaign.create({ name: 'Giờ vàng', claimMode: 'FREE', status: 'PUBLISHED', announceAt: new Date(), claimStartAt: new Date(), claimEndAt: new Date(Date.now() + DAY), maxClaimsPerCustomer: 2 });
      await CampaignClaim.create({ campaignId: camp._id, customerId: p._id, claimSeq: 1, claimedAt: new Date() });
      await CampaignClaim.create({ campaignId: camp._id, customerId: s._id, claimSeq: 1, claimedAt: new Date() });

      const res = await merge({ primaryId: p._id.toString(), secondaryId: s._id.toString(), reason: 'Khách đổi số điện thoại', confirmCode: p.customerCode.toLowerCase() });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.primary.pointBalance, 1300);
      assert.equal(res.body.data.secondary.status, 'MERGED');
      assert.equal(res.body.data.secondary.mergedIntoCode, p.customerCode);
      assert.deepEqual(res.body.data.moved, { points: 300, vouchers: 1, redemptions: 1, claims: 1 });

      const pp = await Customer.findById(p._id);
      assert.equal(pp.totalPointsEarned, 1600);
      assert.equal(pp.totalSpent, 6000000);
      assert.equal(pp.totalVisits, 13);
      assert.equal(pp.userId.toString(), s.userId.toString()); // tài khoản của hồ sơ phụ chuyển sang
      const ss = await Customer.findById(s._id);
      assert.equal(ss.status, 'MERGED');
      assert.equal(ss.pointBalance, 0);
      assert.equal(ss.mergedInto.toString(), p._id.toString());
      const out = await PointTransaction.findOne({ customerId: s._id, type: 'MERGE_OUT' });
      assert.equal(out.points, -300);
      const inn = await PointTransaction.findOne({ customerId: p._id, type: 'MERGE_IN' });
      assert.equal(inn.balanceBefore, 1000);
      assert.equal(inn.balanceAfter, 1300);
      assert.equal(await CustomerVoucher.countDocuments({ customerId: p._id }), 1);
      assert.deepEqual((await CampaignClaim.find({ customerId: p._id }).sort({ claimSeq: 1 })).map((x) => x.claimSeq), [1, 2]);
      assert.equal(await AuditLog.countDocuments({ action: 'CUSTOMER_MERGE' }), 1);
    });

    it('TC-M20-13: mã xác nhận sai → 400, không gộp', async () => {
      const { p, s } = await setup();
      const res = await merge({ primaryId: p._id.toString(), secondaryId: s._id.toString(), reason: 'Gộp hồ sơ trùng', confirmCode: s.customerCode });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.details[0].field, 'body.confirmCode');
      assert.equal((await Customer.findById(s._id)).status, 'ACTIVE');
    });

    it('TC-M20-15: trùng hồ sơ chính / đã gộp / ẩn danh / còn quà chờ nhận / cả hai có tài khoản → bị chặn', async () => {
      const { p, s } = await setup();
      const same = await merge({ primaryId: p._id.toString(), secondaryId: p._id.toString(), reason: 'Gộp hồ sơ trùng', confirmCode: p.customerCode });
      assert.equal(same.status, 400);
      const merged = await make({ status: 'MERGED' });
      const m = await merge({ primaryId: p._id.toString(), secondaryId: merged._id.toString(), reason: 'Gộp hồ sơ trùng', confirmCode: p.customerCode });
      assert.equal(m.status, 409);
      assert.equal(m.body.error.details[0].reason, 'SECONDARY_NOT_ACTIVE');

      const r = await Reward.create({ name: 'Quà', requiredPoints: 100, quantity: 5, remainingQuantity: 5 });
      await RewardRedemption.create({ redemptionCode: 'RED-2026-00010', customerId: s._id, rewardId: r._id, pointsUsed: 100, pickupDeadline: new Date(Date.now() + DAY) });
      const pending = await merge({ primaryId: p._id.toString(), secondaryId: s._id.toString(), reason: 'Gộp hồ sơ trùng', confirmCode: p.customerCode });
      assert.equal(pending.body.error.details[0].reason, 'PENDING_ACTIVITY');

      const a = await make({ userId: new Types.ObjectId() });
      const b = await make({ userId: new Types.ObjectId() });
      const both = await merge({ primaryId: a._id.toString(), secondaryId: b._id.toString(), reason: 'Gộp hồ sơ trùng', confirmCode: a.customerCode });
      assert.equal(both.body.error.details[0].reason, 'BOTH_HAVE_ACCOUNTS');
    });

    it('TC-M20-16: Staff không gộp được → 403', async () => {
      const { p, s } = await setup();
      const res = await merge({ primaryId: p._id.toString(), secondaryId: s._id.toString(), reason: 'Gộp hồ sơ trùng', confirmCode: p.customerCode }, STAFF);
      assert.equal(res.status, 403);
    });
  });

  describe('POST /customers/:id/reset-password (UC-60) – mở tài khoản tại quầy', () => {
    const issue = (c, body = {}, token = STAFF) => request(app).post(`${BASE}/${c._id}/reset-password`).set('Authorization', token).send(body);
    const login = (phone, password, extra = {}) => request(app).post('/api/v1/auth/login').send({ phone, password, ...extra });
    const change = (phone, currentPassword, newPassword) =>
      request(app).post('/api/v1/auth/change-temp-password').send({ phone, currentPassword, newPassword });
    const reasonOf = (res) => res.body.error.details[0].reason;
    const staffUser = async (phone, password) =>
      User.create({ fullName: 'Nhân viên A', phone, role: 'STAFF', status: 'ACTIVE', passwordHash: await bcrypt.hash(password, 4) });

    it('200: SĐT + mật khẩu 1 → bắt đặt mật khẩu → vào đúng hồ sơ, điểm giữ nguyên; ghi đồng ý điều khoản; audit không chứa SĐT', async () => {
      const c = await make({ pointBalance: 320 });
      const res = await issue(c);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const { tempPassword, expiresAt, linked, customer } = res.body.data;
      assert.equal(tempPassword, '1');
      assert.equal(linked, false);
      assert.equal(customer.hasAccount, true);
      const left = new Date(expiresAt) - Date.now();
      assert.ok(left > 23 * 3600_000 && left <= 24 * 3600_000);

      const first = await login(c.phone, tempPassword);
      assert.equal(first.status, 409);
      assert.equal(reasonOf(first), 'PASSWORD_CHANGE_REQUIRED');
      assert.equal(first.body.error.details[0].role, 'CUSTOMER');
      const user = await User.findOne({ phone: c.phone });
      assert.equal(await Consent.countDocuments({ userId: user._id }), 0);

      const done = await change(c.phone, tempPassword, 'Khach@12345');
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.ok(await Consent.exists({ userId: user._id, type: 'TERMS' }));
      const me = await request(app).get('/api/v1/me/dashboard').set('Authorization', `Bearer ${done.body.data.accessToken}`);
      assert.equal(me.status, 200, JSON.stringify(me.body));
      assert.ok(JSON.stringify(me.body).includes(c.customerCode));
      assert.equal((await Customer.findById(c._id)).pointBalance, 320);
      assert.equal((await login(c.phone, 'Khach@12345')).status, 200);

      const log = JSON.stringify(await AuditLog.findOne({ action: 'CUSTOMER_ACCOUNT_CREATE' }).lean());
      assert.ok(!log.includes(c.phone));
    });

    it('quên mật khẩu → đặt lại về 1: phiên cũ bị thu hồi, mật khẩu cũ hết dùng, vẫn 1 tài khoản', async () => {
      const c = await make();
      const a = await issue(c);
      await change(c.phone, a.body.data.tempPassword, 'Khach@12345');
      const b = await issue(c);
      assert.equal(b.status, 200);
      assert.equal(await Session.countDocuments({ revokedAt: null }), 0);
      assert.equal((await login(c.phone, 'Khach@12345')).status, 401);
      assert.equal(reasonOf(await login(c.phone, b.body.data.tempPassword)), 'PASSWORD_CHANGE_REQUIRED');
      assert.equal(await User.countDocuments({ role: 'CUSTOMER' }), 1);
    });

    it('2 quầy bấm cùng lúc → chỉ 1 tài khoản', async () => {
      const c = await make();
      const rs = await Promise.all([issue(c), issue(c)]);
      assert.ok(rs.some((r) => r.status === 200));
      assert.equal(await User.countDocuments({ role: 'CUSTOMER' }), 1);
    });

    it('chặn: chưa có SĐT 409, khách có email 409 HAS_EMAIL (che email), hồ sơ đã gộp', async () => {
      const noPhone = await make({ phone: null });
      assert.equal(reasonOf(await issue(noPhone)), 'NO_PHONE');
      const u = await User.create({ fullName: 'Khách Gmail', email: 'khachgmail@gmail.com', role: 'CUSTOMER', status: 'ACTIVE' });
      const g = await make({ userId: u._id });
      const res = await issue(g);
      assert.equal(reasonOf(res), 'HAS_EMAIL');
      assert.ok(!JSON.stringify(res.body).includes('khachgmail@'));
      const merged = await make({ status: 'MERGED' });
      assert.ok((await issue(merged)).status >= 400);
    });

    it('SĐT đã có tài khoản khách: hỏi trước; true = gắn vào tài khoản đó, false = tạo mới', async () => {
      const c = await make();
      const u = await User.create({ fullName: 'Khách Gmail', email: 'abcdef@gmail.com', phone: c.phone, role: 'CUSTOMER', status: 'ACTIVE' });
      const ask = await issue(c);
      assert.equal(ask.status, 409);
      assert.equal(reasonOf(ask), 'PHONE_HAS_ACCOUNT');
      assert.equal(ask.body.error.details[0].maskedEmail, 'ab***@gmail.com');
      const linked = await issue(c, { linkAccount: true });
      assert.equal(linked.status, 200);
      assert.equal(linked.body.data.linked, true);
      assert.equal(linked.body.data.tempPassword, null);
      assert.equal(String((await Customer.findById(c._id)).userId), String(u._id));

      const d = await make();
      await User.create({ fullName: 'Người khác', email: 'xyz@gmail.com', phone: d.phone, role: 'CUSTOMER', status: 'ACTIVE' });
      const fresh = await issue(d, { linkAccount: false });
      assert.equal(fresh.status, 200);
      assert.equal(fresh.body.data.tempPassword, '1');
    });

    it('một số vừa là nhân viên vừa là khách: mật khẩu nào vào tài khoản đó; trùng mật khẩu → chọn', async () => {
      const c = await make();
      await staffUser(c.phone, 'Nhanvien@1');
      const { tempPassword } = (await issue(c)).body.data;
      await change(c.phone, tempPassword, 'Khach@12345');
      const roleOf = (res) => JSON.parse(Buffer.from(res.body.data.accessToken.split('.')[1], 'base64url')).role;
      assert.equal(roleOf(await login(c.phone, 'Nhanvien@1')), 'STAFF');
      assert.equal(roleOf(await login(c.phone, 'Khach@12345')), 'CUSTOMER');

      await User.updateOne({ role: 'STAFF' }, { passwordHash: await bcrypt.hash('Khach@12345', 4) });
      const both = await login(c.phone, 'Khach@12345');
      assert.equal(both.status, 409);
      assert.equal(reasonOf(both), 'CHOOSE_ACCOUNT');
      assert.deepEqual(both.body.error.details[0].accountTypes, ['CUSTOMER', 'STAFF']);
      assert.equal(roleOf(await login(c.phone, 'Khach@12345', { accountType: 'STAFF' })), 'STAFF');
    });

    it('sai 5 lần → khoá', async () => {
      const c = await make();
      const { tempPassword } = (await issue(c)).body.data;
      for (let i = 0; i < 4; i++) assert.equal((await login(c.phone, 'sai-mat-khau')).status, 401);
      assert.equal((await login(c.phone, 'sai-mat-khau')).status, 423);
      assert.equal((await login(c.phone, tempPassword)).status, 423);
    });

    it('chủ quán đổi SĐT hồ sơ → số đăng nhập đổi theo', async () => {
      const c = await make();
      const { tempPassword } = (await issue(c)).body.data;
      const res = await request(app).patch(`${BASE}/${c._id}`).set('Authorization', BOSS).send({ phone: '0977000111' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal((await login(c.phone, tempPassword)).status, 401);
      assert.equal(reasonOf(await login('0977000111', tempPassword)), 'PASSWORD_CHANGE_REQUIRED');
    });

    it('mật khẩu 1 quá 24 giờ → không vào được, đặt lại thì vào được', async () => {
      const c = await make();
      await issue(c);
      await User.updateOne({ phone: c.phone }, { tempPasswordExpiresAt: new Date(Date.now() - 1000) });
      assert.equal(reasonOf(await login(c.phone, '1')), 'TEMP_PASSWORD_EXPIRED');
      await issue(c);
      assert.equal(reasonOf(await login(c.phone, '1')), 'PASSWORD_CHANGE_REQUIRED');
    });

    it('khách hàng không gọi được → 403', async () => {
      const c = await make();
      assert.equal((await issue(c, {}, `Bearer ${signToken({ role: 'CUSTOMER' })}`)).status, 403);
    });
  });
});
