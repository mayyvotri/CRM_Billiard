import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import CampaignWizard from './CampaignWizard'

const BASE = '/api/v1/campaigns/manage'
const TPL = '/api/v1/vouchers/templates'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const DRAFT_KEY = 'campaignWizard.lastDraftId'

const tpl = (id: string, x: Record<string, unknown> = {}) => ({
  id,
  name: `Mẫu ${id}`,
  description: '',
  discountType: 'FIXED',
  discountValue: 50000,
  maxDiscountAmount: null,
  minInvoiceAmount: 150000,
  applicableCategories: [],
  applicableAreas: ['POCKET'],
  validDurationDays: 30,
  codePrefix: 'PKT50',
  stackingPolicy: 'NONE',
  status: 'ACTIVE',
  campaignCount: 0,
  issuedCount: 0,
  redeemedCount: 0,
  usageRate: null,
  locked: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...x,
})
const pocket = tpl('t1', { name: 'Giảm 50k Pocket' })
const carom = tpl('t2', { name: 'Giảm 30% Carom VIP', discountType: 'PERCENT', discountValue: 30, maxDiscountAmount: 80000, codePrefix: 'CRM30', validDurationDays: 14 })
const campaign = (x: Record<string, unknown> = {}) => ({
  id: 'c1',
  code: 'CMP-2026-001',
  name: 'Giờ Vàng Mùa Hè 2026',
  description: '',
  claimMode: 'POINTS',
  pointsRequired: 0,
  voucherId: null,
  voucher: null,
  totalQuantity: null,
  maxClaimsPerCustomer: 1,
  claimStartAt: null,
  claimEndAt: null,
  noEndDate: false,
  flashDrop: { enabled: false, openTime: null, closeTime: null, weekdays: [] },
  status: 'DRAFT',
  publishedAt: null,
  stats: { totalQuantity: 0, claimedQuantity: 0, remainingQuantity: 0, claimRate: null, redeemedCount: 0, burnRate: null, customerCount: 0 },
  canEdit: true,
  canAddBudget: false,
  createdAt: '2026-06-01T07:28:05.000Z',
  updatedAt: '2026-06-01T07:28:05.000Z',
  ...x,
})
const ok = (data: unknown, status = 200) => HttpResponse.json({ success: true, data }, { status })
const fail = (status: number, code: string, details: unknown[] = [], message = 'x') => HttpResponse.json({ success: false, error: { code, message, details } }, { status })

// Server giả: lưu trạng thái bản nháp giữa các lần gọi
function useApi({ existing = null as Record<string, unknown> | null, publish = (c: Record<string, unknown>) => ok({ ...c, status: 'ACTIVE' }) as Response } = {}) {
  const calls = { tplQuery: [] as URLSearchParams[], creates: [] as Record<string, unknown>[], updates: [] as Record<string, unknown>[], publishes: 0 }
  let current: Record<string, unknown> | null = existing
  server.use(
    http.get(TPL, ({ request }) => {
      calls.tplQuery.push(new URL(request.url).searchParams)
      return HttpResponse.json({ success: true, data: [pocket, carom], meta: { page: 1, limit: 100, total: 2, counts: { all: 2 }, activeCount: 2 } })
    }),
    http.get(`${BASE}/:id`, ({ params }) => (current && current.id === params.id ? ok(current) : fail(404, 'NOT_FOUND'))),
    http.post(BASE, async ({ request }) => {
      const b = (await request.json()) as Record<string, unknown>
      calls.creates.push(b)
      current = campaign({ ...b, code: b.code ?? 'CMP-2026-001', updatedAt: '2026-06-01T07:28:05.000Z' })
      return ok(current, 201)
    }),
    http.put(`${BASE}/:id`, async ({ request }) => {
      const b = (await request.json()) as Record<string, unknown>
      calls.updates.push(b)
      current = { ...current, ...b, updatedAt: '2026-06-01T07:30:10.000Z' }
      return ok(current)
    }),
    http.post(`${BASE}/:id/publish`, () => {
      calls.publishes += 1
      return publish(current!)
    }),
  )
  return calls
}
function renderWizard(campaignId: string | null = null) {
  localStorage.setItem('accessToken', 'token-x')
  const onDone = vi.fn()
  const onOpen = vi.fn()
  const onLogout = vi.fn()
  const u = userEvent.setup()
  render(<CampaignWizard user={BOSS} campaignId={campaignId} onLogout={onLogout} onDone={onDone} onOpen={onOpen} />)
  return { user: u, onDone, onOpen, onLogout }
}
const nextBtn = () => screen.getByRole('button', { name: /Tiếp tục:/ })
async function fillStep1(user: ReturnType<typeof userEvent.setup>, name = 'Giờ Vàng Mùa Hè 2026') {
  await user.type(screen.getByLabelText(/Tên chiến dịch ưu đãi/), name)
}
async function fillStep2(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('radio', { name: /Giảm 50k Pocket/ }))
  await user.type(screen.getByLabelText(/Tổng số lượng voucher/), '500')
  await user.type(screen.getByLabelText(/Số điểm quy đổi/), '200')
}
async function fillStep3(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/Bắt đầu từ/), '2026-06-01T09:00')
  await user.type(screen.getByLabelText(/Kết thúc vào/), '2026-06-30T23:59')
}

