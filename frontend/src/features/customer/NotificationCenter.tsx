import { useEffect, useRef, useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getMyDashboard } from '../../api/me'
import type { MyCustomer } from '../../api/me'
import { listNotifications, markAllNotificationsRead, markNotificationRead, starNotification } from '../../api/notifications'
import type { AppNotification, NotificationListMeta, NotificationTab, NotificationType } from '../../api/notifications'
import { Icon } from '../../components/Icon'
import CustomerLayout from './CustomerLayout'
import type { CustomerPage } from './CustomerLayout'
import {
  DEFAULT_ERROR,
  ERROR_MESSAGES,
  NOTIFICATIONS_CHANGED,
  emitNotificationsChanged,
  fmtDate,
  fmtPoints,
  fmtRelative,
  notifMeta,
  notificationTarget,
  vnDateKey,
} from './format'
import { POLL_MS } from './NotificationBell'

// Màn "Trung Tâm Thông Báo & Dropdown Chuông - Điểm Hẹn CRM" (Stitch 64c5e49bf23c4b27977ee16d1fd909fc), M14 / UC-53,
// bản rút gọn cho khách hàng. Bỏ các khối chỉ dành cho Boss/Staff hoặc chưa có API: thẻ KPI quản trị,
// chế độ xem theo vai trò, "Cảnh báo Boss & Phê duyệt", nút Duyệt/Từ chối, tải log import, thao tác nhanh,
// kênh nhận thông báo, tab Lưu trữ, bộ chọn ngày.

const PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 300

const TABS: { value: NotificationTab; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'unread', label: 'Chưa đọc' },
  { value: 'starred', label: 'Đã gắn sao' },
]

// Pill nhóm thông báo theo góc nhìn khách (SYSTEM chỉ hiện trong "Tất cả danh mục")
const CATEGORIES: NotificationType[] = ['POINT_EARN', 'POINT_SPEND', 'VOUCHER', 'EXPIRING', 'CAMPAIGN']

type CustomerState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: MyCustomer }
type ListData = { items: AppNotification[]; meta: NotificationListMeta; fetchedAt: number }
type Result = { filterKey: string; key: string; data: ListData | null; error: string | null }

type Props = {
  onLogout: () => void
  onNavigate: (page: CustomerPage) => void
}

const errorMessageOf = (err: unknown) => ERROR_MESSAGES[err instanceof ApiError ? err.code : ''] ?? DEFAULT_ERROR

