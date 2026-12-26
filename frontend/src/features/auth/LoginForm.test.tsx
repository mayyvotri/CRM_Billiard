import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, delay } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_CLIENT_ID, mockGoogle, resetGoogle } from '../../test/google'
import { server } from '../../test/setup'
import LoginForm, { PhoneRequiredForm } from './LoginForm'

const URL = '/api/v1/auth/login'
const GOOGLE_URL = '/api/v1/auth/google'

// Lấy nguyên components.examples.AuthTokens trong docs-api/auth.yaml
const tokens = {
  tokenType: 'Bearer',
  accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  expiresIn: 7200,
  refreshToken: '6740a1f2c3b4d5e6f7a8b9c1.Qm9vdGhlIHJhbmRvbSBzZWNyZXQgdG9rZW4',
  refreshExpiresAt: '2026-12-19T08:30:00.000Z',
  user: {
    id: '6740a1f2c3b4d5e6f7a8b9c0',
    email: 'nguyenvana@gmail.com',
    fullName: 'Nguyễn Văn A',
    phone: '0912345678',
    role: 'CUSTOMER',
    customerId: '6740a1f2c3b4d5e6f7a8b9c2',
    customerCode: 'KH000001',
  },
}

const ok = () => HttpResponse.json({ success: true, data: tokens }, { status: 200 })
const fail = (status: number, code: string, message: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message, ...(details ? { details } : {}) } }, { status })

function setup(props: Parameters<typeof LoginForm>[0] = {}) {
  const user = userEvent.setup()
  render(<LoginForm {...props} />)
  const submit = async (email = 'nguyenvana@gmail.com', password = 'Matkhau1!') => {
    if (email) await user.type(screen.getByLabelText('Số điện thoại hoặc Email'), email)
    if (password) await user.type(screen.getByLabelText('Mật khẩu'), password)
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }))
  }
  return { user, submit }
}

afterEach(resetGoogle)

