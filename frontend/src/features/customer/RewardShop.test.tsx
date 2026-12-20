import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import RewardShop from './RewardShop'

const DASHBOARD_URL = '/api/v1/me/dashboard'
const REWARDS_URL = '/api/v1/rewards'
const REDEEM_URL = '/api/v1/rewards/:id/redeem'
const MINE_URL = '/api/v1/me/redemptions'
const DAY = 24 * 3600 * 1000

const customer = {
  id: 'c1',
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
}

// components.schemas.Reward (docs-api/rewards.yaml)
const rw = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  description: `Mô tả ${name}`,
  imageUrl: null,
  requiredPoints: 450,
  remainingQuantity: 35,
  startAt: null,
  endAt: null,
  conditions: '',
  pickupDays: 30,
  outOfStock: false,
  redeemLimit: null,
  myUsage: { holding: false, used: 0 },
  blockedReason: null,
  canRedeem: true,
  ...extra,
})
const pocket = rw('r1', '01 Giờ chơi Bida Pocket tiêu chuẩn')
const gloves = rw('r2', 'Găng tay Predator', { requiredPoints: 850, remainingQuantity: 12, pickupDays: 14 })
const bag = rw('r3', 'Bao gậy Bida 2x4', { requiredPoints: 1500, canRedeem: false })
const soldOut = rw('r4', 'Voucher Carom', { requiredPoints: 200, remainingQuantity: 0, outOfStock: true, canRedeem: false })

// components.schemas.Redemption
const rd = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  redemptionCode: `RED-2026-0000${id}`,
  status: 'PENDING',
  pointsUsed: 450,
  createdAt: '2026-11-21T07:20:00.000Z', // 14:20 21/11/2026 giờ VN
  pickupDeadline: new Date(Date.now() + 29 * DAY + 3600 * 1000).toISOString(),
  verifiedAt: null,
  verifiedByName: null,
  cancelReason: '',
  cancelledAt: null,
  refundedPoints: 0,
  reward: { id: 'r1', name: '01 Giờ chơi Bida Pocket tiêu chuẩn', description: '', imageUrl: null },
  ...extra,
})
const byTab: Record<string, unknown[]> = {
  pending: [rd('1')],
  completed: [
    rd('2', {
      status: 'COMPLETED',
      pointsUsed: 180,
      verifiedAt: '2026-11-15T13:15:00.000Z',
      verifiedByName: 'Thu Hà POS',
      reward: { id: 'r5', name: 'Cà phê Muối', description: '', imageUrl: null },
    }),
  ],
  cancelled: [
    rd('3', { status: 'CANCELLED', pointsUsed: 200, refundedPoints: 200, cancelReason: 'Khách yêu cầu hủy', reward: { id: 'r4', name: 'Voucher Carom', description: '', imageUrl: null } }),
    rd('4', { status: 'EXPIRED', pickupDeadline: '2026-11-10T16:59:59.999Z' }),
  ],
}
const mineMeta = (total: number) => ({
  page: 1,
  limit: 12,
  total,
  counts: { pending: 1, completed: 4, cancelled: 2 },
  monthStats: { count: 2, points: 650 },
  pointBalance: 1250,
})

// Example 201 RedeemResponse
const redeemResult = {
  redemption: rd('9', {
    redemptionCode: 'RED-2026-00001',
    createdAt: '2026-11-22T07:20:00.000Z',
    pickupDeadline: '2026-12-22T16:59:59.999Z',
  }),
  pointBalance: 800,
  remainingQuantity: 34,
}

const fail = (status: number, code: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message: 'x', details } }, { status })

type Redeem = { id: string; key: string | null; body: string }

