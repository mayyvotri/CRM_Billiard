import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import BossDashboard, { AUTO_REFRESH_MS } from './BossDashboard'
import AdminLayout from './AdminLayout'
import { AdminNavContext } from './adminUiUtils'

const DASHBOARD_URL = '/api/v1/reports/dashboard'
const boss = { fullName: 'Trần Hoàng Long', role: 'BOSS' }

// docs-api/reports.yaml → examples.rong
const emptyData = {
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

// docs-api/reports.yaml → examples.coDuLieu
const fullData = {
  ...emptyData,
  isEmpty: false,
  customers: { total: 3842, new: 42, newPrevious: 36, newChangePercent: 16.7, active: 328, activePrevious: 350, activeChangePercent: -6.3 },
  points: { issued: 3480, spent: 1850, transactionCount: 96, issuedPrevious: 3100, spentPrevious: 2000, issuedChangePercent: 12.3, spentChangePercent: -7.5 },
  campaigns: [
    {
      id: 'k1',
      name: 'Chiến dịch Giờ Vàng Mùa Hè',
      description: 'Ưu đãi giảm 20% bàn Pocket trước 17:00',
      claimMode: 'FREE',
      pointsRequired: 0,
      claimStartAt: '2026-11-20T01:00:00.000Z',
      claimEndAt: '2026-11-30T16:59:59.000Z',
      totalQuantity: 500,
      remainingQuantity: 50,
      issuedCount: 450,
      usedCount: 328,
      usageRate: 72.9,
    },
  ],
  topCustomers: [
    { id: 'c1', customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0903***882', customerTier: 'MEMBER', pointsEarned: 185, pointBalance: 1250, totalSpent: 1850000 },
    { id: 'c2', customerCode: 'KH000002', fullName: 'Trần Tuấn Hưng', phone: '0918***419', customerTier: 'MEMBER', pointsEarned: 92, pointBalance: 300, totalSpent: 920000 },
  ],
  recentActivities: [
    {
      id: 'a1',
      transactionCode: 'PT00000096',
      type: 'CLAIM_VOUCHER',
      points: -200,
      description: 'Đổi điểm lấy voucher Giờ Vàng Pocket -50k',
      customer: { id: 'c1', fullName: 'Nguyễn Văn Minh', customerCode: 'KH000001' },
      createdAt: '2026-11-22T07:30:00.000Z', // 14:30 VN
    },
    {
      id: 'a2',
      transactionCode: 'PT00000095',
      type: 'EARN',
      points: 125,
      description: 'Tích điểm hóa đơn HD-2026-1121',
      customer: { id: 'c2', fullName: 'Trần Tuấn Hưng', customerCode: 'KH000002' },
      createdAt: '2026-11-20T12:45:00.000Z', // 19:45 20/11 VN
    },
  ],
  setup: { pointConfig: true, pos: false, campaign: true, done: 2, total: 3 },
}

const emptyBoard = { date: '2026-11-22', summary: { working: 0, notIn: 0, late: 0, missingOut: 0 }, rows: [] }
const ok = (data: unknown) => HttpResponse.json({ success: true, data })
const fail = (status: number, code: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message: code, ...(details ? { details } : {}) } }, { status })

function useDashboard(handler: (qs: URLSearchParams) => Response | ReturnType<typeof HttpResponse.json>) {
  const calls: URLSearchParams[] = []
  let auth = ''
  server.use(
    http.get('/api/v1/attendance', () => ok(emptyBoard)),
    http.get(DASHBOARD_URL, ({ request }) => {
      auth = request.headers.get('Authorization') ?? ''
      const qs = new URL(request.url).searchParams
      calls.push(qs)
      return handler(qs)
    }),
  )
  return { calls, auth: () => auth }
}

function renderDashboard() {
  localStorage.setItem('accessToken', 'token-boss')
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  const user = userEvent.setup()
  render(<BossDashboard user={boss} onLogout={onLogout} onNavigate={onNavigate} />)
  return { onLogout, onNavigate, user }
}

