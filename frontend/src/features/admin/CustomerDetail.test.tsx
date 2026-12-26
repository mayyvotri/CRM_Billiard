import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import CustomerDetail from './CustomerDetail'

const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const STAFF = { fullName: 'Lê Thị Mai', role: 'STAFF' }
const ID = 'c123'
const DAY = 86_400_000

// components.schemas.CustomerDetail (docs-api/customers.yaml)
const detail = (extra: Record<string, unknown> = {}) => ({
  id: ID,
  customerCode: 'KH000123',
  fullName: 'Nguyễn Văn Minh',
  phone: '0987654321',
  birthday: '1992-08-15',
  note: 'Khách quen bàn P.02',
  favoriteGame: 'POCKET',
  pointBalance: 1250,
  totalSpent: 28450000,
  totalVisits: 46,
  customerTier: 'MEMBER',
  status: 'ACTIVE',
  hasAccount: true,
  createdAt: new Date(Date.now() - 800 * DAY).toISOString(),
  totalPointsEarned: 1500,
  totalPointsSpent: 250,
  updatedAt: new Date().toISOString(),
  mergedInto: null,
  pointsLock: { locked: false, reason: '', lockedAt: null },
  stats: { availableVoucherCount: 1, voucherCount: 2, redemptionCount: 1, pendingRedemptionCount: 0, pointTransactionCount: 9, pendingAdjustmentCount: 0, invoiceCount: 0, lastVisitAt: null },
  balanceHistory: [
    { month: '2026-06', balance: 200 },
    { month: '2026-07', balance: 380 },
    { month: '2026-08', balance: 750 },
    { month: '2026-09', balance: 900 },
    { month: '2026-10', balance: 1100 },
    { month: '2026-11', balance: 1250 },
  ],
  recentActivities: [
    { id: 'a1', transactionCode: 'PT9', type: 'EARN', points: 150, balanceBefore: 1100, balanceAfter: 1250, description: 'Tích điểm hóa đơn HD-9082', performedByName: null, createdAt: new Date().toISOString() },
  ],
  ...extra,
})
const tx = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `t${i}`,
  transactionCode: `PT0000000${i}`,
  type: 'EARN',
  points: 150,
  balanceBefore: 1100,
  balanceAfter: 1250,
  description: `Tích điểm hóa đơn #HD-90${i}`,
  performedByName: null,
  createdAt: '2026-05-20T07:30:00.000Z',
  ...extra,
})
const voucher = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  voucherCode: `VC${id.toUpperCase()}ABCDEFG`,
  status: 'AVAILABLE',
  claimMode: 'FREE',
  pointsUsed: 0,
  campaignId: null,
  issuedAt: '2026-11-10T03:00:00.000Z',
  expiresAt: new Date(Date.now() + 12 * DAY).toISOString(),
  usedAt: null,
  daysLeft: 12,
  expiringSoon: false,
  voucher: { id: 'v1', name: 'Giảm 50.000đ Giờ chơi Pocket', description: 'Áp dụng hóa đơn từ 2 tiếng', discountType: 'FIXED', discountValue: 50000, maxDiscountAmount: null, minInvoiceAmount: 0, applicableCategories: [], applicableAreas: [], stackingPolicy: 'NONE' },
  ...extra,
})
const redemption = {
  id: 'r1',
  redemptionCode: 'RED-2026-00001',
  status: 'COMPLETED',
  pointsUsed: 100,
  createdAt: '2026-05-15T12:00:00.000Z',
  pickupDeadline: '2026-05-22T16:59:59.999Z',
  verifiedAt: '2026-05-15T12:30:00.000Z',
  verifiedByName: 'Lê Thị Mai',
  cancelReason: '',
  cancelledAt: null,
  refundedPoints: 0,
  reward: { id: 'rw', name: 'Cà phê Muối Cung Đình', description: '', imageUrl: null },
}
const page = (data: unknown[], total = data.length, limit = 7) => HttpResponse.json({ success: true, data, meta: { page: 1, limit, total } })

