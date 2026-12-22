// Gửi sự kiện realtime từ service (sau khi đã ghi DB thành công).
// Chưa bật Socket.IO (test REST, script, job chạy riêng) → không làm gì. Lỗi gửi chỉ ghi log, không làm hỏng nghiệp vụ.
//
// Phòng (do máy chủ tự xếp lúc kết nối, người dùng không tự chọn được):
// - user:<userId>           mọi tab / thiết bị đang đăng nhập của 1 tài khoản
// - store:<storeId>:staff   chủ quán + nhân viên của 1 quán

let io = null;

export function setRealtimeServer(server) {
  io = server;
}

export const userRoom = (userId) => `user:${userId}`;
export const storeStaffRoom = (storeId) => `store:${storeId}:staff`;

function emitTo(room, event, payload) {
  if (!io) return;
  try {
    io.to(room).emit(event, payload);
  } catch (err) {
    console.error('[realtime] Không gửi được sự kiện', event, err?.message ?? err);
  }
}

/** Gửi cho 1 tài khoản (mọi thiết bị đang mở) */
export function emitToUser(userId, event, payload) {
  if (userId) emitTo(userRoom(String(userId)), event, payload);
}

/** Gửi cho chủ quán + nhân viên của 1 quán */
export function emitToStoreStaff(storeId, event, payload) {
  if (storeId) emitTo(storeStaffRoom(String(storeId)), event, payload);
}
