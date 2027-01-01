import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ApiError } from '../../api/client'
import { markNotificationRead } from '../../api/notifications'
import type { AppNotification } from '../../api/notifications'
import { approveAdjustment, rejectAdjustment } from '../../api/points'
import { avatarOf, needAvatar, onAvatars } from '../../api/profile'
import { Icon } from '../../components/Icon'
import { fmtPoints } from '../customer/format'
import type { AdminPage } from './AdminLayout'
import { genericError } from './adminUiUtils'

// Thành phần giao diện dùng chung cho hộp thoại quản trị (M20 chi tiết khách, M22–M24).

/** Ảnh đại diện của nhân viên / khách theo id, lấp đầy khung bo góc bên ngoài. Chưa có ảnh hoặc ảnh lỗi → hiện children. */
export function Photo({ id, children }: { id: string | null | undefined; children: ReactNode }) {
  const url = useSyncExternalStore(onAvatars, () => avatarOf(id))
  const [broken, setBroken] = useState<string | null>(null)
  useEffect(() => needAvatar(id), [id])
  return url && url !== broken ? <img src={url} alt="" loading="lazy" onError={() => setBroken(url)} className="h-full w-full rounded-[inherit] object-cover" /> : children
}

/** Ảnh tròn nhỏ đặt cạnh tên; chưa có ảnh → chữ cái đầu của tên */
export function Avatar({ id, name, size = 32, className = '' }: { id: string | null | undefined; name: string | null | undefined; size?: number; className?: string }) {
  const words = (name ?? '').trim().split(/\s+/)
  const short = (words[0]?.[0] ?? '?') + (words.length > 1 ? (words[words.length - 1][0] ?? '') : '')
  return (
    <span aria-hidden="true" style={{ width: size, height: size, fontSize: size * 0.38 }} className={`inline-flex shrink-0 items-center justify-center rounded-full bg-primary-container leading-none font-bold text-on-primary ${className}`}>
      {/* Chữ cái đầu vẽ bằng CSS: không lẫn vào tên khi sao chép */}
      <Photo id={id}>
        <span data-short={short.toUpperCase()} className="before:content-[attr(data-short)]" />
      </Photo>
    </span>
  )
}

export type Person = { id?: string | null; fullName: string | null }

/** Ảnh nhỏ + tên, đặt được giữa câu chữ */
export function Who({ id, name, size = 20 }: { id: string | null | undefined; name: string | null | undefined; size?: number }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 align-middle">
      <Avatar id={id} name={name} size={size} />
      <span className="min-w-0 break-words">{name ?? 'Nhân viên'}</span>
    </span>
  )
}

/** Ảnh của nhiều người xếp chồng nhau; quá 3 người thì ghi thêm số còn lại */
export function AvatarStack({ people, size = 32 }: { people: Person[]; size?: number }) {
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center -space-x-1.5">
      {people.slice(0, 3).map((p, i) => (
        <Avatar key={p.id ?? i} id={p.id} name={p.fullName} size={size} className="ring-2 ring-surface-container-low" />
      ))}
      {people.length > 3 && <span className="pl-3 text-caption font-semibold text-on-surface-variant">+{people.length - 3}</span>}
    </span>
  )
}

