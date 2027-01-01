import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { AuthUser } from '../../api/auth'
import { ApiError, getSavedSession } from '../../api/client'
import { claimEarnQr, readEarnCode, takeEarnCode } from '../../api/me'
import type { EarnClaim, MyCustomer } from '../../api/me'
import { listMyStores } from '../../api/stores'
import { Icon } from '../../components/Icon'
import MobileTabs from '../../components/MobileTabs'
import CameraScanner from '../staff/CameraScanner'
import { COMING_SOON, DEFAULT_ERROR, fmtPoints, greeting } from './format'
import AccountMenu from './AccountMenu'
import NotificationBell from './NotificationBell'
import CustomerRail from './CustomerRail'
import LiquidBackground from './LiquidBackground'
import StoreSwitcher from './StoreSwitcher'

// Khung chung cho các màn khách hàng theo Stitch: header (menu, điểm, đăng xuất), footer.
// Mã QR hội viên tại quầy đã bỏ (21/12/2026): tích điểm khớp theo số điện thoại.

// notifications: Trung tâm thông báo (M14), mở từ chuông, không có trên menu chính
// profile: Hồ sơ cá nhân (UC-07), mở từ khối tên / điểm trên header
// 'my-vouchers' = màn Săn Voucher mở sẵn tab "Voucher của tôi"
export type CustomerPage = 'home' | 'wallet' | 'vouchers' | 'my-vouchers' | 'rewards' | 'notifications' | 'profile'

type Props = {
  page: CustomerPage
  customer: MyCustomer | null // null khi đang tải / lỗi
  onNavigate: (page: CustomerPage) => void
  onLogout: () => void
  children: ReactNode
}

type StoreBrandInfo = { name: string; logoUrl: string | null }

