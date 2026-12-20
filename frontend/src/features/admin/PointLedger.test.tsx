import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import PointLedger from './PointLedger'

const LIST = '/api/v1/points/transactions'
const SUMMARY = '/api/v1/points/summary'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const STAFF = { fullName: 'Lê Thị Mai', role: 'STAFF' }

// components.schemas.LedgerItem (docs-api/points.yaml)
const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  transactionCode: `PT0000${id}`,
  type: 'EARN',
  points: 150,
  balanceBefore: 1100,
  balanceAfter: 1250,
  description: 'Tích điểm hóa đơn HD-2026-9088',
  createdAt: '2026-05-20T07:30:22.000Z', // 14:30:22 VN
  customer: { id: 'c1', customerCode: 'KH001928', fullName: 'Nguyễn Văn An', phone: '0912883992', status: 'ACTIVE' },
  actor: { type: 'SYSTEM', name: null },
  reference: { kind: 'INVOICE', code: null },
  ...extra,
})
const items = [
  item('1'),
  item('2', { type: 'CLAIM_VOUCHER', points: -300, balanceAfter: 2410, reference: { kind: 'VOUCHER', code: 'VCVOU50KAAAA' }, actor: { type: 'CUSTOMER', name: 'Trần Lê Quốc Bảo' }, customer: { id: 'c2', customerCode: 'KH000412', fullName: 'Trần Lê Quốc Bảo', phone: '0988***119', status: 'ACTIVE' } }),
  item('3', { type: 'ADJUSTMENT', points: 200, balanceAfter: 5820, reference: null, actor: { type: 'BOSS', name: 'Trần Hoàng Long' }, description: '[Bù sự cố] Bù điểm do chập bóng đèn' }),
]
const meta = (extra: Record<string, unknown> = {}) => ({ page: 1, limit: 20, total: 1428, counts: { all: 1428, EARN: 1104, CLAIM_VOUCHER: 245, ADJUSTMENT: 32, REVERSAL: 47 }, canAdjust: true, ...extra })
const summary = (range = '14d') => ({
  range,
  from: '2026-11-08T17:00:00.000Z',
  to: '2026-11-22T17:00:00.000Z',
  bucket: range === 'quarter' ? 'week' : 'day',
  kpi: { issued: 1845200, spent: 1120450, revoked: 42800, transactionCount: 96, outstanding: 681950, issuedChangePercent: 14.2, revokedRate: 2.3 },
  buckets: Array.from({ length: range === '7d' ? 7 : 14 }, (_, i) => ({ start: new Date(Date.UTC(2026, 10, 8 + i, 17)).toISOString(), earn: 100 + i, redeem: 50, adjust: i === 13 ? 12 : 0, count: 3 })),
})

function useApi({ list = () => HttpResponse.json({ success: true, data: items, meta: meta() }) }: { list?: (qs: URLSearchParams) => Response | ReturnType<typeof HttpResponse.json> } = {}) {
  const calls = { list: [] as URLSearchParams[], summary: [] as URLSearchParams[] }
  server.use(
    http.get(LIST, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.list.push(qs)
      return list(qs)
    }),
    http.get(SUMMARY, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.summary.push(qs)
      return HttpResponse.json({ success: true, data: summary(qs.get('range') ?? '14d') })
    }),
  )
  return calls
}

function renderLedger(user = BOSS) {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const onOpenCustomer = vi.fn()
  const u = userEvent.setup()
  render(<PointLedger user={user} onLogout={onLogout} onOpenCustomer={onOpenCustomer} />)
  return { user: u, onLogout, onOpenCustomer }
}

