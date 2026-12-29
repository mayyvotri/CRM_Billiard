import { useEffect, useRef, useState } from 'react'
import { claimCampaign, listCampaigns } from '../../api/campaigns'
import type { Campaign, CampaignListMeta, CampaignTab, ClaimResult } from '../../api/campaigns'
import { ApiError, clearTokens } from '../../api/client'
import { getMyDashboard } from '../../api/me'
import type { MyCustomer } from '../../api/me'
import { getMyVoucher, issueVoucherOtp, listMyVouchers, tableNote, VOUCHER_STATUS_LABEL } from '../../api/vouchers'
import type { CustomerVoucherStatus, MyVoucher, MyVoucherDetail, MyVoucherListMeta, VoucherOtp } from '../../api/vouchers'
import { QRCodeSVG } from 'qrcode.react'
import { Icon } from '../../components/Icon'
import { useRealtimeConnected, useSocketEvent } from '../../realtime/useSocketEvent'
import CustomerLayout from './CustomerLayout'
import type { CustomerPage } from './CustomerLayout'
import { COMING_SOON, DEFAULT_ERROR, ERROR_MESSAGES, TZ, fmtDate, fmtPoints, tierLabel } from './format'

// Màn "Săn Voucher & Giờ Vàng Ưu Đãi - Điểm Hẹn CRM" (Stitch 7e9825bf8a634ecd8834785a995d59b4), M12 / UC-43..UC-46.
// Chỉ hiện dữ liệu thật từ API. Không bịa: pill khu vực (campaign không có khu vực), số khách bật nhắc,
// "VIP Only", khối chính sách cuối trang. "Nhắc tôi" (UC-B05) → Sắp ra mắt.
// Tab "Voucher của tôi" (21/12/2026): voucher đã nhận + điều kiện; bấm → mã QR cho thu ngân quét.

const PAGE_SIZE = 12

type Mode = '' | 'FREE' | 'POINTS'
type ListData = { items: Campaign[]; meta: CampaignListMeta; serverOffsetMs: number }
type Notice =
  | { kind: 'success'; result: ClaimResult }
  | { kind: 'warning' | 'error'; message: string }
  | null

const TABS: { value: CampaignTab; label: string; dot: string }[] = [
  { value: 'active', label: 'Đang mở', dot: 'bg-primary-container' },
  { value: 'upcoming', label: 'Sắp mở', dot: 'bg-secondary-fixed-dim' },
  { value: 'ended', label: 'Đã kết thúc', dot: 'bg-outline' },
]

const MODES: { value: Mode; label: string }[] = [
  { value: '', label: 'Tất cả ưu đãi' },
  { value: 'FREE', label: 'Miễn phí (FREE)' },
  { value: 'POINTS', label: 'Đổi bằng điểm' },
]

const pad2 = (n: number) => String(n).padStart(2, '0')

const fmtClock = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso))
const fmtDateTimeShort = (iso: string) => `${fmtClock(iso)} ${fmtDate(iso)}`

// Thông báo khi nhận voucher lỗi, theo error.code (TC-M12-05/06)
function claimErrorNotice(err: unknown, campaign: Campaign): Exclude<Notice, null | { kind: 'success' }> {
  const code = err instanceof ApiError ? err.code : ''
  const d = err instanceof ApiError ? (err.details[0] ?? {}) : {}
  switch (code) {
    case 'INSUFFICIENT_POINTS': {
      const need = typeof d.pointsRequired === 'number' ? d.pointsRequired : campaign.pointsRequired
      const have = typeof d.pointBalance === 'number' ? d.pointBalance : null
      return {
        kind: 'error',
        message:
          `Không đủ điểm thưởng (Cần ${fmtPoints(need)} điểm` +
          (have === null ? ')' : `, ví hiện có ${fmtPoints(have)} điểm)`) +
          '. Hãy chơi bida hoặc thưởng thức ẩm thực tại quầy để tích thêm điểm!',
      }
    }
    case 'CLAIM_LIMIT_REACHED': {
      const max = typeof d.maxClaimsPerCustomer === 'number' ? d.maxClaimsPerCustomer : null
      return {
        kind: 'warning',
        message: max
          ? `Bạn đã nhận tối đa ${pad2(max)} voucher của chiến dịch này.`
          : 'Bạn đã nhận đủ số voucher của chiến dịch này.',
      }
    }
    case 'SOLD_OUT':
      return { kind: 'warning', message: 'Rất tiếc, chiến dịch vừa hết suất nhận voucher.' }
    case 'CAMPAIGN_NOT_OPEN':
      return { kind: 'warning', message: 'Chiến dịch chưa mở hoặc đã kết thúc, chưa thể nhận voucher.' }
    case 'NOT_FOUND':
      return { kind: 'error', message: 'Chiến dịch không còn tồn tại.' }
    default:
      return { kind: 'error', message: ERROR_MESSAGES[code] ?? DEFAULT_ERROR }
  }
}

// Thời điểm hiện tại, cập nhật mỗi giây (đồng hồ đếm ngược)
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
  return [
    { label: 'Ngày', value: pad2(Math.floor(s / 86400)) },
    { label: 'Giờ', value: pad2(Math.floor((s % 86400) / 3600)) },
    { label: 'Phút', value: pad2(Math.floor((s % 3600) / 60)) },
    { label: 'Giây', value: pad2(s % 60) },
  ]
}

const toListData = ({ items, meta }: { items: Campaign[]; meta: CampaignListMeta }): ListData => ({
  items,
  meta,
  serverOffsetMs: new Date(meta.serverTime).getTime() - Date.now(),
})

type Props = {
  onLogout: () => void
  onNavigate: (page: CustomerPage) => void
  // 'mine' = mở sẵn "Voucher của tôi" (từ lối tắt "Ví của tôi" trên trang chủ)
  initialView?: 'hunt' | 'mine'
}

