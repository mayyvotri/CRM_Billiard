import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RosterSetup as Setup } from '../../api/roster'
import { server } from '../../test/setup'
import RosterSetup from './RosterSetup'

// Màn Thiết lập ca (lịch tuần – Đợt 2): vị trí, ca mẫu, định biên theo thứ
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const tpl = (x: Partial<Setup['templates'][number]>) => ({ untilClose: false, overnight: false, durationMinutes: 480, staffing: [], ...x }) as Setup['templates'][number]
let setup: Setup

beforeEach(() => {
  setup = {
    positions: [
      { id: 'p1', name: 'Quầy', sortOrder: 1 },
      { id: 'p2', name: 'Chạy khu', sortOrder: 2 },
    ],
    templates: [
      tpl({ id: 't1', name: 'Ca sáng', startTime: '08:00', endTime: '16:00' }),
      tpl({ id: 't2', name: 'Ca tối', startTime: '16:00', endTime: '23:00', durationMinutes: 420, staffing: [{ weekday: 1, positionId: 'p1', count: 1 }, { weekday: 1, positionId: 'p2', count: 3 }] }),
      tpl({ id: 't3', name: 'Ca khuya', startTime: '22:00', endTime: null, untilClose: true, durationMinutes: null }),
    ],
    limits: { positions: 20, templates: 10 },
  }
  server.use(
    http.get('/api/v1/roster/setup', () => ok(setup)),
    http.get('/api/v1/notifications', () => HttpResponse.json({ success: true, data: [], meta: { page: 1, limit: 5, total: 0, unread: 0 } })),
  )
})

function renderPage(user = { fullName: 'Chủ quán', role: 'BOSS' }, onNavigate = vi.fn()) {
  render(<RosterSetup user={user} onNavigate={onNavigate} onLogout={vi.fn()} />)
  return userEvent.setup()
}

