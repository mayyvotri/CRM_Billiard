import http from 'node:http';
import app, { allowedOrigins } from './app.js';
import { connectDB } from './config/database.js';
import { startReconciliationScheduler } from './jobs/reconciliation.job.js';
import { startRedemptionExpiryJob } from './jobs/redemption-expiry.job.js';
import { startReportScheduleJob } from './jobs/report-schedule.job.js';
import { startTierDowngradeJob } from './jobs/tier-downgrade.job.js';
import { startAlertJob } from './jobs/alert.job.js';
import { startLateRequestJob } from './services/lateRequest.service.js';
import { startPayrollJob } from './services/payroll.service.js';
import { startShiftSwapJob } from './services/shiftSwap.service.js';
import { startTaskJob } from './services/task.service.js';
import { initRealtime } from './sockets/index.js';

const PORT = process.env.PORT || 5001;

// Kết nối database trước, thành công mới mở cổng nhận request
connectDB()
  .then(() => {
    // Express + Socket.IO (realtime) dùng chung 1 cổng
    const server = http.createServer(app);
    initRealtime(server, { allowedOrigins });
    server.listen(PORT, () => {
      console.log(`Server chạy tại http://localhost:${PORT}`);
    });
    // Job đối soát sổ cái điểm theo lịch (M22)
    startReconciliationScheduler();
    // Job hết hạn lượt đổi quà chưa nhận (UC-66)
    startRedemptionExpiryJob();
    // Gửi báo cáo tự động theo lịch (UC-59)
    startReportScheduleJob();
    // Tụt hạng thành viên khi khách không hoạt động (từng quán)
    startTierDowngradeJob();
    // Cảnh báo bất thường cho Admin (F1)
    startAlertJob();
    // Đổi ca quá hạn duyệt → huỷ, lịch giữ nguyên
    startShiftSwapJob();
    // Xin đến trễ: quá giờ xin mà chưa đến → báo quản lý
    startLateRequestJob();
    // Nhiệm vụ: sinh việc theo ngày / tuần, chuyển bắt buộc sau 3 ngày
    startTaskJob();
    // Lương: sáng ngày 1 báo chủ quán + quản lý có bảng lương tháng vừa xong
    startPayrollJob();
  })
  .catch((err) => {
    console.error('Không kết nối được MongoDB:', err.message);
    process.exit(1);
  });
