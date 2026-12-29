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
  it('hiện tạm tính, chia giờ thường / khuya theo 2 mức, lượt chưa tính', async () => {
    renderPage()
    const sum = await screen.findByRole('region', { name: 'Tạm tính' })
    expect(sum).toHaveTextContent('220.000đ')
    expect(sum).toHaveTextContent('giờ thường 4h00, giờ khuya 4h00')
    expect(sum).toHaveTextContent('30.000đ/giờ · nhân viên khuya (giờ trước 22:00 tính 25.000đ/giờ')
    const day = screen.getByRole('listitem', { name: 'Ngày 21/12' })
    expect(day).toHaveTextContent('4h00 × 25.000đ + 4h00 khuya × 30.000đ')
    expect(within(screen.getByRole('listitem', { name: 'Ngày 22/12' })).getByText('Chưa tính')).toBeInTheDocument()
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
    expect(screen.getByText('Tháng này chưa có ngày công nào.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tháng trước' }))
    await waitFor(() => expect(months).toEqual([null, '2026-11']))
  })
})
