import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, delay } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import PointDesk from './PointDesk'
import { estimatePoints } from './adminUiUtils'

const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const ok = (data: unknown, meta: unknown = { page: 1, limit: 20, total: 1 }) => HttpResponse.json({ success: true, data, meta })
const fail = (status: number, code: string, message = 'x', details: unknown[] = []) => HttpResponse.json({ success: false, error: { code, message, details } }, { status })

const customer = {
  id: '6740a1f2c3b4d5e6f7a8b9c0',
  customerCode: 'KH000001',
  fullName: 'Nguyễn Văn Minh',
  phone: '0912345678',
  birthday: null,
  note: '',
  favoriteGame: null,
  pointBalance: 1000,
  totalSpent: 0,
  totalVisits: 0,
  customerTier: 'GOLD',
  status: 'ACTIVE',
  hasAccount: true,
  createdAt: '2026-11-19T08:30:00.000Z',
  mergedIntoCode: null,
}
const config = {
  id: 'c1', code: 'CR-2026-01', name: 'Tiêu chuẩn', conversionAmount: 10000, pointsPerUnit: 1, minimumEligibleAmount: 50000,
  eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK'], pointValue: 100, startAt: '2026-01-01T00:00:00.000Z', endAt: null,
  status: 'ACTIVE', transactionCount: 0, pointsIssued: 0, locked: false, createdAt: '2026-01-01T00:00:00.000Z',
}
const reward = (id: string, name: string, requiredPoints: number, extra: Record<string, unknown> = {}) => ({
  id, name, description: '', category: 'PLAY', categoryLabel: 'Giờ chơi', imageUrl: null, imagePublicId: null, requiredPoints,
  quantity: 10, remainingQuantity: 5, pickupDays: 7, autoRefundOnExpiry: false, redeemLimit: null, visible: true,
  stockStatus: 'VISIBLE', redemptionCount: 0, canDelete: false, createdAt: '2026-11-01T00:00:00.000Z', ...extra,
})
const rewards = [
  reward('r1', '01 Giờ chơi Pocket', 450),
  reward('r2', 'Áo thun CLB', 2000),
  reward('r3', 'Quà đã ẩn', 100, { visible: false, stockStatus: 'HIDDEN' }),
  reward('r4', 'Quà hết', 100, { remainingQuantity: 0, stockStatus: 'OUT_OF_STOCK' }),
]
const redemption = {
  id: 'red1', redemptionCode: 'RED-2026-00007', status: 'PENDING', pointsUsed: 450, createdAt: '2026-12-21T03:00:00.000Z',
  pickupDeadline: '2026-12-28T16:59:59.999Z', verifiedAt: null, verifiedByName: null, cancelReason: '', cancelledAt: null, refundedPoints: 0,
  reward: { id: 'r1', name: '01 Giờ chơi Pocket', description: '', imageUrl: null },
}
const invoice = (extra: Record<string, unknown> = {}) => ({
  id: 'inv1', invoiceCode: 'HD-20261221-0001', status: 'PENDING', customer: null, area: 'POCKET', tableCode: null, totalAmount: 255000,
  paymentMethod: null, paidAt: null, attach: null, createdAt: '2026-12-21T03:00:00.000Z', pointsPreview: 25, earnedPoints: 0, ...extra,
})

