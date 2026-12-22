import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, clearTokens } from '../api/client'
import { genericError } from '../features/admin/adminUiUtils'

/**
 * Tải dữ liệu cho 1 màn: đổi `key` → tải lại từ đầu; reload() → tải ngầm, giữ dữ liệu cũ trên màn.
 * Hết phiên → xoá token rồi gọi onLogout.
 */
export function useLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T>, onLogout: () => void) {
  const [tick, setTick] = useState(0)
  const [res, setRes] = useState<{ key: string; data: T | null; error: string | null } | null>(null)
  const refs = useRef({ load, onLogout })
  useEffect(() => {
    refs.current = { load, onLogout }
  })
  useEffect(() => {
    const ctrl = new AbortController()
    refs.current
      .load(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setRes({ key, data, error: null })
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          refs.current.onLogout()
          return
        }
        setRes((prev) => ({ key, data: prev?.key === key ? prev.data : null, error: genericError(err) }))
      })
    return () => ctrl.abort()
  }, [key, tick])
  const reload = useCallback(() => setTick((t) => t + 1), [])
  const loading = res?.key !== key
  return { data: loading ? null : res.data, error: loading ? null : res.error, loading, reload }
}
