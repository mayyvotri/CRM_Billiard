import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { ApiError, clearTokens } from '../../api/client'
import { getMyDashboard } from '../../api/me'
import type { MyCustomer } from '../../api/me'
import { fmtRedeemLimit, listMyRedemptions, listRewards, PERIOD_LABEL, redeemReward } from '../../api/rewards'
import type { LimitPeriod, Redemption, RedemptionListMeta, RedemptionTab, Reward, RewardListMeta } from '../../api/rewards'
import { Icon } from '../../components/Icon'
import CustomerLayout from './CustomerLayout'
import type { CustomerPage } from './CustomerLayout'
import { DEFAULT_ERROR, ERROR_MESSAGES, TZ, fmtDate, fmtPoints, tierLabel } from './format'

// Màn "Đổi Quà Tặng & Quà Của Tôi - Điểm Hẹn CRM" (Stitch 4cb254eccb1a48788d11605ed02a1150), M13 / UC-34, UC-36.
// Chỉ hiện dữ liệu thật. Không bịa: danh mục quà, "Trị giá ~…đ", tỷ lệ quy đổi, cảnh báo điểm hết hạn, quầy nhận quà.

const PAGE_SIZE = 12
const DAY_MS = 24 * 60 * 60 * 1000
const VN_OFFSET_MS = 7 * 60 * 60 * 1000
const SEARCH_DEBOUNCE_MS = 300

type View = 'catalog' | 'mine'

const RANGES: { label: string; min?: number; max?: number }[] = [
  { label: 'Tất cả mức điểm' },
  { label: 'Dưới 200 điểm', max: 199 },
  { label: '200 - 500 điểm', min: 200, max: 500 },
  { label: '500 - 1.000 điểm', min: 501, max: 1000 },
  { label: 'Trên 1.000 điểm', min: 1001 },
]

const MINE_TABS: { value: RedemptionTab; label: string; icon: string }[] = [
  { value: 'pending', label: 'Chờ nhận', icon: 'qr_code' },
  { value: 'completed', label: 'Đã nhận', icon: 'check_circle' },
  { value: 'cancelled', label: 'Đã hủy / Hết hạn', icon: 'replay' },
]

const fmtClockDate = (iso: string) => {
  const d = new Date(iso)
  const time = new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d)
  return `${time} - ${fmtDate(d)}`
}

// Hạn nhận dự kiến để HIỂN THỊ trong modal xác nhận (backend mới là nguồn sự thật): ngày VN hôm nay + N
function expectedDeadline(nowMs: number, days: number) {
  const vn = new Date(nowMs + VN_OFFSET_MS)
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate() + days, 12) - VN_OFFSET_MS)
}

function redeemErrorMessage(err: unknown, reward: Reward) {
  const code = err instanceof ApiError ? err.code : ''
  const d = err instanceof ApiError ? (err.details[0] ?? {}) : {}
  switch (code) {
    case 'INSUFFICIENT_POINTS': {
      const need = typeof d.pointsRequired === 'number' ? d.pointsRequired : reward.requiredPoints
      const have = typeof d.pointBalance === 'number' ? `, ví hiện có ${fmtPoints(d.pointBalance)} điểm` : ''
      return `Không đủ điểm (cần ${fmtPoints(need)} điểm${have}). Bạn chưa bị trừ điểm.`
    }
    case 'SOLD_OUT':
      return 'Quà vừa hết trong lúc bạn xác nhận. Bạn chưa bị trừ điểm.'
    case 'CLAIM_LIMIT_REACHED':
      if (d.reason === 'HOLDING_UNUSED') return 'Bạn đang giữ quà này chưa nhận. Hãy nhận quà tại quầy trước khi đổi tiếp. Bạn chưa bị trừ điểm.'
      if (d.reason === 'PERIOD_LIMIT' && typeof d.limit === 'number' && typeof d.period === 'string')
        return `Quà này mỗi khách chỉ đổi ${d.limit} lần/${PERIOD_LABEL[d.period as LimitPeriod] ?? d.period}, bạn đã đổi đủ. Bạn chưa bị trừ điểm.`
      return 'Bạn đã đổi đủ số lần cho phép của quà này. Bạn chưa bị trừ điểm.'
    case 'NOT_FOUND':
      return 'Quà này không còn được đổi. Bạn chưa bị trừ điểm.'
    default:
      return ERROR_MESSAGES[code] ?? DEFAULT_ERROR
  }
}

type Result<T> = { key: string; data: T | null; error: string | null }
type CatalogData = { items: Reward[]; meta: RewardListMeta }
type MineData = { items: Redemption[]; meta: RedemptionListMeta; fetchedAt: number }
type QrView = { redemption: Redemption; justRedeemed: boolean }

type Props = {
  onLogout: () => void
  onNavigate: (page: CustomerPage) => void
}

