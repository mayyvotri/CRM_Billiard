import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import AdminNotificationCenter from './AdminNotificationCenter'

// M14 bản quản trị (UC-53, UC-30, UC-B07) – docs-api/notifications.yaml
const LIST_URL = '/api/v1/notifications'
const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

const n = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'SYSTEM',
  title: `Thông báo ${id}`,
  message: `Nội dung ${id}`,
  referenceType: null,
  referenceId: null,
  referenceCode: null,
  isRead: false,
  readAt: null,
  isStarred: false,
  archivedAt: null,
  approval: null,
  createdAt: iso(5),
  ...extra,
})
const small = n('a1', {
  type: 'APPROVAL',
  title: '[Cần duyệt] Cộng 200',
  referenceType: 'POINT_ADJUSTMENT_REQUEST',
  referenceId: 'r1',
  approval: { requestId: 'r1', status: 'PENDING_APPROVAL', points: 200, requiresOtp: false, selfRequested: false },
})
const big = n('a2', {
  type: 'APPROVAL',
  title: '[Cần duyệt] Cộng 800',
  referenceType: 'POINT_ADJUSTMENT_REQUEST',
  referenceId: 'r2',
  approval: { requestId: 'r2', status: 'PENDING_APPROVAL', points: 800, requiresOtp: true, selfRequested: false },
})
const done = n('a3', {
  type: 'APPROVAL',
  title: '[Cần duyệt] Đã xử lý',
  isRead: true,
  referenceType: 'POINT_ADJUSTMENT_REQUEST',
  referenceId: 'r3',
  approval: { requestId: 'r3', status: 'APPROVED', points: 50, requiresOtp: false, selfRequested: false },
})
const sys = n('s1', { title: 'Bảo trì hệ thống', isRead: true, isStarred: true })

const meta = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  page: 1,
  limit: 20,
  total: items.length,
  counts: { all: 4, unread: 2, starred: 1, archived: 3 },
  pendingApprovals: 2,
  ...extra,
})

function setup(role: 'BOSS' | 'STAFF' = 'BOSS', list: (p: URLSearchParams) => unknown[] = () => [small, big, done, sys]) {
  const calls: Record<string, string>[] = []
  const posts: { url: string; body: unknown; key: string | null }[] = []
  const patches: { url: string; body: unknown }[] = []
  let channels = { posBell: true, zaloZns: false, telegram: false }
  server.use(
    http.get(LIST_URL, ({ request }) => {
      const p = new URL(request.url).searchParams
      calls.push(Object.fromEntries(p))
      const items = list(p)
      return HttpResponse.json({ success: true, data: items, meta: meta(items, role === 'STAFF' ? { pendingApprovals: null } : {}) })
    }),
    http.patch(`${LIST_URL}/:id/:action`, async ({ request, params }) => {
      const body = request.headers.get('content-length') === '0' ? null : await request.json().catch(() => null)
      patches.push({ url: `${params.id}/${params.action}`, body })
      return HttpResponse.json({ success: true, data: n(String(params.id)) })
    }),
    http.patch(`${LIST_URL}/read-all`, () => HttpResponse.json({ success: true, data: { updated: 2, unread: 0 } })),
    http.post(`${LIST_URL}/cleanup`, () => HttpResponse.json({ success: true, data: { archived: 4, olderThanDays: 30 } })),
    http.get(`${LIST_URL}/channels`, () => HttpResponse.json({ success: true, data: channels })),
    http.put(`${LIST_URL}/channels`, async ({ request }) => {
      channels = (await request.json()) as typeof channels
      return HttpResponse.json({ success: true, data: channels })
    }),
    http.post('/api/v1/points/adjustments/:id/approve', async ({ request, params }) => {
      posts.push({ url: `approve/${params.id}`, body: await request.json(), key: request.headers.get('Idempotency-Key') })
      return HttpResponse.json({ success: true, data: { request: {}, pointBalance: 1450, transactionCode: 'PT-000123' } })
    }),
    http.post('/api/v1/points/adjustments/:id/reject', async ({ request, params }) => {
      posts.push({ url: `reject/${params.id}`, body: await request.json(), key: null })
      return HttpResponse.json({ success: true, data: {} })
    }),
  )
  localStorage.setItem('accessToken', 'tok')
  const onNavigate = vi.fn()
  const onLogout = vi.fn()
  const onOpenCustomer = vi.fn()
  const user = userEvent.setup()
  render(<AdminNotificationCenter user={{ fullName: role === 'BOSS' ? 'Boss' : 'Nhân viên', role }} onLogout={onLogout} onNavigate={onNavigate} onOpenCustomer={onOpenCustomer} />)
  return { calls, posts, patches, onNavigate, onLogout, onOpenCustomer, user, getChannels: () => channels }
}

