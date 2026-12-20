import { useEffect, useRef, useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getMyPointSummary, listMyPointTransactions } from '../../api/me'
import type { PointSummary, PointTransaction, PointTransactionsMeta } from '../../api/me'
import { Icon } from '../../components/Icon'
import CustomerLayout from './CustomerLayout'
import type { CustomerPage } from './CustomerLayout'
import {
  COMING_SOON,
  DEFAULT_ERROR,
  ERROR_MESSAGES,
  fmtDate,
  fmtPoints,
  fmtSigned,
  fmtTime,
  tierLabel,
  txMeta,
  vnDateKey,
} from './format'

// Màn "Ví Điểm & Lịch Sử Tích Lũy - Điểm Hẹn CRM" (Stitch e971be64a1e5480f8f7cb7efbafafc8c), M10 / UC-29, UC-16.
// Chỉ hiện dữ liệu thật từ API. Khối chưa có dữ liệu (điểm sắp hết hạn, quy đổi ra tiền, tỷ lệ tích điểm,
// quy chế) để trống; nút của chức năng chưa làm gắn "Sắp ra mắt".

const PAGE_SIZE = 10
const SEARCH_DEBOUNCE_MS = 300

type Direction = 'all' | 'plus' | 'minus'

type SummaryState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: PointSummary }

type ListData = { items: PointTransaction[]; meta: PointTransactionsMeta }

type Props = {
  onLogout: () => void
  onNavigate: (page: CustomerPage) => void
}

// 12 tháng gần nhất (giờ VN), mới → cũ: [{ value: '2026-11', label: 'Tháng 11/2026' }, ...]
function recentMonths(todayKey: string) {
  const [y, m] = todayKey.split('-').map(Number)
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1))
    const yy = d.getUTCFullYear()
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
    return { value: `${yy}-${mm}`, label: `Tháng ${mm}/${yy}` }
  })
}

// Nhóm giao dịch (đã sắp mới → cũ) theo ngày giờ VN, giữ thứ tự
function groupByDay(items: PointTransaction[]) {
  const groups: { key: string; items: PointTransaction[] }[] = []
  for (const t of items) {
    const key = vnDateKey(t.createdAt)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.items.push(t)
    else groups.push({ key, items: [t] })
  }
  return groups
}

// Dãy số trang rút gọn: 1 … 4 5 6 … 10
function pageList(current: number, total: number): (number | '…')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages = new Set([1, total, current - 1, current, current + 1].filter((p) => p >= 1 && p <= total))
  const sorted = [...pages].sort((a, b) => a - b)
  const out: (number | '…')[] = []
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push('…')
    out.push(p)
  })
  return out
}

