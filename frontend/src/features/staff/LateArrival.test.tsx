import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { adminNotificationTarget } from '../admin/adminUiUtils'
import { LatePanel, LateReview } from './LateArrival'

// Xin đến trễ: khối của nhân viên + khối quản lý xếp người ở lại
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const DAY = 86_400_000
// Ca tối 16:00 – 23:00 giờ VN, 3 ngày nữa
const base = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10)
const SHIFT = { id: 's1', name: 'Ca tối', startAt: `${base}T09:00:00.000Z`, endAt: `${base}T16:00:00.000Z`, positionName: 'Quầy' }
const late = (o: Record<string, unknown> = {}) => ({
  id: 'l1', status: 'APPROVED', user: { id: 'u1', fullName: 'An' }, shift: SHIFT, arriveAt: `${base}T10:00:00.000Z`, lateMinutes: 60, urgent: false, reason: 'Đưa con đi khám',
  cover: null, escalated: false, escalateNote: null, settled: false, settleNote: null, reviewNote: null, arrivedAt: null, createdAt: new Date().toISOString(), mine: false, ...o,
})
let mine: { shifts: unknown[]; items: unknown[]; support: unknown[]; rules: { noticeHours: number; maxMinutes: number } }

beforeEach(() => {
  mine = { shifts: [SHIFT], items: [], support: [], rules: { noticeHours: 6, maxMinutes: 120 } }
  server.use(http.get('/api/v1/roster/late', () => ok(mine)))
})