describe('LoginForm (POST /auth/login, UC-02)', () => {
  it('hiển thị đúng nội dung theo Stitch (mặt trước thẻ lật)', () => {
    setup()
    expect(screen.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Số điện thoại hoặc Gmail')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Nhập mật khẩu')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Ghi nhớ đăng nhập' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Quên mật khẩu?' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Đăng ký ngay' })).toBeInTheDocument()
    expect(screen.getByText('hoặc tiếp tục với')).toBeInTheDocument()
    // Mặt sau (Đăng ký) chưa hiện; không có banner mẫu của thiết kế
    expect(screen.queryByRole('heading', { name: 'Đăng ký hội viên' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByText(/Kích hoạt ngay/)).not.toBeInTheDocument()
  })

  it('200: gửi đúng body, lưu token vào localStorage khi ghi nhớ, gọi onSuccess(user)', async () => {
    let sent: unknown
    let auth: string | null = 'chưa đọc'
    server.use(
      http.post(URL, async ({ request }) => {
        sent = await request.json()
        auth = request.headers.get('Authorization')
        return ok()
      }),
    )
    const onSuccess = vi.fn()
    const { submit } = setup({ onSuccess })
    await submit('  nguyenvana@gmail.com ', 'Matkhau1!')

    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledWith(tokens.user))
    expect(sent).toEqual({ email: 'nguyenvana@gmail.com', password: 'Matkhau1!' }) // không gửi "remember"
    expect(auth).toBeNull() // login không gắn Bearer
    expect(localStorage.getItem('accessToken')).toBe(tokens.accessToken)
    expect(localStorage.getItem('refreshToken')).toBe(tokens.refreshToken)
    expect(sessionStorage.getItem('accessToken')).toBeNull()
  })

  it('200 + bỏ tích "Ghi nhớ": lưu token vào sessionStorage', async () => {
    server.use(http.post(URL, ok))
    const onSuccess = vi.fn()
    const { user, submit } = setup({ onSuccess })
    await user.click(screen.getByRole('checkbox', { name: 'Ghi nhớ đăng nhập' }))
    await submit()

    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalled())
    expect(sessionStorage.getItem('accessToken')).toBe(tokens.accessToken)
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('validate phía client: không gọi API khi thiếu/sai dữ liệu', async () => {
    const spy = vi.fn()
    server.use(http.post(URL, () => { spy(); return ok() }))
    const { user, submit } = setup()

    await submit('', '')
    expect(screen.getByText('Vui lòng nhập số điện thoại hoặc email.')).toBeInTheDocument()
    expect(screen.getByText('Vui lòng nhập mật khẩu.')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Số điện thoại hoặc Email'), 'sai-email')
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }))
    expect(screen.getByText('Số điện thoại hoặc email không hợp lệ.')).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()
  })

  it('400 VALIDATION_ERROR: hiện lỗi dưới đúng ô theo details[].field', async () => {
    server.use(
      http.post(URL, () =>
        fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'body.email', message: 'Email không đúng định dạng' }]),
      ),
    )
    const { submit } = setup()
    await submit()
    expect(await screen.findByText('Email không đúng định dạng')).toBeInTheDocument()
    expect(screen.getByLabelText('Số điện thoại hoặc Email')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('Thông tin chưa hợp lệ')
  })

  it('401 UNAUTHENTICATED: báo sai email hoặc mật khẩu, không lưu token', async () => {
    server.use(http.post(URL, () => fail(401, 'UNAUTHENTICATED', 'Email hoặc mật khẩu không đúng')))
    const onSuccess = vi.fn()
    const { submit } = setup({ onSuccess })
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Số điện thoại / email hoặc mật khẩu không đúng. Vui lòng kiểm tra lại.')
    expect(onSuccess).not.toHaveBeenCalled()
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('409 INVALID_STATE EMAIL_NOT_VERIFIED: báo chưa xác thực và gọi onNeedVerify(email)', async () => {
    server.use(
      http.post(URL, () =>
        fail(409, 'INVALID_STATE', 'Email chưa được xác thực', [
          { reason: 'EMAIL_NOT_VERIFIED', message: 'Vui lòng nhập mã xác thực đã gửi tới email' },
        ]),
      ),
    )
    const onNeedVerify = vi.fn()
    const { submit } = setup({ onNeedVerify })
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Email chưa được xác thực')
    expect(onNeedVerify).toHaveBeenCalledWith('nguyenvana@gmail.com')
  })

  it('423 ACCOUNT_LOCKED TOO_MANY_FAILED_LOGINS: banner vàng đếm ngược mm:ss tới lockedUntil', async () => {
    const lockedUntil = new Date(Date.now() + 867_500).toISOString() // còn ~14 phút 28 giây
    server.use(
      http.post(URL, () =>
        fail(423, 'ACCOUNT_LOCKED', 'Sai mật khẩu 5 lần, tài khoản tạm khoá 15 phút', [
          { reason: 'TOO_MANY_FAILED_LOGINS', lockedUntil },
        ]),
      ),
    )
    const { submit } = setup()
    await submit()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Tài khoản tạm khóa 15 phút do nhập sai 5 lần liên tiếp')
    expect(alert).toHaveTextContent('Thời gian mở khóa còn lại: 14:28')
  })

  it('423 TOO_MANY_FAILED_LOGINS nhưng lockedUntil đã qua: báo chung, không đếm ngược', async () => {
    server.use(
      http.post(URL, () =>
        fail(423, 'ACCOUNT_LOCKED', 'Tạm khoá', [{ reason: 'TOO_MANY_FAILED_LOGINS', lockedUntil: '2020-01-01T00:00:00.000Z' }]),
      ),
    )
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Tài khoản đang tạm khóa, vui lòng thử lại sau')
  })

  it('423 ACCOUNT_LOCKED ACCOUNT_DISABLED: hướng dẫn liên hệ quản lý', async () => {
    server.use(
      http.post(URL, () =>
        fail(423, 'ACCOUNT_LOCKED', 'Tài khoản đã bị khoá, vui lòng liên hệ quản lý', [{ reason: 'ACCOUNT_DISABLED' }]),
      ),
    )
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Tài khoản đã bị khoá, vui lòng liên hệ quán.')
  })

  it.each([
    ['500 INTERNAL_ERROR', () => fail(500, 'INTERNAL_ERROR', 'Lỗi hệ thống'), 'Có lỗi xảy ra'],
    ['mất mạng', () => HttpResponse.error(), 'Không kết nối được máy chủ'],
  ])('%s: hiện thông báo chung', async (_name, resolver, text) => {
    server.use(http.post(URL, resolver))
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
  })

  it('khoá nút khi đang gửi (chống bấm 2 lần)', async () => {
    let calls = 0
    server.use(
      http.post(URL, async () => {
        calls++
        await delay(50)
        return ok()
      }),
    )
    const onSuccess = vi.fn()
    const { user, submit } = setup({ onSuccess })
    await submit()
    const busy = screen.getByRole('button', { name: 'Đang đăng nhập...' })
    expect(busy).toBeDisabled()
    await user.click(busy)
    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalled())
    expect(calls).toBe(1)
  })

  it('nút mắt ẩn/hiện mật khẩu', async () => {
    const { user } = setup()
    const input = screen.getByLabelText('Mật khẩu')
    expect(input).toHaveAttribute('type', 'password')
    await user.click(screen.getByRole('button', { name: 'Hiện mật khẩu' }))
    expect(input).toHaveAttribute('type', 'text')
    await user.click(screen.getByRole('button', { name: 'Ẩn mật khẩu' }))
    expect(input).toHaveAttribute('type', 'password')
  })

  it('"Quên mật khẩu?" gọi callback; "Đăng ký ngay" lật sang mặt Đăng ký, "Đăng nhập" lật lại', async () => {
    const onForgotPassword = vi.fn()
    const { user } = setup({ onForgotPassword })
    await user.click(screen.getByRole('button', { name: 'Quên mật khẩu?' }))
    expect(onForgotPassword).toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Đăng ký ngay' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Đăng ký hội viên' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Đăng nhập' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Xác nhận mật khẩu')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeInTheDocument()
  })

  it('initialMode="register": mở sẵn mặt Đăng ký', () => {
    render(<LoginForm initialMode="register" />)
    expect(screen.getByRole('heading', { level: 1, name: 'Đăng ký hội viên' })).toBeInTheDocument()
  })

  it('banner lỗi đóng được bằng nút ×', async () => {
    server.use(http.post(URL, () => fail(401, 'UNAUTHENTICATED', 'Email hoặc mật khẩu không đúng')))
    const { user, submit } = setup()
    await submit()
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Đóng thông báo' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

// M32: đổi mật khẩu tạm lần đầu (POST /auth/change-temp-password) & 2FA Boss (POST /auth/login/2fa)
describe('LoginForm – mật khẩu tạm & đăng nhập 2 lớp (M32)', () => {
  const CHANGE_URL = '/api/v1/auth/change-temp-password'
  const TWO_FA_URL = '/api/v1/auth/login/2fa'
  const needChange = () => fail(409, 'INVALID_STATE', 'x', [{ reason: 'PASSWORD_CHANGE_REQUIRED', tempPasswordExpiresAt: '2026-11-24T08:30:00.000Z' }])
  const need2fa = () => fail(409, 'INVALID_STATE', 'x', [{ reason: 'TWO_FACTOR_REQUIRED', codeExpiresIn: 600 }])

  it('TC-M32-08: 409 PASSWORD_CHANGE_REQUIRED → form đổi mật khẩu; validate client; gửi đúng body rồi đăng nhập', async () => {
    let sent: unknown
    const spy = vi.fn()
    server.use(
      http.post(URL, needChange),
      http.post(CHANGE_URL, async ({ request }) => {
        spy()
        sent = await request.json()
        return ok()
      }),
    )
    const onSuccess = vi.fn()
    const { user, submit } = setup({ onSuccess })
    await submit('mai@diemhen.vn', 'Tam@12345')
    expect(await screen.findByRole('heading', { name: 'Đổi mật khẩu tạm' })).toBeInTheDocument()

    await user.type(screen.getByLabelText('Mật khẩu mới'), 'abc')
    await user.type(screen.getByLabelText('Nhập lại mật khẩu mới'), 'abd')
    await user.click(screen.getByRole('button', { name: 'Đổi mật khẩu & đăng nhập' }))
    expect(screen.getByText('Tối thiểu 8 ký tự')).toBeInTheDocument()
    expect(screen.getByText('Mật khẩu nhập lại không khớp.')).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()

    await user.clear(screen.getByLabelText('Mật khẩu mới'))
    await user.clear(screen.getByLabelText('Nhập lại mật khẩu mới'))
    await user.type(screen.getByLabelText('Mật khẩu mới'), 'Tam@12345')
    await user.type(screen.getByLabelText('Nhập lại mật khẩu mới'), 'Tam@12345')
    await user.click(screen.getByRole('button', { name: 'Đổi mật khẩu & đăng nhập' }))
    expect(screen.getByText('Mật khẩu mới phải khác mật khẩu tạm.')).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()

    await user.clear(screen.getByLabelText('Mật khẩu mới'))
    await user.clear(screen.getByLabelText('Nhập lại mật khẩu mới'))
    await user.type(screen.getByLabelText('Mật khẩu mới'), 'Moi@12345')
    await user.type(screen.getByLabelText('Nhập lại mật khẩu mới'), 'Moi@12345')
    await user.click(screen.getByRole('button', { name: 'Đổi mật khẩu & đăng nhập' }))
    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledWith(tokens.user))
    expect(sent).toEqual({ email: 'mai@diemhen.vn', currentPassword: 'Tam@12345', newPassword: 'Moi@12345' })
    expect(localStorage.getItem('accessToken')).toBe(tokens.accessToken)
  })

  it('nhân viên quét mã QR: thấy mã OTP, điền sẵn SĐT + mã → popup bắt đổi mật khẩu → gửi phone, không gửi email', async () => {
    const bodies: unknown[] = []
    server.use(
      http.post(URL, async ({ request }) => {
        bodies.push(await request.json())
        return needChange()
      }),
      http.post(CHANGE_URL, async ({ request }) => {
        bodies.push(await request.json())
        return ok()
      }),
    )
    const onSuccess = vi.fn()
    const { user } = setup({ onSuccess, invite: { phone: '0918234567', code: '482913', expiresAt: Date.now() + 600_000 } })
    expect(screen.getByRole('region', { name: 'Mã đăng nhập lần đầu' })).toHaveTextContent('482913')
    expect(screen.getByLabelText('Số điện thoại hoặc Email')).toHaveValue('0918234567')
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }))

    const popup = await screen.findByRole('dialog', { name: 'Đổi mật khẩu tạm' })
    expect(onSuccess).not.toHaveBeenCalled()
    await user.type(within(popup).getByLabelText('Mật khẩu mới'), 'Moi@12345')
    await user.type(within(popup).getByLabelText('Nhập lại mật khẩu mới'), 'Moi@12345')
    await user.click(within(popup).getByRole('button', { name: 'Đổi mật khẩu & đăng nhập' }))
    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledWith(tokens.user))
    expect(bodies).toEqual([
      { phone: '0918234567', password: '482913' },
      { phone: '0918234567', currentPassword: '482913', newPassword: 'Moi@12345' },
    ])
  })

  it('một số vừa là nhân viên vừa là khách, cùng mật khẩu → chọn tài khoản → gửi accountType', async () => {
    const bodies: unknown[] = []
    server.use(
      http.post(URL, async ({ request }) => {
        bodies.push(await request.json())
        return bodies.length === 1 ? fail(409, 'INVALID_STATE', 'x', [{ reason: 'CHOOSE_ACCOUNT', accountTypes: ['CUSTOMER', 'STAFF'] }]) : ok()
      }),
    )
    const onSuccess = vi.fn()
    const { user, submit } = setup({ onSuccess })
    await submit('0918234567', 'Khach@12345')
    await user.click(within(await screen.findByRole('dialog', { name: 'Chọn tài khoản' })).getByRole('button', { name: 'Khách hàng' }))
    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledWith(tokens.user))
    expect(bodies[1]).toEqual({ phone: '0918234567', password: 'Khach@12345', accountType: 'CUSTOMER' })
  })

  it('khách dùng mã tạm → popup có dòng đồng ý điều khoản', async () => {
    server.use(http.post(URL, () => fail(409, 'INVALID_STATE', 'x', [{ reason: 'PASSWORD_CHANGE_REQUIRED', role: 'CUSTOMER' }])))
    const { submit } = setup()
    await submit('0918234567', '482913')
    expect(await screen.findByText(/Đặt mật khẩu là bạn đồng ý/)).toBeInTheDocument()
  })

  it('mã QR quá 10 phút → báo nhờ quán tạo mã mới, không hiện mã', () => {
    setup({ invite: { phone: '0918234567', code: '482913', expiresAt: Date.now() - 1000 } })
    expect(screen.getByRole('alert')).toHaveTextContent('đã hết hạn')
    expect(screen.queryByText('482913')).not.toBeInTheDocument()
  })

  it('TC-M32-09: 423 TEMP_PASSWORD_EXPIRED → nhờ quản lý cấp lại', async () => {
    server.use(http.post(URL, () => fail(423, 'ACCOUNT_LOCKED', 'x', [{ reason: 'TEMP_PASSWORD_EXPIRED' }])))
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Mã đăng nhập (mật khẩu tạm) đã hết hạn. Vui lòng nhờ quán cấp lại.')
  })

  it('đổi mật khẩu tạm xong nhưng là Boss bật 2FA → chuyển sang ô nhập mã', async () => {
    server.use(http.post(URL, needChange), http.post(CHANGE_URL, need2fa))
    const { user, submit } = setup()
    await submit('boss@diemhen.vn', 'Tam@12345')
    await screen.findByRole('heading', { name: 'Đổi mật khẩu tạm' })
    await user.type(screen.getByLabelText('Mật khẩu mới'), 'Moi@12345')
    await user.type(screen.getByLabelText('Nhập lại mật khẩu mới'), 'Moi@12345')
    await user.click(screen.getByRole('button', { name: 'Đổi mật khẩu & đăng nhập' }))
    expect(await screen.findByRole('heading', { name: 'Nhập mã đăng nhập' })).toBeInTheDocument()
  })

  it('TC-M32-32: 409 TWO_FACTOR_REQUIRED → nhập mã 6 số; sai mã hiện lỗi; đúng mã → đăng nhập', async () => {
    let sent: unknown
    let n = 0
    server.use(
      http.post(URL, need2fa),
      http.post(TWO_FA_URL, async ({ request }) => {
        n += 1
        sent = await request.json()
        return n === 1
          ? fail(400, 'VALIDATION_ERROR', 'x', [{ field: 'body.code', message: 'Mã đăng nhập không đúng, còn 4 lần thử', remainingAttempts: 4 }])
          : ok()
      }),
    )
    const onSuccess = vi.fn()
    const { user, submit } = setup({ onSuccess })
    await submit('boss@diemhen.vn', 'Boss@1234')
    expect(await screen.findByRole('heading', { name: 'Nhập mã đăng nhập' })).toBeInTheDocument()
    expect(screen.getByText(/Mã 6 số đã được gửi tới boss@diemhen.vn/)).toBeInTheDocument()

    await user.type(screen.getByLabelText('Mã xác thực'), '12a3')
    await user.click(screen.getByRole('button', { name: 'Xác nhận' }))
    expect(screen.getByText('Mã xác thực gồm 6 chữ số.')).toBeInTheDocument()
    expect(n).toBe(0)

    await user.type(screen.getByLabelText('Mã xác thực'), '456')
    await user.click(screen.getByRole('button', { name: 'Xác nhận' }))
    expect(await screen.findByText('Mã đăng nhập không đúng, còn 4 lần thử')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Xác nhận' }))
    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledWith(tokens.user))
    expect(sent).toEqual({ email: 'boss@diemhen.vn', code: '123456' })
  })

  it('2FA: 429 RATE_LIMITED → quay lại đăng nhập kèm thông báo; "Quay lại đăng nhập" hoạt động', async () => {
    server.use(http.post(URL, need2fa), http.post(TWO_FA_URL, () => fail(429, 'RATE_LIMITED', 'x')))
    const { user, submit } = setup()
    await submit('boss@diemhen.vn', 'Boss@1234')
    await screen.findByRole('heading', { name: 'Nhập mã đăng nhập' })
    await user.type(screen.getByLabelText('Mã xác thực'), '123456')
    await user.click(screen.getByRole('button', { name: 'Xác nhận' }))
    expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Bạn đã nhập sai mã quá 5 lần')
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue('')

    await user.type(screen.getByLabelText('Mật khẩu'), 'Boss@1234')
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }))
    await screen.findByRole('heading', { name: 'Nhập mã đăng nhập' })
    await user.click(screen.getByRole('button', { name: 'Quay lại đăng nhập' }))
    expect(screen.getByRole('heading', { name: 'Đăng nhập' })).toBeInTheDocument()
  })
})

