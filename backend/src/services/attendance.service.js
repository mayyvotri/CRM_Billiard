import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Attendance } from '../models/Attendance.js';
import { AttendanceRequest } from '../models/AttendanceRequest.js';
import { AuditLog } from '../models/AuditLog.js';
import { Setting } from '../models/Setting.js';
import { Shift } from '../models/Shift.js';
import { StaffProfile } from '../models/StaffProfile.js';
import { User } from '../models/User.js';
import { emitToStoreStaff } from '../sockets/emitter.js';
import { AppError } from '../utils/AppError.js';
import { resolvePermissions, staffTypeOf } from '../utils/permissions.js';
import { maskNetwork, networkOf } from '../utils/clientIp.js';
import { notifySafe } from './notification.service.js';
import { currentStoreId, storeFilter, storeSettingKey } from '../utils/tenant.js';

// Chấm công bằng mã QR đổi liên tục trên máy của quán.
// - Quản lý / chủ quán (quyền shift.manage, 23/12/2026) hiện mã trên máy của mình; nhân viên quét bằng tài khoản của mình → vào ca / tan ca.
// - Mã = HMAC(quán + khung 30 giây), chấp nhận khung hiện tại và khung liền trước → ảnh chụp mã hết tác dụng sau tối đa 60 giây.
// - Giờ luôn lấy từ máy chủ, không nhận giờ từ client.
// Chống chấm công gian lận (22/12/2026):
// - Cùng mạng: máy hiện mã ghi lại mạng Internet của quán mỗi lần lấy mã; nhân viên chỉ quét được khi điện thoại dùng
//   cùng mạng đó (trong 5 phút gần nhất) → ở nhà / đi đường không chấm được (utils/clientIp.js).
// - Gắn máy: mỗi nhân viên chỉ quét trên 1 máy; máy khác bị chặn tới khi quản lý / chủ quán "Đổi máy chấm công".
// - Wi-Fi cố định (23/12/2026): quản lý / chủ quán lưu sẵn mạng Internet của quán ("Wi-Fi của quán", settings theo quán).
//   Đã lưu ít nhất 1 mạng → điện thoại chỉ cần dùng 1 mạng đã lưu, máy hiện mã dùng mạng nào cũng được (vd 4G của quản lý).
//   Chưa lưu mạng nào → như cũ: điện thoại phải cùng mạng với máy đang hiện mã.
// - Tự chấm (chỉ khi chưa lưu Wi-Fi): lượt quét chỉ khớp mạng với máy hiện mã của CHÍNH người quét (vd quản lý mở mã ở nhà rồi tự quét)
//   → vẫn ghi nhận nhưng gắn cờ SELF_QR để chủ quán xem lại.
// - Giờ công chỉ tính trong khung ca (bắt đầu → kết thúc + 15 phút); phần ngoài ≥ 15 phút thành yêu cầu tăng ca chờ duyệt.
// - Quên tan ca → nhân viên gửi "Sửa công", chủ quán duyệt mới tính công.
// - Chỉ tài khoản loại "Nhân viên" mới chấm công (tài khoản quầy là máy dùng chung).

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const VN_OFFSET_MS = 7 * HOUR;
export const QR_WINDOW_MS = 30 * 1000;
export const LATE_GRACE_MINUTES = 5; // trễ / về sớm trong 5 phút không tính
export const MAX_OPEN_HOURS = 16; // quá 16 giờ chưa tan ca = quên chấm
const EARLY_CHECKIN_HOURS = 2; // được vào ca sớm tối đa 2 giờ mà vẫn tính vào ca đã xếp
export const PAY_GRACE_MINUTES = 15; // giờ công tính tới giờ kết thúc ca + 15 phút
export const OVERTIME_MIN_MINUTES = 15; // ngoài khung ca từ 15 phút trở lên mới thành yêu cầu tăng ca
export const KIOSK_FRESH_MS = 5 * 60 * 1000; // mạng của máy hiện mã còn hiệu lực 5 phút kể từ lần lấy mã gần nhất

const iso = (d) => (d ? new Date(d).toISOString() : null);
const vnDate = (t) => new Date(new Date(t).getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
const diffMinutes = (a, b) => Math.max(0, Math.floor((new Date(a) - new Date(b)) / MINUTE));
const overGrace = (m) => (m > LATE_GRACE_MINUTES ? m : 0);
const plannedStart = (s) => s.plannedStartAt ?? s.startAt;
const isStale = (a, now) => now - a.checkInAt > MAX_OPEN_HOURS * HOUR;

// ---------------- Mã QR ----------------

function signWindow(store, window) {
  return crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET).update(`attendance-qr:${store}:${window}`).digest('base64url');
}

