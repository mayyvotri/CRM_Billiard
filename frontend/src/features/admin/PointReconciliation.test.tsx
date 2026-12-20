import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import PointReconciliation from './PointReconciliation'

const BASE = '/api/v1/points/reconciliations'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }

// components.schemas.ReconciliationSummary / ReconciliationDetail (docs-api/points.yaml)
const summary = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  runAt: '2026-11-21T19:00:00.000Z', // 02:00 ngày 22/11 giờ VN
  finishedAt: '2026-11-21T19:00:42.000Z',
  triggeredBy: 'SYSTEM',
  status: 'DONE',
  badge: 'HAS_MISMATCH',
  totalCustomers: 4820,
  matchedCustomers: 4817,
  totalTransactions: 1450000,
  mismatchCount: 3,
  totalDiff: -250,
  missingDebitCount: 0,
  matchRate: 99.93,
  durationMs: 42000,
  ...extra,
})
const mm = (n: number, diff: number, extra: Record<string, unknown> = {}) => ({
  customerId: `c${n}`,
  customerCode: `KH00021${n}`,
  fullName: ['Nguyễn Văn An', 'Lê Hoàng Nam', 'Phạm Thu Trang'][n - 1],
  phone: '0912456789',
  walletBalance: 1250,
  ledgerBalance: 1250 - diff,
  diff,
  lastBalanceAfter: 1250 - diff,
  transactionCount: 12,
  proposal: null,
  ...extra,
})
const detail = (extra: Record<string, unknown> = {}) => ({
  ...summary('r3'),
  mismatches: [mm(1, -100), mm(2, -200, { proposal: { id: 'p1', status: 'PENDING_APPROVAL', points: -200 } }), mm(3, 50)],
  missingDebits: [],
  error: null,
  ...extra,
})
const history = [
  summary('r3'),
  summary('r2', { runAt: '2026-11-20T19:00:18.000Z', badge: 'MATCHED', mismatchCount: 0, totalDiff: 0, durationMs: 39000, totalTransactions: 1412000 }),
  summary('r1', { runAt: '2026-11-19T19:00:25.000Z', badge: 'BALANCED_BY_BOSS', mismatchCount: 1, totalDiff: -50, durationMs: 44000, triggeredBy: 'MANUAL' }),
]
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const fail = (status: number, code: string, details: unknown[] = []) => HttpResponse.json({ success: false, error: { code, message: 'x', details } }, { status })

function useApi({ latest = (_qs: URLSearchParams) => ok(detail()), byId = (id: string) => ok({ ...detail(), ...history.find((h) => h.id === id), mismatches: [] }) } = {}) {
  const calls = { latest: [] as URLSearchParams[], byId: [] as string[], list: 0 }
  server.use(
    http.get(`${BASE}/latest`, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.latest.push(qs)
      return latest(qs)
    }),
    http.get(BASE, () => {
      calls.list += 1
      return ok(history)
    }),
    http.get(`${BASE}/:id`, ({ params }) => {
      calls.byId.push(String(params.id))
      return byId(String(params.id))
    }),
  )
  return calls
}

function renderPage() {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  const onOpenCustomer = vi.fn()
  const u = userEvent.setup()
  render(<PointReconciliation user={BOSS} onLogout={onLogout} onNavigate={onNavigate} onOpenCustomer={onOpenCustomer} />)
  return { user: u, onLogout, onNavigate, onOpenCustomer }
}

afterEach(() => vi.restoreAllMocks())

