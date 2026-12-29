// Kết nối realtime (Socket.IO) dùng chung cho cả app: 1 kết nối / tab, tạo khi có màn cần nghe sự kiện.
// - Gửi access token lúc kết nối (máy chủ kiểm tra như REST, tự xếp phòng theo tài khoản).
// - Mỗi lần nối lại đều lấy token mới nhất. Bị máy chủ từ chối (vd token hết hạn) → thử lại sau 15 giây.
// - Đăng xuất: disconnectRealtime().
// - Production: Vercel không chuyển tiếp WebSocket → nối thẳng backend Render (VITE_BACKEND_URL).
//   Dev: không đặt VITE_BACKEND_URL → cùng địa chỉ trang, Vite proxy /socket.io sang backend.
// Chỉ NGHE sự kiện; ghi dữ liệu luôn qua REST API.
import { io, type Socket } from 'socket.io-client'
import { BACKEND_URL, freshAccessToken, getAccessToken } from '../api/client'

export interface RealtimeSocket {
  on(event: string, listener: (data: never) => void): unknown
  off(event: string, listener: (data: never) => void): unknown
  readonly connected: boolean
}

const SOCKET_URL = BACKEND_URL
const RETRY_MS = 15_000

let socket: Socket | null = null
let testSocket: RealtimeSocket | null = null
let retryTimer: number | undefined
const statusListeners = new Set<() => void>()
const notifyStatus = () => statusListeners.forEach((fn) => fn())

/** Kết nối dùng chung (tạo nếu chưa có). null khi chưa đăng nhập hoặc đang chạy test */
export function getRealtime(): RealtimeSocket | null {
  if (testSocket) return testSocket
  if (import.meta.env.MODE === 'test') return null
  if (socket) return socket as unknown as RealtimeSocket
  if (!getAccessToken()) return null
  const options = {
    auth: (cb: (data: object) => void) => void freshAccessToken().then((token) => cb({ token: token ?? '' })),
    transports: ['websocket', 'polling'],
    reconnectionDelayMax: 10_000,
  }
  const s = SOCKET_URL ? io(SOCKET_URL, options) : io(options)
  s.on('connect', notifyStatus)
  s.on('disconnect', notifyStatus)
  s.on('connect_error', () => {
    notifyStatus()
    // Máy chủ từ chối (token hết hạn, tài khoản bị khoá...) thì Socket.IO không tự thử lại → tự thử với token mới nhất
    if (s.active) return
    window.clearTimeout(retryTimer)
    retryTimer = window.setTimeout(() => {
      if (socket === s && getAccessToken()) s.connect()
    }, RETRY_MS)
  })
  socket = s
  return s as unknown as RealtimeSocket
}

/** Đăng xuất / hết phiên: ngắt kết nối */
export function disconnectRealtime() {
  window.clearTimeout(retryTimer)
  socket?.disconnect()
  socket = null
  notifyStatus()
}

export const isRealtimeConnected = () => (testSocket ?? socket)?.connected ?? false

export function subscribeRealtimeStatus(fn: () => void) {
  getRealtime()
  statusListeners.add(fn)
  return () => {
    statusListeners.delete(fn)
  }
}

/** Chỉ dùng trong test: thay kết nối thật bằng kết nối giả (null = bỏ) */
export function setRealtimeForTest(fake: RealtimeSocket | null) {
  testSocket = fake
  notifyStatus()
}
