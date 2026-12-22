import { AuditLog } from '../models/AuditLog.js';
import { Notification } from '../models/Notification.js';
import { PointAdjustmentRequest } from '../models/PointAdjustmentRequest.js';
import { Setting } from '../models/Setting.js';
import { AppError } from '../utils/AppError.js';
import { storeSettingKey } from '../utils/tenant.js';
import { OTP_THRESHOLD } from './point-approval.service.js';
import { emitToUser } from '../sockets/emitter.js';

// Thông báo trong ứng dụng (UC-52 tạo tự động, UC-53 xem / đánh dấu đã đọc, màn M14).
// Mọi truy vấn đều lọc theo userId của người đăng nhập → không xem/sửa được thông báo của người khác
// (thông báo của người khác trả 404 như không tồn tại, không lộ việc nó có thật).

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isoOrNull = (d) => (d ? d.toISOString() : null);

export function toNotificationDTO(n, approval = null) {
  return {
    id: n._id.toString(),
    type: n.type,
    title: n.title,
    message: n.message,
    referenceType: n.referenceType,
    referenceId: n.referenceId ? n.referenceId.toString() : null,
    referenceCode: n.referenceCode,
    isRead: n.isRead,
    readAt: isoOrNull(n.readAt),
    isStarred: n.isStarred,
    archivedAt: isoOrNull(n.archivedAt),
    // Chỉ có với thông báo yêu cầu điều chỉnh điểm, khi người xem có quyền duyệt (point.approve)
    approval,
    createdAt: n.createdAt.toISOString(),
  };
}

// ---- UC-52: tạo thông báo ----

/**
 * Tạo thông báo cho một tài khoản. Gọi SAU khi transaction nghiệp vụ đã commit.
 * Không bao giờ ném lỗi: lỗi chỉ ghi log, giao dịch đã thành công vẫn trả về bình thường (UC-52).
 * @returns {Promise<object|null>} thông báo đã tạo, hoặc null nếu lỗi / không có userId
 */
export async function notifySafe(userId, { type, title, message = '', referenceType = null, referenceId = null, referenceCode = null }) {
  if (!userId) return null;
  try {
    const n = await Notification.create({ userId, type, title, message, referenceType, referenceId, referenceCode });
    // Realtime: chuông thông báo cập nhật ngay (không phải đợi lần hỏi lặp)
    emitToUser(userId, 'notification:new', toNotificationDTO(n));
    return n;
  } catch (err) {
    console.error('[notification] Không tạo được thông báo:', err?.message ?? err);
    return null;
  }
}

