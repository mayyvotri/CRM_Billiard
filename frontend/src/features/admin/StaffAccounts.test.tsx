import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, delay } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import StaffAccounts from './StaffAccounts'

// M32 – Tài khoản nhân viên (docs-api/users.yaml). Tên test ghi mã TC-M32-xx (docs/UC_va_TestCase.txt)
const API = '/api/v1/users'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const NOW = new Date().toISOString()
const in10min = () => new Date(Date.now() + 600_000).toISOString()

const STAFF_DEFAULT = ['customer.read', 'customer.write', 'invoice.attachCustomer', 'invoice.cancel', 'invoice.create', 'invoice.pay', 'invoice.update', 'report.shift', 'reward.verify', 'voucher.verify']
const MANAGER_DEFAULT = [...STAFF_DEFAULT, 'customer.viewFullPhone', 'point.adjust', 'point.view', 'shift.manage'].sort()

// components.schemas.StaffUser (example StaffUserValue)
const staff = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  employeeCode: `NV-000${id}`,
  fullName: `Nhân viên ${id}`,
  email: `nv${id}@diemhen.vn`,
  phone: '0987654321',
  role: 'STAFF',
  template: 'STAFF',
  templateLabel: 'Thu ngân / Staff',
  position: null,
  permissions: STAFF_DEFAULT,
  extraPermissions: [],
  revokedPermissions: [],
  status: 'ACTIVE',
  presence: 'OFFLINE',
  lastLoginAt: null,
  lastLogin: null,
  lockReason: null,
  lockedAt: null,
  mustChangePassword: false,
  tempPasswordExpiresAt: null,
  isSelf: false,
  createdAt: '2026-11-01T02:00:00.000Z',
  ...extra,
})
const me = staff('1', {
  fullName: 'Trần Hoàng Long', email: 'boss@diemhen.vn', role: 'BOSS', template: 'BOSS', templateLabel: 'Boss / Quản trị viên',
  isSelf: true, presence: 'ONLINE', lastLoginAt: NOW, lastLogin: { ip: '118.69.182.10', device: 'Chrome · macOS' }, phone: '0903888999',
})
const mai = staff('2', { fullName: 'Lê Thị Mai', email: 'mai@diemhen.vn', presence: 'ONLINE', lastLoginAt: NOW, lastLogin: { ip: '14.161.22.40', device: 'Chrome · Windows' } })
const quan = staff('3', { fullName: 'Nguyễn Quân', template: 'MANAGER', templateLabel: 'Quản lý sảnh', presence: 'ON_SHIFT', permissions: MANAGER_DEFAULT, position: 'Quản lý sàn đấu' })
const phat = staff('4', { fullName: 'Võ Văn Phát', status: 'LOCKED', presence: 'LOCKED', lockReason: 'Nghỉ việc' })
const ALL = [me, mai, quan, phat]
const SUMMARY = { total: 4, active: 3, locked: 1, onShift: 1, newThisMonth: 2, byTemplate: { BOSS: 1, STAFF: 2, MANAGER: 1 } }

const CATALOG = {
  groups: [
    {
      key: 'customer',
      label: 'Khách hàng & Hội viên',
      permissions: [
        { key: 'customer.read', label: 'Xem danh sách & tra cứu hội viên', flag: null, bossOnly: false },
        { key: 'customer.write', label: 'Tạo, cập nhật hồ sơ & ghi chú khách', flag: null, bossOnly: false },
        { key: 'customer.viewFullPhone', label: 'Xem đầy đủ số điện thoại khách', flag: 'SENSITIVE', bossOnly: false },
      ],
    },
    {
      key: 'invoice',
      label: 'Bán hàng & Hóa đơn POS',
      permissions: [
        { key: 'invoice.create', label: 'Tạo hóa đơn, in bill', flag: null, bossOnly: false },
        { key: 'invoice.cancel', label: 'Hủy hóa đơn', flag: null, bossOnly: false },
        { key: 'invoice.discountOverride', label: 'Giảm giá vượt hạn mức', flag: 'NEEDS_BOSS', bossOnly: false },
      ],
    },
    {
      key: 'loyalty',
      label: 'Điểm thưởng & Ưu đãi',
      permissions: [
        { key: 'point.adjust', label: 'Tạo phiếu yêu cầu bù / điều chỉnh điểm', flag: null, bossOnly: false },
        { key: 'point.approve', label: 'Duyệt cấp bù điểm trực tiếp', flag: 'BOSS_ONLY', bossOnly: true },
        { key: 'point.view', label: 'Xem nhật ký giao dịch điểm', flag: null, bossOnly: false },
      ],
    },
  ],
  templates: [
    { key: 'BOSS', label: 'Boss / Quản trị viên', role: 'BOSS', permissions: ['customer.read', 'point.approve'] },
    { key: 'STAFF', label: 'Thu ngân / Staff', role: 'STAFF', permissions: STAFF_DEFAULT },
    { key: 'MANAGER', label: 'Quản lý sảnh', role: 'STAFF', permissions: MANAGER_DEFAULT },
  ],
  bossExclusive: ['point.approve', 'user.manage', 'settings.manage', 'integration.manage'],
}

const ok = (data: unknown, meta?: unknown, status = 200) => HttpResponse.json({ success: true, data, ...(meta ? { meta } : {}) }, { status })
const fail = (status: number, code: string, details?: unknown[], message = 'x') =>
  HttpResponse.json({ success: false, error: { code, message, ...(details ? { details } : {}) } }, { status })

type Calls = { list: URLSearchParams[]; bodies: Record<string, unknown>[]; auth: (string | null)[] }
function useApi(opts: { list?: (qs: URLSearchParams) => Response; policy?: boolean } = {}) {
  const calls: Calls = { list: [], bodies: [], auth: [] }
  const policy = { bossTwoFactorRequired: opts.policy ?? true }
  server.use(
    http.get(API, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.list.push(qs)
      calls.auth.push(request.headers.get('Authorization'))
      if (opts.list) return opts.list(qs)
      let items = ALL
      if (qs.get('template')) items = items.filter((u) => u.template === qs.get('template'))
      if (qs.get('status')) items = items.filter((u) => u.status === qs.get('status'))
      if (qs.get('q')) items = items.filter((u) => u.fullName.toLowerCase().includes(qs.get('q')!.toLowerCase()))
      return ok(items, { page: Number(qs.get('page')), limit: 10, total: items.length, summary: SUMMARY, securityPolicy: policy })
    }),
    http.get(`${API}/permission-catalog`, () => ok(CATALOG)),
  )
  return calls
}

