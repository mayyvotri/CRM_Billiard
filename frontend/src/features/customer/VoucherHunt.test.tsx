import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { setRealtimeForTest } from '../../realtime/socket'
import VoucherHunt from './VoucherHunt'

const DASHBOARD_URL = '/api/v1/me/dashboard'
const LIST_URL = '/api/v1/campaigns'
const CLAIM_URL = '/api/v1/campaigns/:id/claim'

const H = 3600 * 1000
const iso = (ms: number) => new Date(Date.now() + ms).toISOString()

const customer = {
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
}

// Trường theo components.schemas.Campaign (docs-api/campaigns.yaml)
const mk = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  description: `Mô tả ${name}`,
  bannerUrl: null,
  campaignType: 'GENERAL',
  claimMode: 'FREE',
  pointsRequired: 0,
  announceAt: iso(-48 * H),
  claimStartAt: iso(-24 * H),
  claimEndAt: iso(26 * H),
  maxClaimsPerCustomer: 1,
  displayStatus: 'ACTIVE',
  totalQuantity: 100,
  remainingQuantity: 60,
  myClaimedCount: 0,
  canClaim: true,
  ...extra,
})

const soldOut = mk('c0', 'Cú Đêm Deal', { displayStatus: 'SOLD_OUT', remainingQuantity: 0, totalQuantity: 150, canClaim: false, claimEndAt: iso(2 * H) })
const free = mk('c1', 'Giờ vàng Pocket')
const points = mk('c2', 'Happy Hour Carom', { claimMode: 'POINTS', pointsRequired: 200, totalQuantity: 200, remainingQuantity: 64, claimEndAt: iso(30 * H) })
const tooExpensive = mk('c3', 'Vé Master Cup', { claimMode: 'POINTS', pointsRequired: 2000, canClaim: false, claimEndAt: iso(40 * H) })
const claimedFull = mk('c4', 'Tân hội viên', { myClaimedCount: 1, canClaim: false, claimEndAt: iso(50 * H) })
const upcoming = mk('u1', 'Happy Hour Lounge', {
  displayStatus: 'UPCOMING',
  claimStartAt: '2026-12-01T13:00:00.000Z', // 20:00 giờ VN
  claimEndAt: '2026-12-05T13:00:00.000Z',
  totalQuantity: 50,
  remainingQuantity: 50,
  canClaim: false,
})
const ended = mk('e1', 'Tuần lễ khai trương', {
  displayStatus: 'ENDED',
  claimStartAt: '2026-06-01T01:00:00.000Z',
  claimEndAt: '2026-06-15T10:00:00.000Z',
  canClaim: false,
})

const counts = { active: 5, upcoming: 1, ended: 1 }
const meta = (total: number, extra: Record<string, unknown> = {}) => ({
  page: 1,
  limit: 12,
  total,
  counts,
  pointBalance: 1250,
  serverTime: new Date().toISOString(),
  ...extra,
})
const byTab: Record<string, unknown[]> = {
  active: [soldOut, free, points, tooExpensive, claimedFull],
  upcoming: [upcoming],
  ended: [ended],
}

// Example ClaimResponse (docs-api/campaigns.yaml)
const claimResult = (pointsUsed: number, pointBalance: number) => ({
  customerVoucher: {
    id: 'cv1',
    voucherCode: 'VCK7M2Q9XA4P',
    status: 'AVAILABLE',
    claimMode: pointsUsed ? 'POINTS' : 'FREE',
    pointsUsed,
    issuedAt: '2026-11-22T07:30:00.000Z',
    expiresAt: '2026-11-29T07:30:00.000Z',
    voucher: {
      id: 'v1',
      name: 'Giảm 50.000đ giờ chơi',
      description: '',
      discountType: 'FIXED',
      discountValue: 50000,
      maxDiscountAmount: null,
      minInvoiceAmount: 0,
    },
  },
  pointsUsed,
  pointBalance,
  campaign: { id: 'c1', remainingQuantity: 59, myClaimedCount: 1 },
})

const fail = (status: number, code: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message: 'x', details } }, { status })

