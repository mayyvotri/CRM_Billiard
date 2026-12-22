import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { vnDateKey } from '../customer/format'
import { addDays, vnToIso } from '../staff/workFormat'
import ShiftBoard from './ShiftBoard'

const BOSS = { fullName: 'Chủ quán', role: 'BOSS' }
const ok = (data: unknown, meta?: unknown) => HttpResponse.json({ success: true, data, meta })
const today = vnDateKey(new Date())
const shift = { id: 'c1', code: null, name: 'Ca tối', shiftDate: today, status: 'SCHEDULED', startAt: vnToIso(today, '16:00'), plannedStartAt: vnToIso(today, '16:00'), plannedEndAt: vnToIso(today, '23:00'), endAt: null, staff: [{ id: 's1', fullName: 'Lê Mai' }], closingSummary: null }
let shifts: unknown[]
const clockStaff = [
  { id: 's1', fullName: 'Lê Mai', employeeCode: 'NV-0002', position: 'Phục vụ', isManager: false, device: { label: 'iPhone · Safari', boundAt: '2026-12-01T03:00:00.000Z' } },
  { id: 'm1', fullName: 'Nguyễn Quân', employeeCode: 'NV-0001', position: 'Quản lý sảnh', isManager: true, device: { label: 'Android · Chrome', boundAt: '2026-12-02T03:00:00.000Z' } },
]

function renderPage() {
  const onNavigate = vi.fn()
  render(<ShiftBoard user={BOSS} onNavigate={onNavigate} onLogout={vi.fn()} />)
  return { user: userEvent.setup(), onNavigate }
}

beforeEach(() => {
  shifts = [shift]
  server.use(
    http.get('/api/v1/shifts', () => ok(shifts)),
    http.get('/api/v1/attendance/staff', () => ok(clockStaff)),
    http.get('/api/v1/notifications', () => ok([], { page: 1, limit: 5, total: 0, unread: 0 })),
    http.get('/api/v1/attendance/requests', () => ok([], { pending: 0 })),
  )
})

describe('Lịch & Chấm công (chủ quán)', () => {
  it('xếp ca: bỏ trống nhân viên → báo lỗi; ca qua đêm → kết thúc hôm sau; lưu xong tải lại lịch', async () => {
    let body: unknown
    server.use(
      http.post('/api/v1/shifts', async ({ request }) => {
        body = await request.json()
        shifts = [shift, { ...shift, id: 'c2', name: 'Ca đêm' }]
        return ok(shifts[1])
      }),
    )
    const { user } = renderPage()
    expect(await screen.findByText('16:00 – 23:00')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Xếp ca' }))
    const dlg = screen.getByRole('dialog', { name: 'Xếp ca làm việc' })
    await user.clear(within(dlg).getByLabelText('Tên ca'))
    await user.type(within(dlg).getByLabelText('Tên ca'), 'Ca đêm')
    fireEvent.change(within(dlg).getByLabelText('Bắt đầu'), { target: { value: '22:00' } })
    fireEvent.change(within(dlg).getByLabelText('Kết thúc'), { target: { value: '02:00' } })
    expect(within(dlg).getByText(/Ca qua đêm/)).toBeInTheDocument()
    await user.click(within(dlg).getByRole('button', { name: 'Lưu ca' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Chọn ít nhất 1 nhân viên')
    expect(within(dlg).queryByRole('checkbox', { name: /Chủ quán/ })).not.toBeInTheDocument()
    await user.click(await within(dlg).findByRole('checkbox', { name: /Lê Mai/ }))
    await user.click(within(dlg).getByRole('button', { name: 'Lưu ca' }))
    expect(await screen.findByText('Ca đêm')).toBeInTheDocument()
    expect(body).toEqual({ name: 'Ca đêm', startAt: vnToIso(today, '22:00'), plannedEndAt: vnToIso(addDays(today, 1), '02:00'), staffIds: ['s1'] })
  })

  it('hủy ca: hỏi xác nhận rồi mới gọi DELETE', async () => {
    let deleted = 0
    server.use(http.delete('/api/v1/shifts/c1', () => (deleted++, (shifts = []), ok({ id: 'c1', deleted: true }))))
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /^Hủy Ca tối/ }))
    expect(deleted).toBe(0)
    await user.click(within(screen.getByRole('dialog', { name: 'Hủy ca đã xếp?' })).getByRole('button', { name: 'Hủy ca' }))
    await waitFor(() => expect(screen.queryByText('Ca tối')).not.toBeInTheDocument())
    expect(deleted).toBe(1)
  })

  it('bảng công: trạng thái từng người, trễ, tổng hợp; mở mã QR', async () => {
    const row = { staff: { id: 's1', fullName: 'Lê Mai', employeeCode: 'NV-0001', position: 'Thu ngân' }, shiftName: 'Ca tối', plannedStartAt: shift.startAt, plannedEndAt: shift.plannedEndAt, checkInAt: vnToIso(today, '16:12'), checkOutAt: null, lateMinutes: 12, earlyMinutes: 0, workedMinutes: 65, status: 'WORKING' }
    server.use(http.get('/api/v1/attendance', () => ok({ date: today, summary: { working: 1, closed: 0, late: 1, notIn: 1, missingOut: 0 }, rows: [row, { ...row, staff: { ...row.staff, id: 's2', fullName: 'Võ Phát' }, checkInAt: null, lateMinutes: 0, workedMinutes: 0, status: 'ABSENT' }] })))
    const { user, onNavigate } = renderPage()
    await user.click(screen.getByRole('tab', { name: 'Bảng công' }))
    const mai = (await screen.findByText('Lê Mai')).closest('tr')!
    expect(mai).toHaveTextContent('16:12')
    expect(mai).toHaveTextContent('Trễ 12 phút')
    expect(mai).toHaveTextContent('1h05')
    expect(mai).toHaveTextContent('Đang làm')
    expect(screen.getByText('Võ Phát').closest('tr')).toHaveTextContent('Vắng')
    await user.click(screen.getByRole('button', { name: 'Mở mã QR chấm công' }))
    expect(onNavigate).toHaveBeenCalledWith('attendanceQr')
  })

  it('quản lý: có nút mở mã QR; tab Điện thoại chấm công đổi máy cho nhân viên, máy của mình thì không', async () => {
    let deleted = ''
    server.use(http.delete('/api/v1/attendance/devices/:id', ({ params }) => ((deleted = String(params.id)), ok({ reset: true }))))
    const user = userEvent.setup()
    render(<ShiftBoard user={{ id: 'm1', fullName: 'Nguyễn Quân', role: 'STAFF', canManageShifts: true }} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    expect(await screen.findByRole('tab', { name: 'Xếp ca' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Mở mã QR chấm công/ })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Điện thoại chấm công' }))
    const me = await screen.findByRole('listitem', { name: 'Nguyễn Quân' })
    expect(me).toHaveTextContent('Máy của bạn: nhờ chủ quán đổi')
    expect(within(me).queryByRole('button')).not.toBeInTheDocument()
    const mai = screen.getByRole('listitem', { name: 'Lê Mai' })
    expect(mai).toHaveTextContent('iPhone · Safari')
    await user.click(within(mai).getByRole('button', { name: 'Đổi máy chấm công của Lê Mai' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã bỏ máy cũ của Lê Mai')
    expect(deleted).toBe('s1')
  })
})