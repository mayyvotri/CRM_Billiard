import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent, InputHTMLAttributes, KeyboardEvent, ReactNode } from 'react'
import { OTP_LENGTH } from '../utils/stitch'
import { PASSWORD_RULES } from '../utils/validators'
import { Icon } from './Icon'

// Thành phần dùng chung cho các màn auth dựng theo Google Stitch (project 2005663056981468792):
// Đăng Nhập Hội Viên, Đăng Ký Khách Hàng, Xác Minh Email & Kích Hoạt, Quên Mật Khẩu Stepper 3 Bước.
// Màu nhấn tím thống nhất (token accent trong src/styles/stitch-theme.css).

// ===== Khung trang: hero tím bên trái + panel form bên phải =====

export type HeroItem = { icon: string; title: string; description: string }
export type HeroContent = { badge: string; title: ReactNode; subtitle: string; items: HeroItem[] }

const HERO_SPAN = { 5: 'lg:col-span-5', 6: 'lg:col-span-6' } as const
const PANEL_SPAN = { 5: 'lg:col-span-7', 6: 'lg:col-span-6' } as const
const YEAR = new Date().getFullYear()

// Hoạ tiết bi bida + đường cơ chìm (SVG trang trí lấy từ Stitch)
function BilliardsPattern() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full opacity-20"
      fill="none"
      viewBox="0 0 700 800"
      preserveAspectRatio="xMidYMid slice"
    >
      <line stroke="#fff" strokeDasharray="16 12" strokeLinecap="round" strokeWidth="6" x1="-50" x2="650" y1="120" y2="720" />
      <line stroke="#fff" strokeOpacity="0.6" strokeWidth="2" x1="120" x2="780" y1="-20" y2="600" />
      <circle cx="520" cy="240" r="160" stroke="#fff" strokeDasharray="8 6" strokeWidth="1.5" />
      <circle cx="520" cy="240" fill="#fff" fillOpacity="0.08" r="90" />
      <circle cx="160" cy="580" r="130" stroke="#fff" strokeWidth="1" />
      <circle cx="160" cy="580" fill="#fff" fillOpacity="0.07" r="45" />
      <circle cx="340" cy="420" fill="#FDE047" fillOpacity="0.3" r="28" />
      <polygon fill="none" opacity="0.4" points="120,210 200,340 40,340" stroke="#fff" strokeWidth="2" />
    </svg>
  )
}

function Hero({ hero }: { hero: HeroContent }) {
  return (
    <aside className="relative flex w-full flex-col justify-between gap-space-lg overflow-hidden bg-gradient-to-br from-accent via-accent-mid to-accent-end p-space-lg text-white lg:p-space-xl">
      <BilliardsPattern />
      <div className="pointer-events-none absolute -top-24 -left-24 h-80 w-80 rounded-full bg-white/15 blur-3xl" />
      <div className="pointer-events-none absolute right-0 -bottom-20 h-96 w-96 rounded-full bg-secondary-container/20 blur-3xl" />

      <div className="relative z-10 space-y-space-md">
        {/* Logo thương hiệu */}
        <div className="inline-flex items-center gap-space-sm rounded-full border border-white/20 bg-white/10 px-space-md py-space-xs shadow-sm backdrop-blur-md">
          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-accent">
            <Icon name="sports_score" size={18} />
          </div>
          <div className="flex flex-col">
            <span className="text-[15px] leading-none font-bold tracking-tight">ĐIỂM HẸN CRM</span>
            <span className="text-[9px] tracking-wider text-white/80 uppercase">Pocket &amp; Carom Lounge</span>
          </div>
        </div>

        <div className="pt-space-sm">
          <span className="mb-space-xs inline-block rounded-full border border-white/15 bg-white/10 px-3 py-1 text-label-badge tracking-widest text-amber-200 uppercase">
            {hero.badge}
          </span>
          <p className="text-headline-xl leading-tight font-extrabold tracking-tight">{hero.title}</p>
          <p className="mt-space-xs max-w-lg text-body-regular text-white/85">{hero.subtitle}</p>
        </div>
      </div>

      {/* Thẻ lợi ích kính mờ */}
      <ul className="relative z-10 grid grid-cols-1 gap-space-xs">
        {hero.items.map((item) => (
          <li
            key={item.title}
            className="flex items-center gap-space-sm rounded-xl border border-white/20 bg-white/10 p-space-sm shadow-sm backdrop-blur-md"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white/20">
              <Icon name={item.icon} size={22} />
            </div>
            <div className="min-w-0">
              <p className="text-[14px] leading-tight font-semibold">{item.title}</p>
              <p className="text-[12px] text-white/75">{item.description}</p>
            </div>
          </li>
        ))}
      </ul>
    </aside>
  )
}