export default function RewardShop({ onLogout, onNavigate }: Props) {
  const [customer, setCustomer] = useState<
    { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: MyCustomer }
  >({ status: 'loading' })
  const [customerReload, setCustomerReload] = useState(0)
  const [qrOpen, setQrOpen] = useState(false)
  const [view, setView] = useState<View>('catalog')

  // Bộ lọc danh mục
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [range, setRange] = useState(0)
  const [affordable, setAffordable] = useState(true) // TC-M13-03: bật mặc định
  const [page, setPage] = useState(1)
  const [dataReload, setDataReload] = useState(0)

  const catalogKey = JSON.stringify([q, range, affordable, page, dataReload])
  const [catalog, setCatalog] = useState<Result<CatalogData> | null>(null)
  const catalogLoading = catalog?.key !== catalogKey
  const catalogError = !catalogLoading ? (catalog?.error ?? null) : null

  // Quà của tôi
  const [mineTab, setMineTab] = useState<RedemptionTab>('pending')
  const [minePage, setMinePage] = useState(1)
  const mineKey = JSON.stringify([mineTab, minePage, dataReload])
  const [mine, setMine] = useState<Result<MineData> | null>(null)
  const mineLoading = mine?.key !== mineKey
  const mineError = !mineLoading ? (mine?.error ?? null) : null

  // Đổi quà
  const [confirm, setConfirm] = useState<{ reward: Reward; openedAt: number } | null>(null)
  const [redeeming, setRedeeming] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [qr, setQr] = useState<QrView | null>(null)
  // Idempotency-Key theo quà: lỗi mạng thì lần xác nhận lại dùng CÙNG key (không đổi trùng)
  const pendingKeys = useRef(new Map<string, string>())

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  // Hết phiên → xoá token, về đăng nhập (trả true)
  const handleAuthRef = useRef((err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return true
    }
    return false
  })
  const errorMessageOf = (err: unknown) => ERROR_MESSAGES[err instanceof ApiError ? err.code : ''] ?? DEFAULT_ERROR

  useEffect(() => {
    const ctrl = new AbortController()
    getMyDashboard(ctrl.signal)
      .then((d) => setCustomer({ status: 'ready', data: d.customer }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuthRef.current(err)) return
        setCustomer({ status: 'error', message: errorMessageOf(err) })
      })
    return () => ctrl.abort()
  }, [customerReload])

  // Gõ tìm kiếm → chờ 300ms rồi mới gọi API
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(searchText.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchText])

  useEffect(() => {
    const ctrl = new AbortController()
    const r = RANGES[range]
    listRewards(
      { q: q || undefined, minPoints: r.min, maxPoints: r.max, affordable: affordable ? 'true' : undefined, page, limit: PAGE_SIZE },
      ctrl.signal,
    )
      .then((data) => setCatalog({ key: catalogKey, data, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuthRef.current(err)) return
        setCatalog((prev) => ({ key: catalogKey, data: prev?.data ?? null, error: errorMessageOf(err) }))
      })
    return () => ctrl.abort()
  }, [catalogKey, q, range, affordable, page])

  // Luôn tải "Quà của tôi" (cả khi đang ở danh mục) để có số chờ nhận + thống kê tháng ở thẻ hội viên
  useEffect(() => {
    const ctrl = new AbortController()
    listMyRedemptions({ status: mineTab, page: minePage, limit: PAGE_SIZE }, ctrl.signal)
      .then((data) => setMine({ key: mineKey, data: { ...data, fetchedAt: Date.now() }, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuthRef.current(err)) return
        setMine((prev) => ({ key: mineKey, data: prev?.data ?? null, error: errorMessageOf(err) }))
      })
    return () => ctrl.abort()
  }, [mineKey, mineTab, minePage])

  const pointBalance = customer.status === 'ready' ? customer.data.pointBalance : 0

  function logout() {
    clearTokens()
    onLogout()
  }

  function openConfirm(reward: Reward) {
    setConfirmError(null)
    setConfirm({ reward, openedAt: Date.now() })
  }

  async function doRedeem() {
    if (!confirm || redeeming) return
    const { reward } = confirm
    const key = pendingKeys.current.get(reward.id) ?? crypto.randomUUID()
    pendingKeys.current.set(reward.id, key)
    setRedeeming(true)
    setConfirmError(null)
    try {
      const result = await redeemReward(reward.id, key)
      pendingKeys.current.delete(reward.id)
      setConfirm(null)
      setQr({ redemption: result.redemption, justRedeemed: true })
      setCustomer((prev) =>
        prev.status === 'ready' ? { status: 'ready', data: { ...prev.data, pointBalance: result.pointBalance } } : prev,
      )
      setDataReload((k) => k + 1)
    } catch (err) {
      if (handleAuthRef.current(err)) return
      if (!(err instanceof ApiError && err.code === 'NETWORK_ERROR')) {
        pendingKeys.current.delete(reward.id)
        setDataReload((k) => k + 1) // tồn kho / điểm có thể đã đổi
      }
      setConfirmError(redeemErrorMessage(err, reward))
    } finally {
      setRedeeming(false)
    }
  }

  function goMine(tab: RedemptionTab = 'pending') {
    setView('mine')
    setMineTab(tab)
    setMinePage(1)
  }

  return (
    <CustomerLayout
      page="rewards"
      customer={customer.status === 'ready' ? customer.data : null}
      onNavigate={onNavigate}
      onLogout={logout}
      qrOpen={qrOpen}
      onQrOpenChange={setQrOpen}
    >
      {customer.status === 'loading' && (
        <div role="status" aria-label="Đang tải đổi quà" className="flex animate-pulse flex-col gap-space-lg">
          <div className="h-48 rounded-2xl bg-surface-container" />
          <div className="h-32 rounded-2xl bg-surface-container" />
          <div className="h-96 rounded-2xl bg-surface-container" />
        </div>
      )}

      {customer.status === 'error' && (
        <ErrorBanner
          message={customer.message}
          onRetry={() => {
            setCustomer({ status: 'loading' })
            setCustomerReload((k) => k + 1)
          }}
        />
      )}

      {customer.status === 'ready' && (
        <div className="flex w-full flex-col gap-space-xl">
          <MemberHero
            customer={customer.data}
            mineMeta={mine?.data?.meta ?? null}
            view={view}
            onView={(v) => (v === 'mine' ? goMine(mineTab) : setView('catalog'))}
          />

          {view === 'catalog' ? (
            <>
              <section aria-label="Bộ lọc quà" className="flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
                <div className="relative w-full lg:max-w-md">
                  <Icon name="search" size={20} className="absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                  <input
                    type="search"
                    aria-label="Tìm quà tặng"
                    value={searchText}
                    maxLength={100}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Tìm tên quà tặng, phụ kiện bida, đồ uống..."
                    className="w-full rounded-xl bg-surface-container-low py-2.5 pr-3 pl-10 text-body-sm text-on-surface placeholder:text-outline focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                </div>
                <div className="h-px w-full bg-surface-container" />
                <div className="flex flex-col justify-between gap-space-md lg:flex-row lg:items-center">
                  <div role="group" aria-label="Khoảng điểm" className="flex flex-wrap items-center gap-space-xs">
                    <span className="flex items-center gap-1 text-caption text-on-surface-variant">
                      <Icon name="tune" size={16} />
                      Khoảng điểm:
                    </span>
                    {RANGES.map((r, i) => (
                      <button
                        key={r.label}
                        type="button"
                        aria-pressed={i === range}
                        onClick={() => {
                          setRange(i)
                          setPage(1)
                        }}
                        className={`cursor-pointer rounded-lg px-space-sm py-1 text-caption font-medium transition-colors ${
                          i === range
                            ? 'bg-primary-fixed text-on-primary-fixed'
                            : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container'
                        }`}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-body-sm-medium text-on-surface">
                    <input
                      type="checkbox"
                      checked={affordable}
                      onChange={(e) => {
                        setAffordable(e.target.checked)
                        setPage(1)
                      }}
                      className="h-4 w-4 accent-primary"
                    />
                    Chỉ hiện quà đủ điểm đổi (≤ {fmtPoints(pointBalance)} điểm)
                  </label>
                </div>
              </section>

              <Catalog
                data={catalog?.data ?? null}
                loading={catalogLoading}
                error={catalogError}
                pointBalance={pointBalance}
                affordable={affordable}
                onRedeem={openConfirm}
                onRetry={() => setDataReload((k) => k + 1)}
                onPage={setPage}
              />
            </>
          ) : (
            <MyRewards
              tab={mineTab}
              data={mine?.data ?? null}
              loading={mineLoading}
              error={mineError}
              onTab={(t) => {
                setMineTab(t)
                setMinePage(1)
              }}
              onShowQr={(r) => setQr({ redemption: r, justRedeemed: false })}
              onRetry={() => setDataReload((k) => k + 1)}
              onPage={setMinePage}
            />
          )}
        </div>
      )}

      {confirm && (
        <ConfirmModal
          reward={confirm.reward}
          openedAt={confirm.openedAt}
          pointBalance={pointBalance}
          tier={customer.status === 'ready' ? customer.data.customerTier : ''}
          busy={redeeming}
          error={confirmError}
          onCancel={() => !redeeming && setConfirm(null)}
          onConfirm={doRedeem}
        />
      )}

      {qr && (
        <QrModal
          view={qr}
          onClose={() => setQr(null)}
          onGoMine={() => {
            setQr(null)
            goMine('pending')
          }}
        />
      )}
    </CustomerLayout>
  )
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="mx-auto flex max-w-xl flex-col items-start gap-space-sm rounded-xl bg-error-container p-space-md text-body-sm text-on-error-container sm:flex-row sm:items-center"
    >
      <Icon name="error" size={20} className="text-error" />
      <span className="flex-1">{message}</span>
      <button
        type="button"
        onClick={onRetry}
        className="cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 text-body-sm-medium text-on-primary hover:bg-primary"
      >
        Thử lại
      </button>
    </div>
  )
}

function MemberHero({
  customer,
  mineMeta,
  view,
  onView,
}: {
  customer: MyCustomer
  mineMeta: RedemptionListMeta | null
  view: View
  onView: (v: View) => void
}) {
  const pending = mineMeta?.counts.pending
  return (
    <section aria-label="Thẻ hội viên" className="flex flex-col gap-space-md">
      <nav aria-label="Đường dẫn" className="flex items-center gap-space-xs text-body-sm text-on-surface-variant">
        <span>Trang chủ</span>
        <Icon name="chevron_right" size={16} className="text-outline" />
        <span aria-current="page" className="text-body-sm-medium text-primary">
          Đổi quà &amp; Dịch vụ đặc quyền
        </span>
      </nav>
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-primary via-primary-container to-[#1a0508] p-space-lg text-on-primary shadow-xl cust-flow">
        <div className="pointer-events-none absolute -top-16 -right-16 h-64 w-64 rounded-full bg-secondary-container/15 blur-3xl" />
        <div className="relative z-10 flex flex-col justify-between gap-space-lg lg:flex-row lg:items-center">
          <div className="flex items-center gap-space-md">
            <div className="hidden h-20 w-20 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-secondary-fixed to-secondary-container text-on-secondary-container shadow-lg sm:flex">
              <Icon name="sports_bar" size={40} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-space-sm">
                <h1 className="text-headline-lg text-white">{customer.fullName}</h1>
                <span className="flex items-center gap-1 rounded-full bg-secondary-container px-2.5 py-0.5 text-label-badge text-on-secondary-container">
                  <Icon name="stars" size={14} filled />
                  {tierLabel(customer.customerTier)}
                </span>
                <span className="rounded-full bg-on-primary/10 px-2.5 py-0.5 font-mono text-caption text-on-primary/80">
                  Mã TV: {customer.customerCode}
                </span>
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-body-sm text-on-primary/80">Số dư khả dụng:</span>
                <span data-testid="shop-balance" className="text-kpi-number text-secondary-fixed">
                  <CountUp value={customer.pointBalance} format={fmtPoints} />
                </span>
                <span className="text-body-semibold text-secondary-fixed">điểm</span>
              </div>
            </div>
          </div>

          <div className="flex w-full flex-col gap-space-sm lg:w-auto lg:min-w-[340px]">
            <div className="flex items-center justify-between gap-space-sm rounded-xl bg-black/20 p-space-sm backdrop-blur-sm">
              <div className="flex items-center gap-space-sm">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-on-primary/10">
                  <Icon name="redeem" size={20} />
                </div>
                <div>
                  <div className="text-caption text-on-primary/70">Đã đổi tháng này</div>
                  <div data-testid="month-stats" className="text-body-semibold">
                    {mineMeta
                      ? `${fmtPoints(mineMeta.monthStats.count)} quà tặng (${fmtPoints(mineMeta.monthStats.points)} điểm)`
                      : '—'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onView('mine')}
                className="flex cursor-pointer items-center gap-1 rounded-lg bg-on-primary/10 px-2.5 py-1.5 text-caption font-semibold hover:bg-on-primary/20"
              >
                Xem ví <Icon name="arrow_forward" size={14} />
              </button>
            </div>
            <div role="group" aria-label="Chế độ xem" className="flex rounded-xl bg-black/20 p-1">
              {(
                [
                  { v: 'catalog', label: 'Đổi quà ưu đãi', icon: 'card_giftcard' },
                  { v: 'mine', label: 'Quà của tôi', icon: 'inventory_2' },
                ] as const
              ).map((t) => (
                <button
                  key={t.v}
                  type="button"
                  aria-pressed={view === t.v}
                  onClick={() => onView(t.v)}
                  className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg px-4 py-2 text-body-sm-medium transition-all ${
                    view === t.v ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-primary hover:text-white'
                  }`}
                >
                  <Icon name={t.icon} size={18} />
                  {t.label}
                  {t.v === 'mine' && pending !== undefined && pending > 0 && ' '}
                  {t.v === 'mine' && pending !== undefined && pending > 0 && (
                    <span className="rounded-full bg-secondary-container px-1.5 text-caption font-bold text-on-secondary-container">
                      {pending}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

function Pager({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit))
  if (pages <= 1) return null
  return (
    <nav aria-label="Phân trang" className="flex items-center justify-center gap-space-sm text-body-sm text-on-surface-variant">
      <button
        type="button"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="cursor-pointer rounded-lg bg-surface-container-low px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Trang trước
      </button>
      <span>
        Trang {page}/{pages}
      </span>
      <button
        type="button"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        className="cursor-pointer rounded-lg bg-surface-container-low px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
      >
        Trang sau
      </button>
    </nav>
  )
}

function Catalog({
  data,
  loading,
  error,
  pointBalance,
  affordable,
  onRedeem,
  onRetry,
  onPage,
}: {
  data: CatalogData | null
  loading: boolean
  error: string | null
  pointBalance: number
  affordable: boolean
  onRedeem: (r: Reward) => void
  onRetry: () => void
  onPage: (p: number) => void
}) {
  return (
    <section aria-labelledby="catalog-title" className="flex flex-col gap-space-md">
      <div className="flex flex-col justify-between gap-space-xs sm:flex-row sm:items-end">
        <div>
          <h2 id="catalog-title" className="text-headline-sm text-on-surface">
            Danh mục Quà Đổi Điểm Thưởng
          </h2>
          <p className="text-body-sm text-on-surface-variant">Chọn quà tặng bạn yêu thích và nhận mã QR tại quầy câu lạc bộ Điểm Hẹn</p>
        </div>
        {data && (
          <span className="text-caption text-on-surface-variant">
            Hiển thị <strong>{data.items.length}</strong> / {fmtPoints(data.meta.total)} quà tặng
          </span>
        )}
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={onRetry} />
      ) : !data ? (
        <div role="status" aria-label="Đang tải danh mục quà" className="grid animate-pulse grid-cols-1 gap-space-lg sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-96 rounded-2xl bg-surface-container" />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className="flex flex-col items-center gap-space-xs rounded-2xl bg-surface-container-lowest py-14 text-center text-on-surface-variant shadow-sm">
          <Icon name="featured_seasonal_and_gifts" size={32} className="text-outline" />
          <p className="text-body-sm-medium">Không có quà nào phù hợp.</p>
          {affordable && <p className="text-caption">Thử bỏ chọn "Chỉ hiện quà đủ điểm đổi" để xem toàn bộ kho quà.</p>}
        </div>
      ) : (
        <>
          <ul
            aria-label="Danh sách quà"
            aria-busy={loading || undefined}
            className={`stagger grid grid-cols-1 gap-space-lg transition-opacity sm:grid-cols-2 lg:grid-cols-4 ${loading ? 'opacity-60' : ''}`}
          >
            {data.items.map((r) => (
              <RewardCard key={r.id} reward={r} pointBalance={pointBalance} onRedeem={onRedeem} />
            ))}
          </ul>
          <Pager page={data.meta.page} total={data.meta.total} limit={data.meta.limit} onPage={onPage} />
        </>
      )}
    </section>
  )
}

function RewardImage({ url, className = '' }: { url: string | null; className?: string }) {
  return url ? (
    <div className={`h-full w-full bg-cover bg-center ${className}`} style={{ backgroundImage: `url(${JSON.stringify(url)})` }} />
  ) : (
    <div className={`flex h-full w-full items-center justify-center bg-gradient-to-br from-primary-container to-tertiary text-on-primary/40 ${className}`}>
      <Icon name="redeem" size={48} />
    </div>
  )
}

function RewardCard({ reward: r, pointBalance, onRedeem }: { reward: Reward; pointBalance: number; onRedeem: (r: Reward) => void }) {
  // outOfStock / canRedeem / blockedReason do backend tính
  const missing = Math.max(0, r.requiredPoints - pointBalance)
  const blocked = r.outOfStock ? null : r.blockedReason
  const short = !r.outOfStock && !blocked && !r.canRedeem && missing > 0
  const pct = Math.min(100, Math.floor((pointBalance / r.requiredPoints) * 100))
  const stockBadge = r.outOfStock
    ? { text: 'Hết quà', cls: 'bg-error text-on-error' }
    : short
      ? { text: `Cần ${fmtPoints(r.requiredPoints)} điểm`, cls: 'bg-secondary-container text-on-secondary-container' }
      : r.remainingQuantity <= 15
        ? { text: `Chỉ còn ${fmtPoints(r.remainingQuantity)} phần`, cls: 'bg-error text-on-error' }
        : { text: `Còn ${fmtPoints(r.remainingQuantity)} phần`, cls: 'bg-black/50 text-white' }

  return (
    <li
      aria-label={r.name}
      className="card-hover flex flex-col justify-between overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm"
    >
      <div>
        <div className="relative h-44 w-full overflow-hidden bg-surface-container">
          <RewardImage url={r.imageUrl} className={r.outOfStock ? 'grayscale' : ''} />
          <span className={`absolute top-3 right-3 rounded-full px-2.5 py-1 text-[11px] font-semibold shadow-sm ${stockBadge.cls}`}>
            {stockBadge.text}
          </span>
        </div>
        <div className="flex flex-col gap-space-xs p-space-md">
          <span className="text-headline-sm font-bold text-primary">
            {fmtPoints(r.requiredPoints)} <span className="text-caption font-normal text-on-surface-variant">điểm</span>
          </span>
          <h3 className="line-clamp-2 text-body-semibold text-on-surface">{r.name}</h3>
          {r.description && <p className="line-clamp-2 text-caption text-on-surface-variant">{r.description}</p>}
          <span className="flex items-center gap-1 text-caption text-on-surface-variant">
            <Icon name="schedule" size={14} />
            Hạn nhận: {r.pickupDays} ngày
          </span>
          {r.endAt && <span className="text-caption text-secondary">Đổi trước {fmtDate(r.endAt)}</span>}
          {r.redeemLimit && (
            <span className="flex items-center gap-1 text-caption text-on-surface-variant">
              <Icon name="event_repeat" size={14} />
              Giới hạn {fmtRedeemLimit(r.redeemLimit)} · bạn đã đổi {r.myUsage.used}
            </span>
          )}
          {short && (
            <div className="mt-space-xs rounded-xl bg-surface-container-low p-space-sm">
              <div className="flex justify-between text-caption text-on-surface-variant">
                <span>
                  Tích lũy:{' '}
                  <strong className="text-on-surface">
                    {fmtPoints(pointBalance)} / {fmtPoints(r.requiredPoints)}
                  </strong>
                </span>
                <span className="font-semibold text-secondary">{pct}%</span>
              </div>
              <div
                role="progressbar"
                aria-label="Tiến độ tích điểm"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-container"
              >
                <div className="h-full rounded-full bg-gradient-to-r from-secondary-container to-secondary" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="p-space-md pt-0">
        {r.outOfStock ? (
          <button type="button" disabled className="w-full cursor-not-allowed rounded-xl bg-surface-container py-2.5 text-body-sm-medium text-on-surface-variant">
            Hết quà
          </button>
        ) : blocked ? (
          <button
            type="button"
            disabled
            title={blocked === 'HOLDING_UNUSED' ? 'Nhận quà đang giữ tại quầy rồi mới đổi tiếp được' : undefined}
            className="flex w-full cursor-not-allowed items-center justify-center gap-1.5 rounded-xl bg-surface-container-high py-2.5 text-body-sm-medium text-on-surface-variant"
          >
            <Icon name={blocked === 'HOLDING_UNUSED' ? 'inventory_2' : 'event_busy'} size={16} />
            {blocked === 'HOLDING_UNUSED' ? 'Đang giữ quà, nhận rồi đổi tiếp' : `Đã đổi đủ ${fmtRedeemLimit(r.redeemLimit)}`}
          </button>
        ) : short ? (
          <button
            type="button"
            disabled
            className="flex w-full cursor-not-allowed items-center justify-center gap-1.5 rounded-xl bg-surface-container-high py-2.5 text-body-sm-medium text-on-surface-variant"
          >
            <Icon name="lock" size={16} />
            Còn thiếu {fmtPoints(missing)} điểm
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onRedeem(r)}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-primary-container py-2.5 text-body-sm-medium text-on-primary shadow-sm transition-colors hover:bg-primary active:scale-95"
          >
            <Icon name="redeem" size={18} />
            Đổi quà ngay
          </button>
        )}
      </div>
    </li>
  )
}

// Hộp thoại chung: Esc để đóng, bấm nền để đóng
function Dialog({ labelId, onClose, children }: { labelId: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        onClick={(e) => e.stopPropagation()}
        className="animate-dialog-in relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-surface-container-lowest p-space-lg shadow-xl"
      >
        {children}
      </div>
    </div>
  )
}

function ConfirmModal({
  reward,
  openedAt,
  pointBalance,
  tier,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  reward: Reward
  openedAt: number
  pointBalance: number
  tier: string
  busy: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const after = pointBalance - reward.requiredPoints
  return (
    <Dialog labelId="confirm-title" onClose={onCancel}>
      <div className="mb-space-md flex items-center gap-space-sm">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-fixed text-on-primary-fixed">
          <Icon name="redeem" size={22} />
        </div>
        <div>
          <h2 id="confirm-title" className="text-headline-sm text-on-surface">
            Xác nhận đổi quà tặng
          </h2>
          <p className="text-caption text-on-surface-variant">Vui lòng kiểm tra kỹ chi tiết trước khi xác nhận</p>
        </div>
      </div>
      <div className="mb-space-md flex items-center gap-space-sm rounded-xl bg-surface-container-low p-space-sm">
        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg">
          <RewardImage url={reward.imageUrl} />
        </div>
        <div className="min-w-0">
          <p className="truncate text-body-semibold text-on-surface">{reward.name}</p>
          <p className="text-caption text-on-surface-variant">
            <span className="font-semibold text-primary">{fmtPoints(reward.requiredPoints)} điểm</span>
            {tier && ` · Hạng ${tierLabel(tier)}`}
          </p>
        </div>
      </div>
      <dl className="mb-space-md flex flex-col gap-space-xs text-body-sm">
        <div className="flex justify-between">
          <dt className="text-on-surface-variant">Số dư hiện có:</dt>
          <dd className="text-body-sm-medium text-on-surface">{fmtPoints(pointBalance)} điểm</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-on-surface-variant">Điểm trừ quy đổi:</dt>
          <dd className="text-body-sm-medium text-error">−{fmtPoints(reward.requiredPoints)} điểm</dd>
        </div>
        <div className="flex justify-between border-t border-surface-container pt-space-xs">
          <dt className="text-body-sm-medium text-on-surface">Số dư còn lại sau khi đổi:</dt>
          <dd className="text-body-semibold text-primary">{fmtPoints(after)} điểm</dd>
        </div>
      </dl>
      <p className="mb-space-md flex items-start gap-2 rounded-xl bg-secondary-fixed/50 p-space-sm text-caption text-on-secondary-fixed">
        <Icon name="info" size={16} />
        <span>
          Hạn nhận quà tại quầy: <strong>{reward.pickupDays} ngày</strong> kể từ lúc đổi (đến hết{' '}
          {fmtDate(expectedDeadline(openedAt, reward.pickupDays))}). Sau khi đổi, mã QR sẽ được lưu trong mục "Quà của tôi".
        </span>
      </p>
      {error && (
        <p role="alert" className="animate-slide-down mb-space-md flex items-start gap-2 rounded-xl bg-error-container p-space-sm text-body-sm text-on-error-container">
          <Icon name="error" size={18} className="text-error" />
          {error}
        </p>
      )}
      <div className="grid grid-cols-2 gap-space-sm">
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="cursor-pointer rounded-xl bg-surface-container py-2.5 text-body-sm-medium text-on-surface hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-60"
        >
          Hủy bỏ
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          aria-busy={busy || undefined}
          className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-primary-container py-2.5 text-body-sm-medium text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Icon name="check" size={18} />
          {busy ? 'Đang xử lý...' : 'Xác nhận đổi quà'}
        </button>
      </div>
    </Dialog>
  )
}

function QrModal({ view, onClose, onGoMine }: { view: QrView; onClose: () => void; onGoMine: () => void }) {
  const { redemption: r, justRedeemed } = view
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 2500)
    return () => clearTimeout(timer)
  }, [copied])

  async function copy() {
    try {
      await navigator.clipboard.writeText(r.redemptionCode)
      setCopied('ok')
    } catch {
      setCopied('fail')
    }
  }

  return (
    <Dialog labelId="qr-title" onClose={onClose}>
      <button
        type="button"
        aria-label="Đóng"
        onClick={onClose}
        className="absolute top-3 right-3 flex cursor-pointer items-center rounded-lg p-1.5 text-outline hover:bg-surface-container hover:text-on-surface"
      >
        <Icon name="close" size={20} />
      </button>
      <div className="flex flex-col items-center text-center">
        {justRedeemed && (
          <div className="mb-space-sm flex h-14 w-14 items-center justify-center rounded-full bg-primary-fixed text-primary">
            <Icon name="check_circle" size={32} filled />
          </div>
        )}
        <h2 id="qr-title" className="text-headline-sm text-on-surface">
          {justRedeemed ? 'Đổi quà thành công!' : 'Mã QR nhận quà'}
        </h2>
        {r.reward && <p className="mt-1 text-body-sm-medium text-primary">{r.reward.name}</p>}
        <div className="my-space-md w-full rounded-2xl bg-surface-container-low p-space-md">
          <div className="mx-auto w-fit rounded-xl bg-white p-2">
            <QRCodeSVG
              value={r.redemptionCode}
              size={180}
              level="M"
              fgColor="#1a0508"
              marginSize={2}
              role="img"
              aria-label={`Mã QR nhận quà ${r.redemptionCode}`}
            />
          </div>
          <div className="mt-space-sm flex items-center justify-between gap-space-sm rounded-xl bg-surface-container-lowest p-space-sm">
            <div className="text-left">
              <span className="block text-caption text-on-surface-variant">Mã nhận quà</span>
              <span className="font-mono text-body-semibold tracking-wider text-on-surface">{r.redemptionCode}</span>
            </div>
            <button
              type="button"
              onClick={copy}
              title="Sao chép mã"
              className="flex cursor-pointer items-center gap-1 rounded-lg bg-primary-container px-3 py-1.5 text-caption font-semibold text-on-primary hover:bg-primary"
            >
              <Icon name="content_copy" size={16} />
              {copied === 'ok' ? 'Đã chép!' : 'Chép'}
            </button>
          </div>
        </div>
        <p className="text-body-sm text-on-surface-variant">Đưa mã QR này cho nhân viên tại quầy thu ngân Điểm Hẹn Club để nhận quà.</p>
        <p className="mt-1 text-body-sm text-on-surface">
          Hạn nhận: <strong>Hết hạn vào {fmtClockDate(r.pickupDeadline)}</strong>
        </p>
        <div className="mt-space-md grid w-full grid-cols-1 gap-space-sm sm:grid-cols-2">
          {justRedeemed ? (
            <>
              <button
                type="button"
                onClick={onGoMine}
                className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-primary-container py-2.5 text-body-sm-medium text-on-primary hover:bg-primary"
              >
                <Icon name="inventory_2" size={18} />
                Xem trong Quà của tôi
              </button>
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-xl bg-surface-container py-2.5 text-body-sm-medium text-on-surface hover:bg-surface-container-high"
              >
                Tiếp tục đổi quà khác
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl bg-surface-container py-2.5 text-body-sm-medium text-on-surface hover:bg-surface-container-high sm:col-span-2"
            >
              {/* "Xong" (không trùng tên nút X "Đóng" để trình đọc màn hình phân biệt) */}
              Xong
            </button>
          )}
        </div>
      </div>
      {copied && (
        <div
          role="status"
          className="fixed right-6 bottom-6 z-[60] flex items-center gap-space-sm rounded-xl bg-inverse-surface p-space-md text-white shadow-xl"
        >
          <Icon name={copied === 'ok' ? 'check' : 'error'} size={20} />
          <div className="text-left">
            <p className="text-body-sm-medium">
              {copied === 'ok' ? 'Đã sao chép mã quà tặng!' : 'Không sao chép được, hãy chép mã thủ công.'}
            </p>
            {copied === 'ok' && <p className="text-caption text-white/80">Sử dụng mã khi nhận quà tại quầy Điểm Hẹn.</p>}
          </div>
        </div>
      )}
    </Dialog>
  )
}

const EMPTY_MINE: Record<RedemptionTab, string> = {
  pending: 'Bạn chưa có quà nào đang chờ nhận.',
  completed: 'Bạn chưa nhận quà nào.',
  cancelled: 'Không có lượt đổi nào bị hủy hoặc hết hạn.',
}

function MyRewards({
  tab,
  data,
  loading,
  error,
  onTab,
  onShowQr,
  onRetry,
  onPage,
}: {
  tab: RedemptionTab
  data: MineData | null
  loading: boolean
  error: string | null
  onTab: (t: RedemptionTab) => void
  onShowQr: (r: Redemption) => void
  onRetry: () => void
  onPage: (p: number) => void
}) {
  return (
    <section aria-labelledby="mine-title" className="flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-space-lg">
      <div className="flex flex-col justify-between gap-space-md lg:flex-row lg:items-center">
        <div>
          <h2 id="mine-title" className="text-headline-sm text-on-surface">
            Túi Quà Của Tôi
          </h2>
          <p className="text-body-sm text-on-surface-variant">Xem mã QR nhận quà tại quầy hoặc quản lý lịch sử quà đã đổi</p>
        </div>
        <div role="group" aria-label="Trạng thái quà" className="inline-flex max-w-full self-start overflow-x-auto rounded-xl bg-surface-container-low p-1">
          {MINE_TABS.map((t) => {
            const count = data?.meta.counts[t.value]
            return (
              <button
                key={t.value}
                type="button"
                aria-pressed={t.value === tab}
                onClick={() => onTab(t.value)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-4 py-2 text-body-sm-medium whitespace-nowrap ${
                  t.value === tab ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                <Icon name={t.icon} size={16} />
                {t.label}
                {count !== undefined && ` (${count})`}
              </button>
            )
          })}
        </div>
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={onRetry} />
      ) : !data || (loading && data.items.length === 0) ? (
        <div role="status" aria-label="Đang tải quà của tôi" className="flex animate-pulse flex-col gap-space-sm">
          {[0, 1].map((i) => (
            <div key={i} className="h-28 rounded-xl bg-surface-container" />
          ))}
        </div>
      ) : data.items.length === 0 ? (
        <div className="flex flex-col items-center gap-space-xs py-14 text-center text-on-surface-variant">
          <Icon name="inventory_2" size={32} className="text-outline" />
          <p className="text-body-sm-medium">{EMPTY_MINE[tab]}</p>
        </div>
      ) : (
        <>
          <ul aria-label="Danh sách quà của tôi" aria-busy={loading || undefined} className={`flex flex-col gap-space-sm ${loading ? 'opacity-60' : ''}`}>
            {data.items.map((r) => (
              <RedemptionRow key={r.id} r={r} now={data.fetchedAt} onShowQr={onShowQr} />
            ))}
          </ul>
          <Pager page={data.meta.page} total={data.meta.total} limit={data.meta.limit} onPage={onPage} />
        </>
      )}
    </section>
  )
}

const ROW_BADGE: Record<Redemption['status'], { text: string; cls: string }> = {
  PENDING: { text: 'CHỜ NHẬN TẠI QUẦY', cls: 'bg-secondary-container text-on-secondary-container' },
  COMPLETED: { text: 'ĐÃ NHẬN', cls: 'bg-primary-fixed text-on-primary-fixed' },
  CANCELLED: { text: 'ĐÃ HỦY', cls: 'bg-surface-container-high text-on-surface' },
  EXPIRED: { text: 'QUÁ HẠN NHẬN', cls: 'bg-error-container text-on-error-container' },
}

function RedemptionRow({ r, now, onShowQr }: { r: Redemption; now: number; onShowQr: (r: Redemption) => void }) {
  const refunded = r.refundedPoints > 0
  const badge = r.status === 'CANCELLED' && refunded ? { ...ROW_BADGE.CANCELLED, text: 'ĐÃ HOÀN ĐIỂM' } : ROW_BADGE[r.status]
  const daysLeft = Math.max(0, Math.ceil((new Date(r.pickupDeadline).getTime() - now) / DAY_MS))
  const name = r.reward?.name ?? 'Quà không còn trong danh mục'

  return (
    <li aria-label={name} className="flex flex-col justify-between gap-space-md rounded-xl bg-surface-container-low p-space-md md:flex-row md:items-center">
      <div className="flex items-start gap-space-md">
        <div className={`h-16 w-16 shrink-0 overflow-hidden rounded-xl ${r.status === 'PENDING' ? '' : 'grayscale-[40%]'}`}>
          <RewardImage url={r.reward?.imageUrl ?? null} />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${badge.cls}`}>{badge.text}</span>
            <span className="text-caption text-on-surface-variant">
              Mã đổi: <strong className="font-mono text-on-surface">{r.redemptionCode}</strong>
            </span>
          </div>
          <h3 className="mt-1 text-body-semibold text-on-surface">{name}</h3>
          {r.status === 'PENDING' && (
            <>
              <p className="text-caption text-on-surface-variant">
                Đã đổi vào lúc <strong>{fmtClockDate(r.createdAt)}</strong> (−{fmtPoints(r.pointsUsed)} điểm)
              </p>
              <p className={`mt-1 flex items-center gap-1 text-caption ${daysLeft <= 2 ? 'text-error' : 'text-secondary'}`}>
                <Icon name="timer" size={14} />
                Hết hạn nhận sau: <strong>{daysLeft > 0 ? `${daysLeft} ngày nữa` : 'hôm nay'}</strong> (đến {fmtClockDate(r.pickupDeadline)})
              </p>
            </>
          )}
          {r.status === 'COMPLETED' && r.verifiedAt && (
            <p className="text-caption text-on-surface-variant">
              Đã nhận lúc {fmtClockDate(r.verifiedAt)}
              {r.verifiedByName ? ` (Nhân viên: ${r.verifiedByName})` : ''}
            </p>
          )}
          {r.status === 'CANCELLED' && (
            <p className="text-caption text-on-surface-variant">
              {r.cancelReason ? `Lý do hủy: ${r.cancelReason}` : 'Lượt đổi đã bị hủy'}
              {refunded ? ` · Đã hoàn ${fmtPoints(r.refundedPoints)} điểm` : ''}
            </p>
          )}
          {r.status === 'EXPIRED' && (
            <p className="text-caption text-on-surface-variant">
              Hết hạn nhận lúc {fmtClockDate(r.pickupDeadline)}
              {refunded ? ` · Đã hoàn ${fmtPoints(r.refundedPoints)} điểm` : ' · Chưa hoàn điểm'}
            </p>
          )}
        </div>
      </div>
      {r.status === 'PENDING' ? (
        <button
          type="button"
          onClick={() => onShowQr(r)}
          className="flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm-medium text-on-primary hover:bg-primary"
        >
          <Icon name="qr_code_2" size={18} />
          Mở mã QR nhận quà
        </button>
      ) : refunded ? (
        <span className="shrink-0 text-body-semibold text-primary">+{fmtPoints(r.refundedPoints)} điểm</span>
      ) : (
        <span className="shrink-0 text-body-semibold text-on-surface-variant">−{fmtPoints(r.pointsUsed)} điểm</span>
      )}
    </li>
  )
}
