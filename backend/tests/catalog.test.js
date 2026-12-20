import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Invoice } from '../src/models/Invoice.js';
import { ServiceItem } from '../src/models/ServiceItem.js';
import { Table } from '../src/models/Table.js';
import { setCloudinaryUploaderForTest } from '../src/utils/cloudinary.js';

// UC-B01 Danh mục dịch vụ & bàn chơi (M18): /api/v1/catalog
const BOSS = `Bearer ${signToken({ role: 'BOSS' })}`;
const STAFF = `Bearer ${signToken({ role: 'STAFF' })}`;
const CUSTOMER = `Bearer ${signToken({ role: 'CUSTOMER', customerId: new Types.ObjectId() })}`;
const coffee = { name: 'Cà phê Muối', category: 'DRINK', unit: 'Ly', unitPrice: 35_000, isPointEligible: true };
const pocket = { tableCode: 'P01', area: 'POCKET', name: 'Aileex 9020 Pro', hourlyRate: 90_000 };
// PNG 1x1 hợp lệ
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const post = (url, body, auth = BOSS) => request(app).post(`/api/v1/catalog${url}`).set('Authorization', auth).send(body);
const put = (url, body, auth = BOSS) => request(app).put(`/api/v1/catalog${url}`).set('Authorization', auth).send(body);
const patch = (url, body, auth = BOSS) => request(app).patch(`/api/v1/catalog${url}`).set('Authorization', auth).send(body);
const del = (url, auth = BOSS) => request(app).delete(`/api/v1/catalog${url}`).set('Authorization', auth);
const get = (url, auth = BOSS) => request(app).get(`/api/v1/catalog${url}`).set('Authorization', auth);

