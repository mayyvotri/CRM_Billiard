import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Customer } from '../src/models/Customer.js';
import { PointAdjustmentRequest } from '../src/models/PointAdjustmentRequest.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { ReconciliationReport } from '../src/models/ReconciliationReport.js';
import { User } from '../src/models/User.js';
import { tickSchedule } from '../src/services/reconciliation.service.js';

// M22: đối soát sổ cái điểm (UC-32)
const BASE = '/api/v1/points/reconciliations';
const key = () => crypto.randomUUID();
let boss;
let BOSS;
let seq = 0;

async function customerWithLedger(wallet, ledgerPoints = []) {
  seq += 1;
  const c = await Customer.create({ customerCode: `KH${String(seq).padStart(6, '0')}`, fullName: `Khách ${seq}`, phone: `09${40000000 + seq}`, pointBalance: wallet });
  let bal = 0;
  for (const [i, p] of ledgerPoints.entries()) {
    await PointTransaction.collection.insertOne({ transactionCode: `PT${seq}-${i}`, customerId: c._id, type: 'ADJUSTMENT', points: p, balanceBefore: bal, balanceAfter: bal + p, createdAt: new Date(Date.now() - (10 - i) * 1000) });
    bal += p;
  }
  return c;
}
const run = () => request(app).post(BASE).set('Authorization', BOSS);

