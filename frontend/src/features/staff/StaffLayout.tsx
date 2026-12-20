import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Icon } from '../../components/Icon'
import { COMING_SOON } from '../customer/format'
import NotificationBell from '../customer/NotificationBell'
import type { AdminPage } from '../admin/AdminLayout'

// Khung màn nhân viên quầy theo Stitch "Dashboard Nhân Viên (Staff)" (dfc01b9b945843b195641a0491f5f4b5):
// sidebar "Staff POS Edition" (nhóm Bàn & Thu Ngân) + header (tìm nhanh, phím tắt F1/F2/F4, chuông, tài khoản).
// Mục chưa có màn (Bàn & Đặt chỗ, POS M16, Quét QR M17, Ca làm việc) → "Sắp ra mắt".
// Banner "Online POS / Offline Sync" (UC-68, F-29) chưa có đặc tả → không hiển thị.

type NavItem = { label: string; icon: string; page?: AdminPage }
const NAV: NavItem[] = [
  { label: 'Dashboard', icon: 'dashboard', page: 'staffDashboard' },
  { label: 'Bàn & Đặt chỗ', icon: 'table_restaurant' },
  { label: 'Tạo Hóa Đơn POS', icon: 'point_of_sale' },
  { label: 'Staff Quét QR', icon: 'qr_code_scanner' },
  { label: 'Danh sách hội viên', icon: 'groups', page: 'customers' },
  { label: 'Đổi quà & Voucher', icon: 'featured_seasonal_and_gifts', page: 'rewards' },
  { label: 'Ca làm việc', icon: 'schedule' },
]

export type ShiftBadge = { label: string; open: boolean } // vd "Đang mở (3h 25m)"

type Props = {
  page: AdminPage
  user: { fullName: string; role: string }
  position?: string | null
  shiftBadge?: ShiftBadge | null
  onNavigate: (page: AdminPage) => void
  onLogout: () => void
  // Ô tìm nhanh trên header (UC-11): Enter → tìm
  onSearch?: (q: string) => void
  searchMessage?: string | null
  children: ReactNode
}

const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}

export default function StaffLayout({ page, user, position, shiftBadge, onNavigate, onLogout, onSearch, searchMessage, children }: Props) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  return (
    <div className="min-h-screen bg-surface pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-body-regular text-on-surface antialiased">
      <aside
        aria-label="Menu nhân viên"
        className={`fixed top-0 left-0 z-50 h-screen w-64 flex-col justify-between bg-surface-container-lowest pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] shadow-[0_1px_8px_rgba(0,0,0,0.04)] ${
          drawerOpen ? 'flex animate-drawer-in lg:animate-none' : 'hidden lg:flex'
        }`}
      >
        <div className="flex flex-col">
          <div className="flex h-16 items-center gap-space-sm bg-primary px-space-md">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-secondary-container text-on-secondary-container">
              <Icon name="sports_bar" size={22} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-body-semibold leading-none tracking-tight text-on-primary">Điểm Hẹn CRM</span>
              <span className="pt-space-xs text-caption font-medium tracking-wider text-primary-fixed-dim uppercase">Staff POS Edition</span>
            </div>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              aria-label="Đóng menu"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-on-primary hover:bg-white/10 lg:hidden"
            >
              <Icon name="close" size={20} />
            </button>
          </div>
          <div className="px-space-md pt-space-md pb-space-xs">
            <span className="text-caption font-medium tracking-wider text-on-surface-variant uppercase">Bàn &amp; Thu Ngân</span>
          </div>
          <nav aria-label="Bàn & Thu Ngân" className="flex flex-col gap-space-xs px-space-sm">
            {NAV.map((item) => {
              const target = item.page
              const active = target === page
              return (
                <button
                  key={item.label}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  {...(target
                    ? {
                        onClick: () => {
                          setDrawerOpen(false)
                          onNavigate(target)
                        },
                      }
                    : COMING_SOON)}
                  className={`group flex w-full cursor-pointer items-center gap-space-sm rounded-lg px-space-md py-space-sm text-left transition-all ${
                    active ? 'bg-primary text-body-semibold text-on-primary' : 'text-body-sm text-on-surface-variant hover:translate-x-0.5 hover:bg-surface-container hover:text-on-surface'
                  }`}
                >
                  <Icon name={item.icon} size={20} className="transition-transform duration-200 group-hover:scale-110" />
                  <span>{item.label}</span>
                </button>
              )
            })}
          </nav>
        </div>
        <div className="m-space-sm flex flex-col gap-space-sm rounded-xl bg-surface-container-low p-space-md">
          {shiftBadge && (
            <span
              className={`inline-flex w-fit items-center gap-1.5 rounded-full px-2 py-0.5 text-caption font-medium ${
                shiftBadge.open ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-surface-container text-on-surface-variant'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${shiftBadge.open ? 'animate-pulse bg-primary-container' : 'bg-outline'}`} />
              {shiftBadge.label}
            </span>
          )}
          <div className="flex items-center gap-space-sm pt-space-xs">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary-container text-body-sm font-bold text-on-secondary-container">
              {initials(user.fullName)}
            </div>
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-body-sm font-medium text-on-surface">{user.fullName}</span>
              <span className="truncate text-caption text-on-surface-variant">{position || 'Nhân viên'}</span>
            </div>
          </div>
        </div>
      </aside>
      {drawerOpen && <div aria-hidden="true" className="animate-backdrop-in fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={() => setDrawerOpen(false)} />}

      <div className="flex min-h-screen flex-col lg:pl-64">
        <Header user={user} position={position} onNavigate={onNavigate} onLogout={onLogout} onOpenMenu={() => setDrawerOpen(true)} onSearch={onSearch} searchMessage={searchMessage} />
        <main className="w-full flex-1 bg-surface">
          <div className="animate-page-in mx-auto w-full max-w-[1440px] space-y-space-md px-space-md py-space-md lg:px-space-xl">{children}</div>
        </main>
      </div>
    </div>
  )
}

