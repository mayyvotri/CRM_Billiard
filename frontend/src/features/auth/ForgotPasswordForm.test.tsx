import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, delay } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import ForgotPasswordForm from './ForgotPasswordForm'

const FORGOT = '/api/v1/auth/forgot-password'
const RESET = '/api/v1/auth/reset-password'
const VERIFY_CODE = '/api/v1/auth/verify-reset-code'
const EMAIL = 'nguyenvana@gmail.com'

// Ví dụ trong docs-api/auth.yaml
const sentBody = (resendAfter = 60) => ({
  success: true,
  data: { message: 'Nếu email đã đăng ký, mã đặt lại mật khẩu đã được gửi', codeExpiresIn: 600, resendAfter },
})
const codeOk = () => HttpResponse.json({ success: true, data: { message: 'Mã xác minh hợp lệ, vui lòng đặt mật khẩu mới' } })
const resetOk = () => HttpResponse.json({ success: true, data: { message: 'Đặt lại mật khẩu thành công, vui lòng đăng nhập lại' } })
const fail = (status: number, code: string, message: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message, ...(details ? { details } : {}) } }, { status })

const SEND = 'Gửi mã xác minh'
const SUBMIT_RESET = 'Đổi mật khẩu'
const RESEND = 'Gửi lại mã'

function setup(props: Parameters<typeof ForgotPasswordForm>[0] = {}) {
  const user = userEvent.setup()
  render(<ForgotPasswordForm {...props} />)
  const requestCode = async (email = '  NguyenVanA@gmail.com ') => {
    if (email) await user.type(screen.getByLabelText('Địa chỉ Email'), email)
    await user.click(screen.getByRole('button', { name: SEND }))
  }
  const otpValues = () => [1, 2, 3, 4, 5, 6].map((n) => (screen.getByLabelText(`Chữ số ${n}`) as HTMLInputElement).value).join('')
  const enterCode = async (code = '482913') => {
    await user.click(screen.getByLabelText('Chữ số 1'))
    await user.keyboard(code)
  }
  const fillPassword = async (password = 'Matkhaumoi2@', confirm = password) => {
    if (password) await user.type(screen.getByLabelText('Mật khẩu mới'), password)
    if (confirm) await user.type(screen.getByLabelText('Xác nhận mật khẩu mới'), confirm)
    await user.click(screen.getByRole('button', { name: SUBMIT_RESET }))
  }
  return { user, requestCode, enterCode, fillPassword, otpValues }
}

// Đi tới bước 2 (trang nhập mã)
async function atCodeStep(resendAfter = 60, props: Parameters<typeof ForgotPasswordForm>[0] = {}) {
  server.use(http.post(FORGOT, () => HttpResponse.json(sentBody(resendAfter))))
  const ctx = setup(props)
  await ctx.requestCode()
  await screen.findByRole('heading', { name: 'Nhập mã xác minh' })
  return ctx
}

// Đi tới bước 3 (mã đúng → trang mật khẩu mới)
async function atPasswordStep(props: Parameters<typeof ForgotPasswordForm>[0] = {}) {
  const ctx = await atCodeStep(60, props)
  server.use(http.post(VERIFY_CODE, codeOk))
  await ctx.enterCode()
  await screen.findByRole('heading', { name: 'Đặt mật khẩu mới' })
  return ctx
}

