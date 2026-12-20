import { useEffect, useRef, useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import {
  archiveNotification,
  cleanupNotifications,
  getNotificationChannels,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  starNotification,
  updateNotificationChannels,
} from '../../api/notifications'
import type { AppNotification, NotificationChannels, NotificationListMeta, NotificationTab, NotificationType } from '../../api/notifications'
import { Icon } from '../../components/Icon'
import { COMING_SOON, NOTIFICATIONS_CHANGED, emitNotificationsChanged, fmtPoints, fmtRelative, notifMeta } from '../customer/format'
import { POLL_MS } from '../customer/NotificationBell'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { ApprovalActions } from './adminUi'
import { adminNotificationTarget, genericError } from './adminUiUtils'

// Màn M14 "Trung Tâm Thông Báo" bản quản trị (Boss đầy đủ, Staff rút gọn) – UC-53, UC-30, UC-B07.
// - Tab Tất cả / Chưa đọc / Đã gắn sao / Lưu trữ, lọc danh mục, tìm (#HD, mã khách...), gắn sao, lưu trữ.
// - Boss: thẻ "Chờ phê duyệt", nút Duyệt / Từ chối ngay trên thông báo yêu cầu điều chỉnh điểm (≥ 500 điểm cần OTP
//   → mở màn Duyệt điểm M23), dọn dẹp thông báo cũ > 30 ngày, kênh nhận thông báo (UC-B07).
// - Staff không thấy nút duyệt và các khối "BOSS ONLY" (TC-M14-10).
// - "Sắp ra mắt": tải log lỗi import & danh sách sửa nhanh (UC-25 chưa làm), gửi thật qua Zalo ZNS / Telegram.

const PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 300

const TABS: { value: NotificationTab; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'unread', label: 'Chưa đọc' },
  { value: 'starred', label: 'Đã gắn sao' },
  { value: 'archived', label: 'Lưu trữ' },
]
const BOSS_TYPES: NotificationType[] = ['APPROVAL', 'POINT_EARN', 'POINT_SPEND', 'VOUCHER', 'EXPIRING', 'CAMPAIGN', 'SYSTEM']
const STAFF_TYPES: NotificationType[] = ['SYSTEM', 'POINT_EARN', 'POINT_SPEND', 'VOUCHER', 'EXPIRING', 'CAMPAIGN']

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
  onOpenCustomer?: (id: string) => void
}

type Result = { key: string; items: AppNotification[]; meta: NotificationListMeta | null; fetchedAt: number; error: string | null }

