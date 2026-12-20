import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import type { AuthUser } from '../../api/auth'
import { getSavedSession } from '../../api/client'
import type { MyCustomer } from '../../api/me'
import { listMyStores } from '../../api/stores'
import { Icon } from '../../components/Icon'
import { COMING_SOON, fmtPoints, greeting, tierLabel } from './format'
import { getMyTier } from '../../api/tiers'
import type { MyTier } from '../../api/tiers'
import AccountMenu from './AccountMenu'
import NotificationBell from './NotificationBell'
import CustomerRail from './CustomerRail'
import LiquidBackground from './LiquidBackground'
import StoreSwitcher from './StoreSwitcher'

// Khung chung cho các màn khách hàng theo Stitch: header (menu, điểm, QR, đăng xuất), footer, modal QR.

// notifications: Trung tâm thông báo (M14), mở từ chuông, không có trên menu chính
// profile: Hồ sơ cá nhân (UC-07), mở từ khối tên / điểm trên header
export type CustomerPage = 'home' | 'wallet' | 'vouchers' | 'rewards' | 'notifications' | 'profile'

type Props = {
  page: CustomerPage
  customer: MyCustomer | null // null khi đang tải / lỗi
  onNavigate: (page: CustomerPage) => void
  onLogout: () => void
  qrOpen: boolean
  onQrOpenChange: (open: boolean) => void
  children: ReactNode
}

type StoreBrandInfo = { name: string; logoUrl: string | null }

export default function CustomerLayout({ page, customer, onNavigate, onLogout, qrOpen, onQrOpenChange, children }: Props) {
  // Thương hiệu quán đang chọn (tên + logo) ở góc trái: lấy mới mỗi lần mở trang → quán đổi tên / logo là thấy ngay
  const [brand, setBrand] = useState<StoreBrandInfo | null>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    listMyStores(ctrl.signal)
      .then((stores) => {
        const cur = stores.find((s) => s.isCurrent)
        setBrand(cur ? { name: cur.name, logoUrl: cur.logoUrl ?? null } : null)
      })
      .catch(() => setBrand(null)) // lỗi → tên mặc định
    return () => ctrl.abort()
  }, [])
  // Popup "Sắp ra mắt" cho mục menu chưa làm (vd "Đặt bàn"): lưu tên tính năng đang mở
  const [comingSoon, setComingSoon] = useState<string | null>(null)
  return (
    <div className="cust-theme flex min-h-screen pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-body-regular text-on-surface antialiased">
      <LiquidBackground />
      {/* Desktop (≥ xl): menu dọc co giãn bên trái; màn nhỏ hơn dùng menu ngang trong Header */}
      <div className="hidden xl:block">
        <CustomerRail
          items={NAV_ITEMS}
          page={page}
          brandName={brand?.name ?? 'Điểm Hẹn'}
          brandLogoUrl={brand?.logoUrl}
          user={customer ? { fullName: customer.fullName, subtitle: `${fmtPoints(customer.pointBalance)} điểm`, avatarUrl: getSavedSession<AuthUser>()?.user?.avatarUrl ?? null } : null}
          onNavigate={onNavigate}
          onComingSoon={setComingSoon}
          onOpenProfile={() => onNavigate('profile')}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
      <Header
        page={page}
        customer={customer}
        onNavigate={onNavigate}
        onShowQr={() => onQrOpenChange(true)}
        onLogout={onLogout}
        onComingSoon={setComingSoon}
        brand={brand}
      />
      <main className="animate-page-in mx-auto w-full max-w-[1360px] flex-1 px-space-md py-space-lg lg:px-space-lg">{children}</main>
      <Footer />
      </div>
      {qrOpen && customer && <QrModal customer={customer} storeName={brand?.name ?? 'Điểm Hẹn'} onClose={() => onQrOpenChange(false)} />}
      {comingSoon && <ComingSoonModal feature={comingSoon} onClose={() => setComingSoon(null)} />}
    </div>
  )
}

