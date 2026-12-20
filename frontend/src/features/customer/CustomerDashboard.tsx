import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { ApiError, clearTokens } from '../../api/client'
import { listCampaigns } from '../../api/campaigns'
import type { Campaign } from '../../api/campaigns'
import { getMyDashboard } from '../../api/me'
import type { MyCustomer, MyDashboard, PointTransaction } from '../../api/me'
import { listRewards } from '../../api/rewards'
import type { Reward } from '../../api/rewards'
import { listMyVouchers } from '../../api/vouchers'
import { Icon } from '../../components/Icon'
import CustomerLayout from './CustomerLayout'
import TierProgress from './TierProgress'
import type { CustomerPage } from './CustomerLayout'
import {
  COMING_SOON,
  DEFAULT_ERROR,
  ERROR_MESSAGES,
  fmtDate,
  fmtDateTime,
  fmtPhone,
  fmtPoints,
  fmtSigned,
  greeting,
  tierLabel,
  txMeta,
} from './format'

// Màn "Trang Chủ Khách Hàng - Điểm Hẹn CRM" (Stitch adde8459ab4d4284b08e196594407621), §9.4.
// Dữ liệu thật: /me/dashboard (thẻ, QR, hoạt động), /campaigns (banner sự kiện, UC-43),
// /rewards (quà gợi ý, UC-34), /vouchers/my (số voucher trong "Ví của tôi", UC-47).
// Ba khối phụ tải sau khi có hồ sơ, mỗi khối có trạng thái tải/lỗi riêng: một khối lỗi không làm hỏng cả trang.
// Điểm sắp hết hạn: đặc tả chưa có cơ chế hết hạn điểm → chỉ nhận qua props (mặc định ẩn).
// Nút của chức năng chưa làm (nhận voucher, đổi quà...) gắn "Sắp ra mắt" (aria-disabled).
// Hạng thành viên (14/12/2026): thẻ TierProgress đọc /me/tier. "Quy đổi tương đương" chưa có quy tắc nghiệp vụ → chưa hiện.

const SUGGESTED_REWARDS_LIMIT = 4

// Điểm sắp hết hạn: CHƯA CÓ API (đặc tả chưa có cơ chế hết hạn điểm) → nhận qua props, mặc định ẩn
export type ExpiringPoints = { points: number; expiresAt: string }

type Props = {
  onLogout: () => void // xoá phiên ở trình duyệt xong thì App đưa về màn đăng nhập
  onNavigate: (page: CustomerPage) => void // chuyển sang màn khách hàng khác (Ví điểm...)
  expiringPoints?: ExpiringPoints | null
}

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: MyDashboard }

// Trạng thái của một khối phụ (sự kiện, quà, voucher)
type BlockState<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T }

const errorText = (err: unknown) => ERROR_MESSAGES[err instanceof ApiError ? err.code : ''] ?? DEFAULT_ERROR

// Tải dữ liệu cho một khối phụ khi `enabled`; trả state + hàm tải lại.
// `load` phải ổn định (khai báo ngoài component) để effect không chạy lại vô hạn.
function useBlock<T>(load: (signal: AbortSignal) => Promise<T>, enabled: boolean) {
  const [state, setState] = useState<BlockState<T>>({ status: 'loading' })
  const [reloadKey, setReloadKey] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const ctrl = new AbortController()
    load(ctrl.signal)
      .then((data) => setState({ status: 'ready', data }))
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted) setState({ status: 'error', message: errorText(err) })
      })
    return () => ctrl.abort()
  }, [load, enabled, reloadKey])
  const retry = () => {
    setState({ status: 'loading' })
    setReloadKey((k) => k + 1)
  }
  return [state, retry] as const
}

type CampaignBlock = { items: Campaign[]; serverOffsetMs: number }
type RewardBlock = { items: Reward[]; pointBalance: number }

// Hàm tải của 3 khối phụ (ngoài component để giữ tham chiếu ổn định)
async function loadCampaigns(signal: AbortSignal): Promise<CampaignBlock> {
  const { items, meta } = await listCampaigns({}, signal)
  // Đếm ngược theo giờ server (UC-43): lệch giữa giờ server và giờ máy
  return { items, serverOffsetMs: new Date(meta.serverTime).getTime() - Date.now() }
}
async function loadRewards(signal: AbortSignal): Promise<RewardBlock> {
  const { items, meta } = await listRewards({ limit: SUGGESTED_REWARDS_LIMIT, sort: 'requiredPoints' }, signal)
  return { items, pointBalance: meta.pointBalance }
}
async function loadAvailableVoucherCount(signal: AbortSignal): Promise<number> {
  const { meta } = await listMyVouchers({ status: 'AVAILABLE', limit: 1 }, signal)
  return meta.counts.AVAILABLE
}

