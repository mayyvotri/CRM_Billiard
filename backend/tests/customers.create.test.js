import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { Customer } from '../src/models/Customer.js';
import { AuditLog } from '../src/models/AuditLog.js';

// UC-12: POST /api/v1/customers
const URL = '/api/v1/customers';
const bossToken = () => `Bearer ${signToken({ role: 'BOSS' })}`;
const staffToken = () => `Bearer ${signToken({ role: 'STAFF' })}`;

describe('POST /api/v1/customers – tạo hồ sơ khách tại quầy (UC-12)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  // ---- Luồng chính ----
  it('201: tạo khách mới, chuẩn hoá SĐT, sinh customerCode, ghi audit log', async () => {
    const res = await request(app)
      .post(URL)
      .set('Authorization', bossToken())
      .send({ fullName: '  Nguyễn Văn A ', phone: '+84 912 345 678', birthday: '1995-03-20' });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.meta.created, true);
    assert.equal(res.body.data.fullName, 'Nguyễn Văn A');
    assert.equal(res.body.data.phone, '0912345678'); // Boss xem đầy đủ SĐT
    assert.equal(res.body.data.customerCode, 'KH000001');
    assert.equal(res.body.data.pointBalance, 0);
    assert.equal(res.body.data.hasAccount, false);
    assert.equal(res.body.data.birthday, '1995-03-20');
    assert.ok(res.headers['x-request-id']);

    assert.equal(await AuditLog.countDocuments({ action: 'CUSTOMER_CREATE' }), 1);
  });

  it('chỉ cần SĐT: bỏ trống họ tên → "Khách <3 số cuối>"', async () => {
    const res = await request(app).post(URL).set('Authorization', staffToken()).send({ phone: '0912345678' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.fullName, 'Khách 678');
  });

  it('customerCode tăng dần theo thứ tự tạo', async () => {
    await request(app).post(URL).set('Authorization', bossToken()).send({ fullName: 'Khách 1', phone: '0911111111' });
    const res = await request(app).post(URL).set('Authorization', bossToken()).send({ fullName: 'Khách 2', phone: '0922222222' });
    assert.equal(res.body.data.customerCode, 'KH000002');
  });

  it('Staff tạo được, nhưng SĐT trả về bị che (thiếu customer.viewFullPhone)', async () => {
    const res = await request(app).post(URL).set('Authorization', staffToken()).send({ fullName: 'Trần B', phone: '0987654321' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.phone, '0987***321');
  });

  it('bỏ qua trường client không được phép gửi (pointBalance, status, customerCode)', async () => {
    const res = await request(app)
      .post(URL)
      .set('Authorization', bossToken())
      .send({ fullName: 'Lê C', phone: '0933333333', pointBalance: 99999, status: 'LOCKED', customerCode: 'HACK' });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.pointBalance, 0);
    assert.equal(res.body.data.status, 'ACTIVE');
    assert.equal(res.body.data.customerCode, 'KH000001');
  });

  // ---- Luồng ngoại lệ ----
  it('200: SĐT đã tồn tại (khác cách viết) -> trả hồ sơ cũ, không tạo trùng', async () => {
    await request(app).post(URL).set('Authorization', bossToken()).send({ fullName: 'Phạm D', phone: '0944444444' });
    const res = await request(app).post(URL).set('Authorization', bossToken()).send({ fullName: 'Tên khác', phone: '+84944444444' });

    assert.equal(res.status, 200);
    assert.equal(res.body.meta.created, false);
    assert.equal(res.body.data.fullName, 'Phạm D');
    assert.equal(await Customer.countDocuments(), 1);
  });

  it('2 request đồng thời cùng SĐT -> chỉ tạo 1 hồ sơ', async () => {
    const send = () => request(app).post(URL).set('Authorization', bossToken()).send({ fullName: 'Đồng thời', phone: '0955555555' });
    const results = await Promise.all([send(), send(), send()]);

    assert.ok(results.every((r) => r.status === 200 || r.status === 201));
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(await Customer.countDocuments(), 1);
  });

  it('400 VALIDATION_ERROR: họ tên quá ngắn, SĐT sai, ngày sinh sai', async () => {
    const res = await request(app).post(URL).set('Authorization', bossToken()).send({ fullName: 'A', phone: '12345', birthday: '20/03/1995' });

    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    const fields = res.body.error.details.map((d) => d.field).sort();
    assert.deepEqual(fields, ['body.birthday', 'body.fullName', 'body.phone']);
  });

  it('400 VALIDATION_ERROR: body không phải JSON hợp lệ', async () => {
    const res = await request(app)
      .post(URL)
      .set('Authorization', bossToken())
      .set('Content-Type', 'application/json')
      .send('{"fullName":');
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  });

  // ---- Bảo mật ----
  it('401 UNAUTHENTICATED: không gửi token', async () => {
    const res = await request(app).post(URL).send({ fullName: 'X', phone: '0966666666' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHENTICATED');
  });

  it('401 UNAUTHENTICATED: token sai chữ ký', async () => {
    const res = await request(app).post(URL).set('Authorization', 'Bearer abc.def.ghi').send({ fullName: 'X', phone: '0966666666' });
    assert.equal(res.status, 401);
  });

  it('403 FORBIDDEN: CUSTOMER không có quyền customer.write', async () => {
    const res = await request(app)
      .post(URL)
      .set('Authorization', `Bearer ${signToken({ role: 'CUSTOMER' })}`)
      .send({ fullName: 'X', phone: '0966666666' });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
    assert.equal(await Customer.countDocuments(), 0);
  });
});
