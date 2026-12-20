import type { InputHTMLAttributes, ReactNode } from 'react'
import eyeIcon from '../assets/icons/eye.svg'

type InputFieldProps = {
  id: string
  label: string
  icon: string
  error?: string | string[] // nhiều lỗi (vd quy tắc mật khẩu) → mỗi lỗi một dòng
  trailing?: ReactNode
  inputProps: InputHTMLAttributes<HTMLInputElement>
}

// Component "Input Field" (Figma 2:14): label + ô nhập có icon đầu, icon cuối tuỳ chọn
export function InputField({ id, label, icon, error, trailing, inputProps }: InputFieldProps) {
  const errors = error === undefined ? [] : Array.isArray(error) ? error : [error]
  const hasError = errors.length > 0
  return (
    <div className="flex w-full flex-col gap-1.5">
      <label htmlFor={id} className="text-[14px] font-medium text-ink">
        {label}
      </label>
      <div
        className={`flex w-full items-center gap-2.5 rounded-[10px] border bg-white px-3.5 py-3 transition-colors focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/15 ${
          hasError ? 'border-red-500' : 'border-line'
        }`}
      >
        <img src={icon} alt="" width={20} height={20} className="shrink-0" />
        <input
          id={id}
          aria-invalid={hasError ? true : undefined}
          aria-describedby={hasError ? `${id}-error` : undefined}
          className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-placeholder"
          {...inputProps}
        />
        {trailing}
      </div>
      {hasError && (
        <div id={`${id}-error`} className="flex flex-col gap-0.5 text-[13px] text-red-600">
          {errors.map((msg) => (
            <p key={msg}>{msg}</p>
          ))}
        </div>
      )}
    </div>
  )
}

// Nút mắt ẩn/hiện mật khẩu (icon/eye trong Figma)
export function PasswordToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={shown ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
      aria-pressed={shown}
      className={`shrink-0 rounded transition-opacity hover:opacity-100 ${shown ? 'opacity-100' : 'opacity-80'}`}
    >
      <img src={eyeIcon} alt="" width={20} height={20} />
    </button>
  )
}
