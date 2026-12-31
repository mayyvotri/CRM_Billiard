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
const customers = (x: Record<string, unknown> = {}) => ({
  range: { from: '2026-11-01', to: '2026-11-23', granularity: 'day' },
  kpis: { activeCustomers: 3, newCustomers: 1, returningCustomers: 2, retentionRate: 66.7, averageVisits: 14.7, newRegistrations: 4 },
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
  vouchers: { issued: 6, redeemed: 1, burnRate: 16.7, discountTotal: 50000 },
  campaigns: [{ campaignId: 'c1', code: 'CMP-2026-001', name: 'Săn voucher giờ vàng', issued: 6, redeemed: 1, burnRate: 16.7 }],
}
const schedule = { enabled: false, time: '23:00', frequency: 'DAILY', recipients: ['boss@gmail.com'], format: 'xlsx', scopes: ['CUSTOMERS', 'POINTS'], lastSentAt: null }

function useApi({ cus = () => ok(customers()), pts = () => ok(points) }: { cus?: () => Response; pts?: () => Response } = {}) {
  const calls: Record<string, URLSearchParams[]> = { customers: [], points: [] }
  server.use(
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
  it('không còn tab Doanh thu (KiotViet tính); mở trang là tab Khách hàng, không gọi API doanh thu, file xuất không có phạm vi doanh thu', async () => {
    let revenueCalls = 0
    useApi()
    server.use(http.get(`${BASE}/revenue`, () => ((revenueCalls += 1), ok({}))))
    const { user } = renderPage()
    expect(await screen.findByText('Võ Minh Tuấn')).toBeInTheDocument()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([expect.stringContaining('Khách hàng'), expect.stringContaining('Điểm thưởng')])
    expect(document.body).not.toHaveTextContent(/doanh thu/i)
    await user.click(screen.getByRole('button', { name: /Xuất Excel \/ CSV/ }))
    expect(within(screen.getByRole('dialog')).getAllByRole('checkbox')).toHaveLength(4)
    expect(document.body).not.toHaveTextContent(/doanh thu/i)
    expect(revenueCalls).toBe(0)
  })

  it('TC-M31-03/04: đổi độ chi tiết, khu vực, kỳ → gọi lại API; "Đặt lại" về mặc định', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await screen.findByText('Võ Minh Tuấn')
    const q0 = last(calls.customers)
    expect([q0.get('from'), q0.get('to'), q0.get('granularity'), q0.get('area')]).toEqual([`${today.slice(0, 8)}01`, today, 'day', null])
    await user.click(screen.getByRole('button', { name: 'Tuần' }))
    await waitFor(() => expect(last(calls.customers).get('granularity')).toBe('week'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Khu vực' }), 'CARAM')
    await waitFor(() => expect(last(calls.customers).get('area')).toBe('CARAM'))
    await user.click(screen.getByRole('button', { name: /Đặt lại/ }))
    await waitFor(() => {
      const q = last(calls.customers)
      expect([q.get('from'), q.get('granularity'), q.get('area')]).toEqual([`${today.slice(0, 8)}01`, 'day', null])
    })
    // Tab Điểm & Voucher chỉ lọc theo kỳ
    await user.click(screen.getByRole('tab', { name: /Điểm thưởng & Voucher/ }))
    expect(screen.queryByRole('combobox', { name: 'Khu vực' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Kỳ báo cáo' })).toBeInTheDocument()
  })

  it('khoảng thời gian tùy chọn → Áp dụng gửi from / to', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await screen.findByText('Võ Minh Tuấn')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kỳ báo cáo' }), 'custom')
    const form = screen.getByRole('form', { name: 'Khoảng thời gian tùy chọn' })
    const [from, to] = within(form).getAllByDisplayValue(/\d{4}-\d{2}-\d{2}/)
    await user.clear(from)
    await user.type(from, '2026-06-01')
    await user.clear(to)
    await user.type(to, '2026-06-30')
    await user.click(within(form).getByRole('button', { name: 'Áp dụng' }))
    await waitFor(() => expect([last(calls.customers).get('from'), last(calls.customers).get('to')]).toEqual(['2026-06-01', '2026-06-30']))
  })

  it('TC-M31-05/12: tab Khách hàng – mới / quay lại, churn; "Tạo chiến dịch kích cầu" → mở wizard bản nháp', async () => {
    const calls = useApi()
    let created = 0
    server.use(http.post(`${BASE}/churn/campaign`, () => ((created += 1), HttpResponse.json({ success: true, data: { id: 'cmp9', name: 'Kích cầu', targetCustomerCount: 2 } }, { status: 201 }))))
    const { user, onOpenWizard } = renderPage()
    await screen.findByText('Võ Minh Tuấn')
    await user.click(screen.getByRole('tab', { name: /Khách hàng & Giữ chân/ }))
    expect(await screen.findByText('Võ Minh Tuấn')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Khách hàng & Giữ chân/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Tỷ lệ giữ chân 66,7%')).toBeInTheDocument()
    expect(screen.getByText('4 hội viên đăng ký mới')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Danh sách khách lâu không ghé' })
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Võ Minh TuấnMember0390000004 • Chi tiêu: 31,2M đ31 ngày trước')
    expect(last(calls.customers).get('granularity')).toBe('day')
    await user.click(screen.getByRole('button', { name: 'Tạo chiến dịch kích cầu (2 khách)' }))
    await waitFor(() => expect(onOpenWizard).toHaveBeenCalledWith('cmp9'))
    expect(created).toBe(1)
  })

  it('churn rỗng → nút kích cầu bị khoá; 409 EMPTY → thông báo', async () => {
    useApi({ cus: () => ok(customers({ churn: { thresholdDays: 30, total: 0, items: [] } })) })
    const { user } = renderPage()
    await user.click(await screen.findByRole('tab', { name: /Khách hàng & Giữ chân/ }))
    expect(await screen.findByText('Chưa có hội viên nào quá 30 ngày không ghé.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Tạo chiến dịch kích cầu (0 khách)' })).toBeDisabled()
  })

  it('tạo chiến dịch kích cầu bị 409 (danh sách vừa trống) → báo lỗi, không mở wizard', async () => {
    useApi()
    server.use(http.post(`${BASE}/churn/campaign`, () => fail(409, 'INVALID_STATE', [{ field: 'churn', reason: 'EMPTY' }])))
    const { user, onOpenWizard } = renderPage()
    await user.click(await screen.findByRole('tab', { name: /Khách hàng & Giữ chân/ }))
    await user.click(await screen.findByRole('button', { name: /Tạo chiến dịch kích cầu/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Hiện không có khách nào lâu không ghé để kích cầu.')
    expect(onOpenWizard).not.toHaveBeenCalled()
  })

  it('TC-M31-06/07: tab Điểm & Voucher – công nợ điểm, top quà, burn rate', async () => {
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
    expect(v).toHaveTextContent('50.000 đ')
    expect(v).not.toHaveTextContent(/doanh thu|ROI/i)
  })

  it('TC-M31-08/09: xuất .csv chạy nền – tiến trình "N dòng… X%", tự tải xuống, gửi đúng phạm vi + bộ lọc', async () => {
    useApi()
    const bodies: unknown[] = []
    let polls = 0
    server.use(
      http.post(`${BASE}/exports`, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ success: true, data: { id: 'e1', status: 'PROCESSING', progress: 0, rowCount: 0, format: 'csv', scopes: ['CUSTOMERS'], filename: null, error: null, createdAt: '2026-11-23T03:00:00.000Z' } }, { status: 202 })
      }),
      http.get(`${BASE}/exports/e1`, () => {
        polls += 1
        return polls < 3
          ? ok({ id: 'e1', status: 'PROCESSING', progress: 66, rowCount: 1250, format: 'csv', scopes: ['CUSTOMERS'], filename: null, error: null, createdAt: '' })
          : ok({ id: 'e1', status: 'DONE', progress: 100, rowCount: 1300, format: 'csv', scopes: ['CUSTOMERS'], filename: 'bao-cao.csv', error: null, createdAt: '' })
      }),
      http.get(`${BASE}/exports/e1/download`, () => new HttpResponse('﻿# Khách\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="bao-cao-diem-hen-2026-11-23.csv"' } })),
    )
    Object.assign(window.URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { user } = renderPage()
    await screen.findByText('Võ Minh Tuấn')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Khu vực' }), 'POCKET')
    await user.click(screen.getByRole('button', { name: /Xuất Excel \/ CSV/ }))
    const dlg = screen.getByRole('dialog', { name: 'Xuất báo cáo khách hàng & điểm' })
    await user.click(within(dlg).getByText('CSV Comma'))
    await user.click(within(dlg).getByLabelText(/Báo cáo sử dụng điểm/))
    await user.click(within(dlg).getByRole('button', { name: /Tải xuống ngay \(\.csv\)/ }))
    expect(await within(dlg).findByText('Đang tạo file báo cáo (1.250 dòng dữ liệu)...')).toBeInTheDocument()
    expect(within(dlg).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '66')
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('bao-cao-diem-hen-2026-11-23.csv')
    expect(screen.getByText('Đã tạo và tải xuống bao-cao-diem-hen-2026-11-23.csv.')).toBeInTheDocument()
    expect(bodies).toEqual([{ format: 'csv', scopes: ['CUSTOMERS'], filters: { from: `${today.slice(0, 8)}01`, to: today, granularity: 'day', area: 'POCKET' } }])
    click.mockRestore()
  })

  it('TC-M31-10: bỏ chọn hết phạm vi → nút tải xuống bị khoá, không gọi API; lỗi tạo file → báo lỗi', async () => {
    useApi()
    let posted = 0
    server.use(
      http.post(`${BASE}/exports`, () => ((posted += 1), HttpResponse.json({ success: true, data: { id: 'e2', status: 'PROCESSING', progress: 0, rowCount: 0, format: 'xlsx', scopes: ['CUSTOMERS'], filename: null, error: null, createdAt: '' } }, { status: 202 }))),
      http.get(`${BASE}/exports/e2`, () => ok({ id: 'e2', status: 'FAILED', progress: 50, rowCount: 10, format: 'xlsx', scopes: ['CUSTOMERS'], filename: null, error: 'x', createdAt: '' })),
    )
    const { user } = renderPage()
    await screen.findByText('Võ Minh Tuấn')
    await user.click(screen.getByRole('button', { name: /Xuất Excel \/ CSV/ }))
    const dlg = screen.getByRole('dialog')
    await user.click(within(dlg).getByLabelText('Khách mới & khách quay lại'))
    await user.click(within(dlg).getByLabelText(/Báo cáo sử dụng điểm/))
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
    await screen.findByText('Võ Minh Tuấn')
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
    expect(bodies[0]).toEqual({ enabled: true, time: '23:00', frequency: 'DAILY', recipients: ['boss@gmail.com', 'ketoan@gmail.com'], format: 'csv', scopes: ['CUSTOMERS', 'POINTS'] })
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
    useApi({ cus: () => ((n += 1), n === 1 ? fail(403, 'FORBIDDEN') : ok(customers())) })
    const { user } = renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn không có quyền xem báo cáo chuyên sâu.')
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText('Võ Minh Tuấn')).toBeInTheDocument()
  })

  it('401 → đăng xuất', async () => {
    useApi({ cus: () => fail(401, 'UNAUTHENTICATED') })
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })

  it('mất mạng → thông báo kết nối', async () => {
    useApi({ cus: () => HttpResponse.error() })
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
  })
})
