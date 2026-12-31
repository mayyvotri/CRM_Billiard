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
  approveExcuse, approveTask, archiveTemplate, assignTask, createTemplate, excuseTask, getMyTasks, getTaskBoard, getTaskStats, listCandidates, refreshTasks, rejectExcuse, rejectTask, reportTask, returnTask, saveSettings, takeTask, unassignTask, updateTemplate, getTaskWeek, planTask, movePlanned, removeFromWeek, listAreaTasks } from '../src/services/task.service.js';

// Nhiệm vụ: việc mặc định tự gắn theo khu vực, nhiệm vụ thêm nhân viên tự nhận, thiếu người vẫn làm được, đánh giá → thưởng vào lương.
const at = (s) => new Date(`${s}:00+07:00`);
const NOW = at('2026-12-28T09:00'); // thứ 2
const actor = (u) => ({ id: String(u._id), role: u.role, staffType: u.staffType ?? undefined, permissions: u.permissions });
const ctx = (u) => ({ actor: actor(u), requestId: 'r1' });
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const titles = async (u) => (await Notification.find({ userId: u._id }).sort({ createdAt: 1 }).lean()).map((n) => n.title);
let mai, phat, huy, lan, manager, boss, sang, toi, mauSang, mauToi, mauKhuya;

const plan = (tpl, start, end, list, areas = {}) =>
  Shift.create({ name: tpl.name, templateId: tpl._id, shiftDate: start.slice(0, 10), startAt: at(start), plannedStartAt: at(start), plannedEndAt: at(end), scheduledBy: boss._id, status: 'SCHEDULED', staffIds: list.map((u) => u._id), assignments: list.filter((u) => areas[u.fullName]).map((u) => ({ userId: u._id, positionId: areas[u.fullName]._id })) });