function useApi(over: Partial<Record<'create' | 'pay' | 'redeem' | 'verify', Parameters<typeof http.post>[1]>> = {}) {
  const calls = { create: [] as { body: unknown; key: string | null }[], pay: [] as { body: unknown; key: string | null }[], redeem: [] as { body: unknown; key: string | null }[], verify: 0 }
  server.use(
    http.get('/api/v1/customers', () => ok([customer, { ...customer, id: 'm1', customerCode: 'KH000009', status: 'MERGED' }])),
    http.get('/api/v1/points/configs', () => ok([config], { counts: {}, timeline: { ended: null, active: config, scheduled: null } })),
    http.get('/api/v1/rewards/manage', () => ok(rewards, { page: 1, limit: 100, total: 4 })),
    http.get('/api/v1/customers/:id/point-transactions', () =>
      ok([{ id: 't1', transactionCode: 'PT1', type: 'EARN', points: 30, balanceBefore: 970, balanceAfter: 1000, description: 'Tích điểm hóa đơn HD-1', performedByName: null, createdAt: '2026-12-20T03:00:00.000Z' }]),
    ),
    http.post('/api/v1/invoices', over.create ?? (async ({ request }) => {
      calls.create.push({ body: await request.json(), key: request.headers.get('Idempotency-Key') })
      return HttpResponse.json({ success: true, data: invoice() }, { status: 201 })
    })),
    http.post('/api/v1/invoices/:id/pay', over.pay ?? (async ({ request }) => {
      calls.pay.push({ body: await request.json(), key: request.headers.get('Idempotency-Key') })
      return ok({ ...invoice({ status: 'PAID', earnedPoints: 25 }), alreadyPaid: false, pointsEarned: 25, pointBalance: 1025 })
    })),
    http.post('/api/v1/customers/:id/redemptions', over.redeem ?? (async ({ request }) => {
      calls.redeem.push({ body: await request.json(), key: request.headers.get('Idempotency-Key') })
      return HttpResponse.json({ success: true, data: { redemption, pointBalance: 550, remainingQuantity: 4 } }, { status: 201 })
    })),
    http.post('/api/v1/rewards/redemptions/:id/verify', over.verify ?? (() => {
      calls.verify += 1
      return ok({ ...redemption, status: 'COMPLETED' })
    })),
  )
  return calls
}

async function setup() {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const user = userEvent.setup()
  render(<PointDesk user={BOSS} onLogout={onLogout} />)
  await user.type(screen.getByLabelText('Tìm hội viên'), '0912')
  const list = await screen.findByRole('list', { name: 'Kết quả tìm hội viên' })
  // Hồ sơ đã gộp không hiện
  expect(within(list).queryByText(/KH000009/)).not.toBeInTheDocument()
  await user.click(within(list).getByRole('button', { name: /Nguyễn Văn Minh/ }))
  return { user, onLogout }
}

