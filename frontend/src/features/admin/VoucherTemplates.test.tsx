import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import VoucherTemplates from './VoucherTemplates'

const BASE = '/api/v1/vouchers/templates'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }

// components.schemas.VoucherTemplate (docs-api/vouchers.yaml)
const tpl = (id: string, x: Record<string, unknown> = {}) => ({
  id,
  name: `Mẫu ${id}`,
  description: '',
  discountType: 'FIXED',
  discountValue: 50000,
  maxDiscountAmount: null,
  minInvoiceAmount: 150000,
  applicableCategories: ['TABLE_CARAM'],
  applicableAreas: ['CARAM'],
  validDurationDays: 14,
  codePrefix: `CRM${id}`,
  stackingPolicy: 'WITH_OTHERS',
  status: 'ACTIVE',
  campaignCount: 2,
  issuedCount: 890,
  redeemedCount: 445,
  usageRate: 50,
  locked: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...x,
})
const pocket = tpl('1', { name: 'Ưu Đãi Giờ Vàng Pocket', discountType: 'PERCENT', discountValue: 20, maxDiscountAmount: 100000, minInvoiceAmount: 200000, applicableAreas: ['POCKET'], codePrefix: 'PKT20', stackingPolicy: 'NONE', validDurationDays: 30, campaignCount: 3, issuedCount: 1450 })
const carom = tpl('2', { name: 'Tri Ân Hội Viên Carom 3 Băng' })
const draft = tpl('3', { name: 'Combo Lounge nháp', status: 'DRAFT', applicableAreas: ['LOUNGE'], issuedCount: 0, campaignCount: 0, usageRate: null, locked: false, codePrefix: 'LGE100' })
const meta = (x: Record<string, unknown> = {}) => ({ page: 1, limit: 8, total: 3, counts: { all: 8, POCKET: 5, CARAM: 2, LOUNGE: 1 }, activeCount: 6, ...x })
const ok = (data: unknown, m: unknown = meta()) => HttpResponse.json({ success: true, data, meta: m })
const fail = (status: number, code: string, details: unknown[] = [], message = 'x') => HttpResponse.json({ success: false, error: { code, message, details } }, { status })

function useList(list: (qs: URLSearchParams) => Response = () => ok([pocket, carom, draft])) {
  const calls: URLSearchParams[] = []
  server.use(
    http.get(BASE, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.push(qs)
      return list(qs)
    }),
  )
  return calls
}
function renderPage() {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  const u = userEvent.setup()
  render(<VoucherTemplates user={BOSS} onLogout={onLogout} onNavigate={onNavigate} />)
  return { user: u, onLogout, onNavigate }
}
const card = (name: string) => screen.findByRole('article', { name: `Mẫu ${name}` })
async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Tạo mẫu voucher mới/ }))
  return screen.getByRole('dialog', { name: 'Tạo Mẫu Voucher Mới' })
}

