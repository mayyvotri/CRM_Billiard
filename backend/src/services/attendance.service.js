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
import { payrollLock, withOpenPayroll } from './payroll.service.js';
import { currentStoreId, storeFilter, storeSettingKey } from '../utils/tenant.js';

// Chấm công bằng Wi-Fi của quán + điện thoại đã gắn (26/12/2026: bỏ mã QR).
// - Nhân viên mở app đã cài, bấm "Vào ca" / "Tan ca" bằng tài khoản của mình. Giờ luôn lấy từ máy chủ, không nhận giờ từ client.
// Chống chấm công gian lận:
// - Wi-Fi quán: quản lý / chủ quán lưu sẵn mạng Internet của quán ("Wi-Fi của quán", settings theo quán). Điện thoại phải dùng
//   1 mạng đã lưu; chưa lưu mạng nào → chưa chấm công được (utils/clientIp.js).
// - Gắn máy 2 chiều: 1 tài khoản chỉ chấm trên 1 máy, 1 máy chỉ thuộc 1 tài khoản. Dùng máy của người khác / máy lạ → chặn và
//   báo ngay chủ quán + quản lý. Đổi điện thoại thật thì quản lý / chủ quán bấm "Đổi máy". Gắn máy lần đầu cũng được báo.
// - Giờ công chỉ tính trong khung ca (bắt đầu → kết thúc + 15 phút); ở lại lâu hơn phải ghi lý do khi tan ca, quản lý duyệt mới cộng thêm.
// - Chỉ người có ca trong lịch mới vào ca được, từ 5 phút trước giờ bắt đầu tới hết ca. Sớm hơn nữa (cùng ngày) → "Vào ca sớm" (01/01/2027):
//   thay ai thì người đó xác nhận, không thay ai thì quản lý duyệt; được đồng ý mới tính công từ lúc bấm. Ngày không có ca → gửi yêu cầu đột xuất,
//   quản lý duyệt mới có lượt chấm công (giờ vào = lúc gửi). Đã vào ca thì luôn tan ca được.
// - Quản lý (shift.manage) không có lịch làm việc: vào ca / tan ca lúc nào cũng được, giờ công = giờ thật từ lúc vào tới lúc ra (30/12/2026).
// - Giao ca (31/12/2026): người vào ca chọn mình thay ai trong những người đang làm. Người được thay nhận thông báo, giờ công tính tới
//   lúc có người vào thay + 15 phút (không sớm hơn giờ hết ca của mình).
// - Quên tan ca → nhân viên gửi "Sửa công", chủ quán duyệt mới tính công.
// - Bỏ ca (31/12/2026): quản lý / chủ quán thấy ai đang trong ca, ai bỏ đi thì cho ra ca từ lúc đó, phạt ngay hoặc đánh dấu để cuối tháng đánh giá.
// - Ca tới hết khách (ca khuya, 01/01/2027): vào ca / tan ca bình thường, không chọn người thay. Quản lý / chủ quán duyệt giờ ra từng người
//   (đúng giờ bấm hoặc sửa lại) rồi mới tính công, không cộng 15 phút.
// - Làm 2 ca trong ngày (02/01/2027): chấm 1 lần vào, 1 lần ra; tới giờ bắt đầu ca thứ 2 tự tách thành 2 lượt (splitDoubles).
// - Chỉ tài khoản loại "Nhân viên" mới chấm công (tài khoản quầy là máy dùng chung).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const VN_OFFSET_MS = 7 * HOUR;
export const LATE_GRACE_MINUTES = 5; // trễ / về sớm trong 5 phút không tính
export const MAX_OPEN_HOURS = 16; // quá 16 giờ chưa tan ca = quên chấm
export const EARLY_CHECKIN_MINUTES = 5; // vào ca bình thường từ 5 phút trước giờ bắt đầu ca, sớm hơn là "Vào ca sớm"
export const PAY_GRACE_MINUTES = 15; // giờ công tính tới giờ kết thúc ca (hoặc lúc có người vào thay) + 15 phút
const DEVICE_ALERT_QUIET_MS = 10 * MINUTE; // bấm liên tục: cùng 1 nội dung chỉ báo quản lý 1 lần trong 10 phút

const iso = (d) => (d ? new Date(d).toISOString() : null);
const vnDate = (t) => new Date(new Date(t).getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
const diffMinutes = (a, b) => Math.max(0, Math.floor((new Date(a) - new Date(b)) / MINUTE));
const overGrace = (m) => (m > LATE_GRACE_MINUTES ? m : 0);
const plannedStart = (s) => s.plannedStartAt ?? s.startAt;
// Vào ca sớm: 16 giờ tính từ giờ bắt đầu ca
const isStale = (a, now) => now - (a.plannedStartAt && a.plannedStartAt > a.checkInAt ? a.plannedStartAt : a.checkInAt) > MAX_OPEN_HOURS * HOUR;
const hasFlag = (a, f) => (a.flags ?? []).includes(f);
/** Giờ bắt đầu tính công: giờ bắt đầu ca, hoặc lúc vào ca nếu vào sau đó / vào sớm đã được đồng ý. */
export const payStartOf = (a) => new Date(a.plannedStartAt && a.plannedStartAt > a.checkInAt && !hasFlag(a, 'EARLY_APPROVED') ? a.plannedStartAt : a.checkInAt);
/** Về sớm: so với giờ hết ca, hoặc lúc đã xác nhận giao ca cho người vào sớm. */
const leftEarly = (a, out) => {
  if (!a.plannedEndAt) return 0;
  let due = a.relief?.early && a.relief.at < a.plannedEndAt ? a.relief.at : a.plannedEndAt;
  if (a.continuedAt && a.continuedAt < due) due = a.continuedAt; // làm nối sang ca thứ 2
  return overGrace(diffMinutes(due, out));
};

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
    closePending: a.status !== 'OPEN' && awaitsClose(a), // ca tới hết khách: chờ quản lý chốt giờ, chưa tính công
    payUntil: iso(payCapOf(a)), // giờ công tính tới lúc này, null = không giới hạn
    relievedAt: iso(a.relief?.at), // có người vào thay từ lúc này
  };
}

/** Lượt của ca tới hết khách (không có giờ kết thúc). */
const isUntilClose = (a) => !!a.shiftId && !a.plannedEndAt;
/** Quản lý chốt giờ cho lượt này được: trừ lượt bỏ ca và lượt đã sửa công riêng (đã có giờ quyết định). */
const closable = (a) => isUntilClose(a) && !a.walkout && !a.fix && (a.status !== 'CLOSED' || !!a.closeAt || (a.flags ?? []).includes('CLOSE_PENDING'));
/** Chưa chốt giờ: chưa tính công. Lượt cũ trước 01/01/2027 đã tan ca thì giữ nguyên giờ công. */
export const awaitsClose = (a) => closable(a) && !a.closeAt;

/**
 * Giờ kết thúc khung tính công (null = không giới hạn: quản lý, ca tới hết khách, vào ca đột xuất chưa có người thay).
 * - Có người vào thay: lúc người đó vào ca + 15 phút, không sớm hơn giờ hết ca. Giao ca sớm (mình đã xác nhận): lúc xác nhận + 15 phút.
 * - Không có: giờ hết ca + 15 phút. Ở lại hỗ trợ người xin trễ: tới lúc người đó đến + 15 phút.
 */
export function payCapOf(a) {
  if (a.closeAt) return new Date(a.closeAt); // ca tới hết khách: quản lý đã chốt giờ
  const ms = (d) => new Date(d).getTime();
  const grace = PAY_GRACE_MINUTES * MINUTE;
  const caps = [];
  const next = a.continuedAt ? ms(a.continuedAt) : Infinity; // làm nối 2 ca: từ giờ này tính vào ca thứ 2
  if (a.relief?.early) return new Date(Math.min(ms(a.relief.at) + grace, next));
  if (a.relief?.at) caps.push(ms(a.relief.at) + grace, ...(a.plannedEndAt ? [ms(a.plannedEndAt)] : []));
  else if (a.plannedEndAt) caps.push(ms(a.plannedEndAt) + grace);
  if (a.coverUntil) caps.push(ms(a.coverUntil) + grace);
  return caps.length ? new Date(Math.min(Math.max(...caps), next)) : null;
}

/** Ở lại hỗ trợ người ca sau xin trễ: tới lúc người đó vào ca (chưa đến thì tới giờ đã xin). null = không ở lại. */
async function coverUntilOf(a) {
  if (!a.shiftId || !a.plannedEndAt) return null;
  const rows = await LateRequest.find({ 'cover.userId': a.userId, 'cover.shiftId': a.shiftId, status: 'APPROVED' }, { arriveAt: 1, arrivedAt: 1 }).lean();
  const until = Math.max(0, ...rows.map((r) => (r.arrivedAt ?? r.arriveAt).getTime()));
  return until > a.plannedEndAt.getTime() ? new Date(until) : null;
}