describe('CampaignWizard (M27)', () => {
  it('TC-M27-01/13: đi hết 4 bước → Công bố; % hoàn tất 25/50/75/100; quay lại không mất dữ liệu', async () => {
    const calls = useApi()
    const { user, onDone } = renderWizard()
    expect(screen.getByTestId('progress')).toHaveTextContent('25% Hoàn tất')
    await fillStep1(user)
    await user.click(nextBtn())
    expect(screen.getByTestId('progress')).toHaveTextContent('50% Hoàn tất')
    await fillStep2(user)
    await user.click(nextBtn())
    expect(screen.getByTestId('progress')).toHaveTextContent('75% Hoàn tất')
    // Quay lại bước 2 → dữ liệu còn nguyên
    await user.click(screen.getByRole('button', { name: /Quay lại Bước 2/ }))
    expect(screen.getByLabelText(/Tổng số lượng voucher/)).toHaveValue('500')
    expect(screen.getByRole('radio', { name: /Giảm 50k Pocket/ })).toBeChecked()
    await user.click(nextBtn())
    await fillStep3(user)
    await user.click(nextBtn())
    expect(screen.getByTestId('progress')).toHaveTextContent('100% Hoàn tất')
    await user.click(screen.getByRole('button', { name: /Công bố chiến dịch/ }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('Đã công bố chiến dịch "Giờ Vàng Mùa Hè 2026" (CMP-2026-001) – trạng thái: Đang mở.'))
    expect(calls.publishes).toBe(1)
    expect(calls.creates[0].name).toBe('Giờ Vàng Mùa Hè 2026')
    // Lần lưu cuối gửi đủ dữ liệu theo schema
    expect(calls.updates.at(-1)).toMatchObject({
      name: 'Giờ Vàng Mùa Hè 2026',
      claimMode: 'POINTS',
      pointsRequired: 200,
      voucherId: 't1',
      totalQuantity: 500,
      maxClaimsPerCustomer: 1,
      claimStartAt: '2026-06-01T09:00:00+07:00',
      claimEndAt: '2026-06-30T23:59:00+07:00',
      noEndDate: false,
      flashDrop: { enabled: false, openTime: null, closeTime: null, weekdays: [] },
    })
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
  })

  it('TC-M27-02: bỏ trống tên → không qua bước 1', async () => {
    useApi()
    const { user } = renderWizard()
    await user.click(nextBtn())
    expect(screen.getByText('Nhập tên chiến dịch')).toBeInTheDocument()
    expect(screen.getByTestId('progress')).toHaveTextContent('25%')
  })

  it('TC-M27-03: mã bỏ trống → tự sinh (điền lại vào ô); mã trùng → lỗi dưới ô', async () => {
    const calls = useApi()
    server.use(http.post(BASE, async ({ request }) => {
      const b = (await request.json()) as Record<string, unknown>
      calls.creates.push(b)
      if (b.code === 'CMP-SUMMER') return fail(409, 'DUPLICATE', [{ field: 'body.code', message: 'Mã "CMP-SUMMER" đã được dùng cho chiến dịch khác' }])
      return ok(campaign({ name: b.name }), 201)
    }))
    const { user } = renderWizard()
    await fillStep1(user)
    await user.type(screen.getByLabelText(/Mã chiến dịch/), 'cmp-summer')
    await user.click(screen.getByRole('button', { name: 'Lưu nháp' }))
    expect(await screen.findByText('Mã "CMP-SUMMER" đã được dùng cho chiến dịch khác')).toBeInTheDocument()
    await user.clear(screen.getByLabelText(/Mã chiến dịch/))
    await user.click(screen.getByRole('button', { name: 'Lưu nháp' }))
    await waitFor(() => expect(screen.getByLabelText(/Mã chiến dịch/)).toHaveValue('CMP-2026-001'))
    expect(calls.creates.at(-1)?.code).toBeNull()
  })

  it('TC-M27-04/05/06: chỉ hiện mẫu đang bật; không chọn mẫu / số lượng ≤ 0 / điểm ≤ 0 → không qua bước 2; Miễn phí ẩn ô điểm', async () => {
    const calls = useApi()
    const { user } = renderWizard()
    await fillStep1(user)
    await user.click(nextBtn())
    await screen.findByRole('radio', { name: /Giảm 50k Pocket/ })
    expect(calls.tplQuery[0].get('status')).toBe('ACTIVE')
    expect(screen.getAllByRole('radio', { name: /Giảm/ })).toHaveLength(2)
    await user.type(screen.getByLabelText(/Tổng số lượng voucher/), '0')
    await user.type(screen.getByLabelText(/Số điểm quy đổi/), '0')
    await user.click(nextBtn())
    expect(screen.getByText('Chọn mẫu voucher')).toBeInTheDocument()
    expect(screen.getByText('Tổng số lượng phải lớn hơn 0')).toBeInTheDocument()
    expect(screen.getByText('Đổi bằng điểm: số điểm phải lớn hơn 0')).toBeInTheDocument()
    expect(screen.getByTestId('progress')).toHaveTextContent('50%')
    // Đổi sang miễn phí → ô điểm biến mất
    await user.click(screen.getByRole('button', { name: /Quay lại Bước 1/ }))
    await user.click(screen.getByRole('radio', { name: /Nhận miễn phí/ }))
    await user.click(nextBtn())
    expect(screen.queryByLabelText(/Số điểm quy đổi/)).not.toBeInTheDocument()
  })

  it('TC-M27-07/08: ngày kết thúc trước ngày bắt đầu → lỗi; bật không thời hạn → ẩn ngày kết thúc', async () => {
    useApi()
    const { user } = renderWizard()
    await fillStep1(user)
    await user.click(nextBtn())
    await fillStep2(user)
    await user.click(nextBtn())
    await user.type(screen.getByLabelText(/Bắt đầu từ/), '2026-06-10T09:00')
    await user.type(screen.getByLabelText(/Kết thúc vào/), '2026-06-01T09:00')
    await user.click(nextBtn())
    expect(screen.getByText('Ngày kết thúc phải sau ngày bắt đầu')).toBeInTheDocument()
    await user.click(screen.getByRole('switch'))
    expect(screen.queryByLabelText(/Kết thúc vào/)).not.toBeInTheDocument()
    await user.click(nextBtn())
    expect(screen.getByTestId('progress')).toHaveTextContent('100%')
    expect(screen.getByRole('region', { name: 'Xem lại Thời gian & Khung giờ' })).toHaveTextContent('10/06/2026 09:00 → Không thời hạn')
  })

  it('TC-M27-09/10: giờ đóng ≤ giờ mở hoặc không chọn ngày → lỗi; "Chọn cả tuần" chọn đủ T2–CN, nhãn đúng', async () => {
    useApi()
    const { user } = renderWizard()
    await fillStep1(user)
    await user.click(nextBtn())
    await fillStep2(user)
    await user.click(nextBtn())
    await fillStep3(user)
    await user.click(screen.getByLabelText('Bật giới hạn giờ'))
    expect(screen.getByTestId('weekday-label')).toHaveTextContent('(Đang chọn Thứ 2 - Thứ 6)')
    const close = screen.getByLabelText('Giờ đóng cổng săn mã')
    await user.clear(close)
    await user.type(close, '13:00')
    for (const d of ['T2', 'T3', 'T4', 'T5', 'T6']) await user.click(screen.getByRole('button', { name: d }))
    expect(screen.getByTestId('weekday-label')).toHaveTextContent('Chưa chọn ngày nào')
    await user.click(nextBtn())
    expect(screen.getByText('Giờ đóng phải sau giờ mở')).toBeInTheDocument()
    expect(screen.getByText('Chọn ít nhất 1 ngày trong tuần')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Chọn cả tuần' }))
    expect(screen.getByTestId('weekday-label')).toHaveTextContent('(Đang chọn cả tuần)')
    for (const d of ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']) expect(screen.getByRole('button', { name: d })).toHaveAttribute('aria-pressed', 'true')
    await user.clear(close)
    await user.type(close, '18:00')
    await user.click(nextBtn())
    expect(screen.getByRole('region', { name: 'Xem lại Thời gian & Khung giờ' })).toHaveTextContent('14:00 – 18:00 (hàng ngày)')
  })

  it('TC-M27-11: bước 4 hiện đúng dữ liệu; "Chỉnh sửa" quay về đúng bước và giữ dữ liệu', async () => {
    useApi()
    const { user } = renderWizard()
    await fillStep1(user)
    await user.click(nextBtn())
    await fillStep2(user)
    await user.click(nextBtn())
    await fillStep3(user)
    await user.click(nextBtn())
    const s1 = screen.getByRole('region', { name: 'Xem lại Thông tin chung' })
    expect(s1).toHaveTextContent('Giờ Vàng Mùa Hè 2026')
    expect(s1).toHaveTextContent('Đổi bằng điểm thưởng')
    const s2 = screen.getByRole('region', { name: 'Xem lại Voucher & Số lượng' })
    expect(s2).toHaveTextContent('PKT50 · Giảm 50k Pocket')
    expect(s2).toHaveTextContent('500 voucher')
    expect(s2).toHaveTextContent('200 điểm / lượt')
    expect(screen.getByRole('region', { name: 'Xem lại Thời gian & Khung giờ' })).toHaveTextContent('01/06/2026 09:00 → 30/06/2026 23:59')
    await user.click(screen.getByRole('button', { name: 'Chỉnh sửa bước 2' }))
    expect(screen.getByTestId('progress')).toHaveTextContent('50%')
    expect(screen.getByLabelText(/Số điểm quy đổi/)).toHaveValue('200')
  })

  it('TC-M27-12: tự lưu nháp "Tự động lưu nháp HH:mm:ss"; mở lại wizard được mời tiếp tục bản nháp', async () => {
    const calls = useApi()
    const first = renderWizard()
    await fillStep1(first.user)
    await waitFor(() => expect(calls.creates).toHaveLength(1), { timeout: 4000 })
    expect(await screen.findByText('Tự động lưu nháp 14:28:05')).toBeInTheDocument()
    expect(localStorage.getItem(DRAFT_KEY)).toBe('c1')
    first.onDone.mockClear()
    // "Tải lại trang": dựng lại wizard tạo mới
    document.body.innerHTML = ''
    const { user, onOpen } = renderWizard()
    const banner = await screen.findByText(/Bạn có bản nháp chưa hoàn tất/)
    expect(banner).toHaveTextContent('"Giờ Vàng Mùa Hè 2026"')
    await user.click(screen.getByRole('button', { name: 'Tiếp tục soạn' }))
    expect(onOpen).toHaveBeenCalledWith('c1')
  })

  it('mở bản nháp có sẵn → khôi phục dữ liệu; công bố bị backend từ chối → nhảy về bước lỗi', async () => {
    useApi({
      existing: campaign({ voucherId: 't2', totalQuantity: 300, pointsRequired: 350, claimStartAt: '2026-06-10T03:00:00.000Z', claimEndAt: '2026-06-15T16:59:00.000Z' }),
      publish: () => fail(400, 'VALIDATION_ERROR', [{ field: 'body.voucherId', message: 'Mẫu voucher đang nháp hoặc tạm dừng, chọn mẫu đang bật' }], 'Mẫu voucher không còn hoạt động'),
    })
    const { user } = renderWizard('c1')
    expect(await screen.findByLabelText(/Tên chiến dịch ưu đãi/)).toHaveValue('Giờ Vàng Mùa Hè 2026')
    await user.click(screen.getByRole('button', { name: /Bước 4/ }))
    expect(screen.getByRole('region', { name: 'Xem lại Thời gian & Khung giờ' })).toHaveTextContent('10/06/2026 10:00 → 15/06/2026 23:59')
    await user.click(screen.getByRole('button', { name: /Công bố chiến dịch/ }))
    expect(await screen.findByText('Mẫu voucher đang nháp hoặc tạm dừng, chọn mẫu đang bật')).toBeInTheDocument()
    expect(screen.getByTestId('progress')).toHaveTextContent('50%')
  })

  it('sửa chiến dịch Sắp mở → không tự lưu, nút "Lưu thay đổi"', async () => {
    const calls = useApi({ existing: campaign({ status: 'UPCOMING', voucherId: 't1', totalQuantity: 300, pointsRequired: 200, claimStartAt: '2026-06-10T03:00:00.000Z', claimEndAt: '2026-06-15T16:59:00.000Z' }) })
    const { user, onDone } = renderWizard('c1')
    expect(await screen.findByLabelText(/Tên chiến dịch ưu đãi/)).toHaveValue('Giờ Vàng Mùa Hè 2026')
    expect(screen.queryByRole('button', { name: 'Lưu nháp' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Bước 4/ }))
    await user.click(screen.getByRole('button', { name: /Lưu thay đổi/ }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('Đã lưu thay đổi chiến dịch "Giờ Vàng Mùa Hè 2026".'))
    expect(calls.updates).toHaveLength(1)
    expect(calls.publishes).toBe(0)
  })

  it('TC-M27-14/15: Live App Preview + ngân sách = số lượng × giá trị voucher', async () => {
    useApi()
    const { user } = renderWizard()
    await fillStep1(user)
    await user.click(nextBtn())
    await fillStep2(user)
    const preview = screen.getByRole('region', { name: 'Live App Preview' })
    expect(within(preview).getByTestId('preview-name')).toHaveTextContent('Giờ Vàng Mùa Hè 2026')
    expect(preview).toHaveTextContent('-200 ĐIỂM')
    expect(within(preview).getByTestId('preview-stock')).toHaveTextContent('Còn 500 suất')
    expect(within(preview).getByTestId('preview-limit')).toHaveTextContent('Hạn mức: 01 voucher/hội viên')
    expect(within(preview).getByTestId('preview-expiry')).toHaveTextContent('Dùng trong 30 ngày')
    expect(preview).toHaveTextContent('Đổi bằng 200 Điểm')
    expect(screen.getByTestId('budget-total')).toHaveTextContent('25.000.000đ')
    // PERCENT → lấy mức giảm tối đa
    await user.click(screen.getByRole('radio', { name: /Giảm 30% Carom VIP/ }))
    expect(screen.getByTestId('budget-total')).toHaveTextContent('40.000.000đ')
    expect(screen.getByRole('region', { name: 'Dự kiến ngân sách' })).toHaveTextContent('Thu hồi tối đa 100.000 điểm')
  })

  it('TC-M27-16: 403 khi mở chiến dịch → thông báo thiếu quyền', async () => {
    useApi()
    server.use(http.get(`${BASE}/:id`, () => fail(403, 'FORBIDDEN')))
    renderWizard('c9')
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn chưa được cấp quyền quản lý chiến dịch (campaign.manage).')
  })
})