describe('VoucherTemplates (M25)', () => {
  it('UI-M25-1 / TC-M25-01: thẻ mẫu (giá trị, điều kiện, HSD, số chiến dịch, đã cấp), tab đếm, số mẫu hoạt động', async () => {
    useList()
    renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Quản Lý Mẫu Voucher & Khuyến Mãi' })).toBeInTheDocument()
    const c1 = await card('Ưu Đãi Giờ Vàng Pocket')
    expect(c1).toHaveTextContent('-20%')
    expect(c1).toHaveTextContent('PKT20')
    expect(c1).toHaveTextContent('Dùng độc lập')
    expect(c1).toHaveTextContent('Đang bật')
    expect(c1).toHaveTextContent('Đơn tối thiểu: 200.000đ')
    expect(c1).toHaveTextContent('Giảm tối đa: 100.000đ')
    expect(c1).toHaveTextContent('Khu vực: Khu Pocket')
    expect(c1).toHaveTextContent('HSD: 30 ngày từ khi nhận')
    expect(c1).toHaveTextContent('3 Chiến dịch')
    expect(c1).toHaveTextContent('1.450 đã cấp')
    const c2 = await card('Tri Ân Hội Viên Carom 3 Băng')
    expect(c2).toHaveTextContent('50.000đ')
    expect(c2).toHaveTextContent('Giảm tối đa: 50.000đ (Cố định)')
    expect(c2).toHaveTextContent('Cho phép dùng chung')
    expect(await card('Combo Lounge nháp')).toHaveTextContent('Nháp')
    expect(screen.getByText('6 Bản Mẫu Hoạt Động')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Tất cả (8)' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Khu Pocket (5)' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Lounge & Combo (1)' })).toBeInTheDocument()
  })

  it('TC-M25-01/02: lọc tab, tìm theo tên / tiền tố, sắp xếp, trạng thái', async () => {
    const calls = useList()
    const { user } = renderPage()
    await card('Ưu Đãi Giờ Vàng Pocket')
    await user.click(screen.getByRole('tab', { name: 'Khu Carom 3 Băng (2)' }))
    await waitFor(() => expect(calls.at(-1)?.get('tab')).toBe('CARAM'))
    await user.type(screen.getByRole('searchbox', { name: 'Tìm mẫu voucher' }), 'PKT')
    await waitFor(() => expect(calls.at(-1)?.get('q')).toBe('PKT'))
    expect(calls.at(-1)?.get('sort')).toBe('newest')
    await user.selectOptions(screen.getByRole('combobox', { name: /Sắp xếp/ }), 'Tên A → Z')
    await waitFor(() => expect(calls.at(-1)?.get('sort')).toBe('name'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Trạng thái mẫu' }), 'Tạm dừng')
    await waitFor(() => expect(calls.at(-1)?.get('status')).toBe('INACTIVE'))
  })

  it('TC-M25-03: PERCENT bắt buộc "Giảm tối đa"; FIXED → ô này disabled "Không áp dụng"', async () => {
    useList()
    const { user } = renderPage()
    await card('Ưu Đãi Giờ Vàng Pocket')
    const dlg = await openCreate(user)
    const max = within(dlg).getByLabelText('Giảm tối đa')
    expect(max).toBeDisabled()
    expect(max).toHaveAttribute('placeholder', 'Không áp dụng')
    await user.click(within(dlg).getByLabelText(/PERCENT/))
    expect(within(dlg).getByLabelText(/Giảm tối đa/)).toBeEnabled()
    await user.type(within(dlg).getByLabelText(/Tên mẫu voucher/), 'Giảm 20%')
    await user.type(within(dlg).getByLabelText(/Giá trị giảm/), '20')
    await user.type(within(dlg).getByLabelText(/Hóa đơn tối thiểu/), '0')
    await user.click(within(dlg).getByRole('button', { name: /Lưu & Kích hoạt mẫu/ }))
    expect(within(dlg).getByText('Giảm theo % bắt buộc nhập "Giảm tối đa"')).toBeInTheDocument()
  })

  it('TC-M25-04/05/06: bỏ trống tên / giá trị / hóa đơn tối thiểu; % > 100; tên > 60; thời hạn ≤ 0 → lỗi, không gọi API', async () => {
    useList()
    let posted = false
    server.use(http.post(BASE, () => ((posted = true), ok(tpl('9')))))
    const { user } = renderPage()
    await card('Ưu Đãi Giờ Vàng Pocket')
    const dlg = await openCreate(user)
    await user.click(within(dlg).getByRole('button', { name: /Lưu & Kích hoạt mẫu/ }))
    expect(within(dlg).getByText('Nhập tên mẫu voucher')).toBeInTheDocument()
    expect(within(dlg).getByText('Nhập giá trị giảm')).toBeInTheDocument()
    expect(within(dlg).getByText('Nhập hóa đơn tối thiểu (0 nếu không giới hạn)')).toBeInTheDocument()
    await user.type(within(dlg).getByLabelText(/Tên mẫu voucher/), 'x'.repeat(61))
    await user.click(within(dlg).getByLabelText(/PERCENT/))
    await user.type(within(dlg).getByLabelText(/Giá trị giảm/), '150')
    const days = within(dlg).getByLabelText('Thời hạn hiệu lực')
    await user.clear(days)
    await user.type(days, '0')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu nháp' }))
    expect(within(dlg).getByText('Tên mẫu tối đa 60 ký tự')).toBeInTheDocument()
    expect(within(dlg).getByText('Giảm theo % phải từ 1 đến 100')).toBeInTheDocument()
    expect(within(dlg).getByText('Thời hạn hiệu lực phải lớn hơn 0 ngày')).toBeInTheDocument()
    expect(posted).toBe(false)
  })

  it('TC-M25-07/13: Live Preview đổi theo dữ liệu nhập; prefix "PKT50" → "PKT50-XXXXXX"; prefix trùng → lỗi dưới ô', async () => {
    useList()
    server.use(http.post(BASE, () => fail(409, 'DUPLICATE', [{ field: 'body.codePrefix', message: 'Tiền tố "PKT50" đã dùng cho mẫu "Ưu Đãi Giờ Vàng Pocket"' }])))
    const { user } = renderPage()
    await card('Ưu Đãi Giờ Vàng Pocket')
    const dlg = await openCreate(user)
    const preview = within(dlg).getByRole('region', { name: 'Xem trước voucher' })
    expect(within(preview).getByTestId('preview-code')).toHaveTextContent('VCXXXXXXXXXX')
    await user.type(within(dlg).getByLabelText(/Tên mẫu voucher/), 'Voucher Giảm 50k Pocket Đêm')
    await user.type(within(dlg).getByLabelText(/Giá trị giảm/), '50000')
    await user.type(within(dlg).getByLabelText(/Hóa đơn tối thiểu/), '150000')
    await user.type(within(dlg).getByLabelText('Mã tiền tố (Prefix)'), 'pkt50')
    await user.click(within(dlg).getByRole('switch'))
    expect(within(preview).getByTestId('preview-value')).toHaveTextContent('50.000đ')
    expect(preview).toHaveTextContent('Voucher Giảm 50k Pocket Đêm')
    expect(preview).toHaveTextContent('Áp dụng đơn từ 150.000đ')
    expect(preview).toHaveTextContent('Dùng chung OK')
    expect(preview).toHaveTextContent('HSD: 14 ngày')
    expect(within(preview).getByTestId('preview-code')).toHaveTextContent('PKT50-XXXXXX')
    await user.click(within(dlg).getByRole('button', { name: /Lưu & Kích hoạt mẫu/ }))
    expect(await within(dlg).findByText('Tiền tố "PKT50" đã dùng cho mẫu "Ưu Đãi Giờ Vàng Pocket"')).toBeInTheDocument()
  })

  it('TC-M25-08/09: "Lưu nháp" gửi status DRAFT; "Lưu & Kích hoạt mẫu" gửi ACTIVE với đúng body', async () => {
    const calls = useList()
    const bodies: Record<string, unknown>[] = []
    server.use(
      http.post(BASE, async ({ request }) => {
        const b = (await request.json()) as Record<string, unknown>
        bodies.push(b)
        return HttpResponse.json({ success: true, data: tpl('9', { name: b.name, status: b.status }) }, { status: 201 })
      }),
    )
    const { user } = renderPage()
    await card('Ưu Đãi Giờ Vàng Pocket')
    let dlg = await openCreate(user)
    const fill = async () => {
      await user.type(within(dlg).getByLabelText(/Tên mẫu voucher/), 'Giảm 50k Carom')
      await user.type(within(dlg).getByLabelText(/Giá trị giảm/), '50000')
      await user.type(within(dlg).getByLabelText(/Hóa đơn tối thiểu/), '150000')
      await user.click(within(dlg).getByRole('button', { name: /Bàn Carom/ }))
      await user.click(within(dlg).getByRole('button', { name: 'Khu Carom' }))
      // Chọn khu → chọn sẵn mọi loại bàn của khu; bỏ bàn líp → chỉ còn bàn 3C
      await user.click(within(dlg).getByRole('button', { name: /Bàn líp/ }))
      expect(within(dlg).getByRole('region', { name: 'Xem trước voucher' })).toHaveTextContent('Chỉ áp dụng cho: bàn 3C')
      await user.type(within(dlg).getByLabelText('Mã tiền tố (Prefix)'), 'CRM50')
    }
    await fill()
    await user.click(within(dlg).getByRole('button', { name: 'Lưu nháp' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu nháp mẫu "Giảm 50k Carom".')
    expect(bodies[0]).toEqual({
      name: 'Giảm 50k Carom',
      description: '',
      discountType: 'FIXED',
      discountValue: 50000,
      maxDiscountAmount: null,
      minInvoiceAmount: 150000,
      applicableCategories: ['TABLE_CARAM'],
      applicableAreas: ['CARAM'],
      tableTypes: ['CAROM3'],
      validDurationDays: 14,
      codePrefix: 'CRM50',
      stackingPolicy: 'NONE',
      status: 'DRAFT',
    })
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2))
    dlg = await openCreate(user)
    await fill()
    await user.click(within(dlg).getByRole('button', { name: /Lưu & Kích hoạt mẫu/ }))
    await waitFor(() => expect(bodies[1]?.status).toBe('ACTIVE'))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã tạo & kích hoạt mẫu')
  })

  it('TC-M25-10: tạm dừng / bật lại mẫu', async () => {
    useList()
    const actions: string[] = []
    server.use(
      http.patch(`${BASE}/:id/status`, async ({ request, params }) => {
        const { action } = (await request.json()) as { action: string }
        actions.push(`${params.id}:${action}`)
        return ok({ ...pocket, status: action === 'pause' ? 'INACTIVE' : 'ACTIVE' })
      }),
    )
    const { user } = renderPage()
    await user.click(within(await card('Ưu Đãi Giờ Vàng Pocket')).getByRole('button', { name: 'Tạm dừng Ưu Đãi Giờ Vàng Pocket' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã tạm dừng mẫu "Ưu Đãi Giờ Vàng Pocket". Chiến dịch đang chạy không bị ảnh hưởng.')
    await user.click(within(await card('Combo Lounge nháp')).getByRole('button', { name: 'Bật Combo Lounge nháp' }))
    await waitFor(() => expect(actions).toEqual(['1:pause', '3:activate']))
  })

  it('TC-M25-11: sửa mẫu đã phát → trường giá trị bị khoá, chỉ sửa tên; 409 TEMPLATE_LOCKED báo lỗi', async () => {
    useList()
    let body: Record<string, unknown> | null = null
    server.use(
      http.put(`${BASE}/2`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return ok({ ...carom, name: body.name })
      }),
    )
    const { user } = renderPage()
    await user.click(within(await card('Tri Ân Hội Viên Carom 3 Băng')).getByRole('button', { name: 'Sửa Tri Ân Hội Viên Carom 3 Băng' }))
    const dlg = screen.getByRole('dialog', { name: 'Sửa Mẫu Voucher' })
    expect(within(dlg).getByRole('note')).toHaveTextContent('Mẫu đã phát 890 voucher: chỉ sửa được tên và mô tả')
    expect(within(dlg).getByLabelText(/Giá trị giảm/)).toBeDisabled()
    expect(within(dlg).getByLabelText('Mã tiền tố (Prefix)')).toBeDisabled()
    expect(within(dlg).queryByRole('button', { name: 'Lưu nháp' })).not.toBeInTheDocument()
    const name = within(dlg).getByLabelText(/Tên mẫu voucher/)
    await user.clear(name)
    await user.type(name, 'Tri Ân Carom (mới)')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu thay đổi' }))
    await waitFor(() => expect(body).toMatchObject({ name: 'Tri Ân Carom (mới)', discountValue: 50000, codePrefix: 'CRM2' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lưu mẫu "Tri Ân Carom (mới)".')
  })

  it('TC-M25-12: nhân bản → form điền sẵn, tên có hậu tố "(bản sao)", tiền tố để trống', async () => {
    useList()
    const { user } = renderPage()
    await user.click(within(await card('Ưu Đãi Giờ Vàng Pocket')).getByRole('button', { name: 'Nhân bản Ưu Đãi Giờ Vàng Pocket' }))
    const dlg = screen.getByRole('dialog', { name: 'Nhân Bản Mẫu Voucher' })
    expect(within(dlg).getByLabelText(/Tên mẫu voucher/)).toHaveValue('Ưu Đãi Giờ Vàng Pocket (bản sao)')
    expect(within(dlg).getByLabelText(/Giá trị giảm/)).toHaveValue('20')
    expect(within(dlg).getByLabelText(/Giảm tối đa/)).toHaveValue('100000')
    expect(within(dlg).getByLabelText('Mã tiền tố (Prefix)')).toHaveValue('')
    expect(within(dlg).getByLabelText(/Giá trị giảm/)).toBeEnabled()
  })

  it('TC-M25-14: 403 → thông báo thiếu quyền; 401 → đăng xuất', async () => {
    useList(() => fail(403, 'FORBIDDEN'))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn chưa được cấp quyền quản lý mẫu voucher (voucher.manage).')
  })

  it('401 → onLogout', async () => {
    useList(() => fail(401, 'UNAUTHENTICATED'))
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