describe('BossDashboard (M30, UC-54)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('TC-M30-01 rỗng: KPI = 0, "đã sẵn sàng vận hành", checklist 0/3, Xuất báo cáo bị khoá; gọi API kèm Bearer', async () => {
    const { calls, auth } = useDashboard(() => ok(emptyData))
    renderDashboard()
    expect(await screen.findByRole('heading', { name: 'Chưa có dữ liệu vận hành trong chu kỳ này' })).toBeInTheDocument()
    expect(screen.getByText('Hệ thống Điểm Hẹn CRM đã sẵn sàng vận hành')).toBeInTheDocument()
    expect(screen.getByLabelText('Tiến độ 0/3')).toHaveTextContent('Đã hoàn thành 0/3')
    expect(screen.getByRole('button', { name: /Xuất Excel/ })).toBeDisabled()

    const kpis = screen.getByRole('region', { name: 'Chỉ số tổng quan' })
    expect(kpis).not.toHaveTextContent('Doanh thu')
    expect(kpis).toHaveTextContent('Hội viên mới gia nhập0thành viên')
    expect(kpis).toHaveTextContent('Điểm thưởng đã cấp0điểm')
    // Không có hero / bảng khi rỗng
    expect(screen.queryByText(/Chào Boss/)).not.toBeInTheDocument()
    expect(calls[0].get('range')).toBe('today')
    expect(auth()).toBe('Bearer token-boss')
  })

  it('TC-M30-02: từng bước khởi động đã xong → dấu tích + tiến độ 2/3; bước chưa xong là "Sắp ra mắt"', async () => {
    useDashboard(() => ok({ ...emptyData, setup: { pointConfig: true, pos: false, campaign: true, done: 2, total: 3 } }))
    renderDashboard()
    expect(await screen.findByLabelText('Tiến độ 2/3')).toBeInTheDocument()
    expect(screen.getByRole('listitem', { name: 'Bước 1: Cài đặt tỷ lệ tích điểm (đã hoàn thành)' })).toHaveTextContent('Đã hoàn thành')
    const pos = screen.getByRole('listitem', { name: 'Bước 2: Đồng bộ POS bàn Pocket / Carom' })
    expect(within(pos).getByRole('button', { name: /Kết nối POS/ })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('listitem', { name: 'Bước 3: Phát hành Voucher chào mừng (đã hoàn thành)' })).toBeInTheDocument()
  })

  it('TC-M30-03 có dữ liệu: hero, KPI khách/điểm khớp API; không hiện doanh thu, hóa đơn (KiotViet tính)', async () => {
    useDashboard(() => ok(fullData))
    renderDashboard()
    expect(await screen.findByRole('heading', { level: 1, name: 'Chào Boss Trần Hoàng Long 👋' })).toBeInTheDocument()

    const cust = screen.getByRole('region', { name: 'Chỉ số khách hàng' })
    expect(cust).toHaveTextContent('Tổng khách hàng3.842')
    expect(cust).toHaveTextContent('Khách hàng mới42 hội viên')
    expect(cust).toHaveTextContent('+16,7%so với hôm qua')
    expect(cust).toHaveTextContent('−6,3%')
    expect(cust).toHaveTextContent('+1,1%') // 42 / (3842 − 42)

    expect(screen.getByTestId('points-issued')).toHaveTextContent('+3.480 điểm')
    expect(screen.getByTestId('points-spent')).toHaveTextContent('−1.850 điểm')
    const main = screen.getByRole('main')
    expect(main).not.toHaveTextContent(/doanh thu/i)
    expect(main).not.toHaveTextContent('Số lượng hóa đơn')
    expect(screen.getByRole('button', { name: /Xuất Excel/ })).toHaveAttribute('aria-disabled', 'true')
  })

  it('chiến dịch đang chạy: tỷ lệ dùng, đã phát / đã dùng / còn lại', async () => {
    useDashboard(() => ok(fullData))
    renderDashboard()
    const card = await screen.findByRole('region', { name: 'Chiến dịch đang chạy' })
    expect(card).toHaveTextContent('Chiến dịch Giờ Vàng Mùa Hè')
    expect(card).toHaveTextContent('72,9%')
    expect(card).toHaveTextContent('Đã phát hành:450 mã')
    expect(card).toHaveTextContent('Đã sử dụng:328 mã')
    expect(card).toHaveTextContent('Còn lại:50 / 500 mã')
    expect(card).toHaveTextContent('Hạn nhận: 30/11/2026')
  })

  it('TC-M30-07: khách nổi bật – SĐT dạng "0903 ••• 882"; "Xem toàn bộ hội viên" Sắp ra mắt', async () => {
    useDashboard(() => ok(fullData))
    renderDashboard()
    const table = await screen.findByRole('region', { name: 'Khách hàng nổi bật' })
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(rows[1]).toHaveTextContent('NMNguyễn Văn Minh0903 ••• 882')
    expect(rows[1]).toHaveTextContent('+185 điểm')
    expect(rows[1]).toHaveTextContent('1.850.000đ')
    expect(table).toHaveTextContent('Hiển thị 2 hội viên tiêu biểu trong tổng 3.842 khách')
    expect(within(table).getByRole('button', { name: 'Xem toàn bộ hội viên →' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('TC-M30-08: hoạt động gần đây đúng thứ tự, giờ VN; hôm nay chỉ hiện giờ', async () => {
    useDashboard(() => ok(fullData))
    renderDashboard()
    const feed = await screen.findByRole('region', { name: 'Hoạt động gần đây' })
    const items = within(feed).getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Nguyễn Văn Minh · Đổi điểm lấy voucher')
    expect(items[0]).toHaveTextContent('14:30')
    expect(items[0]).toHaveTextContent('−200 điểm')
    expect(items[1]).toHaveTextContent('20/11/2026 19:45')
    expect(items[1]).toHaveTextContent('+125 điểm')
    expect(within(feed).getByRole('button', { name: /Xem nhật ký kiểm toán/ })).toHaveAttribute('aria-disabled', 'true')
  })

  it('chưa có chiến dịch / khách / hoạt động → các khối hiện trạng thái trống', async () => {
    useDashboard(() => ok({ ...fullData, campaigns: [], topCustomers: [], recentActivities: [] }))
    renderDashboard()
    expect(await screen.findByText('Chưa có chiến dịch đang chạy')).toBeInTheDocument()
    expect(screen.getByText('Chưa có hội viên tích điểm trong kỳ này.')).toBeInTheDocument()
    expect(screen.getByText('Chưa có hoạt động nào.')).toBeInTheDocument()
  })

  it('TC-M30-04: đổi kỳ 7 ngày / 30 ngày / tùy chọn → gửi đúng query', async () => {
    const { calls } = useDashboard(() => ok(fullData))
    const { user } = renderDashboard()
    await screen.findByText(/Chào Boss/)
    const group = screen.getByRole('group', { name: 'Khoảng thời gian' })
    await user.click(within(group).getByRole('button', { name: '7 ngày' }))
    await waitFor(() => expect(calls.at(-1)?.get('range')).toBe('7d'))
    expect(within(group).getByRole('button', { name: '7 ngày' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(group).getByRole('button', { name: '30 ngày' }))
    await waitFor(() => expect(calls.at(-1)?.get('range')).toBe('30d'))

    // Tùy chọn: chưa gọi API tới khi bấm Áp dụng
    const before = calls.length
    await user.click(within(group).getByRole('button', { name: 'Tùy chọn' }))
    const form = screen.getByRole('form', { name: 'Khoảng thời gian tùy chọn' })
    expect(within(form).getByRole('button', { name: 'Áp dụng' })).toBeDisabled()
    await user.type(within(form).getByLabelText('Từ ngày'), '2026-11-01')
    await user.type(within(form).getByLabelText('Đến ngày'), '2026-11-10')
    expect(calls).toHaveLength(before)
    await user.click(within(form).getByRole('button', { name: 'Áp dụng' }))
    await waitFor(() => expect(calls.at(-1)?.get('range')).toBe('custom'))
    expect(calls.at(-1)?.get('from')).toBe('2026-11-01')
    expect(calls.at(-1)?.get('to')).toBe('2026-11-10')
  })

  it('khối "Nhân viên hôm nay": số đang làm / vắng / trễ / quên tan ca, ai đang trong ca; mở Lịch & Chấm công', async () => {
    useDashboard(() => ok(fullData))
    const row = (id: string, fullName: string, status: string) => ({ staff: { id, fullName, position: null }, status, checkInAt: null, plannedStartAt: null })
    server.use(http.get('/api/v1/attendance', () => ok({ ...emptyBoard, summary: { ...emptyBoard.summary, working: 1, notIn: 1 }, rows: [row('u1', 'Lê Mai', 'WORKING'), row('u2', 'Võ Phát', 'NOT_IN')] })))
    const { user, onNavigate } = renderDashboard()
    const box = await screen.findByRole('region', { name: 'Nhân viên hôm nay' })
    await waitFor(() => expect(box).toHaveTextContent('Đang trong ca: Lê Mai.'))
    expect(box).toHaveTextContent('Đang làm1')
    await user.click(within(box).getByRole('button', { name: /Lịch & Chấm công/ }))
    expect(onNavigate).toHaveBeenCalledWith('shiftBoard')
  })

  it('TC-M30-11: "Tự động (30s)" làm mới số liệu; tắt thì dừng', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { calls } = useDashboard(() => ok(fullData))
    const { user } = renderDashboard()
    await screen.findByText(/Chào Boss/)
    expect(calls).toHaveLength(1)
    await act(async () => {
      vi.advanceTimersByTime(AUTO_REFRESH_MS)
    })
    await waitFor(() => expect(calls).toHaveLength(2))
    // Làm mới không xoá số liệu đang hiển thị
    expect(screen.getByText(/Chào Boss/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Tự động (30s)' }))
    expect(screen.getByRole('button', { name: 'Tự động: Tắt' })).toHaveAttribute('aria-pressed', 'false')
    await act(async () => {
      vi.advanceTimersByTime(AUTO_REFRESH_MS * 2)
    })
    expect(calls).toHaveLength(2)
  })

  it('thao tác nhanh: "Sắp ra mắt"; ô tìm ⌘K đã dùng được', async () => {
    useDashboard(() => ok(fullData))
    renderDashboard()
    const quick = await screen.findByRole('navigation', { name: 'Thao tác nhanh' })
    for (const name of ['Tạo đơn POS', 'Tạo chiến dịch', 'Import dữ liệu', 'Xem báo cáo']) {
      expect(within(quick).getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true')
    }
    expect(screen.getByRole('combobox', { name: 'Tìm nhanh toàn cục' })).toBeEnabled()
  })

  it('TC-M30-13: menu tài khoản – Hồ sơ cá nhân mở trang hồ sơ (16/12/2026); Đăng xuất → xoá token', async () => {
    useDashboard(() => ok(emptyData))
    const { user, onLogout, onNavigate } = renderDashboard()
    await user.click(screen.getByRole('button', { name: 'Tài khoản Trần Hoàng Long' }))
    await user.click(within(screen.getByRole('menu', { name: 'Tài khoản' })).getByRole('menuitem', { name: 'Hồ sơ cá nhân' }))
    expect(onNavigate).toHaveBeenCalledWith('profile')
    await user.click(screen.getByRole('button', { name: 'Tài khoản Trần Hoàng Long' }))
    const menu = screen.getByRole('menu', { name: 'Tài khoản' })
    await user.click(within(menu).getByRole('menuitem', { name: 'Đăng xuất' }))
    expect(onLogout).toHaveBeenCalled()
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('sidebar: Dashboard đang chọn, mục chưa có màn là "Sắp ra mắt"', async () => {
    useDashboard(() => ok(emptyData))
    renderDashboard()
    const menu = screen.getByRole('complementary', { name: 'Menu quản trị' })
    expect(within(menu).getByRole('button', { name: 'Tổng quan quán' })).toHaveAttribute('aria-current', 'page')
    // Hạng thành viên (14/12/2026) đã có màn → không còn "Sắp ra mắt"
    expect(within(menu).getByRole('button', { name: 'Hạng thành viên VIP' })).not.toHaveAttribute('aria-disabled')
    // M19 đã có màn → không còn "Sắp ra mắt"
    expect(within(menu).getByRole('button', { name: 'Danh sách hội viên' })).not.toHaveAttribute('aria-disabled')
  })

  it('menu dọc dạng nhóm: chỉ hiện nhóm chính; mở menu rồi bấm tên nhóm mới xổ mục con (mỗi lúc 1 nhóm)', async () => {
    useDashboard(() => ok(emptyData))
    renderDashboard()
    const user = userEvent.setup()
    const menu = screen.getByRole('complementary', { name: 'Menu quản trị' })
    const head = (name: string) => within(menu).getByRole('button', { name })
    for (const name of ['Tổng quan', 'Khách hàng', 'Bán hàng', 'Loyalty & Ưu đãi', 'Hệ thống']) expect(head(name)).toHaveAttribute('aria-controls')
    // Menu đang thu gọn → không nhóm nào xổ ra
    expect(head('Loyalty & Ưu đãi')).toHaveAttribute('aria-expanded', 'false')
    const loyaltyList = document.getElementById(head('Loyalty & Ưu đãi').getAttribute('aria-controls')!)!
    expect(loyaltyList).toHaveAttribute('inert')
    // Tab vào menu → mở rộng; bấm nhóm → xổ ra, nhóm khác đóng lại
    head('Tổng quan').focus()
    await user.click(head('Loyalty & Ưu đãi'))
    await waitFor(() => expect(head('Loyalty & Ưu đãi')).toHaveAttribute('aria-expanded', 'true'))
    expect(loyaltyList).not.toHaveAttribute('inert')
    expect(within(loyaltyList).getByRole('button', { name: 'Tích & Đổi điểm' })).toBeInTheDocument()
    expect(head('Tổng quan')).toHaveAttribute('aria-expanded', 'false')
    // Bấm lại → thu vào
    await user.click(head('Loyalty & Ưu đãi'))
    await waitFor(() => expect(head('Loyalty & Ưu đãi')).toHaveAttribute('aria-expanded', 'false'))
  })

  it('menu ngăn kéo (điện thoại): nhóm chứa màn đang mở xổ sẵn; ấn nhóm khác thì xổ nhóm đó, đóng nhóm cũ', async () => {
    useDashboard(() => ok(emptyData))
    renderDashboard()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Mở menu' }))
    const drawer = screen.getByRole('complementary', { name: 'Menu quản trị (di động)' })
    const head = (name: string) => within(drawer).getByRole('button', { name })
    expect(head('Tổng quan')).toHaveAttribute('aria-expanded', 'true')
    expect(head('Khách hàng')).toHaveAttribute('aria-expanded', 'false')
    const customers = document.getElementById(head('Khách hàng').getAttribute('aria-controls')!)!
    expect(customers).toHaveAttribute('inert')
    await user.click(head('Khách hàng'))
    expect(head('Khách hàng')).toHaveAttribute('aria-expanded', 'true')
    expect(customers).not.toHaveAttribute('inert')
    expect(head('Tổng quan')).toHaveAttribute('aria-expanded', 'false')
    expect(within(customers).getByRole('button', { name: 'Danh sách hội viên' })).toBeInTheDocument()
  })

  it('TC-M30-14: 403 → báo không có quyền; 401 → về đăng nhập', async () => {
    useDashboard(() => fail(403, 'FORBIDDEN'))
    renderDashboard()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn không có quyền xem Dashboard tổng quan.')
  })

  it('401 → xoá token, về đăng nhập', async () => {
    useDashboard(() => fail(401, 'UNAUTHENTICATED'))
    const { onLogout } = renderDashboard()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('400 khoảng tùy chọn sai → hiện lỗi từ details; 500 / mất mạng → Thử lại', async () => {
    let mode: 'bad' | 'server' | 'network' | 'ok' = 'ok'
    useDashboard((qs) => {
      if (qs.get('range') === 'custom') return fail(400, 'VALIDATION_ERROR', [{ field: 'query.to', message: 'Khoảng thời gian tối đa 366 ngày' }])
      if (mode === 'server') return fail(500, 'INTERNAL_ERROR')
      if (mode === 'network') return HttpResponse.error()
      return ok(fullData)
    })
    const { user } = renderDashboard()
    await screen.findByText(/Chào Boss/)
    await user.click(screen.getByRole('button', { name: 'Tùy chọn' }))
    await user.type(screen.getByLabelText('Từ ngày'), '2024-01-01')
    await user.type(screen.getByLabelText('Đến ngày'), '2026-11-10')
    await user.click(screen.getByRole('button', { name: 'Áp dụng' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Khoảng thời gian tối đa 366 ngày')

    mode = 'server'
    await user.click(screen.getByRole('button', { name: 'Hôm nay' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Có lỗi xảy ra, vui lòng thử lại.')
    mode = 'network'
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText(/Không kết nối được máy chủ/)).toBeInTheDocument()
    mode = 'ok'
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText(/Chào Boss/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('Tìm nhanh toàn cục trên header quản trị', () => {
  const cus = { id: 'c1', customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0912345678', birthday: null, note: '', favoriteGame: null, pointBalance: 1250, totalSpent: 0, totalVisits: 0, customerTier: 'MEMBER', status: 'ACTIVE', hasAccount: true, createdAt: '2026-11-19T08:30:00.000Z', mergedIntoCode: null }
  const ok = (data: unknown, meta: unknown = { page: 1, limit: 5, total: 1 }) => HttpResponse.json({ success: true, data, meta })

  function setupSearch(role = 'BOSS') {
    const calls: string[] = []
    server.use(
      http.get('/api/v1/customers', ({ request }) => (calls.push('customers ' + new URL(request.url).searchParams.get('q')), ok([cus, { ...cus, id: 'm', fullName: 'Hồ sơ đã gộp', status: 'MERGED' }]))),
      http.get('/api/v1/invoices', () => ok([{ id: 'i1', invoiceCode: 'HD-0001', status: 'PAID', customer: null, area: null, tableCode: null, totalAmount: 250000, paymentMethod: 'CASH', paidAt: null, attach: null, createdAt: '2026-12-01T00:00:00.000Z' }])),
      http.get('/api/v1/catalog/tables', () => ok([{ id: 't1', tableCode: 'P01', area: 'POCKET', name: 'Bàn Minh Long', description: '', hourlyRate: 60000, status: 'ACTIVE', liveStatus: 'AVAILABLE', maintenanceNote: null, maintenanceUntil: null }], { summary: {} })),
      http.get('/api/v1/vouchers/templates', () => ok([])),
      http.get('/api/v1/stores', () => ok([{ id: 's1', code: 'CH001', name: 'Điểm Hẹn Minh Khai', address: null, phone: null, status: 'ACTIVE' }])),
      http.get('/api/v1/rewards/redemptions/by-code/:code', ({ params }) => ok({ id: 'r1', redemptionCode: params.code, status: 'PENDING', pointsUsed: 450, customer: { id: 'c1', customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: null, customerTier: 'MEMBER' }, reward: { id: 'w', name: 'Nước suối', category: 'DRINK', imageUrl: null } })),
    )
    localStorage.setItem('accessToken', 'token-boss')
    const onNavigate = vi.fn()
    const openCustomer = vi.fn()
    const openStore = vi.fn()
    const user = userEvent.setup()
    render(
      <AdminNavContext.Provider value={{ openCustomer, openStore }}>
        <AdminLayout page="customers" user={{ fullName: 'Chủ', role }} onNavigate={onNavigate} onLogout={vi.fn()}>
          <div />
        </AdminLayout>
      </AdminNavContext.Provider>,
    )
    return { user, onNavigate, openCustomer, openStore, calls, input: screen.getByRole('combobox', { name: 'Tìm nhanh toàn cục' }) }
  }

  it('gõ tên → nhóm Hội viên / Hóa đơn / Bàn chơi; bỏ hồ sơ đã gộp; bấm hội viên → mở hồ sơ', async () => {
    const { user, input, openCustomer, calls } = setupSearch()
    await user.type(input, 'minh')
    const list = await screen.findByRole('listbox', { name: 'Kết quả tìm nhanh' })
    await within(list).findByText('Nguyễn Văn Minh')
    expect(within(list).queryByText('Hồ sơ đã gộp')).not.toBeInTheDocument()
    expect(list).toHaveTextContent('KH000001 · 0912 345 678 · 1.250 điểm')
    expect(list).toHaveTextContent('Bàn chơi')
    expect(list).toHaveTextContent('P01 · Bàn Minh Long')
    expect(list).toHaveTextContent('HD-0001')
    expect(calls).toEqual(['customers minh']) // chờ gõ xong mới tìm (debounce)
    await user.click(within(list).getByText('Nguyễn Văn Minh'))
    expect(openCustomer).toHaveBeenCalledWith('c1')
    expect(input).toHaveValue('')
  })

  it('tìm chức năng không dấu + bàn phím ↓ / Enter; Esc đóng', async () => {
    const { user, input, onNavigate } = setupSearch()
    await user.type(input, 'tich diem')
    const list = await screen.findByRole('listbox', { name: 'Kết quả tìm nhanh' })
    expect(within(list).getByRole('option', { name: /Tích & Đổi điểm/ })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{Enter}')
    expect(onNavigate).toHaveBeenCalledWith('pointDesk')
    await user.type(input, 'giao dich')
    await screen.findByRole('listbox')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('mã nhận quà RED-… → mở màn Quà tặng; hóa đơn chưa gắn khách thì không bấm được', async () => {
    const { user, input, onNavigate } = setupSearch()
    await user.type(input, 'RED-2026-00001')
    const opt = await screen.findByRole('option', { name: /RED-2026-00001 · Nước suối/ })
    expect(screen.getByRole('option', { name: /HD-0001/ })).toHaveAttribute('aria-disabled', 'true')
    await user.click(opt)
    expect(onNavigate).toHaveBeenCalledWith('rewards')
  })

  it('gõ phần đầu mã voucher → nhóm "Voucher của khách" gợi ý nhiều mã; bấm → mở hồ sơ khách ở tab Voucher', async () => {
    const { user, input, openCustomer } = setupSearch()
    let asked: string | null = ''
    const cv = (id: string, voucherCode: string, status: string) => ({
      id, voucherCode, status, claimMode: 'FREE', pointsUsed: 0, campaignId: null,
      issuedAt: '2026-12-20T03:00:00.000Z', expiresAt: '2026-12-30T03:00:00.000Z', usedAt: null, daysLeft: 9, expiringSoon: false, lockedAt: null,
      voucher: { id: 'v1', name: 'Giảm 50.000đ giờ chơi', description: '', discountType: 'FIXED', discountValue: 50000, maxDiscountAmount: null, minInvoiceAmount: 200000, applicableCategories: [], applicableAreas: [], stackingPolicy: 'NONE' },
      campaign: null,
      customer: { id: 'c-' + id, customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0912***678', customerTier: 'GOLD', status: 'ACTIVE' },
    })
    server.use(
      http.get('/api/v1/vouchers/search', ({ request }) => {
        asked = new URL(request.url).searchParams.get('q')
        return ok([cv('1', 'SUMMER-7KQ2XA', 'AVAILABLE'), cv('2', 'SUMMER-9ZZ001', 'REDEEMED')])
      }),
    )
    await user.type(input, 'summ')
    const opt = await screen.findByRole('option', { name: /SUMMER-7KQ2XA · Giảm 50.000đ giờ chơi/ })
    expect(opt).toHaveTextContent('Còn dùng được · Nguyễn Văn Minh (KH000001) · HSD 30/12/2026')
    expect(screen.getByRole('option', { name: /SUMMER-9ZZ001/ })).toHaveTextContent('Đã dùng')
    expect(asked).toBe('summ')
    await user.click(screen.getByRole('option', { name: /SUMMER-9ZZ001/ }))
    expect(openCustomer).toHaveBeenCalledWith('c-2', 'vouchers')
  })

  it('gõ tên khách (có dấu cách) → vẫn hỏi gợi ý voucher và hiện nhóm "Voucher của khách"', async () => {
    const { user, input } = setupSearch()
    let asked: string | null = ''
    server.use(
      http.get('/api/v1/vouchers/search', ({ request }) => {
        asked = new URL(request.url).searchParams.get('q')
        return ok([
          {
            id: 'cv9', voucherCode: 'VC8M3PQ2ZZ', status: 'AVAILABLE', claimMode: 'FREE', pointsUsed: 0, campaignId: null,
            issuedAt: '2026-12-20T03:00:00.000Z', expiresAt: '2026-12-30T03:00:00.000Z', usedAt: null, daysLeft: 9, expiringSoon: false, lockedAt: null,
            voucher: { id: 'v1', name: 'Giảm 10%', description: '', discountType: 'PERCENT', discountValue: 10, maxDiscountAmount: null, minInvoiceAmount: 0, applicableCategories: [], applicableAreas: [], stackingPolicy: 'NONE' },
            campaign: null,
            customer: { id: 'c9', customerCode: 'KH000009', fullName: 'Nguyễn Văn Minh', phone: '0912***678', customerTier: 'GOLD', status: 'ACTIVE' },
          },
        ])
      }),
    )
    await user.type(input, 'van minh')
    const opt = await screen.findByRole('option', { name: /VC8M3PQ2ZZ · Giảm 10%/ })
    expect(opt).toHaveTextContent('Nguyễn Văn Minh (KH000009)')
    expect(asked).toBe('van minh')
  })

  it('không có kết quả → thông báo; ⌘K / Ctrl+K nhảy vào ô tìm', async () => {
    const { user, input } = setupSearch()
    server.use(http.get('/api/v1/customers', () => ok([])), http.get('/api/v1/invoices', () => ok([])))
    await user.keyboard('{Control>}k{/Control}')
    expect(input).toHaveFocus()
    await user.type(input, 'zzzz')
    expect(await screen.findByText('Không tìm thấy kết quả cho “zzzz”.')).toBeInTheDocument()
  })

  it('ADMIN: tìm quán → mở chi tiết quán; không gọi API hội viên', async () => {
    const { user, input, openStore, calls } = setupSearch('ADMIN')
    await user.type(input, 'minh khai')
    await user.click(await screen.findByRole('option', { name: /Điểm Hẹn Minh Khai/ }))
    expect(openStore).toHaveBeenCalledWith('s1')
    expect(calls).toEqual([])
  })
})
