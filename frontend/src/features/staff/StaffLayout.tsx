import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import MobileTabs from '../../components/MobileTabs'

// Nút chính (chấm công / quét mã) đặt giữa thanh
const isMain = (it: { page?: string }) => it.page === 'counterScan' || it.page === 'myAttendance'
const midMain = <T extends { page?: string }>(items: T[]) => {
  const rest = items.filter((it) => !isMain(it))
  return [...rest.slice(0, 2), ...items.filter(isMain), ...rest.slice(2)]
}

// Tên ngắn cho thanh nút điện thoại
const SHORT: Record<string, string> = { employeeDashboard: 'Trang chủ', staffDashboard: 'Trang chủ', myAttendance: 'Chấm công', mySchedule: 'Lịch', shiftSignup: 'Đăng ký', counterScan: 'Quét mã', earnQr: 'Tạo mã', customers: 'Hội viên', rewards: 'Trao quà', shiftBoard: 'Duyệt công', rosterWeek: 'Xếp lịch' }
import { COMING_SOON } from '../customer/format'
import { ComingSoonModal } from '../customer/CustomerLayout'
import CustomerRail from '../customer/CustomerRail'
import type { RailItem } from '../customer/CustomerRail'
import LiquidBackground from '../customer/LiquidBackground'
import NotificationBell from '../customer/NotificationBell'
import type { AdminPage } from '../admin/AdminLayout'
import ChangePasswordDialog from '../admin/ChangePasswordDialog'
import { adminNotificationTarget } from '../admin/adminUiUtils'
import { isShiftManager, isStaffManager, NOT_FOR_MANAGER, workspaceOfUser } from './workspace'
import type { Workspace } from './workspace'

// Khung màn nhân viên quầy. 21/12/2026: MỌI màn của nhân viên (hội viên, quà, giao dịch điểm, thông báo, hồ sơ…)
// dùng khung này (AdminLayout tự chuyển sang StaffLayout khi role STAFF) → 1 menu trái duy nhất.
// Giao diện đồng bộ với phía khách hàng: nền tối "cust-theme" + LiquidBackground, menu dọc co giãn CustomerRail
// (thu gọn chỉ icon, rê chuột thì hiện tên; vạch ngăn giữa các nhóm), header kính mờ.
// Mục chưa có màn (Tích & Đổi điểm) → "Sắp ra mắt". 21/12/2026: bỏ "Ca làm việc"; thêm màn "Quét QR / OTP".
// 22/12/2026: tách 2 dashboard – Quầy và Nhân viên (chấm công, lịch làm việc…), mỗi bên 1 menu (workspace.ts).
// 22/12/2026: bên nào do LOẠI TÀI KHOẢN quyết định (tài khoản quầy / nhân viên), không còn nút chuyển bên;
// 26/12/2026: bỏ "Mã QR chấm công" (chấm công bằng Wi-Fi quán + điện thoại đã gắn).
// 22/12/2026: bỏ "Bảng giá & Bàn chơi" (chỉ chủ quán xem / sửa danh mục).
// 21/12/2026: bỏ "Tạo Hóa Đơn POS"; "Bàn & Đặt chỗ" bấm vào hiện hộp thoại "Chuẩn bị ra mắt".

