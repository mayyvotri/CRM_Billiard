import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useTransition } from 'react'
import { readLoginInvite, restoreSession } from './api/auth'
import type { AuthUser, LoginInvite } from './api/auth'
import { clearTokens, getSavedSession, isAccessTokenFresh, LAST_VIEW_KEY, updateSavedUser } from './api/client'
import { disconnectRealtime } from './realtime/socket'
import type { AdminPage } from './features/admin/AdminLayout'
import { staffCanOpen, staffHomePage, workspaceOfUser } from './features/staff/workspace'
import type { DetailTab } from './features/admin/CustomerDetail'
import { AdminNavContext } from './features/admin/adminUiUtils'
import type { AdminNav } from './features/admin/adminUiUtils'
import type { CustomerPage } from './features/customer/CustomerLayout'
import ForgotPasswordForm from './features/auth/ForgotPasswordForm'
import LoginForm, { PhoneRequiredForm } from './features/auth/LoginForm'
import VerifyEmailForm from './features/auth/VerifyEmailForm'

// Tách code theo màn: mỗi màn là 1 file JS riêng, chỉ tải khi mở tới (màn đăng nhập tải ngay)
const AdminNotificationCenter = lazy(() => import('./features/admin/AdminNotificationCenter'))
const BossDashboard = lazy(() => import('./features/admin/BossDashboard'))
const EmployeeDashboard = lazy(() => import('./features/staff/EmployeeDashboard'))
const ShiftBoard = lazy(() => import('./features/admin/ShiftBoard'))
const RosterSetup = lazy(() => import('./features/admin/RosterSetup'))
const ShiftSignup = lazy(() => import('./features/staff/ShiftSignup'))
const RosterWeek = lazy(() => import('./features/admin/RosterWeek'))
const Payroll = lazy(() => import('./features/admin/Payroll'))
const ShiftSwap = lazy(() => import('./features/staff/ShiftSwap'))
const MyTasks = lazy(() => import('./features/staff/MyTasks'))
const TaskBoard = lazy(() => import('./features/admin/TaskBoard'))
const MyPay = lazy(() => import('./features/staff/MyPay'))
const CatalogManager = lazy(() => import('./features/admin/CatalogManager'))
const CustomerDetail = lazy(() => import('./features/admin/CustomerDetail'))
const CampaignDetail = lazy(() => import('./features/admin/CampaignDetail'))
const CampaignList = lazy(() => import('./features/admin/CampaignList'))
const CampaignWizard = lazy(() => import('./features/admin/CampaignWizard'))
const CustomerList = lazy(() => import('./features/admin/CustomerList'))
const PointLedger = lazy(() => import('./features/admin/PointLedger'))
const PointApprovals = lazy(() => import('./features/admin/PointApprovals'))
const PointConfigs = lazy(() => import('./features/admin/PointConfigs'))
const PointDesk = lazy(() => import('./features/admin/PointDesk'))
const PointReconciliation = lazy(() => import('./features/admin/PointReconciliation'))
const ReportCenter = lazy(() => import('./features/admin/ReportCenter'))
const RewardManager = lazy(() => import('./features/admin/RewardManager'))
const StaffAccounts = lazy(() => import('./features/admin/StaffAccounts'))
const StoreManager = lazy(() => import('./features/admin/StoreManager'))
const StoreDetail = lazy(() => import('./features/admin/StoreDetail'))
const AdminDashboard = lazy(() => import('./features/admin/AdminDashboard'))
const AuditLogs = lazy(() => import('./features/admin/AuditLogs'))
const SecuritySettings = lazy(() => import('./features/admin/SecuritySettings'))
const AlertsCenter = lazy(() => import('./features/admin/AlertsCenter'))
const ProfilePage = lazy(() => import('./features/profile/ProfilePage'))
const TierSettings = lazy(() => import('./features/admin/TierSettings'))
const VoucherTemplates = lazy(() => import('./features/admin/VoucherTemplates'))
const StaffDashboard = lazy(() => import('./features/staff/StaffDashboard'))
const CounterScan = lazy(() => import('./features/staff/CounterScan'))
const CustomerDashboard = lazy(() => import('./features/customer/CustomerDashboard'))
const NotificationCenter = lazy(() => import('./features/customer/NotificationCenter'))
const PointWallet = lazy(() => import('./features/customer/PointWallet'))
const RewardShop = lazy(() => import('./features/customer/RewardShop'))
const VoucherHunt = lazy(() => import('./features/customer/VoucherHunt'))

