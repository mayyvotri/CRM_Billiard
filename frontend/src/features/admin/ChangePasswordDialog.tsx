import { useState } from 'react'
import type { FormEvent } from 'react'
import { changePassword } from '../../api/auth'
import { ApiError, getSavedSession, saveTokens } from '../../api/client'
import { PASSWORD_RULES } from '../../utils/validators'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Đổi mật khẩu khi đang đăng nhập (POST /me/password), mở từ menu tài khoản trên header quản trị.
// Thành công: backend thu hồi mọi phiên cũ, trả token mới → lưu đè để thiết bị này vẫn đăng nhập.

type Field = 'currentPassword' | 'newPassword' | 'confirmPassword'

export default function ChangePasswordDialog({ onClose, onDone, onAuthError }: { onClose: () => void; onDone: (msg: string) => void; onAuthError: () => void }) {
  const [v, setV] = useState<Record<Field, string>>({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: Field) => (e: { target: { value: string } }) => setV((p) => ({ ...p, [k]: e.target.value }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const errs: Partial<Record<Field, string>> = {}
    if (!v.currentPassword) errs.currentPassword = 'Vui lòng nhập mật khẩu hiện tại'
    const broken = PASSWORD_RULES.find((r) => !r.test(v.newPassword))
    if (broken) errs.newPassword = `Mật khẩu mới chưa đạt: ${broken.label.toLowerCase()}`
    else if (v.newPassword === v.currentPassword) errs.newPassword = 'Mật khẩu mới phải khác mật khẩu hiện tại'
    if (v.confirmPassword !== v.newPassword) errs.confirmPassword = 'Mật khẩu nhập lại không khớp'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    setBanner(null)
    try {
      const tokens = await changePassword({ currentPassword: v.currentPassword, newPassword: v.newPassword })
      saveTokens(tokens, getSavedSession()?.remember ?? false)
      onDone('Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
        const fe: Partial<Record<Field, string>> = {}
        for (const d of err.details) {
          const k = d.field?.replace(/^body\./, '') as Field | undefined
          if (k && (k === 'currentPassword' || k === 'newPassword') && d.message) fe[k] ??= d.message
        }
        if (Object.keys(fe).length) return setErrors(fe)
      }
      setBanner(err instanceof ApiError && err.code === 'INVALID_STATE' ? err.message : genericError(err))
    } finally {
      setBusy(false)
    }
  }

  const field = (id: Field, label: string, autoComplete: string) => (
    <div>
      <label htmlFor={id} className="mb-1 block text-body-sm font-medium text-on-surface">
        {label}
      </label>
      <input
        id={id}
        type="password"
        autoComplete={autoComplete}
        value={v[id]}
        onChange={set(id)}
        aria-invalid={Boolean(errors[id])}
        aria-describedby={errors[id] ? `${id}-err` : undefined}
        className={inputCls(Boolean(errors[id]))}
      />
      <FieldError id={`${id}-err`} msg={errors[id]} />
    </div>
  )

  return (
    <Modal
      title="Đổi mật khẩu"
      subtitle="Các thiết bị khác sẽ bị đăng xuất"
      icon="key"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Đổi mật khẩu'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      {field('currentPassword', 'Mật khẩu hiện tại', 'current-password')}
      {field('newPassword', 'Mật khẩu mới', 'new-password')}
      <p className="text-caption text-on-surface-variant">8–72 ký tự, ký tự đầu in hoa, có chữ số và ký tự đặc biệt.</p>
      {field('confirmPassword', 'Nhập lại mật khẩu mới', 'new-password')}
    </Modal>
  )
}
