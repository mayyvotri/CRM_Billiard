import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { Alert } from '../src/models/Alert.js';
import { Notification } from '../src/models/Notification.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { Invoice } from '../src/models/Invoice.js';
import { Refund } from '../src/models/Refund.js';
import { scanAnomalies } from '../src/services/alert.service.js';

// Admin vận hành (14/12/2026): A4 đổi chủ quán, C3 đăng xuất từ xa, F1 cảnh báo bất thường.
const auth = (t) => ['Authorization', t];
const DAY = 86400e3;
let admin;
let ADMIN;

async function openStore(name, i) {
  const res = await request(app)
    .post('/api/v1/stores')
    .set(...auth(ADMIN))
    .send({ name, owner: { fullName: `Chủ ${name}`, email: `owner${i}@diemhen.vn`, phone: `09130000${String(i).padStart(2, '0')}`, password: 'Chuquan@123' } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.store;
}
const login = (email, password = 'Chuquan@123') => request(app).post('/api/v1/auth/login').send({ email, password });
const oid = (id) => new mongoose.Types.ObjectId(id);
let seq = 0;
const tx = (storeId, type, points, daysAgo = 1) =>
  PointTransaction.collection.insertOne({ transactionCode: `GD-T${(seq += 1)}`, invoiceId: new mongoose.Types.ObjectId(), storeId: oid(storeId), type, points, createdAt: new Date(Date.now() - daysAgo * DAY) });

describe('Admin vận hành', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    admin = await User.create({ fullName: 'Quản trị viên', email: 'admin@diemhen.vn', role: 'ADMIN', status: 'ACTIVE' });
    ADMIN = `Bearer ${signToken({ role: 'ADMIN', userId: admin._id })}`;
  });

  describe('A4 – đổi chủ quán', () => {
    it('tạo chủ mới (mật khẩu tạm), khoá vĩnh viễn chủ cũ + đăng xuất, ghi nhật ký; không mở lại được chủ cũ', async () => {
      const s = await openStore('Quán A', 1);
      const oldLogin = await login('owner1@diemhen.vn');
      assert.equal(oldLogin.status, 200);

      const res = await request(app)
        .post(`/api/v1/stores/${s.id}/owner`)
        .set(...auth(ADMIN))
        .send({ fullName: 'Chủ Mới', email: 'moi@diemhen.vn', phone: '0913999888', reason: 'Sang nhượng quán' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.ok(res.body.data.tempPassword);
      assert.equal(res.body.data.store.owner.email, 'moi@diemhen.vn');
      assert.equal(res.body.meta.previousOwners, 1);

      assert.equal((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: oldLogin.body.data.refreshToken })).status, 401);
      assert.notEqual((await login('owner1@diemhen.vn')).status, 200);
      const oldOwner = await User.findOne({ email: 'owner1@diemhen.vn' });
      assert.equal(oldOwner.status, 'INACTIVE');
      // Chủ mới đăng nhập bằng mật khẩu tạm → bắt đổi mật khẩu
      const nl = await login('moi@diemhen.vn', res.body.data.tempPassword);
      assert.equal(nl.status, 409);
      assert.equal(nl.body.error.details[0].reason, 'PASSWORD_CHANGE_REQUIRED');

      const reopen = await request(app).patch(`/api/v1/users/${oldOwner._id}/status`).set(...auth(ADMIN)).send({ status: 'ACTIVE' });
      assert.equal(reopen.status, 409);
      assert.equal(reopen.body.error.details[0].reason, 'ACCOUNT_RETIRED');

      const logs = await request(app).get('/api/v1/admin/audit-logs?action=STORE_OWNER_CHANGE').set(...auth(ADMIN));
      assert.equal(logs.body.data[0].reason, 'Sang nhượng quán');
      assert.equal(JSON.stringify(logs.body.data[0]).includes('moi@diemhen.vn'), false);
    });

    it('thiếu lý do 400; email trùng 409 (chủ cũ giữ nguyên); không phải admin 403; quán không tồn tại 404', async () => {
      const s = await openStore('Quán A', 1);
      const body = { fullName: 'Chủ Mới', email: 'moi@diemhen.vn', phone: '0913999888', reason: 'Sang nhượng' };
      assert.equal((await request(app).post(`/api/v1/stores/${s.id}/owner`).set(...auth(ADMIN)).send({ ...body, reason: '' })).status, 400);
      const dup = await request(app).post(`/api/v1/stores/${s.id}/owner`).set(...auth(ADMIN)).send({ ...body, email: 'owner1@diemhen.vn' });
      assert.equal(dup.status, 409);
      assert.equal((await User.findOne({ email: 'owner1@diemhen.vn' })).status, 'ACTIVE');
      assert.equal((await request(app).post(`/api/v1/stores/${s.id}/owner`).set('Authorization', `Bearer ${signToken({ role: 'BOSS' })}`).send(body)).status, 403);
      assert.equal((await request(app).post(`/api/v1/stores/${new mongoose.Types.ObjectId()}/owner`).set(...auth(ADMIN)).send(body)).status, 404);
    });
  });

  describe('C3 – đăng xuất từ xa', () => {
    it('thu hồi 1 phiên → refresh token đó hết hiệu lực, phiên khác vẫn dùng được; thu hồi tất cả', async () => {
      const s = await openStore('Quán A', 1);
      const [a, b, c] = [await login('owner1@diemhen.vn'), await login('owner1@diemhen.vn'), await login('owner1@diemhen.vn')];
      const list = await request(app).get(`/api/v1/users/${s.owner.id}/sessions`).set(...auth(ADMIN));
      assert.equal(list.body.data.length, 3);
      const sidOf = (r) => r.body.data.refreshToken.split('.')[0];

      const one = await request(app).post(`/api/v1/users/${s.owner.id}/sessions/${sidOf(a)}/revoke`).set(...auth(ADMIN));
      assert.equal(one.status, 200);
      assert.equal(one.body.data.revokedSessions, 1);
      // Thiết bị bị đăng xuất thử làm mới token → 401 SESSION_REVOKED, KHÔNG kéo theo đăng xuất các thiết bị khác
      const aRef = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: a.body.data.refreshToken });
      assert.equal(aRef.status, 401);
      assert.equal(aRef.body.error.details[0].reason, 'SESSION_REVOKED');
      const bRef = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: b.body.data.refreshToken });
      assert.equal(bRef.status, 200, JSON.stringify(bRef.body));

      const all = await request(app).post(`/api/v1/users/${s.owner.id}/sessions/revoke-all`).set(...auth(ADMIN));
      assert.equal(all.body.data.revokedSessions, 2);
      assert.equal((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: c.body.data.refreshToken })).status, 401);
      assert.equal((await request(app).post(`/api/v1/users/${s.owner.id}/sessions/${new mongoose.Types.ObjectId()}/revoke`).set(...auth(ADMIN))).status, 404);
      const logs = await request(app).get('/api/v1/admin/audit-logs').set(...auth(ADMIN));
      assert.ok(logs.body.data.some((l) => l.action === 'USER_SESSIONS_REVOKE_ALL'));
    });
  });

  describe('F1 – cảnh báo bất thường', () => {
    it('quét: điểm tăng đột biến + điều chỉnh tay nhiều + hoàn tiền cao + đăng nhập sai → cảnh báo, báo chuông admin; quán bình thường không báo', async () => {
      const a = await openStore('Quán A', 1);
      const b = await openStore('Quán B', 2);
      for (let w = 1; w <= 4; w += 1) await tx(a.id, 'EARN', 200, 7 + w * 6); // nền ~200 điểm/tuần
      await tx(a.id, 'EARN', 2000, 1);
      for (let i = 0; i < 11; i += 1) await tx(a.id, 'ADJUSTMENT', 50, 2);
      await Invoice.collection.insertOne({ invoiceCode: 'HD-X1', storeId: oid(a.id), status: 'PAID', totalAmount: 1_000_000, paidAt: new Date(Date.now() - DAY) });
      await Refund.collection.insertOne({ refundCode: 'RF-X1', storeId: oid(a.id), invoiceId: new mongoose.Types.ObjectId(), amount: 300_000, createdAt: new Date(Date.now() - DAY) });
      await User.updateOne({ email: 'owner1@diemhen.vn' }, { $set: { lockedUntil: new Date(Date.now() + 10 * 60e3) } });
      // Quán B bình thường
      for (let w = 1; w <= 4; w += 1) await tx(b.id, 'EARN', 1000, 7 + w * 6);
      await tx(b.id, 'EARN', 1100, 1);

      const r = await scanAnomalies();
      assert.deepEqual(r, { scanned: 2, created: 4, updated: 0 });
      const res = await request(app).get('/api/v1/admin/alerts').set(...auth(ADMIN));
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data.map((x) => x.type).sort(), ['LOGIN_LOCKOUT', 'MANUAL_ADJUSTMENTS', 'POINTS_SPIKE', 'REFUND_RATE']);
      assert.ok(res.body.data.every((x) => x.store.name === 'Quán A'));
      const spike = res.body.data.find((x) => x.type === 'POINTS_SPIKE');
      assert.deepEqual(spike.metrics, { pointsEarned7d: 2000, weeklyAverage: 200 });
      assert.equal(res.body.data.find((x) => x.type === 'REFUND_RATE').metrics.refundRatePercent, 30);
      assert.equal(res.body.meta.openCount, 4);
      const notes = await Notification.find({ userId: admin._id, referenceType: 'ALERT' }).lean();
      assert.equal(notes.length, 4);
      const dash = await request(app).get('/api/v1/admin/dashboard').set(...auth(ADMIN));
      assert.equal(dash.body.data.openAlerts, 4);

      // Quét lại: cập nhật, không nhân đôi, không báo lại
      assert.deepEqual(await scanAnomalies(), { scanned: 2, created: 0, updated: 4 });
      assert.equal(await Notification.countDocuments({ userId: admin._id, referenceType: 'ALERT' }), 4);
    });

    it('xử lý cảnh báo: ghi chú + nhật ký; xử lý lần 2 → 409; tạm im 24 giờ; đổi ngưỡng → không còn báo', async () => {
      const a = await openStore('Quán A', 1);
      for (let i = 0; i < 11; i += 1) await tx(a.id, 'ADJUSTMENT', 10, 1);
      await scanAnomalies();
      const [alert] = (await request(app).get('/api/v1/admin/alerts').set(...auth(ADMIN))).body.data;
      const ok = await request(app).post(`/api/v1/admin/alerts/${alert.id}/resolve`).set(...auth(ADMIN)).send({ note: 'Đã gọi chủ quán, khuyến mãi khai trương' });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.data.status, 'RESOLVED');
      assert.equal(ok.body.data.resolvedBy.fullName, 'Quản trị viên');
      assert.equal((await request(app).post(`/api/v1/admin/alerts/${alert.id}/resolve`).set(...auth(ADMIN)).send({})).status, 409);
      assert.equal((await scanAnomalies()).created, 0); // vừa xử lý → tạm im
      const resolved = await request(app).get('/api/v1/admin/alerts?status=RESOLVED').set(...auth(ADMIN));
      assert.equal(resolved.body.data[0].note, 'Đã gọi chủ quán, khuyến mãi khai trương');

      // Hết 24 giờ: nếu ngưỡng nâng lên 20 lần thì không báo nữa
      await Alert.updateMany({}, { $set: { resolvedAt: new Date(Date.now() - 2 * DAY) } });
      const settings = (await request(app).get('/api/v1/admin/alert-settings').set(...auth(ADMIN))).body.data;
      assert.equal(settings.adjustmentsMaxCount, 10);
      const { updatedAt: _u, ...body } = settings;
      const put = await request(app).put('/api/v1/admin/alert-settings').set(...auth(ADMIN)).send({ ...body, adjustmentsMaxCount: 20 });
      assert.equal(put.status, 200);
      assert.equal(put.body.meta.changed, true);
      assert.equal((await scanAnomalies()).created, 0);
      await request(app).put('/api/v1/admin/alert-settings').set(...auth(ADMIN)).send({ ...body, adjustmentsMaxCount: 5 });
      assert.equal((await scanAnomalies()).created, 1);
      assert.equal((await request(app).put('/api/v1/admin/alert-settings').set(...auth(ADMIN)).send({ ...body, refundRateMaxPercent: 0 })).status, 400);
    });

    it('nút "Quét ngay" (POST /admin/alerts/scan); chủ quán không xem được cảnh báo (403)', async () => {
      await openStore('Quán A', 1);
      const r = await request(app).post('/api/v1/admin/alerts/scan').set(...auth(ADMIN));
      assert.equal(r.status, 200);
      assert.equal(r.body.data.scanned, 1);
      assert.equal((await request(app).get('/api/v1/admin/alerts').set('Authorization', `Bearer ${signToken({ role: 'BOSS' })}`)).status, 403);
    });
  });
});