// Tạm thời chưa có router: chuyển màn bằng state
type View =
  | { name: 'login'; invite?: LoginInvite } // invite: nhân viên / khách vừa quét mã QR đăng nhập lần đầu
  | { name: 'restoring' } // tải lại trang: đang khôi phục phiên đăng nhập
  | { name: 'register' }
  | { name: 'verify'; email: string; cooldown: number }
  | { name: 'forgot' }
  | { name: 'home'; user: AuthUser; page: CustomerPage } // page: màn khách hàng đang mở
  | { name: 'admin'; user: AuthUser; page: AdminPage; notice?: string } // Boss / Staff: màn quản trị đang mở
  // Wizard chiến dịch (M27): campaignId = bản nháp / chiến dịch sắp mở đang sửa; không có = tạo mới
  | { name: 'campaignWizard'; user: AuthUser; campaignId?: string }
  // Chi tiết chiến dịch (M28)
  | { name: 'campaignDetail'; user: AuthUser; campaignId: string }
  // Chi tiết khách (M20): tab / hộp thoại mở sẵn; redirectedFrom = mã hồ sơ đã gộp vừa chuyển sang
  | { name: 'customerDetail'; user: AuthUser; customerId: string; tab?: DetailTab; action?: 'merge'; redirectedFrom?: string }
  // Chi tiết quán (ADMIN)
  | { name: 'storeDetail'; user: AuthUser; storeId: string }

const ROLE_LABEL: Record<AuthUser['role'], string> = {
  ADMIN: 'Quản trị hệ thống',
  BOSS: 'Chủ quán',
  STAFF: 'Nhân viên',
  CUSTOMER: 'Khách hàng',
}

// Sau đăng nhập: Customer → Trang chủ; Boss → Dashboard (M30); Staff → Dashboard Quầy (M36) hoặc Dashboard Nhân viên, tuỳ bên dùng gần nhất trên thiết bị;
// Admin → Quản lý quán (nhiều quán 14/12/2026)
const homeView = (user: AuthUser): View =>
  user.role === 'ADMIN'
    ? { name: 'admin', user, page: 'adminDashboard' }
    : user.role === 'BOSS'
    ? { name: 'admin', user, page: 'dashboard' }
    : user.role === 'STAFF'
      ? { name: 'admin', user, page: staffHomePage(user) }
      : { name: 'home', user, page: 'home' }

const STAFF_VIEWS = ['admin', 'campaignWizard', 'campaignDetail', 'customerDetail']

// Tải lại trang (F5): quay về đúng màn đang mở nếu hợp vai trò, ngược lại về trang đầu của vai trò
function restoredView(user: AuthUser): View {
  try {
    const last = JSON.parse(sessionStorage.getItem(LAST_VIEW_KEY) ?? 'null') as { name?: string } | null
    // ADMIN chỉ có màn quản trị 'admin' (Quản lý quán), không mở wizard / chi tiết khách
    const ok =
      last?.name === 'home'
        ? user.role === 'CUSTOMER'
        : user.role === 'ADMIN'
          ? last?.name === 'admin' || last?.name === 'storeDetail'
          : STAFF_VIEWS.includes(last?.name ?? '') && user.role !== 'CUSTOMER'
    if (last && ok) return { ...last, user } as View
  } catch {
    // dữ liệu hỏng → bỏ qua
  }
  return homeView(user)
}

