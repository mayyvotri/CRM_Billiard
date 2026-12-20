import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { vnDateKey } from '../customer/format'
import ReportCenter from './ReportCenter'

// M31 – Báo cáo & thống kê chuyên sâu (docs-api/reports.yaml 0.2.0)
const BASE = '/api/v1/reports'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const ok = (data: unknown) => HttpResponse.json({ success: true, data })
const fail = (status: number, code: string, details: unknown[] = []) => HttpResponse.json({ success: false, error: { code, message: 'x', details } }, { status })

// Ví dụ lấy từ response thật (yaml)
const revenue = (x: Record<string, unknown> = {}) => ({
  range: { from: '2026-11-01', to: '2026-11-23', granularity: 'day', days: 23 },
  filters: { area: null, shift: null, services: ['TABLE', 'FNB', 'OTHER'] },
  kpis: { netRevenue: 14220000, grossRevenue: 14750000, discountTotal: 440000, refundTotal: 90000, invoiceCount: 110, averageOrderValue: 129273, byGroup: { TABLE: 7036353, FNB: 6724075, OTHER: 459572 }, tableHours: 91.5, fnbQuantity: 180, tableShare: 49.5, fnbShare: 47.3, netChangePercent: 25.8, aovChangePercent: -2.8 },
  chart: {
    buckets: [
      { start: '2026-11-04', TABLE: 200000, FNB: 100000, OTHER: 0, net: 300000 },
      { start: '2026-11-05', TABLE: 393192, FNB: 302022, OTHER: 229786, net: 925000 },
    ],
    peak: { start: '2026-11-05', TABLE: 393192, FNB: 302022, OTHER: 229786, net: 925000 },
  },
  areas: [
    { area: 'CARAM', revenue: 6635000, share: 46.7 },
    { area: 'POCKET', revenue: 5270000, share: 37.1 },
    { area: 'LOUNGE', revenue: 2315000, share: 16.3 },
  ],
  shifts: {
    rows: [
      { shiftId: 's2', shiftDate: '2026-11-22', name: 'Ca tối', startAt: '2026-11-22T09:00:00.000Z', endAt: '2026-11-22T19:00:00.000Z', status: 'CLOSED', staffNames: ['Lê Minh'], invoiceCount: 2, tableRevenue: 120000, fnbRevenue: 105000, discount: 0, refund: 30000, netRevenue: 195000 },
      { shiftId: 's1', shiftDate: '2026-11-22', name: 'Ca sáng', startAt: '2026-11-22T01:00:00.000Z', endAt: '2026-11-22T09:00:00.000Z', status: 'CLOSED', staffNames: [], invoiceCount: 3, tableRevenue: 200000, fnbRevenue: 140000, discount: 20000, refund: 0, netRevenue: 320000 },
    ],
    total: { invoiceCount: 5, tableRevenue: 320000, fnbRevenue: 245000, discount: 20000, refund: 30000, netRevenue: 515000 },
  },
  shiftOptions: ['Ca sáng', 'Ca tối'],
  isEmpty: false,
  ...x,
})
const customers = (x: Record<string, unknown> = {}) => ({
  range: { from: '2026-11-01', to: '2026-11-23', granularity: 'day' },
  kpis: { activeCustomers: 3, newCustomers: 1, returningCustomers: 2, retentionRate: 66.7, averageVisits: 14.7, returningRevenueShare: 74.2, newRegistrations: 4 },
  chart: [
    { start: '2026-11-01', newCustomers: 1, returningCustomers: 1 },
    { start: '2026-11-02', newCustomers: 0, returningCustomers: 2 },
  ],
  churn: {
    thresholdDays: 30,
    total: 2,
    items: [
      { id: 'k4', customerCode: 'KH900004', fullName: 'Võ Minh Tuấn', customerTier: 'MEMBER', phone: '0390000004', totalSpent: 31200000, lastVisitAt: '2026-10-22T12:15:00.000Z', daysSinceVisit: 31 },
      { id: 'k8', customerCode: 'KH900008', fullName: 'Ngô Gia Huy', customerTier: 'MEMBER', phone: '0390000008', totalSpent: 350000, lastVisitAt: '2026-10-21T11:15:00.000Z', daysSinceVisit: 32 },
    ],
  },
  ...x,
})
const points = {
  range: { from: '2026-11-01', to: '2026-11-23' },
  points: { outstanding: 15735, pointValue: 100, liability: 1573500, issued: 4375, spent: 1200, refunded: 0, reversed: 0 },
  topRewards: [{ rank: 1, rewardId: 'r1', name: 'Cà phê muối', count: 12, points: 1440 }],
  redemptionTotal: 12,
  vouchers: { issued: 6, redeemed: 1, burnRate: 16.7, discountTotal: 50000, revenueWithVoucher: 350000, roi: 7 },
  campaigns: [{ campaignId: 'c1', code: 'CMP-2026-001', name: 'Săn voucher giờ vàng', issued: 6, redeemed: 1, burnRate: 16.7 }],
}
const schedule = { enabled: false, time: '23:00', frequency: 'DAILY', recipients: ['boss@gmail.com'], format: 'xlsx', scopes: ['REVENUE', 'SHIFTS'], lastSentAt: null }

