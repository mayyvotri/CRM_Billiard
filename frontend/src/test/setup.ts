// Thiết lập chung cho mọi test: matcher DOM + server API giả lập (MSW)
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'

// Handler mặc định: chuông thông báo trên header khách (M14) luôn gọi GET /notifications.
// Mặc định trả rỗng; file test cần dữ liệu thì ghi đè bằng server.use(...)
const defaultHandlers = [
  http.get('/api/v1/notifications', () =>
    HttpResponse.json({
      success: true,
      data: [],
      meta: { page: 1, limit: 5, total: 0, counts: { all: 0, unread: 0, starred: 0 } },
    }),
  ),
  // Nhiều quán: header khách hỏi danh sách quán của tôi; form đăng ký hỏi quán đang mở. Mặc định rỗng (= 1 quán, ẩn chọn quán)
  http.get('/api/v1/me/stores', () => HttpResponse.json({ success: true, data: [] })),
  http.get('/api/v1/stores/public', () => HttpResponse.json({ success: true, data: [] })),
  // Khung quản trị (chủ quán / nhân viên) hỏi hồ sơ để lấy tên + logo quán ở góc trái. Mặc định 404 → dùng quán trong thông tin đăng nhập
  http.get('/api/v1/me/profile', () =>
    HttpResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'Không có' } }, { status: 404 }),
  ),
  // Hạng của tôi (trang chủ khách): mặc định 404 → ẩn thẻ hạng
  http.get('/api/v1/me/tier', () =>
    HttpResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'Chưa là hội viên' } }, { status: 404 }),
  ),
]

// Mỗi file test tự thêm handler bằng server.use(...)
export const server = setupServer(...defaultHandlers)

// Request nào chưa có handler thì báo lỗi ngay, tránh gọi nhầm API thật
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
})
afterAll(() => server.close())