describe('Nhân viên xin đến trễ', () => {
  it('chọn giờ + lý do → gửi đúng giờ VN; tối đa 2 tiếng có phép ngay, hơn 2 tiếng báo phải chờ duyệt', async () => {
    let body: unknown
    server.use(http.post('/api/v1/roster/late', async ({ request }) => {
      body = await request.json()
      mine = { ...mine, shifts: [], items: [late({ mine: true })] }
      return ok(mine, 201)
    }))
    render(<LatePanel onLogout={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Gửi đơn' }))
    const dlg = screen.getByRole('dialog', { name: 'Xin đến trễ' })
    const send = within(dlg).getByRole('button', { name: 'Gửi đơn' })
    const time = within(dlg).getByLabelText('Giờ bạn sẽ đến')
    await user.click(send)
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Chọn giờ đến sau 16:00 hơn 5 phút')
    await user.type(time, '18:30')
    expect(within(dlg).getByRole('note')).toHaveTextContent('Trễ 2 tiếng 30 phút. Hơn 2 tiếng nên phải chờ quản lý duyệt.')
    await user.clear(time)
    await user.type(time, '17:00')
    expect(within(dlg).getByRole('note')).toHaveTextContent('Trễ 1 tiếng. Được tính là có phép')
    expect(within(dlg).queryByText('Báo gấp')).not.toBeInTheDocument()
    await user.click(send)
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Ghi lý do')
    await user.type(within(dlg).getByLabelText('Lý do'), 'Đưa con đi khám')
    await user.click(send)
    expect(await screen.findByText('Đã báo quản lý. Bạn được đến lúc 17:00.')).toBeInTheDocument()
    expect(body).toEqual({ shiftId: 's1', arriveAt: `${base}T10:00:00.000Z`, reason: 'Đưa con đi khám' })
    expect(await screen.findByText('Có phép')).toBeInTheDocument()
  })

  it('còn dưới 6 tiếng → báo trước là đơn gắn nhãn "Báo gấp"', async () => {
    mine.shifts = [{ ...SHIFT, startAt: new Date(Date.now() + 5 * 3_600_000).toISOString() }]
    render(<LatePanel onLogout={vi.fn()} />)
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Gửi đơn' }))
    expect(within(screen.getByRole('dialog')).getByText('Báo gấp')).toBeInTheDocument()
  })

  it('rút đơn; người được nhờ ở lại chỉ thấy thông báo, không có nút xác nhận', async () => {
    mine = { ...mine, shifts: [], items: [late({ mine: true, cover: { id: 'u2', fullName: 'Bình' } })] }
    const cancelled = vi.fn()
    server.use(http.post('/api/v1/roster/late/l1/cancel', () => (cancelled(), (mine = { ...mine, items: [late({ mine: true, status: 'CANCELLED' })] }), ok(mine))))
    const view = render(<LatePanel onLogout={vi.fn()} />)
    expect(await screen.findByText(/ở lại hỗ trợ tới khi bạn đến/)).toHaveTextContent('Bình ở lại hỗ trợ tới khi bạn đến')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Rút đơn, đến đúng giờ' }))
    expect(await screen.findByText(/Đã rút đơn/)).toBeInTheDocument()
    expect(cancelled).toHaveBeenCalled()
    view.unmount()

    mine = { ...mine, items: [], support: [late()] }
    render(<LatePanel onLogout={vi.fn()} />)
    expect(await screen.findByRole('note')).toHaveTextContent(/Ở lại hỗ trợ .* tới 17:00.*An đến trễ \(Ca tối, Quầy\)/)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('không có ca, không có đơn → không hiện khối', async () => {
    const called = vi.fn()
    server.use(http.get('/api/v1/roster/late', () => (called(), ok({ ...mine, shifts: [] }))))
    const { container } = render(<LatePanel onLogout={vi.fn()} />)
    await waitFor(() => expect(called).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})

describe('Quản lý xử lý đơn xin đến trễ', () => {
  const BINH = { user: { id: 'u2', fullName: 'Bình' }, shift: { ...SHIFT, id: 's0', name: 'Ca sáng' }, samePosition: true }
  let items: unknown[]
  const setup = (list: unknown[], onPending = vi.fn()) => {
    items = list
    server.use(http.get('/api/v1/roster/late/review', () => ok(items)))
    render(<LateReview onLogout={vi.fn()} onPending={onPending} />)
    return { user: userEvent.setup(), onPending }
  }

  it('chọn người cùng vị trí → báo ở lại; sau đó vẫn đổi được', async () => {
    let body: unknown
    const { user, onPending } = setup([late({ urgent: true, candidates: [BINH] })])
    server.use(http.post('/api/v1/roster/late/l1/cover', async ({ request }) => {
      body = await request.json()
      items = [late({ cover: BINH.user, candidates: [BINH] })]
      return ok(items)
    }))
    // Card chỉ có thông tin chung; lý do và nút xử lý ở trong chi tiết
    const card = await screen.findByRole('button', { name: 'Xem đơn của An' })
    expect(card).toHaveTextContent('Đến lúc 17:00 · trễ 1 tiếng')
    expect(card).toHaveTextContent('Ca tối')
    expect(card).toHaveTextContent('Báo gấp')
    expect(card).toHaveTextContent('Cần xếp người')
    expect(screen.queryByText(/Đưa con đi khám/)).not.toBeInTheDocument()
    await user.click(card)
    const row = screen.getByRole('dialog', { name: 'An xin đến trễ' })
    expect(row).toHaveTextContent('Lý do: Đưa con đi khám')
    await waitFor(() => expect(onPending).toHaveBeenLastCalledWith(1))
    await user.click(within(row).getByRole('button', { name: 'Báo ở lại' }))
    expect(within(row).getByRole('alert')).toHaveTextContent('Chọn người ở lại')
    await user.selectOptions(within(row).getByLabelText('Người ở lại hỗ trợ'), 'Bình – Ca sáng, Quầy (cùng vị trí)')
    await user.click(within(row).getByRole('button', { name: 'Báo ở lại' }))
    expect(await screen.findByText('Đã báo Bình ở lại tới 17:00.')).toBeInTheDocument()
    expect(body).toEqual({ userId: 'u2', shiftId: 's0' })
    expect(await screen.findByText('Đã sắp xếp')).toBeInTheDocument()
    await waitFor(() => expect(onPending).toHaveBeenLastCalledWith(0))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Xem đơn của An' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Bình ở lại tới 17:00')
    await user.click(screen.getByRole('button', { name: 'Đổi cách sắp xếp' }))
    expect(screen.getByRole('button', { name: 'Tự sắp xếp' })).toBeInTheDocument()
  })

  it('không có ai ở lại được → nhờ quản lý khác kèm ghi chú', async () => {
    let body: unknown
    const { user } = setup([late({ candidates: [] })])
    server.use(http.post('/api/v1/roster/late/l1/escalate', async ({ request }) => {
      body = await request.json()
      items = [late({ candidates: [], escalated: true, escalateNote: 'Sáng thiếu người' })]
      return ok(items)
    }))
    await user.click(await screen.findByRole('button', { name: 'Xem đơn của An' }))
    expect(await screen.findByText('Không có ai ở ca trước có thể ở lại.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Nhờ quản lý khác' }))
    await user.type(screen.getByLabelText(/Ghi chú cho quản lý khác/), 'Sáng thiếu người')
    await user.click(screen.getByRole('button', { name: 'Nhờ quản lý khác' }))
    expect(await screen.findByText('Đã báo quản lý khác và chủ quán sắp xếp.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Xem đơn của An' }))
    expect(await screen.findByText(/Ca trước không có người ở lại: Sáng thiếu người/)).toBeInTheDocument()
    expect(body).toEqual({ note: 'Sáng thiếu người' })
    expect(screen.queryByRole('button', { name: 'Nhờ quản lý khác' })).not.toBeInTheDocument()
  })

  it('hơn 2 tiếng: duyệt / từ chối phải có lý do; đơn của chính mình không có nút', async () => {
    let body: unknown
    const { user } = setup([late({ status: 'PENDING', lateMinutes: 180, candidates: [] }), late({ id: 'l2', status: 'PENDING', mine: true, user: { id: 'm1', fullName: 'Quân' }, candidates: [] })])
    server.use(http.post('/api/v1/roster/late/l1/reject', async ({ request }) => ((body = await request.json()), (items = items.slice(1)), ok(items))))
    await user.click(await screen.findByRole('button', { name: 'Xem đơn của Quân' }))
    const own = screen.getByRole('dialog', { name: 'Quân xin đến trễ' })
    expect(within(own).queryByRole('button', { name: 'Duyệt' })).not.toBeInTheDocument()
    await user.click(within(own).getByRole('button', { name: 'Đóng' }))
    await user.click(screen.getByRole('button', { name: 'Xem đơn của An' }))
    const row = screen.getByRole('dialog', { name: 'An xin đến trễ' })
    expect(within(row).getByRole('button', { name: 'Duyệt' })).toBeInTheDocument()
    await user.click(within(row).getByRole('button', { name: 'Từ chối' }))
    await user.click(within(row).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(within(row).getByRole('alert')).toHaveTextContent('Ghi lý do từ chối')
    await user.type(within(row).getByLabelText('Lý do từ chối'), 'Tối đông khách')
    await user.click(within(row).getByRole('button', { name: 'Xác nhận từ chối' }))
    expect(await screen.findByText('Đã từ chối đơn của An.')).toBeInTheDocument()
    expect(body).toEqual({ note: 'Tối đông khách' })
  })

  it('duyệt xong vẫn mở chi tiết để chọn luôn người ở lại', async () => {
    const { user } = setup([late({ status: 'PENDING', lateMinutes: 180, candidates: [] })])
    server.use(http.post('/api/v1/roster/late/l1/approve', () => ((items = [late({ lateMinutes: 180, candidates: [BINH] })]), ok(items))))
    await user.click(await screen.findByRole('button', { name: 'Xem đơn của An' }))
    await user.click(screen.getByRole('button', { name: 'Duyệt' }))
    expect(await within(screen.getByRole('dialog')).findByLabelText('Người ở lại hỗ trợ')).toBeInTheDocument()
  })

  it('bấm thông báo: quản lý → Quản lý chấm công, nhân viên → Lịch làm việc', () => {
    expect(adminNotificationTarget({ type: 'APPROVAL', referenceType: 'LATE_REQUEST' }, false)).toBe('shiftBoard')
    expect(adminNotificationTarget({ type: 'SYSTEM', referenceType: 'LATE_REQUEST' }, false)).toBe('mySchedule')
  })
})