// soon: mục chưa có màn nhưng bấm vào hiện hộp thoại báo (thay vì không làm gì)
type NavItem = { label: string; icon: string; page?: AdminPage; soon?: string }
const PREPARING = 'Chuẩn bị ra mắt'
type NavGroup = { title: string; items: NavItem[] }
const COUNTER_GROUPS: NavGroup[] = [
  {
    title: 'Bàn & Thu Ngân',
    items: [
      { label: 'Dashboard của tôi', icon: 'dashboard', page: 'staffDashboard' },
      { label: 'Bàn & Đặt chỗ', icon: 'table_restaurant', soon: PREPARING },
      { label: 'Tạo mã tích điểm', icon: 'qr_code_2', page: 'earnQr' },
      { label: 'Quét QR / OTP', icon: 'qr_code_scanner', page: 'counterScan' },
    ],
  },
  {
    title: 'Hội viên & Ưu đãi',
    items: [
      { label: 'Danh sách hội viên', icon: 'groups', page: 'customers' },
      { label: 'Tích & Đổi điểm', icon: 'loyalty' },
      { label: 'Trao quà & Lượt đổi', icon: 'featured_seasonal_and_gifts', page: 'rewards' },
      { label: 'Giao dịch điểm', icon: 'receipt_long', page: 'points' },
    ],
  },
  {
    title: 'Khác',
    items: [
      { label: 'Trung tâm thông báo', icon: 'notifications', page: 'notifications' },
      { label: 'Hồ sơ cá nhân', icon: 'account_circle', page: 'profile' },
    ],
  },
]
const EMPLOYEE_GROUPS: NavGroup[] = [
  {
    title: 'Công việc',
    items: [
      { label: 'Dashboard nhân viên', icon: 'space_dashboard', page: 'employeeDashboard' },
      { label: 'Chấm công', icon: 'fingerprint', page: 'myAttendance' },
      { label: 'Lịch làm việc', icon: 'calendar_month', page: 'mySchedule' },
      { label: 'Đăng ký lịch', icon: 'event_available', page: 'shiftSignup' },
      { label: 'Nhiệm vụ', icon: 'task_alt', page: 'myTasks' },
    ],
  },
  {
    title: 'Lương & Đơn từ',
    items: [
      { label: 'Lương', icon: 'payments', page: 'myPay' },
      { label: 'Xin nghỉ', icon: 'edit_calendar', soon: PREPARING },
    ],
  },
  {
    title: 'Khác',
    items: [
      { label: 'Trung tâm thông báo', icon: 'notifications', page: 'notifications' },
      { label: 'Hồ sơ cá nhân', icon: 'account_circle', page: 'profile' },
    ],
  },
]
// Menu dọc desktop: danh sách phẳng, mục đầu mỗi nhóm mang tên nhóm (thu gọn = vạch ngăn, mở rộng = tên nhóm)
// "Hồ sơ cá nhân" không lặp trên menu dọc: thẻ tài khoản cuối menu đã mở hồ sơ (như phía khách)
const railOf = (groups: NavGroup[]): RailItem<AdminPage>[] =>
  groups.flatMap((g) =>
    g.items
      .filter((it) => it.page !== 'profile')
      .map((it, i) => ({ label: it.label, icon: it.icon, page: it.page, popup: !!it.soon, group: i === 0 ? g.title : undefined })),
  )

// Quản lý (nhân viên có quyền shift.manage): menu nhân viên (bỏ Lịch làm việc, Đăng ký lịch, Nhiệm vụ) + nhóm "Quản lý" (xếp ca, bảng công, duyệt công, đổi máy chấm công,
// Wi-Fi của quán; có staff.manage thì thêm Tài khoản nhân viên),
// mục đầu thành "Dashboard quản lý", chữ dưới tên quán thành "Quản lý"
function managerNav(staffAccounts: boolean) {
  const [first, ...rest] = EMPLOYEE_GROUPS
  const manage: NavGroup = {
    title: 'Quản lý',
    items: [
      { label: 'Quản lý chấm công', icon: 'manage_history', page: 'shiftBoard' },
      { label: 'Xếp lịch tuần', icon: 'event_note', page: 'rosterWeek' },
      { label: 'Quản lý nhiệm vụ', icon: 'assignment', page: 'taskBoard' },
      { label: 'Lương nhân viên', icon: 'request_quote', page: 'payroll' },
      { label: 'Mã tích điểm ở quầy', icon: 'qr_code_2', page: 'earnQrDay' },
      ...(staffAccounts ? [{ label: 'Tài khoản nhân viên', icon: 'manage_accounts', page: 'staff' as const }] : []),
    ],
  }
  const groups = [
    { ...first, items: first.items.filter((i) => !i.page || !NOT_FOR_MANAGER.includes(i.page)).map((i) => (i.page === 'employeeDashboard' ? { ...i, label: 'Dashboard quản lý' } : i)) },
    manage,
    ...rest,
  ]
  return { caption: 'Quản lý', groups, rail: railOf(groups) }
}

const WORKSPACES: Record<Workspace, { caption: string; groups: NavGroup[]; rail: RailItem<AdminPage>[] }> = {
  counter: { caption: 'Nhân viên quầy', groups: COUNTER_GROUPS, rail: railOf(COUNTER_GROUPS) },
  employee: { caption: 'Dành cho nhân viên', groups: EMPLOYEE_GROUPS, rail: railOf(EMPLOYEE_GROUPS) },
}

