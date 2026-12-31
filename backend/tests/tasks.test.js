import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Attendance } from '../src/models/Attendance.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { Shift } from '../src/models/Shift.js';
import { Task } from '../src/models/Task.js';
import { TaskTemplate } from '../src/models/TaskTemplate.js';
import { ShiftTemplate } from '../src/models/ShiftTemplate.js';
import { User } from '../src/models/User.js';
import { WorkPosition } from '../src/models/WorkPosition.js';
import { getMyPay, getPayroll } from '../src/services/payroll.service.js';
import {
  approveExcuse, approveTaker, archiveTemplate, assignTask, createTemplate, excuseTask, getMyTasks, getTaskBoard, getTaskStats, listCandidates, refreshTasks, rejectExcuse, rejectTaker, reportTask, returnTask, saveSettings, takeTask, unassignTask, updateTemplate, getTaskWeek, planTask, movePlanned, removeFromWeek, listAreaTasks, postToBoard } from '../src/services/task.service.js';

// Nhiệm vụ: nhận cùng ca, đủ người mới báo xong, 3 ngày không đủ người → bắt buộc, duyệt → thưởng vào lương.
const at = (s) => new Date(`${s}:00+07:00`);
const NOW = at('2026-12-28T09:00'); // thứ 2
const actor = (u) => ({ id: String(u._id), role: u.role, staffType: u.staffType ?? undefined, permissions: u.permissions });
const ctx = (u) => ({ actor: actor(u), requestId: 'r1' });
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const titles = async (u) => (await Notification.find({ userId: u._id }).sort({ createdAt: 1 }).lean()).map((n) => n.title);
let mai, phat, huy, lan, manager, boss, sang, toi;

const plan = (name, start, end, list) =>
  Shift.create({ name, shiftDate: start.slice(0, 10), startAt: at(start), plannedStartAt: at(start), plannedEndAt: at(end), scheduledBy: boss._id, status: 'SCHEDULED', staffIds: list.map((u) => u._id) });
const make = (o = {}, now = NOW) => createTemplate({ name: 'Lau kính', mandatory: false, repeat: 'DAILY', reward: 5000, needed: 1, ...o }, ctx(manager), now);
const take = (t, u, s = sang, now = NOW) => takeTask(t.id, { shiftId: String(s._id) }, actor(u), now);
const full = { percent: 100 };
const holders = async (t) => (await Task.findById(t.id).lean()).takers.map((x) => String(x.userId));
const checkIn = (u, s = sang) => Attendance.create({ userId: u._id, workDate: s.shiftDate, shiftId: s._id, shiftName: s.name, plannedStartAt: s.startAt, plannedEndAt: s.plannedEndAt, checkInAt: s.startAt, status: 'OPEN' });
const finish = async (t, u, now = NOW) => {
  await take(t, u, sang, now);
  await checkIn(u);
  await reportTask(t.id, actor(u), now);
};