describe('PointLedger (M21)', () => {
  it('TC-M21-01/07: KPI, biểu đồ, bảng (số dư sau, chứng từ, người thực hiện); không có nút sửa/xoá', async () => {
    const calls = useApi()
    renderLedger()
    expect(screen.getByRole('heading', { level: 1, name: 'Nhật ký giao dịch điểm thưởng' })).toBeInTheDocument()
    expect(await screen.findByTestId('kpi-total-issued')).toHaveTextContent('1.845.200 điểm')
    expect(screen.getByTestId('kpi-redeemed')).toHaveTextContent('1.120.450')
    expect(screen.getByTestId('kpi-revoked')).toHaveTextContent('42.800')
    expect(screen.getByTestId('kpi-outstanding')).toHaveTextContent('681.950')
    const kpi = screen.getByRole('region', { name: 'Chỉ số điểm' })
    expect(kpi).toHaveTextContent('+14,2%so với kỳ trước')
    expect(kpi).toHaveTextContent('Tỷ lệ hoàn hủy 2,3%')
    expect(calls.summary[0].get('range')).toBe('14d')
    expect(screen.getByTestId('chart-tooltip')).toHaveTextContent('3 giao dịch')
    expect(screen.getByTestId('chart-tooltip')).toHaveTextContent('+12 điểm')

    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows[1]).toHaveTextContent('14:30:22')
    expect(rows[1]).toHaveTextContent('20/05/2026')
    expect(rows[1]).toHaveTextContent('KH001928 • 0912.883.992')
    expect(rows[1]).toHaveTextContent('Tích điểm (EARN)')
    expect(rows[1]).toHaveTextContent('+150')
    expect(rows[1]).toHaveTextContent('1.250')
    expect(rows[1]).toHaveTextContent('Hệ thống Điểm Hẹn')
    expect(rows[2]).toHaveTextContent('Voucher: VCVOU50KAAAA')
    expect(rows[2]).toHaveTextContent('−300')
    expect(rows[2]).toHaveTextContent('Trần Lê Quốc Bảo(Hội viên tự đổi)')
    expect(rows[3]).toHaveTextContent('BOSSTrần Hoàng Long')
    expect(rows[3]).toHaveTextContent('[Bù sự cố] Bù điểm do chập bóng đèn')
    expect(within(table).queryByRole('button', { name: /Sửa|Xóa|Xoá/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Tìm thấy/)).toHaveTextContent('Tìm thấy 1.428 giao dịch điểm')
  })

  it('TC-M21-02: đổi kỳ biểu đồ → gọi lại summary', async () => {
    const calls = useApi()
    const { user } = renderLedger()
    await screen.findByTestId('kpi-total-issued')
    await user.click(screen.getByRole('button', { name: '7 ngày' }))
    await waitFor(() => expect(calls.summary.at(-1)?.get('range')).toBe('7d'))
    expect(screen.getByRole('button', { name: '7 ngày' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Quý này' }))
    await waitFor(() => expect(calls.summary.at(-1)?.get('range')).toBe('quarter'))
  })

  it('TC-M21-03/04/05/06: lọc loại / người tạo / tìm / ngày; chip có số đếm; xóa bộ lọc về mặc định', async () => {
    const calls = useApi()
    const { user } = renderLedger()
    await screen.findByRole('table')
    const chips = screen.getByRole('group', { name: 'Lọc nhanh' })
    expect(within(chips).getByRole('button', { name: 'Tất cả (1.428)' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(chips).getByRole('button', { name: 'Tích bill (+1.104)' })).toBeInTheDocument()
    expect(within(chips).getByRole('button', { name: 'Hoàn huỷ (+47)' })).toBeInTheDocument()

    await user.click(within(chips).getByRole('button', { name: 'Đổi voucher (+245)' }))
    await waitFor(() => expect(calls.list.at(-1)?.get('type')).toBe('CLAIM_VOUCHER'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Loại giao dịch' }), 'MERGE_IN')
    await waitFor(() => expect(calls.list.at(-1)?.get('type')).toBe('MERGE_IN'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Người tạo' }), 'STAFF')
    await waitFor(() => expect(calls.list.at(-1)?.get('actor')).toBe('STAFF'))
    await user.type(screen.getByRole('searchbox', { name: 'Tìm khách hàng' }), 'nguyen van')
    await waitFor(() => expect(calls.list.at(-1)?.get('q')).toBe('nguyen van'))
    await user.type(screen.getByLabelText('Từ ngày'), '2026-05-01')
    await waitFor(() => expect(calls.list.at(-1)?.get('from')).toBe('2026-05-01'))

    await user.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }))
    await waitFor(() => {
      const last = calls.list.at(-1)
      expect(['q', 'type', 'actor', 'from', 'to'].some((k) => last?.has(k))).toBe(false)
    })
    expect(screen.getByRole('searchbox', { name: 'Tìm khách hàng' })).toHaveValue('')
  })

  it('TC-M21-08: phân trang + đổi 50 dòng/trang', async () => {
    const calls = useApi()
    const { user } = renderLedger()
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Trang sau' }))
    await waitFor(() => expect(calls.list.at(-1)?.get('page')).toBe('2'))
    await screen.findByRole('table')
    await user.selectOptions(screen.getByRole('combobox', { name: /Hiển thị/ }), '50')
    await waitFor(() => expect(calls.list.at(-1)?.get('limit')).toBe('50'))
    expect(calls.list.at(-1)?.get('page')).toBe('1')
  })

  it('bấm tên khách → mở chi tiết M20', async () => {
    useApi()
    const { user, onOpenCustomer } = renderLedger()
    await user.click((await screen.findAllByRole('button', { name: 'Nguyễn Văn An' }))[0])
    expect(onOpenCustomer).toHaveBeenCalledWith('c1')
  })

  it('TC-M21-14: không có point.view → thông báo thiếu quyền; canAdjust=false → không có nút điều chỉnh', async () => {
    useApi({ list: () => HttpResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'x' } }, { status: 403 }) })
    renderLedger(STAFF)
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn chưa được cấp quyền xem nhật ký giao dịch điểm')
    expect(screen.queryByRole('button', { name: /Tạo điều chỉnh thủ công/ })).not.toBeInTheDocument()
  })

  it('canAdjust=false (Staff chỉ xem) → bảng hiện, không có nút điều chỉnh', async () => {
    useApi({ list: () => HttpResponse.json({ success: true, data: items, meta: meta({ canAdjust: false }) }) })
    renderLedger(STAFF)
    await screen.findByRole('table')
    expect(screen.queryByRole('button', { name: /Tạo điều chỉnh thủ công/ })).not.toBeInTheDocument()
  })

  it('không có giao dịch / lọc không ra → trạng thái trống', async () => {
    useApi({ list: () => HttpResponse.json({ success: true, data: [], meta: meta({ total: 0, counts: { all: 0 } }) }) })
    const { user } = renderLedger()
    expect(await screen.findByText('Chưa có giao dịch điểm nào')).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Người tạo' }), 'BOSS')
    expect(await screen.findByText('Không có giao dịch phù hợp bộ lọc')).toBeInTheDocument()
  })

  it('400 khoảng ngày → hiện lỗi; 401 → đăng xuất', async () => {
    useApi({
      list: (qs) =>
        qs.get('to')
          ? HttpResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'x', details: [{ field: 'query.to', message: 'to phải sau hoặc bằng from' }] } }, { status: 400 })
          : HttpResponse.json({ success: true, data: items, meta: meta() }),
    })
    const { user } = renderLedger()
    await screen.findByRole('table')
    await user.type(screen.getByLabelText('Đến ngày'), '2026-05-01')
    expect(await screen.findByRole('alert')).toHaveTextContent('to phải sau hoặc bằng from')
  })

  it('401 → xoá token, đăng xuất', async () => {
    useApi({ list: () => HttpResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 }) })
    const { onLogout } = renderLedger()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})

