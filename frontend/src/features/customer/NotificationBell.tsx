// Lucian UX/UI Prompt #074 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#074
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { ApiError } from '../../api/client'
import { listNotifications, markAllNotificationsRead, markNotificationRead } from '../../api/notifications'
import type { AppNotification, NotificationCounts } from '../../api/notifications'
import { Icon } from '../../components/Icon'
import type { CustomerPage } from './CustomerLayout'
import {
  DEFAULT_ERROR,
  ERROR_MESSAGES,
  NOTIFICATIONS_CHANGED,
  emitNotificationsChanged,
  fmtRelative,
  notifMeta,
  notificationTarget,
} from './format'
import './NotificationBell.css'
import { useRealtimeConnected, useSocketEvent } from '../../realtime/useSocketEvent'

// Chuông + dropdown xem nhanh thông báo (Stitch "Trung Tâm Thông Báo & Dropdown Chuông", 64c5e49b…, UC-53).
// Tự tải lại mỗi 30 giây (chưa có realtime). Bỏ các phần chỉ dành cho Boss (nút Duyệt/Từ chối, cấu hình kênh nhận tin).
// Giao diện + chuyển động theo Lucian #074: có thông báo mới thì chuông lắc, số bật lên, dòng mới đẩy vào đầu danh sách;
// bấm 1 dòng thì chấm chưa đọc tắt; "Đọc hết" tắt từng chấm một; dropdown gập vào / bung ra từ chuông.

export const POLL_MS = 30_000
const PREVIEW_LIMIT = 5

type Tab = 'all' | 'unread'
type Result = {
  key: string
  items: AppNotification[]
  counts: NotificationCounts
  fetchedAt: number
  error: string | null
  fresh: string[] // id thông báo mới xuất hiện so với lần tải trước (đẩy vào đầu danh sách)
}

const reducedMotion = () =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Màu ô tròn theo loại thông báo
const AVATAR: Record<string, string> = {
  POINT_EARN: 'linear-gradient(140deg,#22C3A6,#0EA5E9)',
  POINT_SPEND: 'linear-gradient(140deg,#FF7A93,#DC2626)',
  VOUCHER: 'linear-gradient(140deg,#8B6CFF,#5B8CFF)',
  EXPIRING: 'linear-gradient(140deg,#FFB547,#FF7A45)',
  CAMPAIGN: 'linear-gradient(140deg,#FF7A93,#B04FD0)',
  APPROVAL: 'linear-gradient(140deg,#FBBF24,#D97706)',
  SYSTEM: 'linear-gradient(140deg,#94A3B8,#475569)',
}

const errorText = (err: unknown) =>
  err instanceof ApiError ? (ERROR_MESSAGES[err.code] ?? DEFAULT_ERROR) : DEFAULT_ERROR

// Dùng chung khách / quản trị:
// - onNavigate + notificationTarget: điều hướng phía khách (mặc định)
// - onOpenItem: phía quản trị tự điều hướng (đè onNavigate); onViewAll: mở trang trung tâm (đè onNavigate('notifications'))
// - renderActions: nút phụ dưới mỗi thông báo (vd Duyệt / Từ chối của Boss)
// - hideViewAll: ẩn "Xem tất cả" khi vai trò chưa có trang trung tâm thông báo
type BellProps = {
  onNavigate?: (page: CustomerPage) => void
  hideViewAll?: boolean
  onOpenItem?: (n: AppNotification) => void
  onViewAll?: () => void
  renderActions?: (n: AppNotification) => ReactNode
}

