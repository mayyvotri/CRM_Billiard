import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import NotificationCenter from './NotificationCenter'
import { fmtDate } from './format'

const DASHBOARD_URL = '/api/v1/me/dashboard'
const LIST_URL = '/api/v1/notifications'
const READ_URL = '/api/v1/notifications/:id/read'
const READ_ALL_URL = '/api/v1/notifications/read-all'
const STAR_URL = '/api/v1/notifications/:id/star'

const customer = {
  id: 'c1',
  customerCode: 'KH000001',
  fullName: 'Nguyễn Văn Minh',
  phone: '0987654321',
  customerTier: 'MEMBER',
  pointBalance: 1250,
  totalPointsEarned: 1450,
  totalPointsSpent: 200,
  totalSpent: 3500000,
  totalVisits: 12,
  status: 'ACTIVE',
}

// components.schemas.Notification (docs-api/notifications.yaml)
const nt = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'POINT_EARN',
  title: 'Cộng điểm thành công',
  message: 'Bạn được cộng 265 điểm từ hóa đơn HD-2026-1121.',
  referenceType: 'POINT_TRANSACTION',
  referenceId: null,
  referenceCode: null,
  isRead: false,
  readAt: null,
  isStarred: false,
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  ...extra,
})
const earn = nt('n1')
const redeem = nt('n2', {
  type: 'POINT_SPEND',
  title: 'Đổi quà thành công',
  message: 'Bạn đã đổi "01 Giờ chơi Pocket" với 450 điểm. Mã nhận quà RED-2026-00001.',
  referenceType: 'REWARD_REDEMPTION',
  referenceCode: 'RED-2026-00001',
})
const oldVoucher = nt('n3', {
  type: 'VOUCHER',
  title: 'Nhận voucher thành công',
  referenceType: 'CUSTOMER_VOUCHER',
  isRead: true,
  readAt: '2025-05-18T10:00:00.000Z',
  isStarred: true,
  createdAt: '2025-05-18T09:30:00.000Z', // 16:30 18/05/2025 giờ VN
})
const system = nt('n4', { type: 'SYSTEM', title: 'Bảo trì hệ thống', referenceType: null, isRead: true })

type Counts = { all: number; unread: number; starred: number }
const listBody = (data: unknown[], { counts = { all: 3, unread: 2, starred: 1 } as Counts, total = data.length, page = 1 } = {}) => ({
  success: true,
  data,
  meta: { page, limit: 20, total, counts },
})
const apiError = (status: number, code: string) =>
  HttpResponse.json({ success: false, error: { code, message: code } }, { status })

// Trang chỉ ghi lại query của các lần tải danh sách trang (limit=20); chuông (limit=5) trả rỗng
function useList(handler: (qs: URLSearchParams) => Response | ReturnType<typeof HttpResponse.json>) {
  const calls: URLSearchParams[] = []
  server.use(
    http.get(DASHBOARD_URL, () => HttpResponse.json({ success: true, data: { customer, recentTransactions: [] } })),
    http.get(LIST_URL, ({ request }) => {
      const qs = new URL(request.url).searchParams
      if (qs.get('limit') === '5') return HttpResponse.json(listBody([], { counts: { all: 0, unread: 0, starred: 0 } }))
      calls.push(qs)
      return handler(qs)
    }),
  )
  return calls
}

function renderCenter() {
  localStorage.setItem('accessToken', 'token-khach')
  const onNavigate = vi.fn()
  const onLogout = vi.fn()
  const user = userEvent.setup()
  render(<NotificationCenter onNavigate={onNavigate} onLogout={onLogout} />)
  return { onNavigate, onLogout, user }
}

const card = (title: string) => screen.getByRole('listitem', { name: title })

