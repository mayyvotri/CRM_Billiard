import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { actionLabel, getStoreOverview, monthLabel } from '../../api/admin'
import type { StoreOverview } from '../../api/admin'
import { ApiError, clearTokens } from '../../api/client'
import { listUserSessions, resetUserPassword, revokeUserSession, updateUserStatus } from '../../api/users'
import { changeStoreOwner } from '../../api/stores'
import type { UserSession } from '../../api/users'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtDateTime, fmtPoints } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { TwoBars } from '../staff/employeeCharts'
import { Banner, CancelBtn, FieldError, Modal, StatCard } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'
import RevenueBars from './RevenueBars'
import { EditStoreDialog, StatusDialog } from './StoreManager'

// Chi tiết quán cho ADMIN (GET /stores/:id/overview), chốt 14/12/2026:
// thông tin quán, tài khoản chủ quán (khoá / mở khoá riêng tài khoản, cấp mật khẩu tạm, phiên đăng nhập — API /users),
// số liệu 6 tháng (doanh thu, hoá đơn, hội viên mới, điểm phát / dùng) và lịch sử mở / sửa / khoá quán.

const money = (n: number) => `${fmtPoints(n)} đ`
const STATUS_LABEL: Record<string, string> = { ACTIVE: 'Đang hoạt động', LOCKED: 'Đang khoá', INACTIVE: 'Ngừng hoạt động', PENDING_VERIFICATION: 'Chờ xác thực' }

type Props = { user: { fullName: string; role: string }; storeId: string; onLogout: () => void; onNavigate?: (page: AdminPage) => void }
type Dialog = 'edit' | 'lockStore' | 'unlockStore' | 'lockOwner' | 'unlockOwner' | 'resetOwner' | 'sessions' | 'changeOwner' | null