// people: hộp thoại nói về ai thì hiện ảnh người đó thay cho biểu tượng
// Khung hộp thoại dùng chung: Esc để đóng, nút X "Đóng hộp thoại"
export function Modal({
  title,
  subtitle,
  icon,
  iconCls,
  people,
  onClose,
  children,
  footer,
  wide = false,
  onSubmit,
}: {
  title: string
  subtitle?: string
  icon: string
  iconCls: string
  people?: Person[]
  onClose: () => void
  children: ReactNode
  footer: ReactNode
  wide?: boolean | 'full' // 'full': bảng nhiều cột
  onSubmit: (e: FormEvent) => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div aria-hidden="true" className="animate-backdrop-in absolute inset-0 bg-[#0f172a]/45 backdrop-blur-sm" onClick={onClose} />
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        noValidate
        onSubmit={onSubmit}
        className={`animate-dialog-in relative z-10 flex max-h-[calc(100vh-2rem)] w-full flex-col space-y-5 overflow-y-auto rounded-2xl bg-surface-container-lowest p-6 shadow-2xl ${wide === 'full' ? 'max-w-6xl' : wide ? 'max-w-2xl' : 'max-w-lg'}`}
      >
        <div className="flex items-center justify-between border-b border-surface-container pb-3">
          <div className="flex items-center gap-2.5">
            {people?.length ? (
              <AvatarStack people={people} size={40} />
            ) : (
              <div className={`flex h-10 w-10 items-center justify-center rounded-xl shadow-sm ${iconCls}`}>
                <Icon name={icon} size={22} />
              </div>
            )}
            <div>
              <h2 className="text-headline-sm leading-tight font-bold text-on-surface">{title}</h2>
              {subtitle && <p className="text-caption text-on-surface-variant">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-outline hover:bg-surface-container hover:text-on-surface"
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        {children}
        <div className="flex items-center justify-end gap-3 border-t border-surface-container pt-3">{footer}</div>
      </form>
    </div>
  )
}

export function FieldError({ id, msg }: { id: string; msg?: string }) {
  if (!msg) return null
  return (
    <p id={id} role="alert" className="animate-shake mt-1 text-caption text-error">
      {msg}
    </p>
  )
}

export function Banner({ msg }: { msg: string | null }) {
  if (!msg) return null
  return (
    <div role="alert" className="animate-slide-down rounded-lg bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
      {msg}
    </div>
  )
}

export const CancelBtn = ({ onClose, label = 'Hủy bỏ' }: { onClose: () => void; label?: string }) => (
  <button type="button" onClick={onClose} className="cursor-pointer rounded-lg bg-surface-container px-4 py-2 text-body-sm font-medium text-on-surface hover:bg-surface-container-high">
    {label}
  </button>
)

// Card gọn cho 1 đơn cần duyệt: tên, vài dòng chung, nhãn. Bấm vào mở chi tiết (nút xử lý nằm trong đó). Dùng trong <ul> lưới
export function ReviewCard({ people, name, label, lines, tags, onOpen }: { people: Person[]; name: string; label: string; lines: ReactNode[]; tags?: ReactNode; onOpen: () => void }) {
  return (
    <li>
      <button type="button" aria-label={label} onClick={onOpen} className="flex h-full w-full cursor-pointer flex-col gap-space-xs rounded-xl bg-surface-container-low p-space-md text-left hover:bg-surface-container-high">
        <span className="flex w-full items-center justify-between gap-space-sm">
          <span className="flex min-w-0 items-center gap-space-sm">
            <AvatarStack people={people} />
            <span className="min-w-0 truncate text-body-sm font-bold text-on-surface">{name}</span>
          </span>
          <Icon name="chevron_right" size={18} className="shrink-0 text-on-surface-variant" />
        </span>
        {lines.map((line, i) => line && (
          <span key={i} className={i ? 'text-caption text-on-surface-variant' : 'text-body-sm text-on-surface'}>
            {line}
          </span>
        ))}
        {tags && <span className="mt-auto flex flex-wrap gap-1">{tags}</span>}
      </button>
    </li>
  )
}

/**
 * Nút xử lý yêu cầu điều chỉnh điểm ngay trên thông báo (TC-M14-08/09). Dùng chung cho chuông và trang trung tâm.
 * < 500 điểm: Duyệt ngay / Từ chối (bắt nhập lý do ≥ 5 ký tự). ≥ 500 điểm: cần OTP → mở màn Duyệt điểm (M23).
 */
export function ApprovalActions({
  n,
  onNavigate,
  onDone,
  onAuthError,
  compact = false,
}: {
  n: AppNotification
  onNavigate: (p: AdminPage) => void
  onDone: (text: string, error?: boolean) => void
  onAuthError: (err: unknown) => void
  compact?: boolean
}) {
  const a = n.approval
  const [busy, setBusy] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const keyRef = useRef<string | null>(null)
  if (!a) return null

  const sign = a.points > 0 ? '+' : '−'
  const pts = `${sign}${fmtPoints(Math.abs(a.points))} điểm`
  if (a.status !== 'PENDING_APPROVAL') {
    return (
      <p className={`mt-1 inline-flex items-center gap-1 rounded px-2 py-0.5 text-caption font-medium ${a.status === 'APPROVED' ? 'bg-primary-fixed/50 text-primary' : 'bg-error-container text-on-error-container'}`}>
        <Icon name={a.status === 'APPROVED' ? 'check_circle' : 'cancel'} size={14} />
        Đã xử lý · {a.status === 'APPROVED' ? 'Đã duyệt' : 'Đã từ chối'}
      </p>
    )
  }
  if (a.selfRequested) return <p className="mt-1 text-caption text-on-surface-variant">Bạn gửi yêu cầu này – cần một Boss khác duyệt.</p>

  const markRead = async () => {
    if (!n.isRead) await markNotificationRead(n.id).catch(() => undefined)
  }
  async function approve() {
    if (busy) return
    setBusy(true)
    setErr(null)
    keyRef.current ??= crypto.randomUUID()
    try {
      const r = await approveAdjustment(a!.requestId, undefined, keyRef.current)
      await markRead()
      onDone(`Đã duyệt ${pts} (${r.transactionCode}). Số dư khách: ${fmtPoints(r.pointBalance)} điểm.`)
    } catch (e) {
      keyRef.current = null
      if (e instanceof ApiError && e.code === 'UNAUTHENTICATED') return onAuthError(e)
      setErr(genericError(e))
    } finally {
      setBusy(false)
    }
  }
  async function reject() {
    if (busy) return
    if (reason.trim().length < 5) return setErr('Lý do từ chối tối thiểu 5 ký tự')
    setBusy(true)
    setErr(null)
    try {
      await rejectAdjustment(a!.requestId, reason.trim())
      await markRead()
      onDone('Đã từ chối yêu cầu điều chỉnh điểm. Người gửi sẽ nhận được lý do.')
    } catch (e) {
      if (e instanceof ApiError && e.code === 'UNAUTHENTICATED') return onAuthError(e)
      setErr(genericError(e))
    } finally {
      setBusy(false)
    }
  }

  const btn = `cursor-pointer rounded-lg px-3 py-1 text-caption font-semibold disabled:cursor-not-allowed disabled:opacity-60`
  return (
    <div className={`mt-space-xs space-y-1 ${compact ? '' : 'max-w-md'}`}>
      {rejecting ? (
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center">
          <input
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            aria-label="Lý do từ chối"
            placeholder="Lý do từ chối (tối thiểu 5 ký tự)"
            className="min-w-0 flex-1 rounded-lg bg-surface-container-lowest px-2.5 py-1 text-caption ring-1 ring-surface-container-highest focus:ring-primary focus:outline-none"
          />
          <span className="flex gap-1">
            <button type="button" disabled={busy} onClick={reject} className={`${btn} bg-error text-on-error`}>
              Xác nhận từ chối
            </button>
            <button type="button" onClick={() => (setRejecting(false), setErr(null))} className={`${btn} bg-surface-container text-on-surface`}>
              Hủy
            </button>
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1">
          {a.requiresOtp ? (
            <button type="button" onClick={() => onNavigate('pointApprovals')} className={`${btn} bg-secondary-container text-on-secondary-container`}>
              Mở để ký OTP {pts}
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={approve} className={`${btn} bg-primary-container text-on-primary`}>
              {busy ? 'Đang duyệt...' : `Duyệt ngay ${pts}`}
            </button>
          )}
          <button type="button" onClick={() => setRejecting(true)} className={`${btn} bg-surface-container text-error`}>
            Từ chối
          </button>
        </div>
      )}
      {err && (
        <p role="alert" className="animate-shake text-caption text-error">
          {err}
        </p>
      )}
    </div>
  )
}

/** Hàng tab của 1 màn; count > 0 hiện số đỏ (vd số đơn chờ duyệt). */
export function Tabs<T extends string>({ label, items, value, onChange }: { label: string; items: { key: T; text: string; count?: number }[]; value: T; onChange: (key: T) => void }) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-space-sm overflow-x-auto border-b border-surface-container">
      {items.map(({ key, text, count = 0 }) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={value === key}
          onClick={() => onChange(key)}
          className={`-mb-px flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-space-md py-space-sm text-body-sm font-semibold ${value === key ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}
        >
          {text}
          {count > 0 && <span className="rounded-full bg-error-container px-2 py-0.5 text-caption text-on-error-container">{count}</span>}
        </button>
      ))}
    </div>
  )
}

/** Hàng nút lọc nhanh trong 1 tab; note là chữ nhạt đi kèm (vd "thiếu 3"). */
export function FilterChips<T extends string | null>({ label, items, value, onChange }: { label: string; items: { key: T; text: string; note?: string | null }[]; value: T; onChange: (key: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex gap-space-xs overflow-x-auto">
      {items.map(({ key, text, note }) => (
        <button
          key={key ?? 'all'}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={`shrink-0 cursor-pointer rounded-full px-3 py-1.5 text-body-sm font-semibold ${value === key ? 'bg-primary-container text-on-primary' : 'bg-surface-container text-on-surface hover:bg-surface-container-high'}`}
        >
          {text}
          {note && <span className="font-normal"> · {note}</span>}
        </button>
      ))}
    </div>
  )
}

/** Thẻ số liệu của các màn quản trị hệ thống: nhãn, số to, ghi chú, hình nhỏ bên phải (biểu tượng hoặc biểu đồ con). */
export function StatCard({ label, value, note, up, icon, figure }: { label: string; value: ReactNode; note?: string; up?: boolean; icon?: string; figure?: ReactNode }) {
  return (
    <div className="card-hover flex min-w-0 flex-col justify-between gap-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex items-start justify-between gap-space-sm">
        <div className="min-w-0">
          <div className="text-body-sm font-medium text-on-surface-variant">{label}</div>
          <div className="mt-1 text-body-semibold font-bold whitespace-nowrap text-on-surface tabular-nums min-[420px]:text-headline-sm sm:text-headline-lg">{value}</div>
        </div>
        {figure ??
          (icon && (
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/10 text-primary">
              <Icon name={icon} size={22} />
            </span>
          ))}
      </div>
      {note && (
        <div className="flex items-center gap-1 text-caption text-on-surface-variant">
          {up !== undefined && <Icon name={up ? 'trending_up' : 'trending_down'} size={14} className={up ? 'text-emerald-300' : 'text-error'} />}
          {note}
        </div>
      )}
    </div>
  )
}
