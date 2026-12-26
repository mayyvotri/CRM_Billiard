import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import EmployeeDashboard from './EmployeeDashboard'

// Dashboard quản lý (23/12/2026): quản lý (nhân viên có quyền shift.manage) thấy Ca hôm nay / Nhân viên hôm nay / Đơn chờ duyệt
vi.mock('qr-scanner', () => ({
  default: class {
    start() {
      return Promise.resolve()
    }
    stop() {}
    destroy() {}
  },
}))

const ok = (data: unknown, meta?: unknown) => HttpResponse.json({ success: true, data, meta })
const MANAGER = { id: 'm1', fullName: 'Nguyễn Quân', role: 'STAFF', staffType: 'EMPLOYEE' as const, canManageShifts: true, canManageStaff: true }
const row = (o: Record<string, unknown> = {}) => ({
  staff: { id: 's1', fullName: 'Lê Thị Mai', employeeCode: 'NV-0001', position: 'Phục vụ' },
  shiftName: 'Ca tối', plannedStartAt: '2026-12-23T09:00:00.000Z', plannedEndAt: '2026-12-23T16:00:00.000Z',
  checkInAt: '2026-12-23T09:10:00.000Z', checkOutAt: null, lateMinutes: 10, earlyMinutes: 0, workedMinutes: 50, overtimeMinutes: 0, flags: [], status: 'WORKING', ...o,
})
const board = {
  date: '2026-12-23',
  summary: { working: 1, closed: 0, late: 1, notIn: 1, missingOut: 0, review: 0 },
  rows: [row(), row({ staff: { id: 's2', fullName: 'Võ Phát', employeeCode: 'NV-0002', position: null }, checkInAt: null, lateMinutes: 0, workedMinutes: 0, status: 'NOT_IN' })],
}
const att = { id: 'a9', workDate: '2026-12-22', shiftId: 'c1', shiftName: 'Ca tối', plannedStartAt: '2026-12-22T09:00:00.000Z', plannedEndAt: '2026-12-22T16:00:00.000Z', checkInAt: '2026-12-22T09:00:00.000Z', checkOutAt: '2026-12-22T17:00:00.000Z', lateMinutes: 0, earlyMinutes: 0, workedMinutes: 435, overtimeMinutes: 45, flags: ['OVERTIME_PENDING'], status: 'CLOSED' }
const request = (id: string, staff: { id: string; fullName: string }) => ({ id, type: 'OVERTIME', status: 'PENDING', requestedCheckOutAt: null, minutes: 45, reason: null, staff, attendance: att })

let pending: unknown[]
let boardCalls: number
beforeEach(() => {
  localStorage.clear()
  boardCalls = 0
  pending = [request('r1', { id: 's1', fullName: 'Lê Thị Mai' }), request('r2', { id: 'm1', fullName: 'Nguyễn Quân' })]
  server.use(
    http.get('/api/v1/attendance/me/today', () => ok({ serverTime: new Date().toISOString(), current: null, records: [], canCheckIn: true, unscheduled: null, nextShift: null })),
    http.get('/api/v1/attendance/me', () => ok({ month: '2026-12', summary: { workDays: 0, workedMinutes: 0, lateCount: 0, lateMinutes: 0, earlyCount: 0, missingCount: 0 }, items: [] })),
    http.get('/api/v1/attendance/requests/me', () => ok([])),
    http.get('/api/v1/roster/swaps/review', () => ok([])),
    http.get('/api/v1/roster/double-shifts', () => ok([])),
    http.get('/api/v1/shifts/my-week', () => ok({ weekStart: '2026-12-21', weekEnd: '2026-12-27', totalMinutes: 0, days: [] })),
    http.get('/api/v1/notifications', () => ok([], { page: 1, limit: 5, total: 0, unread: 0 })),
    http.get('/api/v1/attendance', () => {
      boardCalls++
      return ok(board)
    }),
    http.get('/api/v1/attendance/requests', () => ok(pending, { pending: pending.length })),
  )
})

function renderDashboard(user: Omit<typeof MANAGER, 'canManageShifts'> & { canManageShifts: boolean } = MANAGER) {
  const onNavigate = vi.fn()
  render(<EmployeeDashboard page="employeeDashboard" user={user} onNavigate={onNavigate} onLogout={vi.fn()} />)
  return { ue: userEvent.setup(), onNavigate }
}