/** Người xin trễ đã vào ca → đóng đơn, báo người đang ở lại hỗ trợ dọn dẹp rồi tan ca. */
async function closeLateRequest(userId, shiftId, now, relievedId = null) {
  await LateRequest.updateOne({ userId, shiftId, open: true, status: 'PENDING' }, { $set: { status: 'EXPIRED', open: false } });
  const r = await LateRequest.findOneAndUpdate({ userId, shiftId, open: true, status: 'APPROVED' }, { $set: { arrivedAt: now, open: false } }).lean();
  if (!r) return;
  // Người ở lại cũng là người được thay: đã báo ở phần giao ca
  if (r.cover && String(r.cover.userId) !== String(relievedId)) {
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

/** Giờ công trong khung ca + phần ở lại thêm sau khung ca. Đến sớm chỉ tính khi đơn vào ca sớm được đồng ý. */
export function payOf(a, end) {
  const cap = payCapOf(a);
  if (!cap) return { worked: diffMinutes(end, a.checkInAt), extra: 0 }; // không có giờ kết thúc: tính hết
  const start = payStartOf(a);
  const stop = end < cap ? end : cap;
  const worked = stop > start ? diffMinutes(stop, start) : 0;
  return { worked, extra: diffMinutes(end, cap > start ? cap : start) };
}

/** Ca chưa kết thúc: còn trước giờ kết thúc, hoặc ca tới hết khách (untilClose) chưa chốt giờ, bắt đầu chưa quá MAX_OPEN_HOURS giờ. */
const notEnded = (now) => ({ $or: [{ plannedEndAt: { $gt: now } }, { untilClose: true, closing: null, plannedStartAt: { $gt: new Date(now - MAX_OPEN_HOURS * HOUR) } }] });

/** Ca Boss đã xếp khớp với giờ vào ca: từ 5 phút trước giờ bắt đầu tới giờ kết thúc; nhiều ca thì lấy ca gần giờ bắt đầu nhất. */
async function findPlannedShift(userId, now) {
  const near = { $gte: new Date(now - 24 * HOUR), $lte: new Date(now.getTime() + EARLY_CHECKIN_MINUTES * MINUTE) };
  const shifts = await Shift.find({
    staffIds: userId,
    scheduledBy: { $ne: null },
    $and: [notEnded(now), { $or: [{ plannedStartAt: near }, { plannedStartAt: null, startAt: near }] }],
  }).lean();
  return shifts.sort((a, b) => Math.abs(plannedStart(a) - now) - Math.abs(plannedStart(b) - now))[0] ?? null;
}

/** Ca sau trong ngày mà còn sớm hơn 5 phút: vào được bằng "Vào ca sớm". */
async function findEarlyShift(userId, now) {
  return Shift.findOne({ staffIds: userId, scheduledBy: { $ne: null }, status: { $ne: 'CLOSED' }, shiftDate: vnDate(now), startAt: { $gt: new Date(now.getTime() + EARLY_CHECKIN_MINUTES * MINUTE) } })
    .sort({ startAt: 1 })
    .lean();
}

const markMissing = (id) => Attendance.updateOne({ _id: id, status: 'OPEN' }, { $set: { status: 'MISSING_OUT' } });

/** Ca thứ 2 trong ngày mà người này làm nối tiếp ca của lượt a (bắt đầu trước khi ca đầu hết giờ, hoặc ngay sau đó). */
async function continuedShift(a) {
  if (!a.shiftId || !a.plannedStartAt || !a.plannedEndAt) return null;
  const until = new Date(new Date(a.plannedEndAt).getTime() + PAY_GRACE_MINUTES * MINUTE);
  const rows = await Shift.find({ _id: { $ne: a.shiftId }, staffIds: a.userId, scheduledBy: { $ne: null }, shiftDate: a.workDate }).lean();
  return rows.filter((s) => plannedStart(s) > new Date(a.plannedStartAt) && plannedStart(s) <= until).sort((x, y) => plannedStart(x) - plannedStart(y))[0] ?? null;
}

/**
 * Làm 2 ca trong ngày (02/01/2027): vào ca 1 lần, tan ca 1 lần. Tới giờ bắt đầu ca thứ 2 mà còn đang làm ca đầu thì tự tách:
 * đóng lượt ca đầu, mở lượt ca thứ 2 cùng lúc đó. Bảng lương tính ca thứ 2 theo mức tăng ca. Chạy mỗi 5 phút + trước khi chấm công / mở màn hình.
 */
async function splitDoubles(now, userId = null) {
  const rows = await Attendance.find({ status: 'OPEN', shiftId: { $ne: null }, plannedEndAt: { $ne: null }, ...(userId && { userId }) }).lean();
  for (let a of rows) {
    for (let s = await continuedShift(a); s && plannedStart(s) <= now && plannedStart(s) > a.checkInAt; s = a.plannedEndAt ? await continuedShift(a) : null) {
      if (await Attendance.exists({ userId: a.userId, shiftId: s._id })) break;
      const at = plannedStart(s);
      const first = { ...a, continuedAt: at, coverUntil: null };
      let next = null;
      try {
        await mongoose.connection.transaction(async (session) => {
          next = null;
          const res = await Attendance.updateOne(
            { _id: a._id, status: 'OPEN', flags: hasFlag(a, 'EARLY_APPROVED') ? 'EARLY_APPROVED' : { $ne: 'EARLY_APPROVED' } },
            { $set: { status: 'CLOSED', checkOutAt: at, continuedAt: at, coverUntil: null, workedMinutes: payOf(first, at).worked, earlyMinutes: 0, overtimeMinutes: 0 } },
            { session },
          );
          if (!res.modifiedCount) return;
          [next] = await Attendance.create([{
            userId: a.userId, workDate: s.shiftDate, shiftId: s._id, shiftName: s.name, plannedStartAt: at, plannedEndAt: s.plannedEndAt ?? null, checkInAt: at,
          }], { session });
        });
      } catch (err) {
        if (err?.code !== 11000) throw err;
        break; // vừa có lượt khác được mở cùng lúc
      }
      if (!next) break;
      await closeLateRequest(a.userId, s._id, at);
      await notifySafe(a.userId, {
        type: 'SYSTEM', title: `Bạn đã chuyển sang ${s.name}`, referenceType: 'ATTENDANCE_REQUEST', referenceId: next._id,
        message: `Hôm nay bạn làm 2 ca. ${a.shiftName ?? 'Ca đầu'} tính tới ${fmtVnTime(at)}, từ giờ đó là ${s.name}, tính mức tăng ca. Khi về bấm "Tan ca" một lần.`,
      });
      emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
      a = next.toObject();
    }
  }
}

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

/** Những người mình có thể vào thay: đang làm, khác ca của mình, chưa có ai thay. Quản lý không có ca nên không tính; ca tới hết khách không giao cho ai. */
const relievable = (userId, shiftId, now) => ({
  status: 'OPEN', relief: null, userId: { $ne: userId }, checkInAt: { $gt: new Date(now - MAX_OPEN_HOURS * HOUR) },
  $or: [{ shiftId: { $nin: [null, shiftId] }, plannedEndAt: { $ne: null } }, { shiftId: null, flags: 'UNSCHEDULED' }],
});

/** Danh sách để chọn khi vào ca: cùng khu vực lên trước, rồi tới người hết ca sớm nhất. Đã thay 1 người trong ca này thì không hỏi nữa. */
async function reliefOptions(userId, shift, now) {
  if (shift.untilClose) return []; // ca khuya không cần chọn người thay
  const mine = await Attendance.distinct('_id', { userId, shiftId: shift._id });
  if (mine.length && (await Attendance.exists({ 'relief.attendanceId': { $in: mine } }))) return [];
  const asked = await AttendanceRequest.distinct('relievesId', { type: 'EARLY', status: 'PENDING', waiting: 'STAFF' }); // đã có người khác hỏi thay
  const rows = await Attendance.find({ ...relievable(userId, shift._id, now), _id: { $nin: asked } }).sort({ plannedEndAt: 1, checkInAt: 1 }).lean();
  if (!rows.length) return [];
  const [areaOf, users] = await Promise.all([areasOf(rows, [shift]), User.find({ _id: { $in: rows.map((r) => r.userId) }, ...storeFilter() }, { fullName: 1 }).lean()]);
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const myArea = areaOf(shift._id, userId);
  return rows
    .map((r) => ({ attendanceId: String(r._id), userId: String(r.userId), fullName: nameOf.get(String(r.userId)) ?? null, shiftName: r.shiftName ?? null, area: areaOf(r.shiftId, r.userId), plannedEndAt: iso(r.plannedEndAt) }))
    .sort((x, y) => Number(!!myArea && y.area === myArea) - Number(!!myArea && x.area === myArea));
}

async function checkIn(userId, now, free, relieves = null, early = false, reason = null) {
  await closeHandedOver(now, userId);
  await splitDoubles(now, userId);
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
  let shift = await findPlannedShift(userId, now);
  const ahead = shift ? null : await findEarlyShift(userId, now); // còn sớm hơn 5 phút
  if (ahead && !early) {
    throw new AppError('INVALID_STATE', `Chưa tới giờ vào ca: ${ahead.name} bắt đầu ${fmtVnTime(plannedStart(ahead))}. Muốn vào làm từ bây giờ, hãy chọn "Vào ca sớm".`, [{ reason: 'EARLY_CHECKIN' }]);
  }
  shift ??= ahead;
  if (!shift) await rejectNoShift(userId, now);
  const goneError = () => new AppError('INVALID_STATE', 'Người này vừa tan ca hoặc đã có người khác vào thay, hãy chọn lại', [{ reason: 'RELIEF_GONE' }]);
  // Ca tới hết khách (02/01/2027): không thay ai, chỉ vào ca và xét đúng giờ / trễ
  const leaving = relieves && !shift.untilClose ? await Attendance.findOne({ _id: relieves, ...relievable(userId, shift._id, now) }).lean() : null;
  if (relieves && !shift.untilClose && !leaving) throw goneError();
  let request = null;
  // Vào lại cùng một ca (ra ngoài giữa ca): không tính trễ lần nữa, bỏ "về sớm" của lượt trước
  const again = await Attendance.exists({ userId, shiftId: shift._id });
  // Có đơn xin trễ được chấp nhận: tới giờ đã xin là có phép, sau đó mới tính trễ
  const allowed = again ? null : await LateRequest.findOne({ userId, shiftId: shift._id, status: 'APPROVED' }, { arriveAt: 1 }).lean();
  const total = again ? 0 : overGrace(diffMinutes(now, plannedStart(shift)));
  const late = total && allowed ? overGrace(diffMinutes(now, allowed.arriveAt)) : total;
  let created;
  try {
    const doc = {
      userId,
      workDate: shift.shiftDate,
      shiftId: shift._id,
      shiftName: shift.name,
      plannedStartAt: plannedStart(shift),
      plannedEndAt: shift.plannedEndAt ?? null,
      checkInAt: now,
      lateMinutes: late,
      excusedLateMinutes: total - late,
      flags: ahead ? ['EARLY_PENDING'] : [],
    };
    // Vào ca + ghi thay ai cùng lúc: 2 người cùng chọn 1 người thì chỉ 1 người được, người kia chưa vào ca và chọn lại
    await mongoose.connection.transaction(async (session) => {
      [created] = await Attendance.create([doc], { session });
      if (ahead) {
        // Vào ca sớm: chưa ghi giao ca, chờ người được thay xác nhận hoặc quản lý duyệt
        [request] = await AttendanceRequest.create([{
          userId, attendanceId: created._id, type: 'EARLY', requestedCheckInAt: now, workDate: shift.shiftDate, minutes: diffMinutes(plannedStart(shift), now), reason,
          waiting: leaving ? 'STAFF' : 'MANAGER', relievesUserId: leaving?.userId ?? null, relievesId: leaving?._id ?? null,
        }], { session });
        return;
      }
      if (!leaving) return;
      const res = await Attendance.updateOne({ _id: leaving._id, status: 'OPEN', relief: null }, { $set: { relief: { userId, attendanceId: created._id, at: now } } }, { session });
      if (!res.modifiedCount) throw goneError();
    });
  } catch (err) {
    if (err?.code === 11000) throw err.keyPattern?.relievesId ? goneError() : new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
    throw err;
  }
  if (again) await Attendance.updateMany({ userId, shiftId: shift._id, _id: { $ne: created._id } }, { $set: { earlyMinutes: 0 } });
  await closeLateRequest(userId, shift._id, now, leaving?.userId);
  if (ahead) {
    await tellEarly(request, shift, leaving);
    return created;
  }
  if (leaving) {
    const me = await User.findById(userId, { fullName: 1 }).lean();
    leaving.coverUntil = await coverUntilOf(leaving);
    const until = payCapOf({ ...leaving, relief: { at: now } });
    await notifySafe(leaving.userId, {
      type: 'SYSTEM', title: `${me?.fullName ?? 'Người ca sau'} đã vào thay bạn`, referenceType: 'ATTENDANCE_RELIEF', referenceId: leaving._id,
      message: `${me?.fullName ?? 'Người ca sau'} vào ca lúc ${fmtVnTime(now)}. Bạn bàn giao rồi bấm "Tan ca", giờ công tính tới ${fmtVnTime(until)}. Nếu phải ở lại lâu hơn, ghi lý do khi tan ca để quản lý duyệt.`,
    });
  }
  return created;
}

async function checkOut(userId, now, reason) {
  await closeHandedOver(now, userId, true);
  await splitDoubles(now, userId); // làm nối 2 ca: bấm tan ca là tan ca thứ 2
  const open = await Attendance.findOne({ userId, status: 'OPEN' });
  if (!open) throw new AppError('INVALID_STATE', 'Bạn chưa vào ca', [{ reason: 'NOT_CHECKED_IN' }]);
  if (isStale(open, now)) {
    await markMissing(open._id);
    throw new AppError('INVALID_STATE', `Lượt vào ca trước đã quá ${MAX_OPEN_HOURS} giờ, được ghi là quên chấm tan ca. Hãy báo chủ quán.`, [{ reason: 'MISSING_OUT' }]);
  }
  open.coverUntil = await coverUntilOf(open);
  open.continuedAt = plannedStart((await continuedShift(open)) ?? {}) ?? null; // còn ca thứ 2: về trước ca đó không tính về sớm tới hết ca đầu
  const untilClose = isUntilClose(open); // giờ công chờ quản lý chốt
  const { worked, extra } = untilClose ? { worked: 0, extra: 0 } : payOf(open, now);
  const flags = open.coverUntil && now > open.plannedEndAt ? ['COVER'] : [];
  const overtime = reason ? extra : 0; // không có ý kiến gì: tính tới hết khung ca, không gửi quản lý
  if (overtime) flags.push('OVERTIME_PENDING');
  if (untilClose) flags.push('CLOSE_PENDING');
  const closed = await Attendance.findOneAndUpdate(
    { _id: open._id, status: 'OPEN', relief: open.relief ? { $ne: null } : null, flags: hasFlag(open, 'EARLY_APPROVED') ? 'EARLY_APPROVED' : { $ne: 'EARLY_APPROVED' } }, // vừa có người vào thay / vừa được duyệt vào sớm → tính lại
    {
      $set: {
        status: 'CLOSED',
        checkOutAt: now,
        coverUntil: open.coverUntil,
        continuedAt: open.continuedAt,
        workedMinutes: worked,
        overtimeMinutes: overtime,
        earlyMinutes: leftEarly(open, now),
      },
      ...(flags.length ? { $addToSet: { flags: { $each: flags } } } : {}),
    },
    { returnDocument: 'after' },
  );
  if (!closed) {
    if ((await Attendance.exists({ _id: open._id, status: 'OPEN' }))) return checkOut(userId, now, reason);
    throw new AppError('INVALID_STATE', 'Bạn chưa vào ca', [{ reason: 'NOT_CHECKED_IN' }]);
  }
  // Ở lại thêm có lý do → chờ quản lý / chủ quán duyệt (chưa cộng vào giờ công)
  if (overtime) {
    const req = await AttendanceRequest.create({ userId, attendanceId: closed._id, type: 'OVERTIME', minutes: overtime, reason });
    await notifyReviewers(req, userId, `xin tính ${overtime} phút tăng ca (${closed.shiftName ?? 'ca'} ngày ${closed.workDate}): "${reason}"`);
  }
  return closed;
}

/** POST /attendance/clock (quản lý không cần có ca): vào ca (IN) / tan ca (OUT) trên Wi-Fi quán, bằng điện thoại đã gắn. */
export async function clock(actor, { action, relieves, reason, early }, now = new Date(), ctx = {}) {
  assertClocker(actor);
  // Thứ tự: mạng trước rồi mới tới máy (máy ở ngoài quán không bao giờ được gắn)
  await assertStoreNetwork(ctx.ip);
  const userId = new mongoose.Types.ObjectId(actor.id);
  await assertDevice(userId, action, ctx, now);
  const a = action === 'IN' ? await checkIn(userId, now, isShiftManager(actor), relieves, early, reason) : await checkOut(userId, now, reason);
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
  if ((await findPlannedShift(userId, now)) || (await findEarlyShift(userId, now))) throw new AppError('INVALID_STATE', 'Hôm nay bạn có ca, hãy bấm "Vào ca" (chưa tới giờ thì chọn "Vào ca sớm")', [{ reason: 'HAS_SHIFT' }]);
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
  await refreshEarly(now);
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
  if (current) current.coverUntil = await coverUntilOf(current);
  // Ca kế tiếp: bỏ ca đang làm / đã chấm xong
  const done = new Set([...records, ...(current ? [current] : [])].map((r) => String(r.shiftId)));
  const next = free ? null : (upcoming.find((s) => !done.has(String(s._id))) ?? null);
  const ahead = free || current || planned ? null : await findEarlyShift(userId, now);
  const { handovers, early } = await myEarly(userId, current);
  const second = current ? await continuedShift(current) : null;
  return {
    serverTime: iso(now),
    current: current ? { ...toAttendanceDTO(current), workedMinutes: diffMinutes(now, current.checkInAt) } : null,
    records: records.map(toAttendanceDTO),
    freeClock: free, // quản lý: không cần có ca
    canCheckIn: free || !!planned, // có ca trong giờ này
    earlyShift: ahead ? { id: ahead._id.toString(), name: ahead.name, startAt: iso(plannedStart(ahead)) } : null, // bấm vào ca lúc này là vào ca sớm
    early, // đơn vào ca sớm của lượt đang làm, chưa có kết quả
    handovers, // người ca sau vào sớm, chờ mình xác nhận giao ca
    reliefOptions: !free && !current && (planned ?? ahead) ? await reliefOptions(userId, planned ?? ahead, now) : [], // chọn mình vào thay ai
    relievedById: current?.relief ? String(current.relief.userId) : null, // để hiện ảnh đại diện
    relievedBy: current?.relief ? ((await User.findById(current.relief.userId, { fullName: 1 }).lean())?.fullName ?? 'Người ca sau') : null,
    // Đơn vào ca đột xuất đang chờ quản lý duyệt
    unscheduled: waiting ? { id: waiting._id.toString(), requestedAt: iso(waiting.requestedCheckInAt) } : null,
    // Làm 2 ca hôm nay, ca thứ 2 chưa bắt đầu: làm tiếp thì không cần bấm tan ca
    secondShift: second ? { name: second.name, startAt: iso(plannedStart(second)) } : null,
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
      workDays: new Set(items.filter((r) => r.status !== 'MISSING_OUT' || r.closePending).map((r) => r.workDate)).size,
      workedMinutes: sum('workedMinutes'),
      lateCount: items.filter((r) => r.lateMinutes > 0).length,
      lateMinutes: sum('lateMinutes'),
      earlyCount: items.filter((r) => r.earlyMinutes > 0).length,
      missingCount: items.filter((r) => r.status === 'MISSING_OUT' && !r.closePending).length,
    },
    items,
  };
}

// ---------------- Vào ca sớm (01/01/2027) ----------------

/** Đơn vào ca sớm được đồng ý: tính công từ lúc vào ca. Đã tan ca thì tính lại giờ công ngay (ca chờ chốt giờ thì tính khi chốt). */
function applyEarly(a) {
  a.flags = [...a.flags.filter((f) => f !== 'EARLY_PENDING'), 'EARLY_APPROVED'];
  if (a.status === 'CLOSED' && !awaitsClose(a)) a.workedMinutes = payOf(a, a.checkOutAt).worked + (hasFlag(a, 'OVERTIME_APPROVED') ? a.overtimeMinutes : 0);
}

const earlyText = (req, shift) => `vào ${shift?.name ?? 'ca'} sớm ${req.minutes} phút, từ ${fmtVnTime(req.requestedCheckInAt)}`;

/** Vừa vào ca sớm: thay ai thì hỏi người đó, không thay ai thì gửi quản lý duyệt. */
async function tellEarly(req, shift, leaving) {
  if (!leaving) {
    await notifyReviewers(req, req.userId, `${earlyText(req, shift)}, không thay ai${req.reason ? `: "${req.reason}"` : ''}`);
    return;
  }
  const me = await User.findById(req.userId, { fullName: 1 }).lean();
  await notifySafe(leaving.userId, {
    type: 'SYSTEM', title: `${me?.fullName ?? 'Người ca sau'} vào sớm để thay bạn`, referenceType: 'ATTENDANCE_RELIEF', referenceId: leaving._id,
    message: `Mở ứng dụng để xác nhận giao ca. Xác nhận thì giờ công của bạn tính tới lúc đó + ${PAY_GRACE_MINUTES} phút dọn dẹp; không đồng ý thì ca của bạn giữ nguyên.`,
  });
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { requestId: String(req._id) });
}