type StaffUser = {
  fullName: string
  role: string
  avatarUrl?: string | null
  staffType?: 'COUNTER' | 'EMPLOYEE' | null
  canManageShifts?: boolean
  canManageStaff?: boolean
  store?: { name: string; logoUrl?: string | null } | null
}

type Props = {
  page: AdminPage
  user: StaffUser
  position?: string | null
  onNavigate: (page: AdminPage) => void
  onLogout: () => void
  // Ô tìm nhanh trên header (UC-11): Enter → tìm
  onSearch?: (q: string) => void
  searchMessage?: string | null
  // Tên trang + dòng phụ trên thanh đầu; không có → hiện ngày hôm nay
  title?: string
  note?: string | null
  children: ReactNode
}

const TODAY = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' })

const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}

export default function StaffLayout({ page, user, position, onNavigate, onLogout, onSearch, searchMessage, title, note, children }: Props) {
  const [drawerOpen, setDrawerOpen] = useState(false)
  // Hộp thoại "Chuẩn bị ra mắt" (tên tính năng đang mở)
  const [preparing, setPreparing] = useState<string | null>(null)
  const workspace = workspaceOfUser(user)
  const manager = isShiftManager(user)
  const nav = manager ? managerNav(isStaffManager(user)) : WORKSPACES[workspace]
  const subtitle = position || (manager ? 'Quản lý' : 'Nhân viên')
  const brandName = user.store?.name ?? 'Điểm Hẹn CRM'
  // Màn chi tiết (tên riêng nằm trong nội dung) → thanh đầu ghi tên mục menu
  const pageLabel = nav.rail.find((it) => it.page === page)?.label
  return (
    <div className="cust-theme flex min-h-screen pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-body-regular text-on-surface antialiased">
      <LiquidBackground />
      {/* Desktop (≥ lg): menu dọc co giãn như phía khách */}
      <aside aria-label="Menu nhân viên" className="relative z-[45] hidden lg:block">
        <CustomerRail
          items={nav.rail}
          page={page}
          brandName={brandName}
          brandCaption={nav.caption}
          brandLogoUrl={user.store?.logoUrl}
          user={{ fullName: user.fullName, subtitle, avatarUrl: user.avatarUrl ?? null }}
          onNavigate={onNavigate}
          onComingSoon={setPreparing}
          onOpenProfile={() => onNavigate('profile')}
        />
      </aside>
      {/* Điện thoại / tablet: ngăn kéo liệt kê đủ mọi chức năng theo nhóm */}
      {drawerOpen && (
        <>
          <aside
            aria-label="Menu nhân viên (di động)"
            className="animate-drawer-in fixed top-0 left-0 z-50 flex h-screen w-[272px] flex-col bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] shadow-2xl lg:hidden"
          >
            <div className="flex h-16 shrink-0 items-center gap-space-sm px-space-md">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-primary-container text-on-primary">
                {user.store?.logoUrl ? <img src={user.store.logoUrl} alt="" className="h-full w-full object-cover" /> : <Icon name="sports_bar" size={20} />}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-body-semibold text-on-surface">{brandName}</span>
                <span className="text-caption text-on-surface-variant">{nav.caption}</span>
              </span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Đóng menu"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container"
              >
                <Icon name="close" size={20} />
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-space-sm overflow-y-auto px-space-sm pb-space-md">
              {nav.groups.map((g) => (
                <div key={g.title}>
                  <div className="px-space-sm pt-space-sm pb-space-xs text-caption font-semibold tracking-wider text-on-surface-variant uppercase">{g.title}</div>
                  <nav aria-label={g.title} className="flex flex-col gap-0.5">
                    {g.items.map((item) => {
                      const target = item.page
                      const active = target === page
                      const soonLabel = item.soon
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
                            : soonLabel
                              ? {
                                  'aria-haspopup': 'dialog' as const,
                                  onClick: () => {
                                    setDrawerOpen(false)
                                    setPreparing(item.label)
                                  },
                                }
                              : COMING_SOON)}
                          className={`group flex w-full cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-2 text-left text-body-sm transition-all ${
                            active
                              ? 'bg-primary-container font-bold text-on-primary shadow-sm'
                              : target
                                ? 'font-medium text-on-surface-variant hover:translate-x-0.5 hover:bg-surface-container-high hover:text-on-surface'
                                : 'text-on-surface-variant/60 hover:bg-surface-container'
                          }`}
                        >
                          <Icon name={item.icon} size={18} className={`shrink-0 ${active ? '' : 'text-outline group-hover:text-primary'}`} />
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                          {!target && <span className="shrink-0 rounded-full bg-surface-container-high px-1.5 py-0.5 text-[10px] font-medium text-on-surface-variant">{item.soon ?? 'Sắp ra mắt'}</span>}
                        </button>
                      )
                    })}
                  </nav>
                </div>
              ))}
            </div>
          </aside>
          <div aria-hidden="true" className="animate-backdrop-in fixed inset-0 z-40 bg-black/60 lg:hidden" onClick={() => setDrawerOpen(false)} />
        </>
      )}

      <div className="relative flex min-w-0 flex-1 flex-col">
        <Header
          user={user}
          subtitle={subtitle}
          onNavigate={onNavigate}
          onLogout={onLogout}
          onOpenMenu={() => setDrawerOpen(true)}
          onSearch={onSearch}
          searchMessage={searchMessage}
          pageLabel={pageLabel}
          page={page}
          title={title}
          note={note}
        />
        <main key={page} className="animate-page-in mx-auto w-full max-w-[1440px] flex-1 space-y-space-md px-space-md py-space-lg lg:px-space-lg">{children}</main>
      </div>
      <MobileTabs
        items={[
          ...midMain(nav.rail.filter((it) => it.page).slice(0, 4)).map((it) => ({ label: SHORT[it.page as string] ?? it.label, icon: it.icon, active: it.page === page, main: isMain(it), leaves: true, onSelect: () => onNavigate(it.page as AdminPage) })),
          { label: 'Menu', icon: 'menu', onSelect: () => setDrawerOpen(true) },
        ]}
      />
      {preparing && <ComingSoonModal feature={preparing} title={`${PREPARING}!`} onClose={() => setPreparing(null)} />}
    </div>
  )
}

