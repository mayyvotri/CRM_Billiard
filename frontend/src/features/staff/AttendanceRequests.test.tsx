import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { AttendanceReview } from './AttendanceRequests'
import EmployeeDashboard from './EmployeeDashboard'
import { isShiftManager, staffCanOpen, staffHomePage } from './workspace'
import { scanAttendance } from '../../api/attendance'

// Chống chấm công gian lận (22/12/2026): sửa công, duyệt công, mã QR của quản lý, mã máy gửi kèm khi quét.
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
const USER = { id: 's1', fullName: 'Lê Thị Mai', role: 'STAFF' }
const rec = (o: Record<string, unknown> = {}) => ({
  id: 'a1', workDate: '2026-12-20', shiftId: 'c1', shiftName: 'Ca tối', plannedStartAt: '2026-12-20T09:00:00.000Z', plannedEndAt: '2026-12-20T16:00:00.000Z',
  checkInAt: '2026-12-20T09:00:00.000Z', checkOutAt: null, lateMinutes: 0, earlyMinutes: 0, workedMinutes: 0, overtimeMinutes: 0, flags: [], status: 'MISSING_OUT', ...o,
})
let items: unknown[]
let myRequests: unknown[]

beforeEach(() => {
  localStorage.clear()
  items = [rec(), rec({ id: 'a2', workDate: '2026-12-19', status: 'CLOSED', checkOutAt: '2026-12-19T17:00:00.000Z', workedMinutes: 435, overtimeMinutes: 45, flags: ['OVERTIME_PENDING'] })]
  myRequests = []
  server.use(
    http.get('/api/v1/attendance/me/today', () => ok({ serverTime: new Date().toISOString(), current: null, records: [], nextShift: null })),
    http.get('/api/v1/attendance/me', () => ok({ month: '2026-12', summary: { workDays: 1, workedMinutes: 435, lateCount: 0, lateMinutes: 0, earlyCount: 0, missingCount: 1 }, items })),
    http.get('/api/v1/attendance/requests/me', () => ok(myRequests)),
    http.get('/api/v1/shifts/my-week', () => ok({ weekStart: '2026-12-21', weekEnd: '2026-12-27', totalMinutes: 0, days: [] })),
    http.get('/api/v1/notifications', () => ok([], { page: 1, limit: 5, total: 0, unread: 0 })),
  )
})

