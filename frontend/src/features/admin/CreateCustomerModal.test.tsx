import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import CreateCustomerModal from './CreateCustomerModal'

const URL_ = '/api/v1/customers'

// components.schemas.Customer (docs-api/customers.yaml)
const customer = (extra: Record<string, unknown> = {}) => ({
  id: 'c1',
  customerCode: 'KH004821',
  fullName: 'Trần Văn A',
  phone: '0912345678',
  birthday: '1992-08-15',
  note: '',
  favoriteGame: 'POCKET',
  pointBalance: 0,
  totalSpent: 0,
  totalVisits: 0,
  customerTier: 'MEMBER',
  status: 'ACTIVE',
  hasAccount: false,
  createdAt: '2026-11-22T03:00:00.000Z',
  ...extra,
})

// Tạo xong màn tự mở tài khoản (UC-60)
const resetOk = () =>
  http.post(`${URL_}/c1/reset-password`, () =>
    HttpResponse.json({ success: true, data: { customer: customer({ hasAccount: true }), linked: false, tempPassword: '1', expiresAt: new Date(Date.now() + 86_400_000).toISOString() } }),
  )

function renderModal() {
  server.use(resetOk())
  localStorage.setItem('accessToken', 'token-staff')
  const props = { onClose: vi.fn(), onCreated: vi.fn(), onUseExisting: vi.fn() }
  const user = userEvent.setup()
  render(<CreateCustomerModal {...props} />)
  return { ...props, user }
}

async function fill(user: ReturnType<typeof userEvent.setup>, { name = 'Trần Văn A', phone = '0912 345 678', birthday = '', game = '' } = {}) {
  if (name) await user.type(screen.getByLabelText(/Họ và tên khách hàng/), name)
  if (phone) await user.type(screen.getByLabelText(/Số điện thoại/), phone)
  if (birthday) await user.type(screen.getByLabelText(/Ngày sinh/), birthday)
  if (game) await user.selectOptions(screen.getByLabelText('Sở thích bộ môn bida'), game)
}

