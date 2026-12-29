import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Invoice } from '../src/models/Invoice.js';
import { Notification } from '../src/models/Notification.js';
import { Shift } from '../src/models/Shift.js';
import { User } from '../src/models/User.js';

// UC-70 Quản lý ca làm việc + UC-B03 Kết ca & bàn giao: /api/v1/shifts
const HOUR = 3_600_000;
let staff;
let other;
let boss;
const auth = (u) => `Bearer ${signToken({ role: u.role, userId: u._id })}`;
const api = (method, url, u, body) => {
  const r = request(app)[method](`/api/v1/shifts${url}`).set('Authorization', auth(u));
  return body ? r.send(body) : r;
};

let seq = 0;
const inv = (shiftId, o = {}) =>
  Invoice.create({ invoiceCode: `HD-S-${++seq}`, shiftId, staffId: staff._id, status: 'PAID', paidAt: new Date(), totalAmount: 100_000, paymentMethod: 'CASH', ...o });

describe('Ca làm việc & kết ca (UC-70, UC-B03)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    staff = await User.create({ fullName: 'Lê Mai', email: 'mai@t.vn', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    other = await User.create({ fullName: 'Võ Phát', email: 'phat@t.vn', role: 'STAFF', staffType: 'COUNTER', status: 'ACTIVE' });
    boss = await User.create({ fullName: 'Boss', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
  });

  it('chưa mở ca → current = null; mở ca → tạo ca OPEN có mã CA-YYYYMMDD-01, ghi audit', async () => {
    assert.deepEqual((await api('get', '/current', staff)).body.data, { shift: null, summary: null });
    const res = await api('post', '/open', staff, {});
    assert.equal(res.status, 201);
    const { shift, summary } = res.body.data;
    assert.match(shift.code, /^CA-\d{8}-01$/);
    assert.equal(shift.status, 'OPEN');
    assert.deepEqual(shift.staff, [{ id: staff._id.toString(), fullName: 'Lê Mai' }]);
    assert.ok(['Ca sáng', 'Ca chiều', 'Ca tối'].includes(shift.name));
    assert.equal(summary.invoiceCount, 0);
    assert.equal(await AuditLog.countDocuments({ action: 'SHIFT_OPEN' }), 1);
    assert.equal((await api('get', '/current', staff)).body.data.shift.id, shift.id);
  });

  it('đã có ca đang mở → 409 SHIFT_ALREADY_OPEN', async () => {
    await api('post', '/open', staff, {});
    const res = await api('post', '/open', staff, {});
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].reason, 'SHIFT_ALREADY_OPEN');
  });

  it('TC-70-01: Boss xếp ca → nhân viên mở ca nhận đúng ca đã xếp; Staff không xếp ca được', async () => {
    const start = new Date(Date.now() + HOUR);
    const s = await api('post', '/', boss, { name: 'Ca tối', startAt: start.toISOString(), plannedEndAt: new Date(start.getTime() + 8 * HOUR).toISOString(), staffIds: [staff._id.toString()] });
    assert.equal(s.status, 201);
    assert.equal(s.body.data.status, 'SCHEDULED');
    assert.equal((await api('post', '/', staff, { name: 'Ca x', startAt: start.toISOString(), plannedEndAt: start.toISOString(), staffIds: [] })).status, 403);

    const added = await Notification.findOne({ userId: staff._id, referenceType: 'WORK_SHIFT' }).lean();
    assert.equal(added.title, 'Bạn được xếp thêm ca');
    assert.match(added.message, /Ca tối/);

    const opened = await api('post', '/open', staff, {});
    assert.equal(opened.body.data.shift.id, s.body.data.id);
    assert.equal(opened.body.data.shift.name, 'Ca tối');
    assert.equal(await Shift.countDocuments(), 1);
    // Ca đã mở không huỷ được
    assert.equal((await api('delete', `/${s.body.data.id}`, boss)).status, 409);
  });

  it('huỷ ca đã xếp → báo nhân viên trong ca; ca đã qua thì không báo', async () => {
    const mk = (offset) => Shift.create({ shiftDate: '2026-12-28', name: 'Ca tối', startAt: new Date(Date.now() + offset), plannedEndAt: new Date(Date.now() + offset + 8 * HOUR), staffIds: [staff._id], status: 'SCHEDULED', scheduledBy: boss._id });
    const [next, past] = [await mk(HOUR), await mk(-30 * HOUR)];
    assert.equal((await api('delete', `/${past._id}`, boss)).status, 200);
    assert.equal(await Notification.countDocuments({ userId: staff._id }), 0);
    assert.equal((await api('delete', `/${next._id}`, boss)).status, 200);
    assert.equal((await Notification.findOne({ userId: staff._id }).lean()).title, 'Ca làm của bạn đã bị huỷ');
  });

  it('xếp ca: giờ kết thúc trước giờ bắt đầu / nhân viên không tồn tại → 400', async () => {
    const t = new Date().toISOString();
    const r1 = await api('post', '/', boss, { name: 'Ca sáng', startAt: t, plannedEndAt: t, staffIds: [staff._id.toString()] });
    assert.equal(r1.status, 400);
    assert.equal(r1.body.error.details[0].field, 'body.plannedEndAt');
    const r2 = await api('post', '/', boss, { name: 'Ca sáng', startAt: t, plannedEndAt: new Date(Date.now() + HOUR).toISOString(), staffIds: [new Types.ObjectId().toString()] });
    assert.equal(r2.body.error.details[0].field, 'body.staffIds');
  });

  it('TC-M15-07 / TC-B03-01: tổng thu theo phương thức = tổng HĐ đã thanh toán trong ca (trừ hoàn)', async () => {
    const { shift } = (await api('post', '/open', staff, {})).body.data;
    await inv(shift.id, { totalAmount: 200_000, paymentMethod: 'CASH' });
    await inv(shift.id, { totalAmount: 300_000, paymentMethod: 'TRANSFER', status: 'PARTIALLY_REFUNDED', refundedAmount: 50_000 });
    await inv(shift.id, { totalAmount: 120_000, paymentMethod: 'CARD' });
    await inv(null, { totalAmount: 999_000 }); // không thuộc ca
    await inv(shift.id, { status: 'CANCELLED', paidAt: null });

    const { summary } = (await api('get', `/${shift.id}/summary`, staff)).body.data;
    assert.deepEqual(
      { n: summary.invoiceCount, total: summary.totalRevenue, cash: summary.cash, transfer: summary.transfer, card: summary.card, other: summary.other },
      { n: 3, total: 570_000, cash: 200_000, transfer: 250_000, card: 120_000, other: 0 },
    );
    assert.equal(summary.cash + summary.transfer + summary.card + summary.other, summary.totalRevenue);
  });

  it('TC-M36-18: còn HĐ lưu tạm → 409 PENDING_INVOICES; force = true vẫn kết ca, lưu chênh lệch tiền mặt', async () => {
    const { shift } = (await api('post', '/open', staff, {})).body.data;
    await inv(shift.id, { totalAmount: 500_000, paymentMethod: 'CASH' });
    await inv(shift.id, { status: 'PENDING', paidAt: null, invoiceCode: 'HD-TEMP-04', tableCode: 'P06' });

    const blocked = await api('post', `/${shift.id}/close`, staff, { countedCash: 480_000 });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.details[0].reason, 'PENDING_INVOICES');
    assert.equal(blocked.body.error.details[0].invoices[0].invoiceCode, 'HD-TEMP-04');

    const closed = await api('post', `/${shift.id}/close`, staff, { countedCash: 480_000, note: 'Thiếu 20k tiền lẻ', force: true });
    assert.equal(closed.status, 200);
    assert.equal(closed.body.data.status, 'CLOSED');
    assert.ok(closed.body.data.endAt);
    assert.deepEqual(
      { cash: closed.body.data.closingSummary.cash, counted: closed.body.data.closingSummary.countedCash, diff: closed.body.data.closingSummary.cashDifference, pending: closed.body.data.closingSummary.pendingInvoices },
      { cash: 500_000, counted: 480_000, diff: -20_000, pending: 1 },
    );
    const log = await AuditLog.findOne({ action: 'SHIFT_CLOSE' });
    assert.equal(log.reason, 'Thiếu 20k tiền lẻ');
    // Kết lần 2 → 409; current về null; mở ca mới được
    assert.equal((await api('post', `/${shift.id}/close`, staff, { countedCash: 0 })).status, 409);
    assert.equal((await api('get', '/current', staff)).body.data.shift, null);
    assert.equal((await api('post', '/open', staff, {})).status, 201);
  });

  it('kết ca: người ngoài ca → 404; Boss (shift.manage) kết hộ được; dữ liệu sai → 400', async () => {
    const { shift } = (await api('post', '/open', staff, {})).body.data;
    assert.equal((await api('post', `/${shift.id}/close`, other, { countedCash: 0 })).status, 404);
    assert.equal((await api('get', `/${shift.id}/summary`, other)).status, 404);
    const bad = await api('post', `/${shift.id}/close`, staff, { countedCash: -1 });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.details[0].field, 'body.countedCash');
    assert.equal((await api('post', `/${shift.id}/close`, boss, { countedCash: 0 })).status, 200);
  });

  it('TC-M36-20: lịch ca tuần của tôi – 7 ngày, hôm nay đánh dấu, tổng giờ đúng; ca người khác không hiện', async () => {
    const now = Date.now();
    await Shift.create([
      { shiftDate: 'x', name: 'Ca sáng', startAt: new Date(now - 26 * HOUR), endAt: new Date(now - 18 * HOUR), status: 'CLOSED', staffIds: [staff._id] },
      { shiftDate: 'x', name: 'Ca tối', startAt: new Date(now + 1 * HOUR), plannedEndAt: new Date(now + 11 * HOUR), status: 'SCHEDULED', staffIds: [staff._id] },
      { shiftDate: 'x', name: 'Ca người khác', startAt: new Date(now), status: 'SCHEDULED', staffIds: [other._id] },
    ]);
    const today = new Date(now + 7 * HOUR).toISOString().slice(0, 10);
    const res = await api('get', `/my-week?date=${today}`, staff);
    assert.equal(res.status, 200);
    const w = res.body.data;
    assert.equal(w.days.length, 7);
    assert.equal(w.days.filter((d) => d.isToday).length, 1);
    assert.equal(new Date(`${w.weekStart}T00:00:00Z`).getUTCDay(), 1); // Thứ 2
    const names = w.days.flatMap((d) => d.shifts.map((s) => s.name));
    assert.ok(!names.includes('Ca người khác'));
    // Hai ca có thể rơi vào tuần trước nếu hôm nay là Thứ 2 → chỉ kiểm tra tổng giờ của các ca trong tuần
    const expected = (names.includes('Ca sáng') ? 8 : 0) + (names.includes('Ca tối') ? 10 : 0);
    assert.equal(w.totalMinutes, expected * 60);
    assert.equal((await api('get', '/my-week?date=23-11-2026', staff)).status, 400);
  });

  it('phân quyền: Customer → 403; chưa đăng nhập → 401; Staff không xem danh sách ca toàn quán', async () => {
    const cust = `Bearer ${signToken({ role: 'CUSTOMER', customerId: new Types.ObjectId() })}`;
    assert.equal((await request(app).get('/api/v1/shifts/current').set('Authorization', cust)).status, 403);
    assert.equal((await request(app).get('/api/v1/shifts/current')).status, 401);
    assert.equal((await api('get', '/', staff)).status, 403);
    assert.equal((await api('get', '/', boss)).status, 200);
  });
});
