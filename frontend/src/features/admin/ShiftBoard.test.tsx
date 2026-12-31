import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { vnDateKey } from '../customer/format'
import { addDays, dayMonth, mondayOf, vnToIso } from '../staff/workFormat'
import ShiftBoard from './ShiftBoard'

const BOSS = { fullName: 'Chủ quán', role: 'BOSS' }
const ok = (data: unknown, meta?: unknown) => HttpResponse.json({ success: true, data, meta })
const today = vnDateKey(new Date())
const shift = { id: 'c1', code: null, name: 'Ca tối', shiftDate: today, status: 'SCHEDULED', startAt: vnToIso(today, '16:00'), plannedStartAt: vnToIso(today, '16:00'), plannedEndAt: vnToIso(today, '23:00'), endAt: null, staff: [{ id: 's1', fullName: 'Lê Mai' }], closingSummary: null }
let shifts: unknown[]
// Lịch tuần: 3 ca của quán, hôm nay có Ca tối (Lê Mai ở Quầy, Sảnh thiếu 2)
const week = () => ({
  weekStart: mondayOf(today), weekEnd: addDays(mondayOf(today), 6), signupStatus: 'OPEN', planned: true, published: null, summary: { slots: 3, filled: 1, missing: 2 },
  templates: [{ id: 't1', name: 'Ca sáng', startTime: '08:00', endTime: '16:00' }, { id: 't2', name: 'Ca tối', startTime: '16:00', endTime: '23:00' }, { id: 't3', name: 'Ca khuya', startTime: '22:00', endTime: null }],
  days: Array.from({ length: 7 }, (_, i) => addDays(mondayOf(today), i)).map((date, i) => ({
    date, weekday: i + 1,
    shifts: date === today ? [{ id: 'c1', templateId: 't2', name: 'Ca tối', startAt: shift.startAt, endAt: shift.plannedEndAt, untilClose: false, started: false, slots: [
      { positionId: 'p1', positionName: 'Quầy', count: 1, left: 0, taken: [{ id: 's1', fullName: 'Lê Mai', mine: false }] },
      { positionId: 'p2', positionName: 'Sảnh', count: 2, left: 2, taken: [] },
    ] }] : [],
  })),
})
const clockStaff = [
  { id: 's1', fullName: 'Lê Mai', employeeCode: 'NV-0002', position: 'Phục vụ', isManager: false, device: { label: 'iPhone · Safari', boundAt: '2026-12-01T03:00:00.000Z' } },
  { id: 'm1', fullName: 'Nguyễn Quân', employeeCode: 'NV-0001', position: 'Quản lý sảnh', isManager: true, device: { label: 'Android · Chrome', boundAt: '2026-12-02T03:00:00.000Z' } },
  { id: 's3', fullName: 'Võ Phát', employeeCode: null, position: null, isManager: false, device: null },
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
    http.get('/api/v1/roster/week', () => ok(week())),
    http.get('/api/v1/attendance/staff', () => ok(clockStaff)),
    http.get('/api/v1/notifications', () => ok([], { page: 1, limit: 5, total: 0, unread: 0 })),
    http.get('/api/v1/attendance/requests', () => ok([], { pending: 0 })),
    http.get('/api/v1/roster/late/review', () => ok([])),
    http.get('/api/v1/roster/swaps/review', () => ok([])),
    http.get('/api/v1/roster/double-shifts', () => ok([])),
    http.get('/api/v1/attendance/walkouts', () => ok({ month: today.slice(0, 7), lock: null, pending: 0, items: [] })),
    http.get('/api/v1/attendance/penalties', () => ok({ month: today.slice(0, 7), lock: null, staff: [], items: [] })),
  )
})