export default function StoreDetail({ user, storeId, onLogout, onNavigate = () => {} }: Props) {
  const [data, setData] = useState<StoreOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [tempPassword, setTempPassword] = useState<{ value: string; emailed: boolean } | null>(null)
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  const logout = () => {
    clearTokens()
    onLogout()
  }

  useEffect(() => {
    const ctrl = new AbortController()
    getStoreOverview(storeId, 6, ctrl.signal)
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setError(err instanceof ApiError && err.code === 'NOT_FOUND' ? 'Không tìm thấy quán.' : genericError(err))
      })
    return () => ctrl.abort()
  }, [storeId, reload])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  const done = (msg: string) => {
    setDialog(null)
    setToast(msg)
    setReload((r) => r + 1)
  }
  const store = data?.store
  const owner = store?.owner ?? null
  const now = data?.monthly.at(-1)
  const prev = data?.monthly.at(-2)
  const totals6 = data?.monthly.reduce((a, m) => ({ revenue: a.revenue + m.revenue, invoices: a.invoices + m.invoices }), { revenue: 0, invoices: 0 })

  return (
    <AdminLayout
      page="stores"
      title={store ? store.name : 'Chi tiết quán'}
      note={store ? [store.code, store.address, store.phone, `Mở ngày ${fmtDate(store.createdAt)}`].filter(Boolean).join(' · ') : undefined}
      user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={() => onNavigate('stores')} className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container-lowest px-4 py-2 text-body-sm font-semibold text-on-surface shadow-sm">
            <Icon name="arrow_back" size={18} />
            Danh sách quán
          </button>
          {store && (
            <div className="flex gap-2">
              <button type="button" onClick={() => setDialog('edit')} className="cursor-pointer rounded-lg bg-surface-container-lowest px-4 py-2 text-body-sm font-semibold text-primary shadow-sm hover:bg-surface-container-low">
                Sửa thông tin
              </button>
              {store.status === 'ACTIVE' ? (
                <button type="button" onClick={() => setDialog('lockStore')} className="cursor-pointer rounded-lg bg-error-container px-4 py-2 text-body-sm font-semibold text-on-error-container">
                  Khoá quán
                </button>
              ) : (
                <button type="button" onClick={() => setDialog('unlockStore')} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary">
                  Mở khoá quán
                </button>
              )}
            </div>
          )}
        </div>

        {toast && (
          <div role="status" className="animate-slide-down rounded-lg bg-primary-fixed px-space-md py-space-sm text-body-sm text-on-primary-fixed">
            {toast}
          </div>
        )}
        <Banner msg={error} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải chi tiết quán…
          </p>
        )}

        {store && data && (
          <>
            {store.status === 'LOCKED' && (
              <div className="rounded-lg bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
                Quán đang khoá{store.lockedAt ? ` từ ${fmtDateTime(store.lockedAt)}` : ''}. Lý do: {store.lockReason ?? '—'}
              </div>
            )}
            <section aria-label="Chỉ số quán" className="stagger grid grid-cols-2 gap-space-md xl:grid-cols-4">
              <StatCard label="Doanh thu tháng này" value={money(now?.revenue ?? 0)} note={`Tháng trước ${money(prev?.revenue ?? 0)}`} figure={<TwoBars before={prev?.revenue ?? 0} now={now?.revenue ?? 0} />} />
              <StatCard label="Hoá đơn tháng này" value={fmtPoints(now?.invoices ?? 0)} note={`Tháng trước ${fmtPoints(prev?.invoices ?? 0)}`} figure={<TwoBars before={prev?.invoices ?? 0} now={now?.invoices ?? 0} />} />
              <StatCard label="Hội viên" value={fmtPoints(store.stats.customers)} note={`${fmtPoints(now?.newCustomers ?? 0)} người mới tháng này`} icon="group" />
              <StatCard label="Nhân viên" value={fmtPoints(store.stats.staff)} icon="badge" />
            </section>
            <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-3">
              <section aria-label="Chủ quán" className="space-y-3 rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-5">
                <h2 className="text-headline-sm text-on-surface">Tài khoản chủ quán</h2>
                {owner ? (
                  <>
                    <div className="flex items-center gap-space-md">
                      <span aria-hidden="true" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-primary-container text-headline-sm font-bold text-on-primary">
                        {owner.fullName.trim().split(/\s+/).at(-1)?.[0]?.toUpperCase()}
                      </span>
                      <div className="min-w-0 break-words">
                      <div className="font-semibold text-on-surface">{owner.fullName}</div>
                      <div className="text-body-sm text-on-surface-variant">{owner.email}</div>
                      {owner.phone && <div className="text-body-sm text-on-surface-variant">{owner.phone}</div>}
                      </div>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-2 gap-y-2.5 rounded-xl bg-surface-container-low p-space-md text-body-sm">
                      <dt className="text-on-surface-variant">Trạng thái</dt>
                      <dd className={owner.status === 'ACTIVE' ? 'text-primary' : 'text-error'}>{STATUS_LABEL[owner.status] ?? owner.status}</dd>
                      <dt className="text-on-surface-variant">Đăng nhập gần nhất</dt>
                      <dd>{owner.lastLoginAt ? fmtDateTime(owner.lastLoginAt) : 'Chưa đăng nhập'}</dd>
                      <dt className="text-on-surface-variant">Mật khẩu</dt>
                      <dd>{owner.mustChangePassword ? 'Đang dùng mật khẩu tạm' : 'Đã đặt'}</dd>
                    </dl>
                    {tempPassword && (
                      <div className="rounded-lg bg-surface-container-low p-3">
                        <div className="text-caption text-on-surface-variant">Mật khẩu tạm mới (chỉ hiện lần này{tempPassword.emailed ? ', đã gửi email cho chủ quán' : ''}):</div>
                        <div aria-label="Mật khẩu tạm" className="font-mono text-body-semibold tracking-wider text-primary select-all">
                          {tempPassword.value}
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {owner.status === 'ACTIVE' ? (
                        <>
                          <button type="button" onClick={() => setDialog('resetOwner')} className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-caption font-semibold text-on-surface hover:bg-surface-container-high">
                            Cấp mật khẩu tạm
                          </button>
                          <button type="button" onClick={() => setDialog('lockOwner')} className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-caption font-semibold text-error hover:bg-error-container">
                            Khoá tài khoản
                          </button>
                        </>
                      ) : (
                        <button type="button" onClick={() => setDialog('unlockOwner')} className="cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 text-caption font-semibold text-on-primary">
                          Mở khoá tài khoản
                        </button>
                      )}
                      <button type="button" onClick={() => setDialog('sessions')} className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-caption font-semibold text-on-surface hover:bg-surface-container-high">
                        Phiên đăng nhập
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="text-body-sm text-error">Quán chưa có chủ quán.</p>
                )}
                <button
                  type="button"
                  onClick={() => setDialog('changeOwner')}
                  className="flex cursor-pointer items-center gap-1 text-caption font-semibold text-secondary hover:underline"
                >
                  <Icon name="swap_horiz" size={16} />
                  Đổi chủ quán
                </button>
              </section>

              <section aria-label="Số liệu quán" className="space-y-3 rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-5 xl:col-span-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-headline-sm text-on-surface">Doanh thu 6 tháng gần nhất</h2>
                  <span className="text-caption text-on-surface-variant">
                    Tổng {money(totals6?.revenue ?? 0)} · {fmtPoints(totals6?.invoices ?? 0)} hoá đơn 
                  </span>
                </div>
                <RevenueBars data={data.monthly} label={`Biểu đồ doanh thu 6 tháng của ${store.name}`} />
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] text-left text-caption">
                    <caption className="sr-only">Số liệu theo tháng</caption>
                    <thead>
                      <tr className="text-on-surface-variant">
                        <th className="py-1 font-semibold">Tháng</th>
                        <th className="py-1 text-right font-semibold">Doanh thu</th>
                        <th className="py-1 text-right font-semibold">Hoá đơn</th>
                        <th className="py-1 text-right font-semibold">Hội viên mới</th>
                        <th className="py-1 text-right font-semibold">Điểm phát ra</th>
                        <th className="py-1 text-right font-semibold">Điểm đã dùng</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...data.monthly].reverse().map((m) => (
                        <tr key={m.month} className="border-t border-surface-container">
                          <td className="py-1">{monthLabel(m.month)}</td>
                          <td className="py-1 text-right tabular-nums">{money(m.revenue)}</td>
                          <td className="py-1 text-right tabular-nums">{fmtPoints(m.invoices)}</td>
                          <td className="py-1 text-right tabular-nums">{fmtPoints(m.newCustomers)}</td>
                          <td className="py-1 text-right tabular-nums">{fmtPoints(m.pointsEarned)}</td>
                          <td className="py-1 text-right tabular-nums">{fmtPoints(m.pointsRedeemed)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>

            <section aria-label="Lịch sử quán" className="space-y-2 rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-5">
              <h2 className="text-headline-sm text-on-surface">Lịch sử thao tác trên quán</h2>
              {data.history.length === 0 ? (
                <p className="text-body-sm text-on-surface-variant">Chưa có thao tác nào.</p>
              ) : (
                <ol className="space-y-2">
                  {data.history.map((h) => (
                    <li key={h.id} className="flex flex-col gap-1 rounded-xl bg-surface-container-low p-space-sm text-body-sm shadow-[inset_3px_0_0_#e8704a] sm:flex-row sm:gap-3 sm:px-space-md">
                      <span className="w-36 shrink-0 text-caption text-on-surface-variant">{fmtDateTime(h.createdAt)}</span>
                      <span>
                        <span className="font-semibold text-on-surface">{actionLabel(h.action)}</span>
                        {h.actor && <span className="text-on-surface-variant"> · {h.actor.fullName}</span>}
                        {h.reason && <span className="block text-caption text-on-surface-variant">Lý do: {h.reason}</span>}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </>
        )}
      </div>

      {store && dialog === 'edit' && <EditStoreDialog store={store} onClose={() => setDialog(null)} onAuthError={logout} onSaved={done} />}
      {store && (dialog === 'lockStore' || dialog === 'unlockStore') && (
        <StatusDialog store={store} lock={dialog === 'lockStore'} onClose={() => setDialog(null)} onAuthError={logout} onSaved={done} />
      )}
      {owner && (dialog === 'lockOwner' || dialog === 'unlockOwner') && (
        <OwnerStatusDialog ownerId={owner.id} ownerName={owner.fullName} lock={dialog === 'lockOwner'} onClose={() => setDialog(null)} onAuthError={logout} onDone={done} />
      )}
      {owner && dialog === 'resetOwner' && (
        <ResetOwnerDialog
          ownerId={owner.id}
          ownerName={owner.fullName}
          onClose={() => setDialog(null)}
          onAuthError={logout}
          onDone={(value, emailed) => {
            setTempPassword({ value, emailed })
            done(`Đã cấp mật khẩu tạm cho ${owner.fullName}. Các phiên cũ đã bị đăng xuất.`)
          }}
        />
      )}
      {owner && dialog === 'sessions' && <SessionsDialog ownerId={owner.id} ownerName={owner.fullName} onClose={() => setDialog(null)} onAuthError={logout} />}
      {store && dialog === 'changeOwner' && (
        <ChangeOwnerDialog
          storeId={store.id}
          storeName={store.name}
          oldOwnerName={owner?.fullName ?? null}
          onClose={() => setDialog(null)}
          onAuthError={logout}
          onDone={(name, temp) => {
            setTempPassword(temp ? { value: temp, emailed: false } : null)
            done(`Đã đổi chủ quán sang ${name}. Tài khoản chủ cũ đã bị khoá vĩnh viễn.`)
          }}
        />
      )}
    </AdminLayout>
  )
}

function OwnerStatusDialog({ ownerId, ownerName, lock, onClose, onDone, onAuthError }: { ownerId: string; ownerName: string; lock: boolean; onClose: () => void; onDone: (msg: string) => void; onAuthError: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (lock && reason.trim().length < 3) return setError('Vui lòng nhập lý do khoá tài khoản (tối thiểu 3 ký tự)')
    setBusy(true)
    try {
      const r = await updateUserStatus(ownerId, lock ? { status: 'LOCKED', reason: reason.trim() } : { status: 'ACTIVE' })
      onDone(lock ? `Đã khoá tài khoản ${ownerName} (đăng xuất ${r.revokedSessions} phiên). Quán vẫn hoạt động.` : `Đã mở khoá tài khoản ${ownerName}.`)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      setBanner(genericError(err))
      setBusy(false)
    }
  }
  return (
    <Modal
      title={lock ? 'Khoá tài khoản chủ quán' : 'Mở khoá tài khoản chủ quán'}
      subtitle={ownerName}
      icon={lock ? 'person_off' : 'person_check'}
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
          <p className="text-body-sm text-on-surface">Chỉ khoá tài khoản chủ quán (đăng xuất ngay); quán, nhân viên và khách vẫn hoạt động bình thường.</p>
          <div>
            <label htmlFor="owner-lock-reason" className="mb-1 block text-body-sm font-medium text-on-surface">
              Lý do khoá <span className="text-error">*</span>
            </label>
            <textarea id="owner-lock-reason" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={Boolean(error)} className={inputCls(Boolean(error))} />
            <FieldError id="owner-lock-reason-err" msg={error} />
          </div>
        </>
      ) : (
        <p className="text-body-sm text-on-surface">Chủ quán sẽ đăng nhập lại được.</p>
      )}
    </Modal>
  )
}

function ResetOwnerDialog({ ownerId, ownerName, onClose, onDone, onAuthError }: { ownerId: string; ownerName: string; onClose: () => void; onDone: (tempPassword: string, emailed: boolean) => void; onAuthError: () => void }) {
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const r = await resetUserPassword(ownerId)
      onDone(r.tempPassword, r.credentialsSent)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      setBanner(genericError(err))
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Cấp mật khẩu tạm"
      subtitle={ownerName}
      icon="lock_reset"
      iconCls="bg-secondary-fixed text-on-secondary-fixed"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            {busy ? 'Đang cấp...' : 'Cấp mật khẩu tạm'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="text-body-sm text-on-surface">
        Mật khẩu hiện tại hết hiệu lực, mọi phiên đăng nhập của chủ quán bị đăng xuất. Mật khẩu tạm được gửi qua email và hiện một lần trên màn hình; chủ quán phải đổi ở lần đăng nhập đầu.
      </p>
    </Modal>
  )
}

function SessionsDialog({ ownerId, ownerName, onClose, onAuthError }: { ownerId: string; ownerName: string; onClose: () => void; onAuthError: () => void }) {
  const [items, setItems] = useState<UserSession[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const authRef = useRef(onAuthError)
  useEffect(() => {
    listUserSessions(ownerId)
      .then(setItems)
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return authRef.current()
        setError(genericError(err))
      })
  }, [ownerId, reload])
  // Đăng xuất từ xa (C3): 1 phiên hoặc tất cả
  async function revoke(sessionId?: string) {
    if (busy) return
    setBusy(sessionId ?? 'all')
    setError(null)
    try {
      const r = await revokeUserSession(ownerId, sessionId)
      setInfo(`Đã đăng xuất ${r.revokedSessions} phiên. Thiết bị đó sẽ phải đăng nhập lại (chậm nhất sau 2 giờ; cần chặn ngay thì khoá tài khoản).`)
      setReload((x) => x + 1)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return authRef.current()
      setError(genericError(err))
    } finally {
      setBusy(null)
    }
  }
  const activeCount = items?.filter((s) => s.active).length ?? 0
  return (
    <Modal
      title="Phiên đăng nhập"
      subtitle={ownerName}
      icon="devices"
      iconCls="bg-surface-container-high text-primary"
      wide
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onClose()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <Banner msg={error} />
      {info && (
        <p role="status" className="animate-slide-down rounded-lg bg-primary-fixed px-3 py-2 text-caption text-on-primary-fixed">
          {info}
        </p>
      )}
      {activeCount > 1 && (
        <button type="button" disabled={Boolean(busy)} onClick={() => revoke()} className="w-fit cursor-pointer rounded-lg bg-error-container px-3 py-1.5 text-caption font-semibold text-on-error-container disabled:opacity-60">
          {busy === 'all' ? 'Đang đăng xuất…' : `Đăng xuất tất cả (${activeCount})`}
        </button>
      )}
      {!items && !error && <p role="status" className="text-body-sm text-on-surface-variant">Đang tải…</p>}
      {items && items.length === 0 && <p className="text-body-sm text-on-surface-variant">Chưa có phiên đăng nhập nào.</p>}
      {items && items.length > 0 && (
        <ul className="divide-y divide-surface-container">
          {items.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 py-2 text-body-sm">
              <span>
                <span className="block font-medium text-on-surface">{s.device ?? 'Thiết bị không rõ'}</span>
                <span className="block text-caption text-on-surface-variant">
                  {s.ip ?? '—'} · Đăng nhập {fmtDateTime(s.createdAt)}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 text-label-badge ${s.active ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-surface-container-high text-on-surface-variant'}`}>
                  {s.active ? 'Đang hoạt động' : s.revokedAt ? 'Đã đăng xuất' : 'Hết hạn'}
                </span>
                {s.active && (
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => revoke(s.id)}
                    aria-label={`Đăng xuất phiên ${s.device ?? ''} ${s.ip ?? ''}`.trim()}
                    className="cursor-pointer rounded-lg px-2 py-0.5 text-caption font-semibold text-error hover:bg-error-container disabled:opacity-60"
                  >
                    {busy === s.id ? 'Đang…' : 'Đăng xuất'}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

// Đổi chủ quán (A4): tạo tài khoản chủ mới; chủ cũ bị khoá vĩnh viễn + đăng xuất
function ChangeOwnerDialog({
  storeId,
  storeName,
  oldOwnerName,
  onClose,
  onDone,
  onAuthError,
}: {
  storeId: string
  storeName: string
  oldOwnerName: string | null
  onClose: () => void
  onDone: (newOwnerName: string, tempPassword: string | null) => void
  onAuthError: () => void
}) {
  const [v, setV] = useState({ fullName: '', email: '', phone: '', reason: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((p) => ({ ...p, [k]: e.target.value }))
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const errs: Record<string, string> = {}
    if (v.fullName.trim().length < 2) errs.fullName = 'Họ tên tối thiểu 2 ký tự'
    if (!/^\S+@\S+\.\S+$/.test(v.email.trim())) errs.email = 'Email không hợp lệ'
    if (!v.phone.trim()) errs.phone = 'Vui lòng nhập SĐT'
    if (v.reason.trim().length < 3) errs.reason = 'Vui lòng nhập lý do (tối thiểu 3 ký tự)'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    setBanner(null)
    try {
      const r = await changeStoreOwner(storeId, { fullName: v.fullName.trim(), email: v.email.trim(), phone: v.phone.trim(), reason: v.reason.trim() })
      onDone(v.fullName.trim(), r.tempPassword)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return onAuthError()
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
        const fe: Record<string, string> = {}
        for (const d of err.details) if (d.field && d.message) fe[d.field.replace(/^body\./, '')] ??= d.message
        if (Object.keys(fe).length) {
          setErrors(fe)
          setBusy(false)
          return
        }
      }
      setBanner(err instanceof ApiError && err.code === 'DUPLICATE' ? 'Email hoặc SĐT đã được dùng cho tài khoản khác.' : genericError(err))
      setBusy(false)
    }
  }
  const field = (id: keyof typeof v, label: string, type = 'text') => (
    <div>
      <label htmlFor={`co-${id}`} className="mb-1 block text-body-sm font-medium text-on-surface">
        {label} <span className="text-error">*</span>
      </label>
      {id === 'reason' ? (
        <textarea id={`co-${id}`} rows={2} maxLength={300} value={v[id]} onChange={set(id)} aria-invalid={Boolean(errors[id])} className={inputCls(Boolean(errors[id]))} />
      ) : (
        <input id={`co-${id}`} type={type} value={v[id]} onChange={set(id)} aria-invalid={Boolean(errors[id])} className={inputCls(Boolean(errors[id]))} />
      )}
      <FieldError id={`co-${id}-err`} msg={errors[id]} />
    </div>
  )
  return (
    <Modal
      title="Đổi chủ quán"
      subtitle={storeName}
      icon="swap_horiz"
      iconCls="bg-secondary-fixed text-on-secondary-fixed"
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error disabled:opacity-60">
            {busy ? 'Đang đổi...' : 'Xác nhận đổi chủ quán'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="rounded-lg bg-error-container px-3 py-2 text-body-sm text-on-error-container">
        {oldOwnerName ? <>Tài khoản chủ hiện tại <strong>{oldOwnerName}</strong> sẽ bị khoá vĩnh viễn và đăng xuất ngay. </> : null}
        Hệ thống tạo tài khoản chủ mới với mật khẩu tạm (hiện 1 lần). Nhân viên, hội viên, điểm và hoá đơn của quán giữ nguyên.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">{field('fullName', 'Họ tên chủ mới')}</div>
        {field('email', 'Email đăng nhập', 'email')}
        {field('phone', 'SĐT', 'tel')}
        <div className="sm:col-span-2">{field('reason', 'Lý do đổi chủ')}</div>
      </div>
    </Modal>
  )
}
