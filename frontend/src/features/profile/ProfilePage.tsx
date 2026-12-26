import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { AuthUser } from '../../api/auth'
import { ApiError, clearTokens } from '../../api/client'
import { emitStoreBrandChanged, getProfile, readImageFile, requestPhoneChange, setAvatar, setStoreLogo, updateMyStore, updateProfile, verifyPhoneChange } from '../../api/profile'
import type { Profile } from '../../api/profile'
import { Icon } from '../../components/Icon'
import AdminLayout from '../admin/AdminLayout'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner, FieldError } from '../admin/adminUi'
import { genericError, inputCls } from '../admin/adminUiUtils'
import CustomerLayout from '../customer/CustomerLayout'
import type { CustomerPage } from '../customer/CustomerLayout'
import { fmtPoints, tierLabel } from '../customer/format'

// Trang Hồ sơ cá nhân (UC-07, docs-api/profile.yaml) dùng chung mọi vai trò:
// khách hiển thị trong khung giao diện khách, nhân sự / admin trong khung quản trị.
// Sửa họ tên + địa chỉ (lưu ngay); đổi SĐT: nhập số mới → mã 6 số gửi về email → nhập mã.

const ROLE_LABEL: Record<Profile['role'], string> = { CUSTOMER: 'Khách hàng', STAFF: 'Nhân viên', BOSS: 'Chủ quán', ADMIN: 'Quản trị hệ thống' }
const RESEND_SECONDS = 60
const fmtDate = (iso: string) => new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso))
const fieldErrors = (err: unknown) => {
  const out: Record<string, string> = {}
  if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') for (const d of err.details) if (d.field && d.message) out[d.field.replace(/^body\./, '')] ??= d.message
  return out
}

type Props = {
  user: AuthUser
  onLogout: () => void
  onUserUpdated: (user: AuthUser) => void
  onNavigateAdmin?: (page: AdminPage) => void
  onNavigateCustomer?: (page: CustomerPage) => void
}

export default function ProfilePage({ user, onLogout, onUserUpdated, onNavigateAdmin = () => {}, onNavigateCustomer = () => {} }: Props) {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const logoutRef = useRef(onLogout)
  const logout = () => {
    clearTokens()
    onLogout()
  }
  const isAuth = (err: unknown) => err instanceof ApiError && err.code === 'UNAUTHENTICATED'

  useEffect(() => {
    const ctrl = new AbortController()
    getProfile(ctrl.signal)
      .then(setProfile)
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (isAuth(err)) {
          clearTokens()
          logoutRef.current()
          return
        }
        setLoadError(genericError(err))
      })
    return () => ctrl.abort()
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  // Hồ sơ đổi → cập nhật thông tin đăng nhập đang lưu (tên trên header, SĐT)
  const applied = (p: Profile, msg: string) => {
    setProfile(p)
    setToast(msg)
    onUserUpdated({
      ...user,
      fullName: p.fullName,
      phone: p.phone,
      avatarUrl: p.avatarUrl,
      store: user.store && p.store && user.store.id === p.store.id ? { ...user.store, name: p.store.name, logoUrl: p.store.logoUrl } : user.store,
    })
  }

  const body = (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-space-lg pb-space-xl">
      <div>
        <h1 className="text-headline-xl-mobile text-on-surface md:text-headline-lg">Hồ sơ cá nhân</h1>
        <p className="text-body-sm text-on-surface-variant">Cập nhật họ tên, số điện thoại và địa chỉ của bạn.</p>
      </div>
      {toast && (
        <div role="status" className="animate-slide-down rounded-lg bg-primary-fixed px-space-md py-space-sm text-body-sm text-on-primary-fixed">
          {toast}
        </div>
      )}
      <Banner msg={loadError} />
      {!profile && !loadError && (
        <p role="status" className="py-space-lg text-center text-body-sm text-on-surface-variant">
          Đang tải hồ sơ…
        </p>
      )}
      {profile && (
        <>
          <Card title="Ảnh đại diện" icon="account_circle">
            <ImagePicker
              kind="avatar"
              url={profile.avatarUrl}
              label="ảnh đại diện"
              hint="Hiện ở góc trên màn hình của bạn."
              upload={setAvatar}
              onAuthError={logout}
              onDone={(p, removed) => applied(p, removed ? 'Đã gỡ ảnh đại diện.' : 'Đã cập nhật ảnh đại diện.')}
            />
          </Card>
          {profile.role === 'BOSS' && profile.store && (
            <StoreInfoForm
              key={`${profile.store.name}|${profile.store.address}|${profile.store.phone}`}
              store={profile.store}
              onAuthError={logout}
              onSaved={(p, changed) => {
                applied(p, changed ? 'Đã lưu thông tin quán.' : 'Không có thay đổi nào.')
                if (changed) emitStoreBrandChanged()
              }}
            />
          )}
          {profile.role === 'BOSS' && profile.store && (
            <Card title="Logo quán" icon="storefront">
              <ImagePicker
                kind="logo"
                url={profile.store.logoUrl}
                label="logo quán"
                hint={`Logo của ${profile.store.name}, hiện trên giao diện khách hàng (góc trên và danh sách chọn quán). Nên dùng ảnh vuông.`}
                upload={setStoreLogo}
                onAuthError={logout}
                onDone={(p, removed) => {
                  applied(p, removed ? 'Đã gỡ logo quán.' : 'Đã cập nhật logo quán.')
                  emitStoreBrandChanged()
                }}
              />
            </Card>
          )}
          <AccountCard profile={profile} />
          <InfoForm profile={profile} onAuthError={logout} onSaved={(p, changed) => applied(p, changed ? 'Đã lưu thông tin cá nhân.' : 'Không có thay đổi nào.')} />
          <PhoneSection profile={profile} onAuthError={logout} onChanged={(p) => applied(p, 'Đã đổi số điện thoại.')} />
        </>
      )}
    </div>
  )

  if (user.role === 'CUSTOMER')
    return (
      <CustomerLayout page="profile" customer={profile?.customer ?? null} onNavigate={onNavigateCustomer} onLogout={logout}>
        {body}
      </CustomerLayout>
    )
  return (
    <AdminLayout page="profile" user={profile ? { ...user, fullName: profile.fullName, avatarUrl: profile.avatarUrl, store: profile.store ?? user.store } : user} onNavigate={onNavigateAdmin} onLogout={logout}>
      {body}
    </AdminLayout>
  )
}

