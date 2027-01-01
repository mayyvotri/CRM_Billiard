import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignupWeek } from '../../api/roster'
import { server } from '../../test/setup'
import ShiftSignup from './ShiftSignup'

// Màn Đăng ký lịch tuần này (lịch tuần – Đợt 3)
const USER = { fullName: 'Lê Mai', role: 'STAFF', staffType: 'EMPLOYEE' as const }
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const fail = (status: number, code: string, message: string, reason?: string) =>
  HttpResponse.json({ success: false, error: { code, message, details: reason ? [{ reason }] : [] } }, { status })

const week = (over: Partial<SignupWeek> = {}): SignupWeek => ({
  weekStart: '2026-12-28',
  weekEnd: '2027-01-03',
  status: 'OPEN',
  mine: { count: 0, minutes: 0, untilCloseCount: 0 },
  days: [
    {
      date: '2026-12-28',
      weekday: 1,
      shifts: [
        {
          id: 's1', templateId: 'k1', name: 'Ca tối', startAt: '2026-12-28T09:00:00.000Z', endAt: '2026-12-28T16:00:00.000Z', untilClose: false, myPositionId: null,
          slots: [
            { positionId: 'p1', positionName: 'Quầy', count: 1, left: 0, taken: [{ id: 'u2', fullName: 'Võ Phát', mine: false }] },
            { positionId: 'p2', positionName: 'Chạy khu', count: 3, left: 3, taken: [] },
          ],
        },
        { id: 's2', name: 'Ca khuya', startAt: '2026-12-28T15:00:00.000Z', endAt: null, untilClose: true, myPositionId: null, slots: [{ positionId: 'p1', positionName: 'Quầy', count: 1, left: 1, taken: [] }] },
      ],
    },
    ...['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'].map((date, i) => ({ date, weekday: i + 2, shifts: [] })),
  ],
  ...over,
})
let current: SignupWeek

beforeEach(() => {
  const areaTask = { id: 'a1', name: 'Lau bàn', reward: 0, date: '2026-12-28', shiftTemplateId: 'k1', positionIds: ['p2'] }
  current = week({ areaTasks: [areaTask, { ...areaTask, id: 'a2', name: 'Đổ rác', reward: 5000 }, { ...areaTask, id: 'a3', name: 'Kiểm két', positionIds: ['p1'] }] })
  server.use(http.get('/api/v1/roster/signup', () => ok(current)))
})