export default function CustomerDashboard({ onLogout, onNavigate, expiringPoints = null }: Props) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [reloadKey, setReloadKey] = useState(0)
  const [qrOpen, setQrOpen] = useState(false)
  // Giữ onLogout mới nhất mà không làm effect tải lại dữ liệu khi App re-render
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })

  useEffect(() => {
    const ctrl = new AbortController()
    getMyDashboard(ctrl.signal)
      .then((data) => setState({ status: 'ready', data }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        const code = err instanceof ApiError ? err.code : ''
        setState({ status: 'error', message: ERROR_MESSAGES[code] ?? DEFAULT_ERROR })
      })
    return () => ctrl.abort()
  }, [reloadKey])

  function logout() {
    // Chưa có API logout (UC-05): chỉ xoá token ở trình duyệt
    clearTokens()
    onLogout()
  }

  function retry() {
    setState({ status: 'loading' })
    setReloadKey((k) => k + 1)
  }

  const customer = state.status === 'ready' ? state.data.customer : null
  // Khối phụ chỉ tải khi đã có hồ sơ (tránh gọi thừa khi phiên hết hạn / tài khoản bị khoá)
  const ready = state.status === 'ready'
  const [campaignBlock, retryCampaigns] = useBlock(loadCampaigns, ready)
  const [rewardBlock, retryRewards] = useBlock(loadRewards, ready)
  const [voucherBlock] = useBlock(loadAvailableVoucherCount, ready)
  const availableVoucherCount = voucherBlock.status === 'ready' ? voucherBlock.data : 0

  return (
    <CustomerLayout
      page="home"
      customer={customer}
      onNavigate={onNavigate}
      onLogout={logout}
      qrOpen={qrOpen}
      onQrOpenChange={setQrOpen}
    >
        {state.status === 'loading' && <DashboardSkeleton />}

        {state.status === 'error' && (
          <div
            role="alert"
            className="mx-auto flex max-w-xl flex-col items-start gap-space-sm rounded-xl bg-error-container p-space-md text-body-sm text-on-error-container sm:flex-row sm:items-center"
          >
            <Icon name="error" size={20} className="text-error" />
            <span className="flex-1">{state.message}</span>
            <button
              type="button"
              onClick={retry}
              className="cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 text-body-sm-medium text-on-primary hover:bg-primary"
            >
              Thử lại
            </button>
          </div>
        )}

        {state.status === 'ready' && (
          <div className="flex w-full flex-col gap-space-lg">
            <WelcomeBanner customer={state.data.customer} />
            <div className="stagger grid grid-cols-1 items-start gap-space-lg lg:grid-cols-12">
              <div className="flex flex-col gap-space-lg lg:col-span-5">
                <MemberCard customer={state.data.customer} onShowQr={() => setQrOpen(true)} />
                <TierProgress />
                {expiringPoints && expiringPoints.points > 0 && <ExpiringPointsAlert data={expiringPoints} />}
                <MemberQr customer={state.data.customer} />
                <QuickActions availableVoucherCount={availableVoucherCount} onNavigate={onNavigate} />
                <RecentActivity
                  transactions={state.data.recentTransactions}
                  onViewAll={() => onNavigate('wallet')}
                />
              </div>
              <div className="flex flex-col gap-space-lg lg:col-span-7">
                <CampaignBanner block={campaignBlock} onRetry={retryCampaigns} onViewDetail={() => onNavigate('vouchers')} />
                <SuggestedRewards block={rewardBlock} onRetry={retryRewards} onOpenShop={() => onNavigate('rewards')} />
              </div>
            </div>
          </div>
        )}
    </CustomerLayout>
  )
}

