import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import PointWallet from './PointWallet'

const SUMMARY_URL = '/api/v1/me/points/summary'
const LIST_URL = '/api/v1/me/points/transactions'

// Example 200 trong docs-api/me.yaml (getMyPointSummary)
const summary = {
  customer: {
    id: '6740f1c2a9b3e5d4c2a10001',
    customerCode: 'KH000001',
    fullName: 'Nguyễn Văn Minh',
    phone: '0987654321',
    customerTier: 'MEMBER',
    pointBalance: 150,
    totalPointsEarned: 200,
    totalPointsSpent: 50,
    totalSpent: 2000000,
    totalVisits: 4,
    status: 'ACTIVE',
  },
  year: 2026,
  months: [
    { month: 1, earned: 110, spent: 40 },
    { month: 2, earned: 90, spent: 0 },
    ...Array.from({ length: 10 }, (_, i) => ({ month: i + 3, earned: 0, spent: 0 })),
  ],
  yearEarned: 200,
  yearSpent: 40,
  previousYearEarned: 160,
  previousYearSpent: 20,
}

// Example 200 trong docs-api/me.yaml (listMyPointTransactions)
const transactions = [
  {
    id: '6740f1c2a9b3e5d4c2a10010',
    transactionCode: 'PT0007',
    type: 'EARN',
    points: 50,
    balanceBefore: 1000,
    balanceAfter: 1050,
    description: 'Tích điểm hóa đơn HD-9088',
    invoiceId: '6740f1c2a9b3e5d4c2a10099',
    rewardRedemptionId: null,
    customerVoucherId: null,
    createdAt: '2026-05-20T07:30:00.000Z',
  },
  {
    id: '6740f1c2a9b3e5d4c2a10011',
    transactionCode: 'PT0006',
    type: 'REDEEM',
    points: -100,
    balanceBefore: 1100,
    balanceAfter: 1000,
    description: 'Đổi quà',
    invoiceId: null,
    rewardRedemptionId: null,
    customerVoucherId: null,
    createdAt: '2026-05-18T13:15:00.000Z',
  },
]
const listMeta = { page: 1, limit: 20, total: 2, counts: { all: 2, plus: 1, minus: 1 } }

const fail = (status: number, code: string) =>
  HttpResponse.json({ success: false, error: { code, message: 'x' } }, { status })

// Ghi lại query của mọi lần gọi danh sách
function setup({
  summaryData = summary as unknown,
  list = (_params: URLSearchParams) => ({ data: transactions as unknown[], meta: listMeta as unknown }),
} = {}) {
  const calls: URLSearchParams[] = []
  server.use(
    http.get(SUMMARY_URL, () => HttpResponse.json({ success: true, data: summaryData })),
    http.get(LIST_URL, ({ request }) => {
      const params = new URL(request.url).searchParams
      calls.push(params)
      const { data, meta } = list(params)
      return HttpResponse.json({ success: true, data, meta })
    }),
  )
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  render(<PointWallet onLogout={onLogout} onNavigate={onNavigate} />)
  return { calls, onLogout, onNavigate, user: userEvent.setup() }
}

const lastCall = (calls: URLSearchParams[]) => Object.fromEntries(calls[calls.length - 1])

