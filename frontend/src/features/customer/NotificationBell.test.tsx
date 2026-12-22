import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { setRealtimeForTest } from '../../realtime/socket'
import NotificationBell, { POLL_MS } from './NotificationBell'
import { emitNotificationsChanged } from './format'

const LIST_URL = '/api/v1/notifications'
const READ_URL = '/api/v1/notifications/:id/read'
const READ_ALL_URL = '/api/v1/notifications/read-all'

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
  createdAt: new Date(Date.now() - 15 * 60_000).toISOString(),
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
const voucher = nt('n3', {
  type: 'VOUCHER',
  title: 'Nhận voucher thành công',
  referenceType: 'CUSTOMER_VOUCHER',
  isRead: true,
  readAt: '2026-11-21T10:05:00.000Z',
  createdAt: '2025-05-18T09:30:00.000Z', // 16:30 18/05/2025 giờ VN
})
const system = nt('n4', { type: 'SYSTEM', title: 'Bảo trì hệ thống', referenceType: null })

const listBody = (data: unknown[], counts = { all: 18, unread: 3, starred: 2 }) => ({
  success: true,
  data,
  meta: { page: 1, limit: 5, total: data.length, counts },
})

// Ghi lại query của mỗi lần tải danh sách
function useList(data: unknown[] = [earn, redeem, voucher], counts?: { all: number; unread: number; starred: number }) {
  const calls: URLSearchParams[] = []
  server.use(
    http.get(LIST_URL, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.push(qs)
      if (qs.get('tab') === 'unread') return HttpResponse.json(listBody(data.filter((n) => !(n as { isRead: boolean }).isRead), counts))
      return HttpResponse.json(listBody(data, counts))
    }),
  )
  return calls
}

function renderBell() {
  localStorage.setItem('accessToken', 'token-khach')
  const onNavigate = vi.fn()
  const user = userEvent.setup()
  render(
    <div>
      <NotificationBell onNavigate={onNavigate} />
      <p>Vùng ngoài</p>
    </div>,
  )
  return { onNavigate, user }
}

const openDropdown = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: /^Thông báo/ }))
  return screen.findByRole('dialog', { name: 'Thông báo' })
}

