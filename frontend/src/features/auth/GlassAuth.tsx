import { useState } from 'react'
import type { InputHTMLAttributes, ReactNode } from 'react'
import loginBg from '../../assets/login-bg.jpg'
import { Icon } from '../../components/Icon'

// Thành phần giao diện "thẻ kính tối" của màn Stitch
// "Đăng Nhập Hội Viên - Điểm Hẹn CRM (Desktop 1440)" (projects/2005663056981468792/screens/e33aba4060d842a89dce016eb447f411):
// nền logo Điểm Hẹn mờ, thẻ kính 480px ở giữa, nút đỏ. Dùng cho mặt Đăng nhập + mặt Đăng ký của thẻ lật.

// ===== Nền trang: 1 ảnh logo phủ kín màn hình + lớp phủ tối + đốm sáng trôi =====

// Quả cầu sáng lớn (trang trí), lấy nguyên gradient của Stitch
const ORBS = [
  {
    className: 'top-[10%] left-[15%] h-[140px] w-[140px] [animation-duration:8s]',
    background: 'radial-gradient(circle at 30% 30%, rgba(129,140,248,0.35), rgba(99,102,241,0.05) 70%)',
    shadow: '0 0 40px rgba(99,102,241,0.25)',
  },
  {
    className: 'right-[14%] bottom-[12%] h-[180px] w-[180px] [animation-delay:2.5s] [animation-duration:9s]',
    background: 'radial-gradient(circle at 30% 30%, rgba(167,139,250,0.3), rgba(139,92,246,0.04) 70%)',
    shadow: '0 0 50px rgba(139,92,246,0.22)',
  },
  {
    className: 'top-[48%] left-[8%] h-[85px] w-[85px] [animation-delay:1.2s] [animation-duration:7s]',
    background: 'radial-gradient(circle at 30% 30%, rgba(56,189,248,0.28), rgba(56,189,248,0.03) 70%)',
    shadow: '0 0 30px rgba(56,189,248,0.2)',
  },
]

export function GlassPage({ children }: { children: ReactNode }) {
  return (
    <main
      className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-glass-deep bg-cover bg-center bg-no-repeat p-space-md pt-[max(var(--spacing-space-md),env(safe-area-inset-top))] pb-[max(var(--spacing-space-md),env(safe-area-inset-bottom))] sm:p-space-lg"
      style={{
        backgroundImage: `radial-gradient(circle, rgba(15,10,12,0.05) 0%, rgba(15,10,12,0.25) 75%, rgba(10,10,14,0.45) 100%), url(${loginBg})`,
      }}
    >
      {ORBS.map((o) => (
        <div
          key={o.className}
          aria-hidden="true"
          className={`animate-float-particle pointer-events-none absolute rounded-full border border-white/10 ${o.className}`}
          style={{ background: o.background, boxShadow: o.shadow }}
        />
      ))}
      {/* Lớp phủ tối + làm mờ nền */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-slate-950/45 backdrop-blur-[4px]" />
      {/* Đốm sáng nhỏ */}
      <div aria-hidden="true" className="animate-float-particle pointer-events-none absolute top-12 left-10 h-3 w-3 rounded-full bg-indigo-400/40 blur-[1px]" />
      <div aria-hidden="true" className="animate-float-particle pointer-events-none absolute right-12 bottom-16 h-4 w-4 rounded-full bg-amber-300/35 blur-[2px] [animation-delay:2s]" />
      <div aria-hidden="true" className="animate-float-particle pointer-events-none absolute top-1/3 right-8 h-2.5 w-2.5 rounded-full bg-violet-400/40 blur-[1px] [animation-delay:4s]" />
      {children}
    </main>
  )
}

// ===== Thẻ kính =====

export const glassCardClass =
  'space-y-space-md rounded-2xl border border-white/18 bg-glass/65 p-6 shadow-[0_24px_60px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.15)] backdrop-blur-[20px] sm:p-8'

export function GlassTitle({ children }: { children: ReactNode }) {
  return (
    <div className="pb-1 text-center">
      <h1 className="text-[26px] font-bold tracking-tight text-white sm:text-[28px]">{children}</h1>
    </div>
  )
}

// ===== Ô nhập: Stitch không có nhãn hiện ra → nhãn ẩn (sr-only) cho trình đọc màn hình, placeholder hiển thị =====

type GlassFieldProps = {
  id: string
  label: string
  placeholder: string
  error?: string | string[]
  // Ô mật khẩu: có nút mắt ẩn/hiện; toggleLabel = phần tên của nút, vd "mật khẩu" → "Hiện mật khẩu"
  password?: boolean
  toggleLabel?: string
  inputProps?: InputHTMLAttributes<HTMLInputElement>
}

const toList = (e?: string | string[]) => (e === undefined ? [] : Array.isArray(e) ? e : [e])

export function GlassField({ id, label, placeholder, error, password, toggleLabel = 'mật khẩu', inputProps }: GlassFieldProps) {
  const [shown, setShown] = useState(false)
  const errors = toList(error)
  const hasError = errors.length > 0
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="relative flex items-center">
        <input
          id={id}
          placeholder={placeholder}
          aria-invalid={hasError ? true : undefined}
          aria-describedby={hasError ? `${id}-error` : undefined}
          {...inputProps}
          type={password ? (shown ? 'text' : 'password') : inputProps?.type}
          className={`h-12 w-full rounded-[12px] border bg-white/10 pl-4 text-body-regular text-white transition-all placeholder:text-slate-400 focus:border-accent focus:ring-4 focus:ring-accent/15 focus:outline-none ${
            password ? 'pr-11' : 'pr-4'
          } ${hasError ? 'border-red-400/80' : 'border-white/20'}`}
        />
        {password && (
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-label={`${shown ? 'Ẩn' : 'Hiện'} ${toggleLabel}`}
            aria-pressed={shown}
            className="absolute right-3.5 p-1 text-slate-400 transition-colors hover:text-slate-200"
          >
            <Icon name={shown ? 'visibility' : 'visibility_off'} size={20} />
          </button>
        )}
      </div>
      {hasError && (
        <div id={`${id}-error`} className="animate-shake flex flex-col gap-0.5 text-caption text-red-300">
          {errors.map((msg) => (
            <p key={msg}>{msg}</p>
          ))}
        </div>
      )}
    </div>
  )
}

