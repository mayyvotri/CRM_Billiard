import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { Reward } from '../src/models/Reward.js';
import { Campaign } from '../src/models/Campaign.js';
import { CustomerVoucher } from '../src/models/CustomerVoucher.js';
import { Voucher } from '../src/models/Voucher.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { RewardRedemption } from '../src/models/RewardRedemption.js';
import { Notification } from '../src/models/Notification.js';
import { PointConfig } from '../src/models/PointConfig.js';
import { User } from '../src/models/User.js';
import { Store } from '../src/models/Store.js';
import { Alert } from '../src/models/Alert.js';
import { runWithStore } from '../src/utils/tenant.js';
import { SEEDS } from '../scripts/seeds/index.js';
import { resolveOrder, runReset, runSeeds } from '../scripts/seed.js';

// Dữ liệu mẫu (scripts/seed.js + scripts/seeds/*.seed.js).
// Phần "mọi module" tự chạy cho module mới đăng ký trong seeds/index.js.
const auth = (customerId) => `Bearer ${signToken({ role: 'CUSTOMER', customerId })}`;

// Số document của mọi collection (kể cả customers: module customers cũng phải chạy lại không trùng, reset sạch)
async function snapshot() {
  const out = {};
  for (const c of await mongoose.connection.db.collections()) {
    out[c.collectionName] = await c.countDocuments();
  }
  return out;
}
const nonEmpty = (snap) => Object.fromEntries(Object.entries(snap).filter(([, n]) => n > 0));
// Khách thật tạo trong test (đầu vào --customer) không tính là dữ liệu mẫu
const REAL = { customers: 1 };