/** Mã đang hiệu lực (không ghi mạng / không kiểm tra máy): dùng nội bộ + test. */
export function currentQr(now = new Date()) {
  const store = currentStoreId() ?? 'none';
  const window = Math.floor(now.getTime() / QR_WINDOW_MS);
  return { token: `DHCC.${store}.${window}.${signWindow(store, window)}`, refreshInMs: (window + 1) * QR_WINDOW_MS - now.getTime() };
}

/**
 * GET /attendance/qr: mã đang hiệu lực + còn bao lâu thì đổi + mạng của quán (đã che bớt).
 * Có ctx (request thật): ghi lại mạng của máy hiện mã (máy của quản lý / chủ quán).
 * Không có ctx (test gọi thẳng service): chỉ sinh mã.
 */
export async function getQr(now = new Date(), ctx = null) {
  if (!ctx) return currentQr(now);
  const net = networkOf(ctx.ip);
  if (ctx.actor && net) await recordKioskNetwork(ctx.actor.id, net, now);
  const wifi = await loadStoreWifi();
  return { ...currentQr(now), network: maskNetwork(net), fixedWifi: wifi.map((w) => w.label) };
}

// ---------------- Cùng mạng + gắn máy ----------------

async function recordKioskNetwork(userId, net, now) {
  const u = await User.findById(userId, { kioskNetworks: 1 }).lean();
  const keep = (u?.kioskNetworks ?? []).filter((n) => n.net !== net && now - n.seenAt < KIOSK_FRESH_MS);
  await User.updateOne({ _id: userId }, { $set: { kioskNetworks: [{ net, seenAt: now }, ...keep].slice(0, 4) } });
}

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

/** DELETE /attendance/wifi/:id (shift.manage): bỏ 1 mạng đã lưu. Xoá hết → quay về cách cũ (cùng mạng với máy hiện mã). */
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

/**
 * Điện thoại phải dùng Wi-Fi của quán: 1 mạng đã lưu (Wi-Fi cố định), hoặc khi chưa lưu mạng nào thì cùng mạng với
 * 1 máy đang hiện mã. Trả selfOnly = chỉ khớp máy hiện mã của chính người quét (chỉ ở cách cũ).
 */
async function assertStoreNetwork(ip, now, scannerId) {
  const net = networkOf(ip);
  const wifi = await loadStoreWifi();
  if (wifi.length) {
    if (net && wifi.some((w) => w.net === net)) return { selfOnly: false };
    throw new AppError(
      'INVALID_STATE',
      'Điện thoại chưa dùng Wi-Fi của quán. Hãy nối Wi-Fi của quán rồi quét lại. Nếu đã nối mà vẫn báo lỗi, có thể nhà mạng vừa đổi địa chỉ: nhờ quản lý mở "Wi-Fi của quán" và lưu lại mạng.',
      [{ reason: 'NOT_STORE_NETWORK', mode: 'FIXED_WIFI' }],
    );
  }
  const holders = net
    ? await User.find({ ...storeFilter(), kioskNetworks: { $elemMatch: { net, seenAt: { $gte: new Date(now - KIOSK_FRESH_MS) } } } }, { _id: 1 }).lean()
    : [];
  if (!holders.length) {
    throw new AppError('INVALID_STATE', 'Hãy kết nối Wi-Fi của quán để chấm công (điện thoại phải dùng cùng mạng với máy hiện mã QR).', [
      { reason: 'NOT_STORE_NETWORK' },
    ]);
  }
  return { selfOnly: holders.every((h) => String(h._id) === String(scannerId)) };
}

const hashDevice = (id) => crypto.createHash('sha256').update(`attendance-device:${id}`).digest('hex');
function deviceLabel(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : 'Thiết bị khác';
  const browser = /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Trình duyệt';
  return `${os} · ${browser}`;
}

