import { useEffect, useState } from 'react'

// Đếm ngược theo giây (dùng cho "Gửi lại mã (59s)" và RATE_LIMITED.retryAfter)
export function useCountdown(initialSeconds = 0) {
  const [left, setLeft] = useState(initialSeconds)

  useEffect(() => {
    if (left <= 0) return
    const timer = setTimeout(() => setLeft((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [left])

  return [left, setLeft] as const
}
