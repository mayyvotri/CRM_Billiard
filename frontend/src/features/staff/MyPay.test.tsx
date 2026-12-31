import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayMonth } from '../../api/payroll'
import { server } from '../../test/setup'
import MyPay from './MyPay'

// Màn Lương của nhân viên (Đợt 5)
const ok = (data: unknown) => HttpResponse.json({ success: true, data })
const STAFF = { fullName: 'Trần Khoa', role: 'STAFF', staffType: 'EMPLOYEE' as const }
const month = (over: Partial<PayMonth> = {}): PayMonth => ({
  month: '2026-12',
  wage: { effectiveFrom: '2026-12-01', hourlyRate: 30000, nightShift: true },
  upcomingWage: null,
  store: { effectiveFrom: '2026-12-01', eveningRate: 25000, nightStart: '22:00', nightEnd: '06:00' },
  summary: { minutes: 480, dayMinutes: 240, nightMinutes: 240, amount: 220000, days: 1 },
  pending: { open: 0, missingOut: 1, overtimePending: 0, overtimeMinutes: 0 },
  warnings: [],
  items: [
    { id: 'a1', workDate: '2026-12-21', shiftName: 'Ca khuya', checkInAt: '2026-12-21T11:00:00.000Z', checkOutAt: '2026-12-21T19:00:00.000Z', status: 'CLOSED', minutes: 480, dayMinutes: 240, nightMinutes: 240, dayRate: 25000, nightRate: 30000, amount: 220000, note: null },
    { id: 'a2', workDate: '2026-12-22', shiftName: 'Ca tối', checkInAt: '2026-12-22T09:00:00.000Z', checkOutAt: null, status: 'MISSING_OUT', minutes: 0, dayMinutes: 0, nightMinutes: 0, dayRate: null, nightRate: null, amount: 0, note: 'Quên tan ca: chưa tính, chờ duyệt sửa công' },
  ],
  table: {
    rows: [
      { day: 21, date: '2026-12-21', work: { inAt: '2026-12-21T11:00:00.000Z', outAt: '2026-12-21T15:00:00.000Z', minutes: 240, rate: 25000, amount: 100000 }, overtime: { inAt: '2026-12-21T19:00:00.000Z', outAt: '2026-12-21T20:00:00.000Z', minutes: 60, rate: 40000, amount: 40000, attendanceId: 'a1' } },
      { day: 21, date: '2026-12-21', work: { inAt: '2026-12-21T15:00:00.000Z', outAt: '2026-12-21T19:00:00.000Z', minutes: 240, rate: 30000, amount: 120000 }, overtime: null },
    ],
    total: { workMinutes: 480, workAmount: 220000, overtimeMinutes: 60, overtimeAmount: 40000 },
  },
  ...over,
})
let months: (string | null)[]
let current: PayMonth
beforeEach(() => {
  months = []
  current = month()
  server.use(
    http.get('/api/v1/payroll/me', ({ request }) => {
      months.push(new URL(request.url).searchParams.get('month'))
      return ok(current)
    }),
  )
})
const renderPage = () => {
  render(<MyPay user={STAFF} onNavigate={vi.fn()} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Lương của tôi', () => {
  it('quản lý tự đổi mức lương của mình; nhân viên thường không có nút', async () => {
    let sent: unknown
    server.use(
      http.put('/api/v1/payroll/staff/m1/wage', async ({ request }) => {
        sent = await request.json()
        return ok(current)
      }),
    )
    const { unmount } = render(<MyPay user={{ ...STAFF, id: 's1' }} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    await screen.findByRole('region', { name: 'Tạm tính' })
    expect(screen.queryByRole('button', { name: /Đổi mức lương/ })).not.toBeInTheDocument()
    unmount()
    render(<MyPay user={{ ...STAFF, id: 'm1', canManageShifts: true }} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    const ue = userEvent.setup()
    await ue.click(await screen.findByRole('button', { name: /Đổi mức lương của tôi/ }))
    const dialog = screen.getByRole('dialog')
    const input = within(dialog).getAllByRole('spinbutton')[0]
    await ue.clear(input)
    await ue.type(input, '35000')
    await ue.click(within(dialog).getByRole('button', { name: 'Lưu lương' }))
    expect(await screen.findByText(/Đã đặt mức lương 35\.000đ\/giờ/)).toBeInTheDocument()
    expect(sent).toMatchObject({ hourlyRate: 35000 })
  })

  it('khoản phạt: trừ vào tạm tính, từng khoản kèm lý do; bỏ ca chưa định mức thì chưa trừ', async () => {
    current = month({
      walkout: { count: 1, pending: 1, penalty: 0 },
      fines: { count: 1, amount: 50000 },
      penaltyItems: [
        { id: 'p1', kind: 'FINE', date: '2026-12-20', amount: 50000, reason: 'Không đồng phục', by: 'Quân' },
        { id: 'w1', kind: 'WALKOUT', date: '2026-12-21', amount: null, reason: 'Bỏ về giữa ca', by: null },
      ],
    })
    renderPage()
    const sum = await screen.findByRole('region', { name: 'Tạm tính' })
    expect(sum).toHaveTextContent('170.000đ')
    expect(sum).toHaveTextContent('− phạt 50.000đ')
    const rows = within(screen.getByRole('region', { name: 'Khoản phạt' })).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Không đồng phục')
    expect(rows[0]).toHaveTextContent('Người phạt: Quân')
    expect(rows[0]).toHaveTextContent('−50.000đ')
    expect(rows[1]).toHaveTextContent('Bỏ ca: Bỏ về giữa ca')
    expect(rows[1]).toHaveTextContent('Chờ đánh giá')
  })

  it('hiện tạm tính, chia giờ thường / khuya theo 2 mức, lượt chưa tính', async () => {
    renderPage()
    const sum = await screen.findByRole('region', { name: 'Tạm tính' })
    expect(sum).toHaveTextContent('220.000đ')
    expect(sum).toHaveTextContent('giờ thường 4h00, giờ khuya 4h00')
    expect(sum).toHaveTextContent('30.000đ/giờ · nhân viên khuya (giờ trước 22:00 tính 25.000đ/giờ')
    // Cùng bảng chi tiết với quản lý, chỉ xem (không có nút đổi giá tăng ca)
    const table = screen.getByRole('table', { name: 'Bảng lương chi tiết' })
    expect(table).toHaveTextContent('Tên nhân viên: Trần Khoa')
    const rows = within(table).getAllByRole('row')
    expect(rows[2]).toHaveTextContent('Ngày 2118:0022:004h0025.000đ100.000đ')
    expect(rows[3]).toHaveTextContent('Ngày 2122:0002:004h0030.000đ120.000đ')
    expect(rows[2]).toHaveTextContent('1h0040.000đ40.000đ')
    expect(rows.at(-1)).toHaveTextContent('Tổng cộng8h00220.000đ')
    expect(within(table).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Ghi chú từng ngày' })).toHaveTextContent('22/12 · Ca tối: Quên tan ca')
    expect(screen.getByRole('note')).toHaveTextContent('Chưa tính: 1 lượt quên tan ca')
    expect(months).toEqual([null])
  })

  it('thưởng nhiệm vụ: cộng vào tổng nhưng ghi riêng; phần chờ duyệt không cộng', async () => {
    current = month({ bonus: { amount: 10000, pending: 5000, items: [{ id: 't1', name: 'Lau kính', workDate: '2026-12-21', amount: 10000 }] } })
    renderPage()
    const sum = await screen.findByRole('region', { name: 'Tạm tính' })
    expect(sum).toHaveTextContent('230.000đ')
    expect(sum).toHaveTextContent('Giờ công 220.000đ + thưởng nhiệm vụ 10.000đ')
    expect(sum).toHaveTextContent('Thưởng chờ đánh giá: 5.000đ (chưa cộng)')
    expect(screen.getByRole('region', { name: 'Thưởng nhiệm vụ' })).toHaveTextContent('Lau kính · 21/12')
  })

  it('tháng đã chốt: hiện các khoản cộng trừ và thực nhận; chưa chốt thì không có khối này', async () => {
    current = month({ slip: { salary: 220000, bonus: 50000, penalty: 10000, shortage: 0, shirtHold: 0, shirtReturn: 0, advance: 100000, net: 160000, closedAt: '2027-01-02T03:00:00.000Z' } })
    renderPage()
    const slip = await screen.findByRole('region', { name: 'Lương đã chốt' })
    expect(slip).toHaveTextContent('160.000đ')
    expect(within(slip).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Lương220.000đ', 'Thưởng50.000đ', 'Phạt-10.000đ', 'Ứng-100.000đ'])
  })

  it('chưa đặt lương → báo hỏi chủ quán; đổi tháng → hỏi đúng tháng', async () => {
    current = month({ wage: null, warnings: ['NO_WAGE'], pending: { open: 0, missingOut: 0, overtimePending: 0, overtimeMinutes: 0 }, items: [] })
    const user = renderPage()
    expect(await screen.findByRole('note')).toHaveTextContent('Hãy báo chủ quán')
    await user.click(screen.getByRole('button', { name: 'Tháng trước' }))
    await waitFor(() => expect(months).toEqual([null, '2026-11']))
  })
})
