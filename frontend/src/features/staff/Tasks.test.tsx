import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { adminNotificationTarget } from '../admin/adminUiUtils'
import TaskBoard from '../admin/TaskBoard'
import { vnDateKey } from '../customer/format'
import ClockDialog from './ClockDialog'
import MyTasks, { TaskReminder } from './MyTasks'
import { addDays } from './workFormat'
import { staffCanOpen } from './workspace'

// Nhiệm vụ: màn của nhân viên + màn quản lý
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const taker = (o = {}) => ({ id: 'u1', fullName: 'Mai', status: 'TAKEN', assigned: false, auto: false, percent: null, amount: null, excuseReason: null, reportedAt: null, note: null, mine: false, ...o })
const S1 = { id: 's1', name: 'Ca sáng', date: '2026-12-28', startAt: '2026-12-28T01:00:00.000Z', endAt: '2026-12-28T09:00:00.000Z' }
const S2 = { ...S1, id: 's2', name: 'Ca tối', date: '2026-12-29', startAt: '2026-12-29T09:00:00.000Z', endAt: null }
const task = (o = {}) => ({
  id: 't1', name: 'Lau kính', description: 'Kính mặt tiền', repeat: 'DAILY', reward: 5000, needed: 2, left: 2, staffed: false, misses: [], position: null, onlyShift: null, mandatory: false, overdueFrom: null, becomesMandatoryOn: '2026-12-31',
  fromDate: '2026-12-28', toDate: null, status: 'OPEN', shift: null, takers: [], closedAt: null, myShifts: [S1], ...o,
})
const mine = (o = {}) => ({ mine: [], mandatory: [], available: [], done: [], bonus: { month: '2026-12', amount: 0, pending: 0 }, stats: { done: 0, missed: 0, excused: 0, rate: null as number | null, extra: 0 }, rules: { maxPerDay: 3, reportGraceHours: 2 }, ...o })
const board = (o = {}) => ({ open: [], closed: [], templates: [], settings: { maxPerDay: 3, excludedIds: [], boardDays: 3 }, unassigned: 0, staff: [{ id: 'u1', fullName: 'Mai' }, { id: 'u2', fullName: 'Phát' }], positions: [{ id: 'q1', name: 'Quầy' }], shiftTemplates: [{ id: 'k1', name: 'Ca khuya' }], rules: { mandatoryAfterDays: 3 }, ...o })
const PLACE = { positionId: null, positionName: null, shiftTemplateId: null, shiftTemplateName: null, shiftTemplateIds: [], progress: null }
const STAFF = { fullName: 'Mai', role: 'STAFF', staffType: 'EMPLOYEE' as const }
const BOSS = { fullName: 'Chủ', role: 'BOSS' }
const props = { onLogout: vi.fn(), onNavigate: vi.fn() }
let me: ReturnType<typeof mine>
let bd: ReturnType<typeof board>
const weekTask = (o = {}) => ({ ...task(), templateId: 'p1', planned: true, toDate: '2026-12-30', place: { date: '2026-12-30', shiftTemplateId: 'k1' }, ...o })
const weekOf = (tasks: unknown[] = [], o = {}) => ({ weekStart: '2026-12-28', today: '2026-12-29', lastDate: '2027-02-23', shifts: [{ id: 'k1', name: 'Ca khuya', startTime: '22:00', endTime: null }], roster: [{ date: '2026-12-30', shiftTemplateId: 'k1', staff: [{ id: 'u1', fullName: 'Mai', positionIds: ['q1'] }, { id: 'u2', fullName: 'Phát', positionIds: [] }] }, { date: '2027-01-01', shiftTemplateId: 'k1', staff: [{ id: 'u1', fullName: 'Mai', positionIds: ['q1'] }] }], tasks, unassigned: [], board: [], ...o })
let wk: ReturnType<typeof weekOf>

beforeEach(() => {
  me = mine()
  bd = board()
  wk = weekOf()
  server.use(http.get('/api/v1/tasks/week', () => ok(wk)), http.get('/api/v1/tasks/me', () => ok(me)), http.get('/api/v1/tasks/board', () => ok(bd)))
})