type AuthShellProps = {
  hero: HeroContent
  heroSpan?: 5 | 6
  top?: ReactNode // vd link "Quay lại Đăng nhập" phía trên card
  children: ReactNode
}

export function AuthShell({ hero, heroSpan = 6, top, children }: AuthShellProps) {
  return (
    <div className="flex min-h-screen flex-col bg-surface text-on-surface antialiased">
      <main className="flex w-full flex-1 flex-col items-center justify-center">
        <div className="mx-auto w-full max-w-[1360px] px-4 py-space-md md:px-6 lg:px-8 lg:py-space-xl">
          {top}
          <div className="animate-card-in relative grid w-full grid-cols-1 overflow-hidden rounded-[24px] bg-surface-container-lowest shadow-[0_20px_50px_rgba(15,81,50,0.06),0_1px_3px_rgba(0,0,0,0.03)] lg:min-h-[780px] lg:grid-cols-12">
            <div className={`flex ${HERO_SPAN[heroSpan]}`}>
              <Hero hero={hero} />
            </div>
            <section
              className={`flex flex-col justify-center bg-surface-container-lowest p-space-lg lg:p-space-xl ${PANEL_SPAN[heroSpan]}`}
            >
              <div className="mx-auto w-full max-w-[480px] space-y-space-md">{children}</div>
            </section>
          </div>
        </div>
      </main>
      <footer className="w-full py-space-md text-center text-caption text-on-surface-variant">
        © {YEAR} Điểm Hẹn Billiards CRM. Chuẩn Carom &amp; Pocket.
      </footer>
    </div>
  )
}

// ===== Tiêu đề form =====

export function FormHeader({ eyebrow, title, children }: { eyebrow?: string; title: string; children?: ReactNode }) {
  return (
    <div>
      {eyebrow && (
        <div className="mb-space-xs inline-flex items-center gap-2 text-label-badge font-semibold tracking-wider text-accent uppercase">
          <span className="h-1.5 w-1.5 rounded-full bg-accent" />
          {eyebrow}
        </div>
      )}
      <h1 className="text-headline-lg font-bold tracking-tight text-on-surface">{title}</h1>
      {children && <div className="mt-1 text-body-sm text-on-surface-variant">{children}</div>}
    </div>
  )
}

// ===== Ô nhập =====

// Dấu * bắt buộc vẽ bằng CSS (::after) để không lẫn vào tên truy cập của ô nhập
const labelClass = 'block text-body-sm-medium text-on-surface'
const requiredMark = "after:ml-1 after:text-error after:content-['*']"

const inputClass = (hasError: boolean, withIcon = true, withTrailing = false) =>
  `h-12 w-full rounded-[12px] border bg-surface-container-low text-body-regular text-on-surface transition-all placeholder:text-outline focus:bg-white focus:ring-4 focus:outline-none ${
    withIcon ? 'pl-11' : 'pl-4'
  } ${withTrailing ? 'pr-11' : 'pr-4'} ${
    hasError
      ? 'border-error focus:border-error focus:ring-error/15'
      : 'border-outline-variant/60 focus:border-accent focus:ring-accent/15'
  }`