type Claim = { id: string; key: string | null; auth: string | null }

function setup({
  list = (p: URLSearchParams) => {
    const items = byTab[p.get('tab') ?? 'active'] ?? []
    return HttpResponse.json({ success: true, data: items, meta: meta(items.length) })
  },
  claim = (_c: Claim) => HttpResponse.json({ success: true, data: claimResult(0, 1250) }, { status: 201 }) as Response,
  initialView = 'hunt',
}: {
  list?: (p: URLSearchParams) => Response
  claim?: (c: Claim) => Response | Promise<Response>
  initialView?: 'hunt' | 'mine'
} = {}) {
  const listCalls: URLSearchParams[] = []
  const claims: Claim[] = []
  server.use(
    http.get(DASHBOARD_URL, () => HttpResponse.json({ success: true, data: { customer, recentTransactions: [] } })),
    http.get(LIST_URL, ({ request }) => {
      const p = new URL(request.url).searchParams
      listCalls.push(p)
      return list(p)
    }),
    http.post(CLAIM_URL, ({ request, params }) => {
      const c = { id: String(params.id), key: request.headers.get('Idempotency-Key'), auth: request.headers.get('Authorization') }
      claims.push(c)
      return claim(c)
    }),
  )
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  render(<VoucherHunt onLogout={onLogout} onNavigate={onNavigate} initialView={initialView} />)
  return { listCalls, claims, onLogout, onNavigate, user: userEvent.setup() }
}

// Danh sách chính = lần gọi có page (hero gọi tab=active&limit=20, không có page)
const gridCalls = (calls: URLSearchParams[]) => calls.filter((p) => p.has('page')).map((p) => Object.fromEntries(p))
const grid = () => screen.findByRole('list', { name: 'Danh sách chiến dịch' })
const card = async (name: string) => within(await grid()).getByRole('listitem', { name })

