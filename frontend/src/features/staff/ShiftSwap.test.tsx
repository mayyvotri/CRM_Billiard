import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { adminNotificationTarget } from '../admin/adminUiUtils'
import EmployeeDashboard from './EmployeeDashboard'
import { DoubleReview, SwapReview } from './ShiftSwap'

// Đổi ca ngay trong bảng Lịch làm việc (nhân viên) + khối Duyệt đổi ca (quản lý, chủ quán)
// Đơn cần duyệt là card: bấm vào mới có chi tiết + nút xử lý
const openCard = async (user: { click: (el: Element) => Promise<void> }, title: string) => {
  await user.click(await screen.findByRole('button', { name: `Xem chi tiết: ${title}` }))
  return screen.getByRole('dialog', { name: title })
}
const USER = { id: 'u1', fullName: 'Lê Mai', role: 'STAFF', staffType: 'EMPLOYEE' as const }
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const A = { id: 's1', name: 'Ca sáng', startAt: '2026-12-30T01:00:00.000Z', endAt: '2026-12-30T09:00:00.000Z', positionName: 'Quầy' }
const B = { id: 's2', name: 'Ca tối', startAt: '2026-12-31T09:00:00.000Z', endAt: null, positionName: 'Chạy khu' }
const swap = (o: Record<string, unknown> = {}) => ({
  id: 'w1', status: 'WAITING_TARGET', reason: 'Bận việc nhà', reviewNote: null, createdAt: '2026-12-28T03:00:00.000Z', deadlineAt: '2026-12-29T16:00:00.000Z',
  requester: { id: 'u2', fullName: 'Võ Phát' }, target: { id: 'u1', fullName: 'Lê Mai' }, requesterShift: B, targetShift: A, myRole: 'TARGET', ...o,
})
const MATE = { id: 'u2', fullName: 'Võ Phát', positionName: 'Lỗ' }
const shiftRow = (s: typeof A, staff: unknown[]) => ({ ...s, code: null, shiftDate: s.startAt.slice(0, 10), status: 'SCHEDULED', plannedStartAt: s.startAt, plannedEndAt: s.endAt, endAt: null, staff, closingSummary: null })
const week = {
  weekStart: '2026-12-28', weekEnd: '2027-01-03', totalMinutes: 960,
  days: ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'].map((date, i) => ({
    date, isToday: i === 1,
    shifts: i === 1 ? [shiftRow({ ...A, id: 's0', startAt: '2026-12-29T01:00:00.000Z', endAt: '2026-12-29T09:00:00.000Z' }, [{ id: 'u1', fullName: 'Lê Mai', positionName: 'Quầy' }])] : i === 2 ? [shiftRow(A, [MATE, { id: 'u1', fullName: 'Lê Mai', positionName: 'Quầy' }])] : [],
  })),
}
let list: unknown[]
let waiting: boolean

