import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockGoogle, resetGoogle } from './test/google'
import { server } from './test/setup'
import { apiRequest } from './api/client'
import App from './App'

const user = {
  id: '6740a1f2c3b4d5e6f7a8b9c0',
  email: 'nguyenvana@gmail.com',
  fullName: 'Nguyễn Văn A',
  phone: '0912345678',
  role: 'CUSTOMER',
  customerId: '6740a1f2c3b4d5e6f7a8b9c2',
  customerCode: 'KH000001',
}
const tokens = { tokenType: 'Bearer', accessToken: 'acc', expiresIn: 7200, refreshToken: 'ref', refreshExpiresAt: '2026-12-19T08:30:00.000Z', user }
const fail = (status: number, code: string, message: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message, ...(details ? { details } : {}) } }, { status })

// Sau khi đăng nhập, khách hàng vào Trang chủ → gọi GET /me/dashboard (docs-api/me.yaml)
const dashboard = {
  customer: {
    id: user.customerId, customerCode: 'KH000001', fullName: 'Nguyễn Văn A', phone: '0912345678', customerTier: 'MEMBER',
    pointBalance: 0, totalPointsEarned: 0, totalPointsSpent: 0, totalSpent: 0, totalVisits: 0, status: 'ACTIVE',
  },
  recentTransactions: [],
}
const dashboardHandler = () => http.get('/api/v1/me/dashboard', () => HttpResponse.json({ success: true, data: dashboard }))
const expectCustomerHome = async () =>
  expect(await screen.findByRole('heading', { level: 1, name: /Chào buổi .*, Nguyễn Văn A/ })).toBeInTheDocument()

afterEach(resetGoogle)

// JWT giả có exp (giây) để App biết access token còn hạn hay không
const jwt = (expSec: number) => `h.${btoa(JSON.stringify({ sub: user.id, exp: expSec }))}.sig`
const nowSec = () => Math.floor(Date.now() / 1000)
function savedSession(store: Storage, accessToken: string) {
  store.setItem('accessToken', accessToken)
  store.setItem('refreshToken', 'ref-old')
  store.setItem('authUser', JSON.stringify(user))
}