describe('Nhiệm vụ của nhân viên', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    await Promise.all([Task.init()]);
    const mk = (fullName, o = {}) => User.create({ fullName, email: `${Math.random().toString(36).slice(2)}@t.vn`, role: 'STAFF', status: 'ACTIVE', ...o });
    [mai, phat, huy, lan] = [await mk('Mai'), await mk('Phát'), await mk('Huy'), await mk('Lan')];
    manager = await mk('Quân', { staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
    boss = await mk('Chủ quán', { role: 'BOSS' });
    sang = await plan('Ca sáng', '2026-12-28T08:00', '2026-12-28T16:00', [mai, phat, lan]);
    toi = await plan('Ca tối', '2026-12-28T16:00', '2026-12-28T23:00', [huy, mai]);
  });

  it('cần 2 người cùng ca: người ca khác không nhận được, đủ 2 thì khoá; đủ người + đã vào ca mới báo xong', async () => {
    const { open } = await make({ needed: 2 });
    const [t] = open;
    let mine = (await take(t, mai)).mine[0];
    assert.deepEqual([mine.shift.name, mine.left, mine.takers[0].mine], ['Ca sáng', 1, true]);
    await assert.rejects(take(t, huy, toi), reasonIs('NOT_SAME_SHIFT'));
    assert.deepEqual((await getMyTasks(actor(huy), NOW)).available[0].myShifts, []);
    await checkIn(mai);
    await assert.rejects(reportTask(t.id, actor(mai), NOW), reasonIs('NOT_ENOUGH_PEOPLE'));
    await take(t, phat);
    await assert.rejects(take(t, mai), reasonIs('ALREADY_TAKEN'));
    await assert.rejects(take(t, lan), reasonIs('TASK_FULL'));
    await assert.rejects(reportTask(t.id, actor(phat), NOW), reasonIs('NOT_CHECKED_IN'));
    mine = (await reportTask(t.id, actor(mai), NOW)).mine[0];
    assert.equal(mine.takers.find((x) => x.mine).status, 'REPORTED');
  });

  it('quản lý không có nhiệm vụ của mình: không nhận được, không được giao, không tự chia dù còn tên trong ca cũ', async () => {
    await Shift.updateOne({ _id: sang._id }, { $set: { staffIds: [manager._id] } });
    const [t] = (await make()).open;
    await assert.rejects(take(t, manager), (e) => e.code === 'FORBIDDEN');
    await assert.rejects(getMyTasks(actor(manager), NOW), (e) => e.code === 'FORBIDDEN');
    await assert.rejects(assignTask(t.id, { userId: String(manager._id), shiftId: String(sang._id) }, ctx(boss), NOW), (e) => e.code === 'NOT_FOUND');
    const must = (await make({ name: 'Quét sàn', mandatory: true })).open.find((x) => x.name === 'Quét sàn');
    assert.ok(!(await holders(must)).includes(String(manager._id)));
  });

  it('nhiều người bấm cùng lúc: không vượt số người và không lệch ca', async () => {
    const [t] = (await make({ needed: 2 })).open;
    const res = await Promise.allSettled([take(t, mai), take(t, phat), take(t, huy, toi), take(t, lan)]);
    const cur = await Task.findById(t.id).lean();
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, cur.takers.length);
    assert.ok(cur.takers.length <= 2);
    if (String(cur.shiftId) === String(toi._id)) assert.deepEqual(cur.takers.map((x) => String(x.userId)), [String(huy._id)]);
    else assert.ok(!cur.takers.some((x) => String(x.userId) === String(huy._id)));
  });

  it('đánh giá từng người → mỗi người được đủ tiền thưởng trong lương; chờ đánh giá thì chưa tính; quản lý không tự duyệt', async () => {
    const [t] = (await make({ needed: 2 })).open;
    await take(t, mai);
    await take(t, lan);
    await checkIn(mai);
    await checkIn(lan);
    await reportTask(t.id, actor(mai), NOW);
    await reportTask(t.id, actor(lan), NOW);
    assert.ok((await titles(boss)).includes('Nhiệm vụ chờ đánh giá'));
    assert.deepEqual((await getMyPay(actor(mai), {}, NOW)).bonus, { amount: 0, pending: 5000, items: [] });
    await approveTaker(t.id, String(mai._id), full, ctx(manager), NOW);
    await assert.rejects(approveTaker(t.id, String(mai._id), full, ctx(boss), NOW), reasonIs('ALREADY_REVIEWED'));
    const b = await approveTaker(t.id, String(lan._id), full, ctx(boss), NOW);
    assert.equal(b.closed[0].status, 'DONE');
    const pay = await getMyPay(actor(mai), {}, NOW);
    assert.deepEqual([pay.bonus.amount, pay.bonus.pending, pay.bonus.items[0].name], [5000, 0, 'Lau kính']);
    assert.equal(pay.summary.amount, 0); // không trộn với tiền giờ công
    assert.equal((await getPayroll({ month: '2026-12' }, NOW)).totals.bonus, 10000);
    assert.equal((await getMyPay(actor(mai), { month: '2026-11' }, NOW)).bonus.amount, 0);
    assert.equal((await getMyTasks(actor(mai), NOW)).bonus.amount, 5000);
    assert.equal(await AuditLog.countDocuments({ action: 'TASK_APPROVE' }), 2);
  });

  it('đánh giá theo %: thưởng × % làm tròn xuống; 0% huỷ thưởng; việc không thưởng cũng phải đánh giá', async () => {
    const [t] = (await make({ reward: 5555 })).open;
    await finish(t, mai);
    assert.equal((await approveTaker(t.id, String(mai._id), { percent: 50 }, ctx(manager), NOW)).closed[0].takers[0].amount, 2777);
    const bad = (await make({ name: 'Lau bàn' })).open.find((x) => x.name === 'Lau bàn');
    await finish(bad, phat);
    await approveTaker(bad.id, String(phat._id), { percent: 0, note: 'Bàn còn dơ' }, ctx(manager), NOW);
    assert.equal((await getMyPay(actor(phat), {}, NOW)).bonus.amount, 0);
    assert.match((await Notification.findOne({ userId: phat._id, title: 'Nhiệm vụ đã được đánh giá' })).message, /0%, không được nhận thưởng.*Bàn còn dơ/);
    assert.equal((await getMyPay(actor(mai), {}, NOW)).bonus.amount, 2777);
    const free = (await make({ name: 'Tưới cây', reward: 0 })).open.find((x) => x.name === 'Tưới cây');
    await take(free, mai);
    assert.equal((await reportTask(free.id, actor(mai), NOW)).mine[0].takers[0].status, 'REPORTED');
  });

  it('chưa đạt → làm lại khi còn ca; ca đã hết thì chỉ đánh giá %', async () => {
    const [t] = (await make()).open;
    await finish(t, mai);
    const b = await rejectTaker(t.id, String(mai._id), { note: 'Còn vết ố' }, ctx(boss), NOW);
    assert.deepEqual([b.open[0].takers[0].status, b.open[0].takers[0].note], ['TAKEN', 'Còn vết ố']);
    await reportTask(t.id, actor(mai), NOW);
    await assert.rejects(rejectTaker(t.id, String(mai._id), { note: 'Còn vết ố' }, ctx(boss), at('2026-12-28T16:30')), reasonIs('SHIFT_OVER'));
  });

  it('giới hạn số việc tự nguyện mỗi ngày, kể cả bấm nhận cùng lúc; việc quản lý giao không tính', async () => {
    const b = await saveSettings({ maxPerDay: 1, excludedIds: [] }, ctx(manager), NOW);
    assert.equal(b.settings.maxPerDay, 1);
    await make({ name: 'A' });
    await make({ name: 'B' });
    const [a, c] = (await make({ name: 'C' })).open;
    const res = await Promise.allSettled([take(a, mai), take(c, mai)]);
    assert.ok(res.filter((r) => r.status === 'fulfilled').length <= 1);
    const held = (await getMyTasks(actor(mai), NOW)).mine;
    if (!held.length) await take(a, mai);
    const other = (await getMyTasks(actor(mai), NOW)).available[0];
    await assert.rejects(take(other, mai), reasonIs('TASK_LIMIT'));
    assert.ok(!(await holders(other)).includes(String(mai._id)));
    await assignTask(other.id, { userId: String(mai._id), shiftId: String(sang._id) }, ctx(manager), NOW);
    assert.equal((await getMyTasks(actor(mai), NOW)).mine.length, 2);
  });

  it('tự chia việc bắt buộc: đều người, trừ người bị loại, 1 thông báo gộp; quản lý gỡ thì không chia lại người đó', async () => {
    const early = at('2026-12-28T06:00');
    await saveSettings({ maxPerDay: 3, excludedIds: [String(lan._id)] }, ctx(boss), early);
    await assert.rejects(saveSettings({ maxPerDay: 3, excludedIds: [String(boss._id)] }, ctx(boss), early), (e) => e.code === 'NOT_FOUND');
    for (const name of ['Quét', 'Lau', 'Rác']) await TaskTemplate.create({ name, mandatory: true, repeat: 'DAILY', reward: 0, needed: 1 });
    await refreshTasks(at('2026-12-28T04:59'));
    assert.equal(await Task.countDocuments({ 'takers.0': { $exists: true } }), 0);
    await refreshTasks(early);
    const rows = await Task.find().lean();
    assert.deepEqual(rows.map((t) => String(t.takers[0].userId)).sort(), [mai, phat, huy].map((u) => String(u._id)).sort());
    assert.deepEqual(await titles(phat), ['Bạn được chia 1 nhiệm vụ bắt buộc']);
    await assert.rejects(returnTask(rows[0]._id, { ...actor(mai), id: String(rows[0].takers[0].userId) }, early), reasonIs('ASSIGNED'));
    const gone = String(rows[0].takers[0].userId);
    await unassignTask(String(rows[0]._id), gone, ctx(boss), early);
    const now = await holders({ id: rows[0]._id });
    assert.ok(now.length === 1 && now[0] !== gone);
  });

  it('chia lúc ca đang chạy: chỉ người đã vào ca; việc 2 người mà không đủ người cùng ca thì để trống', async () => {
    await Shift.deleteOne({ _id: toi._id });
    const [t] = (await make({ mandatory: true, needed: 2 })).open;
    await checkIn(mai);
    await refreshTasks(NOW);
    assert.deepEqual(await holders(t), []);
    await checkIn(phat);
    await refreshTasks(NOW);
    assert.deepEqual((await holders(t)).sort(), [mai, phat].map((u) => String(u._id)).sort());
  });

  it('việc riêng của khu vực / ca: chỉ người đứng khu vực đó trong ca đó', async () => {
    const quay = await WorkPosition.create({ name: 'Quầy' });
    const san = await WorkPosition.create({ name: 'Chạy khu' });
    const mau = await ShiftTemplate.create({ name: 'Ca tối', startTime: '16:00', endTime: '23:00' });
    await Shift.updateOne({ _id: toi._id }, { $set: { templateId: mau._id, assignments: [{ userId: huy._id, positionId: quay._id }, { userId: mai._id, positionId: san._id }] } });
    const b = await make({ name: 'Dọn quầy', mandatory: true, positionId: String(quay._id), shiftTemplateId: String(mau._id) });
    assert.deepEqual([b.open[0].position.name, b.open[0].onlyShift.name, b.open[0].takers[0].fullName], ['Quầy', 'Ca tối', 'Huy']);
    const free = (await make({ name: 'Lau ly', positionId: String(quay._id) })).open.find((x) => x.name === 'Lau ly');
    await assert.rejects(take(free, mai, toi), reasonIs('NOT_IN_AREA'));
    assert.deepEqual((await listCandidates(free.id, NOW)).flatMap((s) => s.staff.map((x) => x.fullName)), ['Huy']);
    await take(free, huy, toi);
    await assert.rejects(make({ positionId: '0'.repeat(24) }), (e) => e.details[0].reason === 'POSITION_GONE');
  });

  it('bắt buộc mà hết ca chưa làm → tính vào chỉ tiêu, mở lại cho ca sau; không đi làm thì không tính', async () => {
    await saveSettings({ maxPerDay: 3, excludedIds: [String(lan._id), String(phat._id)] }, ctx(boss), NOW);
    await Shift.updateOne({ _id: toi._id }, { $set: { staffIds: [huy._id] } });
    await checkIn(mai);
    const [t] = (await make({ mandatory: true })).open;
    assert.deepEqual(await holders(t), [String(mai._id)]);
    await checkIn(huy, toi);
    await refreshTasks(at('2026-12-28T18:00'));
    const cur = await Task.findById(t.id).lean();
    assert.deepEqual([cur.misses.map((x) => [String(x.userId), x.state]), cur.takers.map((x) => String(x.userId))], [[[String(mai._id), 'MISSED']], [String(huy._id)]]);
    assert.ok((await titles(mai)).includes('Nhiệm vụ bắt buộc chưa hoàn thành'));
    await reportTask(t.id, actor(huy), at('2026-12-28T19:00'));
    await approveTaker(t.id, String(huy._id), { percent: 80 }, ctx(boss), at('2026-12-28T19:00'));
    const s = await getTaskStats({ month: '2026-12' }, at('2026-12-28T19:00'));
    assert.deepEqual(s.rows.map((r) => [r.fullName, r.done, r.missed, r.rate, r.bonus]), [['Huy', 1, 0, 80, 4000], ['Mai', 0, 1, 0, 0]]);
    assert.deepEqual(s.shifts, [{ name: 'Ca sáng', done: 0, missed: 1, excused: 0 }, { name: 'Ca tối', done: 1, missed: 0, excused: 0 }]);
    assert.equal((await getMyTasks(actor(mai), at('2026-12-28T19:00'))).stats.missed, 1);
    // Vắng cả ca: việc trả lại, không tính chỉ tiêu
    const mai2 = await plan('Ca sáng', '2026-12-29T08:00', '2026-12-29T16:00', [mai]);
    await refreshTasks(at('2026-12-29T06:00'));
    assert.equal(await Task.countDocuments({ shiftId: mai2._id }), 1);
    await refreshTasks(at('2026-12-29T18:00'));
    assert.equal((await getMyTasks(actor(mai), at('2026-12-29T18:00'))).stats.missed, 1);
    // … nhưng quản lý vẫn thấy tên người không làm trên lịch tuần
    const w = await getTaskWeek({}, actor(boss), at('2026-12-29T18:00'));
    assert.deepEqual(w.tasks.flatMap((x) => x.dropped).map((x) => [x.fullName, x.shiftDate, x.absent]), [['Mai', '2026-12-29', true]]);
    assert.deepEqual(w.tasks.flatMap((x) => x.misses).map((x) => [x.fullName, x.state]), [['Mai', 'MISSED']]);
  });

  it('khách đông không kịp: quản lý đồng ý → không tính; không đồng ý → vẫn tính là chưa hoàn thành, không xin lại được', async () => {
    await Shift.deleteOne({ _id: toi._id });
    await checkIn(mai);
    await checkIn(phat);
    const [t] = (await make({ mandatory: true, needed: 2 })).open;
    const voluntary = (await make({ name: 'Lau ly' })).open.find((x) => x.name === 'Lau ly');
    await take(voluntary, mai);
    await assert.rejects(excuseTask(voluntary.id, { reason: 'Khách đông' }, actor(mai), NOW), reasonIs('NOT_MANDATORY'));
    await excuseTask(t.id, { reason: 'Khách đông' }, actor(mai), NOW);
    await excuseTask(t.id, { reason: 'Khách đông' }, actor(phat), NOW);
    assert.ok((await titles(manager)).includes('Không làm kịp nhiệm vụ'));
    await rejectExcuse(t.id, String(phat._id), { note: 'Ca vắng khách' }, ctx(manager), NOW);
    await assert.rejects(excuseTask(t.id, { reason: 'Khách đông' }, actor(phat), NOW), reasonIs('EXCUSE_USED'));
    const b = await approveExcuse(t.id, String(mai._id), ctx(manager), NOW);
    const now = b.open.find((x) => x.id === t.id);
    assert.deepEqual([now.misses[0].state, now.takers.map((x) => x.fullName), now.staffed], ['EXCUSED', ['Phát'], true]);
    await assert.rejects(approveExcuse(t.id, String(mai._id), ctx(manager), NOW), reasonIs('ALREADY_REVIEWED'));
    const s = await getTaskStats({}, at('2026-12-28T18:00'));
    const of = (name) => s.rows.find((r) => r.fullName === name);
    assert.deepEqual([of('Phát').missed, of('Phát').rate, of('Mai').missed, of('Mai').excused, of('Mai').rate], [1, 0, 0, 1, null]);
    const results = (u) => s.items.filter((x) => x.userId === String(u._id)).map((x) => [x.date, x.name, x.mandatory, x.state, x.percent]);
    assert.deepEqual(results(mai), [['2026-12-28', t.name, true, 'EXCUSED', null]]);
    assert.deepEqual(results(phat), [['2026-12-28', t.name, true, 'MISSED', null]]);
  });

  it('người còn lại vẫn báo xong được khi bạn cùng làm được cho bỏ qua', async () => {
    await Shift.deleteOne({ _id: toi._id });
    await checkIn(mai);
    await checkIn(phat);
    const [t] = (await make({ mandatory: true, needed: 2 })).open;
    await excuseTask(t.id, { reason: 'Khách đông' }, actor(mai), NOW);
    await approveExcuse(t.id, String(mai._id), ctx(boss), NOW);
    await reportTask(t.id, actor(phat), NOW);
    await approveTaker(t.id, String(phat._id), full, ctx(boss), at('2026-12-28T18:00'));
    await refreshTasks(at('2026-12-28T18:01'));
    assert.equal((await Task.findById(t.id)).status, 'DONE');
    const done = (await getTaskStats({}, at('2026-12-28T18:02'))).items.find((x) => x.userId === String(phat._id));
    assert.deepEqual([done.date, done.state, done.percent, done.mandatory], ['2026-12-28', 'DONE', 100, true]);
  });
  // 3 ca mẫu + lịch làm theo mẫu
  const threeShifts = () => ShiftTemplate.create([{ name: 'Ca sáng', startTime: '08:00', endTime: '16:00' }, { name: 'Ca tối', startTime: '16:00', endTime: '23:00' }, { name: 'Ca khuya', startTime: '22:00', endTime: null }]);
  const link = (s, tpl) => Shift.updateOne({ _id: s._id }, { $set: { templateId: tpl._id } });

  it('quản lý giao: kéo vào ngày + ca rồi chọn nhân viên trong lịch; ca trống thì không giao được; dời, đổi người, bỏ, giao lại', async () => {
    const [mau, khac] = await threeShifts();
    await link(await plan('Ca sáng', '2026-12-30T08:00', '2026-12-30T16:00', [mai, phat]), mau);
    await link(await plan('Ca tối', '2026-12-31T16:00', '2026-12-31T23:00', [huy]), khac);
    const b = await make({ name: 'Kiểm kho', mandatory: true, repeat: 'MANUAL' });
    assert.deepEqual([b.open.length, b.unassigned, b.templates[0].progress], [0, 1, { state: 'TODO', date: null }]);
    const templateId = b.templates[0].id;
    const to = (date, tpl, ...who) => ({ date, shiftTemplateId: String(tpl._id), userIds: who.map((u) => String(u._id)) });
    const give = (place, now = NOW) => planTask({ templateId, ...place }, ctx(manager), now);
    let w = await give(to('2026-12-30', mau, mai));
    assert.deepEqual([w.weekStart, w.tasks.length, w.tasks[0].place, w.tasks[0].takers.map((x) => [x.fullName, x.assigned, x.auto]), w.tasks[0].nobody], ['2026-12-28', 1, { date: '2026-12-30', shiftTemplateId: String(mau._id) }, [['Mai', true, false]], false]);
    assert.deepEqual(w.roster.map((r) => [r.date, r.staff.map((x) => x.fullName)]), [['2026-12-30', ['Mai', 'Phát']], ['2026-12-31', ['Huy']]]);
    assert.deepEqual(await titles(mai), ['Bạn được giao nhiệm vụ']);
    await assert.rejects(give(to('2026-12-30', mau, phat)), reasonIs('ALREADY_PLANNED'));
    await assert.rejects(give(to('2026-12-31', mau, mai)), reasonIs('NO_ROSTER'));
    await assert.rejects(give(to('2026-12-31', khac, mai)), reasonIs('NOT_IN_SHIFT'));
    await assert.rejects(give(to('2026-12-30', mau, mai, phat)), reasonIs('TOO_MANY'));
    await assert.rejects(give(to('2026-12-27', mau, mai)), reasonIs('DATE_PAST'));
    await assert.rejects(give(to('2027-06-01', mau, mai)), reasonIs('TOO_FAR'));
    await assert.rejects(give(to('2026-12-28', mau, mai), at('2026-12-28T17:00')), reasonIs('SHIFT_OVER'));
    let board = await getTaskBoard(actor(boss), NOW);
    assert.deepEqual([board.unassigned, board.templates[0].progress], [0, { state: 'DOING', date: '2026-12-30' }]);
    const { id } = w.tasks[0];
    w = await movePlanned(id, to('2026-12-31', khac, huy), ctx(manager), NOW);
    assert.deepEqual(w.tasks.map((t) => [t.place, t.takers[0].fullName]), [[{ date: '2026-12-31', shiftTemplateId: String(khac._id) }, 'Huy']]);
    assert.ok((await titles(mai)).includes('Bạn không còn nhiệm vụ này'));
    await movePlanned(id, to('2026-12-30', mau, mai), ctx(manager), NOW);
    await movePlanned(id, to('2026-12-30', mau, phat), ctx(manager), NOW); // cùng ô: chỉ đổi người
    assert.deepEqual(await holders({ id }), [String(phat._id)]);
    // Người được giao bị rút khỏi ca: ô ghi chưa có người, không tự chia cho người khác
    await Shift.updateOne({ templateId: mau._id, shiftDate: '2026-12-30' }, { $pull: { staffIds: phat._id } });
    await refreshTasks(at('2026-12-30T06:00'));
    w = await getTaskWeek({}, actor(boss), at('2026-12-30T06:00'));
    assert.deepEqual([w.tasks[0].takers.length, w.tasks[0].nobody], [0, true]);
    assert.equal((await getTaskBoard(actor(boss), at('2026-12-30T06:00'))).unassigned, 1);
    assert.equal((await removeFromWeek(id, ctx(manager), at('2026-12-30T06:01'))).tasks.length, 0);
    board = await getTaskBoard(actor(boss), at('2026-12-30T06:01'));
    assert.equal(board.templates[0].progress.state, 'TODO');
    assert.equal((await give(to('2026-12-30', mau, mai), at('2026-12-30T06:02'))).tasks.length, 1); // bỏ rồi vẫn giao lại được
  });

  it('quản lý giao: xong thì thôi, tuần sau không hiện lại; chưa xong → ô cũ chưa hoàn thành kèm tên, quay lại Chưa phân', async () => {
    const [mau] = await threeShifts();
    await link(sang, mau);
    const place = { date: '2026-12-28', shiftTemplateId: String(mau._id), userIds: [String(mai._id)] };
    const a = (await make({ name: 'Kiểm kho', mandatory: true, repeat: 'MANUAL' })).templates[0].id;
    const c = (await make({ name: 'Rửa rèm', mandatory: true, repeat: 'MANUAL' })).templates.find((t) => t.name === 'Rửa rèm').id;
    await checkIn(mai);
    const { id } = (await planTask({ templateId: a, ...place }, ctx(manager), NOW)).tasks[0];
    await planTask({ templateId: c, ...place }, ctx(manager), NOW);
    await reportTask(id, actor(mai), NOW);
    await assert.rejects(movePlanned(id, place, ctx(manager), NOW), reasonIs('HAS_PEOPLE'));
    await approveTaker(id, String(mai._id), full, ctx(manager), NOW);
    const later = at('2026-12-28T18:00'); // hết ca 2 tiếng
    const w = await getTaskWeek({}, actor(boss), later);
    assert.deepEqual(w.tasks.map((t) => [t.name, t.status, t.misses.map((x) => x.fullName)]), [['Kiểm kho', 'DONE', []], ['Rửa rèm', 'MISSED', ['Mai']]]);
    assert.ok((await titles(manager)).includes('Nhiệm vụ bắt buộc chưa phân'));
    const next = at('2027-01-04T10:00');
    const b = await getTaskBoard(actor(boss), next);
    assert.deepEqual(b.templates.map((t) => [t.name, t.progress.state]).sort(), [['Kiểm kho', 'DONE'], ['Rửa rèm', 'TODO']]);
    assert.equal(b.unassigned, 1);
    assert.equal((await getTaskWeek({}, actor(boss), next)).tasks.length, 0);
    assert.equal((await getTaskStats({}, later)).items.filter((x) => x.name === 'Rửa rèm').length, 1); // không đếm thêm 1 dòng không tên
  });

  it('nhiệm vụ mặc định: mỗi ca 1 việc riêng mỗi ngày, tự chia trong ca; ngày sau xem trước; ca trống ghi chưa có người', async () => {
    const [mau, khac, khuya] = await threeShifts();
    await link(sang, mau);
    await link(toi, khac);
    await link(await plan('Ca sáng', '2026-12-30T08:00', '2026-12-30T16:00', [phat]), mau);
    const early = at('2026-12-28T06:00');
    const ids = [mau, khac, khuya].map((s) => String(s._id));
    const b = await make({ name: 'Đổ rác', mandatory: true, shiftTemplateIds: ids }, early);
    assert.deepEqual([b.templates[0].shiftTemplateIds, b.templates[0].progress, b.unassigned], [ids, null, 0]);
    const cells = (w) => w.tasks.map((t) => [t.place.date.slice(8), ids.indexOf(t.place.shiftTemplateId), t.preview, t.nobody, t.takers.length]);
    let w = await getTaskWeek({}, actor(boss), early);
    assert.equal(w.tasks.length, 21); // 3 ca × 7 ngày
    assert.deepEqual(cells(w).filter((c) => c[0] === '28').sort(), [['28', 0, false, false, 1], ['28', 1, false, false, 1], ['28', 2, false, true, 0]]);
    assert.deepEqual(cells(w).filter((c) => c[0] === '30').sort(), [['30', 0, true, false, 0], ['30', 1, true, true, 0], ['30', 2, true, true, 0]]);
    assert.equal(await Task.countDocuments(), 3); // ngày sau chỉ xem trước, chưa ghi
    await assert.rejects(planTask({ templateId: b.templates[0].id, date: '2026-12-30', shiftTemplateId: ids[0], userIds: [String(phat._id)] }, ctx(boss), early), reasonIs('DAILY_AUTO'));
    // Tuần sau chưa có lịch làm thì chưa gắn; có lịch rồi thì hiện
    assert.equal((await getTaskWeek({ week: '2027-01-04' }, actor(boss), early)).tasks.length, 0);
    await link(await plan('Ca tối', '2027-01-05T16:00', '2027-01-05T23:00', [lan]), khac);
    assert.equal((await getTaskWeek({ week: '2027-01-04' }, actor(boss), early)).tasks.length, 21);
    // Ca sáng làm xong, ca tối không làm: đánh dấu riêng
    const morning = w.tasks.find((t) => t.place.date === '2026-12-28' && t.place.shiftTemplateId === ids[0]);
    const who = [mai, phat, lan].find((u) => String(u._id) === morning.takers[0].id);
    await checkIn(who);
    await reportTask(morning.id, actor(who), NOW);
    await approveTaker(morning.id, String(who._id), full, ctx(boss), NOW);
    const evening = w.tasks.find((t) => t.place.date === '2026-12-28' && t.place.shiftTemplateId === ids[1]);
    const lazy = [huy, mai].find((u) => String(u._id) === evening.takers[0].id);
    await checkIn(lazy, toi);
    w = await getTaskWeek({}, actor(boss), at('2026-12-29T07:00'));
    const day = (d) => ids.map((s) => w.tasks.find((t) => t.place.date === d && t.place.shiftTemplateId === s));
    assert.deepEqual(day('2026-12-28').map((t) => [t.status, t.misses.map((x) => x.id)]), [['DONE', []], ['MISSED', [String(lazy._id)]], ['MISSED', []]]);
    assert.deepEqual(day('2026-12-29').map((t) => [t.status, t.preview]), [['OPEN', false], ['OPEN', false], ['OPEN', false]]); // ngày mới, chưa làm
    // Bỏ khỏi hôm nay: không tự sinh lại
    await removeFromWeek(day('2026-12-29')[0].id, ctx(boss), at('2026-12-29T07:01'));
    w = await getTaskWeek({}, actor(boss), at('2026-12-29T07:02'));
    assert.deepEqual(day('2026-12-29').map((t) => !!t), [false, true, true]);
    // Bỏ bớt ca: việc chưa ai nhận của ca đó biến mất, ca còn lại giữ nguyên
    await updateTemplate(b.templates[0].id, { name: 'Đổ rác sau', mandatory: true, repeat: 'DAILY', reward: 0, needed: 1, shiftTemplateIds: [ids[1]] }, ctx(boss), at('2026-12-29T07:03'));
    w = await getTaskWeek({}, actor(boss), at('2026-12-29T07:04'));
    assert.deepEqual(day('2026-12-29').map((t) => t?.name), [undefined, 'Đổ rác sau', undefined]);
    assert.deepEqual(day('2026-12-31').map((t) => t?.preview), [undefined, true, undefined]);
  });

  it('nhiệm vụ mặc định đặt từ trước, chưa chọn ca = mọi ca; việc hôm nay sinh theo cách cũ thì không sinh thêm', async () => {
    const old = await TaskTemplate.create({ name: 'Quét sàn', mandatory: true, repeat: 'DAILY', needed: 1 });
    await refreshTasks(NOW); // chưa có ca mẫu: 1 việc cho cả ngày
    await threeShifts();
    await refreshTasks(NOW);
    assert.equal(await Task.countDocuments({ templateId: old._id }), 1);
    await refreshTasks(at('2026-12-29T05:30'));
    assert.equal(await Task.countDocuments({ templateId: old._id, fromDate: '2026-12-29' }), 3);
  });

  it('mặc định theo khu vực: chỉ chia cho người đứng khu đó, màn Đăng ký lịch báo trước việc của khu', async () => {
    const [mau] = await threeShifts();
    const [quay, lo] = await WorkPosition.create([{ name: 'Quầy' }, { name: 'Bàn lỗ' }]);
    await Shift.updateOne({ _id: sang._id }, { $set: { templateId: mau._id, assignments: [{ userId: mai._id, positionId: quay._id }, { userId: phat._id, positionId: lo._id }] } });
    const early = at('2026-12-28T06:00');
    await make({ name: 'Lau bàn', mandatory: true, positionId: String(lo._id), shiftTemplateIds: [String(mau._id)] }, early);
    const [t] = await Task.find().lean();
    assert.deepEqual(t.takers.map((x) => String(x.userId)), [String(phat._id)]);
    const areas = await listAreaTasks('2027-01-04');
    assert.deepEqual([areas.length, areas[0].positionId, areas[0].shiftTemplateId, areas[0].date], [7, String(lo._id), String(mau._id), '2027-01-04']);
    // Giao tay việc của khu vực: chỉ chọn được người đứng khu đó
    const templateId = (await make({ name: 'Cọ quầy', mandatory: true, repeat: 'MANUAL', positionId: String(quay._id) }, early)).templates.find((x) => x.name === 'Cọ quầy').id;
    const give = (u) => planTask({ templateId, date: '2026-12-28', shiftTemplateId: String(mau._id), userIds: [String(u._id)] }, ctx(manager), early);
    await assert.rejects(give(phat), reasonIs('NOT_IN_AREA'));
    assert.ok((await give(mai)).tasks.some((x) => x.name === 'Cọ quầy' && x.position.name === 'Quầy'));
  });

  it('bảng nhiệm vụ: đưa việc thưởng lên bảng, không trùng; quá hạn → "Chưa phân", không tự chia; phân rồi không ai làm → quay lại', async () => {
    const templateId = (await make({ repeat: 'MANUAL' })).templates[0].id;
    const [mau] = await threeShifts();
    await assert.rejects(planTask({ templateId, date: '2026-12-30', shiftTemplateId: String(mau._id), userIds: [String(phat._id)] }, ctx(boss), NOW), reasonIs('USE_BOARD'));
    let w = await postToBoard(templateId, ctx(manager), NOW);
    assert.deepEqual([w.board.length, w.tasks.length, w.unassigned.length], [1, 0, 0]);
    await assert.rejects(postToBoard(templateId, ctx(manager), NOW), reasonIs('ALREADY_ON_BOARD'));
    assert.equal((await getMyTasks(actor(mai), NOW)).available.length, 1);
    await saveSettings({ maxPerDay: 3, excludedIds: [], boardDays: 2 }, ctx(boss), NOW);
    const thu4 = await plan('Ca sáng', '2026-12-30T08:00', '2026-12-30T16:00', [phat]);
    let b = await getTaskBoard(actor(boss), at('2026-12-29T23:59'));
    assert.deepEqual([b.open[0].mandatory, b.open[0].becomesMandatoryOn, b.rules.mandatoryAfterDays], [false, '2026-12-30', 2]);
    await refreshTasks(at('2026-12-30T06:00'));
    await refreshTasks(at('2026-12-30T09:00'));
    b = await getTaskBoard(actor(boss), at('2026-12-30T09:00'));
    assert.deepEqual([b.unassigned, b.open.length, b.open[0].overdueFrom, b.open[0].takers.length], [1, 1, '2026-12-28', 0]);
    assert.deepEqual(await titles(manager), ['Nhiệm vụ bắt buộc chưa phân']);
    assert.deepEqual(await titles(phat), []);
    w = await getTaskWeek({}, actor(boss), at('2026-12-30T09:00'));
    assert.deepEqual([w.unassigned.length, w.board.length, w.tasks.length], [1, 0, 0]);
    // Giao cho Phát hôm nay: Phát không vào ca → ô đó chưa hoàn thành kèm tên, việc quay lại "Chưa phân" để giao lại
    await link(thu4, mau);
    const { id } = w.unassigned[0];
    w = await movePlanned(id, { date: '2026-12-30', shiftTemplateId: String(mau._id), userIds: [String(phat._id)] }, ctx(manager), at('2026-12-30T09:00'));
    assert.deepEqual([w.unassigned.length, w.tasks.length, w.tasks[0].turned, w.tasks[0].takers[0].fullName], [0, 1, true, 'Phát']);
    w = await getTaskWeek({}, actor(boss), at('2026-12-31T07:00'));
    assert.deepEqual([w.unassigned.length, w.tasks.map((t) => [t.id, t.status, t.dropped.map((x) => x.fullName)])], [1, [[id, 'MISSED', ['Phát']]]]);
    assert.equal((await titles(manager)).length, 2);
    // Giao lại cho người khác, vẫn giữ tiền thưởng
    await link(await plan('Ca sáng', '2026-12-31T08:00', '2026-12-31T16:00', [lan]), mau);
    const again = w.unassigned[0].id;
    await movePlanned(again, { date: '2026-12-31', shiftTemplateId: String(mau._id), userIds: [String(lan._id)] }, ctx(manager), at('2026-12-31T09:00'));
    assert.deepEqual(await holders({ id: again }), [String(lan._id)]);
    assert.equal((await getMyTasks(actor(lan), at('2026-12-31T09:00'))).mine[0].reward, 5000);
  });

  it('bắt buộc mỗi ngày: chỉ người có ca hôm đó thấy; không ai làm → MISSED lúc 6h sáng, ngày mới có việc mới', async () => {
    await saveSettings({ maxPerDay: 3, excludedIds: [mai, phat, huy, lan].map((u) => String(u._id)) }, ctx(boss), NOW);
    await make({ name: 'Đổ rác', mandatory: true });
    assert.equal((await getMyTasks(actor(mai), NOW)).mandatory.length, 1);
    const off = await User.create({ fullName: 'Nghỉ', email: 'off@t.vn', role: 'STAFF', status: 'ACTIVE' });
    assert.equal((await getMyTasks(actor(off), NOW)).mandatory.length, 0);
    let b = await getTaskBoard(actor(boss), at('2026-12-29T05:59'));
    assert.deepEqual(b.open.map((x) => x.fromDate), ['2026-12-28', '2026-12-29']);
    b = await getTaskBoard(actor(boss), at('2026-12-29T06:00'));
    assert.deepEqual([b.open.map((x) => x.fromDate), b.closed.map((x) => [x.fromDate, x.status])], [['2026-12-29'], [['2026-12-28', 'MISSED']]]);
  });

  it('tự nguyện mỗi tuần: 1 việc cho cả tuần; 1 lần: đúng ngày đã chọn', async () => {
    await make({ name: 'Vệ sinh máy lạnh', repeat: 'WEEKLY' });
    const { open } = await getTaskBoard(actor(boss), at('2026-12-30T10:00'));
    assert.deepEqual(open.map((t) => [t.fromDate, t.toDate]), [['2026-12-28', null]]);
    await assert.rejects(make({ repeat: 'ONCE', date: '2026-12-27' }), (e) => e.code === 'VALIDATION_ERROR');
    const once = (await make({ name: 'Treo băng rôn', repeat: 'ONCE', date: '2026-12-30' })).open.find((x) => x.repeat === 'ONCE');
    await assert.rejects(take(once, mai), reasonIs('SHIFT_NOT_FIT')); // ca ngày 28
  });

  it('hết ca 2 tiếng chưa báo xong / bị đổi khỏi ca → trả việc cho người khác, có thông báo', async () => {
    const [t] = (await make()).open;
    await take(t, mai);
    await refreshTasks(at('2026-12-28T17:59'));
    assert.equal((await Task.findById(t.id)).takers.length, 1);
    await refreshTasks(at('2026-12-28T18:00'));
    const cur = await Task.findById(t.id);
    assert.deepEqual([cur.takers.length, cur.shiftId, cur.status], [0, null, 'OPEN']);
    await take(t, huy, toi, at('2026-12-28T18:00'));
    await Shift.updateOne({ _id: toi._id }, { $pull: { staffIds: huy._id } });
    await refreshTasks(at('2026-12-28T18:01'));
    assert.equal((await Task.findById(t.id)).takers.length, 0);
    assert.deepEqual([await titles(mai), await titles(huy)], [['Nhiệm vụ đã được trả lại'], ['Nhiệm vụ đã được trả lại']]);
  });

  it('đã báo xong mà hết ca vẫn duyệt được; người kia chưa báo thì bị trả lại, không mất thưởng của người đã làm', async () => {
    const [t] = (await make({ needed: 2 })).open;
    await take(t, mai);
    await take(t, phat);
    await checkIn(mai);
    await reportTask(t.id, actor(mai), NOW);
    const b = await approveTaker(t.id, String(mai._id), full, ctx(boss), at('2026-12-29T09:00'));
    assert.equal(b.open.find((x) => x.id === t.id)?.takers.length ?? 1, 1);
    await refreshTasks(at('2026-12-29T09:01'));
    const cur = await Task.findById(t.id).lean();
    assert.deepEqual([cur.status, cur.takers.map((x) => x.status)], ['DONE', ['APPROVED']]);
  });

  it('trả việc: tự nhận thì trả được và mở khoá ca; quản lý giao thì không; quản lý bỏ được', async () => {
    const [t] = (await make({ needed: 2 })).open;
    await take(t, mai);
    await returnTask(t.id, actor(mai), NOW);
    await take(t, huy, toi); // ca khác nhận được vì đã mở khoá
    await returnTask(t.id, actor(huy), NOW);
    const cands = await listCandidates(t.id, NOW);
    assert.deepEqual(cands.map((s) => [s.name, s.staff.length]), [['Ca sáng', 3], ['Ca tối', 2]]);
    await assignTask(t.id, { userId: String(phat._id), shiftId: String(sang._id) }, ctx(manager), NOW);
    assert.deepEqual(await titles(phat), ['Bạn được giao nhiệm vụ']);
    assert.deepEqual((await listCandidates(t.id, NOW)).map((s) => [s.name, s.staff.map((x) => x.fullName).sort()]), [['Ca sáng', ['Lan', 'Mai']]]);
    await assert.rejects(returnTask(t.id, actor(phat), NOW), reasonIs('ASSIGNED'));
    await assert.rejects(assignTask(t.id, { userId: String(huy._id), shiftId: String(sang._id) }, ctx(manager), NOW), reasonIs('NOT_IN_SHIFT'));
    await unassignTask(t.id, String(phat._id), ctx(manager), NOW);
    assert.equal((await Task.findById(t.id)).shiftId, null);
  });

  it('sửa nhiệm vụ: việc chưa ai nhận theo nội dung mới và giữ mốc 3 ngày; việc đã nhận giữ tiền cũ; bỏ nhiệm vụ', async () => {
    const b = await make();
    const id = b.templates[0].id;
    const body = { name: 'Lau kính cửa', mandatory: false, repeat: 'DAILY', reward: 7000, needed: 1 };
    let v = await updateTemplate(id, body, ctx(manager), at('2026-12-29T09:00'));
    assert.deepEqual([v.open[0].name, v.open[0].reward, v.open[0].fromDate], ['Lau kính cửa', 7000, '2026-12-28']);
    await take(v.open[0], mai);
    v = await updateTemplate(id, { ...body, reward: 9000 }, ctx(manager), NOW);
    assert.equal(v.open[0].reward, 7000);
    v = await archiveTemplate(id, ctx(manager), NOW);
    assert.deepEqual([v.templates.length, v.open.length], [0, 1]); // Mai đang làm dở vẫn tính
    await assert.rejects(archiveTemplate(id, ctx(manager), NOW), (e) => e.code === 'NOT_FOUND');
  });

  it('nhiều người mở cùng lúc → mỗi kỳ chỉ 1 việc', async () => {
    await make();
    await Task.deleteMany({});
    await Promise.all([1, 2, 3, 4].map(() => refreshTasks(NOW)));
    assert.equal(await Task.countDocuments(), 1);
  });

  it('API: phân quyền + kiểm tra dữ liệu', async () => {
    const auth = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
    const call = (m, url, u) => request(app)[m](`/api/v1/tasks${url}`).set('Authorization', auth(u));
    assert.equal((await request(app).get('/api/v1/tasks/me')).status, 401);
    assert.equal((await call('get', '/me', mai)).status, 200);
    assert.equal((await call('get', '/me', boss)).status, 403);
    assert.equal((await call('get', '/board', mai)).status, 403);
    const body = { name: 'Lau bàn', mandatory: true, repeat: 'DAILY', reward: 0, needed: 1 };
    assert.equal((await call('post', '/templates', mai).send(body)).status, 403);
    for (const bad of [{ positionId: 'x' }, { reward: -1 }, { reward: 1.5 }, { needed: 0 }, { repeat: 'ONCE' }, { repeat: 'WEEKLY' }, { times: 2 }, { name: ' ' }]) assert.equal((await call('post', '/templates', boss).send({ ...body, ...bad })).status, 400);
    assert.equal((await call('get', '/stats?month=2026-13', boss)).status, 400);
    assert.equal((await call('get', '/stats', mai)).status, 403);
    assert.equal((await call('get', '/week?week=2026-12-30', boss)).body.data.weekStart, '2026-12-28');
    assert.equal((await call('get', '/week?week=sai', boss)).status, 400);
    assert.equal((await call('post', '/plan', mai).send({ templateId: 'a'.repeat(24), date: '2027-01-01' })).status, 403);
    assert.equal((await call('post', '/plan', boss).send({ templateId: 'a'.repeat(24), date: '2027-01-01', shiftTemplateId: 'b'.repeat(24), userIds: ['c'.repeat(24)] })).status, 404);
    assert.equal((await call('post', '/plan', boss).send({ templateId: 'a'.repeat(24), date: '2027-01-01', shiftTemplateId: 'b'.repeat(24), userIds: [] })).status, 400);
    assert.equal((await call('put', `/${'a'.repeat(24)}/plan`, boss).send({})).status, 400);
    assert.equal((await call('delete', `/${'a'.repeat(24)}/plan`, boss)).status, 404);
    assert.equal((await call('post', `/board/${'a'.repeat(24)}`, mai)).status, 403);
    assert.equal((await call('post', `/board/${'a'.repeat(24)}`, boss)).status, 404);
    assert.equal((await call('put', '/settings', boss).send({ maxPerDay: 0, excludedIds: [] })).status, 400);
    assert.equal((await call('put', '/settings', boss).send({ maxPerDay: 2, excludedIds: [] })).status, 200);
    const noNote = await call('post', `/${'a'.repeat(24)}/takers/${'b'.repeat(24)}/approve`, boss).send({ percent: 0 });
    assert.equal(noNote.status, 400);
    const res = await call('post', '/templates', boss).send(body);
    assert.equal(res.status, 201);
    assert.equal((await call('get', `/${res.body.data.open[0].id}/candidates`, boss)).status, 200);
    assert.equal((await call('delete', `/templates/${res.body.data.templates[0].id}`, boss)).status, 200);
  });
});