describe('NotificationBell (M14 chuông + dropdown)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('hiện số chưa đọc trên chuông; gọi API kèm Bearer token, limit=5', async () => {
    let auth = ''
    server.use(
      http.get(LIST_URL, ({ request }) => {
        auth = request.headers.get('Authorization') ?? ''
        expect(new URL(request.url).searchParams.get('limit')).toBe('5')
        return HttpResponse.json(listBody([earn]))
      }),
    )
    renderBell()
    const bell = await screen.findByRole('button', { name: 'Thông báo, 3 chưa đọc' })
    expect(bell).toHaveTextContent('3')
    expect(bell).toHaveAttribute('aria-expanded', 'false')
    expect(auth).toBe('Bearer token-khach')
  })

  it('không có thông báo mới → không hiện số; dropdown trống "Chưa có thông báo nào."', async () => {
    useList([], { all: 0, unread: 0, starred: 0 })
    const { user } = renderBell()
    const dialog = await openDropdown(user)
    expect(screen.getByRole('button', { name: 'Thông báo' })).not.toHaveTextContent(/\d/)
    expect(await within(dialog).findByText('Chưa có thông báo nào.')).toBeInTheDocument()
    expect(within(dialog).queryByText(/mới$/)).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Đọc hết' })).toBeDisabled()
  })

  it('mở dropdown: tiêu đề "N mới", tab Tất cả (N), danh sách xem nhanh, footer tự cập nhật 30s', async () => {
    useList()
    const { user } = renderBell()
    const dialog = await openDropdown(user)
    expect(screen.getByRole('button', { name: /^Thông báo/ })).toHaveAttribute('aria-expanded', 'true')
    expect(within(dialog).getByText('3 mới')).toBeInTheDocument()
    expect(within(dialog).getByRole('tab', { name: 'Tất cả (18)' })).toHaveAttribute('aria-selected', 'true')
    const items = await within(dialog).findAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('Cộng điểm thành công')
    expect(items[0]).toHaveTextContent('15 phút trước')
    expect(items[0]).toHaveTextContent('Chưa đọc')
    expect(items[2]).toHaveTextContent('18/05/2025 · 16:30')
    expect(items[2]).not.toHaveTextContent('Chưa đọc')
    expect(within(dialog).getByText('Cập nhật tự động mỗi 30s')).toBeInTheDocument()
  })

  it('tab "Chưa đọc" gửi tab=unread; đọc hết thì báo "Bạn đã đọc hết thông báo."', async () => {
    const calls = useList([voucher], { all: 1, unread: 0, starred: 0 })
    const { user } = renderBell()
    const dialog = await openDropdown(user)
    await user.click(within(dialog).getByRole('tab', { name: 'Chưa đọc' }))
    expect(await within(dialog).findByText('Bạn đã đọc hết thông báo.')).toBeInTheDocument()
    expect(calls.at(-1)?.get('tab')).toBe('unread')
  })

  it('bấm thông báo chưa đọc → PATCH đã đọc rồi mở màn liên quan, đóng dropdown', async () => {
    useList()
    const patched: string[] = []
    server.use(
      http.patch(READ_URL, ({ params }) => {
        patched.push(String(params.id))
        return HttpResponse.json({ success: true, data: { ...redeem, isRead: true } })
      }),
    )
    const { user, onNavigate } = renderBell()
    const dialog = await openDropdown(user)
    await user.click(await within(dialog).findByRole('button', { name: /Đổi quà thành công/ }))
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('rewards'))
    expect(patched).toEqual(['n2'])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('thông báo đã đọc → không gọi PATCH; điểm → Ví điểm, voucher → Săn Voucher', async () => {
    useList()
    let patchCalls = 0
    server.use(
      http.patch(READ_URL, () => {
        patchCalls += 1
        return HttpResponse.json({ success: true, data: { ...earn, isRead: true } })
      }),
    )
    const { user, onNavigate } = renderBell()
    let dialog = await openDropdown(user)
    await user.click(await within(dialog).findByRole('button', { name: /Nhận voucher thành công/ }))
    expect(onNavigate).toHaveBeenLastCalledWith('vouchers')
    expect(patchCalls).toBe(0)

    dialog = await openDropdown(user)
    await user.click(await within(dialog).findByRole('button', { name: /Cộng điểm thành công/ }))
    await waitFor(() => expect(onNavigate).toHaveBeenLastCalledWith('wallet'))
    expect(patchCalls).toBe(1)
  })

  it('thông báo không có màn liên quan (SYSTEM) → chỉ đánh dấu đọc, dropdown vẫn mở', async () => {
    useList([system], { all: 1, unread: 1, starred: 0 })
    server.use(http.patch(READ_URL, () => HttpResponse.json({ success: true, data: { ...system, isRead: true } })))
    const { user, onNavigate } = renderBell()
    const dialog = await openDropdown(user)
    await user.click(await within(dialog).findByRole('button', { name: /Bảo trì hệ thống/ }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('"Đọc hết" → PATCH read-all rồi tải lại (số trên chuông về 0)', async () => {
    let unread = 3
    server.use(
      http.get(LIST_URL, () => HttpResponse.json(listBody([earn], { all: 18, unread, starred: 2 }))),
      http.patch(READ_ALL_URL, () => {
        unread = 0
        return HttpResponse.json({ success: true, data: { updated: 3, unread: 0 } })
      }),
    )
    const { user } = renderBell()
    const dialog = await openDropdown(user)
    await user.click(within(dialog).getByRole('button', { name: 'Đọc hết' }))
    expect(await screen.findByRole('button', { name: 'Thông báo' })).toBeInTheDocument()
    expect(within(dialog).queryByText('3 mới')).not.toBeInTheDocument()
  })

  it('"Xem tất cả thông báo" → mở Trung tâm thông báo', async () => {
    useList()
    const { user, onNavigate } = renderBell()
    const dialog = await openDropdown(user)
    await user.click(within(dialog).getByRole('button', { name: 'Xem tất cả thông báo' }))
    expect(onNavigate).toHaveBeenCalledWith('notifications')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('đóng bằng Esc (trả focus về chuông), nút X, hoặc bấm ra ngoài', async () => {
    useList()
    const { user } = renderBell()
    await openDropdown(user)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Thông báo/ })).toHaveFocus()

    let dialog = await openDropdown(user)
    await user.click(within(dialog).getByRole('button', { name: 'Đóng thông báo' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    dialog = await openDropdown(user)
    await user.click(screen.getByText('Vùng ngoài'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('lỗi tải (500 / mất mạng) → banner + "Thử lại"', async () => {
    let fail: 'server' | 'network' | null = 'server'
    server.use(
      http.get(LIST_URL, () => {
        if (fail === 'server') return HttpResponse.json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'x' } }, { status: 500 })
        if (fail === 'network') return HttpResponse.error()
        return HttpResponse.json(listBody([earn]))
      }),
    )
    const { user } = renderBell()
    const dialog = await openDropdown(user)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Có lỗi xảy ra, vui lòng thử lại.')
    fail = 'network'
    await user.click(within(dialog).getByRole('button', { name: 'Thử lại' }))
    expect(await within(dialog).findByText(/Không kết nối được máy chủ/)).toBeInTheDocument()
    fail = null
    await user.click(within(dialog).getByRole('button', { name: 'Thử lại' }))
    expect(await within(dialog).findByText('Cộng điểm thành công')).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('đánh dấu đọc lỗi 404 → báo lỗi, không chuyển màn', async () => {
    useList()
    server.use(
      http.patch(READ_URL, () =>
        HttpResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'Không tìm thấy thông báo' } }, { status: 404 }),
      ),
    )
    const { user, onNavigate } = renderBell()
    const dialog = await openDropdown(user)
    await user.click(await within(dialog).findByRole('button', { name: /Đổi quà thành công/ }))
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('tự tải lại mỗi 30 giây và khi nơi khác báo thay đổi', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const calls = useList()
    renderBell()
    await screen.findByRole('button', { name: 'Thông báo, 3 chưa đọc' })
    expect(calls).toHaveLength(1)
    await act(async () => {
      vi.advanceTimersByTime(POLL_MS)
    })
    await waitFor(() => expect(calls).toHaveLength(2))
    act(() => emitNotificationsChanged())
    await waitFor(() => expect(calls).toHaveLength(3))
  })

  it('có thông báo mới khi tự tải lại → chuông lắc, dòng mới đẩy vào đầu; bấm dòng thì chấm chưa đọc tắt ngay', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let data = [voucher]
    let counts = { all: 1, unread: 0, starred: 0 }
    server.use(http.get(LIST_URL, () => HttpResponse.json(listBody(data, counts))))
    server.use(http.patch(READ_URL, () => HttpResponse.json({ success: true, data: { ...system, isRead: true } })))
    const { user } = renderBell()
    const dialog = await openDropdown(user)
    await within(dialog).findByText('Nhận voucher thành công')
    data = [system, voucher]
    counts = { all: 2, unread: 1, starred: 0 }
    await act(async () => {
      vi.advanceTimersByTime(POLL_MS)
    })
    const bell = await screen.findByRole('button', { name: 'Thông báo, 1 chưa đọc' })
    expect(bell).toHaveClass('ring')
    const row = await within(dialog).findByRole('button', { name: /Bảo trì hệ thống/ })
    expect(row.closest('li')).toHaveClass('new')
    expect(row).not.toHaveClass('read')
    await user.click(row)
    expect(row).toHaveClass('read')
  })

  it('realtime: máy chủ đẩy "notification:new" → tải lại ngay, chuông hiện số mới; có realtime thì không hỏi lặp 30 giây', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const handlers = new Map<string, Set<(d: unknown) => void>>()
    const fake = {
      connected: true,
      on: (e: string, fn: (d: never) => void) => handlers.set(e, (handlers.get(e) ?? new Set()).add(fn as (d: unknown) => void)),
      off: (e: string, fn: (d: never) => void) => handlers.get(e)?.delete(fn as (d: unknown) => void),
    }
    setRealtimeForTest(fake)
    try {
      let counts = { all: 1, unread: 0, starred: 0 }
      const calls: number[] = []
      server.use(
        http.get(LIST_URL, () => {
          calls.push(Date.now())
          return HttpResponse.json(listBody(counts.unread ? [system, voucher] : [voucher], counts))
        }),
      )
      renderBell()
      await screen.findByRole('button', { name: 'Thông báo' })
      await waitFor(() => expect(handlers.get('notification:new')?.size).toBe(1))
      const before = calls.length
      await act(async () => {
        vi.advanceTimersByTime(POLL_MS * 2)
      })
      expect(calls).toHaveLength(before)
      counts = { all: 2, unread: 1, starred: 0 }
      act(() => handlers.get('notification:new')?.forEach((fn) => fn({ ...system })))
      expect(await screen.findByRole('button', { name: 'Thông báo, 1 chưa đọc' })).toBeInTheDocument()
    } finally {
      setRealtimeForTest(null)
    }
  })
})