// Menu chính theo Stitch. Mục chưa có màn → "Sắp ra mắt" (popup = bấm vào hiện hộp thoại thông báo).
const NAV_ITEMS: { label: string; icon: string; page?: CustomerPage; popup?: boolean }[] = [
  { label: 'Trang chủ', icon: 'home', page: 'home' },
  { label: 'Ví điểm & Tích lũy', icon: 'account_balance_wallet', page: 'wallet' },
  { label: 'Săn Voucher', icon: 'confirmation_number', page: 'vouchers' },
  { label: 'Đổi quà & Dịch vụ', icon: 'redeem', page: 'rewards' },
  { label: 'Đặt bàn', icon: 'table_restaurant', popup: true },
  { label: 'Hỗ trợ', icon: 'support_agent' },
]

function Header({
  page,
  customer,
  onNavigate,
  onShowQr,
  onLogout,
  onComingSoon,
  brand,
}: {
  page: CustomerPage
  customer: MyCustomer | null
  brand: StoreBrandInfo | null
  onNavigate: (page: CustomerPage) => void
  onShowQr: () => void
  onLogout: () => void
  onComingSoon: (feature: string) => void
}) {
  // Ảnh đại diện: lấy từ thông tin đăng nhập đã lưu (Hồ sơ cá nhân cập nhật lại khi đổi ảnh)
  const avatarUrl = getSavedSession<AuthUser>()?.user?.avatarUrl ?? null
  return (
    <header className="sticky top-0 z-40 bg-surface/90 [view-transition-name:app-header] pt-[env(safe-area-inset-top)] shadow-[0_1px_0_rgba(255,255,255,0.08),0_8px_24px_rgba(0,0,0,0.35)] backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[1360px] items-center justify-between gap-space-sm px-space-md lg:h-20 lg:px-space-lg">
        {/* Màn rộng: logo đã nằm trên menu dọc → chỗ này hiện lời chào + hạng thẻ */}
        {/* Trang chủ đã có lời chào trong banner → không lặp lại ở header */}
        {customer && page !== 'home' ? <HeaderGreeting customer={customer} /> : <span className="hidden xl:block" />}
        <div className="flex shrink-0 items-center gap-space-sm xl:hidden">
          <StoreLogo brand={brand} />
          <div className="flex min-w-0 flex-col">
            <div className="flex items-center gap-space-xs">
              <span className="max-w-[180px] truncate text-headline-sm font-bold tracking-tight text-primary uppercase sm:max-w-[260px]" title={brand?.name ?? 'Điểm Hẹn'}>
                {brand?.name ?? 'ĐIỂM HẸN'}
              </span>
              <span className="hidden rounded-full bg-secondary-fixed px-space-xs py-0.5 text-label-badge leading-none text-on-secondary-fixed sm:inline">
                CLUB VIP
              </span>
            </div>
          </div>
        </div>


        <div className="flex shrink-0 items-center gap-space-sm">
          {/* Nhiều quán: chọn / tham gia quán (ẩn khi hệ thống chỉ có 1 quán) */}
          <StoreSwitcher />
          <NotificationBell onNavigate={onNavigate} />
          {customer && (
            // Số điểm hiện sẵn cạnh ảnh đại diện (điện thoại: chỉ icon + số)
            <span
              data-testid="header-points"
              title="Điểm hiện có"
              className="flex h-10 items-center gap-1 rounded-full bg-surface-container-low px-space-sm text-body-sm-medium font-semibold text-secondary"
            >
              <Icon name="stars" size={16} />
              {fmtPoints(customer.pointBalance)}
              <span className="hidden sm:inline">{' điểm'}</span>
            </span>
          )}
          {customer ? (
            <AccountMenu
              name={customer.fullName}
              subtitle={`${customer.customerCode} · ${fmtPoints(customer.pointBalance)} điểm`}
              avatarUrl={avatarUrl}
              items={[
                { label: 'Hồ sơ cá nhân', icon: 'profile', onSelect: () => onNavigate('profile') },
                { label: 'Mã QR thẻ thành viên', icon: 'qr', onSelect: onShowQr },
                { label: 'Hỗ trợ', icon: 'help', onSelect: () => onComingSoon('Hỗ trợ') },
              ]}
              onLogout={onLogout}
            />
          ) : (
            <button
              type="button"
              onClick={onLogout}
              className="flex h-10 cursor-pointer items-center gap-1 rounded-lg bg-surface-container-low px-space-sm text-body-sm-medium text-on-surface-variant transition-colors hover:bg-surface-container hover:text-on-surface"
            >
              <Icon name="logout" size={20} />
              <span className="sr-only sm:not-sr-only">Đăng xuất</span>
            </button>
          )}
        </div>
      </div>
      {/* Mobile/tablet: menu ngang cuộn được (desktop dùng menu ở trên) */}
      <nav aria-label="Menu di động" className="flex gap-space-xs overflow-x-auto px-space-md pb-space-sm xl:hidden">
        {NAV_ITEMS.filter((i) => i.page || i.popup).map((item) => {
          const target = item.page
          const current = target === page
          return (
            <button
              key={item.label}
              type="button"
              aria-current={current ? 'page' : undefined}
              aria-haspopup={target ? undefined : 'dialog'}
              onClick={() => (target ? !current && onNavigate(target) : onComingSoon(item.label))}
              className={`shrink-0 cursor-pointer rounded-lg px-space-sm py-1.5 text-body-sm-medium ${
                current ? 'bg-primary-container text-on-primary' : 'bg-surface-container-low text-on-surface-variant'
              }`}
            >
              {item.label}
            </button>
          )
        })}
      </nav>
    </header>
  )
}

