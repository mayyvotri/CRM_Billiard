import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import RewardManager from './RewardManager'

const BASE = '/api/v1/rewards'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const STAFF = { fullName: 'T.Khoa', role: 'STAFF' }

// components.schemas.ManagedReward (docs-api/rewards.yaml)
const reward = (id: string, x: Record<string, unknown> = {}) => ({
  id,
  name: `Quà ${id}`,
  description: 'Mô tả quà',
  category: 'TABLE_TIME',
  categoryLabel: 'Giờ chơi Bida',
  imageUrl: null,
  imagePublicId: null,
  requiredPoints: 450,
  quantity: 50,
  remainingQuantity: 35,
  pickupDays: 30,
  autoRefundOnExpiry: true,
  redeemLimit: null,
  visible: true,
  stockStatus: 'VISIBLE',
  redemptionCount: 15,
  canDelete: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...x,
})
const pocket = reward('1', { name: '01 Giờ chơi Bida Pocket tiêu chuẩn' })
const bag = reward('2', { name: 'Bao gậy Limited', category: 'ACCESSORY', categoryLabel: 'Phụ kiện cơ thủ', requiredPoints: 1500, quantity: 5, remainingQuantity: 1, stockStatus: 'LOW_STOCK', pickupDays: 14, redeemLimit: { count: 1, period: 'MONTH' } })
const fresh = reward('3', { name: 'Lơ xanh Taom', category: 'ACCESSORY', categoryLabel: 'Phụ kiện cơ thủ', visible: false, stockStatus: 'HIDDEN', redemptionCount: 0, canDelete: true })
const meta = (x: Record<string, unknown> = {}) => ({ page: 1, limit: 9, total: 3, pointValue: 100, kpis: { visibleCount: 18, totalStock: 342, monthRedemptions: 254, monthPoints: 186500, monthPointsValue: 18650000, pendingCount: 12, urgentPendingCount: 2 }, ...x })
const soon = new Date(Date.now() + 5 * 3_600_000).toISOString()
const red = (id: string, x: Record<string, unknown> = {}) => ({
  id,
  redemptionCode: `RED-2026-0000${id}`,
  status: 'PENDING',
  pointsUsed: 450,
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  pickupDeadline: soon,
  verifiedAt: null,
  verifiedByName: null,
  cancelledAt: null,
  cancelledByName: null,
  cancelReason: '',
  refundedPoints: 0,
  expiredAt: null,
  autoProcessed: false,
  customer: { id: `k${id}`, customerCode: `KH00012${id}`, fullName: `Khách ${id}`, phone: '0908123456', customerTier: 'MEMBER' },
  reward: { id: '1', name: '01 Giờ chơi Pocket tiêu chuẩn', category: 'TABLE_TIME', imageUrl: null },
  canVerify: true,
  canCancel: true,
  ...x,
})
const pending = red('1', { customer: { id: 'k1', customerCode: 'KH000121', fullName: 'Nguyễn Văn Minh', phone: '0908123456', customerTier: 'MEMBER' } })
const done = red('2', { status: 'COMPLETED', verifiedAt: '2026-10-22T14:10:00.000Z', verifiedByName: 'T.Khoa', canVerify: false, canCancel: false, customer: { id: 'k2', customerCode: 'KH000122', fullName: 'Trần Tuấn Hưng', phone: '0912345678', customerTier: 'MEMBER' } })
const expired = red('3', { status: 'EXPIRED', autoProcessed: true, refundedPoints: 350, pickupDeadline: '2026-10-21T16:59:59.000Z', canVerify: false, canCancel: false, customer: { id: 'k3', customerCode: 'KH000123', fullName: 'Phạm Văn Vũ', phone: '0934998123', customerTier: 'MEMBER' } })
const redMeta = (x: Record<string, unknown> = {}) => ({ page: 1, limit: 10, total: 3, counts: { all: 254, PENDING: 12, COMPLETED: 230, CANCELLED: 4, EXPIRED: 8 }, ...x })
const ok = (data: unknown, m?: unknown, status = 200) => HttpResponse.json({ success: true, data, ...(m ? { meta: m } : {}) }, { status })
const fail = (status: number, code: string, details: unknown[] = []) => HttpResponse.json({ success: false, error: { code, message: 'x', details } }, { status })