export default function PointWallet({ onLogout, onNavigate }: Props) {
  // Mốc "hôm nay" theo giờ VN, tính 1 lần khi mở màn
  const [todayKey] = useState(() => vnDateKey(new Date()))
  const [monthOptions] = useState(() => recentMonths(todayKey))

  const [summary, setSummary] = useState<SummaryState>({ status: 'loading' })
  const [summaryReload, setSummaryReload] = useState(0)
  const [qrOpen, setQrOpen] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)

  // Bộ lọc danh sách
  const [direction, setDirection] = useState<Direction>('all')
  const [month, setMonth] = useState('') // '' = tất cả các tháng
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('') // từ khoá đã debounce
  const [page, setPage] = useState(1)

  // Kết quả lần tải gần nhất, gắn với khoá bộ lọc đã dùng. Khoá hiện tại khác khoá kết quả → đang tải
  // (giữ danh sách cũ, làm mờ) thay vì setState "loading" trong effect.
  const [listReload, setListReload] = useState(0)
  const listKey = JSON.stringify([page, direction, month, q, listReload])
  const [listResult, setListResult] = useState<{ key: string; data: ListData | null; error: string | null } | null>(null)
  const list = listResult?.data ?? null
  const listLoading = listResult?.key !== listKey
  const listError = !listLoading ? (listResult?.error ?? null) : null

  // Giữ onLogout mới nhất mà không làm effect tải lại khi App re-render
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })

  // Lỗi → thông báo; hết phiên → xoá token, về đăng nhập (trả null)
  function errorMessage(err: unknown): string | null {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return null
    }
    const code = err instanceof ApiError ? err.code : ''
    return ERROR_MESSAGES[code] ?? DEFAULT_ERROR
  }
  const errorMessageRef = useRef(errorMessage)
  useEffect(() => {
    errorMessageRef.current = errorMessage
  })

  // Tổng quan ví (số dư + biểu đồ năm hiện tại)
  useEffect(() => {
    const ctrl = new AbortController()
    getMyPointSummary({}, ctrl.signal)
      .then((data) => setSummary({ status: 'ready', data }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        const message = errorMessageRef.current(err)
        if (message) setSummary({ status: 'error', message })
      })
    return () => ctrl.abort()
  }, [summaryReload])

  // Gõ tìm kiếm → chờ 300ms mới gọi API
  useEffect(() => {
    const timer = setTimeout(() => {
      // Đổi từ khoá thì quay về trang 1 (giá trị không đổi thì React bỏ qua, không gọi lại API)
      setQ(searchText.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchText])

  // Danh sách giao dịch theo bộ lọc
  useEffect(() => {
    const ctrl = new AbortController()
    listMyPointTransactions(
      {
        page,
        limit: PAGE_SIZE,
        direction: direction === 'all' ? undefined : direction,
        month: month || undefined,
        q: q || undefined,
      },
      ctrl.signal,
    )
      .then((data) => setListResult({ key: listKey, data, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        const message = errorMessageRef.current(err)
        if (message) setListResult((prev) => ({ key: listKey, data: prev?.data ?? null, error: message }))
      })
    return () => ctrl.abort()
  }, [listKey, page, direction, month, q])

  function logout() {
    // Chưa có API logout (UC-05): chỉ xoá token ở trình duyệt
    clearTokens()
    onLogout()
  }

  function changeDirection(d: Direction) {
    setDirection(d)
    setPage(1)
  }

  function changeMonth(m: string) {
    setMonth(m)
    setPage(1)
  }

  function resetFilters() {
    setSearchText('')
    setQ('')
    setMonth('')
    setDirection('all')
    setPage(1)
  }

  function retrySummary() {
    setSummary({ status: 'loading' })
    setSummaryReload((k) => k + 1)
  }

  const customer = summary.status === 'ready' ? summary.data.customer : null

  return (
    <CustomerLayout
      page="wallet"
      customer={customer}
      onNavigate={onNavigate}
      onLogout={logout}
      qrOpen={qrOpen}
      onQrOpenChange={setQrOpen}
    >
      {summary.status === 'loading' && <WalletSkeleton />}

      {summary.status === 'error' && <ErrorBanner message={summary.message} onRetry={retrySummary} />}

      {summary.status === 'ready' && (
        <div className="flex w-full flex-col">
          <PageHeader tier={summary.data.customer.customerTier} onShowRules={() => setRulesOpen(true)} />

          <div className="stagger mb-space-xl grid grid-cols-1 gap-space-lg lg:grid-cols-12">
            <BalanceCard summary={summary.data} onShowRules={() => setRulesOpen(true)} />
            <TrendCard summary={summary.data} currentMonthKey={todayKey.slice(0, 7)} />
          </div>

          <section
            aria-labelledby="tx-title"
            className="flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-[0_1px_4px_rgba(0,0,0,0.03)] lg:p-space-lg"
          >
            <div className="flex flex-col justify-between gap-space-md pb-space-sm lg:flex-row lg:items-center">
              <div className="flex min-w-0 flex-col gap-space-md sm:flex-row sm:items-center">
                <h2 id="tx-title" className="text-headline-sm text-on-surface">
                  Chi Tiết Biến Động Điểm
                </h2>
                <DirectionTabs value={direction} counts={list?.meta.counts} onChange={changeDirection} />
              </div>
              <div className="flex flex-wrap items-center gap-space-sm">
                <div className="relative min-w-0 flex-1 sm:min-w-[240px]">
                  <Icon name="search" size={18} className="absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                  <input
                    type="search"
                    aria-label="Tìm giao dịch"
                    value={searchText}
                    maxLength={100}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Tìm theo mã giao dịch, nội dung..."
                    className="w-full rounded-xl bg-surface-container-low py-2 pr-3 pl-9 text-body-sm text-on-surface placeholder:text-outline focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  />
                </div>
                <div className="relative">
                  <select
                    aria-label="Lọc theo tháng"
                    value={month}
                    onChange={(e) => changeMonth(e.target.value)}
                    className="cursor-pointer appearance-none rounded-xl bg-surface-container-low py-2 pr-8 pl-3 text-body-sm text-on-surface focus:ring-2 focus:ring-primary/20 focus:outline-none"
                  >
                    <option value="">Tất cả các tháng</option>
                    {monthOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <Icon
                    name="expand_more"
                    size={18}
                    className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-outline"
                  />
                </div>
                <button
                  type="button"
                  aria-label="Xuất sao kê Excel"
                  {...COMING_SOON}
                  className="flex cursor-pointer items-center justify-center rounded-xl bg-surface-container-low p-2 text-on-surface-variant transition-colors hover:bg-surface-container hover:text-primary"
                >
                  <Icon name="file_download" size={20} />
                </button>
              </div>
            </div>

            <TransactionList
              list={list}
              loading={listLoading}
              error={listError}
              todayKey={todayKey}
              hasFilter={direction !== 'all' || !!month || !!q}
              onRetry={() => setListReload((k) => k + 1)}
              onReset={resetFilters}
              onPage={setPage}
            />
          </section>
        </div>
      )}

      {rulesOpen && <RulesModal onClose={() => setRulesOpen(false)} />}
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

function PageHeader({ tier, onShowRules }: { tier: string; onShowRules: () => void }) {
  return (
    <div className="mb-space-lg flex flex-col justify-between gap-space-md md:flex-row md:items-end">
      <div>
        <nav aria-label="Đường dẫn" className="mb-space-xs flex items-center gap-space-xs text-caption text-on-surface-variant">
          <span>Hội viên</span>
          <Icon name="chevron_right" size={14} className="text-outline" />
          <span aria-current="page" className="font-medium text-primary">
            Ví điểm &amp; Lịch sử tích lũy
          </span>
        </nav>
        <div className="flex flex-wrap items-center gap-space-sm">
          <h1 className="text-headline-xl-mobile tracking-tight text-on-surface sm:text-headline-xl">Ví Điểm Thưởng &amp; Lịch Sử Tích Lũy</h1>
          <span className="rounded-full bg-secondary-fixed px-2.5 py-1 text-label-badge font-bold text-on-secondary-fixed">
            {tierLabel(tier)}
          </span>
        </div>
        <p className="mt-1 text-body-sm text-on-surface-variant">
          Quản lý số dư điểm thưởng, theo dõi biến động tích lũy từ hóa đơn chơi bida và đổi voucher ưu đãi.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-space-sm self-start rounded-xl bg-surface-container-lowest p-1.5 shadow-sm md:self-auto">
        {/* Tỷ lệ quy đổi lấy từ cấu hình tích điểm (UC-26) — chưa có nên để trống */}
        <div className="flex items-center gap-2 rounded-lg bg-surface-container-low px-space-sm py-1">
          <Icon name="verified" size={18} className="text-primary" />
          <span className="text-caption font-medium text-on-surface">
            Tỷ lệ quy đổi:{' '}
            <strong className="font-semibold text-primary" title="Chưa có dữ liệu">
              —
            </strong>
          </span>
        </div>
        <button
          type="button"
          onClick={onShowRules}
          className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container-high px-space-sm py-1.5 text-body-sm-medium text-primary transition-colors hover:bg-primary hover:text-on-primary"
        >
          <Icon name="help_outline" size={16} />
          Biểu phí &amp; Quy chế
        </button>
      </div>
    </div>
  )
}

function BalanceCard({ summary, onShowRules }: { summary: PointSummary; onShowRules: () => void }) {
  const { customer } = summary
  return (
    <section
      aria-label="Số dư điểm"
      className="relative flex flex-col justify-between overflow-hidden rounded-[20px] bg-gradient-to-br from-primary via-primary-container to-[#1a0508] p-space-lg text-on-primary shadow-[0_18px_44px_rgba(0,0,0,0.5)] cust-flow lg:col-span-5"
    >
      <div className="pointer-events-none absolute -top-12 -right-12 h-48 w-48 rounded-full bg-secondary-container/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-10 -left-10 h-40 w-40 rounded-full bg-tertiary-container/40 blur-2xl" />

      <div className="relative z-10 flex items-start justify-between gap-space-sm">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-on-primary/10 text-secondary-fixed backdrop-blur-md">
            <Icon name="stars" size={20} filled />
          </div>
          <div>
            <span className="block text-caption font-medium tracking-wider text-on-primary/80 uppercase">
              Hạng thẻ {tierLabel(customer.customerTier)}
            </span>
            <span className="text-body-semibold text-on-primary">Tổng số dư khả dụng</span>
          </div>
        </div>
        {customer.status === 'ACTIVE' && (
          <span className="shrink-0 rounded-full bg-on-primary/15 px-2.5 py-1 text-[11px] font-semibold tracking-wide whitespace-nowrap text-primary-fixed backdrop-blur-sm">
            Đang hoạt động
          </span>
        )}
      </div>

      <div className="relative z-10 my-6">
        <div className="flex items-baseline gap-2">
          <span data-testid="wallet-balance" className="text-[52px] leading-none font-bold tracking-tight text-white drop-shadow-sm">
            {fmtPoints(customer.pointBalance)}
          </span>
          <span className="text-headline-sm font-semibold text-secondary-fixed">điểm</span>
        </div>
      </div>

      <div className="relative z-10 grid grid-cols-2 gap-space-sm pt-2">
        <button
          type="button"
          {...COMING_SOON}
          className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-secondary-container px-3 py-2.5 text-body-sm-medium font-bold text-on-secondary-container shadow-md transition-all hover:bg-secondary-fixed-dim"
        >
          <Icon name="redeem" size={18} />
          Đổi Voucher Ngay
        </button>
        <button
          type="button"
          onClick={onShowRules}
          className="flex cursor-pointer items-center justify-center gap-1 rounded-xl bg-on-primary/15 px-3 py-2.5 text-center text-body-sm-medium text-white backdrop-blur-sm transition-all hover:bg-on-primary/25"
        >
          <Icon name="info" size={16} />
          <span className="truncate">Quy tắc tích lũy</span>
        </button>
      </div>
    </section>
  )
}

function TrendCard({ summary, currentMonthKey }: { summary: PointSummary; currentMonthKey: string }) {
  const max = Math.max(0, ...summary.months.flatMap((m) => [m.earned, m.spent]))
  const isCurrentYear = Number(currentMonthKey.slice(0, 4)) === summary.year
  const currentMonth = isCurrentYear ? Number(currentMonthKey.slice(5, 7)) : 0
  const pct = (n: number) => (max > 0 ? `${Math.round((n / max) * 100)}%` : '0%')
  // Tăng trưởng điểm tích lũy so với năm trước (%), làm tròn số nguyên; null khi năm trước chưa có điểm
  const growth =
    summary.previousYearEarned > 0
      ? Math.round(((summary.yearEarned - summary.previousYearEarned) / summary.previousYearEarned) * 100)
      : null

  return (
    <section
      aria-labelledby="trend-title"
      className="flex flex-col justify-between rounded-[20px] bg-surface-container-lowest p-space-lg shadow-[0_2px_12px_rgba(0,0,0,0.03)] lg:col-span-7"
    >
      <div className="mb-4 flex flex-col justify-between gap-space-sm sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2">
            <Icon name="insights" size={20} className="text-primary" />
            <h2 id="trend-title" className="text-headline-sm text-on-surface">
              Biến Động Điểm Năm {summary.year}
            </h2>
          </div>
          <span className="text-caption text-on-surface-variant">Thống kê tích lũy và sử dụng theo từng tháng</span>
        </div>
        <div className="flex items-center gap-space-md text-caption text-on-surface-variant">
          <span className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-emerald-400" />
            Tích lũy (+)
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-3 w-3 rounded-full bg-error" />
            Tiêu dùng (−)
          </span>
        </div>
      </div>

      <div className="relative my-2 w-full">
        <ul aria-label={`Biến động điểm theo tháng năm ${summary.year}`} className="flex h-44 w-full items-end justify-between gap-1 px-1 pt-4 sm:gap-3 sm:px-2">
          {summary.months.map((m) => {
            const current = m.month === currentMonth
            const tooltip = `T${m.month}: +${fmtPoints(m.earned)} điểm / −${fmtPoints(m.spent)} điểm`
            return (
              <li key={m.month} title={tooltip} className="group relative flex h-full flex-1 flex-col items-center justify-end gap-1">
                <span className="sr-only">
                  Tháng {m.month}: tích lũy {fmtPoints(m.earned)} điểm, tiêu dùng {fmtPoints(m.spent)} điểm
                </span>
                {current && (
                  <span aria-hidden="true" className="absolute -top-3 rounded bg-primary px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap text-on-primary">
                    Hiện tại
                  </span>
                )}
                <div aria-hidden="true" className="flex h-[75%] w-full max-w-[44px] items-end justify-center gap-0.5 sm:gap-1.5">
                  <div
                    className={`w-2 rounded-t-sm transition-all sm:w-3.5 ${current ? 'bg-emerald-400 ring-2 ring-emerald-400/25' : 'bg-emerald-400/80 group-hover:bg-emerald-400'}`}
                    style={{ height: pct(m.earned) }}
                  />
                  <div
                    className={`w-2 rounded-t-sm transition-all sm:w-3.5 ${current ? 'bg-error' : 'bg-error/70 group-hover:bg-error'}`}
                    style={{ height: pct(m.spent) }}
                  />
                </div>
                <span
                  aria-hidden="true"
                  className={`text-caption ${current ? 'font-bold text-primary' : 'text-on-surface-variant group-hover:text-primary'}`}
                >
                  T{m.month}
                </span>
              </li>
            )
          })}
        </ul>
        {max === 0 && (
          <p className="absolute inset-0 flex items-center justify-center text-body-sm text-on-surface-variant">
            Chưa có biến động điểm trong năm {summary.year}.
          </p>
        )}
      </div>

      <dl className="mt-1 grid grid-cols-3 gap-space-sm rounded-xl bg-surface-container-low/70 p-3">
        <div className="flex flex-col">
          <dt className="text-caption text-on-surface-variant">Tổng tích lũy {summary.year}</dt>
          <dd className="flex items-center gap-0.5 text-body-semibold font-bold text-emerald-300">
            <Icon name="trending_up" size={16} />+{fmtPoints(summary.yearEarned)} điểm
          </dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-caption text-on-surface-variant">Đã dùng / bị trừ {summary.year}</dt>
          <dd className="flex items-center gap-0.5 text-body-semibold font-bold text-error">
            <Icon name="trending_down" size={16} />−{fmtPoints(summary.yearSpent)} điểm
          </dd>
        </div>
        <div className="flex flex-col">
          {/* So với tổng điểm cộng năm trước; năm trước = 0 thì không so được → "—" */}
          <dt className="text-caption text-on-surface-variant">Tăng trưởng điểm</dt>
          {growth === null ? (
            <dd className="text-body-semibold font-bold text-secondary" title={`Năm ${summary.year - 1} chưa có điểm tích lũy`}>
              —
            </dd>
          ) : (
            <dd
              className={`flex items-center gap-0.5 text-body-semibold font-bold ${growth >= 0 ? 'text-secondary' : 'text-error'}`}
              title={`So với ${fmtPoints(summary.previousYearEarned)} điểm năm ${summary.year - 1}`}
            >
              <Icon name={growth >= 0 ? 'north_east' : 'south_east'} size={16} />
              {growth >= 0 ? '+' : '−'}
              {fmtPoints(Math.abs(growth))}% so với {summary.year - 1}
            </dd>
          )}
        </div>
      </dl>
    </section>
  )
}

const TABS: { value: Direction; label: string; countKey: 'all' | 'plus' | 'minus' }[] = [
  { value: 'all', label: 'Tất cả', countKey: 'all' },
  { value: 'plus', label: 'Điểm cộng (+)', countKey: 'plus' },
  { value: 'minus', label: 'Điểm trừ (−)', countKey: 'minus' },
]

function DirectionTabs({
  value,
  counts,
  onChange,
}: {
  value: Direction
  counts?: PointTransactionsMeta['counts']
  onChange: (d: Direction) => void
}) {
  return (
    <div role="group" aria-label="Lọc theo loại biến động" className="inline-flex max-w-full self-start overflow-x-auto rounded-xl bg-surface-container-low p-1">
      {TABS.map((t) => {
        const active = t.value === value
        return (
          <button
            key={t.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(t.value)}
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-body-sm-medium whitespace-nowrap transition-all ${
              active ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
            }`}
          >
            {t.label}
            {/* Khoảng trắng để tên nút đọc là "Tất cả 2", không dính "Tất cả2" */}
            {counts && ' '}
            {counts && (
              <span className="ml-1 rounded-full bg-surface-container px-1.5 text-[11px] text-on-surface-variant">
                {fmtPoints(counts[t.countKey])}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

function TransactionList({
  list,
  loading,
  error,
  todayKey,
  hasFilter,
  onRetry,
  onReset,
  onPage,
}: {
  list: ListData | null
  loading: boolean
  error: string | null
  todayKey: string
  hasFilter: boolean
  onRetry: () => void
  onReset: () => void
  onPage: (p: number) => void
}) {
  if (error) return <ErrorBanner message={error} onRetry={onRetry} />

  if (!list) {
    return (
      <div role="status" aria-label="Đang tải giao dịch" className="flex animate-pulse flex-col gap-space-sm">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-20 rounded-xl bg-surface-container" />
        ))}
      </div>
    )
  }

  const { items, meta } = list
  const totalPages = Math.max(1, Math.ceil(meta.total / meta.limit))

  if (items.length === 0) {
    return hasFilter ? (
      <div className="flex flex-col items-center justify-center py-14 text-center">
        <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-surface-container text-outline">
          <Icon name="manage_search" size={32} />
        </div>
        <h3 className="mb-1 text-headline-sm text-on-surface">Không tìm thấy giao dịch nào</h3>
        <p className="mb-space-md max-w-md text-body-sm text-on-surface-variant">
          Không có lịch sử biến động điểm nào phù hợp với bộ lọc hoặc từ khóa tìm kiếm của quý khách.
        </p>
        <button
          type="button"
          onClick={onReset}
          className="cursor-pointer rounded-xl bg-primary px-space-md py-2 text-body-sm-medium text-on-primary transition-colors hover:bg-primary-container"
        >
          Xóa tất cả bộ lọc
        </button>
      </div>
    ) : (
      <div className="flex flex-col items-center gap-space-xs py-14 text-center text-on-surface-variant">
        <Icon name="history" size={32} className="text-outline" />
        <p className="text-body-sm-medium">Chưa có giao dịch điểm nào.</p>
        <p className="text-caption">Thanh toán tại quầy kèm mã hội viên để bắt đầu tích điểm.</p>
      </div>
    )
  }

  return (
    <>
      <div aria-busy={loading} className={`flex flex-col gap-space-md transition-opacity ${loading ? 'opacity-60' : ''}`}>
        {groupByDay(items).map((g) => {
          const isToday = g.key === todayKey
          const dateLabel = fmtDate(`${g.key}T12:00:00+07:00`)
          return (
            <section key={g.key} aria-label={`Giao dịch ngày ${dateLabel}`} className="flex flex-col gap-space-xs">
              <div className="flex items-center gap-space-xs py-1.5">
                <Icon name={isToday ? 'event' : 'calendar_today'} size={18} className={isToday ? 'text-primary' : 'text-outline'} />
                <h3 className="text-body-semibold font-bold text-on-surface">
                  {isToday ? `Hôm nay - ${dateLabel}` : dateLabel}
                </h3>
                <span className="rounded-full bg-surface-container px-2 py-0.5 text-[11px] font-medium text-on-surface-variant">
                  {g.items.length} giao dịch
                </span>
              </div>
              <ul className="flex flex-col gap-space-xs">
                {g.items.map((t) => (
                  <TransactionRow key={t.id} t={t} />
                ))}
              </ul>
            </section>
          )
        })}
      </div>

      <div className="mt-space-xs flex flex-col justify-between gap-space-md pt-space-sm text-caption text-on-surface-variant sm:flex-row sm:items-center">
        <span>
          Hiển thị <strong>{items.length}</strong> trên tổng số <strong>{fmtPoints(meta.total)}</strong> giao dịch
        </span>
        {totalPages > 1 && (
          <nav aria-label="Phân trang" className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Trang trước"
              disabled={meta.page <= 1}
              onClick={() => onPage(meta.page - 1)}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg bg-surface-container-low text-outline hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Icon name="chevron_left" size={18} />
            </button>
            {pageList(meta.page, totalPages).map((p, i) =>
              p === '…' ? (
                <span key={`gap-${i}`} className="px-1 text-outline">
                  …
                </span>
              ) : (
                <button
                  key={p}
                  type="button"
                  aria-label={`Trang ${p}`}
                  aria-current={p === meta.page ? 'page' : undefined}
                  onClick={() => p !== meta.page && onPage(p)}
                  className={`h-8 w-8 cursor-pointer rounded-lg text-body-sm-medium ${
                    p === meta.page
                      ? 'bg-primary font-semibold text-on-primary shadow-sm'
                      : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
                  }`}
                >
                  {p}
                </button>
              ),
            )}
            <button
              type="button"
              aria-label="Trang sau"
              disabled={meta.page >= totalPages}
              onClick={() => onPage(meta.page + 1)}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg bg-surface-container-low text-outline hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Icon name="chevron_right" size={18} />
            </button>
          </nav>
        )}
      </div>
    </>
  )
}

function TransactionRow({ t }: { t: PointTransaction }) {
  const meta = txMeta(t.type)
  const positive = t.points > 0
  const iconBox =
    t.type === 'ADJUSTMENT'
      ? 'bg-secondary-fixed/50 text-secondary'
      : positive
        ? 'bg-[#ecfdf5] text-primary-container'
        : 'bg-error-container/60 text-error'
  // Mô tả là nội dung chính (với ADJUSTMENT là lý do); thiếu mô tả thì dùng nhãn loại
  const title = t.description || meta.label

  return (
    <li className="flex flex-col justify-between gap-space-md rounded-xl bg-surface-container-low/70 p-space-md transition-all hover:bg-surface-container-low md:flex-row md:items-center">
      <div className="flex items-start gap-space-md md:items-center">
        <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl shadow-sm ${iconBox}`}>
          <Icon name={meta.icon} size={24} />
        </div>
        <div className="flex min-w-0 flex-col">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body-semibold break-words text-on-surface">{title}</span>
            {t.description && (
              <span className="rounded bg-surface-container px-2 py-0.5 text-caption font-semibold text-on-surface-variant">
                {meta.label}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-space-md text-caption text-on-surface-variant">
            <span className="flex items-center gap-1">
              <Icon name="schedule" size={14} />
              {fmtTime(t.createdAt)}
            </span>
            <span>
              Mã GD: <code className="rounded bg-surface-container px-1 py-0.5 font-mono text-[11px]">{t.transactionCode}</code>
            </span>
          </div>
        </div>
      </div>
      <div className="flex flex-col pl-14 text-right md:pl-0">
        <span className={`text-headline-sm leading-tight font-bold ${positive ? 'text-primary' : 'text-error'}`}>
          {fmtSigned(t.points)}
        </span>
        <span className="text-caption text-on-surface-variant">
          Số dư sau: <strong className="text-on-surface">{fmtPoints(t.balanceAfter)} điểm</strong>
        </span>
      </div>
    </li>
  )
}

// Quy chế tích & tiêu điểm: quán chưa cấu hình nội dung → để trống, không tự bịa quy tắc
function RulesModal({ onClose }: { onClose: () => void }) {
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
        aria-labelledby="rules-title"
        onClick={(e) => e.stopPropagation()}
        className="animate-dialog-in relative w-full max-w-lg rounded-2xl bg-surface-container-lowest p-space-lg shadow-xl"
      >
        <div className="mb-space-sm flex items-center justify-between pb-space-sm">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name="menu_book" size={20} />
            </div>
            <h2 id="rules-title" className="text-headline-sm text-on-surface">
              Quy Chế Tích &amp; Tiêu Điểm
            </h2>
          </div>
          <button
            type="button"
            aria-label="Đóng"
            onClick={onClose}
            className="flex cursor-pointer items-center rounded-lg p-1.5 text-outline transition-colors hover:bg-surface-container hover:text-on-surface"
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="flex flex-col items-center gap-space-xs rounded-xl bg-surface-container-low py-space-xl text-center text-on-surface-variant">
          <Icon name="description" size={32} className="text-outline" />
          <p className="text-body-sm-medium">Quán chưa công bố quy chế tích &amp; tiêu điểm.</p>
        </div>
        <div className="mt-space-md flex justify-end pt-space-sm">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-xl bg-primary px-space-md py-2 text-body-sm-medium font-semibold text-on-primary transition-colors hover:bg-primary-container"
          >
            Đã hiểu quy chế
          </button>
        </div>
      </div>
    </div>
  )
}

function WalletSkeleton() {
  return (
    <div role="status" aria-label="Đang tải ví điểm" className="flex animate-pulse flex-col gap-space-lg">
      <div className="h-20 rounded-xl bg-surface-container" />
      <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-12">
        <div className="h-72 rounded-[20px] bg-surface-container lg:col-span-5" />
        <div className="h-72 rounded-[20px] bg-surface-container lg:col-span-7" />
      </div>
      <div className="h-96 rounded-2xl bg-surface-container" />
    </div>
  )
}