describe('PointReconciliation (M22)', () => {
  it('TC-M22-02/03: kết quả gần nhất – KPI, bảng sai lệch (Ví / Sổ cái / Chênh lệch), trạng thái đề xuất', async () => {
    useApi()
    const { user, onNavigate, onOpenCustomer } = renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Đối soát dữ liệu điểm & Sổ cái' })).toBeInTheDocument()
    const res = await screen.findByRole('region', { name: 'Kết quả đối soát' })
    expect(res).toHaveTextContent('CẦN XỬ LÝ (2)')
    expect(res).toHaveTextContent('Hoàn tất lúc 02:00:42 ngày 22/11/2026 • Chạy tự động')
    expect(res).toHaveTextContent('99,93%')
    expect(res).toHaveTextContent('4.817 / 4.820 tài khoản khớp 100%')
    expect(res).toHaveTextContent('−250 điểm')
    expect(res).toHaveTextContent('42s')
    expect(res).toHaveTextContent('Quét qua 1.450.000 giao dịch')
    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows[1]).toHaveTextContent('Nguyễn Văn An')
    expect(rows[1]).toHaveTextContent('1.250')
    expect(rows[1]).toHaveTextContent('1.350')
    expect(rows[1]).toHaveTextContent('−100 điểm lệch')
    expect(rows[2]).toHaveTextContent('Đề xuất: Chờ duyệt')
    expect(within(rows[2]).queryByRole('button', { name: /Tạo điều chỉnh/ })).not.toBeInTheDocument()
    expect(rows[3]).toHaveTextContent('+50 điểm thừa')
    await user.click(within(rows[1]).getByRole('button', { name: 'Nguyễn Văn An' }))
    expect(onOpenCustomer).toHaveBeenCalledWith('c1')
    await user.click(screen.getByRole('button', { name: /Xem danh sách hàng đợi duyệt điều chỉnh/ }))
    expect(onNavigate).toHaveBeenCalledWith('pointApprovals')
  })

  it('TC-M22-01: chạy đối soát ngay → tải lại kết quả + lịch sử; 409 ALREADY_RUNNING → báo đang chạy', async () => {
    const calls = useApi()
    let n = 0
    server.use(
      http.post(BASE, () => {
        n += 1
        return n === 1 ? ok({ ...detail(), mismatchCount: 0, totalCustomers: 4820, mismatches: [] }, 201) : fail(409, 'INVALID_STATE', [{ field: 'status', reason: 'ALREADY_RUNNING' }])
      }),
    )
    const { user } = renderPage()
    await screen.findByRole('region', { name: 'Kết quả đối soát' })
    await user.click(screen.getByRole('button', { name: 'Chạy đối soát ngay' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đối soát xong: khớp 100% (4.820 tài khoản).')
    await waitFor(() => expect(calls.latest.length).toBe(2))
    expect(calls.list).toBe(2)
    await user.click(screen.getByRole('button', { name: 'Chạy đối soát ngay' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Đang có lần đối soát khác đang chạy, vui lòng đợi hoàn tất.')
  })

  it('TC-M22-04: tạo điều chỉnh 1 dòng → gửi customerId + lý do kèm Idempotency-Key', async () => {
    useApi()
    let body: unknown = null
    let key: string | null = null
    server.use(
      http.post(`${BASE}/r3/proposals`, async ({ request }) => {
        body = await request.json()
        key = request.headers.get('Idempotency-Key')
        return ok({ created: [{ id: 'p9', customerId: 'c1', customerCode: 'KH000211', points: -100, status: 'PENDING_APPROVAL' }], skipped: [] }, 201)
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Tạo điều chỉnh cho Nguyễn Văn An' }))
    const dlg = screen.getByRole('dialog', { name: 'Tạo đề xuất điều chỉnh điểm' })
    expect(dlg).toHaveTextContent('−100 điểm')
    expect(dlg).toHaveTextContent('Sổ cái 1.350 → 1.250')
    const reason = within(dlg).getByLabelText('Lý do điều chỉnh *')
    expect(reason).toHaveValue('Cân bằng sổ cái theo kết quả đối soát ngày 22/11/2026')
    await user.clear(reason)
    await user.type(reason, 'abc')
    await user.click(within(dlg).getByRole('button', { name: 'Gửi đề xuất duyệt' }))
    expect(within(dlg).getByText('Lý do tối thiểu 5 ký tự')).toBeInTheDocument()
    await user.type(reason, ' lỗi POS')
    await user.click(within(dlg).getByRole('button', { name: 'Gửi đề xuất duyệt' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã gửi 1 đề xuất điều chỉnh sang hàng đợi duyệt.')
    expect(body).toEqual({ items: [{ customerId: 'c1', reason: 'abc lỗi POS' }] })
    expect(key).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('TC-M22-06: tạo điều chỉnh hàng loạt chỉ cho các dòng chưa có đề xuất', async () => {
    useApi()
    let body: { items: { customerId: string }[] } | null = null
    server.use(
      http.post(`${BASE}/r3/proposals`, async ({ request }) => {
        body = (await request.json()) as { items: { customerId: string }[] }
        return ok({ created: [{}, {}], skipped: [] }, 201)
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Tạo điều chỉnh hàng loạt cho 2 lỗi' }))
    const dlg = screen.getByRole('dialog')
    expect(within(dlg).getAllByRole('listitem')).toHaveLength(2)
    await user.click(within(dlg).getByRole('button', { name: 'Gửi đề xuất duyệt' }))
    await waitFor(() => expect(body?.items.map((i) => i.customerId)).toEqual(['c1', 'c3']))
  })

  it('TC-M22-08: lịch sử 7 ngày với huy hiệu; bấm 1 đợt để xem chi tiết', async () => {
    const calls = useApi()
    const { user } = renderPage()
    const hist = await screen.findByRole('region', { name: 'Lịch sử đối soát' })
    const items = await within(hist).findAllByRole('button')
    expect(items).toHaveLength(3)
    expect(items[1]).toHaveTextContent('21/11/2026 • 02:00:18')
    expect(items[1]).toHaveTextContent('KHỚP 100% (0 LỆCH)')
    expect(items[2]).toHaveTextContent('ĐÃ CÂN BẰNG BỞI BOSS')
    expect(items[2]).toHaveTextContent('Phát hiện 1 sai lệch (−50 điểm)')
    expect(items[2]).toHaveTextContent('Thủ công')
    expect(hist).toHaveTextContent('3/3 đợt hoàn tất')
    await user.click(items[1])
    await waitFor(() => expect(calls.byId).toContain('r2'))
    expect(await screen.findByText('Không có sai lệch: mọi ví khớp với sổ cái.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Kết quả đối soát' })).toHaveTextContent('KHỚP 100%')
    await user.click(screen.getByRole('button', { name: 'Về kết quả mới nhất' }))
    await waitFor(() => expect(calls.latest.length).toBe(2))
  })

  it('tìm sai lệch gửi q (debounce)', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await screen.findByRole('table')
    await user.type(screen.getByRole('searchbox', { name: 'Tìm sai lệch' }), 'KH000213')
    await waitFor(() => expect(calls.latest.at(-1)?.get('q')).toBe('KH000213'))
  })

  it('TC-M22-09: tải log CSV gọi export và tạo file tải về', async () => {
    useApi()
    let format: string | null = null
    server.use(
      http.get(`${BASE}/r3/export`, ({ request }) => {
        format = new URL(request.url).searchParams.get('format')
        return new HttpResponse('﻿Mã KH,Họ tên\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="doi-soat-2026-11-22.csv"' } })
      }),
    )
    const createUrl = vi.fn(() => 'blob:x')
    const revoke = vi.fn()
    Object.assign(window.URL, { createObjectURL: createUrl, revokeObjectURL: revoke })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { user } = renderPage()
    await screen.findByRole('region', { name: 'Kết quả đối soát' })
    await user.click(screen.getByRole('button', { name: 'CSV' }))
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(format).toBe('csv')
    expect(createUrl).toHaveBeenCalled()
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('doi-soat-2026-11-22.csv')
  })

  it('TC-M22-10: cấu hình lịch tự động – đọc lịch hiện tại, validate giờ, lưu', async () => {
    useApi()
    let body: unknown = null
    server.use(
      http.get(`${BASE}/schedule`, () => ok({ enabled: true, time: '02:00' })),
      http.put(`${BASE}/schedule`, async ({ request }) => {
        body = await request.json()
        return ok(body)
      }),
    )
    const { user } = renderPage()
    await screen.findByRole('region', { name: 'Kết quả đối soát' })
    await user.click(screen.getByRole('button', { name: 'Cấu hình lịch tự động' }))
    const dlg = screen.getByRole('dialog', { name: 'Cấu hình lịch tự động' })
    const time = await within(dlg).findByLabelText('Giờ chạy')
    expect(time).toHaveValue('02:00')
    expect(within(dlg).getByLabelText('Bật đối soát tự động hằng ngày')).toBeChecked()
    await user.clear(time)
    await user.type(time, '03:30')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu lịch' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu lịch: đối soát tự động lúc 03:30 mỗi ngày.')
    expect(body).toEqual({ enabled: true, time: '03:30' })
  })

  it('chưa có lần đối soát nào → trạng thái trống', async () => {
    useApi({ latest: () => ok(null) })
    server.use(http.get(BASE, () => ok([])))
    renderPage()
    expect(await screen.findByText('Chưa có lần đối soát nào')).toBeInTheDocument()
    expect(await screen.findByText('Chưa có lần đối soát nào trong 7 ngày qua.')).toBeInTheDocument()
  })

  it('TC-M22-12: 403 → thông báo thiếu quyền; 401 → đăng xuất', async () => {
    useApi({ latest: () => fail(403, 'FORBIDDEN') })
    renderPage()
    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('Bạn chưa được cấp quyền đối soát sổ cái (point.reconcile).')
  })

  it('401 → gọi onLogout', async () => {
    useApi({ latest: () => fail(401, 'UNAUTHENTICATED') })
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
