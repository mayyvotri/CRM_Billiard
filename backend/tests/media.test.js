import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { User } from '../src/models/User.js';
import { Customer } from '../src/models/Customer.js';
import { Store } from '../src/models/Store.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { setCloudinaryDeleterForTest, setCloudinaryUploaderForTest } from '../src/utils/cloudinary.js';

// Ảnh đại diện (mọi vai trò) + logo quán (chủ quán) trên Cloudinary (16/12/2026). Cloudinary giả: không gọi mạng.
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64)]).toString('base64')}`;
const FAKE_JPG_AS_PNG = `data:image/png;base64,${Buffer.from('hello world, not an image').toString('base64')}`;
let uploads;
let deletes;
let seq;

describe('Ảnh đại diện + logo quán', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(async () => {
    await clearDB();
    uploads = [];
    deletes = [];
    seq = 0;
    setCloudinaryUploaderForTest(async (dataUrl, folder) => {
      seq += 1;
      uploads.push(folder);
      return { url: `https://res.cloudinary.com/demo/${folder}/img${seq}.png`, publicId: `${folder}/img${seq}` };
    });
    setCloudinaryDeleterForTest(async (publicId) => {
      deletes.push(publicId);
      return true;
    });
  });
  afterEach(() => {
    setCloudinaryUploaderForTest(null);
    setCloudinaryDeleterForTest(null);
  });

  it('chủ quán / nhân viên xem ảnh của người cùng quán và khách của quán; không lộ quán khác, khách không gọi được', async () => {
    const [s1, s2] = await Store.create([{ code: 'CH001', name: 'Quán 1' }, { code: 'CH002', name: 'Quán 2' }]);
    const mk = (fullName, role, storeId, extra = {}) => User.create({ fullName, email: `${role}${Math.random()}@gmail.com`, role, status: 'ACTIVE', storeId, avatarUrl: `https://img/${fullName}.png`, ...extra });
    const boss = await mk('boss', 'BOSS', s1._id);
    const nv = await mk('nv', 'STAFF', s1._id, { staffType: 'EMPLOYEE' });
    const plain = await mk('plain', 'STAFF', s1._id, { staffType: 'EMPLOYEE', avatarUrl: null });
    const other = await mk('other', 'STAFF', s2._id);
    const cu = await mk('khach', 'CUSTOMER', null);
    const mine = await Customer.create({ customerCode: 'KH1', fullName: 'Khách', userId: cu._id, storeId: s1._id });
    const theirs = await Customer.create({ customerCode: 'KH2', fullName: 'Khách', userId: cu._id, storeId: s2._id });
    const ids = [boss, nv, plain, other, cu, mine, theirs].map((x) => x._id).join(',');
    const get = (role, userId, q = ids) => request(app).get(`/api/v1/me/store/avatars?ids=${q}`).set('Authorization', `Bearer ${signToken({ role, userId })}`);

    const r = await get('BOSS', boss._id);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.data, { [boss._id]: 'https://img/boss.png', [nv._id]: 'https://img/nv.png', [mine._id]: 'https://img/khach.png' });
    // Tài khoản Nhân viên không có quyền xem khách → chỉ thấy đồng nghiệp
    assert.deepEqual((await get('STAFF', nv._id)).body.data, { [boss._id]: 'https://img/boss.png', [nv._id]: 'https://img/nv.png' });
    assert.equal((await get('CUSTOMER', cu._id)).status, 403);
    assert.equal((await get('BOSS', boss._id, 'abc')).status, 400);
    assert.equal((await get('BOSS', boss._id, '')).status, 400);
  });

  it('ảnh đại diện: tải lên → đổi (xoá ảnh cũ) → gỡ (xoá ảnh) ; nhật ký không ghi link ảnh; hiện trong hồ sơ', async () => {
    const u = await User.create({ fullName: 'Khách', email: 'k@gmail.com', role: 'CUSTOMER', status: 'ACTIVE' });
    const T = `Bearer ${signToken({ role: 'CUSTOMER', userId: u._id })}`;
    const r1 = await request(app).put('/api/v1/me/profile/avatar').set('Authorization', T).send({ dataUrl: PNG });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r1.body.data.avatarUrl, 'https://res.cloudinary.com/demo/diem-hen-crm/avatars/img1.png');
    assert.deepEqual(uploads, ['diem-hen-crm/avatars']);
    assert.deepEqual(deletes, []);

    const r2 = await request(app).put('/api/v1/me/profile/avatar').set('Authorization', T).send({ dataUrl: PNG });
    assert.equal(r2.body.data.avatarUrl, 'https://res.cloudinary.com/demo/diem-hen-crm/avatars/img2.png');
    assert.deepEqual(deletes, ['diem-hen-crm/avatars/img1']);

    const r3 = await request(app).delete('/api/v1/me/profile/avatar').set('Authorization', T);
    assert.equal(r3.status, 200);
    assert.equal(r3.body.data.avatarUrl, null);
    assert.deepEqual(deletes, ['diem-hen-crm/avatars/img1', 'diem-hen-crm/avatars/img2']);
    const db = await User.findById(u._id).lean();
    assert.equal(db.avatarPublicId, null);

    const logs = await AuditLog.find({ actorId: u._id }).sort({ createdAt: 1 }).lean();
    assert.deepEqual(logs.map((l) => l.action), ['USER_AVATAR_UPDATE', 'USER_AVATAR_UPDATE', 'USER_AVATAR_REMOVE']);
    assert.equal(JSON.stringify(logs).includes('cloudinary'), false);
    // Gỡ khi không có ảnh: không làm gì
    await request(app).delete('/api/v1/me/profile/avatar').set('Authorization', T);
    assert.equal(await AuditLog.countDocuments({ actorId: u._id }), 3);
  });

  it('ảnh sai định dạng / giả đuôi / quá 2MB → 400, không tải lên Cloudinary; chưa đăng nhập 401', async () => {
    const u = await User.create({ fullName: 'NV', email: 'nv@gmail.com', role: 'STAFF', status: 'ACTIVE' });
    const T = `Bearer ${signToken({ role: 'STAFF', userId: u._id })}`;
    for (const dataUrl of ['data:image/gif;base64,R0lGODlh', FAKE_JPG_AS_PNG, `data:image/png;base64,${'A'.repeat(2_900_000)}`, '']) {
      const r = await request(app).put('/api/v1/me/profile/avatar').set('Authorization', T).send({ dataUrl });
      assert.equal(r.status, 400, dataUrl.slice(0, 30));
    }
    assert.deepEqual(uploads, []);
    assert.equal((await request(app).put('/api/v1/me/profile/avatar').send({ dataUrl: PNG })).status, 401);
  });

  it('logo quán: chủ quán đổi / gỡ (xoá logo cũ), khách thấy logo ở danh sách quán; nhân viên + admin không đổi được', async () => {
    const store = await Store.create({ code: 'CH001', name: 'Điểm Hẹn' });
    const boss = await User.create({ fullName: 'Chủ', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE', storeId: store._id });
    const B = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
    const r1 = await request(app).put('/api/v1/me/store/logo').set('Authorization', B).send({ dataUrl: PNG });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r1.body.data.store.logoUrl, 'https://res.cloudinary.com/demo/diem-hen-crm/store-logos/img1.png');
    await request(app).put('/api/v1/me/store/logo').set('Authorization', B).send({ dataUrl: PNG });
    assert.deepEqual(deletes, ['diem-hen-crm/store-logos/img1']);

    const pub = await request(app).get('/api/v1/stores/public');
    assert.equal(pub.body.data[0].logoUrl, 'https://res.cloudinary.com/demo/diem-hen-crm/store-logos/img2.png');
    const log = await AuditLog.findOne({ action: 'STORE_LOGO_UPDATE' }).sort({ createdAt: -1 }).lean();
    assert.equal(String(log.entityId), String(store._id));

    const staff = await User.create({ fullName: 'NV', email: 'nv@gmail.com', role: 'STAFF', status: 'ACTIVE', storeId: store._id });
    assert.equal((await request(app).put('/api/v1/me/store/logo').set('Authorization', `Bearer ${signToken({ role: 'STAFF', userId: staff._id })}`).send({ dataUrl: PNG })).status, 403);
    const admin = await User.create({ fullName: 'AD', email: 'ad@gmail.com', role: 'ADMIN', status: 'ACTIVE' });
    assert.equal((await request(app).put('/api/v1/me/store/logo').set('Authorization', `Bearer ${signToken({ role: 'ADMIN', userId: admin._id })}`).send({ dataUrl: PNG })).status, 403);

    const del = await request(app).delete('/api/v1/me/store/logo').set('Authorization', B);
    assert.equal(del.body.data.store.logoUrl, null);
    assert.deepEqual(deletes, ['diem-hen-crm/store-logos/img1', 'diem-hen-crm/store-logos/img2']);
    assert.equal(await AuditLog.countDocuments({ action: 'STORE_LOGO_REMOVE' }), 1);
  });

  it('Cloudinary lỗi khi xoá ảnh cũ → vẫn lưu ảnh mới (chỉ ghi log); tải lên lỗi → báo lỗi, giữ ảnh cũ', async () => {
    const u = await User.create({ fullName: 'Khách', email: 'k@gmail.com', role: 'CUSTOMER', status: 'ACTIVE', avatarUrl: 'https://old', avatarPublicId: 'old/1' });
    const T = `Bearer ${signToken({ role: 'CUSTOMER', userId: u._id })}`;
    setCloudinaryDeleterForTest(async () => {
      throw new Error('network down');
    });
    const ok = await request(app).put('/api/v1/me/profile/avatar').set('Authorization', T).send({ dataUrl: PNG });
    assert.equal(ok.status, 200);
    assert.match(ok.body.data.avatarUrl, /img1/);

    setCloudinaryUploaderForTest(async () => {
      const { AppError } = await import('../src/utils/AppError.js');
      throw new AppError('INTERNAL_ERROR', 'Không kết nối được Cloudinary');
    });
    const fail = await request(app).put('/api/v1/me/profile/avatar').set('Authorization', T).send({ dataUrl: PNG });
    assert.equal(fail.status, 500);
    assert.match((await User.findById(u._id)).avatarUrl, /img1/);
  });

  it('chủ quán đổi tên quán: khách thấy tên mới; nhật ký STORE_UPDATE; tên quá ngắn / trường lạ 400; nhân viên 403', async () => {
    const store = await Store.create({ code: 'CH001', name: 'Điểm Hẹn' });
    const boss = await User.create({ fullName: 'Chủ', email: 'boss@gmail.com', role: 'BOSS', status: 'ACTIVE', storeId: store._id });
    const B = `Bearer ${signToken({ role: 'BOSS', userId: boss._id })}`;
    const r = await request(app).patch('/api/v1/me/store').set('Authorization', B).send({ name: '  Điểm Hẹn Center ' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.store.name, 'Điểm Hẹn Center');
    assert.equal(r.body.meta.changed, true);
    assert.equal((await request(app).get('/api/v1/stores/public')).body.data[0].name, 'Điểm Hẹn Center');
    const log = await AuditLog.findOne({ action: 'STORE_UPDATE' }).lean();
    assert.deepEqual([log.before, log.after], [{ name: 'Điểm Hẹn' }, { name: 'Điểm Hẹn Center' }]);
    assert.equal((await request(app).patch('/api/v1/me/store').set('Authorization', B).send({ name: 'Điểm Hẹn Center' })).body.meta.changed, false);
    assert.equal((await request(app).patch('/api/v1/me/store').set('Authorization', B).send({ name: 'A' })).status, 400);
    // Địa chỉ + SĐT quán (SĐT chuẩn hoá), xoá địa chỉ bằng chuỗi rỗng; trường khác (status) bị từ chối
    const info = await request(app).patch('/api/v1/me/store').set('Authorization', B).send({ address: '12 Lê Lợi, Q.1', phone: '+84 28 3822 1234' });
    assert.equal(info.status, 200, JSON.stringify(info.body));
    assert.equal(info.body.data.store.address, '12 Lê Lợi, Q.1');
    assert.equal(info.body.data.store.phone, '02838221234');
    assert.equal((await request(app).get('/api/v1/stores/public')).body.data[0].address, '12 Lê Lợi, Q.1');
    assert.equal((await request(app).patch('/api/v1/me/store').set('Authorization', B).send({ address: '' })).body.data.store.address, null);
    assert.equal((await request(app).patch('/api/v1/me/store').set('Authorization', B).send({ phone: '123' })).status, 400);
    assert.equal((await request(app).patch('/api/v1/me/store').set('Authorization', B).send({ status: 'LOCKED' })).status, 400);
    assert.equal((await request(app).patch('/api/v1/me/store').set('Authorization', B).send({})).status, 400);
    const staff = await User.create({ fullName: 'NV', email: 'nv@gmail.com', role: 'STAFF', status: 'ACTIVE', storeId: store._id });
    assert.equal((await request(app).patch('/api/v1/me/store').set('Authorization', `Bearer ${signToken({ role: 'STAFF', userId: staff._id })}`).send({ name: 'Quán X' })).status, 403);
  });
});