beforeEach(() => {
  list = []
  waiting = false
  server.use(
    http.get('/api/v1/shifts/my-week', () => ok(week)),
    http.get('/api/v1/roster/late', () => ok({ shifts: [], items: [], support: [], rules: { urgentHours: 6, approveOverMinutes: 120 } })),
    http.get('/api/v1/attendance/me/today', () => ok({ serverTime: new Date().toISOString(), current: null, records: [], canCheckIn: false, unscheduled: null, nextShift: null })),
    http.get('/api/v1/attendance/me', () => ok({ month: '2026-12', summary: {}, items: [] })),
    http.get('/api/v1/attendance/requests/me', () => ok([])),
    http.get('/api/v1/roster/swaps', () => ok(list)),
    http.get('/api/v1/roster/swaps/options', ({ request }) =>
      ok({ mine: [{ ...A, waiting }], candidates: new URL(request.url).searchParams.get('shiftId') ? [{ user: { id: 'u2', fullName: 'Võ Phát' }, shift: B }] : [], receivers: new URL(request.url).searchParams.get('shiftId') ? [{ user: { id: 'u3', fullName: 'Trần Lan' }, sameDay: false }, { user: { id: 'u2', fullName: 'Võ Phát' }, sameDay: true }] : [] }),
    ),
    http.get('/api/v1/notifications', () => HttpResponse.json({ success: true, data: [], meta: { page: 1, limit: 5, total: 0, unread: 0 } })),
  )
})
const renderPage = () => {
  render(<EmployeeDashboard page="mySchedule" user={USER} onNavigate={vi.fn()} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Đổi ca trong Lịch làm việc', () => {
  it('bấm Đổi ca trong ô của mình (ca quá hạn, ô đồng nghiệp không có nút) → chọn ca đồng nghiệp → gửi; ca đang chờ không gửi lại được', async () => {
    let body: unknown
    server.use(
      http.post('/api/v1/roster/swaps', async ({ request }) => {
        body = await request.json()
        list = [swap({ myRole: 'REQUESTER', requester: { id: 'u1', fullName: 'Lê Mai' }, target: { id: 'u2', fullName: 'Võ Phát' }, requesterShift: A, targetShift: B })]
        waiting = true
        return ok(list, 201)
      }),
    )
    const user = renderPage()
    const table = await screen.findByRole('table', { name: 'Bảng lịch làm việc' })
    await user.click(await within(table).findByRole('button', { name: 'Đổi Ca sáng Thứ 4 30/12' }))
    expect(within(table).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Đổi Ca sáng Thứ 4 30/12', 'Nhường Ca sáng Thứ 4 30/12'])
    expect(within(screen.getByRole('complementary', { name: 'Menu nhân viên' })).queryByRole('button', { name: 'Đổi ca' })).not.toBeInTheDocument()
    const dlg = screen.getByRole('dialog', { name: 'Đổi ca' })
    expect(within(dlg).getByRole('note')).toHaveTextContent('trước giờ vào ca ít nhất 9 tiếng')
    const radio = await within(dlg).findByRole('radio', { name: /Võ Phát.*Ca tối · Thứ 5 31\/12.*16:00 – hết khách · Chạy khu/ })
    await user.click(within(dlg).getByRole('button', { name: 'Gửi yêu cầu' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Chọn ca của đồng nghiệp.')
    expect(body).toBeUndefined()
    await user.click(radio)
    await user.click(within(dlg).getByRole('button', { name: 'Gửi yêu cầu' }))
    expect(await screen.findByText(/Đã gửi cho Võ Phát/)).toBeInTheDocument()
    expect(body).toEqual({ shiftId: 's1', targetUserId: 'u2', targetShiftId: 's2' })
    const row = await screen.findByRole('listitem', { name: 'Đổi ca với Võ Phát' })
    expect(row).toHaveTextContent('Chờ đồng nghiệp trả lời')
    expect(within(row).getByRole('button', { name: 'Huỷ yêu cầu' })).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: 'Đồng ý' })).not.toBeInTheDocument()
    expect(await screen.findByText('Đang chờ đổi ca')).toBeInTheDocument()
    expect(within(table).queryByRole('button')).not.toBeInTheDocument()
  })

  it('nhường ca: chỉ chọn người làm thay → gửi không kèm ca; ô ca hiện đang chờ nhường', async () => {
    let body: unknown
    server.use(
      http.post('/api/v1/roster/swaps', async ({ request }) => {
        body = await request.json()
        list = [swap({ myRole: 'REQUESTER', requester: { id: 'u1', fullName: 'Lê Mai' }, target: { id: 'u3', fullName: 'Trần Lan' }, requesterShift: A, targetShift: null })]
        return ok(list, 201)
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Nhường Ca sáng Thứ 4 30/12' }))
    const dlg = screen.getByRole('dialog', { name: 'Nhường ca' })
    expect(await within(dlg).findByRole('radio', { name: /Võ Phát.*làm 2 ca/ })).toBeInTheDocument()
    await user.click(within(dlg).getByRole('radio', { name: 'Trần Lan' }))
    await user.click(within(dlg).getByRole('button', { name: 'Gửi yêu cầu' }))
    const row = await screen.findByRole('listitem', { name: 'Nhường ca: Trần Lan' })
    expect(body).toEqual({ shiftId: 's1', targetUserId: 'u3' })
    expect(row).toHaveTextContent('Ca bạn nhườngCa sáng · Thứ 4 30/12')
    expect(await screen.findByText('Đang chờ nhường ca')).toBeInTheDocument()
  })

  it('được nhường ca: đồng ý nhận ca → chờ quản lý duyệt', async () => {
    const give = { requesterShift: B, targetShift: null }
    list = [swap(give)]
    server.use(http.post('/api/v1/roster/swaps/w1/accept', () => ((list = [swap({ ...give, status: 'WAITING_MANAGER' })]), ok(list))))
    const user = renderPage()
    const row = await screen.findByRole('listitem', { name: 'Nhường ca: Võ Phát' })
    expect(row).toHaveTextContent('Võ Phát muốn nhường ca cho bạn')
    expect(row).toHaveTextContent('Ca bạn làm thayCa tối · Thứ 5 31/12')
    await user.click(within(row).getByRole('button', { name: 'Đồng ý nhận ca' }))
    expect(await screen.findByText(/Đã đồng ý nhận ca/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('listitem', { name: 'Nhường ca: Võ Phát' })).toHaveTextContent('Chờ quản lý duyệt'))
  })

  it('được mời: thấy ca của mình / ca nhận về + hạn duyệt; đồng ý → chờ quản lý duyệt', async () => {
    list = [swap()]
    server.use(http.post('/api/v1/roster/swaps/w1/accept', () => ((list = [swap({ status: 'WAITING_MANAGER' })]), ok(list))))
    const user = renderPage()
    const row = await screen.findByRole('listitem', { name: 'Đổi ca với Võ Phát' })
    expect(row).toHaveTextContent('Ca của bạnCa sáng · Thứ 4 30/12')
    expect(row).toHaveTextContent('Đổi lấy ca của Võ PhátCa tối · Thứ 5 31/12')
    expect(row).toHaveTextContent('Quản lý cần duyệt trước 23:00 29/12')
    await user.click(within(row).getByRole('button', { name: 'Đồng ý' }))
    expect(await screen.findByText(/Đã đồng ý đổi ca/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('listitem', { name: 'Đổi ca với Võ Phát' })).toHaveTextContent('Chờ quản lý duyệt'))
    expect(screen.queryByRole('button', { name: 'Đồng ý' })).not.toBeInTheDocument()
  })

  it('lịch chưa chốt: báo đổi luôn khi đồng nghiệp đồng ý; đồng ý xong báo lịch đã đổi', async () => {
    list = [swap({ needsManager: false })]
    server.use(
      http.get('/api/v1/roster/swaps/options', () => ok({ perWeek: 2, mine: [{ ...A, id: 's0', startAt: '2026-12-29T01:00:00.000Z', endAt: '2026-12-29T09:00:00.000Z', waiting: false, left: null }], candidates: [{ user: { id: 'u2', fullName: 'Võ Phát' }, shift: B, needsManager: true }], receivers: [] })),
      http.post('/api/v1/roster/swaps/w1/accept', () => ((list = [swap({ status: 'APPROVED', needsManager: false })]), ok(list))),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Đổi Ca sáng Thứ 3 29/12' }))
    const dlg = screen.getByRole('dialog', { name: 'Đổi ca' })
    expect(within(dlg).getByRole('note')).toHaveTextContent('chưa chốt: đồng nghiệp đồng ý là lịch đổi luôn')
    expect(await within(dlg).findByText('Lượt này cần quản lý duyệt')).toBeInTheDocument()
    await user.click(within(dlg).getByRole('button', { name: 'Đóng' }))
    const row = screen.getByRole('listitem', { name: 'Đổi ca với Võ Phát' })
    expect(row).toHaveTextContent('Bạn cần trả lời trước 23:00 29/12. Đồng ý là lịch đổi luôn.')
    await user.click(within(row).getByRole('button', { name: 'Đồng ý' }))
    expect(await screen.findByText('Đã đồng ý đổi ca. Lịch của bạn đã đổi.')).toBeInTheDocument()
  })

  it('lịch đã chốt: ghi số lượt còn lại; hết lượt thì không còn nút', async () => {
    let left = 1
    server.use(http.get('/api/v1/roster/swaps/options', () => ok({ perWeek: 2, mine: [{ ...A, waiting: false, left }], candidates: [], receivers: [] })))
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Nhường Ca sáng Thứ 4 30/12' }))
    expect(screen.getByRole('note')).toHaveTextContent('Bạn còn 1/2 lượt')
    cleanup()
    left = 0
    renderPage()
    expect(await screen.findByText('Hết lượt đổi ca tuần này')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Nhường Ca sáng/ })).not.toBeInTheDocument()
  })

  it('quá hạn → ghi rõ lịch giữ nguyên, không còn nút', async () => {
    list = [swap({ status: 'EXPIRED' })]
    const user = renderPage()
    await user.click(await screen.findByText('Lịch sử đổi ca (1)'))
    const row = await screen.findByRole('listitem', { name: 'Đổi ca với Võ Phát' })
    expect(row).toHaveTextContent('Quá hạn duyệt, lịch giữ nguyên')
    expect(within(row).queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('Duyệt đổi ca', () => {
  const review = (o = {}) => swap({ status: 'WAITING_MANAGER', myRole: null, ...o })
  it('duyệt → gọi API, báo xong; lỗi máy chủ hiện ngay ở dòng đó', async () => {
    let items: unknown[] = [review()]
    let calls = 0
    const onChanged = vi.fn()
    server.use(
      http.get('/api/v1/roster/swaps/review', () => ok(items)),
      http.post('/api/v1/roster/swaps/w1/approve', () => {
        calls++
        if (calls === 1) return HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Lịch của một trong hai người đã thay đổi' } }, { status: 409 })
        items = []
        return ok([])
      }),
    )
    render(<SwapReview onLogout={vi.fn()} onChanged={onChanged} />)
    const user = userEvent.setup()
    expect(await screen.findByRole('button', { name: /^Xem chi tiết/ })).toHaveTextContent('Ca tối · Thứ 5 31/12')
    const row = await openCard(user, 'Võ Phát đổi ca với Lê Mai')
    expect(row).toHaveTextContent('Duyệt trước 23:00 29/12')
    await user.click(within(row).getByRole('button', { name: /Duyệt đổi ca/ }))
    expect(await within(row).findByRole('alert')).toHaveTextContent('đã thay đổi')
    expect(onChanged).not.toHaveBeenCalled()
    await user.click(within(row).getByRole('button', { name: /Duyệt đổi ca/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đổi ca giữa Võ Phát và Lê Mai.')
    expect(onChanged).toHaveBeenCalledOnce()
  })

  it('thẻ và hộp chi tiết hiện ảnh đại diện của cả hai nhân viên; chưa có ảnh thì hiện chữ cái đầu', async () => {
    const [x, y] = ['a1'.repeat(12), 'b2'.repeat(12)]
    server.use(
      http.get('/api/v1/roster/swaps/review', () => ok([review({ requester: { id: x, fullName: 'Võ Phát' }, target: { id: y, fullName: 'Lê Mai' } })])),
      http.get('/api/v1/me/store/avatars', () => ok({ [x]: 'https://anh.test/phat.jpg' })),
    )
    const { container } = render(<SwapReview onLogout={vi.fn()} />)
    await waitFor(() => expect(container.querySelector('li img')).toHaveAttribute('src', 'https://anh.test/phat.jpg'))
    expect(container.querySelector('li [data-short="LM"]')).toBeInTheDocument()
    const dlg = await openCard(userEvent.setup(), 'Võ Phát đổi ca với Lê Mai')
    expect(dlg.querySelectorAll('img')).toHaveLength(2) // đầu hộp + cạnh tên
  })

  it('duyệt nhường ca: nói rõ ai làm thay ai, chỉ có 1 ca', async () => {
    let items: unknown[] = [review({ targetShift: null })]
    server.use(
      http.get('/api/v1/roster/swaps/review', () => ok(items)),
      http.post('/api/v1/roster/swaps/w1/approve', () => ((items = []), ok([]))),
    )
    render(<SwapReview onLogout={vi.fn()} />)
    const row = await openCard(userEvent.setup(), 'Võ Phát nhường ca cho Lê Mai')
    expect(row).toHaveTextContent('Nhường ca: Lê Mai làm thay Võ Phát')
    await userEvent.setup().click(within(row).getByRole('button', { name: /Duyệt nhường ca/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt: Lê Mai làm thay ca của Võ Phát.')
  })

  it('từ chối cần lý do; có tên trong lượt đổi → không có nút duyệt', async () => {
    let note: unknown
    server.use(
      http.get('/api/v1/roster/swaps/review', () => ok([review(), review({ id: 'w2', myRole: 'TARGET', requester: { id: 'u3', fullName: 'Trần Lan' } })])),
      http.post('/api/v1/roster/swaps/w1/reject', async ({ request }) => ((note = await request.json()), ok([]))),
    )
    render(<SwapReview onLogout={vi.fn()} />)
    const user = userEvent.setup()
    const mine = await openCard(user, 'Trần Lan đổi ca với Lê Mai')
    expect(within(mine).queryByRole('button', { name: /Duyệt|Từ chối/ })).not.toBeInTheDocument()
    await user.click(within(mine).getByRole('button', { name: 'Đóng' }))
    const row = await openCard(user, 'Võ Phát đổi ca với Lê Mai')
    await user.click(within(row).getByRole('button', { name: 'Từ chối' }))
    await user.click(within(row).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(within(row).getByRole('alert')).toHaveTextContent('Ghi lý do từ chối')
    await user.type(within(row).getByLabelText('Lý do từ chối'), 'Tối đông khách')
    await user.click(within(row).getByRole('button', { name: 'Xác nhận từ chối' }))
    await waitFor(() => expect(note).toEqual({ note: 'Tối đông khách' }))
  })

  it('đổi xong có người làm 2 ca trong ngày → nói rõ', async () => {
    server.use(http.get('/api/v1/roster/swaps/review', () => ok([review({ doubles: [{ user: { id: 'u2', fullName: 'Võ Phát' }, date: '2026-12-30' }] })])))
    render(<SwapReview onLogout={vi.fn()} />)
    await openCard(userEvent.setup(), 'Võ Phát đổi ca với Lê Mai')
    expect(screen.getByRole('note')).toHaveTextContent('Đổi xong Võ Phát sẽ làm 2 ca trong thứ 4 30/12')
  })

  it('duyệt làm 2 ca trong ngày: duyệt / từ chối kèm lý do; yêu cầu của mình hoặc hết chỗ → không duyệt được', async () => {
    const s = (id: string, name: string, h: number) => ({ id, name, startAt: `2026-12-28T0${h}:00:00.000Z`, endAt: null, positionName: 'Quầy' })
    const req = (id: string, fullName: string, o = {}) => ({ user: { id, fullName }, shift: s('c1', 'Ca sáng', 1), sameDay: [s('c2', 'Ca tối', 9)], left: 1, reason: null, createdAt: '2026-12-26T03:00:00.000Z', mine: false, ...o })
    let items = [req('u1', 'Lê Mai', { reason: 'Cần thêm giờ' }), req('u2', 'Võ Phát', { left: 0 }), req('u3', 'Nguyễn Quân', { mine: true })]
    let note: unknown
    const onChanged = vi.fn()
    server.use(
      http.get('/api/v1/roster/double-shifts', () => ok(items)),
      http.post('/api/v1/roster/double-shifts/c1/u1/approve', () => ((items = items.slice(1)), ok(items))),
      http.post('/api/v1/roster/double-shifts/c1/u2/reject', async ({ request }) => ((note = await request.json()), ok(items))),
    )
    render(<DoubleReview onLogout={vi.fn()} onChanged={onChanged} />)
    const user = userEvent.setup()
    const mai = await openCard(user, 'Lê Mai xin làm 2 ca')
    expect(mai).toHaveTextContent('Đã có trong ngàyCa tối · Thứ 2 28/12')
    expect(mai).toHaveTextContent('Xin làm thêmCa sáng · Thứ 2 28/12')
    expect(mai).toHaveTextContent('Lý do: Cần thêm giờ')
    await user.click(within(mai).getByRole('button', { name: /Duyệt làm 2 ca/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt Lê Mai làm thêm Ca sáng thứ 2 28/12.')
    expect(onChanged).toHaveBeenCalledOnce()
    const own = await openCard(user, 'Nguyễn Quân xin làm 2 ca')
    expect(within(own).queryByRole('button', { name: /Duyệt|Từ chối/ })).not.toBeInTheDocument()
    await user.click(within(own).getByRole('button', { name: 'Đóng' }))
    const phat = await openCard(user, 'Võ Phát xin làm 2 ca')
    expect(within(phat).getByRole('button', { name: /Duyệt làm 2 ca/ })).toBeDisabled()
    await user.click(within(phat).getByRole('button', { name: 'Từ chối' }))
    await user.type(within(phat).getByLabelText('Lý do từ chối'), 'Đủ người')
    await user.click(within(phat).getByRole('button', { name: 'Xác nhận từ chối' }))
    await waitFor(() => expect(note).toEqual({ note: 'Đủ người' }))
  })

  it('bấm thông báo đổi ca: quản lý → Xếp lịch tuần, nhân viên → Lịch làm việc', () => {
    expect(adminNotificationTarget({ type: 'APPROVAL', referenceType: 'SHIFT_SWAP' }, false)).toBe('rosterWeek')
    expect(adminNotificationTarget({ type: 'SYSTEM', referenceType: 'SHIFT_SWAP' }, false)).toBe('mySchedule')
  })
})