function Header({
  user,
  position,
  onLogout,
  onOpenMenu,
  onSearch,
  searchMessage,
  onNavigate,
}: {
  user: { fullName: string; role: string }
  position?: string | null
  onNavigate: (page: AdminPage) => void
  onLogout: () => void
  onOpenMenu: () => void
  onSearch?: (q: string) => void
  searchMessage?: string | null
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [q, setQ] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false)
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [menuOpen])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (q.trim()) onSearch?.(q.trim())
  }

  return (
    <header className="sticky top-0 z-30 box-content h-16 [view-transition-name:app-header] bg-surface-container-lowest/90 pt-[env(safe-area-inset-top)] shadow-[0_1px_8px_rgba(0,0,0,0.04)] backdrop-blur-xl">
      <div className="flex h-16 w-full items-center justify-between gap-space-md px-space-md lg:px-space-lg">
        <div className="flex max-w-xl flex-1 items-center gap-space-md">
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="Mở menu"
            className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container lg:hidden"
          >
            <Icon name="menu" size={22} />
          </button>
          <form role="search" onSubmit={submit} className="relative hidden w-full sm:block">
            <Icon name="search" size={20} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Tìm nhanh"
              placeholder="Tìm kiếm bàn, mã hóa đơn hoặc SĐT hội viên..."
              className="h-10 w-full rounded-lg bg-surface-container-low pr-space-md pl-10 text-body-sm text-on-surface transition-all placeholder:text-on-surface-variant focus:bg-surface-container-lowest focus:ring-1 focus:ring-primary focus:outline-none"
            />
            {searchMessage && (
              <p role="status" className="absolute top-full left-0 mt-1 w-full rounded-lg bg-inverse-surface px-3 py-2 text-caption text-inverse-on-surface shadow-lg">
                {searchMessage}
              </p>
            )}
          </form>
          <div className="hidden items-center gap-space-xs whitespace-nowrap xl:flex" aria-label="Phím tắt">
            {[
              ['F1', 'Bill'],
              ['F2', 'Bàn'],
              ['F4', 'Kết ca'],
            ].map(([k, l]) => (
              <span key={k} className="rounded bg-surface-container px-2 py-1 text-caption font-medium text-on-surface">
                <strong className="text-primary">{k}</strong> {l}
              </span>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-space-md">
          {/* UC-53: thông báo của nhân viên (vd Boss duyệt / từ chối yêu cầu điều chỉnh điểm – TC-M36-15) */}
          <NotificationBell
            onNavigate={(target) => {
              if (target === 'rewards') onNavigate('rewards')
            }}
            onViewAll={() => onNavigate('notifications')}
          />
          <div className="hidden h-6 w-px bg-surface-variant sm:block" />
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={`Tài khoản ${user.fullName}`}
              className="flex cursor-pointer items-center gap-space-sm rounded-lg p-1 text-left select-none hover:bg-surface-container-low"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary">
                <Icon name="person" size={18} className="text-on-primary" />
              </span>
              <span className="hidden flex-col md:flex">
                <span className="text-body-sm leading-tight font-medium text-on-surface">{user.fullName}</span>
                <span className="text-caption leading-none text-on-surface-variant">{position || 'Nhân viên'}</span>
              </span>
            </button>
            {menuOpen && (
              <div role="menu" aria-label="Tài khoản" className="absolute top-full right-0 z-50 mt-1 flex w-52 flex-col gap-0.5 rounded-xl bg-surface-container-lowest p-space-xs shadow-[0_4px_12px_-2px_rgba(15,81,50,0.12)]">
                <button
                  type="button"
                  role="menuitem"
                  onClick={onLogout}
                  className="flex cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-space-xs text-body-sm text-error hover:bg-error-container hover:text-on-error-container"
                >
                  <Icon name="logout" size={18} />
                  Đăng xuất
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  )
}
