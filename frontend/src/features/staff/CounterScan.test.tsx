import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import { setRealtimeForTest } from '../../realtime/socket'
import CounterScan from './CounterScan'
import { staffCanOpen } from './workspace'

// Camera giả: lưu callback đọc mã để test "quét" được 1 mã QR
const cam = vi.hoisted(() => ({ onDecode: null as null | ((r: { data: string }) => void), start: vi.fn(), stop: vi.fn(), fail: null as unknown }))
vi.mock('qr-scanner', () => ({
  default: class {
    constructor(_video: HTMLVideoElement, onDecode: (r: { data: string }) => void) {
      cam.onDecode = onDecode
    }
    start() {
      cam.start()
      return cam.fail ? Promise.reject(cam.fail) : Promise.resolve()
    }
    stop() {
      cam.stop()
    }
    destroy() {}
  },
}))

const STAFF = { fullName: 'Nhân viên quầy', role: 'STAFF', staffType: 'COUNTER' as const }
const ok = (data: unknown) => HttpResponse.json({ success: true, data })
const err = (status: number, code: string, message: string) => HttpResponse.json({ success: false, error: { code, message } }, { status })

const tpl = (x: Record<string, unknown> = {}) => ({
  id: 't1',
  name: 'Giảm 20.000đ Pocket',
  description: '',
  discountType: 'FIXED',
  discountValue: 20000,
  maxDiscountAmount: null,
  minInvoiceAmount: 150000,
  applicableCategories: [],
  applicableAreas: ['POCKET'],
  stackingPolicy: 'NONE',
  ...x,
})
const voucher = (x: Record<string, unknown> = {}) => ({
  id: 'cv1',
  voucherCode: 'PKT20-7KQ2MX',
  status: 'AVAILABLE',
  claimMode: 'FREE',
  pointsUsed: 0,
  campaignId: 'k1',
  issuedAt: '2026-12-20T03:00:00.000Z',
  expiresAt: '2026-12-30T03:00:00.000Z',
  usedAt: null,
  daysLeft: 9,
  expiringSoon: false,
  voucher: tpl(),
  lockedAt: null,
  campaign: { id: 'k1', name: 'Chào hội viên' },
  customer: { id: 'c1', customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0900***001', customerTier: 'MEMBER', status: 'ACTIVE' },
  ...x,
})

function renderPage() {
  const onNavigate = vi.fn()
  const onLogout = vi.fn()
  const user = userEvent.setup()
  render(<CounterScan user={STAFF} onNavigate={onNavigate} onLogout={onLogout} />)
  return { user, onNavigate, onLogout }
}
const codeBox = () => screen.getByLabelText('Hoặc nhập mã')

beforeEach(() => {
  cam.onDecode = null
  cam.fail = null
  cam.start.mockClear()
  cam.stop.mockClear()
})

describe('CounterScan – Quét QR / OTP tại quầy', () => {
  it('quét QR mã voucher → hiện voucher + khách; nhập số tiền → xem trước tiền giảm → xác nhận đã dùng (Idempotency-Key)', async () => {
    let body: unknown = null
    let key: string | null = null
    server.use(
      http.get('/api/v1/vouchers/by-code/:code', ({ params }) => (params.code === 'PKT20-7KQ2MX' ? ok(voucher()) : err(404, 'NOT_FOUND', 'x'))),
      http.post('/api/v1/vouchers/cv1/redeem', async ({ request }) => {
        body = await request.json()
        key = request.headers.get('Idempotency-Key')
        return ok({ voucher: voucher({ status: 'REDEEMED', usedAt: '2026-12-21T13:00:00.000Z' }), orderAmount: 180000, discountAmount: 20000 })
      }),
    )
    const { user } = renderPage()
    await user.click(screen.getByRole('button', { name: 'Bật camera quét QR' }))
    await waitFor(() => expect(cam.start).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Tắt camera' })).toBeInTheDocument()
    cam.onDecode?.({ data: 'PKT20-7KQ2MX' })
    const card = await screen.findByRole('article', { name: 'Voucher PKT20-7KQ2MX' })
    expect(cam.stop).toHaveBeenCalled()
    expect(card).toHaveTextContent('Giảm 20.000đ Pocket')
    expect(card).toHaveTextContent('Còn dùng được')
    expect(card).toHaveTextContent('Cho hoá đơn từ 150.000đ')
    expect(within(card).getByRole('note')).toHaveTextContent('Lưu ý: Chỉ áp dụng cho: bàn lỗ')
    expect(card).toHaveTextContent('Nguyễn Văn Minh')
    expect(card).toHaveTextContent('Chào hội viên')

    const confirm = within(card).getByRole('button', { name: 'Xác nhận đã dùng' })
    expect(confirm).toBeDisabled() // HĐ tối thiểu → bắt buộc nhập số tiền
    const amount = within(card).getByLabelText(/Số tiền hoá đơn/)
    await user.type(amount, '120000')
    expect(card).toHaveTextContent('Hoá đơn chưa đủ 150.000đ')
    expect(confirm).toBeDisabled()
    await user.clear(amount)
    await user.type(amount, '180000')
    expect(amount).toHaveValue('180.000')
    expect(screen.getByTestId('discount-preview')).toHaveTextContent('Khách được giảm 20.000đ · Còn phải trả 160.000đ')
    await user.click(confirm)
    expect(await within(card).findByRole('status')).toHaveTextContent('Đã xác nhận dùng voucher PKT20-7KQ2MX. Giảm 20.000đ cho hoá đơn. Mã đã bị vô hiệu.')
    expect(body).toEqual({ orderAmount: 180000 })
    expect(key).toMatch(/^[\w-]{8,}$/)
    expect(card).toHaveTextContent('Đã dùng')
    expect(within(card).queryByRole('button', { name: 'Xác nhận đã dùng' })).not.toBeInTheDocument()
  })

  it('nhập OTP 6 số → tra theo OTP; voucher không có HĐ tối thiểu xác nhận không cần số tiền', async () => {
    let body: unknown = null
    server.use(
      http.get('/api/v1/vouchers/by-otp/:otp', ({ params }) => (params.otp === '482913' ? ok(voucher({ voucher: tpl({ minInvoiceAmount: 0 }) })) : err(404, 'NOT_FOUND', 'x'))),
      http.post('/api/v1/vouchers/cv1/redeem', async ({ request }) => {
        body = await request.json()
        return ok({ voucher: voucher({ status: 'REDEEMED' }), orderAmount: null, discountAmount: null })
      }),
    )
    const { user } = renderPage()
    await user.type(codeBox(), '482913')
    await user.click(screen.getByRole('button', { name: 'Tra cứu' }))
    const card = await screen.findByRole('article', { name: 'Voucher PKT20-7KQ2MX' })
    expect(card).toHaveTextContent('Áp dụng mọi hoá đơn')
    expect(card).toHaveTextContent('(không bắt buộc)')
    await user.click(within(card).getByRole('button', { name: 'Xác nhận đã dùng' }))
    expect(await within(card).findByRole('status')).toHaveTextContent('Đã xác nhận dùng voucher PKT20-7KQ2MX. Mã đã bị vô hiệu.')
    expect(body).toEqual({})
  })

  it('OTP sai / hết hạn → báo lỗi; mã voucher đã dùng → không cho xác nhận lại', async () => {
    server.use(
      http.get('/api/v1/vouchers/by-otp/:otp', () => err(404, 'NOT_FOUND', 'Mã OTP không đúng hoặc đã hết hạn')),
      http.get('/api/v1/vouchers/by-code/:code', () => ok(voucher({ status: 'REDEEMED', usedAt: '2026-12-21T06:30:00.000Z' }))),
    )
    const { user } = renderPage()
    await user.type(codeBox(), '111111')
    await user.click(screen.getByRole('button', { name: 'Tra cứu' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Mã OTP không đúng hoặc đã hết hạn')
    await user.click(screen.getByRole('button', { name: 'Quét mã khác' }))
    expect(codeBox()).toHaveValue('')
    await user.type(codeBox(), 'pkt20-7kq2mx')
    await user.click(screen.getByRole('button', { name: 'Tra cứu' }))
    const card = await screen.findByRole('article', { name: 'Voucher PKT20-7KQ2MX' })
    expect(card).toHaveTextContent('Đã dùng')
    expect(within(card).getByRole('alert')).toHaveTextContent('Mã đã được sử dụng lúc 13:30 21/12/2026, không dùng lại được.')
    expect(within(card).queryByRole('button', { name: 'Xác nhận đã dùng' })).not.toBeInTheDocument()
  })

  it('xác nhận bị từ chối (máy khác vừa xác nhận) → hiện lý do từ backend', async () => {
    server.use(
      http.get('/api/v1/vouchers/by-code/:code', () => ok(voucher({ voucher: tpl({ minInvoiceAmount: 0 }) }))),
      http.post('/api/v1/vouchers/cv1/redeem', () => err(409, 'VOUCHER_ALREADY_USED', 'Voucher đã được sử dụng')),
    )
    const { user } = renderPage()
    await user.type(codeBox(), 'PKT20-7KQ2MX')
    await user.click(screen.getByRole('button', { name: 'Tra cứu' }))
    const card = await screen.findByRole('article', { name: 'Voucher PKT20-7KQ2MX' })
    await user.click(within(card).getByRole('button', { name: 'Xác nhận đã dùng' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('Voucher đã được sử dụng')
  })

  it('quét mã nhận quà RED-… → xác nhận trao quà', async () => {
    const red = {
      id: 'r1',
      redemptionCode: 'RED-2026-00001',
      status: 'PENDING',
      pointsUsed: 50,
      createdAt: '2026-12-21T03:00:00.000Z',
      pickupDeadline: '2026-12-28T03:00:00.000Z',
      verifiedAt: null,
      verifiedByName: null,
      cancelledAt: null,
      cancelledByName: null,
      cancelReason: '',
      refundedPoints: 0,
      expiredAt: null,
      autoProcessed: false,
      customer: { id: 'c1', customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0900***001', customerTier: 'MEMBER' },
      reward: { id: 'w1', name: 'Lơ bida Master', category: 'ACCESSORY', imageUrl: null },
      canVerify: true,
      canCancel: true,
    }
    server.use(
      http.get('/api/v1/rewards/redemptions/by-code/:code', ({ params }) => (params.code === 'RED-2026-00001' ? ok(red) : err(404, 'NOT_FOUND', 'x'))),
      http.post('/api/v1/rewards/redemptions/r1/verify', () => ok({ ...red, status: 'COMPLETED', verifiedAt: '2026-12-21T13:00:00.000Z', canVerify: false })),
    )
    const { user } = renderPage()
    await user.click(screen.getByRole('button', { name: 'Bật camera quét QR' }))
    await waitFor(() => expect(cam.onDecode).not.toBeNull())
    cam.onDecode?.({ data: 'RED-2026-00001' })
    const card = await screen.findByRole('article', { name: 'Mã nhận quà RED-2026-00001' })
    expect(card).toHaveTextContent('Lơ bida Master')
    expect(card).toHaveTextContent('Chờ nhận tại quầy')
    expect(card).toHaveTextContent('50 điểm')
    await user.click(within(card).getByRole('button', { name: 'Xác nhận trao quà' }))
    expect(await within(card).findByRole('status')).toHaveTextContent('Đã trao quà cho khách. Mã RED-2026-00001 đã bị vô hiệu.')
    expect(card).toHaveTextContent('Đã trao quà')
  })

  it('không bật được camera (chưa cho phép) → hướng dẫn nhập mã', async () => {
    cam.fail = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    const { user } = renderPage()
    await user.click(screen.getByRole('button', { name: 'Bật camera quét QR' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Chưa được phép dùng camera')
    expect(screen.getByRole('button', { name: 'Bật camera quét QR' })).toBeEnabled()
  })

  it('menu nhân viên: mục "Quét QR / OTP" đang chọn', async () => {
    renderPage()
    const menu = screen.getByRole('complementary', { name: 'Menu nhân viên' })
    expect(within(menu).getByRole('button', { name: 'Quét QR / OTP' })).toHaveAttribute('aria-current', 'page')
  })
})

describe('Tạo mã tích điểm (mode="earn")', () => {
  const n = (count = 0, amount = 0, points = 0) => ({ count, amount, points })
  const dayOf = (date: string, items: unknown[] = []) => ok({ date, totals: { created: n(3, 950000, 95), claimed: n(1, 150000, 15), waiting: n(2, 800000, 80), expired: n(), cancelled: n(1, 70000, 7) }, items })
  const item = (x: Record<string, unknown> = {}) => ({ invoiceId: 'i9', invoiceCode: 'HD-9', status: 'WAITING', amount: 800000, points: 80, code: 'zyxwvutsrqponmlkjihgfedc', createdAt: '2027-01-01T05:00:00.000Z', expiresAt: new Date(Date.now() + 80_000_000).toISOString(), claimedAt: null, cancelledAt: null, staff: { id: 's1', fullName: 'Nhân viên quầy' }, cancelledBy: null, customer: null, ...x })
  const dates: string[] = []
  let items: unknown[] = []
  beforeEach(() => {
    dates.length = 0
    items = []
    server.use(
      http.get('/api/v1/invoices/earn-qr', ({ request }) => {
        const d = new URL(request.url).searchParams.get('date')!
        dates.push(d)
        return dayOf(d, items)
      }),
    )
  })

  it('danh sách hôm nay: hiện lại mã chưa quét; huỷ mã nhập sai phải xác nhận', async () => {
    items = [item()]
    let cancelled = 0
    server.use(
      http.post('/api/v1/invoices/i9/cancel', () => {
        cancelled += 1
        items = [item({ status: 'CANCELLED', code: null, cancelledAt: '2027-01-01T05:10:00.000Z', cancelledBy: { id: 's1', fullName: 'Nhân viên quầy' } })]
        return ok({ id: 'i9', status: 'CANCELLED' })
      }),
    )
    const user = userEvent.setup()
    render(<CounterScan mode="earn" user={STAFF} onLogout={vi.fn()} onNavigate={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: 'Hiện mã' }))
    expect(screen.getByTestId('earn-qr')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Giữ mã này, tạo mã cho khách khác' }))
    await user.click(await screen.findByRole('button', { name: 'Huỷ mã' }))
    expect(cancelled).toBe(0)
    await user.click(screen.getByRole('button', { name: 'Chắc chắn huỷ' }))
    expect(await screen.findByText('Đã huỷ')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Huỷ mã' })).not.toBeInTheDocument()
  })

  it('quản lý: xem tổng tiền, tổng điểm theo ngày, không có nút hiện / huỷ mã', async () => {
    items = [item({ code: null })]
    expect(staffCanOpen({ staffType: 'EMPLOYEE', canManageShifts: true }, 'earnQrDay')).toBe(true)
    expect(staffCanOpen({ staffType: 'EMPLOYEE' }, 'earnQrDay')).toBe(false)
    render(<CounterScan mode="day" user={{ ...STAFF, staffType: 'EMPLOYEE' } as never} onLogout={vi.fn()} onNavigate={vi.fn()} />)
    expect(await screen.findByText('950.000đ')).toBeInTheDocument()
    expect(screen.getByText('95 điểm, 3 mã')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Huỷ mã' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Chọn ngày'), { target: { value: '2026-12-20' } })
    await waitFor(() => expect(dates).toContain('2026-12-20'))
  })

  const made = (x: Record<string, unknown> = {}) => ({ invoiceId: 'i1', invoiceCode: 'HD-1', amount: 150000, points: 15, code: 'abcdefghijklmnopqrstuvwx', expiresAt: new Date(Date.now() + 300_000).toISOString(), ...x })
  const paid = { id: 'i1', status: 'PAID', totalAmount: 150000, earnedPoints: 15, customer: { id: 'c1', customerCode: 'KH1', fullName: 'Trần Văn Khách', phone: '' } }

  it('nhập số tiền → hiện mã QR; khách quét xong mã tự biến mất, báo ai nhận bao nhiêu điểm', async () => {
    const handlers = new Map<string, Set<(d: unknown) => void>>()
    setRealtimeForTest({
      connected: true,
      on: (e: string, fn: (d: never) => void) => handlers.set(e, (handlers.get(e) ?? new Set()).add(fn as (d: unknown) => void)),
      off: (e: string, fn: (d: never) => void) => handlers.get(e)?.delete(fn as (d: unknown) => void),
    })
    try {
      let body: unknown
      server.use(
        http.post('/api/v1/invoices/earn-qr', async ({ request }) => {
          body = await request.json()
          return ok(made())
        }),
        http.get('/api/v1/invoices/i1', () => ok(paid)),
      )
      const user = userEvent.setup()
      render(<CounterScan mode="earn" user={STAFF} onLogout={vi.fn()} onNavigate={vi.fn()} />)
      await user.type(screen.getByLabelText(/Số tiền khách đã trả/), '150000')
      await user.click(screen.getByRole('button', { name: 'Tạo mã QR' }))
      expect(await screen.findByTestId('earn-qr')).toBeInTheDocument()
      expect(body).toEqual({ amount: 150000 })
      expect(screen.getByText('+15 điểm')).toBeInTheDocument()

      act(() => handlers.get('earn-qr:claimed')?.forEach((fn) => fn({ invoiceId: 'khac' })))
      expect(screen.getByTestId('earn-qr')).toBeInTheDocument()
      act(() => handlers.get('earn-qr:claimed')?.forEach((fn) => fn({ invoiceId: 'i1' })))
      expect(screen.queryByTestId('earn-qr')).not.toBeInTheDocument()
      await waitFor(() => expect(screen.getByText('Trần Văn Khách')).toBeInTheDocument())
      expect(screen.getByLabelText(/Số tiền khách đã trả/)).toHaveValue('')
    } finally {
      setRealtimeForTest(null)
    }
  })

  it('chưa đặt quy tắc tích điểm → báo lý do; huỷ mã thì quay lại ô nhập, giữ số tiền', async () => {
    let noRule = true
    server.use(
      http.post('/api/v1/invoices/earn-qr', () => (noRule ? err(409, 'INVALID_STATE', 'Quán chưa đặt quy tắc tích điểm.') : ok(made()))),
      http.post('/api/v1/invoices/i1/cancel', () => ok({ id: 'i1', status: 'CANCELLED' })),
    )
    const user = userEvent.setup()
    render(<CounterScan mode="earn" user={STAFF} onLogout={vi.fn()} onNavigate={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '200.000đ' }))
    await user.click(screen.getByRole('button', { name: 'Tạo mã QR' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Quán chưa đặt quy tắc tích điểm.')
    noRule = false
    await user.click(screen.getByRole('button', { name: 'Tạo mã QR' }))
    await user.click(await screen.findByRole('button', { name: 'Huỷ mã, nhập lại số tiền' }))
    expect(await screen.findByLabelText(/Số tiền khách đã trả/)).toHaveValue('200.000')
  })
})
