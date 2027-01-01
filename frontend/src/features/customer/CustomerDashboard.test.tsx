import type { ComponentProps } from 'react'
import { act, render, screen, within, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { earnQrUrl, keepEarnCode, readEarnCode } from '../../api/me'
import CustomerDashboard from './CustomerDashboard'

const URL = '/api/v1/me/dashboard'
const CAMPAIGNS = '/api/v1/campaigns'
const REWARDS = '/api/v1/rewards'
const VOUCHERS = '/api/v1/vouchers/my'

// Lấy nguyên example 200 trong docs-api/me.yaml
const example = {
  customer: {
    id: '6740f1c2a9b3e5d4c2a10001',
    customerCode: 'KH000001',
    fullName: 'Nguyễn Văn Minh',
    phone: '0987654321',
    customerTier: 'MEMBER',
    pointBalance: 1250,
    totalPointsEarned: 1450,
    totalPointsSpent: 200,
    totalSpent: 3500000,
    totalVisits: 12,
    status: 'ACTIVE',
  },
  recentTransactions: [
    {
      id: '6740f1c2a9b3e5d4c2a10010',
      transactionCode: 'PT0007',
      type: 'EARN',
      points: 50,
      balanceBefore: 1000,
      balanceAfter: 1050,
      description: 'Tích điểm hóa đơn HD-9088',
      invoiceId: '6740f1c2a9b3e5d4c2a10099',
      rewardRedemptionId: null,
      customerVoucherId: null,
      createdAt: '2026-11-01T00:06:00.000Z',
    },
    {
      id: '6740f1c2a9b3e5d4c2a10011',
      transactionCode: 'PT0006',
      type: 'REDEEM',
      points: -100,
      balanceBefore: 1000,
      balanceAfter: 900,
      description: 'Đổi quà',
      invoiceId: null,
      rewardRedemptionId: null,
      customerVoucherId: null,
      createdAt: '2026-11-01T00:05:00.000Z',
    },
  ],
}

const ok = (data: unknown = example) => HttpResponse.json({ success: true, data })
const okList = (data: unknown[], meta: Record<string, unknown>) => HttpResponse.json({ success: true, data, meta })
const SERVER_TIME = '2026-11-22T05:30:00.000Z'
const emptyCampaigns = () => okList([], { page: 1, limit: 20, total: 0, serverTime: new Date().toISOString() })
const emptyRewards = () => okList([], { page: 1, limit: 4, total: 0, pointBalance: 1250 })
const voucherCounts = (available = 0) =>
  okList([], {
    page: 1,
    limit: 1,
    total: available,
    counts: { AVAILABLE: available, RESERVED: 0, REDEEMED: 0, EXPIRED: 0, CANCELLED: 0 },
  })

// Example 200 trong docs-api/campaigns.yaml (thời gian tính lại theo giờ hiện tại để đếm ngược)
const campaignExample = {
  id: '6741c2e4a9b3e5d4c2a40001',
  name: 'Giải đấu Pocket hè 2026',
  description: 'Nhận voucher giảm 50.000đ giờ chơi, số lượng có hạn.',
  bannerUrl: null,
  campaignType: 'GENERAL',
  claimMode: 'FREE',
  pointsRequired: 0,
  announceAt: '2026-11-18T01:00:00.000Z',
  claimStartAt: '2026-11-20T01:00:00.000Z',
  claimEndAt: '2026-11-30T16:59:59.000Z',
  maxClaimsPerCustomer: 1,
  displayStatus: 'ACTIVE',
  totalQuantity: 100,
  remainingQuantity: 60,
  myClaimedCount: 0,
  canClaim: true,
}

// Example 200 trong docs-api/rewards.yaml (+ 2 quà để phủ đủ trường hợp nút)
const rewardBase = { description: '', imageUrl: null, startAt: null, endAt: null, conditions: '', pickupDays: 7, outOfStock: false }
const rewardsExample = [
  { ...rewardBase, id: 'r1', name: 'Cà phê Muối Cung Đình quầy Bar', description: 'Hạt Arabica Cầu Đất.', requiredPoints: 180, remainingQuantity: 12, canRedeem: true },
  { ...rewardBase, id: 'r2', name: 'Voucher Giảm 50.000đ tổng bill Carom', requiredPoints: 200, remainingQuantity: 0, outOfStock: true, canRedeem: false },
  { ...rewardBase, id: 'r3', name: 'Găng tay Predator', requiredPoints: 1850, remainingQuantity: 3, canRedeem: false },
]
const fail = (status: number, code: string) =>
  HttpResponse.json({ success: false, error: { code, message: 'x' } }, { status })

function renderDashboard(props: Omit<ComponentProps<typeof CustomerDashboard>, 'onLogout' | 'onNavigate'> = {}) {
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  render(<CustomerDashboard onLogout={onLogout} onNavigate={onNavigate} {...props} />)
  return { onLogout, onNavigate, user: userEvent.setup() }
}

describe('CustomerDashboard (GET /me/dashboard, §9.4)', () => {
  // Mặc định 3 khối phụ trả rỗng; test nào cần dữ liệu thì server.use(...) đè lên
  beforeEach(() => {
    server.use(
      http.get(CAMPAIGNS, emptyCampaigns),
      http.get(REWARDS, emptyRewards),
      http.get(VOUCHERS, () => voucherCounts(0)),
    )
  })

  it('hiện khung tải rồi dữ liệu thật: lời chào, hạng, số dư, mã hội viên; gửi Bearer token', async () => {
    sessionStorage.setItem('accessToken', 'tok123')
    let auth: string | null = null
    server.use(
      http.get(URL, ({ request }) => {
        auth = request.headers.get('Authorization')
        return ok()
      }),
    )
    renderDashboard()
    expect(screen.getByRole('status', { name: 'Đang tải trang chủ' })).toBeInTheDocument()

    expect(await screen.findByRole('heading', { level: 1, name: /^Chào buổi (sáng|trưa|chiều|tối), Nguyễn Văn Minh$/ })).toBeInTheDocument()
    expect(auth).toBe('Bearer tok123')
    expect(screen.getByTestId('point-balance')).toHaveTextContent('1.250')
    expect(screen.getAllByText('Member').length).toBeGreaterThan(0)

    const card = screen.getByRole('region', { name: 'Thẻ hội viên' })
    expect(within(card).getByText('Nguyễn Văn Minh')).toBeInTheDocument()
    expect(within(card).getByText('KH000001')).toBeInTheDocument()
  })

  it('header: hoạt cảnh bida chỉ để trang trí (ẩn với trình đọc màn hình), không lặp nội dung có sẵn', async () => {
    server.use(http.get(URL, () => ok()))
    renderDashboard()
    await screen.findByTestId('point-balance')
    const art = screen.getByTestId('header-billiards')
    expect(art).toHaveAttribute('aria-hidden', 'true')
    expect(art.querySelector('.hdr-white')).not.toBeNull()
    expect(art.querySelector('.hdr-eight')).not.toBeNull()
    expect(screen.queryByTestId('header-shortcuts')).not.toBeInTheDocument()
  })

  it('đã bỏ mã QR hội viên tại quầy: không còn khối "Mã quét hội viên", nút "Hiện QR", mục menu QR', async () => {
    server.use(http.get(URL, () => ok()))
    const { user } = renderDashboard()
    await screen.findByTestId('point-balance')
    expect(screen.queryByRole('heading', { name: 'Mã quét hội viên tại quầy' })).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /Mã QR hội viên/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Hiện QR/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mở menu tài khoản' }))
    expect(screen.queryByRole('menuitem', { name: 'Mã QR thẻ thành viên' })).not.toBeInTheDocument()
  })

  it('hoạt động gần đây: nhãn theo type, ±điểm, số dư sau, giờ Việt Nam', async () => {
    server.use(http.get(URL, () => ok()))
    renderDashboard()
    // Chỉ đếm dòng trong khối "Hoạt động gần đây" (thanh menu dọc cũng là danh sách)
    const activity = (await screen.findByRole('heading', { name: 'Hoạt động gần đây' })).closest('section')!
    const items = within(activity).getAllByRole('listitem')
    expect(items).toHaveLength(2)

    expect(items[0]).toHaveTextContent('Tích điểm hóa đơn')
    expect(items[0]).toHaveTextContent('+50 điểm')
    expect(items[0]).toHaveTextContent('Số dư 1.050')
    expect(items[0]).toHaveTextContent('Tích điểm hóa đơn HD-9088')
    // 00:06 UTC = 07:06 giờ Việt Nam
    expect(items[0]).toHaveTextContent('07:06')
    expect(items[0]).toHaveTextContent('01/11/2026')

    expect(items[1]).toHaveTextContent('Đổi quà')
    expect(items[1]).toHaveTextContent('−100 điểm')
    expect(items[1]).toHaveTextContent('Số dư 900')
  })

  it('chưa có giao dịch: hiện empty state', async () => {
    server.use(http.get(URL, () => ok({ ...example, recentTransactions: [] })))
    renderDashboard()
    expect(await screen.findByText('Chưa có giao dịch điểm nào.')).toBeInTheDocument()
    const activity = screen.getByRole('heading', { name: 'Hoạt động gần đây' }).closest('section')!
    expect(within(activity).queryByRole('listitem')).not.toBeInTheDocument()
  })

  // API trả rỗng (handler mặc định): hiện trạng thái rỗng, không dùng số liệu demo của Stitch.
  // Khối cần số liệu thật (điểm hết hạn, thăng hạng, quy đổi tiền) vẫn ẩn, không bịa dữ liệu demo.
  it('API campaign/quà trả rỗng: hiện trạng thái rỗng; không hiện số liệu demo của Stitch', async () => {
    server.use(http.get(URL, () => ok()))
    renderDashboard()
    await screen.findByTestId('point-balance')

    const banner = screen.getByRole('region', { name: 'Sự kiện nổi bật' })
    // Khối tải sau dashboard (bất đồng bộ) → chờ bằng findBy
    expect(await within(banner).findByRole('heading', { name: 'Chưa có sự kiện nào đang diễn ra' })).toBeInTheDocument()
    expect(within(banner).queryByRole('timer')).not.toBeInTheDocument()

    expect(screen.getByRole('heading', { name: 'Quà gợi ý cho bạn' })).toBeInTheDocument()
    expect(await screen.findByText('Chưa có quà nào để đổi.')).toBeInTheDocument()

    expect(screen.queryByRole('region', { name: 'Điểm sắp hết hạn' })).not.toBeInTheDocument()
    expect(screen.queryByText(/thăng hạng/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Quy đổi tương đương/)).not.toBeInTheDocument()
    expect(screen.queryByText(/mã sẵn sàng/)).not.toBeInTheDocument()
  })

  // Cập nhật theo màn Ví điểm (M10), Săn Voucher (M12), Đổi quà (M13): các mục đó chuyển màn; còn lại vẫn "Sắp ra mắt".
  it('menu, lối tắt, footer theo Stitch: Trang chủ + Ví điểm + Săn Voucher + Đổi quà hoạt động, còn lại "Sắp ra mắt"', async () => {
    server.use(http.get(URL, () => ok()))
    const { user, onNavigate } = renderDashboard()
    await screen.findByTestId('point-balance')

    const menu = screen.getByRole('navigation', { name: 'Menu chính' })
    expect(within(menu).getByRole('button', { name: 'Trang chủ' })).toHaveAttribute('aria-current', 'page')
    expect(within(menu).getByRole('button', { name: 'Ví điểm & Tích lũy' })).not.toHaveAttribute('aria-disabled')
    expect(within(menu).getByRole('button', { name: 'Săn Voucher' })).not.toHaveAttribute('aria-disabled')
    expect(within(menu).getByRole('button', { name: 'Đổi quà & Dịch vụ' })).not.toHaveAttribute('aria-disabled')
    // "Đặt bàn": bấm hiện popup "Sắp ra mắt" (không khoá); "Hỗ trợ" vẫn khoá
    expect(within(menu).getByRole('button', { name: 'Đặt bàn' })).not.toHaveAttribute('aria-disabled')
    expect(within(menu).getByRole('button', { name: 'Hỗ trợ' })).toHaveAttribute('aria-disabled', 'true')

    const shortcuts = screen.getByRole('navigation', { name: 'Lối tắt' })
    const wallet = within(shortcuts).getByRole('button', { name: /Ví của tôi/ })
    // "Ví của tôi" → màn Săn Voucher, tab "Voucher của tôi"
    expect(wallet).not.toHaveAttribute('aria-disabled')
    await user.click(wallet)
    expect(onNavigate).toHaveBeenCalledWith('my-vouchers')
    expect(within(shortcuts).getByRole('button', { name: /Đổi quà/ })).not.toHaveAttribute('aria-disabled')
    expect(within(shortcuts).getByRole('button', { name: /Lịch sử/ })).not.toHaveAttribute('aria-disabled')
    expect(within(shortcuts).getByRole('button', { name: /Săn voucher/ })).not.toHaveAttribute('aria-disabled')

    // Chuông thông báo đã hoạt động (M14): không còn "Sắp ra mắt"
    expect(screen.getByRole('button', { name: 'Thông báo' })).not.toHaveAttribute('aria-disabled')
    expect(screen.getByRole('contentinfo')).toHaveTextContent(`Điểm Hẹn CRM © ${new Date().getFullYear()}`)
  })

  it('mở app bằng mã QR tích điểm → tự cộng điểm 1 lần, báo số điểm; mã đã dùng → báo lỗi', async () => {
    let calls = 0
    server.use(
      http.get(URL, () => ok()),
      http.post('/api/v1/me/points/claim', async ({ request }) => {
        calls += 1
        const { code } = (await request.json()) as { code: string }
        return code.startsWith('used')
          ? HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Mã QR này đã được dùng' } }, { status: 409 })
          : HttpResponse.json({ success: true, data: { invoiceCode: 'HD-1', amount: 150000, points: 15, pointBalance: 65 } })
      }),
    )
    keepEarnCode('abcdefghijklmnopqrstuvwx')
    const { user, onNavigate } = renderDashboard()
    const dialog = await screen.findByRole('dialog', { name: 'Đã nhận điểm' })
    expect(dialog).toHaveTextContent('+15 điểm')
    expect(dialog).toHaveTextContent('65 điểm')
    expect(calls).toBe(1)
    await user.click(within(dialog).getByRole('button', { name: 'Đổi quà' }))
    expect(onNavigate).toHaveBeenCalledWith('rewards')

    act(() => keepEarnCode('usedefghijklmnopqrstuvwx'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Mã QR này đã được dùng')
    expect(readEarnCode(earnQrUrl('abcdefghijklmnopqrstuvwx'))).toBe('abcdefghijklmnopqrstuvwx')
    expect(readEarnCode('PKT20-7KQ2MX')).toBeNull()
  })

  it('"Đặt bàn" (menu chính + menu di động) → popup "Sắp ra mắt"; đóng bằng "Đã hiểu", nút X, Esc; không chuyển màn', async () => {
    server.use(http.get(URL, () => ok()))
    const { onNavigate, user } = renderDashboard()
    await screen.findByTestId('point-balance')

    const menuBtn = within(screen.getByRole('navigation', { name: 'Menu chính' })).getByRole('button', { name: 'Đặt bàn' })
    expect(menuBtn).toHaveAttribute('aria-haspopup', 'dialog')
    await user.click(menuBtn)
    const dialog = screen.getByRole('dialog', { name: 'Sắp ra mắt!' })
    expect(dialog).toHaveAccessibleDescription(/Tính năng Đặt bàn đang được hoàn thiện/)
    await user.click(within(dialog).getByRole('button', { name: 'Đã hiểu' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(within(screen.getByRole('navigation', { name: 'Menu di động' })).getByRole('button', { name: 'Đặt bàn' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Sắp ra mắt!' })).getByRole('button', { name: 'Đóng' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(menuBtn)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('chuyển sang Ví điểm từ menu, lối tắt "Lịch sử" và "Xem tất cả lịch sử"', async () => {
    server.use(http.get(URL, () => ok()))
    const { onNavigate, user } = renderDashboard()
    await screen.findByTestId('point-balance')

    await user.click(within(screen.getByRole('navigation', { name: 'Menu chính' })).getByRole('button', { name: 'Ví điểm & Tích lũy' }))
    await user.click(within(screen.getByRole('navigation', { name: 'Menu di động' })).getByRole('button', { name: 'Ví điểm & Tích lũy' }))
    await user.click(within(screen.getByRole('navigation', { name: 'Lối tắt' })).getByRole('button', { name: /Lịch sử/ }))
    await user.click(screen.getByRole('button', { name: /Xem tất cả lịch sử/ }))
    expect(onNavigate).toHaveBeenCalledTimes(4)
    expect(onNavigate.mock.calls.every(([p]) => p === 'wallet')).toBe(true)
  })

  it('chuyển sang Săn Voucher từ menu, lối tắt "Săn voucher" và nút "Xem chi tiết" của banner', async () => {
    server.use(http.get(URL, () => ok()))
    const { onNavigate, user } = renderDashboard()
    await screen.findByTestId('point-balance')

    await user.click(within(screen.getByRole('navigation', { name: 'Menu chính' })).getByRole('button', { name: 'Săn Voucher' }))
    await user.click(within(screen.getByRole('navigation', { name: 'Lối tắt' })).getByRole('button', { name: /Săn voucher/ }))
    expect(onNavigate.mock.calls.map(([p]) => p)).toEqual(['vouchers', 'vouchers'])
  })

  it('chuyển sang Đổi quà từ menu, lối tắt "Đổi quà", "Xem toàn bộ kho quà" và nút "Đổi ngay" của quà gợi ý', async () => {
    server.use(
      http.get(URL, () => ok()),
      http.get(REWARDS, () => okList(rewardsExample, { page: 1, limit: 4, total: 3, pointBalance: 1250 })),
    )
    const { onNavigate, user } = renderDashboard()
    const first = await screen.findByRole('article', { name: 'Cà phê Muối Cung Đình quầy Bar' })

    await user.click(within(screen.getByRole('navigation', { name: 'Menu chính' })).getByRole('button', { name: 'Đổi quà & Dịch vụ' }))
    await user.click(within(screen.getByRole('navigation', { name: 'Lối tắt' })).getByRole('button', { name: /Đổi quà/ }))
    await user.click(screen.getByRole('button', { name: /Xem toàn bộ kho quà/ }))
    await user.click(within(first).getByRole('button', { name: 'Đổi ngay' }))
    expect(onNavigate.mock.calls.map(([p]) => p)).toEqual(['rewards', 'rewards', 'rewards', 'rewards'])
  })

  it('GET /campaigns: banner theo example YAML, đếm ngược theo giờ server, chuyển chiến dịch bằng chấm', async () => {
    // Giờ máy lệch giờ server: đếm ngược phải theo serverTime, không theo giờ máy
    // Giờ máy chậm hơn giờ server 3 tiếng (cố định trong test này)
    const serverNow = new Date(SERVER_TIME).getTime()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(serverNow - 3 * 3600 * 1000)
    server.use(
      http.get(URL, () => ok()),
      http.get(CAMPAIGNS, () =>
        okList(
          [
            campaignExample,
            { ...campaignExample, id: 'c2', name: 'Carom cuối tuần', description: 'Giảm 20% giờ chơi', claimMode: 'POINTS', pointsRequired: 300, myClaimedCount: 1, maxClaimsPerCustomer: 2 },
          ],
          { page: 1, limit: 20, total: 2, serverTime: SERVER_TIME },
        ),
      ),
    )
    const { user, onNavigate } = renderDashboard()
    const banner = await screen.findByRole('region', { name: 'Sự kiện nổi bật' })
    expect(await within(banner).findByRole('heading', { name: 'Giải đấu Pocket hè 2026' })).toBeInTheDocument()

    expect(within(banner).getByText('SỰ KIỆN NỔI BẬT ĐANG DIỄN RA')).toBeInTheDocument()
    expect(within(banner).getByText(campaignExample.description)).toBeInTheDocument()
    expect(within(banner).getByText('Nhận miễn phí')).toBeInTheDocument()
    expect(within(banner).getByText('Còn 60 / 100 suất')).toBeInTheDocument()
    expect(within(banner).getByText('Chiến dịch 1 / 2')).toBeInTheDocument()
    // serverTime 22/11 05:30 → claimEndAt 30/11 16:59:59 = 8 ngày 11 giờ 29 phút
    const timer = within(banner).getByRole('timer', { name: 'Đếm ngược kết thúc chiến dịch' })
    expect(timer).toHaveTextContent(/08\s*Ngày/)
    expect(timer).toHaveTextContent(/11\s*Giờ/)
    expect(timer).toHaveTextContent(/29\s*Phút/)

    await user.click(within(banner).getByRole('button', { name: 'Xem chiến dịch 2' }))
    expect(within(banner).getByRole('heading', { name: 'Carom cuối tuần' })).toBeInTheDocument()
    expect(within(banner).getByText('Đổi 300 điểm')).toBeInTheDocument()
    expect(within(banner).getByText('Bạn đã nhận 1 / 2')).toBeInTheDocument()
    // Có màn Săn Voucher (M12): "Xem chi tiết" chuyển sang màn đó
    const detail = within(banner).getByRole('button', { name: /Xem chi tiết/ })
    expect(detail).not.toHaveAttribute('aria-disabled')
    nowSpy.mockRestore()
    await user.click(detail)
    expect(onNavigate).toHaveBeenCalledWith('vouchers')
  })

  it('campaign UPCOMING: nhãn "sắp diễn ra", đếm tới giờ mở nhận; SOLD_OUT: nhãn hết suất', async () => {
    const opensAt = new Date(Date.now() + (2 * 86400 + 3 * 3600) * 1000 + 30_000).toISOString()
    server.use(
      http.get(URL, () => ok()),
      http.get(CAMPAIGNS, () =>
        okList(
          [
            { ...campaignExample, displayStatus: 'UPCOMING', claimStartAt: opensAt, canClaim: false },
            { ...campaignExample, id: 'c2', name: 'Hết suất', displayStatus: 'SOLD_OUT', remainingQuantity: 0, canClaim: false },
          ],
          { page: 1, limit: 20, total: 2, serverTime: new Date().toISOString() },
        ),
      ),
    )
    const { user } = renderDashboard()
    const timer = await screen.findByRole('timer', { name: 'Đếm ngược mở nhận voucher' })
    expect(timer).toHaveTextContent(/02\s*Ngày/)
    expect(timer).toHaveTextContent(/03\s*Giờ/)
    expect(screen.getByText('SỰ KIỆN SẮP DIỄN RA')).toBeInTheDocument()
    expect(screen.getByText('Thời gian mở nhận voucher')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Xem chiến dịch 2' }))
    expect(screen.getByText('ĐÃ HẾT SUẤT NHẬN VOUCHER')).toBeInTheDocument()
    expect(screen.getByText('Còn 0 / 100 suất')).toBeInTheDocument()
  })

  it('campaign đã quá hạn (dữ liệu cũ): đồng hồ dừng ở 00', async () => {
    server.use(
      http.get(URL, () => ok()),
      http.get(CAMPAIGNS, () =>
        okList([{ ...campaignExample, claimEndAt: '2020-01-01T00:00:00.000Z' }], {
          page: 1,
          limit: 20,
          total: 1,
          serverTime: new Date().toISOString(),
        }),
      ),
    )
    renderDashboard()
    const timer = await screen.findByRole('timer')
    expect(timer).toHaveTextContent('00Ngày:00Giờ:00Phút:00Giây')
  })

  it('GET /rewards?limit=4&sort=requiredPoints: thẻ quà, nút theo canRedeem / outOfStock, số điểm còn thiếu', async () => {
    let query = ''
    server.use(
      http.get(URL, () => ok()),
      http.get(REWARDS, ({ request }) => {
        query = new globalThis.URL(request.url).search
        return okList(rewardsExample, { page: 1, limit: 4, total: 3, pointBalance: 1250 })
      }),
    )
    renderDashboard()
    const first = await screen.findByRole('article', { name: 'Cà phê Muối Cung Đình quầy Bar' })
    expect(query).toBe('?limit=4&sort=requiredPoints')
    expect(first).toHaveTextContent('180')
    expect(first).toHaveTextContent('Hạt Arabica Cầu Đất.')
    // Có màn Đổi quà (M13): "Đổi ngay" chuyển sang màn đó để xác nhận
    expect(within(first).getByRole('button', { name: 'Đổi ngay' })).not.toHaveAttribute('aria-disabled')

    const soldOut = screen.getByRole('article', { name: 'Voucher Giảm 50.000đ tổng bill Carom' })
    expect(within(soldOut).getByText('Hết quà')).toBeInTheDocument()
    expect(within(soldOut).getByRole('button', { name: 'Đã hết quà' })).toBeDisabled()

    const expensive = screen.getByRole('article', { name: 'Găng tay Predator' })
    expect(expensive).toHaveTextContent('1.850')
    expect(within(expensive).getByRole('button', { name: 'Chưa đủ điểm' })).toBeDisabled()
    expect(expensive).toHaveTextContent('Còn thiếu 600 điểm') // 1.850 − 1.250
    expect(screen.queryByText('Chưa có quà nào để đổi.')).not.toBeInTheDocument()
  })

  it('GET /vouchers/my?status=AVAILABLE&limit=1: badge "N mã sẵn sàng" lấy từ meta.counts.AVAILABLE', async () => {
    const queries: string[] = []
    sessionStorage.setItem('accessToken', 'tok789')
    let auth: string | null = null
    server.use(
      http.get(URL, () => ok()),
      http.get(VOUCHERS, ({ request }) => {
        queries.push(new globalThis.URL(request.url).search)
        auth = request.headers.get('Authorization')
        return voucherCounts(3)
      }),
    )
    renderDashboard()
    const wallet = await screen.findByRole('button', { name: /Ví của tôi/ })
    await vi.waitFor(() => expect(wallet).toHaveTextContent('3 mã sẵn sàng'))
    expect(queries).toContain('?status=AVAILABLE&limit=1')
    expect(auth).toBe('Bearer tok789')
  })

  it('điểm sắp hết hạn (chưa có API, nhận qua props): hiện cảnh báo theo giờ VN', async () => {
    server.use(http.get(URL, () => ok()))
    // 31/12/2026 17:00 UTC = 01/01/2027 giờ Việt Nam
    renderDashboard({ expiringPoints: { points: 1200, expiresAt: '2026-12-31T17:00:00.000Z' } })
    const alert = await screen.findByRole('region', { name: 'Điểm sắp hết hạn' })
    expect(alert).toHaveTextContent('1.200 điểm sẽ hết hạn vào 01/01/2027.')
  })

  it('khối phụ lỗi: chỉ khối đó báo lỗi + Thử lại; phần còn lại vẫn hiển thị', async () => {
    let rewardCalls = 0
    server.use(
      http.get(URL, () => ok()),
      http.get(CAMPAIGNS, () => HttpResponse.error()),
      http.get(REWARDS, () => {
        rewardCalls++
        return rewardCalls === 1
          ? HttpResponse.json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'x' } }, { status: 500 })
          : okList(rewardsExample, { page: 1, limit: 4, total: 3, pointBalance: 1250 })
      }),
      http.get(VOUCHERS, () =>
        HttpResponse.json({ success: false, error: { code: 'ACCOUNT_LOCKED', message: 'x' } }, { status: 423 }),
      ),
    )
    const { user } = renderDashboard()
    const banner = await screen.findByRole('region', { name: 'Sự kiện nổi bật' })
    expect(await within(banner).findByRole('alert')).toHaveTextContent(
      'Không tải được sự kiện. Không kết nối được máy chủ',
    )
    const rewards = screen.getByRole('region', { name: 'Quà gợi ý cho bạn' })
    expect(await within(rewards).findByRole('alert')).toHaveTextContent('Không tải được danh sách quà. Có lỗi xảy ra')
    // Thẻ hội viên vẫn hiện; voucher lỗi → không có badge
    expect(screen.getByTestId('point-balance')).toHaveTextContent('1.250')
    expect(screen.getByRole('button', { name: /Ví của tôi/ })).toHaveTextContent('Voucher của tôi')

    await user.click(within(rewards).getByRole('button', { name: 'Thử lại' }))
    expect(await within(rewards).findByRole('article', { name: 'Găng tay Predator' })).toBeInTheDocument()
    expect(rewardCalls).toBe(2)
  })

  it('dashboard lỗi: không gọi 3 API khối phụ', async () => {
    const spy = vi.fn()
    server.use(
      http.get(URL, () => HttpResponse.json({ success: false, error: { code: 'ACCOUNT_LOCKED', message: 'x' } }, { status: 423 })),
      http.get(CAMPAIGNS, () => (spy(), emptyCampaigns())),
      http.get(REWARDS, () => (spy(), emptyRewards())),
      http.get(VOUCHERS, () => (spy(), voucherCounts(0))),
    )
    renderDashboard()
    await screen.findByRole('alert')
    await new Promise((r) => setTimeout(r, 30))
    expect(spy).not.toHaveBeenCalled()
  })

  it('Đăng xuất: xoá token và gọi onLogout', async () => {
    localStorage.setItem('accessToken', 'a')
    localStorage.setItem('refreshToken', 'r')
    server.use(http.get(URL, () => ok()))
    const { user, onLogout } = renderDashboard()
    await screen.findByTestId('point-balance')
    await user.click(screen.getByRole('button', { name: 'Mở menu tài khoản' }))
    await user.click(screen.getByRole('menuitem', { name: 'Đăng xuất' }))
    expect(onLogout).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('accessToken')).toBeNull()
    expect(localStorage.getItem('refreshToken')).toBeNull()
  })

  it('401 UNAUTHENTICATED: xoá token, quay về đăng nhập', async () => {
    sessionStorage.setItem('accessToken', 'expired')
    server.use(http.get(URL, () => fail(401, 'UNAUTHENTICATED')))
    const { onLogout } = renderDashboard()
    await vi.waitFor(() => expect(onLogout).toHaveBeenCalledTimes(1))
    expect(sessionStorage.getItem('accessToken')).toBeNull()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    [403, 'FORBIDDEN', 'Trang này chỉ dành cho khách hàng.'],
    [404, 'NOT_FOUND', 'Không tìm thấy hồ sơ hội viên của bạn. Nếu bạn chưa tham gia quán nào, bấm "Chọn quán" ở góc trên để tham gia.'],
    [423, 'ACCOUNT_LOCKED', 'Tài khoản đang bị khóa, vui lòng liên hệ quán.'],
    [500, 'INTERNAL_ERROR', 'Có lỗi xảy ra, vui lòng thử lại.'],
  ])('%i %s: hiện thông báo theo error.code', async (status, code, text) => {
    server.use(http.get(URL, () => fail(status, code)))
    renderDashboard()
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
  })

  it('mất mạng: báo NETWORK_ERROR, bấm Thử lại thì tải lại thành công', async () => {
    let calls = 0
    server.use(
      http.get(URL, () => {
        calls++
        return calls === 1 ? HttpResponse.error() : ok()
      }),
    )
    const { user } = renderDashboard()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByTestId('point-balance')).toHaveTextContent('1.250')
    expect(calls).toBe(2)
  })

  it('menu dọc: rê chuột thì mở rộng (bóp nội dung), rời ra thì thu gọn; không có nút ghim; phím ↑/↓ chuyển mục', async () => {
    server.use(http.get(URL, () => ok()))
    const user = userEvent.setup()
    renderDashboard()
    await screen.findByTestId('point-balance')
    const menu = screen.getByRole('navigation', { name: 'Menu chính' })
    const rail = menu.parentElement!
    expect(within(menu).queryByRole('button', { name: /menu/i })).not.toBeInTheDocument() // bỏ nút mũi tên
    expect(rail).not.toHaveClass('is-wide')
    // Lướt qua nhanh (< 150ms) thì không mở
    await user.hover(menu)
    expect(rail).not.toHaveClass('is-wide')
    await user.unhover(menu)
    await new Promise((r) => setTimeout(r, 200))
    expect(rail).not.toHaveClass('is-wide')
    // Dừng chuột trên menu → mở sau 150ms
    await user.hover(menu)
    await vi.waitFor(() => expect(rail).toHaveClass('is-wide'))
    await user.unhover(menu)
    expect(rail).not.toHaveClass('is-wide')

    within(menu).getByRole('button', { name: 'Trang chủ' }).focus()
    await vi.waitFor(() => expect(rail).toHaveClass('is-wide')) // Tab vào menu cũng mở
    await user.keyboard('{ArrowDown}')
    expect(within(menu).getByRole('button', { name: 'Ví điểm & Tích lũy' })).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(within(menu).getByRole('button', { name: 'Hỗ trợ' })).toHaveFocus() // vòng lại mục cuối
  })

  it('lời chào chỉ hiện một lần, trên thanh đầu', async () => {
    server.use(http.get(URL, () => ok()))
    renderDashboard()
    await screen.findByTestId('point-balance')
    expect(screen.getAllByText(/Chào buổi/)).toHaveLength(1)
  })

  it('menu dọc: bấm chọn mục khi chuột còn trên menu → màn mới menu vẫn mở; di chuột ra ngoài thì thu gọn', async () => {
    server.use(http.get(URL, () => ok()))
    const user = userEvent.setup()
    renderDashboard()
    await screen.findByTestId('point-balance')
    const menu0 = screen.getByRole('navigation', { name: 'Menu chính' })
    await user.hover(menu0)
    await vi.waitFor(() => expect(menu0.parentElement).toHaveClass('is-wide'))
    cleanup() // giả lập chuyển màn: mỗi màn dựng lại CustomerLayout
    renderDashboard()
    await screen.findByTestId('point-balance')
    const rail = screen.getByRole('navigation', { name: 'Menu chính' }).parentElement!
    expect(rail).toHaveClass('is-wide')
    await user.pointer({ target: screen.getByTestId('point-balance') })
    await vi.waitFor(() => expect(rail).not.toHaveClass('is-wide'))
  })

  it('menu tài khoản: ↓ mở và vào mục đầu, ↑/↓ Home/End chuyển mục, Esc gập lại trả focus về ảnh; bấm ra ngoài thì đóng', async () => {
    server.use(http.get(URL, () => ok()))
    const { user } = renderDashboard()
    await screen.findByTestId('point-balance')
    const av = screen.getByRole('button', { name: 'Mở menu tài khoản' })
    expect(av).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu', { name: 'Tài khoản' })).not.toBeInTheDocument() // đang gập (aria-hidden)
    av.focus()
    await user.keyboard('{ArrowDown}')
    expect(av).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: 'Tài khoản' })
    expect(menu).toHaveTextContent(example.customer.fullName)
    await vi.waitFor(() => expect(within(menu).getByRole('menuitem', { name: 'Hồ sơ cá nhân' })).toHaveFocus())
    await user.keyboard('{ArrowUp}')
    expect(within(menu).getByRole('menuitem', { name: 'Đăng xuất' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(within(menu).getByRole('menuitem', { name: 'Hồ sơ cá nhân' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(within(menu).getByRole('menuitem', { name: 'Đăng xuất' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(av).toHaveAttribute('aria-expanded', 'false')
    expect(av).toHaveFocus()
    await user.click(av)
    expect(av).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByTestId('point-balance'))
    expect(av).toHaveAttribute('aria-expanded', 'false')
  })
})
