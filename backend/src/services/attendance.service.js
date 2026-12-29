import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Attendance } from '../models/Attendance.js';
import { AttendanceRequest } from '../models/AttendanceRequest.js';
import { AuditLog } from '../models/AuditLog.js';
import { LateRequest } from '../models/LateRequest.js';
import { Notification } from '../models/Notification.js';
import { Setting } from '../models/Setting.js';
import { Shift } from '../models/Shift.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { User } from '../models/User.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { AppError } from '../utils/AppError.js';
import { isShiftManager, resolvePermissions, staffTypeOf } from '../utils/permissions.js';
import { maskNetwork, networkOf } from '../utils/clientIp.js';
import { notifySafe } from './notification.service.js';
import { currentStoreId, storeFilter, storeSettingKey } from '../utils/tenant.js';

// Chấm công bằng Wi-Fi của quán + điện thoại đã gắn (26/12/2026: bỏ mã QR).
// - Nhân viên mở app đã cài, bấm "Vào ca" / "Tan ca" bằng tài khoản của mình. Giờ luôn lấy từ máy chủ, không nhận giờ từ client.
// Chống chấm công gian lận:
// - Wi-Fi quán: quản lý / chủ quán lưu sẵn mạng Internet của quán ("Wi-Fi của quán", settings theo quán). Điện thoại phải dùng
//   1 mạng đã lưu; chưa lưu mạng nào → chưa chấm công được (utils/clientIp.js).
// - Gắn máy 2 chiều: 1 tài khoản chỉ chấm trên 1 máy, 1 máy chỉ thuộc 1 tài khoản. Dùng máy của người khác / máy lạ → chặn và
//   báo ngay chủ quán + quản lý. Đổi điện thoại thật thì quản lý / chủ quán bấm "Đổi máy". Gắn máy lần đầu cũng được báo.
// - Giờ công chỉ tính trong khung ca (bắt đầu → kết thúc + 15 phút); phần ngoài ≥ 15 phút thành yêu cầu tăng ca chờ duyệt.
// - Chỉ người có ca trong lịch mới vào ca được, từ 30 phút trước giờ bắt đầu tới hết ca (26/12/2026). Đi làm đột xuất → gửi yêu cầu,
//   quản lý duyệt mới có lượt chấm công (giờ vào = lúc gửi). Đã vào ca thì luôn tan ca được.
// - Quản lý (shift.manage) không có lịch làm việc: vào ca / tan ca lúc nào cũng được, giờ công = giờ thật từ lúc vào tới lúc ra (30/12/2026).
// - Quên tan ca → nhân viên gửi "Sửa công", chủ quán duyệt mới tính công.
// - Chỉ tài khoản loại "Nhân viên" mới chấm công (tài khoản quầy là máy dùng chung).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const VN_OFFSET_MS = 7 * HOUR;
export const LATE_GRACE_MINUTES = 5; // trễ / về sớm trong 5 phút không tính
export const MAX_OPEN_HOURS = 16; // quá 16 giờ chưa tan ca = quên chấm
export const EARLY_CHECKIN_MINUTES = 30; // vào ca sớm nhất 30 phút trước giờ bắt đầu ca
export const PAY_GRACE_MINUTES = 15; // giờ công tính tới giờ kết thúc ca + 15 phút
export const OVERTIME_MIN_MINUTES = 15; // ngoài khung ca từ 15 phút trở lên mới thành yêu cầu tăng ca
const DEVICE_ALERT_QUIET_MS = 10 * MINUTE; // bấm liên tục: cùng 1 nội dung chỉ báo quản lý 1 lần trong 10 phút

