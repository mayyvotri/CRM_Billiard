// Lucian UX/UI Prompt #408 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#408
import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { promptInstall, useInstallMode } from '../../pwa/installPrompt'
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import './AccountMenu.css'

// Menu tài khoản trên header (khách, chủ quán, quản trị): chỉ là nút ảnh đại diện; bấm thì menu bung ra từ ảnh,
// các dòng (tên + dòng phụ, các mục truyền vào, Đăng xuất màu đỏ) lần lượt hiện lên. Bấm lại / Esc / bấm ra ngoài thì gập vào.
// Có thể cài PWA (Chrome / Edge / Android, hoặc iPhone chưa cài) → tự thêm mục "Cài ứng dụng" trước Đăng xuất.
// Bàn phím: ↓/↑ trên ảnh mở menu và vào mục đầu/cuối; trong menu ↑/↓ Home End, Esc đóng và trả focus, Tab đóng.

export type AccountMenuIcon = 'profile' | 'qr' | 'help' | 'key' | 'install'
export type AccountMenuItem = { label: string; icon: AccountMenuIcon; onSelect: () => void }

type Props = {
  label?: string // tên nút ảnh đại diện cho trình đọc màn hình
  name: string
  subtitle: string // dòng phụ dưới tên (khách: mã hội viên · điểm; quản trị: vai trò · quán)
  avatarUrl: string | null
  items: AccountMenuItem[]
  onLogout: () => void
}

// Icon nét mảnh theo mẫu #408
const ICONS: Record<AccountMenuIcon, ReactNode> = {
  profile: (
    <>
      <circle cx="9" cy="6.2" r="3.2" />
      <path d="M3 16c.6-3.2 3-5 6-5s5.4 1.8 6 5" />
    </>
  ),
  qr: (
    <>
      <rect x="2.5" y="2.5" width="5" height="5" rx="1" />
      <rect x="10.5" y="2.5" width="5" height="5" rx="1" />
      <rect x="2.5" y="10.5" width="5" height="5" rx="1" />
      <path d="M10.5 10.5h2v2M15.5 10.5v.1M10.5 15.5h5v-2" />
    </>
  ),
  help: (
    <>
      <circle cx="9" cy="9" r="7" />
      <path d="M7 7a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.3v.4" />
      <path d="M9 12.8v.1" />
    </>
  ),
  key: (
    <>
      <circle cx="6" cy="12" r="3.2" />
      <path d="M8.3 9.7 15 3M12.5 5.5l2 2M10.8 7.2l1.6 1.6" />
    </>
  ),
  install: (
    <>
      <path d="M9 2.5v8.5M5.5 7.5 9 11l3.5-3.5" />
      <path d="M3 11.5v2A1.5 1.5 0 0 0 4.5 15h9a1.5 1.5 0 0 0 1.5-1.5v-2" />
    </>
  ),
}

const at = (i: number) => ({ '--i': i }) as CSSProperties

