// Client gọi API backend. Vite proxy /api → http://localhost:5001 (xem vite.config.ts)
export const API_BASE = '/api/v1'

// Địa chỉ backend khi cần gọi THẲNG (không qua proxy /api của Vercel):
// - Realtime (Vercel không chuyển tiếp WebSocket)
// - Chấm công: máy chủ phải thấy địa chỉ mạng thật của điện thoại để kiểm tra "cùng Wi-Fi với quán"
// Production đặt VITE_BACKEND_URL (frontend/.env.production). Dev: để trống → cùng địa chỉ trang, Vite proxy sang backend.
export const BACKEND_URL = ((import.meta.env.VITE_BACKEND_URL as string | undefined) || '').replace(/\/$/, '')

const ACCESS_KEY = 'accessToken'
const REFRESH_KEY = 'refreshToken'

export type ApiSuccess<T, M = Record<string, unknown>> = {
  success: true
  data: T
  meta?: M
}

// Phần tử details: VALIDATION_ERROR có `field` (vd "body.email"); lỗi khác có thể có `reason`, `lockedUntil`...
export type ApiErrorDetail = {
  field?: string
  message?: string
  reason?: string
  [key: string]: unknown
}

export type ApiErrorBody = {
  success: false
  error: { code: string; message: string; details?: ApiErrorDetail[] }
}

// Lỗi chuẩn hoá: UI rẽ nhánh theo `code`, KHÔNG theo `message`
export class ApiError extends Error {
  code: string
  status: number
  details: ApiErrorDetail[]
  requestId: string | null

  constructor(status: number, body: ApiErrorBody['error'], requestId: string | null) {
    super(body.message)
    this.name = 'ApiError'
    this.code = body.code
    this.status = status
    this.details = body.details ?? []
    this.requestId = requestId
  }
}

// ---- Lưu token ----
// remember = true → localStorage (giữ sau khi đóng trình duyệt); false → sessionStorage (đóng tab là mất)
// Lưu kèm thông tin người dùng (tokens.user) để tải lại trang (F5) không bị mất đăng nhập.
const USER_KEY = 'authUser'
export const LAST_VIEW_KEY = 'lastView' // màn đang mở (sessionStorage) để F5 quay lại đúng màn

export function saveTokens(tokens: { accessToken: string; refreshToken: string; user?: unknown }, remember: boolean) {
  clearTokens()
  const store = remember ? localStorage : sessionStorage
  store.setItem(ACCESS_KEY, tokens.accessToken)
  store.setItem(REFRESH_KEY, tokens.refreshToken)
  if (tokens.user) store.setItem(USER_KEY, JSON.stringify(tokens.user))
}

export function clearTokens() {
  for (const store of [localStorage, sessionStorage]) {
    store.removeItem(ACCESS_KEY)
    store.removeItem(REFRESH_KEY)
    store.removeItem(USER_KEY)
    store.removeItem(LAST_VIEW_KEY)
  }
}

/** Kho đang giữ phiên đăng nhập (localStorage nếu "ghi nhớ", ngược lại sessionStorage) */
const sessionStore = () => (sessionStorage.getItem(REFRESH_KEY) ? sessionStorage : localStorage.getItem(REFRESH_KEY) ? localStorage : null)

/** Cập nhật thông tin người dùng đã lưu (sau khi sửa Hồ sơ cá nhân) mà không đụng token */
export function updateSavedUser(user: unknown) {
  const store = sessionStore()
  if (store) store.setItem(USER_KEY, JSON.stringify(user))
}

export function getSavedSession<U>(): { user: U | null; refreshToken: string; remember: boolean } | null {
  const store = sessionStore()
  if (!store) return null
  let user: U | null = null
  try {
    user = JSON.parse(store.getItem(USER_KEY) ?? 'null') as U | null
  } catch {
    user = null
  }
  return { user, refreshToken: store.getItem(REFRESH_KEY) as string, remember: store === localStorage }
}

/** Access token còn hạn (đọc exp trong JWT, chừa 30 giây) */
export function isAccessTokenFresh(nowMs = Date.now()) {
  const token = getAccessToken()
  if (!token) return false
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number }
    return typeof payload.exp === 'number' && payload.exp * 1000 - 30_000 > nowMs
  } catch {
    return false
  }
}

export const getAccessToken = () =>
  sessionStorage.getItem(ACCESS_KEY) ?? localStorage.getItem(ACCESS_KEY)

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  idempotencyKey?: string // bắt buộc với thao tác tiền/điểm/voucher
  auth?: boolean // false: không gắn Authorization (vd login, register)
  signal?: AbortSignal
  base?: string // khác API_BASE: vd chấm công gọi thẳng backend Render (api/attendance.ts)
  headers?: Record<string, string>
}

export async function apiRequest<T, M = Record<string, unknown>>(
  path: string,
  { method = 'GET', body, idempotencyKey, auth = true, signal, base = API_BASE, headers: extra }: RequestOptions = {},
): Promise<{ status: number; body: ApiSuccess<T, M> }> {
  const headers: Record<string, string> = { Accept: 'application/json', ...extra }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const token = auth ? getAccessToken() : null
  if (token) headers.Authorization = `Bearer ${token}`
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

  let res: Response
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch {
    // Mất mạng / backend chưa chạy
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }

  const requestId = res.headers.get('X-Request-Id')
  const json = await res.json().catch(() => null)

  if (!res.ok || !json || json.success !== true) {
    const err = (json as ApiErrorBody | null)?.error ?? {
      code: 'INTERNAL_ERROR',
      message: 'Phản hồi không hợp lệ từ máy chủ',
    }
    throw new ApiError(res.status, err, requestId)
  }
  return { status: res.status, body: json as ApiSuccess<T, M> }
}