describe('LoginForm – nút Google (POST /auth/google, UC-03)', () => {
  it('chưa cấu hình VITE_GOOGLE_CLIENT_ID: không hiện nút Google', () => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '')
    setup()
    expect(screen.queryByTestId('google-button')).not.toBeInTheDocument()
  })

  it('khởi tạo Google Identity Services với đúng client_id, nút tiếng Việt', async () => {
    const google = mockGoogle()
    setup()
    await vi.waitFor(() => expect(google.renderButton).toHaveBeenCalled())
    expect(google.initialize.mock.calls[0][0].client_id).toBe(TEST_CLIENT_ID)
    expect(google.renderButton.mock.calls[0][1]).toMatchObject({ locale: 'vi', text: 'continue_with', theme: 'outline' })
    // Nút kính theo Stitch: chữ cố định, không lộ gợi ý tài khoản; nút Google thật phủ trong suốt lên trên
    const box = screen.getByTestId('google-button')
    expect(box).toHaveTextContent('Tiếp tục với Google')
    expect(within(box).getByRole('button', { name: 'Tiếp tục với Google' })).toBeInTheDocument()
  })

  it('200: gửi {credential}, lưu token theo "Ghi nhớ", gọi onSuccess(user)', async () => {
    const google = mockGoogle()
    let sent: unknown
    server.use(
      http.post(GOOGLE_URL, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: tokens, meta: { isNewUser: false } })
      }),
    )
    const onSuccess = vi.fn()
    setup({ onSuccess })
    await vi.waitFor(() => expect(google.initialize).toHaveBeenCalled())
    await google.fire('google-id-token')

    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledWith(tokens.user))
    expect(sent).toEqual({ credential: 'google-id-token' })
    expect(localStorage.getItem('accessToken')).toBe(tokens.accessToken)
  })

  it('200 isNewUser (email Google mới): vào thẳng hệ thống, không hỏi thêm SĐT; có dòng đồng ý điều khoản', async () => {
    const google = mockGoogle()
    let sent: unknown
    server.use(
      http.post(GOOGLE_URL, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: { ...tokens, user: { ...tokens.user, phone: null } }, meta: { isNewUser: true } })
      }),
    )
    const onSuccess = vi.fn()
    setup({ onSuccess })
    expect(screen.getByText(/Tiếp tục với Google là bạn đồng ý/)).toBeInTheDocument()
    await vi.waitFor(() => expect(google.initialize).toHaveBeenCalled())
    await google.fire('tok-new')
    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledWith({ ...tokens.user, phone: null }))
    expect(sent).toEqual({ credential: 'tok-new' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each([
    [401, 'UNAUTHENTICATED', 'GOOGLE_TOKEN_INVALID', 'Đăng nhập Google không thành công hoặc đã hết hạn'],
    [401, 'UNAUTHENTICATED', 'GOOGLE_EMAIL_NOT_VERIFIED', 'chưa xác minh email'],
    [409, 'DUPLICATE', 'EMAIL_TAKEN', 'Vui lòng đăng nhập bằng email và mật khẩu'],
    [409, 'DUPLICATE', 'GOOGLE_ACCOUNT_CONFLICT', 'đã liên kết với một tài khoản Google khác'],
    [423, 'ACCOUNT_LOCKED', 'ACCOUNT_DISABLED', 'Tài khoản đã bị khoá'],
  ])('%i %s %s: hiện banner lỗi', async (status, code, reason, text) => {
    const google = mockGoogle()
    server.use(http.post(GOOGLE_URL, () => fail(status, code, 'x', [{ reason }])))
    const onSuccess = vi.fn()
    setup({ onSuccess })
    await vi.waitFor(() => expect(google.initialize).toHaveBeenCalled())
    await google.fire('tok')
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(onSuccess).not.toHaveBeenCalled()
  })
})