/** Máy (mã máy trình duyệt tự sinh, gửi ở header X-Device-Id) phải là máy đã gắn; chưa gắn máy nào → gắn máy này. */
async function assertDevice(userId, ctx, now) {
  const id = ctx.deviceId;
  if (typeof id !== 'string' || id.length < 16 || id.length > 100) {
    throw new AppError('VALIDATION_ERROR', 'Thiếu mã máy chấm công, hãy tải lại trang rồi thử lại', [{ field: 'header.X-Device-Id', reason: 'DEVICE_REQUIRED' }]);
  }
  const hash = hashDevice(id);
  const bound = await User.updateOne(
    { _id: userId, 'attendanceDevice.hash': null },
    { $set: { attendanceDevice: { hash, label: deviceLabel(ctx.userAgent ?? ''), boundAt: now } } },
  );
  if (bound.modifiedCount) return;
  const u = await User.findById(userId, { attendanceDevice: 1 }).lean();
  if (u?.attendanceDevice?.hash === hash) return;
  throw new AppError(
    'INVALID_STATE',
    'Máy này chưa được đăng ký chấm công cho tài khoản của bạn. Hãy dùng máy đã đăng ký, hoặc nhờ chủ quán "Đổi máy chấm công".',
    [{ reason: 'DEVICE_NOT_REGISTERED', registeredDevice: u?.attendanceDevice?.label ?? null }],
  );
}

/**
 * DELETE /attendance/devices/:userId (shift.manage: chủ quán, quản lý): bỏ máy đã gắn → lần chấm / hiện mã sau gắn máy mới.
 * Không tự đổi máy của mình (quản lý tự đổi thì gắn máy khác để chấm hộ được); chỉ đổi cho nhân viên (không cho chủ quán).
 */
export async function resetDevice(userId, { actor, requestId }) {
  if (String(userId) === String(actor.id)) throw new AppError('FORBIDDEN', 'Không tự đổi máy chấm công của mình, hãy nhờ chủ quán');
  const u = await User.findOne({ _id: userId, role: 'STAFF', ...storeFilter() }, { attendanceDevice: 1 }).lean();
  if (!u) throw new AppError('NOT_FOUND', 'Không tìm thấy nhân viên');
  await User.updateOne({ _id: u._id }, { $set: { attendanceDevice: { hash: null, label: null, boundAt: null }, kioskNetworks: [] } });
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

function assertQr(token, now) {
  const [prefix, store, win, sig, extra] = token.split('.');
  if (prefix !== 'DHCC' || !store || !/^\d+$/.test(win ?? '') || !sig || extra !== undefined) {
    throw new AppError('VALIDATION_ERROR', 'Đây không phải mã chấm công', [{ reason: 'QR_INVALID' }]);
  }
  const given = Buffer.from(sig);
  const expected = Buffer.from(signWindow(store, win));
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    // Đúng dạng mã nhưng sai chữ ký: thường do mã mở từ máy chủ khác (bản chạy thử trên máy tính ↔ trang web chính thức)
    throw new AppError(
      'VALIDATION_ERROR',
      'Mã QR này không do máy chủ đang dùng tạo ra (thường do mở mã trên bản chạy thử ở máy tính). Hãy mở "Mã QR chấm công" trên cùng trang web với điện thoại rồi quét lại.',
      [{ reason: 'QR_WRONG_SERVER' }],
    );
  }
  if (store !== (currentStoreId() ?? 'none')) throw new AppError('VALIDATION_ERROR', 'Mã chấm công này của quán khác', [{ reason: 'QR_OTHER_STORE' }]);
  const age = Math.floor(now.getTime() / QR_WINDOW_MS) - Number(win);
  if (age < 0 || age > 1) throw new AppError('INVALID_STATE', 'Mã đã đổi, hãy quét lại mã đang hiện trên máy của quán', [{ reason: 'QR_EXPIRED' }]);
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
    earlyMinutes: a.earlyMinutes,
    workedMinutes: a.workedMinutes,
    overtimeMinutes: a.overtimeMinutes ?? 0,
    flags: [...(a.flags ?? [])],
    status: a.status,
  };
}

/** Giờ công trong khung ca + phần ngoài khung (đến sớm trước giờ bắt đầu, về muộn sau giờ kết thúc + 15 phút). */
export function payOf(a, end) {
  const total = diffMinutes(end, a.checkInAt);
  if (!a.plannedEndAt) return { worked: total, extra: 0 }; // làm ngoài lịch: tính hết, gắn cờ cho chủ quán xem
  const start = a.plannedStartAt && a.plannedStartAt > a.checkInAt ? a.plannedStartAt : a.checkInAt;
  const cap = new Date(new Date(a.plannedEndAt).getTime() + PAY_GRACE_MINUTES * MINUTE);
  const stop = end < cap ? end : cap;
  const worked = stop > start ? diffMinutes(stop, start) : 0;
  return { worked, extra: Math.max(0, total - worked) };
}