const iso = (d) => (d ? new Date(d).toISOString() : null);
const vnDate = (t) => new Date(new Date(t).getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
const diffMinutes = (a, b) => Math.max(0, Math.floor((new Date(a) - new Date(b)) / MINUTE));
const overGrace = (m) => (m > LATE_GRACE_MINUTES ? m : 0);
const plannedStart = (s) => s.plannedStartAt ?? s.startAt;
const isStale = (a, now) => now - a.checkInAt > MAX_OPEN_HOURS * HOUR;

// ---------------- Wi-Fi cố định của quán ----------------
// Lưu ở settings "<storeId>:attendanceWifi" = [{ net, label, addedAt, addedBy }]. net = mạng (utils/clientIp.js networkOf),
// chỉ trả ra dạng đã che bớt. Trang web không đọc được tên Wi-Fi: "lưu Wi-Fi" = lưu địa chỉ Internet máy quản lý đang dùng.
export const STORE_WIFI_KEY = 'attendanceWifi';
export const MAX_STORE_WIFI = 5;
const wifiId = (net) => crypto.createHash('sha256').update(`store-wifi:${net}`).digest('hex').slice(0, 12);

async function loadStoreWifi() {
  const doc = await Setting.findById(storeSettingKey(STORE_WIFI_KEY)).lean();
  return Array.isArray(doc?.value) ? doc.value : [];
}

/** GET /attendance/wifi (shift.manage): các mạng đã lưu + mạng máy đang gọi (để biết đang ở Wi-Fi quán hay chưa). */
export async function listStoreWifi(ctx = {}) {
  const items = await loadStoreWifi();
  const cur = networkOf(ctx.ip);
  return {
    items: items.map((w) => ({ id: wifiId(w.net), label: w.label, network: maskNetwork(w.net), addedAt: w.addedAt, isCurrent: w.net === cur })),
    current: { network: maskNetwork(cur), saved: !!cur && items.some((w) => w.net === cur) },
    max: MAX_STORE_WIFI,
  };
}

/** POST /attendance/wifi (shift.manage): lưu mạng máy đang dùng làm Wi-Fi của quán. */
export async function addStoreWifi({ label }, ctx, now = new Date()) {
  const net = networkOf(ctx.ip);
  if (!net) throw new AppError('VALIDATION_ERROR', 'Không xác định được mạng đang dùng, hãy tải lại trang rồi thử lại', [{ reason: 'NETWORK_UNKNOWN' }]);
  const key = storeSettingKey(STORE_WIFI_KEY);
  await Setting.updateOne({ _id: key }, { $setOnInsert: { value: [] } }, { upsert: true });
  // Có điều kiện: chưa có mạng này + chưa đủ số mạng tối đa (2 người bấm cùng lúc không lưu trùng)
  const res = await Setting.updateOne(
    { _id: key, 'value.net': { $ne: net }, [`value.${MAX_STORE_WIFI - 1}`]: { $exists: false } },
    { $push: { value: { net, label, addedAt: now, addedBy: new mongoose.Types.ObjectId(ctx.actor.id) } }, $set: { updatedBy: ctx.actor.id } },
  );
  if (!res.modifiedCount) {
    const items = await loadStoreWifi();
    const same = items.find((w) => w.net === net);
    if (same) throw new AppError('DUPLICATE', `Mạng này đã được lưu với tên "${same.label}"`, [{ reason: 'WIFI_EXISTS' }]);
    throw new AppError('INVALID_STATE', `Đã lưu đủ ${MAX_STORE_WIFI} mạng, hãy xoá bớt mạng không dùng nữa`, [{ reason: 'WIFI_LIMIT' }]);
  }
  await AuditLog.create({
    actorId: ctx.actor.id,
    action: 'STORE_WIFI_ADD',
    entityType: 'Setting',
    entityId: new mongoose.Types.ObjectId(ctx.actor.id), // như các thao tác cài đặt khác: settings không có ObjectId
    before: null,
    after: { label, network: maskNetwork(net) },
    requestId: ctx.requestId,
  });
  return listStoreWifi(ctx);
}

/** DELETE /attendance/wifi/:id (shift.manage): bỏ 1 mạng đã lưu. Xoá hết → nhân viên chưa chấm công được cho tới khi lưu lại. */
export async function removeStoreWifi(id, ctx) {
  const w = (await loadStoreWifi()).find((x) => wifiId(x.net) === id);
  if (!w) throw new AppError('NOT_FOUND', 'Không tìm thấy mạng Wi-Fi này');
  await Setting.updateOne({ _id: storeSettingKey(STORE_WIFI_KEY) }, { $pull: { value: { net: w.net } }, $set: { updatedBy: ctx.actor.id } });
  await AuditLog.create({
    actorId: ctx.actor.id,
    action: 'STORE_WIFI_REMOVE',
    entityType: 'Setting',
    entityId: new mongoose.Types.ObjectId(ctx.actor.id), // như các thao tác cài đặt khác: settings không có ObjectId
    before: { label: w.label, network: maskNetwork(w.net) },
    after: null,
    requestId: ctx.requestId,
  });
  return listStoreWifi(ctx);
}

/** Điện thoại phải dùng 1 trong các mạng Wi-Fi quán đã lưu. */
async function assertStoreNetwork(ip) {
  const wifi = await loadStoreWifi();
  if (!wifi.length) {
    throw new AppError('INVALID_STATE', 'Quán chưa lưu Wi-Fi chấm công. Hãy nhờ quản lý hoặc chủ quán nối Wi-Fi của quán rồi mở "Lịch & Chấm công" → "Wi-Fi của quán" để lưu.', [
      { reason: 'STORE_WIFI_NOT_SET' },
    ]);
  }
  const net = networkOf(ip);
  if (net && wifi.some((w) => w.net === net)) return;
  throw new AppError(
    'INVALID_STATE',
    'Điện thoại chưa dùng Wi-Fi của quán. Hãy tắt 4G, nối Wi-Fi của quán rồi thử lại. Nếu đã nối mà vẫn báo lỗi, có thể nhà mạng vừa đổi địa chỉ: nhờ quản lý mở "Wi-Fi của quán" và lưu lại mạng.',
    [{ reason: 'NOT_STORE_NETWORK' }],
  );
}

// ---------------- Gắn máy (2 chiều) ----------------

const hashDevice = (id) => crypto.createHash('sha256').update(`attendance-device:${id}`).digest('hex');
function deviceLabel(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : 'Thiết bị khác';
  const browser = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Trình duyệt';
  return `${os} · ${browser}`;
}

/** Nhân viên khác của quán đang gắn máy này (tài khoản đã khoá / chuyển thành tài khoản quầy thì không tính). */
const deviceOwner = (hash, userId) =>
  User.findOne(
    { ...storeFilter(), _id: { $ne: userId }, role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' }, 'attendanceDevice.hash': hash },
    { fullName: 1, attendanceDevice: 1 },
  )
    .sort({ 'attendanceDevice.boundAt': 1, _id: 1 })
    .lean();

/** Báo chủ quán + quản lý (trừ chính người đó) về máy chấm công; cùng nội dung trong 10 phút chỉ báo 1 lần. */
async function notifyDevice(userId, title, message) {
  const since = new Date(Date.now() - DEVICE_ALERT_QUIET_MS);
  for (const r of await reviewersOf(userId)) {
    if (await Notification.exists({ userId: r._id, createdAt: { $gte: since }, referenceId: userId, message })) continue;
    await notifySafe(r._id, { type: 'APPROVAL', title, message, referenceType: 'ATTENDANCE_DEVICE', referenceId: userId });
  }
}

/**
 * Máy (mã máy app tự sinh, gửi ở header X-Device-Id) phải là máy đã gắn với tài khoản này và không thuộc nhân viên khác.
 * Chưa gắn máy nào → gắn máy này. Sai máy → chặn + báo chủ quán, quản lý.
 */
async function assertDevice(userId, action, ctx, now) {
  const id = ctx.deviceId;
  if (typeof id !== 'string' || id.length < 16 || id.length > 100) {
    throw new AppError('VALIDATION_ERROR', 'Thiếu mã máy chấm công, hãy mở lại ứng dụng rồi thử lại', [{ field: 'header.X-Device-Id', reason: 'DEVICE_REQUIRED' }]);
  }
  const hash = hashDevice(id);
  const label = deviceLabel(ctx.userAgent ?? '');
  const me = await User.findById(userId, { fullName: 1, attendanceDevice: 1 }).lean();
  const mine = me?.attendanceDevice?.hash ?? null;
  const name = me?.fullName ?? 'Nhân viên';
  const doing = action === 'IN' ? 'vào ca' : 'tan ca';

  const blockOther = async (owner) => {
    await notifyDevice(
      userId,
      'Nghi chấm công hộ',
      `${name} vừa thử ${doing} bằng điện thoại của ${owner.fullName ?? 'nhân viên khác'} (${label}). Hệ thống đã chặn, hãy kiểm tra lại với 2 người.`,
    );
    throw new AppError('INVALID_STATE', 'Điện thoại này đã gắn với tài khoản của nhân viên khác nên không chấm công được. Hệ thống đã báo quản lý. Hãy dùng điện thoại của bạn.', [
      { reason: 'DEVICE_OF_OTHER' },
    ]);
  };

  const owner = await deviceOwner(hash, userId);
  // Dữ liệu cũ (trước 26/12/2026) có thể có 2 người cùng gắn 1 máy: người gắn trước được giữ
  const keepMine = mine === hash && owner && me.attendanceDevice.boundAt <= owner.attendanceDevice.boundAt;
  if (owner && !keepMine) await blockOther(owner);
  if (mine === hash) return;

  if (!mine) {
    const bound = await User.updateOne({ _id: userId, 'attendanceDevice.hash': null }, { $set: { attendanceDevice: { hash, label, boundAt: now } } });
    if (bound.modifiedCount) {
      // 2 người cùng gắn 1 máy đúng lúc đó → bỏ gắn, chặn
      const other = await deviceOwner(hash, userId);
      if (other) {
        await User.updateOne({ _id: userId, 'attendanceDevice.hash': hash }, { $set: { attendanceDevice: { hash: null, label: null, boundAt: null } } });
        await blockOther(other);
      }
      await notifyDevice(userId, 'Gắn điện thoại chấm công mới', `${name} vừa gắn điện thoại ${label} để chấm công. Nếu đây không phải máy của ${name}, hãy bấm "Đổi máy" ở tab "Điện thoại chấm công".`);
      return;
    }
    // Bấm 2 lần cùng lúc: lần kia vừa gắn xong
    const again = await User.findById(userId, { attendanceDevice: 1 }).lean();
    if (again?.attendanceDevice?.hash === hash) return;
  }
  await notifyDevice(
    userId,
    'Chấm công bằng điện thoại lạ',
    `${name} vừa thử ${doing} bằng điện thoại chưa đăng ký (${label}). Hệ thống đã chặn. Nếu ${name} đổi điện thoại thật, hãy bấm "Đổi máy" ở tab "Điện thoại chấm công".`,
  );
  throw new AppError(
    'INVALID_STATE',
    'Đây không phải điện thoại đã đăng ký chấm công của bạn. Hệ thống đã báo quản lý. Nếu bạn vừa đổi điện thoại hoặc cài lại ứng dụng, hãy nhờ quản lý bấm "Đổi máy" rồi thử lại.',
    [{ reason: 'DEVICE_NOT_REGISTERED', registeredDevice: me?.attendanceDevice?.label ?? null }],
  );
}

/**
 * DELETE /attendance/devices/:userId (shift.manage: chủ quán, quản lý): bỏ máy đã gắn → lần chấm sau gắn máy mới.
 * Không tự đổi máy của mình (quản lý tự đổi thì gắn máy khác để chấm hộ được); chỉ đổi cho nhân viên (không cho chủ quán).
 */
export async function resetDevice(userId, { actor, requestId }) {
  if (String(userId) === String(actor.id)) throw new AppError('FORBIDDEN', 'Không tự đổi máy chấm công của mình, hãy nhờ chủ quán');
  const u = await User.findOne({ _id: userId, role: 'STAFF', ...storeFilter() }, { attendanceDevice: 1 }).lean();
  if (!u) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  await User.updateOne({ _id: u._id }, { $set: { attendanceDevice: { hash: null, label: null, boundAt: null } } });
  await AuditLog.create({
    actorId: actor.id,
    action: 'ATTENDANCE_DEVICE_RESET',
    entityType: 'User',
    entityId: u._id,
    before: { device: u.attendanceDevice?.label ?? null },
    after: { device: null },
    requestId,
  });
  return { reset: true };
}

// ---------------- Nhân viên ----------------

// Dữ liệu của chính mình: chỉ cần là nhân viên của quán, không phụ thuộc quyền Boss cấp / thu hồi
function assertEmployee(actor) {
  if (actor.role !== 'STAFF') throw new AppError('FORBIDDEN', 'Chức năng này chỉ dành cho nhân viên');
}
// Chấm công / sửa công: chỉ tài khoản loại "Nhân viên" (tài khoản quầy là máy dùng chung)
function assertClocker(actor) {
  assertEmployee(actor);
  if ((actor.staffType ?? 'EMPLOYEE') !== 'EMPLOYEE') {
    throw new AppError('FORBIDDEN', 'Tài khoản quầy không dùng để chấm công, hãy dùng tài khoản nhân viên của bạn');
  }
}

export function toAttendanceDTO(a) {
  return {
    id: a._id.toString(),
    workDate: a.workDate,
    shiftId: a.shiftId?.toString() ?? null,
    shiftName: a.shiftName ?? null,
    plannedStartAt: iso(a.plannedStartAt),
    plannedEndAt: iso(a.plannedEndAt),
    checkInAt: iso(a.checkInAt),
    checkOutAt: iso(a.checkOutAt),
    lateMinutes: a.lateMinutes,
    excusedLateMinutes: a.excusedLateMinutes ?? 0,
    earlyMinutes: a.earlyMinutes,
    workedMinutes: a.workedMinutes,
    overtimeMinutes: a.overtimeMinutes ?? 0,
    flags: [...(a.flags ?? [])],
    status: a.status,
  };
}

/** Giờ kết thúc khung tính công: giờ kết thúc ca, hoặc lúc người xin trễ đến nếu ở lại hỗ trợ; + 15 phút dọn dẹp. */
export const payCapOf = (a) => new Date(Math.max(new Date(a.plannedEndAt).getTime(), a.coverUntil ? new Date(a.coverUntil).getTime() : 0) + PAY_GRACE_MINUTES * MINUTE);

/** Ở lại hỗ trợ người ca sau xin trễ: tới lúc người đó vào ca (chưa đến thì tới giờ đã xin). null = không ở lại. */
async function coverUntilOf(a) {
  if (!a.shiftId || !a.plannedEndAt) return null;
  const rows = await LateRequest.find({ 'cover.userId': a.userId, 'cover.shiftId': a.shiftId, status: 'APPROVED' }, { arriveAt: 1, arrivedAt: 1 }).lean();
  const until = Math.max(0, ...rows.map((r) => (r.arrivedAt ?? r.arriveAt).getTime()));
  return until > a.plannedEndAt.getTime() ? new Date(until) : null;
}

/** Người xin trễ đã vào ca → đóng đơn, báo người đang ở lại hỗ trợ dọn dẹp rồi tan ca. */
async function closeLateRequest(userId, shiftId, now) {
  await LateRequest.updateOne({ userId, shiftId, open: true, status: 'PENDING' }, { $set: { status: 'EXPIRED', open: false } });
  const r = await LateRequest.findOneAndUpdate({ userId, shiftId, open: true, status: 'APPROVED' }, { $set: { arrivedAt: now, open: false } }).lean();
  if (!r) return;
  if (r.cover) {
    const [staying, me] = await Promise.all([
      Attendance.findOne({ userId: r.cover.userId, shiftId: r.cover.shiftId, status: 'OPEN' }).lean(),
      User.findById(userId, { fullName: 1 }).lean(),
    ]);
    if (staying?.plannedEndAt) {
      await notifySafe(r.cover.userId, {
        type: 'SYSTEM', title: `${me?.fullName ?? 'Người ca sau'} đã đến`, referenceType: 'LATE_REQUEST', referenceId: r._id,
        message: `${me?.fullName ?? 'Người ca sau'} đã vào ca. Bạn dọn dẹp rồi bấm "Tan ca", giờ công tính tới ${fmtVnTime(payCapOf({ ...staying, coverUntil: now }))}.`,
      });
    }
  }
  emitToStoreStaff(currentStoreId(), 'roster:changed', { late: true });
}

/** Giờ công trong khung ca + phần ngoài khung (đến sớm trước giờ bắt đầu, về muộn sau giờ kết thúc + 15 phút). */
export function payOf(a, end) {
  const total = diffMinutes(end, a.checkInAt);
  if (!a.plannedEndAt) return { worked: total, extra: 0 }; // làm ngoài lịch: tính hết, gắn cờ cho chủ quán xem
  const start = a.plannedStartAt && a.plannedStartAt > a.checkInAt ? a.plannedStartAt : a.checkInAt;
  const cap = payCapOf(a);
  const stop = end < cap ? end : cap;
  const worked = stop > start ? diffMinutes(stop, start) : 0;
  return { worked, extra: Math.max(0, total - worked) };
}

/** Ca chưa kết thúc: còn trước giờ kết thúc, hoặc ca tới hết khách (untilClose) bắt đầu chưa quá MAX_OPEN_HOURS giờ. */
const notEnded = (now) => ({ $or: [{ plannedEndAt: { $gt: now } }, { untilClose: true, plannedStartAt: { $gt: new Date(now - MAX_OPEN_HOURS * HOUR) } }] });

/** Ca Boss đã xếp khớp với giờ vào ca: từ 30 phút trước giờ bắt đầu tới giờ kết thúc; nhiều ca thì lấy ca gần giờ bắt đầu nhất. */
async function findPlannedShift(userId, now) {
  const near = { $gte: new Date(now - 24 * HOUR), $lte: new Date(now.getTime() + EARLY_CHECKIN_MINUTES * MINUTE) };
  const shifts = await Shift.find({
    staffIds: userId,
    scheduledBy: { $ne: null },
    $and: [notEnded(now), { $or: [{ plannedStartAt: near }, { plannedStartAt: null, startAt: near }] }],
  }).lean();
  return shifts.sort((a, b) => Math.abs(plannedStart(a) - now) - Math.abs(plannedStart(b) - now))[0] ?? null;
}

const markMissing = (id) => Attendance.updateOne({ _id: id, status: 'OPEN' }, { $set: { status: 'MISSING_OUT' } });

/** Không có ca để vào: báo rõ chưa tới giờ hay không có ca. */
async function rejectNoShift(userId, now) {
  const next = await Shift.findOne({ staffIds: userId, scheduledBy: { $ne: null }, status: { $ne: 'CLOSED' }, startAt: { $gt: now, $lte: new Date(now.getTime() + 12 * HOUR) } }).sort({ startAt: 1 }).lean();
  if (next) {
    const from = new Date(plannedStart(next).getTime() - EARLY_CHECKIN_MINUTES * MINUTE);
    throw new AppError('INVALID_STATE', `Chưa tới giờ vào ca. ${next.name} bắt đầu ${fmtVnTime(plannedStart(next))}, bạn vào ca được từ ${fmtVnTime(from)}.`, [{ reason: 'TOO_EARLY', from: iso(from) }]);
  }
  throw new AppError('INVALID_STATE', 'Bạn không có ca làm trong giờ này nên không vào ca được. Nếu đi làm đột xuất, hãy gửi yêu cầu để quản lý duyệt.', [{ reason: 'NOT_SCHEDULED' }]);
}

const MANAGER_SHIFT = 'Quản lý'; // tên hiện ở bảng công cho lượt của quản lý (không gắn ca)

async function checkIn(userId, now, free) {
  const open = await Attendance.findOne({ userId, status: 'OPEN' });
  if (open && !isStale(open, now)) throw new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
  if (open) await markMissing(open._id);

  if (free) {
    try {
      return await Attendance.create({ userId, workDate: vnDate(now), shiftId: null, shiftName: MANAGER_SHIFT, plannedStartAt: null, plannedEndAt: null, checkInAt: now });
    } catch (err) {
      if (err?.code === 11000) throw new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
      throw err;
    }
  }
  const shift = await findPlannedShift(userId, now);
  if (!shift) await rejectNoShift(userId, now);
  // Vào lại cùng một ca (ra ngoài giữa ca): không tính trễ lần nữa, bỏ "về sớm" của lượt trước
  const again = await Attendance.exists({ userId, shiftId: shift._id });
  // Có đơn xin trễ được chấp nhận: tới giờ đã xin là có phép, sau đó mới tính trễ
  const allowed = again ? null : await LateRequest.findOne({ userId, shiftId: shift._id, status: 'APPROVED' }, { arriveAt: 1 }).lean();
  const total = again ? 0 : overGrace(diffMinutes(now, plannedStart(shift)));
  const late = total && allowed ? overGrace(diffMinutes(now, allowed.arriveAt)) : total;
  let created;
  try {
    created = await Attendance.create({
      userId,
      workDate: shift.shiftDate,
      shiftId: shift._id,
      shiftName: shift.name,
      plannedStartAt: plannedStart(shift),
      plannedEndAt: shift.plannedEndAt ?? null,
      checkInAt: now,
      lateMinutes: late,
      excusedLateMinutes: total - late,
    });
  } catch (err) {
    if (err?.code === 11000) throw new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
    throw err;
  }
  if (again) await Attendance.updateMany({ userId, shiftId: shift._id, _id: { $ne: created._id } }, { $set: { earlyMinutes: 0 } });
  await closeLateRequest(userId, shift._id, now);
  return created;
}

async function checkOut(userId, now) {
  const open = await Attendance.findOne({ userId, status: 'OPEN' });
  if (!open) throw new AppError('INVALID_STATE', 'Bạn chưa vào ca', [{ reason: 'NOT_CHECKED_IN' }]);
  if (isStale(open, now)) {
    await markMissing(open._id);
    throw new AppError('INVALID_STATE', `Lượt vào ca trước đã quá ${MAX_OPEN_HOURS} giờ, được ghi là quên chấm tan ca. Hãy báo chủ quán.`, [{ reason: 'MISSING_OUT' }]);
  }
  open.coverUntil = await coverUntilOf(open);
  const { worked, extra } = payOf(open, now);
  const flags = open.coverUntil && now > open.plannedEndAt ? ['COVER'] : [];
  const overtime = extra >= OVERTIME_MIN_MINUTES ? extra : 0;
  if (overtime) flags.push('OVERTIME_PENDING');
  const closed = await Attendance.findOneAndUpdate(
    { _id: open._id, status: 'OPEN' },
    {
      $set: {
        status: 'CLOSED',
        checkOutAt: now,
        coverUntil: open.coverUntil,
        workedMinutes: worked,
        overtimeMinutes: overtime,
        earlyMinutes: open.plannedEndAt ? overGrace(diffMinutes(open.plannedEndAt, now)) : 0,
      },
      ...(flags.length ? { $addToSet: { flags: { $each: flags } } } : {}),
    },
    { returnDocument: 'after' },
  );
  if (!closed) throw new AppError('INVALID_STATE', 'Bạn chưa vào ca', [{ reason: 'NOT_CHECKED_IN' }]);
  // Ngoài khung ca ≥ 15 phút → yêu cầu tăng ca chờ chủ quán duyệt (chưa cộng vào giờ công)
  if (overtime) {
    const req = await AttendanceRequest.create({ userId, attendanceId: closed._id, type: 'OVERTIME', minutes: overtime });
    await notifyReviewers(req, userId, `xin tính ${overtime} phút tăng ca (${closed.shiftName ?? 'ca'} ngày ${closed.workDate})`);
  }
  return closed;
}

/** POST /attendance/clock (quản lý không cần có ca): vào ca (IN) / tan ca (OUT) trên Wi-Fi quán, bằng điện thoại đã gắn. */
export async function clock(actor, { action }, now = new Date(), ctx = {}) {
  assertClocker(actor);
  // Thứ tự: mạng trước rồi mới tới máy (máy ở ngoài quán không bao giờ được gắn)
  await assertStoreNetwork(ctx.ip);
  const userId = new mongoose.Types.ObjectId(actor.id);
  await assertDevice(userId, action, ctx, now);
  const a = action === 'IN' ? await checkIn(userId, now, isShiftManager(actor)) : await checkOut(userId, now);
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
  return toAttendanceDTO(a);
}

/**
 * POST /attendance/unscheduled: xin vào ca đột xuất (không có ca trong lịch). Vẫn phải ở Wi-Fi quán + đúng điện thoại.
 * Duyệt xong mới có lượt chấm công, giờ vào = lúc gửi.
 */
export async function requestUnscheduled(actor, { reason }, now = new Date(), ctx = {}) {
  assertClocker(actor);
  if (isShiftManager(actor)) throw new AppError('INVALID_STATE', 'Quản lý vào ca không cần xin, hãy bấm "Vào ca"', [{ reason: 'FREE_CLOCK' }]);
  await assertStoreNetwork(ctx.ip);
  const userId = new mongoose.Types.ObjectId(actor.id);
  await assertDevice(userId, 'IN', ctx, now);
  const open = await Attendance.findOne({ userId, status: 'OPEN' }).lean();
  if (open && !isStale(open, now)) throw new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
  if (await findPlannedShift(userId, now)) throw new AppError('INVALID_STATE', 'Bạn có ca trong giờ này, hãy bấm "Vào ca"', [{ reason: 'HAS_SHIFT' }]);
  let req;
  try {
    req = await AttendanceRequest.create({
      userId, attendanceId: new mongoose.Types.ObjectId(), type: 'UNSCHEDULED', requestedCheckInAt: now, workDate: vnDate(now), reason,
    });
  } catch (err) {
    if (err?.code === 11000) throw new AppError('INVALID_STATE', 'Bạn đã gửi yêu cầu vào ca đột xuất, đang chờ quản lý duyệt', [{ reason: 'REQUEST_PENDING' }]);
    throw err;
  }
  await notifyReviewers(req, actor.id, `xin vào ca đột xuất từ ${fmtVnTime(now)} – "${reason}"`);
  return toRequestDTO(req, null);
}

/** GET /attendance/me/today: đang làm hay chưa, các lượt hôm nay, ca sắp tới. */
export async function getMyToday(actor, now = new Date()) {
  assertEmployee(actor);
  const userId = new mongoose.Types.ObjectId(actor.id);
  const today = vnDate(now);
  const free = isShiftManager(actor);
  const [open, records, upcoming, planned, waiting] = await Promise.all([
    Attendance.findOne({ userId, status: 'OPEN' }).lean(),
    Attendance.find({ userId, workDate: today }).sort({ checkInAt: 1 }).lean(),
    Shift.find({ staffIds: userId, scheduledBy: { $ne: null }, status: { $ne: 'CLOSED' }, ...notEnded(now) }).sort({ startAt: 1 }).limit(10).lean(),
    findPlannedShift(userId, now),
    AttendanceRequest.findOne({ userId, type: 'UNSCHEDULED', status: 'PENDING', requestedCheckInAt: { $gt: new Date(now - MAX_OPEN_HOURS * HOUR) } }).sort({ createdAt: -1 }).lean(),
  ]);
  const current = open && !isStale(open, now) ? open : null;
  // Ca kế tiếp: bỏ ca đang làm / đã chấm xong
  const done = new Set([...records, ...(current ? [current] : [])].map((r) => String(r.shiftId)));
  const next = free ? null : (upcoming.find((s) => !done.has(String(s._id))) ?? null);
  return {
    serverTime: iso(now),
    current: current ? { ...toAttendanceDTO(current), workedMinutes: diffMinutes(now, current.checkInAt) } : null,
    records: records.map(toAttendanceDTO),
    freeClock: free, // quản lý: không cần có ca
    canCheckIn: free || !!planned, // có ca trong giờ này
    // Đơn vào ca đột xuất đang chờ quản lý duyệt
    unscheduled: waiting ? { id: waiting._id.toString(), requestedAt: iso(waiting.requestedCheckInAt) } : null,
    nextShift: next ? { id: next._id.toString(), name: next.name, startAt: iso(plannedStart(next)), endAt: iso(next.plannedEndAt), checkInFrom: iso(plannedStart(next).getTime() - EARLY_CHECKIN_MINUTES * MINUTE) } : null,
  };
}

/** GET /attendance/me?month=YYYY-MM: lịch sử chấm công + tổng hợp tháng của tôi. */
export async function getMyMonth(actor, { month }, now = new Date()) {
  assertEmployee(actor);
  const m = month ?? vnDate(now).slice(0, 7);
  const rows = await Attendance.find({ userId: new mongoose.Types.ObjectId(actor.id), workDate: { $gte: `${m}-01`, $lte: `${m}-31` } })
    .sort({ checkInAt: -1 })
    .lean();
  const items = rows.map((r) => toAttendanceDTO(r.status === 'OPEN' && isStale(r, now) ? { ...r, status: 'MISSING_OUT' } : r));
  const sum = (key) => items.reduce((n, r) => n + r[key], 0);
  return {
    month: m,
    summary: {
      workDays: new Set(items.filter((r) => r.status !== 'MISSING_OUT').map((r) => r.workDate)).size,
      workedMinutes: sum('workedMinutes'),
      lateCount: items.filter((r) => r.lateMinutes > 0).length,
      lateMinutes: sum('lateMinutes'),
      earlyCount: items.filter((r) => r.earlyMinutes > 0).length,
      missingCount: items.filter((r) => r.status === 'MISSING_OUT').length,
    },
    items,
  };
}

// ---------------- Chủ quán ----------------

/**
 * GET /attendance?date=YYYY-MM-DD (shift.manage): bảng công cả quán trong 1 ngày.
 * Gồm các lượt đã chấm + người có ca mà chưa chấm (UPCOMING chưa tới giờ / NOT_IN tới giờ chưa vào / ABSENT hết ca không vào).
 */
export async function getDayBoard({ date }, now = new Date()) {
  const day = date ?? vnDate(now);
  const [records, shifts] = await Promise.all([
    Attendance.find({ workDate: day }).sort({ checkInAt: 1 }).lean(),
    Shift.find({ shiftDate: day, scheduledBy: { $ne: null } }).sort({ startAt: 1 }).lean(),
  ]);
  // Đơn xin trễ đã được chấp nhận: chưa tới giờ xin thì chưa coi là "Chưa vào ca"
  const lates = await LateRequest.find({ shiftId: { $in: shifts.map((s) => s._id) }, status: 'APPROVED' }, { userId: 1, shiftId: 1, arriveAt: 1 }).lean();
  const lateOf = new Map(lates.map((l) => [`${l.shiftId}:${l.userId}`, l.arriveAt]));
  const ids = [...new Set([...records.map((r) => String(r.userId)), ...shifts.flatMap((s) => s.staffIds.map(String))])];
  const [users, profiles] = await Promise.all([
    User.find({ _id: { $in: ids }, ...storeFilter() }, { fullName: 1 }).lean(),
    StaffProfile.find({ userId: { $in: ids } }, { userId: 1, employeeCode: 1, position: 1 }).lean(),
  ]);
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const profileOf = new Map(profiles.map((p) => [String(p.userId), p]));
  const staffOf = (id) => ({ id: String(id), fullName: nameOf.get(String(id)) ?? null, employeeCode: profileOf.get(String(id))?.employeeCode ?? null, position: profileOf.get(String(id))?.position ?? null });

  const rows = records.map((r) => {
    const status = r.status === 'OPEN' ? (isStale(r, now) ? 'MISSING_OUT' : 'WORKING') : r.status;
    return {
      staff: staffOf(r.userId),
      shiftName: r.shiftName ?? null,
      plannedStartAt: iso(r.plannedStartAt),
      plannedEndAt: iso(r.plannedEndAt),
      checkInAt: iso(r.checkInAt),
      checkOutAt: iso(r.checkOutAt),
      lateMinutes: r.lateMinutes,
      excusedLateMinutes: r.excusedLateMinutes ?? 0,
      lateUntil: null,
      earlyMinutes: r.earlyMinutes,
      workedMinutes: status === 'WORKING' ? diffMinutes(now, r.checkInAt) : r.workedMinutes,
      overtimeMinutes: r.overtimeMinutes ?? 0,
      flags: [...(r.flags ?? [])],
      status,
    };
  });
  const checked = new Set(records.filter((r) => r.shiftId).map((r) => `${r.shiftId}:${r.userId}`));
  for (const s of shifts) {
    for (const id of s.staffIds) {
      if (checked.has(`${s._id}:${id}`)) continue;
      const start = plannedStart(s);
      const lateUntil = lateOf.get(`${s._id}:${id}`) ?? null;
      rows.push({
        staff: staffOf(id),
        shiftName: s.name,
        plannedStartAt: iso(start),
        plannedEndAt: iso(s.plannedEndAt),
        checkInAt: null,
        checkOutAt: null,
        lateMinutes: 0,
        excusedLateMinutes: 0,
        lateUntil: iso(lateUntil), // xin đến lúc này
        earlyMinutes: 0,
        workedMinutes: 0,
        overtimeMinutes: 0,
        flags: [],
        status: now < (lateUntil ?? start) ? 'UPCOMING' : s.plannedEndAt && now >= s.plannedEndAt ? 'ABSENT' : 'NOT_IN',
      });
    }
  }
  const count = (...st) => rows.filter((r) => st.includes(r.status)).length;
  return {
    date: day,
    summary: {
      working: count('WORKING'),
      closed: count('CLOSED'),
      late: rows.filter((r) => r.lateMinutes > 0).length,
      notIn: count('NOT_IN', 'ABSENT'),
      missingOut: count('MISSING_OUT'),
      // Cần xem lại: làm ngoài lịch / tăng ca chờ duyệt (SELF_QR: chỉ còn ở lượt chấm cũ thời dùng mã QR)
      review: rows.filter((r) => ['OFF_SCHEDULE', 'OVERTIME_PENDING', 'SELF_QR'].some((f) => r.flags.includes(f))).length,
    },
    rows,
  };
}

// ---------------- Sửa công & tăng ca (chủ quán duyệt) ----------------

const REQUEST_LABEL = { CORRECTION: 'sửa công', OVERTIME: 'tăng ca', UNSCHEDULED: 'vào ca đột xuất' };
const fmtVnTime = (d) => {
  const vn = new Date(new Date(d).getTime() + VN_OFFSET_MS);
  const p = (x) => String(x).padStart(2, '0');
  return `${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())} ${p(vn.getUTCDate())}/${p(vn.getUTCMonth() + 1)}`;
};

/** Báo người duyệt công (chủ quán + quản lý) có yêu cầu mới + cập nhật bảng công realtime. */
/** Người duyệt công của quán: chủ quán + nhân viên có quyền shift.manage (quản lý), trừ chính người gửi đơn. */
export async function reviewersOf(userId) {
  const users = await User.find(
    { ...storeFilter(), status: 'ACTIVE', $or: [{ role: 'BOSS' }, { role: 'STAFF', permissions: 'shift.manage' }] },
    { role: 1, permissions: 1, revokedPermissions: 1, staffType: 1 },
  ).lean();
  return users.filter((u) => String(u._id) !== String(userId) && resolvePermissions(u.role, u.permissions, u.revokedPermissions, staffTypeOf(u)).has('shift.manage'));
}

/** GET /attendance/staff (shift.manage): nhân viên chấm công của quán (loại Nhân viên) + máy đã gắn – để xếp ca, đổi máy. */
export async function listClockStaff() {
  const users = await User.find(
    { ...storeFilter(), role: 'STAFF', status: 'ACTIVE', staffType: { $ne: 'COUNTER' } },
    { fullName: 1, attendanceDevice: 1, permissions: 1, revokedPermissions: 1, staffType: 1, role: 1 },
  )
    .sort({ fullName: 1 })
    .lean();
  const profiles = await StaffProfile.find({ userId: { $in: users.map((u) => u._id) } }, { userId: 1, employeeCode: 1, position: 1 }).lean();
  const profileOf = new Map(profiles.map((p) => [String(p.userId), p]));
  return users.map((u) => ({
    id: String(u._id),
    fullName: u.fullName ?? null,
    employeeCode: profileOf.get(String(u._id))?.employeeCode ?? null,
    position: profileOf.get(String(u._id))?.position ?? null,
    isManager: resolvePermissions(u.role, u.permissions, u.revokedPermissions, staffTypeOf(u)).has('shift.manage'),
    device: u.attendanceDevice?.hash ? { label: u.attendanceDevice.label ?? null, boundAt: iso(u.attendanceDevice.boundAt) } : null,
  }));
}

async function notifyReviewers(req, userId, what) {
  const [bosses, staff] = await Promise.all([reviewersOf(userId), User.findById(userId, { fullName: 1 }).lean()]);
  for (const b of bosses) {
    await notifySafe(b._id, {
      type: 'APPROVAL',
      title: `Yêu cầu ${REQUEST_LABEL[req.type]} chờ duyệt`,
      message: `${staff?.fullName ?? 'Nhân viên'} ${what}.`,
      referenceType: 'ATTENDANCE_REQUEST',
      referenceId: req._id,
    });
  }
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { requestId: req._id.toString() });
}

function toRequestDTO(r, attendance, staff) {
  return {
    id: r._id.toString(),
    type: r.type,
    status: r.status,
    requestedCheckInAt: iso(r.requestedCheckInAt),
    requestedCheckOutAt: iso(r.requestedCheckOutAt),
    minutes: r.minutes,
    reason: r.reason ?? null,
    reviewNote: r.reviewNote ?? null,
    reviewedAt: iso(r.reviewedAt),
    createdAt: iso(r.createdAt),
    staff: staff ?? null,
    attendance: attendance ? toAttendanceDTO(attendance) : null,
  };
}

async function requestDTOs(rows, withStaff) {
  const [atts, users] = await Promise.all([
    Attendance.find({ _id: { $in: rows.map((r) => r.attendanceId) } }).lean(),
    withStaff ? User.find({ _id: { $in: rows.map((r) => r.userId) } }, { fullName: 1 }).lean() : [],
  ]);
  const attOf = new Map(atts.map((a) => [String(a._id), a]));
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  return rows.map((r) =>
    toRequestDTO(r, attOf.get(String(r.attendanceId)), withStaff ? { id: String(r.userId), fullName: nameOf.get(String(r.userId)) ?? null } : undefined),
  );
}

/**
 * POST /attendance/requests: nhân viên gửi "Sửa công" cho lượt quên chấm tan ca.
 * Giờ về khai phải sau giờ vào, không ở tương lai và không quá 16 giờ sau giờ vào.
 */
export async function createCorrection(actor, { attendanceId, checkOutAt, reason }, now = new Date()) {
  assertClocker(actor);
  const a = await Attendance.findOne({ _id: attendanceId, userId: actor.id });
  if (!a) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt chấm công');
  if (a.status === 'OPEN' && isStale(a, now)) await markMissing(a._id);
  else if (a.status !== 'MISSING_OUT') {
    throw new AppError('INVALID_STATE', 'Chỉ sửa công được lượt bị ghi "Quên tan ca"', [{ reason: 'NOT_MISSING_OUT', status: a.status }]);
  }
  const end = new Date(checkOutAt);
  const latest = Math.min(now.getTime(), a.checkInAt.getTime() + MAX_OPEN_HOURS * HOUR);
  if (!(end > a.checkInAt) || end.getTime() > latest) {
    const message = `Giờ về phải sau giờ vào ca (${fmtVnTime(a.checkInAt)}), không ở tương lai và không quá ${MAX_OPEN_HOURS} giờ sau giờ vào`;
    throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.checkOutAt', message }]);
  }
  let req;
  try {
    req = await AttendanceRequest.create({ userId: actor.id, attendanceId: a._id, type: 'CORRECTION', requestedCheckOutAt: end, reason });
  } catch (err) {
    if (err?.code === 11000) throw new AppError('INVALID_STATE', 'Lượt này đã có đơn sửa công đang chờ duyệt', [{ reason: 'REQUEST_PENDING' }]);
    throw err;
  }
  await notifyReviewers(req, actor.id, `xin sửa công ngày ${a.workDate}: vào ${fmtVnTime(a.checkInAt)}, về ${fmtVnTime(end)} – "${reason}"`);
  return toRequestDTO(req, await Attendance.findById(a._id).lean());
}

/** GET /attendance/requests/me: đơn sửa công / tăng ca của tôi (mới nhất trước, 50 đơn). */
export async function listMyRequests(actor) {
  assertEmployee(actor);
  const rows = await AttendanceRequest.find({ userId: actor.id }).sort({ createdAt: -1 }).limit(50).lean();
  return requestDTOs(rows, false);
}

/** GET /attendance/requests?status= (shift.manage): danh sách yêu cầu của quán, kèm tên nhân viên + lượt chấm công. */
export async function listRequests({ status = 'PENDING' }) {
  const rows = await AttendanceRequest.find(status === 'ALL' ? {} : { status }).sort({ createdAt: status === 'PENDING' ? 1 : -1 }).limit(100).lean();
  const items = await requestDTOs(rows, true);
  return { items, pending: status === 'PENDING' ? items.length : await AttendanceRequest.countDocuments({ status: 'PENDING' }) };
}

async function loadPending(id, actor) {
  const req = await AttendanceRequest.findById(id);
  if (!req) throw new AppError('NOT_FOUND', 'Không tìm thấy yêu cầu');
  if (String(req.userId) === String(actor.id)) throw new AppError('FORBIDDEN', 'Không tự duyệt đơn của chính mình, cần chủ quán hoặc quản lý khác duyệt');
  if (req.status !== 'PENDING') throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ reason: 'ALREADY_REVIEWED', status: req.status }]);
  return req;
}