// ===== Banner: đỏ (lỗi, có nút đóng) / vàng (tạm khoá, đếm ngược) / xanh (thông báo, vd đã gửi lại mã) =====

const GLASS_ALERT = {
  error: { box: 'animate-shake border-red-200 bg-red-50', icon: 'error', iconClass: 'text-red-600', text: 'text-body-sm-medium text-red-800' },
  warning: { box: 'animate-shake border-amber-300 bg-amber-50', icon: 'lock_clock', iconClass: 'text-amber-700', text: 'text-[13px] font-medium text-amber-950' },
  info: { box: 'animate-slide-down border-emerald-200 bg-emerald-50', icon: 'check_circle', iconClass: 'text-emerald-600', text: 'text-body-sm-medium text-emerald-900' },
} as const

export function GlassAlert({ tone, onClose, children }: { tone: keyof typeof GLASS_ALERT; onClose?: () => void; children: ReactNode }) {
  const s = GLASS_ALERT[tone]
  return (
    <div
      role={tone === 'info' ? 'status' : 'alert'}
      className={`flex items-start gap-space-sm rounded-xl border p-space-sm leading-snug shadow-sm ${s.box}`}
    >
      <Icon name={s.icon} size={20} className={`mt-0.5 ${s.iconClass}`} />
      <div className={`min-w-0 flex-1 ${s.text}`}>{children}</div>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng thông báo"
          className="shrink-0 text-[18px] leading-none text-red-400 hover:text-red-700"
        >
          ×
        </button>
      )}
    </div>
  )
}

// ===== Nút đỏ chính (gradient chạy) =====

export function GlassButton({ busy, busyLabel, disabled, children }: { busy: boolean; busyLabel: string; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="submit"
      disabled={busy || disabled}
      className="animate-gradient-shift group relative flex h-12 w-full items-center justify-center gap-2 rounded-[12px] bg-gradient-to-r from-red-600 via-red-800 to-red-500 bg-[length:200%_200%] text-[15px] font-semibold text-white shadow-[0_8px_20px_rgba(220,38,38,0.35)] transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_28px_rgba(220,38,38,0.45)] disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none disabled:hover:translate-y-0"
    >
      <span>{busy ? busyLabel : children}</span>
      {!busy && <Icon name="arrow_forward" size={18} className="transition-transform group-hover:translate-x-1" />}
    </button>
  )
}

// Liên kết chữ đỏ nhạt trên nền tối
export const glassLinkClass = 'font-semibold text-red-300 transition-colors hover:text-red-200 hover:underline'

export function GlassDivider({ children }: { children: ReactNode }) {
  return (
    <div className="relative my-space-md flex items-center justify-center">
      <div className="absolute inset-0 flex items-center" aria-hidden="true">
        <div className="w-full border-t border-white/18" />
      </div>
      <span className="relative rounded-full bg-glass/85 px-space-sm text-caption tracking-wider text-slate-300 uppercase">{children}</span>
    </div>
  )
}
