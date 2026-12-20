import { Alert } from '../../src/models/Alert.js';
import { Notification } from '../../src/models/Notification.js';
import { User } from '../../src/models/User.js';
import { ALERT_LABEL } from '../../src/services/alert.service.js';
import { ROLES } from '../../src/utils/permissions.js';
import { currentStoreId, runWithStore } from '../../src/utils/tenant.js';
import { DAY, HOUR } from './_helpers.js';

// Dữ liệu mẫu cho Cảnh báo bất thường (F1, màn "Cảnh báo bất thường" của Admin + chuông + dashboard).
// Gắn vào quán đang seed (--store, mặc định quán đang mở tạo sớm nhất). Không có quán → bỏ qua.
// Đủ trạng thái hiển thị: 4 loại đang mở (4 biểu tượng), 2 cảnh báo đã xử lý (có người xử lý + ghi chú / không ghi chú),
// thông báo chuông cho mọi Admin với cảnh báo đang mở.
// Khoá upsert + reset: quán + loại + nội dung bắt đầu "[Mẫu]". Số liệu chỉ là số tổng hợp, không có dữ liệu cá nhân.

export function demoAlerts(now) {
  return [
    {
      type: 'POINTS_SPIKE',
      status: 'OPEN',
      message: '[Mẫu] 7 ngày qua phát ra 12.400 điểm, trung bình tuần trước đó 2.100 điểm.',
      metrics: { pointsEarned7d: 12400, weeklyAverage: 2100 },
      createdAt: new Date(now - 5 * HOUR),
      lastDetectedAt: new Date(now - 1 * HOUR),
    },
    {
      type: 'MANUAL_ADJUSTMENTS',
      status: 'OPEN',
      message: '[Mẫu] 7 ngày qua có 14 lần điều chỉnh điểm tay, tổng 3.250 điểm.',
      metrics: { adjustments7d: 14, adjustedPoints7d: 3250 },
      createdAt: new Date(now - 2 * DAY),
      lastDetectedAt: new Date(now - 1 * HOUR),
    },
    {
      type: 'REFUND_RATE',
      status: 'OPEN',
      message: '[Mẫu] 7 ngày qua hoàn 1.850.000đ (6 lần) trên doanh thu 6.200.000đ (29,8%).',
      metrics: { refunded7d: 1850000, refunds7d: 6, revenue7d: 6200000, refundRatePercent: 29.8 },
      createdAt: new Date(now - 26 * HOUR),
      lastDetectedAt: new Date(now - 1 * HOUR),
    },
    {
      type: 'LOGIN_LOCKOUT',
      status: 'OPEN',
      message: '[Mẫu] 1 tài khoản của quán bị tạm khoá do nhập sai mật khẩu nhiều lần trong 24 giờ qua.',
      metrics: { lockedAccounts24h: 1 },
      createdAt: new Date(now - 3 * HOUR),
      lastDetectedAt: new Date(now - 3 * HOUR),
    },
    {
      type: 'POINTS_SPIKE',
      status: 'RESOLVED',
      message: '[Mẫu] 7 ngày qua phát ra 8.900 điểm, trung bình tuần trước đó 1.800 điểm.',
      metrics: { pointsEarned7d: 8900, weeklyAverage: 1800 },
      createdAt: new Date(now - 10 * DAY),
      lastDetectedAt: new Date(now - 9 * DAY),
      resolvedAt: new Date(now - 9 * DAY + 2 * HOUR),
      note: 'Đã gọi chủ quán: tuần khai trương chạy khuyến mãi nhân đôi điểm, hợp lệ.',
    },
    {
      type: 'REFUND_RATE',
      status: 'RESOLVED',
      message: '[Mẫu] 7 ngày qua hoàn 900.000đ (3 lần) trên doanh thu 3.500.000đ (25,7%).',
      metrics: { refunded7d: 900000, refunds7d: 3, revenue7d: 3500000, refundRatePercent: 25.7 },
      createdAt: new Date(now - 20 * DAY),
      lastDetectedAt: new Date(now - 19 * DAY),
      resolvedAt: new Date(now - 18 * DAY),
      note: null,
    },
  ];
}
const DEMO_MESSAGE = /^\[Mẫu\] /;

export default {
  name: 'alerts',
  description: 'Cảnh báo bất thường (Admin): 4 loại đang mở + 2 đã xử lý cho quán đang seed, kèm thông báo chuông cho Admin',
  dependsOn: [],
  // Cần ngữ cảnh quán (cảnh báo luôn gắn 1 quán); tests/seed.test.js tạo quán tạm cho module có cờ này
  requiresStore: true,

  async seed({ now }) {
    const storeId = currentStoreId();
    if (!storeId) return { 'cảnh báo (không có quán, bỏ qua)': 0 };
    // Cảnh báo + thông báo Admin không thuộc quán nào (giống job thật): ghi ngoài ngữ cảnh quán
    return runWithStore(null, async () => {
      const admins = await User.find({ role: ROLES.ADMIN }).select('_id').sort({ createdAt: 1 }).lean();
      let open = 0;
      let resolved = 0;
      let skipped = 0;
      let notes = 0;
      for (const a of demoAlerts(now)) {
        const data = { ...a, storeId, resolvedBy: a.status === 'RESOLVED' ? (admins[0]?._id ?? null) : null, resolvedAt: a.resolvedAt ?? null, note: a.note ?? null };
        let doc;
        try {
          // timestamps: false để giữ createdAt tương đối theo now (thời điểm phát hiện lần đầu)
          doc = await Alert.findOneAndUpdate(
            { storeId, type: a.type, status: a.status, message: a.message },
            { $set: data },
            { upsert: true, returnDocument: 'after', runValidators: true, timestamps: false },
          );
        } catch (err) {
          // Quán đã có cảnh báo THẬT đang mở cùng loại (mỗi quán + loại chỉ 1 cảnh báo mở): giữ cảnh báo thật
          if (err?.code === 11000) {
            skipped += 1;
            continue;
          }
          throw err;
        }
        if (a.status === 'RESOLVED') {
          resolved += 1;
          continue;
        }
        open += 1;
        for (const u of admins) {
          await Notification.findOneAndUpdate(
            { userId: u._id, referenceType: 'ALERT', referenceId: doc._id },
            {
              $set: { type: 'SYSTEM', title: `Cảnh báo: ${ALERT_LABEL[a.type]}`, message: a.message, isRead: false },
              $setOnInsert: { createdAt: a.createdAt },
            },
            { upsert: true, runValidators: true, timestamps: false },
          );
          notes += 1;
        }
      }
      return { 'cảnh báo đang mở': open, 'cảnh báo đã xử lý': resolved, 'thông báo Admin': notes, ...(skipped ? { 'bỏ qua (đã có cảnh báo thật)': skipped } : {}) };
    });
  },

  async reset() {
    const storeId = currentStoreId();
    if (!storeId) return { 'cảnh báo': 0 };
    return runWithStore(null, async () => {
      const ids = (await Alert.find({ storeId, message: DEMO_MESSAGE }).select('_id').lean()).map((a) => a._id);
      const n = await Notification.deleteMany({ referenceType: 'ALERT', referenceId: { $in: ids } });
      const a = await Alert.deleteMany({ _id: { $in: ids } });
      return { 'cảnh báo': a.deletedCount, 'thông báo Admin': n.deletedCount };
    });
  },
};
