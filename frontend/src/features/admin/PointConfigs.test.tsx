import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import PointConfigs from './PointConfigs'

const LIST = '/api/v1/points/configs'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }

// components.schemas.PointConfig (docs-api/points.yaml)
const cfg = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  code: `CR-2026-0${id}`,
  name: `Cấu hình ${id}`,
  conversionAmount: 10000,
  pointsPerUnit: 1,
  minimumEligibleAmount: 50000,
  eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK'],
  pointValue: 100,
  startAt: '2026-01-01T00:00:00.000Z',
  endAt: null,
  status: 'ACTIVE',
  transactionCount: 0,
  pointsIssued: 0,
  locked: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra,
})
const ended = cfg('1', { name: 'Quy tắc Khai trương 2025', conversionAmount: 5000, status: 'INACTIVE', startAt: '2025-10-01T00:00:00.000Z', endAt: '2025-12-31T16:59:59.000Z', transactionCount: 18230, locked: true })
const active = cfg('2', { name: 'Quy tắc Tiêu Chuẩn 2026', transactionCount: 14850, pointsIssued: 485200, locked: true })
const scheduled = cfg('3', { name: 'Giờ Vàng Mùa Hè', pointsPerUnit: 2, status: 'SCHEDULED', startAt: '2027-06-01T00:00:00.000Z', endAt: '2027-08-31T16:59:59.000Z', eligibleCategories: ['TABLE_POCKET'] })
const all = [active, scheduled, ended]
const meta = (extra: Record<string, unknown> = {}) => ({ counts: { all: 3, ACTIVE: 1, SCHEDULED: 1, INACTIVE: 1 }, timeline: { ended, active, scheduled }, ...extra })
const ok = (data: unknown, m: unknown = meta()) => HttpResponse.json({ success: true, data, meta: m })