function setup({
  rewards = (p: URLSearchParams) => {
    const items = p.get('affordable') === 'true' ? [pocket, gloves] : [pocket, gloves, bag, soldOut]
    return HttpResponse.json({ success: true, data: items, meta: { page: 1, limit: 12, total: items.length, pointBalance: 1250 } })
  },
  redeem = (_r: Redeem) => HttpResponse.json({ success: true, data: redeemResult }, { status: 201 }) as Response,
}: {
  rewards?: (p: URLSearchParams) => Response
  redeem?: (r: Redeem) => Response | Promise<Response>
} = {}) {
  const rewardCalls: Record<string, string>[] = []
  const mineCalls: Record<string, string>[] = []
  const redeems: Redeem[] = []
  server.use(
    http.get(DASHBOARD_URL, () => HttpResponse.json({ success: true, data: { customer, recentTransactions: [] } })),
    http.get(REWARDS_URL, ({ request }) => {
      const p = new URL(request.url).searchParams
      rewardCalls.push(Object.fromEntries(p))
      return rewards(p)
    }),
    http.get(MINE_URL, ({ request }) => {
      const p = new URL(request.url).searchParams
      mineCalls.push(Object.fromEntries(p))
      const items = byTab[p.get('status') ?? 'pending']
      return HttpResponse.json({ success: true, data: items, meta: mineMeta(items.length) })
    }),
    http.post(REDEEM_URL, async ({ request, params }) => {
      const r = { id: String(params.id), key: request.headers.get('Idempotency-Key'), body: await request.text() }
      redeems.push(r)
      return redeem(r)
    }),
  )
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  render(<RewardShop onLogout={onLogout} onNavigate={onNavigate} />)
  return { rewardCalls, mineCalls, redeems, onLogout, onNavigate, user: userEvent.setup() }
}

const catalog = () => screen.findByRole('list', { name: 'Danh sách quà' })
const card = async (name: string) => within(await catalog()).getByRole('listitem', { name })

async function openConfirm(user: ReturnType<typeof userEvent.setup>, name = '01 Giờ chơi Bida Pocket tiêu chuẩn') {
  await user.click(within(await card(name)).getByRole('button', { name: 'Đổi quà ngay' }))
  return screen.getByRole('dialog', { name: 'Xác nhận đổi quà tặng' })
}

