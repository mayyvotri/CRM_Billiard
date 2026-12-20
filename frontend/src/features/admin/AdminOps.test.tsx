import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import AlertsCenter from './AlertsCenter'
import StoreDetail from './StoreDetail'

// Admin vận hành (14/12/2026): F1 cảnh báo bất thường, A4 đổi chủ quán, C3 đăng xuất từ xa
const ADMIN = { fullName: 'Quản trị viên', role: 'ADMIN' }
const ok = (data: unknown, meta?: unknown) => HttpResponse.json({ success: true, data, ...(meta ? { meta } : {}) })
const settings = { pointsSpikeMultiplier: 3, pointsSpikeMinPoints: 500, adjustmentsMaxCount: 10, adjustmentsMaxPoints: 2000, refundRateMaxPercent: 20, loginLockoutEnabled: true, updatedAt: null }
const alert = (id: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  type,
  label,
  status: 'OPEN',
  store: { id: 's1', code: 'CH001', name: 'Điểm Hẹn' },
  message: '7 ngày qua phát ra 2.000 điểm, trung bình tuần trước đó 200 điểm.',
  metrics: {},
  firstDetectedAt: '2026-12-14T01:00:00.000Z',
  lastDetectedAt: '2026-12-14T03:00:00.000Z',
  resolvedAt: null,
  resolvedBy: null,
  note: null,
  ...extra,
})
const setup = () => {
  localStorage.setItem('accessToken', 'token-x')
  return { user: userEvent.setup(), onLogout: vi.fn() }
}

