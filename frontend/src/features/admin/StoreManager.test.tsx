import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import StoreManager from './StoreManager'

const ADMIN = { fullName: 'Quản trị viên', role: 'ADMIN' }
const store = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  code: `CH00${id}`,
  name: `Điểm Hẹn ${id}`,
  address: 'Q.1, TP.HCM',
  phone: null,
  status: 'ACTIVE',
  lockReason: null,
  lockedAt: null,
  owner: { id: `o${id}`, fullName: `Chủ ${id}`, email: `owner${id}@gmail.com`, phone: '0900000200', status: 'ACTIVE', lastLoginAt: null, mustChangePassword: false },
  stats: { customers: 12, staff: 3, revenueThisMonth: 1500000, invoicesThisMonth: 8 },
  createdAt: '2026-12-01T00:00:00.000Z',
  ...extra,
})
const ok = (data: unknown, meta: unknown = { page: 1, limit: 100, total: 2, summary: { total: 2, active: 1, locked: 1 } }) => HttpResponse.json({ success: true, data, meta })

function renderPage() {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  render(<StoreManager user={ADMIN} onLogout={onLogout} />)
  return { user: userEvent.setup(), onLogout }
}

describe('StoreManager (Admin quản lý quán)', () => {
  it('danh sách quán: chủ quán, số liệu tổng hợp, trạng thái; menu chỉ có mục quản lý quán', async () => {
    server.use(http.get('/api/v1/stores', () => ok([store('1'), store('2', { status: 'LOCKED', lockReason: 'Tạm ngưng sửa chữa' })])))
    renderPage()
    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('Điểm Hẹn 1')
    expect(rows[1]).toHaveTextContent('owner1@gmail.com')
    expect(rows[1]).toHaveTextContent('1.500.000 đ')
    expect(rows[2]).toHaveTextContent('Đang khoá')
    expect(rows[2]).toHaveTextContent('Tạm ngưng sửa chữa')
    expect(within(rows[2]).getByRole('button', { name: 'Mở khoá Điểm Hẹn 2' })).toBeInTheDocument()
    const nav = screen.getByRole('complementary', { name: 'Menu quản trị' })
    expect(within(nav).getByRole('button', { name: 'Quản lý quán & Chủ quán' })).toBeInTheDocument()
    expect(within(nav).queryByRole('button', { name: 'Danh sách hội viên' })).not.toBeInTheDocument()
  })

  it('mở quán mới không nhập mật khẩu → hiện mật khẩu tạm 1 lần, tải lại danh sách', async () => {
    let body: unknown = null
    let calls = 0
    server.use(
      http.get('/api/v1/stores', () => {
        calls += 1
        return ok(calls > 1 ? [store('1'), store('3', { name: 'Điểm Hẹn Q7' })] : [store('1')])
      }),
      http.post('/api/v1/stores', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ success: true, data: { store: store('3', { name: 'Điểm Hẹn Q7' }), tempPassword: 'Tam@12345' } }, { status: 201 })
      }),
    )
    const { user } = renderPage()
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Mở quán mới' }))
    const dlg = screen.getByRole('dialog', { name: 'Mở quán mới' })
    await user.click(within(dlg).getByRole('button', { name: 'Mở quán' }))
    expect(within(dlg).getByText('Tên quán tối thiểu 2 ký tự')).toBeInTheDocument()
    await user.type(within(dlg).getByLabelText(/^Tên quán/), 'Điểm Hẹn Q7')
    await user.type(within(dlg).getByLabelText(/^Họ tên chủ quán/), 'Nguyễn Chủ')
    await user.type(within(dlg).getByLabelText(/^Email đăng nhập/), 'chu.q7@gmail.com')
    await user.type(within(dlg).getByLabelText(/^SĐT chủ quán/), '0911222333')
    await user.click(within(dlg).getByRole('button', { name: 'Mở quán' }))
    const done = await screen.findByRole('dialog', { name: 'Đã mở quán' })
    expect(within(done).getByLabelText('Mật khẩu tạm')).toHaveTextContent('Tam@12345')
    expect(body).toEqual({ name: 'Điểm Hẹn Q7', owner: { fullName: 'Nguyễn Chủ', email: 'chu.q7@gmail.com', phone: '0911222333' } })
    await user.click(within(done).getByRole('button', { name: 'Tôi đã lưu mật khẩu' }))
    expect(await screen.findByText('Điểm Hẹn Q7')).toBeInTheDocument()
  })

  it('khoá quán bắt buộc lý do; gửi PATCH status LOCKED rồi báo số phiên bị đăng xuất', async () => {
    let body: unknown = null
    server.use(
      http.get('/api/v1/stores', () => ok([store('1')])),
      http.patch('/api/v1/stores/1/status', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ success: true, data: store('1', { status: 'LOCKED' }), meta: { changed: true, revokedSessions: 4 } })
      }),
    )
    const { user } = renderPage()
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Khoá Điểm Hẹn 1' }))
    const dlg = screen.getByRole('dialog', { name: 'Khoá quán' })
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận khoá' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Vui lòng nhập lý do khoá quán')
    await user.type(within(dlg).getByLabelText(/Lý do khoá/), 'Vi phạm hợp đồng')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận khoá' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đăng xuất 4 phiên')
    expect(body).toEqual({ status: 'LOCKED', reason: 'Vi phạm hợp đồng' })
  })

  it('hết phiên (401) → đăng xuất', async () => {
    server.use(http.get('/api/v1/stores', () => HttpResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 })))
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
