import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { getAlertSettings, listAlerts, resolveAlert, scanAlerts, updateAlertSettings } from '../../api/admin'
import type { AlertSettings, AlertType, AnomalyAlert } from '../../api/admin'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { emitNotificationsChanged, fmtDateTime, fmtPoints } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn "Cảnh báo bất thường" của ADMIN (F1, docs-api/admin.yaml), chốt 14/12/2026:
// job mỗi giờ quét mọi quán theo ngưỡng chung; Admin xem, đánh dấu đã xử lý (kèm ghi chú), quét ngay, chỉnh ngưỡng.

const TYPE_ICON: Record<AlertType, string> = {
  POINTS_SPIKE: 'trending_up',
  MANUAL_ADJUSTMENTS: 'tune',
  REFUND_RATE: 'currency_exchange',
  LOGIN_LOCKOUT: 'lock_person',
}
type Tab = 'OPEN' | 'RESOLVED'
type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void; onOpenStore?: (id: string) => void }

export default function AlertsCenter({ user, onLogout, onNavigate = () => {}, onOpenStore = () => {} }: Props) {
  const [tab, setTab] = useState<Tab>('OPEN')
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<{ key: string; items: AnomalyAlert[]; openCount: number | null; error: string | null } | null>(null)
  const [resolving, setResolving] = useState<AnomalyAlert | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  const logout = () => {
    clearTokens()
    onLogout()
  }
  const isAuth = (err: unknown) => err instanceof ApiError && err.code === 'UNAUTHENTICATED'

  const key = JSON.stringify([tab, reload])
  const loading = result?.key !== key
  useEffect(() => {
    const ctrl = new AbortController()
    const [status] = JSON.parse(key) as [Tab]
    listAlerts({ status, limit: 100 }, ctrl.signal)
      .then(({ items, meta }) => setResult({ key, items, openCount: meta.openCount, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (isAuth(err)) {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setResult((p) => ({ key, items: [], openCount: p?.openCount ?? null, error: genericError(err, 'Chỉ quản trị hệ thống mới xem được cảnh báo.') }))
      })
    return () => ctrl.abort()
  }, [key])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  async function scan() {
    if (scanning) return
    setScanning(true)
    try {
      const r = await scanAlerts()
      setToast(r.created ? `Đã quét ${r.scanned} quán: ${r.created} cảnh báo mới.` : `Đã quét ${r.scanned} quán: không có cảnh báo mới.`)
      setReload((x) => x + 1)
      emitNotificationsChanged()
    } catch (err) {
      if (isAuth(err)) return logout()
      setToast(genericError(err))
    } finally {
      setScanning(false)
    }
  }

  const items = loading ? [] : (result?.items ?? [])
  const openCount = result?.openCount ?? null
  return (
    <AdminLayout page="alerts" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-headline-xl-mobile text-on-surface md:text-headline-lg">Cảnh báo bất thường</h1>
            <p className="max-w-3xl text-body-sm text-on-surface-variant">
              Hệ thống tự quét mọi quán mỗi giờ: điểm phát ra tăng đột biến, điều chỉnh điểm tay nhiều, tỷ lệ hoàn tiền cao, tài khoản bị khoá do nhập sai mật khẩu. Chỉ dùng số liệu
              tổng hợp.
            </p>
          </div>
          <button
            type="button"
            onClick={scan}
            disabled={scanning}
            className="flex cursor-pointer items-center gap-2 rounded-lg bg-primary-container px-4 py-2.5 text-body-sm font-semibold text-on-primary shadow-sm hover:bg-primary disabled:opacity-60"
          >
            <Icon name="radar" size={18} />
            {scanning ? 'Đang quét...' : 'Quét ngay'}
          </button>
        </div>
        {toast && (
          <div role="status" className="animate-slide-down rounded-lg bg-primary-fixed px-space-md py-space-sm text-body-sm text-on-primary-fixed">
            {toast}
          </div>
        )}

        <section className="space-y-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
          <div role="tablist" aria-label="Trạng thái cảnh báo" className="flex w-fit gap-1 rounded-lg bg-surface-container-low p-1">
            {(
              [
                ['OPEN', `Đang mở${openCount !== null ? ` (${openCount})` : ''}`],
                ['RESOLVED', 'Đã xử lý'],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={tab === v}
                onClick={() => setTab(v)}
                className={`cursor-pointer rounded-md px-3 py-1.5 text-body-sm font-medium ${tab === v ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {loading && (
            <p role="status" className="py-space-lg text-center text-body-sm text-on-surface-variant">
              Đang tải cảnh báo…
            </p>
          )}
          <Banner msg={loading ? null : (result?.error ?? null)} />
          {!loading && !result?.error && items.length === 0 && (
            <p className="py-space-lg text-center text-body-sm text-on-surface-variant">{tab === 'OPEN' ? 'Không có cảnh báo nào đang mở. Mọi quán đang hoạt động bình thường.' : 'Chưa có cảnh báo nào được xử lý.'}</p>
          )}
          <ul className="space-y-2">
            {items.map((a) => (
              <li key={a.id} className={`flex flex-col gap-3 rounded-xl p-space-md sm:flex-row sm:items-start ${a.status === 'OPEN' ? 'bg-error-container/40' : 'bg-surface-container-low'}`}>
                <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${a.status === 'OPEN' ? 'bg-error-container text-on-error-container' : 'bg-surface-container-high text-on-surface-variant'}`}>
                  <Icon name={TYPE_ICON[a.type] ?? 'warning'} size={22} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body-semibold text-on-surface">{a.label}</span>
                    {a.store && (
                      <button type="button" onClick={() => onOpenStore(a.store!.id)} className="cursor-pointer text-body-sm font-semibold text-primary hover:underline">
                        {a.store.code} · {a.store.name}
                      </button>
                    )}
                  </div>
                  <p className="text-body-sm text-on-surface">{a.message}</p>
                  <p className="text-caption text-on-surface-variant">
                    Phát hiện {fmtDateTime(a.firstDetectedAt)} · cập nhật {fmtDateTime(a.lastDetectedAt)}
                  </p>
                  {a.status === 'RESOLVED' && (
                    <p className="mt-1 text-caption text-on-surface-variant">
                      Đã xử lý {a.resolvedAt ? fmtDateTime(a.resolvedAt) : ''}
                      {a.resolvedBy ? ` bởi ${a.resolvedBy.fullName}` : ''}
                      {a.note ? ` · Ghi chú: ${a.note}` : ''}
                    </p>
                  )}
                </div>
                {a.status === 'OPEN' && (
                  <button
                    type="button"
                    onClick={() => setResolving(a)}
                    aria-label={`Đánh dấu đã xử lý: ${a.label}${a.store ? ` – ${a.store.name}` : ''}`}
                    className="shrink-0 cursor-pointer rounded-lg bg-surface-container-lowest px-3 py-1.5 text-caption font-semibold text-primary shadow-sm hover:bg-surface-container"
                  >
                    Đã xử lý
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>

        <ThresholdSettings onAuthError={logout} onSaved={setToast} />
      </div>

      {resolving && (
        <ResolveDialog
          alert={resolving}
          onClose={() => setResolving(null)}
          onAuthError={logout}
          onDone={(msg) => {
            setResolving(null)
            setToast(msg)
            setReload((x) => x + 1)
          }}
        />
      )}
    </AdminLayout>
  )
}

function ResolveDialog({ alert, onClose, onDone, onAuthError }: { alert: AnomalyAlert; onClose: () => void; onDone: (msg: string) => void; onAuthError: () => void }) {
  const [note, setNote] = useState('')
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      await resolveAlert(alert.id, note.trim() || undefined)
      onDone('Đã đánh dấu cảnh báo là đã xử lý.')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      setBanner(err instanceof ApiError && err.code === 'INVALID_STATE' ? 'Cảnh báo này đã được xử lý.' : genericError(err))
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Đánh dấu đã xử lý"
      subtitle={`${alert.label}${alert.store ? ` – ${alert.store.name}` : ''}`}
      icon="task_alt"
      iconCls="bg-primary-fixed text-on-primary-fixed"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Xác nhận'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="text-body-sm text-on-surface">{alert.message}</p>
      <div>
        <label htmlFor="alert-note" className="mb-1 block text-body-sm font-medium text-on-surface">
          Ghi chú (đã kiểm tra gì, kết luận)
        </label>
        <textarea id="alert-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className={inputCls(false)} />
      </div>
      <p className="text-caption text-on-surface-variant">Cùng quán và loại cảnh báo sẽ tạm không báo lại trong 24 giờ.</p>
    </Modal>
  )
}

type NumKey = Exclude<keyof AlertSettings, 'loginLockoutEnabled' | 'updatedAt'>
const FIELDS: { key: NumKey; label: string; hint: string; min: number; max: number; step?: number }[] = [
  { key: 'pointsSpikeMultiplier', label: 'Hệ số tăng đột biến điểm', hint: 'Điểm phát ra 7 ngày > hệ số × trung bình tuần của 4 tuần trước', min: 1.5, max: 20, step: 0.5 },
  { key: 'pointsSpikeMinPoints', label: 'Điểm tối thiểu để xét đột biến', hint: 'Bỏ qua quán phát ra ít hơn số điểm này trong 7 ngày', min: 0, max: 10_000_000 },
  { key: 'adjustmentsMaxCount', label: 'Số lần điều chỉnh điểm tay / 7 ngày', hint: 'Vượt số lần này thì báo', min: 1, max: 10_000 },
  { key: 'adjustmentsMaxPoints', label: 'Tổng điểm điều chỉnh tay / 7 ngày', hint: 'Tổng |điểm| vượt mức này thì báo', min: 1, max: 100_000_000 },
  { key: 'refundRateMaxPercent', label: 'Tỷ lệ hoàn tiền tối đa (%)', hint: 'Tiền hoàn 7 ngày vượt % doanh thu thì báo', min: 1, max: 100 },
]

function ThresholdSettings({ onAuthError, onSaved }: { onAuthError: () => void; onSaved: (msg: string) => void }) {
  const [form, setForm] = useState<Record<NumKey, string> & { loginLockoutEnabled: boolean } | null>(null)
  const [errors, setErrors] = useState<Partial<Record<NumKey, string>>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const authRef = useRef(onAuthError)
  const toForm = (s: AlertSettings) => ({ ...(Object.fromEntries(FIELDS.map((f) => [f.key, String(s[f.key])])) as Record<NumKey, string>), loginLockoutEnabled: s.loginLockoutEnabled })

  useEffect(() => {
    const ctrl = new AbortController()
    getAlertSettings(ctrl.signal)
      .then((s) => setForm(toForm(s)))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return authRef.current()
        setBanner(genericError(err))
      })
    return () => ctrl.abort()
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!form || busy) return
    const errs: Partial<Record<NumKey, string>> = {}
    for (const f of FIELDS) {
      const n = Number(form[f.key])
      if (form[f.key].trim() === '' || !Number.isFinite(n) || n < f.min || n > f.max || (!f.step && !Number.isInteger(n))) errs[f.key] = `Nhập số ${f.step ? '' : 'nguyên '}từ ${fmtPoints(f.min)} đến ${fmtPoints(f.max)}`
    }
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    setBanner(null)
    try {
      const input = { ...(Object.fromEntries(FIELDS.map((f) => [f.key, Number(form[f.key])])) as Record<NumKey, number>), loginLockoutEnabled: form.loginLockoutEnabled }
      const r = await updateAlertSettings(input)
      setForm(toForm(r.settings))
      onSaved(r.changed ? 'Đã lưu ngưỡng cảnh báo. Áp dụng từ lần quét tiếp theo.' : 'Không có thay đổi nào.')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      setBanner(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form noValidate onSubmit={submit} aria-label="Ngưỡng cảnh báo" className="space-y-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-body-semibold text-on-surface">Ngưỡng cảnh báo</h2>
          <p className="text-caption text-on-surface-variant">Áp dụng chung cho mọi quán.</p>
        </div>
        {form && (
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Lưu ngưỡng'}
          </button>
        )}
      </div>
      <Banner msg={banner} />
      {form && (
        <div className="grid grid-cols-1 gap-space-md md:grid-cols-2 xl:grid-cols-3">
          {FIELDS.map((f) => (
            <div key={f.key}>
              <label htmlFor={`th-${f.key}`} className="mb-1 block text-body-sm font-medium text-on-surface">
                {f.label}
              </label>
              <input
                id={`th-${f.key}`}
                type="number"
                min={f.min}
                max={f.max}
                step={f.step ?? 1}
                value={form[f.key]}
                onChange={(e) => setForm((p) => p && { ...p, [f.key]: e.target.value })}
                aria-invalid={Boolean(errors[f.key])}
                className={inputCls(Boolean(errors[f.key]))}
              />
              <p className={`mt-1 text-caption ${errors[f.key] ? 'text-error' : 'text-on-surface-variant'}`} role={errors[f.key] ? 'alert' : undefined}>
                {errors[f.key] ?? f.hint}
              </p>
            </div>
          ))}
          <label className="flex items-start gap-2 text-body-sm text-on-surface">
            <input
              type="checkbox"
              checked={form.loginLockoutEnabled}
              onChange={(e) => setForm((p) => p && { ...p, loginLockoutEnabled: e.target.checked })}
              className="mt-1 h-4 w-4 accent-primary"
            />
            <span>
              Báo khi tài khoản chủ quán / nhân viên bị tạm khoá do nhập sai mật khẩu
              <span className="block text-caption text-on-surface-variant">Trong 24 giờ gần nhất</span>
            </span>
          </label>
        </div>
      )}
    </form>
  )
}