describe('Dashboard quản lý', () => {
  it('menu riêng: "Dashboard quản lý", nhóm Quản lý có "Quản lý chấm công"; khung chào ghi "Quản lý ca"', async () => {
    renderDashboard()
    const menu = screen.getByRole('complementary', { name: 'Menu nhân viên' })
    expect(within(menu).getByRole('button', { name: 'Dashboard quản lý' })).toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: 'Dashboard nhân viên' })).not.toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: 'Quản lý chấm công' })).toBeInTheDocument()
    // 26/12/2026: bỏ mã QR chấm công
    expect(within(menu).queryByRole('button', { name: 'Mã QR chấm công' })).not.toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: 'Tài khoản nhân viên' })).toBeInTheDocument()
    // chữ dưới tên quán + tên nhóm menu
    expect(within(menu).getAllByText('Quản lý').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByRole('region', { name: 'Chấm công hôm nay' })).toHaveTextContent('Quản lý ca')
    // Công của chính mình vẫn còn, ở dưới
    expect(screen.getByRole('heading', { name: 'Công của tôi' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Tổng hợp công trong tháng' })).toBeInTheDocument()
  })

  it('Ca hôm nay: ô số theo bảng công + số đơn chờ; bấm ô → mở Quản lý chấm công', async () => {
    const { ue, onNavigate } = renderDashboard()
    const today = screen.getByRole('region', { name: 'Ca hôm nay' })
    await waitFor(() => expect(within(today).getByRole('button', { name: 'Đang làm' })).toHaveTextContent('1'))
    expect(within(today).getByRole('button', { name: 'Chưa vào ca / Vắng' })).toHaveTextContent('1')
    expect(within(today).getByRole('button', { name: 'Đi trễ' })).toHaveTextContent('1')
    expect(within(today).getByRole('button', { name: 'Quên tan ca' })).toHaveTextContent('0')
    await waitFor(() => expect(within(today).getByRole('button', { name: 'Đơn chờ duyệt' })).toHaveTextContent('2'))
    await ue.click(within(today).getByRole('button', { name: 'Đi trễ' }))
    expect(onNavigate).toHaveBeenCalledWith('shiftBoard')
  })

  it('Nhân viên hôm nay: giờ ca, giờ vào, trạng thái, đi trễ', async () => {
    renderDashboard()
    const list = screen.getByRole('region', { name: 'Nhân viên hôm nay' })
    const mai = await within(list).findByRole('listitem', { name: 'Lê Thị Mai' })
    expect(mai).toHaveTextContent('Phục vụ')
    expect(mai).toHaveTextContent('Ca tối 16:00 – 23:00 · Vào 16:10')
    expect(mai).toHaveTextContent('Đang làm')
    expect(mai).toHaveTextContent('Trễ 10 phút')
    expect(within(list).getByRole('listitem', { name: 'Võ Phát' })).toHaveTextContent('Chưa vào ca')
  })

  it('duyệt đơn ngay trên dashboard: gọi duyệt, số đơn chờ giảm, bảng công tải lại; đơn của chính mình không có nút duyệt', async () => {
    let approved = ''
    server.use(
      http.post('/api/v1/attendance/requests/:id/approve', ({ params }) => {
        approved = String(params.id)
        pending = pending.filter((r) => (r as { id: string }).id !== approved)
        return ok({})
      }),
    )
    const { ue } = renderDashboard()
    const review = screen.getByRole('region', { name: 'Duyệt công' })
    const mine = await within(review).findByRole('listitem', { name: 'Đơn của Nguyễn Quân' })
    expect(within(mine).queryByRole('button', { name: /Duyệt/ })).not.toBeInTheDocument()
    await waitFor(() => expect(boardCalls).toBe(1))
    const other = within(review).getByRole('listitem', { name: 'Đơn của Lê Thị Mai' })
    await ue.click(within(other).getByRole('button', { name: /Duyệt/ }))
    await waitFor(() => expect(approved).toBe('r1'))
    expect(await within(review).findByRole('status')).toHaveTextContent('Đã duyệt tăng ca 45 phút của Lê Thị Mai.')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Đơn chờ duyệt' })).toHaveTextContent('1'))
    await waitFor(() => expect(boardCalls).toBe(2))
  })

  it('nhân viên thường: không có các khối quản lý, không tải bảng công của quán', async () => {
    renderDashboard({ ...MANAGER, canManageShifts: false })
    await screen.findByRole('region', { name: 'Chấm công gần đây' })
    expect(screen.queryByRole('region', { name: 'Ca hôm nay' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Duyệt công' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Công của tôi' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: 'Menu nhân viên' })).getByRole('button', { name: 'Dashboard nhân viên' })).toBeInTheDocument()
    expect(boardCalls).toBe(0)
  })
})
