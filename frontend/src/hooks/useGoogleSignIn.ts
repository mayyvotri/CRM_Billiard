import { useState } from 'react'
import { ApiError, saveTokens } from '../api/client'
import { googleLogin } from '../api/auth'
import type { AuthUser } from '../api/auth'

// Thông báo lỗi Google theo error.code + details[0].reason (docs-api/auth.yaml → /auth/google)
export function googleErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Có lỗi xảy ra, vui lòng thử lại.'
  const reason = err.details[0]?.reason
  switch (err.code) {
    case 'UNAUTHENTICATED':
      return reason === 'GOOGLE_EMAIL_NOT_VERIFIED'
        ? 'Tài khoản Google này chưa xác minh email, vui lòng dùng tài khoản khác.'
        : 'Đăng nhập Google không thành công hoặc đã hết hạn, vui lòng thử lại.'
    case 'DUPLICATE':
      if (reason === 'EMAIL_TAKEN') return 'Email này đã có tài khoản. Vui lòng đăng nhập bằng email và mật khẩu.'
      if (reason === 'GOOGLE_ACCOUNT_CONFLICT') return 'Email này đã liên kết với một tài khoản Google khác.'
      if (reason === 'PHONE_TAKEN') return 'Số điện thoại đã thuộc tài khoản khác.'
      if (reason === 'PHONE_HAS_COUNTER_PROFILE')
        return 'Số điện thoại này đã có hồ sơ tại quán. Vui lòng nhờ nhân viên hỗ trợ tại quầy.'
      return 'Thông tin đã tồn tại, vui lòng kiểm tra lại.'
    case 'ACCOUNT_LOCKED':
      return 'Tài khoản đã bị khoá, vui lòng liên hệ quản lý.'
    case 'VALIDATION_ERROR':
      return 'Thông tin chưa hợp lệ, vui lòng kiểm tra lại.'
    case 'NETWORK_ERROR':
      return 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.'
    default:
      return 'Có lỗi xảy ra, vui lòng thử lại.'
  }
}

type Options = {
  remember?: boolean // lưu token vào localStorage (true) hay sessionStorage (false)
  onSuccess?: (user: AuthUser) => void
}

// Bấm nút Google → gửi credential lên POST /auth/google.
// Email mới: backend tạo ngay tài khoản khách hàng (không cần SĐT) → vào thẳng hệ thống như đăng nhập.
export function useGoogleSignIn({ remember = true, onSuccess }: Options) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function signIn(credential: string) {
    if (busy) return
    setError(null)
    setBusy(true)
    try {
      const { tokens } = await googleLogin({ credential })
      saveTokens(tokens, remember)
      onSuccess?.(tokens.user)
    } catch (err) {
      setError(googleErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return { signIn, busy, error }
}