type Overrides = { detail?: Record<string, unknown>; detailHandler?: () => Response | ReturnType<typeof HttpResponse.json>; txs?: unknown[]; txTotal?: number }
function useApi(o: Overrides = {}) {
  const calls = { tx: [] as URLSearchParams[], vouchers: [] as URLSearchParams[] }
  server.use(
    http.get(`/api/v1/customers/${ID}`, () => (o.detailHandler ? o.detailHandler() : HttpResponse.json({ success: true, data: detail(o.detail) }))),
    http.get(`/api/v1/customers/${ID}/point-transactions`, ({ request }) => {
      calls.tx.push(new URL(request.url).searchParams)
      const txs = o.txs ?? [tx(1), tx(2, { type: 'ADJUSTMENT', points: 200, balanceBefore: 1200, balanceAfter: 1400, performedByName: 'Trần Hoàng Long' }), tx(3, { type: 'REDEEM', points: -100 })]
      return page(txs, o.txTotal ?? txs.length)
    }),
    http.get(`/api/v1/customers/${ID}/vouchers`, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.vouchers.push(qs)
      if (qs.get('status') === 'AVAILABLE') return page([voucher('a')], 1, Number(qs.get('limit')))
      return page([voucher('a'), voucher('b', { status: 'REDEEMED', usedAt: '2026-11-12T03:00:00.000Z', daysLeft: null })], 2, 10)
    }),
    http.get(`/api/v1/customers/${ID}/redemptions`, () => page([redemption], 1, 10)),
  )
  return calls
}

function renderDetail(props: Partial<Parameters<typeof CustomerDetail>[0]> = {}) {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  const onOpenCustomer = vi.fn()
  const user = userEvent.setup()
  render(<CustomerDetail user={BOSS} customerId={ID} onLogout={onLogout} onNavigate={onNavigate} onOpenCustomer={onOpenCustomer} {...props} />)
  return { user, onLogout, onNavigate, onOpenCustomer }
}