describe('Lịch & Chấm công (chủ quán)', () => {
  it('bảng chỉ có 3 ca của quán; ca xếp riêng gộp vào ca gần giờ nhất, ghi rõ giờ', async () => {
    shifts = [shift, { ...shift, id: 'x1', name: 'DEMO-Ca sớm', startAt: vnToIso(today, '09:00'), plannedStartAt: vnToIso(today, '09:00'), plannedEndAt: vnToIso(today, '12:00'), staff: [{ id: 's3', fullName: 'Võ Phát' }] }]
    renderPage()
    const grid = await screen.findByRole('table', { name: 'Lịch xếp ca trong tuần' })
    expect(within(grid).getAllByRole('columnheader')).toHaveLength(8)
    expect(within(grid).getAllByRole('rowheader').map((r) => r.textContent)).toEqual(['Ca sáng08:00 – 16:00', 'Ca tối16:00 – 23:00', 'Ca khuya22:00 – hết khách'])
    expect(within(grid).queryByText('DEMO-Ca sớm')).not.toBeInTheDocument()
    expect(within(grid).getByText('Võ Phát').closest('li')).toHaveTextContent('Xếp riêng 09:00 – 12:00')
    expect(within(grid).getByText('Võ Phát').closest('tr')).toHaveTextContent('Ca sáng')
    expect(within(grid).getAllByText('Lê Mai')).toHaveLength(1) // ca lịch tuần không lặp lại
  })

  it('xếp ca: chỉ chọn 1 trong 3 ca, không gõ tên / giờ; bấm ô thiếu thì điền sẵn; đã có ca trong ngày thì hỏi lại', async () => {
    const sent: unknown[] = []
    server.use(
      http.post('/api/v1/roster/week/shifts/:id/staff', async ({ request, params }) => {
        const b = (await request.json()) as { allowDouble?: boolean }
        sent.push({ id: params.id, ...b })
        return b.allowDouble ? ok(week()) : HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Võ Phát đã có ca trong ngày', details: [{ reason: 'DOUBLE_SHIFT' }] } }, { status: 409 })
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /^Xếp người vào Sảnh – Ca tối/ }))
    const dlg = screen.getByRole('dialog', { name: 'Xếp ca làm việc' })
    expect(within(within(dlg).getByRole('group', { name: 'Ca' })).getAllByRole('radio')).toHaveLength(3)
    expect(within(dlg).getByRole('radio', { name: /Ca tối/ })).toBeChecked()
    expect(within(dlg).queryByRole('textbox')).not.toBeInTheDocument()
    await user.click(within(dlg).getByRole('radio', { name: /Ca khuya/ }))
    expect(dlg).toHaveTextContent('Ngày này không có ca đã chọn')
    await user.click(within(dlg).getByRole('radio', { name: /Ca tối/ }))
    await user.click(within(dlg).getByRole('button', { name: 'Lưu ca' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Chọn nhân viên')
    expect(within(dlg).queryByRole('radio', { name: /Nguyễn Quân/ })).not.toBeInTheDocument() // quản lý không có lịch
    expect(within(dlg).queryByRole('radio', { name: /Lê Mai/ })).not.toBeInTheDocument() // đã trong ca
    await user.click(await within(dlg).findByRole('radio', { name: /Võ Phát/ }))
    await user.click(within(dlg).getByRole('button', { name: 'Lưu ca' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Võ Phát đã có ca trong ngày')
    await user.click(within(dlg).getByRole('button', { name: 'Vẫn xếp ca thứ 2' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const body = { id: 'c1', userId: 's3', positionId: 'p2' }
    expect(sent).toEqual([body, { ...body, allowDouble: true }])
  })

  it('đơn xin trễ, làm 2 ca, đổi ca nằm đúng ô ngày + ca trên lịch; duyệt ngay từ đó; đơn tuần khác có nút bấm sang', async () => {
    const at = (day: string, from: string, to: string, id: string, name: string) => ({ id, name, startAt: vnToIso(day, from), endAt: vnToIso(day, to), positionName: 'Quầy' })
    const tonight = at(today, '16:00', '23:00', 'c1', 'Ca tối')
    const next = addDays(mondayOf(today), 8)
    const lateOf = (id: string, fullName: string, s: unknown, o = {}) => ({ id, status: 'PENDING', user: { id, fullName }, shift: s, arriveAt: vnToIso(today, '19:00'), lateMinutes: 180, urgent: false, reason: 'Kẹt xe', cover: null, escalated: false, escalateNote: null, settled: false, settleNote: null, reviewNote: null, arrivedAt: null, createdAt: vnToIso(today, '08:00'), mine: false, candidates: [], ...o })
    let doubles = [{ user: { id: 's3', fullName: 'Võ Phát' }, shift: at(today, '08:00', '16:00', 'zz', 'Ca sáng'), sameDay: [tonight], left: 1, reason: null, createdAt: vnToIso(today, '08:00'), mine: false }]
    let approved = ''
    server.use(
      http.get('/api/v1/roster/late/review', () => ok([lateOf('l1', 'Lê Mai', tonight), lateOf('l2', 'Lý An', tonight, { status: 'APPROVED', settled: true }), lateOf('l3', 'Đặng Huy', at(next, '16:00', '23:00', 'n1', 'Ca tối'))])),
      http.get('/api/v1/roster/double-shifts', () => ok(doubles)),
      http.get('/api/v1/roster/swaps/review', () => ok([{ id: 'w1', status: 'WAITING_MANAGER', reason: null, reviewNote: null, createdAt: vnToIso(today, '08:00'), deadlineAt: vnToIso(today, '07:00'), requester: { id: 'a', fullName: 'An' }, target: { id: 'b', fullName: 'Bình' }, requesterShift: tonight, targetShift: null, myRole: null }])),
      http.post('/api/v1/roster/double-shifts/:id/:uid/approve', ({ params }) => ((approved = `${params.id}/${params.uid}`), (doubles = []), ok([]))),
    )
    const { user } = renderPage()
    const evening = await screen.findByRole('list', { name: /^Đơn của Ca tối/ })
    expect(await within(evening).findByRole('button', { name: 'Xem đơn: Lê Mai, Xin trễ, đến 19:00' })).toHaveTextContent('Chờ duyệt')
    expect(within(evening).getByRole('button', { name: /Lý An/ })).toHaveTextContent('Đã sắp xếp')
    expect(await within(evening).findByRole('button', { name: 'Xem đơn: An → Bình, Nhường ca' })).toBeInTheDocument()
    const morning = await screen.findByRole('list', { name: /^Đơn của Ca sáng/ })
    const todo = screen.getByRole('group', { name: 'Đơn cần xử lý' })
    expect(todo).toHaveTextContent('3 đơn cần xử lý')
    expect(screen.queryByRole('region', { name: 'Nhân viên xin đến trễ' })).not.toBeInTheDocument()
    await user.click(within(morning).getByRole('button', { name: 'Xem đơn: Võ Phát, Xin làm 2 ca' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Duyệt làm 2 ca/ }))
    await waitFor(() => expect(screen.queryByRole('list', { name: /^Đơn của Ca sáng/ })).not.toBeInTheDocument())
    expect(approved).toBe('zz/s3')
    expect(screen.getByText(/Đã duyệt Võ Phát làm thêm/)).toBeInTheDocument()
    await user.click(within(todo).getByRole('button', { name: /: 1 đơn$/ }))
    expect(screen.getByText(`${dayMonth(addDays(mondayOf(today), 7))} – ${dayMonth(addDays(mondayOf(today), 13))}`)).toBeInTheDocument()
  })

  it('bỏ người khỏi ca và hủy ca xếp riêng: hỏi xác nhận rồi mới gọi', async () => {
    shifts = [shift, { ...shift, id: 'x1', name: 'Ca lẻ', staff: [{ id: 's3', fullName: 'Võ Phát' }] }]
    const deleted: string[] = []
    server.use(
      http.delete('/api/v1/roster/week/shifts/:id/staff/:uid', ({ params }) => (deleted.push(`${params.id}/${params.uid}`), ok(week()))),
      http.delete('/api/v1/shifts/:id', ({ params }) => (deleted.push(String(params.id)), (shifts = [shift]), ok({ deleted: true }))),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /^Bỏ Lê Mai khỏi Ca tối/ }))
    expect(deleted).toEqual([])
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ khỏi ca' }))
    await waitFor(() => expect(deleted).toEqual(['c1/s1']))
    await user.click(await screen.findByRole('button', { name: /^Hủy Ca lẻ .* của Võ Phát/ }))
    await user.click(within(screen.getByRole('dialog', { name: 'Hủy ca đã xếp?' })).getByRole('button', { name: 'Hủy ca' }))
    await waitFor(() => expect(screen.queryByText('Võ Phát')).not.toBeInTheDocument())
    expect(deleted).toEqual(['c1/s1', 'x1'])
  })

  it('bảng công: trạng thái từng người, trễ, tổng hợp; không còn nút mã QR', async () => {
    const row = { staff: { id: 's1', fullName: 'Lê Mai', employeeCode: 'NV-0001', position: 'Thu ngân' }, shiftName: 'Ca tối', plannedStartAt: shift.startAt, plannedEndAt: shift.plannedEndAt, checkInAt: vnToIso(today, '16:12'), checkOutAt: null, lateMinutes: 12, earlyMinutes: 0, workedMinutes: 65, status: 'WORKING' }
    server.use(http.get('/api/v1/attendance', () => ok({ date: today, summary: { working: 1, closed: 0, late: 1, notIn: 1, missingOut: 0 }, rows: [{ ...row, relievedBy: { fullName: 'An', at: vnToIso(today, '23:05') } }, { ...row, staff: { ...row.staff, id: 's2', fullName: 'Võ Phát' }, checkInAt: null, lateMinutes: 0, workedMinutes: 0, status: 'ABSENT' }] })))
    const { user } = renderPage()
    await user.click(screen.getByRole('tab', { name: 'Bảng công' }))
    const mai = (await screen.findByText('Lê Mai')).closest('tr')!
    expect(mai).toHaveTextContent('16:12')
    expect(mai).toHaveTextContent('Trễ 12 phút')
    expect(mai).toHaveTextContent('1h05')
    expect(mai).toHaveTextContent('Đang làm')
    expect(mai).toHaveTextContent('An vào thay lúc 23:05')
    expect(screen.getByText('Võ Phát').closest('tr')).toHaveTextContent('Vắng')
    expect(screen.queryByRole('button', { name: /mã QR/i })).not.toBeInTheDocument()
  })

  it('tab Phạt, bỏ ca: số chưa đánh giá trên tab, đặt mức phạt, bỏ đánh dấu nhầm; tháng đã chốt chỉ xem', async () => {
    const item = (o = {}) => ({ id: 'w1', staff: { id: 's1', fullName: 'Lê Mai' }, workDate: today, shiftName: 'Ca tối', plannedStartAt: shift.startAt, plannedEndAt: shift.plannedEndAt, checkInAt: vnToIso(today, '16:00'), leftAt: vnToIso(today, '19:00'), workedMinutes: 180, earlyMinutes: 240, reason: 'Gọi không nghe máy', penalty: null, note: '', markedBy: 'Quân', markedAt: vnToIso(today, '20:00'), reviewedBy: null, reviewedAt: null, canEdit: true, ...o })
    let items = [item(), item({ id: 'w2', penalty: 50000 })]
    let sent: unknown
    let removed = ''
    const reply = () => ok({ month: today.slice(0, 7), lock: null, pending: items.filter((x) => x.penalty === null).length, items })
    server.use(
      http.get('/api/v1/attendance/walkouts', ({ request }) => (new URL(request.url).searchParams.get('month') ? ok({ month: '2026-01', lock: 'CLOSED', pending: 0, items: [item({ canEdit: false, penalty: 0 })] }) : reply())),
      http.put('/api/v1/attendance/walkouts/:id', async ({ request }) => {
        sent = await request.json()
        items = [item({ penalty: 100000 }), items[1]]
        return reply()
      }),
      http.delete('/api/v1/attendance/walkouts/:id', ({ params }) => {
        removed = String(params.id)
        items = items.filter((x) => x.id !== removed)
        return reply()
      }),
    )
    const { user } = renderPage()
    const tab = screen.getByRole('tab', { name: /Phạt/ })
    await waitFor(() => expect(tab).toHaveTextContent('1'))
    await user.click(tab)
    let box = screen.getByRole('region', { name: 'Bỏ ca' })
    const cards = within(box).getAllByRole('button', { name: /Xem chi tiết/ })
    expect(cards[0]).toHaveTextContent('Chờ đánh giá')
    expect(cards[0]).toHaveTextContent('2 lần trong tháng')
    await user.click(cards[0])
    let dialog = screen.getByRole('dialog', { name: 'Bỏ ca của Lê Mai' })
    expect(dialog).toHaveTextContent('Gọi không nghe máy')
    await user.click(within(dialog).getByRole('button', { name: 'Lưu đánh giá' }))
    expect(dialog).toHaveTextContent('Nhập số tiền phạt, 0 nếu không phạt.')
    await user.type(within(dialog).getByLabelText(/Tiền phạt/), '100000')
    await user.type(within(dialog).getByLabelText('Ghi chú'), 'Lần 2')
    await user.click(within(dialog).getByRole('button', { name: 'Lưu đánh giá' }))
    expect(await within(box).findByRole('status')).toHaveTextContent('phạt 100.000đ')
    expect(sent).toEqual({ penalty: 100000, note: 'Lần 2' })
    await waitFor(() => expect(tab).toHaveTextContent(/^Phạt$/))
    await user.click(within(box).getAllByRole('button', { name: /Xem chi tiết/ })[1])
    dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Đánh dấu nhầm?' }))
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận bỏ' }))
    await waitFor(() => expect(removed).toBe('w2'))
    // Tháng đã chốt
    server.use(http.get('/api/v1/attendance/penalties', () => ok({ month: '2026-01', lock: 'CLOSED', staff: [], items: [] })))
    await user.click(screen.getByRole('button', { name: 'Tháng trước' }))
    expect(await screen.findByRole('note')).toHaveTextContent('đã chốt')
    box = screen.getByRole('region', { name: 'Bỏ ca' })
    await user.click(await within(box).findByRole('button', { name: /Xem chi tiết/ }))
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Lưu đánh giá' })).not.toBeInTheDocument()
  })

  it('phạt nhân viên: bắt buộc chọn người, tiền, lý do; ngày đã bị phạt thì hỏi lại; mở tab Phạt; sửa, huỷ', async () => {
    const pen = (o = {}) => ({ id: 'p1', staff: { id: 's1', fullName: 'Lê Mai' }, date: today, amount: 50000, reason: 'Không đồng phục', createdBy: 'Quân', createdAt: vnToIso(today, '20:00'), editedBy: null, editedAt: null, cancelledBy: null, cancelledAt: null, canEdit: true, ...o })
    let items: unknown[] = []
    const sent: unknown[] = []
    const reply = () => ok({ month: today.slice(0, 7), lock: null, staff: [{ id: 's1', fullName: 'Lê Mai' }], items })
    server.use(
      http.get('/api/v1/attendance/penalties', reply),
      http.post('/api/v1/attendance/penalties', async ({ request }) => {
        const b = (await request.json()) as { confirm?: boolean }
        sent.push(b)
        if (!b.confirm) return HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Lê Mai đã bị phạt: bỏ ca 100.000đ. Bạn vẫn muốn phạt thêm?', details: [{ reason: 'ALREADY_FINED' }] } }, { status: 409 })
        items = [pen()]
        return reply()
      }),
      http.put('/api/v1/attendance/penalties/p1', async ({ request }) => {
        sent.push(await request.json())
        items = [pen({ amount: 80000 })]
        return reply()
      }),
      http.delete('/api/v1/attendance/penalties/p1', () => {
        items = [pen({ amount: 80000, canEdit: false, cancelledBy: 'Quân', cancelledAt: vnToIso(today, '21:00') })]
        return reply()
      }),
    )
    const { user } = renderPage()
    await user.click(screen.getByRole('button', { name: /Phạt nhân viên/ }))
    let dialog = screen.getByRole('dialog', { name: 'Phạt nhân viên' })
    await user.click(within(dialog).getByRole('button', { name: 'Phạt' }))
    expect(dialog).toHaveTextContent('Chọn nhân viên.')
    expect(dialog).toHaveTextContent('Nhập số tiền phạt lớn hơn 0.')
    expect(dialog).toHaveTextContent('Ghi lý do phạt')
    await within(dialog).findByRole('option', { name: 'Lê Mai' })
    await user.selectOptions(within(dialog).getByLabelText('Nhân viên'), 's1')
    await user.type(within(dialog).getByLabelText(/Số tiền phạt/), '50000')
    await user.type(within(dialog).getByLabelText('Lý do'), 'Không đồng phục')
    await user.click(within(dialog).getByRole('button', { name: 'Phạt' }))
    expect(await within(dialog).findByText(/vẫn muốn phạt thêm/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Vẫn phạt thêm' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: /Phạt/ })).toHaveAttribute('aria-selected', 'true'))
    expect(sent).toEqual([
      { userId: 's1', date: today, amount: 50000, reason: 'Không đồng phục' },
      { userId: 's1', date: today, amount: 50000, reason: 'Không đồng phục', confirm: true },
    ])
    expect(screen.getByRole('status')).toHaveTextContent('Đã phạt Lê Mai 50.000đ')
    const box = screen.getByRole('region', { name: 'Phạt khác' })
    await user.click(await within(box).findByRole('button', { name: /Xem chi tiết/ }))
    dialog = screen.getByRole('dialog', { name: 'Phạt Lê Mai' })
    const money = within(dialog).getByLabelText(/Số tiền phạt/)
    await user.clear(money)
    await user.type(money, '80000')
    await user.click(within(dialog).getByRole('button', { name: 'Lưu' }))
    await waitFor(() => expect(box).toHaveTextContent('Phạt 80.000đ'))
    expect(sent[2]).toEqual({ amount: 80000, reason: 'Không đồng phục' })
    await user.click(within(box).getByRole('button', { name: /Xem chi tiết/ }))
    dialog = screen.getByRole('dialog', { name: 'Phạt Lê Mai' })
    await user.click(within(dialog).getByRole('button', { name: 'Huỷ khoản phạt' }))
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận huỷ' }))
    await waitFor(() => expect(box).toHaveTextContent('Đã huỷ'))
    await user.click(within(box).getByRole('button', { name: /Xem chi tiết/ }))
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Lưu' })).not.toBeInTheDocument()
  })

  it('quản lý: tab Điện thoại chấm công đổi máy cho nhân viên, máy của mình thì không', async () => {
    let deleted = ''
    server.use(http.delete('/api/v1/attendance/devices/:id', ({ params }) => ((deleted = String(params.id)), ok({ reset: true }))))
    const user = userEvent.setup()
    render(<ShiftBoard user={{ id: 'm1', fullName: 'Nguyễn Quân', role: 'STAFF', canManageShifts: true }} onNavigate={vi.fn()} onLogout={vi.fn()} />)
    expect(await screen.findByRole('tab', { name: 'Xếp ca' })).toBeInTheDocument()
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
  it('Wi-Fi của quán: máy đang ở mạng chưa lưu → nhập tên, lưu; mạng đã lưu hiện "Máy này đang dùng"; xoá phải xác nhận', async () => {
    let list = { items: [] as unknown[], current: { network: '203.0.113.*', saved: false }, max: 5 }
    const saved = { id: 'abcdef123456', label: 'Wi-Fi tầng 1', network: '203.0.113.*', addedAt: '2026-12-23T03:00:00.000Z', isCurrent: true }
    let body: unknown
    let deleted = ''
    server.use(
      http.get('/api/v1/attendance/wifi', () => ok(list)),
      http.post('/api/v1/attendance/wifi', async ({ request }) => {
        body = await request.json()
        list = { items: [saved], current: { network: '203.0.113.*', saved: true }, max: 5 }
        return HttpResponse.json({ success: true, data: list }, { status: 201 })
      }),
      http.delete('/api/v1/attendance/wifi/:id', ({ params }) => {
        deleted = String(params.id)
        list = { items: [], current: { network: '203.0.113.*', saved: false }, max: 5 }
        return ok(list)
      }),
    )
    const { user } = renderPage()
    await user.click(screen.getByRole('tab', { name: 'Wi-Fi của quán' }))
    expect(await screen.findByText('Máy này đang dùng mạng 203.0.113.* (chưa lưu)')).toBeInTheDocument()
    expect(screen.getByText(/^Chưa lưu Wi-Fi nào\./)).toBeInTheDocument()
    // Bỏ trống tên → báo lỗi, không gọi API
    await user.click(screen.getByRole('button', { name: /Lưu mạng đang dùng làm Wi-Fi quán/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('Vui lòng nhập tên Wi-Fi')
    expect(body).toBeUndefined()
    await user.type(screen.getByLabelText('Tên Wi-Fi'), 'Wi-Fi tầng 1')
    await user.click(screen.getByRole('button', { name: /Lưu mạng đang dùng làm Wi-Fi quán/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu "Wi-Fi tầng 1"')
    expect(body).toEqual({ label: 'Wi-Fi tầng 1' })
    expect(screen.getByText('Máy này đang dùng Wi-Fi đã lưu "Wi-Fi tầng 1"')).toBeInTheDocument()
    expect(screen.queryByLabelText('Tên Wi-Fi')).not.toBeInTheDocument() // mạng này đã lưu → ẩn form
    const row = screen.getByRole('listitem', { name: 'Wi-Fi tầng 1' })
    expect(row).toHaveTextContent('Máy này đang dùng')
    expect(row).toHaveTextContent('Mạng 203.0.113.*')

    await user.click(within(row).getByRole('button', { name: 'Xoá Wi-Fi Wi-Fi tầng 1' }))
    const dlg = screen.getByRole('dialog', { name: 'Xoá Wi-Fi của quán?' })
    expect(dlg).toHaveTextContent('Đây là mạng cuối cùng')
    expect(deleted).toBe('')
    await user.click(within(dlg).getByRole('button', { name: 'Xoá' }))
    expect(await screen.findByText(/^Chưa lưu Wi-Fi nào\./)).toBeInTheDocument()
    expect(deleted).toBe('abcdef123456')
  })

  it('Wi-Fi của quán: lưu trùng / đủ số mạng → hiện lý do từ máy chủ', async () => {
    server.use(
      http.get('/api/v1/attendance/wifi', () => ok({ items: [], current: { network: '203.0.113.*', saved: false }, max: 5 })),
      http.post('/api/v1/attendance/wifi', () => HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Đã lưu đủ 5 mạng, hãy xoá bớt mạng không dùng nữa', details: [{ reason: 'WIFI_LIMIT' }] } }, { status: 409 })),
    )
    const { user } = renderPage()
    await user.click(screen.getByRole('tab', { name: 'Wi-Fi của quán' }))
    await user.type(await screen.findByLabelText('Tên Wi-Fi'), 'Wi-Fi 6')
    await user.click(screen.getByRole('button', { name: /Lưu mạng đang dùng làm Wi-Fi quán/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Đã lưu đủ 5 mạng')
  })
});
