import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, delay } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import RegisterForm from './RegisterForm'

// Mặt sau thẻ lật Stitch (e33aba40...): Đăng ký hội viên – POST /auth/register (UC-01 bước 1)
const URL = '/api/v1/auth/register'

// Ví dụ trong docs-api/auth.yaml
const valid = { fullName: 'Nguyễn Văn A', phone: '0912345678', email: 'nguyenvana@gmail.com', password: 'Matkhau1!' }
const codeSent = { email: 'nguyenvana@gmail.com', codeExpiresAt: '2026-11-19T08:40:00.000Z', codeExpiresIn: 600 }

const created = () => HttpResponse.json({ success: true, data: codeSent }, { status: 201 })
const fail = (status: number, code: string, message: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message, ...(details ? { details } : {}) } }, { status })

type Fill = Partial<typeof valid> & { confirm?: string }

function setup(props: Parameters<typeof RegisterForm>[0] = {}) {
  const user = userEvent.setup()
  render(<RegisterForm {...props} />)
  // Mặc định điền đủ 5 ô, xác nhận mật khẩu khớp
  const fill = async (v: Fill = valid) => {
    if (v.fullName) await user.type(screen.getByLabelText('Họ và tên'), v.fullName)
    if (v.phone) await user.type(screen.getByLabelText('Số điện thoại'), v.phone)
    if (v.email) await user.type(screen.getByLabelText('Địa chỉ Email'), v.email)
    if (v.password) await user.type(screen.getByLabelText('Mật khẩu'), v.password)
    const confirm = v.confirm ?? v.password
    if (confirm) await user.type(screen.getByLabelText('Xác nhận mật khẩu'), confirm)
  }
  const submit = async (v?: Fill) => {
    await fill(v)
    await user.click(screen.getByRole('button', { name: 'Đăng ký' }))
  }
  return { user, submit }
}

