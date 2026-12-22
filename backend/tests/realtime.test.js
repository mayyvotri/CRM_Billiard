import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { Types } from 'mongoose';
import { io as connectClient } from 'socket.io-client';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { initRealtime } from '../src/sockets/index.js';
import { emitToStoreStaff, emitToUser, setRealtimeServer } from '../src/sockets/emitter.js';
import { Customer } from '../src/models/Customer.js';
import { Voucher } from '../src/models/Voucher.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Store } from '../src/models/Store.js';
import { User } from '../src/models/User.js';

// Realtime (Socket.IO): đăng nhập bằng access token lúc kết nối, máy chủ tự xếp phòng, chỉ người đúng mới nhận sự kiện
const ORIGIN = 'http://localhost:5173';
const DAY = 24 * 60 * 60 * 1000;
let server;
let url;
const sockets = [];

function connect(token, { origin = ORIGIN } = {}) {
  const s = connectClient(url, {
    auth: token === undefined ? {} : { token },
    transports: ['websocket'],
    extraHeaders: { origin },
    reconnection: false,
    forceNew: true,
  });
  // Gắn ngay lúc tạo (không bỏ lỡ sự kiện nếu kết nối xong trước khi test kịp chờ)
  s.ready = new Promise((resolve) => {
    s.once('connect', () => resolve('connected'));
    s.once('connect_error', (err) => resolve(err.message));
  });
  sockets.push(s);
  return s;
}
// Chờ kết nối xong → 'connected'; bị từ chối → mã lỗi
const outcome = (s) => s.ready;
const nextEvent = (s, event, ms = 2000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`không nhận được ${event}`)), ms);
    s.once(event, (data) => {
      clearTimeout(t);
      resolve(data);
    });
  });
