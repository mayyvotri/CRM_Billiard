import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import StoreSwitcher from './StoreSwitcher'
import TierProgress from './TierProgress'

// Nhiều quán + hạng thành viên phía khách (14/12/2026)
const tier = (code: string, name: string, minPoints: number, benefits = '') => ({ code, name, minPoints, benefits })
const TIERS = [
  tier('MEMBER', 'Member', 0),
  tier('SILVER', 'Bạc', 1000, 'Tặng 1 ly nước mỗi tuần'),
  tier('GOLD', 'Vàng', 3000, '- Giảm 5% mỗi hoá đơn\n- Ưu tiên đặt bàn VIP'),
  tier('PLATINUM', 'Bạch kim', 5000),
]

const myStore = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  code: `CH00${id}`,
  name,
  address: null,
  phone: null,
  isMember: false,
  isCurrent: false,
  membership: null,
  ...extra,
})

describe('TierProgress (thẻ hạng trên trang chủ khách)', () => {
  it('hạng hiện tại, điểm còn thiếu, hạn giữ hạng, quyền lợi', async () => {
    server.use(
      http.get('/api/v1/me/tier', () =>
        HttpResponse.json({
          success: true,
          data: { current: TIERS[1], next: TIERS[2], tierPoints: 1800, pointsToNext: 1200, inactivityDays: 90, lastActivityAt: '2026-12-01T00:00:00.000Z', downgradeAt: '2027-03-01T00:00:00.000Z', tiers: TIERS },
        }),
      ),
    )
    render(<TierProgress />)
    const card = await screen.findByRole('region', { name: 'Hạng thành viên' })
    expect(card).toHaveTextContent('1.800 điểm')
    expect(card).toHaveTextContent('Còn 1.200 điểm để lên hạng Vàng')
    expect(card).toHaveTextContent('trước 01/03/2027 để giữ hạng Bạc')
    expect(card).toHaveTextContent('Tặng 1 ly nước mỗi tuần')
    expect(within(card).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40')
  })

  it('bấm từng hạng → hiện ưu đãi của hạng đó (mỗi dòng 1 ưu đãi); mặc định hạng của mình; phím ← → chuyển hạng', async () => {
    server.use(
      http.get('/api/v1/me/tier', () =>
        HttpResponse.json({
          success: true,
          data: { current: TIERS[1], next: TIERS[2], tierPoints: 1800, pointsToNext: 1200, inactivityDays: 90, lastActivityAt: null, downgradeAt: null, tiers: TIERS },
        }),
      ),
    )
    const user = userEvent.setup()
    render(<TierProgress />)
    const tabs = await screen.findByRole('tablist', { name: 'Các hạng' })
    expect(within(tabs).getByRole('tab', { name: /^Bạc\s*1\.000/ })).toHaveAttribute('aria-selected', 'true')
    let panel = screen.getByRole('tabpanel')
    expect(panel).toHaveTextContent('Ưu đãi hạng Bạc')
    expect(panel).toHaveTextContent('Hạng của bạn')
    expect(panel).toHaveTextContent('Tặng 1 ly nước mỗi tuần')

    await user.click(within(tabs).getByRole('tab', { name: /^Vàng/ }))
    panel = screen.getByRole('tabpanel')
    expect(panel).toHaveTextContent('Ưu đãi hạng Vàng')
    expect(panel).toHaveTextContent('Cần thêm 1.200 điểm')
    expect(within(panel).getAllByRole('listitem').map((li) => li.textContent?.replace('check_circle', ''))).toEqual(['Giảm 5% mỗi hoá đơn', 'Ưu tiên đặt bàn VIP'])

    await user.keyboard('{ArrowRight}')
    panel = screen.getByRole('tabpanel')
    expect(panel).toHaveTextContent('Ưu đãi hạng Bạch kim')
    expect(panel).toHaveTextContent('Quán chưa công bố ưu đãi cho hạng này.')
    await user.click(within(tabs).getByRole('tab', { name: /^(Member|Thành viên)/ }))
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Đã vượt qua')
  })

  it('hạng cao nhất, quán tắt tụt hạng → không có hạn giữ hạng', async () => {
    server.use(
      http.get('/api/v1/me/tier', () =>
        HttpResponse.json({ success: true, data: { current: TIERS[3], next: null, tierPoints: 6200, pointsToNext: 0, inactivityDays: 0, lastActivityAt: null, downgradeAt: null, tiers: TIERS } }),
      ),
    )
    render(<TierProgress />)
    const card = await screen.findByRole('region', { name: 'Hạng thành viên' })
    expect(card).toHaveTextContent('Bạn đang ở hạng cao nhất.')
    expect(card).not.toHaveTextContent('để giữ hạng')
  })

  it('chưa là hội viên (404) → ẩn thẻ', async () => {
    render(<TierProgress />)
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByRole('region', { name: 'Hạng thành viên' })).not.toBeInTheDocument()
  })
})