describe('Nhân viên nhận nhiệm vụ', () => {
  it('chọn ca rồi nhận; thiếu người thì chưa báo xong được; đủ người → báo xong', async () => {
    let body: unknown
    me = mine({ available: [task({ myShifts: [S1, S2] })] })
    const shift = { id: 's2', name: 'Ca tối', date: '2026-12-29' }
    server.use(
      http.post('/api/v1/tasks/t1/take', async ({ request }) => {
        body = await request.json()
        me = mine({ mine: [task({ left: 1, shift, takers: [taker({ mine: true })] })] })
        return ok(me)
      }),
      http.post('/api/v1/tasks/t1/report', () => ((me = mine({ mine: [task({ left: 0, staffed: true, shift, takers: [taker({ mine: true, status: 'REPORTED' }), taker({ id: 'u2', fullName: 'Phát' })] })] })), ok(me))),
    )
    const view = render(<MyTasks user={STAFF} {...props} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('tab', { name: /Nhận thêm/ }))
    await user.click(within(screen.getByRole('region', { name: 'Bảng nhiệm vụ' })).getByRole('button', { name: 'Xem chi tiết: Lau kính' }))
    const free = screen.getByRole('dialog', { name: 'Lau kính' })
    expect(free).toHaveTextContent('+5.000đ / người')
    expect(free).toHaveTextContent('Thành bắt buộc từ thứ 5 31/12 nếu chưa đủ người')
    await user.selectOptions(within(free).getByLabelText('Ca làm Lau kính'), 's2')
    await user.click(within(free).getByRole('button', { name: 'Nhận việc' }))
    expect(await screen.findByText(/Đã nhận "Lau kính" cho Ca tối/)).toBeInTheDocument()
    expect(body).toEqual({ shiftId: 's2' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Việc của tôi/ }))
    expect(screen.queryByRole('button', { name: /Báo xong/ })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Xem chi tiết: Lau kính' }))
    expect(screen.getByText(/Còn thiếu 1 người cùng ca/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Báo xong' })).toBeDisabled()
    view.unmount()

    me = mine({ mine: [task({ left: 0, staffed: true, shift, takers: [taker({ mine: true, note: 'Còn vết ố' }), taker({ id: 'u2', fullName: 'Phát' })] })] })
    render(<MyTasks user={STAFF} {...props} />)
    expect(await screen.findByText('Cần làm lại')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Xem chi tiết: Lau kính' }))
    expect(screen.getByRole('note')).toHaveTextContent('Cần làm lại: Còn vết ố')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Đóng' }))
    await user.click(screen.getByRole('button', { name: 'Báo xong Lau kính' }))
    expect(await screen.findByText(/Chờ quản lý đánh giá mức hoàn thành/)).toBeInTheDocument()
    expect(await screen.findByRole('region', { name: 'Chờ quản lý' })).toHaveTextContent('Chờ quản lý đánh giá')
  })

  it('việc của tôi chia theo ngày: ca trước, hôm nay, sắp tới; tab Kết quả có % và tiền', async () => {
    const today = vnDateKey(new Date())
    const on = (id: string, date: string, o = {}) => task({ id, name: id, shift: { ...S1, date }, staffed: true, left: 0, takers: [taker({ mine: true })], ...o })
    me = mine({
      mine: [on('Mai', addDays(today, 1)), on('Thưởng', today), on('Bắt buộc', today, { mandatory: true }), on('Cũ', addDays(today, -1))],
      done: [on('Xong', addDays(today, -2), { takers: [taker({ mine: true, status: 'APPROVED', percent: 80, amount: 4000 })] })],
    })
    render(<MyTasks user={STAFF} {...props} />)
    const names = (region: string) => within(screen.getByRole('region', { name: region })).getAllByRole('listitem').map((x) => x.getAttribute('aria-label'))
    expect(await screen.findByRole('region', { name: 'Cần làm hôm nay' })).toHaveTextContent('3 việc')
    expect([names('Ca trước chưa báo xong'), names('Hôm nay'), names('Sắp tới')]).toEqual([['Cũ'], ['Bắt buộc', 'Thưởng'], ['Mai']])
    // Việc ngày sau: chưa có nút báo xong trên card
    expect(screen.getAllByRole('button', { name: /^Báo xong/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Báo xong Cũ', 'Báo xong Bắt buộc', 'Báo xong Thưởng'])
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Kết quả' }))
    expect(screen.getByRole('region', { name: 'Đã xong gần đây' })).toHaveTextContent('80% · +4.000đ')
  })

  it('việc bắt buộc được chia: báo không làm kịp có lý do; xem chỉ tiêu tháng', async () => {
    const mine1 = (o = {}) => task({ mandatory: true, staffed: true, left: 0, needed: 1, takers: [taker({ mine: true, assigned: true, auto: true, ...o })] })
    me = mine({ mine: [mine1()], stats: { done: 3, missed: 1, excused: 1, rate: 70, extra: 0 } })
    let body: unknown
    server.use(http.post('/api/v1/tasks/t1/excuse', async ({ request }) => ((body = await request.json()), (me = mine({ mine: [mine1({ status: 'EXCUSE', excuseReason: 'Khách đông' })] })), ok(me))))
    render(<MyTasks user={STAFF} {...props} />)
    const user = userEvent.setup()
    expect(await screen.findByRole('region', { name: 'Chỉ tiêu tháng này' })).toHaveTextContent('Chỉ tiêu bắt buộc70%3 việc đã làm · 1 việc chưa làm · 1 việc được bỏ qua')
    await user.click(screen.getByRole('button', { name: 'Xem chi tiết: Lau kính' }))
    await user.click(screen.getByRole('button', { name: 'Không làm kịp' }))
    await user.click(screen.getByRole('button', { name: 'Gửi quản lý' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Ghi lý do')
    await user.type(screen.getByLabelText('Lý do không làm kịp'), 'Khách đông')
    await user.click(screen.getByRole('button', { name: 'Gửi quản lý' }))
    expect(await screen.findByText('Đã báo không kịp, chờ quản lý')).toBeInTheDocument()
    expect(body).toEqual({ reason: 'Khách đông' })
  })

  it('tan ca: nhắc việc bắt buộc chưa báo xong, không nhắc việc của ngày khác', async () => {
    const shift = { id: 's1', name: 'Ca sáng', date: '2020-01-01' }
    const t = task({ mandatory: true, shift, takers: [taker({ mine: true })] })
    me = mine({ mine: [t, { ...t, id: 't2', name: 'Quét sàn', shift: { ...shift, date: '2999-01-01' } }] })
    render(<ClockDialog action="OUT" onClose={vi.fn()} onDone={vi.fn()} onRequested={vi.fn()} onLogout={vi.fn()} />)
    const note = await screen.findByRole('note')
    expect(note).toHaveTextContent('Còn 1 việc bắt buộc chưa báo xong')
    expect(note).not.toHaveTextContent('Quét sàn')
    expect(screen.getByRole('button', { name: 'Xác nhận tan ca' })).toBeEnabled()
  })

  it('khác ca → không có nút nhận; quản lý giao → không có nút trả lại; lỗi máy chủ hiện ra', async () => {
    me = mine({
      mine: [task({ id: 't2', name: 'Đổ rác', left: 0, staffed: true, needed: 1, takers: [taker({ mine: true, assigned: true })] })],
      mandatory: [task({ id: 't3', name: 'Quét sàn', mandatory: true, needed: 1, left: 1, reward: 0 })],
      available: [task({ shift: { id: 's9', name: 'Ca khuya', date: '2026-12-28' }, left: 1, takers: [taker()], myShifts: [] })],
    })
    server.use(http.post('/api/v1/tasks/t3/take', () => HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Nhiệm vụ vừa đủ người' } }, { status: 409 })))
    render(<MyTasks user={STAFF} {...props} />)
    const user = userEvent.setup()
    const open = async (name: string) => {
      await user.click(await screen.findByRole('button', { name: `Xem chi tiết: ${name}` }))
      return within(screen.getByRole('dialog', { name }))
    }
    const given = await open('Đổ rác')
    expect(given.queryByRole('button', { name: 'Trả lại' })).not.toBeInTheDocument()
    await user.click(given.getByRole('button', { name: 'Đóng' }))
    await user.click(screen.getByRole('tab', { name: /Nhận thêm/ }))
    expect(screen.getByRole('region', { name: 'Chưa nhận được' })).toHaveTextContent('Lau kính')
    const other = await open('Lau kính')
    expect(other.queryByRole('button', { name: 'Nhận việc' })).not.toBeInTheDocument()
    expect(other.getByText('Chỉ người cùng ca này mới nhận chung được.')).toBeInTheDocument()
    await user.click(other.getByRole('button', { name: 'Đóng' }))
    await user.click((await open('Quét sàn')).getByRole('button', { name: 'Nhận việc' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Nhiệm vụ vừa đủ người')
  })

  it('thẻ Dashboard: tóm tắt số việc; không có việc → ẩn', async () => {
    const called = vi.fn()
    server.use(http.get('/api/v1/tasks/me', () => (called(), ok(me))))
    const { container, unmount } = render(<TaskReminder onLogout={vi.fn()} onOpen={vi.fn()} />)
    await waitFor(() => expect(called).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
    unmount()
    me = mine({ mandatory: [task({ mandatory: true })], available: [task({ id: 't2' }), task({ id: 't3', myShifts: [] })] })
    const open = vi.fn()
    render(<TaskReminder onLogout={vi.fn()} onOpen={open} />)
    expect(await screen.findByText('1 việc bắt buộc trong ca của bạn chưa đủ người · 1 việc có thể nhận thêm')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Xem nhiệm vụ' }))
    expect(open).toHaveBeenCalled()
  })
})

describe('Quản lý nhiệm vụ', () => {
  it('thêm nhiệm vụ: lau kính 5.000đ, 2 người, tự nguyện mỗi ngày', async () => {
    let body: unknown
    server.use(http.post('/api/v1/tasks/templates', async ({ request }) => {
      body = await request.json()
      bd = board({ templates: [{ ...(body as object), id: 'p1' }] })
      return ok(bd, 201)
    }))
    render(<TaskBoard user={BOSS} {...props} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Thêm nhiệm vụ' }))
    const dlg = within(screen.getByRole('dialog', { name: 'Thêm nhiệm vụ' }))
    await user.click(dlg.getByRole('button', { name: 'Lưu nhiệm vụ' }))
    expect(dlg.getByRole('alert')).toHaveTextContent('Nhập tên nhiệm vụ')
    await user.type(dlg.getByLabelText('Tên nhiệm vụ'), 'Lau kính')
    await user.click(dlg.getByRole('radio', { name: /Có thưởng/ }))
    await user.selectOptions(dlg.getByLabelText(/^Lặp lại/), 'Mỗi ngày')
    await user.type(dlg.getByLabelText('Tiền thưởng mỗi người (đ)'), '5000')
    await user.selectOptions(dlg.getByLabelText(/^Khu vực/), 'Riêng Quầy')
    await user.selectOptions(dlg.getByLabelText('Ca làm'), 'Chỉ Ca khuya')
    await user.click(dlg.getByRole('button', { name: 'Thêm 1 người' }))
    expect(dlg.getByText(/2 người phải cùng 1 ca. Tổng thưởng tối đa mỗi lần: 10.000đ/)).toBeInTheDocument()
    await user.click(dlg.getByRole('button', { name: 'Lưu nhiệm vụ' }))
    expect(await screen.findByText('Đã thêm "Lau kính".')).toBeInTheDocument()
    expect(body).toEqual({ name: 'Lau kính', description: null, mandatory: false, repeat: 'DAILY', date: null, reward: 5000, needed: 2, positionId: 'q1', shiftTemplateId: 'k1', shiftTemplateIds: [] })
    await user.click(screen.getByRole('tab', { name: 'Danh sách nhiệm vụ' }))
    const free = await screen.findByRole('table', { name: 'Nhiệm vụ có thưởng' })
    expect(within(free).getByRole('row', { name: /Lau kính/ })).toHaveTextContent('Lau kínhChung · 2 ngườiMỗi ngày2 người5.000đ / người')
    expect(screen.queryByRole('table', { name: 'Nhiệm vụ mặc định' })).not.toBeInTheDocument()
  })

  it('giao việc cho người trong ca, bỏ nhiệm vụ', async () => {
    wk = weekOf([weekTask()])
    bd = board({ open: [task()], templates: [{ id: 'p1', name: 'Lau kính', description: null, mandatory: false, repeat: 'DAILY', date: null, reward: 5000, needed: 2, ...PLACE }] })
    let body: unknown
    const removed = vi.fn()
    server.use(
      http.get('/api/v1/tasks/t1/candidates', () => ok([{ ...S1, staff: [{ id: 'u2', fullName: 'Phát' }] }])),
      http.post('/api/v1/tasks/t1/assign', async ({ request }) => ((body = await request.json()), ok(bd))),
      http.delete('/api/v1/tasks/templates/p1', () => (removed(), ok(bd))),
    )
    render(<TaskBoard user={BOSS} {...props} />)
    const user = userEvent.setup()
    await user.click(within(await screen.findByRole('list', { name: 'Ca khuya thứ 4 30/12' })).getByRole('button', { name: /Lau kính/ }))
    await user.click(await screen.findByRole('button', { name: 'Giao việc Lau kính' }))
    const dlg = within(screen.getByRole('dialog', { name: 'Giao việc' }))
    await user.selectOptions(await dlg.findByLabelText('Nhân viên'), 'Phát')
    await user.click(dlg.getByRole('button', { name: 'Giao việc' }))
    expect(await screen.findByText('Đã giao "Lau kính" cho Phát.')).toBeInTheDocument()
    expect(body).toEqual({ userId: 'u2', shiftId: 's1' })
    await user.click(screen.getByRole('tab', { name: 'Danh sách nhiệm vụ' }))
    await user.click(screen.getByRole('button', { name: 'Bỏ Lau kính' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ nhiệm vụ' }))
    expect(await screen.findByText('Đã bỏ "Lau kính".')).toBeInTheDocument()
    expect(removed).toHaveBeenCalled()
  })

  it('đánh giá theo %, huỷ thưởng phải ghi lý do, làm lại; việc của chính mình không có nút', async () => {
    const shift = { id: 's1', name: 'Ca sáng', date: '2026-12-28' }
    const rep = { status: 'REPORTED', reportedAt: '2026-12-28T03:00:00.000Z' }
    bd = board({ open: [task({ left: 0, shift, takers: [taker(rep), taker({ ...rep, id: 'u9', fullName: 'Quân', mine: true })] })] })
    let note: unknown
    const sent: unknown[] = []
    server.use(
      http.post('/api/v1/tasks/t1/takers/u1/reject', async ({ request }) => ((note = await request.json()), ok(bd))),
      http.post('/api/v1/tasks/t1/takers/u1/approve', async ({ request }) => (sent.push(await request.json()), ok(bd))),
    )
    render(<TaskBoard user={BOSS} {...props} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('tab', { name: /^Chờ đánh giá.*1$/ }))
    const openRow = async (title = 'Mai: Lau kính') => {
      await user.click(await screen.findByRole('button', { name: `Xem chi tiết: ${title}` }))
      return within(screen.getByRole('dialog', { name: title }))
    }
    const own = await openRow('Quân: Lau kính')
    expect(own.queryByRole('button', { name: /Duyệt|Làm lại/ })).not.toBeInTheDocument()
    await user.click(own.getByRole('button', { name: 'Đóng' }))
    let row = await openRow()
    expect(screen.getByText('1 cần xem')).toBeInTheDocument()
    await user.click(row.getByRole('button', { name: 'Làm lại' }))
    await user.type(row.getByLabelText('Lý do cần làm lại'), 'Còn vết ố')
    await user.click(row.getByRole('button', { name: 'Yêu cầu làm lại' }))
    expect(await screen.findByText('Đã báo Mai làm lại "Lau kính".')).toBeInTheDocument()
    expect(note).toEqual({ note: 'Còn vết ố' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    row = await openRow()
    await user.selectOptions(row.getByLabelText('Mức hoàn thành'), '70')
    await user.click(row.getByRole('button', { name: 'Duyệt +3.500đ' }))
    expect(await screen.findByText('Đã đánh giá Mai hoàn thành 70%, cộng 3.500đ thưởng.')).toBeInTheDocument()
    row = await openRow()
    await user.selectOptions(row.getByLabelText('Mức hoàn thành'), '0')
    await user.click(row.getByRole('button', { name: 'Huỷ thưởng' }))
    expect(row.getByRole('alert')).toHaveTextContent('Ghi lý do')
    await user.type(row.getByLabelText('Lý do huỷ thưởng'), 'Còn dơ')
    await user.click(row.getByRole('button', { name: 'Huỷ thưởng' }))
    expect(await screen.findByText('Đã đánh giá Mai hoàn thành 0%, huỷ thưởng.')).toBeInTheDocument()
    expect(sent).toEqual([{ percent: 70, note: null }, { percent: 0, note: 'Còn dơ' }])
  })

  it('báo không làm kịp: đồng ý hoặc không đồng ý kèm lý do', async () => {
    bd = board({ open: [task({ mandatory: true, takers: [taker({ status: 'EXCUSE', excuseReason: 'Khách đông' })] })] })
    const agreed = vi.fn()
    let body: unknown
    server.use(
      http.post('/api/v1/tasks/t1/takers/u1/excuse/approve', () => (agreed(), ok(bd))),
      http.post('/api/v1/tasks/t1/takers/u1/excuse/reject', async ({ request }) => ((body = await request.json()), ok(bd))),
    )
    render(<TaskBoard user={BOSS} {...props} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('tab', { name: /^Chờ đánh giá.*1$/ }))
    const openRow = async () => {
      await user.click(await screen.findByRole('button', { name: 'Xem chi tiết: Mai: Lau kính' }))
      return within(screen.getByRole('dialog', { name: 'Mai: Lau kính' }))
    }
    let row = await openRow()
    expect(row.getByText('Lý do: Khách đông')).toBeInTheDocument()
    await user.click(row.getByRole('button', { name: 'Đồng ý bỏ qua' }))
    expect(await screen.findByText(/Đã đồng ý/)).toBeInTheDocument()
    expect(agreed).toHaveBeenCalled()
    row = await openRow()
    await user.click(row.getByRole('button', { name: 'Không đồng ý' }))
    await user.type(row.getByLabelText('Lý do không đồng ý'), 'Ca vắng khách')
    await user.click(row.getByRole('button', { name: 'Xác nhận không đồng ý' }))
    expect(await screen.findByText(/Không đồng ý bỏ qua/)).toBeInTheDocument()
    expect(body).toEqual({ note: 'Ca vắng khách' })
  })

  it('thêm nhiệm vụ mặc định: chọn ca, phải có ít nhất 1 ca; quản lý giao thì không hỏi ca', async () => {
    const sent: Record<string, unknown>[] = []
    bd = board({ shiftTemplates: [{ id: 'k0', name: 'Ca sáng' }, { id: 'k1', name: 'Ca khuya' }] })
    server.use(http.post('/api/v1/tasks/templates', async ({ request }) => (sent.push((await request.json()) as Record<string, unknown>), ok(bd, 201))))
    render(<TaskBoard user={BOSS} {...props} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Thêm nhiệm vụ' }))
    let dlg = within(screen.getByRole('dialog', { name: 'Thêm nhiệm vụ' }))
    await user.type(dlg.getByLabelText('Tên nhiệm vụ'), 'Đổ rác')
    await user.click(dlg.getByRole('checkbox', { name: 'Ca sáng' }))
    await user.click(dlg.getByRole('checkbox', { name: 'Ca khuya' }))
    await user.click(dlg.getByRole('button', { name: 'Lưu nhiệm vụ' }))
    expect(dlg.getByRole('alert')).toHaveTextContent('Chọn ít nhất 1 ca')
    await user.click(dlg.getByRole('checkbox', { name: 'Ca khuya' }))
    await user.click(dlg.getByRole('button', { name: 'Lưu nhiệm vụ' }))
    await screen.findByText('Đã thêm "Đổ rác".')
    await user.click(screen.getByRole('button', { name: 'Thêm nhiệm vụ' }))
    dlg = within(screen.getByRole('dialog', { name: 'Thêm nhiệm vụ' }))
    await user.type(dlg.getByLabelText('Tên nhiệm vụ'), 'Kiểm kho')
    await user.click(dlg.getByRole('radio', { name: /Quản lý giao/ }))
    expect(dlg.queryByText('Làm trong ca nào')).not.toBeInTheDocument()
    await user.click(dlg.getByRole('button', { name: 'Lưu nhiệm vụ' }))
    await screen.findByText('Đã thêm "Kiểm kho".')
    expect(sent.map((x) => [x.mandatory, x.repeat, x.shiftTemplateIds, x.shiftTemplateId])).toEqual([[true, 'DAILY', ['k1'], null], [true, 'MANUAL', [], null]])
  })

  it('lịch tuần: đặt vào ca rồi chọn nhân viên, kéo thả, dời và đổi người, bỏ; ca chưa có lịch làm thì không đặt được', async () => {
    const tpl = (o: object) => ({ id: 'p1', name: 'Lau kính', description: null, mandatory: true, repeat: 'MANUAL', date: null, reward: 5000, needed: 2, ...PLACE, progress: { state: 'TODO', date: null }, ...o })
    bd = board({ templates: [tpl({}), tpl({ id: 'p2', name: 'Cọ quầy', needed: 1, positionId: 'q1', positionName: 'Quầy' })] })
    const sent: unknown[] = []
    const removed = vi.fn()
    server.use(
      http.post('/api/v1/tasks/plan', async ({ request }) => (sent.push(await request.json()), (wk = weekOf([weekTask({ mandatory: true, repeat: 'MANUAL', left: 0, takers: [taker({ assigned: true }), taker({ id: 'u2', fullName: 'Phát', assigned: true })] })])), ok(wk, 201))),
      http.put('/api/v1/tasks/t1/plan', async ({ request }) => (sent.push(await request.json()), ok(wk))),
      http.delete('/api/v1/tasks/t1/plan', () => (removed(), (wk = weekOf()), ok(wk))),
    )
    render(<TaskBoard user={BOSS} {...props} />)
    const user = userEvent.setup()
    const pal = within(await screen.findByRole('region', { name: 'Nhiệm vụ để kéo' }))
    const grid = await screen.findByRole('table', { name: 'Lịch tuần nhiệm vụ' })
    expect(within(grid).getAllByRole('rowheader').map((x) => x.textContent)).toEqual(['Ca khuya22:00 – hết khách']) // không còn hàng "Cả ngày"
    await user.click(pal.getByRole('button', { name: /Lau kính/ }))
    expect(screen.getAllByRole('button', { name: /^Đặt "Lau kính"/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Đặt "Lau kính" vào Ca khuya thứ 4 30/12', 'Đặt "Lau kính" vào Ca khuya thứ 6 01/01'])
    expect(within(grid).getAllByText('Chưa có lịch làm')).toHaveLength(4)
    await user.click(screen.getByRole('button', { name: 'Đặt "Lau kính" vào Ca khuya thứ 4 30/12' }))
    let dlg = within(screen.getByRole('dialog', { name: 'Giao cho ai?' }))
    expect(dlg.getByRole('button', { name: 'Giao việc' })).toBeDisabled()
    await user.click(dlg.getByRole('checkbox', { name: 'Mai' }))
    expect(dlg.getByText(/Còn thiếu 1 người/)).toBeInTheDocument()
    await user.click(dlg.getByRole('checkbox', { name: 'Phát' }))
    await user.click(dlg.getByRole('button', { name: 'Giao việc' }))
    expect(await screen.findByText('Đã giao "Lau kính" cho Mai, Phát, Ca khuya thứ 4 30/12.')).toBeInTheDocument()
    const cell = (name: string) => screen.getByRole('list', { name }).closest('td')!
    await waitFor(() => expect(cell('Ca khuya thứ 4 30/12')).toHaveTextContent('Được giaoLau kínhMai, Phát'))
    // Kéo thả: việc của Quầy chỉ hiện người đứng Quầy; ô không có lịch làm thì bỏ qua
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' }
    fireEvent.dragStart(pal.getByRole('button', { name: /Cọ quầy/ }), { dataTransfer })
    fireEvent.drop(cell('Ca khuya thứ 5 31/12'), { dataTransfer })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.dragOver(cell('Ca khuya thứ 4 30/12'), { dataTransfer })
    fireEvent.drop(cell('Ca khuya thứ 4 30/12'), { dataTransfer })
    dlg = within(screen.getByRole('dialog', { name: 'Giao cho ai?' }))
    expect(dlg.getAllByRole('radio')).toHaveLength(1)
    await user.click(dlg.getByRole('button', { name: 'Giao việc' }))
    expect(await screen.findByText('Đã giao "Cọ quầy" cho Mai, Ca khuya thứ 4 30/12.')).toBeInTheDocument()
    // Dời việc đã giao sang ngày khác
    const placed = () => within(cell('Ca khuya thứ 4 30/12')).getByRole('button', { name: /Lau kính/ })
    fireEvent.dragStart(placed(), { dataTransfer })
    fireEvent.drop(cell('Ca khuya thứ 6 01/01'), { dataTransfer })
    await user.click(within(screen.getByRole('dialog', { name: 'Giao cho ai?' })).getByRole('button', { name: 'Giao việc' }))
    await waitFor(() => expect(sent).toHaveLength(3))
    const slot = { date: '2026-12-30', shiftTemplateId: 'k1' }
    expect(sent).toEqual([{ templateId: 'p1', ...slot, userIds: ['u1', 'u2'] }, { templateId: 'p2', ...slot, userIds: ['u1'] }, { ...slot, date: '2027-01-01', userIds: ['u1'] }])
    await user.click(placed())
    const detail = within(screen.getByRole('dialog', { name: 'Lau kính' }))
    expect(detail.getByRole('button', { name: 'Dời ca, đổi người' })).toBeInTheDocument()
    await user.click(detail.getByRole('button', { name: 'Bỏ khỏi lịch' }))
    expect(await screen.findByText('Đã bỏ "Lau kính" khỏi lịch ngày 30/12.')).toBeInTheDocument()
    expect(removed).toHaveBeenCalled()
  })

  it('danh sách bên trái: chưa giao, lần trước chưa xong, đang giao; việc đã xong không hiện lại, giao lại từ Danh sách nhiệm vụ', async () => {
    const tpl = (o = {}) => ({ id: 'p1', name: 'Kiểm kho', description: null, mandatory: true, repeat: 'MANUAL', date: null, reward: 0, needed: 1, ...PLACE, progress: { state: 'TODO', date: null }, ...o })
    bd = board({ unassigned: 3, templates: [tpl(), tpl({ id: 'p2', name: 'Đổ rác', progress: { state: 'TODO', date: '2026-12-28' } }), tpl({ id: 'p7', name: 'Giặt rèm', progress: { state: 'DOING', date: '2026-12-30' } }), tpl({ id: 'p8', name: 'Rửa quạt', progress: { state: 'DONE', date: '2026-12-22' } }), tpl({ id: 'p3', name: 'Quét sàn', repeat: 'DAILY', progress: null, shiftTemplateIds: ['k1'] }), tpl({ id: 'p4', name: 'Lau kính', mandatory: false, reward: 5000, progress: null }), tpl({ id: 'p5', name: 'Trang trí', mandatory: false, progress: null }), tpl({ id: 'p6', name: 'Lau đèn', mandatory: false, progress: null })] })
    wk = weekOf([], { unassigned: [{ ...task({ id: 't7', needed: 1, mandatory: true, overdueFrom: '2026-12-26', turned: true }), templateId: 'p4' }], board: [{ ...task({ id: 't8', name: 'Trang trí' }), templateId: 'p5' }] })
    const posted = vi.fn()
    let moved: unknown
    server.use(
      http.post('/api/v1/tasks/board/p6', () => (posted(), ok(wk, 201))),
      http.put('/api/v1/tasks/t7/plan', async ({ request }) => ((moved = await request.json()), ok(wk))),
    )
    render(<TaskBoard user={BOSS} {...props} />)
    const user = userEvent.setup()
    const todo = await screen.findByRole('group', { name: 'Chưa phân' })
    expect(screen.getByRole('tab', { name: /^Lịch tuần/ })).toHaveTextContent('3')
    expect(within(todo).getByRole('button', { name: /Kiểm kho/ })).toHaveTextContent('Chưa giao')
    expect(within(todo).getByRole('button', { name: /Đổ rác/ })).toHaveTextContent('Chưa xong 28/12, giao lại')
    expect(within(todo).getByRole('button', { name: /Lau kính/ })).toHaveTextContent('trên bảng từ 26/12Việc thưởng chưa ai làm')
    expect(within(screen.getByRole('group', { name: 'Đang giao' })).getByRole('button', { name: /Giặt rèm/ })).toHaveTextContent('Đã giao 30/12')
    expect(screen.queryByText('Rửa quạt')).not.toBeInTheDocument()
    expect(screen.queryByText('Quét sàn')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Trang trí' })).toHaveTextContent('Trên bảng tới 30/12')
    expect(screen.getByRole('group', { name: 'Lau kính' })).toHaveTextContent('Chờ phân')
    await user.click(screen.getByRole('button', { name: 'Đưa Lau đèn lên bảng' }))
    expect(await screen.findByText('Đã đưa "Lau đèn" lên bảng nhiệm vụ.')).toBeInTheDocument()
    expect(posted).toHaveBeenCalled()
    await user.click(within(todo).getByRole('button', { name: /Lau kính/ }))
    await user.click(screen.getByRole('button', { name: 'Đặt "Lau kính" vào Ca khuya thứ 4 30/12' }))
    const dlg = within(screen.getByRole('dialog', { name: 'Giao cho ai?' }))
    await user.click(dlg.getByRole('radio', { name: 'Phát' }))
    await user.click(dlg.getByRole('button', { name: 'Giao việc' }))
    await waitFor(() => expect(moved).toEqual({ date: '2026-12-30', shiftTemplateId: 'k1', userIds: ['u2'] }))
    await user.click(screen.getByRole('tab', { name: 'Danh sách nhiệm vụ' }))
    expect(within(screen.getByRole('table', { name: 'Nhiệm vụ mặc định' })).getByRole('row', { name: /Quét sàn/ })).toHaveTextContent('Mọi ca')
    expect(within(screen.getByRole('table', { name: 'Nhiệm vụ quản lý giao' })).getByRole('row', { name: /Rửa quạt/ })).toHaveTextContent('Đã xong 22/12')
    await user.click(screen.getByRole('button', { name: 'Giao lại Rửa quạt' }))
    expect(await screen.findByRole('button', { name: 'Đặt "Rửa quạt" vào Ca khuya thứ 6 01/01' })).toBeInTheDocument()
  })

  it('ô chưa có người thực hiện và việc mặc định xem trước', async () => {
    const at = (date: string) => ({ mandatory: true, planned: false, place: { date, shiftTemplateId: 'k1' } })
    wk = weekOf([weekTask({ id: 'a', name: 'Đổ rác', nobody: true, ...at('2026-12-29') }), weekTask({ id: 'b', name: 'Đổ rác', preview: true, ...at('2026-12-30') }), weekTask({ id: 'c', name: 'Đổ rác', preview: true, nobody: true, ...at('2026-12-31') })])
    render(<TaskBoard user={BOSS} {...props} />)
    const grid = await screen.findByRole('table', { name: 'Lịch tuần nhiệm vụ' })
    expect(within(grid).getAllByRole('button').map((b) => [b.dataset.state, b.textContent])).toEqual([['empty', expect.stringContaining('Chưa có người thực hiện')], ['next', expect.stringContaining('Tự chia trong ngày')], ['empty', expect.stringContaining('Chưa có người thực hiện')]])
    const user = userEvent.setup()
    await user.click(within(grid).getAllByRole('button')[2])
    const dlg = within(screen.getByRole('dialog', { name: 'Đổ rác' }))
    expect(dlg.getByText(/Ca này chưa có ai trong lịch làm/)).toBeInTheDocument()
    expect(dlg.queryByRole('button', { name: /Bỏ khỏi lịch|Giao việc/ })).not.toBeInTheDocument()
  })

  it('lịch tuần tô màu ô: đã hoàn thành, đang làm, chưa hoàn thành, chưa tới lượt; có chú thích kèm số lượng', async () => {
    const who = [{ id: 'u1', fullName: 'Mai', status: 'TAKEN', assigned: false, auto: true, percent: null, amount: null, excuseReason: null, reportedAt: null, note: null, mine: false }]
    const at = (date: string) => ({ mandatory: true, place: { date, shiftTemplateId: 'k1' } })
    bd = board()
    wk = weekOf([
      weekTask({ id: 'a', name: 'Xong', status: 'DONE', takers: who, left: 0, ...at('2026-12-28') }),
      weekTask({ id: 'b', name: 'Bỏ lỡ', status: 'MISSED', ...at('2026-12-28') }),
      weekTask({ id: 'c', name: 'Dở dang', takers: who, ...at('2026-12-28') }),
      weekTask({ id: 'd', name: 'Báo rồi', takers: [{ ...who[0], status: 'REPORTED' }], left: 0, ...at('2026-12-29') }),
      weekTask({ id: 'e', name: 'Ngày mai', takers: who, left: 0, ...at('2026-12-31') }),
    ])
    render(<TaskBoard user={BOSS} {...props} />)
    const grid = await screen.findByRole('table', { name: 'Lịch tuần nhiệm vụ' })
    const seen = within(grid).getAllByRole('button').map((b) => [b.dataset.state, b.textContent])
    expect(seen.map(([s]) => s)).toEqual(['done', 'missed', 'doing', 'doing', 'next'])
    for (const [i, text] of ['Đã hoàn thành', 'Chưa hoàn thành', 'Đang làm', 'Chờ đánh giá', 'Đã có người'].entries()) expect(seen[i][1]).toContain(text)
    expect(screen.getByRole('list', { name: 'Chú thích màu' })).toHaveTextContent(/Đã hoàn thành: 1.*Đang làm: 2.*Chưa hoàn thành: 1.*Chưa tới lượt: 1/)
  })

  it('lịch tuần ghi tên người chưa làm: hụt việc, không vào ca, được bỏ qua; làm hụt ngày khác thì kèm ngày', async () => {
    bd = board()
    const at = (date: string) => ({ place: { date, shiftTemplateId: 'k1' } })
    const miss = (id: string, fullName: string, shiftDate: string, state = 'MISSED') => ({ id, fullName, state, shiftName: 'Ca sáng', shiftDate, reason: null, mine: false })
    wk = weekOf([
      weekTask({ id: 'a', name: 'Đổ rác', mandatory: true, status: 'MISSED', misses: [miss('u1', 'Mai', '2026-12-28'), miss('u3', 'Huy', '2026-12-28', 'EXCUSED')], dropped: [{ id: 'u2', fullName: 'Phát', shiftName: 'Ca sáng', shiftDate: '2026-12-28', absent: true }], ...at('2026-12-28') }),
      weekTask({ id: 'b', name: 'Quét sân', mandatory: true, status: 'MISSED', ...at('2026-12-28') }),
      weekTask({ id: 'c', name: 'Lau quạt', mandatory: true, status: 'DONE', left: 0, misses: [miss('u1', 'Mai', '2026-12-28')], ...at('2026-12-29') }),
    ])
    render(<TaskBoard user={BOSS} {...props} />)
    const grid = await screen.findByRole('table', { name: 'Lịch tuần nhiệm vụ' })
    const card = (name: RegExp) => within(grid).getByRole('button', { name })
    expect(card(/Đổ rác/)).toHaveTextContent(/Mai chưa làm.*Huy được bỏ qua.*Phát không vào ca/)
    expect(card(/Quét sân/)).toHaveTextContent('Không có người thực hiện')
    expect(card(/Lau quạt/)).toHaveTextContent('Mai chưa làm 28/12')
  })

  it('cài đặt chia việc + chỉ tiêu tháng', async () => {
    let body: unknown
    server.use(
      http.put('/api/v1/tasks/settings', async ({ request }) => ((body = await request.json()), ok(bd))),
      http.get('/api/v1/tasks/stats', () => ok({ month: '2026-12', nobody: 2, shifts: [{ name: 'Ca sáng', done: 3, missed: 1, excused: 0 }], rows: [{ id: 'u1', fullName: 'Mai', done: 3, missed: 1, excused: 0, extra: 2, rate: 70, bonus: 15000 }], items: [
        { taskId: 't1', userId: 'u1', date: '2026-12-08', name: 'Lau kính', shiftName: 'Ca sáng', mandatory: true, state: 'DONE', percent: 90 },
        { taskId: 't2', userId: 'u1', date: '2026-12-15', name: 'Đổ rác', shiftName: 'Ca sáng', mandatory: true, state: 'MISSED', percent: null },
        { taskId: 't3', userId: null, date: '2026-12-15', name: 'Quét sân', shiftName: null, mandatory: true, state: 'MISSED', percent: null },
      ] })),
    )
    render(<TaskBoard user={BOSS} {...props} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('tab', { name: 'Kết quả tháng' }))
    const stats = await screen.findByRole('region', { name: 'Chỉ tiêu tháng' })
    const grid = await within(stats).findByRole('table', { name: 'Bảng kết quả nhiệm vụ' })
    expect(within(grid).getByRole('rowheader', { name: /^Mai/ })).toHaveTextContent('Mai70%3 bắt buộc · 2 tự nguyện1 chưa làm+15.000đ')
    await user.click(within(stats).getByRole('button', { name: /^07\/12 – 13\/12.*1 kết quả$/ }))
    expect(within(grid).getByRole('list', { name: 'Mai thứ 3 08/12' })).toHaveTextContent('Lau kínhBắt buộc · Ca sáng90%')
    await user.click(within(stats).getByRole('button', { name: /^14\/12 – 20\/12.*2 kết quả$/ }))
    expect(within(grid).getByRole('list', { name: 'Mai thứ 3 15/12' })).toHaveTextContent('Chưa làm')
    expect(within(grid).getByRole('list', { name: 'Hết hạn chưa xong thứ 3 15/12' })).toHaveTextContent('Quét sân')
    expect(stats).toHaveTextContent('Ca sáng: 3 đã làm, 1 chưa làm')
    await user.click(screen.getByRole('button', { name: 'Cài đặt chia việc' }))
    const dlg = within(screen.getByRole('dialog', { name: 'Cài đặt chia việc' }))
    await user.click(dlg.getByRole('button', { name: 'Bớt 1 việc' }))
    await user.click(dlg.getByRole('button', { name: 'Thêm 1 ngày' }))
    await user.click(dlg.getByLabelText('Phát'))
    await user.click(dlg.getByRole('button', { name: 'Lưu cài đặt' }))
    expect(await screen.findByText('Đã lưu cài đặt chia việc.')).toBeInTheDocument()
    expect(body).toEqual({ maxPerDay: 2, excludedIds: ['u2'], boardDays: 4 })
  })

  it('thông báo mở đúng màn; chỉ quản lý mở được Quản lý nhiệm vụ', () => {
    expect(adminNotificationTarget({ type: 'APPROVAL', referenceType: 'TASK' }, false)).toBe('taskBoard')
    expect(adminNotificationTarget({ type: 'SYSTEM', referenceType: 'TASK' }, false)).toBe('myTasks')
    expect(staffCanOpen(STAFF, 'myTasks')).toBe(true)
    expect(staffCanOpen(STAFF, 'taskBoard')).toBe(false)
    expect(staffCanOpen({ ...STAFF, canManageShifts: true }, 'taskBoard')).toBe(true)
    expect(staffCanOpen({ staffType: 'COUNTER' }, 'myTasks')).toBe(false)
  })
})
