import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Payroll as PayrollData, PayrollRow } from '../../api/payroll'
import { server } from '../../test/setup'
import Payroll from './Payroll'

// Màn Lương nhân viên của chủ quán (Đợt 5)
const ok = (data: unknown) => HttpResponse.json({ success: true, data })
const BOSS = { fullName: 'Chủ quán', role: 'BOSS' }
const zero = { open: 0, missingOut: 0, overtimePending: 0, overtimeMinutes: 0 }
const row = (over: Partial<PayrollRow>): PayrollRow => ({
  id: 'u1', fullName: 'Trần Khoa', employeeCode: 'NV-0001', position: null, isManager: false, active: true, hasProfile: true,
  wage: { effectiveFrom: '2026-12-01', hourlyRate: 30000, nightShift: true }, upcomingWage: null,
  summary: { minutes: 480, dayMinutes: 240, nightMinutes: 240, amount: 220000, days: 1 }, pending: zero, warnings: [], ...over,
})
const payroll = (over: Partial<PayrollData> = {}): PayrollData => ({
  month: '2026-12',
  store: { current: { effectiveFrom: '2026-12-01', eveningRate: 25000, nightStart: '22:00', nightEnd: '06:00' }, upcoming: null, defaults: { nightStart: '22:00', nightEnd: '06:00' } },
  rows: [
    row({}),
    row({ id: 'u2', fullName: 'Đặng Huy', employeeCode: 'NV-0002', wage: null, warnings: ['NO_WAGE'], summary: { minutes: 240, dayMinutes: 240, nightMinutes: 0, amount: 0, days: 1 }, pending: { ...zero, overtimePending: 1, overtimeMinutes: 30 } }),
  ],
  totals: { staff: 2, minutes: 720, amount: 220000, noWage: 1, pending: 1 },
  ...over,
})
let current: PayrollData
beforeEach(() => {
  current = payroll()
  server.use(http.get('/api/v1/payroll', () => ok(current)))
})
const renderPage = (onNavigate = vi.fn()) => {
  render(<Payroll user={BOSS} onNavigate={onNavigate} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Lương nhân viên', () => {
  it('hiện mức quán, tổng tháng, từng người (chưa đặt lương, lượt chưa tính)', async () => {
    const nav = vi.fn()
    const user = renderPage(nav)
    expect(await screen.findByRole('region', { name: 'Mức chung của quán' })).toHaveTextContent('Ca tối thường: 25.000đ/giờ · Giờ khuya 22:00 – 06:00')
    const total = screen.getByRole('region', { name: 'Tổng tháng' })
    expect(total).toHaveTextContent('220.000đ')
    expect(total).toHaveTextContent('1 người có công nhưng chưa đặt lương')
    expect(screen.getByRole('listitem', { name: 'Trần Khoa' })).toHaveTextContent('30.000đ/giờ · nhân viên khuya')
    expect(screen.getByRole('listitem', { name: 'Trần Khoa' })).toHaveTextContent('(khuya 4h00)')
    const huy = screen.getByRole('listitem', { name: 'Đặng Huy' })
    expect(huy).toHaveTextContent('Chưa đặt lương')
    expect(huy).toHaveTextContent('1 lượt chưa tính')
    await user.click(within(total).getByRole('button', { name: /lượt chưa tính/ }))
    expect(nav).toHaveBeenCalledWith('shiftBoard')
  })

  it('thưởng nhiệm vụ cộng vào từng người và tổng tháng', async () => {
    const base = payroll()
    current = payroll({ rows: [row({ bonus: { amount: 10000, pending: 0 } })], totals: { ...base.totals, bonus: 10000 } })
    renderPage()
    const total = await screen.findByRole('region', { name: 'Tổng tháng' })
    expect(total).toHaveTextContent('230.000đ')
    expect(total).toHaveTextContent('Gồm 10.000đ thưởng nhiệm vụ')
    expect(screen.getByRole('listitem', { name: 'Trần Khoa' })).toHaveTextContent('thưởng nhiệm vụ 10.000đ')
  })

  it('đặt lương: gửi mức, nhân viên khuya, ngày áp dụng; lỗi máy chủ hiện trong hộp', async () => {
    let body: Record<string, unknown> = {}
    let fail = true
    server.use(
      http.put('/api/v1/payroll/staff/:id/wage', async ({ request, params }) => {
        body = { id: params.id, ...((await request.json()) as object) }
        if (fail) return HttpResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Chỉ đặt được mức áp dụng từ 01/11/2026 trở đi (không sửa lương các tháng đã qua)', details: [{ reason: 'EFFECTIVE_TOO_OLD' }] } }, { status: 400 })
        return ok({})
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Đặt lương Đặng Huy' }))
    const dlg = screen.getByRole('dialog', { name: /Đặt lương theo giờ/ })
    await user.type(within(dlg).getByLabelText('Lương theo giờ (đ/giờ)'), '22000')
    await user.click(within(dlg).getByRole('checkbox'))
    const date = within(dlg).getByLabelText(/Áp dụng từ ngày/)
    await user.clear(date)
    await user.type(date, '2026-10-01')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu lương' }))
    expect(await within(dlg).findByText(/không sửa lương các tháng đã qua/)).toBeInTheDocument()
    expect(body).toEqual({ id: 'u2', hourlyRate: 22000, nightShift: true, effectiveFrom: '2026-10-01' })
    fail = false
    await user.clear(date)
    await user.type(date, '2026-12-01')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu lương' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đặt lương Đặng Huy: 22.000đ/giờ (nhân viên khuya), áp dụng từ 01/12')
  })

  it('đổi mức quán: kiểm tra số trước khi gửi, lưu xong cập nhật', async () => {
    let body: unknown
    server.use(
      http.put('/api/v1/payroll/store-rates', async ({ request }) => {
        body = await request.json()
        return ok(payroll({ store: { current: { effectiveFrom: '2026-12-23', eveningRate: 27000, nightStart: '22:00', nightEnd: '06:00' }, upcoming: null, defaults: { nightStart: '22:00', nightEnd: '06:00' } } }))
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Đổi mức' }))
    const dlg = screen.getByRole('dialog', { name: 'Mức chung của quán' })
    const input = within(dlg).getByLabelText(/Mức ca tối thường \(đ\/giờ\)/)
    await user.clear(input)
    await user.type(input, '500')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu' }))
    expect(within(dlg).getByText(/tối thiểu 1.000đ/)).toBeInTheDocument()
    expect(body).toBeUndefined()
    await user.clear(input)
    await user.type(input, '27000')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Mức chung của quán' })).toHaveTextContent('27.000đ/giờ'))
    expect(body).toMatchObject({ eveningRate: 27000, nightStart: '22:00', nightEnd: '06:00' })
  })

  it('chi tiết: từng ngày + lịch sử lương', async () => {
    server.use(
      http.get('/api/v1/payroll/staff/:id', ({ request }) => {
        expect(new URL(request.url).searchParams.get('month')).toBe('2026-12')
        return ok({
          user: { id: 'u1', fullName: 'Trần Khoa', employeeCode: 'NV-0001' },
          history: [{ effectiveFrom: '2026-12-01', hourlyRate: 30000, nightShift: true }, { effectiveFrom: '2026-11-01', hourlyRate: 28000, nightShift: true }],
          month: '2026-12', wage: { effectiveFrom: '2026-12-01', hourlyRate: 30000, nightShift: true }, upcomingWage: null,
          store: { effectiveFrom: '2026-12-01', eveningRate: 25000, nightStart: '22:00', nightEnd: '06:00' },
          summary: { minutes: 480, dayMinutes: 240, nightMinutes: 240, amount: 220000, days: 1 }, pending: zero, warnings: [],
          items: [{ id: 'a1', workDate: '2026-12-21', shiftName: 'Ca khuya', checkInAt: '2026-12-21T11:00:00.000Z', checkOutAt: '2026-12-21T19:00:00.000Z', status: 'CLOSED', minutes: 480, dayMinutes: 240, nightMinutes: 240, dayRate: 25000, nightRate: 30000, amount: 220000, note: null }],
        })
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Chi tiết Trần Khoa' }))
    const dlg = screen.getByRole('dialog', { name: /Lương Trần Khoa/ })
    expect(await within(dlg).findByRole('listitem', { name: 'Ngày 21/12' })).toHaveTextContent('220.000đ')
    expect(within(dlg).getByRole('region', { name: 'Lịch sử lương' })).toHaveTextContent('Từ 01/11/2026: 28.000đ/giờ')
  })
})