// Mở app: còn phiên đăng nhập → vào thẳng (access token còn hạn) hoặc khôi phục bằng refresh token
function initialView(): View {
  // Quét mã QR quản lý đưa → luôn mở Đăng nhập (kể cả máy đang có phiên của người khác; phiên đó chỉ bị thay khi đăng nhập xong)
  const invite = readLoginInvite()
  if (invite) return { name: 'login', invite }
  const saved = getSavedSession<AuthUser>()
  if (!saved) return { name: 'login' }
  if (saved.user && isAccessTokenFresh()) return restoredView(saved.user)
  return { name: 'restoring' }
}

// Nhân viên chỉ mở được màn của loại tài khoản mình (tài khoản quầy / nhân viên): màn bên kia (F5, thông báo, gõ tay…)
// → về trang đầu của mình. Trả lại đúng object cũ khi không đổi (giữ ổn định cho effect).
function guardStaffView(v: View): View {
  if (!('user' in v) || v.user.role !== 'STAFF') return v
  const home: View = { name: 'admin', user: v.user, page: staffHomePage(v.user) }
  if (v.name === 'admin') return staffCanOpen(v.user, v.page) ? v : home
  // Chi tiết khách / chiến dịch là việc quầy
  return workspaceOfUser(v.user) === 'counter' ? v : home
}

