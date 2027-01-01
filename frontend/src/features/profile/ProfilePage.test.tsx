import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../../api/auth'
import { readImageFile, type Profile } from '../../api/profile'
import { server } from '../../test/setup'
import ProfilePage from './ProfilePage'

// Hồ sơ cá nhân (UC-07): sửa họ tên / địa chỉ, đổi SĐT qua mã email
const ok = (data: unknown, meta?: unknown) => HttpResponse.json({ success: true, data, ...(meta ? { meta } : {}) })
const fail = (status: number, code: string, message: string, details: unknown[] = []) => HttpResponse.json({ success: false, error: { code, message, details } }, { status })
const customer = { id: 'c1', customerCode: 'KH000001', fullName: 'Nguyễn Văn Minh', phone: '0912345678', customerTier: 'GOLD', pointBalance: 1200, totalPointsEarned: 1500, totalPointsSpent: 300, totalSpent: 0, totalVisits: 3, status: 'ACTIVE' }
const base: Profile = {
  id: 'u1',
  email: 'minh@gmail.com',
  fullName: 'Nguyễn Văn Minh',
  phone: '0912345678',
  address: null,
  avatarUrl: null,
  role: 'CUSTOMER',
  hasPassword: true,
  googleLinked: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  store: { id: 's1', code: 'CH001', name: 'Điểm Hẹn', address: null, phone: null, logoUrl: null },
  staff: null,
  customer: customer as Profile['customer'],
}
const CUS: AuthUser = { id: 'u1', email: 'minh@gmail.com', fullName: 'Nguyễn Văn Minh', phone: '0912345678', role: 'CUSTOMER', customerId: 'c1', customerCode: 'KH000001', store: null }
const setup = () => {
  localStorage.setItem('accessToken', 'token-x')
  return { user: userEvent.setup(), onLogout: vi.fn(), onUserUpdated: vi.fn() }
}

