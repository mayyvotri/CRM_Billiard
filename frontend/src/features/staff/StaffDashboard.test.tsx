import { act, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import StaffDashboard, { AUTO_REFRESH_MS } from './StaffDashboard'

const DASHBOARD_URL = '/api/v1/staff/dashboard'
const staffUser = { fullName: 'Trần Thảo', role: 'STAFF', staffType: 'COUNTER' as const }
const H = 3_600_000
const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString()

// docs-api/staff.yaml → ví dụ getStaffDashboard
function makeData(over: Record<string, unknown> = {}) {
  return {
    staff: { id: 's1', fullName: 'Trần Thảo', employeeCode: 'NV-0904', position: 'Thu ngân ca tối' },
    shift: { id: 'sh1', name: 'Ca tối', shiftDate: '2026-11-23', startAt: iso(-205 * 60_000), endAt: null, status: 'OPEN', workedMinutes: 205 },
    period: { range: 'today', effectiveRange: 'today', from: iso(-205 * 60_000), to: iso(0), previousFrom: iso(-410 * 60_000), previousTo: iso(-205 * 60_000) },
    kpis: {
      paidInvoices: { value: 28, previous: 25, changePercent: 12, pendingCount: 3 },
      revenue: { value: 14_850_000, previous: 13_686_636, changePercent: 8.5, cash: 5_200_000, transfer: 9_650_000, other: 0 },
      membersServed: { value: 22, previous: 19, changePercent: 15.8, newMembers: 4 },
      handedOut: { value: 16, previous: 0, changePercent: null, vouchers: 11, gifts: 5 },
    },
    chart: {
      granularity: 'hour',
      peakStartAt: '2026-11-23T12:00:00.000Z',
      buckets: [
        { startAt: '2026-11-23T09:00:00.000Z', label: '16:00', invoices: 12, revenue: 3_000_000, future: false, current: false },
        { startAt: '2026-11-23T12:00:00.000Z', label: '19:00', invoices: 16, revenue: 4_350_000, future: false, current: true },
        { startAt: '2026-11-23T13:00:00.000Z', label: '20:00', invoices: 0, revenue: 0, future: true, current: false },
      ],
    },
    tasks: [
      { type: 'PENDING_INVOICE', id: 'i1', invoiceCode: 'HD-TEMP-04', area: 'POCKET', tableCode: 'P06', summary: 'Giờ chơi Pocket + 2 Monster lon', totalAmount: 220_000, createdAt: iso(-H) },
      { type: 'UNATTACHED_INVOICE', id: 'i2', invoiceCode: 'HD-8921', area: 'CARAM', tableCode: 'C02', totalAmount: 340_000, paidAt: iso(-5.25 * H), attachDeadline: iso(18.75 * H + 30_000) },
      {
        type: 'REDEMPTION_PICKUP',
        id: 'r1',
        redemptionCode: 'RED-992',
        rewardName: 'Cà phê Muối',
        customer: { id: 'c1', customerCode: 'KH000001', fullName: 'Hoàng Nam', phone: '0912***456' },
        pickupDeadline: iso(7 * 24 * H),
        createdAt: iso(-H),
      },
      {
        type: 'ADJUSTMENT_REQUEST',
        id: 'a1',
        status: 'PENDING_APPROVAL',
        points: 200,
        reason: 'Lỗi hệ thống tích giờ bàn P.04',
        reviewNote: null,
        customer: { id: 'c1', customerCode: 'KH000001', fullName: 'Hoàng Nam', phone: '0912***456' },
        createdAt: iso(-H),
        reviewedAt: null,
      },
    ],
    activities: [
      { type: 'INVOICE_PAID', at: iso(-10 * 60_000), referenceId: 'i9', referenceCode: 'HD-9088', area: 'POCKET', tableCode: 'P02', amount: 340_000, paymentMethod: 'TRANSFER', customer: null },
      { type: 'CUSTOMER_CREATED', at: iso(-H), referenceId: 'c2', referenceCode: 'KH008821', customer: { id: 'c2', customerCode: 'KH008821', fullName: 'Anh Tuấn', phone: '0908***812' } },
    ],
    campaigns: [
      {
        id: 'k1',
        code: 'CMP-2026-001',
        name: 'Săn Giờ Vàng Hè 2026',
        description: 'Giảm tiền bàn Pocket trước 17:00',
        claimMode: 'FREE',
        pointsRequired: 0,
        claimEndAt: null,
        remainingQuantity: 72,
        voucher: { name: 'Giảm 20%', discountType: 'PERCENT', discountValue: 20, maxDiscountAmount: 50_000 },
      },
    ],
    tables: {
      total: 20,
      available: 9,
      playing: 8,
      reserved: 2,
      maintenance: 1,
      areas: {
        POCKET: { total: 12, available: 6, playing: 5, reserved: 1, maintenance: 0 },
        CARAM: { total: 8, available: 3, playing: 3, reserved: 1, maintenance: 1 },
      },
    },
    generatedAt: iso(0),
    ...over,
  }
}

const ok = (data: unknown) => HttpResponse.json({ success: true, data })
const fail = (status: number, code: string) => HttpResponse.json({ success: false, error: { code, message: code } }, { status })

// docs-api/shifts.yaml → getMyWeek: hôm nay đang mở ca tối, hôm qua đã kết, CN nghỉ
const week = {
  weekStart: '2026-11-23',
  weekEnd: '2026-11-29',
  totalMinutes: 2280,
  days: ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'].map((date, i) => ({
    date,
    isToday: i === 1,
    shifts:
      i === 6
        ? []
        : [{ id: `w${i}`, code: null, name: i === 0 ? 'Ca sáng' : 'Ca tối', shiftDate: date, status: i === 0 ? 'CLOSED' : i === 1 ? 'OPEN' : 'SCHEDULED', startAt: `${date}T09:00:00.000Z`, plannedEndAt: `${date}T17:00:00.000Z`, endAt: null, staff: [], closingSummary: null }],
  })),
}