const renderPage = () => {
  render(<ShiftSignup user={USER} onNavigate={vi.fn()} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Đăng ký lịch tuần này', () => {
  it('bảng tuần: 7 thứ trên 1 hàng, mỗi ca 1 hàng, mỗi chỗ 1 ô; ô có người ghi tên + vị trí + giờ, ô trống là nút +', async () => {
    renderPage()
    const table = await screen.findByRole('table', { name: 'Bảng đăng ký lịch tuần' })
    expect(screen.getByRole('note')).toHaveTextContent('Đăng ký xong có 10 phút để đổi ý')
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Ca', 'Thứ 228/12', 'Thứ 329/12', 'Thứ 430/12', 'Thứ 531/12', 'Thứ 601/01', 'Thứ 702/01', 'Chủ nhật03/01'])
    expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Ca tối16:00 – 23:00', 'Ca khuya22:00 – hết khách'])
    const toi = within(table).getByRole('list', { name: 'Ca tối thứ 2 28/12' })
    const boxes = within(toi).getAllByRole('listitem')
    expect(boxes).toHaveLength(4) // 1 Quầy + 3 Chạy khu
    expect(boxes[0]).toHaveTextContent('Võ PhátQuầy16:00 – 23:00')
    expect(within(toi).getAllByRole('button', { name: /^Đăng ký Chạy khu/ })).toHaveLength(3)
  })

  it('chuyển sang tuần sau → tải đúng tuần, đăng ký xong vẫn ở tuần đó', async () => {
    const asked: (string | null)[] = []
    const weeks: SignupWeek['weeks'] = [{ weekStart: '2026-12-28', weekEnd: '2027-01-03', status: 'CLOSED' }, { weekStart: '2027-01-04', weekEnd: '2027-01-10', status: 'OPEN' }]
    const next = week({ weeks, weekStart: '2027-01-04', weekEnd: '2027-01-10' })
    next.days = next.days.map((d, i) => ({ ...d, date: `2027-01-${String(i + 4).padStart(2, '0')}` }))
    server.use(
      http.get('/api/v1/roster/signup', ({ request }) => {
        const w = new URL(request.url).searchParams.get('weekStart')
        asked.push(w)
        return ok(w === '2027-01-04' ? next : week({ weeks, status: 'CLOSED' }))
      }),
      http.post('/api/v1/roster/signup', () => ok(next, 201)),
    )
    const user = renderPage()
    expect(await screen.findByRole('button', { name: /Tuần này 28\/12 – 03\/01.*đã khoá/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Tuần sau 04\/01 – 10\/01.*đang mở/ }))
    await user.click(await screen.findByRole('button', { name: 'Đăng ký Chạy khu – Ca tối thứ 2 04/01 (chỗ 1)' }))
    await user.click(screen.getByRole('button', { name: 'Xác nhận làm ca' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đăng ký Chạy khu – Ca tối thứ 2 04/01')
    expect(asked).toEqual([null, '2027-01-04'])
    expect(screen.getByRole('button', { name: /^Đăng ký Chạy khu – Ca tối thứ 2 04\/01 \(chỗ 1/ })).toBeInTheDocument()
  })

  it('bấm + → xác nhận mới gửi; ô của mình có nút huỷ đếm ngược 10 phút; huỷ → gửi DELETE', async () => {
    let body: unknown
    let deleted = ''
    const signed = week({ mine: { count: 1, minutes: 420, untilCloseCount: 0 } })
    signed.days[0].shifts[0] = { ...signed.days[0].shifts[0], myPositionId: 'p2', slots: [signed.days[0].shifts[0].slots[0], { positionId: 'p2', positionName: 'Chạy khu', count: 3, left: 2, taken: [{ id: 'me', fullName: 'Lê Mai', mine: true, source: 'SIGNUP', changeLeftMs: 600_000 }] }] }
    server.use(
      http.post('/api/v1/roster/signup', async ({ request }) => {
        body = await request.json()
        return ok(signed, 201)
      }),
      http.delete('/api/v1/roster/signup/:id', ({ params }) => {
        deleted = String(params.id)
        return ok(week())
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Đăng ký Chạy khu – Ca tối thứ 2 28/12 (chỗ 1)' }))
    const dlg = screen.getByRole('dialog', { name: 'Làm ca này?' })
    expect(dlg).toHaveTextContent('Chạy khu – Ca tối thứ 2 28/12 (16:00 – 23:00)')
    // Báo trước việc gắn với khu mình chọn, không lẫn việc khu khác
    expect(within(dlg).getByRole('note')).toHaveTextContent('Việc bắt buộc của khu nàyLau bàn, Đổ rác (+5.000đ)')
    expect(body).toBeUndefined()
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận làm ca' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đăng ký Chạy khu – Ca tối thứ 2 28/12')
    expect(body).toEqual({ shiftId: 's1', positionId: 'p2' })
    expect(screen.getByLabelText('Lịch đã đăng ký')).toHaveTextContent('Bạn đã đăng ký 1 ca · 7h')
    // Đã có chỗ trong ca → các ô trống khác của ca đó không bấm được
    expect(screen.getByRole('button', { name: 'Đăng ký Chạy khu – Ca tối thứ 2 28/12 (chỗ 1)' })).toBeDisabled()
    const cancel = screen.getByRole('button', { name: 'Huỷ Ca tối thứ 2 28/12' })
    expect(cancel).toHaveTextContent(/còn (10:00|9:5\d)/)
    await user.click(cancel)
    await waitFor(() => expect(deleted).toBe('s1'))
  })

  it('ca thứ 2 trong ngày → hỏi gửi quản lý duyệt (kèm lý do); chờ duyệt thì hiện ở trên, rút lại được', async () => {
    let body: unknown
    let deleted = ''
    const sang = { id: 's0', name: 'Ca sáng', startAt: '2026-12-28T01:00:00.000Z', endAt: '2026-12-28T09:00:00.000Z', untilClose: false, myPositionId: null, slots: [{ positionId: 'p2', positionName: 'Chạy khu', count: 1, left: 1, taken: [] }] }
    current.days[0].shifts = [sang, { ...current.days[0].shifts[0], myPositionId: 'p2' }]
    const sent = structuredClone(current)
    sent.days[0].shifts[0].myRequestPositionId = 'p2'
    server.use(
      http.post('/api/v1/roster/signup', async ({ request }) => ((body = await request.json()), ok(sent, 201))),
      http.delete('/api/v1/roster/signup/:id', ({ params }) => ((deleted = String(params.id)), ok(current))),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Đăng ký Chạy khu – Ca sáng thứ 2 28/12' }))
    const dlg = screen.getByRole('dialog', { name: 'Xin làm 2 ca trong ngày?' })
    expect(dlg).toHaveTextContent('Bạn đã có Ca tối thứ 2 28/12')
    await user.type(within(dlg).getByLabelText(/Lý do/), 'Cần thêm giờ')
    await user.click(within(dlg).getByRole('button', { name: 'Gửi quản lý duyệt' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã gửi quản lý duyệt')
    expect(body).toEqual({ shiftId: 's0', positionId: 'p2', requestDouble: true, reason: 'Cần thêm giờ' })
    expect(screen.getByRole('button', { name: 'Đăng ký Chạy khu – Ca sáng thứ 2 28/12' })).toBeDisabled()
    const box = screen.getByRole('region', { name: 'Chờ duyệt làm 2 ca' })
    expect(box).toHaveTextContent('Ca sáng thứ 2 28/12 · 08:00 – 16:00 · Chạy khu')
    await user.click(within(box).getByRole('button', { name: 'Rút lại Ca sáng thứ 2 28/12' }))
    await waitFor(() => expect(deleted).toBe('s0'))
  })

  it('máy chủ báo đã có ca khác trong ngày (ca xếp tay không có trên bảng) → chuyển sang hỏi gửi duyệt', async () => {
    const bodies: unknown[] = []
    server.use(
      http.post('/api/v1/roster/signup', async ({ request }) => {
        bodies.push(await request.json())
        return bodies.length === 1 ? fail(409, 'INVALID_STATE', 'Bạn đã có Ca phụ', 'DOUBLE_SHIFT') : ok(current, 201)
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Đăng ký Quầy – Ca khuya thứ 2 28/12' }))
    await user.click(screen.getByRole('button', { name: 'Xác nhận làm ca' }))
    await user.click(await screen.findByRole('button', { name: 'Gửi quản lý duyệt' }))
    await waitFor(() => expect(bodies[1]).toEqual({ shiftId: 's2', positionId: 'p1', requestDouble: true }))
  })

  it('hết 10 phút → nút huỷ tự mất, ghi "Ca của bạn"', async () => {
    current.days[0].shifts[1] = { ...current.days[0].shifts[1], myPositionId: 'p1', slots: [{ positionId: 'p1', positionName: 'Quầy', count: 1, left: 0, taken: [{ id: 'me', fullName: 'Lê Mai', mine: true, source: 'SIGNUP', changeLeftMs: 900 }] }] }
    renderPage()
    expect(await screen.findByRole('button', { name: /^Huỷ Ca khuya/ })).toBeInTheDocument()
    expect(await screen.findByText('Ca của bạn', {}, { timeout: 3000 })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Huỷ Ca khuya/ })).not.toBeInTheDocument()
  })

  it('chỗ vừa hết / trùng giờ → hiện lý do từ máy chủ rồi tải lại', async () => {
    let loads = 0
    server.use(
      http.get('/api/v1/roster/signup', () => ((loads += 1), ok(current))),
      http.post('/api/v1/roster/signup', () => fail(409, 'INVALID_STATE', 'Trùng giờ với ca bạn đã đăng ký: Ca tối thứ 2 28/12', 'SHIFT_OVERLAP')),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Đăng ký Quầy – Ca khuya thứ 2 28/12' }))
    await user.click(screen.getByRole('button', { name: 'Xác nhận làm ca' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Trùng giờ với ca bạn đã đăng ký')
    await waitFor(() => expect(loads).toBe(2))
  })

  it('quán chưa nhập số người → vẫn vẽ khung bảng theo ca mẫu, nói rõ lý do; quản lý có nút mở Thiết lập ca', async () => {
    const templates = [{ id: 't1', name: 'Ca sáng', startTime: '08:00', endTime: '16:00' }, { id: 't2', name: 'Ca khuya', startTime: '22:00', endTime: null }]
    current = week({ templates, days: week().days.map((d) => ({ ...d, shifts: [] })) })
    const onNavigate = vi.fn()
    render(<ShiftSignup user={{ ...USER, canManageShifts: true }} onNavigate={onNavigate} onLogout={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Quán chưa nhập số người')
    expect(screen.getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Ca sáng08:00 – 16:00', 'Ca khuya22:00 – hết khách'])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Mở Thiết lập ca' }))
    expect(onNavigate).toHaveBeenCalledWith('rosterSetup')
  })

  it('quản lý chưa mở → nói rõ, không có lưới', async () => {
    current = week({ status: 'NOT_OPEN', days: [] })
    renderPage()
    expect(await screen.findByRole('note')).toHaveTextContent('Quản lý chưa mở đăng ký')
    expect(screen.queryByLabelText('Lịch đã đăng ký')).not.toBeInTheDocument()
  })

  it('quản lý đã khoá → xem được, không có nút đăng ký / huỷ; ca của mình ghi "Ca của bạn"', async () => {
    current = week({ status: 'CLOSED' })
    current.days[0].shifts[1] = { ...current.days[0].shifts[1], myPositionId: 'p1', slots: [{ positionId: 'p1', positionName: 'Quầy', count: 1, left: 0, taken: [{ id: 'me', fullName: 'Lê Mai', mine: true }] }] }
    renderPage()
    expect(await screen.findByRole('note')).toHaveTextContent('Đã khoá đăng ký')
    expect(screen.getByRole('list', { name: 'Ca khuya thứ 2 28/12' })).toHaveTextContent('Ca của bạn')
    for (const b of screen.getAllByRole('button', { name: /^Đăng ký Chạy khu/ })) expect(b).toBeDisabled()
    expect(screen.queryByRole('button', { name: /^Huỷ/ })).not.toBeInTheDocument()
  })

  it('ca đã bắt đầu → không bấm đăng ký được, ca sau vẫn được', async () => {
    current.days[0].shifts[0] = { ...current.days[0].shifts[0], started: true }
    renderPage()
    for (const b of await screen.findAllByRole('button', { name: /^Đăng ký Chạy khu – Ca tối/ })) expect(b).toBeDisabled()
    expect(screen.getByRole('button', { name: /^Đăng ký Quầy – Ca khuya/ })).toBeEnabled()
  })

  it('ca trống do khoá tài khoản → nhận được kể cả khi đã khoá đăng ký', async () => {
    const shift = { ...week().days[0].shifts[0], id: 'v1', date: '2026-12-24', slots: [{ positionId: 'p1', positionName: 'Quầy', count: 1, left: 1, taken: [] }] }
    current = week({ status: 'CLOSED', vacancies: [shift] })
    let sent: unknown
    server.use(http.post('/api/v1/roster/signup', async ({ request }) => { sent = await request.json(); return ok(week({ status: 'CLOSED', vacancies: [] }), 201) }))
    renderPage()
    const box = await screen.findByRole('region', { name: 'Ca trống cần người' })
    const user = userEvent.setup()
    await user.click(within(box).getByRole('button', { name: /^Nhận Quầy – Ca tối/ }))
    expect(screen.getByRole('dialog')).toHaveTextContent('cần đổi phải báo quản lý')
    await user.click(screen.getByRole('button', { name: 'Xác nhận làm ca' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đăng ký Quầy')
    expect(sent).toEqual({ shiftId: 'v1', positionId: 'p1' })
    expect(screen.queryByRole('region', { name: 'Ca trống cần người' })).not.toBeInTheDocument()
  })

  it('menu tài khoản có "Đổi mật khẩu" → mở hộp thoại', async () => {
    renderPage()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Tài khoản Lê Mai' }))
    await user.click(screen.getByRole('menuitem', { name: /Đổi mật khẩu/ }))
    expect(await screen.findByRole('dialog', { name: /mật khẩu/i })).toBeInTheDocument()
  })

  it('menu nhân viên có "Đăng ký lịch"', async () => {
    renderPage()
    await screen.findByRole('table', { name: 'Bảng đăng ký lịch tuần' })
    expect(screen.getAllByRole('button', { name: /Đăng ký lịch/ }).length).toBeGreaterThan(0)
  })
})