describe('ProfilePage (UC-07)', () => {
  it('khách: xem tài khoản + thẻ hội viên; sửa họ tên, địa chỉ → gửi đúng body, báo lưu, cập nhật người dùng', async () => {
    let body: unknown = null
    server.use(
      http.get('/api/v1/me/profile', () => ok(base)),
      http.patch('/api/v1/me/profile', async ({ request }) => {
        body = await request.json()
        return ok({ ...base, fullName: 'Nguyễn Minh', address: '12 Lê Lợi' }, { changedFields: ['fullName', 'address'] })
      }),
    )
    const { user, onLogout, onUserUpdated } = setup()
    render(<ProfilePage user={CUS} onLogout={onLogout} onUserUpdated={onUserUpdated} />)
    const acc = await screen.findByRole('region', { name: 'Tài khoản' })
    expect(acc).toHaveTextContent('minh@gmail.com')
    expect(acc).toHaveTextContent('KH000001')
    expect(acc).toHaveTextContent('1.200 điểm')

    const save = screen.getByRole('button', { name: 'Lưu thay đổi' })
    expect(save).toBeDisabled()
    const name = screen.getByLabelText(/Họ tên/)
    await user.clear(name)
    await user.type(name, 'A')
    await user.click(save)
    expect(screen.getByText('Họ tên tối thiểu 2 ký tự')).toBeInTheDocument()
    expect(body).toBeNull()

    await user.clear(name)
    await user.type(name, 'Nguyễn Minh')
    await user.type(screen.getByLabelText('Địa chỉ'), '12 Lê Lợi')
    await user.click(save)
    expect(await screen.findByText('Đã lưu thông tin cá nhân.')).toBeInTheDocument()
    expect(body).toEqual({ fullName: 'Nguyễn Minh', address: '12 Lê Lợi' })
    expect(onUserUpdated).toHaveBeenCalledWith(expect.objectContaining({ fullName: 'Nguyễn Minh', phone: '0912345678' }))
  })

  it('đổi SĐT: số đã có người dùng → báo lỗi; gửi mã → nhập mã sai → đúng → số mới', async () => {
    const calls: string[] = []
    server.use(
      http.get('/api/v1/me/profile', () => ok(base)),
      http.post('/api/v1/me/profile/phone/request', async ({ request }) => {
        const { phone } = (await request.json()) as { phone: string }
        calls.push(`request:${phone}`)
        if (phone === '0977777777') return fail(409, 'DUPLICATE', 'Số điện thoại đã được dùng cho tài khoản / hồ sơ khác', [{ field: 'body.phone', reason: 'PHONE_TAKEN', message: 'Số điện thoại đã được dùng cho tài khoản / hồ sơ khác' }])
        return ok({ email: 'minh@gmail.com', phone: '0987654321', codeExpiresAt: '2026-12-16T00:10:00.000Z', codeExpiresIn: 600 })
      }),
      http.post('/api/v1/me/profile/phone/verify', async ({ request }) => {
        const { phone, code } = (await request.json()) as { phone: string; code: string }
        calls.push(`verify:${phone}:${code}`)
        if (code !== '123456') return fail(400, 'VALIDATION_ERROR', 'Mã xác nhận không đúng, còn 4 lần thử', [{ field: 'body.code', message: 'Mã xác nhận không đúng, còn 4 lần thử', remainingAttempts: 4 }])
        return ok({ ...base, phone: '0987654321' })
      }),
    )
    const { user, onLogout, onUserUpdated } = setup()
    render(<ProfilePage user={CUS} onLogout={onLogout} onUserUpdated={onUserUpdated} />)
    const sec = await screen.findByRole('region', { name: 'Số điện thoại' })
    await user.click(within(sec).getByRole('button', { name: 'Đổi số điện thoại' }))
    await user.type(within(sec).getByLabelText('Số điện thoại mới'), '0977777777')
    await user.click(within(sec).getByRole('button', { name: 'Gửi mã xác nhận' }))
    expect(await within(sec).findByRole('alert')).toHaveTextContent('Số điện thoại đã được dùng cho tài khoản / hồ sơ khác')

    const input = within(sec).getByLabelText('Số điện thoại mới')
    await user.clear(input)
    await user.type(input, '0987 654 321')
    await user.click(within(sec).getByRole('button', { name: 'Gửi mã xác nhận' }))
    expect(await within(sec).findByText(/tới email/)).toHaveTextContent('0987654321')
    expect(within(sec).getByRole('button', { name: /Gửi lại mã sau \d+s/ })).toBeDisabled()

    await user.type(within(sec).getByLabelText('Mã xác nhận'), '000000')
    await user.click(within(sec).getByRole('button', { name: 'Xác nhận đổi số' }))
    expect(await within(sec).findByRole('alert')).toHaveTextContent('còn 4 lần thử')
    const codeInput = within(sec).getByLabelText('Mã xác nhận')
    await user.clear(codeInput)
    await user.type(codeInput, '123456')
    await user.click(within(sec).getByRole('button', { name: 'Xác nhận đổi số' }))
    expect(await screen.findByText('Đã đổi số điện thoại.')).toBeInTheDocument()
    expect(within(sec).getByText('0987654321')).toBeInTheDocument()
    expect(calls).toEqual(['request:0977777777', 'request:0987 654 321', 'verify:0987654321:000000', 'verify:0987654321:123456'])
    expect(onUserUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ phone: '0987654321' }))
  })

  it('chủ quán: hiện trong khung quản trị, có mã nhân viên, không có thẻ hội viên', async () => {
    server.use(
      http.get('/api/v1/me/profile', () => ok({ ...base, role: 'BOSS', email: 'owner@gmail.com', customer: null, staff: { employeeCode: 'NV-0001', position: 'Chủ quán' } })),
    )
    const { onLogout, onUserUpdated } = setup()
    const onNavigateAdmin = vi.fn()
    render(<ProfilePage user={{ ...CUS, role: 'BOSS', customerId: null, customerCode: null }} onLogout={onLogout} onUserUpdated={onUserUpdated} onNavigateAdmin={onNavigateAdmin} />)
    const acc = await screen.findByRole('region', { name: 'Tài khoản' })
    expect(acc).toHaveTextContent('NV-0001 · Chủ quán')
    expect(acc).not.toHaveTextContent('Mã hội viên')
    expect(screen.getByRole('button', { name: /Tài khoản Nguyễn Văn Minh/ })).toBeInTheDocument()
  })

  it('hết phiên khi tải hồ sơ → đăng xuất', async () => {
    server.use(http.get('/api/v1/me/profile', () => fail(401, 'UNAUTHENTICATED', 'Hết phiên')))
    const { onLogout, onUserUpdated } = setup()
    render(<ProfilePage user={CUS} onLogout={onLogout} onUserUpdated={onUserUpdated} />)
    await vi.waitFor(() => expect(onLogout).toHaveBeenCalled())
  })

  it('ảnh đại diện: chọn ảnh PNG → tải lên, hiện ảnh, cập nhật người dùng; gỡ ảnh; tệp sai định dạng báo lỗi không gửi', async () => {
    const calls: { method: string; dataUrl?: string }[] = []
    server.use(
      http.get('/api/v1/me/profile', () => ok(base)),
      http.put('/api/v1/me/profile/avatar', async ({ request }) => {
        const { dataUrl } = (await request.json()) as { dataUrl: string }
        calls.push({ method: 'PUT', dataUrl })
        return ok({ ...base, avatarUrl: 'https://res.cloudinary.com/demo/a1.png' })
      }),
      http.delete('/api/v1/me/profile/avatar', () => {
        calls.push({ method: 'DELETE' })
        return ok(base)
      }),
    )
    localStorage.setItem('accessToken', 'token-x')
    const user = userEvent.setup({ applyAccept: false })
    const onUserUpdated = vi.fn()
    render(<ProfilePage user={CUS} onLogout={vi.fn()} onUserUpdated={onUserUpdated} />)
    const sec = await screen.findByRole('region', { name: 'Ảnh đại diện' })
    expect(within(sec).queryByRole('img')).toBeNull()
    // Logo quán chỉ dành cho chủ quán
    expect(screen.queryByRole('region', { name: 'Logo quán' })).toBeNull()

    await user.upload(within(sec).getByLabelText('Tải ảnh đại diện lên'), new File(['GIF89a'], 'a.gif', { type: 'image/gif' }))
    expect(await within(sec).findByRole('alert')).toHaveTextContent('Chỉ nhận ảnh JPG, PNG hoặc WEBP')
    expect(calls).toEqual([])

    await user.upload(within(sec).getByLabelText('Tải ảnh đại diện lên'), new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'me.png', { type: 'image/png' }))
    expect(await screen.findByText('Đã cập nhật ảnh đại diện.')).toBeInTheDocument()
    expect(calls[0].method).toBe('PUT')
    expect(calls[0].dataUrl).toMatch(/^data:image\/png;base64,/)
    expect(within(sec).getByRole('img', { name: 'Ảnh đại diện' })).toHaveAttribute('src', 'https://res.cloudinary.com/demo/a1.png')
    expect(onUserUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ avatarUrl: 'https://res.cloudinary.com/demo/a1.png' }))

    await user.click(within(sec).getByRole('button', { name: 'Gỡ ảnh đại diện' }))
    expect(await screen.findByText('Đã gỡ ảnh đại diện.')).toBeInTheDocument()
    expect(calls.at(-1)).toEqual({ method: 'DELETE' })
    expect(onUserUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ avatarUrl: null }))
  })

  it('ảnh nặng hơn 2MB: tự thu nhỏ còn cạnh 1024px rồi mới gửi; quá 30MB thì báo lỗi', async () => {
    class FakeImage {
      naturalWidth = 4000
      naturalHeight = 3000
      onload = () => {}
      set src(_: string) {
        setTimeout(() => this.onload())
      }
    }
    vi.stubGlobal('Image', FakeImage)
    const create = URL.createObjectURL
    const revoke = URL.revokeObjectURL
    URL.createObjectURL = () => 'blob:x'
    URL.revokeObjectURL = () => {}
    const drawImage = vi.fn()
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never)
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AAAA')
    try {
      const big = (mb: number) => new File([new Uint8Array(mb * 1024 * 1024)], 'to.jpg', { type: 'image/jpeg' })
      await expect(readImageFile(big(8))).resolves.toBe('data:image/jpeg;base64,AAAA')
      expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1024, 768)
      await expect(readImageFile(big(31))).rejects.toThrow('Ảnh tối đa 30MB')
    } finally {
      getContext.mockRestore()
      toDataURL.mockRestore()
      URL.createObjectURL = create
      URL.revokeObjectURL = revoke
      vi.unstubAllGlobals()
    }
  })

  it('chủ quán: đổi logo quán → PUT /me/store/logo; lỗi ảnh từ server hiện dưới khối logo', async () => {
    const bossProfile = { ...base, role: 'BOSS', customer: null, staff: { employeeCode: 'NV-0001', position: 'Chủ quán' } }
    let n = 0
    server.use(
      http.get('/api/v1/me/profile', () => ok(bossProfile)),
      http.put('/api/v1/me/store/logo', () => {
        n += 1
        if (n === 1) return fail(400, 'VALIDATION_ERROR', 'Ảnh không hợp lệ', [{ field: 'body.dataUrl', message: 'Tệp không phải ảnh JPG, PNG hoặc WEBP' }])
        return ok({ ...bossProfile, store: { ...bossProfile.store, logoUrl: 'https://res.cloudinary.com/demo/logo.png' } })
      }),
    )
    const { user, onLogout, onUserUpdated } = setup()
    const BOSS: AuthUser = { ...CUS, role: 'BOSS', customerId: null, customerCode: null, store: { id: 's1', code: 'CH001', name: 'Điểm Hẹn' } }
    render(<ProfilePage user={BOSS} onLogout={onLogout} onUserUpdated={onUserUpdated} />)
    const sec = await screen.findByRole('region', { name: 'Logo quán' })
    expect(sec).toHaveTextContent('Logo của Điểm Hẹn, hiện trên giao diện khách hàng')
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' })
    await user.upload(within(sec).getByLabelText('Tải logo quán lên'), png)
    expect(await within(sec).findByRole('alert')).toHaveTextContent('Tệp không phải ảnh JPG, PNG hoặc WEBP')
    await user.upload(within(sec).getByLabelText('Tải logo quán lên'), png)
    expect(await screen.findByText('Đã cập nhật logo quán.')).toBeInTheDocument()
    expect(within(sec).getByRole('img', { name: 'Logo quán' })).toHaveAttribute('src', 'https://res.cloudinary.com/demo/logo.png')
    expect(within(sec).getByRole('button', { name: 'Gỡ logo quán' })).toBeInTheDocument()
    expect(onUserUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ store: expect.objectContaining({ logoUrl: 'https://res.cloudinary.com/demo/logo.png' }) }))
  })

  it('góc trái phía khách: logo quán đang chọn, tên quán trong nhãn ảnh (quán đổi tên / logo là thấy ngay)', async () => {
    server.use(
      http.get('/api/v1/me/profile', () => ok(base)),
      http.get('/api/v1/me/stores', () =>
        ok([{ id: 's1', code: 'CH001', name: 'Điểm Hẹn Center', address: null, phone: null, logoUrl: 'https://res.cloudinary.com/demo/logo.png', isMember: true, isCurrent: true, membership: null }]),
      ),
    )
    const { onLogout, onUserUpdated } = setup()
    render(<ProfilePage user={CUS} onLogout={onLogout} onUserUpdated={onUserUpdated} />)
    const header = screen.getByRole('banner')
    expect(await within(header).findByRole('img', { name: 'Logo Điểm Hẹn Center' })).toHaveAttribute('src', 'https://res.cloudinary.com/demo/logo.png')
  })

  it('góc trái phía quán: tên + logo quán của chủ quán; đổi logo xong cập nhật ngay', async () => {
    const bossProfile = { ...base, role: 'BOSS', customer: null, staff: { employeeCode: 'NV-0001', position: 'Chủ quán' }, store: { id: 's1', code: 'CH001', name: 'Điểm Hẹn Center', address: null, phone: null, logoUrl: null } }
    let logo: string | null = null
    server.use(
      http.get('/api/v1/me/profile', () => ok({ ...bossProfile, store: { ...bossProfile.store, logoUrl: logo } })),
      http.put('/api/v1/me/store/logo', () => {
        logo = 'https://res.cloudinary.com/demo/new-logo.png'
        return ok({ ...bossProfile, store: { ...bossProfile.store, logoUrl: logo } })
      }),
    )
    const { user, onLogout, onUserUpdated } = setup()
    const BOSS: AuthUser = { ...CUS, role: 'BOSS', customerId: null, customerCode: null, store: { id: 's1', code: 'CH001', name: 'Tên cũ' } }
    render(<ProfilePage user={BOSS} onLogout={onLogout} onUserUpdated={onUserUpdated} />)
    const side = screen.getAllByRole('complementary', { name: 'Menu quản trị' })[0]
    expect(await within(side).findByText('Điểm Hẹn Center')).toBeInTheDocument()
    expect(within(side).queryByRole('img')).toBeNull()
    const sec = await screen.findByRole('region', { name: 'Logo quán' })
    await user.upload(within(sec).getByLabelText('Tải logo quán lên'), new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' }))
    expect(await within(side).findByRole('img', { name: 'Logo Điểm Hẹn Center' })).toHaveAttribute('src', 'https://res.cloudinary.com/demo/new-logo.png')
  })

  it('chủ quán sửa tên / địa chỉ / SĐT quán → góc trái cập nhật ngay; tên quá ngắn báo lỗi không gửi; lỗi SĐT từ server', async () => {
    let st = { name: 'Điểm Hẹn', address: null as string | null, phone: null as string | null }
    let body: unknown = null
    const prof = () => ({ ...base, role: 'BOSS', customer: null, staff: { employeeCode: 'NV-0001', position: 'Chủ quán' }, store: { id: 's1', code: 'CH001', ...st, logoUrl: null } })
    server.use(
      http.get('/api/v1/me/profile', () => ok(prof())),
      http.patch('/api/v1/me/store', async ({ request }) => {
        body = await request.json()
        const b = body as typeof st
        if (b.phone === '123') return fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'body.phone', message: 'Số điện thoại quán không hợp lệ' }])
        st = { name: b.name, address: b.address, phone: b.phone === '028 3822 1234' ? '02838221234' : b.phone }
        return ok(prof(), { changed: true })
      }),
    )
    const { user, onLogout, onUserUpdated } = setup()
    render(<ProfilePage user={{ ...CUS, role: 'BOSS', customerId: null, customerCode: null, store: { id: 's1', code: 'CH001', name: 'Điểm Hẹn' } }} onLogout={onLogout} onUserUpdated={onUserUpdated} />)
    const sec = await screen.findByRole('region', { name: 'Thông tin quán' })
    const input = within(sec).getByLabelText(/Tên quán/)
    await user.clear(input)
    await user.type(input, 'A')
    await user.click(within(sec).getByRole('button', { name: 'Lưu thông tin quán' }))
    expect(within(sec).getByRole('alert')).toHaveTextContent('Tên quán tối thiểu 2 ký tự')
    expect(body).toBeNull()
    await user.clear(input)
    await user.type(input, 'Điểm Hẹn Center')
    await user.type(within(sec).getByLabelText('Địa chỉ quán'), '12 Lê Lợi, Q.1')
    await user.type(within(sec).getByLabelText('Số điện thoại quán'), '123')
    await user.click(within(sec).getByRole('button', { name: 'Lưu thông tin quán' }))
    expect(await within(sec).findByRole('alert')).toHaveTextContent('Số điện thoại quán không hợp lệ')
    const phoneInput = within(sec).getByLabelText('Số điện thoại quán')
    await user.clear(phoneInput)
    await user.type(phoneInput, '028 3822 1234')
    await user.click(within(sec).getByRole('button', { name: 'Lưu thông tin quán' }))
    expect(await screen.findByText('Đã lưu thông tin quán.')).toBeInTheDocument()
    expect(body).toEqual({ name: 'Điểm Hẹn Center', address: '12 Lê Lợi, Q.1', phone: '028 3822 1234' })
    expect(within(screen.getByRole('region', { name: 'Thông tin quán' })).getByLabelText('Số điện thoại quán')).toHaveValue('02838221234')
    const side = screen.getAllByRole('complementary', { name: 'Menu quản trị' })[0]
    expect(await within(side).findByText('Điểm Hẹn Center')).toBeInTheDocument()
    expect(onUserUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ store: expect.objectContaining({ name: 'Điểm Hẹn Center' }) }))
  })
})
