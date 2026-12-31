import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { Penalty } from '../src/models/Penalty.js';
import { User } from '../src/models/User.js';
import { getMyPay, getPayroll, setClosed, setEntry } from '../src/services/payroll.service.js';
import { cancelPenalty, createPenalty, listPenalties, updatePenalty } from '../src/services/penalty.service.js';

// Phạt nhân viên (31/12/2026)
const NOW = new Date('2026-12-03T10:00:00+07:00');
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
let boss, quan, quan2, huy, quay, BOSS, QUAN;
let n = 0;
const staff = (fullName, over = {}) => User.create({ fullName, email: `p${++n}@t.vn`, role: 'STAFF', staffType: 'EMPLOYEE', status: 'ACTIVE', ...over });
const fine = (over = {}, who = QUAN) => createPenalty({ userId: String(huy._id), date: '2026-12-02', amount: 50000, reason: 'Đi làm không đồng phục', ...over }, who, NOW);
const rowOf = async (month) => (await getPayroll({ month }, NOW)).rows.find((r) => r.id === String(huy._id));
const HUY = () => ({ id: String(huy._id), role: 'STAFF', staffType: 'EMPLOYEE' });

describe('Phạt nhân viên', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Chủ quán', email: 'boss@t.vn', role: 'BOSS', status: 'ACTIVE' });
    quan = await staff('Quân', { permissions: ['shift.manage'] });
    quan2 = await staff('Quỳnh', { permissions: ['shift.manage'] });
    huy = await staff('Đặng Huy');
    quay = await staff('Quầy', { staffType: 'COUNTER' });
    BOSS = { actor: { id: String(boss._id), role: 'BOSS' } };
    QUAN = { actor: { id: String(quan._id), role: 'STAFF', staffType: 'EMPLOYEE', permissions: new Set(['shift.manage']) } };
  });

  it('phạt: trừ ngay vào lương tháng, cộng chung với phạt nhập tay; nhân viên thấy lý do; báo nhân viên + chủ quán + quản lý khác', async () => {
    const list = await fine();
    assert.equal(list.items.length, 1);
    assert.deepEqual([list.items[0].amount, list.items[0].staff.fullName, list.items[0].createdBy, list.items[0].canEdit], [50000, 'Đặng Huy', 'Quân', true]);
    await setEntry(String(huy._id), { month: '2026-12', bonusExtra: 0, penalty: 20000, shortage: 0, shirtHold: 0, shirtReturn: 0, advance: 0, note: '' }, BOSS, NOW);
    const row = await rowOf('2026-12');
    assert.deepEqual([row.fines, row.pay.penalty, row.pay.net], [{ count: 1, amount: 50000 }, 70000, -70000]);
    const mine = await getMyPay(HUY(), { month: '2026-12' }, NOW);
    assert.deepEqual(mine.penaltyItems.map(({ kind, date, amount, reason, by }) => ({ kind, date, amount, reason, by })), [{ kind: 'FINE', date: '2026-12-02', amount: 50000, reason: 'Đi làm không đồng phục', by: 'Quân' }]);
    const notes = await Notification.find({ referenceType: 'PENALTY' }).lean();
    assert.deepEqual(notes.map((x) => String(x.userId)).sort(), [huy, boss, quan2].map((u) => String(u._id)).sort());
    const own = notes.find((x) => String(x.userId) === String(huy._id));
    assert.equal(own.type, 'SYSTEM');
    assert.match(own.title + own.message, /50\.000đ.*02\/12.*không đồng phục.*Quân/);
    assert.equal(await AuditLog.countDocuments({ action: 'STAFF_PENALTY_CREATE' }), 1);
  });

  it('quản lý không phạt quản lý khác / chính mình; chủ quán phạt được quản lý; không phạt tài khoản quầy; danh sách chọn đúng người', async () => {
    await assert.rejects(fine({ userId: String(quan2._id) }), reasonIs('MANAGER_PENALTY'));
    await assert.rejects(fine({ userId: String(quan._id) }), reasonIs('OWN_PENALTY'));
    await assert.rejects(fine({ userId: String(quay._id) }), (e) => e.code === 'NOT_FOUND');
    assert.deepEqual((await listPenalties({}, QUAN.actor, NOW)).staff.map((s) => s.fullName), ['Đặng Huy']);
    const list = await fine({ userId: String(quan._id) }, BOSS);
    assert.equal(list.staff.length, 3);
    const mine = await listPenalties({}, QUAN.actor, NOW);
    assert.equal(mine.items[0].canEdit, false);
    await assert.rejects(cancelPenalty(mine.items[0].id, QUAN, NOW), reasonIs('OWN_PENALTY'));
  });

  it('cùng ngày đã bị phạt (bỏ ca hoặc khoản khác) → hỏi lại, xác nhận mới phạt thêm; bỏ ca không phạt thì không hỏi', async () => {
    const a = await Attendance.create({ userId: huy._id, workDate: '2026-12-02', checkInAt: new Date('2026-12-02T08:00:00+07:00'), checkOutAt: new Date('2026-12-02T10:00:00+07:00'), status: 'CLOSED', workedMinutes: 120, flags: ['WALKOUT'], walkout: { reason: 'Bỏ về', penalty: 100000, from: 'OPEN', markedBy: quan._id, markedAt: NOW } });
    await assert.rejects(fine(), (e) => reasonIs('ALREADY_FINED')(e) && /bỏ ca 100\.000đ/.test(e.message));
    await fine({ confirm: true });
    assert.equal((await rowOf('2026-12')).pay.penalty, 150000);
    assert.deepEqual((await getMyPay(HUY(), { month: '2026-12' }, NOW)).penaltyItems.map((x) => x.kind).sort(), ['FINE', 'WALKOUT']);
    await assert.rejects(fine(), reasonIs('ALREADY_FINED'));
    await Penalty.deleteMany({});
    await Attendance.updateOne({ _id: a._id }, { $set: { 'walkout.penalty': 0 } });
    await fine();
  });

  it('bấm phạt 2 lần cùng lúc → chỉ 1 khoản', async () => {
    const res = await Promise.allSettled([fine(), fine()]);
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(await Penalty.countDocuments({}), 1);
  });

  it('sửa, huỷ: lương đổi theo, báo nhân viên, khoản huỷ vẫn lưu và không sửa lại được', async () => {
    const id = (await fine()).items[0].id;
    let list = await updatePenalty(id, { amount: 80000, reason: 'Sai đồng phục lần 2' }, BOSS, NOW);
    assert.deepEqual([list.items[0].amount, list.items[0].editedBy], [80000, 'Chủ quán']);
    assert.equal((await rowOf('2026-12')).pay.penalty, 80000);
    list = await cancelPenalty(id, QUAN, NOW);
    assert.deepEqual([list.items[0].cancelledBy, list.items[0].canEdit], ['Quân', false]);
    assert.equal((await rowOf('2026-12')).pay.penalty, 0);
    await assert.rejects(updatePenalty(id, { amount: 1000, reason: 'Thử lại' }, BOSS, NOW), reasonIs('ALREADY_CANCELLED'));
    assert.deepEqual((await Notification.find({ userId: huy._id }).sort({ _id: 1 }).lean()).map((x) => x.title), ['Bạn bị phạt 50.000đ', 'Khoản phạt đã được sửa', 'Đã huỷ khoản phạt']);
    const log = await AuditLog.findOne({ action: 'STAFF_PENALTY_UPDATE' }).lean();
    assert.deepEqual([log.before, log.after], [{ amount: 50000 }, { amount: 80000 }]);
  });

  it('ngày tương lai / quá cũ bị từ chối; tháng đã chốt không phạt, không huỷ được', async () => {
    await assert.rejects(fine({ date: '2026-12-04' }), reasonIs('DATE_INVALID'));
    await assert.rejects(fine({ date: '2026-10-31' }), reasonIs('DATE_INVALID'));
    const id = (await fine({ date: '2026-11-30' })).items[0].id;
    await setClosed({ month: '2026-11', closed: true }, BOSS, NOW);
    assert.equal((await rowOf('2026-11')).pay.penalty, 50000);
    await assert.rejects(fine({ date: '2026-11-29' }), reasonIs('PAYROLL_CLOSED'));
    await assert.rejects(cancelPenalty(id, BOSS, NOW), reasonIs('PAYROLL_CLOSED'));
    const list = await listPenalties({ month: '2026-11' }, BOSS.actor, NOW);
    assert.deepEqual([list.lock, list.items[0].canEdit], ['CLOSED', false]);
  });

  it('API: cần quyền shift.manage, số tiền > 0 và có lý do', async () => {
    const as = (u, permissions = []) => `Bearer ${signToken({ sub: String(u._id), role: 'STAFF', staffType: 'EMPLOYEE', permissions })}`;
    const body = { userId: String(huy._id), amount: 50000, reason: 'Đi trễ nhiều lần' };
    const send = (b, token) => request(app).post('/api/v1/attendance/penalties').set('Authorization', token).send(b);
    assert.equal((await send(body, as(huy))).status, 403);
    const m = as(quan, ['shift.manage']);
    assert.equal((await send({ ...body, amount: 0 }, m)).status, 400);
    assert.equal((await send({ ...body, reason: '' }, m)).status, 400);
    const ok = await send(body, m);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const { id } = ok.body.data.items[0];
    assert.equal((await request(app).put(`/api/v1/attendance/penalties/${id}`).set('Authorization', m).send({ amount: 60000, reason: 'Sửa mức' })).status, 200);
    assert.equal((await request(app).delete(`/api/v1/attendance/penalties/${id}`).set('Authorization', m)).status, 200);
    assert.equal((await request(app).get('/api/v1/attendance/penalties').set('Authorization', m)).body.data.items.length, 1);
  });
});