describe('ForgotPasswordForm – bước 1 (POST /auth/forgot-password, UC-06)', () => {
  it('hiển thị đúng nội dung theo Stitch: tiêu đề, ô Gmail, nút gửi mã, quay lại đăng nhập', () => {
    setup()
    expect(screen.getByRole('heading', { level: 1, name: 'Quên mật khẩu' })).toBeInTheDocument()
    expect(screen.getByText('Nhập địa chỉ Gmail đã đăng ký để nhận mã xác minh đặt lại mật khẩu.')).toBeInTheDocument()
    expect(screen.getByLabelText('Địa chỉ Email')).toHaveAttribute('placeholder', 'Nhập Gmail')
    expect(screen.getByLabelText('Địa chỉ Email')).toHaveFocus()
    expect(screen.getByRole('button', { name: SEND })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Quay lại Đăng nhập' })).toBeInTheDocument()
  })

  it('validate email phía client: không gọi API', async () => {
    const spy = vi.fn()
    server.use(http.post(FORGOT, () => { spy(); return HttpResponse.json(sentBody()) }))
    const { requestCode, user } = setup()
    await requestCode('')
    expect(screen.getByText('Vui lòng nhập Gmail.')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Địa chỉ Email'), 'abc@')
    await user.click(screen.getByRole('button', { name: SEND }))
    expect(screen.getByText('Email không hợp lệ.')).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()
  })

  it('200: gửi email đã chuẩn hoá, sang trang nhập mã, hiện email + khoá "Gửi lại mã" 60s', async () => {
    let sent: unknown
    server.use(
      http.post(FORGOT, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json(sentBody())
      }),
    )
    const { requestCode } = setup()
    await requestCode()
    expect(await screen.findByRole('heading', { name: 'Nhập mã xác minh' })).toBeInTheDocument()
    expect(sent).toEqual({ email: EMAIL })
    expect(screen.getByText(EMAIL)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('mã đặt lại mật khẩu đã được gửi')
    expect(screen.getByRole('button', { name: RESEND })).toBeDisabled()
    expect(screen.getByText('(60s)')).toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: 'Nhập 6 chữ số mã xác minh' })).getAllByRole('textbox')).toHaveLength(6)
  })

  it('khoá nút khi đang gửi mã', async () => {
    server.use(http.post(FORGOT, async () => { await delay(50); return HttpResponse.json(sentBody()) }))
    const { requestCode } = setup()
    await requestCode()
    expect(screen.getByRole('button', { name: 'Đang gửi mã...' })).toBeDisabled()
    await screen.findByRole('heading', { name: 'Nhập mã xác minh' })
  })

  it('500 INTERNAL_ERROR: báo không gửi được email', async () => {
    server.use(http.post(FORGOT, () => fail(500, 'INTERNAL_ERROR', 'x')))
    const { requestCode } = setup()
    await requestCode()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không gửi được email đặt lại mật khẩu')
  })

  it('"Quay lại Đăng nhập" gọi onBackToLogin', async () => {
    const onBackToLogin = vi.fn()
    const { user } = setup({ onBackToLogin })
    await user.click(screen.getByRole('button', { name: 'Quay lại Đăng nhập' }))
    expect(onBackToLogin).toHaveBeenCalled()
  })
})

