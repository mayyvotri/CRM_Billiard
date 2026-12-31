import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import AdminDashboard from './AdminDashboard'
import AuditLogs from './AuditLogs'
import SecuritySettings from './SecuritySettings'
import StoreDetail from './StoreDetail'

// Màn quản trị hệ thống (ADMIN, 14/12/2026): tổng quan, chi tiết quán + tài khoản chủ quán, nhật ký, chính sách, đổi mật khẩu
const ADMIN = { fullName: 'Quản trị viên', role: 'ADMIN' }
const monthly = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map((month, i) => ({ month, revenue: i * 100000, invoices: i, newCustomers: i, pointsEarned: i * 10, pointsRedeemed: i }))
const ok = (data: unknown, meta?: unknown) => HttpResponse.json({ success: true, data, ...(meta ? { meta } : {}) })
const store = {
  id: 's1',
  code: 'CH001',
  name: 'Điểm Hẹn',
  address: '12 Lê Lợi',
  phone: null,
  status: 'ACTIVE',
  lockReason: null,
  lockedAt: null,
  owner: { id: 'o1', fullName: 'Chủ Quán', email: 'owner@gmail.com', phone: '0900000200', status: 'ACTIVE', lastLoginAt: null, mustChangePassword: false },
  stats: { customers: 12, staff: 3, revenueThisMonth: 500000, invoicesThisMonth: 5 },
  createdAt: '2026-12-01T00:00:00.000Z',
}
const log = (id: string, action: string, extra: Record<string, unknown> = {}) => ({
  id,
  action,
  entityType: 'Store',
  entityId: 's1',
  entityLabel: 'CH001 · Điểm Hẹn',
  actor: { id: 'a1', fullName: 'Quản trị viên', role: 'ADMIN' },
  before: null,
  after: null,
  reason: null,
  createdAt: '2026-12-14T03:00:00.000Z',
  ...extra,
})
const setup = () => {
  localStorage.setItem('accessToken', 'token-x')
  return { user: userEvent.setup(), onLogout: vi.fn() }
}

describe('AdminDashboard', () => {
  it('chỉ số chính, so với tháng trước, biểu đồ + bảng 6 tháng, xếp hạng quán → mở chi tiết', async () => {
    server.use(
      http.get('/api/v1/admin/dashboard', () =>
        ok({
          stores: { total: 2, active: 1, locked: 1 },
          totals: { customers: 30, staff: 4, owners: 2 },
          thisMonth: { revenue: 1500000, invoices: 9, newCustomers: 3 },
          lastMonth: { revenue: 1000000, invoices: 5, newCustomers: 1 },
          monthly,
          storeRanking: [
            { id: 's2', code: 'CH002', name: 'Quán B', status: 'LOCKED', revenueThisMonth: 900000, invoicesThisMonth: 4, customers: 10 },
            { id: 's1', code: 'CH001', name: 'Quán A', status: 'ACTIVE', revenueThisMonth: 600000, invoicesThisMonth: 5, customers: 20 },
          ],
        }),
      ),
    )
    const { user, onLogout } = setup()
    const onOpenStore = vi.fn()
    render(<AdminDashboard user={ADMIN} onLogout={onLogout} onOpenStore={onOpenStore} />)
    const kpi = await screen.findByRole('region', { name: 'Chỉ số chính' })
    expect(kpi).toHaveTextContent('1.500.000 đ')
    expect(kpi).toHaveTextContent('+50% so với tháng trước')
    expect(kpi).toHaveTextContent('1 hoạt động · 1 đang khoá')
    const chart = screen.getByRole('region', { name: 'Doanh thu 6 tháng' })
    expect(within(chart).getByLabelText('T12/2026: 500.000 đ, 5 hoá đơn')).toBeInTheDocument()
    await user.hover(within(chart).getByLabelText('T12/2026: 500.000 đ, 5 hoá đơn'))
    expect(within(chart).getByRole('tooltip')).toHaveTextContent('T12/2026')
    expect(within(chart).getAllByRole('row')).toHaveLength(7)
    const rank = screen.getByRole('region', { name: 'Xếp hạng quán' })
    expect(within(rank).getAllByRole('listitem')[0]).toHaveTextContent('Quán B')
    expect(within(rank).getAllByRole('listitem')[0]).toHaveTextContent('Đang khoá')
    await user.click(within(rank).getByRole('button', { name: /Quán A/ }))
    expect(onOpenStore).toHaveBeenCalledWith('s1')
    // Menu ADMIN: 4 mục hệ thống
    const nav = screen.getByRole('complementary', { name: 'Menu quản trị' })
    for (const name of ['Tổng quan hệ thống', 'Quán & Chủ quán', 'Nhật ký hoạt động', 'Chính sách bảo mật']) {
      expect(within(nav).getByRole('button', { name })).toBeInTheDocument()
    }
    expect(within(nav).queryByRole('button', { name: 'Danh sách hội viên' })).not.toBeInTheDocument()
  })
})