describe('CustomerDetail (M20)', () => {
  it('TC-M20-01: hồ sơ + KPI khớp API; tab có số; biểu đồ; nhật ký điểm trước ➔ sau', async () => {
    useApi()
    renderDetail()
    expect(screen.getByRole('status', { name: 'Đang tải hồ sơ khách hàng' })).toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 1, name: 'Nguyễn Văn Minh' })).toBeInTheDocument()
    const profile = screen.getByRole('region', { name: 'Hồ sơ khách hàng' })
    expect(profile).toHaveTextContent('#KH000123')
    expect(profile).toHaveTextContent('Đã kích hoạt')
    expect(profile).toHaveTextContent('2 năm gắn bó')
    expect(profile).toHaveTextContent('Sinh nhật 15/08/1992')
    expect(profile).toHaveTextContent('Pocket Lỗ 9 bóng / 10 bóng')
    expect(profile).toHaveTextContent('Ghi chú: Khách quen bàn P.02')
    // Khách đã kích hoạt → không có nút cấp mã
    expect(within(profile).queryByRole('button', { name: /Mở tài khoản/ })).not.toBeInTheDocument()

    expect(screen.getByTestId('kpi-points')).toHaveTextContent('1.250 điểm')
    const kpi = screen.getByRole('region', { name: 'Chỉ số khách hàng' })
    expect(kpi).toHaveTextContent('Đã tích 1.500 • Đã dùng 250')
    expect(kpi).toHaveTextContent('28.450.000 đ')
    expect(kpi).toHaveTextContent('46 lượt chơi')
    expect(kpi).toHaveTextContent(/Lần ghé gần nhất(timer)?—/)

    const tabs = screen.getByRole('tablist', { name: 'Lịch sử' })
    expect(within(tabs).getByRole('tab', { name: /Giao dịch điểm & Lịch sử \(9\)/ })).toHaveAttribute('aria-selected', 'true')
    expect(within(tabs).getByRole('tab', { name: /Lịch sử hóa đơn \(0\)/ })).toBeInTheDocument()
    expect(within(tabs).getByRole('tab', { name: /Kho Voucher \(2\)/ })).toBeInTheDocument()
    expect(within(tabs).getByRole('tab', { name: /Đổi quà \(1\)/ })).toBeInTheDocument()

    expect(screen.getByRole('img', { name: 'Biểu đồ số dư điểm 6 tháng' })).toBeInTheDocument()
    expect(screen.getByText(/Biến động số dư điểm \(T6\/2026 - T11\/2026\)/)).toBeInTheDocument()
    expect(screen.getByText('Tăng +525%')).toBeInTheDocument()

    const rows = await screen.findAllByRole('row')
    expect(rows[2]).toHaveTextContent('ADJUSTMENT')
    expect(rows[2]).toHaveTextContent('+200 điểm')
    expect(rows[2]).toHaveTextContent('1.200 ➔ 1.400')
    expect(rows[2]).toHaveTextContent('Thao tác bởi: Trần Hoàng Long')
    expect(rows[3]).toHaveTextContent('−100 điểm')
    expect(screen.getByText(/Hiển thị 1 - 3 trên tổng số 3 giao dịch/)).toBeInTheDocument()

    const right = screen.getByRole('region', { name: 'Voucher đang sở hữu' })
    expect(right).toHaveTextContent('1 khả dụng')
    expect(await within(right).findByText('Giảm 50.000đ Giờ chơi Pocket')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Hoạt động gần đây' })).toHaveTextContent('Tích điểm hóa đơn: +150 điểm')
  })

  it('Staff: SĐT bị che từ backend, không có nút mắt; không thấy Gộp / Khóa tích điểm (TC-M20-16)', async () => {
    useApi({ detail: { phone: '0987***321' } })
    const { user } = renderDetail({ user: STAFF })
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByTestId('detail-phone')).toHaveTextContent('0987***321')
    expect(screen.queryByRole('button', { name: /số điện thoại/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Thao tác khác' }))
    const menu = screen.getByRole('menu', { name: 'Thao tác khác' })
    expect(within(menu).queryByRole('menuitem', { name: /Gộp hồ sơ/ })).not.toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: /Khóa tích điểm/ })).not.toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: /Tặng voucher/ })).toBeInTheDocument()
  })

  it('Boss: SĐT che sẵn, bấm mắt hiện đủ', async () => {
    useApi()
    const { user } = renderDetail()
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByTestId('detail-phone')).toHaveTextContent('0987***321')
    await user.click(screen.getByRole('button', { name: 'Hiện đầy đủ số điện thoại' }))
    expect(screen.getByTestId('detail-phone')).toHaveTextContent('0987 654 321')
  })

  it('TC-M20-02: sao chép mã KH → clipboard đúng mã', async () => {
    useApi()
    const { user } = renderDetail()
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'Sao chép mã khách' }))
    expect(await navigator.clipboard.readText()).toBe('KH000123')
    expect(await screen.findByText('Đã sao chép mã KH000123')).toBeInTheDocument()
  })

  it('TC-M20-06: lọc nghiệp vụ gửi type; phân trang', async () => {
    const calls = useApi({ txTotal: 20 })
    const { user } = renderDetail()
    await screen.findAllByRole('row')
    await user.selectOptions(screen.getByRole('combobox', { name: /Lọc nghiệp vụ/ }), 'ADJUSTMENT')
    await waitFor(() => expect(calls.tx.at(-1)?.get('type')).toBe('ADJUSTMENT'))
    expect(calls.tx.at(-1)?.get('limit')).toBe('7')
    await screen.findAllByRole('row')
    await user.click(screen.getByRole('button', { name: 'Sau' }))
    await waitFor(() => expect(calls.tx.at(-1)?.get('page')).toBe('2'))
  })

  it('tab hóa đơn trống; tab voucher + lọc; tab đổi quà', async () => {
    const calls = useApi()
    const { user } = renderDetail()
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('tab', { name: /Lịch sử hóa đơn/ }))
    expect(screen.getByText('Chưa có hóa đơn')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /Kho Voucher/ }))
    const panel = screen.getByRole('tabpanel', { name: 'Kho voucher' })
    expect(await within(panel).findByText('VCBABCDEFG')).toBeInTheDocument()
    expect(panel).toHaveTextContent('Đã sử dụng')
    await user.selectOptions(within(panel).getByRole('combobox', { name: /Trạng thái/ }), 'EXPIRED')
    await waitFor(() => expect(calls.vouchers.at(-1)?.get('status')).toBe('EXPIRED'))

    await user.click(screen.getByRole('tab', { name: /Đổi quà/ }))
    const rp = screen.getByRole('tabpanel', { name: 'Đổi quà' })
    expect(await within(rp).findByText('RED-2026-00001')).toBeInTheDocument()
    expect(rp).toHaveTextContent('Cà phê Muối Cung Đình')
    expect(rp).toHaveTextContent('Đã nhận')
    expect(rp).toHaveTextContent('Lê Thị Mai')
  })

  it('TC-M20-19: hồ sơ đã gộp → chuyển sang hồ sơ chính; 404 → báo không tìm thấy', async () => {
    useApi({ detail: { status: 'MERGED', mergedInto: { id: 'main', customerCode: 'KH000001' } } })
    const { onOpenCustomer } = renderDetail()
    await waitFor(() => expect(onOpenCustomer).toHaveBeenCalledWith('main', { redirectedFrom: 'KH000123' }))
  })

  it('404 → thông báo; 401 → đăng xuất', async () => {
    useApi({ detailHandler: () => HttpResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'x' } }, { status: 404 }) })
    renderDetail()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không tìm thấy khách hàng')
  })

  it('401 khi tải hồ sơ → xoá token, gọi onLogout', async () => {
    useApi({ detailHandler: () => HttpResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 }) })
    const { onLogout } = renderDetail()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })

  it('hồ sơ chuyển từ hồ sơ đã gộp → hiện thông báo; nút quay lại danh sách', async () => {
    useApi()
    const { user, onNavigate } = renderDetail({ redirectedFrom: 'KH000891' })
    expect(await screen.findByText('Hồ sơ KH000891 đã được gộp vào hồ sơ này (KH000123).')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Danh sách khách hàng/ }))
    expect(onNavigate).toHaveBeenCalledWith('customers')
  })

  it('khách chưa kích hoạt → nút "Mở tài khoản"; đang khóa tích điểm → nhãn', async () => {
    useApi({ detail: { hasAccount: false, pointsLock: { locked: true, reason: 'Nghi gian lận', lockedAt: new Date().toISOString() } } })
    renderDetail()
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByRole('button', { name: /Mở tài khoản/ })).toBeEnabled()
    expect(screen.getByText('Đang khóa tích điểm')).toBeInTheDocument()
    expect(screen.getByText('Chưa kích hoạt')).toBeInTheDocument()
  })
})