/** Chuyển đơn cho quản lý: người được thay không đồng ý (DECLINED) hoặc chưa trả lời khi tới giờ ca / khi đã tan ca (NO_REPLY). */
async function forwardEarly(req, handover) {
  const moved = await AttendanceRequest.findOneAndUpdate({ _id: req._id, status: 'PENDING', waiting: 'STAFF' }, { $set: { waiting: 'MANAGER', handover } }, { returnDocument: 'after' }).lean();
  if (!moved) return false;
  const [a, asked] = await Promise.all([Attendance.findById(req.attendanceId, { shiftName: 1 }).lean(), User.findById(req.relievesUserId, { fullName: 1 }).lean()]);
  const who = asked?.fullName ?? 'Người ca trước';
  const answer = handover === 'DECLINED' ? 'không đồng ý giao ca' : 'chưa xác nhận giao ca';
  await notifyReviewers(moved, req.userId, `${earlyText(req, { name: a?.shiftName })}. ${who} ${answer}`);
  await notifySafe(req.userId, { type: 'SYSTEM', title: 'Đơn vào ca sớm chuyển cho quản lý', message: `${who} ${answer}. Quản lý duyệt thì giờ công của bạn tính từ lúc vào ca.`, referenceType: 'ATTENDANCE_RELIEF', referenceId: req.attendanceId });
  return true;
}

