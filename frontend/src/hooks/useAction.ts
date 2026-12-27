import { useState } from 'react'
import { ApiError, clearTokens } from '../api/client'
import { genericError } from '../features/admin/adminUiUtils'

/** Gọi API khi bấm nút: hết phiên → về đăng nhập, lỗi khác → câu báo lỗi. Dùng cho Đổi ca, Xin đến trễ. */
export function useAction(onLogout: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run<T>(fn: () => Promise<T>, ok: (data: T) => void) {
    setBusy(true)
    setError(null)
    try {
      ok(await fn())
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      setError(genericError(err))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}
