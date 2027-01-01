import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayColumns, Payroll as PayrollData, PayrollRow } from '../../api/payroll'
import { server } from '../../test/setup'
import Payroll from './Payroll'

// Màn Lương nhân viên của chủ quán (Đợt 5)
const ok = (data: unknown) => HttpResponse.json({ success: true, data })
const BOSS = { fullName: 'Chủ quán', role: 'BOSS' }
const zero = { open: 0, missingOut: 0, overtimePending: 0, overtimeMinutes: 0 }
const noEntry = { bonusExtra: 0, penalty: 0, shortage: 0, shirtHold: 0, shirtReturn: 0, advance: 0, note: '' }
const pay = (over: Partial<PayColumns> = {}): PayColumns => {
  const p = { salary: 0, bonus: 0, penalty: 0, shortage: 0, shirtHold: 0, shirtReturn: 0, advance: 0, ...over }
  return { ...p, net: p.salary + p.bonus - p.shirtHold + p.shirtReturn - p.penalty - p.shortage - p.advance }
}
const row = (over: Partial<PayrollRow>): PayrollRow => ({
  id: 'u1', fullName: 'Trần Khoa', employeeCode: 'NV-0001', position: null, isManager: false, active: true, hasProfile: true,
  wage: { effectiveFrom: '2026-12-01', hourlyRate: 30000, nightShift: true }, upcomingWage: null,
  summary: { minutes: 480, dayMinutes: 240, nightMinutes: 240, amount: 220000, days: 1 }, pending: zero, warnings: [], entry: noEntry, pay: pay({ salary: 220000 }), canEdit: true, canEditWage: true, ...over,
})
const payroll = (over: Partial<PayrollData> = {}): PayrollData => ({
  month: '2026-12',
  store: { current: { effectiveFrom: '2026-12-01', eveningRate: 25000, nightStart: '22:00', nightEnd: '06:00' }, upcoming: null, defaults: { nightStart: '22:00', nightEnd: '06:00' } },
  sheet: { lock: null, closedAt: null, closeDay: null, deadline: null, monthOver: false },
  rows: [
    row({}),
    row({ id: 'u2', pay: pay(), fullName: 'Đặng Huy', employeeCode: 'NV-0002', wage: null, warnings: ['NO_WAGE'], summary: { minutes: 240, dayMinutes: 240, nightMinutes: 0, amount: 0, days: 1 }, pending: { ...zero, overtimePending: 1, overtimeMinutes: 30 } }),
  ],
  totals: { pay: pay({ salary: 220000 }), staff: 2, minutes: 720, amount: 220000, noWage: 1, pending: 1 },
  ...over,
})
let current: PayrollData
beforeEach(() => {
  current = payroll()
  server.use(http.get('/api/v1/payroll', () => ok(current)))
})
const renderPage = (onNavigate = vi.fn(), who: { fullName: string; role: string; canManageShifts?: boolean } = BOSS) => {
  render(<Payroll user={who} onNavigate={onNavigate} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Lương nhân viên', () => {
  it('hiện mức quán, tổng tháng, nhắc chưa đặt lương / lượt chưa tính', async () => {
    const nav = vi.fn()
    const user = renderPage(nav)
    const total = await screen.findByRole('region', { name: 'Tổng tháng' })
    expect(total).toHaveTextContent('220.000đ')
    await user.click(within(total).getByRole('button', { name: /lượt chưa tính/ }))
    expect(nav).toHaveBeenCalledWith('shiftBoard')
    // Nhắc chưa đặt lương → sang Tài khoản nhân viên
    await user.click(within(total).getByRole('button', { name: /1 người có công nhưng chưa đặt lương/ }))
    expect(nav).toHaveBeenCalledWith('staff')
    await user.click(screen.getByRole('tab', { name: 'Mức chung' }))
    expect(screen.getByRole('region', { name: 'Mức chung của quán' })).toHaveTextContent('Ca tối thường: 25.000đ/giờ · Giờ khuya 22:00 – 06:00')
  })

  it('thưởng nhiệm vụ cộng vào tổng tháng', async () => {
    const base = payroll()
    current = payroll({ rows: [row({ bonus: { amount: 10000, pending: 0 } })], totals: { ...base.totals, bonus: 10000 } })
    renderPage()
    const total = await screen.findByRole('region', { name: 'Tổng tháng' })
    expect(total).toHaveTextContent('230.000đ')
    expect(total).toHaveTextContent('Gồm 10.000đ thưởng nhiệm vụ')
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
    await user.click(await screen.findByRole('tab', { name: 'Mức chung' }))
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

  it('quản lý đặt lương tăng ca chung; nhắc ai đang có mức riêng', async () => {
    let body: unknown
    current = payroll({ rows: [row({}), row({ id: 'u2', fullName: 'Đặng Huy', wage: { effectiveFrom: '2026-12-01', hourlyRate: 25000, overtimeRate: 45000, nightShift: false } })] })
    server.use(
      http.put('/api/v1/payroll/default-overtime', async ({ request }) => {
        body = await request.json()
        current = { ...current, overtime: { current: { effectiveFrom: '2026-12-01', rate: 40000 }, upcoming: null } }
        return ok(current)
      }),
    )
    const user = renderPage(vi.fn(), { fullName: 'Nguyễn Quân', role: 'STAFF', canManageShifts: true })
    await user.click(await screen.findByRole('tab', { name: 'Mức chung' }))
    const box = await screen.findByRole('region', { name: 'Mức chung của quán' })
    expect(box).toHaveTextContent('Tăng ca, mọi nhân viên: như giờ thường')
    await user.click(within(box).getByRole('button', { name: 'Đổi mức tăng ca' }))
    const dlg = within(screen.getByRole('dialog', { name: 'Lương tăng ca chung' }))
    expect(dlg.getByRole('note')).toHaveTextContent('Đặng Huy (45.000đ)')
    const input = dlg.getByLabelText('Lương tăng ca (đ/giờ)')
    await user.type(input, '500')
    await user.click(dlg.getByRole('button', { name: 'Lưu' }))
    expect(body).toBeUndefined()
    await user.clear(input)
    await user.type(input, '40000')
    await user.click(dlg.getByRole('button', { name: 'Lưu' }))
    await waitFor(() => expect(box).toHaveTextContent('Tăng ca, mọi nhân viên: 40.000đ/giờ'))
    expect(body).toMatchObject({ rate: 40000, effectiveFrom: expect.stringMatching(/-01$/) })
  })

  it('làm 2 ca trong ngày: ca thứ 2 nằm bên tăng ca, sửa giờ được; chưa đặt mức tăng ca thì nhắc', async () => {
    const part = { minutes: 300, rate: 25000, amount: 125000 }
    const item = { workDate: '2026-12-21', status: 'CLOSED', minutes: 300, dayMinutes: 300, nightMinutes: 0, dayRate: 25000, nightRate: null, amount: 125000, note: null }
    server.use(
      http.get('/api/v1/payroll/staff/:id', () =>
        ok({
          user: { id: 'u1', fullName: 'Trần Khoa', employeeCode: null }, history: [], month: '2026-12', wage: null, upcomingWage: null, store: null, summary: payroll().rows[0].summary, pending: zero, warnings: ['NO_OVERTIME_RATE'],
          items: [{ ...item, id: 'a1', shiftName: 'Ca tối', checkInAt: '2026-12-21T09:00:00.000Z', checkOutAt: '2026-12-21T14:00:00.000Z' }, { ...item, id: 'a2', shiftName: 'Ca 21h', second: true, checkInAt: '2026-12-21T14:00:00.000Z', checkOutAt: '2026-12-21T19:00:00.000Z' }],
          table: {
            rows: [{ day: 21, date: '2026-12-21', work: { ...part, inAt: '2026-12-21T09:00:00.000Z', outAt: '2026-12-21T14:00:00.000Z', attendanceId: 'a1' }, overtime: { ...part, inAt: '2026-12-21T14:00:00.000Z', outAt: '2026-12-21T19:00:00.000Z', attendanceId: 'a2', second: true } }],
            total: { workMinutes: 300, workAmount: 125000, overtimeMinutes: 300, overtimeAmount: 125000 },
          },
        }),
      ),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Bảng chi tiết Trần Khoa' }))
    const dlg = screen.getByRole('dialog', { name: /Lương Trần Khoa/ })
    expect(await within(dlg).findByText(/Chưa đặt mức tăng ca/)).toBeInTheDocument()
    await user.click(within(dlg).getAllByRole('button', { name: 'Sửa công ngày 21: giờ ra' })[1])
    expect(within(within(dlg).getByRole('group', { name: 'Sửa công' })).getByLabelText('Giờ vào')).toHaveValue('21:00')
  })

  it('chi tiết: bấm tên trên bảng tổng → bảng từng ngày 2 bên + lịch sử lương; đổi giá tăng ca 1 ngày', async () => {
    const table = (rate: number) => ({
      rows: [
        { day: 20, date: '2026-12-20', work: null, overtime: null },
        { day: 21, date: '2026-12-21', work: { inAt: '2026-12-21T11:00:00.000Z', outAt: '2026-12-21T19:00:00.000Z', minutes: 480, rate: 25000, amount: 200000 }, overtime: { inAt: '2026-12-21T19:00:00.000Z', outAt: '2026-12-21T20:00:00.000Z', minutes: 60, rate, amount: rate, attendanceId: 'a1' } },
      ],
      total: { workMinutes: 480, workAmount: 200000, overtimeMinutes: 60, overtimeAmount: rate },
    })
    let body: unknown
    server.use(
      http.put('/api/v1/payroll/staff/:id/overtime-rate', async ({ request }) => {
        body = await request.json()
        return ok({ user: { id: 'u1', fullName: 'Trần Khoa', employeeCode: null }, history: [], month: '2026-12', wage: null, upcomingWage: null, store: null, summary: payroll().rows[0].summary, pending: zero, warnings: [], items: [], table: table(75000) })
      }),
      http.get('/api/v1/payroll/staff/:id', ({ request }) => {
        expect(new URL(request.url).searchParams.get('month')).toBe('2026-12')
        return ok({
          user: { id: 'u1', fullName: 'Trần Khoa', employeeCode: 'NV-0001' },
          history: [{ effectiveFrom: '2026-12-01', hourlyRate: 30000, nightShift: true }, { effectiveFrom: '2026-11-01', hourlyRate: 28000, nightShift: true }],
          month: '2026-12', wage: { effectiveFrom: '2026-12-01', hourlyRate: 30000, nightShift: true }, upcomingWage: null,
          store: { effectiveFrom: '2026-12-01', eveningRate: 25000, nightStart: '22:00', nightEnd: '06:00' },
          summary: { minutes: 480, dayMinutes: 240, nightMinutes: 240, amount: 220000, days: 1 }, pending: zero, warnings: [], table: table(50000),
          items: [{ id: 'a1', workDate: '2026-12-21', shiftName: 'Ca khuya', checkInAt: '2026-12-21T11:00:00.000Z', checkOutAt: '2026-12-21T19:00:00.000Z', status: 'CLOSED', minutes: 480, dayMinutes: 240, nightMinutes: 240, dayRate: 25000, nightRate: 30000, amount: 220000, note: null }],
        })
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Bảng chi tiết Trần Khoa' }))
    const dlg = screen.getByRole('dialog', { name: /Lương Trần Khoa/ })
    const t = await within(dlg).findByRole('table', { name: 'Bảng lương chi tiết' })
    const day = within(t).getAllByRole('row').find((r) => r.textContent?.startsWith('Ngày 21'))!
    expect(day).toHaveTextContent('Ngày 2118:0002:008h0025.000đ200.000đNgày 2102:0003:001h0050.000đ50.000đ')
    expect(within(dlg).getByRole('region', { name: 'Lịch sử lương' })).toHaveTextContent('Từ 01/11/2026: 28.000đ/giờ')
    await user.click(within(t).getByRole('button', { name: 'Đổi giá tăng ca ngày 21' }))
    const input = within(dlg).getByLabelText('Giá tăng ca ngày 21/12 (đ/giờ)')
    await user.clear(input)
    await user.type(input, '75000{Enter}')
    expect(await within(dlg).findByRole('button', { name: 'Đổi giá tăng ca ngày 21' })).toHaveTextContent('75.000đ')
    expect(body).toEqual({ attendanceId: 'a1', rate: 75000 })
    // Đổi lương cơ bản ngay từ bảng chi tiết
    await user.click(within(dlg).getByRole('button', { name: 'Đổi lương cơ bản' }))
    expect(screen.getByRole('dialog', { name: /Đặt lương theo giờ/ })).toHaveTextContent('Trần Khoa')
  })

  it('giá tiền/h hiện cả ngày nghỉ; quản lý sửa giờ vào – ra, thêm công ngày trống ngay trong bảng', async () => {
    const zeroPart = { work: null, overtime: null }
    let fixed = false
    const sent: unknown[] = []
    server.use(
      http.put('/api/v1/attendance/:id/times', async ({ request, params }) => {
        sent.push([params.id, await request.json()])
        if (sent.length === 1) return HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Giờ này trùng với lượt khác', details: [{ reason: 'OVERLAP' }] } }, { status: 409 })
        fixed = true
        return ok({})
      }),
      http.post('/api/v1/attendance/manual', async ({ request }) => {
        sent.push(await request.json())
        return ok({})
      }),
      http.get('/api/v1/payroll/staff/:id', () =>
        ok({
          user: { id: 'u1', fullName: 'Trần Khoa', employeeCode: null }, history: [], month: '2026-12', wage: null, upcomingWage: null, store: null, summary: payroll().rows[0].summary, pending: zero, warnings: [],
          items: [{ id: 'a1', workDate: '2026-12-21', shiftName: 'Ca khuya', checkInAt: '2026-12-21T15:00:20.000Z', checkOutAt: '2026-12-21T19:00:00.000Z', status: 'CLOSED', minutes: 240, dayMinutes: 240, nightMinutes: 0, dayRate: 25000, nightRate: null, amount: 100000, note: null }],
          table: {
            rows: [
              { day: 20, date: '2026-12-20', rate: 25000, overtimeRate: 40000, ...zeroPart },
              { day: 21, date: '2026-12-21', rate: 25000, overtimeRate: 40000, work: { inAt: '2026-12-21T15:00:20.000Z', outAt: '2026-12-21T19:00:00.000Z', minutes: 240, rate: 25000, amount: 100000, attendanceId: 'a1', ...(fixed && { fix: { reason: 'Máy hết pin', added: false } }) }, overtime: null },
              { day: 22, date: '2999-12-22', rate: 25000, overtimeRate: 40000, ...zeroPart },
            ],
            total: { workMinutes: 240, workAmount: 100000, overtimeMinutes: 0, overtimeAmount: 0 },
          },
        }),
      ),
    )
    const user = renderPage(vi.fn(), { fullName: 'Quân', role: 'STAFF', canManageShifts: true })
    await user.click(await screen.findByRole('button', { name: 'Bảng chi tiết Trần Khoa' }))
    const dlg = screen.getByRole('dialog', { name: /Lương Trần Khoa/ })
    const t = await within(dlg).findByRole('table', { name: 'Bảng lương chi tiết' })
    expect(within(t).getAllByRole('row')[2]).toHaveTextContent('Ngày 20+0h0025.000đ0đNgày 200h0040.000đ0đ')
    expect(within(t).queryByRole('button', { name: 'Thêm công ngày 22' })).not.toBeInTheDocument() // ngày chưa tới

    await user.click(within(t).getByRole('button', { name: 'Sửa công ngày 21: giờ ra' }))
    const box = within(dlg).getByRole('group', { name: 'Sửa công' })
    expect(within(box).getByLabelText('Giờ vào')).toHaveValue('22:00')
    fireEvent.change(within(box).getByLabelText('Giờ ra (hôm sau)'), { target: { value: '05:30' } })
    await user.click(within(box).getByRole('button', { name: 'Lưu công' }))
    expect(box).toHaveTextContent('Vui lòng nhập lý do')
    await user.type(within(box).getByLabelText('Lý do'), 'Máy hết pin')
    await user.click(within(box).getByRole('button', { name: 'Lưu công' }))
    expect(await within(box).findByText('Giờ này trùng với lượt khác')).toBeInTheDocument()
    await user.click(within(box).getByRole('button', { name: 'Lưu công' }))
    expect(await within(dlg).findByRole('list', { name: 'Công đã sửa' })).toHaveTextContent('* Ngày 21/12: quản lý sửa công – Máy hết pin')
    // Giờ vào không đổi: giữ nguyên cả giây
    expect(sent[1]).toEqual(['a1', { checkInAt: '2026-12-21T15:00:20.000Z', checkOutAt: '2026-12-22T05:30:00+07:00', overtime: false, reason: 'Máy hết pin' }])

    await user.click(within(dlg).getByRole('button', { name: 'Thêm công ngày 20' }))
    const add = within(dlg).getByRole('group', { name: 'Thêm công' })
    fireEvent.change(within(add).getByLabelText('Giờ vào'), { target: { value: '08:00' } })
    fireEvent.change(within(add).getByLabelText('Giờ ra'), { target: { value: '16:00' } })
    await user.type(within(add).getByLabelText('Lý do'), 'Quên chấm')
    await user.click(within(add).getByRole('button', { name: 'Lưu công' }))
    await waitFor(() => expect(add).not.toBeInTheDocument())
    expect(sent[2]).toEqual({ userId: 'u1', checkInAt: '2026-12-20T08:00:00+07:00', checkOutAt: '2026-12-20T16:00:00+07:00', overtime: false, reason: 'Quên chấm' })
  })

  it('bảng tổng đúng cột theo mẫu; nhập khoản gửi đủ, tính trước số thực nhận; lỗi hiện trong hộp', async () => {
    let body: Record<string, unknown> = {}
    let bad = true
    server.use(
      http.put('/api/v1/payroll/staff/:id/entry', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        if (bad) return HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Lương tháng này đã chốt', details: [{ reason: 'PAYROLL_CLOSED' }] } }, { status: 409 })
        const p = pay({ salary: 220000, advance: 300000 })
        return ok(payroll({ rows: [row({ pay: p, entry: { ...noEntry, advance: 300000, note: 'thế ca' } })], totals: { ...payroll().totals, pay: p } }))
      }),
    )
    const user = renderPage()
    const t = await screen.findByRole('table', { name: 'Bảng lương tổng' })
    expect(t).toHaveTextContent('BẢNG CHỐT LƯƠNG THƯỞNG PHẠT NHÂN VIÊN THÁNG 12')
    expect(within(t).getAllByRole('columnheader').slice(1).map((h) => h.textContent)).toEqual(['TÊN NV', 'LƯƠNG', 'THƯỞNG', 'PHẠT', 'ÂM QUẦY/KHO', 'Giữ Áo', 'Trả Áo', 'ỨNG', 'THỰC NHẬN', 'GHI CHÚ'])
    await user.click(within(t).getByRole('button', { name: 'Nhập khoản Trần Khoa' }))
    const dlg = screen.getByRole('dialog', { name: 'Nhập khoản tháng này' })
    await user.type(within(dlg).getByLabelText('Ứng'), '300000')
    await user.type(within(dlg).getByLabelText('Ghi chú'), 'thế ca')
    expect(dlg).toHaveTextContent('Thực nhận: -80.000đ')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('đã chốt')
    bad = false
    await user.click(within(dlg).getByRole('button', { name: 'Lưu' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu các khoản của Trần Khoa')
    expect(body).toEqual({ ...noEntry, advance: 300000, note: 'thế ca', month: '2026-12' })
    expect(screen.getByRole('table', { name: 'Bảng lương tổng' })).toHaveTextContent('-80.000đthế ca')
  })

  it('chủ quán chốt lương (nhắc phần chưa tính), đặt hạn nhập; chốt xong có nút mở lại', async () => {
    const calls: unknown[] = []
    current = payroll({ sheet: { ...payroll().sheet, monthOver: true } })
    server.use(
      http.put('/api/v1/payroll/close-day', async ({ request }) => (calls.push(await request.json()), ok(payroll({ sheet: { ...current.sheet, closeDay: 5, deadline: '2027-01-05' } })))),
      http.put('/api/v1/payroll/close', async ({ request }) => (calls.push(await request.json()), ok(payroll({ sheet: { lock: 'CLOSED', closedAt: '2027-01-02T03:00:00.000Z', closeDay: 5, deadline: '2027-01-05', monthOver: true } })))),
    )
    const user = renderPage()
    const bar = await screen.findByRole('group', { name: 'Chốt lương' })
    await user.selectOptions(within(bar).getByLabelText('Hạn quản lý nhập'), '5')
    expect(await screen.findByText('Quản lý nhập được tới hết ngày 05/01.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Chốt lương' }))
    const dlg = screen.getByRole('dialog', { name: 'Chốt lương tháng 12/2026?' })
    expect(within(dlg).getByRole('note')).toHaveTextContent('Còn 1 lượt chấm công chưa tính, 1 người chưa đặt lương')
    await user.click(within(dlg).getByRole('button', { name: 'Chốt lương' }))
    expect(await screen.findByText(/Đã chốt lương ngày 02\/01/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mở lại' })).toBeInTheDocument()
    expect(calls).toEqual([{ day: 5, month: '2026-12' }, { month: '2026-12', closed: true }])
  })

  it('quản lý: xem bảng, nhập khoản nhân viên; không có nút đổi mức quán / chốt / sửa của mình', async () => {
    current = payroll({ sheet: { ...payroll().sheet, monthOver: true }, rows: [row({}), row({ id: 'm1', fullName: 'Nguyễn Quân', isManager: true, canEdit: false, canEditWage: false })] })
    const user = renderPage(vi.fn(), { fullName: 'Nguyễn Quân', role: 'STAFF', canManageShifts: true })
    expect(await screen.findByRole('button', { name: 'Nhập khoản Trần Khoa' })).toBeInTheDocument()
    for (const name of ['Nhập khoản Nguyễn Quân', 'Chốt lương']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Hạn quản lý nhập')).not.toBeInTheDocument()
    await user.click(await screen.findByRole('tab', { name: 'Mức chung' }))
    expect(screen.getByRole('button', { name: /Đổi mức tăng ca/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Đổi mức' })).not.toBeInTheDocument()
    // Không có quyền tài khoản nhân viên → không hiện nút mở màn đó
    expect(screen.queryByRole('button', { name: /Tài khoản nhân viên/ })).not.toBeInTheDocument()
  })
})