describe('RegisterForm – mặt Đăng ký của thẻ lật (POST /auth/register)', () => {
  it('hiển thị đúng 5 ô theo Stitch + dòng đồng ý điều khoản, không có ô tick', () => {
    setup()
    expect(screen.getByRole('heading', { level: 1, name: 'Đăng ký hội viên' })).toBeInTheDocument()
    for (const ph of ['Họ và tên', 'Số điện thoại', 'Nhập Gmail', 'Nhập mật khẩu', 'Xác nhận mật khẩu'])
      expect(screen.getByPlaceholderText(ph)).toBeInTheDocument()
    expect(screen.getByText(/Bấm “Đăng ký” là bạn đồng ý/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Đăng nhập' })).toBeInTheDocument()
  })

  it('201: gửi đúng body (acceptTerms true, không gửi xác nhận mật khẩu / storeId), gọi onRegistered', async () => {
    let sent: unknown
    server.use(
      http.post(URL, async ({ request }) => {
        sent = await request.json()
        return created()
      }),
    )
    const onRegistered = vi.fn()
    const { submit } = setup({ onRegistered })
    await submit({ ...valid, fullName: '  Nguyễn Văn A ' })
    await vi.waitFor(() => expect(onRegistered).toHaveBeenCalledWith(codeSent))
    expect(sent).toEqual({ ...valid, acceptTerms: true, marketingOptIn: false })
  })

  it('validate phía client: không gọi API khi thiếu/sai dữ liệu', async () => {
    const spy = vi.fn()
    server.use(http.post(URL, () => { spy(); return created() }))
    const { user, submit } = setup()

    await user.click(screen.getByRole('button', { name: 'Đăng ký' }))
    expect(screen.getByText('Vui lòng nhập họ tên.')).toBeInTheDocument()
    expect(screen.getByText('Vui lòng nhập số điện thoại.')).toBeInTheDocument()
    expect(screen.getByText('Vui lòng nhập email.')).toBeInTheDocument()
    expect(screen.getByText('Vui lòng nhập mật khẩu.')).toBeInTheDocument()
    expect(screen.getByText('Vui lòng xác nhận mật khẩu.')).toBeInTheDocument()

    await submit({ fullName: 'A', phone: '123', email: 'abc', password: 'matkhau', confirm: 'khac' })
    expect(screen.getByText('Họ tên từ 2 đến 100 ký tự.')).toBeInTheDocument()
    expect(screen.getByText('Số điện thoại không hợp lệ.')).toBeInTheDocument()
    expect(screen.getByText('Email không hợp lệ.')).toBeInTheDocument()
    // Mật khẩu: liệt kê từng quy tắc chưa đạt
    expect(screen.getByText('Tối thiểu 8 ký tự')).toBeInTheDocument()
    expect(screen.getByText('Ký tự đầu tiên là chữ in hoa')).toBeInTheDocument()
    expect(screen.getByText('Mật khẩu xác nhận không khớp.')).toBeInTheDocument()
    expect(screen.getByLabelText('Mật khẩu')).toHaveAttribute('aria-invalid', 'true')
    expect(spy).not.toHaveBeenCalled()
  })

  it('400 VALIDATION_ERROR: lỗi dưới đúng ô, mật khẩu nhiều dòng', async () => {
    server.use(
      http.post(URL, () =>
        fail(400, 'VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [
          { field: 'body.email', message: 'Email không hợp lệ' },
          { field: 'body.password', message: 'Ký tự đầu tiên phải là chữ in hoa' },
          { field: 'body.password', message: 'Mật khẩu phải có ít nhất 1 ký tự đặc biệt' },
        ]),
      ),
    )
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Thông tin chưa hợp lệ, vui lòng kiểm tra lại.')
    expect(screen.getByText('Email không hợp lệ')).toBeInTheDocument()
    expect(screen.getByText('Ký tự đầu tiên phải là chữ in hoa')).toBeInTheDocument()
    expect(screen.getByText('Mật khẩu phải có ít nhất 1 ký tự đặc biệt')).toBeInTheDocument()
  })

  it('409 DUPLICATE EMAIL_TAKEN: báo email đã tồn tại, nút đăng nhập lật về mặt trước', async () => {
    server.use(http.post(URL, () => fail(409, 'DUPLICATE', 'Email đã được đăng ký', [{ field: 'body.email', reason: 'EMAIL_TAKEN' }])))
    const onLogin = vi.fn()
    const { user, submit } = setup({ onLogin })
    await submit({ ...valid, email: 'NguyenVanA@gmail.com' })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Email đã tồn tại: nguyenvana@gmail.com')
    expect(screen.getByText('Email đã được đăng ký.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'đăng nhập' }))
    expect(onLogin).toHaveBeenCalled()
  })

  it.each([
    ['PHONE_HAS_COUNTER_PROFILE', 'nhờ nhân viên kích hoạt tài khoản tại quầy', 'Số điện thoại đã có hồ sơ tại quán.'],
    ['PHONE_TAKEN', 'Số điện thoại đã được dùng cho một tài khoản khác.', 'Số điện thoại đã thuộc tài khoản khác.'],
  ])('409 DUPLICATE %s: banner + lỗi dưới ô SĐT', async (reason, banner, field) => {
    server.use(http.post(URL, () => fail(409, 'DUPLICATE', 'x', [{ field: 'body.phone', reason }])))
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent(banner)
    expect(screen.getByText(field)).toBeInTheDocument()
  })

  it('429 RATE_LIMITED: đếm ngược retryAfter, khoá nút', async () => {
    server.use(http.post(URL, () => fail(429, 'RATE_LIMITED', 'x', [{ retryAfter: 42 }])))
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Vui lòng đợi 42 giây')
    expect(screen.getByRole('button', { name: 'Đăng ký' })).toBeDisabled()
  })

  it.each([
    [500, 'INTERNAL_ERROR', 'Không gửi được email xác thực, vui lòng thử lại sau.'],
    [418, 'SOMETHING_ELSE', 'Có lỗi xảy ra, vui lòng thử lại.'],
  ])('%i %s: thông báo theo error.code', async (status, code, text) => {
    server.use(http.post(URL, () => fail(status, code, 'x')))
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
  })

  it('mất mạng: báo không kết nối được máy chủ', async () => {
    server.use(http.post(URL, () => HttpResponse.error()))
    const { submit } = setup()
    await submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
  })

  it('khoá nút khi đang gửi (chống bấm 2 lần)', async () => {
    server.use(
      http.post(URL, async () => {
        await delay(50)
        return created()
      }),
    )
    const { submit } = setup()
    await submit()
    expect(screen.getByRole('button', { name: 'Đang đăng ký...' })).toBeDisabled()
    await screen.findByRole('button', { name: 'Đăng ký' })
  })

  it('"Đăng nhập" gọi onLogin (lật về mặt trước)', async () => {
    const onLogin = vi.fn()
    const { user } = setup({ onLogin })
    await user.click(screen.getByRole('button', { name: 'Đăng nhập' }))
    expect(onLogin).toHaveBeenCalled()
  })
})