// Số điểm / ngày theo kiểu Việt Nam cho nội dung thông báo (1.250 điểm, 28/11/2026)
const fmtNumber = (n) => new Intl.NumberFormat('vi-VN').format(n);
function fmtVnDate(iso) {
  const vn = new Date(new Date(iso).getTime() + VN_OFFSET_MS);
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()}`;
}

// Nội dung thông báo cho từng nghiệp vụ (dùng chung giữa service và dữ liệu mẫu)
export const notificationTemplates = {
  // UC-36: đổi quà thành công
  redeemed: ({ rewardName, pointsUsed, redemptionCode, pickupDeadline }) => ({
    type: 'POINT_SPEND',
    title: 'Đổi quà thành công',
    message:
      `Bạn đã đổi "${rewardName}" với ${fmtNumber(pointsUsed)} điểm. ` +
      `Mã nhận quà ${redemptionCode}, vui lòng nhận tại quầy trước ngày ${fmtVnDate(pickupDeadline)}.`,
    referenceType: 'REWARD_REDEMPTION',
    referenceCode: redemptionCode,
  }),
  // UC-44/45: nhận voucher từ chương trình (miễn phí hoặc đổi điểm)
  voucherClaimed: ({ voucherName, pointsUsed, voucherCode, expiresAt }) => ({
    type: 'VOUCHER',
    title: 'Nhận voucher thành công',
    message:
      `Bạn đã nhận voucher "${voucherName}"${pointsUsed > 0 ? ` (trừ ${fmtNumber(pointsUsed)} điểm)` : ''}. ` +
      `Mã ${voucherCode}, hạn dùng đến ngày ${fmtVnDate(expiresAt)}.`,
    referenceType: 'CUSTOMER_VOUCHER',
    referenceCode: voucherCode,
  }),
  // Thu ngân xác nhận khách đã dùng voucher tại quầy (quét QR / OTP)
  voucherUsed: ({ voucherName, voucherCode, discountAmount }) => ({
    type: 'VOUCHER',
    title: 'Dùng voucher thành công',
    message:
      `Bạn đã dùng voucher "${voucherName}" (mã ${voucherCode})` +
      `${discountAmount ? `, được giảm ${fmtNumber(discountAmount)}đ` : ''}. Mã đã hết hiệu lực.`,
    referenceType: 'CUSTOMER_VOUCHER',
    referenceCode: voucherCode,
  }),
};

// ---- UC-53: xem / đánh dấu ----

// Tab thường chỉ gồm thông báo chưa lưu trữ; tab "archived" là kho lưu trữ
function tabFilter(tab) {
  if (tab === 'archived') return { archivedAt: { $ne: null } };
  if (tab === 'unread') return { archivedAt: null, isRead: false };
  if (tab === 'starred') return { archivedAt: null, isStarred: true };
  return { archivedAt: null };
}

/**
 * Tình trạng yêu cầu điều chỉnh điểm gắn với các thông báo APPROVAL (để hiện nút Duyệt / Từ chối hoặc "Đã xử lý").
 * Chỉ tính khi người xem có quyền point.approve (Staff / Customer không thấy nút duyệt – TC-M14-10).
 */
async function approvalsOf(actor, notifications) {
  const map = new Map();
  if (!actor.permissions?.has?.('point.approve')) return map;
  const ids = notifications.filter((n) => n.referenceType === 'POINT_ADJUSTMENT_REQUEST' && n.referenceId).map((n) => n.referenceId);
  if (!ids.length) return map;
  const reqs = await PointAdjustmentRequest.find({ _id: { $in: ids } }, { status: 1, points: 1, requestedBy: 1, source: 1 }).lean();
  for (const r of reqs) {
    map.set(r._id.toString(), {
      requestId: r._id.toString(),
      status: r.status,
      points: r.points,
      requiresOtp: Math.abs(r.points) >= OTP_THRESHOLD,
      // Chặn tự duyệt yêu cầu do chính mình gửi (trừ đề xuất đối soát)
      selfRequested: r.source !== 'RECONCILIATION' && r.requestedBy?.toString() === actor.id,
    });
  }
  return map;
}

/**
 * Danh sách thông báo của chính người đăng nhập, mới nhất trước.
 * meta.counts { all, unread, starred, archived }: đếm trên TOÀN BỘ thông báo của người đó (không theo type/q),
 * dùng cho số trên chuông và trên các tab. all / unread / starred không tính thông báo đã lưu trữ.
 * meta.pendingApprovals: số yêu cầu điều chỉnh điểm đang chờ duyệt (chỉ người có quyền duyệt; khác → null).
 * @param {object} actor req.user
 * @param {{ page: number, limit: number, tab: string, type?: string, q?: string }} query
 */
export async function listMyNotifications(actor, { page, limit, tab, type, q }) {
  const mine = { userId: actor.id };
  const live = { ...mine, archivedAt: null };
  const filter = { ...mine, ...tabFilter(tab) };
  if (type) filter.type = type;
  if (q) {
    const re = new RegExp(escapeRegex(q.replace(/^#/, '')), 'i');
    filter.$or = [{ title: re }, { message: re }, { referenceCode: re }];
  }
  const canApprove = Boolean(actor.permissions?.has?.('point.approve'));

  const [items, total, all, unread, starred, archived, pendingApprovals] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Notification.countDocuments(filter),
    Notification.countDocuments(live),
    Notification.countDocuments({ ...live, isRead: false }),
    Notification.countDocuments({ ...live, isStarred: true }),
    Notification.countDocuments({ ...mine, archivedAt: { $ne: null } }),
    canApprove ? PointAdjustmentRequest.countDocuments({ status: 'PENDING_APPROVAL' }) : Promise.resolve(null),
  ]);
  const approvals = await approvalsOf(actor, items);

  return {
    items: items.map((n) => toNotificationDTO(n, n.referenceId ? (approvals.get(n.referenceId.toString()) ?? null) : null)),
    meta: { page, limit, total, counts: { all, unread, starred, archived }, pendingApprovals },
  };
}

/**
 * Đánh dấu 1 thông báo đã đọc. Đã đọc rồi thì giữ nguyên readAt cũ (gọi lại không lỗi).
 * Lỗi: NOT_FOUND (không tồn tại hoặc của người khác).
 */
export async function markAsRead(actor, id) {
  const n = await Notification.findOneAndUpdate(
    { _id: id, userId: actor.id, isRead: false },
    { $set: { isRead: true, readAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (n) return toNotificationDTO(n);
  const existing = await Notification.findOne({ _id: id, userId: actor.id });
  if (!existing) throw new AppError('NOT_FOUND', 'Không tìm thấy thông báo');
  return toNotificationDTO(existing);
}

/**
 * "Đọc hết": đánh dấu mọi thông báo chưa đọc của người đăng nhập.
 * @returns {{ updated: number, unread: 0 }}
 */
export async function markAllAsRead(actor) {
  const { modifiedCount } = await Notification.updateMany(
    { userId: actor.id, archivedAt: null, isRead: false },
    { $set: { isRead: true, readAt: new Date() } },
  );
  return { updated: modifiedCount, unread: 0 };
}

/**
 * Gắn / bỏ sao 1 thông báo. Lỗi: NOT_FOUND.
 */
export async function setStarred(actor, id, starred) {
  const n = await Notification.findOneAndUpdate(
    { _id: id, userId: actor.id },
    { $set: { isStarred: starred } },
    { returnDocument: 'after' },
  );
  if (!n) throw new AppError('NOT_FOUND', 'Không tìm thấy thông báo');
  return toNotificationDTO(n);
}

/**
 * Lưu trữ / bỏ lưu trữ 1 thông báo (M14). Lưu trữ thì coi như đã đọc. Lỗi: NOT_FOUND.
 */
export async function setArchived(actor, id, archived, now = new Date()) {
  const n = await Notification.findOne({ _id: id, userId: actor.id });
  if (!n) throw new AppError('NOT_FOUND', 'Không tìm thấy thông báo');
  if (archived) {
    n.archivedAt = n.archivedAt ?? now;
    if (!n.isRead) Object.assign(n, { isRead: true, readAt: now });
  } else n.archivedAt = null;
  await n.save();
  return toNotificationDTO(n);
}

export const CLEANUP_AFTER_DAYS = 30;

/**
 * "Dọn dẹp thông báo cũ > 30 ngày" (TC-M14-14): chuyển thông báo ĐÃ ĐỌC, KHÔNG gắn sao, tạo trước 30 ngày
 * của chính người đăng nhập vào lưu trữ. Không xoá gì.
 */
export async function cleanupOld(actor, now = new Date()) {
  const before = new Date(now.getTime() - CLEANUP_AFTER_DAYS * 24 * 60 * 60 * 1000);
  const { modifiedCount } = await Notification.updateMany(
    { userId: actor.id, archivedAt: null, isRead: true, isStarred: false, createdAt: { $lt: before } },
    { $set: { archivedAt: now } },
  );
  return { archived: modifiedCount, olderThanDays: CLEANUP_AFTER_DAYS };
}

// ---- UC-B07: kênh nhận thông báo (Boss) ----

const CHANNELS_KEY = 'notificationChannels';
const DEFAULT_CHANNELS = { posBell: true, zaloZns: false, telegram: false };

export async function getChannels() {
  const doc = await Setting.findById(storeSettingKey(CHANNELS_KEY)).lean();
  return { ...DEFAULT_CHANNELS, ...(doc?.value ?? {}) };
}

/** Lưu công tắc kênh nhận (chỉ lưu cấu hình; gửi Zalo ZNS / Telegram thật chưa tích hợp). Ghi audit trước/sau. */
export async function updateChannels(input, { actor, requestId }) {
  const before = await getChannels();
  const value = { posBell: input.posBell, zaloZns: input.zaloZns, telegram: input.telegram };
  await Setting.findByIdAndUpdate(storeSettingKey(CHANNELS_KEY), { $set: { value, updatedBy: actor.id } }, { upsert: true });
  await AuditLog.create({ actorId: actor.id, action: 'NOTIFICATION_CHANNELS_UPDATE', entityType: 'Setting', entityId: actor.id, before, after: value, requestId });
  return value;
}
