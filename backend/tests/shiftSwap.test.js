import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { Shift } from '../src/models/Shift.js';
import { ShiftSwap } from '../src/models/ShiftSwap.js';
import { Setting } from '../src/models/Setting.js';
import { User } from '../src/models/User.js';
import { acceptSwap, approveSwap, cancelSwap, cancelSwapsOf, createSwap, declineSwap, expireSwaps, getSwapOptions, listMySwaps, listSwapReviews, rejectSwap, swapDeadlines } from '../src/services/shiftSwap.service.js';

// Đổi ca giữa 2 nhân viên: 2 bên đồng ý + quản lý duyệt trước 9 tiếng; quá hạn / từ chối → lịch giữ nguyên.
const at = (s) => new Date(`${s}:00+07:00`);
const NOW = at('2026-12-28T10:00'); // thứ 2
const actor = (u) => ({ id: String(u._id), role: u.role, staffType: u.staffType ?? undefined, permissions: u.permissions });
const ctx = (u) => ({ actor: actor(u), requestId: 'r1' });
const reasonIs = (reason) => (e) => e.details?.[0]?.reason === reason;
const POS = { quay: '6740f1c2a9b3e5d4c2a1aa01', khu: '6740f1c2a9b3e5d4c2a1aa02' };
let mai, phat, boss, manager, a, b;

const roster = (name, start, end, list) =>
  Shift.create({
    name, shiftDate: start.slice(0, 10), startAt: at(start), plannedStartAt: at(start), plannedEndAt: at(end), scheduledBy: boss._id, status: 'SCHEDULED',
    slots: [{ positionId: POS.quay, positionName: 'Quầy', count: 1 }, { positionId: POS.khu, positionName: 'Chạy khu', count: 2 }],
    assignments: list.map(([u, p]) => ({ userId: u._id, positionId: p })), staffIds: list.map(([u]) => u._id),
  });
const staffOf = async (s) => (await Shift.findById(s._id).lean()).staffIds.map(String);
const ask = (now = NOW) => createSwap(actor(mai), { shiftId: String(a._id), targetUserId: String(phat._id), targetShiftId: String(b._id), reason: 'Bận việc nhà' }, now);
const titles = async (u) => (await Notification.find({ userId: u._id }).sort({ createdAt: 1 }).lean()).map((n) => n.title);

// Quản lý bấm "Chốt lịch tuần"
const publish = (weekStart = '2026-12-28') => Setting.create({ _id: `rosterWeek:${weekStart}`, value: { publishedAt: NOW, publishedBy: boss._id, count: 1 } });
const unpublish = () => Setting.deleteMany({ _id: /^rosterWeek:/ });