export function FieldErrors({ id, errors }: { id: string; errors: string[] }) {
  if (errors.length === 0) return null
  return (
    <div id={id} className="animate-shake flex flex-col gap-0.5 text-caption text-error">
      {errors.map((msg) => (
        <p key={msg}>{msg}</p>
      ))}
    </div>
  )
}

const toList = (error?: string | string[]) => (error === undefined ? [] : Array.isArray(error) ? error : [error])

type TextFieldProps = {
  id: string
  label: string
  icon?: string
  required?: boolean
  error?: string | string[]
  trailing?: ReactNode
  inputProps: InputHTMLAttributes<HTMLInputElement>
}

export function TextField({ id, label, icon, required, error, trailing, inputProps }: TextFieldProps) {
  const errors = toList(error)
  const hasError = errors.length > 0
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className={`${labelClass} ${required ? requiredMark : ''}`}>
        {label}
      </label>
      <div className="relative flex items-center">
        {icon && (
          <Icon name={icon} size={20} className="pointer-events-none absolute left-3.5 text-on-surface-variant/60" />
        )}
        <input
          id={id}
          aria-invalid={hasError ? true : undefined}
          aria-describedby={hasError ? `${id}-error` : undefined}
          className={inputClass(hasError, Boolean(icon), Boolean(trailing))}
          {...inputProps}
        />
        {trailing && <div className="absolute right-3.5 flex items-center">{trailing}</div>}
      </div>
      <FieldErrors id={`${id}-error`} errors={errors} />
    </div>
  )
}

type PasswordFieldProps = Omit<TextFieldProps, 'trailing' | 'inputProps'> & {
  value: string
  onChange: (value: string) => void
  autoComplete: string
  placeholder?: string
  toggleLabel?: string // tên nút mắt, vd "mật khẩu nhập lại" → "Hiện mật khẩu nhập lại"
}

export function PasswordField({
  value,
  onChange,
  autoComplete,
  placeholder = '••••••••••••',
  toggleLabel = 'mật khẩu',
  ...field
}: PasswordFieldProps) {
  const [shown, setShown] = useState(false)
  return (
    <TextField
      {...field}
      inputProps={{
        type: shown ? 'text' : 'password',
        autoComplete,
        placeholder,
        value,
        onChange: (e) => onChange(e.target.value),
      }}
      trailing={
        <button
          type="button"
          onClick={() => setShown((v) => !v)}
          aria-label={`${shown ? 'Ẩn' : 'Hiện'} ${toggleLabel}`}
          aria-pressed={shown}
          className="p-1 text-on-surface-variant transition-colors hover:text-on-surface"
        >
          <Icon name={shown ? 'visibility' : 'visibility_off'} size={20} />
        </button>
      }
    />
  )
}

// ===== Thanh độ mạnh mật khẩu 4 vạch + checklist quy tắc =====

const STRENGTH = [
  { label: 'Yếu', className: 'text-error' },
  { label: 'Yếu', className: 'text-error' },
  { label: 'Trung bình', className: 'text-amber-600' },
  { label: 'Khá mạnh', className: 'text-accent-strong' },
  { label: 'Mạnh', className: 'text-primary-container' },
] as const
const BAR_COLORS = ['bg-error', 'bg-amber-400', 'bg-accent', 'bg-primary-container']

export function PasswordStrength({ password }: { password: string }) {
  const results = PASSWORD_RULES.map((rule) => ({ rule, met: rule.test(password) }))
  const score = results.filter((r) => r.met).length
  const level = STRENGTH[score]
  return (
    <div className="space-y-1.5 pt-1">
      <div className="grid h-1.5 w-full grid-cols-4 gap-1.5" aria-hidden="true">
        {BAR_COLORS.map((color, i) => (
          <div key={color} className={`h-full rounded-full ${i < score ? color : 'bg-surface-container-high'}`} />
        ))}
      </div>
      <p className="text-caption text-on-surface-variant">
        Độ bảo mật: <strong className={`font-semibold ${password ? level.className : ''}`}>{password ? level.label : '—'}</strong>
      </p>
      <ul aria-label="Yêu cầu mật khẩu" className="grid grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-2">
        {results.map(({ rule, met }) => (
          <li
            key={rule.id}
            data-met={met}
            className={`flex items-center gap-1.5 text-caption ${met ? 'text-primary-container' : 'text-on-surface-variant'}`}
          >
            <Icon name={met ? 'check_circle' : 'radio_button_unchecked'} size={14} filled={met} />
            {rule.label}
          </li>
        ))}
      </ul>
    </div>
  )
}