function Card({ title, icon, children }: { title: string; icon: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm md:p-space-lg">
      <h2 className="flex items-center gap-2 text-body-semibold text-on-surface">
        <Icon name={icon} size={20} className="text-primary" />
        {title}
      </h2>
      {children}
    </section>
  )
}

function AccountCard({ profile }: { profile: Profile }) {
  const rows: [string, ReactNode][] = [
    ['Email đăng nhập', profile.email ?? 'Chưa có (đăng nhập bằng số điện thoại)'],
    ['Vai trò', ROLE_LABEL[profile.role]],
    ...(profile.store ? ([['Quán', `${profile.store.code} · ${profile.store.name}`]] as [string, ReactNode][]) : []),
    ...(profile.staff ? ([['Mã nhân viên', `${profile.staff.employeeCode}${profile.staff.position ? ` · ${profile.staff.position}` : ''}`]] as [string, ReactNode][]) : []),
    ...(profile.customer
      ? ([
          ['Mã hội viên', profile.customer.customerCode],
          ['Hạng · Điểm', `${tierLabel(profile.customer.customerTier)} · ${fmtPoints(profile.customer.pointBalance)} điểm`],
        ] as [string, ReactNode][])
      : []),
    ['Đăng nhập Google', profile.googleLinked ? 'Đã liên kết' : 'Chưa liên kết'],
    ['Tham gia từ', fmtDate(profile.createdAt)],
  ]
  return (
    <Card title="Tài khoản" icon="badge">
      <dl className="grid grid-cols-1 gap-x-space-lg gap-y-3 sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt className="text-caption text-on-surface-variant">{k}</dt>
            <dd className="text-body-sm font-medium break-words text-on-surface">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="text-caption text-on-surface-variant">Email, vai trò, mã và điểm không tự sửa được. Cần thay đổi, vui lòng liên hệ quán.</p>
    </Card>
  )
}

