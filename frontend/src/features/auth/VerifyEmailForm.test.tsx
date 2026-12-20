import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, delay } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import VerifyEmailForm from './VerifyEmailForm'

const VERIFY = '/api/v1/auth/verify-email'
const RESEND = '/api/v1/auth/resend-code'
const EMAIL = 'nguyenvana@gmail.com'

// components.examples.AuthTokens trong docs-api/auth.yaml
const tokens = {
  tokenType: 'Bearer',
  accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  expiresIn: 7200,
  refreshToken: '6740a1f2c3b4d5e6f7a8b9c1.Qm9vdGhlIHJhbmRvbSBzZWNyZXQgdG9rZW4',
  refreshExpiresAt: '2026-12-19T08:30:00.000Z',
  user: {
    id: '6740a1f2c3b4d5e6f7a8b9c0',
    email: EMAIL,
    fullName: 'Nguyễn Văn A',
    phone: '0912345678',
    role: 'CUSTOMER',
    customerId: '6740a1f2c3b4d5e6f7a8b9c2',
    customerCode: 'KH000001',
  },
}
const ok = () => HttpResponse.json({ success: true, data: tokens })
const fail = (status: number, code: string, message: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message, ...(details ? { details } : {}) } }, { status })

const SUBMIT = 'Xác minh tài khoản'
const RESEND_NOW = 'Gửi lại mã'

function setup(props: Partial<Parameters<typeof VerifyEmailForm>[0]> = {}) {
  const user = userEvent.setup()
  render(<VerifyEmailForm email={EMAIL} {...props} />)
  const digit = (n: number) => screen.getByLabelText(`Chữ số ${n}`) as HTMLInputElement
  const values = () => [1, 2, 3, 4, 5, 6].map((n) => digit(n).value).join('')
  const enter = async (code = '482913') => {
    await user.click(digit(1))
    await user.keyboard(code)
  }
  // Không có nút Xác minh: nhập đủ 6 số là tự gửi
  const submit = enter
  return { user, digit, values, enter, submit }
}