// ===== Ô checkbox =====

type CheckboxFieldProps = {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  error?: string
  children: ReactNode
}

export function CheckboxField({ id, checked, onChange, error, children }: CheckboxFieldProps) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="flex cursor-pointer items-start gap-space-sm select-none">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-outline-variant accent-accent"
        />
        <span className="text-body-sm leading-relaxed text-on-surface-variant">{children}</span>
      </label>
      <FieldErrors id={`${id}-error`} errors={toList(error)} />
    </div>
  )
}

// ===== Banner thông báo =====

type AlertTone = 'error' | 'warning' | 'info' | 'success'
const ALERT_STYLE: Record<AlertTone, { box: string; icon: string; iconClass: string }> = {
  error: { box: 'border-red-200 bg-red-50 text-red-800', icon: 'error', iconClass: 'text-red-600' },
  warning: { box: 'border-amber-300 bg-amber-50 text-amber-950', icon: 'lock_clock', iconClass: 'text-amber-700' },
  info: { box: 'border-accent/20 bg-accent/5 text-on-surface', icon: 'info', iconClass: 'text-accent' },
  success: { box: 'border-emerald-200 bg-emerald-50 text-emerald-900', icon: 'check_circle', iconClass: 'text-emerald-600' },
}

export function Alert({ tone, children }: { tone: AlertTone; children: ReactNode }) {
  const style = ALERT_STYLE[tone]
  return (
    <div
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
      className={`flex items-start gap-space-sm rounded-xl border p-space-sm shadow-sm ${tone === 'error' || tone === 'warning' ? 'animate-shake' : 'animate-slide-down'} ${style.box}`}
    >
      <Icon name={style.icon} size={20} className={`mt-0.5 ${style.iconClass}`} />
      <div className="min-w-0 flex-1 text-body-sm-medium leading-snug">{children}</div>
    </div>
  )
}

// ===== Nút =====

export function PrimaryButton({
  busy,
  busyLabel,
  disabled,
  icon = 'arrow_forward',
  children,
}: {
  busy: boolean
  busyLabel: string
  disabled?: boolean
  icon?: string
  children: ReactNode
}) {
  return (
    <button
      type="submit"
      disabled={busy || disabled}
      className="group flex h-12 w-full items-center justify-center gap-2 rounded-[12px] bg-gradient-to-r from-accent to-accent-end text-[15px] font-semibold text-white shadow-[0_8px_20px_rgba(99,102,241,0.28)] transition-all hover:from-accent-strong hover:to-accent-mid hover:shadow-[0_10px_25px_rgba(99,102,241,0.38)] active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none"
    >
      <span>{busy ? busyLabel : children}</span>
      {!busy && <Icon name={icon} size={18} className="transition-transform group-hover:translate-x-1" />}
    </button>
  )
}

export const linkClass =
  'font-semibold text-accent transition-colors hover:text-accent-strong hover:underline disabled:cursor-not-allowed disabled:text-outline disabled:no-underline'

export function Divider({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex items-center justify-center">
      <div className="absolute inset-0 flex items-center" aria-hidden="true">
        <div className="w-full border-t border-outline-variant/50" />
      </div>
      <span className="relative bg-surface-container-lowest px-space-sm text-caption tracking-wider text-on-surface-variant uppercase">
        {children}
      </span>
    </div>
  )
}

