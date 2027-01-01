import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { AttendanceReview, ShiftClosings } from './AttendanceRequests'
import EmployeeDashboard from './EmployeeDashboard'
import { isShiftManager, staffCanOpen } from './workspace'
import { clockAttendance } from '../../api/attendance'

// Chống chấm công gian lận (22/12/2026): sửa công, duyệt công, mã máy gửi kèm khi chấm công.
const ok = (data: unknown, meta?: unknown) => HttpResponse.json({ success: true, data, meta })
// Đơn cần duyệt là card: bấm vào mới có chi tiết + nút xử lý
const openCard = async (user: { click: (el: Element) => Promise<void> }, title: string) => {
  await user.click(await screen.findByRole('button', { name: `Xem chi tiết: ${title}` }))
  return screen.getByRole('dialog', { name: title })
}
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
    http.get('/api/v1/attendance/me/today', () => ok({ serverTime: new Date().toISOString(), current: null, records: [], canCheckIn: true, unscheduled: null, nextShift: null })),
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

  it('chấm công gửi kèm mã máy cố định (X-Device-Id) cho mọi lần bấm', async () => {
    const seen: (string | null)[] = []
    server.use(http.post('/api/v1/attendance/clock', ({ request }) => (seen.push(request.headers.get('X-Device-Id')), ok(rec({ status: 'OPEN' })))))
    await clockAttendance('IN')
    await clockAttendance('OUT')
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
    expect(screen.getByRole('button', { name: 'Xem chi tiết: Đơn của Võ Phát' })).toHaveTextContent('Tăng ca 45 phút')
    const fix = await openCard(user, 'Đơn của Lê Mai')
    expect(fix).toHaveTextContent('Sửa công (quên tan ca)')
    expect(fix).toHaveTextContent('Lý do: Điện thoại hết pin')
    await user.click(within(fix).getByRole('button', { name: /Duyệt/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt sửa công (quên tan ca) của Lê Mai.')
    expect(approved).toBe('r1')
    await waitFor(() => expect(screen.getByLabelText('Số đơn chờ duyệt')).toHaveTextContent('1 chờ duyệt'))
  })

  it('đơn vào ca sớm: nói rõ thay ai, người đó trả lời thế nào, duyệt / từ chối tính từ giờ nào', async () => {
    list = [{ id: 'r3', type: 'EARLY', status: 'PENDING', requestedCheckInAt: '2026-12-20T08:00:00.000Z', requestedCheckOutAt: null, minutes: 60, relieves: { id: 's1', fullName: 'Lê Mai' }, handover: 'DECLINED', reason: null, staff: { id: 's2', fullName: 'Võ Phát' }, attendance: rec({ status: 'OPEN' }) }]
    render(<AttendanceReview onLogout={vi.fn()} />)
    const dlg = await openCard(userEvent.setup(), 'Đơn của Võ Phát')
    expect(dlg).toHaveTextContent('Vào ca sớm 1h00')
    expect(dlg).toHaveTextContent('Xin thay Lê Mai, người này không đồng ý giao ca. Duyệt thì tính công từ 15:00, từ chối thì tính từ 16:00')
  })

  it('từ chối: bắt buộc lý do, gửi lý do cho nhân viên', async () => {
    let note: unknown
    server.use(http.post('/api/v1/attendance/requests/:id/reject', async ({ request }) => ((note = await request.json()), (list = [pending[0]]), ok({ ...pending[1], status: 'REJECTED' }))))
    const user = userEvent.setup()
    render(<AttendanceReview onLogout={vi.fn()} />)
    const ot = await openCard(user, 'Đơn của Võ Phát')
    await user.click(within(ot).getByRole('button', { name: 'Từ chối' }))
    await user.click(within(ot).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(within(ot).getByRole('alert')).toHaveTextContent('Ghi lý do từ chối')
    await user.type(within(ot).getByLabelText('Lý do từ chối'), 'Không giao việc thêm')
    await user.click(within(ot).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã từ chối đơn của Võ Phát.')
    expect(note).toEqual({ note: 'Không giao việc thêm' })
  })
})

describe('Quản lý (nhân viên có quyền shift.manage)', () => {
  it('mở được Lịch & Chấm công, menu có "Quản lý chấm công"; nhân viên thường thì không', async () => {
    const mgr = { staffType: 'EMPLOYEE' as const, canManageShifts: true }
    expect(isShiftManager(mgr)).toBe(true)
    expect(staffCanOpen(mgr, 'shiftBoard')).toBe(true)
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
    const mine = await openCard(userEvent.setup(), 'Đơn của Nguyễn Quân')
    expect(mine).toHaveTextContent('cần chủ quán hoặc quản lý khác duyệt')
    expect(within(mine).queryByRole('button', { name: /Duyệt/ })).not.toBeInTheDocument()
  })
})

describe('Duyệt giờ ca khuya (tới hết khách)', () => {
  const person = (o: Record<string, unknown>) => ({ checkInAt: '2026-12-22T15:00:00.000Z', payFrom: '2026-12-22T15:00:00.000Z', lateMinutes: 0, excusedLateMinutes: 0, pressedOutAt: null, working: false, closeAt: null, workedMinutes: 0, decided: null, canEdit: true, ...o })
  const shift = {
    shiftId: 'k1', shiftName: 'Ca khuya', workDate: '2026-12-22', startAt: '2026-12-22T15:00:00.000Z', status: 'PENDING', closedBy: null, waiting: 3, working: 0, lock: null,
    people: [
      person({ attendanceId: 'a1', staff: { id: 's1', fullName: 'Lê Mai' }, pressedOutAt: '2026-12-22T20:00:25.000Z' }),
      person({ attendanceId: 'a2', staff: { id: 's2', fullName: 'Võ Phát' }, checkInAt: '2026-12-22T15:12:00.000Z', payFrom: '2026-12-22T15:12:00.000Z', lateMinutes: 12, pressedOutAt: '2026-12-22T18:00:00.000Z' }),
      person({ attendanceId: 'a3', staff: { id: 's3', fullName: 'Trần An' } }),
    ],
  }
  const openDialog = async (items: unknown[]) => {
    const sent: unknown[] = []
    server.use(
      http.get('/api/v1/attendance/closings', () => ok({ pending: items.length, items })),
      http.put('/api/v1/attendance/closings/k1', async ({ request }) => {
        sent.push(await request.json())
        return ok({ pending: 0, items: [] })
      }),
    )
    const ue = userEvent.setup()
    render(<ShiftClosings onLogout={vi.fn()} />)
    const card = await screen.findByRole('button', { name: 'Duyệt giờ Ca khuya thứ 3 22/12' })
    await ue.click(card)
    return { ue, sent, card, dialog: screen.getByRole('dialog') }
  }

  it('đúng giờ → duyệt luôn 1 người với đúng giờ đã bấm; người quên bấm phải nhập giờ', async () => {
    const { ue, sent, card, dialog } = await openDialog([shift])
    expect(card).toHaveTextContent('1 người quên bấm tan ca')
    const rows = within(dialog).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('đúng giờ')
    expect(rows[0]).toHaveTextContent('Tính công 5h00')
    expect(rows[1]).toHaveTextContent('trễ 12 phút')
    expect(rows[2]).toHaveTextContent('Quên bấm tan ca')
    await ue.click(within(rows[2]).getByRole('button', { name: 'Duyệt giờ của Trần An' }))
    expect(rows[2]).toHaveTextContent('Nhập giờ ra.')
    expect(sent).toEqual([])
    await ue.click(within(rows[0]).getByRole('button', { name: 'Duyệt giờ của Lê Mai' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt giờ Lê Mai')
    expect(sent).toEqual([{ people: [{ attendanceId: 'a1', endAt: '2026-12-22T20:00:25.000Z' }] }])
  })

  it('sai giờ → sửa rồi duyệt cả ca một lần', async () => {
    const { ue, sent, dialog } = await openDialog([shift])
    fireEvent.change(within(dialog).getByLabelText('Giờ ra của Võ Phát'), { target: { value: '02:30' } })
    expect(within(dialog).getAllByRole('listitem')[1]).toHaveTextContent('Tính công 4h18')
    fireEvent.change(within(dialog).getByLabelText('Giờ ra của Trần An'), { target: { value: '02:50' } })
    await ue.click(within(dialog).getByRole('button', { name: 'Duyệt 3 người' }))
    await waitFor(() =>
      expect(sent).toEqual([{ people: [{ attendanceId: 'a1', endAt: '2026-12-22T20:00:25.000Z' }, { attendanceId: 'a2', endAt: '2026-12-22T19:30:00.000Z' }, { attendanceId: 'a3', endAt: '2026-12-22T19:50:00.000Z' }] }]),
    )
  })

  it('tháng đã chốt lương: chỉ xem', async () => {
    const { dialog } = await openDialog([{ ...shift, lock: 'CLOSED' }])
    expect(dialog).toHaveTextContent('Lương tháng này đã chốt')
    expect(within(dialog).queryByRole('button', { name: /Duyệt/ })).not.toBeInTheDocument()
  })
})