function WelcomeBanner({ customer }: { customer: MyCustomer }) {
  return (
    <section className="cust-flow relative overflow-hidden rounded-xl bg-gradient-to-r from-primary via-primary-container to-tertiary p-space-lg text-on-primary shadow-md">
      <div className="pointer-events-none absolute -top-12 -right-12 h-64 w-64 rounded-full bg-secondary-container/15 blur-3xl" />
      <div className="pointer-events-none absolute right-1/4 -bottom-16 h-56 w-56 rounded-full bg-tertiary-fixed/10 blur-2xl" />
      <div className="relative z-10 space-y-1">
        <div className="flex flex-wrap items-center gap-space-xs">
          <h1 className="text-headline-lg tracking-tight">
            {greeting()}, {customer.fullName}
          </h1>
          <span aria-hidden="true" className="text-[22px]">
            👋
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container px-3 py-1 text-label-badge text-on-secondary-container shadow-sm">
            <Icon name="military_tech" size={15} filled />
            {tierLabel(customer.customerTier)}
          </span>
        </div>
        <p className="max-w-2xl text-body-regular text-on-primary-container">
          Chúc bạn có những đường cơ chuẩn xác và phút giây thư giãn tuyệt vời tại cụm bàn Điểm Hẹn hôm nay!
        </p>
      </div>
    </section>
  )
}

function MemberCard({ customer, onShowQr }: { customer: MyCustomer; onShowQr: () => void }) {
  return (
    <section
      aria-label="Thẻ hội viên"
      className="relative flex min-h-[260px] flex-col justify-between overflow-hidden rounded-xl bg-gradient-to-br from-[#1c0a0e] via-[#7f1d1d] to-[#0b0b0f] p-6 text-on-primary shadow-[0_24px_60px_rgba(0,0,0,0.55),inset_0_0_0_1px_rgba(255,255,255,0.14)]"
    >
      {/* Lớp kim loại lỏng gợn chảy qua thẻ */}
      <div aria-hidden="true" className="cust-liquid-metal" />
      <div className="absolute -top-16 -right-16 h-48 w-48 rounded-full bg-secondary-container/20 blur-2xl" />
      <div className="absolute right-1/3 bottom-0 h-36 w-36 rounded-full bg-tertiary-container/30 blur-xl" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(254,191,20,0.18),transparent_60%)]" />

      <div className="relative z-10 flex items-start justify-between">
        <div className="flex items-center gap-3" aria-hidden="true">
          <div className="flex h-8 w-11 flex-col justify-around rounded bg-gradient-to-tr from-[#c49a45] via-secondary-container to-[#fff2c2] p-1 shadow-sm">
            <div className="h-0.5 w-full rounded bg-black/30" />
            <div className="h-0.5 w-full rounded bg-black/30" />
            <div className="h-0.5 w-full rounded bg-black/30" />
          </div>
          <Icon name="contactless" size={22} className="rotate-90 text-on-primary/60" />
        </div>
        <div className="text-right">
          <span className="block text-headline-sm font-bold tracking-widest text-secondary-fixed">ĐIỂM HẸN</span>
          <span className="text-caption tracking-widest text-on-primary/70 uppercase">Club Billiards &amp; Lounge</span>
        </div>
      </div>

      <div className="relative z-10 my-4">
        <span className="text-caption font-medium tracking-wider text-on-primary/75 uppercase">Số dư khả dụng</span>
        <div className="mt-0.5 flex items-baseline gap-2">
          <span data-testid="point-balance" className="text-kpi-number tracking-tight text-secondary-fixed drop-shadow-sm">
            <CountUp value={customer.pointBalance} format={fmtPoints} />
          </span>
          <span className="text-headline-sm font-bold text-on-primary">ĐIỂM</span>
        </div>
      </div>

      <div className="relative z-10 flex items-end justify-between gap-space-sm pt-2">
        <div className="min-w-0">
          <span className="block text-[11px] tracking-wider text-on-primary/60 uppercase">Chủ thẻ hội viên</span>
          <span className="block truncate text-body-semibold tracking-wider text-on-primary uppercase">
            {customer.fullName}
          </span>
          <div className="mt-0.5 flex items-center gap-2">
            <span className="font-mono text-caption text-secondary-fixed">{customer.customerCode}</span>
            <span className="h-1 w-1 rounded-full bg-on-primary/40" />
            <span className="text-caption font-semibold tracking-wide text-on-primary/70 uppercase">
              {tierLabel(customer.customerTier)}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onShowQr}
          className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-surface-container-lowest/15 px-3 py-1.5 text-body-sm-medium text-on-primary shadow-sm backdrop-blur-md transition-all hover:bg-surface-container-lowest/25 active:scale-95"
        >
          <Icon name="qr_code_2" size={18} className="text-secondary-fixed" />
          Hiện QR
        </button>
      </div>
    </section>
  )
}