describe('AlertsCenter (F1)', () => {
  it('danh sách đang mở + số đếm; đánh dấu đã xử lý kèm ghi chú; mở quán liên quan', async () => {
    let open = [alert('a1', 'POINTS_SPIKE', 'Điểm phát ra tăng đột biến'), alert('a2', 'REFUND_RATE', 'Tỷ lệ hoàn tiền cao')]
    let body: unknown = null
    server.use(
      http.get('/api/v1/admin/alert-settings', () => ok(settings)),
      http.get('/api/v1/admin/alerts', () => ok(open, { page: 1, limit: 100, total: open.length, openCount: open.length })),
      http.post('/api/v1/admin/alerts/a1/resolve', async ({ request }) => {
        body = await request.json()
        open = open.filter((x) => x.id !== 'a1')
        return ok({ ...alert('a1', 'POINTS_SPIKE', 'x'), status: 'RESOLVED' })
      }),
    )
    const { user, onLogout } = setup()
    const onOpenStore = vi.fn()
    render(<AlertsCenter user={ADMIN} onLogout={onLogout} onOpenStore={onOpenStore} />)
    expect(await screen.findByText('Điểm phát ra tăng đột biến')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Đang mở (2)' })).toHaveAttribute('aria-selected', 'true')
    await user.click(screen.getAllByRole('button', { name: 'CH001 · Điểm Hẹn' })[0])
    expect(onOpenStore).toHaveBeenCalledWith('s1')
    await user.click(screen.getByRole('button', { name: 'Đánh dấu đã xử lý: Điểm phát ra tăng đột biến – Điểm Hẹn' }))
    const dlg = screen.getByRole('dialog', { name: 'Đánh dấu đã xử lý' })
    await user.type(within(dlg).getByLabelText(/Ghi chú/), 'Khuyến mãi khai trương')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đánh dấu cảnh báo là đã xử lý')
    expect(body).toEqual({ note: 'Khuyến mãi khai trương' })
    expect(await screen.findByRole('tab', { name: 'Đang mở (1)' })).toBeInTheDocument()
  })

  it('tab Đã xử lý hiện người xử lý + ghi chú; trống thì báo bình thường', async () => {
    server.use(
      http.get('/api/v1/admin/alert-settings', () => ok(settings)),
      http.get('/api/v1/admin/alerts', ({ request }) =>
        new URL(request.url).searchParams.get('status') === 'RESOLVED'
          ? ok([alert('a9', 'LOGIN_LOCKOUT', 'Đăng nhập sai nhiều lần', { status: 'RESOLVED', resolvedAt: '2026-12-14T04:00:00.000Z', resolvedBy: { id: 'x', fullName: 'Quản trị viên' }, note: 'Nhân viên quên mật khẩu' })], { page: 1, limit: 100, total: 1, openCount: 0 })
          : ok([], { page: 1, limit: 100, total: 0, openCount: 0 }),
      ),
    )
    const { user, onLogout } = setup()
    render(<AlertsCenter user={ADMIN} onLogout={onLogout} />)
    expect(await screen.findByText(/Mọi quán đang hoạt động bình thường/)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Đã xử lý' }))
    expect(await screen.findByText(/bởi Quản trị viên · Ghi chú: Nhân viên quên mật khẩu/)).toBeInTheDocument()
  })

  it('Quét ngay → báo số cảnh báo mới; chỉnh ngưỡng (kiểm tra khoảng) rồi lưu', async () => {
    let put: unknown = null
    server.use(
      http.get('/api/v1/admin/alert-settings', () => ok(settings)),
      http.put('/api/v1/admin/alert-settings', async ({ request }) => {
        put = await request.json()
        return ok({ ...settings, ...(put as object), updatedAt: '2026-12-14T05:00:00.000Z' }, { changed: true })
      }),
      http.get('/api/v1/admin/alerts', () => ok([], { page: 1, limit: 100, total: 0, openCount: 0 })),
      http.post('/api/v1/admin/alerts/scan', () => ok({ scanned: 3, created: 2, updated: 0 })),
    )
    const { user, onLogout } = setup()
    render(<AlertsCenter user={ADMIN} onLogout={onLogout} />)
    await user.click(await screen.findByRole('button', { name: 'Quét ngay' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã quét 3 quán: 2 cảnh báo mới.')

    const pct = await screen.findByLabelText('Tỷ lệ hoàn tiền tối đa (%)')
    await user.clear(pct)
    await user.type(pct, '0')
    await user.click(screen.getByRole('button', { name: 'Lưu ngưỡng' }))
    expect(screen.getByText('Nhập số nguyên từ 1 đến 100')).toBeInTheDocument()
    expect(put).toBeNull()
    await user.clear(pct)
    await user.type(pct, '25')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Lưu ngưỡng' }))
    expect(await screen.findByText('Đã lưu ngưỡng cảnh báo. Áp dụng từ lần quét tiếp theo.')).toBeInTheDocument()
    expect(put).toEqual({ pointsSpikeMultiplier: 3, pointsSpikeMinPoints: 500, adjustmentsMaxCount: 10, adjustmentsMaxPoints: 2000, refundRateMaxPercent: 25, loginLockoutEnabled: false })
  })
})

describe('StoreDetail – đổi chủ quán (A4) + đăng xuất từ xa (C3)', () => {
  const store = (owner: Record<string, unknown>) => ({
    id: 's1',
    code: 'CH001',
    name: 'Điểm Hẹn',
    address: null,
    phone: null,
    status: 'ACTIVE',
    lockReason: null,
    lockedAt: null,
    owner: { id: 'o1', fullName: 'Chủ Cũ', email: 'cu@gmail.com', phone: null, status: 'ACTIVE', lastLoginAt: null, mustChangePassword: false, ...owner },
    stats: { customers: 0, staff: 0, revenueThisMonth: 0, invoicesThisMonth: 0 },
    createdAt: '2026-12-01T00:00:00.000Z',
  })
  const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map((month) => ({ month, revenue: 0, invoices: 0, newCustomers: 0, pointsEarned: 0, pointsRedeemed: 0 }))

  it('đổi chủ quán: bắt buộc lý do; gửi đúng body; hiện mật khẩu tạm của chủ mới', async () => {
    let changed = false
    let body: unknown = null
    server.use(
      http.get('/api/v1/stores/s1/overview', () => ok({ store: store(changed ? { id: 'o2', fullName: 'Chủ Mới', email: 'moi@gmail.com', mustChangePassword: true } : {}), monthly: months, history: [] })),
      http.post('/api/v1/stores/s1/owner', async ({ request }) => {
        body = await request.json()
        changed = true
        return ok({ store: store({}), tempPassword: 'Tam#1234' })
      }),
    )
    const { user, onLogout } = setup()
    render(<StoreDetail user={ADMIN} storeId="s1" onLogout={onLogout} />)
    await user.click(await screen.findByRole('button', { name: 'Đổi chủ quán' }))
    const dlg = screen.getByRole('dialog', { name: 'Đổi chủ quán' })
    expect(dlg).toHaveTextContent('Chủ Cũ sẽ bị khoá vĩnh viễn')
    await user.type(within(dlg).getByLabelText(/Họ tên chủ mới/), 'Chủ Mới')
    await user.type(within(dlg).getByLabelText(/Email đăng nhập/), 'moi@gmail.com')
    await user.type(within(dlg).getByLabelText(/^SĐT/), '0913999888')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận đổi chủ quán' }))
    expect(within(dlg).getByText('Vui lòng nhập lý do (tối thiểu 3 ký tự)')).toBeInTheDocument()
    await user.type(within(dlg).getByLabelText(/Lý do đổi chủ/), 'Sang nhượng quán')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận đổi chủ quán' }))
    expect(await screen.findByText(/Đã đổi chủ quán sang Chủ Mới/)).toBeInTheDocument()
    expect(body).toEqual({ fullName: 'Chủ Mới', email: 'moi@gmail.com', phone: '0913999888', reason: 'Sang nhượng quán' })
    expect(screen.getByLabelText('Mật khẩu tạm')).toHaveTextContent('Tam#1234')
    expect(await screen.findByText('moi@gmail.com')).toBeInTheDocument()
  })

  it('phiên đăng nhập: đăng xuất 1 phiên và tất cả', async () => {
    const sessions = [
      { id: 'x1', ip: '1.1.1.1', device: 'Chrome · macOS', userAgent: null, createdAt: '2026-12-14T01:00:00.000Z', expiresAt: '2026-12-21T01:00:00.000Z', revokedAt: null, active: true },
      { id: 'x2', ip: '2.2.2.2', device: 'Safari · iOS', userAgent: null, createdAt: '2026-12-14T02:00:00.000Z', expiresAt: '2026-12-21T02:00:00.000Z', revokedAt: null, active: true },
    ]
    const calls: string[] = []
    server.use(
      http.get('/api/v1/stores/s1/overview', () => ok({ store: store({}), monthly: months, history: [] })),
      http.get('/api/v1/users/o1/sessions', () => ok(sessions)),
      http.post('/api/v1/users/o1/sessions/x1/revoke', () => {
        calls.push('x1')
        return ok({ revokedSessions: 1 })
      }),
      http.post('/api/v1/users/o1/sessions/revoke-all', () => {
        calls.push('all')
        return ok({ revokedSessions: 2 })
      }),
    )
    const { user, onLogout } = setup()
    render(<StoreDetail user={ADMIN} storeId="s1" onLogout={onLogout} />)
    await user.click(await screen.findByRole('button', { name: 'Phiên đăng nhập' }))
    const dlg = screen.getByRole('dialog', { name: 'Phiên đăng nhập' })
    await user.click(await within(dlg).findByRole('button', { name: 'Đăng xuất phiên Chrome · macOS 1.1.1.1' }))
    expect(await within(dlg).findByRole('status')).toHaveTextContent('Đã đăng xuất 1 phiên')
    await user.click(within(dlg).getByRole('button', { name: 'Đăng xuất tất cả (2)' }))
    expect(await within(dlg).findByText(/Đã đăng xuất 2 phiên/)).toBeInTheDocument()
    expect(calls).toEqual(['x1', 'all'])
  })
})
