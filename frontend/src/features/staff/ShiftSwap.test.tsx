import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { adminNotificationTarget } from '../admin/adminUiUtils'
import ShiftSwap, { DoubleReview, SwapReview } from './ShiftSwap'

// Màn Đổi ca (nhân viên) + khối Duyệt đổi ca (quản lý, chủ quán)
const USER = { fullName: 'Lê Mai', role: 'STAFF', staffType: 'EMPLOYEE' as const }
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const A = { id: 's1', name: 'Ca sáng', startAt: '2026-12-30T01:00:00.000Z', endAt: '2026-12-30T09:00:00.000Z', positionName: 'Quầy' }
const B = { id: 's2', name: 'Ca tối', startAt: '2026-12-31T09:00:00.000Z', endAt: null, positionName: 'Chạy khu' }
const swap = (o: Record<string, unknown> = {}) => ({
  id: 'w1', status: 'WAITING_TARGET', reason: 'Bận việc nhà', reviewNote: null, createdAt: '2026-12-28T03:00:00.000Z', deadlineAt: '2026-12-29T16:00:00.000Z',
  requester: { id: 'u2', fullName: 'Võ Phát' }, target: { id: 'u1', fullName: 'Lê Mai' }, requesterShift: B, targetShift: A, myRole: 'TARGET', ...o,
})
let list: unknown[]
let waiting: boolean

beforeEach(() => {
  list = []
  waiting = false
  server.use(
    http.get('/api/v1/roster/swaps', () => ok(list)),
    http.get('/api/v1/roster/swaps/options', ({ request }) =>
      ok({ mine: [{ ...A, waiting }], candidates: new URL(request.url).searchParams.get('shiftId') ? [{ user: { id: 'u2', fullName: 'Võ Phát' }, shift: B }] : [] }),
    ),
    http.get('/api/v1/notifications', () => HttpResponse.json({ success: true, data: [], meta: { page: 1, limit: 5, total: 0, unread: 0 } })),
  )
})
const renderPage = () => {
  render(<ShiftSwap user={USER} onNavigate={vi.fn()} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Màn Đổi ca', () => {
  it('chọn ca của mình → chọn ca đồng nghiệp → gửi; ca đang chờ không gửi lại được', async () => {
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
    expect(screen.getByRole('note')).toHaveTextContent('trước giờ vào ca ít nhất 9 tiếng')
    await user.click(await screen.findByRole('button', { name: 'Đổi Ca sáng Thứ 4 30/12' }))
    const dlg = screen.getByRole('dialog', { name: 'Chọn ca muốn đổi' })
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
    expect(await screen.findByText('Đang có yêu cầu chờ')).toBeInTheDocument()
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

  it('quá hạn → ghi rõ lịch giữ nguyên, không còn nút', async () => {
    list = [swap({ status: 'EXPIRED' })]
    renderPage()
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
    const row = await screen.findByRole('listitem', { name: 'Võ Phát đổi ca với Lê Mai' })
    expect(row).toHaveTextContent('Duyệt trước 23:00 29/12')
    await user.click(within(row).getByRole('button', { name: /Duyệt đổi ca/ }))
    expect(await within(row).findByRole('alert')).toHaveTextContent('đã thay đổi')
    expect(onChanged).not.toHaveBeenCalled()
    await user.click(within(row).getByRole('button', { name: /Duyệt đổi ca/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đổi ca giữa Võ Phát và Lê Mai.')
    expect(onChanged).toHaveBeenCalledOnce()
  })

  it('từ chối cần lý do; có tên trong lượt đổi → không có nút duyệt', async () => {
    let note: unknown
    server.use(
      http.get('/api/v1/roster/swaps/review', () => ok([review(), review({ id: 'w2', myRole: 'TARGET', requester: { id: 'u3', fullName: 'Trần Lan' } })])),
      http.post('/api/v1/roster/swaps/w1/reject', async ({ request }) => ((note = await request.json()), ok([]))),
    )
    render(<SwapReview onLogout={vi.fn()} />)
    const user = userEvent.setup()
    const mine = await screen.findByRole('listitem', { name: 'Trần Lan đổi ca với Lê Mai' })
    expect(within(mine).queryByRole('button')).not.toBeInTheDocument()
    const row = screen.getByRole('listitem', { name: 'Võ Phát đổi ca với Lê Mai' })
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
    expect(await screen.findByRole('note')).toHaveTextContent('Đổi xong Võ Phát sẽ làm 2 ca trong thứ 4 30/12')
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
    const mai = await screen.findByRole('listitem', { name: 'Lê Mai xin làm 2 ca' })
    expect(mai).toHaveTextContent('Đã có trong ngàyCa tối · Thứ 2 28/12')
    expect(mai).toHaveTextContent('Xin làm thêmCa sáng · Thứ 2 28/12')
    expect(mai).toHaveTextContent('Lý do: Cần thêm giờ')
    expect(within(screen.getByRole('listitem', { name: 'Nguyễn Quân xin làm 2 ca' })).queryByRole('button')).not.toBeInTheDocument()
    const phat = screen.getByRole('listitem', { name: 'Võ Phát xin làm 2 ca' })
    expect(within(phat).getByRole('button', { name: /Duyệt làm 2 ca/ })).toBeDisabled()
    await user.click(within(mai).getByRole('button', { name: /Duyệt làm 2 ca/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt Lê Mai làm thêm Ca sáng thứ 2 28/12.')
    expect(onChanged).toHaveBeenCalledOnce()
    await user.click(within(phat).getByRole('button', { name: 'Từ chối' }))
    await user.type(within(phat).getByLabelText('Lý do từ chối'), 'Đủ người')
    await user.click(within(phat).getByRole('button', { name: 'Xác nhận từ chối' }))
    await waitFor(() => expect(note).toEqual({ note: 'Đủ người' }))
  })

  it('bấm thông báo đổi ca: quản lý → Xếp lịch tuần, nhân viên → Đổi ca', () => {
    expect(adminNotificationTarget({ type: 'APPROVAL', referenceType: 'SHIFT_SWAP' }, false)).toBe('rosterWeek')
    expect(adminNotificationTarget({ type: 'SYSTEM', referenceType: 'SHIFT_SWAP' }, false)).toBe('shiftSwap')
  })
})