function MemberQr({ customer }: { customer: MyCustomer }) {
  return (
    <section className="relative flex flex-col items-center overflow-hidden rounded-xl bg-surface-container-lowest p-space-md text-center shadow-sm">
      <div className="mb-3 flex w-full items-center justify-between gap-space-sm">
        <h2 className="text-body-semibold text-on-surface">Mã quét hội viên tại quầy</h2>
        <span className="rounded-full bg-primary-fixed px-2 py-0.5 text-label-badge text-on-primary-fixed">
          Tự động tích điểm
        </span>
      </div>
      <div className="mb-3 rounded-xl bg-surface-container-low p-3 shadow-inner">
        <QRCodeSVG
          value={customer.customerCode}
          size={160}
          level="M"
          fgColor="#1a0508"
          bgColor="#ffffff"
          marginSize={2}
          role="img"
          aria-label={`Mã QR hội viên ${customer.customerCode}`}
        />
      </div>
      <div className="font-mono text-headline-sm font-bold tracking-wider text-primary">{customer.customerCode}</div>
      <div className="font-mono text-body-sm text-on-surface-variant">
        {customer.phone ? fmtPhone(customer.phone) : 'Chưa có số điện thoại'}
      </div>
      <p className="mt-1 max-w-xs text-body-sm text-on-surface-variant">
        Đưa mã này cho thu ngân quầy POS khi mở/đóng bàn để tích lũy điểm.
      </p>
    </section>
  )
}

