import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import AttendanceQr from './AttendanceQr'
import EmployeeDashboard from './EmployeeDashboard'
import { staffCanOpen, staffHomePage } from './workspace'

const cam = vi.hoisted(() => ({ onDecode: null as null | ((r: { data: string }) => void) }))
vi.mock('qr-scanner', () => ({
  default: class {
    constructor(_video: HTMLVideoElement, onDecode: (r: { data: string }) => void) {
      cam.onDecode = onDecode
    }
    start() {
      return Promise.resolve()
    }
    stop() {}
    destroy() {}
  },
}))

const USER = { id: 's1', fullName: 'Lê Thị Mai', role: 'STAFF' }
const ok = (data: unknown) => HttpResponse.json({ success: true, data })
const err = (status: number, code: string, message: string) => HttpResponse.json({ success: false, error: { code, message } }, { status })
const record = (o: Record<string, unknown> = {}) => ({
  id: 'a1', workDate: '2026-12-21', shiftId: 'c1', shiftName: 'Ca tối', plannedStartAt: '2026-12-21T09:00:00.000Z', plannedEndAt: '2026-12-21T16:00:00.000Z',
  checkInAt: '2026-12-21T09:12:00.000Z', checkOutAt: '2026-12-21T16:00:00.000Z', lateMinutes: 12, earlyMinutes: 0, workedMinutes: 408, overtimeMinutes: 0, flags: [], status: 'CLOSED', ...o,
})
const month = (items = [record(), record({ id: 'a2', workDate: '2026-12-20', status: 'MISSING_OUT', checkOutAt: null, lateMinutes: 0, workedMinutes: 0 })]) => ({
  month: '2026-12', summary: { workDays: 1, workedMinutes: 408, lateCount: 1, lateMinutes: 12, earlyCount: 0, missingCount: 1 }, items,
})
const week = {
  weekStart: '2026-12-21', weekEnd: '2026-12-27', totalMinutes: 420,
  days: Array.from({ length: 7 }, (_, i) => ({
    date: `2026-12-${21 + i}`, isToday: i === 1,
    shifts: i === 1 ? [{ id: 'c2', code: null, name: 'Ca tối', shiftDate: '2026-12-22', status: 'OPEN', startAt: '2026-12-22T09:20:00.000Z', plannedStartAt: '2026-12-22T09:00:00.000Z', plannedEndAt: '2026-12-22T16:00:00.000Z', endAt: null, staff: [{ id: 's1', fullName: 'Lê Thị Mai' }, { id: 's2', fullName: 'Võ Phát' }], closingSummary: null }] : [],
  })),
}

let current: unknown = null
let myRequests: unknown[] = []
function mock() {
  server.use(
    http.get('/api/v1/attendance/me/today', () => ok({ serverTime: new Date().toISOString(), current, records: [], nextShift: null })),
    http.get('/api/v1/attendance/me', () => ok(month())),
    http.get('/api/v1/shifts/my-week', () => ok(week)),
    http.get('/api/v1/attendance/requests/me', () => ok(myRequests)),
    http.get('/api/v1/notifications', () => HttpResponse.json({ success: true, data: [], meta: { page: 1, limit: 5, total: 0, unread: 0 } })),
  )
}
function renderPage(page: 'employeeDashboard' | 'myAttendance' | 'mySchedule' = 'employeeDashboard') {
  const onNavigate = vi.fn()
  const onLogout = vi.fn()
  render(<EmployeeDashboard page={page} user={USER} onNavigate={onNavigate} onLogout={onLogout} />)
  return { user: userEvent.setup(), onNavigate, onLogout }
}

beforeEach(() => {
  current = null
  myRequests = []
  localStorage.clear()
  mock()
})

