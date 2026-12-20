import { downgradeInactive } from '../services/tier.service.js';
import { forEachStore } from './perStore.js';

// Hạng thành viên: mỗi giờ tụt 1 hạng cho khách không hoạt động quá số ngày quán cấu hình (từng quán riêng).
// Khởi động từ server.js (không chạy khi test; test gọi downgradeInactive trực tiếp).
const TICK_MS = 60 * 60 * 1000;

export function startTierDowngradeJob() {
  const tick = () =>
    forEachStore(() => downgradeInactive()).then(
      (runs) => runs.forEach(({ storeId, result: r }) => r?.downgraded && console.log(`[tụt hạng] Quán ${storeId ?? '-'}: ${r.downgraded} khách`)),
      (err) => console.error('[tụt hạng] Lỗi:', err?.message ?? err),
    );
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  setTimeout(tick, 30 * 1000).unref(); // chạy lần đầu sau khi server lên 30 giây
  return timer;
}
