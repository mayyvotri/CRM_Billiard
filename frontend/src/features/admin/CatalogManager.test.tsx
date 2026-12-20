import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import CatalogManager from './CatalogManager'

const boss = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const staff = { fullName: 'Lê Thị Mai', role: 'STAFF' }

const item = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  sku: 'DRK-0001',
  name: 'Cà phê Muối Cung Đình',
  category: 'DRINK',
  unit: 'Ly',
  unitPrice: 35_000,
  isPointEligible: true,
  imageUrl: null,
  status: 'ACTIVE',
  hasInvoices: false,
  createdAt: '2026-11-20T02:00:00.000Z',
  updatedAt: '2026-11-20T02:00:00.000Z',
  ...over,
})
const stats = { totalItems: 18, activeItems: 16, totalTables: 24, activeTables: 22, pocketTables: 16, caramTables: 8 }
const table = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  tableCode: 'P01',
  area: 'POCKET',
  name: 'Aileex 9020 Pro',
  description: '',
  hourlyRate: 90_000,
  status: 'ACTIVE',
  liveStatus: 'AVAILABLE',
  maintenanceNote: null,
  maintenanceUntil: null,
  session: null,
  reservation: null,
  ...over,
})
const summary = { total: 3, available: 1, playing: 1, reserved: 0, maintenance: 1, areas: {} }
const fail = (status: number, code: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message: code === 'INVALID_STATE' ? 'Dịch vụ đã có lịch sử hóa đơn - chỉ có thể chuyển sang Ngừng bán' : code, ...(details ? { details } : {}) } }, { status })

function mockCatalog(items = [item(), item({ id: 'i2', sku: 'ACC-0002', name: 'Lơ xanh Master', category: 'OTHER', unit: 'Viên', unitPrice: 20_000, isPointEligible: false, status: 'INACTIVE', hasInvoices: true })]) {
  const queries: URLSearchParams[] = []
  server.use(
    http.get('/api/v1/catalog/items', ({ request }) => {
      const qs = new URL(request.url).searchParams
      queries.push(qs)
      return HttpResponse.json({ success: true, data: items, meta: { page: 1, limit: 10, total: items.length, counts: { DRINK: 1, OTHER: 1 }, stats } })
    }),
    http.get('/api/v1/catalog/tables', () =>
      HttpResponse.json({
        success: true,
        data: [
          table({ liveStatus: 'PLAYING', session: { invoiceId: 'v1', invoiceCode: 'HD-20261123-0012', customerName: 'Nguyễn Minh An', startAt: '2026-11-23T10:00:00.000Z', elapsedMinutes: 105, guests: 2 } }),
          table({ id: 't2', tableCode: 'P04', status: 'MAINTENANCE', liveStatus: 'MAINTENANCE', maintenanceNote: 'Thay nỉ Simonis' }),
          table({ id: 't3', tableCode: 'C02', area: 'CARAM', hourlyRate: 120_000, liveStatus: 'RESERVED', reservation: { customerId: null, customerName: 'Hoàng Nam', phone: '0912***456', reserveAt: '2026-11-23T12:30:00.000Z', depositAmount: 100_000, note: null } }),
        ],
        meta: { summary },
      }),
    ),
  )
  return { queries }
}

function renderPage(u = boss) {
  localStorage.setItem('accessToken', 't')
  const onLogout = vi.fn()
  const user = userEvent.setup()
  render(<CatalogManager user={u} onLogout={onLogout} />)
  return { user, onLogout }
}

