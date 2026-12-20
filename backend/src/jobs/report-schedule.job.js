import { tickReportSchedule } from '../services/report-export.service.js';
import { forEachStore } from './perStore.js';

// UC-59: mỗi phút kiểm tra lịch gửi báo cáo tự động (giờ VN), tới giờ thì gửi Gmail kèm file.
// Nhiều quán: mỗi quán có lịch / người nhận riêng, báo cáo chỉ chứa số liệu của quán đó.
const TICK_MS = 60 * 1000;

export function startReportScheduleJob() {
  const tick = () =>
    forEachStore(() => tickReportSchedule()).then(
      (runs) => runs.forEach(({ result: r }) => r && console.log(`[báo cáo tự động] Đã gửi ${r.filename} tới ${r.sentTo.length} người nhận`)),
      (err) => console.error('[báo cáo tự động] Lỗi:', err?.message ?? err),
    );
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  return timer;
}