/** Đặt lại người + khu vực của 1 ca: [[người, khu]] */
const stand = (s, ...list) => Shift.updateOne({ _id: s._id }, { $set: { staffIds: list.map(([u]) => u._id), assignments: list.map(([u, p]) => ({ userId: u._id, positionId: p._id })) } });
const make = (o = {}, now = NOW) => createTemplate({ name: 'Lau kính', mandatory: false, repeat: 'MANUAL', reward: 5000, needed: 1, ...o }, ctx(manager), now);
const daily = (name, o = {}, now = NOW) => make({ name, mandatory: true, repeat: 'DAILY', reward: 0, ...o }, now);
const idOf = (b, name = 'Lau kính') => b.templates.find((t) => t.name === name).id;
/** Nhiệm vụ thêm đặt vào 1 ô (mặc định: ca sáng hôm nay), chưa chọn ai */
const post = async (o = {}, { date = '2026-12-28', tpl = mauSang, who = [], now = NOW } = {}) => {
  const templateId = idOf(await make(o, now), o.name);
  const w = await planTask({ templateId, date, shiftTemplateId: String(tpl._id), userIds: who.map((u) => String(u._id)) }, ctx(manager), now);
  return w.tasks.find((t) => t.templateId === templateId);
};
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
    [mauSang, mauToi, mauKhuya] = await ShiftTemplate.create([{ name: 'Ca sáng', startTime: '08:00', endTime: '16:00' }, { name: 'Ca tối', startTime: '16:00', endTime: '23:00' }, { name: 'Ca khuya', startTime: '22:00', endTime: null }], { ordered: true });
    sang = await plan(mauSang, '2026-12-28T08:00', '2026-12-28T16:00', [mai, phat, lan]);
    toi = await plan(mauToi, '2026-12-28T16:00', '2026-12-28T23:00', [huy, mai]);
  });

  const twoAreas = () => WorkPosition.create([{ name: 'Bàn líp', sortOrder: 1 }, { name: 'Quầy', sortOrder: 2 }], { ordered: true });
  const names = (t) => t.takers.map((x) => x.fullName).sort();
  const cell = (w, date, tpl, name) => w.tasks.find((t) => t.place.date === date && t.place.shiftTemplateId === String(tpl._id) && (!name || t.name === name));

  it('mặc định theo khu: ai đứng khu đó thì tự có việc, 2 người cùng khu cùng có; ngày sau hiện ngay khi có lịch', async () => {
    const [lip, quay] = await twoAreas();
    await stand(sang, [mai, lip], [phat, quay], [lan, lip]);
    const thu4 = await plan(mauSang, '2026-12-30T08:00', '2026-12-30T16:00', [phat], { 'Phát': lip });
    const b = await daily('Lau bàn nước', { positionIds: [String(lip._id)], shiftTemplateIds: [String(mauSang._id)] });
    assert.deepEqual([b.templates[0].positions.map((p) => p.name), b.templates[0].needed, b.unassigned], [['Bàn líp'], 1, 0]);
    assert.deepEqual([b.open.length, names(b.open[0]), b.open[0].short], [1, ['Lan', 'Mai'], false]);
    assert.deepEqual(await titles(mai), ['Bạn có 1 nhiệm vụ bắt buộc']);
    assert.deepEqual(await titles(phat), []);
    // Phát: hôm nay đứng quầy nên không có, thứ 4 đứng bàn líp nên thấy trước, chưa thao tác được
    let mine = (await getMyTasks(actor(phat), NOW)).mine;
    assert.deepEqual(mine.map((t) => [t.name, t.fromDate, t.preview, t.shift.name]), [['Lau bàn nước', '2026-12-30', true, 'Ca sáng']]);
    let w = await getTaskWeek({}, actor(boss), NOW);
    assert.deepEqual([names(cell(w, '2026-12-30', mauSang)), cell(w, '2026-12-30', mauSang).preview, cell(w, '2026-12-31', mauSang).nobody], [['Phát'], true, true]);
    assert.equal(cell(w, '2026-12-28', mauToi), undefined); // chỉ ca đã chọn
    assert.equal(await Task.countDocuments(), 1); // ngày sau chỉ tính từ lịch, chưa ghi
    // Việc chung: Mai báo là xong cho cả Lan, quản lý duyệt 1 lần
    await checkIn(mai);
    await checkIn(lan);
    const { id } = b.open[0];
    await reportTask(id, actor(mai), NOW);
    assert.deepEqual((await Task.findById(id)).takers.map((x) => x.status), ['REPORTED', 'REPORTED']);
    assert.ok((await titles(lan)).includes('Việc chung đã được báo xong'));
    assert.match((await Notification.findOne({ userId: boss._id, title: 'Nhiệm vụ chờ đánh giá' })).message, /Mai báo.*Cùng làm: Lan/);
    await assert.rejects(reportTask(id, actor(lan), NOW), reasonIs('ALREADY_REPORTED'));
    await assert.rejects(approveTask(id, full, ctx(lan), NOW), (e) => e.code === 'FORBIDDEN');
    await approveTask(id, { percent: 80 }, ctx(boss), NOW);
    const xong = await Task.findById(id);
    assert.deepEqual([xong.status, xong.takers.map((x) => x.percent)], ['DONE', [80, 80]]);
    // Thứ 4 Phát nghỉ, Huy thay: việc đi theo người thay
    await stand(thu4, [huy, lip]);
    mine = (await getMyTasks(actor(phat), NOW)).mine;
    assert.equal(mine.length, 0);
    assert.equal((await getMyTasks(actor(huy), NOW)).mine[0].fromDate, '2026-12-30');
    w = await getTaskWeek({ week: '2027-01-04' }, actor(boss), NOW);
    assert.equal(w.tasks.length, 0); // tuần sau chưa có lịch làm thì chưa hiện
  });

  it('việc cần 2 khu: chỉ có 1 người thì người đó vẫn làm và báo xong, quản lý thấy thiếu khu nào; đủ 2 khu thì thôi', async () => {
    const [lip, quay] = await twoAreas();
    await stand(sang, [mai, lip]);
    const b = await daily('Đổi nước', { positionIds: [String(lip._id), String(quay._id)], shiftTemplateIds: [String(mauSang._id)] });
    const [t] = b.open;
    assert.deepEqual([b.templates[0].needed, names(t), t.short, t.missing], [2, ['Mai'], true, ['Quầy']]);
    await checkIn(mai);
    await reportTask(t.id, actor(mai), NOW);
    assert.match((await Notification.findOne({ userId: boss._id, title: 'Nhiệm vụ chờ đánh giá' })).message, /chỉ có 1 người làm, thiếu Quầy/);
    // Đã báo xong thì Phát vào khu Quầy cũng không bị gắn thêm việc
    await stand(sang, [mai, lip], [phat, quay]);
    let [cur] = (await getTaskBoard(actor(boss), NOW)).open;
    assert.deepEqual([names(cur), cur.left], [['Mai'], 0]);
    // Làm lại: việc mở lại, Phát đứng Quầy tự có việc, không còn thiếu
    await rejectTask(t.id, { note: 'Còn thiếu nước' }, ctx(boss), NOW);
    [cur] = (await getTaskBoard(actor(boss), NOW)).open;
    assert.deepEqual([names(cur), cur.short, cur.missing], [['Mai', 'Phát'], false, []]);
    // 2 người cùng 1 khu vẫn là thiếu khu kia
    await stand(sang, [mai, lip], [lan, lip]);
    [cur] = (await getTaskBoard(actor(boss), NOW)).open;
    assert.deepEqual([names(cur), cur.short, cur.missing], [['Lan', 'Mai'], true, ['Quầy']]);
    assert.ok((await titles(phat)).includes('Bạn không còn nhiệm vụ này'));
    await checkIn(lan);
    await reportTask(t.id, actor(lan), NOW);
    await approveTask(t.id, full, ctx(boss), NOW);
    assert.equal((await Task.findById(t.id)).status, 'DONE');
    await assert.rejects(daily('X', { positionIds: ['0'.repeat(24)] }), (e) => e.details[0].reason === 'POSITION_GONE');
  });

  it('chọn được nhiều hơn 2 khu', async () => {
    const [lip, quay] = await twoAreas();
    const [lo, ba] = await WorkPosition.create([{ name: 'Bàn lỗ', sortOrder: 3 }, { name: 'Bàn 3C', sortOrder: 4 }], { ordered: true });
    await stand(sang, [mai, lip], [phat, quay], [lan, lo]);
    const b = await daily('Lau bàn nước', { positionIds: [lip, quay, lo, ba].map((p) => String(p._id)), shiftTemplateIds: [String(mauSang._id)] });
    assert.deepEqual([b.templates[0].needed, names(b.open[0]), b.open[0].missing], [4, ['Lan', 'Mai', 'Phát'], ['Bàn 3C']]);
  });

  it('việc chung: người chưa vào ca lúc báo xong không được tính, cũng không bị ghi là chưa làm', async () => {
    const { id } = (await daily('Quét sàn', { reward: 5000, shiftTemplateIds: [String(mauSang._id)] })).open[0];
    await checkIn(mai);
    await checkIn(phat);
    await reportTask(id, actor(mai), NOW);
    const by = (t) => Object.fromEntries(t.takers.map((x) => [x.fullName, x.status]));
    assert.deepEqual(by((await getTaskBoard(actor(boss), NOW)).open[0]), { Mai: 'REPORTED', 'Phát': 'REPORTED', Lan: 'TAKEN' });
    const b = await approveTask(id, { percent: 50 }, ctx(boss), NOW);
    assert.deepEqual([b.closed[0].status, names(b.closed[0]), b.closed[0].misses], ['DONE', ['Mai', 'Phát'], []]);
    await assert.rejects(approveTask(id, full, ctx(boss), NOW), reasonIs('TASK_CLOSED'));
    assert.deepEqual([(await getMyPay(actor(phat), {}, NOW)).bonus.amount, (await getMyPay(actor(lan), {}, NOW)).bonus.amount], [2500, 0]);
    assert.ok((await titles(lan)).includes('Bạn không còn nhiệm vụ này'));
    // Báo hộ mà người kia không làm: quản lý bỏ người đó ra rồi mới duyệt
    const third = (await daily('Lau ly', { shiftTemplateIds: [String(mauSang._id)] })).open.find((t) => t.name === 'Lau ly');
    await reportTask(third.id, actor(mai), NOW);
    await unassignTask(third.id, String(phat._id), ctx(boss), NOW);
    assert.deepEqual(names((await approveTask(third.id, full, ctx(boss), NOW)).closed.find((t) => t.id === third.id)), ['Mai']);
    // Quá hạn mà chưa đánh giá: Lan vào ca trễ cũng không bị tính là chưa làm
    const second = (await daily('Đổ rác', { shiftTemplateIds: [String(mauSang._id)] })).open.find((t) => t.name === 'Đổ rác');
    await reportTask(second.id, actor(phat), NOW);
    await checkIn(lan);
    await refreshTasks(at('2026-12-28T18:00'));
    const cur = await Task.findById(second.id).lean();
    assert.deepEqual([cur.status, cur.takers.length, cur.misses.length], ['OPEN', 2, 0]);
  });

  it('2 người trong nhóm bấm báo xong cùng lúc: không lỗi, quản lý chỉ nhận 1 thông báo', async () => {
    const t = await post({ needed: 2 });
    await take(t, mai);
    await take(t, phat);
    await checkIn(mai);
    await checkIn(phat);
    const res = await Promise.allSettled([reportTask(t.id, actor(mai), NOW), reportTask(t.id, actor(phat), NOW)]);
    assert.ok(res.every((r) => r.status === 'fulfilled' || r.reason.details[0].reason === 'ALREADY_REPORTED'));
    assert.equal((await titles(boss)).filter((x) => x === 'Nhiệm vụ chờ đánh giá').length, 1);
  });

  it('không chọn khu = mọi người trong ca; không báo lúc nửa đêm; người bị loại ra, quản lý, người bị gỡ thì không gắn', async () => {
    const early = at('2026-12-28T00:10');
    await saveSettings({ maxPerDay: 3, excludedIds: [String(lan._id)] }, ctx(boss), early);
    await assert.rejects(saveSettings({ maxPerDay: 3, excludedIds: [String(boss._id)] }, ctx(boss), early), (e) => e.code === 'NOT_FOUND');
    await Shift.updateOne({ _id: sang._id }, { $push: { staffIds: manager._id } });
    const b = await daily('Quét sàn', { shiftTemplateIds: [String(mauSang._id)] }, early);
    assert.deepEqual(names(b.open[0]), ['Mai', 'Phát']);
    await daily('Đổ rác', { shiftTemplateIds: [String(mauSang._id)] }, early);
    assert.deepEqual(await titles(mai), []);
    await refreshTasks(at('2026-12-28T05:00'));
    await refreshTasks(at('2026-12-28T05:10'));
    assert.deepEqual(await titles(mai), ['Bạn có 2 nhiệm vụ bắt buộc']); // gộp, không báo lại
    const { id } = b.open[0];
    await assert.rejects(returnTask(id, actor(mai), NOW), reasonIs('ASSIGNED'));
    await unassignTask(id, String(mai._id), ctx(boss), NOW);
    assert.deepEqual(await holders({ id }), [String(phat._id)]);
    await assert.rejects(getMyTasks(actor(manager), NOW), (e) => e.code === 'FORBIDDEN');
    await assert.rejects(take({ id }, lan), reasonIs('NOT_FREE'));
  });

  it('nhiệm vụ thêm: chỉ thấy của hôm nay và ngày mai, chỉ ngày mình có ca; bấm nhận mới gắn vào mình', async () => {
    await plan(mauSang, '2026-12-29T08:00', '2026-12-29T16:00', [mai]);
    const thu4 = await plan(mauSang, '2026-12-30T08:00', '2026-12-30T16:00', [mai]);
    const templateId = idOf(await make({ needed: 2 }));
    const put = (date, tpl = mauSang) => planTask({ templateId, date, shiftTemplateId: String(tpl._id), userIds: [] }, ctx(manager), NOW);
    for (const d of ['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-02']) await put(d); // thứ 7 chưa có lịch làm vẫn đặt được
    const w = await put('2026-12-28', mauToi);
    assert.deepEqual([w.tasks.length, cell(w, '2027-01-02', mauSang).nobody, w.tasks.some((t) => t.takers.length)], [5, false, false]);
    await assert.rejects(put('2026-12-28'), reasonIs('ALREADY_PLANNED'));
    const seen = async (u, now = NOW) => (await getMyTasks(actor(u), now)).available.map((t) => [t.fromDate, t.onlyShift.name]);
    assert.deepEqual(await seen(mai), [['2026-12-28', 'Ca sáng'], ['2026-12-28', 'Ca tối'], ['2026-12-29', 'Ca sáng']]);
    assert.deepEqual(await seen(phat), [['2026-12-28', 'Ca sáng']]); // mai Phát nghỉ
    assert.equal((await getMyTasks(actor(mai), NOW)).mine.length, 0);
    await assert.rejects(take(cell(w, '2026-12-30', mauSang), mai, thu4), reasonIs('NOT_OPEN_YET'));
    const t = cell(w, '2026-12-28', mauSang);
    const mine = (await take(t, mai)).mine[0];
    assert.deepEqual([mine.shift.name, mine.left, mine.takers[0].mine], ['Ca sáng', 1, true]);
    await assert.rejects(take(t, mai), reasonIs('ALREADY_TAKEN'));
    await assert.rejects(take(t, huy, toi), reasonIs('SHIFT_NOT_FIT'));
    await assert.rejects(take(t, huy), reasonIs('NOT_IN_SHIFT'));
    // Cần 2 mà mới có 1: vẫn báo xong được, nhưng phải vào ca trước
    await assert.rejects(reportTask(t.id, actor(mai), NOW), reasonIs('NOT_CHECKED_IN'));
    await checkIn(mai);
    await reportTask(t.id, actor(mai), NOW);
    await approveTask(t.id, full, ctx(boss), NOW);
    assert.equal((await Task.findById(t.id)).status, 'DONE'); // việc đã xong nên không chờ người thứ 2
    await assert.rejects(take(t, phat), reasonIs('TASK_CLOSED'));
    assert.deepEqual(await seen(mai, at('2026-12-29T09:00')), [['2026-12-29', 'Ca sáng'], ['2026-12-30', 'Ca sáng']]); // hôm sau mới mở việc của thứ 4
  });

  it('nhiệm vụ thêm hết ca không ai nhận: báo quản lý, về danh sách "Chưa ai nhận", không thành bắt buộc; đặt lại hoặc giao thẳng', async () => {
    const t = await post();
    const templateId = t.templateId;
    let b = await getTaskBoard(actor(boss), NOW);
    assert.deepEqual([b.unassigned, b.templates[0].progress], [0, { state: 'DOING', date: '2026-12-28' }]);
    const later = at('2026-12-28T18:00');
    b = await getTaskBoard(actor(boss), later);
    assert.deepEqual([b.unassigned, b.templates[0].progress, b.closed[0].status], [1, { state: 'TODO', date: '2026-12-28' }, 'MISSED']);
    assert.ok((await titles(manager)).includes('Nhiệm vụ thêm chưa ai nhận'));
    assert.equal((await getTaskStats({}, later)).nobody, 0); // không phải việc bắt buộc nên không tính chỉ tiêu
    await plan(mauSang, '2026-12-30T08:00', '2026-12-30T16:00', [phat]);
    const w = await planTask({ templateId, date: '2026-12-30', shiftTemplateId: String(mauSang._id), userIds: [String(phat._id)] }, ctx(manager), later);
    assert.deepEqual([w.tasks.length, names(cell(w, '2026-12-30', mauSang)), cell(w, '2026-12-30', mauSang).mandatory], [2, ['Phát'], false]);
    assert.deepEqual(await titles(phat), ['Bạn được giao nhiệm vụ']);
    assert.equal((await getTaskBoard(actor(boss), later)).unassigned, 0);
  });

  it('nhiều người bấm nhận cùng lúc: không vượt số người', async () => {
    const t = await post({ needed: 2 });
    const res = await Promise.allSettled([take(t, mai), take(t, phat), take(t, lan)]);
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 2);
    assert.equal((await holders(t)).length, 2);
  });

  it('đánh giá 1 lần → mỗi người được đủ tiền thưởng trong lương; chờ đánh giá thì chưa tính; quản lý không tự duyệt', async () => {
    const t = await post({ needed: 2 });
    await take(t, mai);
    await take(t, lan);
    await checkIn(mai);
    await checkIn(lan);
    await reportTask(t.id, actor(mai), NOW);
    assert.ok((await titles(boss)).includes('Nhiệm vụ chờ đánh giá'));
    assert.deepEqual((await getMyPay(actor(mai), {}, NOW)).bonus, { amount: 0, pending: 5000, items: [] });
    const b = await approveTask(t.id, full, ctx(manager), NOW);
    assert.equal(b.closed[0].status, 'DONE');
    const pay = await getMyPay(actor(mai), {}, NOW);
    assert.deepEqual([pay.bonus.amount, pay.bonus.pending, pay.bonus.items[0].name], [5000, 0, 'Lau kính']);
    assert.equal(pay.summary.amount, 0); // không trộn với tiền giờ công
    assert.equal((await getPayroll({ month: '2026-12' }, NOW)).totals.bonus, 10000);
    assert.equal((await getMyPay(actor(mai), { month: '2026-11' }, NOW)).bonus.amount, 0);
    assert.equal((await getMyTasks(actor(mai), NOW)).bonus.amount, 5000);
    assert.equal(await AuditLog.countDocuments({ action: 'TASK_APPROVE' }), 1);
  });

  it('đánh giá theo %: thưởng × % làm tròn xuống; 0% huỷ thưởng; việc không thưởng cũng phải đánh giá', async () => {
    const t = await post({ reward: 5555 });
    await finish(t, mai);
    assert.equal((await approveTask(t.id, { percent: 50 }, ctx(manager), NOW)).closed[0].takers[0].amount, 2777);
    const bad = await post({ name: 'Lau bàn' });
    await finish(bad, phat);
    await approveTask(bad.id, { percent: 0, note: 'Bàn còn dơ' }, ctx(manager), NOW);
    assert.equal((await getMyPay(actor(phat), {}, NOW)).bonus.amount, 0);
    assert.match((await Notification.findOne({ userId: phat._id, title: 'Nhiệm vụ đã được đánh giá' })).message, /0%, không được nhận thưởng.*Bàn còn dơ/);
    assert.equal((await getMyPay(actor(mai), {}, NOW)).bonus.amount, 2777);
    const free = await post({ name: 'Tưới cây', reward: 0 });
    await take(free, mai);
    assert.equal((await reportTask(free.id, actor(mai), NOW)).mine[0].takers[0].status, 'REPORTED');
  });

  it('chưa đạt → làm lại khi còn ca; ca đã hết thì chỉ đánh giá %', async () => {
    const t = await post();
    await finish(t, mai);
    const b = await rejectTask(t.id, { note: 'Còn vết ố' }, ctx(boss), NOW);
    assert.deepEqual([b.open[0].takers[0].status, b.open[0].takers[0].note], ['TAKEN', 'Còn vết ố']);
    await reportTask(t.id, actor(mai), NOW);
    await assert.rejects(rejectTask(t.id, { note: 'Còn vết ố' }, ctx(boss), at('2026-12-28T16:30')), reasonIs('SHIFT_OVER'));
  });

  it('giới hạn số nhiệm vụ thêm mỗi ngày, kể cả bấm nhận cùng lúc; việc quản lý giao không tính', async () => {
    const b = await saveSettings({ maxPerDay: 1, excludedIds: [] }, ctx(manager), NOW);
    assert.equal(b.settings.maxPerDay, 1);
    await post({ name: 'A' });
    const [a, c] = [await post({ name: 'B' }), await post({ name: 'C' })];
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

  it('bắt buộc mà hết ca chưa làm → tính vào chỉ tiêu; không vào ca thì không tính nhưng quản lý vẫn thấy tên', async () => {
    const [lip] = await twoAreas();
    await stand(sang, [mai, lip], [phat, lip]);
    await stand(toi, [huy, lip]);
    await checkIn(mai);
    const b = await daily('Quét sàn', { reward: 5000, positionIds: [String(lip._id)], shiftTemplateIds: [String(mauSang._id), String(mauToi._id)] });
    assert.deepEqual(b.open.map(names), [['Mai', 'Phát'], ['Huy']]);
    await checkIn(huy, toi);
    const late = at('2026-12-28T19:00');
    await refreshTasks(at('2026-12-28T17:59'));
    assert.equal((await Task.findById(b.open[0].id)).takers.length, 2);
    await refreshTasks(at('2026-12-28T18:00')); // hết ca 2 tiếng
    const cur = await Task.findById(b.open[0].id).lean();
    assert.deepEqual([cur.status, cur.misses.map((x) => [String(x.userId), x.state]), cur.dropped.map((x) => String(x.userId))], ['MISSED', [[String(mai._id), 'MISSED']], [String(phat._id)]]);
    assert.ok((await titles(mai)).includes('Nhiệm vụ bắt buộc chưa hoàn thành'));
    await reportTask(b.open[1].id, actor(huy), late);
    await approveTask(b.open[1].id, { percent: 80 }, ctx(boss), late);
    const s = await getTaskStats({ month: '2026-12' }, late);
    assert.deepEqual(s.rows.map((r) => [r.fullName, r.done, r.missed, r.rate, r.bonus]), [['Huy', 1, 0, 80, 4000], ['Mai', 0, 1, 0, 0]]);
    assert.deepEqual(s.shifts, [{ name: 'Ca sáng', done: 0, missed: 1, excused: 0 }, { name: 'Ca tối', done: 1, missed: 0, excused: 0 }]);
    assert.equal((await getMyTasks(actor(mai), late)).stats.missed, 1);
    const w = await getTaskWeek({}, actor(boss), late);
    assert.deepEqual(cell(w, '2026-12-28', mauSang).dropped.map((x) => x.fullName), ['Phát']);
    assert.deepEqual(cell(w, '2026-12-28', mauSang).misses.map((x) => x.fullName), ['Mai']);
  });

  it('khách đông không kịp: quản lý đồng ý → không tính; không đồng ý → vẫn tính là chưa hoàn thành, không xin lại được', async () => {
    await Shift.updateOne({ _id: sang._id }, { $set: { staffIds: [mai._id, phat._id] } });
    await checkIn(mai);
    await checkIn(phat);
    const [t] = (await daily('Quét sàn', { shiftTemplateIds: [String(mauSang._id)] })).open;
    const voluntary = await post({ name: 'Lau ly' });
    await take(voluntary, mai);
    await assert.rejects(excuseTask(voluntary.id, { reason: 'Khách đông' }, actor(mai), NOW), reasonIs('NOT_MANDATORY'));
    await excuseTask(t.id, { reason: 'Khách đông' }, actor(mai), NOW);
    await excuseTask(t.id, { reason: 'Khách đông' }, actor(phat), NOW);
    assert.ok((await titles(manager)).includes('Không làm kịp nhiệm vụ'));
    await rejectExcuse(t.id, String(phat._id), { note: 'Ca vắng khách' }, ctx(manager), NOW);
    await assert.rejects(excuseTask(t.id, { reason: 'Khách đông' }, actor(phat), NOW), reasonIs('EXCUSE_USED'));
    const b = await approveExcuse(t.id, String(mai._id), ctx(manager), NOW);
    const now = b.open.find((x) => x.id === t.id);
    assert.deepEqual([now.misses[0].state, now.takers.map((x) => x.fullName)], ['EXCUSED', ['Phát']]);
    await assert.rejects(approveExcuse(t.id, String(mai._id), ctx(manager), NOW), reasonIs('ALREADY_REVIEWED'));
    const s = await getTaskStats({}, at('2026-12-28T18:00'));
    const of = (name) => s.rows.find((r) => r.fullName === name);
    assert.deepEqual([of('Phát').missed, of('Phát').rate, of('Mai').missed, of('Mai').excused, of('Mai').rate], [1, 0, 0, 1, null]);
    const results = (u) => s.items.filter((x) => x.userId === String(u._id)).map((x) => [x.date, x.name, x.mandatory, x.state, x.percent]);
    assert.deepEqual(results(mai), [['2026-12-28', t.name, true, 'EXCUSED', null]]);
    assert.deepEqual(results(phat), [['2026-12-28', t.name, true, 'MISSED', null]]);
  });

  it('người còn lại vẫn báo xong được khi bạn cùng làm được cho bỏ qua', async () => {
    await Shift.updateOne({ _id: sang._id }, { $set: { staffIds: [mai._id, phat._id] } });
    await checkIn(mai);
    await checkIn(phat);
    const [t] = (await daily('Quét sàn', { shiftTemplateIds: [String(mauSang._id)] })).open;
    await excuseTask(t.id, { reason: 'Khách đông' }, actor(mai), NOW);
    await approveExcuse(t.id, String(mai._id), ctx(boss), NOW);
    await reportTask(t.id, actor(phat), NOW);
    await approveTask(t.id, full, ctx(boss), at('2026-12-28T18:00'));
    await refreshTasks(at('2026-12-28T18:01'));
    assert.equal((await Task.findById(t.id)).status, 'DONE');
    const done = (await getTaskStats({}, at('2026-12-28T18:02'))).items.find((x) => x.userId === String(phat._id));
    assert.deepEqual([done.date, done.state, done.percent, done.mandatory], ['2026-12-28', 'DONE', 100, true]);
  });
  it('quản lý giao: kéo vào ngày + ca rồi chọn nhân viên trong lịch; ca trống thì không giao được; dời, đổi người, bỏ, giao lại', async () => {
    const [mau, khac] = [mauSang, mauToi];
    await Shift.deleteMany({});
    await plan(mau, '2026-12-30T08:00', '2026-12-30T16:00', [mai, phat]);
    await plan(khac, '2026-12-31T16:00', '2026-12-31T23:00', [huy]);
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
    await assert.rejects(give(to('2026-12-30', mau)), reasonIs('NO_PEOPLE'));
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
    const mau = mauSang;
    const place = { date: '2026-12-28', shiftTemplateId: String(mau._id), userIds: [String(mai._id)] };
    const a = (await make({ name: 'Kiểm kho', mandatory: true, repeat: 'MANUAL' })).templates[0].id;
    const c = (await make({ name: 'Rửa rèm', mandatory: true, repeat: 'MANUAL' })).templates.find((t) => t.name === 'Rửa rèm').id;
    await checkIn(mai);
    const { id } = (await planTask({ templateId: a, ...place }, ctx(manager), NOW)).tasks[0];
    await planTask({ templateId: c, ...place }, ctx(manager), NOW);
    await reportTask(id, actor(mai), NOW);
    await assert.rejects(movePlanned(id, place, ctx(manager), NOW), reasonIs('HAS_PEOPLE'));
    await approveTask(id, full, ctx(manager), NOW);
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

  it('quản lý giao 2 người mà hôm đó còn 1: người đó vẫn báo xong được, quản lý thấy chỉ có 1 người làm', async () => {
    const templateId = idOf(await make({ name: 'Kiểm kho', mandatory: true, needed: 2 }), 'Kiểm kho');
    const w = await planTask({ templateId, date: '2026-12-28', shiftTemplateId: String(mauSang._id), userIds: [String(mai._id), String(phat._id)] }, ctx(manager), NOW);
    const { id } = w.tasks[0];
    assert.equal(w.tasks[0].short, false);
    await Shift.updateOne({ _id: sang._id }, { $pull: { staffIds: phat._id } });
    await checkIn(mai);
    await reportTask(id, actor(mai), NOW);
    const [t] = (await getTaskBoard(actor(boss), NOW)).open;
    assert.deepEqual([names(t), t.short, t.left], [['Mai'], true, 0]);
    await approveTask(id, full, ctx(boss), NOW);
    assert.equal((await Task.findById(id)).status, 'DONE');
  });

  it('nhiệm vụ mặc định: mỗi ca 1 việc riêng mỗi ngày; ca trống ghi chưa có người; bỏ khỏi hôm nay, bỏ bớt ca', async () => {
    const early = at('2026-12-28T06:00');
    const ids = [mauSang, mauToi, mauKhuya].map((s) => String(s._id));
    const b = await daily('Đổ rác', { shiftTemplateIds: ids }, early);
    assert.deepEqual([b.templates[0].shiftTemplateIds, b.templates[0].progress, b.unassigned], [ids, null, 0]);
    let w = await getTaskWeek({}, actor(boss), early);
    assert.equal(w.tasks.length, 21); // 3 ca × 7 ngày
    const day = (d) => [mauSang, mauToi, mauKhuya].map((s) => cell(w, d, s));
    assert.deepEqual(day('2026-12-28').map((t) => [t.preview, t.nobody, t.takers.length]), [[false, false, 3], [false, false, 2], [false, true, 0]]);
    assert.deepEqual(day('2026-12-30').map((t) => [t.preview, t.nobody]), [[true, true], [true, true], [true, true]]);
    await assert.rejects(planTask({ templateId: b.templates[0].id, date: '2026-12-28', shiftTemplateId: ids[0], userIds: [String(phat._id)] }, ctx(boss), early), reasonIs('DAILY_AUTO'));
    w = await getTaskWeek({}, actor(boss), at('2026-12-29T07:00'));
    assert.deepEqual(day('2026-12-28').map((t) => t.status), ['MISSED', 'MISSED', 'OPEN']); // ca khuya hết khách: còn trong 2 tiếng sau giờ hết ca
    assert.deepEqual(day('2026-12-29').map((t) => [t.status, t.preview]), [['OPEN', false], ['OPEN', false], ['OPEN', false]]);
    await removeFromWeek(day('2026-12-29')[0].id, ctx(boss), at('2026-12-29T07:01'));
    w = await getTaskWeek({}, actor(boss), at('2026-12-29T07:02'));
    assert.deepEqual(day('2026-12-29').map((t) => !!t), [false, true, true]);
    await updateTemplate(b.templates[0].id, { name: 'Đổ rác sau', mandatory: true, repeat: 'DAILY', reward: 0, needed: 1, shiftTemplateIds: [ids[1]] }, ctx(boss), at('2026-12-29T07:03'));
    w = await getTaskWeek({}, actor(boss), at('2026-12-29T07:04'));
    assert.deepEqual(day('2026-12-29').map((t) => t?.name), [undefined, 'Đổ rác sau', undefined]);
    assert.deepEqual(day('2026-12-31').map((t) => t?.preview), [undefined, true, undefined]);
  });

  it('sửa khu của việc mặc định: người đang tự gắn đổi theo khu mới; màn Đăng ký lịch báo trước; giao tay đúng khu', async () => {
    const [lip, quay] = await twoAreas();
    await stand(sang, [mai, lip], [phat, quay]);
    const body = { name: 'Lau bàn', mandatory: true, repeat: 'DAILY', reward: 0, needed: 1, shiftTemplateIds: [String(mauSang._id)] };
    const b = await createTemplate({ ...body, positionIds: [String(lip._id)] }, ctx(boss), NOW);
    const { id } = b.open[0];
    const v = await updateTemplate(b.templates[0].id, { ...body, reward: 3000, positionIds: [String(quay._id)] }, ctx(boss), NOW);
    assert.deepEqual([names(v.open[0]), v.open[0].reward, v.open[0].id], [['Phát'], 3000, id]);
    const areas = await listAreaTasks('2027-01-04');
    assert.deepEqual([areas.length, areas[0].positionIds, areas[0].shiftTemplateId, areas[0].date], [7, [String(quay._id)], String(mauSang._id), '2027-01-04']);
    const templateId = idOf(await make({ name: 'Cọ quầy', mandatory: true, positionIds: [String(quay._id)] }), 'Cọ quầy');
    const give = (u) => planTask({ templateId, date: '2026-12-28', shiftTemplateId: String(mauSang._id), userIds: [String(u._id)] }, ctx(manager), NOW);
    await assert.rejects(give(mai), reasonIs('NOT_IN_AREA'));
    assert.deepEqual(cell(await give(phat), '2026-12-28', mauSang, 'Cọ quầy').positions.map((p) => p.name), ['Quầy']);
    const free = await post({ name: 'Lau ly', positionIds: [String(quay._id)] });
    await assert.rejects(take(free, mai), reasonIs('NOT_IN_AREA'));
    assert.deepEqual((await listCandidates(free.id, NOW)).flatMap((s) => s.staff.map((x) => x.fullName)), ['Phát']);
    assert.equal((await getMyTasks(actor(mai), NOW)).available.length, 0);
    // Bỏ nhiệm vụ mặc định: người tự gắn không còn việc
    assert.equal((await archiveTemplate(b.templates[0].id, ctx(boss), NOW)).open.some((t) => t.id === id), false);
  });

  it('nhiệm vụ thêm bị rút khỏi ca → trả lại cho người khác, có thông báo; hết ca chưa làm thì đóng', async () => {
    const t = await post();
    await take(t, mai);
    await Shift.updateOne({ _id: sang._id }, { $pull: { staffIds: mai._id } });
    await refreshTasks(NOW);
    const cur = await Task.findById(t.id);
    assert.deepEqual([cur.takers.length, cur.shiftId, cur.status], [0, null, 'OPEN']);
    await take(t, phat);
    await refreshTasks(at('2026-12-28T18:00'));
    assert.equal((await Task.findById(t.id)).status, 'MISSED');
    assert.deepEqual([await titles(mai), await titles(phat)], [['Bạn không còn nhiệm vụ này'], ['Nhiệm vụ đã đóng']]);
  });

  it('đã báo xong mà hết ca vẫn duyệt được; người kia chưa báo thì bị trả lại, không mất thưởng của người đã làm', async () => {
    const t = await post({ needed: 2 });
    await take(t, mai);
    await take(t, phat);
    await checkIn(mai);
    await reportTask(t.id, actor(mai), NOW);
    const b = await approveTask(t.id, full, ctx(boss), at('2026-12-29T09:00'));
    assert.equal(b.open.find((x) => x.id === t.id)?.takers.length ?? 1, 1);
    await refreshTasks(at('2026-12-29T09:01'));
    const cur = await Task.findById(t.id).lean();
    assert.deepEqual([cur.status, cur.takers.map((x) => x.status)], ['DONE', ['APPROVED']]);
  });

  it('trả việc: tự nhận thì trả được; quản lý giao thì không; quản lý bỏ được', async () => {
    const t = await post({ needed: 2 });
    await take(t, mai);
    await returnTask(t.id, actor(mai), NOW);
    assert.deepEqual((await listCandidates(t.id, NOW)).map((s) => [s.name, s.staff.length]), [['Ca sáng', 3]]);
    await assignTask(t.id, { userId: String(phat._id), shiftId: String(sang._id) }, ctx(manager), NOW);
    assert.deepEqual(await titles(phat), ['Bạn được giao nhiệm vụ']);
    await assert.rejects(returnTask(t.id, actor(phat), NOW), reasonIs('ASSIGNED'));
    await assert.rejects(assignTask(t.id, { userId: String(huy._id), shiftId: String(sang._id) }, ctx(manager), NOW), reasonIs('NOT_IN_SHIFT'));
    await unassignTask(t.id, String(phat._id), ctx(manager), NOW);
    assert.equal((await Task.findById(t.id)).shiftId, null);
  });

  it('sửa nhiệm vụ thêm: việc chưa ai nhận theo nội dung mới; việc đã nhận giữ tiền cũ; bỏ nhiệm vụ', async () => {
    const t = await post();
    const body = { name: 'Lau kính cửa', mandatory: false, repeat: 'MANUAL', reward: 7000, needed: 1 };
    let v = await updateTemplate(t.templateId, body, ctx(manager), NOW);
    assert.deepEqual([v.open[0].name, v.open[0].reward], ['Lau kính cửa', 7000]);
    await take(t, mai);
    v = await updateTemplate(t.templateId, { ...body, reward: 9000 }, ctx(manager), NOW);
    assert.equal(v.open[0].reward, 7000);
    v = await archiveTemplate(t.templateId, ctx(manager), NOW);
    assert.deepEqual([v.templates.length, v.open.length], [0, 1]); // Mai đang làm dở vẫn tính
    await assert.rejects(archiveTemplate(t.templateId, ctx(manager), NOW), (e) => e.code === 'NOT_FOUND');
  });

  it('nhiều người mở cùng lúc → mỗi ca chỉ 1 việc', async () => {
    await daily('Quét sàn', { shiftTemplateIds: [String(mauSang._id)] });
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
    for (const bad of [{ positionIds: ['x'] }, { positionIds: Array(51).fill('a'.repeat(24)) }, { mandatory: false }, { reward: -1 }, { reward: 1.5 }, { needed: 0 }, { repeat: 'WEEKLY' }, { times: 2 }, { name: ' ' }]) assert.equal((await call('post', '/templates', boss).send({ ...body, ...bad })).status, 400);
    assert.equal((await call('get', '/stats?month=2026-13', boss)).status, 400);
    assert.equal((await call('get', '/stats', mai)).status, 403);
    assert.equal((await call('get', '/week?week=2026-12-30', boss)).body.data.weekStart, '2026-12-28');
    assert.equal((await call('get', '/week?week=sai', boss)).status, 400);
    assert.equal((await call('post', '/plan', mai).send({ templateId: 'a'.repeat(24), date: '2027-01-01' })).status, 403);
    assert.equal((await call('post', '/plan', boss).send({ templateId: 'a'.repeat(24), date: '2027-01-01', shiftTemplateId: 'b'.repeat(24), userIds: ['c'.repeat(24)] })).status, 404);
    assert.equal((await call('post', '/plan', boss).send({ templateId: 'a'.repeat(24), date: '2027-01-01', shiftTemplateId: 'b'.repeat(24), userIds: [] })).status, 404);
    assert.equal((await call('put', `/${'a'.repeat(24)}/plan`, boss).send({})).status, 400);
    assert.equal((await call('delete', `/${'a'.repeat(24)}/plan`, boss)).status, 404);
    assert.equal((await call('put', '/settings', boss).send({ maxPerDay: 0, excludedIds: [] })).status, 400);
    assert.equal((await call('put', '/settings', boss).send({ maxPerDay: 2, excludedIds: [] })).status, 200);
    const noNote = await call('post', `/${'a'.repeat(24)}/approve`, boss).send({ percent: 0 });
    assert.equal(noNote.status, 400);
    const res = await call('post', '/templates', boss).send(body);
    assert.equal(res.status, 201);
    assert.equal((await call('get', `/${res.body.data.open[0].id}/candidates`, boss)).status, 200);
    assert.equal((await call('delete', `/templates/${res.body.data.templates[0].id}`, boss)).status, 200);
  });
});