describe('CatalogManager (M18, UC-B01)', () => {
  it('TC-M18-01: bảng dịch vụ đủ cột tên & SKU, nhóm, đơn vị, đơn giá, tích điểm, trạng thái; KPI', async () => {
    mockCatalog()
    renderPage()
    const row = await screen.findByRole('row', { name: 'Cà phê Muối Cung Đình' })
    expect(row).toHaveTextContent('SKU: DRK-0001')
    expect(row).toHaveTextContent('Đồ uống F&B')
    expect(row).toHaveTextContent('Theo món (Ly)')
    expect(row).toHaveTextContent('35.000 đ')
    expect(row).toHaveTextContent('Tích điểm')
    expect(row).toHaveTextContent('Đang bán')
    const off = screen.getByRole('row', { name: 'Lơ xanh Master' })
    expect(off).toHaveTextContent('Không tích điểm')
    expect(off).toHaveTextContent('Ngừng bán')
    expect(screen.getByLabelText('Tổng dịch vụ & bàn')).toHaveTextContent('42 mục')
    expect(screen.getByLabelText('Đang kinh doanh')).toHaveTextContent('38 mục')
    expect(screen.getByLabelText('Quy mô sàn đấu')).toHaveTextContent('16 Pocket / 8 Carom')
    expect(screen.getByText('Hiển thị 1 - 2 trên 2 mục dịch vụ')).toBeInTheDocument()
  })

  it('TC-M18-02: tìm theo tên/SKU (debounce) và lọc nhóm gọi lại API', async () => {
    const { queries } = mockCatalog()
    const { user } = renderPage()
    await screen.findByRole('row', { name: 'Cà phê Muối Cung Đình' })
    await user.type(screen.getByPlaceholderText('Tìm theo tên hoặc SKU...'), 'DRK')
    await vi.waitFor(() => expect(queries.at(-1)?.get('q')).toBe('DRK'))
    await user.selectOptions(screen.getByLabelText('Nhóm phân loại'), 'FOOD')
    await vi.waitFor(() => expect(queries.at(-1)?.get('category')).toBe('FOOD'))
  })

  it('TC-M18-03/04/05: thêm dịch vụ – bỏ trống báo lỗi, giá thập phân báo lỗi; hợp lệ → toast đồng bộ POS', async () => {
    mockCatalog()
    let body: Record<string, unknown> | null = null
    server.use(
      http.post('/api/v1/catalog/items', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ success: true, data: item({ id: 'i9', sku: 'DRK-0003', name: body.name }) }, { status: 201 })
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /Thêm dịch vụ mới/ }))
    const dlg = screen.getByRole('dialog', { name: 'Thêm mới Dịch vụ / Mặt hàng F&B' })
    await user.click(within(dlg).getByRole('button', { name: /Lưu dịch vụ/ }))
    expect(within(dlg).getByText('Nhập tên dịch vụ (tối thiểu 2 ký tự)')).toBeInTheDocument()
    expect(within(dlg).getByText('Chọn nhóm phân loại', { selector: 'p' })).toBeInTheDocument()
    expect(within(dlg).getByText('Chọn đơn vị tính', { selector: 'p' })).toBeInTheDocument()
    expect(within(dlg).getByText('Nhập đơn giá')).toBeInTheDocument()
    expect(body).toBeNull()

    await user.type(within(dlg).getByLabelText(/Tên dịch vụ/), 'Trà Đào Cam Sả')
    await user.selectOptions(within(dlg).getByLabelText(/Nhóm phân loại/), 'DRINK')
    await user.selectOptions(within(dlg).getByLabelText(/Đơn vị tính/), 'Ly')
    await user.type(within(dlg).getByLabelText(/Đơn giá niêm yết/), '42000.5')
    await user.click(within(dlg).getByRole('button', { name: /Lưu dịch vụ/ }))
    expect(within(dlg).getByText('Đơn giá phải là số nguyên dương (VND)')).toBeInTheDocument()

    await user.clear(within(dlg).getByLabelText(/Đơn giá niêm yết/))
    await user.type(within(dlg).getByLabelText(/Đơn giá niêm yết/), '42000')
    await user.selectOptions(within(dlg).getByLabelText('Tích điểm'), 'no')
    await user.click(within(dlg).getByRole('button', { name: /Lưu dịch vụ/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Cập nhật thành công')
    expect(screen.getByRole('status')).toHaveTextContent('Dữ liệu đã được đồng bộ với quầy thu ngân.')
    expect(body).toEqual({ name: 'Trà Đào Cam Sả', category: 'DRINK', unit: 'Ly', unitPrice: 42000, isPointEligible: false, imageUrl: null })
  })

  it('TC-M18-06: SKU trùng → lỗi hiện dưới ô SKU', async () => {
    mockCatalog()
    server.use(http.post('/api/v1/catalog/items', () => fail(409, 'DUPLICATE', [{ field: 'body.sku', message: 'SKU DRK-0001 đã được dùng' }])))
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /Thêm dịch vụ mới/ }))
    const dlg = screen.getByRole('dialog')
    await user.type(within(dlg).getByLabelText(/Tên dịch vụ/), 'Cà phê')
    await user.type(within(dlg).getByLabelText('Mã SKU'), 'drk-0001')
    expect(within(dlg).getByLabelText('Mã SKU')).toHaveValue('DRK-0001')
    await user.selectOptions(within(dlg).getByLabelText(/Nhóm phân loại/), 'DRINK')
    await user.selectOptions(within(dlg).getByLabelText(/Đơn vị tính/), 'Ly')
    await user.type(within(dlg).getByLabelText(/Đơn giá niêm yết/), '35000')
    await user.click(within(dlg).getByRole('button', { name: /Lưu dịch vụ/ }))
    expect(await within(dlg).findByText('SKU DRK-0001 đã được dùng')).toBeInTheDocument()
  })

  it('TC-M18-07: ảnh sai định dạng / > 2MB bị từ chối ngay trên trình duyệt', async () => {
    mockCatalog()
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /Thêm dịch vụ mới/ }))
    const input = screen.getByLabelText('Chọn ảnh sản phẩm')
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.gif', { type: 'image/gif' })] } })
    expect(await screen.findByText('Chỉ nhận ảnh JPG, PNG hoặc WEBP')).toBeInTheDocument()
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'b.png', { type: 'image/png' })] } })
    expect(await screen.findByText('Ảnh tối đa 2MB')).toBeInTheDocument()
  })

  it('TC-M18-09/10/11: món đã có HĐ không xoá được (nút khoá + tooltip); ngừng bán / mở bán lại', async () => {
    mockCatalog()
    const calls: unknown[] = []
    server.use(
      http.patch('/api/v1/catalog/items/:id/status', async ({ request, params }) => {
        const b = (await request.json()) as { status: string }
        calls.push([params.id, b.status])
        return HttpResponse.json({ success: true, data: item({ id: params.id, status: b.status }) })
      }),
    )
    const { user } = renderPage()
    const off = await screen.findByRole('row', { name: 'Lơ xanh Master' })
    expect(within(off).getByRole('button', { name: 'Xóa Lơ xanh Master' })).toBeDisabled()
    expect(within(off).getByTitle('Dịch vụ đã có lịch sử hóa đơn - chỉ có thể chuyển sang Ngừng bán')).toBeInTheDocument()
    await user.click(within(off).getByRole('button', { name: 'Mở bán lại Lơ xanh Master' }))
    await user.click(within(await screen.findByRole('row', { name: 'Cà phê Muối Cung Đình' })).getByRole('button', { name: 'Ngừng bán Cà phê Muối Cung Đình' }))
    await vi.waitFor(() => expect(calls).toEqual([['i2', 'ACTIVE'], ['i1', 'INACTIVE']]))
  })

  it('xoá món chưa có HĐ: hỏi xác nhận rồi gọi DELETE', async () => {
    mockCatalog()
    let deleted = ''
    server.use(
      http.delete('/api/v1/catalog/items/:id', ({ params }) => {
        deleted = String(params.id)
        return HttpResponse.json({ success: true, data: { id: params.id, deleted: true } })
      }),
    )
    const { user } = renderPage()
    await user.click(within(await screen.findByRole('row', { name: 'Cà phê Muối Cung Đình' })).getByRole('button', { name: 'Xóa Cà phê Muối Cung Đình' }))
    const dlg = screen.getByRole('dialog', { name: 'Xóa vĩnh viễn dịch vụ?' })
    await user.click(within(dlg).getByRole('button', { name: 'Xóa dịch vụ' }))
    await vi.waitFor(() => expect(deleted).toBe('i1'))
  })

  it('TC-M18-13/14: tab bàn – trạng thái sống từng bàn; thêm bàn; đặt bảo trì', async () => {
    mockCatalog()
    let created: Record<string, unknown> | null = null
    let status: Record<string, unknown> | null = null
    server.use(
      http.post('/api/v1/catalog/tables', async ({ request }) => {
        created = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ success: true, data: table({ id: 't9', tableCode: 'P13' }) }, { status: 201 })
      }),
      http.patch('/api/v1/catalog/tables/:id/status', async ({ request }) => {
        status = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({ success: true, data: table({ status: 'MAINTENANCE' }) })
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('tab', { name: /Quản lý Bàn chơi/ }))
    expect(screen.getByRole('listitem', { name: 'Bàn P.01' })).toHaveTextContent('Có khách (1h45p)')
    expect(screen.getByRole('listitem', { name: 'Bàn P.01' })).toHaveTextContent('Hóa đơn HD-20261123-0012 • Nguyễn Minh An')
    expect(screen.getByRole('listitem', { name: 'Bàn P.04' })).toHaveTextContent('Thay nỉ Simonis')
    expect(screen.getByRole('listitem', { name: 'Bàn C.02' })).toHaveTextContent('Khách giữ: Hoàng Nam • cọc 100.000 đ')

    await user.click(screen.getByRole('button', { name: /Thêm bàn Pocket/ }))
    const dlg = screen.getByRole('dialog', { name: 'Thêm bàn Pocket' })
    await user.type(within(dlg).getByLabelText(/Mã bàn/), 'XX')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu bàn' }))
    expect(within(dlg).getByText('Mã bàn có dạng P01 / C02')).toBeInTheDocument()
    await user.clear(within(dlg).getByLabelText(/Mã bàn/))
    await user.type(within(dlg).getByLabelText(/Mã bàn/), 'p13')
    await user.type(within(dlg).getByLabelText(/Đơn giá giờ/), '90000')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu bàn' }))
    await vi.waitFor(() => expect(created).toEqual({ tableCode: 'P13', area: 'POCKET', name: '', description: '', hourlyRate: 90000 }))

    await user.click(await screen.findByRole('button', { name: 'Trạng thái bàn P.01' }))
    const st = screen.getByRole('dialog', { name: 'Trạng thái bàn P.01' })
    await user.click(within(st).getByLabelText(/Bảo trì/))
    await user.type(within(st).getByLabelText('Ghi chú bảo trì'), 'Thay nỉ')
    await user.click(within(st).getByRole('button', { name: 'Lưu trạng thái' }))
    await vi.waitFor(() => expect(status).toEqual({ status: 'MAINTENANCE', maintenanceNote: 'Thay nỉ' }))
  })

  it('bàn đang có khách → lỗi từ server hiện trong hộp thoại', async () => {
    mockCatalog()
    server.use(http.patch('/api/v1/catalog/tables/:id/status', () => HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'Bàn đang có khách, kết thúc phiên chơi trước khi bảo trì / ngừng dùng' } }, { status: 409 })))
    const { user } = renderPage()
    await user.click(await screen.findByRole('tab', { name: /Quản lý Bàn chơi/ }))
    await user.click(await screen.findByRole('button', { name: 'Trạng thái bàn P.01' }))
    const st = screen.getByRole('dialog')
    await user.click(within(st).getByLabelText(/Ngừng dùng/))
    await user.click(within(st).getByRole('button', { name: 'Lưu trạng thái' }))
    expect(await within(st).findByRole('alert')).toHaveTextContent('Bàn đang có khách')
  })

  it('TC-M18-15: Staff chỉ xem – không có nút thêm / sửa / ngừng bán', async () => {
    mockCatalog()
    const { user } = renderPage(staff)
    await screen.findByRole('row', { name: 'Cà phê Muối Cung Đình' })
    expect(screen.getByText(/chế độ chỉ xem/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Thêm dịch vụ mới/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sửa Cà phê/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ngừng bán/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Quản lý Bàn chơi/ }))
    expect(screen.queryByRole('button', { name: /Thêm bàn/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Trạng thái bàn/ })).not.toBeInTheDocument()
  })

  it('401 → về đăng nhập', async () => {
    server.use(
      http.get('/api/v1/catalog/items', () => HttpResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 })),
      http.get('/api/v1/catalog/tables', () => HttpResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 })),
    )
    const { onLogout } = renderPage()
    await vi.waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