describe('Dữ liệu mẫu', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  // Khách có tài khoản đăng nhập (userId): module notifications gắn thông báo với tài khoản
  const makeCustomer = (code = 'KH000001', phone = '0987654321', pointBalance = 500) =>
    Customer.create({ customerCode: code, fullName: 'Nguyễn Văn Minh', phone, pointBalance, userId: new mongoose.Types.ObjectId() });

  // ---------- Quy ước chung: áp dụng cho MỌI module đã đăng ký ----------
  describe('mọi module', () => {
    it('đăng ký hợp lệ: tên duy nhất, có description/seed/reset, phụ thuộc tồn tại, không vòng', () => {
      const names = SEEDS.map((s) => s.name);
      assert.equal(new Set(names).size, names.length, 'tên module bị trùng');
      for (const s of SEEDS) {
        assert.equal(typeof s.description, 'string', `${s.name}: thiếu description`);
        assert.equal(typeof s.seed, 'function', `${s.name}: thiếu seed()`);
        assert.equal(typeof s.reset, 'function', `${s.name}: thiếu reset()`);
      }
      assert.equal(resolveOrder().length, SEEDS.length);
    });

    for (const s of SEEDS) {
      it(`${s.name}: chạy riêng (kèm phụ thuộc) được; chạy lại không trùng; reset sạch`, async () => {
        // Module cần quán (requiresStore): chạy trong ngữ cảnh 1 quán tạm (quán tính là dữ liệu thật)
        const store = s.requiresStore ? await Store.create({ code: 'CH001', name: 'Quán tạm' }) : null;
        const real = store ? { ...REAL, stores: 1 } : REAL;
        const inStore = (fn) => (store ? runWithStore(store._id, fn) : fn());
        await inStore(() => makeCustomer());
        const opts = { only: [s.name], customerCodes: ['KH000001'] };
        await inStore(() => runSeeds(opts));
        const first = await snapshot();
        assert.notDeepEqual(nonEmpty(first), real, `${s.name}: không tạo dữ liệu nào`);

        await inStore(() => runSeeds(opts));
        assert.deepEqual(await snapshot(), first, `${s.name}: chạy lại bị trùng dữ liệu`);

        // Reset module này + các module phụ thuộc của nó → DB về rỗng
        await inStore(() => runReset({ only: resolveOrder([s.name]).map((x) => x.name) }));
        assert.deepEqual(nonEmpty(await snapshot()), real, `${s.name}: reset còn sót dữ liệu`);
      });
    }

    it('chạy tất cả rồi reset tất cả → sạch; khách (dữ liệu thật) giữ nguyên', async () => {
      await makeCustomer();
      await runSeeds({ customerCodes: ['KH000001'] });
      await runReset();
      assert.deepEqual(nonEmpty(await snapshot()), REAL);
      const real = await Customer.findOne();
      assert.equal(real.customerCode, 'KH000001');
      assert.equal(real.pointBalance, 500); // số dư thật được trả lại sau reset points
    });
  });

  it('--staff + --customer: gắn vào tài khoản thật, không tạo nhân viên mẫu; chạy lại không trùng; reset trả lại nguyên trạng', async () => {
    const store = await Store.create({ code: 'CH001', name: 'Quán thật' });
    const inStore = (fn) => runWithStore(store._id, fn);
    const mk = async (key, role, extra = {}) => {
      const u = await User.create({ fullName: key, email: `${key}@that.vn`, role, status: 'ACTIVE', storeId: store._id, ...extra });
      await inStore(() => mongoose.model('StaffProfile').create({ userId: u._id, employeeCode: `NV-${key}`, template: role === 'BOSS' ? 'BOSS' : 'STAFF' }));
      return u;
    };
    const boss = await mk('boss', 'BOSS');
    const emp = await mk('emp', 'STAFF', { staffType: 'EMPLOYEE' });
    await mk('manager', 'STAFF', { staffType: 'EMPLOYEE', permissions: ['shift.manage'] });
    await mk('counter', 'STAFF', { staffType: 'COUNTER' });
    await mk('mate', 'STAFF', { staffType: 'EMPLOYEE' });
    const customer = await inStore(() => makeCustomer());
    // Quán có sẵn vị trí + ca mẫu, lịch tuần sau tạo qua API như thật
    const token = `Bearer ${signToken({ role: 'BOSS', userId: boss._id, permissions: ['shift.manage'] })}`;
    const setup = (await request(app).get('/api/v1/roster/setup').set('Authorization', token)).body.data;
    const pos = await inStore(() => mongoose.model('WorkPosition').create({ name: 'Quầy', sortOrder: 1 }));
    await inStore(() => mongoose.model('ShiftTemplate').updateMany({}, { $set: { staffing: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, positionId: pos._id, count: 1 })) } }));
    assert.equal(setup.templates.length, 3);
    const board = (await request(app).get('/api/v1/roster/week').set('Authorization', token)).body.data;
    const nextWeek = new Date(Date.parse(board.weekStart) + 7 * 86400000).toISOString().slice(0, 10);
    assert.equal((await request(app).get(`/api/v1/roster/week?weekStart=${nextWeek}`).set('Authorization', token)).status, 200);
    const before = await snapshot();
    const assigned = () => inStore(() => mongoose.model('Shift').countDocuments({ templateId: { $ne: null }, 'staffIds.0': { $exists: true } }));

    const opts = { customerCodes: ['KH000001'], staff: { huy: 'emp@that.vn', quan: 'manager@that.vn', thinh: 'boss@that.vn', mai: 'counter@that.vn', an: 'mate@that.vn' } };
    await inStore(() => runSeeds(opts));
    const first = await snapshot();
    assert.equal(await User.countDocuments({ email: /demo\.diemhen\.vn$/ }), 0);
    assert.ok((await assigned()) >= 2);
    assert.equal(await inStore(() => mongoose.model('Attendance').countDocuments({ userId: emp._id, status: 'OPEN' })), 1);
    assert.notEqual((await Customer.findById(customer._id)).customerTier, 'MEMBER');
    await inStore(() => runSeeds({ customerCodes: ['KH000001'] })); // không truyền lại --staff vẫn nhớ
    assert.deepEqual(await snapshot(), first);

    await inStore(() => runReset());
    assert.deepEqual(nonEmpty(await snapshot()), nonEmpty(before));
    assert.equal(await assigned(), 0);
    const back = await Customer.findById(customer._id);
    assert.deepEqual([back.customerTier, back.tierPoints, back.pointBalance], ['MEMBER', 0, 500]);
    assert.ok((await inStore(() => mongoose.model('StaffProfile').find().lean())).every((p) => !p.wageHistory));

    // Không có đồng nghiệp thứ 2 (vai an) vẫn chạy được, chỉ thiếu dữ liệu đổi ca
    const { an, ...four } = opts.staff;
    await inStore(() => runSeeds({ ...opts, staff: four }));
    assert.equal(await inStore(() => mongoose.model('ShiftSwap').countDocuments()), 0);
    await inStore(() => runReset());
    assert.deepEqual(nonEmpty(await snapshot()), nonEmpty(before));
  });

  // ---------- Runner ----------
  describe('runner', () => {
    it('resolveOrder: phụ thuộc chạy trước; tên sai báo lỗi', () => {
      const order = resolveOrder(['campaigns']).map((s) => s.name);
      assert.deepEqual(order, ['vouchers', 'campaigns']);
      assert.deepEqual(resolveOrder(['points']).map((s) => s.name), ['points']);
      assert.throws(() => resolveOrder(['khong-co']), /Không có module seed "khong-co"/);
    });

    it('resolveOrder: phát hiện phụ thuộc vòng / thiếu module', () => {
      const a = { name: 'a', dependsOn: ['b'] };
      const b = { name: 'b', dependsOn: ['a'] };
      assert.throws(() => resolveOrder([], [a, b]), /Phụ thuộc vòng/);
      assert.throws(() => resolveOrder([], [a]), /chưa đăng ký/);
    });

    it('mã khách không tồn tại → báo lỗi, không ghi gì', async () => {
      await assert.rejects(runSeeds({ customerCodes: ['KH999999'] }), /Không tìm thấy khách có mã KH999999/);
      assert.deepEqual(nonEmpty(await snapshot()), {});
    });

    it('nhiều khách: mỗi khách có dữ liệu riêng', async () => {
      const a = await makeCustomer('KH000002', '0900000002');
      const b = await makeCustomer('KH000003', '0900000003');
      await runSeeds({ customerCodes: ['KH000002', 'KH000003'] });
      assert.equal(await CustomerVoucher.countDocuments({ customerId: a._id }), 4);
      assert.equal(await CustomerVoucher.countDocuments({ customerId: b._id }), 4);
    });
  });

  // ---------- Nội dung từng module: API đọc được, đủ trạng thái hiển thị ----------
  describe('nội dung', () => {
    it('alerts: 4 loại đang mở + 2 đã xử lý cho quán đang seed, chuông Admin; chạy lại không trùng; reset sạch', async () => {
      const store = await Store.create({ code: 'CH001', name: 'Quán mẫu' });
      const admin = await User.create({ fullName: 'Quản trị viên', email: 'admin@diemhen.vn', role: 'ADMIN', status: 'ACTIVE' });
      const inStore = (fn) => runWithStore(store._id, fn);
      await inStore(() => runSeeds({ only: ['alerts'] }));
      await inStore(() => runSeeds({ only: ['alerts'] }));
      const token = `Bearer ${signToken({ role: 'ADMIN', userId: admin._id })}`;
      const open = await request(app).get('/api/v1/admin/alerts').set('Authorization', token);
      assert.equal(open.status, 200);
      assert.deepEqual(open.body.data.map((a) => a.type).sort(), ['LOGIN_LOCKOUT', 'MANUAL_ADJUSTMENTS', 'POINTS_SPIKE', 'REFUND_RATE']);
      assert.ok(open.body.data.every((a) => a.store.code === 'CH001'));
      const resolved = await request(app).get('/api/v1/admin/alerts?status=RESOLVED').set('Authorization', token);
      assert.equal(resolved.body.data.length, 2);
      assert.equal(resolved.body.data[0].resolvedBy.fullName, 'Quản trị viên');
      assert.ok(resolved.body.data.some((a) => a.note) && resolved.body.data.some((a) => !a.note));
      assert.equal((await request(app).get('/api/v1/admin/dashboard').set('Authorization', token)).body.data.openAlerts, 4);
      assert.equal(await Notification.countDocuments({ userId: admin._id, referenceType: 'ALERT' }), 4);

      // Cảnh báo thật không bị reset xoá
      await Alert.create({ storeId: store._id, type: 'POINTS_SPIKE', status: 'RESOLVED', message: 'Cảnh báo thật', lastDetectedAt: new Date(), resolvedAt: new Date() });
      await inStore(() => runReset({ only: ['alerts'] }));
      assert.deepEqual((await Alert.find().lean()).map((a) => a.message), ['Cảnh báo thật']);
      assert.equal(await Notification.countDocuments(), 0);
    });

    it('customers: 10 hồ sơ đủ trạng thái (1 khách chưa có SĐT), sổ điểm khớp số dư, gộp hồ sơ trỏ đúng, không đụng bộ đếm mã', async () => {
      await runSeeds({ only: ['customers'] });
      const all = await Customer.find().sort({ customerCode: 1 });
      assert.equal(all.length, 10);
      assert.ok(all.every((c) => /^KH9000\d{2}$/.test(c.customerCode) && (c.userId !== null) === (c.customerCode === 'KH900002')));
      assert.equal(await User.countDocuments({ role: 'CUSTOMER', email: null, phone: '0390000002' }), 1);
      assert.deepEqual(
        Object.fromEntries(['ACTIVE', 'LOCKED', 'MERGED', 'ANONYMIZED'].map((st) => [st, all.filter((c) => c.status === st).length])),
        { ACTIVE: 7, LOCKED: 1, MERGED: 1, ANONYMIZED: 1 },
      );
      assert.equal(all.find((c) => c.customerCode === 'KH900010').phone, null);
      const by = Object.fromEntries(all.map((c) => [c.customerCode, c]));
      assert.equal(by.KH900006.mergedInto.toString(), by.KH900001._id.toString());
      assert.equal(by.KH900003.pointBalance, 0);
      assert.equal(by.KH900001.pointBalance, 1820);
      assert.equal(by.KH900001.totalPointsSpent, 180);

      // Sổ điểm từng khách: chuỗi số dư liên tục, kết thúc = pointBalance
      for (const c of all) {
        const txs = await PointTransaction.find({ customerId: c._id }).sort({ createdAt: 1 });
        const last = txs.at(-1)?.balanceAfter ?? 0;
        assert.equal(last, c.pointBalance, `${c.customerCode}: sổ điểm lệch số dư`);
        for (let i = 1; i < txs.length; i++) assert.equal(txs[i].balanceBefore, txs[i - 1].balanceAfter);
      }
      assert.equal(await mongoose.connection.db.collection('counters').countDocuments(), 0);

      // Khách mẫu dùng được như khách thật: chạy points cho khách mẫu, reset customers xoá sạch cả phần đó
      await runSeeds({ only: ['points'], customerCodes: ['KH900002'] });
      assert.equal((await Customer.findOne({ customerCode: 'KH900002' })).pointBalance, 640 + 1250);
      await runReset({ only: ['customers'] });
      assert.equal(await Customer.countDocuments(), 0);
      assert.equal(await PointTransaction.countDocuments(), 0);
    });

    it('reconciliations: khách mẫu lệch thật → tạo điều chỉnh được; khách còn đề xuất cũ hiện chờ duyệt; reset trả ví về khớp sổ cái', async () => {
      await runSeeds({ only: ['reconciliations'] });
      await runSeeds({ only: ['reconciliations'] });
      const boss = await User.create({ fullName: 'Chủ quán', email: 'boss-rec@t.vn', role: 'BOSS', status: 'ACTIVE' });
      const token = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
      const base = '/api/v1/points/reconciliations';
      const r = (await request(app).get(`${base}/latest`).set('Authorization', token)).body.data;
      const by = Object.fromEntries(r.mismatches.map((m) => [m.customerCode, m]));
      assert.deepEqual(r.mismatches.map((m) => [m.customerCode, m.diff]), [['KH900001', 150], ['KH900004', -50], ['KH900008', 30]]);
      assert.equal(by.KH900001.proposal, null);
      assert.equal(by.KH900008.proposal.status, 'PENDING_APPROVAL');
      const made = await request(app)
        .post(`${base}/${r.id}/proposals`)
        .set('Authorization', token)
        .set('Idempotency-Key', 'seed-reconciliation-demo')
        .send({ items: r.mismatches.map((m) => ({ customerId: m.customerId, reason: 'Bù sổ cái cho khớp ví' })) });
      assert.deepEqual(made.body.data.created.map((x) => x.points), [150, -50]);
      assert.deepEqual(made.body.data.skipped.map((x) => x.reason), ['ALREADY_PROPOSED']);
      await runReset({ only: ['reconciliations'] });
      assert.equal((await Customer.findOne({ customerCode: 'KH900001' })).pointBalance, 1820);
    });

    it('ví điểm: tỷ lệ quy đổi đang hiệu lực + khách mẫu có / không có điểm sắp hết hạn', async () => {
      await runSeeds({ only: ['customers', 'pointConfigs'] });
      assert.equal(await PointConfig.countDocuments(), 3);
      const summary = async (code) => {
        const c = await Customer.findOne({ customerCode: code });
        const res = await request(app).get('/api/v1/me/points/summary').set('Authorization', auth(c._id));
        assert.equal(res.status, 200);
        return res.body.data;
      };
      // Sắp hết hạn: giao dịch gần nhất 345 ngày trước → còn 20 ngày
      const expiring = await summary('KH900009');
      assert.equal(expiring.pointConfig.name, '[Mẫu] Quy tắc tích điểm hiện hành');
      assert.equal(expiring.pointConfig.conversionAmount, 10000);
      assert.equal(expiring.pointConfig.pointsPerUnit, 1);
      assert.deepEqual(expiring.expiry && [expiring.expiry.points, expiring.expiry.daysLeft, expiring.expiry.expiringSoon], [380, 20, true]);
      assert.equal(expiring.balanceValue, 38000);
      // Còn lâu mới hết hạn / số dư 0 → không cảnh báo
      assert.equal((await summary('KH900004')).expiry.expiringSoon, false);
      assert.equal((await summary('KH900003')).expiry, null);
    });

    it('reset points không đụng sổ điểm của khách mẫu (mã -Cxx)', async () => {
      await runSeeds({ only: ['customers'] });
      await runSeeds({ only: ['points'], customerCodes: ['KH900001'] });
      await runReset({ only: ['points'] });
      const c = await Customer.findOne({ customerCode: 'KH900001' });
      assert.equal(c.pointBalance, 1820);
      assert.equal(await PointTransaction.countDocuments({ customerId: c._id }), 5);
    });

    it('points: sổ điểm khớp số dư; chạy lại không cộng 2 lần; reset trả lại số dư cũ', async () => {
      const c = await makeCustomer('KH000001', '0987654321', 40); // đã có sẵn 40 điểm thật
      await Customer.updateOne({ _id: c._id }, { totalPointsEarned: 40 });
      await runSeeds({ only: ['points'], customerCodes: ['KH000001'] });
      await runSeeds({ only: ['points'], customerCodes: ['KH000001'] });

      const after = await Customer.findById(c._id);
      assert.equal(after.pointBalance, 1290); // 40 + 1.250
      assert.equal(after.totalPointsEarned, 40 + 2105);
      assert.equal(after.totalPointsSpent, 855);

      // Chuỗi số dư liên tục, không âm, kết thúc đúng số dư khách
      const txs = await PointTransaction.find({ customerId: c._id }).sort({ createdAt: 1 });
      assert.equal(txs.length, 21);
      assert.equal(txs[0].balanceBefore, 40);
      for (let i = 0; i < txs.length; i++) {
        assert.equal(txs[i].balanceAfter, txs[i].balanceBefore + txs[i].points);
        assert.ok(txs[i].balanceAfter >= 0);
        if (i > 0) assert.equal(txs[i].balanceBefore, txs[i - 1].balanceAfter);
      }
      assert.equal(txs.at(-1).balanceAfter, 1290);
      assert.deepEqual(
        [...new Set(txs.map((t) => t.type))].sort(),
        ['ADJUSTMENT', 'CLAIM_VOUCHER', 'EARN', 'REDEEM', 'REDEEM_REFUND', 'REVERSAL'],
      );

      // API ví điểm + trang chủ đọc được: 3 trang, có tab cộng/trừ, 5 giao dịch gần nhất
      const list = await request(app).get('/api/v1/me/points/transactions?limit=10').set('Authorization', auth(c._id));
      assert.equal(list.body.meta.total, 21);
      assert.equal(list.body.meta.counts.plus + list.body.meta.counts.minus, 21);
      assert.ok(list.body.meta.counts.minus >= 6);
      const dash = await request(app).get('/api/v1/me/dashboard').set('Authorization', auth(c._id));
      assert.equal(dash.body.data.customer.pointBalance, 1290);
      assert.equal(dash.body.data.recentTransactions[0].points, 265);

      await runReset({ only: ['points'] });
      const restored = await Customer.findById(c._id);
      assert.equal(restored.pointBalance, 40);
      assert.equal(restored.totalPointsEarned, 40);
      assert.equal(restored.totalPointsSpent, 0);
      assert.equal(await PointTransaction.countDocuments(), 0);
    });

    it('points: không có --customer → không ghi gì', async () => {
      const results = await runSeeds({ only: ['points'] });
      assert.deepEqual(results[0].result, { 'giao dịch điểm': 0, 'khách được cộng điểm': 0 });
      assert.equal(await PointTransaction.countDocuments(), 0);
    });

    it('rewards / campaigns / vouchers: API trả đủ trạng thái cho giao diện', async () => {
      const c = await makeCustomer('KH000001', '0987654321', 500);
      await runSeeds({ customerCodes: ['KH000001'] });

      const rewards = await request(app).get('/api/v1/rewards').set('Authorization', auth(c._id));
      assert.equal(rewards.body.data.length, 6);
      const by = Object.fromEntries(rewards.body.data.map((r) => [r.name, r]));
      // Đang giữ 1 Cà phê chưa nhận → chưa đổi thêm được (không giữ trùng quà)
      assert.deepEqual([by['Cà phê Muối Cung Đình quầy Bar'].canRedeem, by['Cà phê Muối Cung Đình quầy Bar'].blockedReason], [false, 'HOLDING_UNUSED']);
      // Combo 2 lần/tuần, lượt đã hủy không tính → đổi được
      assert.deepEqual([by['Combo Bia + Đậu phộng Lounge'].canRedeem, by['Combo Bia + Đậu phộng Lounge'].redeemLimit, by['Combo Bia + Đậu phộng Lounge'].myUsage.used], [true, { count: 2, period: 'WEEK' }, 0]);
      assert.equal(by['Voucher Giảm 50.000đ tổng bill Carom'].outOfStock, true);
      assert.equal(by['Găng tay Bida Predator'].canRedeem, false);

      const campaigns = await request(app).get('/api/v1/campaigns').set('Authorization', auth(c._id));
      assert.deepEqual(campaigns.body.data.map((x) => x.displayStatus).sort(), ['ACTIVE', 'ACTIVE', 'ACTIVE', 'SOLD_OUT', 'UPCOMING']); // + DEMO-CMP-07 (M28)

      const vouchers = await request(app).get('/api/v1/vouchers/my').set('Authorization', auth(c._id));
      assert.deepEqual(vouchers.body.meta.counts, { AVAILABLE: 3, RESERVED: 0, REDEEMED: 1, EXPIRED: 0, CANCELLED: 0, LOCKED: 0 });
      assert.equal(vouchers.body.data.filter((v) => v.expiringSoon).length, 1);
    });

    it('reset vouchers giữ mẫu voucher đang được dữ liệu thật dùng; không đụng quà thật', async () => {
      const c = await makeCustomer();
      await runSeeds({ customerCodes: ['KH000001'] });
      await Reward.create({ name: 'Quà thật', requiredPoints: 100, quantity: 1, remainingQuantity: 1 });
      const coffee = await Voucher.findOne({ name: 'Tặng 1 ly Cà phê Muối' });
      await CustomerVoucher.create({
        voucherCode: 'VC-REAL-1',
        customerId: c._id,
        voucherId: coffee._id,
        issuedAt: new Date(),
        expiresAt: new Date(Date.now() + 86400000),
      });

      const results = Object.fromEntries((await runReset()).map((r) => [r.name, r.result]));
      assert.equal(results.vouchers['mẫu voucher'], 4); // 5 mẫu demo − 1 đang được dữ liệu thật dùng
      assert.equal(results.vouchers['giữ lại (đang dùng)'], 'Tặng 1 ly Cà phê Muối');
      assert.deepEqual((await Reward.find()).map((r) => r.name), ['Quà thật']);
      assert.equal(await CustomerVoucher.countDocuments(), 1);
      assert.equal(await Campaign.countDocuments(), 0);
    });

    it('redemptions: "Quà của tôi" đủ 3 tab + quá hạn; không đụng điểm khách; reset giữ quà đang có lượt đổi thật', async () => {
      const c = await makeCustomer('KH000001', '0987654321', 500);
      await runSeeds({ customerCodes: ['KH000001'], only: ['redemptions'] });
      assert.equal((await Customer.findById(c._id)).pointBalance, 500); // seed không trừ điểm
      assert.equal(await PointTransaction.countDocuments(), 0);

      const res = await request(app).get('/api/v1/me/redemptions').set('Authorization', auth(c._id));
      assert.deepEqual(res.body.meta.counts, { pending: 2, completed: 1, cancelled: 2 });
      assert.deepEqual(res.body.data.map((r) => r.status).sort(), ['CANCELLED', 'COMPLETED', 'EXPIRED', 'PENDING', 'PENDING']);
      assert.ok(res.body.data.every((r) => r.reward && r.redemptionCode.startsWith('DEMO-KH000001-')));
      const cancelled = res.body.data.find((r) => r.status === 'CANCELLED');
      assert.equal(cancelled.refundedPoints, 320);
      assert.ok(cancelled.cancelReason);

      const rewards = await request(app).get('/api/v1/rewards').set('Authorization', auth(c._id));
      assert.ok(rewards.body.data.every((r) => Number.isInteger(r.pickupDays)));

      // Lượt đổi thật trỏ tới quà mẫu → reset giữ quà đó
      const coffee = await Reward.findOne({ name: 'Cà phê Muối Cung Đình quầy Bar' });
      await RewardRedemption.create({
        redemptionCode: 'RED-2026-00001',
        customerId: c._id,
        rewardId: coffee._id,
        pointsUsed: 180,
        pickupDeadline: new Date(Date.now() + 86400000),
      });
      const results = Object.fromEntries((await runReset()).map((r) => [r.name, r.result]));
      assert.equal(results.redemptions['lượt đổi quà'], 5);
      assert.equal(results.rewards['giữ lại (đang dùng)'], 'Cà phê Muối Cung Đình quầy Bar');
      assert.deepEqual((await Reward.find()).map((r) => r.name), ['Cà phê Muối Cung Đình quầy Bar']);
      assert.equal(await RewardRedemption.countDocuments(), 1);
    });

    it('notifications: đủ trạng thái chuông/Trung tâm; bỏ qua khách chưa có tài khoản; reset giữ thông báo thật', async () => {
      const c = await makeCustomer();
      await Customer.create({ customerCode: 'KH000009', fullName: 'Khách tại quầy', phone: '0900000009' });
      const results = Object.fromEntries(
        (await runSeeds({ customerCodes: ['KH000001', 'KH000009'], only: ['notifications'] })).map((r) => [r.name, r.result]),
      );
      assert.deepEqual(results.notifications, { 'thông báo': 10, 'khách chưa có tài khoản (bỏ qua)': 1 });

      const token = `Bearer ${signToken({ role: 'CUSTOMER', customerId: c._id, userId: c.userId })}`;
      const res = await request(app).get('/api/v1/notifications').set('Authorization', token);
      assert.deepEqual(res.body.meta.counts, { all: 10, unread: 5, starred: 2, archived: 0 });
      assert.deepEqual(
        [...new Set(res.body.data.map((n) => n.type))].sort(),
        ['CAMPAIGN', 'EXPIRING', 'POINT_EARN', 'POINT_SPEND', 'VOUCHER'],
      );
      // Có thông báo hôm nay và trước đó, mới nhất trước
      const times = res.body.data.map((n) => Date.parse(n.createdAt));
      assert.deepEqual(times, [...times].sort((a, b) => b - a));
      assert.ok(Date.now() - times[0] < 2 * 3600_000);
      assert.ok(Date.now() - times.at(-1) > 30 * 86400_000);
      assert.ok(res.body.data.filter((n) => n.isRead).every((n) => n.readAt));

      // Thông báo thật không bị reset xoá
      await Notification.create({ userId: c.userId, type: 'SYSTEM', title: 'Thông báo thật', referenceCode: 'RED-2026-00001' });
      const reset = Object.fromEntries((await runReset({ only: ['notifications'] })).map((r) => [r.name, r.result]));
      assert.equal(reset.notifications['thông báo'], 10);
      assert.deepEqual((await Notification.find()).map((n) => n.title), ['Thông báo thật']);
    });

    it('notifications (Boss, M14): phê duyệt gắn yêu cầu mẫu (nhỏ / cần OTP / đã duyệt), cảnh báo, lưu trữ, tin cũ để dọn dẹp', async () => {
      await makeCustomer();
      const boss = await User.create({ fullName: 'Boss thật', email: 'boss@that.vn', role: 'BOSS', status: 'ACTIVE' });
      await runSeeds({ customerCodes: ['KH000001'], only: ['customers', 'pointAdjustments', 'notifications'] });
      const token = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
      const res = await request(app).get('/api/v1/notifications').set('Authorization', token);
      assert.deepEqual(res.body.meta.counts, { all: 6, unread: 3, starred: 1, archived: 1 });
      assert.ok(res.body.meta.pendingApprovals >= 3);
      const approvals = res.body.data.filter((n) => n.approval).map((n) => [n.approval.status, n.approval.requiresOtp]);
      assert.deepEqual(approvals, [['PENDING_APPROVAL', false], ['PENDING_APPROVAL', true], ['APPROVED', false]]);
      const cleaned = await request(app).post('/api/v1/notifications/cleanup').set('Authorization', token);
      assert.equal(cleaned.body.data.archived, 1);
      const reset = Object.fromEntries((await runReset({ only: ['notifications'] })).map((r) => [r.name, r.result]));
      assert.equal(reset.notifications['thông báo'], 17);
    });

    const by8 = (demo) => Object.fromEntries(demo.map((u) => [u.employeeCode, u]));
    it('users (M32): bảng nhân viên đủ trạng thái; đăng nhập thử được; reset giữ tài khoản thật', async () => {
      const realBoss = await User.create({ fullName: 'Boss thật', email: 'boss@that.vn', role: 'BOSS', status: 'ACTIVE' });
      await runSeeds({ only: ['users'] });
      const BOSS = `Bearer ${signToken({ role: 'BOSS', userId: realBoss._id })}`;
      const res = await request(app).get('/api/v1/users').query({ limit: 50 }).set('Authorization', BOSS);
      const demo = res.body.data.filter((u) => u.fullName.endsWith('(mẫu)'));
      assert.equal(demo.length, 9);
      assert.ok(by8(demo)['NV-9001'].extraPermissions.includes('staff.manage'));
      assert.deepEqual([...new Set(demo.map((u) => u.presence))].sort(), ['LOCKED', 'OFFLINE', 'ONLINE', 'ON_SHIFT']);
      assert.deepEqual([...new Set(demo.map((u) => u.template))].sort(), ['BOSS', 'MANAGER', 'STAFF']);
      const by = Object.fromEntries(demo.map((u) => [u.employeeCode, u]));
      assert.equal(by['NV-9003'].lockReason, 'Nghỉ việc / Chấm dứt hợp đồng lao động');
      assert.equal(by['NV-9005'].mustChangePassword, true);
      assert.deepEqual(by['NV-9006'].revokedPermissions, ['invoice.cancel']);
      assert.deepEqual(by['NV-9006'].extraPermissions, ['point.view']);
      assert.equal(by['NV-9002'].lastLogin.device, 'Chrome · Windows');
      assert.equal(res.body.meta.summary.onShift, 1);

      // Đăng nhập thử bằng mật khẩu mẫu; tài khoản mật khẩu tạm bị bắt đổi; tài khoản khóa bị chặn
      const login = (email, password) => request(app).post('/api/v1/auth/login').send({ email, password });
      assert.equal((await login('mai@demo.diemhen.vn', 'Demo@12345')).status, 200);
      assert.equal((await login('minh@demo.diemhen.vn', 'Tam@12345')).body.error.details[0].reason, 'PASSWORD_CHANGE_REQUIRED');
      assert.equal((await login('phat@demo.diemhen.vn', 'Demo@12345')).status, 423);
      // Nhân viên không có email: đăng nhập bằng SĐT + mã OTP
      assert.equal(by['NV-9008'].email, null);
      const otp = await request(app).post('/api/v1/auth/login').send({ phone: '0390090008', password: '246810' });
      assert.equal(otp.body.error.details[0].reason, 'PASSWORD_CHANGE_REQUIRED');

      // Seed không sửa bộ đếm mã NV thật
      assert.equal(await mongoose.connection.db.collection('counters').countDocuments({ _id: 'employeeCode' }), 0);
      await runReset({ only: ['users'] });
      assert.deepEqual((await User.find()).map((u) => u.email), ['boss@that.vn']);
    });

    it('payroll (lương): mức quán + Huy khuya 30k chia giờ khuya, Quân 26k sắp lên 28k; không đè mức thật; reset sạch', async () => {
      await runSeeds({ only: ['users', 'attendance', 'payroll'] });
      const boss = await User.create({ fullName: 'Chủ quán', email: 'boss-pay@t.vn', role: 'BOSS', status: 'ACTIVE' });
      const get = () => request(app).get('/api/v1/payroll').set('Authorization', `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`);
      let res = await get();
      assert.equal(res.status, 200);
      assert.equal(res.body.data.store.current.eveningRate, 25000);
      assert.equal(res.body.data.overtime.current.rate, 40000);
      const huy = res.body.data.rows.find((r) => r.fullName.startsWith('Đặng Quốc Huy'));
      assert.deepEqual(huy.wage.hourlyRate, 30000);
      assert.equal(huy.wage.nightShift, true);
      assert.equal(huy.wage.overtimeRate, 45000);
      assert.deepEqual([huy.pay.advance, huy.pay.shirtHold, huy.entry.note], [300000, 150000, 'Thế ca An']);
      const quan = res.body.data.rows.find((r) => r.fullName.startsWith('Nguyễn Quân'));
      assert.equal(quan.upcomingWage.hourlyRate, 28000);
      // Chủ quán đã tự đặt mức → seed không đè
      await mongoose.model('Setting').updateOne({ _id: 'payrollRates' }, { $set: { 'value.history.0.demo': false, 'value.history.0.eveningRate': 27000 } });
      await runSeeds({ only: ['payroll'] });
      assert.equal((await get()).body.data.store.current.eveningRate, 27000);
      await mongoose.model('Setting').updateOne({ _id: 'payrollRates' }, { $set: { 'value.history.0.demo': true } });
      await runReset({ only: ['payroll'] });
      res = await get();
      assert.equal(res.body.data.store.current, null);
      assert.equal(res.body.data.overtime.current, null);
      assert.ok(res.body.data.rows.every((r) => r.wage === null && r.pay.advance === 0));
      assert.equal(await mongoose.model('PayrollSheet').countDocuments(), 0);
    });

    it('roster (thiết lập ca): 2 vị trí, 4 ca mẫu đủ trạng thái; định biên khác theo thứ; reset xong lần mở sau có lại 3 ca mặc định', async () => {
      await runSeeds({ only: ['roster'] });
      const boss = await User.create({ fullName: 'Chủ quán', email: 'boss-roster@t.vn', role: 'BOSS', status: 'ACTIVE' });
      const get = () => request(app).get('/api/v1/roster/setup').set('Authorization', `Bearer ${signToken({ role: 'BOSS', userId: boss._id, permissions: ['shift.manage'] })}`);
      const d = (await get()).body.data;
      assert.deepEqual(d.positions.map((p) => p.name), ['DEMO-Quầy', 'DEMO-Chạy khu']);
      const t = Object.fromEntries(d.templates.map((x) => [x.name, x]));
      assert.equal(t['DEMO-Ca khuya'].untilClose, true);
      assert.equal(t['DEMO-Ca đêm cuối tuần'].overnight, true);
      assert.deepEqual(t['DEMO-Ca đêm cuối tuần'].staffing, []);
      const khu = d.positions[1].id;
      const toi = (wd) => t['DEMO-Ca tối'].staffing.find((s) => s.weekday === wd && s.positionId === khu).count;
      assert.equal(toi(1), 3);
      assert.equal(toi(7), 5);
      assert.deepEqual([...new Set(t['DEMO-Ca khuya'].staffing.map((s) => s.weekday))], [5, 6, 7]);
      // Lịch tuần sau: Huy đã đăng ký Ca tối thứ 2 (Quầy) + Ca khuya thứ 6 (Quầy, hết chỗ); An Ca sáng thứ 3
      await runSeeds({ only: ['users', 'roster'] });
      const huy = await User.findOne({ email: 'huy@demo.diemhen.vn' }).lean();
      const mine = await mongoose.model('Shift').find({ staffIds: huy._id, templateId: { $ne: null } }).sort({ startAt: 1 }).lean();
      assert.deepEqual(mine.map((s) => s.name), ['DEMO-Ca tối', 'DEMO-Ca khuya']);
      assert.equal(mine[1].untilClose, true);
      assert.equal(mine[1].assignments.length, mine[1].slots.find((x) => x.positionName === 'DEMO-Quầy').count);
      const an = await User.findOne({ email: 'an@demo.diemhen.vn' }).lean();
      const byManager = await mongoose.model('Shift').findOne({ 'assignments.userId': an._id, 'assignments.source': 'MANAGER' }).lean();
      assert.equal(byManager.name, 'DEMO-Ca tối');
      await runReset({ only: ['roster'] });
      assert.equal(await mongoose.model('Shift').countDocuments({ templateId: { $ne: null } }), 0);
      assert.deepEqual((await get()).body.data.templates.map((x) => x.name), ['Ca sáng', 'Ca tối', 'Ca khuya']);
    });

    it('staff (M36): dashboard của NV-9002 đủ KPI, biểu đồ, 4 loại việc, hoạt động; không đụng điểm khách; reset trả createdBy', async () => {
      await runSeeds({ only: ['staff'] });
      const mai = await User.findOne({ email: 'mai@demo.diemhen.vn' });
      const snapCustomers = () =>
        Customer.find({ customerCode: /^KH9000/ }, { customerCode: 1, pointBalance: 1, totalSpent: 1, totalVisits: 1 }).sort({ customerCode: 1 }).lean();
      const before = await snapCustomers();
      const get = (range) =>
        request(app).get('/api/v1/staff/dashboard').query({ range }).set('Authorization', `Bearer ${signToken({ role: 'STAFF', userId: mai._id })}`);

      const d = (await get('shift')).body.data;
      assert.equal(d.shift.status, 'OPEN');
      assert.equal(d.period.effectiveRange, 'shift');
      assert.equal(d.kpis.paidInvoices.value, 14);
      assert.equal(d.kpis.paidInvoices.pendingCount, 2);
      assert.notEqual(d.kpis.paidInvoices.changePercent, null);
      const r = d.kpis.revenue;
      assert.ok(r.cash > 0 && r.transfer > 0 && r.other > 0);
      assert.equal(r.cash + r.transfer + r.other, r.value);
      assert.equal(d.kpis.handedOut.vouchers, 3);
      assert.equal(d.kpis.handedOut.gifts, 2);
      assert.equal(d.chart.buckets.reduce((s, b) => s + b.invoices, 0), 14);
      assert.deepEqual([...new Set(d.tasks.map((t) => t.type))].sort(), ['ADJUSTMENT_REQUEST', 'PENDING_INVOICE', 'REDEMPTION_PICKUP', 'UNATTACHED_INVOICE']);
      assert.equal(d.tasks.filter((t) => t.type === 'UNATTACHED_INVOICE').length, 2); // HĐ quá 24h không hiện
      assert.ok(new Set(d.activities.map((a) => a.type)).size >= 3);
      assert.ok((await get('7d')).body.data.chart.buckets.filter((b) => b.invoices > 0).length >= 6);

      // Chạy lại không đổi số dư / chi tiêu của khách mẫu
      await runSeeds({ only: ['staff'] });
      assert.deepEqual(await snapCustomers(), before);
      assert.equal(await Customer.countDocuments({ createdBy: mai._id }), 2);

      await runReset({ only: ['staff'] });
      assert.equal(await Customer.countDocuments({ createdBy: mai._id }), 0);
    });
  });
});
