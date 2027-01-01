import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WeekBoard } from '../../api/roster'
import { server } from '../../test/setup'
import RosterWeek from './RosterWeek'

// Màn Xếp lịch tuần (lịch tuần – Đợt 4): chỗ trống, xếp / bỏ người, chốt lịch
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const BOSS = { fullName: 'Chủ quán', role: 'BOSS' }
const staff = [
  { id: 'u1', fullName: 'Lê Mai', employeeCode: null, position: null, isManager: false, device: null },
  { id: 'u2', fullName: 'Võ Phát', employeeCode: null, position: null, isManager: false, device: null },
  { id: 'u3', fullName: 'Đặng Huy', employeeCode: null, position: null, isManager: false, device: null },
]
const board = (over: Partial<WeekBoard> = {}): WeekBoard => ({
  weekStart: '2026-12-28',
  weekEnd: '2027-01-03',
  signupStatus: 'CLOSED',
  canSetSignup: true,
  planned: true,
  published: null,
  summary: { slots: 5, filled: 2, missing: 3 },
  days: [
    {
      date: '2026-12-28',
      weekday: 1,
      shifts: [
        {
          id: 's1', name: 'Ca tối', startAt: '2026-12-28T09:00:00.000Z', endAt: '2026-12-28T16:00:00.000Z', untilClose: false, started: false,
          slots: [
            { positionId: 'p1', positionName: 'Quầy', count: 1, left: 0, taken: [{ id: 'u1', fullName: 'Lê Mai', mine: false, source: 'SIGNUP', changeLeftMs: 300_000 }] },
            { positionId: 'p2', positionName: 'Chạy khu', count: 3, left: 3, taken: [] },
          ],
        },
        {
          id: 's2', name: 'Ca khuya', startAt: '2026-12-28T15:00:00.000Z', endAt: null, untilClose: true, started: false,
          slots: [{ positionId: 'p1', positionName: 'Quầy', count: 1, left: 0, taken: [{ id: 'u2', fullName: 'Võ Phát', mine: false, source: 'MANAGER' }] }],
        },
      ],
    },
    ...['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'].map((date, i) => ({ date, weekday: i + 2, shifts: [] })),
  ],
  ...over,
})
let current: WeekBoard
let weeks: (string | null)[]

