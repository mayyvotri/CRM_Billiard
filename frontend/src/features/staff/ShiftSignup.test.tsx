import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignupWeek } from '../../api/roster'
import { server } from '../../test/setup'
import ShiftSignup from './ShiftSignup'

// Màn Đăng ký lịch tuần sau (lịch tuần – Đợt 3)
const USER = { fullName: 'Lê Mai', role: 'STAFF', staffType: 'EMPLOYEE' as const }
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const fail = (status: number, code: string, message: string, reason?: string) =>
  HttpResponse.json({ success: false, error: { code, message, details: reason ? [{ reason }] : [] } }, { status })

const week = (over: Partial<SignupWeek> = {}): SignupWeek => ({
  weekStart: '2026-12-28',
  weekEnd: '2027-01-03',
  opensAt: '2026-12-25T17:00:00.000Z',
  closesAt: '2026-12-26T17:00:00.000Z',
  status: 'OPEN',
  mine: { count: 0, minutes: 0, untilCloseCount: 0 },
  days: [
    {
      date: '2026-12-28',
      weekday: 1,
      shifts: [
        {
          id: 's1', name: 'Ca tối', startAt: '2026-12-28T09:00:00.000Z', endAt: '2026-12-28T16:00:00.000Z', untilClose: false, myPositionId: null,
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
  current = week()
  server.use(http.get('/api/v1/roster/signup', () => ok(current)))
})

const renderPage = () => {
  render(<ShiftSignup user={USER} onNavigate={vi.fn()} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Đăng ký lịch tuần sau', () => {
  it('thứ 7 đang mở: hiện ngày có ca, số chỗ còn, người đã đăng ký; chỗ đã đủ → "Hết chỗ"; ca khuya tới hết khách', async () => {
    renderPage()
    const mon = await screen.findByRole('region', { name: 'Thứ 2 28/12' })
    expect(screen.getByRole('note')).toHaveTextContent('Đang mở đăng ký tới hết hôm nay')
    expect(screen.queryByRole('region', { name: 'Thứ 3 29/12' })).not.toBeInTheDocument() // ngày không có ca
    const quay = within(mon).getByRole('listitem', { name: 'Ca tối – Quầy' })
    expect(quay).toHaveTextContent('đủ 1 người')
    expect(quay).toHaveTextContent('Võ Phát')
    expect(within(quay).getByRole('button', { name: 'Hết chỗ' })).toBeDisabled()
    expect(within(mon).getByRole('listitem', { name: 'Ca tối – Chạy khu' })).toHaveTextContent('còn 3/3 chỗ')
    expect(mon).toHaveTextContent('Ca khuya 22:00 – hết khách')
  })

  it('đăng ký → gửi đúng ca + vị trí, hiện "Ca của bạn"; huỷ → gửi DELETE', async () => {
    let body: unknown
    let deleted = ''
    const signed = week({ mine: { count: 1, minutes: 420, untilCloseCount: 0 } })
    signed.days[0].shifts[0] = { ...signed.days[0].shifts[0], myPositionId: 'p2', slots: [signed.days[0].shifts[0].slots[0], { positionId: 'p2', positionName: 'Chạy khu', count: 3, left: 2, taken: [{ id: 'me', fullName: 'Lê Mai', mine: true }] }] }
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
    const khu = await screen.findByRole('listitem', { name: 'Ca tối – Chạy khu' })
    await user.click(within(khu).getByRole('button', { name: 'Đăng ký' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đăng ký Chạy khu – Ca tối thứ 2 28/12')
    expect(body).toEqual({ shiftId: 's1', positionId: 'p2' })
    expect(screen.getByLabelText('Lịch đã đăng ký')).toHaveTextContent('Bạn đã đăng ký 1 ca · 7h')
    const mine = screen.getByRole('listitem', { name: 'Ca tối – Chạy khu' })
    expect(mine).toHaveTextContent('còn 2/3 chỗ')
    expect(mine).toHaveTextContent('Bạn')
    // Đã có chỗ trong ca → các chỗ khác của ca đó không còn nút đăng ký
    expect(within(screen.getByRole('listitem', { name: 'Ca tối – Quầy' })).queryByRole('button')).not.toBeInTheDocument()
    await user.click(within(mine).getByRole('button', { name: 'Huỷ' }))
    await waitFor(() => expect(deleted).toBe('s1'))
  })

  it('chỗ vừa hết / trùng giờ → hiện lý do từ máy chủ rồi tải lại', async () => {
    let loads = 0
    server.use(
      http.get('/api/v1/roster/signup', () => ((loads += 1), ok(current))),
      http.post('/api/v1/roster/signup', () => fail(409, 'INVALID_STATE', 'Trùng giờ với ca bạn đã đăng ký: Ca tối thứ 2 28/12', 'SHIFT_OVERLAP')),
    )
    const user = renderPage()
    const khuya = await screen.findByRole('listitem', { name: 'Ca khuya – Quầy' })
    await user.click(within(khuya).getByRole('button', { name: 'Đăng ký' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Trùng giờ với ca bạn đã đăng ký')
    await waitFor(() => expect(loads).toBe(2))
  })

  it('chưa tới thứ 7 → báo ngày mở, không có lưới', async () => {
    current = week({ status: 'NOT_OPEN', days: [] })
    renderPage()
    expect(await screen.findByRole('note')).toHaveTextContent('mở đăng ký vào thứ 7 26/12')
    expect(screen.queryByLabelText('Lịch đã đăng ký')).not.toBeInTheDocument()
  })

  it('chủ nhật đã khoá → xem được, không có nút đăng ký / huỷ; ca của mình ghi "Ca của bạn"', async () => {
    current = week({ status: 'CLOSED' })
    current.days[0].shifts[1] = { ...current.days[0].shifts[1], myPositionId: 'p1', slots: [{ positionId: 'p1', positionName: 'Quầy', count: 1, left: 0, taken: [{ id: 'me', fullName: 'Lê Mai', mine: true }] }] }
    renderPage()
    expect(await screen.findByRole('note')).toHaveTextContent('Đã khoá đăng ký')
    expect(screen.getByRole('listitem', { name: 'Ca khuya – Quầy' })).toHaveTextContent('Ca của bạn')
    expect(screen.queryByRole('button', { name: 'Đăng ký' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Huỷ' })).not.toBeInTheDocument()
  })

  it('menu nhân viên có "Đăng ký lịch"', async () => {
    renderPage()
    await screen.findByRole('region', { name: 'Thứ 2 28/12' })
    expect(screen.getAllByRole('button', { name: /Đăng ký lịch/ }).length).toBeGreaterThan(0)
  })
})