/** Đã xác nhận giao ca mà quên bấm tan ca: qua giờ hết ca thì tự chốt ở lúc xác nhận + 15 phút, không bị tính quên tan ca. */
async function closeHandedOver(now, userId = null, staleOnly = false) {
  const rows = await Attendance.find({ status: 'OPEN', 'relief.early': true, ...(userId && { userId }) }).lean();
  for (const a of rows) {
    const cap = payCapOf(a);
    const due = new Date(Math.max(cap, a.plannedEndAt ? new Date(a.plannedEndAt).getTime() + PAY_GRACE_MINUTES * MINUTE : 0));
    if (staleOnly ? !isStale(a, now) : now < due) continue;
    const res = await Attendance.updateOne(
      { _id: a._id, status: 'OPEN', flags: hasFlag(a, 'EARLY_APPROVED') ? 'EARLY_APPROVED' : { $ne: 'EARLY_APPROVED' } },
      { $set: { status: 'CLOSED', checkOutAt: cap, workedMinutes: payOf(a, cap).worked, earlyMinutes: 0, overtimeMinutes: 0 } },
    );
    if (!res.modifiedCount) continue;
    await notifySafe(a.userId, { type: 'SYSTEM', title: 'Đã tự chốt giờ tan ca', message: `Bạn đã giao ca nhưng quên bấm "Tan ca". ${dayText(a)}: giờ công tính tới ${fmtVnTime(cap)}.`, referenceType: 'ATTENDANCE_RELIEF', referenceId: a._id });
    emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
  }
}

/** Chạy mỗi 5 phút (job xin trễ) + khi mở màn hình: chuyển đơn quá hạn trả lời cho quản lý, chốt lượt đã giao ca. */
export async function refreshEarly(now = new Date()) {
  const asks = await AttendanceRequest.find({ type: 'EARLY', status: 'PENDING', waiting: 'STAFF' }).lean();
  for (const r of asks) {
    const startAt = r.requestedCheckInAt.getTime() + r.minutes * MINUTE;
    if (now < startAt && (await Attendance.exists({ _id: r.relievesId, status: 'OPEN', relief: null }))) continue;
    if (await forwardEarly(r, 'NO_REPLY')) emitToStoreStaff(currentStoreId(), 'attendance:changed', { requestId: String(r._id) });
  }
  await closeHandedOver(now);
  await splitDoubles(now);
}

/** Phần của tôi: ai vào sớm đang chờ tôi xác nhận; đơn vào ca sớm của lượt đang làm. */
async function myEarly(userId, current) {
  const [asks, mine] = await Promise.all([
    AttendanceRequest.find({ type: 'EARLY', status: 'PENDING', waiting: 'STAFF', relievesUserId: userId }).sort({ createdAt: 1 }).lean(),
    current ? AttendanceRequest.findOne({ type: 'EARLY', status: 'PENDING', attendanceId: current._id }).lean() : null,
  ]);
  const users = asks.length || mine?.relievesUserId ? await User.find({ _id: { $in: [...asks.map((r) => r.userId), mine?.relievesUserId].filter(Boolean) } }, { fullName: 1 }).lean() : [];
  const person = (id) => ({ id: String(id), fullName: users.find((u) => String(u._id) === String(id))?.fullName ?? null });
  return {
    handovers: asks.map((r) => ({ id: String(r._id), staff: person(r.userId), checkInAt: iso(r.requestedCheckInAt) })),
    early: mine ? { waiting: mine.waiting, minutes: mine.minutes, relieves: mine.relievesUserId ? person(mine.relievesUserId) : null } : null,
  };
}

/**
 * POST /attendance/handover/:id { accept } (chính người được thay): đồng ý → giờ công của mình tính tới bây giờ + 15 phút,
 * người vào sớm được tính từ lúc vào ca, quản lý chỉ được báo. Không đồng ý → ca của mình giữ nguyên, đơn chuyển quản lý duyệt.
 */
export async function answerHandover(id, { accept }, { actor, requestId }, now = new Date()) {
  assertEmployee(actor);
  await refreshEarly(now);
  const req = await AttendanceRequest.findOne({ _id: id, type: 'EARLY', relievesUserId: actor.id }).lean();
  if (!req) throw new AppError('NOT_FOUND', 'Không tìm thấy yêu cầu giao ca');
  const gone = () => new AppError('INVALID_STATE', 'Yêu cầu giao ca này không còn chờ bạn trả lời', [{ reason: 'HANDOVER_GONE' }]);
  if (!accept) {
    if (!(await forwardEarly(req, 'DECLINED'))) throw gone();
    emitToStoreStaff(currentStoreId(), 'attendance:changed', { requestId: id });
    return { accepted: false, payUntil: null };
  }
  let workDate;
  await mongoose.connection.transaction(async (session) => {
    const claimed = await AttendanceRequest.updateOne(
      { _id: req._id, status: 'PENDING', waiting: 'STAFF' },
      { $set: { status: 'APPROVED', handover: 'ACCEPTED', reviewedBy: actor.id, reviewedAt: now } },
      { session },
    );
    if (!claimed.modifiedCount) throw gone();
    const mine = await Attendance.updateOne({ _id: req.relievesId, status: 'OPEN', relief: null }, { $set: { relief: { userId: req.userId, attendanceId: req.attendanceId, at: now, early: true } } }, { session });
    if (!mine.modifiedCount) throw gone();
    const a = await Attendance.findById(req.attendanceId).session(session);
    applyEarly(a);
    await a.save({ session });
    workDate = a.workDate;
    await AuditLog.create([{ actorId: actor.id, action: 'ATTENDANCE_EARLY_HANDOVER', entityType: 'AttendanceRequest', entityId: req._id, before: { status: 'PENDING' }, after: { status: 'APPROVED', handoverAt: iso(now) }, requestId: requestId ?? null }], { session });
  });
  const until = new Date(now.getTime() + PAY_GRACE_MINUTES * MINUTE);
  const users = await User.find({ _id: { $in: [req.userId, actor.id] } }, { fullName: 1 }).lean();
  const name = (uid) => users.find((u) => String(u._id) === String(uid))?.fullName ?? 'Nhân viên';
  await notifySafe(req.userId, { type: 'SYSTEM', title: `${name(actor.id)} đã xác nhận giao ca`, message: `Giờ công của bạn tính từ lúc vào ca ${fmtVnTime(req.requestedCheckInAt)}.`, referenceType: 'ATTENDANCE_RELIEF', referenceId: req.attendanceId });
  for (const r of await reviewersOf(actor.id)) {
    await notifySafe(r._id, { type: 'SYSTEM', title: 'Giao ca sớm', message: `${name(req.userId)} vào ca lúc ${fmtVnTime(req.requestedCheckInAt)} thay ${name(actor.id)}. ${name(actor.id)} xác nhận lúc ${fmtVnTime(now)}, giờ công tính tới ${fmtVnTime(until)}.`, referenceType: 'ATTENDANCE_REQUEST', referenceId: req._id });
  }
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate });
  return { accepted: true, payUntil: iso(until) };
}

// ---------------- Chủ quán ----------------

/** Khu vực (vị trí) từng người đứng trong ca: (shiftId, userId) → tên, null = ca xếp tay / không có ca. */
async function areasOf(records, shifts) {
  const known = new Set(shifts.map((s) => String(s._id)));
  const more = records.filter((r) => r.shiftId && !known.has(String(r.shiftId))).map((r) => r.shiftId);
  const all = [...shifts, ...(more.length ? await Shift.find({ _id: { $in: more } }, { slots: 1, assignments: 1 }).lean() : [])];
  const map = new Map();
  for (const s of all) {
    for (const a of s.assignments ?? []) map.set(`${s._id}:${a.userId}`, (s.slots ?? []).find((x) => String(x.positionId) === String(a.positionId))?.positionName ?? null);
  }
  return (shiftId, userId) => map.get(`${shiftId}:${userId}`) ?? null;
}

/**
 * GET /attendance?date=YYYY-MM-DD (shift.manage): bảng công cả quán trong 1 ngày.
 * Gồm các lượt đã chấm + người có ca mà chưa chấm (UPCOMING chưa tới giờ / NOT_IN tới giờ chưa vào / ABSENT hết ca không vào).
 */