function useApi({ catalog = (_qs: URLSearchParams) => ok([pocket, bag, fresh], meta()), reds = (_qs: URLSearchParams) => ok([pending, done, expired], redMeta()) } = {}) {
  const calls = { catalog: [] as URLSearchParams[], reds: [] as URLSearchParams[] }
  server.use(
    http.get(`${BASE}/manage`, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.catalog.push(qs)
      return catalog(qs)
    }),
    http.get(`${BASE}/redemptions`, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.reds.push(qs)
      return reds(qs)
    }),
  )
  return calls
}
function renderPage(user = BOSS) {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const u = userEvent.setup()
  render(<RewardManager user={user} onLogout={onLogout} />)
  return { user: u, onLogout }
}
const card = (name: string) => screen.findByRole('article', { name: `Quà ${name}` })
const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement
async function openHistory(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('tab', { name: /Lịch sử & Lượt đổi/ }))
}

afterEach(() => vi.restoreAllMocks())

describe('RewardManager (M29)', () => {
  it('TC-M29-01: KPI khớp dữ liệu; "Chờ nhận tại quầy N phần"; thẻ quà (tồn kho, hạn nhận, sắp hết)', async () => {
    useApi()
    renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Quản Lý Danh Mục Quà Tặng & Đổi Thưởng' })).toBeInTheDocument()
    const kpi = screen.getByRole('region', { name: 'Chỉ số quà tặng' })
    await waitFor(() => expect(kpi).toHaveTextContent('18 món'))
    expect(kpi).toHaveTextContent('342 sản phẩm')
    expect(kpi).toHaveTextContent('254 lượt')
    expect(kpi).toHaveTextContent('186.500 điểm (~ 18,7M đ)')
    expect(kpi).toHaveTextContent('12 phần')
    expect(kpi).toHaveTextContent('2 món gấp')
    const c1 = await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    expect(c1).toHaveTextContent('Giờ chơi Bida')
    expect(c1).toHaveTextContent('450 điểm')
    expect(c1).toHaveTextContent('Tồn kho tại quầy: 35/50')
    expect(c1).toHaveTextContent('Hạn nhận: 30 ngày')
    const c2 = await card('Bao gậy Limited')
    expect(c2).toHaveTextContent('(Sắp hết)')
    expect(c2).toHaveTextContent('Mỗi khách 1 lần/tháng')
    expect(await card('Lơ xanh Taom')).toHaveTextContent('Đang tạm ẩn')
  })

  it('TC-M29-02: lọc danh mục, trạng thái kho, tìm tên', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Danh mục' }), 'ACCESSORY')
    await waitFor(() => expect(calls.catalog.at(-1)?.get('category')).toBe('ACCESSORY'))
    for (const s of ['VISIBLE', 'LOW_STOCK', 'OUT_OF_STOCK', 'HIDDEN']) {
      await user.selectOptions(screen.getByRole('combobox', { name: 'Trạng thái kho' }), s)
      await waitFor(() => expect(calls.catalog.at(-1)?.get('stock')).toBe(s))
    }
    await user.type(screen.getByRole('searchbox', { name: 'Tìm quà tặng' }), 'gậy')
    await waitFor(() => expect(calls.catalog.at(-1)?.get('q')).toBe('gậy'))
  })

  it('TC-M29-03/04/06: tạo quà – validate, "Ước tính ~X đ", gửi đúng body', async () => {
    useApi()
    let body: Record<string, unknown> | null = null
    server.use(
      http.post(`${BASE}/manage`, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return ok(reward('9', { name: body.name }), undefined, 201)
      }),
    )
    const { user } = renderPage()
    await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    await user.click(screen.getByRole('button', { name: /Tạo quà tặng mới/ }))
    const dlg = screen.getByRole('dialog', { name: 'Tạo Quà Tặng Mới' })
    const qty = within(dlg).getByLabelText('Tồn kho ban đầu')
    await user.clear(qty)
    await user.type(qty, '-3')
    const days = within(dlg).getByLabelText('Hạn nhận sau đổi (ngày)')
    await user.clear(days)
    await user.type(days, '0')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình quà tặng' }))
    expect(within(dlg).getByText('Nhập tên quà tặng')).toBeInTheDocument()
    expect(within(dlg).getByText('Nhập số điểm đổi')).toBeInTheDocument()
    expect(within(dlg).getByText('Tồn kho không được âm')).toBeInTheDocument()
    expect(within(dlg).getByText('Hạn nhận phải từ 1 ngày')).toBeInTheDocument()
    await user.type(within(dlg).getByLabelText(/Số điểm đổi/), '0')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình quà tặng' }))
    expect(within(dlg).getByText('Số điểm đổi phải lớn hơn 0')).toBeInTheDocument()
    expect(body).toBeNull()

    await user.type(within(dlg).getByLabelText(/Tên quà tặng/), 'Cà phê muối')
    const pts = within(dlg).getByLabelText(/Số điểm đổi/)
    await user.clear(pts)
    await user.type(pts, '450')
    expect(within(dlg).getByTestId('estimate')).toHaveTextContent('Ước tính: ~45.000 đ')
    await user.selectOptions(within(dlg).getByLabelText('Danh mục'), 'DRINK')
    await user.clear(qty)
    await user.type(qty, '50')
    await user.click(within(dlg).getByRole('button', { name: 'Tăng tồn kho' }))
    await user.clear(days)
    await user.type(days, '7')
    // Giới hạn mỗi khách: mặc định Không giới hạn → chọn 2 lần / tháng; nhập 0 → báo lỗi
    expect(within(dlg).getByRole('radio', { name: 'Không giới hạn' })).toBeChecked()
    await user.click(within(dlg).getByRole('radio', { name: 'Giới hạn' }))
    const limit = within(dlg).getByLabelText('Số lần đổi tối đa')
    await user.clear(limit)
    await user.type(limit, '0')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình quà tặng' }))
    expect(await within(dlg).findByText('Số lần đổi phải từ 1')).toBeInTheDocument()
    expect(body).toBeNull()
    await user.clear(limit)
    await user.type(limit, '2')
    expect(within(dlg).getByLabelText('Chu kỳ giới hạn')).toHaveValue('MONTH')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình quà tặng' }))
    await waitFor(() =>
      expect(body).toEqual({
        name: 'Cà phê muối',
        description: '',
        category: 'DRINK',
        imageUrl: null,
        imagePublicId: null,
        requiredPoints: 450,
        pickupDays: 7,
        autoRefundOnExpiry: true,
        redeemLimit: { count: 2, period: 'MONTH' },
        visible: true,
        quantity: 51,
      }),
    )
    expect(await screen.findByRole('status')).toHaveTextContent('Đã tạo quà "Cà phê muối" và hiển thị trên app khách.')
  })

  it('TC-M29-05: ảnh > 3MB hoặc không phải JPG/PNG/WEBP → từ chối; ảnh hợp lệ tải lên Cloudinary', async () => {
    useApi()
    let uploaded: string | null = null
    server.use(
      http.post(`${BASE}/manage/images`, async ({ request }) => {
        uploaded = ((await request.json()) as { dataUrl: string }).dataUrl
        return ok({ url: 'https://res.cloudinary.com/demo/image/upload/a.png', publicId: 'a' }, undefined, 201)
      }),
    )
    const { user } = renderPage()
    await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    await user.click(screen.getByRole('button', { name: /Tạo quà tặng mới/ }))
    const dlg = screen.getByRole('dialog')
    const input = within(dlg).getByLabelText('Chọn ảnh quà tặng')
    fireEvent.change(input, { target: { files: [new File(['GIF89a'], 'a.gif', { type: 'image/gif' })] } })
    expect(await within(dlg).findByText('Chỉ nhận ảnh JPG, PNG hoặc WEBP')).toBeInTheDocument()
    const big = new File([new Uint8Array(3 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [big] } })
    expect(await within(dlg).findByText('Ảnh tối đa 3MB')).toBeInTheDocument()
    expect(uploaded).toBeNull()
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'ok.png', { type: 'image/png' })] } })
    expect(await within(dlg).findByAltText('Ảnh quà')).toHaveAttribute('src', 'https://res.cloudinary.com/demo/image/upload/a.png')
    expect(uploaded).toMatch(/^data:image\/png;base64,/)
  })

  it('TC-M29-07/08: tắt Hiển thị gửi visible=false; nhập thêm kho cộng đúng, số ≤ 0 báo lỗi', async () => {
    useApi()
    const calls: unknown[] = []
    server.use(
      http.patch(`${BASE}/manage/1/visibility`, async ({ request }) => {
        calls.push(await request.json())
        return ok({ ...pocket, visible: false, stockStatus: 'HIDDEN' })
      }),
      http.post(`${BASE}/manage/2/restock`, async ({ request }) => {
        const b = (await request.json()) as { quantity: number }
        calls.push(b)
        return ok({ ...bag, quantity: 5 + b.quantity, remainingQuantity: 1 + b.quantity })
      }),
    )
    const { user } = renderPage()
    await user.click(within(await card('01 Giờ chơi Bida Pocket tiêu chuẩn')).getByRole('switch', { name: 'Hiển thị 01 Giờ chơi Bida Pocket tiêu chuẩn' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã ẩn "01 Giờ chơi Bida Pocket tiêu chuẩn" khỏi app khách. Lượt đổi cũ không bị ảnh hưởng.')
    await user.click(within(await card('Bao gậy Limited')).getByRole('button', { name: 'Nhập thêm kho Bao gậy Limited' }))
    const dlg = screen.getByRole('dialog', { name: 'Nhập thêm kho' })
    await user.type(within(dlg).getByLabelText(/Số lượng nhập thêm/), '0')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận nhập kho' }))
    expect(within(dlg).getByText('Số lượng nhập thêm phải lớn hơn 0')).toBeInTheDocument()
    await user.clear(within(dlg).getByLabelText(/Số lượng nhập thêm/))
    await user.type(within(dlg).getByLabelText(/Số lượng nhập thêm/), '10')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận nhập kho' }))
    expect(await screen.findByText('Đã nhập thêm 10 vào kho "Bao gậy Limited". Tồn kho: 11/15.')).toBeInTheDocument()
    expect(calls).toEqual([{ visible: false }, { quantity: 10 }])
  })

  it('TC-M29-09: xóa quà đã có lượt đổi → chỉ cho ẩn; quà chưa có lượt đổi xóa được', async () => {
    useApi()
    let deleted = false
    let hidden: unknown = null
    server.use(
      http.delete(`${BASE}/manage/3`, () => ((deleted = true), ok({ id: '3', deleted: true }))),
      http.patch(`${BASE}/manage/1/visibility`, async ({ request }) => ((hidden = await request.json()), ok({ ...pocket, visible: false }))),
    )
    const { user } = renderPage()
    await user.click(within(await card('01 Giờ chơi Bida Pocket tiêu chuẩn')).getByRole('button', { name: 'Xóa 01 Giờ chơi Bida Pocket tiêu chuẩn' }))
    let dlg = screen.getByRole('dialog', { name: 'Không thể xóa quà' })
    expect(dlg).toHaveTextContent('Quà đã có 15 lượt đổi nên không thể xóa')
    await user.click(within(dlg).getByRole('button', { name: 'Ẩn quà khỏi app' }))
    await waitFor(() => expect(hidden).toEqual({ visible: false }))
    await user.click(within(await card('Lơ xanh Taom')).getByRole('button', { name: 'Xóa Lơ xanh Taom' }))
    dlg = screen.getByRole('dialog', { name: 'Xóa quà tặng' })
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận xóa' }))
    expect(await screen.findByText('Đã xóa quà "Lơ xanh Taom".')).toBeInTheDocument()
    expect(deleted).toBe(true)
  })

  it('TC-M29-11/15: bảng lượt đổi – mã RED, khách, quà, hạn nhận, trạng thái; hết hạn "Đã tự hoàn điểm" + "Hệ thống xử lý tự động"; lọc', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    await openHistory(user)
    const r1 = await rowOf('Nguyễn Văn Minh')
    expect(r1).toHaveTextContent('#RED-2026-00001')
    expect(r1).toHaveTextContent('0908 123 456')
    expect(r1).toHaveTextContent('01 Giờ chơi Pocket tiêu chuẩn')
    expect(r1).toHaveTextContent('-450 điểm')
    expect(r1).toHaveTextContent('Hôm nay,')
    // Hạn nhận = bây giờ + 5 giờ: chạy test sau 19:00 (giờ VN) thì hạn rơi sang ngày mai
    const vnDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
    const sameDay = vnDay(new Date()) === vnDay(new Date(soon))
    expect(r1).toHaveTextContent(new RegExp(`Còn [45] giờ \\(Hết hạn ${sameDay ? 'hôm nay' : 'ngày mai'}\\)`))
    expect(r1).toHaveTextContent('Chờ nhận tại quầy')
    const r2 = await rowOf('Trần Tuấn Hưng')
    expect(r2).toHaveTextContent('Đã trao cho khách')
    expect(r2).toHaveTextContent('Nhân viên: T.Khoa')
    const r3 = await rowOf('Phạm Văn Vũ')
    expect(r3).toHaveTextContent('Hết hạn (Đã tự hoàn điểm)')
    expect(r3).toHaveTextContent('+350 điểm hoàn')
    expect(r3).toHaveTextContent('Hệ thống xử lý tự động')
    expect(screen.getByRole('tab', { name: /Lịch sử & Lượt đổi 12 chờ nhận/ })).toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Trạng thái lượt đổi' }), 'EXPIRED')
    await waitFor(() => expect(calls.reds.at(-1)?.get('status')).toBe('EXPIRED'))
    await user.type(screen.getByRole('searchbox', { name: 'Tìm lượt đổi' }), 'RED-2026')
    await waitFor(() => expect(calls.reds.at(-1)?.get('q')).toBe('RED-2026'))
  })

  it('TC-M29-12: "Trao quà" → thông báo + tải lại; quét QR mở phiếu và trao được', async () => {
    const calls = useApi()
    const verified: string[] = []
    server.use(
      http.post(`${BASE}/redemptions/:id/verify`, ({ params }) => {
        verified.push(String(params.id))
        return ok({ ...pending, status: 'COMPLETED', verifiedByName: 'Trần Hoàng Long', canVerify: false })
      }),
      http.get(`${BASE}/redemptions/by-code/:code`, ({ params }) => (params.code === 'RED-2026-00001' ? ok(pending) : fail(404, 'NOT_FOUND'))),
    )
    const { user } = renderPage()
    await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    await openHistory(user)
    await user.click(within(await rowOf('Nguyễn Văn Minh')).getByRole('button', { name: 'Trao quà RED-2026-00001' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã trao "01 Giờ chơi Pocket tiêu chuẩn" cho Nguyễn Văn Minh (RED-2026-00001).')
    await waitFor(() => expect(calls.reds.length).toBeGreaterThanOrEqual(2))
    // Quét QR: mã sai → báo lỗi; mã đúng → phiếu
    await user.type(screen.getByLabelText('Mã nhận quà'), 'RED-2026-99999')
    await user.click(screen.getByRole('button', { name: 'Quét QR nhận quà' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Không tìm thấy mã nhận quà "RED-2026-99999".')
    await user.clear(screen.getByLabelText('Mã nhận quà'))
    await user.type(screen.getByLabelText('Mã nhận quà'), 'RED-2026-00001')
    await user.click(screen.getByRole('button', { name: 'Quét QR nhận quà' }))
    const slip = await screen.findByRole('dialog', { name: 'Phiếu nhận quà' })
    await user.click(within(slip).getByRole('button', { name: 'Trao quà' }))
    await waitFor(() => expect(verified).toEqual(['1', '1']))
  })

  it('TC-M29-13/14: Hủy & Hoàn N điểm – lý do bắt buộc; thành công báo hoàn; lượt đã trao → báo lỗi', async () => {
    useApi()
    let n = 0
    server.use(
      http.post(`${BASE}/redemptions/1/cancel`, async ({ request }) => {
        n += 1
        const b = (await request.json()) as { reason: string }
        if (n === 1) return ok({ ...pending, status: 'CANCELLED', refundedPoints: 450, cancelReason: b.reason, pointBalance: 1450 })
        return fail(409, 'INVALID_STATE', [{ field: 'id', reason: 'ALREADY_COMPLETED' }])
      }),
    )
    const { user } = renderPage()
    await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    await openHistory(user)
    await user.click(within(await rowOf('Nguyễn Văn Minh')).getByRole('button', { name: 'Hủy & hoàn điểm RED-2026-00001' }))
    let dlg = screen.getByRole('dialog', { name: 'Hủy & Hoàn 450 điểm' })
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận hủy & hoàn điểm' }))
    expect(within(dlg).getByText('Lý do hủy tối thiểu 5 ký tự')).toBeInTheDocument()
    await user.type(within(dlg).getByLabelText(/Lý do hủy/), 'Khách đổi ý')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận hủy & hoàn điểm' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã hủy lượt RED-2026-00001 và hoàn 450 điểm cho khách.')
    await user.click(within(await rowOf('Nguyễn Văn Minh')).getByRole('button', { name: 'Hủy & hoàn điểm RED-2026-00001' }))
    dlg = screen.getByRole('dialog')
    await user.type(within(dlg).getByLabelText(/Lý do hủy/), 'Thử hủy lần hai')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận hủy & hoàn điểm' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Lượt đổi đã trao quà, không thể hủy.')
  })

  it('TC-M29-16: xem phiếu chi tiết, in phiếu, xuất báo cáo đổi quà', async () => {
    useApi()
    let qs: string | null = null
    server.use(
      http.get(`${BASE}/redemptions/export`, ({ request }) => {
        qs = new URL(request.url).search
        return new HttpResponse('﻿Mã nhận quà\n', { headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="bao-cao-doi-qua-2026.csv"' } })
      }),
    )
    Object.assign(window.URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const print = vi.spyOn(window, 'print').mockImplementation(() => {})
    const { user } = renderPage()
    await card('01 Giờ chơi Bida Pocket tiêu chuẩn')
    await openHistory(user)
    await user.click(within(await rowOf('Trần Tuấn Hưng')).getByRole('button', { name: 'Xem phiếu chi tiết RED-2026-00002' }))
    const slip = screen.getByRole('dialog', { name: 'Phiếu nhận quà' })
    const details = within(slip).getByLabelText('Chi tiết phiếu')
    expect(details).toHaveTextContent('Mã nhận quàRED-2026-00002')
    expect(details).toHaveTextContent('Trạng tháiĐã trao cho khách')
    expect(details).toHaveTextContent('T.Khoa')
    await user.click(within(slip).getByRole('button', { name: /In phiếu/ }))
    expect(print).toHaveBeenCalled()
    await user.click(within(slip).getByRole('button', { name: 'Đóng' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Trạng thái lượt đổi' }), 'COMPLETED')
    await user.click(screen.getByRole('button', { name: /Xuất báo cáo đổi quà/ }))
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(qs).toBe('?status=COMPLETED')
  })

  it('TC-M29-17: Staff chỉ thấy tab lượt đổi, trao quà được; không tạo/sửa/xóa quà, không hủy', async () => {
    const calls = useApi()
    renderPage(STAFF)
    const r1 = await rowOf('Nguyễn Văn Minh')
    expect(within(r1).getByRole('button', { name: 'Trao quà RED-2026-00001' })).toBeInTheDocument()
    expect(within(r1).queryByRole('button', { name: /Hủy & hoàn điểm/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /Danh mục quà tặng/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Tạo quà tặng mới/ })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Chỉ số quà tặng' })).toHaveTextContent('12 phần')
    expect(calls.catalog).toHaveLength(0)
  })

  it('403 → thông báo thiếu quyền; 401 → đăng xuất', async () => {
    useApi({ catalog: () => fail(403, 'FORBIDDEN') })
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn chưa được cấp quyền quản lý quà tặng (reward.manage).')
  })

  it('401 → onLogout', async () => {
    useApi({ catalog: () => fail(401, 'UNAUTHENTICATED') })
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