describe('App: tải lại trang (F5) không mất đăng nhập', () => {
  it('còn phiên (token còn hạn) → vào thẳng Trang chủ, không gọi refresh', async () => {
    let refreshCalls = 0
    server.use(dashboardHandler(), http.post('/api/v1/auth/refresh', () => (refreshCalls++, HttpResponse.json({ success: true, data: tokens }))))
    savedSession(localStorage, jwt(nowSec() + 3600))
    render(<App />)
    await expectCustomerHome()
    expect(screen.queryByRole('button', { name: /Đăng nhập/ })).not.toBeInTheDocument()
    expect(refreshCalls).toBe(0)
  })

  it('đăng nhập không "ghi nhớ" (sessionStorage) → F5 quay lại đúng màn đang mở', async () => {
    server.use(dashboardHandler())
    savedSession(sessionStorage, jwt(nowSec() + 3600))
    sessionStorage.setItem('lastView', JSON.stringify({ name: 'home', page: 'notifications' }))
    render(<App />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Trung Tâm Thông Báo' })).toBeInTheDocument()
  })

  it('access token hết hạn → gọi refresh đúng 1 lần, lưu token mới rồi vào hệ thống', async () => {
    const bodies: unknown[] = []
    server.use(
      dashboardHandler(),
      http.post('/api/v1/auth/refresh', async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ success: true, data: { ...tokens, accessToken: jwt(nowSec() + 7200), refreshToken: 'ref-new' } })
      }),
    )
    savedSession(localStorage, jwt(nowSec() - 60))
    render(<App />)
    expect(screen.getByRole('status')).toHaveTextContent('Đang khôi phục phiên đăng nhập')
    await expectCustomerHome()
    expect(bodies).toEqual([{ refreshToken: 'ref-old' }])
    expect(localStorage.getItem('refreshToken')).toBe('ref-new')
  })

  it('đang dùng mà token hết hạn / máy chủ báo 401 → làm mới đúng 1 lần cho nhiều yêu cầu cùng lúc, gọi lại, không mất đăng nhập', async () => {
    let refreshCalls = 0
    const next = jwt(nowSec() + 7200)
    server.use(
      http.get('/api/v1/ping', ({ request }) => (request.headers.get('Authorization') === `Bearer ${next}` ? HttpResponse.json({ success: true, data: 'pong' }) : fail(401, 'UNAUTHENTICATED', 'Hết hạn'))),
      http.post('/api/v1/auth/refresh', () => (refreshCalls++, HttpResponse.json({ success: true, data: { ...tokens, accessToken: next, refreshToken: 'ref-new' } }))),
    )
    for (const exp of [-60, 3600]) {
      refreshCalls = 0
      savedSession(sessionStorage, jwt(nowSec() + exp)) // -60: đã hết hạn; 3600: còn hạn nhưng máy chủ từ chối
      sessionStorage.setItem('lastView', 'x')
      const res = await Promise.all([1, 2, 3].map(() => apiRequest<string>('/ping')))
      expect(res.map((r) => r.body.data)).toEqual(['pong', 'pong', 'pong'])
      expect(refreshCalls).toBe(1)
      expect(sessionStorage.getItem('refreshToken')).toBe('ref-new')
      expect(sessionStorage.getItem('lastView')).toBe('x') // không làm mất màn đang mở
      expect(localStorage.getItem('refreshToken')).toBeNull()
    }
  })

  it('mất mạng lúc làm mới phiên → báo lỗi mạng, giữ phiên; phiên bị thu hồi → 401 như cũ', async () => {
    server.use(http.get('/api/v1/ping', () => fail(401, 'UNAUTHENTICATED', 'Hết hạn')), http.post('/api/v1/auth/refresh', () => HttpResponse.error()))
    savedSession(sessionStorage, jwt(nowSec() - 60))
    await expect(apiRequest('/ping')).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    expect(sessionStorage.getItem('refreshToken')).toBe('ref-old')
    server.use(http.post('/api/v1/auth/refresh', () => fail(401, 'UNAUTHENTICATED', 'Phiên hết hạn')))
    await expect(apiRequest('/ping')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  })

  it('refresh token hết hạn / bị thu hồi → về màn đăng nhập, xoá token', async () => {
    server.use(http.post('/api/v1/auth/refresh', () => fail(401, 'UNAUTHENTICATED', 'Phiên hết hạn')))
    savedSession(localStorage, jwt(nowSec() - 60))
    render(<App />)
    expect(await screen.findByRole('button', { name: 'Đăng nhập' })).toBeInTheDocument()
    expect(localStorage.getItem('refreshToken')).toBeNull()
  })

  it('bấm Đăng xuất → xoá phiên, F5 không tự đăng nhập lại', async () => {
    server.use(dashboardHandler())
    savedSession(localStorage, jwt(nowSec() + 3600))
    const u = userEvent.setup()
    const { unmount } = render(<App />)
    await expectCustomerHome()
    await u.click(screen.getByRole('button', { name: 'Mở menu tài khoản' }))
    await u.click(screen.getByRole('menuitem', { name: 'Đăng xuất' }))
    expect(await screen.findByRole('button', { name: 'Đăng nhập' })).toBeInTheDocument()
    expect(localStorage.getItem('accessToken')).toBeNull()
    unmount()
    render(<App />) // F5
    expect(screen.getByRole('button', { name: 'Đăng nhập' })).toBeInTheDocument()
  })
})