describe('Đổi ca giữa 2 nhân viên', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    const mk = (fullName, o = {}) => User.create({ fullName, email: `${Math.random().toString(36).slice(2)}@t.vn`, role: 'STAFF', status: 'ACTIVE', ...o });
    mai = await mk('Lê Mai');
    phat = await mk('Võ Phát');
    manager = await mk('Nguyễn Quân', { staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
    boss = await mk('Chủ quán', { role: 'BOSS' });
    a = await roster('Ca sáng', '2026-12-30T08:00', '2026-12-30T16:00', [[mai, POS.quay]]);
    b = await roster('Ca tối', '2026-12-31T16:00', '2026-12-31T23:00', [[phat, POS.khu]]);
    await publish(); // đa số test: lịch tuần đã chốt
  });

  it('hạn: gửi trước 0h ngày có ca, duyệt trước 9 tiếng; ca sáng sớm thì hạn duyệt tới trước', () => {
    const d = swapDeadlines(at('2026-12-30T08:00'), at('2026-12-31T16:00'));
    assert.equal(d.deadlineAt.toISOString(), at('2026-12-29T23:00').toISOString());
    assert.equal(d.submitBy.toISOString(), at('2026-12-29T23:00').toISOString());
    const n = swapDeadlines(at('2026-12-30T22:00'), at('2026-12-31T16:00'));
    assert.equal(n.deadlineAt.toISOString(), at('2026-12-30T13:00').toISOString());
    assert.equal(n.submitBy.toISOString(), at('2026-12-30T00:00').toISOString());
  });

  it('gửi → đồng ý → quản lý duyệt: lịch chỉ đổi khi duyệt, giữ vị trí của từng ca, báo cả hai, có audit', async () => {
    const [sent] = await ask();
    assert.equal(sent.status, 'WAITING_TARGET');
    assert.equal(sent.myRole, 'REQUESTER');
    assert.deepEqual(await titles(phat), ['Có người muốn đổi ca với bạn']);
    assert.equal((await listSwapReviews(actor(boss), NOW)).length, 0); // chưa đủ 2 bên
    await assert.rejects(approveSwap(sent.id, {}, ctx(boss), NOW), reasonIs('ALREADY_REVIEWED'));

    const [accepted] = await acceptSwap(sent.id, actor(phat), NOW);
    assert.equal(accepted.status, 'WAITING_MANAGER');
    assert.deepEqual(await staffOf(a), [String(mai._id)]);
    for (const r of [boss, manager]) assert.deepEqual(await titles(r), ['Yêu cầu đổi ca chờ duyệt']);

    assert.equal((await listSwapReviews(actor(manager), NOW)).length, 1);
    assert.deepEqual(await approveSwap(sent.id, {}, ctx(manager), NOW), []);
    const [sa, sb] = await Promise.all([Shift.findById(a._id).lean(), Shift.findById(b._id).lean()]);
    assert.deepEqual(sa.staffIds.map(String), [String(phat._id)]);
    assert.deepEqual(sb.staffIds.map(String), [String(mai._id)]);
    assert.deepEqual([String(sa.assignments[0].userId), String(sa.assignments[0].positionId)], [String(phat._id), POS.quay]);
    assert.deepEqual([String(sb.assignments[0].userId), String(sb.assignments[0].positionId), sb.assignments[0].source], [String(mai._id), POS.khu, 'MANAGER']);
    assert.ok((await titles(mai)).includes('Đổi ca đã được duyệt'));
    assert.ok((await titles(phat)).includes('Đổi ca đã được duyệt'));
    assert.ok(await AuditLog.exists({ action: 'ROSTER_SWAP_APPROVE', actorId: manager._id }));
  });

  it('không duyệt trước 9 tiếng → tự hết hạn, lịch giữ nguyên, báo cả hai đi làm bình thường', async () => {
    const [s] = await ask();
    await acceptSwap(s.id, actor(phat), NOW);
    assert.deepEqual(await expireSwaps(at('2026-12-29T22:59')), { expired: 0 });
    await assert.rejects(approveSwap(s.id, {}, ctx(boss), at('2026-12-29T23:00')), reasonIs('SWAP_EXPIRED'));
    assert.equal((await ShiftSwap.findById(s.id)).status, 'EXPIRED');
    assert.deepEqual(await staffOf(a), [String(mai._id)]);
    const n = await Notification.findOne({ userId: mai._id, title: 'Đổi ca không được duyệt kịp' });
    assert.match(n.message, /đi làm bình thường: Ca sáng thứ 4 30\/12/);
    assert.ok((await titles(phat)).includes('Đổi ca không được duyệt kịp'));
    assert.deepEqual(await expireSwaps(at('2026-12-29T23:30')), { expired: 0 }); // không báo lần 2
  });

  it('gửi trễ (ngày có ca, hoặc còn dưới 9 tiếng) → SWAP_TOO_LATE', async () => {
    await assert.rejects(ask(at('2026-12-29T23:30')), reasonIs('SWAP_TOO_LATE'));
    await assert.rejects(ask(at('2026-12-30T00:10')), reasonIs('SWAP_TOO_LATE'));
    assert.equal(await ShiftSwap.countDocuments(), 0);
  });

  it('từ chối / không đồng ý / huỷ → lịch giữ nguyên, gửi lại được', async () => {
    const [s1] = await ask();
    await assert.rejects(ask(), reasonIs('SWAP_PENDING'));
    await assert.rejects(declineSwap(s1.id, actor(manager), NOW), (e) => e.code === 'FORBIDDEN');
    assert.equal((await declineSwap(s1.id, actor(phat), NOW))[0].status, 'DECLINED');
    const s2 = (await ask()).find((x) => x.status === 'WAITING_TARGET');
    await cancelSwap(s2.id, actor(mai), NOW);
    const s3 = (await ask()).find((x) => x.status === 'WAITING_TARGET');
    await acceptSwap(s3.id, actor(phat), NOW);
    await rejectSwap(s3.id, { note: 'Tối đông khách' }, ctx(boss), NOW);
    assert.deepEqual((await listMySwaps(actor(mai), NOW)).map((x) => x.status).sort(), ['CANCELLED', 'DECLINED', 'REJECTED']);
    assert.deepEqual([await staffOf(a), await staffOf(b)], [[String(mai._id)], [String(phat._id)]]);
  });

  it('quản lý không có lịch: không đổi ca, không có trong danh sách nhận ca', async () => {
    const m = await roster('Ca tối', '2027-01-01T16:00', '2027-01-01T23:00', [[manager, POS.quay]]);
    await assert.rejects(createSwap(actor(manager), { shiftId: String(m._id), targetUserId: String(phat._id), targetShiftId: String(b._id) }, NOW), (e) => e.code === 'FORBIDDEN');
    await assert.rejects(createSwap(actor(mai), { shiftId: String(a._id), targetUserId: String(manager._id), targetShiftId: String(m._id) }, NOW), reasonIs('MANAGER_NO_SHIFT'));
    // Nhường ca cho quản lý cũng không được
    await assert.rejects(createSwap(actor(mai), { shiftId: String(a._id), targetUserId: String(manager._id) }, NOW), reasonIs('MANAGER_NO_SHIFT'));
    const { candidates, receivers } = await getSwapOptions(actor(mai), { shiftId: String(a._id) }, NOW);
    assert.ok(![...candidates, ...receivers].some((x) => x.user.id === String(manager._id)));
  });

  it('đang chờ mà đồng nghiệp lên quản lý → yêu cầu tự huỷ, lịch giữ nguyên, báo người gửi', async () => {
    await ask();
    await User.updateOne({ _id: phat._id }, { $set: { staffType: 'EMPLOYEE', permissions: ['shift.manage'] } });
    const [row] = await listMySwaps(actor(mai), NOW);
    assert.equal(row.status, 'CANCELLED');
    assert.deepEqual(await staffOf(a), [String(mai._id)]);
    assert.ok((await titles(mai)).includes('Yêu cầu đổi ca đã huỷ'));
  });

  it('trùng giờ với ca khác → không gửi được, không hiện trong danh sách chọn', async () => {
    const free = await getSwapOptions(actor(mai), { shiftId: String(a._id) }, NOW);
    assert.deepEqual(free.mine.map((x) => x.name), ['Ca sáng']);
    assert.deepEqual(free.candidates.map((c) => [c.user.fullName, c.shift.name, c.shift.positionName]), [['Võ Phát', 'Ca tối', 'Chạy khu']]);
    await roster('Ca chiều', '2026-12-31T14:00', '2026-12-31T18:00', [[mai, POS.khu]]);
    await assert.rejects(ask(), reasonIs('SHIFT_OVERLAP'));
    assert.equal((await getSwapOptions(actor(mai), { shiftId: String(a._id) }, NOW)).candidates.length, 0);
  });

  it('đổi xong ai làm 2 ca trong ngày → người duyệt được báo trước, duyệt thì vẫn đổi', async () => {
    await roster('Ca sớm', '2026-12-31T06:00', '2026-12-31T10:00', [[mai, POS.khu]]);
    const [s] = await ask();
    await acceptSwap(s.id, actor(phat), NOW);
    const [r] = await listSwapReviews(actor(boss), NOW);
    assert.deepEqual(r.doubles, [{ user: { id: String(mai._id), fullName: 'Lê Mai' }, date: '2026-12-31' }]);
    await approveSwap(s.id, {}, ctx(boss), NOW);
    assert.deepEqual(await staffOf(b), [String(mai._id)]);
  });

  it('lịch bị đổi trước khi duyệt → SWAP_STALE, yêu cầu vẫn chờ (không đổi nửa chừng)', async () => {
    const [s] = await ask();
    await acceptSwap(s.id, actor(phat), NOW);
    await Shift.updateOne({ _id: b._id }, { $set: { staffIds: [], assignments: [] } });
    await assert.rejects(approveSwap(s.id, {}, ctx(boss), NOW), reasonIs('SWAP_STALE'));
    assert.equal((await ShiftSwap.findById(s.id)).status, 'WAITING_MANAGER');
    assert.deepEqual(await staffOf(a), [String(mai._id)]);
    // Hết hạn: Phát đã bị bỏ khỏi ca → không bảo đi làm ca đó
    await expireSwaps(at('2026-12-29T23:00'));
    const n = await Notification.findOne({ userId: phat._id, title: 'Đổi ca không được duyệt kịp' });
    assert.doesNotMatch(n.message, /đi làm bình thường/);
  });

  it('duyệt 1 lượt → các yêu cầu khác dùng cùng suất làm tự huỷ; 2 người duyệt cùng lúc chỉ 1 lần có hiệu lực', async () => {
    const huy = await User.create({ fullName: 'Đặng Huy', email: 'huy@t.vn', role: 'STAFF', status: 'ACTIVE' });
    const lan = await User.create({ fullName: 'Trần Lan', email: 'lan@t.vn', role: 'STAFF', status: 'ACTIVE' });
    const c = await roster('Ca tối', '2027-01-02T16:00', '2027-01-02T23:00', [[lan, POS.quay]]);
    const [s] = await ask();
    const [other] = await createSwap(actor(lan), { shiftId: String(c._id), targetUserId: String(phat._id), targetShiftId: String(b._id) }, NOW);
    await acceptSwap(s.id, actor(phat), NOW);
    const res = await Promise.allSettled([approveSwap(s.id, {}, ctx(boss), NOW), approveSwap(s.id, {}, ctx(manager), NOW)]);
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
    assert.deepEqual(await staffOf(a), [String(phat._id)]);
    assert.equal((await ShiftSwap.findById(other.id)).status, 'CANCELLED');
  });

  const give = (to = phat, now = NOW) => createSwap(actor(mai), { shiftId: String(a._id), targetUserId: String(to._id), reason: 'Bận việc nhà' }, now);
  it('nhường ca: người nhận xác nhận → quản lý duyệt → chỉ ca đó đổi người, giữ vị trí, ca cũ của người nhận còn nguyên', async () => {
    const [s] = await give();
    assert.deepEqual([s.status, s.targetShift, s.requesterShift.name], ['WAITING_TARGET', null, 'Ca sáng']);
    assert.deepEqual(await titles(phat), ['Có người muốn nhường ca cho bạn']);
    await assert.rejects(ask(), reasonIs('SWAP_PENDING'));
    await acceptSwap(s.id, actor(phat), NOW);
    for (const r of [boss, manager]) assert.deepEqual(await titles(r), ['Yêu cầu nhường ca chờ duyệt']);
    assert.deepEqual(await staffOf(a), [String(mai._id)]);
    const [r] = await listSwapReviews(actor(manager), NOW);
    assert.deepEqual([r.targetShift, r.doubles], [null, []]);
    await approveSwap(s.id, {}, ctx(manager), NOW);
    const sa = await Shift.findById(a._id).lean();
    assert.deepEqual([sa.staffIds.map(String), String(sa.assignments[0].userId), String(sa.assignments[0].positionId)], [[String(phat._id)], String(phat._id), POS.quay]);
    assert.deepEqual(await staffOf(b), [String(phat._id)]);
    for (const u of [mai, phat]) assert.ok((await titles(u)).includes('Nhường ca đã được duyệt'));
    const log = await AuditLog.findOne({ action: 'ROSTER_SWAP_APPROVE' }).lean();
    assert.deepEqual(log.after, { [String(a._id)]: String(phat._id) });
  });

  it('nhường ca: từ chối / huỷ / quản lý từ chối / quá hạn → lịch giữ nguyên; gửi trễ không được', async () => {
    await assert.rejects(give(phat, at('2026-12-30T00:10')), reasonIs('SWAP_TOO_LATE'));
    const next = async () => (await give()).find((x) => x.status === 'WAITING_TARGET');
    await declineSwap((await next()).id, actor(phat), NOW);
    await cancelSwap((await next()).id, actor(mai), NOW);
    const s3 = await next();
    await acceptSwap(s3.id, actor(phat), NOW);
    await rejectSwap(s3.id, { note: 'Cần người quen việc' }, ctx(boss), NOW);
    await next();
    assert.deepEqual(await expireSwaps(at('2026-12-29T23:00')), { expired: 1 });
    assert.deepEqual([await staffOf(a), await staffOf(b)], [[String(mai._id)], [String(phat._id)]]);
    const n = await Notification.findOne({ userId: phat._id, title: 'Nhường ca không được duyệt kịp' });
    assert.match(n.message, /Lịch của bạn không đổi/);
  });

  it('nhường ca: danh sách người nhận bỏ người trùng giờ / đang làm ca đó; người có ca cùng ngày được ghi rõ', async () => {
    const huy = await User.create({ fullName: 'Đặng Huy', email: 'huy@t.vn', role: 'STAFF', status: 'ACTIVE' });
    const lan = await User.create({ fullName: 'Trần Lan', email: 'lan@t.vn', role: 'STAFF', status: 'ACTIVE' });
    await User.create({ fullName: 'Quầy', email: 'quay@t.vn', role: 'STAFF', status: 'ACTIVE', staffType: 'COUNTER' });
    await roster('Ca chiều', '2026-12-30T14:00', '2026-12-30T18:00', [[huy, POS.khu]]);
    await roster('Ca tối', '2026-12-30T18:00', '2026-12-30T23:00', [[phat, POS.khu]]);
    const { receivers } = await getSwapOptions(actor(mai), { shiftId: String(a._id) }, NOW);
    assert.deepEqual(receivers.map((x) => [x.user.fullName, x.sameDay]), [['Trần Lan', false], ['Võ Phát', true]]);
    await assert.rejects(give(huy), reasonIs('SHIFT_OVERLAP'));
    const [s] = await give();
    await acceptSwap(s.id, actor(phat), NOW);
    const [r] = await listSwapReviews(actor(boss), NOW);
    assert.deepEqual(r.doubles, [{ user: { id: String(phat._id), fullName: 'Võ Phát' }, date: '2026-12-30' }]);
    await cancelSwapsOf(String(phat._id));
    assert.equal((await ShiftSwap.findById(s.id)).status, 'CANCELLED');
    assert.equal((await give(lan)).filter((x) => x.status === 'WAITING_TARGET').length, 1);
  });

  it('ca xếp tay (không có vị trí) cũng đổi được', async () => {
    const h = await Shift.create({ name: 'Ca tay', shiftDate: '2027-01-01', startAt: at('2027-01-01T08:00'), plannedStartAt: at('2027-01-01T08:00'), plannedEndAt: at('2027-01-01T12:00'), staffIds: [phat._id, manager._id], scheduledBy: boss._id, status: 'SCHEDULED' });
    const [s] = await createSwap(actor(mai), { shiftId: String(a._id), targetUserId: String(phat._id), targetShiftId: String(h._id) }, NOW);
    await acceptSwap(s.id, actor(phat), NOW);
    await approveSwap(s.id, {}, ctx(boss), NOW);
    assert.deepEqual(await staffOf(h), [String(mai._id), String(manager._id)]);
  });

  it('lịch chưa chốt: đồng nghiệp đồng ý là đổi / nhường luôn, không qua quản lý, không giới hạn lượt', async () => {
    await unpublish();
    const opt = await getSwapOptions(actor(mai), { shiftId: String(a._id) }, NOW);
    assert.deepEqual([opt.mine[0].left, opt.candidates[0].needsManager], [null, false]);
    const [s] = await ask();
    assert.equal(s.needsManager, false);
    assert.equal((await acceptSwap(s.id, actor(phat), NOW))[0].status, 'APPROVED');
    assert.deepEqual([await staffOf(a), await staffOf(b)], [[String(phat._id)], [String(mai._id)]]);
    assert.equal((await listSwapReviews(actor(boss), NOW)).length, 0);
    assert.deepEqual(await titles(boss), []);
    for (const u of [mai, phat]) assert.ok((await titles(u)).includes('Đổi ca đã xong'));
    assert.ok(await AuditLog.exists({ action: 'ROSTER_SWAP_DIRECT', actorId: phat._id }));
    // Nhường nhiều ca liên tiếp vẫn được
    for (const d of ['2027-01-01', '2027-01-02', '2027-01-03']) {
      const x = await roster('Ca sáng', `${d}T08:00`, `${d}T16:00`, [[mai, POS.quay]]);
      const g = (await createSwap(actor(mai), { shiftId: String(x._id), targetUserId: String(phat._id) }, NOW)).find((r) => r.status === 'WAITING_TARGET');
      await acceptSwap(g.id, actor(phat), NOW);
      assert.deepEqual(await staffOf(x), [String(phat._id)]);
    }
  });

  it('lịch chưa chốt nhưng thành 2 ca trong ngày → vẫn chờ quản lý duyệt, không tính lượt', async () => {
    await unpublish();
    await roster('Ca tối', '2026-12-30T18:00', '2026-12-30T23:00', [[phat, POS.khu]]);
    const [s] = await give();
    assert.equal(s.needsManager, true);
    assert.equal((await acceptSwap(s.id, actor(phat), NOW))[0].status, 'WAITING_MANAGER');
    assert.deepEqual(await staffOf(a), [String(mai._id)]);
    assert.equal((await ShiftSwap.findById(s.id)).quotaWeek, null);
  });

  it('lịch đã chốt: mỗi người gửi tối đa 2 lượt trong tuần; lượt bị từ chối không tính; tuần khác tính riêng', async () => {
    const mk = (d) => roster('Ca sáng', `${d}T08:00`, `${d}T16:00`, [[mai, POS.quay]]);
    const [c, d, next] = [await mk('2027-01-01'), await mk('2027-01-02'), await mk('2027-01-05')];
    const giveOf = async (x) => (await createSwap(actor(mai), { shiftId: String(x._id), targetUserId: String(phat._id) }, NOW)).find((r) => r.requesterShift.id === String(x._id) && r.status === 'WAITING_TARGET');
    const s1 = await giveOf(a);
    await acceptSwap(s1.id, actor(phat), NOW);
    await approveSwap(s1.id, {}, ctx(boss), NOW);
    const s2 = await giveOf(c);
    await assert.rejects(giveOf(d), reasonIs('SWAP_LIMIT'));
    const left = async (x) => (await getSwapOptions(actor(mai), {}, NOW)).mine.find((m) => m.id === String(x._id)).left;
    assert.equal(await left(d), 0);
    assert.equal(await left(next), null); // tuần sau chưa chốt
    await declineSwap(s2.id, actor(phat), NOW);
    assert.equal(await left(d), 1);
    assert.equal((await giveOf(d)).needsManager, true);
    // Người nhận không bị trừ lượt của mình
    assert.equal((await getSwapOptions(actor(phat), {}, NOW)).mine[0].left, 2);
  });

  it('gửi lúc chưa chốt, quản lý chốt trước khi đồng nghiệp trả lời → phải duyệt và tính lượt', async () => {
    await unpublish();
    const [s] = await ask();
    await publish();
    assert.equal((await listMySwaps(actor(phat), NOW))[0].needsManager, true);
    assert.equal((await acceptSwap(s.id, actor(phat), NOW))[0].status, 'WAITING_MANAGER');
    assert.equal((await ShiftSwap.findById(s.id)).quotaWeek, '2026-12-28');
    assert.deepEqual(await staffOf(a), [String(mai._id)]);
  });

  it('API: quyền và dữ liệu sai', async () => {
    const tok = (u, permissions = []) => `Bearer ${signToken({ role: u.role, userId: u._id, permissions })}`;
    const call = (m, url, t) => request(app)[m](`/api/v1/roster/swaps${url}`).set('Authorization', t);
    assert.equal((await request(app).get('/api/v1/roster/swaps')).status, 401);
    assert.equal((await call('get', '', tok(mai))).status, 200);
    assert.equal((await call('get', '/options', tok(mai))).status, 200);
    assert.equal((await call('get', '', tok(boss))).status, 403);
    assert.equal((await call('get', '/review', tok(mai))).status, 403);
    assert.equal((await call('get', '/review', tok(boss))).status, 200);
    assert.equal((await call('post', '', tok(mai)).send({ shiftId: 'x' })).status, 400);
    assert.equal((await call('post', `/${a._id}/approve`, tok(mai)).send({})).status, 403);
    assert.equal((await call('post', `/${a._id}/reject`, tok(boss)).send({ note: '' })).status, 400);
    assert.equal((await call('post', `/${a._id}/accept`, tok(phat))).status, 404);
  });
});