// ===== Mã OTP 6 ô =====

type OtpInputProps = {
  label: string // tên nhóm, vd "Nhập 6 chữ số mã OTP"
  digits: string[]
  onChange: (digits: string[]) => void
  hasError?: boolean
  autoFocus?: boolean
  focusRef?: { current: ((index: number) => void) | null } // để component cha đưa con trỏ về ô đầu
  variant?: 'light' | 'glass' // glass: ô kính tối của màn Xác minh Email (Stitch 17bbf9df...)
}

export function OtpInput({ label, digits, onChange, hasError, autoFocus, focusRef, variant = 'light' }: OtpInputProps) {
  const inputs = useRef<Array<HTMLInputElement | null>>([])
  const focusAt = (i: number) => inputs.current[Math.max(0, Math.min(OTP_LENGTH - 1, i))]?.focus()
  useEffect(() => {
    if (focusRef) focusRef.current = focusAt
  })

  // Điền từ vị trí `start`; dùng chung cho gõ từng số và dán cả mã
  function fill(start: number, raw: string) {
    const chars = raw.replace(/\D/g, '').slice(0, OTP_LENGTH - start).split('')
    if (chars.length === 0) return
    const next = [...digits]
    chars.forEach((c, k) => (next[start + k] = c))
    onChange(next)
    focusAt(start + chars.length)
  }

  function handleChange(i: number, value: string) {
    if (value === '') {
      onChange(digits.map((x, k) => (k === i ? '' : x)))
      return
    }
    // Ô đang có số mà gõ thêm → lấy ký tự mới nhất
    fill(i, value.length > 1 && digits[i] ? value.replace(digits[i], '') : value)
  }

  function handleKeyDown(i: number, ev: KeyboardEvent<HTMLInputElement>) {
    if (ev.key === 'Backspace' && !digits[i] && i > 0) {
      ev.preventDefault()
      onChange(digits.map((x, k) => (k === i - 1 ? '' : x)))
      focusAt(i - 1)
    } else if (ev.key === 'ArrowLeft') focusAt(i - 1)
    else if (ev.key === 'ArrowRight') focusAt(i + 1)
  }

  function handlePaste(i: number, ev: ClipboardEvent<HTMLInputElement>) {
    ev.preventDefault()
    fill(i, ev.clipboardData.getData('text'))
  }

  return (
    <div
      role="group"
      aria-label={label}
      className={variant === 'glass' ? 'mt-2 flex items-center justify-between gap-2 sm:gap-3' : 'grid grid-cols-6 gap-2 sm:gap-3'}
    >
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => {
            inputs.current[i] = el
          }}
          aria-label={`Chữ số ${i + 1}`}
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          autoFocus={autoFocus && i === 0}
          value={d}
          placeholder="•"
          onChange={(e) => handleChange(i, e.target.value)}
          onKeyDown={(e) => handleKeyDown(i, e)}
          onPaste={(e) => handlePaste(i, e)}
          onFocus={(e) => e.target.select()}
          className={
            variant === 'glass'
              ? `h-12 w-11 rounded-[12px] border bg-white/10 text-center text-[20px] font-bold text-white transition-all placeholder:text-transparent focus:border-red-400 focus:ring-4 focus:ring-red-500/20 focus:outline-none sm:h-14 sm:w-12 ${
                  hasError ? 'border-red-400/80' : 'border-white/20'
                }`
              : `h-14 w-full rounded-xl text-center text-headline-xl font-bold shadow-sm transition-all outline-none placeholder:text-outline-variant focus:bg-white focus:shadow-[0_0_0_2px_#6366f1,0_4px_16px_rgba(99,102,241,0.35)] sm:h-16 ${
                  d ? 'bg-surface-container-low text-accent-strong' : 'bg-surface-container-low text-on-surface-variant'
                } ${hasError ? 'ring-1 ring-error' : ''}`
          }
        />
      ))}
    </div>
  )
}