describe('App: luồng auth theo Stitch', () => {
  it('Đăng ký → Nhập mã → vào hệ thống', async () => {
    let registerBody: unknown
    server.use(
      http.post('/api/v1/auth/register', async ({ request }) => {
        registerBody = await request.json()
        return HttpResponse.json(
          { success: true, data: { email: 'nguyenvana@gmail.com', codeExpiresAt: '2026-11-19T08:40:00.000Z', codeExpiresIn: 600 } },
          { status: 201 },
        )
      }),
      http.post('/api/v1/auth/verify-email', () => HttpResponse.json({ success: true, data: tokens })),
      dashboardHandler(),
    )
    const u = userEvent.setup()
    render(<App />)

    await u.click(screen.getByRole('button', { name: 'Đăng ký ngay' }))
    // Thẻ lật sang mặt Đăng ký (Stitch e33aba40...)
    await u.type(screen.getByLabelText('Họ và tên'), 'Nguyễn Văn A')
    await u.type(screen.getByLabelText('Số điện thoại'), '0912345678')
    await u.type(screen.getByLabelText('Địa chỉ Email'), 'NguyenVanA@gmail.com')
    await u.type(screen.getByLabelText('Mật khẩu'), 'Matkhau1!')
    await u.type(screen.getByLabelText('Xác nhận mật khẩu'), 'Matkhau1!')
    await u.click(screen.getByRole('button', { name: 'Đăng ký' }))

    // Màn nhập mã hiện email đã chuẩn hoá do server trả về
    expect(await screen.findByRole('heading', { name: 'Xác minh Email' })).toBeInTheDocument()
    expect(screen.getByText('nguyenvana@gmail.com')).toBeInTheDocument()
    expect(registerBody).toMatchObject({ acceptTerms: true, marketingOptIn: false })

    await u.click(screen.getByLabelText('Chữ số 1'))
    await u.keyboard('482913') // đủ 6 số → tự gửi xác minh

    await expectCustomerHome()
  })

  it('đăng nhập khi chưa xác thực email → chuyển sang màn nhập mã, cho gửi lại ngay', async () => {
    server.use(
      http.post('/api/v1/auth/login', () =>
        fail(409, 'INVALID_STATE', 'Email chưa được xác thực', [{ reason: 'EMAIL_NOT_VERIFIED' }]),
      ),
    )
    const u = userEvent.setup()
    render(<App />)
    await u.type(screen.getByLabelText('Số điện thoại hoặc Email'), 'nguyenvana@gmail.com')
    await u.type(screen.getByLabelText('Mật khẩu'), 'Matkhau1!')
    await u.click(screen.getByRole('button', { name: 'Đăng nhập' }))

    expect(await screen.findByRole('heading', { name: 'Xác minh Email' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Gửi lại mã' })).toBeEnabled()
  })

  it('Boss đăng nhập → vào Dashboard quản trị (M30)', async () => {
    const boss = { ...user, fullName: 'Trần Hoàng Long', role: 'BOSS', customerId: null, customerCode: null }
    const empty = {
      period: { range: 'today', from: '2026-11-21T17:00:00.000Z', to: '2026-11-22T17:00:00.000Z', days: 1, previousFrom: '2026-11-20T17:00:00.000Z', previousTo: '2026-11-21T17:00:00.000Z' },
      generatedAt: '2026-11-22T07:30:00.000Z',
      isEmpty: true,
      customers: { total: 0, new: 0, newPrevious: 0, newChangePercent: null, active: 0, activePrevious: 0, activeChangePercent: null },
      revenue: { available: false, total: 0, invoiceCount: 0, averagePerInvoice: 0, previousTotal: 0, changePercent: null, hourly: [], breakdown: [], byArea: [] },
      points: { issued: 0, spent: 0, transactionCount: 0, issuedPrevious: 0, spentPrevious: 0, issuedChangePercent: null, spentChangePercent: null },
      campaigns: [],
      topCustomers: [],
      recentActivities: [],
      setup: { pointConfig: false, pos: false, campaign: false, done: 0, total: 3 },
    }
    server.use(
      http.post('/api/v1/auth/login', () => HttpResponse.json({ success: true, data: { ...tokens, user: boss } })),
      http.get('/api/v1/reports/dashboard', () => HttpResponse.json({ success: true, data: empty })),
    )
    const u = userEvent.setup()
    render(<App />)
    await u.type(screen.getByLabelText('Số điện thoại hoặc Email'), 'boss@gmail.com')
    await u.type(screen.getByLabelText('Mật khẩu'), 'Matkhau1!')
    await u.click(screen.getByRole('button', { name: 'Đăng nhập' }))
    expect(await screen.findByRole('heading', { name: 'Chưa có dữ liệu vận hành trong chu kỳ này' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tài khoản Trần Hoàng Long' })).toBeInTheDocument()

    // Đăng xuất từ menu tài khoản → về đăng nhập
    await u.click(screen.getByRole('button', { name: 'Tài khoản Trần Hoàng Long' }))
    await u.click(screen.getByRole('menuitem', { name: 'Đăng xuất' }))
    expect(await screen.findByRole('button', { name: 'Đăng nhập' })).toBeInTheDocument()
  })

  // TC-M36-01 (Phần D mục 9 đã chốt): Staff đăng nhập → Dashboard nhân viên M36; menu → Danh sách hội viên M19
  it('Staff đăng nhập → vào Dashboard nhân viên (M36), mở Danh sách hội viên (M19) từ menu', async () => {
    const staff = { ...user, fullName: 'Lê Thị Mai', role: 'STAFF', staffType: 'COUNTER', customerId: null, customerCode: null }
    const emptyKpi = { value: 0, previous: 0, changePercent: null }
    server.use(
      http.post('/api/v1/auth/login', () => HttpResponse.json({ success: true, data: { ...tokens, user: staff } })),
      http.get('/api/v1/staff/dashboard', () =>
        HttpResponse.json({
          success: true,
          data: {
            staff: { id: 's1', fullName: 'Lê Thị Mai', employeeCode: 'NV-9002', position: 'Thu ngân ca tối' },
            shift: null,
            period: { range: 'today', effectiveRange: 'today', from: '2026-11-22T17:00:00.000Z', to: '2026-11-23T12:00:00.000Z', previousFrom: '2026-11-21T22:00:00.000Z', previousTo: '2026-11-22T17:00:00.000Z' },
            kpis: {
              paidInvoices: { ...emptyKpi, pendingCount: 0 },
              revenue: { ...emptyKpi, cash: 0, transfer: 0, other: 0 },
              membersServed: { ...emptyKpi, newMembers: 0 },
              handedOut: { ...emptyKpi, vouchers: 0, gifts: 0 },
            },
            chart: { granularity: 'hour', peakStartAt: null, buckets: [] },
            tables: { total: 0, available: 0, playing: 0, reserved: 0, maintenance: 0, areas: {} },
            tasks: [],
            activities: [],
            campaigns: [],
            generatedAt: '2026-11-23T12:00:00.000Z',
          },
        }),
      ),
      http.get('/api/v1/customers', () =>
        HttpResponse.json({
          success: true,
          data: [],
          meta: {
            page: 1, limit: 20, total: 0,
            counts: { all: 0, activated: 0, unactivated: 0, merged: 0, anonymized: 0 },
            stats: { total: 0, newLast30Days: 0, activeLast7Days: 0 },
          },
        }),
      ),
    )
    const u = userEvent.setup()
    render(<App />)
    await u.type(screen.getByLabelText('Số điện thoại hoặc Email'), 'staff@gmail.com')
    await u.type(screen.getByLabelText('Mật khẩu'), 'Matkhau1!')
    await u.click(screen.getByRole('button', { name: 'Đăng nhập' }))
    expect(await screen.findByRole('heading', { level: 1, name: /Mai 👋/ })).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: 'Chỉ số cá nhân' })).toBeInTheDocument()

    await u.click(screen.getByRole('button', { name: 'Danh sách hội viên' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Danh sách khách hàng & Hội viên' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Chưa có khách hàng nào' })).toBeInTheDocument()
    // Từ M19 quay lại M36 bằng mục "Dashboard của tôi"
    await u.click(screen.getByRole('button', { name: 'Dashboard của tôi' }))
    expect(await screen.findByRole('heading', { level: 1, name: /Mai 👋/ })).toBeInTheDocument()
  })

  it('Quên mật khẩu → gửi mã → đổi mật khẩu → về đăng nhập', async () => {
    server.use(
      http.post('/api/v1/auth/forgot-password', () =>
        HttpResponse.json({
          success: true,
          data: { message: 'Nếu email đã đăng ký, mã đặt lại mật khẩu đã được gửi', codeExpiresIn: 600, resendAfter: 60 },
        }),
      ),
      http.post('/api/v1/auth/verify-reset-code', () =>
        HttpResponse.json({ success: true, data: { message: 'Mã xác minh hợp lệ, vui lòng đặt mật khẩu mới' } }),
      ),
      http.post('/api/v1/auth/reset-password', () =>
        HttpResponse.json({ success: true, data: { message: 'Đặt lại mật khẩu thành công, vui lòng đăng nhập lại' } }),
      ),
    )
    const u = userEvent.setup()
    render(<App />)
    await u.click(screen.getByRole('button', { name: 'Quên mật khẩu?' }))
    await u.type(screen.getByLabelText('Địa chỉ Email'), 'nguyenvana@gmail.com')
    await u.click(screen.getByRole('button', { name: 'Gửi mã xác minh' }))
    await screen.findByRole('heading', { name: 'Nhập mã xác minh' })

    await u.click(screen.getByLabelText('Chữ số 1'))
    await u.keyboard('482913') // đủ 6 số → tự kiểm tra mã
    await screen.findByRole('heading', { name: 'Đặt mật khẩu mới' })
    await u.type(screen.getByLabelText('Mật khẩu mới'), 'Matkhaumoi2@')
    await u.type(screen.getByLabelText('Xác nhận mật khẩu mới'), 'Matkhaumoi2@')
    await u.click(screen.getByRole('button', { name: 'Đổi mật khẩu' }))

    await u.click(await screen.findByRole('button', { name: 'Đăng nhập ngay' }))
    expect(screen.getByRole('heading', { name: 'Đăng nhập' })).toBeInTheDocument()
  })

  it('Google (tài khoản đã có SĐT) → vào thẳng Trang chủ khách hàng', async () => {
    const google = mockGoogle()
    const bodies: unknown[] = []
    server.use(
      http.post('/api/v1/auth/google', async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ success: true, data: tokens, meta: { isNewUser: true } })
      }),
      dashboardHandler(),
    )
    render(<App />)
    await vi.waitFor(() => expect(google.initialize).toHaveBeenCalled())
    await google.fire('google-id-token')

    await expectCustomerHome()
    expect(bodies).toEqual([{ credential: 'google-id-token' }])
  })

  it('Google với email mới (chưa có SĐT) → bắt buộc cập nhật SĐT, xác nhận popup → vào Trang chủ; F5 khi chưa cập nhật vẫn bị chặn', async () => {
    const google = mockGoogle()
    const noPhone = { ...user, phone: null }
    let sent: unknown = null
    server.use(
      http.post('/api/v1/auth/google', () => HttpResponse.json({ success: true, data: { ...tokens, user: noPhone }, meta: { isNewUser: true } })),
      http.post('/api/v1/me/profile/phone', async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: { ...noPhone, phone: '0912345678' } })
      }),
      dashboardHandler(),
    )
    const u = userEvent.setup()
    const { unmount } = render(<App />)
    await vi.waitFor(() => expect(google.initialize).toHaveBeenCalled())
    await google.fire('google-id-token')

    expect(await screen.findByRole('heading', { name: 'Cập nhật số điện thoại' })).toBeInTheDocument()
    // F5 khi chưa cập nhật (token giả không đọc được hạn → app làm mới phiên) → vẫn ở màn cập nhật SĐT
    server.use(http.post('/api/v1/auth/refresh', () => HttpResponse.json({ success: true, data: { ...tokens, user: noPhone } })))
    unmount()
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Cập nhật số điện thoại' })).toBeInTheDocument()

    await u.type(screen.getByLabelText('Số điện thoại'), '0912345678')
    await u.click(screen.getByRole('button', { name: 'Tiếp tục' }))
    await u.click(screen.getByRole('button', { name: 'Đúng, số của tôi' }))
    expect(sent).toEqual({ phone: '0912345678' })
    await expectCustomerHome()
    expect(JSON.parse(localStorage.getItem('authUser') ?? '{}').phone).toBe('0912345678')
  })

  it('chủ quán chưa có SĐT → cũng bị yêu cầu cập nhật (cảnh báo không nói tích điểm) → cập nhật xong vào Dashboard', async () => {
    const boss = { ...user, fullName: 'Trần Hoàng Long', role: 'BOSS', phone: null, customerId: null, customerCode: null }
    const empty = {
      period: { range: 'today', from: '2026-11-21T17:00:00.000Z', to: '2026-11-22T17:00:00.000Z', days: 1, previousFrom: '2026-11-20T17:00:00.000Z', previousTo: '2026-11-21T17:00:00.000Z' },
      generatedAt: '2026-11-22T07:30:00.000Z',
      isEmpty: true,
      customers: { total: 0, new: 0, newPrevious: 0, newChangePercent: null, active: 0, activePrevious: 0, activeChangePercent: null },
      revenue: { available: false, total: 0, invoiceCount: 0, averagePerInvoice: 0, previousTotal: 0, changePercent: null, hourly: [], breakdown: [], byArea: [] },
      points: { issued: 0, spent: 0, transactionCount: 0, issuedPrevious: 0, spentPrevious: 0, issuedChangePercent: null, spentChangePercent: null },
      campaigns: [],
      topCustomers: [],
      recentActivities: [],
      setup: { pointConfig: false, pos: false, campaign: false, done: 0, total: 3 },
    }
    server.use(
      http.post('/api/v1/auth/login', () => HttpResponse.json({ success: true, data: { ...tokens, user: boss } })),
      http.post('/api/v1/me/profile/phone', () => HttpResponse.json({ success: true, data: { ...boss, phone: '0901000009' } })),
      http.get('/api/v1/reports/dashboard', () => HttpResponse.json({ success: true, data: empty })),
    )
    const u = userEvent.setup()
    render(<App />)
    await u.type(screen.getByLabelText('Số điện thoại hoặc Email'), 'boss@gmail.com')
    await u.type(screen.getByLabelText('Mật khẩu'), 'Matkhau1!')
    await u.click(screen.getByRole('button', { name: 'Đăng nhập' }))

    expect(await screen.findByRole('heading', { name: 'Cập nhật số điện thoại' })).toBeInTheDocument()
    await u.type(screen.getByLabelText('Số điện thoại'), '0901000009')
    await u.click(screen.getByRole('button', { name: 'Tiếp tục' }))
    const dlg = screen.getByRole('alertdialog', { name: 'Đây có phải số điện thoại của bạn?' })
    expect(dlg).not.toHaveTextContent('tích điểm')
    await u.click(screen.getByRole('button', { name: 'Đúng, số của tôi' }))
    expect(await screen.findByRole('heading', { name: 'Chưa có dữ liệu vận hành trong chu kỳ này' })).toBeInTheDocument()
  })

  it('quét mã QR đăng nhập nhân viên: mở Đăng nhập điền sẵn SĐT + mã (kể cả máy đang có phiên khác), xoá mã khỏi thanh địa chỉ', async () => {
    localStorage.setItem('accessToken', 'phien-cu')
    window.history.replaceState(null, '', `/#dang-nhap?sdt=0918234567&ma=482913&het=${Date.now() + 600_000}`)
    render(<App />)
    expect(await screen.findByLabelText('Số điện thoại hoặc Email')).toHaveValue('0918234567')
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue('482913')
    expect(window.location.hash).toBe('')
    expect(localStorage.getItem('accessToken')).toBe('phien-cu') // chỉ bị thay khi đăng nhập xong
    localStorage.clear()
  })
})