describe('RewardShop (M13: GET /rewards, POST /rewards/{id}/redeem, GET /me/redemptions)', () => {
  it('thẻ hội viên: tên, hạng, mã, số dư thật; "Đã đổi tháng này"; số quà chờ nhận; menu đang chọn', async () => {
    setup()
    expect(screen.getByRole('status', { name: 'Đang tải đổi quà' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 1, name: 'Nguyễn Văn Minh' })).toBeInTheDocument()
    const hero = screen.getByRole('region', { name: 'Thẻ hội viên' })
    expect(hero).toHaveTextContent('Member')
    expect(hero).toHaveTextContent('Mã TV: KH000001')
    expect(screen.getByTestId('shop-balance')).toHaveTextContent('1.250')
    expect(await screen.findByTestId('month-stats')).toHaveTextContent('2 quà tặng (650 điểm)')
    expect(within(hero).getByRole('button', { name: 'Quà của tôi 1' })).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Menu chính' })).getByRole('button', { name: 'Đổi quà & Dịch vụ' })).toHaveAttribute('aria-current',
      'page',
    )
  })

  it('danh mục: mặc định chỉ quà đủ điểm (affordable=true); thẻ quà có điểm, tồn kho, hạn nhận', async () => {
    const { rewardCalls } = setup()
    const c = await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    expect(rewardCalls[0]).toEqual({ affordable: 'true', page: '1', limit: '12' })
    expect(screen.getByRole('checkbox', { name: /Chỉ hiện quà đủ điểm đổi \(≤ 1\.250 điểm\)/ })).toBeChecked()
    expect(c).toHaveTextContent('450 điểm')
    expect(c).toHaveTextContent('Còn 35 phần')
    expect(c).toHaveTextContent('Hạn nhận: 30 ngày')
    expect(within(await card('Găng tay Predator')).getByText('Chỉ còn 12 phần')).toBeInTheDocument()
  })

  it('bỏ "chỉ quà đủ điểm": thẻ thiếu điểm có tiến độ + nút khoá "Còn thiếu N điểm"; hết hàng khoá "Hết quà"', async () => {
    const { rewardCalls, user } = setup()
    await catalog()
    await user.click(screen.getByRole('checkbox', { name: /Chỉ hiện quà đủ điểm đổi/ }))
    const b = await card('Bao gậy Bida 2x4')
    expect(rewardCalls.at(-1)).toEqual({ page: '1', limit: '12' })
    expect(b).toHaveTextContent('Cần 1.500 điểm')
    expect(b).toHaveTextContent('Tích lũy: 1.250 / 1.500')
    expect(within(b).getByRole('progressbar', { name: 'Tiến độ tích điểm' })).toHaveAttribute('aria-valuenow', '83')
    expect(within(b).getByRole('button', { name: 'Còn thiếu 250 điểm' })).toBeDisabled()
    const s = await card('Voucher Carom')
    expect(within(s).getByRole('button', { name: 'Hết quà' })).toBeDisabled()
  })

  it('giới hạn đổi: đang giữ quà chưa nhận → khoá "Đang giữ quà"; hết lượt → khoá "Đã đổi đủ"; còn lượt hiện "bạn đã đổi N"', async () => {
    const holding = rw('h1', 'Cà phê Muối', { requiredPoints: 180, myUsage: { holding: true, used: 0 }, blockedReason: 'HOLDING_UNUSED', canRedeem: false })
    const full = rw('h2', 'Combo Bia', { requiredPoints: 320, redeemLimit: { count: 2, period: 'MONTH' }, myUsage: { holding: false, used: 2 }, blockedReason: 'PERIOD_LIMIT', canRedeem: false })
    const left = rw('h3', 'Nước suối', { requiredPoints: 50, redeemLimit: { count: 1, period: 'DAY' }, myUsage: { holding: false, used: 0 } })
    setup({ rewards: () => HttpResponse.json({ success: true, data: [holding, full, left], meta: { page: 1, limit: 12, total: 3, pointBalance: 1250 } }) })
    const h = await card('Cà phê Muối')
    expect(within(h).getByRole('button', { name: /Đang giữ quà, nhận rồi đổi tiếp/ })).toBeDisabled()
    const f = await card('Combo Bia')
    expect(f).toHaveTextContent('Giới hạn 2 lần/tháng · bạn đã đổi 2')
    expect(within(f).getByRole('button', { name: /Đã đổi đủ 2 lần\/tháng/ })).toBeDisabled()
    const l = await card('Nước suối')
    expect(l).toHaveTextContent('Giới hạn 1 lần/ngày · bạn đã đổi 0')
    expect(within(l).getByRole('button', { name: /Đổi quà ngay/ })).toBeEnabled()
  })

  it('chip khoảng điểm + ô tìm kiếm gửi đúng tham số, về trang 1', async () => {
    const { rewardCalls, user } = setup()
    await catalog()
    await user.click(screen.getByRole('button', { name: '200 - 500 điểm' }))
    await waitFor(() => expect(rewardCalls.at(-1)).toEqual({ minPoints: '200', maxPoints: '500', affordable: 'true', page: '1', limit: '12' }))
    await user.click(screen.getByRole('button', { name: 'Dưới 200 điểm' }))
    await waitFor(() => expect(rewardCalls.at(-1)).toEqual({ maxPoints: '199', affordable: 'true', page: '1', limit: '12' }))
    await user.click(screen.getByRole('button', { name: 'Trên 1.000 điểm' }))
    await waitFor(() => expect(rewardCalls.at(-1)).toEqual({ minPoints: '1001', affordable: 'true', page: '1', limit: '12' }))
    await user.type(screen.getByRole('searchbox', { name: 'Tìm quà tặng' }), ' găng ')
    await waitFor(() => expect(rewardCalls.at(-1)).toEqual({ q: 'găng', minPoints: '1001', affordable: 'true', page: '1', limit: '12' }))
  })

  it('không có quà phù hợp khi đang lọc "đủ điểm" → gợi ý bỏ lọc', async () => {
    setup({ rewards: () => HttpResponse.json({ success: true, data: [], meta: { page: 1, limit: 12, total: 0, pointBalance: 1250 } }) })
    expect(await screen.findByText('Không có quà nào phù hợp.')).toBeInTheDocument()
    expect(screen.getByText(/Thử bỏ chọn "Chỉ hiện quà đủ điểm đổi"/)).toBeInTheDocument()
  })

  it('modal xác nhận: số dư, điểm trừ, số dư còn lại, hạn nhận; "Hủy bỏ" → không gọi API', async () => {
    const { redeems, user } = setup()
    const dialog = await openConfirm(user)
    expect(dialog).toHaveTextContent('Số dư hiện có:1.250 điểm')
    expect(dialog).toHaveTextContent('Điểm trừ quy đổi:−450 điểm')
    expect(dialog).toHaveTextContent('Số dư còn lại sau khi đổi:800 điểm')
    expect(dialog).toHaveTextContent('Hạn nhận quà tại quầy: 30 ngày kể từ lúc đổi')
    await user.click(within(dialog).getByRole('button', { name: 'Hủy bỏ' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(redeems).toHaveLength(0)
  })

  it('xác nhận đổi: POST có Idempotency-Key, không gửi body; modal thành công có QR + mã + hạn nhận; số dư cập nhật', async () => {
    sessionStorage.setItem('accessToken', 'tok')
    const { redeems, rewardCalls, user } = setup()
    const dialog = await openConfirm(user)
    const before = rewardCalls.length
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận đổi quà' }))

    const ok = await screen.findByRole('dialog', { name: 'Đổi quà thành công!' })
    expect(redeems).toHaveLength(1)
    expect(redeems[0].id).toBe('r1')
    expect(redeems[0].key).toMatch(/^[0-9a-f-]{36}$/)
    expect(redeems[0].body).toBe('')
    expect(within(ok).getByRole('img', { name: 'Mã QR nhận quà RED-2026-00001' })).toBeInTheDocument()
    expect(ok).toHaveTextContent('RED-2026-00001')
    expect(ok).toHaveTextContent('Hết hạn vào 23:59 - 22/12/2026')
    expect(screen.getByTestId('shop-balance')).toHaveTextContent('800')
    await waitFor(() => expect(rewardCalls.length).toBeGreaterThan(before))
  })

  it('"Chép" → "Đã chép!" + toast; mã nằm trong clipboard', async () => {
    const { user } = setup()
    await user.click(within(await openConfirm(user)).getByRole('button', { name: 'Xác nhận đổi quà' }))
    const ok = await screen.findByRole('dialog', { name: 'Đổi quà thành công!' })
    await user.click(within(ok).getByRole('button', { name: 'Chép' }))
    expect(within(ok).getByRole('button', { name: 'Đã chép!' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Đã sao chép mã quà tặng!')
    expect(await navigator.clipboard.readText()).toBe('RED-2026-00001')
  })

  it('"Xem trong Quà của tôi" → tab Chờ nhận có lượt vừa đổi', async () => {
    const { mineCalls, user } = setup()
    await user.click(within(await openConfirm(user)).getByRole('button', { name: 'Xác nhận đổi quà' }))
    await user.click(await screen.findByRole('button', { name: 'Xem trong Quà của tôi' }))
    const list = await screen.findByRole('list', { name: 'Danh sách quà của tôi' })
    expect(within(list).getByText(/RED-2026-00001/)).toBeInTheDocument()
    expect(mineCalls.at(-1)).toEqual({ status: 'pending', page: '1', limit: '12' })
    expect(screen.getByRole('button', { name: 'Chờ nhận (1)' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('bấm xác nhận nhiều lần khi đang gửi → chỉ 1 request, nút "Đang xử lý..."', async () => {
    let release: () => void = () => {}
    const { redeems, user } = setup({
      redeem: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(HttpResponse.json({ success: true, data: redeemResult }, { status: 201 }))
        }),
    })
    const dialog = await openConfirm(user)
    const btn = within(dialog).getByRole('button', { name: 'Xác nhận đổi quà' })
    await user.click(btn)
    expect(btn).toHaveTextContent('Đang xử lý...')
    expect(btn).toBeDisabled()
    await user.click(btn)
    expect(redeems).toHaveLength(1)
    release()
    expect(await screen.findByRole('dialog', { name: 'Đổi quà thành công!' })).toBeInTheDocument()
  })

  it.each([
    [409, 'SOLD_OUT', undefined, 'Quà vừa hết trong lúc bạn xác nhận. Bạn chưa bị trừ điểm.'],
    [422, 'INSUFFICIENT_POINTS', [{ pointsRequired: 450, pointBalance: 120 }], 'Không đủ điểm (cần 450 điểm, ví hiện có 120 điểm). Bạn chưa bị trừ điểm.'],
    [404, 'NOT_FOUND', undefined, 'Quà này không còn được đổi.'],
    [422, 'CLAIM_LIMIT_REACHED', [{ reason: 'HOLDING_UNUSED' }], 'Bạn đang giữ quà này chưa nhận. Hãy nhận quà tại quầy trước khi đổi tiếp.'],
    [422, 'CLAIM_LIMIT_REACHED', [{ reason: 'PERIOD_LIMIT', limit: 2, period: 'WEEK', used: 2 }], 'Quà này mỗi khách chỉ đổi 2 lần/tuần, bạn đã đổi đủ.'],
    [500, 'INTERNAL_ERROR', undefined, 'Có lỗi xảy ra, vui lòng thử lại.'],
  ])('lỗi đổi quà %i %s → báo trong modal, không đóng modal', async (status, code, details, message) => {
    const { user } = setup({ redeem: () => fail(status, code, details) })
    const dialog = await openConfirm(user)
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận đổi quà' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('dialog', { name: 'Xác nhận đổi quà tặng' })).toBeInTheDocument()
  })

  it('mất mạng → xác nhận lại gửi CÙNG Idempotency-Key', async () => {
    let n = 0
    const { redeems, user } = setup({
      redeem: () => {
        n += 1
        return n === 1 ? HttpResponse.error() : HttpResponse.json({ success: true, data: redeemResult }, { status: 201 })
      },
    })
    const dialog = await openConfirm(user)
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận đổi quà' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận đổi quà' }))
    await screen.findByRole('dialog', { name: 'Đổi quà thành công!' })
    expect(redeems[1].key).toBe(redeems[0].key)
  })

  it('Quà của tôi: chờ nhận (hạn nhận, mở QR), đã nhận (nhân viên), đã hủy/hết hạn (lý do, hoàn điểm)', async () => {
    const { mineCalls, user } = setup()
    await screen.findByTestId('month-stats')
    await user.click(screen.getByRole('button', { name: /^Quà của tôi/ }))

    const pending = within(await screen.findByRole('list', { name: 'Danh sách quà của tôi' })).getByRole('listitem')
    expect(pending).toHaveTextContent('CHỜ NHẬN TẠI QUẦY')
    expect(pending).toHaveTextContent('Mã đổi: RED-2026-00001')
    expect(pending).toHaveTextContent('Đã đổi vào lúc 14:20 - 21/11/2026 (−450 điểm)')
    expect(pending).toHaveTextContent(/Hết hạn nhận sau: 30 ngày nữa \(đến 23:59|Hết hạn nhận sau: 30 ngày nữa \(đến \d{2}:\d{2}/)
    await user.click(within(pending).getByRole('button', { name: 'Mở mã QR nhận quà' }))
    const qr = screen.getByRole('dialog', { name: 'Mã QR nhận quà' })
    expect(within(qr).getByRole('img', { name: 'Mã QR nhận quà RED-2026-00001' })).toBeInTheDocument()
    await user.click(within(qr).getByRole('button', { name: 'Xong' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Đã nhận (4)' }))
    await waitFor(() => expect(mineCalls.at(-1)?.status).toBe('completed'))
    const done = await screen.findByRole('listitem', { name: 'Cà phê Muối' })
    expect(done).toHaveTextContent('ĐÃ NHẬN')
    expect(done).toHaveTextContent('Đã nhận lúc 20:15 - 15/11/2026 (Nhân viên: Thu Hà POS)')
    expect(done).toHaveTextContent('−180 điểm')

    await user.click(screen.getByRole('button', { name: 'Đã hủy / Hết hạn (2)' }))
    const refunded = await screen.findByRole('listitem', { name: 'Voucher Carom' })
    expect(refunded).toHaveTextContent('ĐÃ HOÀN ĐIỂM')
    expect(refunded).toHaveTextContent('Lý do hủy: Khách yêu cầu hủy')
    expect(refunded).toHaveTextContent('+200 điểm')
    const expired = screen.getByRole('listitem', { name: '01 Giờ chơi Bida Pocket tiêu chuẩn' })
    expect(expired).toHaveTextContent('QUÁ HẠN NHẬN')
    expect(expired).toHaveTextContent('Hết hạn nhận lúc 23:59 - 10/11/2026 · Chưa hoàn điểm')
  })

  it('không hiện dữ liệu demo của Stitch (danh mục, trị giá, tỷ lệ quy đổi, điểm hết hạn)', async () => {
    setup()
    await catalog()
    for (const t of [/Trị giá/, /Tỷ lệ quy đổi/, /sẽ hết hạn vào/, /Giờ chơi Bida$/, /Đồ uống Lounge Bar/, /Phụ kiện cơ thủ/, /125\.000đ/]) {
      expect(screen.queryByText(t)).not.toBeInTheDocument()
    }
  })

  it('401 → xoá token, về đăng nhập', async () => {
    localStorage.setItem('accessToken', 'old')
    server.use(
      http.get(DASHBOARD_URL, () => fail(401, 'UNAUTHENTICATED')),
      http.get(REWARDS_URL, () => fail(401, 'UNAUTHENTICATED')),
      http.get(MINE_URL, () => fail(401, 'UNAUTHENTICATED')),
    )
    const onLogout = vi.fn()
    render(<RewardShop onLogout={onLogout} onNavigate={vi.fn()} />)
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('423 hồ sơ khoá → thông báo lỗi trang', async () => {
    server.use(
      http.get(DASHBOARD_URL, () => fail(423, 'ACCOUNT_LOCKED')),
      http.get(REWARDS_URL, () => fail(423, 'ACCOUNT_LOCKED')),
      http.get(MINE_URL, () => fail(423, 'ACCOUNT_LOCKED')),
    )
    render(<RewardShop onLogout={vi.fn()} onNavigate={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Tài khoản đang bị khóa, vui lòng liên hệ quán.')
  })

  it('danh mục lỗi → báo lỗi trong khối, "Thử lại" tải lại', async () => {
    let fails = true
    const { user } = setup({
      rewards: () =>
        fails
          ? fail(500, 'INTERNAL_ERROR')
          : HttpResponse.json({ success: true, data: [pocket], meta: { page: 1, limit: 12, total: 1, pointBalance: 1250 } }),
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Có lỗi xảy ra')
    fails = false
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await card('01 Giờ chơi Bida Pocket tiêu chuẩn')).toBeInTheDocument()
  })
})
