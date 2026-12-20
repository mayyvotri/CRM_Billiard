import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js';
import app from '../src/app.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { Notification } from '../src/models/Notification.js';
import { PointAdjustmentRequest } from '../src/models/PointAdjustmentRequest.js';
import { Setting } from '../src/models/Setting.js';
import { notifySafe } from '../src/services/notification.service.js';

// UC-53: GET /notifications, PATCH /notifications/:id/read, /read-all, /:id/star (màn M14)
const BASE = '/api/v1/notifications';
const MIN = 60 * 1000;

// Một người đăng nhập bất kỳ (mọi vai trò dùng chung API)
function makeUser(role = 'CUSTOMER') {
  const id = new Types.ObjectId();
  return { id, token: `Bearer ${signToken({ role, userId: id, customerId: role === 'CUSTOMER' ? new Types.ObjectId() : undefined })}` };
}

// Tạo thông báo với createdAt cố định (cũ → mới theo minutesAgo)
async function makeNotification(user, { minutesAgo = 0, ...extra } = {}) {
  const at = new Date(Date.now() - minutesAgo * MIN);
  const doc = await Notification.create({
    userId: user.id,
    type: 'POINT_EARN',
    title: 'Cộng điểm thành công',
    message: 'Bạn được cộng 50 điểm từ hóa đơn HD-2026-1120.',
    ...extra,
  });
  await Notification.collection.updateOne({ _id: doc._id }, { $set: { createdAt: at } });
  return doc;
}

const get = (user, query = '') => request(app).get(`${BASE}${query}`).set('Authorization', user.token);
const patch = (user, path, body) => {
  const req = request(app).patch(`${BASE}${path}`).set('Authorization', user.token);
  return body === undefined ? req : req.send(body);
};