describe('ForgotPasswordForm – bước 2: nhập mã (POST /auth/verify-reset-code, UC-06)', () => {
  it('trang riêng giống Xác minh Email: không có nút, không có ô mật khẩu', async () => {
    await atCodeStep()
    expect(screen.getByText(EMAIL)).toBeInTheDocument()
    expect(screen.getByLabelText('Chữ số 1')).toHaveFocus()
    expect(screen.queryByRole('button', { name: SUBMIT_RESET })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Mật khẩu mới')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Quay lại Đăng nhập' })).toBeInTheDocument()
  })

  it('đủ 6 số tự gửi {email, code}; đúng → 6 ô gộp ✓ rồi sang trang mật khẩu mới', async () => {
    let sent: unknown
    const { enterCode } = await atCodeStep()
    server.use(
      http.post(VERIFY_CODE, async ({ request }) => {
        sent = await request.json()
        return codeOk()
      }),
    )
    await enterCode()
    const group = screen.getByRole('group', { name: 'Nhập 6 chữ số mã xác minh' })
    await vi.waitFor(() => expect(group).toHaveClass('is-merge'))
    expect(sent).toEqual({ email: EMAIL, code: '482913' })
    expect(await screen.findByRole('heading', { name: 'Đặt mật khẩu mới' })).toBeInTheDocument()
  })

  it('chưa đủ 6 số: chưa gọi API', async () => {
    const spy = vi.fn()
    const { enterCode } = await atCodeStep()
    server.use(http.post(VERIFY_CODE, () => { spy(); return codeOk() }))
    await enterCode('48291')
    expect(spy).not.toHaveBeenCalled()
  })

  it('400 mã sai: các ô báo lỗi rồi tự xoá, báo số lần thử, vẫn ở trang nhập mã', async () => {
    const { enterCode, otpValues } = await atCodeStep()
    server.use(
      http.post(VERIFY_CODE, () =>
        fail(400, 'VALIDATION_ERROR', 'Mã đặt lại mật khẩu không đúng, còn 4 lần thử', [
          { field: 'body.code', message: 'Mã đặt lại mật khẩu không đúng, còn 4 lần thử', remainingAttempts: 4 },
        ]),
      ),
    )
    await enterCode()
    expect(await screen.findByRole('alert')).toHaveTextContent('Mã xác minh không đúng, còn 4 lần thử.')
    expect(screen.getByRole('group', { name: 'Nhập 6 chữ số mã xác minh' })).toHaveClass('is-err')
    await vi.waitFor(() => expect(otpValues()).toBe(''))
    expect(screen.getByLabelText('Chữ số 1')).toHaveFocus()
    expect(screen.queryByLabelText('Mật khẩu mới')).not.toBeInTheDocument()
  })

  it('400 mã hết hạn: "Gửi lại mã" bấm được ngay', async () => {
    const { enterCode } = await atCodeStep()
    server.use(
      http.post(VERIFY_CODE, () =>
        fail(400, 'VALIDATION_ERROR', 'hết hạn', [{ field: 'body.code', message: 'Mã đặt lại mật khẩu đã hết hạn hoặc không tồn tại' }]),
      ),
    )
    await enterCode()
    expect(await screen.findByRole('alert')).toHaveTextContent('Mã đã hết hạn')
    expect(screen.getByRole('button', { name: RESEND })).toBeEnabled()
  })

  it('429 sai 5 lần: yêu cầu mã mới, mở "Gửi lại mã"', async () => {
    const { enterCode } = await atCodeStep()
    server.use(http.post(VERIFY_CODE, () => fail(429, 'RATE_LIMITED', 'Bạn đã nhập sai quá 5 lần')))
    await enterCode()
    expect(await screen.findByRole('alert')).toHaveTextContent('sai quá 5 lần')
    expect(screen.getByRole('button', { name: RESEND })).toBeEnabled()
  })

  it('mất mạng khi kiểm tra mã: báo lỗi kết nối', async () => {
    const { enterCode } = await atCodeStep()
    server.use(http.post(VERIFY_CODE, () => HttpResponse.error()))
    await enterCode()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
  })

  it('"Gửi lại mã" (hết thời gian chờ) gọi lại forgot-password', async () => {
    let calls = 0
    server.use(http.post(FORGOT, () => { calls++; return HttpResponse.json(sentBody(0)) }))
    const { requestCode, user } = setup()
    await requestCode()
    await screen.findByRole('heading', { name: 'Nhập mã xác minh' })
    await user.click(screen.getByRole('button', { name: RESEND }))
    await vi.waitFor(() => expect(calls).toBe(2))
  })

  it('"Nhập email khác" quay về bước 1', async () => {
    const { user } = await atCodeStep()
    await user.click(screen.getByRole('button', { name: 'Nhập email khác' }))
    expect(screen.getByRole('heading', { name: 'Quên mật khẩu' })).toBeInTheDocument()
  })
})