describe('Danh mục dịch vụ & bàn chơi (UC-B01, M18)', () => {
  before(startTestDB);
  after(async () => {
    setCloudinaryUploaderForTest(null);
    await stopTestDB();
  });
  beforeEach(clearDB);

  // ---------- Dịch vụ ----------
  it('TC-M18-03 / TC-B01-02: Boss thêm dịch vụ → 201, SKU tự sinh theo nhóm, ghi audit', async () => {
    const res = await post('/items', coffee);
    assert.equal(res.status, 201);
    assert.equal(res.body.data.sku, 'DRK-0001');
    assert.equal(res.body.data.status, 'ACTIVE');
    assert.equal(res.body.data.hasInvoices, false);
    const second = await post('/items', { ...coffee, name: 'Trà đào' });
    assert.equal(second.body.data.sku, 'DRK-0002');
    const food = await post('/items', { ...coffee, name: 'Mì cay', category: 'FOOD', unit: 'Tô' });
    assert.equal(food.body.data.sku, 'FOD-0001');
    assert.equal(await AuditLog.countDocuments({ action: 'SERVICE_ITEM_CREATE' }), 3);
  });

  it('TC-M18-06: SKU nhập tay viết hoa; SKU trùng → 409 DUPLICATE', async () => {
    const a = await post('/items', { ...coffee, sku: 'drk-cf-001' });
    assert.equal(a.body.data.sku, 'DRK-CF-001');
    const b = await post('/items', { ...coffee, name: 'Khác', sku: 'DRK-CF-001' });
    assert.equal(b.status, 409);
    assert.equal(b.body.error.code, 'DUPLICATE');
    assert.equal(b.body.error.details[0].field, 'body.sku');
  });

  it('TC-M18-04/05, TC-B01-03: thiếu trường bắt buộc / giá âm / giá thập phân → 400', async () => {
    const res = await post('/items', { name: '', unitPrice: -5 });
    assert.equal(res.status, 400);
    const fields = res.body.error.details.map((d) => d.field).sort();
    assert.deepEqual(fields, ['body.category', 'body.name', 'body.unit', 'body.unitPrice']);
    const dec = await post('/items', { ...coffee, unitPrice: 35_000.5 });
    assert.equal(dec.status, 400);
    assert.match(dec.body.error.details[0].message, /số nguyên/);
  });

  it('TC-M18-15 / TC-B01-07: Staff xem được, không thêm/sửa/ngừng bán; Customer không xem được', async () => {
    await post('/items', coffee);
    assert.equal((await get('/items', STAFF)).status, 200);
    assert.equal((await post('/items', coffee, STAFF)).status, 403);
    assert.equal((await post('/tables', pocket, STAFF)).status, 403);
    assert.equal((await get('/items', CUSTOMER)).status, 403);
    assert.equal((await request(app).get('/api/v1/catalog/items')).status, 401);
  });

  it('TC-M18-02: tìm theo tên / SKU, lọc nhóm, phân trang; meta có counts + stats', async () => {
    await post('/items', coffee);
    await post('/items', { ...coffee, name: 'Trà đào cam sả' });
    await post('/items', { ...coffee, name: 'Găng tay Predator', category: 'OTHER', unit: 'Chiếc', unitPrice: 150_000 });
    await post('/tables', pocket);
    await post('/tables', { ...pocket, tableCode: 'C01', area: 'CARAM', hourlyRate: 120_000 });

    const byName = await get('/items?q=tr%C3%A0');
    assert.deepEqual(byName.body.data.map((i) => i.name), ['Trà đào cam sả']);
    const bySku = await get('/items?q=ACC-0001');
    assert.equal(bySku.body.data[0].name, 'Găng tay Predator');
    const drinks = await get('/items?category=DRINK&limit=1&page=2');
    assert.equal(drinks.body.data.length, 1);
    assert.equal(drinks.body.meta.total, 2);
    assert.deepEqual(drinks.body.meta.counts, { DRINK: 2, OTHER: 1 });
    assert.deepEqual(drinks.body.meta.stats, { totalItems: 3, activeItems: 3, totalTables: 2, activeTables: 2, pocketTables: 1, caramTables: 1 });
  });

  it('TC-M18-10/11/12: ngừng bán / kích hoạt lại; đổi giá không đổi hóa đơn cũ', async () => {
    const { body } = await post('/items', coffee);
    const id = body.data.id;
    await Invoice.create({ invoiceCode: 'HD-1', items: [{ serviceItemId: id, name: 'Cà phê Muối', category: 'DRINK', quantity: 1, unitPrice: 35_000, lineAmount: 35_000 }] });

    const off = await patch(`/items/${id}/status`, { status: 'INACTIVE' });
    assert.equal(off.body.data.status, 'INACTIVE');
    assert.equal(off.body.data.hasInvoices, true);
    assert.equal((await get('/items?status=ACTIVE')).body.data.length, 0);
    assert.equal((await patch(`/items/${id}/status`, { status: 'ACTIVE' })).body.data.status, 'ACTIVE');

    const upd = await put(`/items/${id}`, { ...coffee, unitPrice: 40_000 });
    assert.equal(upd.body.data.unitPrice, 40_000);
    const inv = await Invoice.findOne({ invoiceCode: 'HD-1' });
    assert.equal(inv.items[0].unitPrice, 35_000);
    assert.equal(await AuditLog.countDocuments({ action: { $in: ['SERVICE_ITEM_DEACTIVATE', 'SERVICE_ITEM_ACTIVATE', 'SERVICE_ITEM_UPDATE'] } }), 3);
  });

  it('TC-M18-09: xoá dịch vụ đã có hóa đơn → 409; chưa có → xoá được', async () => {
    const used = (await post('/items', coffee)).body.data;
    const unused = (await post('/items', { ...coffee, name: 'Nước suối' })).body.data;
    await Invoice.create({ invoiceCode: 'HD-2', items: [{ serviceItemId: used.id, name: 'x', category: 'DRINK', quantity: 1, unitPrice: 1, lineAmount: 1 }] });
    const r1 = await del(`/items/${used.id}`);
    assert.equal(r1.status, 409);
    assert.equal(r1.body.error.message, 'Dịch vụ đã có lịch sử hóa đơn - chỉ có thể chuyển sang Ngừng bán');
    assert.equal((await del(`/items/${unused.id}`)).status, 200);
    assert.equal(await ServiceItem.countDocuments(), 1);
    assert.equal((await del(`/items/${new Types.ObjectId()}`)).status, 404);
  });

  it('TC-M18-07: ảnh > 2MB / sai định dạng → 400; ảnh hợp lệ → 201 URL', async () => {
    setCloudinaryUploaderForTest(async () => ({ url: 'https://res.cloudinary.com/demo/x.png', publicId: 'x' }));
    const ok = await post('/images', { dataUrl: PNG });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.url, 'https://res.cloudinary.com/demo/x.png');
    const gif = await post('/images', { dataUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' });
    assert.equal(gif.status, 400);
    const big = 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e47', 'hex'), Buffer.alloc(2.1 * 1024 * 1024)]).toString('base64');
    const tooBig = await post('/images', { dataUrl: big });
    assert.equal(tooBig.status, 400);
  });

  // ---------- Bàn ----------
  it('TC-M18-13 / TC-B01-01/04: thêm bàn, mã chuẩn hoá (P.02 → P02); trùng → 409', async () => {
    const a = await post('/tables', pocket);
    assert.equal(a.status, 201);
    assert.equal(a.body.data.liveStatus, 'AVAILABLE');
    const b = await post('/tables', { ...pocket, tableCode: 'p.02' });
    assert.equal(b.body.data.tableCode, 'P02');
    const dup = await post('/tables', { ...pocket, tableCode: 'P.01' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.details[0].field, 'body.tableCode');
    assert.equal((await post('/tables', { ...pocket, tableCode: 'XYZ', hourlyRate: 0 })).status, 400);
  });

  it('danh sách bàn: trạng thái sống + tổng hợp theo khu; bảo trì / giữ chỗ / đang chơi', async () => {
    const [p1, p2, p3] = await Table.create([
      { ...pocket },
      { ...pocket, tableCode: 'P02' },
      { ...pocket, tableCode: 'P03' },
    ]);
    await Table.create({ ...pocket, tableCode: 'C01', area: 'CARAM', hourlyRate: 120_000 });
    const inv = await Invoice.create({ invoiceCode: 'HD-9', status: 'PENDING' });
    await Table.updateOne({ _id: p1._id }, { $set: { session: { invoiceId: inv._id, startAt: new Date(Date.now() - 105 * 60_000), guests: 2 } } });
    await Table.updateOne({ _id: p2._id }, { $set: { reservation: { customerName: 'Hoàng Nam', phone: '0912345456', reserveAt: new Date(Date.now() + 3_600_000), depositAmount: 100_000 } } });
    await patch(`/tables/${p3._id}/status`, { status: 'MAINTENANCE', maintenanceNote: 'Thay nỉ' });

    const res = await get('/tables', STAFF);
    assert.equal(res.status, 200);
    const by = Object.fromEntries(res.body.data.map((t) => [t.tableCode, t]));
    assert.equal(by.P01.liveStatus, 'PLAYING');
    assert.equal(by.P01.session.invoiceCode, 'HD-9');
    assert.ok(by.P01.session.elapsedMinutes >= 104 && by.P01.session.elapsedMinutes <= 106);
    assert.equal(by.P02.liveStatus, 'RESERVED');
    assert.equal(by.P02.reservation.phone, '0912***456');
    assert.equal(by.P02.reservation.depositAmount, 100_000);
    assert.equal(by.P03.liveStatus, 'MAINTENANCE');
    assert.equal(by.P03.maintenanceNote, 'Thay nỉ');
    assert.deepEqual(res.body.meta.summary.areas.POCKET, { total: 3, available: 0, playing: 1, reserved: 1, maintenance: 1 });
    assert.deepEqual(res.body.meta.summary.areas.CARAM, { total: 1, available: 1, playing: 0, reserved: 0, maintenance: 0 });
    assert.equal(res.body.meta.summary.available, 1);
    assert.equal((await get('/tables?area=CARAM')).body.data.length, 1);
  });

  it('bàn đang có khách: không bảo trì / đổi khu / xoá được; bàn đã có HĐ chỉ ngừng dùng', async () => {
    const t = await Table.create({ ...pocket, session: { startAt: new Date() } });
    assert.equal((await patch(`/tables/${t._id}/status`, { status: 'MAINTENANCE' })).status, 409);
    assert.equal((await put(`/tables/${t._id}`, { ...pocket, area: 'CARAM' })).status, 409);
    assert.equal((await del(`/tables/${t._id}`)).status, 409);
    // Đổi giá khi đang chơi được phép
    assert.equal((await put(`/tables/${t._id}`, { ...pocket, hourlyRate: 100_000 })).body.data.hourlyRate, 100_000);

    const used = await Table.create({ ...pocket, tableCode: 'P05' });
    await Invoice.create({ invoiceCode: 'HD-5', tableCode: 'P05' });
    assert.equal((await del(`/tables/${used._id}`)).status, 409);
    assert.equal((await patch(`/tables/${used._id}/status`, { status: 'INACTIVE' })).body.data.liveStatus, 'INACTIVE');
    const fresh = await Table.create({ ...pocket, tableCode: 'P09' });
    assert.equal((await del(`/tables/${fresh._id}`)).status, 200);
  });
});