function useApi(list: (qs: URLSearchParams) => Response = (qs) => ok(qs.get('status') === 'SCHEDULED' ? [scheduled] : all)) {
  const calls: URLSearchParams[] = []
  server.use(
    http.get(LIST, ({ request }) => {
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
  const u = userEvent.setup()
  render(<PointConfigs user={BOSS} onLogout={onLogout} />)
  return { user: u, onLogout }
}

describe('PointConfigs (M24)', () => {
  it('TC-M24-01/02: thẻ đang chạy, lộ trình 3 giai đoạn, bảng + số đếm tab; khoá bảo toàn khi đã có giao dịch', async () => {
    useApi()
    renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Cấu hình tích điểm' })).toBeInTheDocument()
    const hero = await screen.findByRole('region', { name: 'Cấu hình đang chạy' })
    expect(hero).toHaveTextContent('Quy tắc Tiêu Chuẩn 2026')
    expect(hero).toHaveTextContent('10.000 đ = 1 Điểm Thưởng')
    expect(hero).toHaveTextContent('Hoàn tiền quy ước: 1,0% tổng bill')
    expect(hero).toHaveTextContent('Hóa đơn tối thiểu: 50.000 đ')
    expect(hero).toHaveTextContent('Giờ chơi')
    expect(hero).toHaveTextContent('14.850')
    expect(hero).toHaveTextContent('485.200')
    expect(hero).toHaveTextContent('≈ 48.520.000 đ')
    const tl = screen.getByRole('region', { name: 'Lộ trình thực thi' })
    expect(tl).toHaveTextContent('Quy tắc Khai trương 2025')
    expect(tl).toHaveTextContent('5.000 đ = 1 Điểm')
    expect(tl).toHaveTextContent('Giờ Vàng Mùa Hè')
    expect(tl).toHaveTextContent('Chờ kích hoạt')
    expect(screen.getByRole('tab', { name: 'Tất cả (3)' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Đã dừng (1)' })).toBeInTheDocument()
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('row')).toHaveLength(4)
    // Đã khoá: không có nút Sửa; SCHEDULED chưa khoá: có Sửa + Kích hoạt
    expect(screen.queryByRole('button', { name: 'Sửa Quy tắc Tiêu Chuẩn 2026' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sửa Giờ Vàng Mùa Hè' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Kích hoạt ngay Giờ Vàng Mùa Hè' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Khóa bảo toàn dữ liệu' })).toHaveTextContent('14.850 giao dịch')
  })

  it('lọc theo tab + tìm kiếm gửi status / q', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await user.click(await screen.findByRole('tab', { name: 'Lên lịch (1)' }))
    await waitFor(() => expect(calls.at(-1)?.get('status')).toBe('SCHEDULED'))
    expect(await screen.findByText('Hiển thị 1 cấu hình quy tắc')).toBeInTheDocument()
    await user.type(screen.getByRole('searchbox', { name: 'Tìm cấu hình' }), 'cr-2026')
    await waitFor(() => expect(calls.at(-1)?.get('q')).toBe('cr-2026'))
  })

  it('TC-M24-07: mô phỏng – 95.000 → 9 điểm; 100.000 → 10; dưới bill tối thiểu → 0', async () => {
    useApi()
    const { user } = renderPage()
    const sim = await screen.findByRole('region', { name: 'Mô phỏng tích điểm' })
    const out = await within(sim).findByLabelText('Điểm mô phỏng')
    expect(out).toHaveTextContent('10')
    const input = within(sim).getByRole('spinbutton')
    await user.clear(input)
    await user.type(input, '95000')
    expect(out).toHaveTextContent('9')
    await user.clear(input)
    await user.type(input, '40000')
    expect(out).toHaveTextContent('0')
    expect(sim).toHaveTextContent('Dưới hóa đơn tối thiểu 50.000 đ')
    await user.click(within(sim).getByRole('button', { name: '1.250.000 đ' }))
    expect(out).toHaveTextContent('125')
    expect(sim).toHaveTextContent('12.500 đ')
  })

  it('TC-M24-03/04/06: tạo mới – validate client, rồi gửi đúng body', async () => {
    useApi()
    let body: Record<string, unknown> | null = null
    server.use(
      http.post(LIST, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ success: true, data: cfg('9', { name: 'Tri Ân Mùa Thu', status: 'SCHEDULED' }) }, { status: 201 })
      }),
    )
    const { user } = renderPage()
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Tạo cấu hình mới' }))
    const dlg = screen.getByRole('dialog', { name: 'Tạo quy tắc tích điểm mới' })
    await user.clear(within(dlg).getByLabelText('Cứ mỗi số tiền chi tiêu (VNĐ)'))
    await user.type(within(dlg).getByLabelText('Cứ mỗi số tiền chi tiêu (VNĐ)'), '0')
    for (const label of ['Giờ chơi', 'Nước uống', 'Đồ ăn', 'Khác']) await user.click(within(dlg).getByLabelText(label))
    await user.type(within(dlg).getByLabelText('Ngày kết thúc (để trống = vô thời hạn)'), '2020-01-01')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình' }))
    expect(within(dlg).getByText('Nhập tên cấu hình')).toBeInTheDocument()
    expect(within(dlg).getByText('Số tiền quy đổi phải là số nguyên lớn hơn 0')).toBeInTheDocument()
    expect(within(dlg).getByText('Chọn ít nhất 1 nhóm dịch vụ')).toBeInTheDocument()
    expect(within(dlg).getByText('Ngày kết thúc phải sau ngày bắt đầu')).toBeInTheDocument()
    await user.type(within(dlg).getByLabelText(/Tên cấu hình quy tắc/), 'x'.repeat(61))
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình' }))
    expect(within(dlg).getByText('Tên tối đa 60 ký tự')).toBeInTheDocument()
    expect(body).toBeNull()

    await user.clear(within(dlg).getByLabelText(/Tên cấu hình quy tắc/))
    await user.type(within(dlg).getByLabelText(/Tên cấu hình quy tắc/), 'Tri Ân Mùa Thu')
    await user.clear(within(dlg).getByLabelText('Cứ mỗi số tiền chi tiêu (VNĐ)'))
    await user.type(within(dlg).getByLabelText('Cứ mỗi số tiền chi tiêu (VNĐ)'), '20000')
    await user.click(within(dlg).getByLabelText('Nước uống'))
    await user.click(within(dlg).getByLabelText('Giờ chơi'))
    const start = within(dlg).getByLabelText('Ngày bắt đầu *')
    await user.clear(start)
    await user.type(start, '2027-09-01')
    const end = within(dlg).getByLabelText('Ngày kết thúc (để trống = vô thời hạn)')
    await user.clear(end)
    await user.type(end, '2027-11-30')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình' }))
    await waitFor(() => expect(body).not.toBeNull())
    expect(body).toEqual({
      name: 'Tri Ân Mùa Thu',
      conversionAmount: 20000,
      pointsPerUnit: 1,
      minimumEligibleAmount: 0,
      eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK'],
      startAt: '2027-09-01T00:00:00+07:00',
      endAt: '2027-11-30T23:59:59+07:00',
    })
    expect(await screen.findByRole('status')).toHaveTextContent('Đã lên lịch CR-2026-09')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('thêm nhóm dịch vụ mới trong form (tự chọn luôn), nhóm trùng báo lỗi, xoá nhóm tự thêm', async () => {
    useApi()
    const removed: string[] = []
    let body: Record<string, unknown> | null = null
    server.use(
      http.post('/api/v1/points/service-groups', async ({ request }) => {
        const { name } = (await request.json()) as { name: string }
        if (name === 'Đồ ăn') return HttpResponse.json({ success: false, error: { code: 'DUPLICATE', message: 'Nhóm này đã có', details: [] } }, { status: 409 })
        return HttpResponse.json({ success: true, data: { codes: [name === 'Phụ kiện' ? 'NHOM_0000000A' : 'NHOM_0000000B'], name, custom: true, active: true } }, { status: 201 })
      }),
      http.delete('/api/v1/points/service-groups/:code', ({ params }) => {
        removed.push(String(params.code))
        return HttpResponse.json({ success: true, data: {} })
      }),
      http.post(LIST, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ success: true, data: cfg('9') }, { status: 201 })
      }),
    )
    const { user } = renderPage()
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Tạo cấu hình mới' }))
    const dlg = screen.getByRole('dialog')
    const input = within(dlg).getByLabelText('Tên nhóm mới')
    await user.type(input, 'Đồ ăn{Enter}')
    expect(await within(dlg).findByText('Nhóm này đã có')).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, 'Phụ kiện{Enter}')
    expect(await within(dlg).findByLabelText('Phụ kiện')).toBeChecked()
    expect(within(dlg).queryByText('Nhóm này đã có')).not.toBeInTheDocument()
    await user.type(input, 'Thuê cơ')
    await user.click(within(dlg).getByRole('button', { name: 'Thêm nhóm' }))
    await user.click(await within(dlg).findByRole('button', { name: 'Xoá nhóm Thuê cơ' }))
    await waitFor(() => expect(within(dlg).queryByLabelText('Thuê cơ')).not.toBeInTheDocument())
    expect(removed).toEqual(['NHOM_0000000B'])
    expect(body).toBeNull()
    await user.type(within(dlg).getByLabelText(/Tên cấu hình quy tắc/), 'Mới')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình' }))
    await waitFor(() => expect(body).toMatchObject({ eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK', 'FOOD', 'OTHER', 'NHOM_0000000A'] }))
  })

  it('TC-M24-05: 409 TIME_CONFLICT → cảnh báo xung đột, giữ hộp thoại; VALIDATION_ERROR → lỗi theo ô', async () => {
    useApi()
    let n = 0
    server.use(
      http.post(LIST, () => {
        n += 1
        return n === 1
          ? HttpResponse.json(
              { success: false, error: { code: 'INVALID_STATE', message: 'Cảnh báo xung đột thời gian (Conflict Alert)', details: [{ field: 'body.startAt', reason: 'TIME_CONFLICT', message: 'Trùng thời gian với "Giờ Vàng Mùa Hè" (CR-2026-03)' }] } },
              { status: 409 },
            )
          : HttpResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Dữ liệu không hợp lệ', details: [{ field: 'body.startAt', message: 'Ngày bắt đầu phải ở tương lai' }] } }, { status: 400 })
      }),
    )
    const { user } = renderPage()
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Tạo cấu hình mới' }))
    const dlg = screen.getByRole('dialog')
    await user.type(within(dlg).getByLabelText(/Tên cấu hình quy tắc/), 'Trùng lịch')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình' }))
    const alert = await within(dlg).findByText('Cảnh báo xung đột thời gian (Conflict Alert)')
    expect(alert.parentElement).toHaveTextContent('Trùng thời gian với "Giờ Vàng Mùa Hè" (CR-2026-03)')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình' }))
    expect(await within(dlg).findByText('Ngày bắt đầu phải ở tương lai')).toBeInTheDocument()
  })

  it('TC-M24-09: nhân bản điền sẵn dữ liệu cấu hình cũ (tên + "bản sao") và gọi API tạo mới', async () => {
    useApi()
    let body: Record<string, unknown> | null = null
    server.use(
      http.post(LIST, async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ success: true, data: cfg('8', { status: 'SCHEDULED' }) }, { status: 201 })
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Nhân bản Quy tắc Tiêu Chuẩn 2026' }))
    const dlg = screen.getByRole('dialog', { name: 'Nhân bản cấu hình' })
    expect(within(dlg).getByLabelText(/Tên cấu hình quy tắc/)).toHaveValue('Quy tắc Tiêu Chuẩn 2026 (bản sao)')
    expect(within(dlg).getByLabelText('Hóa đơn tối thiểu', { exact: false })).toHaveValue(50000)
    await user.click(within(dlg).getByRole('button', { name: 'Lưu cấu hình' }))
    await waitFor(() => expect(body).toMatchObject({ name: 'Quy tắc Tiêu Chuẩn 2026 (bản sao)', conversionAmount: 10000, eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK'] }))
  })

  it('UI-M24-3: sửa cấu hình SCHEDULED gọi PUT; 409 FORMULA_LOCKED hiện thông báo', async () => {
    useApi()
    server.use(
      http.put(`${LIST}/3`, () =>
        HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Cấu hình đã có giao dịch, không thể sửa công thức', details: [{ reason: 'FORMULA_LOCKED' }] } }, { status: 409 }),
      ),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Sửa Giờ Vàng Mùa Hè' }))
    const dlg = screen.getByRole('dialog', { name: 'Sửa cấu hình tích điểm' })
    expect(within(dlg).getByLabelText('Khách nhận được (Điểm)')).toHaveValue(2)
    await user.click(within(dlg).getByRole('button', { name: 'Lưu thay đổi' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Cấu hình đã có giao dịch, không thể sửa công thức')
  })

  it('TC-M24-10/11: kích hoạt ngay (cảnh báo cấu hình cũ sẽ kết thúc) và kết thúc đợt', async () => {
    useApi()
    const patched: string[] = []
    server.use(
      http.patch(`${LIST}/:id/:action`, ({ params }) => {
        patched.push(`${params.id}/${params.action}`)
        return HttpResponse.json({ success: true, data: params.action === 'end' ? { ...active, status: 'INACTIVE' } : { ...scheduled, status: 'ACTIVE' } })
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Kích hoạt ngay Giờ Vàng Mùa Hè' }))
    let dlg = screen.getByRole('dialog', { name: 'Kích hoạt cấu hình ngay' })
    expect(dlg).toHaveTextContent('Cấu hình đang chạy "Quy tắc Tiêu Chuẩn 2026" sẽ kết thúc')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận kích hoạt' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã kích hoạt CR-2026-03')
    const hero = screen.getByRole('region', { name: 'Cấu hình đang chạy' })
    await user.click(within(hero).getByRole('button', { name: 'Kết thúc đợt' }))
    dlg = screen.getByRole('dialog', { name: 'Kết thúc đợt tích điểm' })
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận kết thúc' }))
    await waitFor(() => expect(patched).toEqual(['3/activate', '2/end']))
  })

  it('không có cấu hình ACTIVE → cảnh báo, mô phỏng báo chưa có cấu hình', async () => {
    useApi(() => ok([ended], meta({ counts: { all: 1, ACTIVE: 0, SCHEDULED: 0, INACTIVE: 1 }, timeline: { ended, active: null, scheduled: null } })))
    renderPage()
    expect(await screen.findByText('Chưa có cấu hình đang chạy')).toBeInTheDocument()
    expect(screen.getByText('Chưa có cấu hình đang chạy để mô phỏng.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Khóa bảo toàn dữ liệu' })).not.toBeInTheDocument()
  })

  it('TC-M24-13: lịch sử thay đổi quy tắc', async () => {
    useApi()
    server.use(
      http.get(`${LIST}/history`, () =>
        HttpResponse.json({
          success: true,
          data: [
            { id: 'h2', action: 'END', configId: '2', code: 'CR-2026-02', name: 'Quy tắc Tiêu Chuẩn 2026', actorName: 'Trần Hoàng Long', before: null, after: null, createdAt: '2026-11-20T03:00:00.000Z' },
            { id: 'h1', action: 'CREATE', configId: '2', code: 'CR-2026-02', name: 'Quy tắc Tiêu Chuẩn 2026', actorName: null, before: null, after: null, createdAt: '2026-01-01T03:00:00.000Z' },
          ],
        }),
      ),
    )
    const { user } = renderPage()
    await screen.findByRole('table')
    await user.click(screen.getByRole('button', { name: 'Lịch sử thay đổi quy tắc' }))
    const list = await screen.findByRole('list', { name: 'Lịch sử' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Kết thúc đợt: Quy tắc Tiêu Chuẩn 2026 (CR-2026-02)')
    expect(rows[0]).toHaveTextContent('Bởi Trần Hoàng Long')
    expect(rows[0]).toHaveTextContent('10:00 20/11/2026')
    expect(rows[1]).toHaveTextContent('Tạo cấu hình')
    expect(rows[1]).toHaveTextContent('Bởi Hệ thống')
  })

  it('TC-M24-14: 403 → thông báo thiếu quyền; 401 → đăng xuất', async () => {
    useApi(() => HttpResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'x' } }, { status: 403 }))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn chưa được cấp quyền cấu hình tích điểm (point.config).')
  })

  it('401 → gọi onLogout', async () => {
    useApi(() => HttpResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 }))
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
