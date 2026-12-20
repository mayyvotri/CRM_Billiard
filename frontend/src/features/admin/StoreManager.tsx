import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { createStore, listStores, setStoreStatus, updateStore } from '../../api/stores'
import type { CreateStoreInput, Store, StoreListMeta, StoreStatus } from '../../api/stores'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtDateTime, fmtPoints } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn "Quản lý quán & Chủ quán" (ADMIN, quyền store.manage), docs-api/stores.yaml. Nhiều quán chốt 14/12/2026:
// - Admin mở quán kèm tài khoản chủ quán (mật khẩu tạm chỉ hiện 1 lần), sửa thông tin, khoá / mở khoá quán.
// - Chỉ thấy số liệu tổng hợp (số khách, nhân viên, doanh thu tháng); KHÔNG làm nghiệp vụ của quán.
// Chưa có màn Stitch riêng: dựng theo khuôn các màn quản trị sẵn có (thẻ số liệu + bảng + hộp thoại).

const SEARCH_DEBOUNCE_MS = 300
const STATUS_BADGE: Record<StoreStatus, { label: string; cls: string }> = {
  ACTIVE: { label: 'Đang hoạt động', cls: 'bg-primary-fixed text-on-primary-fixed' },
  LOCKED: { label: 'Đang khoá', cls: 'bg-error-container text-on-error-container' },
}
const TABS: { value: StoreStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'ACTIVE', label: 'Đang hoạt động' },
  { value: 'LOCKED', label: 'Đang khoá' },
]
const money = (n: number) => `${fmtPoints(n)} đ`

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void; onOpenStore?: (id: string) => void }
type ListResult = { key: string; items: Store[]; meta: StoreListMeta | null; error: string | null }
type Dialog = { kind: 'create' } | { kind: 'edit'; store: Store } | { kind: 'lock'; store: Store } | { kind: 'unlock'; store: Store } | { kind: 'created'; store: Store; tempPassword: string }