export async function getDayBoard({ date }, now = new Date(), actor = null) {
  const day = date ?? vnDate(now);
  await refreshEarly(now);
  const [records, shifts] = await Promise.all([
    // Xem hôm nay: gồm cả ca khuya bắt đầu hôm qua mà còn người đang làm
    Attendance.find(day === vnDate(now) ? { $or: [{ workDate: day }, { status: 'OPEN', checkInAt: { $gt: new Date(now - MAX_OPEN_HOURS * HOUR) } }] } : { workDate: day }).sort({ checkInAt: 1 }).lean(),
    Shift.find({ shiftDate: day, scheduledBy: { $ne: null } }).sort({ startAt: 1 }).lean(),
  ]);
  // Đơn xin trễ đã được chấp nhận: chưa tới giờ xin thì chưa coi là "Chưa vào ca"
  const lates = await LateRequest.find({ shiftId: { $in: shifts.map((s) => s._id) }, status: 'APPROVED' }, { userId: 1, shiftId: 1, arriveAt: 1 }).lean();
  const lateOf = new Map(lates.map((l) => [`${l.shiftId}:${l.userId}`, l.arriveAt]));
  const ids = [...new Set([...records.flatMap((r) => [String(r.userId), ...(r.relief ? [String(r.relief.userId)] : [])]), ...shifts.flatMap((s) => s.staffIds.map(String))])];
  const [users, profiles] = await Promise.all([
    User.find({ _id: { $in: ids }, ...storeFilter() }, { fullName: 1, role: 1, permissions: 1, revokedPermissions: 1, staffType: 1 }).lean(),
    StaffProfile.find({ userId: { $in: ids } }, { userId: 1, employeeCode: 1, position: 1 }).lean(),
  ]);
  const userOf = new Map(users.map((u) => [String(u._id), u]));
  const areaOf = await areasOf(records, shifts);
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  const profileOf = new Map(profiles.map((p) => [String(p.userId), p]));
  const staffOf = (id) => ({ id: String(id), fullName: nameOf.get(String(id)) ?? null, employeeCode: profileOf.get(String(id))?.employeeCode ?? null, position: profileOf.get(String(id))?.position ?? null });

  const leavingOf = new Map(records.filter((r) => r.relief).map((r) => [String(r.relief.attendanceId), r.userId])); // lượt vào ca → thay ai
  const rows = records.map((r) => {
    const status = r.status === 'OPEN' ? (isStale(r, now) ? 'MISSING_OUT' : 'WORKING') : r.status;
    return {
      attendanceId: String(r._id),
      staff: staffOf(r.userId),
      area: areaOf(r.shiftId, r.userId),
      canEnd: ['OPEN', 'MISSING_OUT'].includes(r.status) && !!userOf.get(String(r.userId)) && mayEnd(actor, userOf.get(String(r.userId))),
      walkout: r.walkout ? { reason: r.walkout.reason, penalty: r.walkout.penalty ?? null } : null,
      relievedBy: r.relief ? { id: String(r.relief.userId), fullName: nameOf.get(String(r.relief.userId)) ?? null, at: iso(r.relief.at) } : null,
      relievesId: leavingOf.has(String(r._id)) ? String(leavingOf.get(String(r._id))) : null,
      relieves: leavingOf.has(String(r._id)) ? (nameOf.get(String(leavingOf.get(String(r._id)))) ?? null) : null,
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
        attendanceId: null,
        staff: staffOf(id),
        area: areaOf(s._id, id),
        canEnd: false,
        walkout: null,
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

// ---------------- Bỏ ca (31/12/2026) ----------------

/** Dùng chung với phạt nhân viên (penalty.service.js). Không tự cho mình ra ca; quản lý chỉ làm với nhân viên thường, quản lý khác do chủ quán. */
export function mayEnd(actor, user) {
  if (!actor) return false;
  if (String(user._id) === String(actor.id)) return false;
  return actor.role !== 'STAFF' || !resolvePermissions(user.role, user.permissions, user.revokedPermissions, staffTypeOf(user)).has('shift.manage');
}
function assertMayFix(actor, user, selfText) {
  if (mayEnd(actor, user)) return;
  const self = String(user._id) === String(actor.id);
  throw new AppError('FORBIDDEN', self ? selfText : 'Lượt của quản lý do chủ quán xử lý', [{ reason: self ? 'OWN_ATTENDANCE' : 'MANAGER_ATTENDANCE' }]);
}
async function loadForWalkout(id, actor, selfText = 'Không tự làm với lượt của mình, hãy bấm "Tan ca"') {
  const a = await Attendance.findById(id).lean();
  if (!a) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt chấm công');
  const user = await User.findOne({ _id: a.userId, ...storeFilter() }, { fullName: 1, role: 1, permissions: 1, revokedPermissions: 1, staffType: 1 }).lean();
  if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  assertMayFix(actor, user, selfText);
  return { a, user };
}
const vnd = (n) => `${n.toLocaleString('vi-VN')}đ`;
const penaltyText = (p) => (p == null ? 'Mức phạt sẽ được xem xét cuối tháng.' : p ? `Phạt ${vnd(p)}, trừ vào lương tháng.` : 'Không phạt tiền.');
const walkoutMissing = () => new AppError('NOT_FOUND', 'Không tìm thấy lần bỏ ca này');

/**
 * POST /attendance/:id/end (shift.manage): nhân viên bỏ ca → cho ra ca. Giờ công chỉ tính tới lúc rời đi (leftAt, mặc định bây giờ).
 * penalty: số tiền phạt ngay; null = đánh dấu để cuối tháng đánh giá. Làm được cả với lượt "Quên tan ca" (bỏ về không bấm).
 */
export async function endForWalkout(id, { leftAt, reason, penalty = null }, ctx, now = new Date()) {
  const { a, user } = await loadForWalkout(id, ctx.actor);
  const gone = new AppError('INVALID_STATE', 'Người này đã tan ca, hãy tải lại', [{ reason: 'ALREADY_CLOSED' }]);
  if (!['OPEN', 'MISSING_OUT'].includes(a.status)) throw gone;
  if (await AttendanceRequest.exists({ attendanceId: a._id, type: 'CORRECTION', status: 'PENDING' })) {
    throw new AppError('INVALID_STATE', 'Lượt này đang có đơn sửa công, hãy từ chối đơn đó trước', [{ reason: 'REQUEST_PENDING' }]);
  }
  const from = a.status === 'OPEN' && !isStale(a, now) ? 'OPEN' : 'MISSING_OUT';
  if (!leftAt && from === 'MISSING_OUT') throw new AppError('VALIDATION_ERROR', 'Chọn giờ nhân viên rời đi', [{ field: 'body.leftAt', reason: 'LEFT_AT_REQUIRED' }]);
  let end = leftAt ? new Date(leftAt) : now;
  // Giờ chọn trên màn hình chỉ tới phút: cùng phút với lúc vào ca thì coi như rời ngay
  if (end < a.checkInAt && a.checkInAt - end < MINUTE) end = a.checkInAt;
  if (end < a.checkInAt || end > now || end - a.checkInAt > MAX_OPEN_HOURS * HOUR) {
    throw new AppError('VALIDATION_ERROR', `Giờ rời đi phải sau giờ vào ca (${fmtVnTime(a.checkInAt)}), không ở tương lai và không quá ${MAX_OPEN_HOURS} giờ sau giờ vào`, [{ field: 'body.leftAt', reason: 'LEFT_AT_INVALID' }]);
  }
  a.coverUntil = await coverUntilOf(a);
  const flags = ['WALKOUT', ...(a.coverUntil && end > a.plannedEndAt ? ['COVER'] : [])];
  const set = {
    status: 'CLOSED', checkOutAt: end, coverUntil: a.coverUntil, workedMinutes: payOf(a, end).worked, overtimeMinutes: 0, // bỏ ca thì không xét tăng ca
    earlyMinutes: leftEarly(a, end),
    walkout: { reason, penalty, from, markedBy: ctx.actor.id, markedAt: now, ...(penalty == null ? {} : { reviewedBy: ctx.actor.id, reviewedAt: now }) },
  };
  await withOpenPayroll(a.workDate.slice(0, 7), ctx.actor, now, async (session) => {
    const res = await Attendance.updateOne({ _id: a._id, status: a.status }, { $set: set, $addToSet: { flags: { $each: flags } } }, { session });
    if (!res.modifiedCount) throw gone;
    await AuditLog.create([{ actorId: ctx.actor.id, action: 'ATTENDANCE_WALKOUT', entityType: 'Attendance', entityId: a._id, before: { status: a.status }, after: { status: 'CLOSED', checkOutAt: iso(end), workedMinutes: set.workedMinutes, penalty }, requestId: ctx.requestId ?? null }], { session });
  });
  const shift = `${a.shiftName ?? 'ca'} ngày ${a.workDate.slice(8)}/${a.workDate.slice(5, 7)}`;
  await notifySafe(a.userId, { type: 'SYSTEM', title: 'Bạn bị ghi nhận bỏ ca', message: `Quản lý đã cho bạn ra ca từ ${fmtVnTime(end)} (${shift}). Lý do: ${reason}. ${penaltyText(penalty)}`, referenceType: 'ATTENDANCE_REQUEST', referenceId: a._id });
  for (const r of await reviewersOf(ctx.actor.id)) {
    if (String(r._id) === String(a.userId)) continue;
    await notifySafe(r._id, { type: 'APPROVAL', title: 'Nhân viên bỏ ca', message: `${user.fullName ?? 'Nhân viên'} bỏ ${shift} từ ${fmtVnTime(end)}. Lý do: ${reason}. ${penalty == null ? 'Chưa định mức phạt, cuối tháng đánh giá.' : penaltyText(penalty)}`, referenceType: 'ATTENDANCE_REQUEST', referenceId: a._id });
  }
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
  return toAttendanceDTO(await Attendance.findById(a._id).lean());
}

// ---------------- Sửa công trực tiếp từ bảng lương (01/01/2027) ----------------

/** Giờ vào / ra quản lý nhập: giờ chọn trên màn hình chỉ tới phút nên cùng phút thì coi như ra ngay. */
function fixTimes({ checkInAt, checkOutAt }, now) {
  const start = new Date(checkInAt);
  let end = new Date(checkOutAt);
  if (end < start && start - end < MINUTE) end = start;
  if (end < start || end > now || end - start > MAX_OPEN_HOURS * HOUR) {
    throw new AppError('VALIDATION_ERROR', `Giờ ra phải sau giờ vào, không ở tương lai và không quá ${MAX_OPEN_HOURS} giờ sau giờ vào`, [{ field: 'body.checkOutAt', reason: 'TIME_INVALID' }]);
  }
  return { start, end };
}

/** Tính lại 1 lượt theo giờ mới, đúng quy tắc của lượt tự chấm. overtime: phần ở lại sau khung ca tính luôn là tăng ca đã duyệt. */
async function recount(a, start, end, overtime, session) {
  const next = { ...a, checkInAt: start, checkOutAt: end, closeAt: isUntilClose(a) ? end : null }; // ca tới hết khách: giờ sửa là giờ chốt của người này
  next.coverUntil = await coverUntilOf(next);
  const second = await continuedShift(next); // giờ ra không quá giờ bắt đầu ca thứ 2: phần sau thuộc lượt của ca đó
  next.continuedAt = second && end <= plannedStart(second) ? plannedStart(second) : null;
  const { worked, extra } = payOf(next, end);
  const ot = overtime ? extra : 0;
  // Nhiều lượt trong cùng 1 ca: chỉ lượt đầu tính trễ, chỉ lượt cuối tính về sớm
  const same = a.shiftId ? await Attendance.find({ userId: a.userId, shiftId: a.shiftId, _id: { $ne: a._id } }, { checkInAt: 1 }).session(session).lean() : [];
  const late = !a.plannedStartAt || same.some((r) => r.checkInAt < start) ? 0 : overGrace(diffMinutes(start, a.plannedStartAt));
  const allowed = late ? await LateRequest.findOne({ userId: a.userId, shiftId: a.shiftId, status: 'APPROVED' }, { arriveAt: 1 }).lean() : null;
  const unexcused = allowed ? overGrace(diffMinutes(start, allowed.arriveAt)) : late;
  const flags = (a.flags ?? []).filter((f) => !f.startsWith('OVERTIME_') && !['COVER', 'CORRECTED', 'CLOSE_PENDING'].includes(f));
  if (next.coverUntil && end > a.plannedEndAt) flags.push('COVER');
  if (ot) flags.push('OVERTIME_APPROVED');
  return {
    status: 'CLOSED', checkInAt: start, checkOutAt: end, closeAt: next.closeAt, coverUntil: next.coverUntil, continuedAt: next.continuedAt,
    workedMinutes: worked + ot, overtimeMinutes: ot,
    lateMinutes: unexcused, excusedLateMinutes: late - unexcused,
    earlyMinutes: same.some((r) => r.checkInAt > start) ? 0 : leftEarly(next, end),
    flags: [...flags, 'CORRECTED'],
  };
}

/** Không để 2 lượt của 1 người đè giờ lên nhau (tính tiền 2 lần). */
async function assertNoOverlap(userId, start, end, exceptId, session) {
  const near = await Attendance.find({ userId, _id: { $ne: exceptId }, checkInAt: { $lt: end, $gt: new Date(start - 2 * MAX_OPEN_HOURS * HOUR) } }).session(session).lean();
  const hit = near.find((r) => (r.status === 'CLOSED' ? r.checkOutAt > start : r.status === 'OPEN' || r.checkInAt >= start));
  if (hit) {
    const to = hit.checkOutAt ? fmtVnTime(hit.checkOutAt) : 'chưa có giờ ra';
    throw new AppError('INVALID_STATE', `Giờ này trùng với lượt khác của nhân viên (${fmtVnTime(hit.checkInAt)} – ${to})`, [{ reason: 'OVERLAP' }]);
  }
}

const dayText = (a) => `${a.shiftName ?? 'công'} ngày ${a.workDate.slice(8)}/${a.workDate.slice(5, 7)}`;
async function tellFix(a, user, change, reason, actor) {
  await notifySafe(a.userId, { type: 'SYSTEM', title: 'Công của bạn đã được sửa', message: `${dayText(a)}: ${change}. Lý do: ${reason}. Thấy chưa đúng thì báo quản lý.`, referenceType: 'ATTENDANCE_REQUEST', referenceId: a._id });
  if (actor.role === 'STAFF') {
    for (const r of (await reviewersOf(actor.id)).filter((u) => u.role === 'BOSS')) {
      await notifySafe(r._id, { type: 'SYSTEM', title: 'Quản lý sửa công nhân viên', message: `${user.fullName ?? 'Nhân viên'}, ${dayText(a)}: ${change}. Lý do: ${reason}`, referenceType: 'ATTENDANCE_REQUEST', referenceId: a._id });
    }
  }
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
}

/**
 * PUT /attendance/:id/times (shift.manage): sửa giờ vào – giờ ra của 1 lượt đã tan ca hoặc quên tan ca, kèm lý do. Tính lại giờ công, trễ, về sớm.
 * Không sửa của mình; lượt của quản lý do chủ quán sửa; khoá khi tháng đã chốt hoặc quá hạn quản lý nhập lương.
 */
export async function fixAttendance(id, { reason, overtime = false, ...input }, ctx, now = new Date()) {
  const { a, user } = await loadForWalkout(id, ctx.actor, 'Không tự sửa công của mình, cần chủ quán hoặc quản lý khác sửa');
  if (a.status === 'OPEN' && !isStale(a, now)) throw new AppError('INVALID_STATE', 'Người này đang trong ca, tan ca rồi mới sửa được', [{ reason: 'STILL_WORKING' }]);
  const { start, end } = fixTimes(input, now);
  const day = vnDate(start);
  if (day !== a.workDate && day !== vnDate(new Date(`${a.workDate}T24:00:00+07:00`))) {
    throw new AppError('VALIDATION_ERROR', `Giờ vào phải thuộc ngày công ${a.workDate.slice(8)}/${a.workDate.slice(5, 7)}`, [{ field: 'body.checkInAt', reason: 'WRONG_DAY' }]);
  }
  if (await AttendanceRequest.exists({ attendanceId: a._id, status: 'PENDING' })) {
    throw new AppError('INVALID_STATE', 'Lượt này đang có đơn chờ duyệt, hãy duyệt hoặc từ chối đơn đó trước', [{ reason: 'REQUEST_PENDING' }]);
  }
  const view = (x) => ({ checkInAt: iso(x.checkInAt), checkOutAt: iso(x.checkOutAt), status: x.status, workedMinutes: x.workedMinutes, overtimeMinutes: x.overtimeMinutes ?? 0 });
  await withOpenPayroll(a.workDate.slice(0, 7), ctx.actor, now, async (session) => {
    await assertNoOverlap(a.userId, start, end, a._id, session);
    const set = { ...(await recount(a, start, end, overtime, session)), fix: { reason, by: ctx.actor.id, at: now, added: !!a.fix?.added } };
    // Lượt vừa bị người khác sửa / duyệt → không ghi đè
    const res = await Attendance.updateOne({ _id: a._id, status: a.status, checkInAt: a.checkInAt, checkOutAt: a.checkOutAt ?? null, workedMinutes: a.workedMinutes }, { $set: set }, { session });
    if (!res.matchedCount) throw new AppError('INVALID_STATE', 'Lượt này vừa có thay đổi, hãy tải lại', [{ reason: 'ATTENDANCE_CHANGED' }]);
    await AuditLog.create([{ actorId: ctx.actor.id, action: 'ATTENDANCE_FIX', entityType: 'Attendance', entityId: a._id, before: view(a), after: { ...view(set), reason }, requestId: ctx.requestId ?? null }], { session });
  });
  const old = `${fmtVnTime(a.checkInAt)} – ${a.checkOutAt ? fmtVnTime(a.checkOutAt) : 'quên tan ca'}`;
  await tellFix(a, user, `từ ${old} thành ${fmtVnTime(start)} – ${fmtVnTime(end)}`, reason, ctx.actor);
  return toAttendanceDTO(await Attendance.findById(a._id).lean());
}

/**
 * POST /attendance/manual (shift.manage): thêm lượt chấm công bị thiếu (có đi làm mà không chấm được), kèm lý do.
 * Có ca trong lịch trùng giờ thì gắn vào ca đó, tính theo khung ca; không có thì tính đủ giờ vào – giờ ra.
 */
export async function addAttendance({ userId, reason, overtime = false, ...input }, ctx, now = new Date()) {
  const user = await User.findOne({ _id: userId, ...storeFilter(), role: 'STAFF' }, { fullName: 1, role: 1, permissions: 1, revokedPermissions: 1, staffType: 1 }).lean();
  if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  assertMayFix(ctx.actor, user, 'Không tự thêm công cho mình, cần chủ quán hoặc quản lý khác thêm');
  if (staffTypeOf(user) === 'COUNTER') throw new AppError('INVALID_STATE', 'Tài khoản quầy không chấm công', [{ reason: 'COUNTER_ACCOUNT' }]);
  const { start, end } = fixTimes(input, now);
  const manager = isShiftManager(user);
  const shifts = manager ? [] : await Shift.find({ staffIds: user._id, scheduledBy: { $ne: null }, startAt: { $gt: new Date(start - 24 * HOUR), $lt: end } }).lean();
  const shift = shifts
    .filter((s) => plannedStart(s) < end && (s.plannedEndAt ?? new Date(plannedStart(s).getTime() + MAX_OPEN_HOURS * HOUR)) > start)
    .sort((x, y) => Math.abs(plannedStart(x) - start) - Math.abs(plannedStart(y) - start))[0];
  const baseOf = (s, from) => ({
    _id: new mongoose.Types.ObjectId(), userId: user._id, workDate: s?.shiftDate ?? vnDate(from), shiftId: s?._id ?? null,
    shiftName: s?.name ?? (manager ? MANAGER_SHIFT : null), plannedStartAt: s ? plannedStart(s) : null, plannedEndAt: s?.plannedEndAt ?? null,
  });
  const base = baseOf(shift, start);
  // Làm 2 ca trong ngày: tách ở giờ bắt đầu ca thứ 2
  const second = shift ? await continuedShift(base) : null;
  const cut = second && plannedStart(second) > start && plannedStart(second) < end ? plannedStart(second) : null;
  const pieces = cut ? [[base, start, cut], [baseOf(second, cut), cut, end]] : [[base, start, end]];
  await withOpenPayroll(base.workDate.slice(0, 7), ctx.actor, now, async (session) => {
    await assertNoOverlap(user._id, start, end, base._id, session);
    for (const [b, from, to] of pieces) {
      const doc = { ...b, ...(await recount(b, from, to, overtime, session)), fix: { reason, by: ctx.actor.id, at: now, added: true } };
      await Attendance.create([doc], { session });
      await AuditLog.create([{ actorId: ctx.actor.id, action: 'ATTENDANCE_ADD', entityType: 'Attendance', entityId: b._id, before: null, after: { workDate: doc.workDate, checkInAt: iso(from), checkOutAt: iso(to), workedMinutes: doc.workedMinutes, reason }, requestId: ctx.requestId ?? null }], { session });
    }
  });
  await tellFix(base, user, `thêm công ${fmtVnTime(start)} – ${fmtVnTime(end)}`, reason, ctx.actor);
  return toAttendanceDTO(await Attendance.findById(base._id).lean());
}

/** GET /attendance/walkouts?month= (shift.manage): các lần bỏ ca trong tháng, lần chưa đánh giá lên trước. */
export async function listWalkouts({ month } = {}, actor, now = new Date()) {
  const m = month ?? vnDate(now).slice(0, 7);
  const rows = await Attendance.find({ workDate: { $gte: `${m}-01`, $lte: `${m}-31` }, walkout: { $exists: true } }).sort({ checkInAt: -1 }).lean();
  const users = await User.find(
    { _id: { $in: rows.flatMap((r) => [r.userId, r.walkout.markedBy, r.walkout.reviewedBy]).filter(Boolean) } },
    { fullName: 1, role: 1, permissions: 1, revokedPermissions: 1, staffType: 1 },
  ).lean();
  const userOf = new Map(users.map((u) => [String(u._id), u]));
  const name = (id) => userOf.get(String(id))?.fullName ?? null;
  const idOf = (id) => (id ? String(id) : null);
  const lock = await payrollLock(m, actor, now);
  const items = rows.map((r) => ({
    id: String(r._id),
    staff: { id: String(r.userId), fullName: name(r.userId) },
    workDate: r.workDate, shiftName: r.shiftName ?? null, plannedStartAt: iso(r.plannedStartAt), plannedEndAt: iso(r.plannedEndAt),
    checkInAt: iso(r.checkInAt), leftAt: iso(r.checkOutAt), workedMinutes: r.workedMinutes, earlyMinutes: r.earlyMinutes,
    reason: r.walkout.reason, penalty: r.walkout.penalty ?? null, note: r.walkout.note ?? '',
    markedById: idOf(r.walkout.markedBy), reviewedById: idOf(r.walkout.reviewedBy),
    markedBy: name(r.walkout.markedBy), markedAt: iso(r.walkout.markedAt), reviewedBy: name(r.walkout.reviewedBy), reviewedAt: iso(r.walkout.reviewedAt),
    canEdit: !lock && !!userOf.get(String(r.userId)) && mayEnd(actor, userOf.get(String(r.userId))),
  }));
  items.sort((x, y) => (x.penalty === null ? 0 : 1) - (y.penalty === null ? 0 : 1)); // sort ổn định: trong nhóm vẫn mới nhất trước
  return { month: m, lock, pending: items.filter((x) => x.penalty === null).length, items };
}

/** PUT /attendance/walkouts/:id (shift.manage): đánh giá 1 lần bỏ ca: mức phạt (0 = không phạt) + ghi chú. Sửa lại được tới khi chốt lương. */
export async function reviewWalkout(id, { penalty, note = '' }, ctx, now = new Date()) {
  const { a } = await loadForWalkout(id, ctx.actor);
  if (!a.walkout) throw walkoutMissing();
  await withOpenPayroll(a.workDate.slice(0, 7), ctx.actor, now, async (session) => {
    const res = await Attendance.updateOne({ _id: a._id, walkout: { $exists: true } }, { $set: { 'walkout.penalty': penalty, 'walkout.note': note, 'walkout.reviewedBy': ctx.actor.id, 'walkout.reviewedAt': now } }, { session });
    if (!res.matchedCount) throw walkoutMissing();
    await AuditLog.create([{ actorId: ctx.actor.id, action: 'ATTENDANCE_WALKOUT_REVIEW', entityType: 'Attendance', entityId: a._id, before: { penalty: a.walkout.penalty ?? null }, after: { penalty }, requestId: ctx.requestId ?? null }], { session });
  });
  if (penalty !== (a.walkout.penalty ?? null)) {
    await notifySafe(a.userId, { type: 'SYSTEM', title: 'Kết quả xem xét bỏ ca', message: `${a.shiftName ?? 'Ca'} ngày ${a.workDate.slice(8)}/${a.workDate.slice(5, 7)}: ${penaltyText(penalty)}${note ? ` Ghi chú: ${note}` : ''}`, referenceType: 'ATTENDANCE_REQUEST', referenceId: a._id });
  }
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
  return listWalkouts({ month: a.workDate.slice(0, 7) }, ctx.actor, now);
}

/** DELETE /attendance/walkouts/:id (shift.manage): đánh dấu nhầm → bỏ. Còn trong ca thì trở lại "Đang làm", quá 16 giờ thì "Quên tan ca" (nhân viên gửi sửa công). */
export async function undoWalkout(id, ctx, now = new Date()) {
  const { a } = await loadForWalkout(id, ctx.actor);
  if (!a.walkout) throw walkoutMissing();
  if (await Attendance.exists({ userId: a.userId, checkInAt: { $gt: a.checkInAt } })) {
    throw new AppError('INVALID_STATE', 'Người này đã vào ca lại sau đó nên không bỏ được, hãy đặt mức phạt là 0', [{ reason: 'ALREADY_BACK' }]);
  }
  const status = a.walkout.from === 'OPEN' && !isStale(a, now) ? 'OPEN' : 'MISSING_OUT';
  await withOpenPayroll(a.workDate.slice(0, 7), ctx.actor, now, async (session) => {
    const res = await Attendance.updateOne({ _id: a._id, walkout: { $exists: true } }, { $set: { status, checkOutAt: null, workedMinutes: 0, earlyMinutes: 0 }, $unset: { walkout: 1 }, $pull: { flags: 'WALKOUT' } }, { session });
    if (!res.matchedCount) throw walkoutMissing();
    await AuditLog.create([{ actorId: ctx.actor.id, action: 'ATTENDANCE_WALKOUT_UNDO', entityType: 'Attendance', entityId: a._id, before: { penalty: a.walkout.penalty ?? null, checkOutAt: iso(a.checkOutAt) }, after: { status }, requestId: ctx.requestId ?? null }], { session });
  });
  await notifySafe(a.userId, { type: 'SYSTEM', title: 'Đã bỏ ghi nhận bỏ ca', message: status === 'OPEN' ? 'Quản lý đánh dấu nhầm, bạn vẫn đang trong ca. Khi về nhớ bấm "Tan ca".' : `Quản lý đánh dấu nhầm ngày ${a.workDate.slice(8)}/${a.workDate.slice(5, 7)}. Hãy gửi "Sửa công" để tính lại giờ.`, referenceType: 'ATTENDANCE_REQUEST', referenceId: a._id });
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
  return listWalkouts({ month: a.workDate.slice(0, 7) }, ctx.actor, now);
}

// ---------------- Duyệt giờ ca tới hết khách (01/01/2027, duyệt từng người từ 02/01/2027) ----------------

const CLOSING_HISTORY = 10; // số ca đã duyệt gần nhất còn hiện để sửa lại
const closingUserFields = { fullName: 1, role: 1, permissions: 1, revokedPermissions: 1, staffType: 1 };

/** GET /attendance/closings (shift.manage): các ca tới hết khách đã có người vào ca, còn lượt chưa duyệt lên trước, kèm vài ca đã duyệt gần nhất. */
export async function listClosings(actor, now = new Date()) {
  const thisMonth = vnDate(now).slice(0, 7);
  const from = `${vnDate(new Date(new Date(`${thisMonth}-01T00:00:00+07:00`) - HOUR)).slice(0, 7)}-01`; // từ đầu tháng trước
  const shifts = await Shift.find({ untilClose: true, scheduledBy: { $ne: null }, shiftDate: { $gte: from }, startAt: { $lte: new Date(now.getTime() + EARLY_CHECKIN_MINUTES * MINUTE) } }).sort({ startAt: -1 }).lean();
  const records = await Attendance.find({ shiftId: { $in: shifts.map((s) => s._id) }, plannedEndAt: null }).sort({ checkInAt: 1 }).lean();
  const users = await User.find({ _id: { $in: [...records.map((r) => r.userId), ...shifts.map((s) => s.closing?.by).filter(Boolean), ...records.map((r) => r.closeBy).filter(Boolean)] } }, closingUserFields).lean();
  const userOf = new Map(users.map((u) => [String(u._id), u]));
  const lockOf = new Map();
  for (const m of new Set(shifts.map((s) => s.shiftDate.slice(0, 7)))) lockOf.set(m, await payrollLock(m, actor, now));
  const items = [];
  for (const s of shifts) {
    const rows = records.filter((r) => String(r.shiftId) === String(s._id));
    const waiting = rows.some(awaitsClose);
    if (!waiting && !s.closing && !rows.some((r) => r.closeAt)) continue;
    const by = rows.findLast((r) => r.closeBy)?.closeBy ?? s.closing?.by ?? null;
    items.push({
      shiftId: String(s._id), shiftName: s.name, workDate: s.shiftDate, startAt: iso(plannedStart(s)),
      status: waiting ? 'PENDING' : 'DONE',
      waiting: rows.filter(awaitsClose).length, // số lượt chưa duyệt
      closedById: by ? String(by) : null, closedBy: by ? (userOf.get(String(by))?.fullName ?? null) : null,
      working: rows.filter((r) => r.status === 'OPEN' && !isStale(r, now)).length,
      lock: lockOf.get(s.shiftDate.slice(0, 7)),
      people: rows.map((r) => ({
        attendanceId: String(r._id),
        staff: { id: String(r.userId), fullName: userOf.get(String(r.userId))?.fullName ?? null },
        checkInAt: iso(r.checkInAt),
        pressedOutAt: iso(r.closeAt ? r.pressedOutAt : r.checkOutAt),
        working: r.status === 'OPEN' && !isStale(r, now),
        closeAt: iso(r.closeAt),
        payFrom: iso(payStartOf(r)), // giờ công tính từ lúc này
        lateMinutes: r.lateMinutes ?? 0,
        excusedLateMinutes: r.excusedLateMinutes ?? 0,
        workedMinutes: r.workedMinutes,
        decided: r.walkout ? 'WALKOUT' : r.fix ? 'FIXED' : null, // đã xử lý riêng, không duyệt ở đây
        canEdit: closable(r) && !!userOf.get(String(r.userId)) && mayEnd(actor, userOf.get(String(r.userId))),
      })),
    });
  }
  const pending = items.filter((x) => x.status === 'PENDING');
  return { pending: pending.length, items: [...pending, ...items.filter((x) => x.status === 'DONE').slice(0, CLOSING_HISTORY)] };
}

/**
 * PUT /attendance/closings/:shiftId (shift.manage): duyệt giờ ra của từng người trong ca tới hết khách; duyệt lại được tới khi chốt lương tháng.
 * endAt = giờ ra được duyệt: đúng như nhân viên bấm, hoặc quản lý sửa lại (quên bấm thì quản lý nhập). Công tính tới đúng giờ này, không cộng 15 phút.
 * Người còn đang làm mà được duyệt giờ ra → ra ca luôn. Lượt bỏ ca / đã sửa công riêng giữ nguyên. Giờ nhân viên tự bấm còn ở pressedOutAt.
 */
export async function setClosing(shiftId, { people }, ctx, now = new Date()) {
  const shift = await Shift.findOne({ _id: shiftId, scheduledBy: { $ne: null } }).lean();
  if (!shift) throw new AppError('NOT_FOUND', 'Không tìm thấy ca');
  if (!shift.untilClose) throw new AppError('INVALID_STATE', 'Ca này đã có giờ kết thúc nên không cần duyệt giờ ra', [{ reason: 'NOT_UNTIL_CLOSE' }]);
  const ends = new Map(people.map((p) => [p.attendanceId, new Date(p.endAt)]));
  const done = [];
  await withOpenPayroll(shift.shiftDate.slice(0, 7), ctx.actor, now, async (session) => {
    done.length = 0; // giao dịch chạy lại thì tính lại từ đầu
    const records = await Attendance.find({ shiftId: shift._id, plannedEndAt: null }).session(session).lean();
    const users = await User.find({ _id: { $in: records.map((r) => r.userId) } }, closingUserFields).lean();
    const userOf = new Map(users.map((u) => [String(u._id), u]));
    const rows = records.filter((r) => ends.has(String(r._id)) && closable(r) && userOf.has(String(r.userId)) && mayEnd(ctx.actor, userOf.get(String(r.userId))));
    if (rows.length !== ends.size) throw new AppError('INVALID_STATE', 'Danh sách người trong ca vừa thay đổi, hãy tải lại', [{ reason: 'ATTENDANCE_CHANGED' }]);
    for (const a of rows) {
      const name = userOf.get(String(a.userId)).fullName ?? 'Nhân viên';
      const end = ends.get(String(a._id));
      if (end <= a.checkInAt || end > now || end - a.checkInAt > MAX_OPEN_HOURS * HOUR) {
        throw new AppError('VALIDATION_ERROR', `${name}: giờ ra phải sau giờ vào ca (${fmtVnTime(a.checkInAt)}), không ở tương lai và không quá ${MAX_OPEN_HOURS} giờ`, [{ field: 'body.people', reason: 'TIME_INVALID' }]);
      }
      const pressed = (a.closeAt ? a.pressedOutAt : a.checkOutAt) ?? null;
      try {
        await assertNoOverlap(a.userId, a.checkInAt, end, a._id, session);
      } catch (err) {
        throw err instanceof AppError ? new AppError(err.code, `${name}: ${err.message}`, err.details) : err;
      }
      const { worked } = payOf({ ...a, closeAt: end }, end);
      const res = await Attendance.updateOne(
        { _id: a._id, status: a.status, checkOutAt: a.checkOutAt ?? null, workedMinutes: a.workedMinutes, fix: null, walkout: null },
        { $set: { status: 'CLOSED', checkOutAt: end, closeAt: end, closeBy: ctx.actor.id, pressedOutAt: pressed, workedMinutes: worked, overtimeMinutes: 0 }, $pull: { flags: 'CLOSE_PENDING' } },
        { session },
      );
      if (!res.matchedCount) throw new AppError('INVALID_STATE', 'Có người vừa tan ca hoặc vừa được sửa công, hãy tải lại', [{ reason: 'ATTENDANCE_CHANGED' }]);
      if (!a.closeAt || a.workedMinutes !== worked) done.push({ a, pressed, end, worked });
    }
    // Ai trong ca cũng có giờ ra được duyệt → ca đã xong, không vào lại được nữa
    const after = await Attendance.find({ shiftId: shift._id, plannedEndAt: null }).session(session).lean();
    const came = new Set(after.map((r) => String(r.userId)));
    if (!after.some(awaitsClose) && (shift.staffIds ?? []).every((id) => came.has(String(id)))) {
      const last = new Date(Math.max(...after.map((r) => r.checkOutAt ?? r.checkInAt)));
      await Shift.updateOne({ _id: shift._id }, { $set: { closing: { at: last, by: ctx.actor.id, setAt: now } } }, { session });
    }
    await AuditLog.create([{
      actorId: ctx.actor.id, action: 'ATTENDANCE_CLOSING', entityType: 'Shift', entityId: shift._id,
      before: { people: rows.map((a) => ({ attendanceId: String(a._id), checkOutAt: iso(a.checkOutAt) })) },
      after: { people: rows.map((a) => ({ attendanceId: String(a._id), checkOutAt: iso(ends.get(String(a._id))) })) }, requestId: ctx.requestId ?? null,
    }], { session });
  });
  for (const { a, pressed, end, worked } of done) {
    const changed = pressed && Math.abs(pressed - end) >= MINUTE ? `, quản lý sửa giờ ra từ ${fmtVnTime(pressed)} thành ${fmtVnTime(end)}` : '';
    await notifySafe(a.userId, {
      type: 'SYSTEM', title: a.closeAt ? 'Giờ ca khuya được duyệt lại' : 'Đã duyệt giờ ca khuya', referenceType: 'ATTENDANCE_REQUEST', referenceId: a._id,
      message: `${dayText(a)}: tính công ${fmtVnTime(payStartOf(a))} – ${fmtVnTime(end)} (${Math.floor(worked / 60)}h${String(worked % 60).padStart(2, '0')})${changed}. Thấy chưa đúng thì báo quản lý.`,
    });
  }
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: shift.shiftDate });
  return listClosings(ctx.actor, now);
}

/** 12:00 trưa hôm sau mà ca tới hết khách còn lượt chưa duyệt giờ → nhắc quản lý + chủ quán, mỗi ca 1 lần. Chạy từ job lương (30 phút / lần). */
export async function remindClosings(now = new Date()) {
  const shifts = await Shift.find({ untilClose: true, scheduledBy: { $ne: null }, closeRemindedAt: null, startAt: { $gt: new Date(now - 7 * 24 * HOUR), $lte: now } }).lean();
  let sent = 0;
  for (const s of shifts) {
    if (now < new Date(new Date(`${s.shiftDate}T12:00:00+07:00`).getTime() + 24 * HOUR)) continue;
    const n = (await Attendance.find({ shiftId: s._id, plannedEndAt: null }).lean()).filter(awaitsClose).length;
    if (!n || !(await Shift.findOneAndUpdate({ _id: s._id, closeRemindedAt: null }, { $set: { closeRemindedAt: now } }).lean())) continue;
    for (const u of await reviewersOf(null)) {
      await notifySafe(u._id, { type: 'APPROVAL', title: 'Chưa duyệt giờ ca khuya', referenceType: 'ATTENDANCE_REQUEST', referenceId: s._id, message: `${s.name} ngày ${s.shiftDate.slice(8)}/${s.shiftDate.slice(5, 7)} có ${n} lượt chưa được tính công. Hãy xem giờ ra rồi duyệt.` });
    }
    sent += 1;
  }
  return sent;
}

// ---------------- Sửa công & tăng ca (chủ quán duyệt) ----------------

const REQUEST_LABEL = { CORRECTION: 'sửa công', OVERTIME: 'tăng ca', UNSCHEDULED: 'vào ca đột xuất', EARLY: 'vào ca sớm' };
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

function toRequestDTO(r, attendance, staff, relieves) {
  return {
    id: r._id.toString(),
    type: r.type,
    status: r.status,
    requestedCheckInAt: iso(r.requestedCheckInAt),
    requestedCheckOutAt: iso(r.requestedCheckOutAt),
    minutes: r.minutes,
    relieves: r.relievesUserId ? { id: String(r.relievesUserId), fullName: relieves ?? null } : null, // EARLY: xin thay ai
    handover: r.handover ?? null, // EARLY: người đó trả lời thế nào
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
    User.find({ _id: { $in: rows.flatMap((r) => [...(withStaff ? [r.userId] : []), ...(r.relievesUserId ? [r.relievesUserId] : [])]) } }, { fullName: 1 }).lean(),
  ]);
  const attOf = new Map(atts.map((a) => [String(a._id), a]));
  const nameOf = new Map(users.map((u) => [String(u._id), u.fullName]));
  return rows.map((r) =>
    toRequestDTO(r, attOf.get(String(r.attendanceId)), withStaff ? { id: String(r.userId), fullName: nameOf.get(String(r.userId)) ?? null } : undefined, nameOf.get(String(r.relievesUserId))),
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
  if (awaitsClose(a)) throw new AppError('INVALID_STATE', 'Ca này do quản lý duyệt giờ ra, bạn không cần gửi sửa công', [{ reason: 'CLOSE_BY_MANAGER' }]);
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
  await refreshEarly();
  const forManager = { waiting: { $ne: 'STAFF' } }; // đơn vào sớm đang chờ người được thay xác nhận: chưa tới lượt quản lý
  const rows = await AttendanceRequest.find(status === 'ALL' ? {} : status === 'PENDING' ? { status, ...forManager } : { status }).sort({ createdAt: status === 'PENDING' ? 1 : -1 }).limit(100).lean();
  const items = await requestDTOs(rows, true);
  return { items, pending: status === 'PENDING' ? items.length : await AttendanceRequest.countDocuments({ status: 'PENDING', ...forManager }) };
}

async function loadPending(id, actor) {
  const req = await AttendanceRequest.findById(id);
  if (!req) throw new AppError('NOT_FOUND', 'Không tìm thấy yêu cầu');
  if (String(req.userId) === String(actor.id)) throw new AppError('FORBIDDEN', 'Không tự duyệt đơn của chính mình, cần chủ quán hoặc quản lý khác duyệt');
  if (req.status !== 'PENDING') throw new AppError('INVALID_STATE', 'Yêu cầu đã được xử lý', [{ reason: 'ALREADY_REVIEWED', status: req.status }]);
  if (req.waiting === 'STAFF') throw new AppError('INVALID_STATE', 'Đơn này đang chờ người được thay ca xác nhận', [{ reason: 'WAITING_STAFF' }]);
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
      a.set({ status: 'CLOSED', checkOutAt: end, workedMinutes: payOf(a, end).worked, earlyMinutes: leftEarly(a, end) });
      a.flags = [...new Set([...a.flags, 'CORRECTED', ...(a.coverUntil && end > a.plannedEndAt ? ['COVER'] : [])])];
    } else if (req.type === 'OVERTIME') {
      a.workedMinutes += req.minutes;
      a.flags = [...a.flags.filter((f) => f !== 'OVERTIME_PENDING'), 'OVERTIME_APPROVED'];
    } else if (req.type === 'EARLY') applyEarly(a);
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
        : req.type === 'EARLY'
        ? `Giờ công của bạn tính từ lúc vào ca ${fmtVnTime(req.requestedCheckInAt)}.${note ? ` Ghi chú: ${note}` : ''}`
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
  if (req.type === 'EARLY') await Attendance.updateOne({ _id: req.attendanceId }, [{ $set: { flags: { $concatArrays: [{ $setDifference: ['$flags', ['EARLY_PENDING']] }, ['EARLY_REJECTED']] } } }], { updatePipeline: true });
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
    message: `Lý do: ${note}${req.type === 'EARLY' ? '. Giờ công tính từ giờ bắt đầu ca.' : ''}`,
    referenceType: 'ATTENDANCE_REQUEST',
    referenceId: req._id,
  });
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { requestId: id });
  const [dto] = await requestDTOs([await AttendanceRequest.findById(req._id).lean()], true);
  return dto;
}