describe('ForgotPasswordForm – bước 3: mật khẩu mới (POST /auth/reset-password, UC-06)', () => {
  it('200: gửi {email, code đã kiểm tra, newPassword}, sang màn thành công, "Đăng nhập ngay" gọi onBackToLogin', async () => {
    let sent: unknown
    const onBackToLogin = vi.fn()
    const { fillPassword, user } = await atPasswordStep({ onBackToLogin })
    expect(screen.getByLabelText('Mật khẩu mới')).toHaveFocus()
    server.use(
      http.post(RESET, async ({ request }) => {
        sent = await request.json()
        return resetOk()
      }),
    )
    await fillPassword()
    expect(await screen.findByRole('heading', { name: 'Đổi mật khẩu thành công' })).toBeInTheDocument()
    expect(sent).toEqual({ email: EMAIL, code: '482913', newPassword: 'Matkhaumoi2@' })
    await user.click(screen.getByRole('button', { name: 'Đăng nhập ngay' }))
    expect(onBackToLogin).toHaveBeenCalled()
  })

  it('validate phía client: thiếu / mật khẩu yếu / nhập lại không khớp → không gọi API', async () => {
    const spy = vi.fn()
    const { fillPassword } = await atPasswordStep()
    server.use(http.post(RESET, () => { spy(); return resetOk() }))
    await fillPassword('', '')
    expect(screen.getByText('Vui lòng nhập mật khẩu mới.')).toBeInTheDocument()
    await fillPassword('abc', 'xyz')
    expect(screen.getByText('Mật khẩu nhập lại không khớp.')).toBeInTheDocument()
    expect(screen.getByLabelText('Mật khẩu mới')).toHaveAttribute('aria-invalid', 'true')
    expect(spy).not.toHaveBeenCalled()
  })

  it('400 newPassword: mỗi quy tắc vi phạm một dòng dưới ô Mật khẩu mới', async () => {
    const { fillPassword } = await atPasswordStep()
    server.use(
      http.post(RESET, () =>
        fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [
          { field: 'body.newPassword', message: 'Ký tự đầu tiên phải là chữ in hoa' },
          { field: 'body.newPassword', message: 'Mật khẩu phải có ít nhất 1 ký tự đặc biệt' },
        ]),
      ),
    )
    await fillPassword()
    const line = await screen.findByText('Ký tự đầu tiên phải là chữ in hoa')
    expect(line.parentElement).toHaveTextContent('Mật khẩu phải có ít nhất 1 ký tự đặc biệt')
  })

  it('mã hết hiệu lực trong lúc đặt mật khẩu → quay lại trang nhập mã, mở "Gửi lại mã"', async () => {
    const { fillPassword } = await atPasswordStep()
    server.use(
      http.post(RESET, () =>
        fail(400, 'VALIDATION_ERROR', 'hết hạn', [{ field: 'body.code', message: 'Mã đặt lại mật khẩu đã hết hạn hoặc không tồn tại' }]),
      ),
    )
    await fillPassword()
    expect(await screen.findByRole('heading', { name: 'Nhập mã xác minh' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Mã xác minh đã hết hiệu lực')
    expect(screen.getByRole('button', { name: RESEND })).toBeEnabled()
  })

  it('mất mạng khi đổi mật khẩu: báo lỗi kết nối', async () => {
    const { fillPassword } = await atPasswordStep()
    server.use(http.post(RESET, () => HttpResponse.error()))
    await fillPassword()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
  })

  it('khoá nút khi đang đổi mật khẩu (chống bấm 2 lần)', async () => {
    let calls = 0
    const { fillPassword, user } = await atPasswordStep()
    server.use(http.post(RESET, async () => { calls++; await delay(50); return resetOk() }))
    await fillPassword()
    const busy = screen.getByRole('button', { name: 'Đang đổi mật khẩu...' })
    expect(busy).toBeDisabled()
    await user.click(busy)
    await screen.findByRole('heading', { name: 'Đổi mật khẩu thành công' })
    expect(calls).toBe(1)
  })
})