export default function AdminNotificationCenter({ user, onLogout, onNavigate, onOpenCustomer = () => {} }: Props) {
  const isBoss = user.role === 'BOSS'
  const [tab, setTab] = useState<NotificationTab>('all')
  const [type, setType] = useState<NotificationType | null>(null)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  const handleError = (err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return
    }
    setNotice({ text: genericError(err), error: true })
  }

  // Tìm kiếm: chờ ngừng gõ rồi mới gọi API
  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(search.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(t)
  }, [search])

  const key = JSON.stringify([tab, type, q, page, reload])
  useEffect(() => {
    const ctrl = new AbortController()
    listNotifications({ tab, type: type ?? undefined, q: q || undefined, page, limit: PAGE_SIZE }, ctrl.signal)
      .then(({ items, meta }) => setResult({ key, items, meta, fetchedAt: Date.now(), error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setResult((prev) => ({ key, items: prev?.items ?? [], meta: prev?.meta ?? null, fetchedAt: Date.now(), error: genericError(err) }))
      })
    return () => ctrl.abort()
  }, [key, tab, type, q, page])

  // Làm mới định kỳ + khi chuông / nơi khác đổi trạng thái
  useEffect(() => {
    const refresh = () => setReload((r) => r + 1)
    const timer = window.setInterval(refresh, POLL_MS)
    window.addEventListener(NOTIFICATIONS_CHANGED, refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener(NOTIFICATIONS_CHANGED, refresh)
    }
  }, [])

  const loading = result?.key !== key
  const items = result?.items ?? []
  const meta = result?.meta ?? null
  const counts = meta?.counts ?? { all: 0, unread: 0, starred: 0, archived: 0 }
  const totalPages = meta ? Math.max(1, Math.ceil(meta.total / PAGE_SIZE)) : 1

  const changed = () => emitNotificationsChanged()

  async function open(n: AppNotification) {
    try {
      if (!n.isRead) {
        await markNotificationRead(n.id)
        changed()
      }
    } catch (err) {
      return handleError(err)
    }
    if (n.referenceType === 'CUSTOMER' && n.referenceId) return onOpenCustomer(n.referenceId)
    const target = adminNotificationTarget(n, isBoss)
    if (target) onNavigate(target)
  }
  async function toggleStar(n: AppNotification) {
    try {
      await starNotification(n.id, !n.isStarred)
      changed()
    } catch (err) {
      handleError(err)
    }
  }
  async function toggleArchive(n: AppNotification) {
    try {
      await archiveNotification(n.id, !n.archivedAt)
      setNotice({ text: n.archivedAt ? 'Đã đưa thông báo ra khỏi lưu trữ.' : 'Đã lưu trữ thông báo.' })
      changed()
    } catch (err) {
      handleError(err)
    }
  }
  async function readAll() {
    try {
      const r = await markAllNotificationsRead()
      setNotice({ text: r.updated ? `Đã đánh dấu ${r.updated} thông báo là đã đọc.` : 'Không còn thông báo chưa đọc.' })
      changed()
    } catch (err) {
      handleError(err)
    }
  }
  async function cleanup() {
    try {
      const r = await cleanupNotifications()
      setNotice({ text: r.archived ? `Đã chuyển ${r.archived} thông báo cũ hơn ${r.olderThanDays} ngày vào lưu trữ.` : `Không có thông báo đã đọc nào cũ hơn ${r.olderThanDays} ngày.` })
      changed()
    } catch (err) {
      handleError(err)
    }
  }

  const types = isBoss ? BOSS_TYPES : STAFF_TYPES

  return (
    <AdminLayout page="notifications" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="mx-auto w-full max-w-[1440px] space-y-space-lg p-space-md lg:p-space-lg">
        <div className="flex flex-col justify-between gap-space-md md:flex-row md:items-end">
          <div>
            <h1 className="text-headline-lg text-on-surface">Trung tâm thông báo</h1>
            <p className="mt-1 text-body-sm text-on-surface-variant">
              {isBoss ? 'Theo dõi cảnh báo, yêu cầu phê duyệt và hoạt động hệ thống của Điểm Hẹn.' : 'Thông báo dành cho tài khoản nhân viên của bạn.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-space-sm">
            <button type="button" onClick={readAll} className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container-lowest px-space-md py-2 text-body-sm font-semibold text-on-surface shadow-sm ring-1 ring-surface-container-high hover:bg-surface-container-low">
              <Icon name="done_all" size={18} /> Đọc hết
            </button>
            {isBoss && (
              <button type="button" onClick={cleanup} className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container-lowest px-space-md py-2 text-body-sm font-semibold text-on-surface shadow-sm ring-1 ring-surface-container-high hover:bg-surface-container-low">
                <Icon name="cleaning_services" size={18} /> Dọn dẹp thông báo cũ &gt; 30 ngày
              </button>
            )}
          </div>
        </div>

        {notice && (
          <div role={notice.error ? 'alert' : 'status'} className={`flex items-center justify-between gap-space-sm rounded-xl px-space-md py-2.5 text-body-sm ${notice.error ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed/60 text-on-surface'}`}>
            <span>{notice.text}</span>
            <button type="button" aria-label="Đóng thông báo" onClick={() => setNotice(null)} className="cursor-pointer rounded p-1 hover:bg-white/40">
              <Icon name="close" size={16} />
            </button>
          </div>
        )}

        <section aria-label="Tổng quan thông báo" className="grid grid-cols-2 gap-space-md xl:grid-cols-4">
          <Kpi label="Chưa đọc" value={counts.unread} icon="mark_email_unread" cls="bg-secondary-fixed text-on-secondary-fixed" />
          {isBoss ? (
            <Kpi label="Chờ phê duyệt" value={meta?.pendingApprovals ?? 0} icon="gpp_maybe" cls="bg-secondary-container text-on-secondary-container" onClick={() => onNavigate('pointApprovals')} />
          ) : (
            <Kpi label="Tổng thông báo" value={counts.all} icon="notifications" cls="bg-primary-fixed/40 text-primary" />
          )}
          <Kpi label="Đã gắn sao" value={counts.starred} icon="star" cls="bg-tertiary-fixed text-on-tertiary-fixed-variant" />
          <Kpi label="Lưu trữ" value={counts.archived ?? 0} icon="inventory_2" cls="bg-surface-container-high text-on-surface-variant" />
        </section>

        <div className="grid grid-cols-1 items-start gap-space-lg xl:grid-cols-12">
          <section aria-label="Danh sách thông báo" className="space-y-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm xl:col-span-8">
            <div role="tablist" aria-label="Lọc theo trạng thái" className="flex flex-wrap gap-1 rounded-xl bg-surface-container p-1">
              {TABS.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.value}
                  onClick={() => {
                    setTab(t.value)
                    setPage(1)
                  }}
                  className={`flex-1 cursor-pointer rounded-lg px-space-sm py-1.5 text-body-sm ${tab === t.value ? 'bg-surface-container-lowest font-bold text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
                >
                  {t.label} ({t.value === 'all' ? counts.all : t.value === 'unread' ? counts.unread : t.value === 'starred' ? counts.starred : (counts.archived ?? 0)})
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-space-sm md:flex-row md:items-center">
              <label className="relative flex-1">
                <span className="sr-only">Tìm thông báo</span>
                <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Tìm theo #HD, mã hội viên, số bàn, nội dung..."
                  className="h-10 w-full rounded-lg bg-surface-container-low pr-space-md pl-10 text-body-sm focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </label>
            </div>
            <div role="group" aria-label="Lọc danh mục" className="flex flex-wrap gap-space-xs">
              {[null, ...types].map((t) => {
                const active = type === t
                return (
                  <button
                    key={t ?? 'ALL'}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setType(t)
                      setPage(1)
                    }}
                    className={`cursor-pointer rounded-full px-3 py-1 text-caption font-medium ${active ? 'bg-primary-container text-on-primary' : 'bg-surface-container text-on-surface-variant hover:text-on-surface'}`}
                  >
                    {t ? notifMeta(t).label : 'Tất cả danh mục'}
                  </button>
                )
              })}
            </div>

            {result?.error && (
              <div role="alert" className="animate-slide-down flex items-center justify-between rounded-lg bg-error-container px-space-md py-2 text-body-sm text-on-error-container">
                <span>{result.error}</span>
                <button type="button" onClick={() => setReload((r) => r + 1)} className="cursor-pointer font-semibold underline">
                  Thử lại
                </button>
              </div>
            )}

            {loading && !items.length ? (
              <p role="status" className="py-space-lg text-center text-body-sm text-on-surface-variant">
                Đang tải thông báo...
              </p>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center gap-space-xs py-space-xl text-center">
                <Icon name="task_alt" size={40} className="text-primary-container" />
                <p className="text-body-semibold text-on-surface">Không còn thông báo tồn đọng!</p>
                <p className="text-caption text-on-surface-variant">{q || type ? 'Thử bỏ bộ lọc hoặc từ khoá tìm kiếm.' : 'Thông báo mới sẽ xuất hiện tại đây.'}</p>
              </div>
            ) : (
              <ul aria-label="Thông báo" className="divide-y divide-surface-container">
                {items.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    fetchedAt={result?.fetchedAt ?? 0}
                    isBoss={isBoss}
                    onOpen={() => open(n)}
                    onStar={() => toggleStar(n)}
                    onArchive={() => toggleArchive(n)}
                    onNavigate={onNavigate}
                    onDone={(text, error) => {
                      setNotice({ text, error })
                      changed()
                    }}
                    onAuthError={handleError}
                  />
                ))}
              </ul>
            )}

            {meta && meta.total > PAGE_SIZE && (
              <nav aria-label="Phân trang" className="flex items-center justify-between pt-space-sm text-body-sm">
                <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="cursor-pointer rounded-lg px-3 py-1.5 font-medium text-primary disabled:cursor-not-allowed disabled:opacity-40">
                  Trước
                </button>
                <span className="text-on-surface-variant">
                  Trang {page}/{totalPages}
                </span>
                <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="cursor-pointer rounded-lg px-3 py-1.5 font-medium text-primary disabled:cursor-not-allowed disabled:opacity-40">
                  Sau
                </button>
              </nav>
            )}
          </section>

          {isBoss && (
            <aside className="space-y-space-lg xl:col-span-4">
              <section aria-label="Thao tác nhanh quản trị" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
                <div className="flex items-center justify-between">
                  <h2 className="text-headline-sm text-on-surface">Thao tác nhanh quản trị</h2>
                  <span className="rounded bg-error-container px-2 py-0.5 text-label-badge text-on-error-container">BOSS ONLY</span>
                </div>
                <button type="button" onClick={() => onNavigate('pointApprovals')} className="flex w-full cursor-pointer items-center justify-between rounded-xl bg-surface-container-low px-space-md py-space-sm text-left text-body-sm hover:bg-surface-container">
                  <span className="flex items-center gap-space-sm">
                    <Icon name="rule" size={18} className="text-secondary" /> Duyệt điều chỉnh điểm
                  </span>
                  <span className="rounded-full bg-secondary-container px-2 py-0.5 text-caption font-semibold text-on-secondary-container">{meta?.pendingApprovals ?? 0} chờ</span>
                </button>
                <button type="button" {...COMING_SOON} className="flex w-full cursor-pointer items-center gap-space-sm rounded-xl bg-surface-container-low px-space-md py-space-sm text-left text-body-sm text-on-surface-variant">
                  <Icon name="download" size={18} /> Tải file log lỗi import (.csv) · Sắp ra mắt
                </button>
                <button type="button" {...COMING_SOON} className="flex w-full cursor-pointer items-center gap-space-sm rounded-xl bg-surface-container-low px-space-md py-space-sm text-left text-body-sm text-on-surface-variant">
                  <Icon name="edit_note" size={18} /> Mở danh sách sửa nhanh hóa đơn nhập · Sắp ra mắt
                </button>
              </section>
              <ChannelsPanel onError={handleError} onSaved={(text) => setNotice({ text })} />
            </aside>
          )}
        </div>
      </div>
    </AdminLayout>
  )
}

function Kpi({ label, value, icon, cls, onClick }: { label: string; value: number; icon: string; cls: string; onClick?: () => void }) {
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      aria-label={`${label}: ${value}`}
      className={`flex items-center gap-space-md rounded-2xl bg-surface-container-lowest p-space-md text-left shadow-sm ${onClick ? 'cursor-pointer hover:shadow-md' : ''}`}
    >
      <span className={`flex h-11 w-11 items-center justify-center rounded-xl ${cls}`}>
        <Icon name={icon} size={22} />
      </span>
      <span>
        <span className="block text-caption text-on-surface-variant">{label}</span>
        <span className="text-headline-sm text-on-surface">{fmtPoints(value)}</span>
      </span>
    </Tag>
  )
}

function NotificationRow({
  n,
  fetchedAt,
  isBoss,
  onOpen,
  onStar,
  onArchive,
  onNavigate,
  onDone,
  onAuthError,
}: {
  n: AppNotification
  fetchedAt: number
  isBoss: boolean
  onOpen: () => void
  onStar: () => void
  onArchive: () => void
  onNavigate: (p: AdminPage) => void
  onDone: (text: string, error?: boolean) => void
  onAuthError: (err: unknown) => void
}) {
  const meta = notifMeta(n.type)
  return (
    <li aria-label={n.title} className={`flex gap-space-sm py-space-sm ${n.isRead ? '' : 'bg-surface-container-low/60'} rounded-lg px-space-xs`}>
      <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${meta.tone}`}>
        <Icon name={meta.icon} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <button type="button" onClick={onOpen} className="block w-full cursor-pointer text-left">
          <span className="flex items-center gap-space-xs">
            <span className="truncate text-body-sm font-semibold text-on-surface">{n.title}</span>
            {!n.isRead && (
              <span className="h-2 w-2 shrink-0 rounded-full bg-secondary">
                <span className="sr-only">Chưa đọc</span>
              </span>
            )}
          </span>
          <span className="mt-0.5 block text-caption text-on-surface-variant">{n.message}</span>
          <span className="mt-0.5 block text-[11px] text-outline">
            {meta.label} · {fmtRelative(n.createdAt, fetchedAt)}
            {n.referenceCode && !n.referenceCode.startsWith('DEMO-') ? ` · #${n.referenceCode}` : ''}
          </span>
        </button>
        {isBoss && n.approval && <ApprovalActions n={n} onNavigate={onNavigate} onDone={onDone} onAuthError={onAuthError} />}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1">
        <button type="button" onClick={onStar} aria-label={n.isStarred ? `Bỏ sao ${n.title}` : `Gắn sao ${n.title}`} aria-pressed={n.isStarred} className="cursor-pointer rounded p-1 text-on-surface-variant hover:bg-surface-container">
          <Icon name="star" size={18} filled={n.isStarred} className={n.isStarred ? 'text-secondary' : ''} />
        </button>
        <button type="button" onClick={onArchive} aria-label={n.archivedAt ? `Bỏ lưu trữ ${n.title}` : `Lưu trữ ${n.title}`} className="cursor-pointer rounded p-1 text-on-surface-variant hover:bg-surface-container">
          <Icon name={n.archivedAt ? 'unarchive' : 'archive'} size={18} />
        </button>
      </div>
    </li>
  )
}

// UC-B07 / TC-M14-13: công tắc kênh nhận thông báo, lưu ngay khi bật / tắt
function ChannelsPanel({ onError, onSaved }: { onError: (err: unknown) => void; onSaved: (text: string) => void }) {
  const [channels, setChannels] = useState<NotificationChannels | null>(null)
  const [saving, setSaving] = useState(false)
  const onErrorRef = useRef(onError)
  useEffect(() => {
    onErrorRef.current = onError
  })
  useEffect(() => {
    const ctrl = new AbortController()
    getNotificationChannels(ctrl.signal)
      .then(setChannels)
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) onErrorRef.current(e)
      })
    return () => ctrl.abort()
  }, [])

  async function toggle(k: keyof NotificationChannels) {
    if (!channels || saving) return
    const next = { ...channels, [k]: !channels[k] }
    setSaving(true)
    try {
      setChannels(await updateNotificationChannels(next))
      onSaved('Đã lưu kênh nhận thông báo.')
    } catch (e) {
      onError(e)
    } finally {
      setSaving(false)
    }
  }
  const rows: [keyof NotificationChannels, string, string][] = [
    ['posBell', 'Chuông trên POS / ứng dụng', 'Hiện số chưa đọc và dropdown thông báo'],
    ['zaloZns', 'Zalo ZNS', 'Lưu lựa chọn; gửi thật qua Zalo: Sắp ra mắt'],
    ['telegram', 'Telegram', 'Lưu lựa chọn; gửi thật qua Telegram: Sắp ra mắt'],
  ]
  return (
    <section aria-label="Kênh nhận thông báo" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
      <h2 className="text-headline-sm text-on-surface">Kênh nhận thông báo</h2>
      {!channels ? (
        <p className="text-caption text-on-surface-variant">Đang tải cấu hình...</p>
      ) : (
        rows.map(([k, label, hint]) => (
          <label key={k} className="flex cursor-pointer items-center justify-between gap-space-sm rounded-xl bg-surface-container-low px-space-md py-space-sm">
            <span>
              <span className="block text-body-sm font-medium text-on-surface">{label}</span>
              <span className="block text-caption text-on-surface-variant">{hint}</span>
            </span>
            <input type="checkbox" role="switch" checked={channels[k]} disabled={saving} onChange={() => toggle(k)} className="h-4 w-8 accent-primary-container" />
          </label>
        ))
      )}
    </section>
  )
}
