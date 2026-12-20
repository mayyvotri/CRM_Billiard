import { expireRedemptions } from '../services/reward-admin.service.js';
import { forEachStore } from './perStore.js';

// UC-66: mỗi phút chuyển lượt đổi quà quá hạn nhận sang "Hết hạn" (+ tự hoàn điểm nếu quà bật).
// Khởi động từ server.js (không chạy khi test; test gọi expireRedemptions trực tiếp).
// Nhiều quán: chạy trong ngữ cảnh từng quán để giao dịch hoàn điểm / thông báo gắn đúng quán.
const TICK_MS = 60 * 1000;

export function startRedemptionExpiryJob() {
  const tick = () =>
    forEachStore(() => expireRedemptions()).then(
      (runs) =>
        runs.forEach(({ storeId, result: r }) => r?.expired && console.log(`[hết hạn đổi quà] Quán ${storeId ?? '-'}: ${r.expired} lượt hết hạn, hoàn điểm ${r.refunded} lượt`)),
      (err) => console.error('[hết hạn đổi quà] Lỗi:', err?.message ?? err),
    );
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  return timer;
}