describe('VerifyEmailForm (POST /auth/verify-email + /auth/resend-code, UC-01)', () => {
  it('hiển thị đúng nội dung theo Stitch, "Gửi lại mã" khoá 60 giây (đếm ngược 60s)', () => {
    setup()
    expect(screen.getByRole('heading', { level: 1, name: 'Xác minh Email' })).toBeInTheDocument()
    expect(screen.getByText(/Mã xác minh gồm 6 chữ số đã được gửi đến địa chỉ Gmail/)).toBeInTheDocument()
    expect(screen.getByText(EMAIL)).toBeInTheDocument() // hiện đủ email (khách vừa nhập)
    expect(within(screen.getByRole('group', { name: 'Nhập 6 chữ số mã OTP' })).getAllByRole('textbox')).toHaveLength(6)
    expect(screen.getByLabelText('Chữ số 1')).toHaveFocus()
    expect(screen.getByRole('button', { name: RESEND_NOW })).toBeDisabled()
    expect(screen.getByText('(60s)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Quay lại Đăng nhập' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('gõ từng số tự nhảy ô; Backspace ở ô trống lùi về ô trước', async () => {
    const { user, digit, values, enter } = setup()
    await enter('482')
    expect(values()).toBe('482')
    expect(digit(4)).toHaveFocus()
    await user.keyboard('{Backspace}')
    expect(values()).toBe('48')
    expect(digit(3)).toHaveFocus()
  })

  it('dán cả mã 6 số vào ô đầu thì điền đủ 6 ô', async () => {
    server.use(http.post(VERIFY, async () => { await delay(50); return ok() }))
    const { user, digit, values } = setup()
    await user.click(digit(1))
    await user.paste('48 29 13')
    expect(values()).toBe('482913')
  })

  it('200: gửi {email, code}, lưu token, gọi onVerified(user)', async () => {
    let sent: unknown
    server.use(
      http.post(VERIFY, async ({ request }) => {
        sent = await request.json()
        return ok()
      }),
    )
    const onVerified = vi.fn()
    const { submit } = setup({ onVerified })
    await submit()
    await vi.waitFor(() => expect(onVerified).toHaveBeenCalledWith(tokens.user))
    expect(sent).toEqual({ email: EMAIL, code: '482913' })
    expect(localStorage.getItem('accessToken')).toBe(tokens.accessToken)
    expect(localStorage.getItem('refreshToken')).toBe(tokens.refreshToken)
  })

  it('nhập đủ 6 số là tự gửi; đúng mã → 6 ô gộp thành dấu ✓ rồi mới gọi onVerified', async () => {
    server.use(http.post(VERIFY, ok))
    const onVerified = vi.fn()
    const { enter } = setup({ onVerified })
    await enter('482913')
    const group = screen.getByRole('group', { name: 'Nhập 6 chữ số mã OTP' })
    await vi.waitFor(() => expect(group).toHaveClass('is-merge'))
    expect(screen.getByText('Xác minh thành công')).toBeInTheDocument()
    expect(onVerified).not.toHaveBeenCalled() // chờ hiệu ứng xong
    await vi.waitFor(() => expect(onVerified).toHaveBeenCalledWith(tokens.user))
  })

  it('chưa đủ 6 số: chưa gọi API, không có nút Xác minh', async () => {
    const spy = vi.fn()
    server.use(http.post(VERIFY, () => { spy(); return ok() }))
    const { submit } = setup()
    await submit('48291')
    expect(spy).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: SUBMIT })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('400 mã sai: báo số lần thử còn lại và xoá các ô', async () => {
    server.use(
      http.post(VERIFY, () =>
        fail(400, 'VALIDATION_ERROR', 'Mã xác thực không đúng, còn 4 lần thử', [
          { field: 'body.code', message: 'Mã xác thực không đúng, còn 4 lần thử', remainingAttempts: 4 },
        ]),
      ),
    )
    const { submit, values, digit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('còn 4 lần thử')
    // Mã sai: hàng ô chuyển trạng thái lỗi (rung, viền đỏ) rồi tự xoá, con trỏ về ô đầu
    expect(screen.getByRole('group', { name: 'Nhập 6 chữ số mã OTP' })).toHaveClass('is-err')
    await vi.waitFor(() => expect(values()).toBe(''))
    expect(screen.getByRole('group', { name: 'Nhập 6 chữ số mã OTP' })).not.toHaveClass('is-err')
    expect(digit(1)).toHaveFocus()
  })

  it('400 mã hết hạn: nút "Gửi lại mã" bấm được luôn', async () => {
    server.use(
      http.post(VERIFY, () =>
        fail(400, 'VALIDATION_ERROR', 'Mã xác thực đã hết hạn hoặc không tồn tại, vui lòng yêu cầu mã mới', [
          { field: 'body.code', message: 'Mã xác thực đã hết hạn hoặc không tồn tại, vui lòng yêu cầu mã mới' },
        ]),
      ),
    )
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('đã hết hạn')
    expect(screen.getByRole('button', { name: RESEND_NOW })).toBeEnabled()
  })

  it('429 sai quá 5 lần: yêu cầu mã mới, nút "Gửi lại mã" bấm được luôn', async () => {
    server.use(http.post(VERIFY, () => fail(429, 'RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần, vui lòng yêu cầu mã mới')))
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('sai quá 5 lần')
    expect(screen.getByRole('button', { name: RESEND_NOW })).toBeEnabled()
  })

  it('409 INVALID_STATE: email đã xác thực → nút Đăng nhập gọi onLogin', async () => {
    server.use(http.post(VERIFY, () => fail(409, 'INVALID_STATE', 'Email đã được xác thực, vui lòng đăng nhập')))
    const onLogin = vi.fn()
    const { user, submit } = setup({ onLogin })
    await submit()
    const alert = await screen.findByRole('alert')
    await user.click(within(alert).getByRole('button', { name: 'Đăng nhập' }))
    expect(onLogin).toHaveBeenCalled()
  })

  it('409 DUPLICATE PHONE_TAKEN: báo SĐT vừa bị dùng', async () => {
    server.use(
      http.post(VERIFY, () => fail(409, 'DUPLICATE', 'Số điện thoại đã được sử dụng', [{ field: 'body.phone', reason: 'PHONE_TAKEN' }])),
    )
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Số điện thoại vừa được một tài khoản khác sử dụng')
  })

  it('đang xác minh: gõ thêm không gửi lần 2', async () => {
    let calls = 0
    server.use(
      http.post(VERIFY, async () => {
        calls++
        await delay(50)
        return ok()
      }),
    )
    const onVerified = vi.fn()
    const { user, submit } = setup({ onVerified })
    await submit()
    expect(screen.getByRole('status')).toHaveTextContent('Đang xác minh...')
    await user.keyboard('1')
    await vi.waitFor(() => expect(onVerified).toHaveBeenCalled())
    expect(calls).toBe(1)
  })

  it('Gửi lại mã 200: gửi {email}, báo đã gửi, khoá lại 60s', async () => {
    let sent: unknown
    server.use(
      http.post(RESEND, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: { message: 'Nếu email đang chờ xác thực, mã mới đã được gửi' } })
      }),
    )
    const { user } = setup({ initialCooldown: 0 })
    await user.click(screen.getByRole('button', { name: RESEND_NOW }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã gửi mã mới')
    expect(sent).toEqual({ email: EMAIL })
    expect(screen.getByText('(60s)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: RESEND_NOW })).toBeDisabled()
  })

  it('Gửi lại mã 429: đếm ngược theo retryAfter (42s)', async () => {
    server.use(
      http.post(RESEND, () => fail(429, 'RATE_LIMITED', 'Vui lòng đợi 42 giây trước khi yêu cầu mã mới', [{ retryAfter: 42 }])),
    )
    const { user } = setup({ initialCooldown: 0 })
    await user.click(screen.getByRole('button', { name: RESEND_NOW }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Vui lòng đợi 42 giây')
    expect(screen.getByText('(42s)')).toBeInTheDocument()
  })

  it('"Quay lại Đăng nhập" gọi onLogin', async () => {
    const onLogin = vi.fn()
    const { user } = setup({ onLogin })
    await user.click(screen.getByRole('button', { name: 'Quay lại Đăng nhập' }))
    expect(onLogin).toHaveBeenCalled()
  })

  it('banner lỗi đóng được bằng nút ×', async () => {
    server.use(
      http.post(VERIFY, () =>
        fail(400, 'VALIDATION_ERROR', 'Mã xác thực không đúng, còn 4 lần thử', [
          { field: 'body.code', message: 'x', remainingAttempts: 4 },
        ]),
      ),
    )
    const { user, submit } = setup()
    await submit()
    await user.click(await screen.findByRole('button', { name: 'Đóng thông báo' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