function mockDashboard(handler: (qs: URLSearchParams) => Response = () => ok(makeData())) {
  const calls: URLSearchParams[] = []
  let auth = ''
  server.use(
    http.get('/api/v1/shifts/my-week', () => ok(week)),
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
  localStorage.setItem('accessToken', 'token-staff')
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  const onOpenCustomer = vi.fn()
  const user = userEvent.setup()
  render(<StaffDashboard user={staffUser} onLogout={onLogout} onNavigate={onNavigate} onOpenCustomer={onOpenCustomer} />)
  return { onLogout, onNavigate, onOpenCustomer, user }
}

describe('StaffDashboard (M36, UC-B09)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('TC-M36-02: gọi API kèm Bearer, mặc định range=today (đã bỏ ca làm việc), KHÔNG gửi staffId', async () => {
    const { calls, auth } = mockDashboard()
    renderDashboard()
    expect(await screen.findByRole('heading', { level: 1, name: /Thảo 👋/ })).toBeInTheDocument()
    expect(auth()).toBe('Bearer token-staff')
    expect(calls[0].get('range')).toBe('today')
    expect(calls[0].has('staffId')).toBe(false)
  })

  it('hero: mã thu ngân; không còn ca làm việc (mở / kết ca, lịch ca, menu Ca làm việc)', async () => {
    mockDashboard()
    renderDashboard()
    const hero = await screen.findByRole('region', { name: 'Tổng quan của tôi' })
    expect(hero).toHaveTextContent('Thu ngân: Trần Thảo (#NV-0904)')
    expect(hero).toHaveTextContent('Số liệu cá nhân')
    expect(hero).not.toHaveTextContent(/ca làm việc|Đã làm/i)
    expect(within(hero).queryByRole('button', { name: /Mở ca|Kết ca/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ca hiện tại' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Lịch ca của tôi' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('shift-badge')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ca làm việc' })).not.toBeInTheDocument()
  })

  it('TC-M36-03/04/05/06/07: 4 KPI khớp API; TM/CK % đúng; kỳ trước 0 → không hiện %', async () => {
    mockDashboard()
    renderDashboard()
    const kpis = await screen.findByRole('region', { name: 'Chỉ số cá nhân' })
    const card = (name: string) => within(kpis).getByLabelText(name)
    expect(card('Hóa đơn đã thanh toán')).toHaveTextContent(/28bills.*\+12%/)
    expect(card('Hóa đơn đã thanh toán')).toHaveTextContent('03 đơn đang lưu tạm')
    expect(card('Tiền đã thu')).toHaveTextContent(/14\.850\.000đ.*\+8,5%/)
    expect(card('Tiền đã thu')).toHaveTextContent('TM: 5.200k (35%) • CK: 9.650k (65%)')
    expect(card('Hội viên đã phục vụ')).toHaveTextContent(/22khách.*\+15,8%/)
    expect(card('Hội viên đã phục vụ')).toHaveTextContent('04 hội viên mới tạo tại quầy')
    expect(card('Voucher & Quà đã giao')).toHaveTextContent(/16lượt.*11 voucher • 05 quà/)
    expect(card('Voucher & Quà đã giao')).not.toHaveTextContent('%')
  })

  it('KPI giảm → mũi tên xuống, số âm', async () => {
    const d = makeData()
    mockDashboard(() => ok({ ...d, kpis: { ...d.kpis, paidInvoices: { value: 20, previous: 25, changePercent: -20, pendingCount: 0 } } }))
    renderDashboard()
    expect(await screen.findByLabelText('Hóa đơn đã thanh toán')).toHaveTextContent(/20bills.*arrow_downward-20%/)
  })

  it('TC-M36-08: đổi Hôm nay / 7 ngày qua → gọi lại API đúng range, nút được chọn', async () => {
    const { calls } = mockDashboard((qs) => ok(makeData({ period: { ...makeData().period, range: qs.get('range'), effectiveRange: qs.get('range') } })))
    const { user } = renderDashboard()
    await screen.findByRole('region', { name: 'Chỉ số cá nhân' })
    expect(screen.getByRole('button', { name: 'Hôm nay' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: '7 ngày qua' }))
    await waitFor(() => expect(calls.at(-1)?.get('range')).toBe('7d'))
    expect(await screen.findByRole('button', { name: '7 ngày qua' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Hôm nay' }))
    await waitFor(() => expect(calls.at(-1)?.get('range')).toBe('today'))
  })

  it('TC-M36-09: biểu đồ: mỗi cột đúng số HĐ, giờ chưa tới hiện "--", có nhãn cao điểm', async () => {
    mockDashboard()
    renderDashboard()
    const chart = await screen.findByRole('region', { name: 'Hóa đơn theo giờ hôm nay' })
    const bars = within(chart).getByRole('list', { name: 'Số hóa đơn từng khung' })
    expect(within(bars).getByLabelText('16:00: 12 hóa đơn')).toBeInTheDocument()
    expect(within(bars).getByLabelText('19:00: 16 hóa đơn')).toBeInTheDocument()
    expect(within(bars).getByLabelText('20:00: chưa tới')).toHaveTextContent('--')
    expect(chart).toHaveTextContent('19:00 • Cao điểm')
    expect(chart).toHaveTextContent('16 hóa đơn • 4.350.000đ thu ngân')
    expect(within(bars).getByLabelText('19:00: 16 hóa đơn')).toHaveAttribute('aria-current', 'time')
  })

  it('biểu đồ rỗng → "Chưa có hóa đơn nào trong phạm vi này"', async () => {
    const d = makeData()
    mockDashboard(() => ok({ ...d, chart: { ...d.chart, peakStartAt: null, buckets: d.chart.buckets.map((b) => ({ ...b, invoices: 0 })) } }))
    renderDashboard()
    expect(await screen.findByText('Chưa có hóa đơn nào trong phạm vi này')).toBeInTheDocument()
  })

  it('TC-M36-11/12/13/15/16: việc cần làm đủ 4 loại, badge = số việc, nút mở đúng màn', async () => {
    mockDashboard()
    const { user, onNavigate, onOpenCustomer } = renderDashboard()
    const tasks = await screen.findByRole('region', { name: 'Việc cần làm' })
    expect(tasks).toHaveTextContent('04 việc')
    expect(tasks).toHaveTextContent('Hóa đơn đang lưu tạm #HD-TEMP-04')
    expect(tasks).toHaveTextContent('Bàn Pocket P06 - Giờ chơi Pocket + 2 Monster lon')
    expect(tasks).toHaveTextContent('Còn 18h 45m đếm ngược để tích điểm hồi tố')
    expect(tasks).toHaveTextContent('Mã giao nhận: #RED-992 (0912•••456)')
    expect(tasks).toHaveTextContent('Yêu cầu bù +200 điểm cho Hoàng Nam')
    expect(tasks).toHaveTextContent('Đã gửi Boss duyệt (Lỗi hệ thống tích giờ bàn P.04)')
    // Tiếp tục: cần màn POS M16 → Sắp ra mắt; Gắn hội viên: mở hộp thoại (test riêng bên dưới)
    expect(within(tasks).getByRole('button', { name: 'Tiếp tục hóa đơn HD-TEMP-04' })).toHaveAttribute('aria-disabled', 'true')
    expect(within(tasks).getByRole('button', { name: 'Gắn hội viên cho HD-8921' })).not.toHaveAttribute('aria-disabled')
    await user.click(within(tasks).getByRole('button', { name: 'Xem mã RED-992' }))
    expect(onNavigate).toHaveBeenCalledWith('rewards')
    await user.click(within(tasks).getByRole('button', { name: 'Xem yêu cầu điểm của Hoàng Nam' }))
    expect(onOpenCustomer).toHaveBeenCalledWith('c1', { tab: 'points' })
  })

  it('TC-M36-15: yêu cầu điểm vừa bị từ chối → hiện lý do từ chối', async () => {
    const d = makeData()
    const rejected = { ...d.tasks[3], status: 'REJECTED', reviewNote: 'Thiếu chứng từ', reviewedAt: iso(-H) }
    mockDashboard(() => ok({ ...d, tasks: [rejected] }))
    renderDashboard()
    expect(await screen.findByRole('region', { name: 'Việc cần làm' })).toHaveTextContent('Boss đã từ chối (Thiếu chứng từ)')
  })

  it('TC-M36-12: HĐ chưa gắn khách hết 24h trong lúc mở màn → biến khỏi danh sách', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const d = makeData()
    const soon = { ...d.tasks[1], attachDeadline: iso(90_000) } // còn 1,5 phút
    mockDashboard(() => ok({ ...d, tasks: [soon] }))
    renderDashboard()
    const tasks = await screen.findByRole('region', { name: 'Việc cần làm' })
    expect(tasks).toHaveTextContent('01 việc')
    await act(async () => {
      vi.advanceTimersByTime(120_000)
    })
    expect(tasks).toHaveTextContent('00 việc')
    expect(tasks).toHaveTextContent('Không còn việc nào cần xử lý')
  })

  it('TC-M36-16: không có việc → trạng thái trống', async () => {
    mockDashboard(() => ok(makeData({ tasks: [] })))
    renderDashboard()
    expect(await screen.findByText('Tuyệt vời! Không còn việc nào cần xử lý.')).toBeInTheDocument()
  })

  it('TC-M36-17: hoạt động gần đây, SĐT che; tự làm mới sau 30 giây', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { calls } = mockDashboard()
    renderDashboard()
    const acts = await screen.findByRole('region', { name: 'Hoạt động gần đây của tôi' })
    expect(acts).toHaveTextContent('Thanh toán HĐ #HD-9088')
    expect(acts).toHaveTextContent('Bàn Pocket P02 • 340.000đ (Chuyển khoản)')
    expect(acts).toHaveTextContent('Hội viên: Anh Tuấn (0908•••812) • #KH008821')
    expect(acts).not.toHaveTextContent(/0908\d{3}812/)
    const before = calls.length
    await act(async () => {
      vi.advanceTimersByTime(AUTO_REFRESH_MS)
    })
    expect(calls.length).toBe(before + 1)
  })

  it('TC-M36-19: F1 (tạo hóa đơn POS) và F4 (kết ca) đã bỏ; F2 báo "Chuẩn bị ra mắt"', async () => {
    mockDashboard()
    renderDashboard()
    await screen.findByRole('region', { name: 'Chỉ số cá nhân' })
    fireEvent.keyDown(window, { key: 'F1' })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'F2' })
    expect(screen.getByRole('status')).toHaveTextContent('F2 · Mở bàn (sơ đồ bàn UC-B02): Chuẩn bị ra mắt')
    fireEvent.keyDown(window, { key: 'F4' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('không còn nút Tạo hóa đơn / Mở ca / Kết ca; "Quét QR" mở màn Quét QR / OTP; Mở bàn chưa có màn', async () => {
    mockDashboard()
    const { user, onNavigate } = renderDashboard()
    const hero = await screen.findByRole('region', { name: 'Tổng quan của tôi' })
    await within(hero).findByText(/Thu ngân: Trần Thảo/)
    expect(within(hero).queryByRole('button', { name: /Tạo hóa đơn/ })).not.toBeInTheDocument()
    expect(within(hero).getByRole('button', { name: /Mở bàn/ })).toHaveAttribute('aria-disabled', 'true')
    const scan = within(hero).getByRole('button', { name: /Quét QR/ })
    expect(scan).not.toHaveAttribute('aria-disabled')
    await user.click(scan)
    expect(onNavigate).toHaveBeenCalledWith('counterScan')
  })

  it('TC-M36-21: chiến dịch đang chạy "Còn 72 mã"; không có → trạng thái trống', async () => {
    mockDashboard()
    renderDashboard()
    const camp = await screen.findByRole('region', { name: 'Chiến dịch đang chạy' })
    expect(camp).toHaveTextContent('Săn Giờ Vàng Hè 2026')
    expect(camp).toHaveTextContent('Còn 72 mã')
    expect(camp).toHaveTextContent('Voucher giảm 20% (tối đa 50.000đ) · miễn phí')
  })

  it('TC-M36-23: Staff thiếu quyền report.shift (403) → thông báo, có nút Thử lại', async () => {
    mockDashboard(() => fail(403, 'FORBIDDEN'))
    renderDashboard()
    expect(await screen.findByRole('alert')).toHaveTextContent('Tài khoản chưa được cấp quyền xem số liệu ca cá nhân')
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeInTheDocument()
  })

  it('401 → xoá token và về đăng nhập', async () => {
    mockDashboard(() => fail(401, 'UNAUTHENTICATED'))
    const { onLogout } = renderDashboard()
    await vi.waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('TC-M36-24: tìm SĐT khớp 1 hội viên → mở chi tiết; không thấy → báo', async () => {
    mockDashboard()
    const searches: string[] = []
    server.use(
      http.get('/api/v1/customers', ({ request }) => {
        const q = new URL(request.url).searchParams.get('q') ?? ''
        searches.push(q)
        const data = q === '0912345456' ? [{ id: 'c1', customerCode: 'KH000001', fullName: 'Hoàng Nam' }] : []
        return HttpResponse.json({ success: true, data, meta: { page: 1, limit: 20, total: data.length } })
      }),
    )
    const { user, onOpenCustomer } = renderDashboard()
    await screen.findByRole('region', { name: 'Chỉ số cá nhân' })
    const box = screen.getByRole('searchbox', { name: 'Tìm nhanh' })

    await user.type(box, '0912345456{Enter}')
    await vi.waitFor(() => expect(onOpenCustomer).toHaveBeenCalledWith('c1'))

    await user.clear(box)
    await user.type(box, '0999999999{Enter}')
    expect(await screen.findByText('Không tìm thấy hội viên khớp "0999999999".')).toBeInTheDocument()
    expect(searches).toEqual(['0912345456', '0999999999'])
  })

  it('TC-M36-10: tình trạng bàn chơi theo khu (số trống / tổng), không có lối sang bảng giá', async () => {
    mockDashboard()
    renderDashboard()
    const box = await screen.findByRole('region', { name: 'Tình trạng bàn chơi' })
    expect(box).toHaveTextContent('9/20 Trống')
    expect(within(box).getByLabelText('Bàn Pocket (Lỗ): 6/12 trống')).toHaveTextContent('Đang chơi 5 • Giữ chỗ 1')
    expect(within(box).getByLabelText('Bàn Carom (3 Băng): 3/8 trống')).toHaveTextContent('Bảo trì 1')
    expect(box).not.toHaveTextContent('Sắp ra mắt')
    expect(within(box).queryByRole('button')).not.toBeInTheDocument()
  })

  it('TC-M36-14: bàn giữ chỗ sắp tới giờ (kèm cọc, SĐT che); "Mở bàn" báo Sắp ra mắt', async () => {
    const d = makeData()
    const reservation = { type: 'RESERVATION_SOON', id: 't3', tableCode: 'P03', area: 'POCKET', customerName: 'Hoàng Nam', phone: '0390***003', reserveAt: iso(40 * 60_000), depositAmount: 100_000, note: null }
    mockDashboard(() => ok({ ...d, tasks: [...d.tasks, reservation] }))
    const { user } = renderDashboard()
    const tasks = await screen.findByRole('region', { name: 'Việc cần làm' })
    expect(tasks).toHaveTextContent('05 việc')
    expect(tasks).toHaveTextContent('Bàn Pocket P03 giữ chỗ sắp tới giờ')
    expect(tasks).toHaveTextContent('Khách Hoàng Nam (0390•••003) • đã cọc 100.000đ')
    const btn = within(tasks).getByRole('button', { name: 'Mở bàn P03' })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    await user.click(btn)
    expect(await screen.findByText('Mở bàn P03 (UC-B02): Chuẩn bị ra mắt')).toBeInTheDocument()
  })

  it('TC-M36-12 / UC-62: "Gắn hội viên" mở hộp thoại đúng HĐ, gửi SĐT + Idempotency-Key, xong thì tải lại', async () => {
    const { calls } = mockDashboard()
    const posts: { id: string; body: unknown; key: string | null }[] = []
    server.use(
      http.post('/api/v1/invoices/:id/attach-customer', async ({ request, params }) => {
        const body = (await request.json()) as { phone: string }
        posts.push({ id: String(params.id), body, key: request.headers.get('Idempotency-Key') })
        if (body.phone === '0999999999') return HttpResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'x', details: [{ field: 'body.phone', message: 'Không tìm thấy hội viên' }] } }, { status: 404 })
        return ok({ id: 'i2', invoiceCode: 'HD-8921', status: 'PAID', customer: { id: 'c1', customerCode: 'KH000001', fullName: 'Hoàng Nam', phone: '0912***456' }, pointsEarned: 34 })
      }),
    )
    const { user } = renderDashboard()
    const tasks = await screen.findByRole('region', { name: 'Việc cần làm' })
    await user.click(within(tasks).getByRole('button', { name: 'Gắn hội viên cho HD-8921' }))
    const dialog = await screen.findByRole('dialog', { name: /Gắn hội viên vào hóa đơn/ })
    expect(dialog).toHaveTextContent('#HD-8921 • 340.000đ')

    const phone = within(dialog).getByLabelText(/Số điện thoại hội viên/)
    await user.type(phone, '123')
    await user.click(within(dialog).getByRole('button', { name: 'Gắn hội viên' }))
    expect(dialog).toHaveTextContent('Nhập số điện thoại hội viên hợp lệ')
    expect(posts).toHaveLength(0)

    await user.clear(phone)
    await user.type(phone, '0999999999')
    await user.click(within(dialog).getByRole('button', { name: 'Gắn hội viên' }))
    expect(await within(dialog).findByText('Số điện thoại không thuộc hội viên nào')).toBeInTheDocument()

    await user.clear(phone)
    await user.type(phone, '0912345456')
    await user.click(within(dialog).getByRole('button', { name: 'Gắn hội viên' }))
    expect(await screen.findByText('Đã gắn Hoàng Nam (KH000001) vào hóa đơn #HD-8921, cộng 34 điểm.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(posts.map((x) => [x.id, x.body])).toEqual([
      ['i2', { phone: '0999999999' }],
      ['i2', { phone: '0912345456' }],
    ])
    expect(posts[1].key).toMatch(/^[0-9a-f-]{36}$/)
    expect(posts[1].key).not.toBe(posts[0].key)
    await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2))
  })

  it('TC-M36-12: quá 24h → báo chỉ Boss gắn được', async () => {
    mockDashboard()
    server.use(
      http.post('/api/v1/invoices/:id/attach-customer', () =>
        HttpResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'x', details: [{ reason: 'ATTACH_WINDOW_EXPIRED' }] } }, { status: 403 }),
      ),
    )
    const { user } = renderDashboard()
    const tasks = await screen.findByRole('region', { name: 'Việc cần làm' })
    await user.click(within(tasks).getByRole('button', { name: 'Gắn hội viên cho HD-8921' }))
    const dialog = await screen.findByRole('dialog', { name: /Gắn hội viên vào hóa đơn/ })
    await user.type(within(dialog).getByLabelText(/Số điện thoại hội viên/), '0912345456')
    await user.click(within(dialog).getByRole('button', { name: 'Gắn hội viên' }))
    expect(await within(dialog).findByText(/Chỉ Boss được gắn khách/)).toBeInTheDocument()
  })

  it('TC-M36-24: tìm mã HĐ chưa gắn khách → mở hộp thoại; HĐ đã có khách / bàn → báo trạng thái', async () => {
    mockDashboard()
    const inv = (o: Record<string, unknown>) => ({ id: 'x', status: 'PAID', customer: null, area: 'POCKET', tableCode: 'P02', totalAmount: 340_000, paymentMethod: 'CASH', paidAt: iso(-H), attach: null, createdAt: iso(-H), ...o })
    const qs: string[] = []
    server.use(
      http.get('/api/v1/invoices', ({ request }) => {
        const q = new URL(request.url).searchParams.get('q') ?? ''
        qs.push(q)
        const data =
          q === 'HD-8921'
            ? [inv({ id: 'i2', invoiceCode: 'HD-8921', attach: { deadline: iso(5 * H), expired: false, remainingMinutes: 300 } })]
            : q === 'HD-9088'
              ? [inv({ id: 'i9', invoiceCode: 'HD-9088', customer: { id: 'c1', customerCode: 'KH000001', fullName: 'Hoàng Nam', phone: '0912***456' } })]
              : []
        return HttpResponse.json({ success: true, data, meta: { page: 1, limit: 20, total: data.length } })
      }),
      http.get('/api/v1/catalog/tables', () =>
        HttpResponse.json({
          success: true,
          data: [
            { id: 't3', tableCode: 'P03', area: 'POCKET', name: '', description: '', hourlyRate: 60_000, status: 'ACTIVE', liveStatus: 'RESERVED', maintenanceNote: null, maintenanceUntil: null, session: null, reservation: { customerId: null, customerName: 'Hoàng Nam', phone: '0390***003', reserveAt: '2026-11-23T12:40:00.000Z', depositAmount: 100_000, note: null } },
          ],
          meta: { summary: makeData().tables },
        }),
      ),
    )
    const { user } = renderDashboard()
    await screen.findByRole('region', { name: 'Chỉ số cá nhân' })
    const box = screen.getByRole('searchbox', { name: 'Tìm nhanh' })

    await user.type(box, '#hd-8921{Enter}')
    expect(await screen.findByRole('dialog', { name: /Gắn hội viên vào hóa đơn/ })).toHaveTextContent('#HD-8921')
    await user.click(screen.getByRole('button', { name: /Hủy/ }))

    await user.clear(box)
    await user.type(box, 'HD-9088{Enter}')
    expect(await screen.findByText('HĐ #HD-9088: đã thanh toán • 340.000đ • Bàn Pocket P02 • Hoàng Nam (0912•••456)')).toBeInTheDocument()

    await user.clear(box)
    await user.type(box, 'p.03{Enter}')
    expect(await screen.findByText('Bàn P03 (Pocket): giữ chỗ lúc 19:40 cho Hoàng Nam, cọc 100.000đ.')).toBeInTheDocument()

    await user.clear(box)
    await user.type(box, 'C09{Enter}')
    expect(await screen.findByText('Không có bàn C09.')).toBeInTheDocument()
    expect(qs).toEqual(['HD-8921', 'HD-9088'])
  })

  it('UC-53: chuông thông báo trên header hoạt động, "Xem tất cả" mở trung tâm thông báo', async () => {
    mockDashboard()
    const { user, onNavigate } = renderDashboard()
    await screen.findByRole('region', { name: 'Chỉ số cá nhân' })
    const bell = screen.getByRole('button', { name: 'Thông báo' })
    expect(bell).not.toHaveAttribute('aria-disabled')
    await user.click(bell)
    expect(await screen.findByRole('dialog', { name: 'Thông báo' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Xem tất cả thông báo/ }))
    expect(onNavigate).toHaveBeenCalledWith('notifications')
  })

  it('menu trái gom mọi chức năng thu ngân: mục có màn điều hướng; mục chưa có gắn "Sắp ra mắt"', async () => {
    mockDashboard()
    const { user, onNavigate } = renderDashboard()
    const menu = await screen.findByRole('complementary', { name: 'Menu nhân viên' })
    expect(within(menu).getByRole('button', { name: 'Dashboard của tôi' })).toHaveAttribute('aria-current', 'page')
    const go: [string, string][] = [
      ['Quét QR / OTP', 'counterScan'],
      ['Danh sách hội viên', 'customers'],
      ['Trao quà & Lượt đổi', 'rewards'],
      ['Giao dịch điểm', 'points'],
      ['Trung tâm thông báo', 'notifications'],
      ['Hồ sơ cá nhân', 'profile'],
    ]
    for (const [name, page] of go) {
      await user.click(within(menu).getByRole('button', { name }))
      expect(onNavigate).toHaveBeenCalledWith(page)
    }
    expect(within(menu).queryByRole('button', { name: /Tạo Hóa Đơn/i })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: 'Ca làm việc' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: /Bảng giá/ })).not.toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: 'Tích & Đổi điểm' })).toHaveAttribute('aria-disabled', 'true')
    // Bàn & Đặt chỗ: hộp thoại "Chuẩn bị ra mắt"
    await user.click(within(menu).getByRole('button', { name: 'Bàn & Đặt chỗ' }))
    const prep = screen.getByRole('dialog', { name: 'Chuẩn bị ra mắt!' })
    expect(prep).toHaveTextContent('Bàn & Đặt chỗ')
    await user.click(within(prep).getByRole('button', { name: 'Đã hiểu' }))
    expect(screen.queryByRole('dialog', { name: 'Chuẩn bị ra mắt!' })).not.toBeInTheDocument()
    // Điện thoại: ngăn kéo liệt kê đủ chức năng theo nhóm, mục chưa có gắn nhãn "Sắp ra mắt"
    await user.click(screen.getByRole('button', { name: 'Mở menu' }))
    const drawer = screen.getByRole('complementary', { name: 'Menu nhân viên (di động)' })
    for (const g of ['Bàn & Thu Ngân', 'Hội viên & Ưu đãi', 'Khác']) expect(within(drawer).getByRole('navigation', { name: g })).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: /^Tích & Đổi điểm/ })).toHaveTextContent('Sắp ra mắt')
    expect(within(drawer).getByRole('button', { name: 'Quét QR / OTP' })).not.toHaveTextContent('Sắp ra mắt')
    expect(within(drawer).getByRole('button', { name: /^Bàn & Đặt chỗ/ })).toHaveTextContent('Chuẩn bị ra mắt')
    expect(within(drawer).queryByRole('button', { name: /Tạo Hóa Đơn/i })).not.toBeInTheDocument()
    await user.click(within(drawer).getByRole('button', { name: 'Giao dịch điểm' }))
    expect(screen.queryByRole('complementary', { name: 'Menu nhân viên (di động)' })).not.toBeInTheDocument()
  })
})
