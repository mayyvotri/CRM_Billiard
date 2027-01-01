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
  // Nhóm dịch vụ: mặc định lỗi → màn hình dùng 4 nhóm có sẵn
  http.get('/api/v1/points/service-groups', () => HttpResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'Không có' } }, { status: 404 })),
  // Ảnh đại diện của nhân viên / khách: mặc định chưa ai có ảnh
  http.get('/api/v1/me/store/avatars', () => HttpResponse.json({ success: true, data: {} })),
  // Dashboard nhân viên hỏi lịch tuần này đang mở đăng ký chưa: mặc định chưa mở (ẩn thẻ nhắc)
  http.get('/api/v1/roster/signup', () =>
    HttpResponse.json({
      success: true,
      data: { weekStart: '2026-12-28', weekEnd: '2027-01-03', status: 'NOT_OPEN', days: [], mine: { count: 0, minutes: 0, untilCloseCount: 0 } },
    }),
  ),
  // Duyệt giờ ca tới hết khách: mặc định không có ca nào (ẩn khối)
  http.get('/api/v1/attendance/closings', () => HttpResponse.json({ success: true, data: { pending: 0, items: [] } })),
  // Xin đến trễ (Dashboard nhân viên, Lịch làm việc, Quản lý chấm công): mặc định không có gì (ẩn khối)
  http.get('/api/v1/roster/late', () => HttpResponse.json({ success: true, data: { shifts: [], items: [], support: [], rules: { noticeHours: 6, maxMinutes: 120 } } })),
  http.get('/api/v1/roster/late/review', () => HttpResponse.json({ success: true, data: [] })),
  // Nhiệm vụ (Dashboard nhân viên + quản lý): mặc định không có gì (ẩn khối)
  http.get('/api/v1/tasks/me', () => HttpResponse.json({ success: true, data: { mine: [], available: [], done: [], bonus: { month: '2026-12', amount: 0, pending: 0 }, stats: { done: 0, missed: 0, excused: 0, rate: null, extra: 0 }, rules: { maxPerDay: 3, reportGraceHours: 2 } } })),
  http.get('/api/v1/tasks/board', () => HttpResponse.json({ success: true, data: { open: [], closed: [], templates: [], settings: { maxPerDay: 3, excludedIds: [] }, staff: [], positions: [], shiftTemplates: [] } })),
  http.get('/api/v1/tasks/stats', () => HttpResponse.json({ success: true, data: { month: '2026-12', rows: [], shifts: [], nobody: 0 } })),
  // Mức lương trong thông tin nhân viên: mặc định chưa đặt
  http.get('/api/v1/payroll/staff/:id', ({ params }) => HttpResponse.json({ success: true, data: { user: { id: params.id, fullName: null, employeeCode: null }, history: [], month: '2026-12', wage: null, upcomingWage: null, store: null, summary: { minutes: 0, dayMinutes: 0, nightMinutes: 0, amount: 0, days: 0 }, pending: { open: 0, missingOut: 0, overtimePending: 0, overtimeMinutes: 0 }, warnings: [], items: [] } })),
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