/** Ca chưa kết thúc: còn trước giờ kết thúc, hoặc ca tới hết khách (untilClose) bắt đầu chưa quá MAX_OPEN_HOURS giờ. */
const notEnded = (now) => ({ $or: [{ plannedEndAt: { $gt: now } }, { untilClose: true, plannedStartAt: { $gt: new Date(now - MAX_OPEN_HOURS * HOUR) } }] });

/** Ca Boss đã xếp khớp với giờ vào ca: từ 2 giờ trước giờ bắt đầu tới giờ kết thúc; nhiều ca thì lấy ca gần giờ bắt đầu nhất. */
async function findPlannedShift(userId, now) {
  const near = { $gte: new Date(now - 24 * HOUR), $lte: new Date(now.getTime() + EARLY_CHECKIN_HOURS * HOUR) };
  const shifts = await Shift.find({
    staffIds: userId,
    scheduledBy: { $ne: null },
    $and: [notEnded(now), { $or: [{ plannedStartAt: near }, { plannedStartAt: null, startAt: near }] }],
  }).lean();
  return shifts.sort((a, b) => Math.abs(plannedStart(a) - now) - Math.abs(plannedStart(b) - now))[0] ?? null;
}

const markMissing = (id) => Attendance.updateOne({ _id: id, status: 'OPEN' }, { $set: { status: 'MISSING_OUT' } });

async function checkIn(userId, now, extraFlags = []) {
  const open = await Attendance.findOne({ userId, status: 'OPEN' });
  if (open && !isStale(open, now)) throw new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
  if (open) await markMissing(open._id);

  const shift = await findPlannedShift(userId, now);
  // Vào lại cùng một ca (ra ngoài giữa ca): không tính trễ lần nữa, bỏ "về sớm" của lượt trước
  const again = shift ? await Attendance.exists({ userId, shiftId: shift._id }) : null;
  let created;
  try {
    created = await Attendance.create({
      userId,
      workDate: shift ? shift.shiftDate : vnDate(now),
      shiftId: shift?._id ?? null,
      shiftName: shift?.name ?? null,
      plannedStartAt: shift ? plannedStart(shift) : null,
      plannedEndAt: shift?.plannedEndAt ?? null,
      checkInAt: now,
      lateMinutes: shift && !again ? overGrace(diffMinutes(now, plannedStart(shift))) : 0,
      flags: [...(shift ? [] : ['OFF_SCHEDULE']), ...extraFlags],
    });
  } catch (err) {
    if (err?.code === 11000) throw new AppError('INVALID_STATE', 'Bạn đã vào ca rồi', [{ reason: 'ALREADY_CHECKED_IN' }]);
    throw err;
  }
  if (again) await Attendance.updateMany({ userId, shiftId: shift._id, _id: { $ne: created._id } }, { $set: { earlyMinutes: 0 } });
  return created;
}