export default function NotificationBell({ onNavigate = () => {}, hideViewAll = false, onOpenItem, onViewAll, renderActions }: BellProps) {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false) // đang gập vào chuông
  const [ring, setRing] = useState(0) // tăng mỗi lần có thông báo mới → chuông lắc
  const [localRead, setLocalRead] = useState<Set<string>>(() => new Set()) // tắt chấm ngay khi bấm (trước khi tải lại)
  const knownRef = useRef<{ tab: Tab; ids: Set<string>; unread: number | null }>({ tab: 'all', ids: new Set(), unread: null })
  const timersRef = useRef<number[]>([])
  const badgeRef = useRef<HTMLSpanElement>(null)
  const [tab, setTab] = useState<Tab>('all')
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const bellRef = useRef<HTMLButtonElement>(null)

  const key = JSON.stringify([tab, reload])
  const loading = result?.key !== key && !result?.items.length

  // Tải danh sách xem nhanh + số chưa đọc (cả khi dropdown đóng, để hiện số trên chuông)
  useEffect(() => {
    const ctrl = new AbortController()
    listNotifications({ tab, limit: PREVIEW_LIMIT }, ctrl.signal)
      .then(({ items, meta }) => {
        const known = knownRef.current
        // Chỉ coi là "mới" khi cùng tab với lần trước và đã có danh sách trước đó
        const fresh = known.tab === tab && known.ids.size ? items.filter((i) => !known.ids.has(i.id)).map((i) => i.id) : []
        if (known.unread !== null && meta.counts.unread > known.unread) setRing((r) => r + 1)
        knownRef.current = { tab, ids: new Set([...known.ids, ...items.map((i) => i.id)]), unread: meta.counts.unread }
        setResult({ key, items, counts: meta.counts, fetchedAt: Date.now(), error: null, fresh })
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return
        setResult((prev) => ({
          key,
          items: prev?.items ?? [],
          counts: prev?.counts ?? { all: 0, unread: 0, starred: 0, archived: 0 },
          fetchedAt: prev?.fetchedAt ?? Date.now(),
          error: errorText(err),
          fresh: [],
        }))
      })
    return () => ctrl.abort()
  }, [key, tab])

  // Realtime: có thông báo mới là máy chủ đẩy ngay → tải lại danh sách + số chưa đọc
  useSocketEvent('notification:new', () => setReload((r) => r + 1))
  const live = useRealtimeConnected()
  // Mất realtime → tự cập nhật mỗi 30 giây (dự phòng); vừa nối realtime → tải lại 1 lần (bù thông báo lỡ mất).
  // Luôn tải lại khi nơi khác (Trung tâm thông báo) đánh dấu đọc / gắn sao
  useEffect(() => {
    const refresh = () => setReload((r) => r + 1)
    if (live) refresh()
    const timer = live ? undefined : window.setInterval(refresh, POLL_MS)
    window.addEventListener(NOTIFICATIONS_CHANGED, refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener(NOTIFICATIONS_CHANGED, refresh)
    }
  }, [live])

  useEffect(() => () => timersRef.current.forEach((t) => window.clearTimeout(t)), [])

  // Số trên chuông bật lên khi có thông báo mới
  useEffect(() => {
    if (!ring || reducedMotion() || typeof badgeRef.current?.animate !== 'function') return
    badgeRef.current.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.5)' }, { transform: 'scale(1)' }], {
      duration: 450,
      easing: 'cubic-bezier(.34,1.5,.64,1)',
    })
  }, [ring])

  // Gập dropdown vào chuông (0.3s) rồi mới bỏ khỏi DOM; giảm chuyển động thì đóng ngay
  const close = () => {
    if (!open) return
    setOpen(false)
    if (reducedMotion()) return
    setClosing(true)
    timersRef.current.push(window.setTimeout(() => setClosing(false), 300))
  }

  // Đóng bằng Esc hoặc bấm ra ngoài
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close()
        bellRef.current?.focus()
      }
    }
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) close()
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
    // close chỉ đọc open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const items = result?.items ?? []
  const isRead = (n: AppNotification) => n.isRead || localRead.has(n.id)
  // Trừ ngay các dòng vừa bấm đọc (chưa kịp tải lại) để số trên chuông giảm theo từng chấm
  const unread = Math.max(0, (result?.counts.unread ?? 0) - items.filter((n) => !n.isRead && localRead.has(n.id)).length)
  const markLocal = (id: string, read: boolean) =>
    setLocalRead((prev) => {
      const next = new Set(prev)
      if (read) next.add(id)
      else next.delete(id)
      return next
    })

  const toggle = () => {
    setActionError(null)
    if (open) return close()
    setClosing(false)
    setReload((r) => r + 1) // mở ra thì lấy dữ liệu mới nhất
    setOpen(true)
  }

  const readAll = async () => {
    setActionError(null)
    try {
      await markAllNotificationsRead()
      // Tắt từng chấm một (cách nhau 110ms) rồi mới tải lại
      const ids = items.filter((n) => !isRead(n)).map((n) => n.id)
      if (reducedMotion() || ids.length === 0) {
        emitNotificationsChanged()
        return
      }
      ids.forEach((id, i) => timersRef.current.push(window.setTimeout(() => markLocal(id, true), i * 110)))
      timersRef.current.push(window.setTimeout(emitNotificationsChanged, ids.length * 110 + 250))
    } catch (err) {
      setActionError(errorText(err))
    }
  }

  // Bấm 1 thông báo: đánh dấu đã đọc rồi mở màn liên quan
  const openItem = async (n: AppNotification) => {
    setActionError(null)
    if (!n.isRead) {
      markLocal(n.id, true)
      try {
        await markNotificationRead(n.id)
        emitNotificationsChanged()
      } catch (err) {
        markLocal(n.id, false)
        setActionError(errorText(err))
        return
      }
    }
    if (onOpenItem) {
      close()
      onOpenItem(n)
      return
    }
    const target = notificationTarget(n)
    if (target) {
      close()
      onNavigate(target)
    }
  }

  const shown = open || closing
  return (
    <div ref={boxRef} className="u074">
      <button
        ref={bellRef}
        type="button"
        onClick={toggle}
        onAnimationEnd={() => setRing(0)}
        aria-label={unread > 0 ? `Thông báo, ${unread} chưa đọc` : 'Thông báo'}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`u074-bell${ring ? ' ring' : ''}`}
      >
        <svg key={ring} viewBox="0 0 22 22" aria-hidden="true">
          <path d="M5.5 15V10a5.5 5.5 0 0 1 11 0v5l1.5 1.5h-14zM9 18.5a2 2 0 0 0 4 0" />
        </svg>
        <span ref={badgeRef} aria-hidden="true" className={`u074-badge${unread > 0 ? '' : ' zero'}`}>
          {unread > 0 ? (unread > 99 ? '99+' : unread) : ''}
        </span>
      </button>

      {shown && (
        <div role="dialog" aria-label="Thông báo" inert={!open} className={`u074-pan${open ? '' : ' is-closing'}`}>
          <div className="u074-hd">
            <div>
              <b>Thông báo</b>
              {unread > 0 && <span className="u074-new">{unread} mới</span>}
            </div>
            <button type="button" onClick={close} aria-label="Đóng thông báo" className="u074-x">
              <Icon name="close" size={18} />
            </button>
          </div>

          <div className="u074-ph">
            <div role="tablist" aria-label="Lọc thông báo" className="flex items-center gap-1.5">
              {(['all', 'unread'] as const).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className="u074-tab">
                  {t === 'all' ? `Tất cả (${result?.counts.all ?? 0})` : 'Chưa đọc'}
                  {t === 'unread' && unread > 0 && <i aria-hidden="true" />}
                </button>
              ))}
            </div>
            <button type="button" onClick={readAll} disabled={unread === 0} title="Đánh dấu tất cả đã đọc" className="u074-all">
              <Icon name="done_all" size={16} />
              Đọc hết
            </button>
          </div>

          {(actionError || result?.error) && (
            <div role="alert" className="u074-err">
              <span>{actionError ?? result?.error}</span>
              <button type="button" onClick={() => setReload((r) => r + 1)}>
                Thử lại
              </button>
            </div>
          )}

          <ul className="u074-list" aria-busy={loading} aria-live="polite">
            {loading && <li className="u074-msg">Đang tải thông báo...</li>}
            {!loading && items.length === 0 && !result?.error && (
              <li className="u074-msg flex flex-col items-center gap-1">
                <Icon name="notifications_paused" size={28} />
                <span>{tab === 'unread' ? 'Bạn đã đọc hết thông báo.' : 'Chưa có thông báo nào.'}</span>
              </li>
            )}
            {items.map((n) => {
              const meta = notifMeta(n.type)
              const read = isRead(n)
              return (
                <li key={n.id} className={`u074-it${result?.fresh.includes(n.id) ? ' new' : ''}`}>
                  <div>
                    <button type="button" onClick={() => openItem(n)} className={`u074-row${read ? ' read' : ''}`}>
                      <span className="u074-av" style={{ '--g': AVATAR[n.type] ?? AVATAR.SYSTEM } as CSSProperties} aria-hidden="true">
                        <Icon name={meta.icon} size={19} />
                      </span>
                      <span className="u074-tx">
                        <b>{n.title}</b>
                        <span>{n.message}</span>
                        <small>{result && fmtRelative(n.createdAt, result.fetchedAt)}</small>
                      </span>
                      <span className="u074-dot" aria-hidden="true" />
                      {!read && <span className="sr-only">Chưa đọc</span>}
                    </button>
                    {renderActions && <div className="u074-act">{renderActions(n)}</div>}
                  </div>
                </li>
              )
            })}
          </ul>

          <div className="u074-foot">
            <span>Cập nhật tự động mỗi 30s</span>
            {!hideViewAll && (
              <button
                type="button"
                onClick={() => {
                  close()
                  if (onViewAll) onViewAll()
                  else onNavigate('notifications')
                }}
              >
                Xem tất cả thông báo
                <Icon name="arrow_forward" size={14} />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