describe('Modal điều chỉnh điểm thủ công (TC-M21-10/11)', () => {
  function useCustomers() {
    server.use(
      http.get('/api/v1/customers', () =>
        HttpResponse.json({
          success: true,
          data: [
            { id: 'c1', customerCode: 'KH001928', fullName: 'Nguyễn Văn An', phone: '0912883992', birthday: null, note: '', favoriteGame: null, pointBalance: 1250, totalSpent: 0, totalVisits: 0, customerTier: 'MEMBER', status: 'ACTIVE', hasAccount: true, createdAt: '', mergedIntoCode: null },
            { id: 'c9', customerCode: 'KH000999', fullName: 'Đã gộp', phone: '0912000000', birthday: null, note: '', favoriteGame: null, pointBalance: 0, totalSpent: 0, totalVisits: 0, customerTier: 'MEMBER', status: 'MERGED', hasAccount: false, createdAt: '', mergedIntoCode: 'KH001928' },
          ],
          meta: { page: 1, limit: 20, total: 2, counts: {}, stats: {} },
        }),
      ),
    )
  }

  it('thiếu hội viên / điểm / lý do → không gửi; chọn hội viên (hiện số dư) → Thu hồi vượt số dư bị chặn → Boss "Xác nhận ghi sổ"', async () => {
    const calls = useApi()
    useCustomers()
    let sent: unknown = null
    server.use(
      http.post('/api/v1/customers/c1/point-adjustments', async ({ request }) => {
        sent = await request.json()
        expect(request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/)
        return HttpResponse.json({ success: true, data: { applied: true, pointBalance: 1350, transaction: {} } }, { status: 201 })
      }),
    )
    const { user } = renderLedger()
    await user.click(await screen.findByRole('button', { name: /Tạo điều chỉnh thủ công/ }))
    const dialog = screen.getByRole('dialog', { name: 'Điều chỉnh điểm thủ công' })
    await user.click(within(dialog).getByRole('button', { name: /Xác nhận ghi sổ/ }))
    expect(within(dialog).getByText('Chọn hội viên cần điều chỉnh')).toBeInTheDocument()
    expect(within(dialog).getByText('Nhập số điểm nguyên lớn hơn 0')).toBeInTheDocument()
    expect(within(dialog).getByText('Nhập lý do điều chỉnh (tối thiểu 5 ký tự)')).toBeInTheDocument()
    expect(sent).toBeNull()

    await user.type(within(dialog).getByLabelText(/Chọn hội viên/), 'an')
    const results = await within(dialog).findByRole('list', { name: 'Kết quả tìm hội viên' })
    expect(within(results).getByRole('button', { name: /KH000999/ })).toBeDisabled()
    await user.click(within(results).getByRole('button', { name: /KH001928/ }))
    expect(within(dialog).getByTestId('ma-selected')).toHaveTextContent('Nguyễn Văn An (0912.883.992) – KH001928 – Số dư: 1.250 điểm')

    await user.click(within(dialog).getByRole('radio', { name: /Thu hồi \/ Phạt/ }))
    await user.type(within(dialog).getByLabelText(/Số điểm điều chỉnh/), '2000')
    await user.type(within(dialog).getByLabelText(/Lý do điều chỉnh/), 'Phạt gian lận tích điểm')
    await user.click(within(dialog).getByRole('button', { name: /Xác nhận ghi sổ/ }))
    expect(within(dialog).getByText('Vượt quá số dư hiện tại (1.250 điểm)')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('radio', { name: /Cộng điểm/ }))
    await user.clear(within(dialog).getByLabelText(/Số điểm điều chỉnh/))
    await user.type(within(dialog).getByLabelText(/Số điểm điều chỉnh/), '100')
    await user.click(within(dialog).getByRole('button', { name: /Xác nhận ghi sổ/ }))
    expect(await screen.findByText('Đã ghi sổ điều chỉnh cho KH001928. Số dư mới: 1.350 điểm.')).toBeInTheDocument()
    expect(sent).toEqual({ direction: 'PLUS', points: 100, reasonType: 'INCIDENT', reason: 'Phạt gian lận tích điểm' })
    // Ghi sổ xong → tải lại bảng + KPI
    await waitFor(() => expect(calls.summary.length).toBeGreaterThanOrEqual(2))
  })

  it('Staff có point.adjust → "Gửi yêu cầu duyệt" → 202 → thông báo chờ duyệt', async () => {
    useApi()
    useCustomers()
    server.use(
      http.post('/api/v1/customers/c1/point-adjustments', () =>
        HttpResponse.json({ success: true, data: { applied: false, pointBalance: 1250, request: { id: 'r', points: 10, status: 'PENDING_APPROVAL' } } }, { status: 202 }),
      ),
    )
    const { user } = renderLedger(STAFF)
    await user.click(await screen.findByRole('button', { name: /Tạo điều chỉnh thủ công/ }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('luôn được gửi vào hàng đợi Duyệt điều chỉnh điểm')
    await user.type(within(dialog).getByLabelText(/Chọn hội viên/), 'an')
    await user.click(await within(dialog).findByRole('button', { name: /KH001928/ }))
    await user.type(within(dialog).getByLabelText(/Số điểm điều chỉnh/), '10')
    await user.type(within(dialog).getByLabelText(/Lý do điều chỉnh/), 'Bù điểm sinh nhật')
    await user.click(within(dialog).getByRole('button', { name: /Gửi yêu cầu duyệt/ }))
    expect(await screen.findByText('Đã gửi yêu cầu điều chỉnh cho KH001928 lên Boss duyệt. Số dư chưa thay đổi.')).toBeInTheDocument()
  })

  it('Esc / nút đóng hộp thoại', async () => {
    useApi()
    const { user } = renderLedger()
    await user.click(await screen.findByRole('button', { name: /Tạo điều chỉnh thủ công/ }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Tạo điều chỉnh thủ công/ }))
    await user.click(screen.getByRole('button', { name: 'Đóng hộp thoại' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