describe('PhoneRequiredForm (POST /me/profile/phone): khách chưa có SĐT phải cập nhật trước khi vào app', () => {
  const PHONE_URL = '/api/v1/me/profile/phone'
  const noPhone = { ...tokens.user, phone: null }

  function setupPhone() {
    const user = userEvent.setup()
    const onDone = vi.fn()
    const onLogout = vi.fn()
    render(<PhoneRequiredForm user={noPhone as never} onDone={onDone} onLogout={onLogout} />)
    const type = async (v: string) => {
      await user.clear(screen.getByLabelText('Số điện thoại'))
      await user.type(screen.getByLabelText('Số điện thoại'), v)
      await user.click(screen.getByRole('button', { name: 'Tiếp tục' }))
    }
    return { user, onDone, onLogout, type }
  }

  it('SĐT sai định dạng: báo lỗi, không hiện popup, không gọi API', async () => {
    let called = false
    server.use(http.post(PHONE_URL, () => ((called = true), HttpResponse.json({}))))
    const { type } = setupPhone()
    await type('12345')
    expect(screen.getByText('Số điện thoại không hợp lệ.')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(called).toBe(false)
  })

  it('popup cảnh báo "Đây có phải số của bạn?" → Nhập lại thì đóng, không lưu; xác nhận thì lưu và vào app', async () => {
    let sent: unknown = null
    server.use(
      http.post(PHONE_URL, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: { phone: '0933222111' } })
      }),
    )
    const { user, type, onDone } = setupPhone()
    await type('+84 933 222 111')
    const dlg = screen.getByRole('alertdialog', { name: 'Đây có phải số điện thoại của bạn?' })
    expect(dlg).toHaveTextContent('0933222111')
    expect(dlg).toHaveTextContent('tài khoản tích điểm')
    await user.click(within(dlg).getByRole('button', { name: 'Nhập lại' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(sent).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Tiếp tục' }))
    await user.click(screen.getByRole('button', { name: 'Đúng, số của tôi' }))
    expect(sent).toEqual({ phone: '0933222111' })
    expect(onDone).toHaveBeenCalledWith({ ...noPhone, phone: '0933222111' })
  })

  it('409 PHONE_TAKEN: báo trùng số tích điểm, ở lại màn để nhập số khác', async () => {
    server.use(http.post(PHONE_URL, () => fail(409, 'DUPLICATE', 'trùng', [{ field: 'body.phone', reason: 'PHONE_TAKEN' }])))
    const { user, type, onDone } = setupPhone()
    await type('0912345678')
    await user.click(screen.getByRole('button', { name: 'Đúng, số của tôi' }))
    expect(await screen.findByText(/đã được dùng cho tài khoản tích điểm khác/)).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('nút Đăng xuất', async () => {
    const { user, onLogout } = setupPhone()
    await user.click(screen.getByRole('button', { name: 'Đăng xuất' }))
    expect(onLogout).toHaveBeenCalled()
  })
})