export default function CustomerLayout({ page, customer, onNavigate, onLogout, children }: Props) {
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
  // Quét mã QR tích điểm ở quầy: null = đóng; code có sẵn khi khách mở app bằng link trong mã
  const [earn, setEarn] = useState<{ code: string | null } | null>(null)
  useEffect(() => {
    const open = () => {
      const code = takeEarnCode()
      if (code) setEarn({ code })
    }
    open()
    window.addEventListener('earn-code', open)
    return () => window.removeEventListener('earn-code', open)
  }, [])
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
        onLogout={onLogout}
        onComingSoon={setComingSoon}
        onScan={() => setEarn({ code: null })}
        brand={brand}
      />
      <main className="animate-page-in mx-auto w-full max-w-[1360px] flex-1 px-space-md py-space-lg lg:px-space-lg">{children}</main>
      <Footer />
      </div>
      <MobileTabs
        items={[
          { label: 'Trang chủ', icon: 'home', active: page === 'home', leaves: true, onSelect: () => onNavigate('home') },
          { label: 'Ví điểm', icon: 'account_balance_wallet', active: page === 'wallet', leaves: true, onSelect: () => onNavigate('wallet') },
          { label: 'Voucher', icon: 'confirmation_number', active: page === 'vouchers', main: true, leaves: true, onSelect: () => onNavigate('vouchers') },
          { label: 'Đổi quà', icon: 'redeem', active: page === 'rewards', leaves: true, onSelect: () => onNavigate('rewards') },
          { label: 'Quét mã', icon: 'qr_code_scanner', onSelect: () => setEarn({ code: null }) },
        ]}
      />
      {earn && <EarnScanModal key={earn.code ?? 'scan'} code={earn.code} onClose={() => setEarn(null)} onNavigate={onNavigate} />}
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

// Tiêu đề + ghi chú ngắn trên thanh đầu của từng màn (Trang chủ dùng lời chào)
const TITLES: Record<Exclude<CustomerPage, 'home'>, [string, string]> = {
  wallet: ['Ví điểm & Tích lũy', 'Số dư và lịch sử điểm của bạn'],
  vouchers: ['Săn Voucher', 'Giờ vàng, ưu đãi và voucher của bạn'],
  'my-vouchers': ['Săn Voucher', 'Giờ vàng, ưu đãi và voucher của bạn'],
  rewards: ['Đổi quà & Dịch vụ', 'Dùng điểm đổi quà, nhận tại quầy'],
  notifications: ['Trung tâm thông báo', 'Điểm, voucher, quà và ưu đãi mới'],
  profile: ['Hồ sơ cá nhân', 'Họ tên, số điện thoại và địa chỉ của bạn'],
}

function Header({
  page,
  customer,
  onNavigate,
  onLogout,
  onComingSoon,
  onScan,
  brand,
}: {
  page: CustomerPage
  customer: MyCustomer | null
  brand: StoreBrandInfo | null
  onNavigate: (page: CustomerPage) => void
  onLogout: () => void
  onComingSoon: (feature: string) => void
  onScan: () => void
}) {
  // Ảnh đại diện: lấy từ thông tin đăng nhập đã lưu (Hồ sơ cá nhân cập nhật lại khi đổi ảnh)
  const avatarUrl = getSavedSession<AuthUser>()?.user?.avatarUrl ?? null
  return (
    <header className="sticky top-0 z-40 bg-surface/90 [view-transition-name:app-header] pt-[env(safe-area-inset-top)] shadow-[0_1px_0_rgba(255,255,255,0.08),0_8px_24px_rgba(0,0,0,0.35)] backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[1360px] items-center justify-between gap-space-sm px-space-md lg:h-20 lg:px-space-lg">
        <div className="flex min-w-0 flex-1 items-center gap-space-sm lg:flex-none">
          {/* Màn rộng: logo đã nằm trên menu dọc */}
          <div className="shrink-0 xl:hidden">
            <StoreLogo brand={brand} />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-body-semibold font-bold text-on-surface sm:text-headline-sm">
              {page !== 'home' ? TITLES[page][0] : customer ? greeting() : 'Trang chủ'}
              {/* Điện thoại không đủ chỗ cho cả tên (tên đã có trên thẻ hội viên ngay dưới) → chỉ trình đọc màn hình đọc */}
              {page === 'home' && customer && <span className="max-sm:sr-only">, {customer.fullName}</span>}
              {page === 'home' && customer && <span aria-hidden="true"> 👋</span>}
            </h1>
            <p className="truncate text-caption text-on-surface-variant">{page === 'home' ? `Chào mừng đến ${brand?.name ?? 'Điểm Hẹn'}` : TITLES[page][1]}</p>
          </div>
        </div>

        {/* Giữa header (màn ≥ lg): hoạt cảnh bida trang trí */}
        <HeaderBilliards />

        <div className="flex shrink-0 items-center gap-space-sm">
          {/* Điện thoại: nút "Quét mã" nằm ở thanh nút dưới màn hình */}
          <button type="button" onClick={onScan} className="hidden h-10 cursor-pointer items-center gap-2 rounded-lg bg-primary-container px-space-md text-body-sm font-semibold whitespace-nowrap text-on-primary hover:bg-primary lg:flex">
            <Icon name="qr_code_scanner" size={18} />
            Quét mã tích điểm
          </button>
          {/* Nhiều quán: chọn / tham gia quán (ẩn khi hệ thống chỉ có 1 quán) */}
          <StoreSwitcher />
          <NotificationBell onNavigate={onNavigate} />
          {customer && (
            // Số điểm cạnh ảnh đại diện (điện thoại ẩn, vì trong trang đã có số to)
            <span
              data-testid="header-points"
              title="Điểm hiện có"
              className="hidden h-10 items-center gap-1 rounded-full bg-surface-container-low px-space-sm sm:flex text-body-sm-medium font-semibold text-secondary"
            >
              <Icon name="stars" size={16} />
              {fmtPoints(customer.pointBalance)}
              {' điểm'}
            </span>
          )}
          {customer ? (
            <AccountMenu
              name={customer.fullName}
              subtitle={`${customer.customerCode} · ${fmtPoints(customer.pointBalance)} điểm`}
              avatarUrl={avatarUrl}
              items={[
                { label: 'Hồ sơ cá nhân', icon: 'profile', onSelect: () => onNavigate('profile') },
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
      <nav aria-label="Menu di động" className="hidden gap-space-xs overflow-x-auto px-space-md pb-space-sm lg:flex xl:hidden">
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

// Hoạt cảnh bida trên header (màn ≥ lg, chỉ trang trí): cơ kéo chậm rồi đánh → bi trắng lăn, giảm tốc, chạm bi 8 → bi 8 lăn vào lỗ, lặp lại.
// Bi "lăn": chấm trên mặt bi (lặp lại mỗi 37.7 = chu vi bi) trượt qua mặt bi, bị cắt theo hình tròn của bi.
// SVG + CSS (styles/animations.css, class hdr-*). Bật "giảm chuyển động" thì đứng yên.
function HeaderBilliards() {
  return (
    <div data-testid="header-billiards" aria-hidden="true" className="pointer-events-none hidden min-w-0 flex-1 items-center justify-center px-space-sm lg:flex">
      <svg viewBox="0 0 420 44" className="h-10 w-full max-w-[420px] drop-shadow-[0_4px_10px_rgba(0,0,0,0.35)]">
        <defs>
          <linearGradient id="hdr-felt" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#13704a" />
            <stop offset="1" stopColor="#0a4a30" />
          </linearGradient>
          <linearGradient id="hdr-wood" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#3b1d0c" />
            <stop offset="0.7" stopColor="#a8642a" />
            <stop offset="1" stopColor="#f2d4a0" />
          </linearGradient>
          <radialGradient id="hdr-shine" cx="0.35" cy="0.3" r="0.7">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.9" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
          <clipPath id="hdr-clip-white">
            <circle cx="76" cy="22" r="6" />
          </clipPath>
          <clipPath id="hdr-clip-eight">
            <circle cx="250" cy="22" r="6" />
          </clipPath>
        </defs>
        {/* Bàn: băng gỗ + mặt nỉ + 2 lỗ */}
        <rect x="4" y="6" width="412" height="32" rx="16" fill="#4a2410" />
        <rect x="9" y="10" width="402" height="24" rx="12" fill="url(#hdr-felt)" />
        <circle cx="20" cy="22" r="6.5" fill="#050505" />
        <circle cx="400" cy="22" r="7" fill="#050505" />
        <circle className="hdr-flash" cx="400" cy="22" r="9" fill="none" stroke="#fbbf24" strokeWidth="1.5" />
        {/* Cây cơ */}
        <g className="hdr-cue">
          <rect x="-40" y="20.6" width="104" height="2.8" rx="1.4" fill="url(#hdr-wood)" />
          <rect x="63" y="20.8" width="3" height="2.4" rx="1" fill="#60a5fa" />
        </g>
        {/* Bi trắng: bóng đổ + thân bi + chấm đỏ trượt qua mặt bi (lăn) + vệt sáng cố định */}
        <g className="hdr-white">
          <ellipse cx="77.5" cy="25" rx="6" ry="3" fill="#000000" opacity="0.35" />
          <circle cx="76" cy="22" r="6" fill="#f1f5f9" />
          <g clipPath="url(#hdr-clip-white)">
            <g className="hdr-white-roll">
              <circle cx="76" cy="20.6" r="1.5" fill="#dc2626" />
              <circle cx="38.3" cy="20.6" r="1.5" fill="#dc2626" />
              <circle cx="0.6" cy="20.6" r="1.5" fill="#dc2626" />
              <circle cx="-37.1" cy="20.6" r="1.5" fill="#dc2626" />
              <circle cx="-74.8" cy="20.6" r="1.5" fill="#dc2626" />
              <circle cx="-112.5" cy="20.6" r="1.5" fill="#dc2626" />
            </g>
          </g>
          <circle cx="76" cy="22" r="6" fill="url(#hdr-shine)" />
        </g>
        {/* Bi số 8 */}
        <g className="hdr-eight">
          <ellipse cx="251.5" cy="25" rx="6" ry="3" fill="#000000" opacity="0.35" />
          <circle cx="250" cy="22" r="6" fill="#111111" />
          <g clipPath="url(#hdr-clip-eight)">
            <g className="hdr-eight-roll">
              <g>
                <circle cx="250" cy="21.2" r="2.7" fill="#f8fafc" />
                <text x="250" y="22.8" textAnchor="middle" fontSize="4.2" fontWeight="700" fill="#111111">
                  8
                </text>
              </g>
              <g>
                <circle cx="212.3" cy="21.2" r="2.7" fill="#f8fafc" />
                <text x="212.3" y="22.8" textAnchor="middle" fontSize="4.2" fontWeight="700" fill="#111111">
                  8
                </text>
              </g>
              <g>
                <circle cx="174.6" cy="21.2" r="2.7" fill="#f8fafc" />
                <text x="174.6" y="22.8" textAnchor="middle" fontSize="4.2" fontWeight="700" fill="#111111">
                  8
                </text>
              </g>
              <g>
                <circle cx="136.9" cy="21.2" r="2.7" fill="#f8fafc" />
                <text x="136.9" y="22.8" textAnchor="middle" fontSize="4.2" fontWeight="700" fill="#111111">
                  8
                </text>
              </g>
              <g>
                <circle cx="99.2" cy="21.2" r="2.7" fill="#f8fafc" />
                <text x="99.2" y="22.8" textAnchor="middle" fontSize="4.2" fontWeight="700" fill="#111111">
                  8
                </text>
              </g>
            </g>
          </g>
          <circle cx="250" cy="22" r="6" fill="url(#hdr-shine)" />
        </g>
      </svg>
    </div>
  )
}

// Hộp thoại "Sắp ra mắt" cho tính năng chưa làm (vd Đặt bàn). Đóng bằng nút, Esc hoặc bấm nền.
// Dùng chung với khung nhân viên (StaffLayout); title đổi được (vd "Chuẩn bị ra mắt!").
export function ComingSoonModal({ feature, title = 'Sắp ra mắt!', onClose }: { feature: string; title?: string; onClose: () => void }) {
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
          {title}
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

// Quét mã QR tích điểm ở quầy: quét xong cộng điểm ngay, mỗi mã dùng đúng 1 lần
function EarnScanModal({ code, onClose, onNavigate }: { code: string | null; onClose: () => void; onNavigate: (page: CustomerPage) => void }) {
  const [busy, setBusy] = useState(!!code)
  const [done, setDone] = useState<EarnClaim | null>(null)
  const [error, setError] = useState<{ message: string; retry?: string } | null>(null)
  const [scanKey, setScanKey] = useState(0)
  const keys = useRef(new Map<string, string>()) // gửi lại cùng mã khi mất mạng → cùng Idempotency-Key

  async function claim(c: string) {
    setBusy(true)
    setError(null)
    if (!keys.current.has(c)) keys.current.set(c, crypto.randomUUID())
    try {
      setDone(await claimEarnQr(c, keys.current.get(c)!))
    } catch (err) {
      if (err instanceof ApiError && err.code !== 'NETWORK_ERROR') setError({ message: err.message })
      else setError({ message: DEFAULT_ERROR, retry: c })
    } finally {
      setBusy(false)
    }
  }
  // Mở bằng link trong mã QR: cộng điểm ngay (ref chặn chạy 2 lần)
  const started = useRef(false)
  useEffect(() => {
    if (!code || started.current) return
    started.current = true
    void claim(code)
  })
  const scanned = (text: string) => {
    const c = readEarnCode(text.trim())
    if (c) void claim(c)
    else setError({ message: 'Đây không phải mã tích điểm của quầy.' })
  }
  const close = () => {
    onClose()
    if (done) window.dispatchEvent(new Event('points-changed')) // số điểm mới hiện ở mọi chỗ
  }
  const closeRef = useRef(close)
  useEffect(() => {
    closeRef.current = close
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const go = (page: CustomerPage) => {
    close()
    onNavigate(page)
  }
  const btn = 'h-11 flex-1 cursor-pointer rounded-xl text-body-sm font-semibold'

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-space-md backdrop-blur-sm" onClick={close}>
      <div role="dialog" aria-modal="true" aria-label={done ? 'Đã nhận điểm' : 'Quét mã tích điểm'} onClick={(e) => e.stopPropagation()} className="animate-dialog-in flex max-h-full w-full max-w-sm flex-col gap-space-md overflow-y-auto rounded-2xl bg-surface-container-lowest p-space-lg shadow-xl">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-headline-sm text-on-surface">{done ? 'Đã nhận điểm' : 'Quét mã tích điểm'}</h2>
          <button type="button" onClick={close} aria-label="Đóng" className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container-low">
            <Icon name="close" size={20} />
          </button>
        </div>
        {done ? (
          <>
            <div role="status" className="flex flex-col items-center gap-1 text-center">
              <Icon name="task_alt" size={44} className="text-emerald-400" />
              <p className="text-4xl font-bold text-on-surface">+{fmtPoints(done.points)} điểm</p>
              <p className="text-body-sm text-on-surface-variant">
                Hoá đơn {fmtPoints(done.amount)}đ. Bạn đang có <strong className="text-on-surface">{fmtPoints(done.pointBalance)} điểm</strong>.
              </p>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => go('vouchers')} className={`${btn} bg-surface-container-high text-on-surface hover:bg-surface-container-highest`}>
                Đổi voucher
              </button>
              <button type="button" onClick={() => go('rewards')} className={`${btn} bg-primary-container text-on-primary hover:bg-primary`}>
                Đổi quà
              </button>
            </div>
          </>
        ) : busy ? (
          <p role="status" className="py-space-xl text-center text-body-regular text-on-surface-variant">
            Đang cộng điểm…
          </p>
        ) : error ? (
          <>
            <p role="alert" className="rounded-xl bg-error-container/60 px-space-md py-space-sm text-body-sm text-on-error-container">
              {error.message}
            </p>
            <button
              type="button"
              onClick={() => {
                if (error.retry) return void claim(error.retry)
                setError(null)
                setScanKey((k) => k + 1)
              }}
              className={`${btn} flex-none bg-primary-container text-on-primary hover:bg-primary`}
            >
              {error.retry ? 'Thử lại' : 'Quét mã khác'}
            </button>
          </>
        ) : (
          <CameraScanner key={scanKey} autoStart hint="Hướng camera vào mã QR trên màn hình quầy" fallback="hãy quét bằng ứng dụng Camera của điện thoại" onResult={scanned} />
        )}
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

// Logo quán đang chọn (chủ quán tự đặt ở Hồ sơ cá nhân); quán chưa có logo → biểu tượng mặc định
function StoreLogo({ brand }: { brand: StoreBrandInfo | null }) {
  if (brand?.logoUrl) return <img src={brand.logoUrl} alt={`Logo ${brand.name}`} className="h-10 w-10 shrink-0 rounded-lg bg-surface-container-lowest object-cover shadow-[0_2px_6px_rgba(15,81,50,0.25)]" />
  return (
    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-container text-on-primary shadow-[0_2px_6px_rgba(15,81,50,0.25)]">
      <Icon name="sports_bar" size={24} />
    </div>
  )
}