const list = () => screen.findByRole('list', { name: 'Thông báo' })
const row = async (title: string) => within(await list()).getByRole('listitem', { name: title })

describe('AdminNotificationCenter (M14 bản Boss / Staff)', () => {
  it('KPI + số trên tab; Boss thấy "Chờ phê duyệt", thao tác nhanh BOSS ONLY, kênh nhận', async () => {
    const { onNavigate, user } = setup()
    await list()
    expect(screen.getByLabelText('Chưa đọc: 2')).toBeInTheDocument()
    expect(screen.getByLabelText('Lưu trữ: 3')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Lưu trữ (3)' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Thao tác nhanh quản trị' })).toHaveTextContent('BOSS ONLY')
    expect(screen.getByRole('button', { name: /Tải file log lỗi import/ })).toHaveAttribute('aria-disabled', 'true')
    await user.click(screen.getByRole('button', { name: 'Chờ phê duyệt: 2' }))
    expect(onNavigate).toHaveBeenCalledWith('pointApprovals')
  })

  it('TC-M14-04/05/06: tab, danh mục, tìm kiếm gửi đúng tham số', async () => {
    const { calls, user } = setup()
    await list()
    await user.click(screen.getByRole('tab', { name: /Chưa đọc/ }))
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ tab: 'unread', page: '1' }))
    await user.click(screen.getByRole('button', { name: 'Cảnh báo Boss & Phê duyệt' }))
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ tab: 'unread', type: 'APPROVAL' }))
    await user.type(screen.getByRole('searchbox', { name: 'Tìm thông báo' }), '#HD-2026')
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ q: '#HD-2026' }))
    await user.click(screen.getByRole('tab', { name: /Lưu trữ/ }))
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ tab: 'archived' }))
  })

  it('TC-M14-08: "Duyệt ngay" (< 500 điểm) gọi API duyệt có Idempotency-Key; ≥ 500 điểm mở màn Duyệt điểm (OTP); đã xử lý hiện nhãn', async () => {
    const { posts, onNavigate, user } = setup()
    const s = await row('[Cần duyệt] Cộng 200')
    await user.click(within(s).getByRole('button', { name: 'Duyệt ngay +200 điểm' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt +200 điểm (PT-000123). Số dư khách: 1.450 điểm.')
    expect(posts[0]).toMatchObject({ url: 'approve/r1', body: {} })
    expect(posts[0].key).toMatch(/^[0-9a-f-]{36}$/)
    await user.click(within(await row('[Cần duyệt] Cộng 800')).getByRole('button', { name: 'Mở để ký OTP +800 điểm' }))
    expect(onNavigate).toHaveBeenCalledWith('pointApprovals')
    expect(await row('[Cần duyệt] Đã xử lý')).toHaveTextContent('Đã xử lý · Đã duyệt')
  })

  it('TC-M14-09: "Từ chối" bắt nhập lý do ≥ 5 ký tự', async () => {
    const { posts, user } = setup()
    const s = await row('[Cần duyệt] Cộng 200')
    await user.click(within(s).getByRole('button', { name: 'Từ chối' }))
    await user.type(within(s).getByLabelText('Lý do từ chối'), 'abc')
    await user.click(within(s).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(within(s).getByRole('alert')).toHaveTextContent('Lý do từ chối tối thiểu 5 ký tự')
    expect(posts).toHaveLength(0)
    await user.type(within(s).getByLabelText('Lý do từ chối'), ' thiếu chứng từ')
    await user.click(within(s).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã từ chối yêu cầu điều chỉnh điểm')
    expect(posts[0]).toEqual({ url: 'reject/r1', body: { reason: 'abc thiếu chứng từ' }, key: null })
  })

  it('TC-M14-07 / lưu trữ: gắn sao, lưu trữ gọi đúng API; bấm thông báo → đánh dấu đọc + mở màn liên quan', async () => {
    const { patches, onNavigate, user } = setup()
    const s = await row('Bảo trì hệ thống')
    await user.click(within(s).getByRole('button', { name: 'Bỏ sao Bảo trì hệ thống' }))
    await user.click(within(s).getByRole('button', { name: 'Lưu trữ Bảo trì hệ thống' }))
    await waitFor(() => expect(patches.map((p) => [p.url, p.body])).toEqual([['s1/star', { starred: false }], ['s1/archive', { archived: true }]]))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu trữ thông báo.')
    await user.click(within(await row('[Cần duyệt] Cộng 800')).getByRole('button', { name: /^\[Cần duyệt\] Cộng 800/ }))
    await waitFor(() => expect(patches.at(-1)?.url).toBe('a2/read'))
    expect(onNavigate).toHaveBeenCalledWith('pointApprovals')
  })

  it('TC-M14-14 / TC-M14-03: "Dọn dẹp > 30 ngày" và "Đọc hết" báo kết quả', async () => {
    const { user } = setup()
    await list()
    await user.click(screen.getByRole('button', { name: /Dọn dẹp thông báo cũ/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã chuyển 4 thông báo cũ hơn 30 ngày vào lưu trữ.')
    await user.click(screen.getByRole('button', { name: /Đọc hết/ }))
    expect(await screen.findByText('Đã đánh dấu 2 thông báo là đã đọc.')).toBeInTheDocument()
  })

  it('TC-M14-13: bật / tắt kênh nhận thông báo lưu được', async () => {
    const { user, getChannels } = setup()
    const panel = await screen.findByRole('region', { name: 'Kênh nhận thông báo' })
    const zalo = await within(panel).findByRole('switch', { name: /Zalo ZNS/ })
    expect(zalo).not.toBeChecked()
    await user.click(zalo)
    await waitFor(() => expect(getChannels()).toEqual({ posBell: true, zaloZns: true, telegram: false }))
    expect(await within(panel).findByRole('switch', { name: /Zalo ZNS/ })).toBeChecked()
  })

  it('TC-M14-15: rỗng → "Không còn thông báo tồn đọng!"', async () => {
    setup('BOSS', () => [])
    expect(await screen.findByText('Không còn thông báo tồn đọng!')).toBeInTheDocument()
  })

  it('TC-M14-10: Staff không thấy nút duyệt, KPI chờ duyệt, khối BOSS ONLY, kênh nhận, dọn dẹp', async () => {
    setup('STAFF', () => [{ ...small, approval: null }, sys])
    await list()
    expect(screen.queryByRole('button', { name: /Duyệt ngay/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Chờ phê duyệt/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Thao tác nhanh quản trị' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Kênh nhận thông báo' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Dọn dẹp/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cảnh báo Boss & Phê duyệt' })).not.toBeInTheDocument()
  })

  it('401 → về đăng nhập', async () => {
    server.use(http.get(LIST_URL, () => HttpResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 })))
    localStorage.setItem('accessToken', 'tok')
    const onLogout = vi.fn()
    render(<AdminNotificationCenter user={{ fullName: 'Nhân viên', role: 'STAFF' }} onLogout={onLogout} onNavigate={vi.fn()} />)
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })
})