describe('Nhân viên: sửa công + tăng ca', () => {
  it('lượt quên tan ca → "Sửa công": bắt buộc lý do, gửi giờ về theo giờ VN, xong hiện "Chờ duyệt sửa công"', async () => {
    let body: unknown
    server.use(
      http.post('/api/v1/attendance/requests', async ({ request }) => {
        body = await request.json()
        myRequests = [{ id: 'r1', type: 'CORRECTION', status: 'PENDING', attendance: rec(), minutes: 0 }]
        return ok(myRequests[0])
      }),
    )
    const user = userEvent.setup()
    render(<EmployeeDashboard page="myAttendance" user={USER} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    // Tăng ca chờ duyệt hiện ngay ở lượt đó
    expect(await screen.findByText('Tăng ca 45 phút chờ duyệt')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Sửa công' }))
    const dlg = screen.getByRole('dialog', { name: 'Sửa công' })
    expect(within(dlg).getByLabelText('Giờ về')).toHaveValue('23:00') // mặc định giờ kết thúc ca (giờ VN)
    await user.click(within(dlg).getByRole('button', { name: 'Gửi chủ quán duyệt' }))
    expect(within(dlg).getByText('Ghi lý do (tối thiểu 3 ký tự).')).toBeInTheDocument()
    expect(body).toBeUndefined()
    await user.type(within(dlg).getByLabelText('Lý do'), 'Điện thoại hết pin')
    await user.click(within(dlg).getByRole('button', { name: 'Gửi chủ quán duyệt' }))
    expect(await screen.findByText(/Đã gửi đơn sửa công/)).toBeInTheDocument()
    expect(body).toEqual({ attendanceId: 'a1', checkOutAt: '2026-12-20T16:00:00.000Z', reason: 'Điện thoại hết pin' })
    expect(await screen.findByText('Chờ duyệt sửa công')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sửa công' })).not.toBeInTheDocument()
  })

  it('quét chấm công gửi kèm mã máy cố định (X-Device-Id) cho mọi lần quét', async () => {
    const seen: (string | null)[] = []
    server.use(http.post('/api/v1/attendance/scan', ({ request }) => (seen.push(request.headers.get('X-Device-Id')), ok(rec({ status: 'OPEN' })))))
    await scanAttendance('T1', 'IN')
    await scanAttendance('T2', 'OUT')
    expect(seen[0]).toMatch(/^dv-.{16,}/)
    expect(seen[1]).toBe(seen[0])
  })
})

describe('Chủ quán: Duyệt công', () => {
  const pending = [
    { id: 'r1', type: 'CORRECTION', status: 'PENDING', requestedCheckOutAt: '2026-12-20T16:05:00.000Z', minutes: 0, reason: 'Điện thoại hết pin', staff: { id: 's1', fullName: 'Lê Mai' }, attendance: rec() },
    { id: 'r2', type: 'OVERTIME', status: 'PENDING', requestedCheckOutAt: null, minutes: 45, reason: null, staff: { id: 's2', fullName: 'Võ Phát' }, attendance: rec({ id: 'a3', status: 'CLOSED', checkOutAt: '2026-12-20T17:00:00.000Z', workedMinutes: 435 }) },
  ]
  let list: unknown[]
  beforeEach(() => {
    list = [...pending]
    server.use(http.get('/api/v1/attendance/requests', () => ok(list, { pending: list.length })))
  })

  it('hiện số đơn chờ, chi tiết từng đơn; duyệt → gọi approve, tải lại danh sách', async () => {
    let approved = ''
    server.use(http.post('/api/v1/attendance/requests/:id/approve', ({ params }) => ((approved = String(params.id)), (list = [pending[1]]), ok({ ...pending[0], status: 'APPROVED' }))))
    const user = userEvent.setup()
    render(<AttendanceReview onLogout={vi.fn()} />)
    expect(await screen.findByLabelText('Số đơn chờ duyệt')).toHaveTextContent('2 chờ duyệt')
    const fix = screen.getByRole('listitem', { name: 'Đơn của Lê Mai' })
    expect(fix).toHaveTextContent('Sửa công (quên tan ca)')
    expect(fix).toHaveTextContent('Lý do: Điện thoại hết pin')
    expect(screen.getByRole('listitem', { name: 'Đơn của Võ Phát' })).toHaveTextContent('Tăng ca 45 phút')
    await user.click(within(fix).getByRole('button', { name: /Duyệt/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt sửa công (quên tan ca) của Lê Mai.')
    expect(approved).toBe('r1')
    await waitFor(() => expect(screen.getByLabelText('Số đơn chờ duyệt')).toHaveTextContent('1 chờ duyệt'))
  })

  it('từ chối: bắt buộc lý do, gửi lý do cho nhân viên', async () => {
    let note: unknown
    server.use(http.post('/api/v1/attendance/requests/:id/reject', async ({ request }) => ((note = await request.json()), (list = [pending[0]]), ok({ ...pending[1], status: 'REJECTED' }))))
    const user = userEvent.setup()
    render(<AttendanceReview onLogout={vi.fn()} />)
    const ot = await screen.findByRole('listitem', { name: 'Đơn của Võ Phát' })
    await user.click(within(ot).getByRole('button', { name: 'Từ chối' }))
    await user.click(within(ot).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(within(ot).getByRole('alert')).toHaveTextContent('Ghi lý do từ chối')
    await user.type(within(ot).getByLabelText('Lý do từ chối'), 'Không giao việc thêm')
    await user.click(within(ot).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã từ chối đơn của Võ Phát.')
    expect(note).toEqual({ note: 'Không giao việc thêm' })
  })
})

describe('Mã QR chấm công (23/12/2026: bỏ Máy chấm công)', () => {
  it('chỉ quản lý (shift.manage) mở được màn hiện mã; nhân viên thường / tài khoản quầy thì không', () => {
    expect(staffCanOpen({ staffType: 'EMPLOYEE', canManageShifts: true }, 'attendanceQr')).toBe(true)
    expect(staffCanOpen({ staffType: 'EMPLOYEE' }, 'attendanceQr')).toBe(false)
    expect(staffCanOpen({ staffType: 'COUNTER' }, 'attendanceQr')).toBe(false)
    expect(staffCanOpen({ staffType: 'COUNTER', canManageShifts: true }, 'attendanceQr')).toBe(false)
    expect(staffHomePage({ staffType: 'EMPLOYEE', canManageShifts: true })).toBe('employeeDashboard')
  })
})

describe('Quản lý (nhân viên có quyền shift.manage)', () => {
  it('mở được Lịch & Chấm công, menu có "Quản lý chấm công"; nhân viên thường thì không', async () => {
    const mgr = { staffType: 'EMPLOYEE' as const, canManageShifts: true }
    expect(isShiftManager(mgr)).toBe(true)
    expect(staffCanOpen(mgr, 'shiftBoard')).toBe(true)
    expect(staffCanOpen(mgr, 'attendanceQr')).toBe(true)
    expect(staffCanOpen(mgr, 'staff')).toBe(false) // cần thêm staff.manage
    expect(staffCanOpen({ ...mgr, canManageStaff: true }, 'staff')).toBe(true)
    expect(staffCanOpen({ staffType: 'EMPLOYEE' }, 'shiftBoard')).toBe(false)
    expect(staffCanOpen({ staffType: 'COUNTER', canManageShifts: true }, 'shiftBoard')).toBe(false)
    server.use(
      http.get('/api/v1/attendance', () => ok({ date: '2026-12-23', summary: { working: 0, closed: 0, late: 0, notIn: 0, missingOut: 0, review: 0 }, rows: [] })),
      http.get('/api/v1/attendance/requests', () => ok([], { pending: 0 })),
    )
    render(<EmployeeDashboard page="employeeDashboard" user={{ ...USER, canManageShifts: true }} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    const menu = screen.getByRole('complementary', { name: 'Menu nhân viên' })
    expect(within(menu).getByRole('button', { name: 'Quản lý chấm công' })).toBeInTheDocument()
  })

  it('đơn của chính mình: không có nút duyệt, ghi cần người khác duyệt', async () => {
    server.use(
      http.get('/api/v1/attendance/requests', () =>
        ok([{ id: 'r9', type: 'OVERTIME', status: 'PENDING', requestedCheckOutAt: null, minutes: 30, reason: null, staff: { id: 'm1', fullName: 'Nguyễn Quân' }, attendance: rec({ status: 'CLOSED' }) }], { pending: 1 }),
      ),
    )
    render(<AttendanceReview meId="m1" onLogout={vi.fn()} />)
    const mine = await screen.findByRole('listitem', { name: 'Đơn của Nguyễn Quân' })
    expect(mine).toHaveTextContent('cần chủ quán hoặc quản lý khác duyệt')
    expect(within(mine).queryByRole('button', { name: /Duyệt/ })).not.toBeInTheDocument()
  })
})