/** Lượt chấm công của đơn đột xuất vừa duyệt. Duyệt sau quá 16 giờ → "Quên tan ca" (nhân viên gửi sửa công). */
async function openUnscheduled(req, now, session) {
  const late = now - req.requestedCheckInAt > MAX_OPEN_HOURS * HOUR;
  const open = await Attendance.findOne({ userId: req.userId, status: 'OPEN' }).session(session);
  if (open && isStale(open, now)) await Attendance.updateOne({ _id: open._id }, { $set: { status: 'MISSING_OUT' } }, { session });
  else if (open && !late) throw new AppError('INVALID_STATE', 'Nhân viên này đang trong một ca khác, hãy từ chối yêu cầu', [{ reason: 'ALREADY_CHECKED_IN' }]);
  const [a] = await Attendance.create(
    [{ _id: req.attendanceId, userId: req.userId, workDate: req.workDate, checkInAt: req.requestedCheckInAt, flags: ['UNSCHEDULED'], status: late ? 'MISSING_OUT' : 'OPEN' }],
    { session },
  );
  return a;
}

/**
 * POST /attendance/requests/:id/approve (shift.manage).
 * Vào ca đột xuất: tạo lượt chấm công, giờ vào = lúc gửi yêu cầu.
 * Sửa công: lượt chấm → CLOSED với giờ về đã khai, giờ công vẫn theo khung ca. Tăng ca: cộng số phút vào giờ công.
 * Transaction + cập nhật có điều kiện (PENDING) → 2 người duyệt cùng lúc chỉ 1 lần có hiệu lực.
 */