function Header({
  user,
  subtitle,
  onLogout,
  onOpenMenu,
  onSearch,
  searchMessage,
  onNavigate,
  pageLabel,
  page,
  title,
  note,
}: {
  page: AdminPage
  title?: string
  note?: string | null
  pageLabel?: string
  user: StaffUser
  subtitle: string // chức vụ / "Quản lý" / "Nhân viên"
  onNavigate: (page: AdminPage) => void
  onLogout: () => void
  onOpenMenu: () => void
  onSearch?: (q: string) => void
  searchMessage?: string | null
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [todayText] = useState(() => TODAY.format(new Date()))
  const [pwOpen, setPwOpen] = useState(false) // hộp thoại đổi mật khẩu
  const [pwDone, setPwDone] = useState<string | null>(null)
  useEffect(() => {
    if (!pwDone) return
    const timer = window.setTimeout(() => setPwDone(null), 5000)
    return () => window.clearTimeout(timer)
  }, [pwDone])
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
    <header className="sticky top-0 z-40 box-content h-16 [view-transition-name:app-header] bg-surface/90 pt-[env(safe-area-inset-top)] shadow-[0_1px_0_rgba(255,255,255,0.08),0_8px_24px_rgba(0,0,0,0.35)] backdrop-blur-xl lg:h-20">
      <div className="flex h-16 w-full items-center justify-between gap-space-md px-space-md lg:h-20 lg:px-space-lg">
        <div className="flex min-w-0 flex-1 items-center gap-space-md">
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="Mở menu"
            className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container lg:hidden"
          >
            <Icon name="menu" size={22} />
          </button>
          {title ? (
            <div key={page} className="g31-title min-w-0">
              <h1 className="truncate text-body-lg leading-tight font-bold tracking-tight text-on-surface lg:text-headline-sm lg:leading-tight">{title}</h1>
              <p className="truncate text-caption text-on-surface-variant lg:text-body-sm">{note ?? todayText}</p>
            </div>
          ) : (
            <div key={page} className="g31-title min-w-0">
              <p className="truncate text-body-sm font-semibold text-on-surface lg:text-body-lg">{pageLabel ?? todayText}</p>
              {pageLabel && <p className="truncate text-caption text-on-surface-variant lg:text-body-sm">{todayText}</p>}
            </div>
          )}
        </div>
        {/* Ô tìm nhanh + phím tắt: chỉ màn có xử lý tìm (Dashboard quầy). Điện thoại: nút kính lúp, bấm thì mở ra */}
        {onSearch && (
          <>
            <form role="search" onSubmit={submit} className="g31-find shrink-0 lg:w-72 xl:w-96">
              <div className="relative">
                <Icon name="search" size={20} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" />
                <input
                  type="search"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  aria-label="Tìm nhanh"
                  placeholder="Tìm bàn, mã hóa đơn, SĐT hội viên..."
                  className="h-10 w-full rounded-xl border border-white/10 bg-surface-container-low pr-space-md pl-10 text-body-sm text-on-surface transition-all placeholder:text-on-surface-variant focus:border-primary/60 focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>
            </form>
            {searchMessage && (
              <p role="status" className="animate-slide-down absolute top-full right-3 left-3 mt-2 rounded-xl border border-white/10 bg-[#2a2320] px-4 py-3 text-body-sm text-on-surface shadow-lg lg:left-auto lg:w-96">
                {searchMessage}
              </p>
            )}
          </>
        )}
        <div className="flex items-center gap-space-sm sm:gap-space-md">
          {/* UC-53: thông báo của nhân viên (vd Boss duyệt / từ chối yêu cầu điều chỉnh điểm – TC-M36-15) */}
          <NotificationBell
            onNavigate={(target) => {
              if (target === 'rewards') onNavigate('rewards')
            }}
            // Quản lý: đơn chờ duyệt / cảnh báo điện thoại chấm công → Quản lý chấm công; đổi ca → Lịch làm việc / Xếp lịch tuần
            onOpenItem={
              workspaceOfUser(user) === 'employee'
                ? (n) => {
                    const target = adminNotificationTarget(n, false)
                    if (target) onNavigate(target)
                  }
                : undefined
            }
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
              className="flex cursor-pointer items-center gap-space-sm rounded-full bg-surface-container-low p-1 pr-1 text-left select-none hover:bg-surface-container md:pr-space-sm"
            >
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt="" className="h-8 w-8 rounded-full object-cover" />
              ) : (
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-primary-container text-caption font-bold text-on-primary">{initials(user.fullName)}</span>
              )}
              <span className="hidden flex-col md:flex">
                <span className="text-body-sm leading-tight font-medium text-on-surface">{user.fullName}</span>
                <span className="text-caption leading-none text-on-surface-variant">{subtitle}</span>
              </span>
            </button>
            {menuOpen && (
              <div role="menu" aria-label="Tài khoản" className="absolute top-full right-0 z-50 mt-2 flex w-56 flex-col gap-0.5 rounded-2xl border border-white/10 bg-surface-container/95 p-space-xs shadow-[0_16px_40px_rgba(0,0,0,0.45)] backdrop-blur-xl">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    onNavigate('profile')
                  }}
                  className="flex cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-space-xs text-body-sm text-on-surface hover:bg-surface-container-high"
                >
                  <Icon name="account_circle" size={18} />
                  Hồ sơ cá nhân
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    setPwOpen(true)
                  }}
                  className="flex cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-space-xs text-body-sm text-on-surface hover:bg-surface-container-high"
                >
                  <Icon name="key" size={18} />
                  Đổi mật khẩu
                </button>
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
      {/* Portal: header có backdrop-blur nên position: fixed bên trong sẽ bị giới hạn trong header */}
      {pwOpen &&
        createPortal(
          <ChangePasswordDialog
            onClose={() => setPwOpen(false)}
            onAuthError={() => {
              clearTokens()
              onLogout()
            }}
            onDone={(msg) => {
              setPwOpen(false)
              setPwDone(msg)
            }}
          />,
          document.body,
        )}
      {pwDone &&
        createPortal(
          <div role="status" className="animate-slide-down fixed right-4 bottom-4 z-50 rounded-lg bg-inverse-surface px-4 py-3 text-body-sm text-inverse-on-surface shadow-lg">
            {pwDone}
          </div>,
          document.body,
        )}
    </header>
  )
}