describe('VoucherHunt (M12: GET /campaigns + POST /campaigns/{id}/claim)', () => {
  it('tiêu đề, điểm thật của khách, menu "Săn Voucher" đang chọn', async () => {
    setup()
    expect(screen.getByRole('status', { name: 'Đang tải săn voucher' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 1, name: 'Săn Voucher & Giờ Vàng Ưu Đãi' })).toBeInTheDocument()
    expect(screen.getByTestId('hunt-points')).toHaveTextContent('1.250 điểm')
    expect(within(screen.getByRole('navigation', { name: 'Menu chính' })).getByRole('button', { name: 'Săn Voucher' })).toHaveAttribute('aria-current',
      'page',
    )
  })

  it('hero: chương trình ACTIVE gần hết hạn nhất (bỏ qua hết suất), tồn kho, đếm ngược theo giờ server, giới hạn', async () => {
    // Giờ máy chậm hơn giờ server 2 tiếng → đếm ngược phải theo server
    const realNow = Date.now()
    const heroCampaign = { ...free, claimEndAt: new Date(realNow + 26 * H).toISOString() }
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(realNow - 2 * H)
    setup({
      list: (p) => {
        const items = p.get('tab') === 'active' ? [soldOut, heroCampaign, points] : []
        return HttpResponse.json({ success: true, data: items, meta: meta(items.length, { serverTime: new Date(realNow).toISOString() }) })
      },
    })
    const hero = await screen.findByRole('region', { name: 'Khung giờ vàng' })
    expect(within(hero).getByRole('heading', { name: 'Giờ vàng Pocket' })).toBeInTheDocument()
    expect(hero).toHaveTextContent('Còn lại: 60/100 suất')
    expect(hero).toHaveTextContent('Còn 60%')
    const timer = within(hero).getByRole('timer', { name: 'Đếm ngược kết thúc đợt nhận' })
    expect(timer).toHaveTextContent(/01\s*Ngày/)
    expect(timer).toHaveTextContent(/02\s*Giờ/)
    expect(hero).toHaveTextContent('Mỗi tài khoản nhận tối đa 01 mã của chương trình này')
    expect(within(hero).getByRole('button', { name: /Nhận ngay \(Miễn phí\)/ })).toBeEnabled()
    nowSpy.mockRestore()
  })

  it('không có chương trình đang mở → hero báo trống', async () => {
    setup({ list: () => HttpResponse.json({ success: true, data: [], meta: meta(0) }) })
    const hero = await screen.findByRole('region', { name: 'Khung giờ vàng' })
    expect(hero).toHaveTextContent('Chưa có khung giờ vàng nào đang mở')
    expect(await screen.findByText('Hiện chưa có chiến dịch nào đang mở.')).toBeInTheDocument()
  })

  it('tab Đang mở: số đếm, trạng thái từng thẻ (hết suất, đã nhận đủ, thiếu điểm, đổi điểm)', async () => {
    const { listCalls } = setup()
    await grid()
    expect(gridCalls(listCalls)[0]).toEqual({ tab: 'active', page: '1', limit: '12' })

    const tabs = screen.getByRole('group', { name: 'Trạng thái chiến dịch' })
    expect(within(tabs).getByRole('button', { name: 'Đang mở 5' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(tabs).getByRole('button', { name: 'Sắp mở 1' })).toBeInTheDocument()
    expect(within(tabs).getByRole('button', { name: 'Đã kết thúc 1' })).toBeInTheDocument()

    const sold = await card('Cú Đêm Deal')
    expect(within(sold).getByRole('heading', { name: 'Cú Đêm Deal' })).toHaveClass('line-through')
    expect(within(sold).getByText('ĐÃ HẾT LƯỢT')).toBeInTheDocument()
    expect(within(sold).getByRole('button', { name: 'Hết suất nhận' })).toBeDisabled()

    expect(within(await card('Giờ vàng Pocket')).getByRole('button', { name: /Nhận ngay \(Miễn phí\)/ })).toBeEnabled()
    expect(within(await card('Happy Hour Carom')).getByRole('button', { name: /Đổi 200 điểm \(Ví còn 1\.250 điểm\)/ })).toBeEnabled()
    expect(within(await card('Happy Hour Carom')).getByText('ĐỔI 200 ĐIỂM')).toBeInTheDocument()
    expect(within(await card('Vé Master Cup')).getByRole('button', { name: /Cần 2\.000 điểm/ })).toBeDisabled()
    expect(within(await card('Tân hội viên')).getByRole('button', { name: 'Bạn đã nhận đủ lượt' })).toBeDisabled()
    expect(within(await card('Happy Hour Carom')).getByRole('progressbar', { name: 'Tỷ lệ đã nhận' })).toHaveAttribute('aria-valuenow', '68')
  })

  it('tab Sắp mở: "Mở lúc HH:mm" khoá, "Nhắc tôi" Sắp ra mắt; tab Đã kết thúc: "Chiến dịch đã khép lại"', async () => {
    const { listCalls, user } = setup()
    await grid()
    await user.click(screen.getByRole('button', { name: /^Sắp mở/ }))
    const up = await card('Happy Hour Lounge')
    expect(gridCalls(listCalls).at(-1)).toEqual({ tab: 'upcoming', page: '1', limit: '12' })
    expect(within(up).getByRole('button', { name: 'Mở lúc 20:00 01/12/2026' })).toBeDisabled()
    expect(within(up).getByRole('button', { name: 'Nhắc tôi' })).toHaveAttribute('aria-disabled', 'true')
    expect(up).toHaveTextContent('Dự kiến: 50 suất')

    await user.click(screen.getByRole('button', { name: /^Đã kết thúc/ }))
    const end = await card('Tuần lễ khai trương')
    expect(within(end).getByRole('button', { name: 'Chiến dịch đã khép lại' })).toBeDisabled()
    expect(end).toHaveTextContent('Chương trình đã khép lại vào ngày 15/06/2026')
    expect(within(end).getByText('ĐÃ KẾT THÚC')).toBeInTheDocument()
  })

  it('pill hình thức → claimMode=FREE / POINTS, về trang 1', async () => {
    const { listCalls, user } = setup()
    await grid()
    await user.click(screen.getByRole('button', { name: 'Miễn phí (FREE)' }))
    await waitFor(() => expect(gridCalls(listCalls).at(-1)).toEqual({ tab: 'active', claimMode: 'FREE', page: '1', limit: '12' }))
    await user.click(screen.getByRole('button', { name: 'Đổi bằng điểm' }))
    await waitFor(() => expect(gridCalls(listCalls).at(-1)).toEqual({ tab: 'active', claimMode: 'POINTS', page: '1', limit: '12' }))
    expect(screen.getByRole('button', { name: 'Đổi bằng điểm' })).toHaveAttribute('aria-pressed', 'true')
    // Không có pill khu vực (campaign không có dữ liệu khu vực)
    expect(screen.queryByRole('button', { name: /Pocket|Carom 3 Băng|Lounge & Bar/ })).not.toBeInTheDocument()
  })

  it('nhận FREE: gửi Idempotency-Key + Bearer, toast thành công kèm mã, tải lại danh sách', async () => {
    sessionStorage.setItem('accessToken', 'tok123')
    const { claims, listCalls, user } = setup()
    const c = await card('Giờ vàng Pocket')
    const before = listCalls.length
    await user.click(within(c).getByRole('button', { name: /Nhận ngay/ }))

    const toast = await screen.findByRole('status')
    expect(toast).toHaveTextContent('Săn voucher thành công!')
    expect(toast).toHaveTextContent('Mã #VCK7M2Q9XA4P (Giảm 50.000đ giờ chơi) đã lưu vào Ví.')
    expect(toast).not.toHaveTextContent('điểm)')
    expect(within(toast).getByRole('button', { name: /Xem trong Voucher của tôi/ })).not.toHaveAttribute('aria-disabled')
    expect(claims).toHaveLength(1)
    expect(claims[0].id).toBe('c1')
    expect(claims[0].auth).toBe('Bearer tok123')
    expect(claims[0].key).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(listCalls.length).toBeGreaterThan(before))
    await user.click(within(toast).getByRole('button', { name: 'Đóng thông báo' }))
    expect(screen.queryByText('Săn voucher thành công!')).not.toBeInTheDocument()
  })

  it('đổi điểm: toast "(−200 điểm)", số điểm trên trang cập nhật theo pointBalance trả về', async () => {
    const { user } = setup({ claim: () => HttpResponse.json({ success: true, data: claimResult(200, 1050) }, { status: 201 }) })
    await user.click(within(await card('Happy Hour Carom')).getByRole('button', { name: /Đổi 200 điểm/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('(−200 điểm)')
    expect(screen.getByTestId('hunt-points')).toHaveTextContent('1.050 điểm')
  })

  it('đang gửi: nút khoá "Đang xử lý...", bấm nhiều lần chỉ gọi API 1 lần', async () => {
    let release: () => void = () => {}
    const { claims, user } = setup({
      claim: () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(HttpResponse.json({ success: true, data: claimResult(0, 1250) }, { status: 201 }))
        }),
    })
    const btn = within(await card('Giờ vàng Pocket')).getByRole('button', { name: /Nhận ngay/ })
    await user.click(btn)
    expect(btn).toHaveTextContent('Đang xử lý...')
    expect(btn).toBeDisabled()
    await user.click(btn)
    expect(claims).toHaveLength(1)
    release()
    expect(await screen.findByText('Săn voucher thành công!')).toBeInTheDocument()
  })

  it.each([
    [422, 'INSUFFICIENT_POINTS', [{ pointsRequired: 350, pointBalance: 120 }], 'Không đủ điểm thưởng (Cần 350 điểm, ví hiện có 120 điểm). Hãy chơi bida'],
    [422, 'CLAIM_LIMIT_REACHED', [{ maxClaimsPerCustomer: 1 }], 'Bạn đã nhận tối đa 01 voucher của chiến dịch này.'],
    [422, 'CLAIM_LIMIT_REACHED', undefined, 'Bạn đã nhận đủ số voucher của chiến dịch này.'],
    [409, 'SOLD_OUT', undefined, 'Rất tiếc, chiến dịch vừa hết suất nhận voucher.'],
    [422, 'CAMPAIGN_NOT_OPEN', undefined, 'Chiến dịch chưa mở hoặc đã kết thúc'],
    [404, 'NOT_FOUND', undefined, 'Chiến dịch không còn tồn tại.'],
    [500, 'INTERNAL_ERROR', undefined, 'Có lỗi xảy ra, vui lòng thử lại.'],
  ])('lỗi nhận %i %s → thông báo đúng', async (status, code, details, message) => {
    const { user } = setup({ claim: () => fail(status, code, details) })
    await user.click(within(await card('Giờ vàng Pocket')).getByRole('button', { name: /Nhận ngay/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
  })

  it('mất mạng → bấm lại gửi CÙNG Idempotency-Key; lỗi nghiệp vụ → lần sau key mới', async () => {
    let n = 0
    const { claims, user } = setup({
      claim: () => {
        n += 1
        if (n === 1) return HttpResponse.error()
        if (n === 2) return fail(409, 'SOLD_OUT')
        return HttpResponse.json({ success: true, data: claimResult(0, 1250) }, { status: 201 })
      },
    })
    const click = async () => user.click(within(await card('Giờ vàng Pocket')).getByRole('button', { name: /Nhận ngay/ }))
    await click()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
    await click()
    await screen.findByText(/vừa hết suất/)
    await click()
    await screen.findByText('Săn voucher thành công!')
    expect(claims[1].key).toBe(claims[0].key)
    expect(claims[2].key).not.toBe(claims[1].key)
  })

  it('thể lệ: chỉ dữ liệu thật của chương trình; Esc đóng', async () => {
    const { user } = setup()
    const hero = await screen.findByRole('region', { name: 'Khung giờ vàng' })
    await user.click(within(hero).getByRole('button', { name: 'Xem thể lệ & điều kiện' }))
    const dialog = screen.getByRole('dialog', { name: /Thể lệ: Giờ vàng Pocket/ })
    expect(dialog).toHaveTextContent('Mô tả Giờ vàng Pocket')
    expect(dialog).toHaveTextContent('Nhận miễn phí')
    expect(dialog).toHaveTextContent('Tối đa 01 mã mỗi khách')
    expect(dialog).toHaveTextContent('100 suất')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.click(within(await card('Happy Hour Carom')).getByRole('button', { name: 'Xem thể lệ' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Đổi 200 điểm thưởng')
    await user.click(screen.getByRole('button', { name: 'Đã hiểu' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('không hiện dữ liệu demo của Stitch', async () => {
    setup()
    await grid()
    for (const text of [/VIP Only/, /bật nhắc nhở/, /Hạn dùng:/, /Tíc tắc/i, /Demo/, /tối đa 01 voucher của mỗi chiến dịch\/ngày/]) {
      expect(screen.queryByText(text)).not.toBeInTheDocument()
    }
  })

  it('phân trang khi nhiều hơn 12 chương trình', async () => {
    const many = Array.from({ length: 12 }, (_, i) => mk(`m${i}`, `CT ${i}`))
    const { listCalls, user } = setup({
      list: (p) => HttpResponse.json({ success: true, data: many, meta: meta(30, { page: Number(p.get('page') ?? 1) }) }),
    })
    const pager = await screen.findByRole('navigation', { name: 'Phân trang' })
    expect(pager).toHaveTextContent('Trang 1/3')
    expect(within(pager).getByRole('button', { name: 'Trang trước' })).toBeDisabled()
    await user.click(within(pager).getByRole('button', { name: 'Trang sau' }))
    await waitFor(() => expect(gridCalls(listCalls).at(-1)?.page).toBe('2'))
  })

  it('401 khi tải → xoá token, về đăng nhập', async () => {
    localStorage.setItem('accessToken', 'old')
    server.use(
      http.get(DASHBOARD_URL, () => fail(401, 'UNAUTHENTICATED')),
      http.get(LIST_URL, () => fail(401, 'UNAUTHENTICATED')),
    )
    const onLogout = vi.fn()
    render(<VoucherHunt onLogout={onLogout} onNavigate={vi.fn()} />)
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('403 hồ sơ → thông báo lỗi trang, "Thử lại" tải lại', async () => {
    let fails = true
    server.use(
      http.get(DASHBOARD_URL, () =>
        fails ? fail(403, 'FORBIDDEN') : HttpResponse.json({ success: true, data: { customer, recentTransactions: [] } }),
      ),
      http.get(LIST_URL, () => HttpResponse.json({ success: true, data: [], meta: meta(0) })),
    )
    const user = userEvent.setup()
    render(<VoucherHunt onLogout={vi.fn()} onNavigate={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Trang này chỉ dành cho khách hàng.')
    fails = false
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByTestId('hunt-points')).toHaveTextContent('1.250 điểm')
  })

  it('danh sách lỗi → báo lỗi trong khối danh sách, "Thử lại" gọi lại', async () => {
    let fails = true
    const { user } = setup({
      list: (p) => {
        if (fails && p.has('page')) return fail(500, 'INTERNAL_ERROR')
        const items = byTab[p.get('tab') ?? 'active']
        return HttpResponse.json({ success: true, data: items, meta: meta(items.length) })
      },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Có lỗi xảy ra')
    fails = false
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await card('Giờ vàng Pocket')).toBeInTheDocument()
  })
})

describe('VoucherHunt – tab "Voucher của tôi" (GET /vouchers/my) + mã QR cho thu ngân', () => {
  const VOUCHERS = '/api/v1/vouchers/my'
  const tpl = {
    id: 't1', name: 'Giảm 10% hoá đơn khu Carom', description: '', discountType: 'PERCENT', discountValue: 10, maxDiscountAmount: 50000,
    minInvoiceAmount: 200000, applicableCategories: [], applicableAreas: ['CARAM'], stackingPolicy: 'NONE',
  }
  const mv = (extra: Record<string, unknown> = {}) => ({
    id: 'cv1', voucherCode: 'CRM10-AB12CD', status: 'AVAILABLE', claimMode: 'FREE', pointsUsed: 0, campaignId: 'c1',
    issuedAt: '2026-12-20T03:00:00.000Z', expiresAt: '2026-12-23T16:59:00.000Z', usedAt: null, daysLeft: 2, expiringSoon: true, voucher: tpl, ...extra,
  })
  const used = mv({ id: 'cv2', voucherCode: 'PKT20-ZZ99XX', status: 'REDEEMED', usedAt: '2026-12-19T05:00:00.000Z', daysLeft: null, expiringSoon: false, voucher: { ...tpl, id: 't2', name: 'Giảm 20.000đ giờ chơi Pocket', discountType: 'FIXED', discountValue: 20000, maxDiscountAmount: null, minInvoiceAmount: 150000, applicableAreas: ['POCKET'] } })
  const counts = { AVAILABLE: 1, RESERVED: 0, REDEEMED: 1, EXPIRED: 0, CANCELLED: 0, LOCKED: 0 }

  function setupMine(data: Record<string, unknown[]> = { AVAILABLE: [mv()], REDEEMED: [used] }) {
    const queries: string[] = []
    server.use(
      http.get(VOUCHERS, ({ request }) => {
        const p = new URL(request.url).searchParams
        queries.push(p.toString())
        const items = data[p.get('status') ?? 'AVAILABLE'] ?? []
        return HttpResponse.json({ success: true, data: items, meta: { page: 1, limit: Number(p.get('limit')), total: items.length, counts } })
      }),
    )
    server.use(
      http.post('/api/v1/vouchers/my/:id/otp', ({ params }) =>
        params.id === 'cv1'
          ? HttpResponse.json({ success: true, data: { otp: '482913', expiresAt: new Date(Date.now() + 600_000).toISOString(), ttlSeconds: 600 } }, { status: 201 })
          : HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'x' } }, { status: 409 }),
      ),
    )
    return { queries, ...setup({ initialView: 'mine' }) }
  }

  it('initialView="mine" mở sẵn tab; thẻ hiện mức giảm + điều kiện + mã + hạn dùng', async () => {
    const { queries } = setupMine()
    expect(await screen.findByRole('tab', { name: /Voucher của tôi/, selected: true })).toBeInTheDocument()
    const sec = await screen.findByRole('region', { name: 'Voucher của tôi' })
    const card = await within(sec).findByRole('listitem', { name: 'Giảm 10% hoá đơn khu Carom' })
    for (const text of ['-10%', 'Giảm 10% (tối đa 50.000đ)', 'Cho hoá đơn từ 200.000đ', 'Chỉ áp dụng cho: bàn líp, bàn 3C', 'Không dùng chung với mã khác', 'CRM10-AB12CD', 'HSD 23/12/2026 · còn 2 ngày']) {
      expect(card).toHaveTextContent(text)
    }
    expect(queries).toContain('status=AVAILABLE&limit=6')
    // Không hiện danh sách chiến dịch khi đang ở tab của tôi
    expect(screen.queryByRole('list', { name: 'Danh sách chiến dịch' })).not.toBeInTheDocument()
  })

  it('bấm voucher còn dùng được → hộp "Dùng voucher" có QR + mã chữ; Esc đóng', async () => {
    const { user } = setupMine()
    await user.click(await screen.findByRole('button', { name: 'Dùng voucher Giảm 10% hoá đơn khu Carom' }))
    const dialog = screen.getByRole('dialog', { name: 'Dùng voucher' })
    expect(within(dialog).getByTestId('voucher-qr').querySelector('svg')).not.toBeNull()
    expect(within(dialog).getByLabelText('Mã voucher CRM10-AB12CD')).toBeInTheDocument()
    expect(dialog).toHaveTextContent('Đưa mã QR này cho thu ngân quét khi thanh toán')
    // OTP 6 số tự lấy khi mở + đếm ngược
    expect(await within(dialog).findByLabelText('Mã OTP 482913')).toBeInTheDocument()
    expect(within(dialog).getByRole('timer')).toHaveTextContent(/Hết hạn sau (10:00|09:5\d)/)
    expect(dialog).toHaveTextContent('Cho hoá đơn từ 200.000đ')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Dùng voucher' })).not.toBeInTheDocument()
  })

  it('voucher đã dùng → không còn QR, báo hết hiệu lực', async () => {
    const { queries, user } = setupMine()
    const sec = await screen.findByRole('region', { name: 'Voucher của tôi' })
    await user.click(within(sec).getByRole('tab', { name: /Đã dùng/ }))
    await user.click(await within(sec).findByRole('button', { name: 'Xem voucher Giảm 20.000đ giờ chơi Pocket' }))
    expect(queries).toContain('status=REDEEMED&limit=6')
    const dialog = screen.getByRole('dialog', { name: 'Dùng voucher' })
    expect(within(dialog).queryByTestId('voucher-qr')).not.toBeInTheDocument()
    expect(within(dialog).queryByTestId('voucher-otp')).not.toBeInTheDocument()
    expect(dialog).toHaveTextContent('Mã đã được sử dụng, không còn hiệu lực.')
    expect(dialog).toHaveTextContent('Đã dùng 19/12/2026')
  })

  it('chưa có voucher → "Săn voucher ngay" chuyển về tab Săn voucher; nhận xong bấm "Xem trong Voucher của tôi"', async () => {
    const { user } = setupMine({})
    await user.click(await screen.findByRole('button', { name: 'Săn voucher ngay' }))
    expect(screen.getByRole('tab', { name: /Săn voucher/, selected: true })).toBeInTheDocument()
    const c = await card('Giờ vàng Pocket')
    await user.click(within(c).getByRole('button', { name: /Nhận ngay/ }))
    const toast = (await screen.findByText('Săn voucher thành công!')).closest('[role="status"]') as HTMLElement
    await user.click(within(toast).getByRole('button', { name: /Xem trong Voucher của tôi/ }))
    expect(screen.getByRole('tab', { name: /Voucher của tôi/, selected: true })).toBeInTheDocument()
  })

  it('đang mở QR / OTP, thu ngân xác nhận → popup "Dùng voucher thành công" + voucher biến khỏi tab Còn dùng được', async () => {
    let redeemed = false
    const data = { AVAILABLE: [mv()], REDEEMED: [used] }
    const { user } = setupMine(data)
    server.use(
      http.get('/api/v1/vouchers/my/:id', () =>
        HttpResponse.json({
          success: true,
          data: redeemed
            ? { ...mv(), status: 'REDEEMED', usedAt: new Date().toISOString(), usedDiscountAmount: 20000 }
            : { ...mv(), usedDiscountAmount: null },
        }),
      ),
    )
    await user.click(await screen.findByRole('button', { name: 'Dùng voucher Giảm 10% hoá đơn khu Carom' }))
    expect(screen.getByRole('dialog', { name: 'Dùng voucher' })).toBeInTheDocument()
    // Thu ngân bấm "Xác nhận đã dùng"
    redeemed = true
    data.AVAILABLE = []
    const popup = await screen.findByRole('dialog', { name: 'Dùng voucher thành công!' }, { timeout: 4000 })
    expect(popup).toHaveTextContent('Thu ngân đã xác nhận voucher Giảm 10% hoá đơn khu Carom')
    expect(popup).toHaveTextContent('Bạn được giảm 20.000đ')
    expect(popup).toHaveTextContent('CRM10-AB12CD')
    expect(screen.queryByRole('dialog', { name: 'Dùng voucher' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Dùng voucher Giảm 10% hoá đơn khu Carom' })).not.toBeInTheDocument())
    await user.click(within(popup).getByRole('button', { name: 'Tuyệt vời' }))
    expect(screen.queryByRole('dialog', { name: 'Dùng voucher thành công!' })).not.toBeInTheDocument()
  }, 10000)

  it('realtime: đang mở QR, máy chủ đẩy "voucher:redeemed" → popup ngay (không hỏi lặp), voucher biến khỏi danh sách', async () => {
    // Kết nối realtime giả
    const handlers = new Map<string, Set<(d: unknown) => void>>()
    const fake = {
      connected: true,
      on: (e: string, fn: (d: never) => void) => handlers.set(e, (handlers.get(e) ?? new Set()).add(fn as (d: unknown) => void)),
      off: (e: string, fn: (d: never) => void) => handlers.get(e)?.delete(fn as (d: unknown) => void),
    }
    const push = (e: string, d: unknown) => handlers.get(e)?.forEach((fn) => fn(d))
    setRealtimeForTest(fake)
    try {
      let detailCalls = 0
      const data = { AVAILABLE: [mv()], REDEEMED: [used] }
      const { user } = setupMine(data)
      server.use(
        http.get('/api/v1/vouchers/my/:id', () => {
          detailCalls += 1
          return HttpResponse.json({ success: true, data: { ...mv(), usedDiscountAmount: null } })
        }),
      )
      await user.click(await screen.findByRole('button', { name: 'Dùng voucher Giảm 10% hoá đơn khu Carom' }))
      expect(screen.getByRole('dialog', { name: 'Dùng voucher' })).toBeInTheDocument()
      await waitFor(() => expect(handlers.get('voucher:redeemed')?.size).toBe(1))
      data.AVAILABLE = []
      act(() => push('voucher:redeemed', { ...mv(), status: 'REDEEMED', usedAt: new Date().toISOString(), usedDiscountAmount: 15000 }))
      const popup = screen.getByRole('dialog', { name: 'Dùng voucher thành công!' })
      expect(popup).toHaveTextContent('Bạn được giảm 15.000đ')
      expect(screen.queryByRole('dialog', { name: 'Dùng voucher' })).not.toBeInTheDocument()
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Dùng voucher Giảm 10% hoá đơn khu Carom' })).not.toBeInTheDocument())
      // Có realtime thì không hỏi lặp
      expect(detailCalls).toBe(0)
    } finally {
      setRealtimeForTest(null)
    }
  })
})