function renderPage() {
  localStorage.setItem('accessToken', 'token-boss')
  const onLogout = vi.fn()
  const user = userEvent.setup()
  render(<StaffAccounts user={BOSS} onLogout={onLogout} />)
  return { user, onLogout }
}
const row = (name: string) => within(screen.getByRole('table')).getByText(name).closest('tr') as HTMLElement

// Mặc định: không có quyền xem lương → không có cột Mức lương
beforeEach(() => server.use(http.get('/api/v1/payroll', () => fail(403, 'FORBIDDEN'))))

describe('StaffAccounts (M32 – UC-08, UC-09)', () => {
  // ---------------- Danh sách ----------------
  it('TC-M32-01: tiêu đề, 3 KPI, bảng đủ cột: tên, email, mã NV, SĐT, vai trò, trạng thái, đăng nhập gần nhất', async () => {
    const calls = useApi()
    renderPage()
    expect(screen.getByRole('heading', { name: 'Tài khoản nhân viên' })).toBeInTheDocument()
    await screen.findByText('Lê Thị Mai')
    expect(calls.auth[0]).toBe('Bearer token-boss')
    expect(calls.list[0].get('limit')).toBe('10')

    expect(within(screen.getByRole('region', { name: 'Tổng nhân viên' })).getByText('4')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Tổng nhân viên' })).getByText('+2 nhân sự')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Đang hoạt động' })).getByText('3')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Đang hoạt động' })).getByText('1 nhân sự')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Đã khóa / Tạm dừng' })).getByText('01')).toBeInTheDocument()

    for (const h of ['Nhân viên', 'Mã NV', 'Số điện thoại', 'Vai trò hệ thống', 'Trạng thái', 'Đăng nhập gần nhất', 'Thao tác']) {
      expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument()
    }
    const r = row('Lê Thị Mai')
    expect(within(r).getByText('mai@diemhen.vn')).toBeInTheDocument()
    expect(within(r).getByText('#NV-0002')).toBeInTheDocument()
    expect(within(r).getByText('0987 654 321')).toBeInTheDocument()
    expect(within(r).getByText('THU NGÂN / STAFF')).toBeInTheDocument()
    expect(within(r).getByText('Đang trực tuyến')).toBeInTheDocument()
    expect(within(r).getByText('Vừa xong')).toBeInTheDocument()
    expect(within(r).getByText('14.161.22.40 (Chrome · Windows)')).toBeInTheDocument()
    expect(screen.getByText(/trên tổng số/)).toHaveTextContent('Hiển thị 1 - 4 trên tổng số 4 nhân sự')
  })

  it('ảnh đại diện: người có ảnh hiện ảnh, chưa có hoặc ảnh lỗi thì hiện chữ cái đầu; cả bảng chỉ gọi 1 lần', async () => {
    const [idA, idB] = ['a'.repeat(24), 'b'.repeat(24)]
    useApi({ list: () => ok([staff(idA, { fullName: 'Lê Thị Mai' }), staff(idB, { fullName: 'Võ Văn Phát' })], { page: 1, limit: 10, total: 2, summary: SUMMARY, securityPolicy: { bossTwoFactorRequired: true } }) })
    const asked: string[] = []
    server.use(
      http.get('/api/v1/me/store/avatars', ({ request }) => {
        asked.push(new URL(request.url).searchParams.get('ids') ?? '')
        return ok({ [idA]: 'https://res.cloudinary.com/demo/mai.png' })
      }),
    )
    renderPage()
    await screen.findByText('Lê Thị Mai')
    await waitFor(() => expect(row('Lê Thị Mai').querySelector('img')).toHaveAttribute('src', 'https://res.cloudinary.com/demo/mai.png'))
    expect(row('Võ Văn Phát').querySelector('img')).toBeNull()
    expect(within(row('Võ Văn Phát')).getByText('VVP')).toBeInTheDocument()
    expect(asked).toEqual([`${idA},${idB}`])
    fireEvent.error(row('Lê Thị Mai').querySelector('img')!)
    expect(within(row('Lê Thị Mai')).getByText('LTM')).toBeInTheDocument()
  })

  it('TC-M32-30: trạng thái Đang trực ca / Ngoại tuyến / Đã khóa (kèm lý do), nhãn QUẢN LÝ SẢNH', async () => {
    useApi()
    renderPage()
    await screen.findByText('Nguyễn Quân')
    expect(within(row('Nguyễn Quân')).getByText('Đang trực ca')).toBeInTheDocument()
    expect(within(row('Nguyễn Quân')).getByText('QUẢN LÝ SẢNH')).toBeInTheDocument()
    expect(within(row('Nguyễn Quân')).getByText('Chưa đăng nhập')).toBeInTheDocument()
    expect(within(row('Võ Văn Phát')).getByText('Đã khóa')).toBeInTheDocument()
    expect(within(row('Võ Văn Phát')).getByText('KHÓA')).toBeInTheDocument()
    expect(within(row('Võ Văn Phát')).getByText('Bị khóa bởi Boss (Nghỉ việc)')).toBeInTheDocument()
  })

  it('TC-M32-02/29: tìm (debounce) gửi q; chip lọc gửi template / status, số đếm chip đúng', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    const chips = screen.getByRole('group', { name: 'Lọc nhanh' })
    expect(within(chips).getByRole('button', { name: /Tất cả/ })).toHaveTextContent('(4)')
    expect(within(chips).getByRole('button', { name: /Thu ngân \/ Staff/ })).toHaveTextContent('(2)')
    expect(within(chips).getByRole('button', { name: /Quản lý sảnh/ })).toHaveTextContent('(1)')
    expect(within(chips).getByRole('button', { name: /Đã khóa/ })).toHaveTextContent('(01)')

    await user.click(within(chips).getByRole('button', { name: /Quản lý sảnh/ }))
    await waitFor(() => expect(screen.queryByText('Lê Thị Mai')).not.toBeInTheDocument())
    expect(calls.list.at(-1)!.get('template')).toBe('MANAGER')
    expect(within(chips).getByRole('button', { name: /Quản lý sảnh/ })).toHaveAttribute('aria-pressed', 'true')

    await user.click(within(chips).getByRole('button', { name: /Tất cả/ }))
    await user.click(within(chips).getByRole('button', { name: /Đã khóa/ }))
    await waitFor(() => expect(calls.list.at(-1)!.get('status')).toBe('LOCKED'))

    await user.click(within(chips).getByRole('button', { name: /Tất cả/ }))
    await user.type(screen.getByLabelText('Tìm nhân viên'), 'quân')
    await waitFor(() => expect(calls.list.at(-1)!.get('q')).toBe('quân'))
    expect(calls.list.at(-1)!.get('page')).toBe('1')
  })

  it('TC-M32-03: không có kết quả → "Không tìm thấy nhân viên phù hợp" + "Xóa tất cả bộ lọc"', async () => {
    const calls = useApi()
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.type(screen.getByLabelText('Tìm nhân viên'), 'zzz')
    expect(await screen.findByText('Không tìm thấy nhân viên phù hợp')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Xóa tất cả bộ lọc' }))
    await screen.findByText('Lê Thị Mai')
    expect(calls.list.at(-1)!.get('q')).toBeNull()
  })

  it('phân trang: bấm "Sau" gửi page=2', async () => {
    const calls = useApi({
      list: (qs) => ok(qs.get('page') === '2' ? [phat] : [me, mai], { page: Number(qs.get('page')), limit: 10, total: 12, summary: SUMMARY, securityPolicy: { bossTwoFactorRequired: false } }),
    })
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    expect(screen.getByRole('button', { name: 'Trước' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Sau' }))
    await screen.findByText('Võ Văn Phát')
    expect(calls.list.at(-1)!.get('page')).toBe('2')
    expect(screen.getByText(/trên tổng số/)).toHaveTextContent('Hiển thị 11 - 12 trên tổng số 12 nhân sự')
  })

  it.each([
    [403, 'FORBIDDEN', 'Bạn không có quyền quản lý tài khoản nhân viên.'],
    [500, 'INTERNAL_ERROR', 'Có lỗi xảy ra'],
  ])('TC-M32-19: %i %s khi tải danh sách → banner', async (status, code, text) => {
    useApi({ list: () => fail(status, code) })
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
  })

  it('mất mạng khi tải danh sách → NETWORK_ERROR', async () => {
    useApi({ list: () => HttpResponse.error() })
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
  })

  it('401 UNAUTHENTICATED → xoá token, gọi onLogout', async () => {
    useApi({ list: () => fail(401, 'UNAUTHENTICATED') })
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  // ---------------- Tạo tài khoản ----------------
  async function openCreate(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Thêm nhân viên mới' }))
    const drawer = screen.getByRole('dialog', { name: 'Thêm Nhân Viên & Phân Quyền' })
    await within(drawer).findByLabelText(/Xem danh sách & tra cứu hội viên/)
    return drawer
  }

  it('TC-M32-04/21: bỏ trống / sai định dạng → lỗi tại ô, không gọi API', async () => {
    useApi()
    const spy = vi.fn()
    server.use(http.post(API, () => { spy(); return ok({}) }))
    const { user } = renderPage()
    const drawer = await openCreate(user)
    await user.type(within(drawer).getByLabelText(/^Email/), 'abc@')
    await user.click(within(drawer).getByRole('button', { name: 'Tạo tài khoản & Lấy mã QR' }))
    expect(within(drawer).getByText('Họ tên từ 2 đến 100 ký tự.')).toBeInTheDocument()
    expect(within(drawer).getByText('Số điện thoại không hợp lệ.')).toBeInTheDocument()
    expect(within(drawer).getByText('Email không hợp lệ.')).toBeInTheDocument()
    expect(within(drawer).getByLabelText(/Họ và tên nhân viên/)).toHaveAttribute('aria-invalid', 'true')
    expect(spy).not.toHaveBeenCalled()
  })

  it('TC-M32-07/22: không còn ô mật khẩu tạm (máy chủ sinh OTP); chọn QUẢN LÝ → ma trận theo mẫu; quyền CHỈ BOSS bị khóa', async () => {
    useApi()
    const { user } = renderPage()
    const drawer = await openCreate(user)
    expect(within(drawer).queryByLabelText(/Mật khẩu tạm/)).not.toBeInTheDocument()
    expect(within(drawer).getByRole('note')).toHaveTextContent('hiện mã QR')

    expect(within(drawer).getByRole('radio', { name: /STAFF/ })).toHaveAttribute('aria-checked', 'true')
    expect(within(drawer).getByLabelText(/Xem đầy đủ số điện thoại khách/)).not.toBeChecked()
    await user.click(within(drawer).getByRole('radio', { name: /QUẢN LÝ/ }))
    expect(within(drawer).getByLabelText(/Xem đầy đủ số điện thoại khách/)).toBeChecked()
    expect(within(drawer).getByLabelText(/Duyệt cấp bù điểm trực tiếp/)).toBeDisabled()
    expect(within(drawer).getByText('CHỈ BOSS')).toBeInTheDocument()
    expect(within(drawer).getByText('BẢO MẬT')).toBeInTheDocument()
    expect(within(drawer).getByText('CẦN BOSS')).toBeInTheDocument()
  })

  it('TC-M32-06/25: tạo thành công → gửi đúng body (không cần email), hiện mã QR + mã OTP 6 số, tải lại danh sách', async () => {
    const calls = useApi()
    let sent: Record<string, unknown> = {}
    server.use(
      http.post(API, async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>
        return ok({ user: staff('9', { fullName: 'Phạm Nhật Minh', email: null, phone: '0918234567', mustChangePassword: true, tempPasswordExpiresAt: in10min() }), tempPassword: '482913' }, { credentialsSent: false }, 201)
      }),
    )
    const { user } = renderPage()
    const drawer = await openCreate(user)
    await user.type(within(drawer).getByLabelText(/Họ và tên nhân viên/), '  Phạm Nhật Minh ')
    await user.type(within(drawer).getByLabelText(/Số điện thoại \(đăng nhập\)/), '0918 234 567')
    await user.click(within(drawer).getByLabelText(/Hủy hóa đơn/)) // thu hồi 1 quyền mặc định
    // Loại tài khoản: mặc định Nhân viên → chọn Tài khoản quầy
    const kind = within(drawer).getByRole('radiogroup', { name: 'Loại tài khoản' })
    expect(within(kind).getByRole('radio', { name: /^Nhân viên/ })).toHaveAttribute('aria-checked', 'true')
    await user.click(within(kind).getByRole('radio', { name: /^Tài khoản quầy/ }))
    const before = calls.list.length
    await user.click(within(drawer).getByRole('button', { name: 'Tạo tài khoản & Lấy mã QR' }))

    const dlg = await screen.findByRole('dialog', { name: 'Đã tạo tài khoản nhân viên' })
    expect(within(dlg).getByLabelText('Mã đăng nhập')).toHaveTextContent('482913')
    expect(within(dlg).getByText('0918 234 567')).toBeInTheDocument()
    expect(within(dlg).getByTitle('Mã QR đăng nhập')).toBeInTheDocument()
    expect(within(dlg).getByText(/^(10:00|09:5\d)$/)).toBeInTheDocument()
    expect(sent).toEqual({
      fullName: 'Phạm Nhật Minh',
      phone: '0918 234 567',
      template: 'STAFF',
      permissions: STAFF_DEFAULT.filter((p) => p !== 'invoice.cancel').sort(),
      staffType: 'COUNTER',
    })
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(before))
    expect(screen.getAllByRole('status').some((s) => s.textContent?.includes('Đã tạo tài khoản nhân viên Phạm Nhật Minh (#NV-0009).'))).toBe(true)
  })

  it('mẫu BOSS: không gửi permissions (BOSS luôn toàn quyền)', async () => {
    useApi()
    let sent: Record<string, unknown> = {}
    server.use(http.post(API, async ({ request }) => { sent = (await request.json()) as Record<string, unknown>; return ok({ user: me, tempPassword: 'X' }, { credentialsSent: false }, 201) }))
    const { user } = renderPage()
    const drawer = await openCreate(user)
    await user.type(within(drawer).getByLabelText(/Họ và tên nhân viên/), 'Boss Hai')
    await user.type(within(drawer).getByLabelText(/Số điện thoại \(đăng nhập\)/), '0918234567')
    await user.type(within(drawer).getByLabelText(/^Email/), 'boss2@diemhen.vn')
    await user.click(within(drawer).getByRole('radio', { name: /BOSS/ }))
    expect(within(drawer).getByText('Tài khoản BOSS luôn có toàn quyền hệ thống.')).toBeInTheDocument()
    await user.click(within(drawer).getByRole('button', { name: 'Tạo tài khoản & Lấy mã QR' }))
    const dlg = await screen.findByRole('dialog', { name: 'Đã tạo tài khoản nhân viên' })
    expect(sent.template).toBe('BOSS')
    expect('permissions' in sent).toBe(false)
    expect(within(dlg).getByRole('status')).toHaveTextContent('Chưa gửi được email')
  })

  it('TC-M32-05: 409 DUPLICATE → lỗi dưới ô email', async () => {
    useApi()
    server.use(http.post(API, () => fail(409, 'DUPLICATE', [{ field: 'body.email', message: 'Email đã được dùng cho tài khoản khác' }])))
    const { user } = renderPage()
    const drawer = await openCreate(user)
    await user.type(within(drawer).getByLabelText(/Họ và tên nhân viên/), 'Phạm Minh')
    await user.type(within(drawer).getByLabelText(/Số điện thoại \(đăng nhập\)/), '0918234567')
    await user.type(within(drawer).getByLabelText(/^Email/), 'mai@diemhen.vn')
    await user.click(within(drawer).getByRole('button', { name: 'Tạo tài khoản & Lấy mã QR' }))
    expect(await within(drawer).findByText('Email đã được dùng cho tài khoản khác')).toBeInTheDocument()
    expect(within(drawer).getByLabelText(/^Email/)).toHaveAttribute('aria-invalid', 'true')
  })

  it('TC-M32-23: 400 VALIDATION_ERROR có forbidden → banner quyền CHỈ BOSS', async () => {
    useApi()
    server.use(http.post(API, () => fail(400, 'VALIDATION_ERROR', [{ field: 'body.permissions', message: 'x', forbidden: ['point.approve'] }])))
    const { user } = renderPage()
    const drawer = await openCreate(user)
    await user.type(within(drawer).getByLabelText(/Họ và tên nhân viên/), 'Phạm Minh')
    await user.type(within(drawer).getByLabelText(/Số điện thoại \(đăng nhập\)/), '0918234567')
    await user.type(within(drawer).getByLabelText(/^Email/), 'minh@diemhen.vn')
    await user.click(within(drawer).getByRole('button', { name: 'Tạo tài khoản & Lấy mã QR' }))
    expect(await within(drawer).findByRole('alert')).toHaveTextContent('Quyền chỉ dành cho Boss, không cấp được cho nhân viên: point.approve.')
  })

  it('khoá nút khi đang gửi, API tạo chỉ gọi 1 lần; Esc đóng ngăn kéo', async () => {
    useApi()
    const spy = vi.fn()
    server.use(http.post(API, async () => { spy(); await delay(50); return ok({ user: mai, tempPassword: 'Abc@12345678' }, { credentialsSent: true }, 201) }))
    const { user } = renderPage()
    const drawer = await openCreate(user)
    await user.type(within(drawer).getByLabelText(/Họ và tên nhân viên/), 'Phạm Minh')
    await user.type(within(drawer).getByLabelText(/Số điện thoại \(đăng nhập\)/), '0918234567')
    await user.type(within(drawer).getByLabelText(/^Email/), 'minh@diemhen.vn')
    await user.click(within(drawer).getByRole('button', { name: 'Tạo tài khoản & Lấy mã QR' }))
    const busy = within(drawer).getByRole('button', { name: 'Đang lưu...' })
    expect(busy).toBeDisabled()
    await user.click(busy)
    await screen.findByRole('dialog', { name: 'Đã tạo tài khoản nhân viên' })
    expect(spy).toHaveBeenCalledTimes(1)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  // ---------------- Sửa hồ sơ & phân quyền ----------------
  it('TC-M32-11/12/22: sửa quyền → PATCH permissions đúng danh sách; "Dùng quyền mặc định" khôi phục; chỉ đổi hồ sơ thì chỉ PATCH hồ sơ', async () => {
    useApi()
    const patches: { url: string; body: unknown }[] = []
    server.use(
      http.patch(`${API}/:id/permissions`, async ({ request }) => {
        patches.push({ url: request.url, body: await request.json() })
        return ok(mai, { changed: true })
      }),
      http.patch(`${API}/:id`, async ({ request }) => {
        patches.push({ url: request.url, body: await request.json() })
        return ok({ ...mai, position: 'Thu ngân ca tối' }, { changed: true })
      }),
    )
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Chỉnh sửa Lê Thị Mai' }))
    let drawer = screen.getByRole('dialog', { name: 'Chỉnh Sửa Nhân Viên & Phân Quyền' })
    await within(drawer).findByLabelText(/Xem danh sách & tra cứu hội viên/)
    expect(within(drawer).getByLabelText(/^Email/)).toHaveAttribute('readonly')
    expect(within(drawer).getByText('Mã NV: #NV-0002')).toBeInTheDocument()
    expect(within(drawer).getByRole('radio', { name: /BOSS/ })).toBeDisabled()

    await user.click(within(drawer).getByLabelText(/Xem danh sách & tra cứu hội viên/)) // tắt customer.read
    await user.click(within(drawer).getByLabelText(/Xem nhật ký giao dịch điểm/)) // bật point.view
    await user.click(within(drawer).getByRole('button', { name: 'Lưu thay đổi' }))
    await screen.findByText('Đã lưu thay đổi cho Lê Thị Mai.')
    expect(patches).toHaveLength(1)
    expect(patches[0].url).toMatch(/\/users\/2\/permissions$/)
    expect(patches[0].body).toEqual({ permissions: [...STAFF_DEFAULT.filter((p) => p !== 'customer.read'), 'point.view'].sort(), template: 'STAFF' })

    // Dùng quyền mặc định → không còn khác mặc định → không gọi PATCH quyền; chỉ đổi chức danh
    patches.length = 0
    await user.click(screen.getByRole('button', { name: 'Chỉnh sửa Lê Thị Mai' }))
    drawer = screen.getByRole('dialog', { name: 'Chỉnh Sửa Nhân Viên & Phân Quyền' })
    await within(drawer).findByLabelText(/Xem danh sách & tra cứu hội viên/)
    await user.click(within(drawer).getByLabelText(/Xem danh sách & tra cứu hội viên/))
    await user.click(within(drawer).getByRole('button', { name: 'Dùng quyền mặc định theo vai trò' }))
    expect(within(drawer).getByLabelText(/Xem danh sách & tra cứu hội viên/)).toBeChecked()
    await user.type(within(drawer).getByLabelText('Chức danh'), 'Thu ngân ca tối')
    await user.click(within(drawer).getByRole('button', { name: 'Lưu thay đổi' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].url).toMatch(/\/users\/2$/)
    expect(patches[0].body).toEqual({ position: 'Thu ngân ca tối' })
  })

  it('đổi loại tài khoản Nhân viên → Tài khoản quầy: báo sẽ đăng xuất, PATCH hồ sơ chỉ gửi staffType; danh sách gắn nhãn "Tài khoản quầy"', async () => {
    useApi()
    const patches: unknown[] = []
    server.use(
      http.patch(`${API}/:id`, async ({ request }) => {
        patches.push(await request.json())
        return ok({ ...mai, staffType: 'COUNTER' }, { changed: true })
      }),
    )
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Chỉnh sửa Lê Thị Mai' }))
    const drawer = screen.getByRole('dialog', { name: 'Chỉnh Sửa Nhân Viên & Phân Quyền' })
    await within(drawer).findByLabelText(/Xem danh sách & tra cứu hội viên/)
    const kind = within(drawer).getByRole('radiogroup', { name: 'Loại tài khoản' })
    expect(within(drawer).queryByRole('note')).not.toBeInTheDocument()
    await user.click(within(kind).getByRole('radio', { name: /^Tài khoản quầy/ }))
    expect(within(drawer).getByRole('note')).toHaveTextContent('đăng xuất nhân viên này khỏi mọi thiết bị')
    await user.click(within(drawer).getByRole('button', { name: 'Lưu thay đổi' }))
    await waitFor(() => expect(patches).toEqual([{ staffType: 'COUNTER' }]))
  })

  it('cột Mức lương: mức riêng / chung, đặt lương ngay trên danh sách: gửi mức, nhân viên khuya, ngày áp dụng; lỗi máy chủ hiện trong hộp', async () => {
    let body: Record<string, unknown> = {}
    let bad = true
    const wages = [
      { id: '2', fullName: 'Lê Thị Mai', wage: null, upcomingWage: null, canEditWage: true },
      { id: '3', fullName: 'Nguyễn Quân', wage: { effectiveFrom: '2026-12-01', hourlyRate: 30000, overtimeRate: null, nightShift: false }, upcomingWage: null, canEditWage: false },
    ]
    useApi()
    server.use(
      http.get('/api/v1/payroll', () => ok({ rows: wages, overtime: { current: { effectiveFrom: '2026-12-01', rate: 40000 }, upcoming: null } })),
      http.put('/api/v1/payroll/staff/:id/wage', async ({ request, params }) => {
        body = { id: params.id, ...((await request.json()) as object) }
        if (bad) return HttpResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Chỉ đặt được mức áp dụng từ 01/11/2026 trở đi (không sửa lương các tháng đã qua)', details: [{ reason: 'EFFECTIVE_TOO_OLD' }] } }, { status: 400 })
        wages[0].wage = { effectiveFrom: '2026-12-01', hourlyRate: 22000, overtimeRate: 40000, nightShift: true } as never
        return ok({})
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Đặt lương Lê Thị Mai' }))
    expect(row('Lê Thị Mai')).toHaveTextContent('Chưa đặt lương')
    expect(row('Nguyễn Quân')).toHaveTextContent('30.000đ/giờTăng ca 40.000đ (chung)')
    expect(screen.queryByRole('button', { name: 'Đặt lương Nguyễn Quân' })).not.toBeInTheDocument()
    const dlg = screen.getByRole('dialog', { name: /Đặt lương theo giờ/ })
    await user.type(within(dlg).getByLabelText('Mức lương cơ bản (đ/giờ)'), '22000')
    await user.type(within(dlg).getByLabelText('Tăng ca riêng (đ/giờ)'), '40000')
    await user.click(within(dlg).getByRole('checkbox'))
    const date = within(dlg).getByLabelText(/Áp dụng từ ngày/)
    await user.clear(date)
    await user.type(date, '2026-10-01')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu lương' }))
    expect(await within(dlg).findByText(/không sửa lương các tháng đã qua/)).toBeInTheDocument()
    expect(body).toEqual({ id: '2', hourlyRate: 22000, overtimeRate: 40000, nightShift: true, effectiveFrom: '2026-10-01' })
    bad = false
    await user.clear(date)
    await user.type(date, '2026-12-01')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu lương' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đặt lương Lê Thị Mai: 22.000đ/giờ, áp dụng từ 01/12')
    await waitFor(() => expect(row('Lê Thị Mai')).toHaveTextContent('22.000đ/giờTăng ca 40.000đ (riêng) · khuya'))
  })

  it('mức lương trong thông tin nhân viên: đặt lương cơ bản + tăng ca, Enter chỉ lưu lương, không gửi hồ sơ', async () => {
    let body: unknown
    const patched = vi.fn()
    useApi({ list: () => ok([{ ...mai, staffType: 'EMPLOYEE' }], { page: 1, limit: 10, total: 1, summary: SUMMARY, securityPolicy: { bossTwoFactorRequired: true } }) })
    server.use(
      http.put('/api/v1/payroll/staff/:id/wage', async ({ request, params }) => {
        body = await request.json()
        return ok({ user: { id: params.id, fullName: null, employeeCode: null }, history: [], month: '2026-12', wage: { effectiveFrom: '2026-12-01', hourlyRate: 25000, overtimeRate: 50000, nightShift: false }, upcomingWage: null })
      }),
      http.patch(`${API}/:id`, () => (patched(), ok({}))),
    )
    const user = userEvent.setup()
    render(<StaffAccounts user={{ fullName: 'Nguyễn Quân', role: 'STAFF', canManageStaff: true }} onLogout={vi.fn()} />)
    await screen.findAllByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Chỉnh sửa Lê Thị Mai' }))
    const box = await screen.findByRole('group', { name: 'Mức lương' })
    await user.click(await within(box).findByRole('button', { name: 'Đổi lương' }))
    await user.type(within(box).getByLabelText('Mức lương cơ bản (đ/giờ)'), '25000')
    await user.type(within(box).getByLabelText('Tăng ca riêng (đ/giờ)'), '50000{Enter}')
    expect(await within(box).findByRole('status')).toHaveTextContent('Đã lưu mức lương')
    expect(box).toHaveTextContent('25.000đ/giờ · tăng ca 50.000đ/giờ')
    expect(body).toMatchObject({ hourlyRate: 25000, overtimeRate: 50000, nightShift: false })
    expect(patched).not.toHaveBeenCalled()
  })

  it('có 2 loại tài khoản (bỏ Máy chấm công); "Đổi máy chấm công" gọi DELETE và báo máy cũ đã bỏ', async () => {
    const withDevice = { ...mai, staffType: 'EMPLOYEE', attendanceDevice: { label: 'iPhone · Safari', boundAt: '2026-12-01T03:00:00.000Z' } }
    useApi({ list: () => ok([withDevice], { page: 1, limit: 10, total: 1, summary: SUMMARY, securityPolicy: { bossTwoFactorRequired: true } }) })
    let deleted = ''
    server.use(http.delete('/api/v1/attendance/devices/:id', ({ params }) => ((deleted = String(params.id)), ok({ reset: true }))))
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Chỉnh sửa Lê Thị Mai' }))
    const drawer = screen.getByRole('dialog', { name: 'Chỉnh Sửa Nhân Viên & Phân Quyền' })
    const kind = within(drawer).getByRole('radiogroup', { name: 'Loại tài khoản' })
    expect(within(kind).getAllByRole('radio')).toHaveLength(2)
    expect(within(kind).queryByRole('radio', { name: /^Máy chấm công/ })).not.toBeInTheDocument()
    const box = within(drawer).getByLabelText('Máy chấm công')
    expect(box).toHaveTextContent('iPhone · Safari')
    await user.click(within(box).getByRole('button', { name: 'Đổi máy chấm công' }))
    expect(await within(box).findByRole('status')).toHaveTextContent('Đã bỏ máy cũ')
    expect(deleted).toBe(withDevice.id)
    expect(within(box).queryByRole('button', { name: 'Đổi máy chấm công' })).not.toBeInTheDocument()
  })

  it('tài khoản BOSS: ma trận chỉ xem, không gọi PATCH quyền', async () => {
    useApi()
    const spy = vi.fn()
    server.use(http.patch(`${API}/:id/permissions`, () => { spy(); return ok(me) }))
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Chỉnh sửa Trần Hoàng Long' }))
    const drawer = screen.getByRole('dialog', { name: 'Chỉnh Sửa Nhân Viên & Phân Quyền' })
    await within(drawer).findByText('Tài khoản BOSS luôn có toàn quyền hệ thống.')
    expect(within(drawer).queryByRole('radiogroup', { name: 'Loại tài khoản' })).not.toBeInTheDocument()
    expect(within(drawer).getByLabelText(/Xem danh sách & tra cứu hội viên/)).toBeDisabled()
    await user.click(within(drawer).getByRole('button', { name: 'Lưu thay đổi' }))
    expect(await screen.findByText('Không có thay đổi nào để lưu.')).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()
  })

  // ---------------- Khóa / mở khóa ----------------
  it('TC-M32-15/28: dòng "BẠN": nút khóa vô hiệu + tooltip, không có "Cấp mật khẩu tạm"', async () => {
    useApi()
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    const r = row('Trần Hoàng Long')
    expect(within(r).getByText('BẠN')).toBeInTheDocument()
    expect(within(r).getByRole('button', { name: 'Không thể khóa chính mình' })).toBeDisabled()
    expect(within(r).getByRole('tooltip')).toHaveTextContent('Bạn không thể tự khóa tài khoản của chính mình')
    await user.click(within(r).getByRole('button', { name: /Thao tác khác/ }))
    expect(within(r).queryByRole('menuitem', { name: 'Cấp mật khẩu tạm' })).not.toBeInTheDocument()
  })

  it('TC-M32-26/14/27: khóa – chưa chọn lý do thì không bấm được; "Lý do khác" cần ≥3 ký tự; gửi đúng body, báo thu hồi phiên', async () => {
    const calls = useApi()
    let sent: unknown
    server.use(http.patch(`${API}/:id/status`, async ({ request }) => { sent = await request.json(); return ok({ ...mai, status: 'LOCKED', presence: 'LOCKED' }, { changed: true, revokedSessions: 2 }) }))
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Khóa tài khoản Lê Thị Mai' }))
    const dlg = screen.getByRole('dialog', { name: 'Khóa Tài Khoản Nhân Viên' })
    expect(within(dlg).getByText('Hành động có hiệu lực ngay lập tức!')).toBeInTheDocument()
    expect(within(dlg).getByRole('button', { name: 'Xác nhận khóa' })).toBeDisabled()
    await user.selectOptions(within(dlg).getByLabelText(/Lý do khóa tài khoản/), 'Lý do khác...')
    await user.type(within(dlg).getByLabelText('Nhập lý do khác'), 'ab')
    expect(within(dlg).getByRole('button', { name: 'Xác nhận khóa' })).toBeDisabled()
    await user.selectOptions(within(dlg).getByLabelText(/Lý do khóa tài khoản/), 'Nghỉ việc / Chấm dứt hợp đồng lao động')
    const before = calls.list.length
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận khóa' }))
    expect(await screen.findByText('Đã khóa tài khoản Lê Thị Mai và thu hồi 2 phiên đăng nhập.')).toBeInTheDocument()
    expect(sent).toEqual({ status: 'LOCKED', reason: 'Nghỉ việc / Chấm dứt hợp đồng lao động' })
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(before))
  })

  it('UC-09: khóa khi đã khóa (changed=false) → "không có thay đổi"; 409 SELF_LOCK → banner', async () => {
    useApi()
    let n = 0
    server.use(
      http.patch(`${API}/:id/status`, () => {
        n += 1
        return n === 1 ? ok(mai, { changed: false, revokedSessions: 0 }) : fail(409, 'INVALID_STATE', [{ reason: 'SELF_LOCK' }])
      }),
    )
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Khóa tài khoản Lê Thị Mai' }))
    let dlg = screen.getByRole('dialog', { name: 'Khóa Tài Khoản Nhân Viên' })
    await user.selectOptions(within(dlg).getByLabelText(/Lý do khóa tài khoản/), 'Nghi vấn gian lận tính tiền giờ bàn bida')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận khóa' }))
    expect(await screen.findByText('Tài khoản Lê Thị Mai đã ở trạng thái khóa, không có thay đổi.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Khóa tài khoản Lê Thị Mai' }))
    dlg = screen.getByRole('dialog', { name: 'Khóa Tài Khoản Nhân Viên' })
    await user.selectOptions(within(dlg).getByLabelText(/Lý do khóa tài khoản/), 'Nghi vấn gian lận tính tiền giờ bàn bida')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận khóa' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Bạn không thể tự khóa tài khoản của chính mình.')
  })

  it('TC-M32-16: "Mở khóa" → PATCH status ACTIVE', async () => {
    useApi()
    let sent: unknown
    server.use(http.patch(`${API}/:id/status`, async ({ request }) => { sent = await request.json(); return ok({ ...phat, status: 'ACTIVE' }, { changed: true, revokedSessions: 0 }) }))
    const { user } = renderPage()
    await screen.findByText('Võ Văn Phát')
    expect(within(row('Võ Văn Phát')).queryByRole('button', { name: /Khóa tài khoản/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Mở khóa Võ Văn Phát' }))
    const dlg = screen.getByRole('dialog', { name: 'Mở khóa tài khoản' })
    expect(within(dlg).getByText('Nghỉ việc')).toBeInTheDocument()
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận mở khóa' }))
    expect(await screen.findByText('Đã mở khóa tài khoản Võ Văn Phát.')).toBeInTheDocument()
    expect(sent).toEqual({ status: 'ACTIVE' })
  })

  // ---------------- Cấp mật khẩu tạm, nhật ký truy cập ----------------
  it('nhân viên: "Cấp mật khẩu tạm" → mã QR; hết 10 phút ẩn mã cũ, "Tạo mã mới" lấy mã khác', async () => {
    useApi()
    let calls = 0
    server.use(
      http.post(`${API}/:id/reset-password`, () => {
        calls += 1
        // Lần 1: mã đã hết hạn; lần 2: mã mới còn 10 phút
        return ok({ user: { ...mai, mustChangePassword: true, tempPasswordExpiresAt: calls === 1 ? '2026-01-01T00:00:00.000Z' : in10min() }, tempPassword: calls === 1 ? '111111' : '222222' }, { credentialsSent: false, revokedSessions: 1 })
      }),
    )
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(within(row('Lê Thị Mai')).getByRole('button', { name: /Thao tác khác/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Cấp mật khẩu tạm' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Cấp mật khẩu tạm mới' })).getByRole('button', { name: 'Cấp mật khẩu tạm' }))
    const dlg = await screen.findByRole('dialog', { name: 'Đã cấp mật khẩu tạm mới' })
    expect(within(dlg).getByRole('status')).toHaveTextContent('Mã đã hết hạn')
    expect(within(dlg).queryByText('111111')).not.toBeInTheDocument()
    await user.click(within(dlg).getByRole('button', { name: /Tạo mã mới/ }))
    expect(await within(dlg).findByLabelText('Mã đăng nhập')).toHaveTextContent('222222')
    expect(calls).toBe(2)
  })

  it('TC-M32-13: chủ quán: "Cấp mật khẩu tạm" → hiện mật khẩu mới 1 lần', async () => {
    useApi()
    server.use(http.post(`${API}/:id/reset-password`, () => ok({ user: { ...mai, mustChangePassword: true }, tempPassword: 'Hn4#tWq8ZbLm' }, { credentialsSent: true, revokedSessions: 1 })))
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(within(row('Lê Thị Mai')).getByRole('button', { name: /Thao tác khác/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Cấp mật khẩu tạm' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Cấp mật khẩu tạm mới' })).getByRole('button', { name: 'Cấp mật khẩu tạm' }))
    const dlg = await screen.findByRole('dialog', { name: 'Đã cấp mật khẩu tạm mới' })
    expect(within(dlg).getByLabelText('Mật khẩu tạm')).toHaveValue('Hn4#tWq8ZbLm')
    expect(within(dlg).getByRole('status')).toHaveTextContent('phải đổi mật khẩu ở lần đăng nhập đầu')
  })

  it('TC-M32-13: cấp mật khẩu cho tài khoản đang khóa → 409 ACCOUNT_LOCKED → banner', async () => {
    useApi()
    server.use(http.post(`${API}/:id/reset-password`, () => fail(409, 'INVALID_STATE', [{ reason: 'ACCOUNT_LOCKED' }])))
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(within(row('Lê Thị Mai')).getByRole('button', { name: /Thao tác khác/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Cấp mật khẩu tạm' }))
    const dlg = screen.getByRole('dialog', { name: 'Cấp mật khẩu tạm mới' })
    await user.click(within(dlg).getByRole('button', { name: 'Cấp mật khẩu tạm' }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('hãy mở khóa trước')
  })

  it('TC-M32-31: "Nhật ký truy cập" → danh sách phiên (IP, thiết bị, trạng thái)', async () => {
    useApi()
    server.use(
      http.get(`${API}/:id/sessions`, () =>
        ok([
          { id: 's1', ip: '14.161.22.40', device: 'Chrome · Windows', userAgent: 'x', createdAt: NOW, expiresAt: NOW, revokedAt: null, active: true },
          { id: 's2', ip: '14.161.22.41', device: 'Safari · iPad', userAgent: 'x', createdAt: '2026-11-01T02:00:00.000Z', expiresAt: NOW, revokedAt: NOW, active: false },
        ]),
      ),
    )
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(within(row('Lê Thị Mai')).getByRole('button', { name: /Thao tác khác/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Nhật ký truy cập' }))
    const dlg = screen.getByRole('dialog', { name: 'Nhật ký truy cập' })
    expect(await within(dlg).findByText('14.161.22.40')).toBeInTheDocument()
    expect(within(dlg).getByText('Safari · iPad')).toBeInTheDocument()
    expect(within(dlg).getByText('Đang hoạt động')).toBeInTheDocument()
    expect(within(dlg).getByText('Đã thu hồi')).toBeInTheDocument()
  })

  // ---------------- Xuất Excel, 2FA ----------------
  it('TC-M32-18: "Xuất danh sách" gọi /users/export kèm bộ lọc đang chọn và tải file', async () => {
    useApi()
    let exportUrl = ''
    server.use(
      http.get(`${API}/export`, ({ request }) => {
        exportUrl = request.url
        return new HttpResponse('x', { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="nhan-vien-20261123.xlsx"' } })
      }),
    )
    Object.assign(window.URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(within(screen.getByRole('group', { name: 'Lọc nhanh' })).getByRole('button', { name: /Thu ngân \/ Staff/ }))
    await user.click(screen.getByRole('button', { name: 'Xuất danh sách' }))
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(new URL(exportUrl).searchParams.get('template')).toBe('STAFF')
    click.mockRestore()
  })

  it('TC-M32-32: nhãn 2FA theo chính sách; bấm → xác nhận → PATCH security-policy', async () => {
    useApi({ policy: false })
    let sent: unknown
    server.use(http.patch(`${API}/security-policy`, async ({ request }) => { sent = await request.json(); return ok({ bossTwoFactorRequired: true }, { changed: true }) }))
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    const btn = screen.getByRole('button', { name: /Chính sách xác thực 2FA: Đang tắt/ })
    await user.click(btn)
    const dlg = screen.getByRole('dialog', { name: 'Bật 2FA bắt buộc cho Boss' })
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận' }))
    expect(await screen.findByText('Đã bật xác thực 2 lớp bắt buộc cho Boss.')).toBeInTheDocument()
    expect(sent).toEqual({ bossTwoFactorRequired: true })
  })

  it('"Nhật ký truy cập" trên header mở nhật ký của chính Boss', async () => {
    useApi()
    let url = ''
    server.use(http.get(`${API}/:id/sessions`, ({ request }) => { url = request.url; return ok([]) }))
    const { user } = renderPage()
    await screen.findByText('Lê Thị Mai')
    await user.click(screen.getByRole('button', { name: 'Nhật ký truy cập' }))
    expect(await screen.findByText('Nhân viên chưa đăng nhập lần nào.')).toBeInTheDocument()
    expect(url).toMatch(/\/users\/1\/sessions$/)
  })

  // ---------------- Quản lý (staff.manage, 23/12/2026) ----------------
  it('quản lý: không có lọc theo mẫu quyền; ngăn kéo không có vai trò / ma trận quyền; tạo gửi loại tài khoản, không gửi quyền', async () => {
    useApi({ list: () => ok([mai, phat], { page: 1, limit: 10, total: 2, summary: { ...SUMMARY, total: 2 }, securityPolicy: { bossTwoFactorRequired: true } }) })
    let body: Record<string, unknown> = {}
    server.use(http.post(API, async ({ request }) => ((body = (await request.json()) as Record<string, unknown>), ok({ user: staff('9', { fullName: 'Ngô Bảo' }), tempPassword: 'Tam@12345' }, { credentialsSent: true }, 201))))
    localStorage.setItem('accessToken', 'token-ql')
    const user = userEvent.setup()
    render(<StaffAccounts user={{ fullName: 'Nguyễn Quân', role: 'STAFF', canManageStaff: true }} onLogout={vi.fn()} />)
    await screen.findByText('Lê Thị Mai')
    const chips = screen.getByRole('group', { name: 'Lọc nhanh' })
    expect(within(chips).queryByText('Quản lý sảnh')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Thêm nhân viên mới/ }))
    const drawer = screen.getByRole('dialog', { name: 'Thêm Nhân Viên' })
    expect(within(drawer).queryByRole('radiogroup', { name: 'Vai trò chính' })).not.toBeInTheDocument()
    expect(within(drawer).queryByText(/Ma trận quyền/)).not.toBeInTheDocument()
    await user.type(within(drawer).getByLabelText(/Họ và tên nhân viên/), 'Ngô Bảo')
    await user.type(within(drawer).getByLabelText(/Số điện thoại \(đăng nhập\)/), '0912345678')
    await user.type(within(drawer).getByLabelText(/^Email/), 'bao@diemhen.vn')
    await user.click(within(drawer).getByRole('radio', { name: /^Tài khoản quầy/ }))
    await user.click(within(drawer).getByRole('button', { name: 'Tạo tài khoản & Lấy mã QR' }))
    await waitFor(() => expect(body.template).toBe('STAFF'))
    expect(body.staffType).toBe('COUNTER')
    expect(body).not.toHaveProperty('permissions')
  })
})