describe('CreateCustomerModal (UC-12, TC-M19-09..12)', () => {
  it('TC-M19-09: tạo mới 201 → "Mã khách hàng mới cấp: KH004821"; body đúng schema + Bearer', async () => {
    let sent: unknown = null
    let auth = ''
    server.use(
      http.post(URL_, async ({ request }) => {
        sent = await request.json()
        auth = request.headers.get('Authorization') ?? ''
        return HttpResponse.json({ success: true, data: customer(), meta: { created: true } }, { status: 201 })
      }),
    )
    const { user, onCreated } = renderModal()
    expect(screen.getByRole('dialog', { name: 'Tạo khách tại quầy thu ngân POS' })).toBeInTheDocument()
    await fill(user, { birthday: '1992-08-15', game: 'POCKET' })
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))

    expect(await screen.findByText('Mã khách hàng mới cấp:')).toBeInTheDocument()
    expect(screen.getByText('KH004821')).toBeInTheDocument()
    expect(sent).toEqual({ fullName: 'Trần Văn A', phone: '0912 345 678', birthday: '1992-08-15', favoriteGame: 'POCKET' })
    expect(auth).toBe('Bearer token-staff')
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ customerCode: 'KH004821' }))
    // TC-M19-12: nút tạo hoá đơn có nhưng màn M16 chưa có
    expect(screen.getByRole('button', { name: /Tạo hóa đơn cho khách này/ })).toHaveAttribute('aria-disabled', 'true')

    // "Tạo khách khác" → form trống lại
    await user.click(screen.getByRole('button', { name: /Tạo khách khác/ }))
    expect(screen.getByLabelText(/Họ và tên khách hàng/)).toHaveValue('')
    expect(screen.queryByText('KH004821')).not.toBeInTheDocument()
  })

  it('chỉ nhập SĐT → tạo hồ sơ + mở tài khoản, hiện SĐT và mật khẩu 1', async () => {
    let sent: unknown = null
    server.use(
      http.post(URL_, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: customer(), meta: { created: true } }, { status: 201 })
      }),
    )
    const { user } = renderModal()
    await fill(user, { name: '' })
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))
    const info = await screen.findByRole('status', { name: 'Thông tin đăng nhập' })
    expect(info).toHaveTextContent('Số điện thoại: 0912 345 678')
    expect(info).toHaveTextContent('Mật khẩu: 1')
    expect(sent).toEqual({ phone: '0912 345 678' })
    expect(screen.queryByRole('button', { name: /Mở tài khoản/ })).not.toBeInTheDocument()
  })

  it('tạo hồ sơ được nhưng chưa mở được tài khoản → còn nút "Mở tài khoản"', async () => {
    const { user } = renderModal()
    server.use(
      http.post(URL_, () => HttpResponse.json({ success: true, data: customer(), meta: { created: true } }, { status: 201 })),
      http.post(`${URL_}/c1/reset-password`, () =>
        HttpResponse.json({ success: false, error: { code: 'INVALID_STATE', message: 'x', details: [{ reason: 'PHONE_HAS_ACCOUNT', maskedEmail: 'mi***@gmail.com' }] } }, { status: 409 }),
      ),
    )
    await fill(user)
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))
    expect(await screen.findByText('KH004821')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Mở tài khoản/ })).toBeEnabled()
  })

  it('không gửi trường rỗng (ngày sinh, sở thích)', async () => {
    let sent: unknown = null
    server.use(
      http.post(URL_, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: customer({ favoriteGame: null }), meta: { created: true } }, { status: 201 })
      }),
    )
    const { user } = renderModal()
    await fill(user)
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))
    await screen.findByText('KH004821')
    expect(sent).toEqual({ fullName: 'Trần Văn A', phone: '0912 345 678' })
  })

  it('TC-M19-10: SĐT đã có (200, created=false) → hộp cảnh báo + thẻ khách cũ; "Tiếp tục dùng"', async () => {
    const old = customer({ customerCode: 'KH000123', fullName: 'Nguyễn Văn Minh', pointBalance: 1250 })
    server.use(http.post(URL_, () => HttpResponse.json({ success: true, data: old, meta: { created: false } })))
    const { user, onUseExisting, onCreated } = renderModal()
    await fill(user, { phone: '0987654321' })
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))
    expect(await screen.findByText('Số điện thoại 0987 654 321 đã tồn tại trên hệ thống Điểm Hẹn CRM!')).toBeInTheDocument()
    expect(screen.getByText('KH000123')).toBeInTheDocument()
    expect(screen.getByText('1.250 điểm')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mở hồ sơ cũ' })).toHaveAttribute('aria-disabled', 'true')
    expect(onCreated).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Tiếp tục dùng' }))
    expect(onUseExisting).toHaveBeenCalledWith(expect.objectContaining({ customerCode: 'KH000123' }))
  })

  it('TC-M19-11: bỏ trống / SĐT sai / ngày sinh tương lai → lỗi dưới ô, không gọi API', async () => {
    let calls = 0
    server.use(
      http.post(URL_, () => {
        calls += 1
        return HttpResponse.json({ success: true, data: customer(), meta: { created: true } }, { status: 201 })
      }),
    )
    const { user } = renderModal()
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))
    expect(screen.getByText('Vui lòng nhập số điện thoại')).toBeInTheDocument()
    expect(screen.getByLabelText(/Số điện thoại/)).toHaveAttribute('aria-invalid', 'true')

    await fill(user, { name: 'A', phone: '12345', birthday: '2999-01-01' })
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))
    expect(screen.getByText('Họ tên từ 2 đến 100 ký tự')).toBeInTheDocument()
    expect(screen.getByText('Số điện thoại không hợp lệ')).toBeInTheDocument()
    expect(screen.getByText('Ngày sinh không được ở tương lai')).toBeInTheDocument()
    expect(calls).toBe(0)
  })

  it('400 VALIDATION_ERROR từ backend → lỗi theo từng ô', async () => {
    server.use(
      http.post(URL_, () =>
        HttpResponse.json(
          { success: false, error: { code: 'VALIDATION_ERROR', message: 'x', details: [{ field: 'body.phone', message: 'Số điện thoại không hợp lệ' }] } },
          { status: 400 },
        ),
      ),
    )
    const { user } = renderModal()
    await fill(user)
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))
    expect(await screen.findByText('Số điện thoại không hợp lệ')).toBeInTheDocument()
    expect(screen.getByLabelText(/Số điện thoại/)).toHaveAttribute('aria-invalid', 'true')
  })

  it('403 / mất mạng → banner; nút khoá khi đang gửi, gọi API 1 lần', async () => {
    let calls = 0
    let mode: 'slow' | 'forbidden' | 'network' = 'slow'
    server.use(
      http.post(URL_, async () => {
        calls += 1
        if (mode === 'slow') {
          await new Promise((r) => setTimeout(r, 50))
          return HttpResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'x' } }, { status: 403 })
        }
        return HttpResponse.error()
      }),
    )
    const { user } = renderModal()
    await fill(user)
    const btn = screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ })
    await user.click(btn)
    expect(screen.getByRole('button', { name: /Đang lưu/ })).toBeDisabled()
    expect(await screen.findByText('Bạn không có quyền tạo khách hàng.')).toBeInTheDocument()
    expect(calls).toBe(1)
    mode = 'network'
    await user.click(screen.getByRole('button', { name: /Xác nhận lưu khách hàng/ }))
    expect(await screen.findByText(/Không kết nối được máy chủ/)).toBeInTheDocument()
  })

  it('đóng bằng nút X, "Đóng" hoặc Esc', async () => {
    const { user, onClose } = renderModal()
    await user.click(screen.getByRole('button', { name: 'Đóng' }))
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Đóng hộp thoại' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(3))
  })
})
