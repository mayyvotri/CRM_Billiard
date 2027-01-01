import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import EmployeeDashboard from './EmployeeDashboard'
import { staffCanOpen, staffHomePage } from './workspace'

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
let today: Record<string, unknown> = {}
function mock() {
  server.use(
    http.get('/api/v1/attendance/me/today', () => ok({ serverTime: new Date().toISOString(), current, records: [], canCheckIn: true, unscheduled: null, nextShift: null, ...today })),
    http.get('/api/v1/attendance/me', () => ok(month())),
    http.get('/api/v1/shifts/my-week', () => ok(week)),
    http.get('/api/v1/roster/swaps', () => ok([])),
    http.get('/api/v1/roster/swaps/options', () => ok({ mine: [], candidates: [] })),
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
  today = {}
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

  it('vào ca: chưa nối Wi-Fi quán → báo lỗi, thử lại được; thành công → đổi thành nút Tan ca (không còn quét QR)', async () => {
    const sent: unknown[] = []
    server.use(
      http.post('/api/v1/attendance/clock', async ({ request }) => {
        sent.push(await request.json())
        if (sent.length === 1) return err(409, 'INVALID_STATE', 'Điện thoại chưa dùng Wi-Fi của quán')
        const a = record({ status: 'OPEN', checkOutAt: null, checkInAt: new Date().toISOString() })
        current = a
        return ok(a)
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Vào ca' }))
    const dlg = screen.getByRole('dialog', { name: 'Vào ca' })
    expect(within(dlg).queryByRole('button', { name: /camera/ })).not.toBeInTheDocument()
    expect(sent).toEqual([]) // mở hộp thoại chưa ghi công
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận vào ca' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Điện thoại chưa dùng Wi-Fi của quán')
    await user.click(within(dlg).getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText(/Đã vào ca lúc .* trễ 12 phút/)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Tan ca' })).toBeInTheDocument()
    expect(sent).toEqual([{ action: 'IN' }, { action: 'IN' }])
  })

  it('chưa tới giờ / không có ca → không có nút Vào ca; xin vào ca đột xuất bắt buộc lý do, gửi xong chờ duyệt', async () => {
    const soon = new Date(Date.now() + 5 * 3_600_000).toISOString()
    today = { canCheckIn: false, nextShift: { id: 'c9', name: 'Ca tối', startAt: soon, endAt: null, checkInFrom: soon } }
    let body: unknown
    server.use(
      http.post('/api/v1/attendance/unscheduled', async ({ request }) => {
        body = await request.json()
        today = { canCheckIn: false, unscheduled: { id: 'r9', requestedAt: '2026-12-21T09:05:00.000Z' } }
        return ok({ id: 'r9' })
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Xin vào ca đột xuất' }))
    const hero = screen.getByRole('region', { name: 'Chấm công hôm nay' })
    expect(hero).toHaveTextContent(/Vào ca được từ/)
    expect(screen.queryByRole('button', { name: 'Vào ca' })).not.toBeInTheDocument()
    const dlg = screen.getByRole('dialog', { name: 'Xin vào ca đột xuất' })
    await user.click(within(dlg).getByRole('button', { name: 'Gửi quản lý duyệt' }))
    expect(within(dlg).getByText('Ghi lý do (tối thiểu 3 ký tự).')).toBeInTheDocument()
    expect(body).toBeUndefined()
    await user.type(within(dlg).getByLabelText('Lý do'), 'Thay người nghỉ ốm')
    await user.click(within(dlg).getByRole('button', { name: 'Gửi quản lý duyệt' }))
    expect(await screen.findByText(/Đã gửi yêu cầu vào ca đột xuất/)).toBeInTheDocument()
    expect(body).toEqual({ reason: 'Thay người nghỉ ốm' })
    await waitFor(() => expect(hero).toHaveTextContent('Đã xin vào ca đột xuất lúc 16:05, đang chờ quản lý duyệt'))
    expect(within(hero).queryByRole('button')).not.toBeInTheDocument()
  })

  it('vào ca: phải chọn thay ai hoặc "Không thay ai"; người đó vừa tan ca → báo lỗi, tải lại danh sách', async () => {
    const opt = (attendanceId: string, fullName: string) => ({ attendanceId, fullName, shiftName: 'Ca sáng', area: 'Quầy', plannedEndAt: '2026-12-21T09:00:00.000Z' })
    today = { reliefOptions: [opt('b1', 'Nhân viên 1'), opt('b2', 'Võ Phát')] }
    const sent: unknown[] = []
    server.use(
      http.post('/api/v1/attendance/clock', async ({ request }) => {
        sent.push(await request.json())
        if (sent.length > 1) return ok(record({ status: 'OPEN', checkOutAt: null }))
        today = { reliefOptions: [opt('b2', 'Võ Phát')] }
        return HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Người này vừa tan ca', details: [{ reason: 'RELIEF_GONE' }] } }, { status: 409 })
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Vào ca' }))
    const dlg = screen.getByRole('dialog', { name: 'Vào ca' })
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận vào ca' }))
    expect(within(dlg).getByText(/Chọn người bạn vào thay/)).toBeInTheDocument()
    expect(sent).toEqual([])
    const first = within(dlg).getByRole('radio', { name: /Nhân viên 1/ })
    expect(first.closest('label')).toHaveTextContent('Ca sáng · Quầy · hết ca 16:00')
    await user.click(first)
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận vào ca' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Người này vừa tan ca')
    await waitFor(() => expect(within(dlg).queryByRole('radio', { name: /Nhân viên 1/ })).not.toBeInTheDocument())
    await user.click(within(dlg).getByRole('radio', { name: 'Không thay ai' }))
    await user.click(within(dlg).getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText(/Đã vào ca lúc/)).toBeInTheDocument()
    expect(sent).toEqual([{ action: 'IN', relieves: 'b1' }, { action: 'IN' }])
  })

  it('tan ca trễ hơn giờ tính công: ghi lý do thì gửi quản lý; còn trong giờ thì không hỏi', async () => {
    const until = new Date(Date.now() - 40 * 60_000).toISOString()
    current = record({ status: 'OPEN', checkOutAt: null, payUntil: until, relievedAt: until })
    today = { relievedBy: 'Nhân viên 2' }
    let sent: unknown
    server.use(http.post('/api/v1/attendance/clock', async ({ request }) => ((sent = await request.json()), ok(record({ overtimeMinutes: 40, payUntil: until, flags: ['OVERTIME_PENDING'] })))))
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Tan ca' }))
    expect(screen.getByRole('region', { name: 'Chấm công hôm nay' })).toHaveTextContent('Nhân viên 2 đã vào thay bạn')
    const dlg = screen.getByRole('dialog', { name: 'Tan ca' })
    expect(dlg).toHaveTextContent('Để trống: không tính phần đó.')
    await user.type(within(dlg).getByLabelText(/Ở lại trễ hơn vì sao/), 'Khách đông')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận tan ca' }))
    expect(await screen.findByText(/Đã gửi quản lý duyệt thêm 40 phút ở lại/)).toBeInTheDocument()
    expect(sent).toEqual({ action: 'OUT', reason: 'Khách đông' })
    cleanup()
    current = record({ status: 'OPEN', checkOutAt: null, payUntil: new Date(Date.now() + 3_600_000).toISOString() })
    today = {}
    const again = renderPage()
    await again.user.click(await screen.findByRole('button', { name: 'Tan ca' }))
    expect(screen.queryByLabelText(/Ở lại trễ hơn/)).not.toBeInTheDocument()
  })

  it('làm 2 ca hôm nay: bấm tan ca trước ca thứ 2 thì nhắc không cần bấm, tới giờ tự chuyển', async () => {
    current = record({ status: 'OPEN', checkOutAt: null })
    today = { secondShift: { name: 'Ca 21h', startAt: '2026-12-22T14:00:00.000Z' } }
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Tan ca' }))
    expect(screen.getByRole('dialog', { name: 'Tan ca' })).toHaveTextContent('Hôm nay bạn còn Ca 21h từ 21:00. Làm tiếp thì không cần bấm tan ca')
  })

  it('không có ca nhưng đang làm → vẫn tan ca được', async () => {
    today = { canCheckIn: false }
    current = record({ status: 'OPEN', checkOutAt: null })
    renderPage()
    expect(await screen.findByRole('button', { name: 'Tan ca' })).toBeInTheDocument()
  })

  it('bấm Vào ca sớm hơn 5 phút → mục Vào ca sớm: phải chọn thay ai / không thay ai, gửi early', async () => {
    const startAt = new Date(Date.now() + 3_600_000).toISOString()
    const shift = { id: 'c9', name: 'Ca tối', startAt }
    today = { canCheckIn: false, earlyShift: shift, nextShift: { ...shift, endAt: null, checkInFrom: new Date(Date.now() + 3_300_000).toISOString() }, reliefOptions: [{ attendanceId: 'a7', userId: 'u7', fullName: 'Lê Mai', shiftName: 'Ca sáng', area: 'Quầy', plannedEndAt: startAt }] }
    let sent: unknown
    server.use(http.post('/api/v1/attendance/clock', async ({ request }) => ((sent = await request.json()), ok(record({ status: 'OPEN', checkOutAt: null, flags: ['EARLY_PENDING'] })))))
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Vào ca' }))
    const dlg = screen.getByRole('dialog', { name: 'Vào ca sớm' })
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận vào ca sớm' }))
    expect(within(dlg).getByText('Chọn người bạn vào thay, hoặc "Không thay ai".')).toBeInTheDocument()
    expect(sent).toBeUndefined()
    await user.click(within(dlg).getByRole('radio', { name: /Lê Mai/ }))
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận vào ca sớm' }))
    expect(await screen.findByText(/Đã vào ca sớm lúc/)).toBeInTheDocument()
    expect(sent).toEqual({ action: 'IN', relieves: 'a7', early: true })
  })

  it('người ca sau vào sớm để thay mình: bấm Xác nhận giao ca → báo giờ công tính tới', async () => {
    current = record({ status: 'OPEN', checkOutAt: null })
    today = { handovers: [{ id: 'h1', staff: { id: 'u8', fullName: 'Võ Phát' }, checkInAt: '2026-12-22T08:00:00.000Z' }] }
    let sent: unknown
    server.use(http.post('/api/v1/attendance/handover/h1', async ({ request }) => ((sent = await request.json()), (today = {}), ok({ accepted: true, payUntil: '2026-12-22T08:20:00.000Z' }))))
    const { user } = renderPage()
    const card = await screen.findByRole('region', { name: 'Võ Phát xin vào thay bạn' })
    expect(card).toHaveTextContent('Võ Phát vào sớm lúc 15:00 để thay bạn')
    await user.click(within(card).getByRole('button', { name: 'Xác nhận giao ca' }))
    expect(await screen.findByText(/Đã giao ca cho Võ Phát.*tính tới 15:20/)).toBeInTheDocument()
    expect(sent).toEqual({ accept: true })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Võ Phát xin vào thay bạn' })).not.toBeInTheDocument())
  })

  describe('chỉ chấm công trong app đã cài (điện thoại)', () => {
    const ua = navigator.userAgent
    const setUa = (value: string) => Object.defineProperty(navigator, 'userAgent', { value, configurable: true })
    afterEach(() => {
      setUa(ua)
      Object.defineProperty(navigator, 'standalone', { value: undefined, configurable: true })
    })

    it('mở bằng trình duyệt (iPhone / Android) → hướng dẫn mở app, không có nút xác nhận', async () => {
      for (const [agent, text] of [['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', 'Thêm vào MH chính'], ['Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile', 'Cài ứng dụng']]) {
        setUa(agent)
        const { user } = renderPage()
        await user.click(await screen.findByRole('button', { name: 'Vào ca' }))
        const dlg = screen.getByRole('dialog', { name: 'Vào ca' })
        expect(dlg).toHaveTextContent('Bạn đang mở bằng trình duyệt')
        expect(dlg).toHaveTextContent(text)
        expect(within(dlg).queryByRole('button', { name: 'Xác nhận vào ca' })).not.toBeInTheDocument()
        cleanup()
      }
    })

    it('mở từ app đã cài → chấm công bình thường', async () => {
      setUa('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1')
      Object.defineProperty(navigator, 'standalone', { value: true, configurable: true })
      const { user } = renderPage()
      await user.click(await screen.findByRole('button', { name: 'Vào ca' }))
      expect(screen.getByRole('button', { name: 'Xác nhận vào ca' })).toBeInTheDocument()
    })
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
  it('vẽ bảng tuần: ô của mình đứng đầu, có tên + vị trí + giờ; có nút sang Đăng ký lịch tuần này', async () => {
    const days = week.days.map((d) => ({ ...d, shifts: d.shifts.map((s) => ({ ...s, staff: [{ id: 's2', fullName: 'Võ Phát', positionName: 'Chạy khu' }, { id: 's1', fullName: 'Lê Thị Mai', positionName: 'Quầy' }] })) }))
    server.use(http.get('/api/v1/shifts/my-week', () => ok({ ...week, days })))
    const { user, onNavigate } = renderPage('mySchedule')
    const table = await screen.findByRole('table', { name: 'Bảng lịch làm việc' })
    expect(within(table).getAllByRole('columnheader')).toHaveLength(8)
    expect(within(table).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Lê Thị MaiQuầy16:00 – 23:00', 'Võ PhátChạy khu16:00 – 23:00'])
    await user.click(screen.getByRole('button', { name: 'Đăng ký lịch tuần' }))
    expect(onNavigate).toHaveBeenCalledWith('shiftSignup')
  })
})

describe('Thẻ nhắc đăng ký lịch (khi quản lý mở)', () => {
  it('đang mở đăng ký → hiện thẻ nhắc, bấm "Đăng ký ngay" mở màn Đăng ký lịch', async () => {
    server.use(
      http.get('/api/v1/roster/signup', () =>
        ok({ weekStart: '2026-12-28', weekEnd: '2027-01-03', status: 'OPEN', days: [], mine: { count: 2, minutes: 900, untilCloseCount: 0 } }),
      ),
    )
    const { onNavigate } = renderPage()
    const card = await screen.findByRole('region', { name: 'Đăng ký lịch tuần' })
    expect(card).toHaveTextContent('Bạn đã đăng ký 2 ca')
    await userEvent.setup().click(within(card).getByRole('button', { name: 'Đăng ký ngay' }))
    expect(onNavigate).toHaveBeenCalledWith('shiftSignup')
  })
})