describe('M22 – Đối soát sổ cái điểm', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    boss = await User.create({ fullName: 'Trần Hoàng Long', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE' });
    BOSS = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
  });

  it('TC-M22-01/02: dữ liệu khớp → tỷ lệ 100%, 0 sai lệch, badge MATCHED', async () => {
    await customerWithLedger(150, [100, 50]);
    await customerWithLedger(0);
    const res = await run();
    assert.equal(res.status, 201);
    const d = res.body.data;
    assert.equal(d.status, 'DONE');
    assert.equal(d.totalCustomers, 2);
    assert.equal(d.mismatchCount, 0);
    assert.equal(d.matchRate, 100);
    assert.equal(d.badge, 'MATCHED');
    assert.equal(d.triggeredBy, 'MANUAL');
    assert.equal(d.totalTransactions, 2);
    assert.equal(typeof d.durationMs, 'number');
  });

  it('TC-M22-03: ví lệch sổ cái → dòng sai lệch, Chênh lệch = Ví − Sổ cái; tìm theo tên / mã', async () => {
    await customerWithLedger(100, [100]);
    const c = await customerWithLedger(1200, [1000, 50]); // ví dư 150
    const d2 = await customerWithLedger(30, [80]); // ví thiếu 50
    const res = await run();
    const d = res.body.data;
    assert.equal(d.mismatchCount, 2);
    assert.equal(d.totalDiff, 100);
    assert.equal(d.matchRate, 33.33);
    assert.equal(d.badge, 'HAS_MISMATCH');
    const row = d.mismatches.find((m) => m.customerCode === c.customerCode);
    assert.deepEqual([row.walletBalance, row.ledgerBalance, row.diff, row.lastBalanceAfter, row.transactionCount], [1200, 1050, 150, 1050, 2]);
    assert.equal(row.proposal, null);
    assert.equal(row.phone, c.phone); // Boss có customer.viewFullPhone → thấy đủ SĐT
    const q = await request(app).get(`${BASE}/${d.id}?q=${d2.customerCode}`).set('Authorization', BOSS);
    assert.deepEqual(q.body.data.mismatches.map((m) => m.diff), [-50]);
    const latest = await request(app).get(`${BASE}/latest`).set('Authorization', BOSS);
    assert.equal(latest.body.data.id, d.id);
  });

  it('TC-M22-04/05/07: tạo đề xuất → chờ duyệt, ví chưa đổi; duyệt ở M23 → sổ cái khớp ví, badge BALANCED_BY_BOSS', async () => {
    const c = await customerWithLedger(1200, [1000]);
    const report = (await run()).body.data;
    const prop = await request(app)
      .post(`${BASE}/${report.id}/proposals`)
      .set('Authorization', BOSS)
      .set('Idempotency-Key', key())
      .send({ items: [{ customerId: c._id.toString(), reason: 'Cân bằng sau đối soát' }, { customerId: new Types.ObjectId().toString(), reason: 'Không có trong báo cáo' }] });
    assert.equal(prop.status, 201);
    assert.equal(prop.body.data.created.length, 1);
    assert.equal(prop.body.data.created[0].points, 200);
    assert.equal(prop.body.data.skipped[0].reason, 'NOT_IN_REPORT');
    assert.equal((await Customer.findById(c._id)).pointBalance, 1200);
    // Đề xuất lặp lại → bỏ qua
    const dup = await request(app).post(`${BASE}/${report.id}/proposals`).set('Authorization', BOSS).set('Idempotency-Key', key()).send({ items: [{ customerId: c._id.toString(), reason: 'Lặp lại đề xuất' }] });
    assert.equal(dup.body.data.skipped[0].reason, 'ALREADY_PROPOSED');
    const detail = await request(app).get(`${BASE}/${report.id}`).set('Authorization', BOSS);
    assert.equal(detail.body.data.mismatches[0].proposal.status, 'PENDING_APPROVAL');

    // Boss tự tạo đề xuất đối soát vẫn duyệt được (ngoại lệ 4 mắt); 200 < 500 nên không cần OTP
    const reqId = prop.body.data.created[0].id;
    const ok = await request(app).post(`/api/v1/points/adjustments/${reqId}/approve`).set('Authorization', BOSS).set('Idempotency-Key', key()).send({});
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.pointBalance, 1200); // ví không đổi
    const tx = await PointTransaction.findOne({ customerId: c._id, points: 200 });
    assert.deepEqual([tx.balanceBefore, tx.balanceAfter], [1000, 1200]);

    const again = (await run()).body.data;
    assert.equal(again.mismatchCount, 0);
    const hist = await request(app).get(BASE).set('Authorization', BOSS);
    assert.deepEqual(hist.body.data.map((h) => h.badge), ['MATCHED', 'BALANCED_BY_BOSS']);
  });

  // ---- Không bù sổ 2 lần cho cùng một mức lệch ----
  const propose = (reportId, ...customers) =>
    request(app)
      .post(`${BASE}/${reportId}/proposals`)
      .set('Authorization', BOSS)
      .set('Idempotency-Key', key())
      .send({ items: customers.map((c) => ({ customerId: c._id.toString(), reason: 'Cân bằng sau đối soát' })) });
  const approve = (id) => request(app).post(`/api/v1/points/adjustments/${id}/approve`).set('Authorization', BOSS).set('Idempotency-Key', key()).send({});
  const ledger = async (c) => (await PointTransaction.find({ customerId: c._id })).reduce((s, t) => s + t.points, 0);
  const pendingRow = (c, points) =>
    PointAdjustmentRequest.create({ customerId: c._id, points, reasonType: 'RECONCILIATION', reason: 'Đề xuất cũ', requestedBy: boss._id, source: 'RECONCILIATION' });

  it('còn đề xuất chờ duyệt từ lần quét trước → lần quét sau hiện "chờ duyệt" và không tạo thêm', async () => {
    const c = await customerWithLedger(100, [80]);
    const monday = (await run()).body.data;
    const first = (await propose(monday.id, c)).body.data.created[0];
    assert.equal(first.points, 20);
    const tuesday = (await run()).body.data;
    assert.equal(tuesday.mismatchCount, 1);
    assert.deepEqual([tuesday.mismatches[0].proposal.id, tuesday.mismatches[0].proposal.status], [first.id, 'PENDING_APPROVAL']);
    const again = await propose(tuesday.id, c);
    assert.deepEqual([again.body.data.created.length, again.body.data.skipped[0].reason], [0, 'ALREADY_PROPOSED']);
    assert.equal((await approve(first.id)).status, 200);
    assert.equal(await ledger(c), 100);
    // Đã khớp: tạo tiếp từ báo cáo cũ cũng bị bỏ qua
    assert.equal((await propose(tuesday.id, c)).body.data.skipped[0].reason, 'ALREADY_BALANCED');
  });

  it('gửi trùng 1 khách trong cùng lượt → chỉ 1 đề xuất; mức lệch lấy lúc tạo, không lấy số cũ của báo cáo', async () => {
    const c = await customerWithLedger(100, [80]);
    const report = (await run()).body.data;
    await Customer.updateOne({ _id: c._id }, { $set: { pointBalance: 110 } });
    const res = (await propose(report.id, c, c)).body.data;
    assert.deepEqual(res.created.map((x) => x.points), [30]);
    assert.deepEqual(res.skipped.map((x) => x.reason), ['ALREADY_PROPOSED']);
  });

  it('2 đề xuất trùng có sẵn: duyệt lần lượt hay cùng lúc cũng chỉ ghi sổ 1 lần', async () => {
    const c = await customerWithLedger(100, [80]);
    const [a, b] = [await pendingRow(c, 20), await pendingRow(c, 20)];
    const res = await Promise.all([approve(a._id), approve(b._id)]);
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 409]);
    assert.equal(res.find((r) => r.status === 409).body.error.details[0].reason, 'ALREADY_BALANCED');
    assert.equal(await ledger(c), 100);
    assert.equal((await Customer.findById(c._id)).pointBalance, 100);
    assert.equal(await PointAdjustmentRequest.countDocuments({ status: 'PENDING_APPROVAL' }), 1);
  });

  it('duyệt: mức lệch đổi → ghi theo mức hiện tại; vượt ngưỡng OTP → GAP_CHANGED; lô nhỏ cũng kiểm tra lại', async () => {
    const c = await customerWithLedger(100, [70]);
    const ok = await approve((await pendingRow(c, 20))._id);
    assert.deepEqual([ok.status, ok.body.data.request.points], [200, 30]);
    assert.equal(await ledger(c), 100);
    const log = await AuditLog.findOne({ action: 'POINT_ADJUST_APPROVE' });
    assert.deepEqual([log.before.points, log.after.points], [20, 30]);

    const big = await customerWithLedger(900, [100]);
    const p = await pendingRow(big, 20);
    const res = await approve(p._id);
    assert.deepEqual([res.status, res.body.error.details[0].reason], [409, 'GAP_CHANGED']);
    const bulk = await request(app).post('/api/v1/points/adjustments/bulk-approve').set('Authorization', BOSS).set('Idempotency-Key', key());
    assert.deepEqual([bulk.body.data.approvedCount, bulk.body.data.skipped[0].reason], [0, 'GAP_CHANGED']);
    assert.equal(await ledger(big), 100);
    assert.equal((await PointAdjustmentRequest.findById(p._id)).points, 20);
  });

  it('TC-M22-06: proposals validate (lý do < 5 ký tự, rỗng) → 400; báo cáo không tồn tại → 404', async () => {
    const c = await customerWithLedger(10);
    const report = (await run()).body.data;
    const bad = await request(app).post(`${BASE}/${report.id}/proposals`).set('Authorization', BOSS).set('Idempotency-Key', key()).send({ items: [{ customerId: c._id.toString(), reason: 'abc' }] });
    assert.equal(bad.status, 400);
    const empty = await request(app).post(`${BASE}/${report.id}/proposals`).set('Authorization', BOSS).set('Idempotency-Key', key()).send({ items: [] });
    assert.equal(empty.status, 400);
    const nf = await request(app).post(`${BASE}/${new Types.ObjectId()}/proposals`).set('Authorization', BOSS).set('Idempotency-Key', key()).send({ items: [{ customerId: c._id.toString(), reason: 'Hợp lệ đủ dài' }] });
    assert.equal(nf.status, 404);
  });

  it('TC-M22-08: lịch sử 7 ngày, mới → cũ, bỏ qua báo cáo cũ hơn', async () => {
    await ReconciliationReport.create({ runAt: new Date(Date.now() - 10 * 86_400_000), triggeredBy: 'SYSTEM', status: 'DONE' });
    await ReconciliationReport.create({ runAt: new Date(Date.now() - 2 * 86_400_000), triggeredBy: 'SYSTEM', status: 'DONE' });
    await run();
    const res = await request(app).get(BASE).set('Authorization', BOSS);
    assert.equal(res.body.data.length, 2);
    assert.equal(res.body.data[0].triggeredBy, 'MANUAL');
    assert.equal((await request(app).get(`${BASE}?days=30`).set('Authorization', BOSS)).body.data.length, 3);
    assert.equal((await request(app).get(`${BASE}?days=0`).set('Authorization', BOSS)).status, 400);
  });

  it('TC-M22-09: tải log CSV (BOM, tiêu đề tiếng Việt) và JSON', async () => {
    await customerWithLedger(500, [400]);
    const report = (await run()).body.data;
    const csv = await request(app).get(`${BASE}/${report.id}/export`).set('Authorization', BOSS);
    assert.equal(csv.status, 200);
    assert.match(csv.headers['content-type'], /text\/csv/);
    assert.match(csv.headers['content-disposition'], /attachment; filename="doi-soat-.*\.csv"/);
    assert.ok(csv.text.startsWith('﻿Mã KH,Họ tên'));
    assert.match(csv.text, /,500,400,100,/);
    const json = await request(app).get(`${BASE}/${report.id}/export?format=json`).set('Authorization', BOSS);
    assert.equal(JSON.parse(json.text).mismatches[0].diff, 100);
    assert.equal((await request(app).get(`${BASE}/${report.id}/export?format=xml`).set('Authorization', BOSS)).status, 400);
  });

  it('TC-M22-10: lịch tự động – mặc định 02:00 bật; cập nhật; tick chạy 1 lần/ngày sau giờ hẹn', async () => {
    const g = await request(app).get(`${BASE}/schedule`).set('Authorization', BOSS);
    assert.deepEqual(g.body.data, { enabled: true, time: '02:00' });
    assert.equal((await request(app).put(`${BASE}/schedule`).set('Authorization', BOSS).send({ enabled: true, time: '25:00' })).status, 400);
    const p = await request(app).put(`${BASE}/schedule`).set('Authorization', BOSS).send({ enabled: true, time: '03:30' });
    assert.deepEqual(p.body.data, { enabled: true, time: '03:30' });
    // 03:29 giờ VN = 20:29 UTC hôm trước
    assert.equal(await tickSchedule(new Date('2026-11-21T20:29:00Z')), null);
    const r = await tickSchedule(new Date('2026-11-21T20:31:00Z'));
    assert.equal(r.triggeredBy, 'SYSTEM');
    assert.equal(await tickSchedule(new Date('2026-11-21T22:00:00Z')), null); // đã chạy hôm nay
    await request(app).put(`${BASE}/schedule`).set('Authorization', BOSS).send({ enabled: false, time: '03:30' });
    assert.equal(await tickSchedule(new Date('2026-11-22T21:00:00Z')), null);
  });

  it('TC-M22-11: đang có lần chạy RUNNING → 409, không chạy chồng', async () => {
    await ReconciliationReport.create({ runAt: new Date(), triggeredBy: 'SYSTEM', status: 'RUNNING' });
    const res = await run();
    assert.equal(res.status, 409);
    assert.equal(res.body.error.details[0].reason, 'ALREADY_RUNNING');
  });

  it('TC-M22-12: Staff → 403; chưa có báo cáo → latest trả null', async () => {
    const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
    assert.equal((await request(app).post(BASE).set('Authorization', STAFF)).status, 403);
    assert.equal((await request(app).get(BASE).set('Authorization', STAFF)).status, 403);
    const latest = await request(app).get(`${BASE}/latest`).set('Authorization', BOSS);
    assert.equal(latest.status, 200);
    assert.equal(latest.body.data, null);
  });
});