async function checkOut(userId, now, extraFlags = []) {
  const open = await Attendance.findOne({ userId, status: 'OPEN' });
  if (!open) throw new AppError('INVALID_STATE', 'Bạn chưa vào ca', [{ reason: 'NOT_CHECKED_IN' }]);
  if (isStale(open, now)) {
    await markMissing(open._id);
    throw new AppError('INVALID_STATE', `Lượt vào ca trước đã quá ${MAX_OPEN_HOURS} giờ, được ghi là quên chấm tan ca. Hãy báo chủ quán.`, [{ reason: 'MISSING_OUT' }]);
  }
  const { worked, extra } = payOf(open, now);
  const overtime = extra >= OVERTIME_MIN_MINUTES ? extra : 0;
  const closed = await Attendance.findOneAndUpdate(
    { _id: open._id, status: 'OPEN' },
    {
      $set: {
        status: 'CLOSED',
        checkOutAt: now,
        workedMinutes: worked,
        overtimeMinutes: overtime,
        earlyMinutes: open.plannedEndAt ? overGrace(diffMinutes(open.plannedEndAt, now)) : 0,
      },
      ...(overtime || extraFlags.length ? { $addToSet: { flags: { $each: [...(overtime ? ['OVERTIME_PENDING'] : []), ...extraFlags] } } } : {}),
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

/** POST /attendance/scan: vào ca (IN) / tan ca (OUT) bằng mã QR của quán. */
export async function scan(actor, { token, action }, now = new Date(), ctx = {}) {
  assertClocker(actor);
  assertQr(token, now);
  // Thứ tự: mạng trước rồi mới gắn máy (máy ở ngoài quán không bao giờ được gắn)
  const { selfOnly } = await assertStoreNetwork(ctx.ip, now, actor.id);
  await assertDevice(actor.id, ctx, now);
  const userId = new mongoose.Types.ObjectId(actor.id);
  const flags = selfOnly ? ['SELF_QR'] : [];
  const a = action === 'IN' ? await checkIn(userId, now, flags) : await checkOut(userId, now, flags);
  emitToStoreStaff(currentStoreId(), 'attendance:changed', { workDate: a.workDate });
  return toAttendanceDTO(a);
}

/** GET /attendance/me/today: đang làm hay chưa, các lượt hôm nay, ca sắp tới. */
export async function getMyToday(actor, now = new Date()) {
  assertEmployee(actor);
  const userId = new mongoose.Types.ObjectId(actor.id);
  const today = vnDate(now);
  const [open, records, upcoming] = await Promise.all([
    Attendance.findOne({ userId, status: 'OPEN' }).lean(),
    Attendance.find({ userId, workDate: today }).sort({ checkInAt: 1 }).lean(),
    Shift.find({ staffIds: userId, scheduledBy: { $ne: null }, status: { $ne: 'CLOSED' }, ...notEnded(now) }).sort({ startAt: 1 }).limit(10).lean(),
  ]);
  const current = open && !isStale(open, now) ? open : null;
  // Ca kế tiếp: bỏ ca đang làm / đã chấm xong
  const done = new Set([...records, ...(current ? [current] : [])].map((r) => String(r.shiftId)));
  const next = upcoming.find((s) => !done.has(String(s._id))) ?? null;
  return {
    serverTime: iso(now),
    current: current ? { ...toAttendanceDTO(current), workedMinutes: diffMinutes(now, current.checkInAt) } : null,
    records: records.map(toAttendanceDTO),
    nextShift: next ? { id: next._id.toString(), name: next.name, startAt: iso(plannedStart(next)), endAt: iso(next.plannedEndAt) } : null,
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
      rows.push({
        staff: staffOf(id),
        shiftName: s.name,
        plannedStartAt: iso(start),
        plannedEndAt: iso(s.plannedEndAt),
        checkInAt: null,
        checkOutAt: null,
        lateMinutes: 0,
        earlyMinutes: 0,
        workedMinutes: 0,
        overtimeMinutes: 0,
        flags: [],
        status: now < start ? 'UPCOMING' : s.plannedEndAt && now >= s.plannedEndAt ? 'ABSENT' : 'NOT_IN',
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
      // Cần xem lại: làm ngoài lịch / tăng ca chờ duyệt
      review: rows.filter((r) => ['OFF_SCHEDULE', 'OVERTIME_PENDING', 'SELF_QR'].some((f) => r.flags.includes(f))).length,
    },
    rows,
  };
}

// ---------------- Sửa công & tăng ca (chủ quán duyệt) ----------------

const REQUEST_LABEL = { CORRECTION: 'sửa công', OVERTIME: 'tăng ca' };
const fmtVnTime = (d) => {
  const vn = new Date(new Date(d).getTime() + VN_OFFSET_MS);
  const p = (x) => String(x).padStart(2, '0');
  return `${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())} ${p(vn.getUTCDate())}/${p(vn.getUTCMonth() + 1)}`;
};

/** Báo người duyệt công (chủ quán + quản lý) có yêu cầu mới + cập nhật bảng công realtime. */
/** Người duyệt công của quán: chủ quán + nhân viên có quyền shift.manage (quản lý), trừ chính người gửi đơn. */
async function reviewersOf(userId) {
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

/**
 * POST /attendance/requests/:id/approve (shift.manage).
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
    const a = await Attendance.findById(req.attendanceId).session(session);
    if (!a) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt chấm công');
    if (req.type === 'CORRECTION') {
      if (!['MISSING_OUT', 'OPEN'].includes(a.status)) throw new AppError('INVALID_STATE', 'Lượt chấm công đã có giờ về', [{ reason: 'ALREADY_CLOSED' }]);
      const end = req.requestedCheckOutAt;
      a.set({ status: 'CLOSED', checkOutAt: end, workedMinutes: payOf(a, end).worked, earlyMinutes: a.plannedEndAt ? overGrace(diffMinutes(a.plannedEndAt, end)) : 0 });
      a.flags = [...new Set([...a.flags, 'CORRECTED'])];
    } else {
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
      req.type === 'CORRECTION'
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
