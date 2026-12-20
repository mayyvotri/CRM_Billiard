import { useEffect, useState } from 'react'

// Số KPI đếm tăng dần từ 0 lên giá trị cuối (easeOutCubic, 800ms).
// Hiện ngay giá trị cuối khi: chạy test, người dùng bật "giảm chuyển động", hoặc giá trị không phải số.
const DURATION = 800

const skipAnimation = () =>
  import.meta.env.MODE === 'test' ||
  typeof window === 'undefined' ||
  typeof window.requestAnimationFrame !== 'function' ||
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

const defaultFormat = (n: number) => n.toLocaleString('vi-VN')

export function CountUp({ value, format = defaultFormat }: { value: number; format?: (n: number) => string }) {
  const animate = Number.isFinite(value) && !skipAnimation()
  const [shown, setShown] = useState(animate ? 0 : value)

  useEffect(() => {
    if (!animate) return
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / DURATION)
      const eased = 1 - (1 - t) ** 3
      // Giữ số nguyên trong lúc đếm; khung cuối luôn đúng giá trị thật
      setShown(t < 1 ? Math.round(value * eased) : value)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, animate])

  if (!Number.isFinite(value)) return <>{String(value)}</>
  // Không chạy hiệu ứng (test, giảm chuyển động) → chữ thường, DOM y như trước khi có CountUp
  if (!animate) return <>{format(value)}</>
  // Số đang đếm ẩn với trình đọc màn hình; trình đọc chỉ đọc giá trị cuối (sr-only)
  return (
    <span className="tabular-nums">
      <span aria-hidden="true">{format(shown)}</span>
      <span className="sr-only">{format(value)}</span>
    </span>
  )
}
