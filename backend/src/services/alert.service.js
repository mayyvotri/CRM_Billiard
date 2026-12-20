import mongoose from 'mongoose';
import { Alert } from '../models/Alert.js';
import { AuditLog } from '../models/AuditLog.js';
import { Invoice } from '../models/Invoice.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { Refund } from '../models/Refund.js';
import { Setting } from '../models/Setting.js';
import { Store } from '../models/Store.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { ROLES } from '../utils/permissions.js';
import { runWithStore } from '../utils/tenant.js';
import { notifySafe } from './notification.service.js';

// Cảnh báo bất thường (F1, chốt 14/12/2026): job mỗi giờ quét từng quán đang mở theo ngưỡng chung do Admin đặt.
// Cảnh báo mới → báo chuông cho mọi Admin. Admin đánh dấu đã xử lý; cùng quán + loại tạm im 24 giờ sau khi xử lý.

const SETTING_KEY = 'anomalyThresholds';
const DAY = 86400e3;
const RESOLVE_COOLDOWN_MS = DAY;
const fmt = (n) => new Intl.NumberFormat('vi-VN').format(n);

export const DEFAULT_THRESHOLDS = Object.freeze({
  pointsSpikeMultiplier: 3, // điểm phát ra 7 ngày > N lần trung bình tuần của 4 tuần trước đó
  pointsSpikeMinPoints: 500, // ...và tối thiểu bấy nhiêu điểm (tránh báo với quán nhỏ)
  adjustmentsMaxCount: 10, // điều chỉnh điểm tay trong 7 ngày: quá N lần
  adjustmentsMaxPoints: 2000, // ...hoặc tổng |điểm| quá N
  refundRateMaxPercent: 20, // tiền hoàn > N% doanh thu 7 ngày
  loginLockoutEnabled: true, // tài khoản chủ quán / nhân viên bị tạm khoá do nhập sai mật khẩu
});

export const ALERT_LABEL = {
  POINTS_SPIKE: 'Điểm phát ra tăng đột biến',
  MANUAL_ADJUSTMENTS: 'Điều chỉnh điểm tay nhiều',
  REFUND_RATE: 'Tỷ lệ hoàn tiền cao',
  LOGIN_LOCKOUT: 'Đăng nhập sai nhiều lần',
};

export async function getThresholds() {
  const doc = await Setting.findById(SETTING_KEY).lean();
  return { ...DEFAULT_THRESHOLDS, ...(doc?.value ?? {}), updatedAt: doc?.updatedAt ? doc.updatedAt.toISOString() : null };
}

export async function updateThresholds(input, { actor, requestId }) {
  const { updatedAt: _u, ...before } = await getThresholds();
  const after = { ...before, ...input };
  if (Object.keys(after).every((k) => after[k] === before[k])) return { thresholds: await getThresholds(), changed: false };
  await Setting.updateOne({ _id: SETTING_KEY }, { $set: { value: after, updatedBy: actor.id } }, { upsert: true });
  await AuditLog.create({
    actorId: actor.id,
    action: 'ALERT_SETTINGS_UPDATE',
    entityType: 'Setting',
    entityId: new mongoose.Types.ObjectId(actor.id),
    before,
    after,
    requestId,
  });
  return { thresholds: await getThresholds(), changed: true };
}