describe('Thiết lập ca', () => {
  it('hiện vị trí, 3 ca (khuya = tới hết khách) và định biên ca đầu; chọn Ca tối → thứ 2: 1 Quầy + 3 Chạy khu, tổng 4', async () => {
    const user = renderPage()
    const ca = await screen.findByRole('region', { name: 'Ca làm việc' })
    expect(within(ca).getByRole('listitem', { name: 'Ca sáng' })).toHaveTextContent('08:00 – 16:00 · 8 giờ')
    expect(within(ca).getByRole('listitem', { name: 'Ca khuya' })).toHaveTextContent('22:00 – hết khách')
    expect(within(screen.getByRole('region', { name: 'Vị trí làm việc' })).getAllByRole('listitem')).toHaveLength(2)
    await user.click(screen.getByRole('tab', { name: 'Ca tối' }))
    expect(screen.getByLabelText('Quầy Thứ 2')).toHaveValue(1)
    expect(screen.getByLabelText('Chạy khu Thứ 2')).toHaveValue(3)
    expect(screen.getByLabelText('Tổng Thứ 2')).toHaveTextContent('4')
    expect(screen.getByLabelText('Tổng Thứ 3')).toHaveTextContent('0')
  })

  it('định biên: sửa số, chép thứ 2 cho cả tuần rồi lưu → gửi đủ 7 ngày, bỏ ô 0', async () => {
    let body: { staffing: unknown[] } | null = null
    server.use(
      http.put('/api/v1/roster/templates/t2/staffing', async ({ request }) => {
        body = (await request.json()) as { staffing: unknown[] }
        return ok(setup)
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('tab', { name: 'Ca tối' }))
    const save = screen.getByRole('button', { name: 'Lưu số người' })
    expect(save).toBeDisabled() // chưa sửa gì
    await user.clear(screen.getByLabelText('Chạy khu Thứ 2'))
    await user.type(screen.getByLabelText('Chạy khu Thứ 2'), '2')
    await user.click(screen.getByRole('button', { name: 'Chép thứ 2 cho cả tuần' }))
    expect(screen.getByLabelText('Chạy khu Chủ nhật')).toHaveValue(2)
    expect(screen.getByLabelText('Tổng Thứ 7')).toHaveTextContent('3')
    await user.click(save)
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu số người của Ca tối')
    expect(body!.staffing).toHaveLength(14)
    expect(body!.staffing).toContainEqual({ weekday: 7, positionId: 'p2', count: 2 })
  })

  it('nút − / + hai bên ô: tăng giảm từng người, không xuống dưới 0 / quá 20; đổi xong lưu được', async () => {
    const user = renderPage()
    await user.click(await screen.findByRole('tab', { name: 'Ca tối' }))
    const box = screen.getByLabelText('Quầy Thứ 2')
    const minus = screen.getByRole('button', { name: 'Giảm Quầy Thứ 2' })
    const plus = screen.getByRole('button', { name: 'Tăng Quầy Thứ 2' })
    await user.click(plus)
    expect(box).toHaveValue(2)
    expect(screen.getByLabelText('Tổng Thứ 2')).toHaveTextContent('5')
    expect(screen.getByRole('button', { name: 'Lưu số người' })).toBeEnabled()
    await user.click(minus)
    await user.click(minus)
    expect(box).toHaveValue(0)
    expect(minus).toBeDisabled()
    await user.clear(box)
    await user.type(box, '20')
    expect(box).toHaveValue(20)
    expect(plus).toBeDisabled()
  })

  it('thêm vị trí; trùng tên → hiện lý do từ máy chủ; xoá vị trí phải xác nhận', async () => {
    let created = ''
    let archived = ''
    server.use(
      http.post('/api/v1/roster/positions', async ({ request }) => {
        created = ((await request.json()) as { name: string }).name
        if (created === 'Quầy') return HttpResponse.json({ success: false, error: { code: 'DUPLICATE', message: 'Đã có vị trí "Quầy"' } }, { status: 409 })
        return ok({ ...setup, positions: [...setup.positions, { id: 'p3', name: created, sortOrder: 3 }] }, 201)
      }),
      http.delete('/api/v1/roster/positions/:id', ({ params }) => {
        archived = String(params.id)
        return ok({ ...setup, positions: setup.positions.filter((p) => p.id !== params.id) })
      }),
    )
    const user = renderPage()
    const box = await screen.findByLabelText('Tên vị trí mới')
    await user.type(box, 'Quầy')
    await user.click(screen.getByRole('button', { name: /Thêm vị trí/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Đã có vị trí "Quầy"')
    await user.clear(box)
    await user.type(box, 'Pha chế')
    await user.click(screen.getByRole('button', { name: /Thêm vị trí/ }))
    expect(await screen.findByRole('listitem', { name: 'Pha chế' })).toBeInTheDocument()
    expect(box).toHaveValue('')

    await user.click(screen.getByRole('button', { name: 'Xoá vị trí Quầy' }))
    const dlg = screen.getByRole('dialog', { name: 'Xoá vị trí?' })
    expect(archived).toBe('')
    await user.click(within(dlg).getByRole('button', { name: 'Xoá' }))
    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Quầy' })).not.toBeInTheDocument())
    expect(archived).toBe('p1')
  })

  it('thêm ca tới hết khách; sửa ca thành qua đêm; bắt đầu = kết thúc → báo lỗi, không gọi máy chủ', async () => {
    const sent: unknown[] = []
    server.use(
      http.post('/api/v1/roster/templates', async ({ request }) => {
        sent.push(await request.json())
        return ok(setup, 201)
      }),
      http.patch('/api/v1/roster/templates/:id', async ({ request, params }) => {
        sent.push({ id: params.id, ...((await request.json()) as object) })
        return ok(setup)
      }),
    )
    const user = renderPage()
    await user.click(await screen.findByRole('button', { name: /Thêm ca/ }))
    let dlg = screen.getByRole('dialog', { name: 'Thêm ca' })
    await user.type(within(dlg).getByLabelText('Tên ca'), 'Ca đêm')
    await user.click(within(dlg).getByLabelText('Làm tới hết khách (không có giờ kết thúc)'))
    expect(within(dlg).getByLabelText('Kết thúc')).toBeDisabled()
    await user.click(within(dlg).getByRole('button', { name: 'Lưu ca' }))
    await waitFor(() => expect(sent).toEqual([{ name: 'Ca đêm', startTime: '08:00', endTime: null }]))

    await user.click(screen.getByRole('button', { name: 'Sửa Ca sáng' }))
    dlg = screen.getByRole('dialog', { name: 'Sửa ca' })
    const end = within(dlg).getByLabelText('Kết thúc')
    await user.clear(end)
    await user.type(end, '08:00')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu ca' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Giờ kết thúc phải khác giờ bắt đầu')
    expect(sent).toHaveLength(1)
    await user.clear(end)
    await user.type(end, '02:00')
    expect(within(dlg).getByText('Ca qua đêm: kết thúc lúc 02:00 hôm sau.')).toBeInTheDocument()
    await user.click(within(dlg).getByRole('button', { name: 'Lưu ca' }))
    await waitFor(() => expect(sent[1]).toEqual({ id: 't1', name: 'Ca sáng', startTime: '08:00', endTime: '02:00' }))
  })

  it('chưa có vị trí → nhắc thêm vị trí trước khi đặt số người', async () => {
    setup.positions = []
    renderPage()
    expect(await screen.findByText('Thêm vị trí làm việc trước để đặt số người cho từng ca.')).toBeInTheDocument()
  })

  it.each([
    ['chủ quán', { fullName: 'Chủ quán', role: 'BOSS' }],
    ['quản lý', { fullName: 'Quản lý', role: 'STAFF', canManageShifts: true }],
  ])('%s: menu không có mục "Thiết lập ca", có nút về Xếp lịch tuần', async (_, who) => {
    const onNavigate = vi.fn()
    const user = renderPage(who, onNavigate)
    expect(await screen.findByRole('region', { name: 'Ca làm việc' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Thiết lập ca/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Về Xếp lịch tuần/ }))
    expect(onNavigate).toHaveBeenCalledWith('rosterWeek')
  })
})