function RecentActivity({ transactions, onViewAll }: { transactions: PointTransaction[]; onViewAll: () => void }) {
  return (
    <section className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="mb-space-sm flex items-center justify-between gap-space-sm">
        <div className="flex items-center gap-2">
          <Icon name="receipt_long" size={20} className="text-primary" />
          <h2 className="text-headline-sm text-on-surface">Hoạt động gần đây</h2>
        </div>
        <button
          type="button"
          onClick={onViewAll}
          className="flex cursor-pointer items-center gap-0.5 text-body-sm-medium text-primary hover:underline"
        >
          Xem tất cả lịch sử
          <Icon name="arrow_forward" size={16} />
        </button>
      </div>

      {transactions.length === 0 ? (
        <div className="flex flex-col items-center gap-space-xs py-space-xl text-center text-on-surface-variant">
          <Icon name="history" size={32} className="text-outline" />
          <p className="text-body-sm-medium">Chưa có giao dịch điểm nào.</p>
          <p className="text-caption">Thanh toán tại quầy kèm mã hội viên để bắt đầu tích điểm.</p>
        </div>
      ) : (
        <ul className="space-y-space-sm">
          {transactions.map((t) => {
            const meta = txMeta(t.type)
            const positive = t.points >= 0
            return (
              <li
                key={t.id}
                className="flex items-center justify-between gap-space-sm rounded-lg p-space-sm transition-colors hover:bg-surface-container-low"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                      positive ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-error-container text-error'
                    }`}
                  >
                    <Icon name={meta.icon} size={18} />
                  </div>
                  <div className="min-w-0">
                    <span className="block truncate text-body-sm-medium text-on-surface">{meta.label}</span>
                    <span className="block truncate text-caption text-on-surface-variant">
                      {fmtDateTime(t.createdAt)}
                      {t.description ? ` · ${t.description}` : ''}
                    </span>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <span className={`text-body-semibold ${positive ? 'text-primary-container' : 'text-error'}`}>
                    {fmtSigned(t.points)}
                  </span>
                  <span className="block text-caption text-on-surface-variant">Số dư {fmtPoints(t.balanceAfter)}</span>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// Cảnh báo điểm sắp hết hạn: chỉ hiện khi có dữ liệu (chưa có API)
function ExpiringPointsAlert({ data }: { data: ExpiringPoints }) {
  return (
    <section
      aria-label="Điểm sắp hết hạn"
      className="flex items-center gap-space-sm rounded-xl bg-surface-container p-space-sm text-on-surface shadow-sm"
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-error-container text-error">
        <Icon name="warning" size={20} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-body-sm leading-snug">
          <strong className="text-body-sm-medium text-error">{fmtPoints(data.points)} điểm</strong> sẽ hết hạn vào{' '}
          <strong>{fmtDate(data.expiresAt)}</strong>.
        </p>
        <span className="text-caption text-on-surface-variant">
          Đổi ngay voucher thức uống hoặc miễn phí giờ chơi để không bỏ lỡ.
        </span>
      </div>
      <button
        type="button"
        {...COMING_SOON}
        className="shrink-0 cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 text-caption font-semibold text-on-primary transition-colors hover:bg-primary"
      >
        Đổi ngay
      </button>
    </section>
  )
}

// 4 phím tắt tròn gradient theo Stitch; "Săn voucher", "Đổi quà", "Lịch sử" mở màn tương ứng; "Ví của tôi" (M11) tạm "Sắp ra mắt"
function QuickActions({
  availableVoucherCount,
  onNavigate,
}: {
  availableVoucherCount: number
  onNavigate: (page: CustomerPage) => void
}) {
  const items = [
    {
      label: 'Săn voucher',
      hint: 'Ưu đãi hot',
      icon: 'confirmation_number',
      bg: 'from-purple-600 to-pink-500 text-white',
      page: 'vouchers' as CustomerPage,
    },
    {
      label: 'Đổi quà',
      hint: 'Kho quà VIP',
      icon: 'featured_seasonal_and_gifts',
      bg: 'from-emerald-600 to-teal-400 text-white',
      page: 'rewards' as CustomerPage,
    },
    {
      label: 'Ví của tôi',
      hint: availableVoucherCount > 0 ? `${fmtPoints(availableVoucherCount)} mã sẵn sàng` : 'Voucher của tôi',
      icon: 'account_balance_wallet',
      bg: 'from-amber-500 to-yellow-400 text-on-secondary-fixed',
      badge: availableVoucherCount,
    },
    {
      label: 'Lịch sử',
      hint: 'Sao kê điểm',
      icon: 'history',
      bg: 'from-blue-600 to-cyan-500 text-white',
      page: 'wallet' as CustomerPage,
    },
  ]
  return (
    <nav aria-label="Lối tắt" className="stagger grid grid-cols-4 gap-space-xs rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      {items.map((it) => (
        <button
          key={it.label}
          type="button"
          {...('page' in it && it.page ? { onClick: () => onNavigate(it.page) } : COMING_SOON)}
          className="group flex cursor-pointer flex-col items-center text-center"
        >
          <span
            className={`relative flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-tr shadow-md transition-transform group-hover:scale-105 ${it.bg}`}
          >
            <Icon name={it.icon} size={24} />
            {!!it.badge && (
              <span
                aria-hidden="true"
                className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-error px-1 text-[10px] font-bold text-on-error shadow-sm"
              >
                {it.badge > 99 ? '99+' : it.badge}
              </span>
            )}
          </span>
          <span className="mt-2 text-body-sm-medium text-on-surface transition-colors group-hover:text-primary">{it.label}</span>
          <span className="text-[11px] text-on-surface-variant">{it.hint}</span>
        </button>
      ))}
    </nav>
  )
}

// Thời điểm hiện tại, cập nhật mỗi giây (cho đồng hồ đếm ngược)
function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function splitDuration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  return [
    { label: 'Ngày', value: pad(Math.floor(s / 86400)) },
    { label: 'Giờ', value: pad(Math.floor((s % 86400) / 3600)) },
    { label: 'Phút', value: pad(Math.floor((s % 3600) / 60)) },
    { label: 'Giây', value: pad(s % 60) },
  ]
}

// Lỗi tải một khối phụ: thông báo + Thử lại, không ảnh hưởng phần còn lại của trang
function BlockError({ message, onRetry, tone = 'light' }: { message: string; onRetry: () => void; tone?: 'light' | 'dark' }) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-center gap-space-sm rounded-xl p-space-sm text-center text-body-sm ${
        tone === 'dark' ? 'bg-black/20 text-on-primary' : 'bg-error-container text-on-error-container'
      }`}
    >
      <Icon name="error" size={18} />
      <span>{message}</span>
      <button
        type="button"
        onClick={onRetry}
        className="cursor-pointer rounded-lg bg-primary-container px-3 py-1 text-body-sm-medium text-on-primary hover:bg-primary"
      >
        Thử lại
      </button>
    </div>
  )
}

const CAMPAIGN_BADGE: Record<Campaign['displayStatus'], { text: string; icon: string }> = {
  ACTIVE: { text: 'SỰ KIỆN NỔI BẬT ĐANG DIỄN RA', icon: 'local_fire_department' },
  UPCOMING: { text: 'SỰ KIỆN SẮP DIỄN RA', icon: 'schedule' },
  SOLD_OUT: { text: 'ĐÃ HẾT SUẤT NHẬN VOUCHER', icon: 'block' },
  ENDED: { text: 'SỰ KIỆN ĐÃ KẾT THÚC', icon: 'event_busy' }, // banner không gọi tab=ended, chỉ để đủ kiểu
}

// Banner sự kiện nổi bật + đếm ngược theo giờ server (UC-43).
// Đang mở / hết suất: đếm tới claimEndAt. Sắp mở: đếm tới claimStartAt.
function CampaignBanner({
  block,
  onRetry,
  onViewDetail,
}: {
  block: BlockState<CampaignBlock>
  onRetry: () => void
  onViewDetail: () => void
}) {
  const [index, setIndex] = useState(0)
  const campaigns = block.status === 'ready' ? block.data.items : []
  const campaign = campaigns[Math.min(index, campaigns.length - 1)]
  const now = useNow(!!campaign) + (block.status === 'ready' ? block.data.serverOffsetMs : 0)

  return (
    <section
      aria-label="Sự kiện nổi bật"
      aria-busy={block.status === 'loading' || undefined}
      className="relative flex min-h-[320px] flex-col justify-between overflow-hidden rounded-xl bg-gradient-to-br from-tertiary via-tertiary-container to-primary-container p-6 text-on-primary shadow-lg lg:p-8"
    >
      <div className="pointer-events-none absolute -right-10 -bottom-10 h-80 w-80 rounded-full bg-secondary-container/20 blur-3xl" />
      <div className="pointer-events-none absolute -top-12 -left-12 h-64 w-64 rounded-full bg-primary-fixed/15 blur-2xl" />

      {block.status === 'loading' && (
        <div className="relative z-10 flex flex-1 animate-pulse flex-col justify-center gap-space-sm">
          <div className="h-6 w-56 rounded-full bg-surface-container-lowest/20" />
          <div className="h-10 w-3/4 rounded-lg bg-surface-container-lowest/20" />
          <div className="h-4 w-1/2 rounded bg-surface-container-lowest/15" />
        </div>
      )}

      {block.status === 'error' && (
        <div className="relative z-10 flex flex-1 items-center justify-center">
          <BlockError message={`Không tải được sự kiện. ${block.message}`} onRetry={onRetry} tone="dark" />
        </div>
      )}

      {block.status === 'ready' && !campaign && (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-space-sm text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-lowest/15 backdrop-blur-md">
            <Icon name="celebration" size={28} className="text-secondary-fixed" />
          </div>
          <h2 className="text-headline-lg">Chưa có sự kiện nào đang diễn ra</h2>
          <p className="max-w-md text-body-regular text-on-primary-container">
            Các giải đấu và chương trình ưu đãi mới sẽ hiện ở đây. Hãy quay lại sau nhé!
          </p>
        </div>
      )}

      {campaign && (
        <>
          <div className="relative z-10">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-space-sm">
              <span className="inline-flex items-center gap-2 rounded-full bg-secondary-container px-3 py-1 text-label-badge font-bold text-on-secondary-container shadow-sm">
                <Icon name={CAMPAIGN_BADGE[campaign.displayStatus].icon} size={16} />
                {CAMPAIGN_BADGE[campaign.displayStatus].text}
              </span>
              {campaigns.length > 1 && (
                <div className="flex items-center gap-1.5 rounded-full bg-black/20 px-3 py-1 text-caption text-on-primary backdrop-blur-md">
                  <span>
                    Chiến dịch {index + 1} / {campaigns.length}
                  </span>
                  <div className="ml-1 flex items-center gap-1">
                    {campaigns.map((c, i) => (
                      <button
                        key={c.id}
                        type="button"
                        aria-label={`Xem chiến dịch ${i + 1}`}
                        aria-current={i === index ? 'true' : undefined}
                        onClick={() => setIndex(i)}
                        className={`h-1.5 cursor-pointer rounded-full ${i === index ? 'w-4 bg-secondary-fixed' : 'w-1.5 bg-on-primary/40'}`}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
            <h2 className="max-w-xl text-headline-xl tracking-tight text-on-primary uppercase">{campaign.name}</h2>
            {campaign.description && (
              <p className="mt-2 max-w-lg text-body-regular text-on-primary-container">{campaign.description}</p>
            )}
            <ul className="mt-3 flex flex-wrap gap-2 text-caption">
              <li className="rounded-full bg-black/20 px-3 py-1 backdrop-blur-md">
                {campaign.claimMode === 'FREE'
                  ? 'Nhận miễn phí'
                  : `Đổi ${fmtPoints(campaign.pointsRequired)} điểm`}
              </li>
              {campaign.totalQuantity > 0 && (
                <li className="rounded-full bg-black/20 px-3 py-1 backdrop-blur-md">
                  Còn {fmtPoints(campaign.remainingQuantity)} / {fmtPoints(campaign.totalQuantity)} suất
                </li>
              )}
              {campaign.myClaimedCount > 0 && (
                <li className="rounded-full bg-black/20 px-3 py-1 backdrop-blur-md">
                  Bạn đã nhận {campaign.myClaimedCount} / {campaign.maxClaimsPerCustomer}
                </li>
              )}
            </ul>
          </div>

          <div className="relative z-10 mt-6 pt-4">
            <span className="mb-2 block text-caption font-medium tracking-wider text-on-primary-container uppercase">
              {campaign.displayStatus === 'UPCOMING' ? 'Thời gian mở nhận voucher' : 'Thời gian kết thúc chiến dịch'}
            </span>
            <div className="flex flex-wrap items-center gap-2 md:gap-3">
              <div
                role="timer"
                aria-label={campaign.displayStatus === 'UPCOMING' ? 'Đếm ngược mở nhận voucher' : 'Đếm ngược kết thúc chiến dịch'}
                className="flex items-center gap-2 md:gap-3"
              >
                {splitDuration(
                  new Date(campaign.displayStatus === 'UPCOMING' ? campaign.claimStartAt : campaign.claimEndAt).getTime() - now,
                ).map((part, i) => (
                  <div key={part.label} className="flex items-center gap-2 md:gap-3">
                    {i > 0 && <span className="text-headline-lg text-secondary-fixed">:</span>}
                    <div className="flex min-w-[56px] flex-col items-center rounded-lg bg-surface-container-lowest/15 px-3 py-2 backdrop-blur-md">
                      <span className="text-headline-lg leading-tight font-bold text-secondary-fixed">{part.value}</span>
                      <span className="text-[11px] text-on-primary/75 uppercase">{part.label}</span>
                    </div>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={onViewDetail}
                className="ml-auto flex cursor-pointer items-center gap-2 rounded-lg bg-gradient-to-r from-secondary-container to-secondary-fixed-dim px-5 py-3 text-body-semibold text-on-secondary-container shadow-md transition-all hover:brightness-105 active:scale-95"
              >
                Xem chi tiết
                <Icon name="sports_score" size={18} />
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  )
}

// "Quà gợi ý cho bạn" (UC-34): 4 quà rẻ nhất đang hiệu lực, lưới 2 cột
function SuggestedRewards({
  block,
  onRetry,
  onOpenShop,
}: {
  block: BlockState<RewardBlock>
  onRetry: () => void
  onOpenShop: () => void // mở màn Đổi quà (M13)
}) {
  return (
    <section
      aria-labelledby="rewards-title"
      aria-busy={block.status === 'loading' || undefined}
      className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm"
    >
      <div className="mb-space-md flex items-start justify-between gap-space-sm">
        <div>
          <div className="flex items-center gap-2">
            <Icon name="stars" size={22} filled className="text-secondary" />
            <h2 id="rewards-title" className="text-headline-lg text-on-surface">
              Quà gợi ý cho bạn
            </h2>
          </div>
          <p className="mt-0.5 text-body-sm text-on-surface-variant">
            Đổi điểm thưởng lấy giờ chơi, đồ uống tại lounge hoặc phụ kiện bida chuyên nghiệp.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenShop}
          className="flex shrink-0 cursor-pointer items-center gap-0.5 text-body-sm-medium text-primary hover:underline"
        >
          Xem toàn bộ kho quà
          <Icon name="chevron_right" size={16} />
        </button>
      </div>

      {block.status === 'loading' && (
        <div className="grid animate-pulse grid-cols-1 gap-space-md sm:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="h-64 rounded-xl bg-surface-container" />
          ))}
        </div>
      )}

      {block.status === 'error' && (
        <BlockError message={`Không tải được danh sách quà. ${block.message}`} onRetry={onRetry} />
      )}

      {block.status === 'ready' && block.data.items.length === 0 && (
        <div className="flex flex-col items-center gap-space-xs rounded-xl bg-surface-container-low py-space-xl text-center text-on-surface-variant">
          <Icon name="featured_seasonal_and_gifts" size={32} className="text-outline" />
          <p className="text-body-sm-medium">Chưa có quà nào để đổi.</p>
          <p className="text-caption">Quán sẽ sớm cập nhật kho quà, hãy tích điểm để sẵn sàng nhé!</p>
        </div>
      )}

      {block.status === 'ready' && block.data.items.length > 0 && (
        <div className="stagger grid grid-cols-1 gap-space-md sm:grid-cols-2">
          {block.data.items.map((r) => (
            <RewardCard key={r.id} reward={r} pointBalance={block.data.pointBalance} onRedeem={onOpenShop} />
          ))}
        </div>
      )}
    </section>
  )
}

function RewardCard({ reward, pointBalance, onRedeem }: { reward: Reward; pointBalance: number; onRedeem: () => void }) {
  // canRedeem / outOfStock do backend tính; frontend chỉ hiển thị
  const reason = reward.outOfStock ? 'Đã hết quà' : !reward.canRedeem ? 'Chưa đủ điểm' : null
  const missing = reward.requiredPoints - pointBalance
  return (
    <article
      aria-label={reward.name}
      className="card-hover group relative flex flex-col justify-between overflow-hidden rounded-xl bg-surface-container-low p-space-md"
    >
      <div className="relative mb-3 h-36 w-full overflow-hidden rounded-lg bg-surface-variant">
        {reward.imageUrl ? (
          <div
            className="h-full w-full bg-cover bg-center transition-transform duration-300 group-hover:scale-105"
            style={{ backgroundImage: `url(${JSON.stringify(reward.imageUrl)})` }}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-outline">
            <Icon name="redeem" size={40} />
          </div>
        )}
        {reward.outOfStock && (
          <span className="absolute top-2 right-2 rounded-full bg-error px-2 py-0.5 text-[11px] font-bold text-on-error">
            Hết quà
          </span>
        )}
      </div>
      <div>
        <h3 className="text-body-semibold text-on-surface transition-colors group-hover:text-primary">{reward.name}</h3>
        {reward.description && (
          <p className="mt-1 line-clamp-2 text-caption text-on-surface-variant">{reward.description}</p>
        )}
      </div>
      <div className="mt-4 flex items-center justify-between pt-3">
        <div>
          <span className="text-caption text-on-surface-variant uppercase">Yêu cầu</span>
          <div className="flex items-baseline gap-1">
            <span className="text-headline-sm font-bold text-primary">{fmtPoints(reward.requiredPoints)}</span>
            <span className="text-caption font-semibold text-on-surface">điểm</span>
          </div>
          {!reward.outOfStock && !reward.canRedeem && missing > 0 && (
            <span className="text-caption text-error">Còn thiếu {fmtPoints(missing)} điểm</span>
          )}
        </div>
        {reason ? (
          <button
            type="button"
            disabled
            className="cursor-not-allowed rounded-lg bg-surface-container-high px-3.5 py-2 text-body-sm-medium text-on-surface-variant"
          >
            {reason}
          </button>
        ) : (
          // Đổi thật có bước xác nhận ở màn Đổi quà (M13)
          <button
            type="button"
            onClick={onRedeem}
            className="cursor-pointer rounded-lg bg-primary-container px-3.5 py-2 text-body-sm-medium text-on-primary shadow-sm transition-colors hover:bg-primary active:scale-95"
          >
            Đổi ngay
          </button>
        )}
      </div>
    </article>
  )
}

function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Đang tải trang chủ" className="flex animate-pulse flex-col gap-space-lg">
      <div className="h-28 rounded-xl bg-surface-container" />
      <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-12">
        <div className="flex flex-col gap-space-lg lg:col-span-5">
          <div className="h-[260px] rounded-xl bg-surface-container" />
          <div className="h-72 rounded-xl bg-surface-container" />
        </div>
        <div className="flex flex-col gap-space-lg lg:col-span-7">
          <div className="h-80 rounded-xl bg-surface-container" />
          <div className="h-96 rounded-xl bg-surface-container" />
        </div>
      </div>
    </div>
  )
}
