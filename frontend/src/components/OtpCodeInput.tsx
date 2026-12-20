// Lucian UX/UI Prompt #406 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#406
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ClipboardEvent, KeyboardEvent } from 'react'
import './OtpCodeInput.css'

// Ô nhập mã 6 số có chuyển động (Lucian #406), dùng cho màn Xác minh Email.
// - Gõ: số "bật" vào ô, con trỏ tự sang ô sau; dán: điền cả 6 ô một lần.
// - Đủ 6 số → gọi onComplete(code) (component cha gửi API).
// - status do cha điều khiển: 'busy' = các ô nhấp nhô chờ kết quả; 'error' = rung + viền đỏ
//   (cha xoá ô sau ~700ms); 'success' = 6 ô gộp lại thành dấu ✓.

export type OtpStatus = 'idle' | 'busy' | 'error' | 'success'

const LENGTH = 6
const COL = 50 // 42px ô + 8px khoảng cách: dùng tính --mx (ô dồn về giữa khi gộp)

type Props = {
  label: string // tên nhóm cho trình đọc màn hình
  digits: string[]
  onChange: (digits: string[]) => void
  onComplete?: (code: string) => void
  status?: OtpStatus
  autoFocus?: boolean
  focusRef?: { current: ((index: number) => void) | null } // để component cha đưa con trỏ về ô đầu
  successText?: string // đọc cho trình đọc màn hình khi xác minh xong
  variant?: 'dark' | 'light'
}

export function OtpCodeInput({
  label,
  digits,
  onChange,
  onComplete,
  status = 'idle',
  autoFocus,
  focusRef,
  successText = 'Đã xác minh',
  variant = 'dark',
}: Props) {
  const inputs = useRef<Array<HTMLInputElement | null>>([])
  const [cur, setCur] = useState(-1) // ô đang có con trỏ (viền nổi bật)
  const [pops, setPops] = useState<number[]>(() => Array(LENGTH).fill(0)) // đổi key → chạy lại hiệu ứng "bật"
  const busy = status === 'busy' || status === 'success'

  const focusAt = (i: number) => {
    const j = Math.max(0, Math.min(LENGTH - 1, i))
    inputs.current[j]?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (focusRef) focusRef.current = focusAt
  })

  function fill(start: number, text: string) {
    const ds = text.replace(/\D/g, '').split('')
    if (!ds.length) return
    const from = ds.length >= LENGTH ? 0 : start
    const next = [...digits]
    const changed: number[] = []
    ds.forEach((c, j) => {
      if (from + j < LENGTH) {
        next[from + j] = c
        changed.push(from + j)
      }
    })
    setPops((p) => p.map((v, j) => (changed.includes(j) ? v + 1 : v)))
    onChange(next)
    const empty = next.indexOf('')
    if (empty < 0) {
      inputs.current[LENGTH - 1]?.blur()
      setCur(-1)
      onComplete?.(next.join(''))
    } else {
      focusAt(Math.max(empty, Math.min(LENGTH - 1, from + ds.length)))
    }
  }

  function handleInput(i: number, raw: string) {
    if (busy) return
    const v = raw.replace(/\D/g, '')
    const old = digits[i]
    if (!v) {
      onChange(digits.map((x, k) => (k === i ? '' : x)))
      return
    }
    // Ô đang có số mà gõ thêm → lấy phần mới
    let add = v
    if (old && v.length > 1) add = v.indexOf(old) === 0 ? v.slice(old.length) : v.slice(0, v.length - old.length) || v
    fill(i, add)
  }

  function handleKeyDown(i: number, e: KeyboardEvent<HTMLInputElement>) {
    if (busy) return
    if (e.key === 'Backspace') {
      e.preventDefault()
      if (digits[i]) {
        onChange(digits.map((x, k) => (k === i ? '' : x)))
        focusAt(i)
      } else if (i > 0) {
        onChange(digits.map((x, k) => (k === i - 1 ? '' : x)))
        focusAt(i - 1)
      }
    } else if (e.key === 'ArrowLeft' && i > 0) {
      e.preventDefault()
      focusAt(i - 1)
    } else if (e.key === 'ArrowRight' && i < LENGTH - 1) {
      e.preventDefault()
      focusAt(i + 1)
    }
  }

  function handlePaste(i: number, e: ClipboardEvent<HTMLInputElement>) {
    const t = e.clipboardData.getData('text')
    if (!t) return
    e.preventDefault()
    if (!busy) fill(i, t)
  }

  const rowClass = [
    'u406-row',
    status === 'error' ? 'is-err is-shake' : '', // rung chạy lại mỗi lần vào 'error' (giữa các lần luôn qua 'busy')
    status === 'busy' ? 'is-busy' : '',
    status === 'success' ? 'is-merge' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={`u406${variant === 'light' ? ' u406--light' : ''}`}>
      <div className="u406-wrap">
        <div className={rowClass} role="group" aria-label={label}>
          {digits.map((d, k) => (
            <div
              key={k}
              className={`u406-b${d ? ' is-fill' : ''}${cur === k ? ' is-cur' : ''}`}
              style={{ '--i': k, '--mx': `${(2.5 - k) * COL}px`, '--d': Math.abs(2.5 - k) * 2 } as CSSProperties}
            >
              <input
                ref={(el) => {
                  inputs.current[k] = el
                }}
                className="u406-in"
                aria-label={`Chữ số ${k + 1}`}
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete={k === 0 ? 'one-time-code' : 'off'}
                autoFocus={autoFocus && k === 0}
                value={d}
                onChange={(e) => handleInput(k, e.target.value)}
                onKeyDown={(e) => handleKeyDown(k, e)}
                onPaste={(e) => handlePaste(k, e)}
                onFocus={() => setCur(k)}
                onBlur={() => setCur((c) => (c === k ? -1 : c))}
              />
              <span key={pops[k]} className={`u406-g${d && pops[k] ? ' is-pop' : ''}`} aria-hidden="true">
                {d}
              </span>
            </div>
          ))}
        </div>
        <svg className="u406-ck" viewBox="0 0 60 60" aria-hidden="true">
          <circle cx="30" cy="30" r="30" />
          <path d="M18 30.5l8 8L42.5 22" />
        </svg>
      </div>
      {/* aria-live (không dùng role="status" để không trùng banner thông báo của màn) */}
      <p className="u406-live" aria-live="polite">
        {status === 'success' ? successText : ''}
      </p>
    </div>
  )
}