export async function approveRequest(id, { note }, { actor, requestId }) {
  const req = await loadPending(id, actor);
  const now = new Date();
  let after;
  await mongoose.connection.transaction(async (session) => {
    const claimed = await AttendanceRequest.updateOne(
      { _id: req._id, status: 'PENDING' },
      { $set: { status: 'APPROVED', reviewedBy: actor.id, reviewedAt: now, reviewNote: note ?? null } },
      { session },
    );
    if (!claimed.modifiedCount) throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ reason: 'ALREADY_REVIEWED' }]);
    const a = req.type === 'UNSCHEDULED' ? await openUnscheduled(req, now, session) : await Attendance.findById(req.attendanceId).session(session);
    if (!a) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt chấm công');
    if (req.type === 'CORRECTION') {
      if (!['MISSING_OUT', 'OPEN'].includes(a.status)) throw new AppError('INVALID_STATE', 'Lượt chấm công đã có giờ về', [{ reason: 'ALREADY_CLOSED' }]);
      const end = req.requestedCheckOutAt;
      a.coverUntil = await coverUntilOf(a);
      a.set({ status: 'CLOSED', checkOutAt: end, workedMinutes: payOf(a, end).worked, earlyMinutes: a.plannedEndAt ? overGrace(diffMinutes(a.plannedEndAt, end)) : 0 });
      a.flags = [...new Set([...a.flags, 'CORRECTED', ...(a.coverUntil && end > a.plannedEndAt ? ['COVER'] : [])])];
    } else if (req.type === 'OVERTIME') {
      a.workedMinutes += req.minutes;
      a.flags = [...a.flags.filter((f) => f !== 'OVERTIME_PENDING'), 'OVERTIME_APPROVED'];
    }
    await a.save({ session });
    after = { status: a.status, workedMinutes: a.workedMinutes, checkOutAt: iso(a.checkOutAt) };
    await AuditLog.create(
      [{ actorId: actor.id, action: `ATTENDANCE_${req.type}_APPROVE`, entityType: 'AttendanceRequest', entityId: req._id, before: { status: 'PENDING' }, after, requestId }],
      { session },
    );
  });
  await notifySafe(req.userId, {
    type: 'SYSTEM',
    title: `Đơn ${REQUEST_LABEL[req.type]} đã được duyệt`,
    message:
      req.type === 'UNSCHEDULED'
        ? `Bạn đã vào ca, tính giờ từ ${fmtVnTime(req.requestedCheckInAt)}. Khi về nhớ bấm "Tan ca".${note ? ` Ghi chú: ${note}` : ''}`
        : req.type === 'CORRECTION'
        ? `Chủ quán đã duyệt giờ về ${fmtVnTime(req.requestedCheckOutAt)}.${note ? ` Ghi chú: ${note}` : ''}`
        : `Đã cộng ${req.minutes} phút tăng ca vào giờ công.${note ? ` Ghi chú: ${note}` : ''}`,
    referenceType: 'ATTENDANCE_REQUEST',
    referenceId: req._id,
  });
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { requestId: id });
  const [dto] = await requestDTOs([await AttendanceRequest.findById(req._id).lean()], true);
  return dto;
}