describe('PointWallet (M10: GET /me/points/summary + /me/points/transactions)', () => {
  it('tải xong: tiêu đề, hạng, số dư thật; header hiện điểm; menu Ví điểm đang chọn', async () => {
    const { user } = setup()
    expect(screen.getByRole('status', { name: 'Đang tải ví điểm' })).toBeInTheDocument()

    expect(await screen.findByRole('heading', { level: 1, name: 'Ví Điểm Thưởng & Lịch Sử Tích Lũy' })).toBeInTheDocument()
    expect(screen.getByTestId('wallet-balance')).toHaveTextContent('150')
    expect(screen.getByText('Hạng thẻ Member')).toBeInTheDocument()
    expect(screen.getByText('Đang hoạt động')).toBeInTheDocument()
    expect(screen.getByTestId('header-points')).toHaveTextContent('150 điểm') // điểm cạnh ảnh đại diện
    // Menu tài khoản (ảnh đại diện trên header): tên + mã hội viên · điểm
    await user.click(screen.getByRole('button', { name: 'Mở menu tài khoản' }))
    expect(screen.getByRole('menu', { name: 'Tài khoản' })).toHaveTextContent('KH000001 · 150 điểm')
    // Màn khác Trang chủ: header có lời chào theo giờ + tên khách (màn rộng)
    expect(screen.getByTestId('header-greeting')).toHaveTextContent(/Chào buổi (sáng|trưa|chiều|tối), /)
    expect(within(screen.getByRole('navigation', { name: 'Menu chính' })).getByRole('button', { name: 'Ví điểm & Tích lũy' })).toHaveAttribute('aria-current',
      'page',
    )
  })

  it('gửi Bearer token cho cả 2 API', async () => {
    sessionStorage.setItem('accessToken', 'tok456')
    const auths: (string | null)[] = []
    server.use(
      http.get(SUMMARY_URL, ({ request }) => {
        auths.push(request.headers.get('Authorization'))
        return HttpResponse.json({ success: true, data: summary })
      }),
      http.get(LIST_URL, ({ request }) => {
        auths.push(request.headers.get('Authorization'))
        return HttpResponse.json({ success: true, data: transactions, meta: listMeta })
      }),
    )
    render(<PointWallet onLogout={vi.fn()} onNavigate={vi.fn()} />)
    await screen.findByText('Tích điểm hóa đơn HD-9088')
    expect(auths).toEqual(['Bearer tok456', 'Bearer tok456'])
  })

  it('biểu đồ 12 tháng + tổng năm từ API; khối chưa có dữ liệu để trống (không dữ liệu demo)', async () => {
    setup()
    const chart = await screen.findByRole('list', { name: 'Biến động điểm theo tháng năm 2026' })
    const months = within(chart).getAllByRole('listitem')
    expect(months).toHaveLength(12)
    expect(months[0]).toHaveTextContent('Tháng 1: tích lũy 110 điểm, tiêu dùng 40 điểm')
    expect(months[0]).toHaveAttribute('title', 'T1: +110 điểm / −40 điểm')
    expect(months[2]).toHaveTextContent('Tháng 3: tích lũy 0 điểm, tiêu dùng 0 điểm')

    expect(screen.getByText('Tổng tích lũy 2026').nextElementSibling).toHaveTextContent('+200 điểm')
    expect(screen.getByText('Đã dùng / bị trừ 2026').nextElementSibling).toHaveTextContent('−40 điểm')
    // (200 − 160) / 160 = +25%
    expect(screen.getByText('Tăng trưởng điểm').nextElementSibling).toHaveTextContent('+25% so với 2025')

    // Không bịa: không có điểm hết hạn, quy đổi ra tiền, tỷ lệ tích điểm, đơn vị "đ"
    expect(screen.queryByText(/hết hạn/)).not.toBeInTheDocument()
    expect(screen.queryByText(/VNĐ|10\.000đ/)).not.toBeInTheDocument()
    expect(screen.queryByText(/\d đ$/)).not.toBeInTheDocument()
    expect(screen.getByText(/Tỷ lệ quy đổi/)).toHaveTextContent('Tỷ lệ quy đổi: —')
  })

  it.each([
    [250, '−20% so với 2025'], // giảm: (200 − 250) / 250
    [0, '—'], // năm trước chưa có điểm → không so được
  ])('tăng trưởng điểm: năm trước %i điểm → %s', async (previousYearEarned, text) => {
    setup({ summaryData: { ...summary, previousYearEarned } })
    const label = await screen.findByText('Tăng trưởng điểm')
    expect(label.nextElementSibling).toHaveTextContent(text)
  })

  it('năm chưa có biến động → biểu đồ báo trống', async () => {
    setup({
      summaryData: {
        ...summary,
        months: summary.months.map((m) => ({ ...m, earned: 0, spent: 0 })),
        yearEarned: 0,
        yearSpent: 0,
      },
    })
    expect(await screen.findByText('Chưa có biến động điểm trong năm 2026.')).toBeInTheDocument()
  })

  it('danh sách: nhóm theo ngày giờ VN, ±điểm, số dư sau, mã GD; số trên tab; query không gửi tham số rỗng', async () => {
    const { calls } = setup()
    const day1 = await screen.findByRole('region', { name: 'Giao dịch ngày 20/05/2026' })
    expect(within(day1).getByText('1 giao dịch')).toBeInTheDocument()
    const row1 = within(day1).getByRole('listitem')
    expect(row1).toHaveTextContent('Tích điểm hóa đơn HD-9088')
    expect(row1).toHaveTextContent('Tích điểm hóa đơn') // nhãn loại
    expect(row1).toHaveTextContent('14:30') // 07:30 UTC = 14:30 VN
    expect(row1).toHaveTextContent('+50 điểm')
    expect(row1).toHaveTextContent('Số dư sau: 1.050 điểm')
    expect(row1).toHaveTextContent('PT0007')

    // 13:15 UTC 18/05 = 20:15 VN cùng ngày
    const day2 = screen.getByRole('region', { name: 'Giao dịch ngày 18/05/2026' })
    expect(within(day2).getByRole('listitem')).toHaveTextContent('−100 điểm')
    expect(within(day2).getByRole('listitem')).toHaveTextContent('20:15')

    const tabs = screen.getByRole('group', { name: 'Lọc theo loại biến động' })
    expect(within(tabs).getByRole('button', { name: 'Tất cả 2' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(tabs).getByRole('button', { name: 'Điểm cộng (+) 1' })).toBeInTheDocument()
    expect(within(tabs).getByRole('button', { name: 'Điểm trừ (−) 1' })).toBeInTheDocument()

    expect(lastCall(calls)).toEqual({ page: '1', limit: '10' })
    expect(screen.getByText(/Hiển thị/)).toHaveTextContent('Hiển thị 2 trên tổng số 2 giao dịch')
    expect(screen.queryByRole('navigation', { name: 'Phân trang' })).not.toBeInTheDocument()
  })

  it('giao dịch trong ngày hiện tại → nhóm "Hôm nay - dd/mm/yyyy"', async () => {
    const now = new Date().toISOString()
    setup({ list: () => ({ data: [{ ...transactions[0], createdAt: now }], meta: { ...listMeta, total: 1 } }) })
    expect(await screen.findByRole('heading', { level: 3, name: /^Hôm nay - \d{2}\/\d{2}\/\d{4}$/ })).toBeInTheDocument()
  })

  it('tab Điểm trừ → direction=minus, về trang 1', async () => {
    const { calls, user } = setup()
    await screen.findByText('Tích điểm hóa đơn HD-9088')
    await user.click(screen.getByRole('button', { name: /^Điểm trừ/ }))
    await waitFor(() => expect(lastCall(calls)).toEqual({ page: '1', limit: '10', direction: 'minus' }))
    expect(screen.getByRole('button', { name: /^Điểm trừ/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('lọc tháng → month=YYYY-MM; ô tìm kiếm gửi q sau khi ngừng gõ', async () => {
    const { calls, user } = setup()
    await screen.findByText('Tích điểm hóa đơn HD-9088')

    const select = screen.getByRole('combobox', { name: 'Lọc theo tháng' })
    const options = within(select).getAllByRole('option')
    expect(options[0]).toHaveTextContent('Tất cả các tháng')
    expect(options).toHaveLength(13)
    const value = (options[2] as HTMLOptionElement).value
    expect(value).toMatch(/^\d{4}-\d{2}$/)
    await user.selectOptions(select, value)
    await waitFor(() => expect(lastCall(calls)).toEqual({ page: '1', limit: '10', month: value }))

    await user.type(screen.getByRole('searchbox', { name: 'Tìm giao dịch' }), '  HD-9088 ')
    await waitFor(() => expect(lastCall(calls)).toEqual({ page: '1', limit: '10', month: value, q: 'HD-9088' }))
  })

  it('lọc không ra kết quả → thông báo + "Xóa tất cả bộ lọc" đưa bộ lọc về mặc định', async () => {
    const empty = { data: [], meta: { page: 1, limit: 10, total: 0, counts: { all: 0, plus: 0, minus: 0 } } }
    const { calls, user } = setup({ list: (p) => (p.get('direction') ? empty : { data: transactions, meta: listMeta }) })
    await screen.findByText('Tích điểm hóa đơn HD-9088')

    await user.click(screen.getByRole('button', { name: /^Điểm cộng/ }))
    expect(await screen.findByRole('heading', { name: 'Không tìm thấy giao dịch nào' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Xóa tất cả bộ lọc' }))
    expect(await screen.findByText('Tích điểm hóa đơn HD-9088')).toBeInTheDocument()
    expect(lastCall(calls)).toEqual({ page: '1', limit: '10' })
    expect(screen.getByRole('combobox', { name: 'Lọc theo tháng' })).toHaveValue('')
    expect(screen.getByRole('searchbox', { name: 'Tìm giao dịch' })).toHaveValue('')
    expect(screen.getByRole('button', { name: /^Tất cả/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('chưa có giao dịch nào (không lọc) → empty state, không có nút xoá bộ lọc', async () => {
    setup({ list: () => ({ data: [], meta: { page: 1, limit: 10, total: 0, counts: { all: 0, plus: 0, minus: 0 } } }) })
    expect(await screen.findByText('Chưa có giao dịch điểm nào.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Xóa tất cả bộ lọc' })).not.toBeInTheDocument()
  })

  it('phân trang: "trước" bị khoá ở trang 1, bấm trang 2 → page=2', async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ ...transactions[0], id: `id${i}`, transactionCode: `PT${i}` }))
    const { calls, user } = setup({
      list: (p) => ({ data: many, meta: { page: Number(p.get('page')), limit: 10, total: 25, counts: { all: 25, plus: 25, minus: 0 } } }),
    })
    const pager = await screen.findByRole('navigation', { name: 'Phân trang' })
    expect(screen.getByText(/Hiển thị/)).toHaveTextContent('Hiển thị 10 trên tổng số 25 giao dịch')
    expect(within(pager).getByRole('button', { name: 'Trang trước' })).toBeDisabled()
    expect(within(pager).getByRole('button', { name: 'Trang 1' })).toHaveAttribute('aria-current', 'page')
    expect(within(pager).getByRole('button', { name: 'Trang 3' })).toBeInTheDocument()

    await user.click(within(pager).getByRole('button', { name: 'Trang 2' }))
    await waitFor(() => expect(lastCall(calls).page).toBe('2'))
    await waitFor(() => expect(within(pager).getByRole('button', { name: 'Trang 2' })).toHaveAttribute('aria-current', 'page'))
  })

  it('modal quy chế: chưa có nội dung → để trống; đóng bằng "Đã hiểu quy chế" và Esc', async () => {
    const { user } = setup()
    await screen.findByTestId('wallet-balance')

    await user.click(screen.getByRole('button', { name: 'Biểu phí & Quy chế' }))
    const dialog = screen.getByRole('dialog', { name: 'Quy Chế Tích & Tiêu Điểm' })
    expect(dialog).toHaveTextContent('Quán chưa công bố quy chế tích & tiêu điểm.')
    await user.click(within(dialog).getByRole('button', { name: 'Đã hiểu quy chế' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Quy tắc tích lũy' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('chức năng chưa làm (xuất Excel, đổi voucher) gắn "Sắp ra mắt"; menu Trang chủ chuyển màn', async () => {
    const { onNavigate, user } = setup()
    await screen.findByTestId('wallet-balance')
    expect(screen.getByRole('button', { name: 'Xuất sao kê Excel' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Đổi Voucher Ngay' })).toHaveAttribute('title', 'Sắp ra mắt')

    await user.click(within(screen.getByRole('navigation', { name: 'Menu chính' })).getByRole('button', { name: 'Trang chủ' }))
    expect(onNavigate).toHaveBeenCalledWith('home')
  })

  it('QR thẻ thành viên từ header mở modal', async () => {
    const { user } = setup()
    await screen.findByTestId('wallet-balance')
    await user.click(screen.getByRole('button', { name: 'Mở menu tài khoản' }))
    await user.click(screen.getByRole('menuitem', { name: 'Mã QR thẻ thành viên' }))
    expect(screen.getByRole('dialog', { name: 'Mã thẻ hội viên điện tử' })).toHaveTextContent('KH000001')
  })

  it('401 → xoá token, về đăng nhập', async () => {
    localStorage.setItem('accessToken', 'old')
    server.use(http.get(SUMMARY_URL, () => fail(401, 'UNAUTHENTICATED')))
    const onLogout = vi.fn()
    server.use(http.get(LIST_URL, () => fail(401, 'UNAUTHENTICATED')))
    render(<PointWallet onLogout={onLogout} onNavigate={vi.fn()} />)
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it.each([
    [403, 'FORBIDDEN', 'Trang này chỉ dành cho khách hàng.'],
    [404, 'NOT_FOUND', 'Không tìm thấy hồ sơ hội viên của bạn. Nếu bạn chưa tham gia quán nào, bấm "Chọn quán" ở góc trên để tham gia.'],
    [423, 'ACCOUNT_LOCKED', 'Tài khoản đang bị khóa, vui lòng liên hệ quán.'],
    [500, 'INTERNAL_ERROR', 'Có lỗi xảy ra, vui lòng thử lại.'],
  ])('%i %s → thông báo lỗi', async (status, code, message) => {
    server.use(
      http.get(SUMMARY_URL, () => fail(status, code)),
      http.get(LIST_URL, () => fail(status, code)),
    )
    render(<PointWallet onLogout={vi.fn()} onNavigate={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
  })

  it('mất mạng → báo lỗi, "Thử lại" tải lại', async () => {
    let fails = true
    server.use(
      http.get(SUMMARY_URL, () => (fails ? HttpResponse.error() : HttpResponse.json({ success: true, data: summary }))),
      http.get(LIST_URL, () => HttpResponse.json({ success: true, data: transactions, meta: listMeta })),
    )
    const user = userEvent.setup()
    render(<PointWallet onLogout={vi.fn()} onNavigate={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
    fails = false
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByTestId('wallet-balance')).toHaveTextContent('150')
  })

  it('danh sách lỗi (400 VALIDATION_ERROR) → báo lỗi trong khối danh sách, "Thử lại" gọi lại', async () => {
    let fails = true
    server.use(
      http.get(SUMMARY_URL, () => HttpResponse.json({ success: true, data: summary })),
      http.get(LIST_URL, () =>
        fails ? fail(400, 'VALIDATION_ERROR') : HttpResponse.json({ success: true, data: transactions, meta: listMeta }),
      ),
    )
    const user = userEvent.setup()
    render(<PointWallet onLogout={vi.fn()} onNavigate={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Bộ lọc không hợp lệ')
    expect(screen.getByTestId('wallet-balance')).toBeInTheDocument() // phần ví vẫn hiện
    fails = false
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText('Tích điểm hóa đơn HD-9088')).toBeInTheDocument()
  })
})