export default function VoucherHunt({ onLogout, onNavigate, initialView = 'hunt' }: Props) {
  const [view, setView] = useState<'hunt' | 'mine'>(initialView)
  const [using, setUsing] = useState<MyVoucher | null>(null)
  // "Gần thời gian thực": thu ngân vừa xác nhận voucher → popup thành công + voucher biến khỏi danh sách
  const [usedPopup, setUsedPopup] = useState<MyVoucherDetail | null>(null)
  const [mineRefresh, setMineRefresh] = useState(0)
  const popupShown = useRef(new Set<string>())
  const onVoucherChanged = (d: MyVoucherDetail) => {
    if (d.status !== 'REDEEMED') {
      // Hết hạn / bị khoá trong lúc đang mở → hiện trạng thái mới (không còn QR / OTP)
      setUsing((u) => (u && u.id === d.id ? d : u))
      setMineRefresh((k) => k + 1)
      return
    }
    setUsing((u) => (u && u.id === d.id ? null : u))
    setMineRefresh((k) => k + 1)
    if (popupShown.current.has(d.id)) return
    popupShown.current.add(d.id)
    setUsedPopup(d)
  }
  // Realtime: thu ngân bấm "Xác nhận đã dùng" → máy chủ đẩy ngay sự kiện này (không phải đợi hỏi lặp)
  useSocketEvent<MyVoucherDetail>('voucher:redeemed', onVoucherChanged)
  const live = useRealtimeConnected()
  // Voucher biến khỏi tab "Còn dùng được" khi đang xem danh sách → hỏi lại xem có phải vừa được dùng không
  const onVoucherVanished = (id: string) => {
    if (popupShown.current.has(id)) return // đã báo qua realtime
    getMyVoucher(id)
      .then((d) => d.status === 'REDEEMED' && onVoucherChanged(d))
      .catch(() => {})
  }
  const [customer, setCustomer] = useState<
    { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: MyCustomer }
  >({ status: 'loading' })
  const [customerReload, setCustomerReload] = useState(0)

  const [tab, setTab] = useState<CampaignTab>('active')
  const [mode, setMode] = useState<Mode>('')
  const [page, setPage] = useState(1)
  // Tải lại danh sách + hero (sau khi nhận voucher, hoặc bấm Thử lại)
  const [dataReload, setDataReload] = useState(0)

  // Kết quả gắn với khoá tham số → khoá đổi mà kết quả chưa về = đang tải (không setState trong effect)
  const listKey = JSON.stringify([tab, mode, page, dataReload])
  const [listResult, setListResult] = useState<{ key: string; data: ListData | null; error: string | null } | null>(null)
  const list = listResult?.data ?? null
  const listLoading = listResult?.key !== listKey
  const listError = !listLoading ? (listResult?.error ?? null) : null

  const heroKey = String(dataReload)
  const [heroResult, setHeroResult] = useState<{ key: string; data: ListData | null } | null>(null)

  const [claimingId, setClaimingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [rulesOf, setRulesOf] = useState<Campaign | null>(null)
  // Idempotency-Key đang chờ theo campaign: lỗi mạng thì bấm lại dùng CÙNG key (không nhận trùng)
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

  // Hồ sơ khách (header, điểm)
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

  // Danh sách theo tab + hình thức
  useEffect(() => {
    const ctrl = new AbortController()
    listCampaigns({ tab, claimMode: mode || undefined, page, limit: PAGE_SIZE }, ctrl.signal)
      .then((r) => setListResult({ key: listKey, data: toListData(r), error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuthRef.current(err)) return
        setListResult((prev) => ({ key: listKey, data: prev?.data ?? null, error: errorMessageOf(err) }))
      })
    return () => ctrl.abort()
  }, [listKey, tab, mode, page])

  // Hero "Giờ vàng": chương trình đang mở, còn suất, sắp hết hạn nhận nhất
  useEffect(() => {
    const ctrl = new AbortController()
    listCampaigns({ tab: 'active', limit: 20 }, ctrl.signal)
      .then((r) => setHeroResult({ key: heroKey, data: toListData(r) }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuthRef.current(err)) return
        setHeroResult({ key: heroKey, data: null }) // lỗi hero: ẩn hero, danh sách vẫn báo lỗi riêng
      })
    return () => ctrl.abort()
  }, [heroKey])

  const hero = heroResult?.data?.items.find((c) => c.displayStatus === 'ACTIVE') ?? null
  const heroOffset = heroResult?.data?.serverOffsetMs ?? 0
  const pointBalance =
    customer.status === 'ready' ? customer.data.pointBalance : (list?.meta.pointBalance ?? null)

  function logout() {
    clearTokens()
    onLogout()
  }

  async function claim(c: Campaign) {
    if (claimingId) return // đang xử lý một lượt → chặn bấm thêm
    const key = pendingKeys.current.get(c.id) ?? crypto.randomUUID()
    pendingKeys.current.set(c.id, key)
    setClaimingId(c.id)
    setNotice(null)
    try {
      const result = await claimCampaign(c.id, key)
      pendingKeys.current.delete(c.id)
      setNotice({ kind: 'success', result })
      setCustomer((prev) =>
        prev.status === 'ready' ? { status: 'ready', data: { ...prev.data, pointBalance: result.pointBalance } } : prev,
      )
    } catch (err) {
      if (handleAuthRef.current(err)) return
      // Lỗi mạng: giữ key để lần bấm lại không bị nhận trùng; lỗi nghiệp vụ: bỏ key
      if (!(err instanceof ApiError && err.code === 'NETWORK_ERROR')) pendingKeys.current.delete(c.id)
      setNotice(claimErrorNotice(err, c))
    } finally {
      setClaimingId(null)
      setDataReload((k) => k + 1) // tồn kho / lượt đã nhận có thể đã đổi
    }
  }

  function changeTab(t: CampaignTab) {
    setTab(t)
    setPage(1)
  }

  function changeMode(m: Mode) {
    setMode(m)
    setPage(1)
  }

  return (
    <CustomerLayout
      page="vouchers"
      customer={customer.status === 'ready' ? customer.data : null}
      onNavigate={onNavigate}
      onLogout={logout}
    >
      {customer.status === 'loading' && (
        <div role="status" aria-label="Đang tải săn voucher" className="flex animate-pulse flex-col gap-space-lg">
          <div className="h-16 rounded-xl bg-surface-container" />
          <div className="h-80 rounded-2xl bg-surface-container" />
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
          <TopBar customer={customer.data} />

          <div role="tablist" aria-label="Săn voucher hoặc voucher của tôi" className="inline-flex self-start rounded-xl bg-surface-container-low p-1 shadow-sm">
            {(
              [
                ['hunt', 'Săn voucher', 'bolt'],
                ['mine', 'Voucher của tôi', 'confirmation_number'],
              ] as const
            ).map(([v, label, icon]) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={view === v}
                onClick={() => setView(v)}
                className={`flex cursor-pointer items-center gap-2 rounded-lg px-space-md py-2 text-body-sm-medium transition-colors ${
                  view === v ? 'bg-primary-container text-on-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                <Icon name={icon} size={18} />
                {label}
              </button>
            ))}
          </div>

          {notice && (
            <NoticeBanner
              notice={notice}
              onClose={() => setNotice(null)}
              onViewMine={() => {
                setNotice(null)
                setView('mine')
              }}
            />
          )}

          {view === 'mine' ? (
            <MyVouchers onHunt={() => setView('hunt')} onOpen={setUsing} refreshKey={mineRefresh} onVanished={onVoucherVanished} live={live} />
          ) : (
            <>
              {heroResult?.data && (
                <FlashHero
                  campaign={hero}
                  serverOffsetMs={heroOffset}
                  pointBalance={pointBalance}
                  claiming={!!hero && claimingId === hero.id}
                  busy={!!claimingId}
                  onClaim={claim}
                  onShowRules={setRulesOf}
                />
              )}

              <div className="flex flex-col items-stretch justify-between gap-space-md lg:flex-row lg:items-center">
                <div
                  role="group"
                  aria-label="Trạng thái chiến dịch"
                  className="inline-flex max-w-full self-start overflow-x-auto rounded-xl bg-surface-container-low p-1 shadow-sm"
                >
                  {TABS.map((t) => {
                    const active = t.value === tab
                    const count = list?.meta.counts[t.value]
                    return (
                      <button
                        key={t.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => changeTab(t.value)}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg px-space-md py-2 text-body-sm-medium whitespace-nowrap transition-colors ${
                          active ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
                        }`}
                      >
                        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${t.dot}`} />
                        {t.label}
                        {count !== undefined && ' '}
                        {count !== undefined && (
                          <span
                            className={`rounded-full px-1.5 text-caption ${
                              active ? 'bg-primary-container text-on-primary' : 'bg-surface-container-high text-on-surface'
                            }`}
                          >
                            {count}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
                <div role="group" aria-label="Hình thức nhận" className="flex flex-wrap items-center gap-space-xs">
                  {MODES.map((m) => (
                    <button
                      key={m.value || 'all'}
                      type="button"
                      aria-pressed={m.value === mode}
                      onClick={() => changeMode(m.value)}
                      className={`cursor-pointer rounded-lg px-space-sm py-1.5 text-body-sm shadow-sm transition-colors ${
                        m.value === mode
                          ? 'bg-primary text-on-primary'
                          : 'bg-surface-container-lowest text-on-surface-variant hover:bg-surface-container'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <CampaignGrid
                tab={tab}
                list={list}
                loading={listLoading}
                error={listError}
                pointBalance={pointBalance}
                claimingId={claimingId}
                onClaim={claim}
                onShowRules={setRulesOf}
                onRetry={() => setDataReload((k) => k + 1)}
                onPage={setPage}
              />
            </>
          )}
        </div>
      )}

      {rulesOf && <RulesModal campaign={rulesOf} onClose={() => setRulesOf(null)} />}
      {using && <VoucherUseModal v={using} onClose={() => setUsing(null)} onChanged={onVoucherChanged} live={live} />}
      {usedPopup && <VoucherUsedPopup v={usedPopup} onClose={() => setUsedPopup(null)} />}
    </CustomerLayout>
  )
}

// ===== Voucher của tôi (GET /vouchers/my, UC-47) =====
// Mỗi mã hiện rõ mức giảm + điều kiện (hoá đơn tối thiểu, giảm tối đa, khu, nhóm dịch vụ) và hạn dùng.
// Bấm 1 voucher → mở mã QR (nội dung = mã voucher) để thu ngân quét; mã đã dùng / hết hạn không hiện QR.
const MY_VOUCHER_TABS: { value: CustomerVoucherStatus; label: string }[] = [
  { value: 'AVAILABLE', label: 'Có thể dùng' },
  { value: 'REDEEMED', label: 'Đã dùng' },
  { value: 'EXPIRED', label: 'Hết hạn' },
]
const MY_VOUCHER_PAGE = 6
const CATEGORY_LABEL: Record<string, string> = { TABLE_POCKET: 'Giờ chơi Pocket', TABLE_CARAM: 'Giờ chơi Carom', DRINK: 'Đồ uống', FOOD: 'Đồ ăn', OTHER: 'Khác' }
const fmtVnd = (n: number) => `${fmtPoints(n)}đ`

// "Giảm 20.000đ" / "Giảm 10% (tối đa 50.000đ)"
function voucherDiscountText(v: NonNullable<MyVoucher['voucher']>) {
  if (v.discountType === 'PERCENT') return `Giảm ${v.discountValue}%${v.maxDiscountAmount ? ` (tối đa ${fmtVnd(v.maxDiscountAmount)})` : ''}`
  return `Giảm ${fmtVnd(v.discountValue)}`
}
// Các điều kiện dùng, mỗi điều kiện 1 dòng
function voucherConditions(v: NonNullable<MyVoucher['voucher']>) {
  const out = [v.minInvoiceAmount > 0 ? `Cho hoá đơn từ ${fmtVnd(v.minInvoiceAmount)}` : 'Áp dụng mọi hoá đơn']
  out.unshift(tableNote(v))
  if (v.applicableCategories.length) out.push(`Áp dụng cho: ${v.applicableCategories.map((c) => CATEGORY_LABEL[c] ?? c).join(', ')}`)
  if (v.stackingPolicy === 'NONE') out.push('Không dùng chung với mã khác')
  return out
}

const expiryText = (v: MyVoucher) =>
  v.status === 'REDEEMED' && v.usedAt
    ? `Đã dùng ${fmtDate(v.usedAt)}`
    : v.status === 'EXPIRED'
      ? `Hết hạn ${fmtDate(v.expiresAt)}`
      : `HSD ${fmtDate(v.expiresAt)}${v.daysLeft !== null ? ` · còn ${v.daysLeft} ngày` : ''}`

// Dự phòng khi mất kết nối realtime: hỏi lặp lúc đang hiện QR / OTP và lúc đang xem tab "Còn dùng được"
export const USE_POLL_MS = 2500
export const LIST_POLL_MS = 5000

function MyVouchers({
  onHunt,
  onOpen,
  refreshKey = 0,
  onVanished = () => {},
  live = false,
}: {
  onHunt: () => void
  onOpen: (v: MyVoucher) => void
  refreshKey?: number
  onVanished?: (id: string) => void
  live?: boolean
}) {
  const [tab, setTab] = useState<CustomerVoucherStatus>('AVAILABLE')
  const [limit, setLimit] = useState(MY_VOUCHER_PAGE)
  const [reload, setReload] = useState(0)
  const key = JSON.stringify([tab, limit, reload])
  const [result, setResult] = useState<{ key: string; items: MyVoucher[]; meta: MyVoucherListMeta | null; error: boolean } | null>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    listMyVouchers({ status: tab, limit }, ctrl.signal)
      .then(({ items, meta }) => setResult({ key, items, meta, error: false }))
      .catch(() => {
        if (!ctrl.signal.aborted) setResult((p) => ({ key, items: p?.items ?? [], meta: p?.meta ?? null, error: true }))
      })
    return () => ctrl.abort()
  }, [key, tab, limit])
  const loading = result?.key !== key
  const items = result?.items ?? []
  const counts = result?.meta?.counts

  // Làm mới "âm thầm" (không hiện khung tải): định kỳ ở tab "Còn dùng được" + khi màn cha báo có thay đổi.
  // Voucher còn dùng được mà biến mất → báo màn cha (có thể vừa được thu ngân xác nhận).
  const silentRef = useRef<() => void>(() => {})
  useEffect(() => {
    silentRef.current = () => {
      if (loading || result?.error) return
      const before = items.map((v) => v.id)
      listMyVouchers({ status: tab, limit })
        .then(({ items: next, meta }) => {
          setResult((p) => (p && p.key === key ? { key, items: next, meta, error: false } : p))
          if (tab !== 'AVAILABLE') return
          const now = new Set(next.map((v) => v.id))
          before.filter((id) => !now.has(id)).forEach(onVanished)
        })
        .catch(() => {})
    }
  })
  useEffect(() => {
    if (refreshKey) silentRef.current()
  }, [refreshKey])
  useEffect(() => {
    if (tab !== 'AVAILABLE') return
    const tick = () => {
      if (!document.hidden) silentRef.current()
    }
    // Có realtime: chỉ tải lại khi vừa nối (bù sự kiện lỡ mất) + khi mở lại app; mất realtime: hỏi lặp
    if (live) tick()
    const timer = live ? undefined : window.setInterval(tick, LIST_POLL_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [tab, live])

  return (
    <section aria-labelledby="my-vouchers-title" className="flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <h2 id="my-vouchers-title" className="flex items-center gap-2 text-headline-sm text-on-surface">
          <Icon name="confirmation_number" size={22} className="text-secondary" />
          Voucher của tôi
        </h2>
        <div role="tablist" aria-label="Trạng thái voucher" className="inline-flex rounded-lg bg-surface-container-low p-1">
          {MY_VOUCHER_TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={t.value === tab}
              onClick={() => {
                setTab(t.value)
                setLimit(MY_VOUCHER_PAGE)
              }}
              className={`cursor-pointer rounded-md px-3 py-1 text-caption font-medium transition-colors ${
                t.value === tab ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {t.label}
              {counts && <span className="ml-1 tabular-nums opacity-70">{counts[t.value]}</span>}
            </button>
          ))}
        </div>
      </div>

      {result?.error && !loading ? (
        <ErrorBanner message="Không tải được voucher của bạn." onRetry={() => setReload((k) => k + 1)} />
      ) : !result ? (
        <div role="status" aria-label="Đang tải voucher của tôi" className="grid animate-pulse gap-space-sm md:grid-cols-2 xl:grid-cols-3">
          <div className="h-36 rounded-xl bg-surface-container" />
          <div className="h-36 rounded-xl bg-surface-container" />
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl bg-surface-container-low py-8 text-center text-on-surface-variant">
          <Icon name="local_activity" size={30} className="text-outline" />
          <p className="text-body-sm">
            {tab === 'AVAILABLE' ? 'Bạn chưa có voucher nào có thể dùng.' : tab === 'REDEEMED' ? 'Bạn chưa dùng voucher nào.' : 'Không có voucher hết hạn.'}
          </p>
          {tab === 'AVAILABLE' && (
            <button type="button" onClick={onHunt} className="cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 text-body-sm-medium text-on-primary hover:bg-primary">
              Săn voucher ngay
            </button>
          )}
        </div>
      ) : (
        <>
          <ul aria-label="Danh sách voucher của tôi" aria-busy={loading || undefined} className="grid gap-space-sm md:grid-cols-2 xl:grid-cols-3">
            {items.map((v) => (
              <MyVoucherCard key={v.id} v={v} onOpen={() => onOpen(v)} />
            ))}
          </ul>
          {result.meta && items.length < result.meta.total && (
            <button
              type="button"
              disabled={loading}
              onClick={() => setLimit((l) => l + MY_VOUCHER_PAGE)}
              className="cursor-pointer self-center rounded-lg px-3 py-1.5 text-body-sm-medium text-primary hover:bg-primary-fixed/40 disabled:opacity-60"
            >
              Xem thêm ({result.meta.total - items.length})
            </button>
          )}
        </>
      )}
    </section>
  )
}

function MyVoucherCard({ v, onOpen }: { v: MyVoucher; onOpen: () => void }) {
  const t = v.voucher
  const usable = v.status === 'AVAILABLE'
  return (
    <li aria-label={t?.name ?? v.voucherCode}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={usable ? `Dùng voucher ${t?.name ?? v.voucherCode}` : `Xem voucher ${t?.name ?? v.voucherCode}`}
        className={`relative flex h-full w-full cursor-pointer overflow-hidden rounded-xl border border-outline-variant/50 bg-surface-container-low text-left transition hover:-translate-y-0.5 hover:shadow-md ${usable ? '' : 'opacity-70 grayscale-[40%]'}`}
      >
      {/* Cuống vé: mức giảm */}
      <div className="flex w-24 shrink-0 flex-col items-center justify-center gap-1 bg-gradient-to-b from-primary-container to-primary px-2 py-3 text-center text-on-primary">
        <Icon name={t?.discountType === 'PERCENT' ? 'percent' : 'payments'} size={20} />
        <span className="text-body-semibold leading-tight">
          {t ? (t.discountType === 'PERCENT' ? `-${t.discountValue}%` : `-${fmtPoints(t.discountValue / 1000)}K`) : '—'}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
        <span className="block truncate text-body-sm-medium font-semibold text-on-surface">{t?.name ?? 'Voucher'}</span>
        {t && <span className="block text-body-sm text-primary">{voucherDiscountText(t)}</span>}
        {t && (
          <ul className="space-y-0.5 text-caption text-on-surface-variant">
            {voucherConditions(t).map((c) => (
              <li key={c} className="flex items-start gap-1">
                <Icon name="check" size={14} className="mt-px shrink-0 text-secondary" />
                {c}
              </li>
            ))}
          </ul>
        )}
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-outline-variant/70 pt-2">
          <span className="font-mono text-body-sm font-semibold tracking-wider text-on-surface" title="Đưa mã này cho thu ngân khi thanh toán">
            {v.voucherCode}
          </span>
          <span className={`text-caption ${v.expiringSoon ? 'font-semibold text-error' : 'text-on-surface-variant'}`}>
            {expiryText(v)}
          </span>
        </div>
        {usable && (
          <span className="flex items-center gap-1 text-caption font-semibold text-primary">
            <Icon name="qr_code_2" size={16} /> Bấm để hiện mã QR cho thu ngân
          </span>
        )}
      </div>
      </button>
    </li>
  )
}

// Mã OTP 6 số của voucher: tự lấy khi mở hộp, đếm ngược, hết hạn → "Lấy mã mới".
function VoucherOtpBox({ id }: { id: string }) {
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<{ key: number; data: VoucherOtp | null; error: string | null } | null>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    issueVoucherOtp(id, ctrl.signal)
      .then((data) => setResult({ key: reload, data, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        const code = err instanceof ApiError ? err.code : ''
        setResult({ key: reload, data: null, error: code === 'INVALID_STATE' ? 'Voucher không còn dùng được.' : (ERROR_MESSAGES[code] ?? DEFAULT_ERROR) })
      })
    return () => ctrl.abort()
  }, [id, reload])
  const loading = result?.key !== reload
  const now = useNow(!!result?.data && !loading)
  // now có thể "cũ" vài trăm ms lúc vừa nhận OTP → kẹp tối đa ttlSeconds
  const left = result?.data ? Math.min(result.data.ttlSeconds, Math.max(0, Math.ceil((new Date(result.data.expiresAt).getTime() - now) / 1000))) : 0
  const expired = !!result?.data && left <= 0

  return (
    <div className="flex w-full flex-col items-center gap-1 rounded-xl bg-primary-fixed/30 px-3 py-3" data-testid="voucher-otp">
      <p className="text-caption font-semibold tracking-wider text-on-surface-variant uppercase">Mã OTP</p>
      {loading ? (
        <p role="status" className="h-10 w-48 animate-pulse rounded-lg bg-surface-container" aria-label="Đang lấy mã OTP" />
      ) : result?.error ? (
        <p role="alert" className="text-body-sm text-error">{result.error}</p>
      ) : result?.data && !expired ? (
        <>
          <p className="font-mono text-[2.25rem] leading-none font-bold tracking-[0.35em] text-primary tabular-nums" aria-label={`Mã OTP ${result.data.otp}`}>
            {result.data.otp}
          </p>
          <p className="text-caption text-on-surface-variant" role="timer">
            Hết hạn sau {String(Math.floor(left / 60)).padStart(2, '0')}:{String(left % 60).padStart(2, '0')}
          </p>
        </>
      ) : (
        <p className="text-body-sm text-on-surface-variant">Mã OTP đã hết hạn.</p>
      )}
      {!loading && (result?.error || expired || result?.data) && (
        <button type="button" onClick={() => setReload((k) => k + 1)} className="mt-1 flex cursor-pointer items-center gap-1 text-caption font-semibold text-primary hover:underline">
          <Icon name="refresh" size={14} /> Lấy mã mới
        </button>
      )}
    </div>
  )
}

// Màn dùng voucher: QR (mã voucher) + OTP 6 số + mã chữ để thu ngân quét / nhập. Mã đã dùng / hết hạn → không còn QR / OTP.
function VoucherUseModal({
  v,
  onClose,
  onChanged,
  live = false,
}: {
  v: MyVoucher
  onClose: () => void
  onChanged: (d: MyVoucherDetail) => void
  live?: boolean
}) {
  const t = v.voucher
  const usable = v.status === 'AVAILABLE'
  // Đang hiện QR / OTP: realtime báo ngay khi thu ngân xác nhận (VoucherHunt nghe 'voucher:redeemed').
  // Mất realtime → hỏi lặp trạng thái; vừa nối lại / mở lại app → hỏi 1 lần (bù sự kiện lỡ mất)
  const onChangedRef = useRef(onChanged)
  useEffect(() => {
    onChangedRef.current = onChanged
  })
  // Chỉ hỏi bù khi realtime vừa NỐI LẠI trong lúc đang mở (lúc mở hộp dữ liệu vừa tải xong, không cần hỏi)
  const wasLive = useRef(live)
  useEffect(() => {
    if (!usable) return
    let stopped = false
    const ctrl = new AbortController()
    const check = () => {
      if (stopped || document.hidden) return
      getMyVoucher(v.id, ctrl.signal)
        .then((d) => {
          if (!stopped && d.status !== 'AVAILABLE') onChangedRef.current(d)
        })
        .catch(() => {})
    }
    if (live && !wasLive.current) check()
    wasLive.current = live
    const timer = live ? undefined : window.setInterval(check, USE_POLL_MS)
    document.addEventListener('visibilitychange', check)
    return () => {
      stopped = true
      ctrl.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [usable, v.id, live])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-space-md sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Dùng voucher"
        onClick={(e) => e.stopPropagation()}
        className="animate-fade-up flex max-h-[90vh] w-full max-w-sm flex-col items-center gap-space-sm overflow-y-auto rounded-2xl bg-surface-container-lowest p-space-lg text-center shadow-2xl"
      >
        <div className="flex w-full items-start justify-between gap-2">
          <div className="min-w-0 text-left">
            <p className="text-caption font-semibold tracking-wider text-secondary uppercase">{VOUCHER_STATUS_LABEL[v.status]}</p>
            <h3 className="text-headline-sm text-on-surface">{t?.name ?? 'Voucher'}</h3>
            {t && <p className="text-body-sm text-primary">{voucherDiscountText(t)}</p>}
          </div>
          <button type="button" aria-label="Đóng" onClick={onClose} className="cursor-pointer rounded-full p-1 text-on-surface-variant hover:bg-surface-container">
            <Icon name="close" size={22} />
          </button>
        </div>

        {usable ? (
          <>
            <div className="rounded-2xl bg-white p-3 shadow-inner ring-1 ring-outline-variant/40" data-testid="voucher-qr">
              <QRCodeSVG value={v.voucherCode} size={208} level="M" marginSize={1} />
            </div>
            <p className="text-caption text-on-surface-variant">Đưa mã QR này cho thu ngân quét khi thanh toán</p>
            <VoucherOtpBox id={v.id} />
            <p className="text-caption text-on-surface-variant">
              Không quét được? Đọc mã OTP cho thu ngân. Mã voucher:{' '}
              <span className="font-mono font-semibold text-on-surface" aria-label={`Mã voucher ${v.voucherCode}`}>
                {v.voucherCode}
              </span>
            </p>
          </>
        ) : (
          <div className="flex w-full flex-col items-center gap-2 rounded-xl bg-surface-container-low px-3 py-6 text-on-surface-variant">
            <Icon name={v.status === 'REDEEMED' ? 'task_alt' : 'event_busy'} size={36} className="text-outline" />
            <p className="text-body-sm-medium">{v.status === 'REDEEMED' ? 'Mã đã được sử dụng, không còn hiệu lực.' : 'Mã không còn hiệu lực.'}</p>
            <p className="font-mono text-body-sm line-through">{v.voucherCode}</p>
          </div>
        )}

        {t && (
          <ul className="w-full space-y-1 rounded-xl bg-surface-container-low p-3 text-left text-caption text-on-surface-variant">
            {voucherConditions(t).map((c) => (
              <li key={c} className="flex items-start gap-1">
                <Icon name="check" size={14} className="mt-px shrink-0 text-secondary" />
                {c}
              </li>
            ))}
            <li className={`flex items-start gap-1 ${v.expiringSoon ? 'font-semibold text-error' : ''}`}>
              <Icon name="schedule" size={14} className="mt-px shrink-0" />
              {expiryText(v)}
            </li>
          </ul>
        )}
      </div>
    </div>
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

function TopBar({ customer }: { customer: MyCustomer }) {
  return (
    <div className="flex flex-col justify-between gap-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm md:flex-row md:items-center">
      <div>
        <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-space-xs text-body-sm text-on-surface-variant">
          <Icon name="home" size={18} />
          <span>Trang chủ</span>
          <span className="text-outline-variant">/</span>
          <span>Loyalty &amp; Ưu đãi</span>
          <span className="text-outline-variant">/</span>
          <span aria-current="page" className="text-body-sm-medium text-on-surface">
            Săn Voucher &amp; Giờ Vàng
          </span>
        </nav>
        <h1 className="mt-1 text-headline-xl-mobile tracking-tight text-on-surface sm:text-headline-lg">
          Săn Voucher &amp; Giờ Vàng Ưu Đãi
        </h1>
      </div>
      <div className="flex items-center gap-space-sm self-start rounded-full bg-surface-container-low px-space-md py-1.5 md:self-auto">
        <span className="text-body-sm-medium text-on-surface">{customer.fullName}</span>
        <span aria-hidden="true" className="h-1 w-1 rounded-full bg-outline-variant" />
        <span className="rounded bg-secondary-fixed px-2 py-0.5 text-caption font-bold text-on-secondary-fixed">
          {tierLabel(customer.customerTier)}
        </span>
        <span aria-hidden="true" className="h-1 w-1 rounded-full bg-outline-variant" />
        <span data-testid="hunt-points" className="flex items-center gap-1 text-body-semibold text-secondary">
          <Icon name="stars" size={16} filled />
          {fmtPoints(customer.pointBalance)} điểm
        </span>
      </div>
    </div>
  )
}

function NoticeBanner({ notice, onClose, onViewMine }: { notice: Exclude<Notice, null>; onClose: () => void; onViewMine: () => void }) {
  if (notice.kind === 'success') {
    const { result } = notice
    return (
      <div
        role="status"
        className="flex items-start gap-space-sm rounded-xl border-l-4 border-primary-container bg-surface-container-lowest p-space-md shadow-xl"
      >
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-container text-on-primary shadow-sm">
          <Icon name="check_circle" size={20} filled />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-body-semibold text-primary-container">Săn voucher thành công!</p>
          <p className="mt-0.5 text-body-sm text-on-surface-variant">
            Mã <span className="font-mono font-semibold text-on-surface">#{result.customerVoucher.voucherCode}</span> (
            {result.customerVoucher.voucher.name}) đã lưu vào Ví
            {result.pointsUsed > 0 ? ` (−${fmtPoints(result.pointsUsed)} điểm)` : ''}. Hạn dùng đến{' '}
            {fmtDate(result.customerVoucher.expiresAt)}.
          </p>
          <button
            type="button"
            onClick={onViewMine}
            className="mt-space-sm flex cursor-pointer items-center gap-1 text-body-sm-medium text-primary hover:underline"
          >
            Xem trong Voucher của tôi <Icon name="arrow_forward" size={16} />
          </button>
        </div>
        <CloseButton onClick={onClose} />
      </div>
    )
  }
  const warning = notice.kind === 'warning'
  return (
    <div
      role="alert"
      className={`flex items-center justify-between gap-space-sm rounded-xl p-space-md shadow-sm ${
        warning ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-error-container text-on-error-container'
      }`}
    >
      <div className="flex items-center gap-space-sm">
        <Icon name={warning ? 'warning' : 'error'} size={24} className={warning ? 'text-secondary' : 'text-error'} />
        <span className="text-body-sm-medium">{notice.message}</span>
      </div>
      <CloseButton onClick={onClose} />
    </div>
  )
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Đóng thông báo"
      onClick={onClick}
      className="flex shrink-0 cursor-pointer items-center rounded-lg p-1 text-outline hover:text-on-surface"
    >
      <Icon name="close" size={18} />
    </button>
  )
}

// Thanh tồn kho "Còn X/Y suất – Còn Z%"
function StockBar({ c, dark = false }: { c: Campaign; dark?: boolean }) {
  if (c.totalQuantity <= 0) return null
  const leftPct = Math.round((c.remainingQuantity / c.totalQuantity) * 100)
  const claimedPct = 100 - leftPct
  return (
    <div className="flex flex-col gap-1">
      <div className={`flex justify-between text-caption ${dark ? 'text-surface-container-high' : 'text-on-surface-variant'}`}>
        <span>
          Còn lại:{' '}
          <strong className={dark ? 'text-white' : 'font-bold text-primary'}>
            {fmtPoints(c.remainingQuantity)}/{fmtPoints(c.totalQuantity)} suất
          </strong>
        </span>
        <span className={dark ? 'text-secondary-fixed' : leftPct <= 25 ? 'font-medium text-error' : ''}>Còn {leftPct}%</span>
      </div>
      <div
        role="progressbar"
        aria-label="Tỷ lệ đã nhận"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={claimedPct}
        className={`h-2 w-full overflow-hidden rounded-full ${dark ? 'bg-white/10' : 'bg-surface-container'}`}
      >
        <div
          className={`h-full rounded-full ${
            dark
              ? 'bg-gradient-to-r from-secondary-container to-secondary-fixed-dim'
              : c.remainingQuantity <= 0
                ? 'bg-error' // hết suất: thanh đỏ như Stitch
                : c.claimMode === 'POINTS'
                  ? 'bg-secondary-container'
                  : 'bg-primary-container'
          }`}
          style={{ width: `${claimedPct}%` }}
        />
      </div>
    </div>
  )
}

// Nút chính của một chương trình: nhận / đổi / lý do không nhận được
function claimButtonState(c: Campaign, pointBalance: number | null) {
  if (c.displayStatus === 'ENDED') return { label: 'Chiến dịch đã khép lại', disabled: true }
  if (c.displayStatus === 'UPCOMING') return { label: `Mở lúc ${fmtDateTimeShort(c.claimStartAt)}`, disabled: true }
  if (c.displayStatus === 'SOLD_OUT') return { label: 'Hết suất nhận', disabled: true }
  if (c.myClaimedCount >= c.maxClaimsPerCustomer) return { label: 'Bạn đã nhận đủ lượt', disabled: true }
  if (c.claimMode === 'FREE') return { label: 'Nhận ngay (Miễn phí)', disabled: false }
  const wallet = pointBalance === null ? '' : ` (Ví còn ${fmtPoints(pointBalance)} điểm)`
  if (pointBalance !== null && pointBalance < c.pointsRequired) {
    return { label: `Cần ${fmtPoints(c.pointsRequired)} điểm${wallet}`, disabled: true }
  }
  return { label: `Đổi ${fmtPoints(c.pointsRequired)} điểm${wallet}`, disabled: false }
}

function FlashHero({
  campaign,
  serverOffsetMs,
  pointBalance,
  claiming,
  busy,
  onClaim,
  onShowRules,
}: {
  campaign: Campaign | null
  serverOffsetMs: number
  pointBalance: number | null
  claiming: boolean
  busy: boolean
  onClaim: (c: Campaign) => void
  onShowRules: (c: Campaign) => void
}) {
  const now = useNow(!!campaign) + serverOffsetMs
  const btn = campaign ? claimButtonState(campaign, pointBalance) : null

  return (
    <section
      aria-label="Khung giờ vàng"
      className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-primary-container via-[#7f1d1d] to-tertiary cust-flow p-space-lg text-on-primary shadow-xl lg:p-space-xl"
    >
      <div className="pointer-events-none absolute -top-24 -right-24 h-96 w-96 rounded-full bg-secondary-container/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 -left-24 h-96 w-96 rounded-full bg-primary-fixed/10 blur-3xl" />

      {!campaign || !btn ? (
        <div className="relative z-10 flex flex-col items-center gap-space-sm py-space-lg text-center">
          <Icon name="bolt" size={32} className="text-secondary-fixed" />
          <h2 className="text-headline-lg">Chưa có khung giờ vàng nào đang mở</h2>
          <p className="max-w-md text-body-regular text-surface-container-high">
            Xem tab "Sắp mở" để biết đợt săn voucher tiếp theo.
          </p>
        </div>
      ) : (
        <div className="relative z-10 grid grid-cols-1 items-center gap-space-xl lg:grid-cols-12">
          <div className="flex flex-col gap-space-md lg:col-span-7">
            <span className="inline-flex items-center gap-2 self-start rounded-full bg-secondary-container/90 px-space-sm py-1 text-label-badge font-bold tracking-wider text-on-secondary-container uppercase shadow-sm">
              <Icon name="bolt" size={18} filled />
              Khung giờ vàng đang mở
            </span>
            <h2 className="text-headline-xl-mobile leading-tight font-bold tracking-tight text-white sm:text-headline-xl">
              {campaign.name}
            </h2>
            {campaign.description && (
              <p className="max-w-xl text-body-regular text-surface-container-high">{campaign.description}</p>
            )}
            <div className="max-w-md rounded-xl bg-black/20 p-space-sm backdrop-blur-sm">
              <StockBar c={campaign} dark />
            </div>
            <div className="flex flex-wrap items-center gap-space-sm pt-space-xs">
              <button
                type="button"
                disabled={btn.disabled || busy}
                aria-busy={claiming || undefined}
                onClick={() => onClaim(campaign)}
                className="flex cursor-pointer items-center gap-2 rounded-xl bg-secondary-container px-space-lg py-3 text-body-semibold text-on-secondary-container shadow-lg transition-all hover:bg-secondary-fixed active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Icon name="bolt" size={20} filled />
                {claiming ? 'Đang xử lý...' : btn.label}
              </button>
              <button
                type="button"
                onClick={() => onShowRules(campaign)}
                className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/10 px-space-md py-3 text-body-sm-medium text-white backdrop-blur-md transition-colors hover:bg-white/20"
              >
                <Icon name="info" size={18} />
                Xem thể lệ &amp; điều kiện
              </button>
            </div>
          </div>

          <div className="flex flex-col items-center lg:col-span-5 lg:items-end">
            <div className="flex w-full max-w-sm flex-col gap-space-md rounded-2xl bg-white/10 p-space-lg shadow-2xl backdrop-blur-xl">
              <div className="flex items-center gap-1.5">
                <Icon name="timer" size={18} className="text-secondary-fixed" />
                <span className="text-body-sm-medium text-white">Kết thúc đợt nhận sau</span>
              </div>
              <div role="timer" aria-label="Đếm ngược kết thúc đợt nhận" className="grid grid-cols-4 gap-2 text-center">
                {splitDuration(new Date(campaign.claimEndAt).getTime() - now).map((p) => (
                  <div key={p.label} className="flex flex-col items-center justify-center rounded-xl bg-black/30 p-space-sm backdrop-blur-md">
                    <span className="text-kpi-number leading-none text-white">{p.value}</span>
                    <span className="mt-1 text-caption text-surface-container-high uppercase">{p.label}</span>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-center gap-1 text-center text-caption text-surface-container-high">
                <Icon name="schedule" size={14} />
                Theo giờ hệ thống server CLB Điểm Hẹn (GMT+7)
              </div>
              <div className="flex items-center gap-2 rounded-lg bg-secondary-container/20 p-2.5 text-caption text-secondary-fixed">
                <Icon name="verified_user" size={16} />
                Mỗi tài khoản nhận tối đa {pad2(campaign.maxClaimsPerCustomer)} mã của chương trình này
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

const EMPTY_TEXT: Record<CampaignTab, string> = {
  active: 'Hiện chưa có chiến dịch nào đang mở.',
  upcoming: 'Chưa có chiến dịch nào sắp mở.',
  ended: 'Chưa có chiến dịch nào đã kết thúc.',
}

function CampaignGrid({
  tab,
  list,
  loading,
  error,
  pointBalance,
  claimingId,
  onClaim,
  onShowRules,
  onRetry,
  onPage,
}: {
  tab: CampaignTab
  list: ListData | null
  loading: boolean
  error: string | null
  pointBalance: number | null
  claimingId: string | null
  onClaim: (c: Campaign) => void
  onShowRules: (c: Campaign) => void
  onRetry: () => void
  onPage: (p: number) => void
}) {
  if (error) return <ErrorBanner message={error} onRetry={onRetry} />
  if (!list) {
    return (
      <div role="status" aria-label="Đang tải chiến dịch" className="grid animate-pulse grid-cols-1 gap-space-lg md:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-96 rounded-2xl bg-surface-container" />
        ))}
      </div>
    )
  }
  const { items, meta } = list
  const totalPages = Math.max(1, Math.ceil(meta.total / meta.limit))

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-space-xs rounded-2xl bg-surface-container-lowest py-14 text-center text-on-surface-variant shadow-sm">
        <Icon name="confirmation_number" size={32} className="text-outline" />
        <p className="text-body-sm-medium">{EMPTY_TEXT[tab]}</p>
      </div>
    )
  }

  return (
    <>
      <ul
        aria-label="Danh sách chiến dịch"
        aria-busy={loading || undefined}
        className={`stagger grid grid-cols-1 gap-space-lg transition-opacity md:grid-cols-2 lg:grid-cols-3 ${loading ? 'opacity-60' : ''}`}
      >
        {items.map((c) => (
          <CampaignCard
            key={c.id}
            c={c}
            pointBalance={pointBalance}
            claiming={claimingId === c.id}
            busy={!!claimingId}
            onClaim={onClaim}
            onShowRules={onShowRules}
          />
        ))}
      </ul>
      {totalPages > 1 && (
        <nav aria-label="Phân trang" className="flex items-center justify-center gap-space-sm text-body-sm text-on-surface-variant">
          <button
            type="button"
            disabled={meta.page <= 1}
            onClick={() => onPage(meta.page - 1)}
            className="cursor-pointer rounded-lg bg-surface-container-low px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Trang trước
          </button>
          <span>
            Trang {meta.page}/{totalPages}
          </span>
          <button
            type="button"
            disabled={meta.page >= totalPages}
            onClick={() => onPage(meta.page + 1)}
            className="cursor-pointer rounded-lg bg-surface-container-low px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Trang sau
          </button>
        </nav>
      )}
    </>
  )
}

const STATUS_BADGE: Record<Campaign['displayStatus'], { text: string; icon: string; cls: string }> = {
  ACTIVE: { text: 'ĐANG MỞ', icon: 'bolt', cls: 'bg-primary-container text-on-primary' },
  UPCOMING: { text: 'SẮP MỞ', icon: 'schedule', cls: 'bg-secondary-fixed text-on-secondary-fixed' },
  SOLD_OUT: { text: 'ĐÃ HẾT LƯỢT', icon: 'block', cls: 'bg-error text-on-error' },
  ENDED: { text: 'ĐÃ KẾT THÚC', icon: 'event_busy', cls: 'bg-surface-dim text-on-surface' },
}

function CampaignCard({
  c,
  pointBalance,
  claiming,
  busy,
  onClaim,
  onShowRules,
}: {
  c: Campaign
  pointBalance: number | null
  claiming: boolean
  busy: boolean
  onClaim: (c: Campaign) => void
  onShowRules: (c: Campaign) => void
}) {
  const closed = c.displayStatus === 'SOLD_OUT' || c.displayStatus === 'ENDED'
  const badge = STATUS_BADGE[c.displayStatus]
  const btn = claimButtonState(c, pointBalance)
  const primary =
    c.claimMode === 'POINTS'
      ? 'bg-secondary-container font-bold text-on-secondary-container hover:bg-secondary-fixed-dim'
      : 'bg-primary-container text-on-primary hover:bg-primary'

  return (
    <li
      aria-label={c.name}
      className={`card-hover flex flex-col overflow-hidden rounded-2xl bg-surface-container-lowest shadow-md ${
        closed ? 'opacity-80' : ''
      }`}
    >
      <div className="relative h-48 w-full overflow-hidden bg-surface-container">
        {c.bannerUrl ? (
          <div
            className={`h-full w-full bg-cover bg-center ${closed ? 'grayscale' : ''}`}
            style={{ backgroundImage: `url(${JSON.stringify(c.bannerUrl)})` }}
          />
        ) : (
          <div
            className={`flex h-full w-full items-center justify-center bg-gradient-to-br from-primary-container to-tertiary text-on-primary/40 ${closed ? 'grayscale' : ''}`}
          >
            <Icon name={c.claimMode === 'POINTS' ? 'stars' : 'card_giftcard'} size={64} />
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/20" />
        {closed ? (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50">
            <span className={`rounded-xl px-4 py-2 text-headline-sm font-bold tracking-wide shadow-2xl ${badge.cls}`}>{badge.text}</span>
          </div>
        ) : (
          <div className="absolute top-3 left-3 flex flex-wrap gap-1.5">
            <span className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-label-badge shadow-sm ${badge.cls}`}>
              <Icon name={badge.icon} size={14} /> {badge.text}
            </span>
            <span
              className={`rounded-full px-2.5 py-1 text-label-badge font-bold shadow-sm ${
                c.claimMode === 'FREE' ? 'bg-secondary-container text-on-secondary-container' : 'bg-secondary-fixed text-on-secondary-fixed'
              }`}
            >
              {c.claimMode === 'FREE' ? 'MIỄN PHÍ' : `ĐỔI ${fmtPoints(c.pointsRequired)} ĐIỂM`}
            </span>
          </div>
        )}
        {c.displayStatus === 'UPCOMING' && (
          <div className="absolute right-3 bottom-3 left-3 flex items-center justify-between text-caption text-white">
            <span className="flex items-center gap-1 text-secondary-fixed">
              <Icon name="event" size={15} /> Mở lúc {fmtDateTimeShort(c.claimStartAt)}
            </span>
            {c.totalQuantity > 0 && <span>Dự kiến: {fmtPoints(c.totalQuantity)} suất</span>}
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-space-sm p-space-md">
        <h2
          className={`text-headline-sm leading-snug font-bold ${closed ? 'text-on-surface-variant' : 'text-on-surface'} ${
            c.displayStatus === 'SOLD_OUT' ? 'line-through' : ''
          }`}
        >
          {c.name}
        </h2>
        {c.description && <p className="text-body-sm text-on-surface-variant">{c.description}</p>}
        {c.voucher && (
          <p className="flex items-start gap-1 text-caption font-semibold text-on-surface">
            <Icon name="info" size={14} className="mt-px shrink-0 text-secondary" />
            {tableNote(c.voucher)}
          </p>
        )}

        <div className="mt-auto pt-space-xs">
          {c.displayStatus === 'ENDED' ? (
            <p className="rounded-xl bg-surface-container-low p-space-sm text-center text-caption text-on-surface-variant">
              Chương trình đã khép lại vào ngày {fmtDate(c.claimEndAt)}
            </p>
          ) : c.displayStatus === 'UPCOMING' ? (
            <p className="flex items-center justify-between rounded-xl bg-surface-container-low p-space-sm text-caption text-on-surface-variant">
              <span>{c.claimMode === 'FREE' ? 'Miễn phí 100%' : `Đổi bằng: ${fmtPoints(c.pointsRequired)} điểm`}</span>
              <span>Tối đa {pad2(c.maxClaimsPerCustomer)} mã/khách</span>
            </p>
          ) : (
            <StockBar c={c} />
          )}
        </div>

        <div className={`mt-space-sm grid gap-space-xs ${c.displayStatus === 'UPCOMING' ? 'grid-cols-2' : 'grid-cols-1'}`}>
          <button
            type="button"
            disabled={btn.disabled || busy}
            aria-busy={claiming || undefined}
            onClick={() => onClaim(c)}
            className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl py-2.5 text-body-sm-medium shadow-sm transition-all disabled:cursor-not-allowed disabled:bg-surface-container disabled:font-normal disabled:text-on-surface-variant/70 disabled:shadow-none ${primary}`}
          >
            {!btn.disabled && <Icon name={c.claimMode === 'POINTS' ? 'stars' : 'card_giftcard'} size={18} />}
            {claiming ? 'Đang xử lý...' : btn.label}
          </button>
          {c.displayStatus === 'UPCOMING' && (
            <button
              type="button"
              {...COMING_SOON}
              className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-surface-container-high py-2.5 text-body-sm-medium text-on-surface transition-all hover:bg-secondary-fixed"
            >
              <Icon name="notification_add" size={18} />
              Nhắc tôi
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => onShowRules(c)}
          className="cursor-pointer self-start text-caption text-primary hover:underline"
        >
          Xem thể lệ
        </button>
      </div>
    </li>
  )
}

// Thể lệ: chỉ dữ liệu thật của chương trình
function RulesModal({ campaign: c, onClose }: { campaign: Campaign; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const rows: [string, string][] = [
    ['Hình thức', c.claimMode === 'FREE' ? 'Nhận miễn phí' : `Đổi ${fmtPoints(c.pointsRequired)} điểm thưởng`],
    ['Thời gian nhận', `${fmtDateTimeShort(c.claimStartAt)} – ${fmtDateTimeShort(c.claimEndAt)}`],
    ['Giới hạn', `Tối đa ${pad2(c.maxClaimsPerCustomer)} mã mỗi khách`],
  ]
  if (c.voucher) rows.push(['Loại bàn', tableNote(c.voucher)])
  if (c.totalQuantity > 0) rows.push(['Số suất', `${fmtPoints(c.totalQuantity)} suất`])

  return (
    <div className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="campaign-rules-title"
        onClick={(e) => e.stopPropagation()}
        className="animate-dialog-in w-full max-w-lg rounded-2xl bg-surface-container-lowest p-space-lg shadow-xl"
      >
        <div className="mb-space-sm flex items-start justify-between gap-space-sm">
          <h2 id="campaign-rules-title" className="text-headline-sm text-on-surface">
            Thể lệ: {c.name}
          </h2>
          <button
            type="button"
            aria-label="Đóng"
            onClick={onClose}
            className="flex cursor-pointer items-center rounded-lg p-1.5 text-outline hover:bg-surface-container hover:text-on-surface"
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        {c.description && <p className="mb-space-md text-body-sm text-on-surface-variant">{c.description}</p>}
        <dl className="flex flex-col gap-space-xs rounded-xl bg-surface-container-low p-space-md text-body-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-space-md">
              <dt className="text-on-surface-variant">{k}</dt>
              <dd className="text-right text-body-sm-medium text-on-surface">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-space-md flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-xl bg-primary px-space-md py-2 text-body-sm-medium font-semibold text-on-primary hover:bg-primary-container"
          >
            Đã hiểu
          </button>
        </div>
      </div>
    </div>
  )
}

// Popup "Dùng voucher thành công": hiện ngay khi thu ngân quét QR / nhập OTP và bấm xác nhận
function VoucherUsedPopup({ v, onClose }: { v: MyVoucherDetail; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const name = v.voucher?.name ?? 'Voucher'
  return (
    <div className="animate-backdrop-in fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-space-md backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="voucher-used-title"
        onClick={(e) => e.stopPropagation()}
        className="animate-dialog-in flex w-full max-w-sm flex-col items-center gap-space-sm rounded-2xl bg-surface-container-lowest p-space-lg text-center shadow-2xl"
      >
        <span className="flex h-16 w-16 animate-pulse items-center justify-center rounded-full bg-primary-container/25 text-primary">
          <Icon name="check_circle" size={44} filled />
        </span>
        <h3 id="voucher-used-title" className="text-headline-sm text-on-surface">
          Dùng voucher thành công!
        </h3>
        <p className="text-body-sm text-on-surface-variant">
          Thu ngân đã xác nhận voucher <strong className="text-on-surface">{name}</strong>.
        </p>
        {v.usedDiscountAmount ? (
          <p className="rounded-xl bg-surface-container-low px-space-md py-2 text-body-regular text-on-surface">
            Bạn được giảm <strong className="text-primary">{fmtPoints(v.usedDiscountAmount)}đ</strong>
          </p>
        ) : null}
        <p className="font-mono text-caption text-on-surface-variant line-through">{v.voucherCode}</p>
        <p className="text-caption text-on-surface-variant">Mã đã hết hiệu lực và được chuyển sang tab "Đã dùng".</p>
        <button
          type="button"
          onClick={onClose}
          className="mt-space-xs w-full cursor-pointer rounded-lg bg-primary-container py-2.5 text-body-sm-medium text-on-primary hover:bg-primary"
        >
          Tuyệt vời
        </button>
      </div>
    </div>
  )
}
