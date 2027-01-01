import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { PointConfig } from '../src/models/PointConfig.js';
import { PointTransaction } from '../src/models/PointTransaction.js';
import { calculatePoints, syncPointConfigStatuses } from '../src/services/point-config.service.js';

// M24: cấu hình tích điểm (UC-26, UC-27, UC-28)
const BASE = '/api/v1/points/configs';
const DAY = 86_400_000;
const BOSS_ID = new Types.ObjectId();
const BOSS = `Bearer ${signToken({ role: 'BOSS', userId: BOSS_ID })}`;
const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
const at = (days) => new Date(Date.now() + days * DAY).toISOString();
const body = (extra = {}) => ({
  name: 'Quy tắc Tiêu Chuẩn 2026',
  conversionAmount: 10000,
  pointsPerUnit: 1,
  minimumEligibleAmount: 50000,
  eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK'],
  startAt: at(10),
  endAt: null,
  ...extra,
});
const post = (b, token = BOSS) => request(app).post(BASE).set('Authorization', token).send(b);
const mk = (extra = {}) =>
  PointConfig.create({ name: 'Cũ', conversionAmount: 10000, pointsPerUnit: 1, startAt: new Date(Date.now() - 30 * DAY), status: 'ACTIVE', ...extra });

describe('M24 – Cấu hình tích điểm', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  it('nhóm dịch vụ: 4 nhóm có sẵn, chủ quán thêm / xoá / thêm lại; cấu hình dùng được nhóm mới, mã lạ bị chặn', async () => {
    const G = '/api/v1/points/service-groups';
    const call = (m, path = '', b, token = BOSS) => request(app)[m](G + path).set('Authorization', token).send(b);
    const list = async () => (await call('get')).body.data;
    assert.deepEqual((await list()).map((g) => g.name), ['Giờ chơi', 'Nước uống', 'Đồ ăn', 'Khác']);
    const made = await call('post', '', { name: ' Phụ kiện ' });
    assert.equal(made.status, 201);
    const code = made.body.data.codes[0];
    assert.equal((await call('post', '', { name: 'phụ kiện' })).status, 409);
    assert.equal((await call('post', '', { name: 'giờ chơi' })).status, 409);
    assert.equal((await call('post', '', { name: 'X' }, STAFF)).status, 403);
    assert.deepEqual((await post(body({ eligibleCategories: ['DRINK', code] }))).body.data.eligibleCategories, ['DRINK', code]);
    assert.equal((await post(body({ eligibleCategories: ['NHOM_00000000'] }))).status, 400);
    assert.equal((await call('delete', `/${code}`)).status, 200);
    assert.equal((await call('delete', `/${code}`)).status, 404);
    assert.equal((await call('delete', '/DRINK')).status, 400);
    assert.deepEqual((await list()).at(-1), { codes: [code], name: 'Phụ kiện', custom: true, active: false });
    assert.equal((await call('post', '', { name: 'Phụ kiện' })).body.data.codes[0], code);
    assert.equal((await list()).length, 5);
  });

  it('TC-M24-07 calculatePoints: 95.000 → 9; 100.000 → 10; dưới bill tối thiểu → 0; ×2 điểm', () => {
    const c = { conversionAmount: 10000, pointsPerUnit: 1, minimumEligibleAmount: 50000 };
    assert.equal(calculatePoints(c, 95000), 9);
    assert.equal(calculatePoints(c, 100000), 10);
    assert.equal(calculatePoints(c, 49999), 0);
    assert.equal(calculatePoints(c, 50000), 5);
    assert.equal(calculatePoints(c, 1250000), 125);
    assert.equal(calculatePoints({ ...c, pointsPerUnit: 2 }, 250000), 50);
  });

  it('TC-M24-03: tạo cấu hình ngày bắt đầu tương lai → SCHEDULED, có mã CR-năm-xx, audit', async () => {
    const res = await post(body());
    assert.equal(res.status, 201);
    const d = res.body.data;
    assert.equal(d.status, 'SCHEDULED');
    assert.match(d.code, /^CR-\d{4}-01$/);
    assert.equal(d.locked, false);
    assert.deepEqual(d.eligibleCategories, ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK']);
    assert.equal(await AuditLog.countDocuments({ action: 'POINT_CONFIG_CREATE' }), 1);
    const again = await post(body({ name: 'Sau', startAt: at(100) }));
    assert.match(again.body.data.code, /-02$/);
  });

  it('tạo với ngày bắt đầu ≤ hiện tại → ACTIVE ngay, cấu hình ACTIVE cũ → INACTIVE (không có 2 ACTIVE)', async () => {
    const old = await mk();
    const res = await post(body({ startAt: new Date(Date.now() - 1000).toISOString() }));
    assert.equal(res.body.data.status, 'ACTIVE');
    assert.equal((await PointConfig.findById(old._id)).status, 'INACTIVE');
    assert.equal(await PointConfig.countDocuments({ status: 'ACTIVE' }), 1);
  });

  it('TC-M24-04/06: thiếu tên / tỷ lệ, tên > 60, số ≤ 0, chưa chọn nhóm, kết thúc trước bắt đầu → 400', async () => {
    const fields = async (b) => {
      const res = await post(b);
      assert.equal(res.status, 400);
      return res.body.error.details.map((x) => x.field).sort();
    };
    assert.deepEqual(await fields(body({ name: '', conversionAmount: undefined, pointsPerUnit: 0 })), ['body.conversionAmount', 'body.name', 'body.pointsPerUnit']);
    assert.deepEqual(await fields(body({ name: 'x'.repeat(61), eligibleCategories: [] })), ['body.eligibleCategories', 'body.name']);
    assert.deepEqual(await fields(body({ conversionAmount: -1, eligibleCategories: ['SNOOKER'] })), ['body.conversionAmount', 'body.eligibleCategories.0']);
    assert.deepEqual(await fields(body({ startAt: at(10), endAt: at(5) })), ['body.endAt']);
    assert.deepEqual(await fields(body({ startAt: 'abc' })), ['body.startAt']);
  });

  it('TC-M24-05: trùng thời gian cấu hình khác → 409 xung đột, không lưu; ACTIVE vô thời hạn không tính là xung đột', async () => {
    await mk(); // ACTIVE vô thời hạn: sẽ tự đóng khi cấu hình mới bắt đầu
    const a = await post(body({ name: 'Hè', startAt: at(10), endAt: at(40) }));
    assert.equal(a.status, 201);
    const clash = await post(body({ name: 'Trùng', startAt: at(30), endAt: at(60) }));
    assert.equal(clash.status, 409);
    assert.equal(clash.body.error.details[0].reason, 'TIME_CONFLICT');
    assert.match(clash.body.error.message, /Conflict Alert/);
    assert.equal(clash.body.error.details[0].conflictName, 'Hè');
    assert.equal(await PointConfig.countDocuments(), 2);
    // Ngay sau khi đợt hè kết thúc: hợp lệ
    assert.equal((await post(body({ name: 'Thu', startAt: at(40), endAt: at(70) }))).status, 201);
    // Vô thời hạn bắt đầu sau đợt thu: không trùng
    assert.equal((await post(body({ name: 'Mãi', startAt: at(70), endAt: null }))).status, 201);
    // Vô thời hạn bắt đầu trước đợt thu → trùng
    assert.equal((await post(body({ name: 'Lỗi', startAt: at(65), endAt: null }))).status, 409);
  });

  it('TC-M24-01/02: danh sách + số đếm tab + lọc + tìm; timeline ended / active / scheduled; số giao dịch', async () => {
    const ended = await mk({ name: 'Khai trương 2025', status: 'INACTIVE', endAt: new Date(Date.now() - 31 * DAY), startAt: new Date(Date.now() - 90 * DAY) });
    const active = await mk({ name: 'Tiêu Chuẩn 2026', code: 'CR-2025-09' });
    await post(body({ name: 'Giờ Vàng Hè', startAt: at(5), endAt: at(30) }));
    for (let i = 0; i < 3; i += 1) {
      await PointTransaction.collection.insertOne({ transactionCode: `PT${i}`, customerId: new Types.ObjectId(), type: 'EARN', points: 10, balanceBefore: 0, balanceAfter: 10, pointConfigId: active._id, invoiceId: new Types.ObjectId(), createdAt: new Date() });
    }
    const res = await request(app).get(BASE).set('Authorization', BOSS);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.meta.counts, { all: 3, ACTIVE: 1, SCHEDULED: 1, INACTIVE: 1 });
    assert.equal(res.body.meta.timeline.ended.id, ended._id.toString());
    assert.equal(res.body.meta.timeline.active.name, 'Tiêu Chuẩn 2026');
    assert.equal(res.body.meta.timeline.active.transactionCount, 3);
    assert.equal(res.body.meta.timeline.active.pointsIssued, 30);
    assert.equal(res.body.meta.timeline.active.locked, true);
    assert.equal(res.body.meta.timeline.scheduled.name, 'Giờ Vàng Hè');
    const sch = await request(app).get(`${BASE}?status=SCHEDULED`).set('Authorization', BOSS);
    assert.deepEqual(sch.body.data.map((c) => c.name), ['Giờ Vàng Hè']);
    const q = await request(app).get(`${BASE}?q=cr-2025-09`).set('Authorization', BOSS);
    assert.deepEqual(q.body.data.map((c) => c.name), ['Tiêu Chuẩn 2026']);
    assert.equal((await request(app).get(`${BASE}?status=X`).set('Authorization', BOSS)).status, 400);
  });

  it('TC-M24-08: cấu hình đã có giao dịch → sửa bị chặn FORMULA_LOCKED; ACTIVE chưa có giao dịch → NOT_EDITABLE', async () => {
    const active = await mk();
    const put = (id, b) => request(app).put(`${BASE}/${id}`).set('Authorization', BOSS).send(b);
    const r1 = await put(active._id, body());
    assert.equal(r1.status, 409);
    assert.equal(r1.body.error.details[0].reason, 'NOT_EDITABLE');
    await PointTransaction.collection.insertOne({ transactionCode: 'PT1', customerId: new Types.ObjectId(), type: 'EARN', points: 1, balanceBefore: 0, balanceAfter: 1, pointConfigId: active._id, invoiceId: new Types.ObjectId(), createdAt: new Date() });
    const r2 = await put(active._id, body());
    assert.equal(r2.body.error.details[0].reason, 'FORMULA_LOCKED');
  });

  it('UI-M24-3: sửa cấu hình SCHEDULED → lưu + audit UPDATE; ngày bắt đầu quá khứ → 400', async () => {
    const created = (await post(body())).body.data;
    const res = await request(app).put(`${BASE}/${created.id}`).set('Authorization', BOSS).send(body({ name: 'Đã sửa', pointsPerUnit: 2 }));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.pointsPerUnit, 2);
    assert.equal(res.body.data.code, created.code);
    assert.equal(await AuditLog.countDocuments({ action: 'POINT_CONFIG_UPDATE' }), 1);
    const past = await request(app).put(`${BASE}/${created.id}`).set('Authorization', BOSS).send(body({ startAt: at(-1) }));
    assert.equal(past.status, 400);
  });

  it('TC-M24-09: nhân bản = tạo cấu hình mới từ dữ liệu cũ (cấu hình cũ giữ nguyên)', async () => {
    const old = await mk({ name: 'Tiêu Chuẩn', conversionAmount: 10000, pointsPerUnit: 1, eligibleCategories: ['DRINK'] });
    const res = await post(body({ name: 'Tiêu Chuẩn (bản sao)', conversionAmount: 8000, eligibleCategories: ['DRINK'] }));
    assert.equal(res.status, 201);
    assert.notEqual(res.body.data.id, old._id.toString());
    assert.equal((await PointConfig.findById(old._id)).conversionAmount, 10000);
  });

  it('TC-M24-10: "Kích hoạt ngay" SCHEDULED → ACTIVE, ACTIVE cũ → INACTIVE; kích hoạt cấu hình không SCHEDULED → 409', async () => {
    const old = await mk();
    const sch = (await post(body())).body.data;
    const res = await request(app).patch(`${BASE}/${sch.id}/activate`).set('Authorization', BOSS);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'ACTIVE');
    const oldNow = await PointConfig.findById(old._id);
    assert.equal(oldNow.status, 'INACTIVE');
    assert.ok(oldNow.endAt);
    assert.equal(await PointConfig.countDocuments({ status: 'ACTIVE' }), 1);
    assert.equal((await request(app).patch(`${BASE}/${old._id}/activate`).set('Authorization', BOSS)).status, 409);
  });

  it('TC-M24-11: "Kết thúc đợt" ACTIVE → INACTIVE; cấu hình kế tiếp tự chạy khi tới startAt', async () => {
    const active = await mk();
    const res = await request(app).patch(`${BASE}/${active._id}/end`).set('Authorization', BOSS);
    assert.equal(res.body.data.status, 'INACTIVE');
    assert.equal((await request(app).patch(`${BASE}/${active._id}/end`).set('Authorization', BOSS)).status, 409);
    // Cấu hình lên lịch tới giờ → ACTIVE (đồng bộ theo thời gian)
    const next = await PointConfig.create({ name: 'Kế tiếp', conversionAmount: 10000, pointsPerUnit: 1, startAt: new Date(Date.now() + 1000), status: 'SCHEDULED' });
    await syncPointConfigStatuses(new Date(Date.now() + 5000));
    assert.equal((await PointConfig.findById(next._id)).status, 'ACTIVE');
  });

  it('TC-M24-13: lịch sử thay đổi liệt kê tạo / kích hoạt / kết thúc kèm người thực hiện', async () => {
    const sch = (await post(body())).body.data;
    await request(app).patch(`${BASE}/${sch.id}/activate`).set('Authorization', BOSS);
    await request(app).patch(`${BASE}/${sch.id}/end`).set('Authorization', BOSS);
    const res = await request(app).get(`${BASE}/history`).set('Authorization', BOSS);
    assert.deepEqual(res.body.data.map((h) => h.action), ['END', 'ACTIVATE', 'CREATE']);
    assert.equal(res.body.data[0].name, 'Quy tắc Tiêu Chuẩn 2026');
    assert.equal(res.body.data[0].code, sch.code);
  });

  it('TC-M24-14: Staff → 403 mọi API; 404 id không tồn tại', async () => {
    assert.equal((await request(app).get(BASE).set('Authorization', STAFF)).status, 403);
    assert.equal((await post(body(), STAFF)).status, 403);
    assert.equal((await request(app).get(`${BASE}/history`).set('Authorization', STAFF)).status, 403);
    assert.equal((await request(app).patch(`${BASE}/${new Types.ObjectId()}/activate`).set('Authorization', BOSS)).status, 404);
  });
});