function InfoForm({ profile, onSaved, onAuthError }: { profile: Profile; onSaved: (p: Profile, changed: boolean) => void; onAuthError: () => void }) {
  const [fullName, setFullName] = useState(profile.fullName)
  const [address, setAddress] = useState(profile.address ?? '')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const dirty = fullName.trim() !== profile.fullName || address.trim() !== (profile.address ?? '')

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const errs: Record<string, string> = {}
    if (fullName.trim().length < 2) errs.fullName = 'Họ tên tối thiểu 2 ký tự'
    else if (fullName.trim().length > 100) errs.fullName = 'Họ tên tối đa 100 ký tự'
    if (address.trim().length > 255) errs.address = 'Địa chỉ tối đa 255 ký tự'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    setBanner(null)
    try {
      const r = await updateProfile({ fullName: fullName.trim(), address: address.trim() || null })
      setFullName(r.profile.fullName)
      setAddress(r.profile.address ?? '')
      onSaved(r.profile, r.changedFields.length > 0)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      const fe = fieldErrors(err)
      if (Object.keys(fe).length) setErrors(fe)
      else setBanner(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title="Thông tin cá nhân" icon="person">
      <form noValidate onSubmit={submit} className="space-y-space-md">
        <Banner msg={banner} />
        <div>
          <label htmlFor="pf-name" className="mb-1 block text-body-sm font-medium text-on-surface">
            Họ tên <span className="text-error">*</span>
          </label>
          <input
            id="pf-name"
            value={fullName}
            maxLength={100}
            autoComplete="name"
            onChange={(e) => setFullName(e.target.value)}
            aria-invalid={Boolean(errors.fullName)}
            aria-describedby={errors.fullName ? 'pf-name-err' : undefined}
            className={inputCls(Boolean(errors.fullName))}
          />
          <FieldError id="pf-name-err" msg={errors.fullName} />
        </div>
        <div>
          <label htmlFor="pf-address" className="mb-1 block text-body-sm font-medium text-on-surface">
            Địa chỉ
          </label>
          <textarea
            id="pf-address"
            rows={2}
            maxLength={255}
            value={address}
            autoComplete="street-address"
            placeholder="Ví dụ: 12 Lê Lợi, P. Bến Nghé, Q.1, TP.HCM"
            onChange={(e) => setAddress(e.target.value)}
            aria-invalid={Boolean(errors.address)}
            aria-describedby={errors.address ? 'pf-address-err' : undefined}
            className={inputCls(Boolean(errors.address))}
          />
          <FieldError id="pf-address-err" msg={errors.address} />
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={busy || !dirty} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:cursor-not-allowed disabled:opacity-50">
            {busy ? 'Đang lưu...' : 'Lưu thay đổi'}
          </button>
        </div>
      </form>
    </Card>
  )
}

function PhoneSection({ profile, onChanged, onAuthError }: { profile: Profile; onChanged: (p: Profile) => void; onAuthError: () => void }) {
  const [step, setStep] = useState<'view' | 'enter' | 'code'>('view')
  const [phone, setPhone] = useState('')
  const [sent, setSent] = useState<{ phone: string; email: string } | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [wait, setWait] = useState(0)

  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait((w) => w - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])

  const reset = () => {
    setStep('view')
    setPhone('')
    setCode('')
    setSent(null)
    setError(null)
  }
  const handle = (err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
    if (err instanceof ApiError && err.code === 'RATE_LIMITED') {
      const retry = Number(err.details[0]?.retryAfter ?? 0)
      if (retry > 0) setWait(retry)
    }
    setError(err instanceof ApiError && ['VALIDATION_ERROR', 'DUPLICATE', 'RATE_LIMITED'].includes(err.code) ? (fieldErrors(err).phone ?? fieldErrors(err).code ?? err.message) : genericError(err))
  }

  async function send(e?: FormEvent) {
    e?.preventDefault()
    if (busy) return
    const target = sent?.phone ?? phone.trim()
    if (!target) return setError('Vui lòng nhập số điện thoại mới')
    setBusy(true)
    setError(null)
    try {
      const r = await requestPhoneChange(target)
      setSent({ phone: r.phone, email: r.email })
      setStep('code')
      setWait(RESEND_SECONDS)
    } catch (err) {
      handle(err)
    } finally {
      setBusy(false)
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault()
    if (busy || !sent) return
    if (!/^\d{6}$/.test(code)) return setError('Mã xác nhận gồm 6 chữ số')
    setBusy(true)
    setError(null)
    try {
      const p = await verifyPhoneChange(sent.phone, code)
      reset()
      onChanged(p)
    } catch (err) {
      handle(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title="Số điện thoại" icon="call">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-caption text-on-surface-variant">Số hiện tại</p>
          <p className="text-body-semibold text-on-surface">{profile.phone ?? 'Chưa có'}</p>
        </div>
        {step === 'view' && profile.email && (
          <button type="button" onClick={() => setStep('enter')} className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-primary hover:bg-surface-container-high">
            Đổi số điện thoại
          </button>
        )}
      </div>
      {!profile.email && <p className="text-caption text-on-surface-variant">Đây là số đăng nhập của bạn. Muốn đổi số, hãy nhờ quán đổi giúp.</p>}
      {profile.role === 'CUSTOMER' && step === 'view' && (
        <p className="text-caption text-on-surface-variant">Thu ngân tìm thẻ hội viên của bạn theo số này để tích điểm.</p>
      )}

      {step === 'enter' && (
        <form noValidate onSubmit={send} className="space-y-3">
          <div>
            <label htmlFor="pf-phone" className="mb-1 block text-body-sm font-medium text-on-surface">
              Số điện thoại mới
            </label>
            <input id="pf-phone" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls(Boolean(error))} aria-invalid={Boolean(error)} />
          </div>
          {error && (
            <p role="alert" className="animate-shake text-caption text-error">
              {error}
            </p>
          )}
          <p className="text-caption text-on-surface-variant">Chúng tôi sẽ gửi mã xác nhận 6 số về email {profile.email}.</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={reset} className="cursor-pointer rounded-lg px-3 py-2 text-body-sm text-on-surface-variant hover:bg-surface-container">
              Huỷ
            </button>
            <button type="submit" disabled={busy || wait > 0} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-50">
              {busy ? 'Đang gửi...' : wait > 0 ? `Gửi mã (${wait}s)` : 'Gửi mã xác nhận'}
            </button>
          </div>
        </form>
      )}

      {step === 'code' && sent && (
        <form noValidate onSubmit={verify} className="space-y-3">
          <p className="rounded-lg bg-surface-container-low px-3 py-2 text-body-sm text-on-surface">
            Đã gửi mã xác nhận đổi sang số <strong>{sent.phone}</strong> tới email <strong>{sent.email}</strong>. Mã có hiệu lực 10 phút.
          </p>
          <div>
            <label htmlFor="pf-code" className="mb-1 block text-body-sm font-medium text-on-surface">
              Mã xác nhận
            </label>
            <input
              id="pf-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className={`${inputCls(Boolean(error))} tracking-[0.4em]`}
              aria-invalid={Boolean(error)}
            />
          </div>
          {error && (
            <p role="alert" className="animate-shake text-caption text-error">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" disabled={busy || wait > 0} onClick={() => send()} className="cursor-pointer text-body-sm font-semibold text-primary hover:underline disabled:cursor-not-allowed disabled:text-on-surface-variant disabled:no-underline">
              {wait > 0 ? `Gửi lại mã sau ${wait}s` : 'Gửi lại mã'}
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={reset} className="cursor-pointer rounded-lg px-3 py-2 text-body-sm text-on-surface-variant hover:bg-surface-container">
                Huỷ
              </button>
              <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-50">
                {busy ? 'Đang xác nhận...' : 'Xác nhận đổi số'}
              </button>
            </div>
          </div>
        </form>
      )}
    </Card>
  )
}

// Chọn ảnh (JPG / PNG / WEBP ≤ 2MB) → tải lên Cloudinary qua backend; "Gỡ" xoá ảnh. Ảnh cũ backend tự xoá.
function ImagePicker({
  kind,
  url,
  label,
  hint,
  upload,
  onDone,
  onAuthError,
}: {
  kind: 'avatar' | 'logo'
  url: string | null
  label: string
  hint: string
  upload: (dataUrl: string | null) => Promise<Profile>
  onDone: (p: Profile, removed: boolean) => void
  onAuthError: () => void
}) {
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const inputId = `pf-${kind}-file`

  async function run(action: 'upload' | 'remove', file?: File) {
    if (busy) return
    setError(null)
    setBusy(action)
    try {
      const dataUrl = file ? await readImageFile(file) : null
      onDone(await upload(dataUrl), action === 'remove')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      setError(err instanceof ApiError ? (fieldErrors(err).dataUrl ?? genericError(err)) : err instanceof Error ? err.message : genericError(err))
    } finally {
      setBusy(null)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const shape = kind === 'avatar' ? 'rounded-full' : 'rounded-xl'
  return (
    <div className="flex flex-col gap-space-md sm:flex-row sm:items-center">
      <div className={`flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden bg-surface-container-high ${shape}`}>
        {url ? (
          <img src={url} alt={label.charAt(0).toUpperCase() + label.slice(1)} className="h-full w-full object-cover" />
        ) : (
          <Icon name={kind === 'avatar' ? 'person' : 'storefront'} size={40} className="text-outline" />
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-body-sm text-on-surface-variant">{hint} JPG, PNG hoặc WEBP, tối đa 2MB.</p>
        <div className="flex flex-wrap gap-2">
          <label
            htmlFor={inputId}
            className={`cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary ${busy ? 'pointer-events-none opacity-60' : ''}`}
          >
            {busy === 'upload' ? 'Đang tải lên...' : url ? `Đổi ${label}` : `Tải ${label} lên`}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            disabled={Boolean(busy)}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void run('upload', f)
            }}
          />
          {url && (
            <button type="button" disabled={Boolean(busy)} onClick={() => run('remove')} className="cursor-pointer rounded-lg px-3 py-2 text-body-sm font-semibold text-error hover:bg-error-container disabled:opacity-60">
              {busy === 'remove' ? 'Đang gỡ...' : `Gỡ ${label}`}
            </button>
          )}
        </div>
        {error && (
          <p role="alert" className="animate-shake text-caption text-error">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}

// Chủ quán sửa thông tin quán: tên (hiện ở góc trái giao diện khách + nhân viên, danh sách chọn quán), địa chỉ, SĐT
function StoreInfoForm({
  store,
  onSaved,
  onAuthError,
}: {
  store: NonNullable<Profile['store']>
  onSaved: (p: Profile, changed: boolean) => void
  onAuthError: () => void
}) {
  const [v, setV] = useState({ name: store.name, address: store.address ?? '', phone: store.phone ?? '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const dirty = v.name.trim() !== store.name || v.address.trim() !== (store.address ?? '') || v.phone.trim() !== (store.phone ?? '')
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((p) => ({ ...p, [k]: e.target.value }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const errs: Record<string, string> = {}
    const name = v.name.trim()
    if (name.length < 2) errs.name = 'Tên quán tối thiểu 2 ký tự'
    else if (name.length > 100) errs.name = 'Tên quán tối đa 100 ký tự'
    if (v.address.trim().length > 200) errs.address = 'Địa chỉ tối đa 200 ký tự'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    setBanner(null)
    try {
      const r = await updateMyStore({ name, address: v.address.trim() || null, phone: v.phone.trim() || null })
      onSaved(r.profile, r.changed)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      const fe = fieldErrors(err)
      if (Object.keys(fe).length) setErrors(fe)
      else setBanner(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  const field = (k: keyof typeof v, label: string, extra: { required?: boolean; type?: string; hint?: string; max: number }) => (
    <div className={k === 'name' || k === 'address' ? 'sm:col-span-2' : ''}>
      <label htmlFor={`pf-store-${k}`} className="mb-1 block text-body-sm font-medium text-on-surface">
        {label} {extra.required && <span className="text-error">*</span>}
      </label>
      <input
        id={`pf-store-${k}`}
        type={extra.type ?? 'text'}
        value={v[k]}
        maxLength={extra.max}
        onChange={set(k)}
        aria-invalid={Boolean(errors[k])}
        aria-describedby={errors[k] ? `pf-store-${k}-err` : extra.hint ? `pf-store-${k}-hint` : undefined}
        className={inputCls(Boolean(errors[k]))}
      />
      {errors[k] ? (
        <FieldError id={`pf-store-${k}-err`} msg={errors[k]} />
      ) : (
        extra.hint && (
          <p id={`pf-store-${k}-hint`} className="mt-1 text-caption text-on-surface-variant">
            {extra.hint}
          </p>
        )
      )}
    </div>
  )

  return (
    <Card title="Thông tin quán" icon="store">
      <form noValidate onSubmit={submit} className="space-y-3">
        <Banner msg={banner} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field('name', 'Tên quán', { required: true, max: 100, hint: 'Hiện ở góc trái trên cùng của khách hàng và nhân viên, và trong danh sách chọn quán.' })}
          {field('address', 'Địa chỉ quán', { max: 200 })}
          {field('phone', 'Số điện thoại quán', { type: 'tel', max: 20, hint: 'Số di động hoặc số bàn (vd 028 3822 1234).' })}
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={busy || !dirty} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:cursor-not-allowed disabled:opacity-50">
            {busy ? 'Đang lưu...' : 'Lưu thông tin quán'}
          </button>
        </div>
      </form>
    </Card>
  )
}