export default function NotificationCenter({ onLogout, onNavigate }: Props) {
  const [customer, setCustomer] = useState<CustomerState>({ status: 'loading' })
  const [customerReload, setCustomerReload] = useState(0)
  const [qrOpen, setQrOpen] = useState(false)

  const [tab, setTab] = useState<NotificationTab>('all')
  const [type, setType] = useState<NotificationType | null>(null)
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [actionError, setActionError] = useState<string | null>(null)

  // filterKey đổi (tab, nhóm, từ khoá, trang) → hiện đang tải; chỉ reload (30s, sau thao tác) → giữ danh sách cũ
  const filterKey = JSON.stringify([tab, type, q, page])
  const key = JSON.stringify([filterKey, reload])
  const [result, setResult] = useState<Result | null>(null)
  const loading = result?.filterKey !== filterKey
  const list = loading ? null : (result?.data ?? null)
  const listError = loading ? null : (result?.error ?? null)

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  // Hết phiên → xoá token, về đăng nhập (trả true)
  const handleAuthRef = useRef((err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return true
    }
    return false
  })

  // Hồ sơ khách cho header (tên, điểm, QR)
  useEffect(() => {
    const ctrl = new AbortController()
    getMyDashboard(ctrl.signal)
      .then((d) => setCustomer({ status: 'ready', data: d.customer }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuthRef.current(err)) return
        setCustomer({ status: 'error', message: errorMessageOf(err) })
      })
    return () => ctrl.abort()
  }, [customerReload])

  // Gõ tìm kiếm → chờ 300ms rồi mới gọi API
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(searchText.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchText])

  useEffect(() => {
    const ctrl = new AbortController()
    listNotifications({ tab, type: type ?? undefined, q: q || undefined, page, limit: PAGE_SIZE }, ctrl.signal)
      .then(({ items, meta }) =>
        setResult({ filterKey, key, data: { items, meta, fetchedAt: Date.now() }, error: null }),
      )
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuthRef.current(err)) return
        setResult((prev) => ({
          filterKey,
          key,
          data: prev?.filterKey === filterKey ? prev.data : null,
          error: errorMessageOf(err),
        }))
      })
    return () => ctrl.abort()
  }, [key, filterKey, tab, type, q, page])

  // Tự cập nhật mỗi 30 giây + khi chuông đánh dấu đọc
  useEffect(() => {
    const refresh = () => setReload((r) => r + 1)
    const timer = window.setInterval(refresh, POLL_MS)
    window.addEventListener(NOTIFICATIONS_CHANGED, refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener(NOTIFICATIONS_CHANGED, refresh)
    }
  }, [])

  function logout() {
    clearTokens()
    onLogout()
  }

  // Thao tác ghi: lỗi hết phiên → đăng nhập; lỗi khác → banner; thành công → chuông + trang tải lại
  async function act(fn: () => Promise<unknown>) {
    setActionError(null)
    try {
      await fn()
      emitNotificationsChanged()
      return true
    } catch (err) {
      if (!handleAuthRef.current(err)) setActionError(errorMessageOf(err))
      return false
    }
  }

  async function openDetail(n: AppNotification) {
    const target = notificationTarget(n)
    const ok = n.isRead || (await act(() => markNotificationRead(n.id)))
    if (ok && target) onNavigate(target)
  }

  const counts = result?.data?.meta.counts ?? null
  const chooseTab = (t: NotificationTab) => {
    setTab(t)
    setPage(1)
  }
  const chooseType = (t: NotificationType | null) => {
    setType(t)
    setPage(1)
  }

  return (
    <CustomerLayout
      page="notifications"
      customer={customer.status === 'ready' ? customer.data : null}
      onNavigate={onNavigate}
      onLogout={logout}
      qrOpen={qrOpen}
      onQrOpenChange={setQrOpen}
    >
      {customer.status === 'error' && (
        <div role="alert" className="animate-slide-down mb-space-lg flex items-center justify-between gap-space-sm rounded-xl bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
          <span>{customer.message}</span>
          <button type="button" onClick={() => setCustomerReload((r) => r + 1)} className="cursor-pointer font-semibold underline">
            Thử lại
          </button>
        </div>
      )}

      {/* Tiêu đề */}
      <div className="mb-space-lg flex flex-col gap-space-xs">
        <div className="flex items-center gap-2 text-caption text-on-surface-variant">
          <button type="button" onClick={() => onNavigate('home')} className="cursor-pointer hover:text-primary">
            Trang chủ
          </button>
          <Icon name="chevron_right" size={14} />
          <span className="font-semibold text-primary">Trung tâm thông báo</span>
        </div>
        <div className="flex flex-col justify-between gap-space-md pt-1 md:flex-row md:items-end">
          <div>
            <h1 className="text-headline-xl-mobile text-on-surface md:text-headline-lg md:font-bold">Trung Tâm Thông Báo</h1>
            <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">
              Theo dõi biến động điểm thưởng, voucher, quà tặng và chương trình ưu đãi của bạn tại Điểm Hẹn.
            </p>
          </div>
          <button
            type="button"
            onClick={() => act(markAllNotificationsRead)}
            disabled={!counts || counts.unread === 0}
            className="flex h-10 shrink-0 cursor-pointer items-center gap-space-xs self-start rounded-lg bg-surface-container-lowest px-space-md text-body-sm-medium text-on-surface shadow-sm transition-all hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-50 md:self-auto"
          >
            <Icon name="done_all" size={18} className="text-outline" />
            Đọc tất cả
          </button>
        </div>
      </div>

      {actionError && (
        <div role="alert" className="animate-slide-down mb-space-md rounded-xl bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
          {actionError}
        </div>
      )}

      {/* Bộ lọc */}
      <div className="mb-space-lg flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
        <div role="tablist" aria-label="Trạng thái thông báo" className="flex w-full items-center gap-1 overflow-x-auto rounded-xl bg-surface-container-low p-1 sm:w-fit">
          {TABS.map((t) => {
            const active = tab === t.value
            const n = counts?.[t.value]
            return (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => chooseTab(t.value)}
                className={`flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-space-md text-caption transition-all ${
                  active ? 'bg-primary font-semibold text-on-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {t.value === 'starred' && <Icon name="star" size={16} className={active ? '' : 'text-secondary'} />}
                {t.label}
                {/* khoảng trắng để tên truy cập là "Tất cả (3)", không dính "Tất cả(3)" */}
                {n !== undefined && (t.value !== 'unread' || n > 0) && ' '}
                {n !== undefined &&
                  (t.value === 'unread' ? (
                    n > 0 && (
                      <span className="rounded-full bg-secondary-fixed px-1.5 text-[10px] font-bold text-on-secondary-fixed">{n}</span>
                    )
                  ) : (
                    <span>({n})</span>
                  ))}
              </button>
            )
          })}
        </div>

        <div role="group" aria-label="Nhóm thông báo" className="flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            aria-pressed={type === null}
            onClick={() => chooseType(null)}
            className={`shrink-0 cursor-pointer rounded-full px-space-md py-1.5 text-caption font-bold whitespace-nowrap ${
              type === null ? 'bg-primary text-on-primary shadow-sm' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container'
            }`}
          >
            Tất cả danh mục
          </button>
          {CATEGORIES.map((c) => {
            const meta = notifMeta(c)
            const active = type === c
            return (
              <button
                key={c}
                type="button"
                aria-pressed={active}
                onClick={() => chooseType(active ? null : c)}
                className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-space-md py-1.5 text-caption font-semibold whitespace-nowrap transition-all ${
                  active ? 'bg-primary text-on-primary shadow-sm' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
                }`}
              >
                <span aria-hidden="true" className={`h-2 w-2 rounded-full ${meta.dot}`} />
                {meta.label}
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-space-sm">
          <div className="relative flex-1">
            <Icon name="search" size={20} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
            <input
              type="search"
              aria-label="Tìm thông báo"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              maxLength={100}
              placeholder="Tìm theo mã nhận quà (RED-...), mã voucher, số hóa đơn, nội dung..."
              className="h-11 w-full rounded-xl bg-surface-container-low pr-space-md pl-10 text-body-sm text-on-surface placeholder:text-on-surface-variant/70 focus:ring-2 focus:ring-primary-container/30 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setReload((r) => r + 1)}
            aria-label="Làm mới danh sách"
            title="Làm mới danh sách"
            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-surface-container-low text-on-surface transition-colors hover:bg-surface-container"
          >
            <Icon name="refresh" size={20} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-12">
        {/* Danh sách thông báo */}
        <section aria-label="Danh sách thông báo" className="flex flex-col gap-space-lg lg:col-span-8">
          {loading && (
            <div role="status" aria-label="Đang tải thông báo" className="flex animate-pulse flex-col gap-space-sm">
              <div className="h-28 rounded-2xl bg-surface-container" />
              <div className="h-28 rounded-2xl bg-surface-container" />
              <div className="h-28 rounded-2xl bg-surface-container" />
            </div>
          )}
          {listError && (
            <div role="alert" className="animate-slide-down flex items-center justify-between gap-space-sm rounded-xl bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
              <span>{listError}</span>
              <button type="button" onClick={() => setReload((r) => r + 1)} className="cursor-pointer font-semibold underline">
                Thử lại
              </button>
            </div>
          )}
          {list && list.items.length === 0 && (
            <div className="flex flex-col items-center rounded-2xl bg-surface-container-lowest p-space-xl text-center shadow-sm">
              <Icon name="notifications_off" size={36} className="text-outline" />
              <h2 className="mt-space-sm text-body-semibold text-on-surface">
                {list.meta.counts.all === 0 ? 'Chưa có thông báo nào' : 'Không có thông báo phù hợp'}
              </h2>
              <p className="mt-1 max-w-sm text-caption text-on-surface-variant">
                {list.meta.counts.all === 0
                  ? 'Khi bạn tích điểm, đổi quà hoặc nhận voucher, thông báo sẽ hiện ở đây.'
                  : 'Thử chọn tab, nhóm thông báo khác hoặc đổi từ khoá tìm kiếm.'}
              </p>
            </div>
          )}
          {list && list.items.length > 0 && (
            <>
              <Feed
                list={list}
                onToggleStar={(n) => act(() => starNotification(n.id, !n.isStarred))}
                onMarkRead={(n) => act(() => markNotificationRead(n.id))}
                onOpen={openDetail}
              />
              <Pager page={page} total={list.meta.total} limit={PAGE_SIZE} onPage={setPage} />
            </>
          )}
        </section>

        {/* Cột phải: tóm tắt + trạng thái hộp thư */}
        <aside className="flex flex-col gap-space-lg lg:col-span-4">
          <div className="rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
            <h2 className="mb-space-sm text-body-semibold text-on-surface">Tóm tắt thông báo</h2>
            <dl className="grid grid-cols-3 gap-space-sm text-center">
              {[
                { label: 'Tổng số', value: counts?.all, icon: 'inbox', tone: 'bg-surface-container-high text-primary' },
                { label: 'Chưa đọc', value: counts?.unread, icon: 'notifications_unread', tone: 'bg-secondary-fixed text-on-secondary-fixed' },
                { label: 'Đã gắn sao', value: counts?.starred, icon: 'star', tone: 'bg-tertiary-fixed text-on-tertiary-fixed-variant' },
              ].map((s) => (
                <div key={s.label} className="flex flex-col items-center gap-1 rounded-xl bg-surface-container-low p-space-sm">
                  <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${s.tone}`}>
                    <Icon name={s.icon} size={20} />
                  </span>
                  <dd className="text-headline-sm font-bold text-on-surface">{s.value === undefined ? '–' : fmtPoints(s.value)}</dd>
                  <dt className="text-caption text-on-surface-variant">{s.label}</dt>
                </div>
              ))}
            </dl>
          </div>

          {counts && counts.all > 0 && counts.unread === 0 && (
            <div className="flex flex-col items-center rounded-2xl bg-surface-container-lowest p-space-lg text-center shadow-sm">
              <div className="mb-space-sm flex h-20 w-20 items-center justify-center rounded-full bg-primary-fixed/30">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-primary-container text-on-primary shadow-md">
                  <Icon name="notifications_paused" size={32} />
                </div>
              </div>
              <h2 className="text-body-semibold font-bold text-on-surface">Không còn thông báo tồn đọng!</h2>
              <p className="mt-1.5 max-w-xs text-caption text-on-surface-variant">
                Bạn đã đọc hết thông báo. Thông báo mới về điểm thưởng, voucher và quà tặng sẽ hiện ở đây.
              </p>
            </div>
          )}

          <p className="flex items-center gap-1 px-space-xs text-caption text-outline">
            <Icon name="sync" size={14} />
            Cập nhật tự động mỗi 30 giây
          </p>
        </aside>
      </div>
    </CustomerLayout>
  )
}

// Nhóm "Hôm nay" / "Trước đó" theo ngày giờ VN (danh sách đã sắp mới → cũ)
function Feed({
  list,
  onToggleStar,
  onMarkRead,
  onOpen,
}: {
  list: ListData
  onToggleStar: (n: AppNotification) => void
  onMarkRead: (n: AppNotification) => void
  onOpen: (n: AppNotification) => void
}) {
  const todayKey = vnDateKey(new Date(list.fetchedAt))
  const today = list.items.filter((n) => vnDateKey(n.createdAt) === todayKey)
  const earlier = list.items.filter((n) => vnDateKey(n.createdAt) !== todayKey)
  const groups = [
    { id: 'today', title: `Hôm nay - ${fmtDate(new Date(list.fetchedAt))}`, items: today },
    { id: 'earlier', title: 'Trước đó', items: earlier },
  ].filter((g) => g.items.length > 0)

  return groups.map((g) => {
    const unread = g.items.filter((n) => !n.isRead).length
    return (
      <section key={g.id} aria-labelledby={`notif-group-${g.id}`} className="flex flex-col gap-space-sm">
        <div className="flex items-center justify-between px-space-xs">
          <div className="flex items-center gap-2">
            <h2 id={`notif-group-${g.id}`} className="text-body-semibold font-bold text-on-surface">
              {g.title}
            </h2>
            {unread > 0 && (
              <span className="rounded-full bg-secondary-fixed px-2 py-0.5 text-caption font-bold text-on-secondary-fixed">
                {unread} chưa đọc
              </span>
            )}
          </div>
          <span className="text-caption text-outline">{g.items.length} thông báo</span>
        </div>
        <ul className="flex flex-col gap-space-sm">
          {g.items.map((n) => (
            <NotificationCard
              key={n.id}
              n={n}
              fetchedAt={list.fetchedAt}
              onToggleStar={onToggleStar}
              onMarkRead={onMarkRead}
              onOpen={onOpen}
            />
          ))}
        </ul>
      </section>
    )
  })
}

function NotificationCard({
  n,
  fetchedAt,
  onToggleStar,
  onMarkRead,
  onOpen,
}: {
  n: AppNotification
  fetchedAt: number
  onToggleStar: (n: AppNotification) => void
  onMarkRead: (n: AppNotification) => void
  onOpen: (n: AppNotification) => void
}) {
  const meta = notifMeta(n.type)
  const target = notificationTarget(n)
  const titleId = `notif-${n.id}`
  return (
    <li
      aria-labelledby={titleId}
      className={`relative flex items-start gap-space-md overflow-hidden rounded-2xl bg-surface-container-lowest p-space-md shadow-sm transition-all hover:shadow-md ${
        n.isRead ? 'opacity-85' : ''
      }`}
    >
      {!n.isRead && <div aria-hidden="true" className={`absolute top-0 bottom-0 left-0 w-1.5 ${meta.accent}`} />}
      <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-sm ${meta.tone} ${n.isRead ? '' : 'ml-2'}`}>
        <Icon name={meta.icon} size={26} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
            <span className={`w-fit shrink-0 rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${meta.tone}`}>{meta.label}</span>
            <h3 id={titleId} className={`text-body-sm text-on-surface sm:truncate ${n.isRead ? 'font-semibold' : 'font-bold'}`}>
              {n.title}
            </h3>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!n.isRead && (
              <span className="h-2.5 w-2.5 rounded-full bg-secondary">
                <span className="sr-only">Chưa đọc</span>
              </span>
            )}
            <button
              type="button"
              aria-pressed={n.isStarred}
              aria-label={n.isStarred ? 'Bỏ gắn sao' : 'Gắn sao'}
              title={n.isStarred ? 'Bỏ gắn sao' : 'Đánh dấu sao'}
              onClick={() => onToggleStar(n)}
              className={`cursor-pointer transition-colors ${n.isStarred ? 'text-secondary' : 'text-outline hover:text-secondary'}`}
            >
              <Icon name={n.isStarred ? 'star' : 'star_border'} size={20} filled={n.isStarred} />
            </button>
          </div>
        </div>
        <p className="mt-1.5 text-body-sm break-words text-on-surface-variant">{n.message}</p>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-space-sm">
          <div className="flex flex-wrap items-center gap-space-xs">
            {target && (
              <button
                type="button"
                onClick={() => onOpen(n)}
                className="flex h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-surface-container-high px-space-md text-body-sm font-semibold text-primary transition-all hover:bg-surface-container"
              >
                Xem chi tiết
                <Icon name="arrow_forward" size={16} />
              </button>
            )}
            {!n.isRead && (
              <button
                type="button"
                onClick={() => onMarkRead(n)}
                className="flex h-9 cursor-pointer items-center gap-1 rounded-xl px-space-sm text-body-sm text-outline transition-all hover:bg-surface-container hover:text-on-surface"
              >
                <Icon name="done" size={16} />
                Đánh dấu đã đọc
              </button>
            )}
          </div>
          <span className="flex items-center gap-1 text-caption text-outline">
            <Icon name="schedule" size={14} />
            <time dateTime={n.createdAt}>{fmtRelative(n.createdAt, fetchedAt)}</time>
          </span>
        </div>
      </div>
    </li>
  )
}

function Pager({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit))
  if (pages <= 1) return null
  return (
    <nav aria-label="Phân trang" className="flex items-center justify-center gap-space-sm text-body-sm text-on-surface-variant">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="cursor-pointer rounded-lg bg-surface-container-low px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Trang trước
      </button>
      <span>
        Trang {page}/{pages}
      </span>
      <button
        type="button"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        className="cursor-pointer rounded-lg bg-surface-container-low px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Trang sau
      </button>
    </nav>
  )
}