describe('PointDesk (Tích & Đổi điểm tại quầy)', () => {
  it('estimatePoints: theo công thức, nhóm không được tích → 0, dưới mức tối thiểu → 0', () => {
    expect(estimatePoints(config as never, 255000, 'TABLE_POCKET')).toBe(25)
    expect(estimatePoints(config as never, 255000, 'FOOD')).toBe(0)
    expect(estimatePoints(config as never, 40000, 'DRINK')).toBe(0)
    expect(estimatePoints({ ...config, eligibleCategories: [] } as never, 99999, 'OTHER')).toBe(9)
    expect(estimatePoints(null, 100000, 'OTHER')).toBe(0)
  })

  it('chọn khách: hiện thẻ khách + số điểm + giao dịch gần đây; chưa chọn thì không có form', async () => {
    useApi()
    localStorage.setItem('accessToken', 'token-x')
    render(<PointDesk user={BOSS} onLogout={vi.fn()} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Tích & Đổi điểm' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Tổng tiền hóa đơn (VND)')).not.toBeInTheDocument()
    screen.getByText(/Chưa chọn hội viên/)
  })

  it('tích điểm: tạo hóa đơn 1 dòng tổng tiền rồi thanh toán, cùng Idempotency-Key; báo điểm + số dư mới', async () => {
    const calls = useApi()
    const { user } = await setup()
    const card = screen.getByRole('region', { name: 'Hội viên đang chọn' })
    expect(card).toHaveTextContent('KH000001')
    expect(screen.getByTestId('pd-balance')).toHaveTextContent('1.000')
    expect(await screen.findByRole('list', { name: 'Giao dịch điểm gần đây' })).toHaveTextContent('+30')

    await user.type(screen.getByLabelText('Tổng tiền hóa đơn (VND)'), '255000')
    expect(screen.getByLabelText('Tổng tiền hóa đơn (VND)')).toHaveValue('255.000')
    expect(screen.getByTestId('pd-estimate')).toHaveTextContent('+25 điểm')
    await user.click(screen.getByRole('radio', { name: 'Chuyển khoản' }))
    await user.click(screen.getByRole('button', { name: 'Thanh toán & tích điểm' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Đã tích +25 điểm cho Nguyễn Văn Minh (hóa đơn HD-20261221-0001, 255.000 đ). Số dư mới: 1.025 điểm.')
    expect(calls.create).toHaveLength(1)
    expect(calls.create[0].body).toEqual({
      customerId: customer.id,
      area: 'POCKET',
      items: [{ name: 'Tiền giờ chơi pocket', category: 'TABLE_POCKET', quantity: 1, unitPrice: 255000 }],
      note: 'Tích điểm tại quầy',
    })
    expect(calls.create[0].key).toMatch(/^[\w-]{8,}$/)
    expect(calls.pay[0]).toMatchObject({ body: { paymentMethod: 'TRANSFER' } })
    expect(calls.pay[0].key).not.toBe(calls.create[0].key)
    expect(screen.getByTestId('pd-balance')).toHaveTextContent('1.025')
    expect(screen.getByLabelText('Tổng tiền hóa đơn (VND)')).toHaveValue('')
  })

  it('nhóm không được tích điểm → dự kiến 0 + gợi ý; không nhập tiền → báo lỗi, không gọi API', async () => {
    const calls = useApi()
    const { user } = await setup()
    await user.click(screen.getByRole('button', { name: 'Thanh toán & tích điểm' }))
    expect(screen.getByText('Nhập số tiền hóa đơn.')).toBeInTheDocument()
    expect(calls.create).toHaveLength(0)
    await user.type(screen.getByLabelText('Tổng tiền hóa đơn (VND)'), '300000')
    await user.click(screen.getByRole('radio', { name: 'Đồ ăn' }))
    expect(screen.getByTestId('pd-estimate')).toHaveTextContent('+0 điểm')
    expect(screen.getByText('Nhóm "Đồ ăn" không được tích điểm theo cấu hình hiện tại.')).toBeInTheDocument()
  })

  it('thanh toán lỗi mạng → bấm lại chỉ thanh toán lại (không tạo hóa đơn thứ 2), cùng key thanh toán', async () => {
    let n = 0
    const payKeys: (string | null)[] = []
    const calls = useApi({
      pay: ({ request }) => {
        payKeys.push(request.headers.get('Idempotency-Key'))
        n += 1
        return n === 1 ? fail(500, 'INTERNAL_ERROR') : ok({ ...invoice({ status: 'PAID' }), alreadyPaid: false, pointsEarned: 25, pointBalance: 1025 })
      },
    })
    const { user } = await setup()
    await user.type(screen.getByLabelText('Tổng tiền hóa đơn (VND)'), '255000')
    await user.click(screen.getByRole('button', { name: 'Thanh toán & tích điểm' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Có lỗi xảy ra')
    await user.click(screen.getByRole('button', { name: 'Thanh toán & tích điểm' }))
    await screen.findByText(/Đã tích \+25 điểm/)
    expect(calls.create).toHaveLength(1)
    expect(payKeys[0]).toBe(payKeys[1])
  })

  it('thanh toán xong nhưng 0 điểm → báo không phát sinh điểm', async () => {
    useApi({ pay: () => ok({ ...invoice({ status: 'PAID', totalAmount: 30000 }), alreadyPaid: false, pointsEarned: 0, pointBalance: 1000 }) })
    const { user } = await setup()
    await user.type(screen.getByLabelText('Tổng tiền hóa đơn (VND)'), '30000')
    await user.click(screen.getByRole('button', { name: 'Thanh toán & tích điểm' }))
    expect(await screen.findByRole('status')).toHaveTextContent('không phát sinh điểm')
  })

  it('khoá nút khi đang xử lý (chống bấm 2 lần)', async () => {
    useApi({ create: async () => (await delay(80), HttpResponse.json({ success: true, data: invoice() }, { status: 201 })) })
    const { user } = await setup()
    await user.type(screen.getByLabelText('Tổng tiền hóa đơn (VND)'), '255000')
    await user.click(screen.getByRole('button', { name: 'Thanh toán & tích điểm' }))
    expect(screen.getByRole('button', { name: 'Đang xử lý…' })).toBeDisabled()
    await screen.findByText(/Đã tích/)
  })

  it('đổi điểm: chỉ hiện quà đang mở + còn hàng; thiếu điểm thì khoá; xác nhận → trừ điểm, mã nhận quà, trao ngay', async () => {
    const calls = useApi()
    const { user } = await setup()
    await user.click(screen.getByRole('tab', { name: 'Đổi điểm' }))
    const list = await screen.findByRole('list', { name: 'Danh sách quà' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(within(list).getByRole('button', { name: 'Đổi Áo thun CLB' })).toBeDisabled()
    expect(within(list).getByRole('button', { name: 'Đổi Áo thun CLB' })).toHaveTextContent('Thiếu 1.000 điểm')

    await user.click(within(list).getByRole('button', { name: 'Đổi 01 Giờ chơi Pocket' }))
    const dialog = screen.getByRole('dialog', { name: 'Xác nhận đổi quà' })
    expect(dialog).toHaveTextContent('Sau khi đổi550')
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận đổi' }))

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('Đã đổi “01 Giờ chơi Pocket” cho Nguyễn Văn Minh (−450 điểm). Số dư mới: 550 điểm.')
    expect(status).toHaveTextContent('RED-2026-00007')
    expect(calls.redeem[0].body).toEqual({ rewardId: 'r1' })
    expect(calls.redeem[0].key).toMatch(/^[\w-]{8,}$/)
    expect(screen.getByTestId('pd-balance')).toHaveTextContent('550')

    await user.click(within(status).getByRole('button', { name: 'Trao quà ngay' }))
    await waitFor(() => expect(status).toHaveTextContent('đã trao quà'))
    expect(calls.verify).toBe(1)
  })

  it.each([
    [422, 'INSUFFICIENT_POINTS', [], 'Khách không đủ điểm để đổi quà này.'],
    [409, 'SOLD_OUT', [], 'Quà vừa hết'],
    [422, 'CLAIM_LIMIT_REACHED', [{ field: 'reward', message: 'x', reason: 'HOLDING_UNUSED' }], 'Khách đang giữ quà này chưa nhận'],
    [423, 'ACCOUNT_LOCKED', [], 'Hội viên đang bị khóa'],
    [403, 'FORBIDDEN', [], 'Bạn không có quyền'],
  ])('đổi quà lỗi %i %s → báo trong hộp thoại, bấm lại dùng cùng key', async (status, code, details, text) => {
    const keys: (string | null)[] = []
    useApi({ redeem: ({ request }) => (keys.push(request.headers.get('Idempotency-Key')), fail(status, code, 'x', details)) })
    const { user } = await setup()
    await user.click(screen.getByRole('tab', { name: 'Đổi điểm' }))
    await user.click(await screen.findByRole('button', { name: 'Đổi 01 Giờ chơi Pocket' }))
    const dialog = screen.getByRole('dialog', { name: 'Xác nhận đổi quà' })
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận đổi' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text)
    await user.click(within(dialog).getByRole('button', { name: 'Xác nhận đổi' }))
    await waitFor(() => expect(keys).toHaveLength(2))
    expect(keys[0]).toBe(keys[1])
  })

  it('401 khi thao tác → đăng xuất', async () => {
    useApi({ create: () => fail(401, 'UNAUTHENTICATED') })
    const { user, onLogout } = await setup()
    await user.type(screen.getByLabelText('Tổng tiền hóa đơn (VND)'), '100000')
    await user.click(screen.getByRole('button', { name: 'Thanh toán & tích điểm' }))
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
