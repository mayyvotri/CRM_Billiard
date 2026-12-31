import { useContext, useEffect, useId, useRef, useState } from 'react'
import StaffLayout from '../staff/StaffLayout'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ApiError, clearTokens } from '../../api/client'
import { getProfile, onStoreBrandChanged } from '../../api/profile'
import type { AppNotification } from '../../api/notifications'
import { Icon } from '../../components/Icon'
import MobileTabs from '../../components/MobileTabs'
import { COMING_SOON, emitNotificationsChanged } from '../customer/format'
import AccountMenu from '../customer/AccountMenu'
import CustomerRail from '../customer/CustomerRail'
import type { RailGroup } from '../customer/CustomerRail'
import LiquidBackground from '../customer/LiquidBackground'
import NotificationBell from '../customer/NotificationBell'
import { ApprovalActions } from './adminUi'
import ChangePasswordDialog from './ChangePasswordDialog'
import { AdminNavContext, adminNotificationTarget, foldVi } from './adminUiUtils'
import { listTables } from '../../api/catalog'
import type { PlayTable } from '../../api/catalog'
import { listCustomers } from '../../api/customers'
import { INVOICE_STATUS_LABEL, listInvoices } from '../../api/invoices'
import { findRedemptionByCode } from '../../api/rewards'
import { listStores } from '../../api/stores'
import { listTemplates, searchCustomerVouchers, VOUCHER_STATUS_LABEL } from '../../api/vouchers'
import { fmtDate, fmtPhone, fmtPoints } from '../customer/format'

// Khung quản trị (chủ quán / admin) đồng bộ giao diện khách hàng (21/12/2026): nền tối nhấn đỏ (.cust-theme) +
// nền chất lỏng, desktop dùng menu dọc co giãn #040 (chia nhóm), điện thoại/tablet dùng ngăn kéo cũ.
// Header: tìm nhanh ⌘K, Tạo mới, chuông, tài khoản.
// Mục/nút chưa có màn → "Sắp ra mắt" (aria-disabled). Khối "Trạng thái sàn đấu" chưa có dữ liệu bàn → bỏ.

// dashboard: M30 (chỉ Boss) · customers: M19 + chi tiết M20 (Boss, Staff) · points: M21 (quyền point.view)
// pointApprovals: M23 · reconciliation: M22 · pointConfigs: M24 (chỉ Boss: point.approve / reconcile / config)
// voucherTemplates: M25 · campaigns: M26 (+ wizard M27) – chỉ Boss (voucher.manage / campaign.manage)
// rewards: M29 quà tặng & lượt đổi (Boss đủ quyền; Staff chỉ trao quà) · reports: M31 báo cáo chuyên sâu (chỉ Boss)
// staff: M32 tài khoản nhân viên & phân quyền (chỉ Boss, user.manage)
// staffDashboard: M36 dashboard ca cá nhân (chỉ Staff, quyền report.shift) · catalog: M18 danh mục (chỉ Boss)
// employeeDashboard / myAttendance / mySchedule: Dashboard nhân viên (chỉ Staff) · shiftBoard: xếp ca + bảng công (Boss)
// tiers: hạng thành viên của quán (chủ quán đặt ngưỡng) · stores: quản lý quán + chủ quán (chỉ ADMIN, nhiều quán 14/12/2026)
// adminDashboard / auditLogs / security: màn của ADMIN (tổng quan hệ thống, nhật ký thao tác, chính sách bảo mật)
export type AdminPage = 'dashboard' | 'staffDashboard' | 'notifications' | 'catalog' | 'customers' | 'points' | 'pointApprovals' | 'reconciliation' | 'pointConfigs' | 'voucherTemplates' | 'campaigns' | 'rewards' | 'reports' | 'staff' | 'tiers' | 'stores' | 'adminDashboard' | 'auditLogs' | 'security' | 'alerts' | 'profile' | 'pointDesk' | 'counterScan' | 'employeeDashboard' | 'myAttendance' | 'mySchedule' | 'shiftBoard' | 'rosterSetup' | 'shiftSignup' | 'rosterWeek' | 'payroll' | 'myPay' | 'myTasks' | 'taskBoard'

