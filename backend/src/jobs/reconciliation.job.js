import { tickSchedule } from '../services/reconciliation.service.js';
import { forEachStore } from './perStore.js';

// Bộ lập lịch đối soát điểm (UC-32): mỗi phút kiểm tra một lần, tới giờ cấu hình (mặc định 02:00 giờ VN) thì chạy.
// Không dùng package cron: setInterval trong tiến trình server. Chỉ khởi động từ server.js (không chạy khi test).
// Nhiều quán: mỗi quán có lịch và sổ cái riêng -> kiểm tra lần lượt từng quán.
const TICK_MS = 60 * 1000;

export function startReconciliationScheduler() {
  const tick = () =>
    forEachStore(() => tickSchedule()).then(
      (runs) => runs.forEach(({ storeId, result }) => result && console.log(`[đối soát] Quán ${storeId ?? '-'}: ${result.mismatchCount} sai lệch`)),
      (err) => console.error('[đối soát] Lỗi chạy tự động:', err?.message ?? err),
    );
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  return timer;
}
