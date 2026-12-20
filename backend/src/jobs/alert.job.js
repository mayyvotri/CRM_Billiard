import { scanAnomalies } from '../services/alert.service.js';

// Cảnh báo bất thường (F1): quét mọi quán mỗi giờ (lần đầu sau khi server lên 1 phút). Không chạy khi test.
const TICK_MS = 60 * 60 * 1000;

export function startAlertJob() {
  const tick = () =>
    scanAnomalies().then(
      (r) => r.created && console.log(`[cảnh báo] ${r.created} cảnh báo mới (${r.scanned} quán)`),
      (err) => console.error('[cảnh báo] Lỗi:', err?.message ?? err),
    );
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  setTimeout(tick, 60 * 1000).unref();
  return timer;
}