/** Các dấu hiệu bất thường của 1 quán tại thời điểm now. Trả [{type, message, metrics}]. */
async function detectForStore(store, t, now) {
  const storeId = store._id;
  const since7 = new Date(now.getTime() - 7 * DAY);
  const since35 = new Date(now.getTime() - 35 * DAY);
  const sumPoints = (match) =>
    PointTransaction.aggregate([{ $match: { storeId, ...match } }, { $group: { _id: null, sum: { $sum: '$points' }, abs: { $sum: { $abs: '$points' } }, n: { $sum: 1 } } }]);
  const [[earn7], [earnBase], [adj], [rev], [ref], locked] = await Promise.all([
    sumPoints({ type: 'EARN', createdAt: { $gte: since7 } }),
    sumPoints({ type: 'EARN', createdAt: { $gte: since35, $lt: since7 } }),
    sumPoints({ type: 'ADJUSTMENT', createdAt: { $gte: since7 } }),
    Invoice.aggregate([{ $match: { storeId, status: { $in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] }, paidAt: { $gte: since7 } } }, { $group: { _id: null, sum: { $sum: '$totalAmount' } } }]),
    Refund.aggregate([{ $match: { storeId, createdAt: { $gte: since7 } } }, { $group: { _id: null, sum: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    t.loginLockoutEnabled
      ? User.countDocuments({ storeId, role: { $in: [ROLES.BOSS, ROLES.STAFF] }, lockedUntil: { $gte: new Date(now.getTime() - DAY) } })
      : 0,
  ]);
  const out = [];

  const earned = earn7?.sum ?? 0;
  const weeklyAvg = Math.round((earnBase?.sum ?? 0) / 4);
  // Chưa có lịch sử (trung bình 0): chỉ báo khi vượt hẳn ngưỡng tối thiểu × hệ số
  const spike = weeklyAvg > 0 ? earned > t.pointsSpikeMultiplier * weeklyAvg : earned >= t.pointsSpikeMinPoints * t.pointsSpikeMultiplier;
  if (earned >= t.pointsSpikeMinPoints && spike) {
    out.push({
      type: 'POINTS_SPIKE',
      message: `7 ngày qua phát ra ${fmt(earned)} điểm, trung bình tuần trước đó ${fmt(weeklyAvg)} điểm.`,
      metrics: { pointsEarned7d: earned, weeklyAverage: weeklyAvg },
    });
  }

  const adjCount = adj?.n ?? 0;
  const adjPoints = adj?.abs ?? 0;
  if (adjCount > t.adjustmentsMaxCount || adjPoints > t.adjustmentsMaxPoints) {
    out.push({
      type: 'MANUAL_ADJUSTMENTS',
      message: `7 ngày qua có ${fmt(adjCount)} lần điều chỉnh điểm tay, tổng ${fmt(adjPoints)} điểm.`,
      metrics: { adjustments7d: adjCount, adjustedPoints7d: adjPoints },
    });
  }

  const revenue = rev?.sum ?? 0;
  const refunded = ref?.sum ?? 0;
  const rate = revenue > 0 ? Math.round((refunded / revenue) * 1000) / 10 : 0;
  if (refunded > 0 && (revenue === 0 || rate > t.refundRateMaxPercent)) {
    out.push({
      type: 'REFUND_RATE',
      message: `7 ngày qua hoàn ${fmt(refunded)}đ (${fmt(ref.n)} lần) trên doanh thu ${fmt(revenue)}đ (${revenue ? `${rate}%` : 'không có doanh thu'}).`,
      metrics: { refunded7d: refunded, refunds7d: ref.n, revenue7d: revenue, refundRatePercent: rate },
    });
  }

  if (locked > 0) {
    out.push({
      type: 'LOGIN_LOCKOUT',
      message: `${fmt(locked)} tài khoản của quán bị tạm khoá do nhập sai mật khẩu nhiều lần trong 24 giờ qua.`,
      metrics: { lockedAccounts24h: locked },
    });
  }
  return out;
}

/** Quét mọi quán đang mở. Trả { scanned, created, updated }. Gọi từ job mỗi giờ hoặc nút "Quét ngay". */
export function scanAnomalies(now = new Date()) {
  return runWithStore(null, async () => {
    const [t, stores, admins] = await Promise.all([getThresholds(), Store.find({ status: 'ACTIVE' }).lean(), User.find({ role: ROLES.ADMIN, status: 'ACTIVE' }).select('_id').lean()]);
    let created = 0;
    let updated = 0;
    for (const store of stores) {
      const found = await detectForStore(store, t, now);
      for (const f of found) {
        const open = await Alert.findOneAndUpdate(
          { storeId: store._id, type: f.type, status: 'OPEN' },
          { $set: { message: f.message, metrics: f.metrics, lastDetectedAt: now } },
          { new: true },
        );
        if (open) {
          updated += 1;
          continue;
        }
        // Vừa xử lý trong 24 giờ → tạm im
        const recent = await Alert.exists({ storeId: store._id, type: f.type, status: 'RESOLVED', resolvedAt: { $gte: new Date(now.getTime() - RESOLVE_COOLDOWN_MS) } });
        if (recent) continue;
        let alert;
        try {
          alert = await Alert.create({ storeId: store._id, type: f.type, message: f.message, metrics: f.metrics, lastDetectedAt: now });
        } catch (err) {
          if (err?.code === 11000) continue; // job chạy song song đã tạo
          throw err;
        }
        created += 1;
        for (const a of admins) {
          await notifySafe(a._id, {
            type: 'SYSTEM',
            title: `Cảnh báo: ${ALERT_LABEL[f.type]} – ${store.name}`,
            message: f.message,
            referenceType: 'ALERT',
            referenceId: alert._id,
            referenceCode: store.code,
          });
        }
      }
    }
    return { scanned: stores.length, created, updated };
  });
}

function toDTO(a, storeOf, userOf) {
  const s = storeOf.get(String(a.storeId));
  const r = a.resolvedBy ? userOf.get(String(a.resolvedBy)) : null;
  return {
    id: a._id.toString(),
    type: a.type,
    label: ALERT_LABEL[a.type] ?? a.type,
    status: a.status,
    store: s ? { id: s._id.toString(), code: s.code, name: s.name } : null,
    message: a.message,
    metrics: a.metrics ?? {},
    firstDetectedAt: a.createdAt.toISOString(),
    lastDetectedAt: a.lastDetectedAt.toISOString(),
    resolvedAt: a.resolvedAt ? a.resolvedAt.toISOString() : null,
    resolvedBy: r ? { id: r._id.toString(), fullName: r.fullName } : null,
    note: a.note ?? null,
  };
}

async function toDTOs(rows) {
  const [stores, users] = await Promise.all([
    Store.find({ _id: { $in: rows.map((r) => r.storeId) } }).select('code name').lean(),
    User.find({ _id: { $in: rows.map((r) => r.resolvedBy).filter(Boolean) } }).select('fullName').lean(),
  ]);
  const storeOf = new Map(stores.map((s) => [String(s._id), s]));
  const userOf = new Map(users.map((u) => [String(u._id), u]));
  return rows.map((r) => toDTO(r, storeOf, userOf));
}

export function listAlerts({ page, limit, status, storeId }) {
  return runWithStore(null, async () => {
    const filter = { status, ...(storeId ? { storeId } : {}) };
    const [rows, total, open] = await Promise.all([
      Alert.find(filter).sort(status === 'OPEN' ? { lastDetectedAt: -1, _id: -1 } : { resolvedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Alert.countDocuments(filter),
      Alert.countDocuments({ status: 'OPEN' }),
    ]);
    return { items: await toDTOs(rows), meta: { page, limit, total, openCount: open } };
  });
}

export function countOpenAlerts() {
  return Alert.countDocuments({ status: 'OPEN' });
}

export function resolveAlert(id, { note }, { actor, requestId }) {
  return runWithStore(null, async () => {
    const now = new Date();
    const alert = await Alert.findOneAndUpdate(
      { _id: id, status: 'OPEN' },
      { $set: { status: 'RESOLVED', resolvedAt: now, resolvedBy: actor.id, note: note || null } },
      { new: true },
    );
    if (!alert) {
      if (!(await Alert.exists({ _id: id }))) throw new AppError('NOT_FOUND', 'Không tìm thấy cảnh báo');
      throw new AppError('INVALID_STATE', 'Cảnh báo đã được xử lý', [{ reason: 'ALREADY_RESOLVED' }]);
    }
    await AuditLog.create({
      actorId: actor.id,
      action: 'ALERT_RESOLVE',
      entityType: 'Store',
      entityId: alert.storeId,
      storeId: alert.storeId,
      after: { alertType: alert.type },
      reason: note || null,
      requestId,
    });
    const [dto] = await toDTOs([alert.toObject()]);
    return dto;
  });
}