describe('Dashboard Nhân viên', () => {
  it('menu riêng, tách khỏi Quầy: có chấm công / lịch, không có mục bán hàng, không có nút sang Quầy / Mã QR chấm công', async () => {
    renderPage()
    const menu = screen.getByRole('complementary', { name: 'Menu nhân viên' })
    for (const n of ['Dashboard nhân viên', 'Chấm công', 'Lịch làm việc', 'Lương', 'Nhiệm vụ']) expect(within(menu).getByRole('button', { name: n })).toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: 'Danh sách hội viên' })).not.toBeInTheDocument()
    expect(screen.queryByRole('searchbox', { name: 'Tìm nhanh' })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: /Sang Dashboard/ })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: 'Mã QR chấm công' })).not.toBeInTheDocument()
  })

  it('loại tài khoản quyết định dashboard: nhân viên (mặc định, cả phiên cũ chưa có staffType) ↔ tài khoản quầy, không mở được màn bên kia', () => {
    expect(staffHomePage({ staffType: 'EMPLOYEE' })).toBe('employeeDashboard')
    expect(staffHomePage({})).toBe('employeeDashboard')
    expect(staffHomePage({ staffType: 'COUNTER' })).toBe('staffDashboard')
    expect(staffCanOpen({ staffType: 'EMPLOYEE' }, 'counterScan')).toBe(false)
    expect(staffCanOpen({ staffType: 'EMPLOYEE' }, 'staffDashboard')).toBe(false)
    expect(staffCanOpen({ staffType: 'EMPLOYEE' }, 'myAttendance')).toBe(true)
    expect(staffCanOpen({ staffType: 'COUNTER' }, 'employeeDashboard')).toBe(false)
    expect(staffCanOpen({ staffType: 'COUNTER' }, 'attendanceQr')).toBe(false)
    expect(staffCanOpen({ staffType: 'COUNTER' }, 'counterScan')).toBe(true)
    for (const t of ['COUNTER', 'EMPLOYEE'] as const) {
      expect(staffCanOpen({ staffType: t }, 'notifications')).toBe(true)
      expect(staffCanOpen({ staffType: t }, 'profile')).toBe(true)
    }
  })

  it('tổng quan: số công trong tháng, lịch tuần theo giờ đã xếp + người cùng ca, chấm công gần đây', async () => {
    renderPage()
    const kpi = screen.getByRole('region', { name: 'Tổng hợp công trong tháng' })
    await waitFor(() => expect(within(kpi).getByLabelText('Tổng giờ làm')).toHaveTextContent('6h48'))
    expect(within(kpi).getByLabelText('Đi trễ')).toHaveTextContent('1 lần · 12 phút')
    const today = await screen.findByRole('listitem', { name: 'Thứ 3 22/12' })
    expect(today).toHaveTextContent('16:00 – 23:00 · Ca tối')
    expect(today).toHaveTextContent('Cùng ca: Võ Phát')
    const recent = screen.getByRole('region', { name: 'Chấm công gần đây' })
    expect(recent).toHaveTextContent('Trễ 12 phút')
    expect(recent).toHaveTextContent('Quên tan ca')
  })

  it('vào ca: mã hết hạn → báo lỗi, quét lại được; thành công → đổi thành nút Tan ca', async () => {
    const sent: unknown[] = []
    server.use(
      http.post('/api/v1/attendance/scan', async ({ request }) => {
        sent.push(await request.json())
        if (sent.length === 1) return err(409, 'INVALID_STATE', 'Mã đã đổi, hãy quét lại')
        const a = record({ status: 'OPEN', checkOutAt: null, checkInAt: new Date().toISOString() })
        current = a
        return ok(a)
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Vào ca' }))
    const dlg = screen.getByRole('dialog', { name: 'Vào ca' })
    const scan = async (data: string) => {
      await user.click(within(dlg).getByRole('button', { name: 'Bật camera quét QR' }))
      await within(dlg).findByRole('button', { name: 'Tắt camera' })
      cam.onDecode?.({ data })
    }
    await scan('ma-cu')
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Mã đã đổi, hãy quét lại')
    await scan('ma-moi')
    expect(await screen.findByText(/Đã vào ca lúc .* trễ 12 phút/)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Tan ca' })).toBeInTheDocument()
    expect(sent).toEqual([{ token: 'ma-cu', action: 'IN' }, { token: 'ma-moi', action: 'IN' }])
  })

  it('lịch sử: chuyển tháng gọi lại API', async () => {
    const months: (string | null)[] = []
    server.use(http.get('/api/v1/attendance/me', ({ request }) => (months.push(new URL(request.url).searchParams.get('month')), ok(month([])))))
    const { user } = renderPage('myAttendance')
    expect(await screen.findByText('Chưa có lượt chấm công nào trong tháng.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Xem tháng trước' }))
    await waitFor(() => expect(months).toHaveLength(2))
    expect(months[1]! < months[0]!).toBe(true)
  })

  it('401 → về đăng nhập', async () => {
    server.use(http.get('/api/v1/attendance/me/today', () => err(401, 'UNAUTHENTICATED', 'x')))
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})

describe('Màn Lịch làm việc', () => {
  it('vẽ bảng tuần: ô của mình đứng đầu, có tên + vị trí + giờ; có nút sang Đăng ký lịch tuần sau', async () => {
    const days = week.days.map((d) => ({ ...d, shifts: d.shifts.map((s) => ({ ...s, staff: [{ id: 's2', fullName: 'Võ Phát', positionName: 'Chạy khu' }, { id: 's1', fullName: 'Lê Thị Mai', positionName: 'Quầy' }] })) }))
    server.use(http.get('/api/v1/shifts/my-week', () => ok({ ...week, days })))
    const { user, onNavigate } = renderPage('mySchedule')
    const table = await screen.findByRole('table', { name: 'Bảng lịch làm việc' })
    expect(within(table).getAllByRole('columnheader')).toHaveLength(8)
    expect(within(table).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Lê Thị MaiQuầy16:00 – 23:00', 'Võ PhátChạy khu16:00 – 23:00'])
    await user.click(screen.getByRole('button', { name: 'Đăng ký lịch tuần sau' }))
    expect(onNavigate).toHaveBeenCalledWith('shiftSignup')
  })
})

describe('Thẻ nhắc đăng ký lịch (thứ 2 – thứ 7)', () => {
  it('đang mở đăng ký → hiện thẻ nhắc, bấm "Đăng ký ngay" mở màn Đăng ký lịch', async () => {
    server.use(
      http.get('/api/v1/roster/signup', () =>
        ok({ weekStart: '2026-12-28', weekEnd: '2027-01-03', opensAt: '2026-12-20T17:00:00.000Z', closesAt: '2026-12-26T17:00:00.000Z', status: 'OPEN', days: [], mine: { count: 2, minutes: 900, untilCloseCount: 0 } }),
      ),
    )
    const { onNavigate } = renderPage()
    const card = await screen.findByRole('region', { name: 'Đăng ký lịch tuần sau' })
    expect(card).toHaveTextContent('Bạn đã đăng ký 2 ca')
    await userEvent.setup().click(within(card).getByRole('button', { name: 'Đăng ký ngay' }))
    expect(onNavigate).toHaveBeenCalledWith('shiftSignup')
  })
})

describe('Màn mã QR chấm công', () => {
  it('hiện mã và tự đổi khi hết 30 giây', async () => {
    let n = 0
    server.use(http.get('/api/v1/attendance/qr', () => ok({ token: `T${++n}`, refreshInMs: 100 })))
    render(<AttendanceQr user={USER} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    expect(await screen.findByTestId('attendance-qr')).toHaveAttribute('data-token', 'T1')
    await waitFor(() => expect(screen.getByTestId('attendance-qr')).toHaveAttribute('data-token', 'T2'))
    // Chưa lưu Wi-Fi của quán → phải cùng mạng với máy này
    expect(screen.getByText(/phải dùng cùng Wi-Fi với máy này/)).toBeInTheDocument()
  })
  it('quán đã lưu Wi-Fi → nhắc nhân viên nối Wi-Fi quán, máy hiện mã dùng mạng nào cũng được', async () => {
    server.use(http.get('/api/v1/attendance/qr', () => ok({ token: 'T1', refreshInMs: 30000, network: '100.64.9.*', fixedWifi: ['Wi-Fi tầng 1', 'Wi-Fi tầng 2'] })))
    render(<AttendanceQr user={USER} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    expect(await screen.findByText(/phải nối Wi-Fi của quán \(Wi-Fi tầng 1, Wi-Fi tầng 2\)\. Máy này dùng mạng nào cũng được/)).toBeInTheDocument()
    expect(screen.queryByText(/cùng Wi-Fi với máy này/)).not.toBeInTheDocument()
  })
  it('tài khoản không phải chủ quán / quản lý → báo chỉ 2 loại này hiện được mã', async () => {
    server.use(http.get('/api/v1/attendance/qr', () => err(403, 'FORBIDDEN', 'x')))
    render(<AttendanceQr user={USER} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Chỉ chủ quán hoặc quản lý')
    // Bản chạy thử (vitest = DEV): nhắc mã này không quét được từ trang web chính thức
    expect(screen.getByRole('note')).toHaveTextContent('bản chạy thử trên máy tính')
    expect(screen.queryByTestId('attendance-qr')).not.toBeInTheDocument()
  })
})
