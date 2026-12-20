import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import TierSettings from './TierSettings'

const BOSS = { fullName: 'Chủ quán', role: 'BOSS', store: { name: 'Điểm Hẹn' } }
const config = (min = [0, 1000, 3000, 5000], inactivityDays = 90, updatedAt: string | null = null) => ({
  tiers: [
    { code: 'MEMBER', name: 'Member', minPoints: min[0], benefits: '' },
    { code: 'SILVER', name: 'Bạc', minPoints: min[1], benefits: '' },
    { code: 'GOLD', name: 'Vàng', minPoints: min[2], benefits: 'Giảm 10% giờ chơi' },
    { code: 'PLATINUM', name: 'Bạch kim', minPoints: min[3], benefits: '' },
  ],
  inactivityDays,
  updatedAt,
})

function renderPage() {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  render(<TierSettings user={BOSS} onLogout={onLogout} />)
  return { user: userEvent.setup(), onLogout }
}

describe('TierSettings (Hạng thành viên của quán)', () => {
  it('hiện 4 hạng với ngưỡng + quyền lợi; Member khoá 0 điểm; tên quán trên header', async () => {
    server.use(http.get('/api/v1/tiers', () => HttpResponse.json({ success: true, data: config() })))
    renderPage()
    expect(await screen.findByLabelText('Điểm tích luỹ tối thiểu', { selector: '#min-GOLD' })).toHaveValue(3000)
    expect(screen.getByRole('group', { name: 'Hạng Member' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Hạng Bạch kim' })).toBeInTheDocument()
    expect(document.getElementById('min-MEMBER')).toBeDisabled()
    expect(document.getElementById('benefits-GOLD')).toHaveValue('Giảm 10% giờ chơi')
    expect(screen.getByLabelText('Số ngày không hoạt động')).toHaveValue(90)
    expect(screen.getByText('Chủ quán · Điểm Hẹn')).toBeInTheDocument()
    expect(screen.getByText(/cấu hình mặc định/)).toBeInTheDocument()
  })

  it('ngưỡng không tăng dần → báo lỗi tại ô, không gửi API', async () => {
    const put = vi.fn()
    server.use(
      http.get('/api/v1/tiers', () => HttpResponse.json({ success: true, data: config() })),
      http.put('/api/v1/tiers', () => {
        put()
        return HttpResponse.json({ success: true, data: config() })
      }),
    )
    const { user } = renderPage()
    const gold = await screen.findByLabelText('Điểm tích luỹ tối thiểu', { selector: '#min-GOLD' })
    await user.clear(gold)
    await user.type(gold, '800')
    await user.click(screen.getByRole('button', { name: 'Lưu cấu hình' }))
    expect(within(screen.getByRole('group', { name: 'Hạng Vàng' })).getByRole('alert')).toHaveTextContent('Phải lớn hơn ngưỡng hạng Bạc')
    expect(put).not.toHaveBeenCalled()
  })

  it('lưu → gửi đủ 4 hạng + số ngày; báo số khách được xếp lại hạng', async () => {
    let body: unknown = null
    server.use(
      http.get('/api/v1/tiers', () => HttpResponse.json({ success: true, data: config() })),
      http.put('/api/v1/tiers', async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ success: true, data: config([0, 1000, 4000, 8000], 60, '2026-12-14T03:00:00.000Z'), meta: { changed: true, recalculated: 7 } })
      }),
    )
    const { user } = renderPage()
    const gold = await screen.findByLabelText('Điểm tích luỹ tối thiểu', { selector: '#min-GOLD' })
    await user.clear(gold)
    await user.type(gold, '4000')
    const plat = screen.getByLabelText('Điểm tích luỹ tối thiểu', { selector: '#min-PLATINUM' })
    await user.clear(plat)
    await user.type(plat, '8000')
    const days = screen.getByLabelText('Số ngày không hoạt động')
    await user.clear(days)
    await user.type(days, '60')
    await user.click(screen.getByRole('button', { name: 'Lưu cấu hình' }))
    expect(await screen.findByRole('status')).toHaveTextContent('7 khách được xếp lại hạng')
    expect(body).toEqual({
      tiers: [
        { code: 'MEMBER', minPoints: 0, benefits: '' },
        { code: 'SILVER', minPoints: 1000, benefits: '' },
        { code: 'GOLD', minPoints: 4000, benefits: 'Giảm 10% giờ chơi' },
        { code: 'PLATINUM', minPoints: 8000, benefits: '' },
      ],
      inactivityDays: 60,
    })
    expect(screen.getByText(/Cập nhật lần cuối/)).toBeInTheDocument()
  })

  it('lỗi VALIDATION_ERROR từ backend → hiện tại đúng ô', async () => {
    server.use(
      http.get('/api/v1/tiers', () => HttpResponse.json({ success: true, data: config() })),
      http.put('/api/v1/tiers', () =>
        HttpResponse.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: 'x', details: [{ field: 'body.tiers.3.minPoints', message: 'Ngưỡng điểm quá lớn' }] } },
          { status: 400 },
        ),
      ),
    )
    const { user } = renderPage()
    await screen.findByLabelText('Điểm tích luỹ tối thiểu', { selector: '#min-GOLD' })
    await user.click(screen.getByRole('button', { name: 'Lưu cấu hình' }))
    expect(await within(screen.getByRole('group', { name: 'Hạng Bạch kim' })).findByRole('alert')).toHaveTextContent('Ngưỡng điểm quá lớn')
  })
})