function useApi({ rev = () => ok(revenue()), cus = () => ok(customers()), pts = () => ok(points) }: { rev?: () => Response; cus?: () => Response; pts?: () => Response } = {}) {
  const calls: Record<string, URLSearchParams[]> = { revenue: [], customers: [], points: [] }
  server.use(
    http.get(`${BASE}/revenue`, ({ request }) => (calls.revenue.push(new URL(request.url).searchParams), rev())),
    http.get(`${BASE}/customers`, ({ request }) => (calls.customers.push(new URL(request.url).searchParams), cus())),
    http.get(`${BASE}/points`, ({ request }) => (calls.points.push(new URL(request.url).searchParams), pts())),
    http.get(`${BASE}/schedule`, () => ok(schedule)),
  )
  return calls
}

function renderPage() {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const onOpenWizard = vi.fn()
  const user = userEvent.setup()
  render(<ReportCenter user={BOSS} onLogout={onLogout} onNavigate={vi.fn()} onOpenWizard={onOpenWizard} pollMs={5} />)
  return { user, onLogout, onOpenWizard }
}
const last = (arr: URLSearchParams[]) => arr[arr.length - 1]
const today = vnDateKey(new Date())

describe('M31 – Báo cáo & thống kê chuyên sâu', () => {
  it('TC-M31-01/02: tab Doanh thu – KPI thực nhận, nhóm dịch vụ, AOV, đối soát theo ca + TỔNG CỘNG', async () => {
    const calls = useApi()
    renderPage()
    expect(await screen.findByText('14.220.000')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Báo Cáo & Thống Kê Chuyên Sâu' })).toBeInTheDocument()
    expect(screen.getByText('+25,8%')).toBeInTheDocument()
    expect(screen.getByText('7.036.353')).toBeInTheDocument()
    expect(screen.getByText('49,5% tổng thu')).toBeInTheDocument()
    expect(screen.getByText('91,5 giờ bàn')).toBeInTheDocument()
    expect(screen.getByText('129.273')).toBeInTheDocument()
    expect(screen.getByText('110 lượt hóa đơn')).toBeInTheDocument()
    expect(screen.getByText(/Đã khấu trừ 90.000 đ hoàn tiền/)).toBeInTheDocument()
    expect(screen.getByText(/Cao điểm 05\/11: 0,9M đ/)).toBeInTheDocument()
    // Đối soát ca
    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows[1]).toHaveTextContent('22/11/2026Ca tối (16:00 - 02:00) • Thu ngân: Lê Minh2 lượt120.000 đ105.000 đ0 đ-30.000 đ195.000 đĐÃ KẾT CA')
    expect(rows[rows.length - 1]).toHaveTextContent('TỔNG CỘNG ĐỐI SOÁT (KỲ BÁO CÁO)5 lượt320.000 đ245.000 đ-20.000 đ-30.000 đ515.000 đ')
    // Khu vực
    const area = screen.getByRole('region', { name: 'Tỷ trọng khu vực' })
    expect(area).toHaveTextContent('Khu Carom46,7%6.635.000 đ')
    // Mặc định: tháng này, theo ngày, mọi dịch vụ
    const q = last(calls.revenue)
    expect([q.get('from'), q.get('to'), q.get('granularity'), q.get('services'), q.get('area')]).toEqual([`${today.slice(0, 8)}01`, today, 'day', null, null])
  })

  it('TC-M31-03/04: đổi độ chi tiết, khu vực, ca, chip dịch vụ → gọi lại API; "Đặt lại" về mặc định', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await screen.findByText('14.220.000')
    await user.click(screen.getByRole('button', { name: 'Tuần' }))
    await waitFor(() => expect(last(calls.revenue).get('granularity')).toBe('week'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Khu vực' }), 'CARAM')
    await waitFor(() => expect(last(calls.revenue).get('area')).toBe('CARAM'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Ca trực' }), 'Ca sáng')
    await waitFor(() => expect(last(calls.revenue).get('shift')).toBe('Ca sáng'))
    await user.click(screen.getByRole('button', { name: 'F&B Menu Lounge' }))
    await waitFor(() => expect(last(calls.revenue).get('services')).toBe('TABLE,OTHER'))
    expect(screen.getByRole('button', { name: 'F&B Menu Lounge' })).toHaveAttribute('aria-pressed', 'false')
    // Không bỏ được nhóm dịch vụ cuối cùng
    await user.click(screen.getByRole('button', { name: /Giờ chơi bàn/ }))
    await user.click(screen.getByRole('button', { name: /Bán lẻ phụ kiện/ }))
    await waitFor(() => expect(last(calls.revenue).get('services')).toBe('OTHER'))
    expect(screen.getByRole('button', { name: /Bán lẻ phụ kiện/ })).toHaveAttribute('aria-pressed', 'true')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kỳ báo cáo' }), 'last7')
    await waitFor(() => expect(last(calls.revenue).get('to')).toBe(today))
    expect(last(calls.revenue).get('from')).not.toBe(`${today.slice(0, 8)}01`)
    await user.click(screen.getByRole('button', { name: /Đặt lại/ }))
    await waitFor(() => {
      const q = last(calls.revenue)
      expect([q.get('from'), q.get('granularity'), q.get('area'), q.get('shift'), q.get('services')]).toEqual([`${today.slice(0, 8)}01`, 'day', null, null, null])
    })
    expect(screen.getByRole('combobox', { name: 'Khu vực' })).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Ngày' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('khoảng thời gian tùy chọn → Áp dụng gửi from / to', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await screen.findByText('14.220.000')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kỳ báo cáo' }), 'custom')
    const form = screen.getByRole('form', { name: 'Khoảng thời gian tùy chọn' })
    const [from, to] = within(form).getAllByDisplayValue(/\d{4}-\d{2}-\d{2}/)
    await user.clear(from)
    await user.type(from, '2026-06-01')
    await user.clear(to)
    await user.type(to, '2026-06-30')
    await user.click(within(form).getByRole('button', { name: 'Áp dụng' }))
    await waitFor(() => expect([last(calls.revenue).get('from'), last(calls.revenue).get('to')]).toEqual(['2026-06-01', '2026-06-30']))
  })

  it('TC-M31-13: kỳ không có giao dịch → "0 Bill / 0 Điểm", không vẽ biểu đồ / bảng ca', async () => {
    const zero = { ...revenue().kpis, netRevenue: 0, invoiceCount: 0, averageOrderValue: 0, netChangePercent: null, aovChangePercent: null }
    useApi({ rev: () => ok(revenue({ isEmpty: true, kpis: zero, areas: [], shifts: { rows: [], total: revenue().shifts.total } })) })
    renderPage()
    expect(await screen.findByText('0 Bill / 0 Điểm')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.getAllByText('Chưa có kỳ trước để so sánh')).toHaveLength(2)
  })

  it('TC-M31-05/12: tab Khách hàng – mới / quay lại, churn; "Tạo Campaign Kích Cầu" → mở wizard bản nháp', async () => {
    const calls = useApi()
    let created = 0
    server.use(http.post(`${BASE}/churn/campaign`, () => ((created += 1), HttpResponse.json({ success: true, data: { id: 'cmp9', name: 'Kích cầu', targetCustomerCount: 2 } }, { status: 201 }))))
    const { user, onOpenWizard } = renderPage()
    await screen.findByText('14.220.000')
    await user.click(screen.getByRole('tab', { name: /Khách hàng & Giữ chân/ }))
    expect(await screen.findByText('Võ Minh Tuấn')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Khách hàng & Giữ chân/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Tỷ lệ giữ chân 66,7%')).toBeInTheDocument()
    expect(screen.getByText('4 hội viên đăng ký mới')).toBeInTheDocument()
    expect(screen.getByText(/đem đến/)).toHaveTextContent('Khách quay lại đem đến 74,2% doanh thu')
    const list = screen.getByRole('list', { name: 'Danh sách khách lâu không ghé' })
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Võ Minh TuấnMember0390000004 • Chi tiêu: 31,2M đ31 ngày trước')
    expect(last(calls.customers).get('granularity')).toBe('day')
    await user.click(screen.getByRole('button', { name: 'Tạo Campaign Kích Cầu (2 khách)' }))
    await waitFor(() => expect(onOpenWizard).toHaveBeenCalledWith('cmp9'))
    expect(created).toBe(1)
  })

  it('churn rỗng → nút kích cầu bị khoá; 409 EMPTY → thông báo', async () => {
    useApi({ cus: () => ok(customers({ churn: { thresholdDays: 30, total: 0, items: [] } })) })
    const { user } = renderPage()
    await user.click(await screen.findByRole('tab', { name: /Khách hàng & Giữ chân/ }))
    expect(await screen.findByText('Chưa có hội viên nào quá 30 ngày không ghé.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tạo Campaign Kích Cầu (0 khách)' })).toBeDisabled()
  })

  it('tạo chiến dịch kích cầu bị 409 (danh sách vừa trống) → báo lỗi, không mở wizard', async () => {
    useApi()
    server.use(http.post(`${BASE}/churn/campaign`, () => fail(409, 'INVALID_STATE', [{ field: 'churn', reason: 'EMPTY' }])))
    const { user, onOpenWizard } = renderPage()
    await user.click(await screen.findByRole('tab', { name: /Khách hàng & Giữ chân/ }))
    await user.click(await screen.findByRole('button', { name: /Tạo Campaign Kích Cầu/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Hiện không có khách nào lâu không ghé để kích cầu.')
    expect(onOpenWizard).not.toHaveBeenCalled()
  })

  it('TC-M31-06/07: tab Điểm & Voucher – công nợ điểm, top quà, burn rate, ROI', async () => {
    useApi()
    const { user } = renderPage()
    await user.click(await screen.findByRole('tab', { name: /Điểm thưởng & Voucher/ }))
    const liab = await screen.findByRole('region', { name: 'Công nợ dự phòng tích điểm' })
    expect(liab).toHaveTextContent('15.735 Điểm')
    expect(liab).toHaveTextContent('Tương đương: 1.573.500 đ quỹ quà thưởng')
    expect(liab).toHaveTextContent('1 Điểm = 100đ')
    expect(liab).toHaveTextContent('+4.375 điểm')
    expect(liab).toHaveTextContent('-1.200 điểm')
    expect(screen.getByRole('region', { name: 'Top 5 quà đổi nhiều nhất' })).toHaveTextContent('1. Cà phê muối12 lượt')
    const v = screen.getByRole('region', { name: 'Hiệu quả voucher' })
    expect(v).toHaveTextContent('16,7%')
    expect(v).toHaveTextContent('1/6 mã')
    expect(v).toHaveTextContent('x7 lần')
    expect(v).toHaveTextContent('50.000 đ')
    expect(v).toHaveTextContent('350.000 đ')
  })

  it('TC-M31-08/09: xuất .csv chạy nền – tiến trình "N dòng… X%", tự tải xuống, gửi đúng phạm vi + bộ lọc', async () => {
    useApi()
    const bodies: unknown[] = []
    let polls = 0
    server.use(
      http.post(`${BASE}/exports`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ success: true, data: { id: 'e1', status: 'PROCESSING', progress: 0, rowCount: 0, format: 'csv', scopes: ['REVENUE'], filename: null, error: null, createdAt: '2026-11-23T03:00:00.000Z' } }, { status: 202 })
      }),
      http.get(`${BASE}/exports/e1`, () => {
        polls += 1
        return polls < 3
          ? ok({ id: 'e1', status: 'PROCESSING', progress: 66, rowCount: 1250, format: 'csv', scopes: ['REVENUE'], filename: null, error: null, createdAt: '' })
          : ok({ id: 'e1', status: 'DONE', progress: 100, rowCount: 1300, format: 'csv', scopes: ['REVENUE'], filename: 'bao-cao.csv', error: null, createdAt: '' })
      }),
      http.get(`${BASE}/exports/e1/download`, () => new HttpResponse('﻿# Doanh thu\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="bao-cao-diem-hen-2026-11-23.csv"' } })),
    )
    Object.assign(window.URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { user } = renderPage()
    await screen.findByText('14.220.000')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Khu vực' }), 'POCKET')
    await user.click(screen.getByRole('button', { name: /Xuất Excel \/ CSV/ }))
    const dlg = screen.getByRole('dialog', { name: 'Xuất báo cáo tài chính & dữ liệu' })
    await user.click(within(dlg).getByText('CSV Comma'))
    await user.click(within(dlg).getByLabelText('Đối soát doanh thu theo ca'))
    await user.click(within(dlg).getByRole('button', { name: /Tải xuống ngay \(\.csv\)/ }))
    expect(await within(dlg).findByText('Đang tạo file báo cáo (1.250 dòng dữ liệu)...')).toBeInTheDocument()
    expect(within(dlg).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '66')
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('bao-cao-diem-hen-2026-11-23.csv')
    expect(screen.getByText('Đã tạo và tải xuống bao-cao-diem-hen-2026-11-23.csv.')).toBeInTheDocument()
    expect(bodies).toEqual([{ format: 'csv', scopes: ['REVENUE'], filters: { from: `${today.slice(0, 8)}01`, to: today, granularity: 'day', area: 'POCKET' } }])
    click.mockRestore()
  })

  it('TC-M31-10: bỏ chọn hết phạm vi → nút tải xuống bị khoá, không gọi API; lỗi tạo file → báo lỗi', async () => {
    useApi()
    let posted = 0
    server.use(
      http.post(`${BASE}/exports`, () => ((posted += 1), HttpResponse.json({ success: true, data: { id: 'e2', status: 'PROCESSING', progress: 0, rowCount: 0, format: 'xlsx', scopes: ['REVENUE'], filename: null, error: null, createdAt: '' } }, { status: 202 }))),
      http.get(`${BASE}/exports/e2`, () => ok({ id: 'e2', status: 'FAILED', progress: 50, rowCount: 10, format: 'xlsx', scopes: ['REVENUE'], filename: null, error: 'x', createdAt: '' })),
    )
    const { user } = renderPage()
    await screen.findByText('14.220.000')
    await user.click(screen.getByRole('button', { name: /Xuất Excel \/ CSV/ }))
    const dlg = screen.getByRole('dialog')
    await user.click(within(dlg).getByLabelText(/Doanh thu tổng hợp/))
    await user.click(within(dlg).getByLabelText('Đối soát doanh thu theo ca'))
    const btn = within(dlg).getByRole('button', { name: /Tải xuống ngay \(\.xlsx\)/ })
    expect(btn).toBeDisabled()
    expect(within(dlg).getByText('Chọn ít nhất 1 phạm vi dữ liệu để xuất.')).toBeInTheDocument()
    expect(posted).toBe(0)
    await user.click(within(dlg).getByLabelText(/Báo cáo sử dụng điểm/))
    await user.click(btn)
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Tạo file báo cáo thất bại, vui lòng thử lại.')
  })

  it('TC-M31-11: lập lịch gửi tự động – kiểm tra email, gửi đúng dữ liệu, nút hiện giờ gửi', async () => {
    useApi()
    const bodies: Record<string, unknown>[] = []
    server.use(
      http.put(`${BASE}/schedule`, async ({ request }) => {
        const b = (await request.json()) as Record<string, unknown>
        bodies.push(b)
        return ok({ ...b, lastSentAt: null })
      }),
    )
    const { user } = renderPage()
    await screen.findByText('14.220.000')
    const open = await screen.findByRole('button', { name: /Lập lịch gửi tự động Tắt/ })
    await user.click(open)
    const dlg = screen.getByRole('dialog', { name: 'Lập lịch gửi báo cáo tự động' })
    await user.click(within(dlg).getByLabelText('Bật gửi tự động'))
    const email = within(dlg).getByLabelText(/Email người nhận/)
    expect(email).toHaveValue('boss@gmail.com')
    await user.clear(email)
    await user.type(email, 'sai-email')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu lịch gửi' }))
    expect(within(dlg).getByText('Email người nhận không hợp lệ')).toBeInTheDocument()
    expect(bodies).toHaveLength(0)
    await user.clear(email)
    await user.type(email, 'boss@gmail.com, ketoan@gmail.com')
    await user.click(within(dlg).getByText('CSV Comma'))
    await user.click(within(dlg).getByRole('button', { name: 'Lưu lịch gửi' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({ enabled: true, time: '23:00', frequency: 'DAILY', recipients: ['boss@gmail.com', 'ketoan@gmail.com'], format: 'csv', scopes: ['REVENUE', 'SHIFTS'] })
    expect(await screen.findByText('Đã bật gửi báo cáo tự động lúc 23:00 tới 2 email.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Lập lịch gửi tự động 23:00/ })).toBeInTheDocument()
  })

  it('lập lịch: lỗi VALIDATION_ERROR từ máy chủ → hiện dưới ô', async () => {
    useApi()
    server.use(http.put(`${BASE}/schedule`, () => fail(400, 'VALIDATION_ERROR', [{ field: 'body.recipients', message: 'Tối đa 10 người nhận' }])))
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /Lập lịch gửi tự động/ }))
    const dlg = screen.getByRole('dialog')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu lịch gửi' }))
    expect(await within(dlg).findByText('Tối đa 10 người nhận')).toBeInTheDocument()
  })

  it('TC-M31-14: 403 → báo không có quyền; Thử lại gọi lại API', async () => {
    let n = 0
    useApi({ rev: () => ((n += 1), n === 1 ? fail(403, 'FORBIDDEN') : ok(revenue())) })
    const { user } = renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn không có quyền xem báo cáo chuyên sâu.')
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText('14.220.000')).toBeInTheDocument()
  })

  it('401 → đăng xuất', async () => {
    useApi({ rev: () => fail(401, 'UNAUTHENTICATED') })
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })

  it('mất mạng → thông báo kết nối', async () => {
    useApi({ rev: () => HttpResponse.error() })
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
  })
})