export default function App() {
  const [rawView, setViewNow] = useState<View>(initialView)
  const view = guardStaffView(rawView)
  // Chuyển màn trong transition: màn mới chưa tải xong file JS thì vẫn giữ màn cũ (kèm vạch tải trên cùng), không nháy trắng
  const [switching, startTransition] = useTransition()
  // Hiệu ứng chuyển màn kiểu app (View Transitions API, Safari 18+ / Chrome / Edge): trình duyệt chụp màn cũ,
  // đợi React dựng xong màn mới (kể cả tải file JS của màn) rồi trượt + mờ chuyển sang. CSS: styles/animations.css.
  // Trình duyệt chưa hỗ trợ / bật "giảm chuyển động" → chuyển như cũ (animate-page-in).
  const committed = useRef<(() => void) | null>(null)
  const setView = (next: View) => {
    const go = () => startTransition(() => setViewNow(next))
    if (!canViewTransition()) return go()
    committed.current?.() // đang chuyển dở mà bấm tiếp → kết thúc lượt cũ
    document.startViewTransition(
      () =>
        new Promise<void>((resolve) => {
          committed.current = resolve
          go()
        }),
    )
  }
  // Màn mới đã gắn vào DOM → cho trình duyệt chạy hiệu ứng
  useLayoutEffect(() => {
    committed.current?.()
    committed.current = null
  }, [view])
  // Đăng xuất / hết phiên: xoá token để tải lại trang không tự đăng nhập lại
  const goLogin = () => {
    clearTokens()
    disconnectRealtime()
    setView({ name: 'login' })
  }
  const goHome = (user: AuthUser) => setView(homeView(user))
  // Hồ sơ cá nhân đổi tên / SĐT → lưu lại thông tin đăng nhập + màn đang mở
  const updateUser = (next: AuthUser, show: (u: AuthUser) => void) => {
    updateSavedUser(next)
    show(next)
  }

  // Mã QR đăng nhập nhân viên: đọc xong thì xoá khỏi thanh địa chỉ / lịch sử. App đang mở sẵn mà link đổi phần # → mở lại Đăng nhập
  useEffect(() => {
    const clear = () => window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    if (readLoginInvite()) clear()
    const onHash = () => {
      const invite = readLoginInvite()
      if (!invite) return
      clear()
      setViewNow({ name: 'login', invite })
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // Ghi nhớ màn đang mở (bỏ user và thông báo tạm) để F5 quay lại đúng chỗ
  useEffect(() => {
    if (!('user' in view)) return
    const { user: _user, ...rest } = view
    if ('notice' in rest) delete rest.notice
    try {
      sessionStorage.setItem(LAST_VIEW_KEY, JSON.stringify(rest))
    } catch {
      // trình duyệt chặn lưu trữ → chỉ mất tính năng nhớ màn
    }
  }, [view])

  // Access token hết hạn khi tải lại trang → xin token mới; không được thì về đăng nhập
  useEffect(() => {
    if (view.name !== 'restoring') return
    let alive = true
    restoreSession().then((user) => {
      if (!alive) return
      if (user) setView(restoredView(user))
      else {
        clearTokens()
        disconnectRealtime()
        setView({ name: 'login' })
      }
    })
    return () => {
      alive = false
    }
  }, [view.name])

  // Ô tìm nhanh trên header quản trị mở thẳng hồ sơ khách / chi tiết quán
  const navUser = 'user' in view ? view.user : null
  const adminNav: AdminNav = navUser
    ? {
        openCustomer: (customerId, tab) => setView({ name: 'customerDetail', user: navUser, customerId, tab }),
        openStore: (storeId) => setView({ name: 'storeDetail', user: navUser, storeId }),
      }
    : {}
  return (
    <AdminNavContext.Provider value={adminNav}>
      {switching && <div role="progressbar" aria-label="Đang mở màn" className="animate-pulse fixed top-[env(safe-area-inset-top)] right-0 left-0 z-[200] h-0.5 bg-gradient-to-r from-red-600 via-amber-400 to-red-600" />}
      <Suspense fallback={<ScreenLoading />}>{renderView()}</Suspense>
    </AdminNavContext.Provider>
  )

  function renderView() {
  // Mọi tài khoản chưa có SĐT (khách đăng ký bằng Google, chủ quán / nhân viên / admin chưa khai báo):
  // bắt buộc cập nhật trước khi vào app. Khách: SĐT dùng để tích điểm hoá đơn tại quầy.
  if ('user' in view && !view.user.phone) {
    const current = view
    return <PhoneRequiredForm user={current.user} onLogout={goLogin} onDone={(u) => updateUser(u, (next) => setView({ ...current, user: next }))} />
  }
  switch (view.name) {
    case 'restoring':
      return (
        <main className="flex min-h-screen items-center justify-center bg-surface px-4">
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang khôi phục phiên đăng nhập…
          </p>
        </main>
      )
    case 'login':
    case 'register': {
      // Thẻ lật Stitch: mặt trước Đăng nhập, mặt sau Đăng ký. key: đổi view thì dựng lại đúng mặt
      return (
        <LoginForm
          key={view.name === 'login' ? `login-${view.invite?.code ?? ''}` : view.name}
          initialMode={view.name}
          invite={view.name === 'login' ? view.invite : null}
          onSuccess={goHome}
          onForgotPassword={() => setView({ name: 'forgot' })}
          // Đăng nhập nhưng chưa xác thực: mã cũ có thể đã hết hạn → cho gửi lại ngay
          onNeedVerify={(email) => setView({ name: 'verify', email, cooldown: 0 })}
          onRegistered={(sent) =>
            setView({ name: 'verify', email: sent.email, cooldown: 60 })
          }
        />
      )
    }
    case 'verify':
      return (
        <VerifyEmailForm
          key={view.email}
          email={view.email}
          initialCooldown={view.cooldown}
          onVerified={goHome}
          onLogin={goLogin}
        />
      )
    case 'forgot':
      return <ForgotPasswordForm onBackToLogin={goLogin} />
    case 'admin': {
      const user = view.user
      const navigate = (page: AdminPage) => setView({ name: 'admin', user, page })
      // Hồ sơ cá nhân (UC-07): mọi vai trò quản trị
      if (view.page === 'profile')
        return <ProfilePage user={user} onLogout={goLogin} onNavigateAdmin={navigate} onUserUpdated={(u) => updateUser(u, (next) => setView({ name: 'admin', user: next, page: 'profile' }))} />
      // ADMIN không làm nghiệp vụ quán: chỉ 4 màn quản trị hệ thống; trang khác → Tổng quan hệ thống
      if (user.role === 'ADMIN') {
        const openStore = (storeId: string) => setView({ name: 'storeDetail', user, storeId })
        if (view.page === 'stores') return <StoreManager user={user} onLogout={goLogin} onNavigate={navigate} onOpenStore={openStore} />
        if (view.page === 'auditLogs') return <AuditLogs user={user} onLogout={goLogin} onNavigate={navigate} />
        if (view.page === 'security') return <SecuritySettings user={user} onLogout={goLogin} onNavigate={navigate} />
        if (view.page === 'alerts') return <AlertsCenter user={user} onLogout={goLogin} onNavigate={navigate} onOpenStore={openStore} />
        return <AdminDashboard user={user} onLogout={goLogin} onNavigate={navigate} onOpenStore={openStore} />
      }
      // Dashboard toàn quán chỉ dành cho Boss; M36 dành cho Staff (Boss mở M36 → về M30, TC-M36-23)
      if ((view.page === 'dashboard' || view.page === 'staffDashboard') && user.role === 'BOSS')
        return <BossDashboard user={user} onLogout={goLogin} onNavigate={navigate} />
      // Dashboard nhân viên: chấm công, lịch làm việc của chính mình
      if (user.role === 'STAFF' && (view.page === 'employeeDashboard' || view.page === 'myAttendance' || view.page === 'mySchedule'))
        return <EmployeeDashboard key={view.page} page={view.page} user={user} onLogout={goLogin} onNavigate={navigate} />
      // Đăng ký lịch tuần sau (thứ 2 – thứ 7): tài khoản Nhân viên (guardStaffView đã kiểm tra loại tài khoản)
      if (user.role === 'STAFF' && view.page === 'shiftSignup') return <ShiftSignup user={user} onLogout={goLogin} onNavigate={navigate} />
      // Đổi ca với đồng nghiệp (2 bên đồng ý + quản lý duyệt)
      if (user.role === 'STAFF' && view.page === 'shiftSwap') return <ShiftSwap user={user} onLogout={goLogin} onNavigate={navigate} />
      // Nhiệm vụ: nhân viên nhận việc; chủ quán + quản lý đặt nhiệm vụ, giao và duyệt
      if (user.role === 'STAFF' && view.page === 'myTasks') return <MyTasks user={user} onLogout={goLogin} onNavigate={navigate} />
      if (view.page === 'taskBoard' && (user.role === 'BOSS' || user.canManageShifts)) return <TaskBoard user={user} onLogout={goLogin} onNavigate={navigate} />
      // Lương: nhân viên xem lương của mình; chủ quán đặt lương + bảng lương (payroll.manage, mặc định chỉ chủ quán)
      if (user.role === 'STAFF' && view.page === 'myPay') return <MyPay user={user} onLogout={goLogin} onNavigate={navigate} />
      if (view.page === 'payroll' && user.role === 'BOSS') return <Payroll user={user} onLogout={goLogin} onNavigate={navigate} />
      // Lịch & Chấm công: chủ quán + quản lý (nhân viên có quyền shift.manage; guardStaffView đã kiểm tra)
      if (view.page === 'shiftBoard' && (user.role === 'BOSS' || user.canManageShifts)) return <ShiftBoard user={user} onLogout={goLogin} onNavigate={navigate} />
      // Thiết lập ca (lịch tuần): chủ quán + quản lý
      if (view.page === 'rosterSetup' && (user.role === 'BOSS' || user.canManageShifts)) return <RosterSetup user={user} onLogout={goLogin} onNavigate={navigate} />
      // Xếp lịch tuần (chỗ trống, chốt lịch): chủ quán + quản lý
      if (view.page === 'rosterWeek' && (user.role === 'BOSS' || user.canManageShifts)) return <RosterWeek user={user} onLogout={goLogin} onNavigate={navigate} />
      // M32 Tài khoản nhân viên: chủ quán (đủ quyền) + quản lý (staff.manage, chỉ nhân viên thường; guardStaffView đã kiểm tra)
      if (view.page === 'staff' && (user.role === 'BOSS' || user.canManageStaff)) return <StaffAccounts user={user} onLogout={goLogin} onNavigate={navigate} />
      // Bảng giá & Bàn chơi chỉ dành cho chủ quán: Staff còn nhớ màn này (F5) → về Dashboard ca
      if (view.page === 'staffDashboard' || (view.page === 'catalog' && user.role === 'STAFF'))
        return (
          <StaffDashboard
            user={user}
            onLogout={goLogin}
            onNavigate={navigate}
            onOpenCustomer={(customerId, opts) => setView({ name: 'customerDetail', user, customerId, tab: opts?.tab })}
          />
        )
      // M22–M24: chỉ Boss (Staff vào nhầm → về danh sách hội viên)
      if (user.role === 'BOSS') {
        const openCustomer = (customerId: string) => setView({ name: 'customerDetail', user, customerId })
        // Tích & Đổi điểm tại quầy
        if (view.page === 'pointDesk') return <PointDesk user={user} onLogout={goLogin} onNavigate={navigate} onOpenCustomer={openCustomer} />
        if (view.page === 'pointConfigs') return <PointConfigs user={user} onLogout={goLogin} onNavigate={navigate} />
        // Hạng thành viên: chủ quán đặt ngưỡng điểm, quyền lợi, số ngày tụt hạng
        if (view.page === 'tiers') return <TierSettings user={user} onLogout={goLogin} onNavigate={navigate} />
        if (view.page === 'pointApprovals') return <PointApprovals user={user} onLogout={goLogin} onNavigate={navigate} onOpenCustomer={openCustomer} />
        if (view.page === 'reconciliation') return <PointReconciliation user={user} onLogout={goLogin} onNavigate={navigate} onOpenCustomer={openCustomer} />
        if (view.page === 'reports')
          return <ReportCenter user={user} onLogout={goLogin} onNavigate={navigate} onOpenWizard={(campaignId) => setView({ name: 'campaignWizard', user, campaignId })} />
        if (view.page === 'voucherTemplates') return <VoucherTemplates user={user} onLogout={goLogin} onNavigate={navigate} />
        if (view.page === 'campaigns')
          return <CampaignList user={user} onLogout={goLogin} onNavigate={navigate} notice={view.notice ?? null}
              onOpenWizard={(campaignId) => setView({ name: 'campaignWizard', user, campaignId })}
              onOpenDetail={(campaignId) => setView({ name: 'campaignDetail', user, campaignId })}
            />
      }
      // M14: Trung tâm thông báo bản quản trị (Boss đầy đủ, Staff rút gọn)
      if (view.page === 'notifications')
        return <AdminNotificationCenter user={user} onLogout={goLogin} onNavigate={navigate} onOpenCustomer={(customerId) => setView({ name: 'customerDetail', user, customerId })} />
      // M18: danh mục dịch vụ & bàn (chỉ Boss)
      if (view.page === 'catalog') return <CatalogManager user={user} onLogout={goLogin} onNavigate={navigate} />
      // M29: Boss quản lý danh mục; Staff trao quà (reward.verify)
      if (view.page === 'rewards') return <RewardManager user={user} onLogout={goLogin} onNavigate={navigate} />
      // Quét QR / nhập OTP tại quầy: voucher (xác nhận đã dùng) + mã nhận quà RED-… (trao quà) – Boss & Staff
      if (view.page === 'counterScan') return <CounterScan user={user} onLogout={goLogin} onNavigate={navigate} />
      if (view.page === 'points')
        return <PointLedger user={user} onLogout={goLogin} onNavigate={navigate} onOpenCustomer={(customerId) => setView({ name: 'customerDetail', user, customerId })} />
      return (
        <CustomerList
          user={user}
          onLogout={goLogin}
          onNavigate={navigate}
          onOpenCustomer={(customerId, opts) => setView({ name: 'customerDetail', user, customerId, tab: opts?.tab, action: opts?.action })}
        />
      )
    }
    case 'storeDetail': {
      const user = view.user
      return <StoreDetail key={view.storeId} user={user} storeId={view.storeId} onLogout={goLogin} onNavigate={(page) => setView({ name: 'admin', user, page })} />
    }
    case 'campaignWizard': {
      const user = view.user
      return (
        <CampaignWizard
          // key: mở bản nháp khác → dựng lại wizard
          key={view.campaignId ?? 'new'}
          user={user}
          campaignId={view.campaignId ?? null}
          onLogout={goLogin}
          onNavigate={(page) => setView({ name: 'admin', user, page })}
          onDone={(notice) => setView({ name: 'admin', user, page: 'campaigns', notice })}
          onOpen={(campaignId) => setView({ name: 'campaignWizard', user, campaignId })}
        />
      )
    }
    case 'campaignDetail': {
      const user = view.user
      return (
        <CampaignDetail
          key={view.campaignId}
          user={user}
          campaignId={view.campaignId}
          onLogout={goLogin}
          onNavigate={(page) => setView({ name: 'admin', user, page })}
          onEdit={(campaignId) => setView({ name: 'campaignWizard', user, campaignId })}
        />
      )
    }
    case 'customerDetail': {
      const user = view.user
      return (
        <CustomerDetail
          // key: đổi khách thì dựng lại màn (tab, hộp thoại về mặc định)
          key={view.customerId}
          user={user}
          customerId={view.customerId}
          initialTab={view.tab}
          initialAction={view.action ?? null}
          redirectedFrom={view.redirectedFrom ?? null}
          onLogout={goLogin}
          onNavigate={(page) => setView({ name: 'admin', user, page })}
          onOpenCustomer={(customerId, opts) => setView({ name: 'customerDetail', user, customerId, redirectedFrom: opts?.redirectedFrom })}
        />
      )
    }
    case 'home':
      // Khách hàng → Trang chủ (§9.4) / Ví điểm (M10) / Săn voucher (M12) / Đổi quà (M13) / Thông báo (M14).
      // Boss / Staff đi nhánh 'admin'; màn chào bên dưới chỉ còn cho vai trò không xác định
      if (view.user.role === 'CUSTOMER') {
        const user = view.user
        const navigate = (page: CustomerPage) => setView({ name: 'home', user, page })
        if (view.page === 'profile')
          return <ProfilePage user={user} onLogout={goLogin} onNavigateCustomer={navigate} onUserUpdated={(u) => updateUser(u, (next) => setView({ name: 'home', user: next, page: 'profile' }))} />
        if (view.page === 'wallet') return <PointWallet onLogout={goLogin} onNavigate={navigate} />
        if (view.page === 'vouchers' || view.page === 'my-vouchers')
          return <VoucherHunt key={view.page} initialView={view.page === 'my-vouchers' ? 'mine' : 'hunt'} onLogout={goLogin} onNavigate={navigate} />
        if (view.page === 'rewards') return <RewardShop onLogout={goLogin} onNavigate={navigate} />
        if (view.page === 'notifications') return <NotificationCenter onLogout={goLogin} onNavigate={navigate} />
        return <CustomerDashboard onLogout={goLogin} onNavigate={navigate} />
      }
      return (
        <main className="flex min-h-screen items-center justify-center bg-surface px-4">
          <p role="status" className="rounded-[20px] bg-white px-8 py-6 text-lg text-on-surface shadow">
            Xin chào, <strong>{view.user.fullName}</strong> ({ROLE_LABEL[view.user.role]})
          </p>
        </main>
      )
  }
  }
}

function canViewTransition() {
  return typeof document.startViewTransition === 'function' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

// Lần đầu mở 1 màn (chưa có màn cũ để giữ): nền tối + vòng xoay trong lúc tải file JS của màn
function ScreenLoading() {
  return (
    <div role="status" className="flex min-h-screen items-center justify-center bg-[#0b0b0f] text-sm text-white/60">
      <span className="mr-3 h-5 w-5 animate-spin rounded-full border-2 border-white/15 border-t-red-500" aria-hidden="true" />
      Đang tải…
    </div>
  )
}