type NavItem = { label: string; icon: string; page?: AdminPage; bossOnly?: boolean; staffOnly?: boolean }
// icon: icon của nhóm trên menu dọc thu gọn
type NavGroup = { title: string; icon: string; items: NavItem[] }
// ADMIN (quản trị hệ thống) không làm nghiệp vụ quán: chỉ có menu riêng này
const ADMIN_NAV: NavGroup[] = [
  {
    title: 'Tổng quan',
    icon: 'space_dashboard',
    items: [
      { label: 'Tổng quan hệ thống', icon: 'monitoring', page: 'adminDashboard' },
      { label: 'Cảnh báo bất thường', icon: 'warning', page: 'alerts' },
    ],
  },
  { title: 'Quản lý', icon: 'storefront', items: [{ label: 'Quán & Chủ quán', icon: 'storefront', page: 'stores' }] },
  {
    title: 'Hệ thống',
    icon: 'settings',
    items: [
      { label: 'Nhật ký hoạt động', icon: 'history', page: 'auditLogs' },
      { label: 'Chính sách bảo mật', icon: 'shield_lock', page: 'security' },
    ],
  },
]
const NAV_GROUPS: NavGroup[] = [
  {
    title: 'Tổng quan',
    icon: 'space_dashboard',
    items: [
      { label: 'Tổng quan quán', icon: 'monitoring', page: 'dashboard', bossOnly: true },
      { label: 'Dashboard của tôi', icon: 'dashboard', page: 'staffDashboard', staffOnly: true },
      { label: 'Báo cáo & Thống kê', icon: 'analytics', page: 'reports', bossOnly: true },
    ],
  },
  {
    title: 'Khách hàng',
    icon: 'groups',
    items: [
      { label: 'Danh sách hội viên', icon: 'group', page: 'customers' },
      { label: 'Hạng thành viên VIP', icon: 'workspace_premium', page: 'tiers', bossOnly: true },
    ],
  },
  {
    title: 'Bán hàng',
    icon: 'point_of_sale',
    items: [
      { label: 'Đặt bàn & Giữ chỗ', icon: 'event_available' },
      { label: 'Hóa đơn quầy POS', icon: 'point_of_sale' },
    ],
  },
  {
    title: 'Loyalty & Ưu đãi',
    icon: 'loyalty',
    items: [
      // Chủ quán: màn quầy tích / đổi điểm; nhân viên: giữ "Sắp ra mắt" như cũ
      { label: 'Tích & Đổi điểm', icon: 'loyalty', page: 'pointDesk', bossOnly: true },
      { label: 'Tích & Đổi điểm', icon: 'loyalty', staffOnly: true },
      { label: 'Quét QR / OTP', icon: 'qr_code_scanner', page: 'counterScan' },
      { label: 'Quà tặng & Lượt đổi', icon: 'card_giftcard', page: 'rewards' },
      { label: 'Giao dịch điểm', icon: 'receipt_long', page: 'points' },
      { label: 'Duyệt điều chỉnh điểm', icon: 'published_with_changes', page: 'pointApprovals', bossOnly: true },
      { label: 'Đối soát sổ cái', icon: 'balance', page: 'reconciliation', bossOnly: true },
      { label: 'Voucher & Chiến dịch', icon: 'confirmation_number', page: 'campaigns', bossOnly: true },
      { label: 'Mẫu voucher', icon: 'local_activity', page: 'voucherTemplates', bossOnly: true },
    ],
  },
  {
    title: 'Nhân sự',
    icon: 'badge',
    items: [
      { label: 'Lịch & Chấm công', icon: 'calendar_month', page: 'shiftBoard', bossOnly: true },
      { label: 'Xếp lịch tuần', icon: 'event_note', page: 'rosterWeek', bossOnly: true },
      { label: 'Quản lý nhiệm vụ', icon: 'task_alt', page: 'taskBoard', bossOnly: true },
      { label: 'Lương nhân viên', icon: 'payments', page: 'payroll', bossOnly: true },
    ],
  },
  {
    title: 'Hệ thống',
    icon: 'settings',
    items: [
      { label: 'Thông báo hệ thống', icon: 'notifications_active', page: 'notifications' },
      { label: 'Tài khoản nhân viên', icon: 'manage_accounts', page: 'staff', bossOnly: true },
      { label: 'Bảng giá & Bàn chơi', icon: 'table_restaurant', page: 'catalog' },
      { label: 'Cấu hình tích điểm', icon: 'tune', page: 'pointConfigs', bossOnly: true },
    ],
  },
]

const ROLE_BADGE: Record<string, { badge: string; caption: string }> = {
  ADMIN: { badge: 'ADMIN', caption: 'Quản trị hệ thống' },
  BOSS: { badge: 'BOSS', caption: 'Chủ quán' },
  STAFF: { badge: 'STAFF', caption: 'Nhân viên' },
}

// store: quán đang làm việc (chủ quán / nhân viên) → hiện tên quán dưới tên người dùng
type LayoutUser = { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null }