describe('Modal M20', () => {
  const customerDTO = { id: ID, customerCode: 'KH000123', fullName: 'Nguyễn Văn Minh', phone: '0987***321', hasAccount: true }
  const loginOk = (tempPassword: string | null) => HttpResponse.json({ success: true, data: { customer: customerDTO, linked: !tempPassword, tempPassword, expiresAt: tempPassword ? new Date(Date.now() + 86_400_000).toISOString() : null } })

  it('UC-60: khách quên mật khẩu → menu "Đặt lại mật khẩu" → xác nhận → mật khẩu 1', async () => {
    useApi({ detail: { hasAccount: true, phone: '0987***321' } })
    const bodies: unknown[] = []
    server.use(
      http.post(`/api/v1/customers/${ID}/reset-password`, async ({ request }) => {
        bodies.push(await request.json())
        return loginOk('1')
      }),
    )
    const { user } = renderDetail({ user: STAFF })
    await user.click(await screen.findByRole('button', { name: 'Thao tác khác' }))
    await user.click(screen.getByRole('menuitem', { name: /Đặt lại mật khẩu/ }))
    expect(bodies).toEqual([]) // chưa xác nhận thì chưa đặt lại
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Đặt lại mật khẩu' }))
    expect(await screen.findByRole('status', { name: 'Thông tin đăng nhập' })).toHaveTextContent('Mật khẩu: 1')
    expect(bodies).toEqual([{}])
  })

  it('UC-60: số đã có tài khoản khách → hỏi, "Đúng" gửi linkAccount = true', async () => {
    useApi({ detail: { hasAccount: false } })
    const bodies: unknown[] = []
    server.use(
      http.post(`/api/v1/customers/${ID}/reset-password`, async ({ request }) => {
        bodies.push(await request.json())
        return bodies.length === 1
          ? HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'x', details: [{ reason: 'PHONE_HAS_ACCOUNT', maskedEmail: 'mi***@gmail.com' }] } }, { status: 409 })
          : loginOk(null)
      }),
    )
    const { user } = renderDetail()
    await user.click(await screen.findByRole('button', { name: /Mở tài khoản/ }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mở tài khoản' }))
    expect(await screen.findByText('mi***@gmail.com')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Đúng, dùng tài khoản đó' }))
    expect(await screen.findByText(/Đã gắn thẻ hội viên này/)).toBeInTheDocument()
    expect(bodies[1]).toEqual({ linkAccount: true })
  })

  it('TC-M20-03: sửa hồ sơ → PATCH chỉ trường đổi; SĐT trùng → lỗi dưới ô', async () => {
    useApi()
    const bodies: unknown[] = []
    let dup = true
    server.use(
      http.patch(`/api/v1/customers/${ID}`, async ({ request }) => {
        const b = (await request.json()) as Record<string, unknown>
        bodies.push(b)
        if (b.phone && dup) {
          dup = false
          return HttpResponse.json({ success: false, error: { code: 'DUPLICATE', message: 'x', details: [{ field: 'body.phone', message: 'Số điện thoại đã tồn tại' }] } }, { status: 409 })
        }
        return HttpResponse.json({ success: true, data: detail(), meta: { changed: Object.keys(b) } })
      }),
    )
    const { user } = renderDetail()
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'Sửa hồ sơ' }))
    const dialog = screen.getByRole('dialog', { name: 'Sửa hồ sơ khách hàng' })
    const phone = within(dialog).getByLabelText(/Số điện thoại/)
    await user.clear(phone)
    await user.type(phone, '0922222222')
    await user.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }))
    expect(await within(dialog).findByText('Số điện thoại đã thuộc hồ sơ khác')).toBeInTheDocument()
    expect(bodies[0]).toEqual({ phone: '0922222222' })

    await user.clear(phone)
    await user.type(phone, '0987654321')
    const note = within(dialog).getByLabelText('Ghi chú')
    await user.clear(note)
    await user.type(note, 'Khách VIP')
    await user.click(within(dialog).getByRole('button', { name: 'Lưu thay đổi' }))
    expect(await screen.findByText('Đã cập nhật hồ sơ khách hàng.')).toBeInTheDocument()
    expect(bodies[1]).toEqual({ note: 'Khách VIP' })
  })

  it('Staff: ô SĐT bị khoá trong form sửa', async () => {
    useApi({ detail: { phone: '0987***321' } })
    const { user } = renderDetail({ user: STAFF })
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'Sửa hồ sơ' }))
    expect(within(screen.getByRole('dialog')).getByLabelText(/Số điện thoại/)).toBeDisabled()
  })

  it('TC-M20-07/08/09/10: điều chỉnh điểm – xem trước, chặn thiếu lý do / ≤ 0 / vượt số dư, Boss áp dụng ngay', async () => {
    useApi()
    let sent: unknown = null
    let key = ''
    server.use(
      http.post(`/api/v1/customers/${ID}/point-adjustments`, async ({ request }) => {
        sent = await request.json()
        key = request.headers.get('Idempotency-Key') ?? ''
        return HttpResponse.json(
          { success: true, data: { applied: true, pointBalance: 1300, transaction: tx(9, { type: 'ADJUSTMENT', points: 50 }) } },
          { status: 201 },
        )
      }),
    )
    const { user } = renderDetail()
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'Điều chỉnh điểm' }))
    const dialog = screen.getByRole('dialog', { name: 'Điều chỉnh điểm thưởng' })

    // Thiếu điểm + lý do → không gửi
    await user.click(within(dialog).getByRole('button', { name: /Áp dụng ngay không cần duyệt/ }))
    expect(within(dialog).getByText('Nhập số điểm nguyên lớn hơn 0')).toBeInTheDocument()
    expect(within(dialog).getByText('Nhập lý do điều chỉnh (tối thiểu 5 ký tự)')).toBeInTheDocument()
    expect(sent).toBeNull()

    // Trừ vượt số dư → chặn
    await user.click(within(dialog).getByRole('radio', { name: /Trừ điểm/ }))
    await user.type(within(dialog).getByLabelText(/Số điểm điều chỉnh/), '2000')
    expect(within(dialog).getByTestId('adjust-preview')).toHaveTextContent('Hiện tại: 1.250 điểm')
    expect(within(dialog).getByTestId('adjust-preview')).toHaveTextContent('Sau điều chỉnh: −750 điểm (−2.000)')
    await user.type(within(dialog).getByLabelText(/Lý do điều chỉnh/), 'Sửa sai cộng trùng')
    await user.click(within(dialog).getByRole('button', { name: /Áp dụng ngay/ }))
    expect(within(dialog).getByText('Vượt quá số dư hiện tại (1.250 điểm)')).toBeInTheDocument()
    expect(sent).toBeNull()

    // Cộng 50 → xem trước đúng → gửi
    await user.click(within(dialog).getByRole('radio', { name: /Cộng điểm/ }))
    const pts = within(dialog).getByLabelText(/Số điểm điều chỉnh/)
    await user.clear(pts)
    await user.type(pts, '50')
    expect(within(dialog).getByTestId('adjust-preview')).toHaveTextContent('Sau điều chỉnh: 1.300 điểm (+50)')
    await user.selectOptions(within(dialog).getByLabelText(/Loại lý do/), 'INCIDENT')
    await user.click(within(dialog).getByRole('button', { name: /Áp dụng ngay/ }))
    expect(await screen.findByText('Đã điều chỉnh điểm. Số dư mới: 1.300 điểm.')).toBeInTheDocument()
    expect(sent).toEqual({ direction: 'PLUS', points: 50, reasonType: 'INCIDENT', reason: 'Sửa sai cộng trùng' })
    expect(key).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('TC-M20-11: Staff chỉ có "Gửi yêu cầu duyệt lên Boss" → 202 → thông báo chờ duyệt; 403 khi chưa được cấp quyền', async () => {
    useApi()
    let forbidden = true
    server.use(
      http.post(`/api/v1/customers/${ID}/point-adjustments`, () =>
        forbidden
          ? HttpResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'x' } }, { status: 403 })
          : HttpResponse.json({ success: true, data: { applied: false, pointBalance: 1250, request: { id: 'q1', points: 10, status: 'PENDING_APPROVAL', reasonType: 'OTHER', reason: 'Bù điểm sinh nhật', createdAt: new Date().toISOString() } } }, { status: 202 }),
      ),
    )
    const { user } = renderDetail({ user: STAFF })
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'Điều chỉnh điểm' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByRole('button', { name: /Áp dụng ngay/ })).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText(/Số điểm điều chỉnh/), '10')
    await user.type(within(dialog).getByLabelText(/Lý do điều chỉnh/), 'Bù điểm sinh nhật')
    await user.click(within(dialog).getByRole('button', { name: /Gửi yêu cầu duyệt lên Boss/ }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Bạn chưa được cấp quyền điều chỉnh điểm')
    forbidden = false
    await user.click(within(dialog).getByRole('button', { name: /Gửi yêu cầu duyệt lên Boss/ }))
    expect(await screen.findByText('Đã gửi yêu cầu điều chỉnh điểm lên Boss duyệt. Số dư chưa thay đổi.')).toBeInTheDocument()
  })

  it('TC-M20-13/14: gộp – tìm hồ sơ phụ, xem trước "Sau gộp", nút khoá tới khi gõ đúng mã; thành công → toast', async () => {
    useApi()
    let sent: unknown = null
    server.use(
      http.get('/api/v1/customers', () =>
        HttpResponse.json({
          success: true,
          data: [
            { ...detail(), id: 's1', customerCode: 'KH000891', fullName: 'Đặng Quốc Bảo', pointBalance: 300, mergedIntoCode: null },
            { ...detail(), id: 's2', customerCode: 'KH000777', fullName: 'Đã Gộp', status: 'MERGED', mergedIntoCode: 'KH000001' },
          ],
          meta: { page: 1, limit: 20, total: 2, counts: {}, stats: {} },
        }),
      ),
      http.get('/api/v1/customers/s1', () =>
        HttpResponse.json({ success: true, data: detail({ id: 's1', customerCode: 'KH000891', fullName: 'Đặng Quốc Bảo', pointBalance: 300, stats: { ...detail().stats, voucherCount: 1, redemptionCount: 0 } }) }),
      ),
      http.post('/api/v1/customers/merge', async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: { primary: { ...detail(), pointBalance: 1550 }, secondary: {}, moved: { points: 300, vouchers: 1, redemptions: 0, claims: 0 } } })
      }),
    )
    const { user } = renderDetail({ initialAction: 'merge' })
    const dialog = await screen.findByRole('dialog', { name: 'Gộp hồ sơ khách hàng trùng lặp' })
    await user.type(within(dialog).getByLabelText(/Hồ sơ phụ cần gộp/), 'dang quoc')
    const results = await within(dialog).findByRole('list', { name: 'Kết quả tìm hồ sơ phụ' })
    expect(await within(results).findByRole('button', { name: /KH000777/ })).toBeDisabled() // đã gộp → không chọn được
    await user.click(within(results).getByRole('button', { name: /KH000891/ }))
    expect(await within(dialog).findByTestId('merge-after')).toHaveTextContent('Sau gộp: 1.550 điểm (+300)')

    const submit = within(dialog).getByRole('button', { name: /Xác nhận gộp vĩnh viễn/ })
    await user.type(within(dialog).getByLabelText(/Lý do gộp/), 'Khách đổi số điện thoại')
    await user.type(within(dialog).getByLabelText(/Xác nhận bảo mật/), 'KH000891')
    expect(submit).toBeDisabled()
    await user.clear(within(dialog).getByLabelText(/Xác nhận bảo mật/))
    await user.type(within(dialog).getByLabelText(/Xác nhận bảo mật/), 'kh000123')
    expect(submit).toBeEnabled()
    await user.click(submit)
    expect(await screen.findByText('Thao tác thành công! Đã gộp KH000891. Số dư mới: 1.550 điểm.')).toBeInTheDocument()
    expect(sent).toEqual({ primaryId: ID, secondaryId: 's1', reason: 'Khách đổi số điện thoại', confirmCode: 'kh000123' })
  })

  it('gộp bị chặn (409 PENDING_ACTIVITY) → thông báo lý do', async () => {
    useApi()
    server.use(
      http.get('/api/v1/customers', () =>
        HttpResponse.json({ success: true, data: [{ ...detail(), id: 's1', customerCode: 'KH000891', mergedIntoCode: null }], meta: { page: 1, limit: 20, total: 1, counts: {}, stats: {} } }),
      ),
      http.get('/api/v1/customers/s1', () => HttpResponse.json({ success: true, data: detail({ id: 's1', customerCode: 'KH000891' }) })),
      http.post('/api/v1/customers/merge', () =>
        HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'x', details: [{ field: 'secondaryId', reason: 'PENDING_ACTIVITY' }] } }, { status: 409 }),
      ),
    )
    const { user } = renderDetail({ initialAction: 'merge' })
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText(/Hồ sơ phụ cần gộp/), 'KH000891')
    await user.click(await within(dialog).findByRole('button', { name: /KH000891/ }))
    await user.type(await within(dialog).findByLabelText(/Lý do gộp/), 'Gộp hồ sơ trùng')
    await user.type(within(dialog).getByLabelText(/Xác nhận bảo mật/), 'KH000123')
    await user.click(within(dialog).getByRole('button', { name: /Xác nhận gộp vĩnh viễn/ }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('còn quà chờ nhận')
  })

  it('UC-76: tặng voucher – chọn mẫu → POST kèm Idempotency-Key; trùng → báo lỗi', async () => {
    useApi()
    let dup = true
    let body: unknown = null
    server.use(
      http.get('/api/v1/customers/voucher-templates', () =>
        HttpResponse.json({ success: true, data: [{ id: 'v1', name: 'Giảm 50.000đ giờ chơi', description: '', discountType: 'FIXED', discountValue: 50000, maxDiscountAmount: null, minInvoiceAmount: 0, validDurationDays: 30 }] }),
      ),
      http.post(`/api/v1/customers/${ID}/vouchers`, async ({ request }) => {
        body = await request.json()
        if (dup) {
          dup = false
          return HttpResponse.json({ success: false, error: { code: 'DUPLICATE', message: 'x' } }, { status: 409 })
        }
        return HttpResponse.json({ success: true, data: voucher('n', { voucherCode: 'VCNEW1234567' }) }, { status: 201 })
      }),
    )
    const { user } = renderDetail()
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'Thao tác khác' }))
    await user.click(screen.getByRole('menuitem', { name: /Tặng voucher/ }))
    const dialog = screen.getByRole('dialog', { name: 'Tặng voucher cho khách' })
    await user.click(await within(dialog).findByRole('radio', { name: /Giảm 50.000đ giờ chơi/ }))
    expect(within(dialog).getByText(/Hạn dùng 30 ngày/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Tặng voucher' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('không tặng trùng')
    expect(body).toEqual({ voucherId: 'v1' })
    await user.click(within(dialog).getByRole('button', { name: 'Tặng voucher' }))
    expect(await screen.findByText(/Đã tặng voucher .* \(mã VCNEW1234567\)/)).toBeInTheDocument()
  })

  it('khoá tích điểm (Boss): bắt buộc lý do → PATCH → toast', async () => {
    useApi()
    let body: unknown = null
    server.use(
      http.patch(`/api/v1/customers/${ID}/points-lock`, async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ success: true, data: { locked: true, reason: 'Nghi gian lận', lockedAt: new Date().toISOString() }, meta: { changed: true } })
      }),
    )
    const { user } = renderDetail()
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'Thao tác khác' }))
    await user.click(screen.getByRole('menuitem', { name: /Khóa tích điểm tài khoản/ }))
    const dialog = screen.getByRole('dialog', { name: 'Khóa tích điểm tài khoản' })
    await user.click(within(dialog).getByRole('button', { name: /Xác nhận khóa/ }))
    expect(within(dialog).getByText('Nhập lý do khoá (tối thiểu 5 ký tự)')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText(/Lý do khóa/), 'Nghi gian lận tích điểm')
    await user.click(within(dialog).getByRole('button', { name: /Xác nhận khóa/ }))
    expect(await screen.findByText('Đã khóa tích điểm tài khoản.')).toBeInTheDocument()
    expect(body).toEqual({ locked: true, reason: 'Nghi gian lận tích điểm' })
  })

  it('đóng hộp thoại bằng Esc', async () => {
    useApi()
    const { user } = renderDetail()
    await screen.findByRole('heading', { level: 1 })
    await user.click(screen.getByRole('button', { name: 'Điều chỉnh điểm' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