describe('NotificationCenter (M14 Trung tâm thông báo)', () => {
  it('hiển thị tiêu đề, tab có số đếm, pill nhóm, feed chia "Hôm nay" / "Trước đó", tóm tắt', async () => {
    useList(() => HttpResponse.json(listBody([redeem, earn, oldVoucher])))
    renderCenter()
    expect(screen.getByRole('heading', { level: 1, name: 'Trung Tâm Thông Báo' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: `Hôm nay - ${fmtDate(new Date())}` })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Trước đó' })).toBeInTheDocument()
    expect(screen.getByText('2 chưa đọc')).toBeInTheDocument()

    const tabs = screen.getByRole('tablist', { name: 'Trạng thái thông báo' })
    expect(within(tabs).getByRole('tab', { name: 'Tất cả (3)' })).toHaveAttribute('aria-selected', 'true')
    expect(within(tabs).getByRole('tab', { name: 'Chưa đọc 2' })).toBeInTheDocument()
    expect(within(tabs).getByRole('tab', { name: 'Đã gắn sao (1)' })).toBeInTheDocument()

    const pills = screen.getByRole('group', { name: 'Nhóm thông báo' })
    expect(within(pills).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Tất cả danh mục',
      'Cộng điểm',
      'Trừ / Đổi điểm',
      'Voucher & Khuyến mãi',
      'Sắp hết hạn',
      'Chiến dịch mới',
    ])
    // Không có phần chỉ dành cho Boss
    expect(screen.queryByText(/Cảnh báo Boss/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Duyệt/ })).not.toBeInTheDocument()

    const r = card('Đổi quà thành công')
    expect(r).toHaveTextContent('Trừ / Đổi điểm')
    expect(r).toHaveTextContent('RED-2026-00001')
    expect(r).toHaveTextContent('Chưa đọc')
    expect(r).toHaveTextContent('1 phút trước')
    expect(within(r).getByRole('button', { name: 'Gắn sao' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(r).getByRole('button', { name: 'Đánh dấu đã đọc' })).toBeInTheDocument()

    const v = card('Nhận voucher thành công')
    expect(v).toHaveTextContent('18/05/2025 · 16:30')
    expect(v).not.toHaveTextContent('Chưa đọc')
    expect(within(v).getByRole('button', { name: 'Bỏ gắn sao' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(v).queryByRole('button', { name: 'Đánh dấu đã đọc' })).not.toBeInTheDocument()

    const summary = screen.getByRole('heading', { name: 'Tóm tắt thông báo' }).parentElement as HTMLElement
    expect(summary).toHaveTextContent(/3\s*Tổng số/)
    expect(summary).toHaveTextContent(/2\s*Chưa đọc/)
    expect(screen.getByRole('banner')).toHaveTextContent('Nguyễn Văn Minh')
  })

  it('đổi tab, chọn nhóm, tìm kiếm (debounce), phân trang → gửi đúng query', async () => {
    const calls = useList((qs) =>
      HttpResponse.json(listBody([earn], { total: 45, page: Number(qs.get('page') ?? 1), counts: { all: 45, unread: 1, starred: 0 } })),
    )
    const { user } = renderCenter()
    await screen.findByText('Cộng điểm thành công')
    expect(calls[0].get('tab')).toBe('all')
    expect(calls[0].get('limit')).toBe('20')

    await user.click(screen.getByRole('tab', { name: /Chưa đọc/ }))
    await waitFor(() => expect(calls.at(-1)?.get('tab')).toBe('unread'))

    const pills = screen.getByRole('group', { name: 'Nhóm thông báo' })
    await user.click(within(pills).getByRole('button', { name: 'Voucher & Khuyến mãi' }))
    await waitFor(() => expect(calls.at(-1)?.get('type')).toBe('VOUCHER'))
    expect(within(pills).getByRole('button', { name: 'Voucher & Khuyến mãi' })).toHaveAttribute('aria-pressed', 'true')

    await user.type(screen.getByRole('searchbox', { name: 'Tìm thông báo' }), ' RED-2026 ')
    await waitFor(() => expect(calls.at(-1)?.get('q')).toBe('RED-2026'))
    expect(calls.filter((c) => c.get('q') === 'R')).toHaveLength(0) // debounce: không gọi theo từng phím

    await screen.findByText('Cộng điểm thành công')
    await user.click(screen.getByRole('button', { name: 'Trang sau' }))
    await waitFor(() => expect(calls.at(-1)?.get('page')).toBe('2'))
    expect(await screen.findByText('Trang 2/3')).toBeInTheDocument()

    // Bấm lại pill đang chọn → bỏ lọc nhóm
    await user.click(within(pills).getByRole('button', { name: 'Voucher & Khuyến mãi' }))
    await waitFor(() => expect(calls.at(-1)?.has('type')).toBe(false))
    expect(calls.at(-1)?.get('page')).toBe('1')
  })

  it('gắn sao → PATCH {starred:true} rồi tải lại', async () => {
    let starred = false
    useList(() => HttpResponse.json(listBody([{ ...earn, isStarred: starred }])))
    let body: unknown = null
    server.use(
      http.patch(STAR_URL, async ({ request, params }) => {
        body = await request.json()
        expect(params.id).toBe('n1')
        starred = true
        return HttpResponse.json({ success: true, data: { ...earn, isStarred: true } })
      }),
    )
    const { user } = renderCenter()
    await screen.findByText('Cộng điểm thành công')
    await user.click(within(card('Cộng điểm thành công')).getByRole('button', { name: 'Gắn sao' }))
    expect(body).toEqual({ starred: true })
    expect(await within(card('Cộng điểm thành công')).findByRole('button', { name: 'Bỏ gắn sao' })).toBeInTheDocument()
  })

  it('"Đánh dấu đã đọc" → PATCH read, không chuyển màn', async () => {
    let read = false
    useList(() => HttpResponse.json(listBody([{ ...earn, isRead: read }])))
    const ids: string[] = []
    server.use(
      http.patch(READ_URL, ({ params }) => {
        ids.push(String(params.id))
        read = true
        return HttpResponse.json({ success: true, data: { ...earn, isRead: true } })
      }),
    )
    const { user, onNavigate } = renderCenter()
    await screen.findByText('Cộng điểm thành công')
    await user.click(screen.getByRole('button', { name: 'Đánh dấu đã đọc' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Đánh dấu đã đọc' })).not.toBeInTheDocument())
    expect(ids).toEqual(['n1'])
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('"Xem chi tiết": chưa đọc → PATCH rồi mở màn; đã đọc → mở luôn; SYSTEM không có nút', async () => {
    useList(() => HttpResponse.json(listBody([redeem, oldVoucher, system])))
    let patchCalls = 0
    server.use(
      http.patch(READ_URL, () => {
        patchCalls += 1
        return HttpResponse.json({ success: true, data: { ...redeem, isRead: true } })
      }),
    )
    const { user, onNavigate } = renderCenter()
    await screen.findByText('Đổi quà thành công')
    await user.click(within(card('Đổi quà thành công')).getByRole('button', { name: 'Xem chi tiết' }))
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('rewards'))
    expect(patchCalls).toBe(1)

    await user.click(within(card('Nhận voucher thành công')).getByRole('button', { name: 'Xem chi tiết' }))
    expect(onNavigate).toHaveBeenLastCalledWith('vouchers')
    expect(patchCalls).toBe(1)
    expect(within(card('Bảo trì hệ thống')).queryByRole('button', { name: 'Xem chi tiết' })).not.toBeInTheDocument()
  })

  it('"Đọc tất cả" → PATCH read-all; hết chưa đọc → khoá nút + "Không còn thông báo tồn đọng!"', async () => {
    let unread = 2
    useList(() =>
      HttpResponse.json(
        listBody(unread ? [earn, redeem] : [{ ...earn, isRead: true }, { ...redeem, isRead: true }], {
          counts: { all: 2, unread, starred: 0 },
        }),
      ),
    )
    server.use(
      http.patch(READ_ALL_URL, () => {
        unread = 0
        return HttpResponse.json({ success: true, data: { updated: 2, unread: 0 } })
      }),
    )
    const { user } = renderCenter()
    await screen.findByText('Cộng điểm thành công')
    expect(screen.queryByText('Không còn thông báo tồn đọng!')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Đọc tất cả' }))
    expect(await screen.findByText('Không còn thông báo tồn đọng!')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Đọc tất cả' })).toBeDisabled()
  })

  it('chưa có thông báo → "Chưa có thông báo nào"; lọc không ra → "Không có thông báo phù hợp"', async () => {
    useList((qs) =>
      HttpResponse.json(
        listBody([], { counts: qs.get('tab') === 'starred' ? { all: 4, unread: 0, starred: 0 } : { all: 0, unread: 0, starred: 0 } }),
      ),
    )
    const { user } = renderCenter()
    expect(await screen.findByText('Chưa có thông báo nào')).toBeInTheDocument()
    expect(screen.queryByText('Không còn thông báo tồn đọng!')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Đã gắn sao/ }))
    expect(await screen.findByText('Không có thông báo phù hợp')).toBeInTheDocument()
  })

  it('lỗi tải danh sách (500 / mất mạng) → banner + Thử lại', async () => {
    let mode: 'server' | 'network' | 'ok' = 'server'
    useList(() => (mode === 'server' ? apiError(500, 'INTERNAL_ERROR') : mode === 'network' ? HttpResponse.error() : HttpResponse.json(listBody([earn]))))
    const { user } = renderCenter()
    const section = screen.getByRole('region', { name: 'Danh sách thông báo' })
    expect(await within(section).findByRole('alert')).toHaveTextContent('Có lỗi xảy ra, vui lòng thử lại.')
    mode = 'network'
    await user.click(within(section).getByRole('button', { name: 'Thử lại' }))
    expect(await within(section).findByText(/Không kết nối được máy chủ/)).toBeInTheDocument()
    mode = 'ok'
    await user.click(within(section).getByRole('button', { name: 'Thử lại' }))
    expect(await within(section).findByText('Cộng điểm thành công')).toBeInTheDocument()
  })

  it('gắn sao lỗi 404 → banner lỗi; 400 VALIDATION_ERROR khi lọc → thông báo bộ lọc', async () => {
    useList((qs) => (qs.get('tab') === 'unread' ? apiError(400, 'VALIDATION_ERROR') : HttpResponse.json(listBody([earn]))))
    server.use(http.patch(STAR_URL, () => apiError(404, 'NOT_FOUND')))
    const { user } = renderCenter()
    await screen.findByText('Cộng điểm thành công')
    await user.click(screen.getByRole('button', { name: 'Gắn sao' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/Không tìm thấy/)

    await user.click(screen.getByRole('tab', { name: /Chưa đọc/ }))
    expect(await screen.findByText('Bộ lọc không hợp lệ, vui lòng chọn lại.')).toBeInTheDocument()
  })

  it('hết phiên (401) → xoá token, về đăng nhập', async () => {
    useList(() => apiError(401, 'UNAUTHENTICATED'))
    const { onLogout } = renderCenter()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('hồ sơ khách lỗi 403 → banner; Thử lại tải lại hồ sơ', async () => {
    let fail = true
    useList(() => HttpResponse.json(listBody([earn])))
    server.use(
      http.get(DASHBOARD_URL, () =>
        fail ? apiError(403, 'FORBIDDEN') : HttpResponse.json({ success: true, data: { customer, recentTransactions: [] } }),
      ),
    )
    const { user } = renderCenter()
    expect(await screen.findByText('Trang này chỉ dành cho khách hàng.')).toBeInTheDocument()
    fail = false
    await user.click(screen.getAllByRole('button', { name: 'Thử lại' })[0])
    expect(await within(screen.getByRole('banner')).findByText('Nguyễn Văn Minh')).toBeInTheDocument()
  })

  it('đánh dấu đọc trên trang → chuông tải lại (đồng bộ số chưa đọc)', async () => {
    let read = false
    let bellCalls = 0
    server.use(
      http.get(DASHBOARD_URL, () => HttpResponse.json({ success: true, data: { customer, recentTransactions: [] } })),
      http.get(LIST_URL, ({ request }) => {
        const counts = { all: 1, unread: read ? 0 : 1, starred: 0 }
        if (new URL(request.url).searchParams.get('limit') === '5') {
          bellCalls += 1
          return HttpResponse.json(listBody([], { counts }))
        }
        return HttpResponse.json(listBody([{ ...earn, isRead: read }], { counts }))
      }),
      http.patch(READ_URL, () => {
        read = true
        return HttpResponse.json({ success: true, data: { ...earn, isRead: true } })
      }),
    )
    const { user } = renderCenter()
    expect(await screen.findByRole('button', { name: 'Thông báo, 1 chưa đọc' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Đánh dấu đã đọc' }))
    expect(await screen.findByRole('button', { name: 'Thông báo' })).toBeInTheDocument()
    expect(bellCalls).toBeGreaterThanOrEqual(2)
  })
})