/** POST /attendance/requests/:id/reject (shift.manage): từ chối kèm lý do. Sửa công: lượt vẫn "Quên tan ca". */
export async function rejectRequest(id, { note }, { actor, requestId }) {
  const req = await loadPending(id, actor);
  const claimed = await AttendanceRequest.updateOne(
    { _id: req._id, status: 'PENDING' },
    { $set: { status: 'REJECTED', reviewedBy: actor.id, reviewedAt: new Date(), reviewNote: note } },
  );
  if (!claimed.modifiedCount) throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ reason: 'ALREADY_REVIEWED' }]);
  if (req.type === 'OVERTIME') {
    const a = await Attendance.findById(req.attendanceId);
    if (a) {
      a.flags = [...a.flags.filter((f) => f !== 'OVERTIME_PENDING'), 'OVERTIME_REJECTED'];
      await a.save();
    }
  }
  await AuditLog.create({ actorId: actor.id, action: `ATTENDANCE_${req.type}_REJECT`, entityType: 'AttendanceRequest', entityId: req._id, before: { status: 'PENDING' }, after: { status: 'REJECTED' }, requestId });
  await notifySafe(req.userId, {
    type: 'SYSTEM',
    title: `Đơn ${REQUEST_LABEL[req.type]} bị từ chối`,
    message: `Lý do: ${note}`,
    referenceType: 'ATTENDANCE_REQUEST',
    referenceId: req._id,
  });
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { requestId: id });
  const [dto] = await requestDTOs([await AttendanceRequest.findById(req._id).lean()], true);
  return dto;
}