export default function StoreManager({ user, onLogout, onNavigate = () => {}, onOpenStore = () => {} }: Props) {
  const [tab, setTab] = useState<StoreStatus | 'all'>('all')
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<ListResult | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const key = JSON.stringify([tab, q, reload])
  const loading = list?.key !== key
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })

  useEffect(() => {
    const t = setTimeout(() => setQ(searchText.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [searchText])

  useEffect(() => {
    const ctrl = new AbortController()
    const [status, query] = JSON.parse(key) as [StoreStatus | 'all', string]
    listStores({ limit: 100, status: status === 'all' ? undefined : status, q: query || undefined }, ctrl.signal)
      .then(({ items, meta }) => setList({ key, items, meta, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setList((prev) => ({ key, items: [], meta: prev?.meta ?? null, error: genericError(err, 'Chỉ quản trị hệ thống mới quản lý được quán (store.manage).') }))
      })
    return () => ctrl.abort()
  }, [key])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const done = (msg: string) => {
    setToast(msg)
    setReload((r) => r + 1)
  }
  const authError = () => {
    clearTokens()
    onLogout()
  }

  const items = loading ? [] : (list?.items ?? [])
  const error = loading ? null : (list?.error ?? null)
  const summary = list?.meta?.summary ?? null
  const totals = items.reduce((a, s) => ({ customers: a.customers + s.stats.customers, revenue: a.revenue + s.stats.revenueThisMonth }), { customers: 0, revenue: 0 })

  return (
    <AdminLayout page="stores" user={user} onNavigate={onNavigate} onLogout={authError}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <nav aria-label="Đường dẫn" className="flex items-center gap-2 text-caption text-on-surface-variant">
              <span>Hệ thống</span>
              <Icon name="chevron_right" size={14} />
              <span className="text-body-sm-medium text-primary">Quản lý quán</span>
            </nav>
            <h1 className="mt-1 text-headline-xl-mobile text-on-surface md:text-headline-lg">Quản lý quán & Chủ quán</h1>
            <p className="text-body-sm text-on-surface-variant">Mỗi quán có chủ quán, nhân viên, hội viên, điểm và ưu đãi riêng. Quản trị viên chỉ xem số liệu tổng hợp.</p>
          </div>
          <button
            type="button"
            onClick={() => setDialog({ kind: 'create' })}
            className="flex cursor-pointer items-center gap-2 rounded-lg bg-primary-container px-4 py-2.5 text-body-sm font-semibold text-on-primary shadow-sm hover:bg-primary"
          >
            <Icon name="add_business" size={18} />
            Mở quán mới
          </button>
        </div>

        {toast && (
          <div role="status" className="animate-slide-down rounded-lg bg-primary-fixed px-space-md py-space-sm text-body-sm text-on-primary-fixed">
            {toast}
          </div>
        )}

        <section aria-label="Tổng quan" className="grid grid-cols-2 gap-space-md lg:grid-cols-4">
          <Stat label="Tổng số quán" value={summary ? fmtPoints(summary.total) : '—'} icon="storefront" />
          <Stat label="Đang hoạt động" value={summary ? fmtPoints(summary.active) : '—'} icon="check_circle" />
          <Stat label="Đang khoá" value={summary ? fmtPoints(summary.locked) : '—'} icon="lock" />
          <Stat label="Doanh thu tháng (đang lọc)" value={loading ? '—' : money(totals.revenue)} icon="payments" />
        </section>

        <section className="space-y-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="tablist" aria-label="Lọc trạng thái" className="flex gap-1 rounded-lg bg-surface-container-low p-1">
              {TABS.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.value}
                  onClick={() => setTab(t.value)}
                  className={`cursor-pointer rounded-md px-3 py-1.5 text-body-sm font-medium ${tab === t.value ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant'}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="relative w-full max-w-xs">
              <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
              <input
                type="search"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                aria-label="Tìm quán"
                placeholder="Tên quán, mã CH001, địa chỉ..."
                className="h-10 w-full rounded-lg bg-surface-container-low pr-3 pl-9 text-body-sm text-on-surface"
              />
            </div>
          </div>

          {loading && (
            <p role="status" className="py-space-lg text-center text-body-sm text-on-surface-variant">
              Đang tải danh sách quán…
            </p>
          )}
          {error && <Banner msg={error} />}
          {!loading && !error && items.length === 0 && (
            <p className="py-space-lg text-center text-body-sm text-on-surface-variant">{q || tab !== 'all' ? 'Không có quán nào khớp bộ lọc.' : 'Chưa có quán nào. Bấm "Mở quán mới" để bắt đầu.'}</p>
          )}
          {!loading && items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-body-sm">
                <thead>
                  <tr className="border-b border-surface-container text-caption text-on-surface-variant uppercase">
                    <th className="px-3 py-2 font-semibold">Quán</th>
                    <th className="px-3 py-2 font-semibold">Chủ quán</th>
                    <th className="px-3 py-2 text-right font-semibold">Hội viên</th>
                    <th className="px-3 py-2 text-right font-semibold">Nhân viên</th>
                    <th className="px-3 py-2 text-right font-semibold">Doanh thu tháng</th>
                    <th className="px-3 py-2 font-semibold">Trạng thái</th>
                    <th className="px-3 py-2 text-right font-semibold">Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((s) => (
                    <tr key={s.id} className="border-b border-surface-container last:border-0">
                      <td className="px-3 py-3 align-top">
                        <button type="button" onClick={() => onOpenStore(s.id)} className="cursor-pointer text-left font-semibold text-primary hover:underline">
                          {s.name}
                        </button>
                        <div className="text-caption text-on-surface-variant">
                          <span className="font-mono">{s.code}</span>
                          {s.address ? ` · ${s.address}` : ''}
                        </div>
                        <div className="text-caption text-outline">Mở ngày {fmtDate(s.createdAt)}</div>
                      </td>
                      <td className="px-3 py-3 align-top">
                        {s.owner ? (
                          <>
                            <div className="font-medium text-on-surface">{s.owner.fullName}</div>
                            <div className="text-caption text-on-surface-variant">{s.owner.email}</div>
                            <div className="text-caption text-outline">
                              {s.owner.mustChangePassword ? 'Chưa đổi mật khẩu tạm' : s.owner.lastLoginAt ? `Đăng nhập ${fmtDateTime(s.owner.lastLoginAt)}` : 'Chưa đăng nhập'}
                            </div>
                          </>
                        ) : (
                          <span className="text-caption text-error">Chưa có chủ quán</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right align-top tabular-nums">{fmtPoints(s.stats.customers)}</td>
                      <td className="px-3 py-3 text-right align-top tabular-nums">{fmtPoints(s.stats.staff)}</td>
                      <td className="px-3 py-3 text-right align-top tabular-nums">
                        {money(s.stats.revenueThisMonth)}
                        <div className="text-caption text-outline">{fmtPoints(s.stats.invoicesThisMonth)} hoá đơn</div>
                      </td>
                      <td className="px-3 py-3 align-top">
                        <span className={`rounded-full px-2 py-0.5 text-label-badge ${STATUS_BADGE[s.status].cls}`}>{STATUS_BADGE[s.status].label}</span>
                        {s.status === 'LOCKED' && s.lockReason && <div className="mt-1 max-w-[180px] text-caption text-on-surface-variant">Lý do: {s.lockReason}</div>}
                      </td>
                      <td className="px-3 py-3 text-right align-top whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setDialog({ kind: 'edit', store: s })}
                          aria-label={`Sửa ${s.name}`}
                          className="cursor-pointer rounded-lg px-2.5 py-1 text-caption font-semibold text-primary hover:bg-surface-container"
                        >
                          Sửa
                        </button>
                        {s.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            onClick={() => setDialog({ kind: 'lock', store: s })}
                            aria-label={`Khoá ${s.name}`}
                            className="cursor-pointer rounded-lg px-2.5 py-1 text-caption font-semibold text-error hover:bg-error-container"
                          >
                            Khoá
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setDialog({ kind: 'unlock', store: s })}
                            aria-label={`Mở khoá ${s.name}`}
                            className="cursor-pointer rounded-lg px-2.5 py-1 text-caption font-semibold text-primary hover:bg-surface-container"
                          >
                            Mở khoá
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {dialog?.kind === 'create' && (
        <CreateStoreDialog
          onClose={() => setDialog(null)}
          onAuthError={authError}
          onCreated={(store, tempPassword) => {
            setReload((r) => r + 1)
            if (tempPassword) setDialog({ kind: 'created', store, tempPassword })
            else {
              setDialog(null)
              setToast(`Đã mở quán ${store.name} (${store.code}).`)
            }
          }}
        />
      )}
      {dialog?.kind === 'created' && <CreatedDialog store={dialog.store} tempPassword={dialog.tempPassword} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'edit' && (
        <EditStoreDialog
          store={dialog.store}
          onClose={() => setDialog(null)}
          onAuthError={authError}
          onSaved={(msg) => {
            setDialog(null)
            done(msg)
          }}
        />
      )}
      {(dialog?.kind === 'lock' || dialog?.kind === 'unlock') && (
        <StatusDialog
          store={dialog.store}
          lock={dialog.kind === 'lock'}
          onClose={() => setDialog(null)}
          onAuthError={authError}
          onSaved={(msg) => {
            setDialog(null)
            done(msg)
          }}
        />
      )}
    </AdminLayout>
  )
}

function Stat({ label, value, icon }: { label: string; value: string; icon: string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface-container-high text-primary">
        <Icon name={icon} size={20} />
      </div>
      <div>
        <div className="text-caption text-on-surface-variant">{label}</div>
        <div className="text-headline-sm font-bold text-on-surface tabular-nums">{value}</div>
      </div>
    </div>
  )
}

// Lỗi VALIDATION_ERROR: details[].field "body.owner.email" → khoá "owner.email"
function fieldErrorsOf(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError) || err.code !== 'VALIDATION_ERROR') return {}
  const out: Record<string, string> = {}
  for (const d of err.details) if (d.field && d.message) out[d.field.replace(/^body\./, '')] ??= d.message
  return out
}

function TextField({ id, label, value, onChange, error, type = 'text', placeholder, required = false }: { id: string; label: string; value: string; onChange: (v: string) => void; error?: string; type?: string; placeholder?: string; required?: boolean }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-body-sm font-medium text-on-surface">
        {label}
        {required && <span className="text-error"> *</span>}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-err` : undefined}
        className={inputCls(Boolean(error))}
      />
      <FieldError id={`${id}-err`} msg={error} />
    </div>
  )
}

function CreateStoreDialog({ onClose, onCreated, onAuthError }: { onClose: () => void; onCreated: (store: Store, tempPassword: string | null) => void; onAuthError: () => void }) {
  const [v, setV] = useState({ name: '', address: '', phone: '', ownerName: '', ownerEmail: '', ownerPhone: '', ownerPassword: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof v) => (val: string) => setV((p) => ({ ...p, [k]: val }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const errs: Record<string, string> = {}
    if (v.name.trim().length < 2) errs.name = 'Tên quán tối thiểu 2 ký tự'
    if (v.ownerName.trim().length < 2) errs['owner.fullName'] = 'Họ tên chủ quán tối thiểu 2 ký tự'
    if (!/^\S+@\S+\.\S+$/.test(v.ownerEmail.trim())) errs['owner.email'] = 'Email không hợp lệ'
    if (!v.ownerPhone.trim()) errs['owner.phone'] = 'Vui lòng nhập SĐT chủ quán'
    setErrors(errs)
    if (Object.keys(errs).length) return
    const input: CreateStoreInput = {
      name: v.name.trim(),
      ...(v.address.trim() ? { address: v.address.trim() } : {}),
      ...(v.phone.trim() ? { phone: v.phone.trim() } : {}),
      owner: { fullName: v.ownerName.trim(), email: v.ownerEmail.trim(), phone: v.ownerPhone.trim(), ...(v.ownerPassword ? { password: v.ownerPassword } : {}) },
    }
    setBusy(true)
    setBanner(null)
    try {
      const r = await createStore(input)
      onCreated(r.store, r.tempPassword)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      const fe = fieldErrorsOf(err)
      if (Object.keys(fe).length) setErrors(fe)
      else setBanner(err instanceof ApiError && err.code === 'DUPLICATE' ? err.message || 'Email hoặc SĐT chủ quán đã được dùng.' : genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Mở quán mới"
      subtitle="Tạo quán và tài khoản chủ quán cùng lúc"
      icon="add_business"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      wide
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            {busy ? 'Đang tạo...' : 'Mở quán'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-body-sm font-semibold text-on-surface">Thông tin quán</legend>
        <div className="sm:col-span-2">
          <TextField id="store-name" label="Tên quán" required value={v.name} onChange={set('name')} error={errors.name} placeholder="Điểm Hẹn Quận 7" />
        </div>
        <TextField id="store-address" label="Địa chỉ" value={v.address} onChange={set('address')} error={errors.address} />
        <TextField id="store-phone" label="SĐT quán" type="tel" value={v.phone} onChange={set('phone')} error={errors.phone} />
      </fieldset>
      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-body-sm font-semibold text-on-surface">Tài khoản chủ quán</legend>
        <div className="sm:col-span-2">
          <TextField id="owner-name" label="Họ tên chủ quán" required value={v.ownerName} onChange={set('ownerName')} error={errors['owner.fullName']} />
        </div>
        <TextField id="owner-email" label="Email đăng nhập" type="email" required value={v.ownerEmail} onChange={set('ownerEmail')} error={errors['owner.email']} />
        <TextField id="owner-phone" label="SĐT chủ quán" type="tel" required value={v.ownerPhone} onChange={set('ownerPhone')} error={errors['owner.phone']} />
        <div className="sm:col-span-2">
          <TextField id="owner-password" label="Mật khẩu (để trống = tạo mật khẩu tạm)" type="password" value={v.ownerPassword} onChange={set('ownerPassword')} error={errors['owner.password']} />
          <p className="mt-1 text-caption text-on-surface-variant">Mật khẩu tạm buộc chủ quán đổi ở lần đăng nhập đầu.</p>
        </div>
      </fieldset>
    </Modal>
  )
}

function CreatedDialog({ store, tempPassword, onClose }: { store: Store; tempPassword: string; onClose: () => void }) {
  return (
    <Modal
      title="Đã mở quán"
      subtitle={`${store.name} (${store.code})`}
      icon="check_circle"
      iconCls="bg-primary-fixed text-on-primary-fixed"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onClose()
      }}
      footer={
        <button type="submit" className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary">
          Tôi đã lưu mật khẩu
        </button>
      }
    >
      <p className="text-body-sm text-on-surface">
        Gửi cho chủ quán <strong>{store.owner?.fullName}</strong> ({store.owner?.email}) mật khẩu tạm dưới đây. Mật khẩu chỉ hiện <strong>một lần</strong>.
      </p>
      <div aria-label="Mật khẩu tạm" className="rounded-lg bg-surface-container-low px-4 py-3 text-center font-mono text-headline-sm font-bold tracking-wider text-primary select-all">
        {tempPassword}
      </div>
    </Modal>
  )
}

export function EditStoreDialog({ store, onClose, onSaved, onAuthError }: { store: Store; onClose: () => void; onSaved: (msg: string) => void; onAuthError: () => void }) {
  const [v, setV] = useState({ name: store.name, address: store.address ?? '', phone: store.phone ?? '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof v) => (val: string) => setV((p) => ({ ...p, [k]: val }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (v.name.trim().length < 2) return setErrors({ name: 'Tên quán tối thiểu 2 ký tự' })
    setBusy(true)
    setBanner(null)
    try {
      const r = await updateStore(store.id, { name: v.name.trim(), address: v.address.trim() || null, phone: v.phone.trim() || null })
      onSaved(r.changed ? `Đã cập nhật quán ${r.store.name}.` : 'Không có thay đổi nào.')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      const fe = fieldErrorsOf(err)
      if (Object.keys(fe).length) setErrors(fe)
      else setBanner(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Sửa thông tin quán"
      subtitle={store.code}
      icon="edit"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Lưu thay đổi'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <TextField id="edit-name" label="Tên quán" required value={v.name} onChange={set('name')} error={errors.name} />
      <TextField id="edit-address" label="Địa chỉ" value={v.address} onChange={set('address')} error={errors.address} />
      <TextField id="edit-phone" label="SĐT quán" type="tel" value={v.phone} onChange={set('phone')} error={errors.phone} />
    </Modal>
  )
}

export function StatusDialog({ store, lock, onClose, onSaved, onAuthError }: { store: Store; lock: boolean; onClose: () => void; onSaved: (msg: string) => void; onAuthError: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (lock && reason.trim().length < 3) return setError('Vui lòng nhập lý do khoá quán (tối thiểu 3 ký tự)')
    setBusy(true)
    setBanner(null)
    try {
      const r = await setStoreStatus(store.id, lock ? 'LOCKED' : 'ACTIVE', lock ? reason.trim() : undefined)
      onSaved(lock ? `Đã khoá quán ${store.name}. Đã đăng xuất ${r.revokedSessions} phiên của chủ quán và nhân viên.` : `Đã mở khoá quán ${store.name}.`)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      setBanner(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={lock ? 'Khoá quán' : 'Mở khoá quán'}
      subtitle={`${store.name} (${store.code})`}
      icon={lock ? 'lock' : 'lock_open'}
      iconCls={lock ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed text-on-primary-fixed'}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className={`cursor-pointer rounded-lg px-4 py-2 text-body-sm font-semibold disabled:opacity-60 ${lock ? 'bg-error text-on-error' : 'bg-primary-container text-on-primary'}`}>
            {busy ? 'Đang xử lý...' : lock ? 'Xác nhận khoá' : 'Mở khoá'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      {lock ? (
        <>
          <p className="text-body-sm text-on-surface">
            Chủ quán và nhân viên sẽ bị đăng xuất và không đăng nhập được cho đến khi mở khoá. Khách không chọn được quán này. Dữ liệu điểm, hoá đơn vẫn được giữ nguyên.
          </p>
          <div>
            <label htmlFor="lock-reason" className="mb-1 block text-body-sm font-medium text-on-surface">
              Lý do khoá <span className="text-error">*</span>
            </label>
            <textarea
              id="lock-reason"
              rows={3}
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'lock-reason-err' : undefined}
              className={inputCls(Boolean(error))}
            />
            <FieldError id="lock-reason-err" msg={error} />
          </div>
        </>
      ) : (
        <p className="text-body-sm text-on-surface">Chủ quán và nhân viên đăng nhập lại được; khách chọn lại được quán này.</p>
      )}
    </Modal>
  )
}
