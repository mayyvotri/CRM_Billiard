import { Server } from 'socket.io';
import { resolveAccessToken } from '../middlewares/authenticate.js';
import { setRealtimeServer, storeStaffRoom, userRoom } from './emitter.js';

// Realtime (Socket.IO) gắn chung cổng với Express.
// - Trình duyệt gửi access token lúc mở kết nối: io(url, { auth: { token } }).
// - Kiểm tra token y như REST (resolveAccessToken): sai / hết hạn / tài khoản hay quán bị khoá → từ chối.
// - Máy chủ tự xếp phòng theo tài khoản (sockets/emitter.js); client chỉ NGHE, không gửi dữ liệu nghiệp vụ qua socket.
//   Ghi dữ liệu luôn đi qua REST API (kiểm quyền, Idempotency-Key, transaction).
// - Token hết hạn (2 giờ) không cắt kết nối đang mở; lần nối lại sau sẽ phải dùng token mới.

const STORE_ROLES = ['BOSS', 'STAFF'];

export function initRealtime(httpServer, { allowedOrigins = [] } = {}) {
  const io = new Server(httpServer, {
    cors: { origin: allowedOrigins },
    // Chặn cả kết nối WebSocket trực tiếp (không qua CORS) từ trang lạ; không có Origin (app / test) thì cho qua để kiểm token
    allowRequest: (req, cb) => {
      const origin = req.headers.origin;
      cb(null, !origin || allowedOrigins.includes(origin));
    },
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || !token) return next(realtimeError('UNAUTHENTICATED'));
    try {
      socket.data.user = await resolveAccessToken(token);
      return next();
    } catch (err) {
      return next(realtimeError(err?.code ?? 'UNAUTHENTICATED'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user;
    socket.join(userRoom(user.id));
    if (STORE_ROLES.includes(user.role) && user.storeId) socket.join(storeStaffRoom(user.storeId));
  });

  setRealtimeServer(io);
  return io;
}

// Lỗi gửi về client (connect_error): message = mã lỗi để frontend rẽ nhánh, không lộ chi tiết
function realtimeError(code) {
  const err = new Error(code);
  err.data = { code };
  return err;
}