beforeEach(() => {
  current = board()
  weeks = []
  server.use(
    http.get('/api/v1/roster/week', ({ request }) => {
      weeks.push(new URL(request.url).searchParams.get('weekStart'))
      return ok(current)
    }),
    http.get('/api/v1/attendance/staff', () => ok(staff)),
    http.get('/api/v1/roster/swaps/review', () => ok([])),
    http.get('/api/v1/roster/double-shifts', () => ok([])),
  )
})
const renderPage = (user: Record<string, unknown> = BOSS, onNavigate = vi.fn()) => {
  render(<RosterWeek user={user as never} onNavigate={onNavigate} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Xếp lịch tuần', () => {
  it('nút góc phải mở Thiết lập ca (không còn mục trong menu)', async () => {
    const onNavigate = vi.fn()
    const user = renderPage(BOSS, onNavigate)
    await user.click(await screen.findByRole('button', { name: /Thiết lập ca/ }))
    expect(onNavigate).toHaveBeenCalledWith('rosterSetup')
  })

  it('hiện tuần này, số chỗ trống, người tự đăng ký / quản lý xếp; chỗ thiếu gộp 1 nút', async () => {
    renderPage()
    expect(await screen.findByText('Còn 3 chỗ trống')).toBeInTheDocument()
    expect(screen.getByText('28/12 – 03/01')).toBeInTheDocument()
    const table = screen.getByRole('table', { name: 'Bảng lịch tuần' })
    const toi = within(table).getByRole('list', { name: 'Ca tối thứ 2 28/12' })
    const mai = within(toi).getAllByRole('listitem')[0]
    expect(mai).toHaveTextContent('Lê MaiQuầyTự đăng ký')
    expect(mai).toHaveTextContent('Còn đổi được') // mới đăng ký, còn trong 10 phút
    const khuya = within(table).getByRole('list', { name: 'Ca khuya thứ 2 28/12' })
    expect(khuya).toHaveTextContent('Võ PhátQuầyQuản lý xếp')
    expect(khuya).not.toHaveTextContent('Còn đổi được')
    expect(within(toi).getByRole('button', { name: /^Xếp người vào Chạy khu/ })).toHaveTextContent('thiếu 3')
    expect(weeks).toEqual([null]) // mặc định tuần này do máy chủ chọn
  })

  it('xếp người: người có ca khuya nối tiếp vẫn xếp được sau khi xác nhận ca thứ 2, ẩn người đã trong ca; chọn → gửi đúng ca / người / vị trí', async () => {
    let body: unknown
    server.use(
      http.post('/api/v1/roster/week/shifts/:id/staff', async ({ request, params }) => {
        body = { shift: params.id, ...((await request.json()) as object) }
        return ok(board({ summary: { slots: 5, filled: 3, missing: 2 } }), 201)
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Xếp người vào Chạy khu – Ca tối thứ 2 28/12 (thiếu 3)' }))
    const dlg = screen.getByRole('dialog', { name: 'Xếp người vào ca' })
    const list = await within(dlg).findByRole('list', { name: 'Chọn nhân viên' })
    expect(within(list).queryByText('Lê Mai')).not.toBeInTheDocument() // đã trong ca tối
    // Khuya 22:00 chỉ gối 1 tiếng cuối ca Tối: không phải trùng giờ, hỏi lại trước khi xếp ca thứ 2
    await user.click(within(list).getByRole('button', { name: 'Chọn Võ Phát' }))
    expect(within(list).getByText(/ca sau tính mức tăng ca/)).toBeInTheDocument()
    expect(body).toBeUndefined()
    await user.click(within(list).getByRole('button', { name: 'Chọn Đặng Huy' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã xếp Đặng Huy vào Chạy khu – Ca tối thứ 2 28/12')
    expect(body).toEqual({ shift: 's1', userId: 'u3', positionId: 'p2' })
    expect(screen.getByText('Còn 2 chỗ trống')).toBeInTheDocument()
  })

  it('người đã có ca trong ngày: bấm lần 2 "Xếp ca thứ 2" mới gửi, kèm allowDouble', async () => {
    let body: unknown
    current.days[0].shifts.unshift({
      id: 's0', name: 'Ca sáng', startAt: '2026-12-28T01:00:00.000Z', endAt: '2026-12-28T09:00:00.000Z', untilClose: false, started: false,
      slots: [{ positionId: 'p1', positionName: 'Quầy', count: 1, left: 1, taken: [] }],
    })
    server.use(http.post('/api/v1/roster/week/shifts/s0/staff', async ({ request }) => ((body = await request.json()), ok(board(), 201))))
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Xếp người vào Quầy – Ca sáng thứ 2 28/12 (thiếu 1)' }))
    await user.click(await screen.findByRole('button', { name: 'Chọn Lê Mai' }))
    expect(screen.getByText(/Đã có ca trong ngày này/)).toBeInTheDocument()
    expect(body).toBeUndefined()
    await user.click(screen.getByRole('button', { name: 'Xếp ca thứ 2 cho Lê Mai' }))
    await waitFor(() => expect(body).toEqual({ userId: 'u1', positionId: 'p1', allowDouble: true }))
  })

  it('bỏ người phải xác nhận rồi mới gọi DELETE', async () => {
    let deleted = ''
    server.use(http.delete('/api/v1/roster/week/shifts/:id/staff/:uid', ({ params }) => ((deleted = `${params.id}/${params.uid}`), ok(board()))))
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Bỏ Lê Mai khỏi Ca tối thứ 2 28/12' }))
    const dlg = screen.getByRole('dialog', { name: 'Bỏ người khỏi ca?' })
    expect(dlg).toHaveTextContent('Người này sẽ nhận thông báo')
    expect(deleted).toBe('')
    await user.click(within(dlg).getByRole('button', { name: 'Bỏ khỏi ca' }))
    await waitFor(() => expect(deleted).toBe('s1/u1'))
  })

  it('chốt lịch: cảnh báo còn chỗ trống, chốt xong báo số nhân viên đã nhận thông báo', async () => {
    let sent: unknown
    server.use(
      http.post('/api/v1/roster/week/publish', async ({ request }) => {
        sent = await request.json()
        return ok({ ...board({ published: { at: '2026-12-27T03:00:00.000Z', by: 'Chủ quán', count: 1 } }), notified: 2 })
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: /Chốt lịch tuần/ }))
    const dlg = screen.getByRole('dialog', { name: 'Chốt lịch tuần?' })
    expect(within(dlg).getByRole('note')).toHaveTextContent('Còn 3 chỗ trống')
    await user.click(within(dlg).getByRole('button', { name: 'Chốt và báo cho nhân viên' }))
    expect(await screen.findByRole('status')).toHaveTextContent('đã báo cho 2 nhân viên')
    expect(sent).toEqual({ weekStart: '2026-12-28' })
    expect(screen.getByRole('button', { name: /Chốt lại và báo cập nhật/ })).toBeInTheDocument()
  })

  it('lỗi từ máy chủ (vd trùng giờ ca khác) → hiện lý do, tải lại lưới', async () => {
    server.use(
      http.post('/api/v1/roster/week/shifts/:id/staff', () =>
        HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Đặng Huy đã có ca trùng giờ: Ca sáng thứ 2 28/12', details: [{ reason: 'SHIFT_OVERLAP' }] } }, { status: 409 }),
      ),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Xếp người vào Chạy khu – Ca tối thứ 2 28/12 (thiếu 3)' }))
    await user.click(await screen.findByRole('button', { name: 'Chọn Đặng Huy' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('đã có ca trùng giờ')
    await waitFor(() => expect(weeks.length).toBe(2))
  })

  it('chuyển tuần → hỏi đúng tuần; tuần đã qua: ca đã bắt đầu không có nút đổi', async () => {
    const user = renderPage()
    await screen.findByText('Còn 3 chỗ trống')
    current = board({ weekStart: '2026-12-21', weekEnd: '2026-12-27', signupStatus: 'PAST', canSetSignup: false, planned: false })
    current.days[0].shifts[0] = { ...current.days[0].shifts[0], started: true }
    await user.click(screen.getByRole('button', { name: 'Tuần trước' }))
    await waitFor(() => expect(weeks).toEqual([null, '2026-12-21']))
    expect(await screen.findByText('21/12 – 27/12')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Bỏ Lê Mai/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Chốt lịch/ })).not.toBeInTheDocument()
  })

  it('mở / khoá đăng ký: gửi đúng tuần, tuần sau cũng mở được; tuần xa hơn không có nút', async () => {
    current = board({ signupStatus: 'NOT_OPEN' })
    const sent: unknown[] = []
    server.use(
      http.put('/api/v1/roster/week/signup', async ({ request }) => {
        const body = (await request.json()) as { open: boolean }
        sent.push(body)
        current = board({ signupStatus: body.open ? 'OPEN' : 'CLOSED' })
        return ok(current)
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Mở đăng ký' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã mở đăng ký tuần 28/12 – 03/01 và báo cho nhân viên')
    await user.click(screen.getByRole('button', { name: 'Khoá đăng ký' }))
    expect(await screen.findByRole('button', { name: 'Mở đăng ký' })).toBeInTheDocument()
    expect(sent).toEqual([{ weekStart: '2026-12-28', open: true }, { weekStart: '2026-12-28', open: false }])
    current = board({ weekStart: '2027-01-04', weekEnd: '2027-01-10', signupStatus: 'NOT_OPEN' })
    await user.click(screen.getByRole('button', { name: 'Tuần sau' }))
    await screen.findByText('Tuần 04/01 – 10/01: chưa mở đăng ký')
    await user.click(screen.getByRole('button', { name: 'Mở đăng ký' }))
    await waitFor(() => expect(sent.at(-1)).toEqual({ weekStart: '2027-01-04', open: true }))
    current = board({ weekStart: '2027-01-11', weekEnd: '2027-01-17', signupStatus: 'UPCOMING', canSetSignup: false })
    await user.click(await screen.findByRole('button', { name: 'Tuần sau' }))
    await screen.findByText('11/01 – 17/01')
    expect(screen.queryByRole('button', { name: /đăng ký$/ })).not.toBeInTheDocument()
  })

  it('lọc theo ca: chỉ hiện hàng của ca đó, nút ghi số chỗ thiếu; tab Duyệt làm 2 ca và Duyệt đổi ca tách riêng, ghi số đơn', async () => {
    const shift = { id: 's9', name: 'Ca tối', startAt: '2027-01-02T09:00:00.000Z', endAt: '2027-01-02T16:00:00.000Z', untilClose: false }
    server.use(http.get('/api/v1/roster/double-shifts', () => ok([{ user: { id: 'u3', fullName: 'Đặng Huy' }, shift, sameDay: [], requestedAt: '2026-12-29T00:00:00.000Z' }])))
    const user = renderPage()
    const table = await screen.findByRole('table', { name: 'Bảng lịch tuần' })
    expect(within(table).getAllByRole('rowheader')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: /^Ca tối.*thiếu 3$/ }))
    expect(within(table).getAllByRole('rowheader').map((r) => r.textContent)).toEqual(['Ca tối16:00 – 23:00'])
    await user.click(screen.getByRole('button', { name: 'Tất cả' }))
    expect(within(table).getAllByRole('rowheader')).toHaveLength(2)
    expect(screen.queryByRole('region', { name: 'Duyệt làm 2 ca trong ngày' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('tab', { name: /^Duyệt làm 2 ca.*1$/ }))
    expect(screen.getByRole('region', { name: 'Duyệt làm 2 ca trong ngày' })).toHaveTextContent('Đặng Huy')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Duyệt đổi ca' }))
    expect(screen.getByText('Không có đơn đổi ca hay nhường ca nào chờ duyệt.')).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Duyệt làm 2 ca trong ngày' })).not.toBeInTheDocument()
  })

  it('quản lý (tài khoản nhân viên có shift.manage) mở được, menu có "Xếp lịch tuần"', async () => {
    renderPage({ fullName: 'Quản lý', role: 'STAFF', canManageShifts: true, staffType: 'EMPLOYEE' })
    expect(await screen.findByText('Còn 3 chỗ trống')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Xếp lịch tuần/ }).length).toBeGreaterThan(0)
  })
})
