import { useEffect, useRef, useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getSecurityPolicy, updateSecurityPolicy } from '../../api/users'
import type { SecurityPolicy } from '../../api/users'
import { Icon } from '../../components/Icon'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner } from './adminUi'
import { genericError } from './adminUiUtils'

// Chính sách bảo mật toàn hệ thống (ADMIN, GET / PATCH /users/security-policy):
// bật đăng nhập 2 lớp (mã 6 số gửi email) cho mọi chủ quán. Có ghi nhật ký SECURITY_POLICY_UPDATE.

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void }

export default function SecuritySettings({ user, onLogout, onNavigate = () => {} }: Props) {
  const [policy, setPolicy] = useState<SecurityPolicy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  const logout = () => {
    clearTokens()
    onLogout()
  }
  const authErr = (err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return true
    }
    return false
  }

  useEffect(() => {
    const ctrl = new AbortController()
    getSecurityPolicy(ctrl.signal)
      .then(setPolicy)
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || authErr(err)) return
        setError(genericError(err))
      })
    return () => ctrl.abort()
  }, [])

  async function toggle() {
    if (!policy || busy) return
    const next = !policy.bossTwoFactorRequired
    setBusy(true)
    setError(null)
    try {
      setPolicy(await updateSecurityPolicy({ bossTwoFactorRequired: next }))
      setToast(next ? 'Đã bật đăng nhập 2 lớp cho chủ quán. Lần đăng nhập tới, chủ quán cần nhập mã gửi qua email.' : 'Đã tắt đăng nhập 2 lớp cho chủ quán.')
    } catch (err) {
      if (!authErr(err)) setError(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AdminLayout page="security" title="Chính sách bảo mật" note="Áp dụng cho mọi quán" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        {toast && (
          <div role="status" className="animate-slide-down rounded-lg bg-primary-fixed px-space-md py-space-sm text-body-sm text-on-primary-fixed">
            {toast}
          </div>
        )}
        <Banner msg={error} />
        {!policy && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        {policy && (
          <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-2">
          <section className="flex items-start justify-between gap-4 rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-5">
            <div className="flex gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/10 text-primary">
                <Icon name="verified_user" size={22} />
              </div>
              <div>
                <h2 id="tfa-title" className="text-body-semibold text-on-surface">
                  Đăng nhập 2 lớp cho chủ quán
                </h2>
                <p className="text-body-sm text-on-surface-variant">Sau khi nhập đúng mật khẩu, chủ quán phải nhập thêm mã 6 số gửi tới email. Giảm rủi ro lộ mật khẩu.</p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={policy.bossTwoFactorRequired}
              aria-labelledby="tfa-title"
              disabled={busy}
              onClick={toggle}
              className={`relative h-7 w-12 shrink-0 cursor-pointer rounded-full transition-colors disabled:opacity-60 ${policy.bossTwoFactorRequired ? 'bg-primary-container' : 'bg-surface-container-highest'}`}
            >
              <span className={`absolute top-1 left-1 h-5 w-5 rounded-full bg-surface-container-lowest shadow transition-transform ${policy.bossTwoFactorRequired ? 'translate-x-5' : ''}`} />
            </button>
          </section>
          <section aria-label="Cách đăng nhập 2 lớp hoạt động" className="space-y-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-5">
            <h2 className="text-body-semibold text-on-surface">Khi bật, chủ quán đăng nhập thế nào?</h2>
            <ol className="space-y-space-sm">
              {['Nhập email và mật khẩu như bình thường.', 'Mở email, lấy mã 6 số hệ thống vừa gửi.', 'Nhập mã để vào quán.'].map((step, i) => (
                <li key={step} className="flex items-center gap-space-md rounded-xl bg-surface-container-low p-space-md text-body-sm text-on-surface">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-container text-body-sm font-bold text-on-primary">{i + 1}</span>
                  {step}
                </li>
              ))}
            </ol>
          </section>
          </div>
        )}
      </div>
    </AdminLayout>
  )
}
