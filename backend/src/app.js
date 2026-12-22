import express from 'express';
import cors from 'cors';
import apiRoutes from './routes/index.js';
import { requestId } from './middlewares/requestId.js';
import { notFound, errorHandler } from './middlewares/errorHandler.js';

// Chỉ tạo và cấu hình app Express, KHÔNG mở cổng.
// Mở cổng nằm ở server.js; test import app trực tiếp để gọi bằng supertest.
const app = express();

// CORS: chỉ cho frontend trong CLIENT_URL gọi API từ trình duyệt.
// Nhiều địa chỉ thì ngăn cách bằng dấu phẩy: CLIENT_URL=http://localhost:5173,https://diemhen.vercel.app
export const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((url) => url.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: allowedOrigins,
    // X-Device-Id: mã máy chấm công (gắn tài khoản với 1 điện thoại)
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id', 'X-Device-Id'],
    exposedHeaders: ['X-Request-Id'], // cho frontend đọc được mã request để báo lỗi
  }),
);
app.use(requestId);
// Ảnh quà (M29) gửi dạng base64 ≤ 3MB → riêng route này nhận body tới 5mb
const jsonDefault = express.json({ limit: '1mb' });
const jsonImage = express.json({ limit: '5mb' });
app.use((req, res, next) => (['/api/v1/rewards/manage/images', '/api/v1/catalog/images', '/api/v1/me/profile/avatar', '/api/v1/me/store/logo'].includes(req.path) ? jsonImage(req, res, next) : jsonDefault(req, res, next)));

app.get('/', (req, res) => {
  res.json({ message: 'Điểm Hẹn CRM API đang chạy' });
});

app.use('/api/v1', apiRoutes);

// Hai middleware này luôn ở cuối
app.use(notFound);
app.use(errorHandler);

export default app;