type Props = {
  page: AdminPage
  user: LayoutUser
  onNavigate: (page: AdminPage) => void
  onLogout: () => void
  /** Tên trang + ghi chú ngắn: hiện trên thanh đầu */
  title?: string
  note?: string
  children: ReactNode
}

// Nhóm menu theo vai trò: mục chỉ dành cho Boss bị ẩn với Staff; nhóm rỗng thì bỏ. ADMIN: menu riêng.
function navGroups(role: string) {
  const isBoss = role === 'BOSS'
  return role === 'ADMIN'
    ? ADMIN_NAV
    : NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => (isBoss ? !i.staffOnly : !i.bossOnly)) })).filter((g) => g.items.length)
}

// Nhân viên quầy (STAFF): mọi màn dùng chung khung thu ngân (StaffLayout) → 1 menu trái duy nhất, không đổi giao diện
export default function AdminLayout(props: Props) {
  if (props.user.role === 'STAFF') {
    const { page, user, onNavigate, onLogout, title, note, children } = props
    return (
      <StaffLayout page={page} user={user} title={title} note={note} onNavigate={onNavigate} onLogout={onLogout}>
        {children}
      </StaffLayout>
    )
  }
  return <ManagerLayout {...props} />
}

function ManagerLayout({ page, user, onNavigate, onLogout, title, note, children }: Props) {
  // Mobile/tablet: sidebar mở dạng ngăn kéo
  const [drawerOpen, setDrawerOpen] = useState(false)
  const brand = useStoreBrand(user.role, user.store ?? null)
  const role = ROLE_BADGE[user.role] ?? { badge: user.role, caption: '' }
  // Menu dọc: chỉ hiện các nhóm chính; rê chuột mở menu rồi bấm tên nhóm để xổ các mục con
  const railGroups: RailGroup<AdminPage>[] = navGroups(user.role).map((g) => ({
    title: g.title,
    icon: g.icon,
    items: g.items.map((it) => ({ label: it.label, icon: it.icon, page: it.page })),
  }))
  return (
    <div className="cust-theme flex min-h-screen pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-body-regular text-on-surface antialiased">
      <LiquidBackground />
      {/* Desktop (≥ lg): menu dọc co giãn — rê chuột thì mở rộng và bóp nội dung lại */}
      <aside aria-label="Menu quản trị" className="relative z-[45] hidden lg:block">
        <CustomerRail
          groups={railGroups}
          page={page}
          brandName={brand?.name ?? 'Điểm Hẹn CRM'}
          brandCaption={brand ? undefined : 'Quản trị hệ thống'}
          brandLogoUrl={brand?.logoUrl}
          user={{ fullName: user.fullName, subtitle: role.caption, avatarUrl: user.avatarUrl ?? null }}
          onNavigate={onNavigate}
          onOpenProfile={() => onNavigate('profile')}
        />
      </aside>
      {/* Mobile/tablet: ngăn kéo */}
      {drawerOpen && (
        <>
          <aside aria-label="Menu quản trị (di động)" className="animate-drawer-in fixed top-0 left-0 z-50 flex h-screen w-[264px] flex-col bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] shadow-2xl lg:hidden">
            <Sidebar
              page={page}
              role={user.role}
              store={user.store}
              onNavigate={(p) => {
                setDrawerOpen(false)
                onNavigate(p)
              }}
              onClose={() => setDrawerOpen(false)}
            />
          </aside>
          <div aria-hidden="true" className="animate-backdrop-in fixed inset-0 z-40 bg-black/60 lg:hidden" onClick={() => setDrawerOpen(false)} />
        </>
      )}

      <div className="relative flex min-w-0 flex-1 flex-col">
        <Header page={page} title={title} note={note} user={user} onLogout={onLogout} onNavigate={onNavigate} onOpenMenu={() => setDrawerOpen(true)} />
        <main className="animate-page-in w-full flex-1 px-space-md py-space-lg lg:px-space-lg">
          {children}
        </main>
      </div>
      <MobileTabs
        items={[
          ...(user.role === 'ADMIN'
            ? ([['Tổng quan', 'grid_view', 'adminDashboard'], ['Cảnh báo', 'warning', 'alerts'], ['Quán', 'storefront', 'stores']] as const)
            : ([['Tổng quan', 'grid_view', 'dashboard'], ['Hội viên', 'group', 'customers'], ['Quét mã', 'qr_code_scanner', 'counterScan'], ['Chấm công', 'fingerprint', 'shiftBoard']] as const)
          ).map(([label, icon, p]) => ({ label, icon, active: p === page, main: p === 'counterScan', leaves: true, onSelect: () => onNavigate(p) })),
          { label: 'Menu', icon: 'menu', onSelect: () => setDrawerOpen(true) },
        ]}
      />
    </div>
  )
}

