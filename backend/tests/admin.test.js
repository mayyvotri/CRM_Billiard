import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { Invoice } from '../src/models/Invoice.js';
import { Customer } from '../src/models/Customer.js';
import { PointTransaction } from '../src/models/PointTransaction.js';

// Màn quản trị hệ thống (ADMIN), chốt 14/12/2026: dashboard tổng hợp, nhật ký thao tác admin,
// chi tiết quán theo tháng, đổi mật khẩu khi đang đăng nhập.
const auth = (t) => ['Authorization', t];
let admin;
let ADMIN;

async function openStore(name, i) {
  const res = await request(app)
    .post('/api/v1/stores')
    .set(...auth(ADMIN))
    .send({ name, owner: { fullName: `Chủ ${name}`, email: `owner${i}@diemhen.vn`, phone: `09120000${String(i).padStart(2, '0')}`, password: 'Chuquan@123' } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.store;
}

// Hoá đơn / khách / giao dịch điểm ghi thẳng collection (chỉ cần các trường mà báo cáo tổng hợp đọc)
const paid = (storeId, totalAmount, paidAt, status = 'PAID') =>
  Invoice.collection.insertOne({ invoiceCode: `HD-${new mongoose.Types.ObjectId()}`, storeId: new mongoose.Types.ObjectId(storeId), status, totalAmount, paidAt, createdAt: paidAt });
const customer = (storeId, createdAt, status = 'ACTIVE') =>
  Customer.collection.insertOne({ storeId: new mongoose.Types.ObjectId(storeId), status, customerCode: `KH${Math.random()}`, phone: `09${String(Math.random()).slice(2, 10)}`, createdAt });
const tx = (storeId, type, points, createdAt) =>
  PointTransaction.collection.insertOne({ transactionCode: `GD-${new mongoose.Types.ObjectId()}`, storeId: new mongoose.Types.ObjectId(storeId), type, points, createdAt });

describe('Quản trị hệ thống (/admin, /stores/:id/overview, /me/password)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    admin = await User.create({ fullName: 'Quản trị viên', email: 'admin@diemhen.vn', role: 'ADMIN', status: 'ACTIVE' });
    ADMIN = `Bearer ${signToken({ role: 'ADMIN', userId: admin._id })}`;
  });

  it('dashboard: số quán, tổng hội viên, doanh thu tháng này / tháng trước, 6 tháng, xếp hạng quán', async () => {
    const a = await openStore('Quán A', 1);
    const b = await openStore('Quán B', 2);
    const now = new Date();
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 15);
    await paid(a.id, 300000, now);
    await paid(a.id, 200000, now, 'PARTIALLY_REFUNDED');
    await paid(b.id, 900000, now);
    await paid(b.id, 100000, lastMonth);
    await Invoice.collection.insertOne({ invoiceCode: 'HD-PENDING', storeId: new mongoose.Types.ObjectId(a.id), status: 'PENDING', totalAmount: 5e6, paidAt: null });
    await customer(a.id, now);
    await customer(a.id, now);
    await customer(b.id, now, 'MERGED');
    await request(app).patch(`/api/v1/stores/${b.id}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED', reason: 'Tạm ngưng' });

    const res = await request(app).get('/api/v1/admin/dashboard').set(...auth(ADMIN));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const d = res.body.data;
    assert.deepEqual(d.stores, { total: 2, active: 1, locked: 1 });
    assert.equal(d.totals.customers, 2);
    assert.equal(d.totals.owners, 2);
    assert.deepEqual(d.thisMonth, { revenue: 1400000, invoices: 3, newCustomers: 2 });
    assert.equal(d.lastMonth.revenue, 100000);
    assert.equal(d.monthly.length, 6);
    assert.equal(d.monthly.at(-1).revenue, 1400000);
    assert.deepEqual(d.storeRanking.map((s) => [s.name, s.revenueThisMonth, s.customers]), [['Quán B', 900000, 0], ['Quán A', 500000, 2]]);
  });

  it('chủ quán / nhân viên / khách không xem được dashboard và nhật ký admin (403); chưa đăng nhập 401', async () => {
    for (const role of ['BOSS', 'STAFF', 'CUSTOMER']) {
      const t = `Bearer ${signToken({ role })}`;
      assert.equal((await request(app).get('/api/v1/admin/dashboard').set(...auth(t))).status, 403, role);
      assert.equal((await request(app).get('/api/v1/admin/audit-logs').set(...auth(t))).status, 403, role);
    }
    assert.equal((await request(app).get('/api/v1/admin/dashboard')).status, 401);
  });

  it('nhật ký: chỉ thao tác của admin, mới nhất trước, có nhãn đối tượng + người làm; lọc theo action; phân trang', async () => {
    const a = await openStore('Quán A', 1);
    // Thao tác của chủ quán (không phải admin) → không hiện trong nhật ký admin
    const lg = await request(app).post('/api/v1/auth/login').send({ email: 'owner1@diemhen.vn', password: 'Chuquan@123' });
    assert.equal(lg.status, 200, JSON.stringify(lg.body));
    await request(app).put('/api/v1/tiers').set('Authorization', `Bearer ${lg.body.data.accessToken}`).send({
      tiers: [{ code: 'MEMBER', minPoints: 0 }, { code: 'SILVER', minPoints: 10 }, { code: 'GOLD', minPoints: 20 }, { code: 'PLATINUM', minPoints: 30 }],
      inactivityDays: 30,
    });
    await request(app).patch(`/api/v1/stores/${a.id}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED', reason: 'Vi phạm hợp đồng' });
    await request(app).patch('/api/v1/users/security-policy').set(...auth(ADMIN)).send({ bossTwoFactorRequired: true });
    await request(app).patch(`/api/v1/stores/${a.id}/status`).set(...auth(ADMIN)).send({ status: 'ACTIVE' });

    const res = await request(app).get('/api/v1/admin/audit-logs').set(...auth(ADMIN));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.map((x) => x.action), ['STORE_UNLOCK', 'SECURITY_POLICY_UPDATE', 'STORE_LOCK', 'STORE_CREATE']);
    const lock = res.body.data[2];
    assert.equal(lock.entityLabel, `${a.code} · Quán A`);
    assert.equal(lock.actor.fullName, 'Quản trị viên');
    assert.equal(lock.reason, 'Vi phạm hợp đồng');
    assert.equal(res.body.data[1].entityLabel, 'Chính sách bảo mật');
    assert.deepEqual(res.body.meta.actions, ['SECURITY_POLICY_UPDATE', 'STORE_CREATE', 'STORE_LOCK', 'STORE_UNLOCK']);

    const only = await request(app).get('/api/v1/admin/audit-logs?action=STORE_LOCK').set(...auth(ADMIN));
    assert.equal(only.body.meta.total, 1);
    const paged = await request(app).get('/api/v1/admin/audit-logs?limit=2&page=2').set(...auth(ADMIN));
    assert.deepEqual(paged.body.data.map((x) => x.action), ['STORE_LOCK', 'STORE_CREATE']);
    assert.equal((await request(app).get('/api/v1/admin/audit-logs?action=drop%20table').set(...auth(ADMIN))).status, 400);
  });

  it('chi tiết quán: số liệu theo tháng (doanh thu, khách mới, điểm phát / dùng) + lịch sử thao tác; quán khác không lẫn vào; 404', async () => {
    const a = await openStore('Quán A', 1);
    const b = await openStore('Quán B', 2);
    const now = new Date();
    await paid(a.id, 450000, now);
    await paid(b.id, 999999, now);
    await customer(a.id, now);
    await tx(a.id, 'EARN', 45, now);
    await tx(a.id, 'REDEEM', -30, now);
    await tx(a.id, 'CLAIM_VOUCHER', -5, now);
    await tx(a.id, 'ADJUSTMENT', 1000, now);
    await request(app).patch(`/api/v1/stores/${a.id}`).set(...auth(ADMIN)).send({ address: '12 Lê Lợi' });

    const res = await request(app).get(`/api/v1/stores/${a.id}/overview?months=3`).set(...auth(ADMIN));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { store, monthly, history } = res.body.data;
    assert.equal(store.owner.email, 'owner1@diemhen.vn');
    assert.equal(monthly.length, 3);
    assert.deepEqual(monthly.at(-1), { month: monthly.at(-1).month, revenue: 450000, invoices: 1, newCustomers: 1, pointsEarned: 45, pointsRedeemed: 35 });
    assert.deepEqual(history.map((h) => h.action), ['STORE_UPDATE', 'STORE_CREATE']);

    assert.equal((await request(app).get(`/api/v1/stores/${new mongoose.Types.ObjectId()}/overview`).set(...auth(ADMIN))).status, 404);
    assert.equal((await request(app).get(`/api/v1/stores/${a.id}/overview?months=99`).set(...auth(ADMIN))).status, 400);
  });

  it('admin quản lý tài khoản chủ quán: khoá / mở khoá riêng tài khoản, cấp mật khẩu tạm, xem phiên đăng nhập', async () => {
    const a = await openStore('Quán A', 1);
    const ownerId = a.owner.id;
    await request(app).post('/api/v1/auth/login').send({ email: 'owner1@diemhen.vn', password: 'Chuquan@123' });
    const sessions = await request(app).get(`/api/v1/users/${ownerId}/sessions`).set(...auth(ADMIN));
    assert.equal(sessions.status, 200);
    assert.equal(sessions.body.data.length, 1);
    const lock = await request(app).patch(`/api/v1/users/${ownerId}/status`).set(...auth(ADMIN)).send({ status: 'LOCKED', reason: 'Nghi lộ mật khẩu' });
    assert.equal(lock.status, 200);
    assert.equal(lock.body.meta.revokedSessions, 1);
    const unlock = await request(app).patch(`/api/v1/users/${ownerId}/status`).set(...auth(ADMIN)).send({ status: 'ACTIVE' });
    assert.equal(unlock.status, 200);
    const reset = await request(app).post(`/api/v1/users/${ownerId}/reset-password`).set(...auth(ADMIN)).send({ sendCredentials: false });
    assert.equal(reset.status, 200);
    assert.ok(reset.body.data.tempPassword);
    assert.equal(reset.body.data.user.mustChangePassword, true);
  });

  it('đổi mật khẩu khi đang đăng nhập: sai mật khẩu hiện tại 400; trùng mật khẩu cũ 400; thành công → token mới, phiên cũ bị thu hồi', async () => {
    await User.updateOne({ _id: admin._id }, { $set: { passwordHash: await bcrypt.hash('Cu@12345', 4) } });
    const lg = await request(app).post('/api/v1/auth/login').send({ email: 'admin@diemhen.vn', password: 'Cu@12345' });
    assert.equal(lg.status, 200, JSON.stringify(lg.body));
    const T = `Bearer ${lg.body.data.accessToken}`;

    const wrong = await request(app).post('/api/v1/me/password').set(...auth(T)).send({ currentPassword: 'Sai@12345', newPassword: 'Moi@12345' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error.details[0].field, 'body.currentPassword');
    const same = await request(app).post('/api/v1/me/password').set(...auth(T)).send({ currentPassword: 'Cu@12345', newPassword: 'Cu@12345' });
    assert.equal(same.status, 400);
    const weak = await request(app).post('/api/v1/me/password').set(...auth(T)).send({ currentPassword: 'Cu@12345', newPassword: 'abc' });
    assert.equal(weak.status, 400);

    const ok = await request(app).post('/api/v1/me/password').set(...auth(T)).send({ currentPassword: 'Cu@12345', newPassword: 'Moi@12345' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.data.accessToken && ok.body.data.refreshToken);
    const oldRefresh = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: lg.body.data.refreshToken });
    assert.equal(oldRefresh.status, 401);
    assert.equal((await request(app).post('/api/v1/auth/login').send({ email: 'admin@diemhen.vn', password: 'Moi@12345' })).status, 200);
    assert.equal((await request(app).post('/api/v1/me/password').send({ currentPassword: 'x', newPassword: 'Moi@12345' })).status, 401);
  });
});