describe('StoreSwitcher (chọn quán của khách)', () => {
  const tokens = { tokenType: 'Bearer', accessToken: 'new-access', expiresIn: 7200, refreshToken: 'new-refresh', refreshExpiresAt: '2027-01-01T00:00:00.000Z', user: { id: 'u1', role: 'CUSTOMER' } }

  it('chỉ 1 quán và đã là hội viên → không hiện', async () => {
    server.use(http.get('/api/v1/me/stores', () => HttpResponse.json({ success: true, data: [myStore('1', 'Điểm Hẹn', { isMember: true, isCurrent: true })] })))
    render(<StoreSwitcher />)
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByRole('button', { name: /Quán đang chọn/ })).not.toBeInTheDocument()
  })

  it('chuyển sang quán đã là hội viên → lưu token mới rồi tải lại', async () => {
    server.use(
      http.get('/api/v1/me/stores', () =>
        HttpResponse.json({
          success: true,
          data: [
            myStore('1', 'Điểm Hẹn Q1', { isMember: true, isCurrent: true, membership: { customerId: 'c1', customerCode: 'KH000001', pointBalance: 1200, customerTier: 'SILVER' } }),
            myStore('2', 'Điểm Hẹn Q7', { isMember: true, membership: { customerId: 'c2', customerCode: 'KH000009', pointBalance: 50, customerTier: 'MEMBER' } }),
            myStore('3', 'Điểm Hẹn Thủ Đức'),
          ],
        }),
      ),
      http.post('/api/v1/me/stores/2/switch', () => HttpResponse.json({ success: true, data: tokens })),
    )
    localStorage.setItem('refreshToken', 'old')
    const reload = vi.fn()
    const user = userEvent.setup()
    render(<StoreSwitcher reload={reload} />)
    await user.click(await screen.findByRole('button', { name: 'Quán đang chọn: Điểm Hẹn Q1' }))
    const menu = screen.getByRole('menu', { name: 'Quán của tôi' })
    expect(menu).toHaveTextContent('KH000001 · Bạc · 1.200 điểm')
    expect(within(menu).getByRole('menuitem', { name: 'Tham gia Điểm Hẹn Thủ Đức' })).toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: /Điểm Hẹn Q7/ }))
    await vi.waitFor(() => expect(reload).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBe('new-access')
  })

  it('tham gia quán mới bị trùng SĐT → báo lỗi, không tải lại', async () => {
    server.use(
      http.get('/api/v1/me/stores', () => HttpResponse.json({ success: true, data: [myStore('1', 'Điểm Hẹn Q1', { isMember: true, isCurrent: true }), myStore('3', 'Điểm Hẹn Thủ Đức')] })),
      http.post('/api/v1/me/stores/3/join', () =>
        HttpResponse.json({ success: false, error: { code: 'DUPLICATE', message: 'x', details: [{ reason: 'PHONE_TAKEN' }] } }, { status: 409 }),
      ),
    )
    const reload = vi.fn()
    const user = userEvent.setup()
    render(<StoreSwitcher reload={reload} />)
    await user.click(await screen.findByRole('button', { name: 'Quán đang chọn: Điểm Hẹn Q1' }))
    await user.click(screen.getByRole('menuitem', { name: 'Tham gia Điểm Hẹn Thủ Đức' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Số điện thoại của bạn đã có hồ sơ ở quán này')
    expect(reload).not.toHaveBeenCalled()
  })
})