function Sidebar({
  page,
  role,
  store,
  onNavigate,
  onClose,
}: {
  page: AdminPage
  role: string
  store?: { name: string; logoUrl?: string | null } | null
  onNavigate: (p: AdminPage) => void
  onClose: () => void
}) {
  const groups = navGroups(role)
  // Ngăn kéo (điện thoại / tablet): giống menu dọc desktop — chỉ hiện nhóm chính, nhóm chứa màn đang mở xổ sẵn
  const [openGroup, setOpenGroup] = useState<string | null>(() => groups.find((g) => g.items.some((it) => it.page === page))?.title ?? null)
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex h-16 items-center gap-space-sm px-space-md">
        <StoreBrand role={role} fallbackStore={store ?? null} />
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng menu"
          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container lg:hidden"
        >
          <Icon name="close" size={20} />
        </button>
      </div>
      <nav aria-label="Các nhóm chức năng" className="flex-1 space-y-1 overflow-y-auto px-space-sm py-space-sm">
        {groups.map((g, gi) => {
          const open = openGroup === g.title
          const holdsActive = g.items.some((it) => it.page === page)
          const listId = 'drawer-g-' + gi
          return (
            <div key={g.title}>
              {/* Tiêu đề nhóm: ấn để xổ / thu các mục con (mỗi lúc 1 nhóm) */}
              <button
                type="button"
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => setOpenGroup(open ? null : g.title)}
                className={`flex w-full cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-2.5 text-left text-body-sm font-semibold transition-colors ${
                  holdsActive && !open ? 'bg-surface-container-high text-on-surface' : open ? 'text-on-surface' : 'text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface'
                }`}
              >
                <Icon name={g.icon} size={20} filled={holdsActive} className={holdsActive ? 'text-primary' : 'text-outline'} />
                <span className="flex-1 truncate">{g.title}</span>
                <Icon name="expand_more" size={18} className={`text-outline transition-transform duration-300 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
              </button>
              <div id={listId} inert={!open} className={`grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
                <div className="min-h-0 overflow-hidden">
                  <div className="ml-[18px] space-y-0.5 border-l border-white/10 py-1 pl-2">
                    {g.items.map((item) => {
                      const target = item.page
                      const active = target === page
                      return (
                        <button
                          key={item.label + (target ?? '')}
                          type="button"
                          aria-current={active ? 'page' : undefined}
                          {...(target ? { onClick: () => onNavigate(target) } : COMING_SOON)}
                          className={`group flex w-full cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-2 text-left text-body-sm transition-all ${
                            active
                              ? 'bg-primary-container font-bold text-on-primary shadow-sm'
                              : 'font-medium text-on-surface-variant hover:translate-x-0.5 hover:bg-surface-container-high hover:text-on-surface'
                          }`}
                        >
                          <Icon name={item.icon} size={18} className={`transition-transform duration-200 group-hover:scale-110 ${active ? '' : 'text-outline group-hover:text-primary'}`} />
                          <span className="truncate">{item.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>
            </div>
          )
        })}
      </nav>
    </div>
  )
}

function Header({
  user,
  onLogout,
  onNavigate,
  onOpenMenu,
  page,
  title,
  note,
}: {
  page: AdminPage
  title?: string
  note?: string
  user: LayoutUser
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
  onOpenMenu: () => void
}) {
  const isBoss = user.role === 'BOSS'
  // Trang chi tiết có tên riêng trong nội dung → thanh đầu chỉ ghi tên mục menu
  const name = title ?? navGroups(user.role).flatMap((g) => g.items).find((it) => it.page === page)?.label
  const Name = title ? 'h1' : 'p'
  // Chuông M14 bản quản trị: bấm thông báo → màn liên quan; Boss duyệt / từ chối ngay trong dropdown (TC-M14-08)
  const openNotification = (n: AppNotification) => {
    if (n.referenceType === 'CUSTOMER') return onNavigate('customers')
    // Cảnh báo bất thường (ADMIN)
    if (n.referenceType === 'ALERT') return onNavigate('alerts')
    const target = adminNotificationTarget(n, isBoss)
    if (target) onNavigate(target)
  }
  const [pwOpen, setPwOpen] = useState(false)
  const [pwDone, setPwDone] = useState<string | null>(null)
  useEffect(() => {
    if (!pwDone) return
    const t = setTimeout(() => setPwDone(null), 4000)
    return () => clearTimeout(t)
  }, [pwDone])
  const role = ROLE_BADGE[user.role] ?? { badge: user.role, caption: '' }


  return (
    <header className="sticky top-0 z-40 box-content flex h-16 items-center [view-transition-name:app-header] pt-[env(safe-area-inset-top)] justify-between gap-space-sm bg-surface/90 px-space-md shadow-[0_1px_0_rgba(255,255,255,0.08),0_8px_24px_rgba(0,0,0,0.35)] backdrop-blur-xl lg:h-20 lg:px-space-lg">
      <div className="flex min-w-0 flex-1 items-center gap-space-sm">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Mở menu"
          className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container lg:hidden"
        >
          <Icon name="menu" size={22} />
        </button>
        {name && (
          <div key={page} className="g31-title min-w-0">
            <Name className="truncate text-body-lg leading-tight font-bold tracking-tight text-on-surface lg:text-headline-sm lg:leading-tight">{name}</Name>
            {note && <p className="truncate text-caption text-on-surface-variant lg:text-body-sm">{note}</p>}
          </div>
        )}
      </div>
      {/* Tìm nhanh toàn cục ⌘K / Ctrl+K (UC-11). Điện thoại: chỉ còn nút kính lúp, chạm vào thì mở rộng hết thanh đầu */}
      <div className="g31-find shrink-0 lg:w-64 xl:w-80">
        <GlobalSearch role={user.role} onLogout={onLogout} onNavigate={onNavigate} />
      </div>
      <div className="flex shrink-0 items-center gap-space-sm sm:gap-space-md">
        {user.role !== 'ADMIN' && (
        <button
          type="button"
          {...COMING_SOON}
          className="hidden h-10 cursor-pointer items-center gap-space-xs rounded-lg bg-primary-container px-space-md text-body-sm font-semibold whitespace-nowrap text-on-primary shadow-sm transition-colors hover:bg-primary xl:flex"
        >
          <Icon name="add" size={18} />
          Tạo mới
        </button>
        )}
        <NotificationBell
          onOpenItem={openNotification}
          onViewAll={() => onNavigate('notifications')}
          renderActions={
            isBoss
              ? (n) =>
                  n.approval ? (
                    <ApprovalActions
                      n={n}
                      compact
                      onNavigate={onNavigate}
                      onDone={() => emitNotificationsChanged()}
                      onAuthError={() => {
                        clearTokens()
                        onLogout()
                      }}
                    />
                  ) : null
              : undefined
          }
        />
        <div className="hidden h-8 w-px bg-surface-container-highest sm:block" />
        {/* Vai trò + tên cạnh ảnh đại diện (như chip điểm của khách); điện thoại chỉ còn ảnh */}
        <span data-testid="header-role" className="hidden h-10 items-center gap-1.5 rounded-full bg-surface-container-low px-space-sm xl:flex">
          <span className="max-w-[130px] truncate text-body-sm font-semibold text-on-surface">{user.fullName}</span>
          <span className="rounded bg-surface-container-high px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-primary uppercase">{role.badge}</span>
        </span>
        <AccountMenu
          label={`Tài khoản ${user.fullName}`}
          name={user.fullName}
          subtitle={user.store?.name ? `${role.caption} · ${user.store.name}` : role.caption}
          avatarUrl={user.avatarUrl ?? null}
          items={[
            { label: 'Hồ sơ cá nhân', icon: 'profile', onSelect: () => onNavigate('profile') },
            { label: 'Đổi mật khẩu', icon: 'key', onSelect: () => setPwOpen(true) },
          ]}
          onLogout={onLogout}
        />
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

// Góc trái trên cùng: logo + tên quán của chủ quán / nhân viên (lấy mới mỗi lần mở trang, tải lại khi chủ quán đổi logo).
// ADMIN không thuộc quán nào → tên hệ thống. Chưa tải xong / lỗi → quán trong thông tin đăng nhập.
// Tên + logo quán của chủ quán / nhân viên (lấy mới, tải lại khi đổi logo). ADMIN không thuộc quán → null.
function useStoreBrand(role: string, fallbackStore: { name: string; logoUrl?: string | null } | null) {
  const isStoreRole = role === 'BOSS' || role === 'STAFF'
  const [fresh, setFresh] = useState<{ name: string; logoUrl: string | null } | null>(null)
  useEffect(() => {
    if (!isStoreRole) return
    let ctrl = new AbortController()
    const load = () => {
      ctrl.abort()
      ctrl = new AbortController()
      getProfile(ctrl.signal)
        .then((p) => p.store && setFresh({ name: p.store.name, logoUrl: p.store.logoUrl }))
        .catch(() => {}) // giữ tên quán trong thông tin đăng nhập
    }
    load()
    const off = onStoreBrandChanged(load)
    return () => {
      off()
      ctrl.abort()
    }
  }, [isStoreRole])
  return isStoreRole ? (fresh ?? fallbackStore) : null
}

function StoreBrand({ role, fallbackStore }: { role: string; fallbackStore: { name: string; logoUrl?: string | null } | null }) {
  const store = useStoreBrand(role, fallbackStore)
  return (
    <>
      {store?.logoUrl ? (
        <img src={store.logoUrl} alt={`Logo ${store.name}`} className="h-9 w-9 shrink-0 rounded-lg bg-surface-container-lowest object-cover" />
      ) : (
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-container">
          <Icon name="sports_score" size={22} className="text-secondary-container" />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body-sm font-bold tracking-tight text-primary uppercase">{store?.name ?? 'Điểm Hẹn CRM'}</span>
        {!store && <span className="truncate text-caption text-on-surface-variant">Quản trị hệ thống</span>}
      </div>
    </>
  )
}

// ---------------- Tìm nhanh toàn cục (header) ----------------
// Gõ ≥ 2 ký tự: tìm song song trong các nguồn đã có API (mỗi nguồn 5 kết quả), nguồn nào lỗi / không có quyền thì bỏ qua.
// Chủ quán / nhân viên: chức năng, hội viên (tên, SĐT, mã), hóa đơn (mã), bàn chơi (mã / tên), mã nhận quà RED-…,
// voucher của khách (đoạn mã voucher, tên / SĐT / mã khách), mẫu voucher (chủ quán).
// ADMIN: chức năng + quán. ↑/↓ chọn, Enter mở, Esc đóng; ⌘K / Ctrl+K để nhảy vào ô tìm.

const SEARCH_DEBOUNCE_MS = 250
type Hit = { id: string; icon: string; title: string; subtitle?: string; onSelect?: () => void }
type HitSection = { key: string; title: string; hits: Hit[] }

function GlobalSearch({ role, onLogout, onNavigate }: { role: string; onLogout: () => void; onNavigate: (page: AdminPage) => void }) {
  const nav = useContext(AdminNavContext)
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [result, setResult] = useState<{ q: string; sections: HitSection[] } | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const tablesRef = useRef<PlayTable[] | null>(null) // danh sách bàn ít thay đổi → tải 1 lần
  const listId = useId()
  const q = text.trim()
  const isAdmin = role === 'ADMIN'
  const isBoss = role === 'BOSS'

  // Chức năng trên menu khớp từ khoá (không dấu)
  const menuHits: Hit[] = !q
    ? []
    : navGroups(role)
        .flatMap((g) => g.items.filter((it) => it.page).map((it) => ({ ...it, group: g.title })))
        // Khớp từng từ (không dấu): "tich diem" khớp "Tích & Đổi điểm"
        .filter((it) => {
          const hay = foldVi(it.label + ' ' + it.group)
          return foldVi(q).split(/\s+/).every((w) => hay.includes(w))
        })
        .slice(0, 5)
        .map((it) => ({ id: 'page-' + it.page, icon: it.icon, title: it.label, subtitle: it.group, onSelect: () => onNavigate(it.page as AdminPage) }))

  const remoteReady = q.length >= 2 && result?.q === q
  const loading = q.length >= 2 && !remoteReady
  const sections: HitSection[] = [...(menuHits.length ? [{ key: 'menu', title: 'Chức năng', hits: menuHits }] : []), ...(remoteReady ? result.sections : [])]
  const flat = sections.flatMap((s) => s.hits)

  // Hàm điều hướng đổi theo mỗi lần render của App → giữ trong ref để không tìm lại khi chỉ đổi tham chiếu
  const onLogoutRef = useRef(onLogout)
  const navRef = useRef({ nav, onNavigate })
  useEffect(() => {
    onLogoutRef.current = onLogout
    navRef.current = { nav, onNavigate }
  })

  useEffect(() => {
    if (q.length < 2) return
    const { nav, onNavigate } = navRef.current
    const ctrl = new AbortController()
    const signal = ctrl.signal
    const timer = setTimeout(async () => {
      const safe = async <T,>(p: () => Promise<T>): Promise<T | null> => {
        try {
          return await p()
        } catch (err) {
          if (err instanceof ApiError && err.code === 'UNAUTHENTICATED' && !signal.aborted) {
            clearTokens()
            onLogoutRef.current()
          }
          return null
        }
      }
      const openCustomer = (id: string) => (nav.openCustomer ? nav.openCustomer(id) : onNavigate('customers'))
      const tasks: Promise<HitSection | null>[] = []
      if (isAdmin) {
        tasks.push(
          safe(() => listStores({ q, limit: 5 }, signal)).then((r) =>
            r?.items.length
              ? { key: 'stores', title: 'Quán', hits: r.items.map((s) => ({ id: 'store-' + s.id, icon: 'storefront', title: s.name, subtitle: s.code + (s.address ? ' · ' + s.address : ''), onSelect: () => (nav.openStore ? nav.openStore(s.id) : onNavigate('stores')) })) }
              : null,
          ),
        )
      } else {
        tasks.push(
          safe(() => listCustomers({ q, tab: 'all', limit: 20 }, signal)).then((r) => {
            const items = (r?.items ?? []).filter((c) => c.status === 'ACTIVE' || c.status === 'LOCKED').slice(0, 5)
            return items.length
              ? { key: 'customers', title: 'Hội viên', hits: items.map((c) => ({ id: 'cus-' + c.id, icon: 'person', title: c.fullName, subtitle: [c.customerCode, c.phone ? fmtPhone(c.phone) : null, fmtPoints(c.pointBalance) + ' điểm'].filter(Boolean).join(' · '), onSelect: () => openCustomer(c.id) })) }
              : null
          }),
          safe(() => listInvoices({ q, limit: 5 }, signal)).then((r) =>
            r?.items.length
              ? {
                  key: 'invoices',
                  title: 'Hóa đơn',
                  hits: r.items.map((inv) => ({
                    id: 'inv-' + inv.id,
                    icon: 'receipt_long',
                    title: inv.invoiceCode,
                    subtitle: fmtPoints(inv.totalAmount) + ' đ · ' + INVOICE_STATUS_LABEL[inv.status] + (inv.customer ? ' · ' + inv.customer.fullName : ' · chưa gắn hội viên'),
                    onSelect: inv.customer ? () => openCustomer(inv.customer!.id) : undefined,
                  })),
                }
              : null,
          ),
          safe(async () => (tablesRef.current ??= (await listTables({}, signal)).items)).then((tables) => {
            const f = foldVi(q)
            const items = (tables ?? []).filter((t) => foldVi(t.tableCode + ' ' + t.name).includes(f)).slice(0, 5)
            return items.length
              ? { key: 'tables', title: 'Bàn chơi', hits: items.map((t) => ({ id: 'tbl-' + t.id, icon: 'table_restaurant', title: t.tableCode + ' · ' + t.name, subtitle: (t.area === 'POCKET' ? 'Pocket' : 'Carom') + ' · ' + fmtPoints(t.hourlyRate) + ' đ/giờ', onSelect: () => onNavigate('catalog') })) }
              : null
          }),
        )
        // Mã nhận quà dạng RED-2026-00001
        if (/^red-?\d/i.test(q)) {
          tasks.push(
            safe(() => findRedemptionByCode(q.toUpperCase())).then((r) =>
              r
                ? { key: 'redemptions', title: 'Mã nhận quà', hits: [{ id: 'red-' + r.id, icon: 'redeem', title: r.redemptionCode + ' · ' + (r.reward?.name ?? 'Quà'), subtitle: (r.customer ? r.customer.fullName + ' · ' : '') + fmtPoints(r.pointsUsed) + ' điểm', onSelect: () => onNavigate('rewards') }] }
                : null,
            ),
          )
        }
        // Voucher đã phát cho khách: theo đoạn mã voucher hoặc tên / SĐT / mã khách → gợi ý; bấm → hồ sơ khách tab Voucher
        if (!/^red-?\d/i.test(q)) {
          tasks.push(
            safe(() => searchCustomerVouchers(q, 5, signal)).then((list) =>
              list?.length
                ? {
                    key: 'customerVouchers',
                    title: 'Voucher của khách',
                    hits: list.map((cv) => ({
                      id: 'cv-' + cv.id,
                      icon: 'confirmation_number',
                      title: cv.voucherCode + ' · ' + (cv.voucher?.name ?? 'Voucher'),
                      subtitle: [VOUCHER_STATUS_LABEL[cv.status], cv.customer ? cv.customer.fullName + ' (' + cv.customer.customerCode + ')' : null, 'HSD ' + fmtDate(cv.expiresAt)].filter(Boolean).join(' · '),
                      onSelect: cv.customer ? () => (nav.openCustomer ? nav.openCustomer(cv.customer!.id, 'vouchers') : onNavigate('customers')) : undefined,
                    })),
                  }
                : null,
            ),
          )
        }
        if (isBoss) {
          tasks.push(
            safe(() => listTemplates({ q, limit: 5 }, signal)).then((r) =>
              r?.items.length
                ? { key: 'templates', title: 'Mẫu voucher', hits: r.items.map((t) => ({ id: 'vt-' + t.id, icon: 'local_activity', title: t.name, subtitle: (t.codePrefix ? 'Mã ' + t.codePrefix + ' · ' : '') + (t.discountType === 'PERCENT' ? 'Giảm ' + t.discountValue + '%' : 'Giảm ' + fmtPoints(t.discountValue) + ' đ'), onSelect: () => onNavigate('voucherTemplates') })) }
                : null,
            ),
          )
        }
      }
      const found = (await Promise.all(tasks)).filter((s): s is HitSection => s !== null)
      if (!signal.aborted) {
        setResult({ q, sections: found })
        setActive(0)
      }
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [q, isAdmin, isBoss])

  // ⌘K / Ctrl+K: nhảy vào ô tìm
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Bấm ra ngoài → đóng
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  function choose(hit: Hit | undefined) {
    if (!hit?.onSelect) return
    setOpen(false)
    setText('')
    inputRef.current?.blur()
    hit.onSelect()
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      setOpen(false)
      inputRef.current?.blur()
      return
    }
    if (!flat.length) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      const d = e.key === 'ArrowDown' ? 1 : -1
      setActive((i) => (Math.min(i, flat.length - 1) + d + flat.length) % flat.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(flat[Math.min(active, flat.length - 1)])
    }
  }

  const activeIndex = Math.min(active, flat.length - 1)
  const showPanel = open && q.length > 0
  let n = -1
  return (
    <div ref={boxRef} className="relative w-full">
      <Icon name="search" size={20} className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-outline" />
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label="Tìm nhanh toàn cục"
        aria-expanded={showPanel}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showPanel && flat[activeIndex] ? listId + '-' + activeIndex : undefined}
        autoComplete="off"
        placeholder={isAdmin ? 'Tìm quán, chức năng...' : 'Tìm hội viên, mã voucher, hóa đơn, số bàn...'}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setOpen(true)
          setActive(0)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="h-11 w-full rounded-lg bg-surface-container-low pr-3 pl-10 text-body-sm text-on-surface ring-1 ring-transparent placeholder:text-on-surface-variant/70 focus:ring-primary-container focus:outline-none sm:pr-12"
      />
      <kbd className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded bg-surface-container px-1.5 py-0.5 font-sans text-caption text-outline sm:block">⌘K</kbd>
      {showPanel && (
        <div className="animate-slide-down absolute top-full right-0 left-0 z-50 mt-2 max-h-[70vh] min-w-[min(420px,calc(100vw-2rem))] overflow-y-auto rounded-2xl bg-[#17131a]/[0.97] p-2 shadow-[0_24px_60px_rgba(0,0,0,0.6)] ring-1 ring-white/10 backdrop-blur-xl">
          <ul id={listId} role="listbox" aria-label="Kết quả tìm nhanh">
            {sections.map((s) => (
              <li key={s.key} role="presentation">
                <p className="px-3 pt-2 pb-1 text-[11px] font-bold tracking-wider text-on-surface-variant/70 uppercase">{s.title}</p>
                <ul role="presentation">
                  {s.hits.map((h) => {
                    n += 1
                    const i = n
                    const on = i === activeIndex
                    return (
                      <li
                        key={h.id}
                        id={listId + '-' + i}
                        role="option"
                        aria-selected={on}
                        aria-disabled={h.onSelect ? undefined : true}
                        onPointerMove={() => setActive(i)}
                        onClick={() => choose(h)}
                        className={'flex items-center gap-3 rounded-xl px-3 py-2 ' + (h.onSelect ? 'cursor-pointer ' : 'cursor-default opacity-70 ') + (on ? 'bg-white/[0.07]' : '')}
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-container text-primary">
                          <Icon name={h.icon} size={18} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body-sm font-semibold text-on-surface">{h.title}</span>
                          {h.subtitle && <span className="block truncate text-caption text-on-surface-variant">{h.subtitle}</span>}
                        </span>
                        {on && h.onSelect && <Icon name="keyboard_return" size={16} className="shrink-0 text-outline" />}
                      </li>
                    )
                  })}
                </ul>
              </li>
            ))}
          </ul>
          {loading && <p className="px-3 py-2 text-caption text-on-surface-variant">Đang tìm…</p>}
          {!loading && q.length >= 2 && !flat.length && (
            <p role="status" className="px-3 py-4 text-center text-body-sm text-on-surface-variant">
              Không tìm thấy kết quả cho “{q}”.
            </p>
          )}
          {q.length < 2 && !flat.length && <p className="px-3 py-3 text-caption text-on-surface-variant">Gõ ít nhất 2 ký tự để tìm.</p>}
        </div>
      )}
    </div>
  )
}