describe('Thông báo trong ứng dụng (UC-52, UC-53)', () => {
  before(startTestDB);
  after(stopTestDB);
  beforeEach(clearDB);

  describe('GET /notifications', () => {
    it('200: chỉ thông báo của chính mình, mới nhất trước, đủ trường DTO + meta.counts', async () => {
      const me = makeUser();
      const other = makeUser();
      const old = await makeNotification(me, { minutesAgo: 120, isRead: true, readAt: new Date() });
      const latest = await makeNotification(me, {
        minutesAgo: 1,
        type: 'POINT_SPEND',
        title: 'Đổi quà thành công',
        message: 'Bạn đã đổi "01 Giờ chơi Pocket" với 450 điểm.',
        referenceType: 'REWARD_REDEMPTION',
        referenceId: new Types.ObjectId(),
        referenceCode: 'RED-2026-00001',
        isStarred: true,
      });
      await makeNotification(other);

      const res = await get(me);
      assert.equal(res.status, 200);
      assert.deepEqual(
        res.body.data.map((n) => n.id),
        [latest.id, old.id],
      );
      const n = res.body.data[0];
      assert.deepEqual(Object.keys(n).sort(), [
        'approval', 'archivedAt', 'createdAt', 'id', 'isRead', 'isStarred', 'message', 'readAt', 'referenceCode', 'referenceId', 'referenceType', 'title', 'type',
      ]);
      assert.equal(n.referenceType, 'REWARD_REDEMPTION');
      assert.equal(n.referenceId, latest.referenceId.toString());
      assert.equal(n.referenceCode, 'RED-2026-00001');
      assert.equal(n.isRead, false);
      assert.equal(n.readAt, null);
      assert.equal(n.isStarred, true);
      assert.ok(res.body.data[1].readAt);
      assert.deepEqual(res.body.meta, { page: 1, limit: 20, total: 2, counts: { all: 2, unread: 1, starred: 1, archived: 0 }, pendingApprovals: null });
    });

    it('chưa có thông báo → danh sách rỗng, counts = 0 (không tự sinh dữ liệu)', async () => {
      const res = await get(makeUser());
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data, []);
      assert.deepEqual(res.body.meta.counts, { all: 0, unread: 0, starred: 0, archived: 0 });
    });

    it('tab unread / starred, lọc type, tìm q (tiêu đề, nội dung, mã tham chiếu); counts không đổi theo bộ lọc', async () => {
      const me = makeUser();
      await makeNotification(me, { minutesAgo: 5, isRead: true });
      await makeNotification(me, { minutesAgo: 4, type: 'VOUCHER', title: 'Nhận voucher thành công', referenceCode: 'VCABCDEF2345', message: 'Giờ vàng' });
      await makeNotification(me, { minutesAgo: 3, type: 'VOUCHER', title: 'Nhận voucher thành công', isStarred: true, isRead: true, message: 'Cuối tuần' });
      await makeNotification(me, { minutesAgo: 2, type: 'EXPIRING', title: 'Voucher sắp hết hạn', message: 'Còn 2 ngày (a+b)' });

      const unread = await get(me, '?tab=unread');
      assert.deepEqual(unread.body.data.map((n) => n.isRead), [false, false]);
      assert.equal(unread.body.meta.total, 2);
      assert.deepEqual(unread.body.meta.counts, { all: 4, unread: 2, starred: 1, archived: 0 });

      const starred = await get(me, '?tab=starred');
      assert.equal(starred.body.meta.total, 1);
      assert.equal(starred.body.data[0].message, 'Cuối tuần');

      const voucher = await get(me, '?type=VOUCHER');
      assert.equal(voucher.body.meta.total, 2);
      const voucherUnread = await get(me, '?type=VOUCHER&tab=unread');
      assert.equal(voucherUnread.body.meta.total, 1);

      const byCode = await get(me, '?q=vcabcdef');
      assert.equal(byCode.body.meta.total, 1);
      assert.equal(byCode.body.data[0].referenceCode, 'VCABCDEF2345');
      assert.equal((await get(me, `?q=${encodeURIComponent('sắp hết')}`)).body.meta.total, 1);
      // Ký tự đặc biệt của regex được hiểu là chữ thường
      assert.equal((await get(me, `?q=${encodeURIComponent('(a+b)')}`)).body.meta.total, 1);
      assert.equal((await get(me, '?q=.*')).body.meta.total, 0);
    });

    it('phân trang page/limit', async () => {
      const me = makeUser();
      for (let i = 0; i < 5; i += 1) await makeNotification(me, { minutesAgo: 10 - i, title: `TB ${i}` });
      const p2 = await get(me, '?page=2&limit=2');
      assert.deepEqual(p2.body.data.map((n) => n.title), ['TB 2', 'TB 1']);
      assert.deepEqual(p2.body.meta, { page: 2, limit: 2, total: 5, counts: { all: 5, unread: 5, starred: 0, archived: 0 }, pendingApprovals: null });
    });

    it('400: tab / type / limit sai', async () => {
      const me = makeUser();
      const res = await get(me, '?tab=trash&type=ABC&limit=500');
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      assert.deepEqual(res.body.error.details.map((d) => d.field).sort(), ['query.limit', 'query.tab', 'query.type']);
    });

    it('Boss / Staff cũng xem được thông báo của chính mình; 401 khi thiếu token', async () => {
      for (const role of ['BOSS', 'STAFF']) {
        const u = makeUser(role);
        await makeNotification(u, { type: 'SYSTEM', title: `Thông báo ${role}` });
        const res = await get(u);
        assert.equal(res.status, 200);
        assert.deepEqual(res.body.data.map((n) => n.title), [`Thông báo ${role}`]);
      }
      const res = await request(app).get(BASE);
      assert.equal(res.status, 401);
    });
  });

  describe('PATCH /notifications/:id/read', () => {
    it('200: đánh dấu đã đọc, giảm số chưa đọc; gọi lại giữ nguyên readAt', async () => {
      const me = makeUser();
      const n = await makeNotification(me);
      const res = await patch(me, `/${n.id}/read`);
      assert.equal(res.status, 200);
      assert.equal(res.body.data.id, n.id);
      assert.equal(res.body.data.isRead, true);
      assert.ok(res.body.data.readAt);
      assert.equal((await get(me)).body.meta.counts.unread, 0);

      const again = await patch(me, `/${n.id}/read`);
      assert.equal(again.status, 200);
      assert.equal(again.body.data.readAt, res.body.data.readAt);
    });

    it('404 thông báo của người khác (không bị đổi) hoặc không tồn tại; 400 id sai', async () => {
      const me = makeUser();
      const other = makeUser();
      const theirs = await makeNotification(other);
      const res = await patch(me, `/${theirs.id}/read`);
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'NOT_FOUND');
      assert.equal((await Notification.findById(theirs._id)).isRead, false);

      assert.equal((await patch(me, `/${new Types.ObjectId()}/read`)).status, 404);
      const bad = await patch(me, '/abc/read');
      assert.equal(bad.status, 400);
      assert.equal(bad.body.error.details[0].field, 'params.id');
      assert.equal((await request(app).patch(`${BASE}/${theirs.id}/read`)).status, 401);
    });
  });

  describe('PATCH /notifications/read-all', () => {
    it('200: đánh dấu mọi thông báo chưa đọc của mình; không đụng của người khác', async () => {
      const me = makeUser();
      const other = makeUser();
      await makeNotification(me);
      await makeNotification(me);
      await makeNotification(me, { isRead: true });
      await makeNotification(other);

      const res = await patch(me, '/read-all');
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.data, { updated: 2, unread: 0 });
      assert.equal(await Notification.countDocuments({ userId: me.id, isRead: false }), 0);
      assert.equal(await Notification.countDocuments({ userId: other.id, isRead: false }), 1);

      const again = await patch(me, '/read-all');
      assert.deepEqual(again.body.data, { updated: 0, unread: 0 });
      assert.equal((await request(app).patch(`${BASE}/read-all`)).status, 401);
    });
  });

  describe('PATCH /notifications/:id/star', () => {
    it('200: gắn sao rồi bỏ sao; tab starred cập nhật theo', async () => {
      const me = makeUser();
      const n = await makeNotification(me);
      const on = await patch(me, `/${n.id}/star`, { starred: true });
      assert.equal(on.status, 200);
      assert.equal(on.body.data.isStarred, true);
      assert.equal(on.body.data.isRead, false); // gắn sao không làm đổi trạng thái đọc
      assert.equal((await get(me, '?tab=starred')).body.meta.total, 1);

      const off = await patch(me, `/${n.id}/star`, { starred: false });
      assert.equal(off.body.data.isStarred, false);
      assert.equal((await get(me, '?tab=starred')).body.meta.total, 0);
    });

    it('400 thiếu / sai starred; 404 của người khác', async () => {
      const me = makeUser();
      const n = await makeNotification(me);
      for (const body of [{}, { starred: 'yes' }]) {
        const res = await patch(me, `/${n.id}/star`, body);
        assert.equal(res.status, 400);
        assert.equal(res.body.error.details[0].field, 'body.starred');
      }
      const theirs = await makeNotification(makeUser());
      assert.equal((await patch(me, `/${theirs.id}/star`, { starred: true })).status, 404);
      assert.equal((await Notification.findById(theirs._id)).isStarred, false);
    });
  });

  describe('notifySafe (UC-52)', () => {
    it('không có userId → bỏ qua; dữ liệu sai → trả null, không ném lỗi', async (t) => {
      t.mock.method(console, 'error', () => {});
      assert.equal(await notifySafe(null, { type: 'SYSTEM', title: 'x' }), null);
      assert.equal(await notifySafe(new Types.ObjectId(), { type: 'KHONG_CO', title: 'x' }), null);
      assert.equal(await Notification.countDocuments(), 0);
      const ok = await notifySafe(new Types.ObjectId(), { type: 'SYSTEM', title: 'Bảo trì hệ thống' });
      assert.equal(ok.title, 'Bảo trì hệ thống');
    });
  });

  describe('M14 – Boss: lưu trữ, dọn dẹp, phê duyệt, kênh nhận', () => {
    const DAY = 24 * 60 * MIN;
    const post = (user, path) => request(app).post(`${BASE}${path}`).set('Authorization', user.token);

    it('lưu trữ: ẩn khỏi Tất cả / Chưa đọc, hiện ở tab Lưu trữ, tự đánh dấu đã đọc; bỏ lưu trữ thì trở lại', async () => {
      const me = makeUser('BOSS');
      const n = await makeNotification(me);
      await makeNotification(me, { minutesAgo: 1, title: 'Khác' });
      const res = await patch(me, `/${n._id}/archive`, { archived: true });
      assert.equal(res.status, 200);
      assert.ok(res.body.data.archivedAt);
      assert.equal(res.body.data.isRead, true);
      const all = await get(me);
      assert.deepEqual(all.body.data.map((x) => x.title), ['Khác']);
      assert.deepEqual(all.body.meta.counts, { all: 1, unread: 1, starred: 0, archived: 1 });
      assert.deepEqual((await get(me, '?tab=archived')).body.data.map((x) => x.id), [n._id.toString()]);
      assert.equal((await patch(me, `/${n._id}/archive`, { archived: false })).body.data.archivedAt, null);
      assert.equal((await get(me)).body.data.length, 2);
      // Của người khác → 404; body sai → 400
      assert.equal((await patch(makeUser('BOSS'), `/${n._id}/archive`, { archived: true })).status, 404);
      assert.equal((await patch(me, `/${n._id}/archive`, { archived: 'x' })).status, 400);
    });

    it('TC-M14-14: dọn dẹp > 30 ngày chỉ lưu trữ thông báo ĐÃ ĐỌC, không gắn sao, của chính mình', async () => {
      const me = makeUser('BOSS');
      const old = await makeNotification(me, { minutesAgo: 31 * 24 * 60, isRead: true, title: 'Cũ đã đọc' });
      await makeNotification(me, { minutesAgo: 31 * 24 * 60, isRead: false, title: 'Cũ chưa đọc' });
      await makeNotification(me, { minutesAgo: 31 * 24 * 60, isRead: true, isStarred: true, title: 'Cũ gắn sao' });
      await makeNotification(me, { minutesAgo: 10 * 24 * 60, isRead: true, title: 'Mới đã đọc' });
      const other = makeUser('BOSS');
      await makeNotification(other, { minutesAgo: 40 * 24 * 60, isRead: true });
      const res = await post(me, '/cleanup');
      assert.deepEqual(res.body.data, { archived: 1, olderThanDays: 30 });
      assert.ok((await Notification.findById(old._id)).archivedAt);
      assert.equal(await Notification.countDocuments({ userId: other.id, archivedAt: { $ne: null } }), 0);
      assert.ok(DAY > 0);
    });

    it('TC-M14-08/10: thông báo yêu cầu điều chỉnh điểm có trạng thái duyệt cho Boss; Staff không thấy; pendingApprovals', async () => {
      const boss = makeUser('BOSS');
      const staff = makeUser('STAFF');
      const small = await PointAdjustmentRequest.create({ customerId: new Types.ObjectId(), points: 200, reasonType: 'INCIDENT', reason: 'Lỗi tích giờ', requestedBy: staff.id });
      const big = await PointAdjustmentRequest.create({ customerId: new Types.ObjectId(), points: -800, reasonType: 'INCIDENT', reason: 'Trừ nhầm', requestedBy: boss.id });
      await PointAdjustmentRequest.create({ customerId: new Types.ObjectId(), points: 50, reasonType: 'OTHER', reason: 'Đã duyệt', requestedBy: staff.id, status: 'APPROVED' });
      for (const r of [small, big]) {
        await makeNotification(boss, { type: 'APPROVAL', title: '[Cần duyệt]', referenceType: 'POINT_ADJUSTMENT_REQUEST', referenceId: r._id });
        await makeNotification(staff, { type: 'APPROVAL', title: '[Cần duyệt]', referenceType: 'POINT_ADJUSTMENT_REQUEST', referenceId: r._id });
      }
      const res = await get(boss, '?type=APPROVAL');
      assert.equal(res.body.meta.pendingApprovals, 2);
      const byId = Object.fromEntries(res.body.data.map((n) => [n.referenceId, n.approval]));
      assert.deepEqual(byId[small._id.toString()], { requestId: small._id.toString(), status: 'PENDING_APPROVAL', points: 200, requiresOtp: false, selfRequested: false });
      assert.deepEqual([byId[big._id.toString()].requiresOtp, byId[big._id.toString()].selfRequested], [true, true]);
      // Đã xử lý → trạng thái cập nhật trên thông báo
      await PointAdjustmentRequest.updateOne({ _id: small._id }, { status: 'APPROVED' });
      assert.equal((await get(boss, '?type=APPROVAL')).body.data.find((n) => n.referenceId === small._id.toString()).approval.status, 'APPROVED');
      // Staff: không có approval, pendingApprovals = null
      const st = await get(staff);
      assert.equal(st.body.meta.pendingApprovals, null);
      assert.ok(st.body.data.every((n) => n.approval === null));
    });

    it('UC-B07 / TC-M14-13: kênh nhận thông báo – mặc định, lưu được, có audit; chỉ Boss', async () => {
      const boss = makeUser('BOSS');
      const first = await request(app).get(`${BASE}/channels`).set('Authorization', boss.token);
      assert.deepEqual(first.body.data, { posBell: true, zaloZns: false, telegram: false });
      const put = await request(app).put(`${BASE}/channels`).set('Authorization', boss.token).send({ posBell: false, zaloZns: true, telegram: true });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      assert.deepEqual((await request(app).get(`${BASE}/channels`).set('Authorization', boss.token)).body.data, { posBell: false, zaloZns: true, telegram: true });
      assert.equal((await Setting.findById('notificationChannels')).value.zaloZns, true);
      assert.equal(await AuditLog.countDocuments({ action: 'NOTIFICATION_CHANNELS_UPDATE' }), 1);
      assert.equal((await request(app).put(`${BASE}/channels`).set('Authorization', boss.token).send({ posBell: true })).status, 400);
      for (const role of ['STAFF', 'CUSTOMER']) {
        assert.equal((await request(app).get(`${BASE}/channels`).set('Authorization', makeUser(role).token)).status, 403);
      }
    });

    it('tìm theo mã có dấu # (TC-M14-06)', async () => {
      const me = makeUser('BOSS');
      await makeNotification(me, { title: 'Hoàn tiền', referenceCode: 'HD-2026-0001' });
      await makeNotification(me, { title: 'Khác', minutesAgo: 1 });
      assert.deepEqual((await get(me, '?q=%23HD-2026-0001')).body.data.map((n) => n.title), ['Hoàn tiền']);
    });
  });
});