describe('StoreDetail', () => {
  const overview = (extra: Record<string, unknown> = {}) =>
    ok({ store: { ...store, ...extra }, monthly, history: [log('h1', 'STORE_LOCK', { reason: 'Bảo trì' }), log('h2', 'STORE_CREATE')] })

  it('thông tin quán, chủ quán, số liệu tháng (gồm điểm), lịch sử thao tác', async () => {
    server.use(http.get('/api/v1/stores/s1/overview', overview))
    const { onLogout } = setup()
    render(<StoreDetail user={ADMIN} storeId="s1" onLogout={onLogout} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Điểm Hẹn' })).toBeInTheDocument()
    const owner = screen.getByRole('region', { name: 'Chủ quán' })
    expect(owner).toHaveTextContent('owner@gmail.com')
    expect(owner).toHaveTextContent('Đang hoạt động')
    const stats = screen.getByRole('region', { name: 'Số liệu quán' })
    expect(stats).toHaveTextContent('Tổng 1.500.000 đ · 15 hoá đơn')
    expect(within(stats).getAllByRole('row')[1]).toHaveTextContent('T12/2026500.000 đ55505')
    const hist = screen.getByRole('region', { name: 'Lịch sử quán' })
    expect(hist).toHaveTextContent('Khoá quán · Quản trị viên')
    expect(hist).toHaveTextContent('Lý do: Bảo trì')
  })

  it('khoá riêng tài khoản chủ quán: bắt buộc lý do, gọi PATCH /users/:id/status', async () => {
    let body: unknown = null
    server.use(
      http.get('/api/v1/stores/s1/overview', () => overview()),
      http.patch('/api/v1/users/o1/status', async ({ request }) => {
        body = await request.json()
        return ok({ id: 'o1' }, { changed: true, revokedSessions: 2 })
      }),
    )
    const { user, onLogout } = setup()
    render(<StoreDetail user={ADMIN} storeId="s1" onLogout={onLogout} />)
    await user.click(await screen.findByRole('button', { name: 'Khoá tài khoản' }))
    const dlg = screen.getByRole('dialog', { name: 'Khoá tài khoản chủ quán' })
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận khoá' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Vui lòng nhập lý do')
    await user.type(within(dlg).getByLabelText(/Lý do khoá/), 'Nghi lộ mật khẩu')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận khoá' }))
    expect(await screen.findByRole('status')).toHaveTextContent('đăng xuất 2 phiên')
    expect(body).toEqual({ status: 'LOCKED', reason: 'Nghi lộ mật khẩu' })
  })

  it('cấp mật khẩu tạm → hiện mật khẩu 1 lần; xem phiên đăng nhập', async () => {
    server.use(
      http.get('/api/v1/stores/s1/overview', () => overview()),
      http.post('/api/v1/users/o1/reset-password', () => ok({ user: { id: 'o1' }, tempPassword: 'Tam#8899' }, { credentialsSent: true, revokedSessions: 1 })),
      http.get('/api/v1/users/o1/sessions', () =>
        ok([{ id: 'x', ip: '1.2.3.4', device: 'Chrome · macOS', userAgent: null, createdAt: '2026-12-14T01:00:00.000Z', expiresAt: '2026-12-21T01:00:00.000Z', revokedAt: null, active: true }]),
      ),
    )
    const { user, onLogout } = setup()
    render(<StoreDetail user={ADMIN} storeId="s1" onLogout={onLogout} />)
    await user.click(await screen.findByRole('button', { name: 'Cấp mật khẩu tạm' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Cấp mật khẩu tạm' })).getByRole('button', { name: 'Cấp mật khẩu tạm' }))
    expect(await screen.findByLabelText('Mật khẩu tạm')).toHaveTextContent('Tam#8899')
    expect(screen.getByText(/đã gửi email cho chủ quán/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Phiên đăng nhập' }))
    const dlg = screen.getByRole('dialog', { name: 'Phiên đăng nhập' })
    expect(await within(dlg).findByText('Chrome · macOS')).toBeInTheDocument()
    expect(dlg).toHaveTextContent('Đang hoạt động')
  })

  it('quán không tồn tại → báo lỗi', async () => {
    server.use(http.get('/api/v1/stores/s1/overview', () => HttpResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'x' } }, { status: 404 })))
    const { onLogout } = setup()
    render(<StoreDetail user={ADMIN} storeId="s1" onLogout={onLogout} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Không tìm thấy quán.')
  })
})

describe('AuditLogs', () => {
  it('bảng nhật ký với nhãn tiếng Việt, trước → sau, lý do; lọc theo loại thao tác gửi action', async () => {
    const calls: URLSearchParams[] = []
    server.use(
      http.get('/api/v1/admin/audit-logs', ({ request }) => {
        const qs = new URL(request.url).searchParams
        calls.push(qs)
        const items = qs.get('action') === 'STORE_LOCK' ? [log('1', 'STORE_LOCK', { reason: 'Vi phạm', before: { status: 'ACTIVE' }, after: { status: 'LOCKED' } })] : [log('1', 'STORE_LOCK', { reason: 'Vi phạm', before: { status: 'ACTIVE' }, after: { status: 'LOCKED' } }), log('2', 'SECURITY_POLICY_UPDATE', { entityType: 'Setting', entityLabel: 'Chính sách bảo mật' })]
        return ok(items, { page: 1, limit: 20, total: items.length, actions: ['SECURITY_POLICY_UPDATE', 'STORE_LOCK'] })
      }),
    )
    const { user, onLogout } = setup()
    render(<AuditLogs user={ADMIN} onLogout={onLogout} />)
    const rows = within(await screen.findByRole('table')).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('Khoá quán')
    expect(rows[1]).toHaveTextContent('Trạng thái: Đang hoạt động → Đang khoá')
    expect(rows[1]).toHaveTextContent('Lý do: Vi phạm')
    expect(rows[2]).toHaveTextContent('Đổi chính sách bảo mật')
    await user.selectOptions(screen.getByLabelText('Loại thao tác'), 'STORE_LOCK')
    await vi.waitFor(() => expect(calls.at(-1)?.get('action')).toBe('STORE_LOCK'))
    expect(await screen.findByText('1 thao tác')).toBeInTheDocument()
  })
})

describe('SecuritySettings', () => {
  it('bật đăng nhập 2 lớp cho chủ quán', async () => {
    let body: unknown = null
    server.use(
      http.get('/api/v1/users/security-policy', () => ok({ bossTwoFactorRequired: false })),
      http.patch('/api/v1/users/security-policy', async ({ request }) => {
        body = await request.json()
        return ok({ bossTwoFactorRequired: true }, { changed: true })
      }),
    )
    const { user, onLogout } = setup()
    render(<SecuritySettings user={ADMIN} onLogout={onLogout} />)
    const sw = await screen.findByRole('switch', { name: 'Đăng nhập 2 lớp cho chủ quán' })
    expect(sw).toHaveAttribute('aria-checked', 'false')
    await user.click(sw)
    expect(await screen.findByRole('status')).toHaveTextContent('Đã bật đăng nhập 2 lớp')
    expect(sw).toHaveAttribute('aria-checked', 'true')
    expect(body).toEqual({ bossTwoFactorRequired: true })
  })
})

describe('Đổi mật khẩu (menu tài khoản)', () => {
  it('kiểm tra quy tắc, sai mật khẩu hiện tại hiện tại ô; thành công lưu token mới', async () => {
    let attempt = 0
    server.use(
      http.get('/api/v1/users/security-policy', () => ok({ bossTwoFactorRequired: false })),
      http.post('/api/v1/me/password', () => {
        attempt += 1
        if (attempt === 1)
          return HttpResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'x', details: [{ field: 'body.currentPassword', message: 'Mật khẩu hiện tại không đúng' }] } }, { status: 400 })
        return ok({ tokenType: 'Bearer', accessToken: 'new-a', refreshToken: 'new-r', expiresIn: 7200, refreshExpiresAt: '2027-01-01T00:00:00.000Z', user: { id: 'a1' } })
      }),
    )
    const { user, onLogout } = setup()
    localStorage.setItem('refreshToken', 'old-r')
    render(<SecuritySettings user={ADMIN} onLogout={onLogout} />)
    await user.click(screen.getByRole('button', { name: 'Tài khoản Quản trị viên' }))
    await user.click(screen.getByRole('menuitem', { name: 'Đổi mật khẩu' }))
    const dlg = screen.getByRole('dialog', { name: 'Đổi mật khẩu' })
    await user.type(within(dlg).getByLabelText('Mật khẩu hiện tại'), 'Cu@12345')
    await user.type(within(dlg).getByLabelText('Mật khẩu mới'), 'yeu')
    await user.type(within(dlg).getByLabelText('Nhập lại mật khẩu mới'), 'yeu')
    await user.click(within(dlg).getByRole('button', { name: 'Đổi mật khẩu' }))
    expect(within(dlg).getByText(/Mật khẩu mới chưa đạt/)).toBeInTheDocument()
    await user.clear(within(dlg).getByLabelText('Mật khẩu mới'))
    await user.type(within(dlg).getByLabelText('Mật khẩu mới'), 'Moi@12345')
    await user.clear(within(dlg).getByLabelText('Nhập lại mật khẩu mới'))
    await user.type(within(dlg).getByLabelText('Nhập lại mật khẩu mới'), 'Moi@12345')
    await user.click(within(dlg).getByRole('button', { name: 'Đổi mật khẩu' }))
    expect(await within(dlg).findByText('Mật khẩu hiện tại không đúng')).toBeInTheDocument()
    await user.click(within(dlg).getByRole('button', { name: 'Đổi mật khẩu' }))
    expect(await screen.findByText('Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.')).toBeInTheDocument()
    expect(localStorage.getItem('accessToken')).toBe('new-a')
  })
})
