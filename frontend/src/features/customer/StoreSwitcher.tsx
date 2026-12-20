import { useEffect, useRef, useState } from 'react'
import { ApiError, getSavedSession, saveTokens } from '../../api/client'
import { joinStore, listMyStores, switchStore } from '../../api/stores'
import type { MyStore } from '../../api/stores'
import { Icon } from '../../components/Icon'
import { fmtPoints, tierLabel } from './format'

// Chọn quán trên header khách (nhiều quán 14/12/2026): một đăng nhập, mỗi quán một thẻ hội viên riêng.
// Chuyển / tham gia quán → nhận token mới của quán đó → tải lại trang để mọi màn đọc dữ liệu quán mới.
// Hệ thống chỉ có 1 quán (hoặc chưa có quán) → không hiện gì.

type Props = { reload?: () => void }

const ERRORS: Record<string, string> = {
  DUPLICATE: 'Số điện thoại của bạn đã có hồ sơ ở quán này. Vui lòng liên hệ quán để được gắn tài khoản.',
  VALIDATION_ERROR: 'Vui lòng cập nhật số điện thoại trước khi tham gia quán.',
  NOT_FOUND: 'Quán không còn mở hoặc bạn chưa là hội viên.',
}

export default function StoreSwitcher({ reload = () => window.location.reload() }: Props) {
  const [stores, setStores] = useState<MyStore[] | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    listMyStores(ctrl.signal)
      .then(setStores)
      .catch(() => setStores([])) // lỗi → ẩn nút chọn quán, không làm hỏng trang
    return () => ctrl.abort()
  }, [])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open])

  if (!stores) return null
  const current = stores.find((s) => s.isCurrent) ?? null
  const mine = stores.filter((s) => s.isMember)
  const others = stores.filter((s) => !s.isMember)
  // 1 quán duy nhất mà đã là hội viên → không cần chọn
  if (stores.length === 0 || (stores.length === 1 && current)) return null

  async function go(s: MyStore) {
    if (busy) return
    setBusy(s.id)
    setError(null)
    try {
      const tokens = s.isMember ? await switchStore(s.id) : await joinStore(s.id)
      saveTokens(tokens, getSavedSession()?.remember ?? false)
      reload()
    } catch (err) {
      setError(err instanceof ApiError ? (ERRORS[err.code] ?? err.message) : 'Có lỗi xảy ra, vui lòng thử lại.')
      setBusy(null)
    }
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={current ? `Quán đang chọn: ${current.name}` : 'Chọn quán'}
        className={`flex h-10 cursor-pointer items-center gap-1.5 rounded-lg px-space-sm text-body-sm-medium transition-colors ${
          current ? 'bg-surface-container-low text-on-surface hover:bg-surface-container' : 'bg-secondary-container text-on-secondary-container'
        }`}
      >
        <Icon name="storefront" size={18} />
        <span className="hidden max-w-[140px] truncate md:inline">{current ? current.name : 'Chọn quán'}</span>
        <Icon name="expand_more" size={18} />
      </button>
      {open && (
        <div role="menu" aria-label="Quán của tôi" className="absolute top-full right-0 z-50 mt-1 w-72 rounded-xl bg-surface-container-lowest p-space-xs shadow-[0_12px_32px_rgba(0,0,0,0.5)]">
          {mine.length > 0 && <p className="px-space-sm pt-1 pb-1 text-caption font-semibold text-on-surface-variant uppercase">Thẻ hội viên của tôi</p>}
          {mine.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitem"
              disabled={Boolean(busy)}
              aria-current={s.isCurrent ? 'true' : undefined}
              onClick={() => (s.isCurrent ? setOpen(false) : go(s))}
              className={`flex w-full cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-2 text-left disabled:opacity-60 ${s.isCurrent ? 'bg-primary-fixed/60' : 'hover:bg-surface-container-high'}`}
            >
              {s.logoUrl ? (
                <img src={s.logoUrl} alt="" className={`h-7 w-7 shrink-0 rounded-md object-cover ${s.isCurrent ? 'ring-2 ring-primary' : ''}`} />
              ) : (
                <Icon name={s.isCurrent ? 'check_circle' : 'storefront'} size={18} className="text-primary" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body-sm font-semibold text-on-surface">{s.name}</span>
                {s.membership && (
                  <span className="block text-caption text-on-surface-variant">
                    {s.membership.customerCode} · {tierLabel(s.membership.customerTier)} · {fmtPoints(s.membership.pointBalance)} điểm
                  </span>
                )}
              </span>
              {busy === s.id && <span className="text-caption text-on-surface-variant">Đang chuyển…</span>}
            </button>
          ))}
          {others.length > 0 && <p className="px-space-sm pt-2 pb-1 text-caption font-semibold text-on-surface-variant uppercase">Tham gia quán khác</p>}
          {others.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitem"
              disabled={Boolean(busy)}
              onClick={() => go(s)}
              aria-label={`Tham gia ${s.name}`}
              className="flex w-full cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-2 text-left hover:bg-surface-container-high disabled:opacity-60"
            >
              {s.logoUrl ? <img src={s.logoUrl} alt="" className="h-7 w-7 shrink-0 rounded-md object-cover" /> : <Icon name="add_business" size={18} className="text-outline" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body-sm font-medium text-on-surface">{s.name}</span>
                {s.address && <span className="block truncate text-caption text-on-surface-variant">{s.address}</span>}
              </span>
              <span className="text-caption font-semibold text-primary">{busy === s.id ? 'Đang tham gia…' : 'Tham gia'}</span>
            </button>
          ))}
          <p className="px-space-sm pt-2 pb-1 text-caption text-on-surface-variant">Điểm, hạng và voucher tính riêng cho từng quán.</p>
          {error && (
            <p role="alert" className="animate-shake px-space-sm pb-1 text-caption text-error">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