// Lời chào theo giờ Việt Nam + hạng thẻ + thanh tiến độ lên hạng thu nhỏ (chỉ màn ≥ xl).
// Tiến độ đọc /me/tier; chưa tải được thì chỉ hiện hạng của hồ sơ.
function HeaderGreeting({ customer }: { customer: MyCustomer }) {
  const [tier, setTier] = useState<MyTier | null>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    getMyTier(ctrl.signal)
      .then(setTier)
      .catch(() => setTier(null))
    return () => ctrl.abort()
  }, [])
  const next = tier?.next ?? null
  const pct =
    tier && next
      ? Math.max(0, Math.min(100, Math.round(((tier.tierPoints - tier.current.minPoints) / (next.minPoints - tier.current.minPoints)) * 100)))
      : 100
  return (
    <div data-testid="header-greeting" className="hidden min-w-0 flex-col gap-1 xl:flex">
      <p className="truncate text-body-semibold text-on-surface">
        {greeting()}, {customer.fullName} <span aria-hidden="true">👋</span>
      </p>
      <div className="flex items-center gap-2 text-caption text-on-surface-variant">
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-secondary-container px-2 py-0.5 text-label-badge leading-none text-on-secondary-container">
          <Icon name="workspace_premium" size={13} filled />
          {tierLabel(tier?.current.code ?? customer.customerTier)}
        </span>
        {tier && (
          <>
            <div
              role="progressbar"
              aria-label="Tiến độ lên hạng"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className="cust-wave-track w-28 shrink-0"
              style={{ height: 6 }}
            >
              <div className="cust-wave-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="truncate">
              {next ? (
                <>
                  Còn <strong className="text-on-surface tabular-nums">{fmtPoints(tier.pointsToNext)}</strong> điểm lên {tierLabel(next.code)}
                </>
              ) : (
                'Hạng cao nhất'
              )}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

// Hộp thoại "Sắp ra mắt" cho tính năng chưa làm (vd Đặt bàn). Đóng bằng nút, Esc hoặc bấm nền.
function ComingSoonModal({ feature, onClose }: { feature: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-space-md backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="coming-soon-title"
        aria-describedby="coming-soon-desc"
        onClick={(e) => e.stopPropagation()}
        className="animate-dialog-in relative w-full max-w-sm rounded-xl bg-surface-container-lowest p-space-lg text-center shadow-xl"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng"
          className="absolute top-3 right-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container-low"
        >
          <Icon name="close" size={20} />
        </button>
        <div className="mx-auto mb-space-sm flex h-14 w-14 items-center justify-center rounded-full bg-secondary-fixed text-on-secondary-fixed">
          <Icon name="rocket_launch" size={28} />
        </div>
        <h2 id="coming-soon-title" className="text-headline-sm text-on-surface">
          Sắp ra mắt!
        </h2>
        <p id="coming-soon-desc" className="mt-1 text-body-sm text-on-surface-variant">
          Tính năng <strong className="text-on-surface">{feature}</strong> đang được hoàn thiện và sẽ sớm có mặt. Hẹn gặp bạn
          tại Điểm Hẹn!
        </p>
        <button
          type="button"
          onClick={onClose}
          className="mt-space-lg w-full cursor-pointer rounded-lg bg-primary-container py-2.5 text-body-sm-medium text-on-primary hover:bg-primary"
        >
          Đã hiểu
        </button>
      </div>
    </div>
  )
}

// Năm bản quyền tính một lần khi nạp module (không gọi Date trong lúc render)
const COPYRIGHT_YEAR = new Date().getFullYear()

function Footer() {
  return (
    <footer className="mt-auto w-full bg-surface-container-low">
      <div className="mx-auto flex max-w-[1360px] flex-col items-center justify-between gap-space-md px-space-md py-space-lg md:flex-row lg:px-space-lg">
        <div className="flex items-center gap-space-sm">
          <div className="flex h-6 w-6 items-center justify-center rounded bg-primary-container text-on-primary">
            <Icon name="sports_bar" size={16} />
          </div>
          <span className="text-body-sm-medium text-on-surface">
            Điểm Hẹn CRM © {COPYRIGHT_YEAR}. Chuỗi Billiards &amp; Lounge Đẳng Cấp.
          </span>
        </div>
        <div className="flex items-center gap-space-lg text-caption text-on-surface-variant">
          <button type="button" {...COMING_SOON} className="cursor-pointer transition-colors hover:text-primary">
            Quy chế thành viên
          </button>
          <button type="button" {...COMING_SOON} className="cursor-pointer transition-colors hover:text-primary">
            Chính sách điểm thưởng
          </button>
        </div>
      </div>
    </footer>
  )
}

function QrModal({ customer, storeName, onClose }: { customer: MyCustomer; storeName: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-space-md backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="animate-dialog-in relative w-full max-w-sm rounded-xl bg-surface-container-lowest p-space-lg text-center shadow-xl"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng"
          className="absolute top-3 right-3 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container-low"
        >
          <Icon name="close" size={20} />
        </button>
        <div className="mx-auto mb-space-sm flex h-12 w-12 items-center justify-center rounded-full bg-primary-fixed text-on-primary-fixed">
          <Icon name="qr_code_scanner" size={24} />
        </div>
        <h2 id="qr-modal-title" className="text-headline-sm text-on-surface">
          Mã thẻ hội viên điện tử
        </h2>
        <p className="mt-1 text-body-sm text-on-surface-variant">
          Đưa mã QR này cho nhân viên thu ngân {storeName} để tích điểm.
        </p>
        <div className="mx-auto my-space-md w-fit rounded-xl bg-surface-container-low p-3">
          <QRCodeSVG value={customer.customerCode} size={220} level="M" fgColor="#1a0508" marginSize={2} />
        </div>
        <div className="font-mono text-headline-sm font-bold tracking-wider text-primary">{customer.customerCode}</div>
        <div className="text-caption text-on-surface-variant uppercase">
          {customer.fullName} · {tierLabel(customer.customerTier)}
        </div>
      </div>
    </div>
  )
}

// Logo quán đang chọn (chủ quán tự đặt ở Hồ sơ cá nhân); quán chưa có logo → biểu tượng mặc định
function StoreLogo({ brand }: { brand: StoreBrandInfo | null }) {
  if (brand?.logoUrl) return <img src={brand.logoUrl} alt={`Logo ${brand.name}`} className="h-10 w-10 shrink-0 rounded-lg bg-surface-container-lowest object-cover shadow-[0_2px_6px_rgba(15,81,50,0.25)]" />
  return (
    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-container text-on-primary shadow-[0_2px_6px_rgba(15,81,50,0.25)]">
      <Icon name="sports_bar" size={24} />
    </div>
  )
}