export default function AccountMenu({ label = 'Mở menu tài khoản', name, subtitle, avatarUrl, items: baseItems, onLogout }: Props) {
  const [open, setOpen] = useState(false)
  const installMode = useInstallMode()
  const [iosHelp, setIosHelp] = useState(false)
  const entries: AccountMenuItem[] = installMode
    ? [...baseItems, { label: 'Cài ứng dụng', icon: 'install', onSelect: installMode === 'prompt' ? () => void promptInstall() : () => setIosHelp(true) }]
    : baseItems
  const rootRef = useRef<HTMLDivElement>(null)
  const avRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const id = useId()
  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])

  function show(focusAt?: number) {
    setOpen(true)
    if (focusAt === undefined) return
    // đợi menu hết inert rồi mới focus
    requestAnimationFrame(() => {
      const its = items()
      its[(focusAt + its.length) % its.length]?.focus({ preventScroll: true })
    })
  }
  function hide(back = false) {
    setOpen(false)
    if (back) avRef.current?.focus({ preventScroll: true })
  }

  // Bấm ra ngoài thì gập vào
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])

  function onAvatarKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      show(e.key === 'ArrowDown' ? 0 : -1)
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation()
      hide()
    }
  }
  function onMenuKey(e: KeyboardEvent) {
    const its = items()
    const i = its.indexOf(document.activeElement as HTMLButtonElement)
    const go = (k: number) => {
      e.preventDefault()
      its[(k + its.length) % its.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(its.length - 1)
    else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      hide(true)
    } else if (e.key === 'Tab') hide()
  }
  const pick = (action: () => void) => () => {
    hide(true)
    action()
  }

  return (
    <div ref={rootRef} className={`u408${open ? ' is-open' : ''}`}>
      <button
        ref={avRef}
        type="button"
        className="u408-av"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onAvatarKey}
      >
        {avatarUrl ? (
          <img src={avatarUrl} alt="" />
        ) : (
          <svg viewBox="0 0 46 46" aria-hidden="true">
            <path d="M7 46c1.6-8.6 7.6-13 16-13s14.4 4.4 16 13z" fill="#DC2626" />
            <path d="M19.6 29h6.8v5.4a3.4 3.4 0 0 1-6.8 0z" fill="#E9B08C" />
            <circle cx="23" cy="21" r="9" fill="#F6C6A4" />
            <path d="M13.6 21.6c-.8-7 3.6-11.6 9.6-11.6s10.2 4.4 9.4 11c-3-.6-5.8-2.6-7.4-5.2-2.6 3.2-7 5.2-11.6 5.8z" fill="#2B2238" />
            <circle cx="19.6" cy="22.6" r="1" fill="#2B2238" />
            <circle cx="26.4" cy="22.6" r="1" fill="#2B2238" />
            <path d="M20.8 25.8c1.3 1 3.1 1 4.4 0" fill="none" stroke="#2B2238" strokeWidth="1.2" strokeLinecap="round" />
            <circle cx="17.4" cy="25" r="1.4" fill="#F49B8A" opacity=".55" />
            <circle cx="28.6" cy="25" r="1.4" fill="#F49B8A" opacity=".55" />
          </svg>
        )}
      </button>
      <span className="u408-dot" aria-hidden="true" />
      <div
        ref={menuRef}
        id={id}
        className="u408-m"
        role="menu"
        aria-label="Tài khoản"
        aria-hidden={!open}
        inert={!open}
        onKeyDown={onMenuKey}
      >
        <div className="u408-hd" style={at(0)}>
          <b>{name}</b>
          <span>{subtitle}</span>
        </div>
        {entries.map((it, i) => (
          <button key={it.label} type="button" className="u408-it" role="menuitem" tabIndex={-1} style={at(i + 1)} onClick={pick(it.onSelect)}>
            <svg viewBox="0 0 18 18" aria-hidden="true">
              {ICONS[it.icon]}
            </svg>
            <span>{it.label}</span>
          </button>
        ))}
        <div className="u408-hr" role="separator" style={at(entries.length + 1)} />
        <button type="button" className="u408-it is-out" role="menuitem" tabIndex={-1} style={at(entries.length + 2)} onClick={pick(onLogout)}>
          <svg viewBox="0 0 18 18" aria-hidden="true">
            <path d="M7 3H4.5A1.5 1.5 0 0 0 3 4.5v9A1.5 1.5 0 0 0 4.5 15H7" />
            <path d="M11.5 12.5 15 9l-3.5-3.5M15 9H7.5" />
          </svg>
          <span>Đăng xuất</span>
        </button>
      </div>
      {iosHelp && createPortal(<IosInstallHelp onClose={() => setIosHelp(false)} />, document.body)}
    </div>
  )
}

// iPhone / iPad: Safari không có hộp cài tự động → hướng dẫn thêm vào màn hình chính (dùng cả ở màn Đăng nhập)
export function IosInstallHelp({ onClose }: { onClose: () => void }) {
  const okRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    okRef.current?.focus()
    const onKey = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const step = 'flex items-center gap-3 rounded-xl bg-white/5 px-3 py-2.5'
  const num = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-red-700 text-xs font-bold text-white'
  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center p-4 sm:items-center">
      <div aria-hidden="true" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label="Cài ứng dụng trên iPhone / iPad" className="relative w-full max-w-sm rounded-2xl bg-[#17131a] p-5 text-sm text-[#f8fafc] shadow-2xl ring-1 ring-white/10">
        <p className="mb-1 text-base font-bold">Cài Điểm Hẹn lên màn hình chính</p>
        <p className="mb-4 text-white/60">Mở trang này bằng Safari rồi làm theo 3 bước:</p>
        <ol className="space-y-2">
          <li className={step}>
            <span className={num}>1</span>
            <span>
              Bấm nút <b>Chia sẻ</b>{' '}
              <svg viewBox="0 0 18 18" className="inline h-4 w-4 align-[-2px]" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                <path d="M9 11V2.5M6 5.5 9 2.5l3 3M5.5 8H4.5v7.5h9V8h-1" />
              </svg>{' '}
              ở thanh dưới cùng
            </span>
          </li>
          <li className={step}>
            <span className={num}>2</span>
            <span>
              Chọn <b>Thêm vào MH chính</b>
            </span>
          </li>
          <li className={step}>
            <span className={num}>3</span>
            <span>
              Bấm <b>Thêm</b> ở góc trên
            </span>
          </li>
        </ol>
        <button ref={okRef} type="button" onClick={onClose} className="mt-5 w-full cursor-pointer rounded-xl bg-red-700 py-2.5 font-semibold text-white hover:bg-red-600">
          Đã hiểu
        </button>
      </div>
    </div>
  )
}