// Gom mọi sự kiện 1 socket nhận được (để kiểm tra người khác KHÔNG nhận)
const record = (s) => {
  const got = [];
  s.onAny((event, data) => got.push({ event, data }));
  return got;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('Realtime Socket.IO', () => {
  before(async () => {
    await startTestDB();
    server = http.createServer(app);
    initRealtime(server, { allowedOrigins: [ORIGIN] });
    await new Promise((r) => server.listen(0, r));
    url = `http://localhost:${server.address().port}`;
  });
  after(async () => {
    setRealtimeServer(null);
    await new Promise((r) => server.close(r));
    await stopTestDB();
  });
  beforeEach(clearDB);
  afterEach(() => {
    while (sockets.length) sockets.pop().disconnect();
  });

  it('từ chối kết nối: không có token / token sai / token hết hạn / trang lạ (Origin không nằm trong CLIENT_URL)', async () => {
    assert.equal(await outcome(connect(undefined)), 'UNAUTHENTICATED');
    assert.equal(await outcome(connect('abc.def.ghi')), 'UNAUTHENTICATED');
    const { default: jwt } = await import('jsonwebtoken');
    const expired = jwt.sign({ sub: new Types.ObjectId().toString(), role: 'CUSTOMER', exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_ACCESS_SECRET);
    assert.equal(await outcome(connect(expired)), 'UNAUTHENTICATED');
    const bad = await outcome(connect(signToken({ role: 'CUSTOMER' }), { origin: 'https://evil.example' }));
    assert.notEqual(bad, 'connected');
  });

  it('nhân viên bị khoá / quán bị khoá → từ chối', async () => {
    const locked = await User.create({ fullName: 'NV khoá', email: 'khoa@gmail.com', phone: '0911111111', role: 'STAFF', status: 'LOCKED' });
    assert.equal(await outcome(connect(signToken({ role: 'STAFF', userId: locked._id }))), 'UNAUTHENTICATED');
    const store = await Store.create({ code: 'CH001', name: 'Điểm Hẹn', status: 'LOCKED' });
    const staff = await User.create({ fullName: 'NV', email: 'nv@gmail.com', phone: '0922222222', role: 'STAFF', status: 'ACTIVE', storeId: store._id });
    assert.equal(await outcome(connect(signToken({ role: 'STAFF', userId: staff._id }))), 'UNAUTHENTICATED');
  });

  it('emitToUser chỉ tới đúng tài khoản (mọi thiết bị); emitToStoreStaff chỉ tới nhân viên của quán đó', async () => {
    const meId = new Types.ObjectId();
    const me1 = connect(signToken({ role: 'CUSTOMER', userId: meId }));
    const me2 = connect(signToken({ role: 'CUSTOMER', userId: meId }));
    const other = connect(signToken({ role: 'CUSTOMER' }));
    const storeA = await Store.create({ code: 'CH001', name: 'Quán A' });
    const storeB = await Store.create({ code: 'CH002', name: 'Quán B' });
    const staffA = await User.create({ fullName: 'NV A', email: 'a@gmail.com', phone: '0933333333', role: 'STAFF', status: 'ACTIVE', storeId: storeA._id });
    const staffB = await User.create({ fullName: 'NV B', email: 'b@gmail.com', phone: '0944444444', role: 'STAFF', status: 'ACTIVE', storeId: storeB._id });
    const sa = connect(signToken({ role: 'STAFF', userId: staffA._id }));
    const sb = connect(signToken({ role: 'STAFF', userId: staffB._id }));
    for (const s of [me1, me2, other, sa, sb]) assert.equal(await outcome(s), 'connected');
    const otherGot = record(other);
    const sbGot = record(sb);
    const [a, b] = [nextEvent(me1, 'ping:test'), nextEvent(me2, 'ping:test')];
    emitToUser(meId, 'ping:test', { x: 1 });
    assert.deepEqual(await a, { x: 1 });
    assert.deepEqual(await b, { x: 1 });
    const st = nextEvent(sa, 'store:test');
    emitToStoreStaff(storeA._id, 'store:test', { y: 2 });
    assert.deepEqual(await st, { y: 2 });
    await sleep(150);
    assert.deepEqual(otherGot, []);
    assert.deepEqual(sbGot, []);
  });

  it('thu ngân xác nhận voucher → khách nhận ngay voucher:redeemed + notification:new; khách khác không nhận gì', async () => {
    const userId = new Types.ObjectId();
    const c = await Customer.create({ customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0900000001', userId });
    const v = await Voucher.create({ name: 'Giảm 20.000đ', discountType: 'FIXED', discountValue: 20000, minInvoiceAmount: 0, validDurationDays: 30 });
    const cv = await CustomerVoucher.create({
      voucherCode: 'VC000001', customerId: c._id, voucherId: v._id, issuedAt: new Date(Date.now() - DAY), expiresAt: new Date(Date.now() + 10 * DAY),
    });
    const me = connect(signToken({ role: 'CUSTOMER', userId, customerId: c._id }));
    const other = connect(signToken({ role: 'CUSTOMER' }));
    assert.equal(await outcome(me), 'connected');
    assert.equal(await outcome(other), 'connected');
    const otherGot = record(other);
    const gotVoucher = nextEvent(me, 'voucher:redeemed');
    const gotNoti = nextEvent(me, 'notification:new');

    const res = await request(app)
      .post(`/api/v1/vouchers/${cv._id}/redeem`)
      .set('Authorization', `Bearer ${signToken({ role: 'STAFF' })}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ orderAmount: 200000 });
    assert.equal(res.status, 200);

    const ev = await gotVoucher;
    assert.equal(ev.id, cv._id.toString());
    assert.equal(ev.status, 'REDEEMED');
    assert.equal(ev.voucherCode, 'VC000001');
    assert.equal(ev.usedDiscountAmount, 20000);
    assert.equal(ev.voucher.name, 'Giảm 20.000đ');
    const n = await gotNoti;
    assert.equal(n.title, 'Dùng voucher thành công');
    assert.equal(n.isRead, false);
    await sleep(150);
    assert.deepEqual(otherGot, []);
  });
});
