import type { FormEvent, ReactNode } from 'react'

// Khung chung của các màn Login / Register / Verify (Figma: nền canvas + card 432px)
type AuthCardProps = {
  icon: string // icon trắng 28px trong ô logo xanh
  title: string
  subtitle: ReactNode
  onSubmit: (ev: FormEvent) => void
  children: ReactNode
}

export function AuthCard({ icon, title, subtitle, onSubmit, children }: AuthCardProps) {
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-canvas px-4 py-10">
      <form
        onSubmit={onSubmit}
        noValidate
        className="animate-card-in flex w-full max-w-[432px] flex-col gap-6 rounded-[20px] bg-white p-8 leading-[normal] shadow-[0_12px_32px_0_rgba(15,23,41,0.08)] sm:p-12"
      >
        <div className="flex w-full flex-col items-center gap-2">
          <div className="flex size-14 items-center justify-center rounded-[14px] bg-brand">
            <img src={icon} alt="" width={28} height={28} />
          </div>
          <div className="h-2" aria-hidden="true" />
          <h1 className="text-[28px] font-bold text-ink">{title}</h1>
          <div className="flex flex-col items-center gap-2 text-center text-[15px] text-muted">{subtitle}</div>
        </div>
        {children}
      </form>
    </div>
  )
}

// Banner lỗi (role=alert) hoặc thông báo (role=status), có thể kèm nút hành động
export function FormAlert({ tone, children }: { tone: 'error' | 'info'; children: ReactNode }) {
  return tone === 'error' ? (
    <div role="alert" className="animate-shake w-full rounded-[10px] bg-red-50 px-3.5 py-2.5 text-[14px] text-red-700">
      {children}
    </div>
  ) : (
    <div role="status" className="animate-slide-down w-full rounded-[10px] bg-emerald-50 px-3.5 py-2.5 text-[14px] text-emerald-800">
      {children}
    </div>
  )
}

// Nút chính "Button / Primary"
export function PrimaryButton({ busy, busyLabel, disabled, children }: {
  busy: boolean
  busyLabel: string
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="submit"
      disabled={busy || disabled}
      className="w-full rounded-[10px] bg-brand py-3.5 text-[16px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {busy ? busyLabel : children}
    </button>
  )
}

export const linkClass = 'font-semibold text-brand hover:underline disabled:cursor-not-allowed disabled:text-placeholder disabled:no-underline'
