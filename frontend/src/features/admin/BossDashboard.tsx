import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getDayBoard } from '../../api/attendance'
import type { DayRow } from '../../api/attendance'
import { getPointLedgerSummary } from '../../api/points'
import type { LedgerRange, LedgerSummary } from '../../api/points'
import { getDashboard } from '../../api/reports'
import type { Dashboard, DashboardActivity, DashboardCampaign, DashboardQuery, DashboardRange, DashboardTopCustomer } from '../../api/reports'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { COMING_SOON, DEFAULT_ERROR, ERROR_MESSAGES, fmtDate, fmtPoints, fmtTime, tierLabel, txMeta, vnDateKey } from '../customer/format'
import { Ring, TwoBars } from '../staff/employeeCharts'
import { DAY_STATUS, fmtRange } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Photo } from './adminUi'

// Màn M30 Dashboard quản trị (UC-54), Boss. Theo quyết định của người dùng:
// - Kỳ có dữ liệu → bố cục Stitch "Tổng Quan Dashboard Quản Trị Boss" (52c0937fb1b0456396ff875b468fe0af)
// - Kỳ rỗng (isEmpty) → bố cục Stitch "Admin Dashboard (Refined Gradient UI)" (d5a2b3b9a0b34ec0a759df8ea2fcf2db)
// - Doanh thu / hoá đơn KHÔNG hiện ở đây (28/12/2026): KiotViet đã tính. Dashboard chỉ nói về khách hàng và nhân viên.
// - Tìm nhanh ⌘K, Xuất báo cáo, thao tác nhanh: "Sắp ra mắt"

export const AUTO_REFRESH_MS = 30_000

const RANGES: { value: DashboardRange; label: string }[] = [
  { value: 'today', label: 'Hôm nay' },
  { value: '7d', label: '7 ngày' },
  { value: '30d', label: '30 ngày' },
  { value: 'custom', label: 'Tùy chọn' },
]

const DASHBOARD_ERRORS: Record<string, string> = {
  ...ERROR_MESSAGES,
  FORBIDDEN: 'Bạn không có quyền xem Dashboard tổng quan.',
}

type Result = { filterKey: string; data: Dashboard | null; error: string | null }

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
}

const fmtVnd = (n: number) => `${fmtPoints(n)}đ`
// "0903***882" → "0903 ••• 882"
const fmtMaskedPhone = (p: string) => p.replace(/^(\d{4})\*+(\d{3})$/, '$1 ••• $2')
const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}

export default function BossDashboard({ user, onLogout, onNavigate = () => {} }: Props) {
  const [query, setQuery] = useState<DashboardQuery>({ range: 'today' })
  const [customOpen, setCustomOpen] = useState(false)
  const [draft, setDraft] = useState({ from: '', to: '' })
  const [auto, setAuto] = useState(true)
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<Result | null>(null)

  const filterKey = JSON.stringify(query)
  const key = JSON.stringify([filterKey, reload])
  // Đổi kỳ → hiện đang tải; làm mới (30s / Thử lại) → giữ số liệu cũ trong lúc chờ
  const loading = result?.filterKey !== filterKey
  const data = loading ? null : (result?.data ?? null)
  const error = loading ? null : (result?.error ?? null)

  const last = result?.data ?? null // tên trang giữ nguyên trong lúc tải kỳ mới

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })

  useEffect(() => {
    const ctrl = new AbortController()
    getDashboard(query, ctrl.signal)
      .then((d) => setResult({ filterKey, data: d, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        const message =
          err instanceof ApiError
            ? err.code === 'VALIDATION_ERROR' && err.details?.[0]?.message
              ? String(err.details[0].message)
              : (DASHBOARD_ERRORS[err.code] ?? DEFAULT_ERROR)
            : DEFAULT_ERROR
        setResult((prev) => ({ filterKey, data: prev?.filterKey === filterKey ? prev.data : null, error: message }))
      })
    return () => ctrl.abort()
  }, [key, filterKey, query])

  // Tự động làm mới mỗi 30 giây (tắt thì dừng)
  useEffect(() => {
    if (!auto) return
    const timer = window.setInterval(() => setReload((r) => r + 1), AUTO_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [auto])

  function logout() {
    clearTokens()
    onLogout()
  }

  function chooseRange(r: DashboardRange) {
    if (r === 'custom') {
      setCustomOpen(true)
      return
    }
    setCustomOpen(false)
    setQuery({ range: r })
  }

  const filterBar = (
    <FilterBar
      query={query}
      customOpen={customOpen}
      draft={draft}
      onDraft={setDraft}
      onRange={chooseRange}
      onApplyCustom={() => setQuery({ range: 'custom', from: draft.from, to: draft.to })}
      auto={auto}
      onToggleAuto={() => setAuto((a) => !a)}
      exportDisabled={!data || data.isEmpty}
    />
  )

  return (
    <AdminLayout
      page="dashboard"
      user={user}
      title={last && !last.isEmpty ? `Chào Boss ${user.fullName} 👋` : 'Tổng quan quán'}
      note={last ? `${periodLabel(last)} · ${periodRangeText(last)}${last.campaigns.length ? ` · ${last.campaigns.length} chiến dịch đang chạy` : ''}` : 'Khách hàng và nhân viên của quán'}
      onNavigate={onNavigate}
      onLogout={logout}
    >
      <div className="flex w-full flex-col gap-space-md pb-space-xl">
        {filterBar}

        {error && (
          <div role="alert" className="animate-slide-down flex items-center justify-between gap-space-sm rounded-xl bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
            <span>{error}</span>
            <button type="button" onClick={() => setReload((r) => r + 1)} className="cursor-pointer font-semibold underline">
              Thử lại
            </button>
          </div>
        )}

        {loading && (
          <div role="status" aria-label="Đang tải dashboard" className="flex animate-pulse flex-col gap-space-md">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-32 rounded-2xl bg-surface-container" />
              ))}
            </div>
            <div className="h-80 rounded-2xl bg-surface-container" />
          </div>
        )}

        {data && data.isEmpty && <EmptyDashboard data={data} onLogout={logout} onOpenShifts={() => onNavigate('shiftBoard')} />}
        {data && !data.isEmpty && <FullDashboard data={data} onLogout={logout} onOpenShifts={() => onNavigate('shiftBoard')} />}
      </div>
    </AdminLayout>
  )
}

// ---------------- Bộ lọc ----------------

function FilterBar({
  query,
  customOpen,
  draft,
  onDraft,
  onRange,
  onApplyCustom,
  auto,
  onToggleAuto,
  exportDisabled,
}: {
  query: DashboardQuery
  customOpen: boolean
  draft: { from: string; to: string }
  onDraft: (d: { from: string; to: string }) => void
  onRange: (r: DashboardRange) => void
  onApplyCustom: () => void
  auto: boolean
  onToggleAuto: () => void
  exportDisabled: boolean
}) {
  const activeRange = customOpen ? 'custom' : query.range
  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-surface-container-lowest p-2.5 shadow-sm">
      <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Khoảng thời gian" className="inline-flex rounded-xl bg-surface-container-low p-1 text-body-sm font-medium">
            {RANGES.map((r) => {
              const active = activeRange === r.value
              return (
                <button
                  key={r.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onRange(r.value)}
                  className={`cursor-pointer rounded-lg px-3.5 py-1.5 whitespace-nowrap transition-colors ${
                    active ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {r.label}
                </button>
              )
            })}
          </div>
        </div>
        <div className="flex items-center gap-2 self-end lg:self-auto">
          <button
            type="button"
            disabled={exportDisabled}
            {...(exportDisabled ? {} : COMING_SOON)}
            className="flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-surface-container-low px-3.5 whitespace-nowrap text-body-sm font-medium text-on-surface transition-colors hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon name="file_download" size={18} className="text-outline" />
            Xuất Excel / PDF
          </button>
          <button
            type="button"
            aria-pressed={auto}
            onClick={onToggleAuto}
            title="Tự động làm mới mỗi 30 giây"
            className={`flex h-10 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-caption whitespace-nowrap font-semibold transition-colors ${
              auto ? 'bg-primary/10 text-primary hover:bg-primary/15' : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container'
            }`}
          >
            <Icon name={auto ? 'sync' : 'sync_disabled'} size={18} className={auto ? 'animate-spin [animation-duration:3s]' : ''} />
            {auto ? 'Tự động (30s)' : 'Tự động: Tắt'}
          </button>
        </div>
      </div>
      {customOpen && (
        <form
          aria-label="Khoảng thời gian tùy chọn"
          onSubmit={(e) => {
            e.preventDefault()
            onApplyCustom()
          }}
          className="flex flex-wrap items-end gap-2 border-t border-surface-container px-1 pt-3"
        >
          <label className="flex flex-col gap-1 text-caption text-on-surface-variant">
            Từ ngày
            <input
              type="date"
              required
              value={draft.from}
              onChange={(e) => onDraft({ ...draft, from: e.target.value })}
              className="h-10 rounded-xl bg-surface-container-low px-3 text-body-sm text-on-surface"
            />
          </label>
          <label className="flex flex-col gap-1 text-caption text-on-surface-variant">
            Đến ngày
            <input
              type="date"
              required
              value={draft.to}
              min={draft.from || undefined}
              onChange={(e) => onDraft({ ...draft, to: e.target.value })}
              className="h-10 rounded-xl bg-surface-container-low px-3 text-body-sm text-on-surface"
            />
          </label>
          <button
            type="submit"
            disabled={!draft.from || !draft.to}
            className="h-10 cursor-pointer rounded-xl bg-primary-container px-space-md text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            Áp dụng
          </button>
        </form>
      )}
    </div>
  )
}

// ---------------- Trạng thái có dữ liệu ----------------

// Nhân viên hôm nay: số liệu từ bảng chấm công trong ngày (cùng nguồn với "Lịch & Chấm công")
const ROW_ORDER: DayRow['status'][] = ['NOT_IN', 'ABSENT', 'MISSING_OUT', 'WORKING', 'UPCOMING', 'CLOSED']
const MAX_ROWS = 5

function StaffToday({ onLogout, onOpen, className = 'xl:col-span-8' }: { onLogout: () => void; onOpen: () => void; className?: string }) {
  const [today] = useState(() => vnDateKey(new Date()))
  const board = useLoad(`boss-board-${today}`, (s) => getDayBoard(today, s), onLogout)
  useSocketEvent('attendance:changed', board.reload)
  useSocketEvent('roster:changed', board.reload)
  const s = board.data?.summary
  const rows = [...(board.data?.rows ?? [])].sort((a, b) => ROW_ORDER.indexOf(a.status) - ROW_ORDER.indexOf(b.status))
  const working = rows.filter((r) => r.status === 'WORKING')
  const tiles = [
    { label: 'Đang làm', value: s?.working, alert: false },
    { label: 'Chưa vào ca / Vắng', value: s?.notIn, alert: !!s?.notIn },
    { label: 'Đi trễ', value: s?.late, alert: !!s?.late },
    { label: 'Quên tan ca', value: s?.missingOut, alert: !!s?.missingOut },
  ]
  return (
    <section aria-label="Nhân viên hôm nay" className={`flex flex-col rounded-2xl bg-surface-container-lowest p-5 shadow-sm ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-headline-sm font-bold text-on-surface">Nhân viên hôm nay</h2>
        <button type="button" onClick={onOpen} className="flex cursor-pointer items-center gap-1 text-body-sm font-semibold text-primary hover:underline">
          Lịch &amp; Chấm công
          <Icon name="arrow_forward" size={16} />
        </button>
      </div>
      {board.error && (
        <p role="alert" className="mt-3 text-body-sm text-error">
          {board.error}
        </p>
      )}
      <dl className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.label} className="rounded-xl bg-surface-container-low p-3">
            <dt className="text-caption text-on-surface-variant">{x.label}</dt>
            <dd className={`mt-1 text-headline-sm font-bold tabular-nums ${x.alert ? 'text-error' : 'text-on-surface'}`}>{x.value ?? '–'}</dd>
          </div>
        ))}
      </dl>
      {board.data && (
        <p className="mt-3 text-body-sm text-on-surface-variant">
          {working.length > 0 ? `Đang trong ca: ${working.map((r) => r.staff.fullName ?? 'Tài khoản đã xoá').join(', ')}.` : 'Hiện chưa có ai chấm công vào ca.'}
        </p>
      )}
      {rows.length > 0 && (
        <ul aria-label="Người có ca hôm nay" className="mt-2 divide-y divide-white/10">
          {rows.slice(0, MAX_ROWS).map((r, i) => (
            <li key={r.attendanceId ?? `${r.staff.id}-${i}`} className="flex items-center gap-3 py-2 text-body-sm">
              <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-caption font-bold text-on-surface">
                <Photo id={r.staff.id}>{initials(r.staff.fullName ?? '?')}</Photo>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-on-surface">{r.staff.fullName ?? 'Tài khoản đã xoá'}</span>
                <span className="block truncate text-caption text-on-surface-variant">
                  {r.shiftName ?? 'Ngoài lịch'}
                  {r.plannedStartAt && ` · ${fmtRange(r.plannedStartAt, r.plannedEndAt)}`}
                </span>
              </span>
              {r.checkInAt && <span className="text-caption text-on-surface-variant max-sm:hidden">Vào {fmtTime(r.checkInAt)}</span>}
              <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-caption font-semibold ${DAY_STATUS[r.status].cls}`}>{DAY_STATUS[r.status].label}</span>
            </li>
          ))}
          {rows.length > MAX_ROWS && <li className="pt-2 text-caption text-on-surface-variant">Và {rows.length - MAX_ROWS} người khác.</li>}
        </ul>
      )}
    </section>
  )
}

function FullDashboard({ data, onLogout, onOpenShifts }: { data: Dashboard; onLogout: () => void; onOpenShifts: () => void }) {
  const { customers } = data
  const compare = data.period.range === 'today' ? 'so với hôm qua' : 'so với kỳ trước'
  // Tăng trưởng hội viên = khách mới / số khách đầu kỳ
  const base = customers.total - customers.new
  const growth = base > 0 ? Math.round((customers.new / base) * 1000) / 10 : null
  const share = customers.total > 0 ? customers.active / customers.total : 0

  return (
    <>
      <section aria-label="Chỉ số khách hàng" className="stagger grid grid-cols-2 gap-space-sm sm:gap-space-md xl:grid-cols-4">
        <StatCard
          label="Tổng khách hàng"
          value={<CountUp value={customers.total} format={fmtPoints} />}
          figure={
            <Ring value={share} className="h-14 w-14">
              <span className="text-caption font-bold tabular-nums">{Math.round(share * 100)}%</span>
            </Ring>
          }
        >
          <span className="text-on-surface-variant">{Math.round(share * 100)}% có giao dịch trong kỳ</span>
        </StatCard>
        <StatCard label="Khách hàng mới" value={<CountUp value={customers.new} format={fmtPoints} />} unit="hội viên" figure={<TwoBars before={customers.newPrevious} now={customers.new} />}>
          <Trend value={customers.newChangePercent} label={compare} />
        </StatCard>
        <StatCard label="Khách có giao dịch" value={<CountUp value={customers.active} format={fmtPoints} />} unit="khách" figure={<TwoBars before={customers.activePrevious} now={customers.active} />}>
          <Trend value={customers.activeChangePercent} label={compare} />
        </StatCard>
        <StatCard
          label="Tăng trưởng hội viên"
          value={growth === null ? '—' : `+${String(growth).replace('.', ',')}%`}
          figure={<Icon name="trending_up" size={34} className="text-primary" />}
        >
          <span className="text-on-surface-variant">Khách mới / số khách đầu kỳ</span>
        </StatCard>
      </section>

      <div className="grid grid-cols-1 gap-space-md xl:grid-cols-12">
        <PointsFlow range={data.period.range === 'today' || data.period.range === '7d' ? '7d' : '30d'} stamp={data.generatedAt} onLogout={onLogout} />
        <div className="grid grid-cols-1 content-start gap-space-md md:grid-cols-2 xl:col-span-4 xl:grid-cols-1 xl:content-stretch">
          <PointsCard data={data} />
          <QuickActions />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-space-md xl:grid-cols-12">
        <StaffToday onLogout={onLogout} onOpen={onOpenShifts} />
        <CampaignCard campaigns={data.campaigns} />
      </div>

      <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-12">
        <TopCustomers rows={data.topCustomers} total={customers.total} periodLabel={periodLabel(data)} />
        <RecentActivities items={data.recentActivities} generatedAt={data.generatedAt} />
      </div>
    </>
  )
}

function StatCard({ label, value, unit, figure, children }: { label: string; value: ReactNode; unit?: string; figure: ReactNode; children: ReactNode }) {
  return (
    <div className="card-hover flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-4 shadow-sm sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="text-body-sm font-medium text-on-surface-variant">{label}</span>
          <div className="mt-1 text-kpi-number tracking-tight whitespace-nowrap text-on-surface">
            {value}
            {unit && <span className="text-body-sm font-normal text-on-surface-variant"> {unit}</span>}
          </div>
        </div>
        <div aria-hidden="true" className="shrink-0 max-sm:hidden">
          {figure}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-1 text-caption">{children}</div>
    </div>
  )
}

const EARN = '#e8704a'
const SPEND = '#5b9bd5'

// Điểm tích / tiêu từng ngày: cột đôi, rê chuột / chạm / Tab để xem số từng ngày
function PointsFlow({ range, stamp, onLogout }: { range: LedgerRange; stamp: string; onLogout: () => void }) {
  const [state, setState] = useState<{ range: LedgerRange; data: LedgerSummary | null } | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const logoutRef = useRef(onLogout)
  useEffect(() => {
    logoutRef.current = onLogout
  })
  // stamp đổi mỗi lần dashboard làm mới → biểu đồ làm mới theo
  useEffect(() => {
    const ctrl = new AbortController()
    getPointLedgerSummary(range, ctrl.signal)
      .then((data) => setState({ range, data }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          logoutRef.current()
          return
        }
        setState((prev) => (prev?.range === range && prev.data ? prev : { range, data: null }))
      })
    return () => ctrl.abort()
  }, [range, stamp])
  const data = state?.range === range ? state.data : undefined // undefined = đang tải, null = lỗi
  const list = data?.buckets ?? []
  const top = Math.max(1, ...list.map((b) => Math.max(b.earn, b.redeem)))
  const at = picked !== null && picked < list.length ? picked : null
  const sum = (k: 'earn' | 'redeem') => (at === null ? list.reduce((n, b) => n + b[k], 0) : list[at][k])
  const every = Math.max(1, Math.ceil(list.length / 8))
  return (
    <section aria-label="Điểm tích và tiêu từng ngày" className="flex flex-col rounded-2xl bg-surface-container-lowest p-5 shadow-sm xl:col-span-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-headline-sm font-bold text-on-surface">Điểm tích và tiêu</h2>
        <span aria-live="polite" className="text-body-sm text-on-surface-variant">
          {at === null ? (range === '7d' ? '7 ngày gần nhất' : '30 ngày gần nhất') : `Ngày ${fmtDate(list[at].start)}`}
        </span>
      </div>
      {data === null ? (
        <p className="flex flex-1 items-center justify-center py-space-xl text-body-sm text-on-surface-variant">Chưa tải được biểu đồ điểm.</p>
      ) : data === undefined ? (
        <div className="mt-4 min-h-64 flex-1 animate-pulse rounded-xl bg-white/5" />
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-x-space-lg gap-y-1">
            {([['Đã tích', 'earn', EARN], ['Đã tiêu', 'redeem', SPEND]] as const).map(([label, k, color]) => (
              <p key={k} className="flex items-baseline gap-2">
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
                <span className="text-body-sm text-on-surface-variant">{label}</span>
                <strong className="text-headline-sm font-bold tabular-nums text-on-surface">{fmtPoints(sum(k))}</strong>
              </p>
            ))}
          </div>
          <div className="relative mt-4 flex min-h-56 flex-1 items-stretch gap-[2px] border-b border-white/20 pr-10" onMouseLeave={() => setPicked(null)}>
            {[0.5, 1].map((g) => (
              <span key={g} aria-hidden="true" className="pointer-events-none absolute inset-x-0 border-t border-white/10" style={{ bottom: `${g * 100}%` }}>
                <span className="absolute right-0 text-[11px] text-on-surface-variant">{fmtPoints(Math.round(top * g))}</span>
              </span>
            ))}
            {list.map((b, i) => (
              <button
                key={b.start}
                type="button"
                aria-label={`${fmtDate(b.start)}: tích ${fmtPoints(b.earn)} điểm, tiêu ${fmtPoints(b.redeem)} điểm`}
                onMouseEnter={() => setPicked(i)}
                onFocus={() => setPicked(i)}
                onBlur={() => setPicked(null)}
                onClick={() => setPicked(i)}
                className={`relative flex min-w-0 flex-1 cursor-pointer items-end justify-center gap-[2px] rounded-t-lg transition-colors ${at === i ? 'bg-white/10' : 'hover:bg-white/5'}`}
              >
                {([[b.earn, EARN], [b.redeem, SPEND]] as const).map(([v, color]) => (
                  <span key={color} className="g31-up max-w-6 flex-1 rounded-t" style={{ height: v > 0 ? `max(3px, ${(v / top) * 100}%)` : 0, background: color, animationDelay: `${i * 25}ms` }} />
                ))}
              </button>
            ))}
          </div>
          <div aria-hidden="true" className="mt-1.5 flex gap-[2px] pr-10 text-center text-[11px] text-on-surface-variant">
            {list.map((b, i) => (
              <span key={b.start} className="min-w-0 flex-1 whitespace-nowrap">
                <span className="flex justify-center">{(list.length - 1 - i) % every === 0 ? fmtDate(b.start).slice(0, 5) : ''}</span>
              </span>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

// Điểm phát hành / đã tiêu trong kỳ đang chọn
function PointsCard({ data }: { data: Dashboard }) {
  const { points } = data
  const top = Math.max(points.issued, points.spent, 1)
  const lines = [
    { label: 'Phát hành', note: 'Tích điểm + điều chỉnh cộng', id: 'points-issued', sign: '+', v: points.issued, change: points.issuedChangePercent, color: EARN },
    { label: 'Đã tiêu / đổi', note: 'Đổi quà & voucher', id: 'points-spent', sign: points.spent > 0 ? '−' : '', v: points.spent, change: points.spentChangePercent, color: SPEND },
  ]
  return (
    <section aria-label="Chỉ số điểm" className="flex flex-col justify-between gap-space-md rounded-2xl bg-surface-container-lowest p-5 shadow-sm">
      <h2 className="flex items-baseline justify-between gap-2 text-headline-sm font-bold text-on-surface">
        Điểm thưởng <span className="text-body-sm font-normal text-on-surface-variant">{periodLabel(data)}</span>
      </h2>
      {lines.map((x) => (
        <div key={x.id}>
          <p className="flex items-baseline justify-between gap-2 text-body-sm text-on-surface-variant">
            <span title={x.note}>{x.label}</span>
            <span className="text-headline-sm font-bold tabular-nums text-on-surface" data-testid={x.id}>
              {x.sign}
              <CountUp value={x.v} format={fmtPoints} /> <span className="text-body-sm font-normal text-on-surface-variant">điểm</span>
            </span>
          </p>
          <div aria-hidden="true" className="my-1.5 h-2 overflow-hidden rounded-full bg-white/10">
            <span className="g31-grow block h-full rounded-full" style={{ width: `${(x.v / top) * 100}%`, background: x.color }} />
          </div>
          <p className="text-caption">
            <Trend value={x.change} label="so với kỳ trước" />
          </p>
        </div>
      ))}
    </section>
  )
}

function QuickActions() {
  return (
    <nav aria-label="Thao tác nhanh" className="grid grid-cols-2 gap-2 rounded-2xl bg-surface-container-lowest p-3 shadow-sm">
      {[
        { icon: 'point_of_sale', label: 'Tạo đơn POS' },
        { icon: 'bolt', label: 'Tạo chiến dịch' },
        { icon: 'publish', label: 'Import dữ liệu' },
        { icon: 'analytics', label: 'Xem báo cáo' },
      ].map((a) => (
        <button
          key={a.label}
          type="button"
          {...COMING_SOON}
          className="flex cursor-pointer flex-col items-start gap-2 rounded-xl bg-surface-container-low p-3 text-left text-body-sm font-medium text-on-surface transition-colors hover:bg-surface-container-high"
        >
          <Icon name={a.icon} size={20} className="text-primary" />
          {a.label}
        </button>
      ))}
    </nav>
  )
}

// % thay đổi so với kỳ trước; null → không có kỳ trước để so sánh
function Trend({ value, label }: { value: number | null; label?: string }) {
  if (value === null) return <span className="text-on-surface-variant">Chưa có kỳ trước để so sánh</span>
  const up = value >= 0
  return (
    <span className={`flex items-center gap-1 ${up ? 'text-emerald-600' : 'text-error'}`}>
      <Icon name={up ? 'trending_up' : 'trending_down'} size={16} />
      <span className="font-semibold">
        {up ? '+' : '−'}
        {String(Math.abs(value)).replace('.', ',')}%
      </span>
      {label && <span className="font-normal text-on-surface-variant">{label}</span>}
    </span>
  )
}

// UC-51: chiến dịch đang chạy (lấy chiến dịch sắp hết hạn nhận nhất)
function CampaignCard({ campaigns }: { campaigns: DashboardCampaign[] }) {
  const c = campaigns[0]
  const r = 40
  const circ = 2 * Math.PI * r
  return (
    <section aria-label="Chiến dịch đang chạy" className="flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-5 shadow-sm xl:col-span-4">
      {!c ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 py-space-lg text-center">
          <Icon name="confirmation_number" size={32} className="text-outline" />
          <h2 className="text-body-semibold font-bold text-on-surface">Chưa có chiến dịch đang chạy</h2>
          <p className="text-caption text-on-surface-variant">Các chương trình voucher đang mở nhận sẽ hiển thị tại đây.</p>
        </div>
      ) : (
        <>
          <div className="flex items-start justify-between">
            <div>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-secondary-fixed px-2.5 py-0.5 text-caption font-semibold text-on-secondary-fixed">
                <Icon name="local_fire_department" size={14} />
                Đang chạy
              </div>
              <h2 className="mt-1.5 text-body-semibold font-bold text-on-surface">{c.name}</h2>
              {c.description && <p className="text-caption text-on-surface-variant">{c.description}</p>}
            </div>
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-secondary-container/20 text-secondary">
              <Icon name="confirmation_number" size={20} />
            </span>
          </div>
          <div className="my-4 flex items-center gap-6">
            <div className="relative flex h-28 w-28 shrink-0 items-center justify-center">
              <svg viewBox="0 0 100 100" className="h-28 w-28 -rotate-90" aria-hidden="true">
                <circle cx="50" cy="50" r={r} fill="none" stroke="rgba(255,255,255,.16)" strokeWidth="10" />
                <circle
                  cx="50"
                  cy="50"
                  r={r}
                  fill="none"
                  stroke="#e8704a"
                  strokeWidth="10"
                  strokeLinecap={c.usageRate > 0 ? 'round' : 'butt'}
                  strokeDasharray={`${(circ * Math.min(c.usageRate, 100)) / 100} ${circ}`}
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="text-body-sm font-bold text-on-surface">{String(c.usageRate).replace('.', ',')}%</span>
                <span className="text-[10px] text-on-surface-variant">Tỷ lệ dùng</span>
              </div>
            </div>
            <dl className="flex-1 space-y-2 text-caption">
              <Row label="Đã phát hành:" value={`${fmtPoints(c.issuedCount)} mã`} />
              <Row label="Đã sử dụng:" value={`${fmtPoints(c.usedCount)} mã`} valueClass="text-primary" />
              <Row label="Còn lại:" value={`${fmtPoints(c.remainingQuantity)} / ${fmtPoints(c.totalQuantity)} mã`} valueClass="text-emerald-700" />
            </dl>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-container pt-3">
            <span className="rounded-lg bg-emerald-50 px-2.5 py-1 text-caption font-bold text-emerald-800">
              Hạn nhận: {fmtDate(c.claimEndAt)}
              {campaigns.length > 1 && ` · +${campaigns.length - 1} chiến dịch khác`}
            </span>
            <button type="button" {...COMING_SOON} className="ml-auto inline-flex shrink-0 cursor-pointer whitespace-nowrap items-center gap-1 text-body-sm font-semibold text-primary hover:text-on-surface">
              Quản lý chiến dịch
              <Icon name="arrow_forward" size={16} />
            </button>
          </div>
        </>
      )}
    </section>
  )
}

function Row({ label, value, valueClass = 'text-on-surface' }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="flex items-center justify-between">
      <dt className="text-on-surface-variant">{label}</dt>
      <dd className={`text-body-sm font-bold ${valueClass}`}>{value}</dd>
    </div>
  )
}

const AVATAR_TONES = ['from-[#a84a2a] to-[#c85b37]', 'from-amber-500 to-amber-600', 'from-slate-600 to-slate-800', 'from-rose-400 to-rose-600', 'from-emerald-500 to-emerald-700']

function TopCustomers({ rows, total, periodLabel: label }: { rows: DashboardTopCustomer[]; total: number; periodLabel: string }) {
  return (
    <section aria-label="Khách hàng nổi bật" className="flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-5 shadow-sm xl:col-span-8">
      <div>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-headline-sm font-bold text-on-surface">Khách hàng nổi bật</h2>
          <span className="text-caption text-on-surface-variant">Tích nhiều điểm nhất {label.toLowerCase()}</span>
        </div>
        <p className="mb-4 text-caption text-on-surface-variant">Xếp theo điểm tích lũy trong kỳ</p>
        {rows.length === 0 ? (
          <p className="rounded-xl bg-surface-container-low/60 py-space-lg text-center text-body-sm text-on-surface-variant">
            Chưa có hội viên tích điểm trong kỳ này.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="bg-surface-container-low/60 text-caption tracking-wider text-on-surface-variant uppercase">
                  <th className="rounded-l-lg px-3 py-2.5 font-medium">Hội viên</th>
                  <th className="px-3 py-2.5 font-medium">Hạng thẻ</th>
                  <th className="px-3 py-2.5 text-right font-medium">Điểm tích</th>
                  <th className="px-3 py-2.5 text-right font-medium">Số dư</th>
                  <th className="rounded-r-lg px-3 py-2.5 text-right font-medium">Tổng chi tiêu</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container text-body-sm">
                {rows.map((c, i) => (
                  <tr key={c.id} className="transition-colors hover:bg-surface-container-low/40">
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-caption font-bold text-white ${AVATAR_TONES[i % AVATAR_TONES.length]}`}>
                          <Photo id={c.id}>{initials(c.fullName)}</Photo>
                        </div>
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-on-surface">{c.fullName}</div>
                          <div className="text-caption text-on-surface-variant">{fmtMaskedPhone(c.phone)}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-amber-900">
                        <Icon name="workspace_premium" size={13} />
                        {tierLabel(c.customerTier)}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right font-semibold whitespace-nowrap text-amber-600">+{fmtPoints(c.pointsEarned)} điểm</td>
                    <td className="px-3 py-3 text-right whitespace-nowrap text-on-surface">{fmtPoints(c.pointBalance)}</td>
                    <td className="px-3 py-3 text-right font-bold whitespace-nowrap text-on-surface">{fmtVnd(c.totalSpent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-surface-container pt-3 text-caption text-on-surface-variant">
        <span>
          Hiển thị {rows.length} hội viên tiêu biểu trong tổng {fmtPoints(total)} khách
        </span>
        <button type="button" {...COMING_SOON} className="cursor-pointer font-semibold text-primary hover:underline">
          Xem toàn bộ hội viên →
        </button>
      </div>
    </section>
  )
}

const ACTIVITY_TONE: Record<string, string> = {
  EARN: 'bg-emerald-600 text-white',
  REDEEM: 'bg-secondary-container text-on-secondary-fixed',
  CLAIM_VOUCHER: 'bg-[#b8512f] text-white',
  REVERSAL: 'bg-error text-on-error',
  REDEEM_REFUND: 'bg-tertiary-container text-white',
  ADJUSTMENT: 'bg-primary text-on-primary',
}

function RecentActivities({ items, generatedAt }: { items: DashboardActivity[]; generatedAt: string }) {
  const today = vnDateKey(generatedAt)
  return (
    <section aria-label="Hoạt động gần đây" className="flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-5 shadow-sm xl:col-span-4">
      <div>
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-headline-sm font-bold text-on-surface">Hoạt động gần đây</h2>
          <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
            Live
          </span>
        </div>
        <p className="mb-4 text-caption text-on-surface-variant">Giao dịch điểm thưởng mới nhất</p>
        {items.length === 0 ? (
          <p className="rounded-xl bg-surface-container-low/60 py-space-lg text-center text-body-sm text-on-surface-variant">Chưa có hoạt động nào.</p>
        ) : (
          <ol className="relative space-y-4 pl-6">
            <div aria-hidden="true" className="absolute top-2 bottom-2 left-2.5 w-0.5 bg-surface-container" />
            {items.map((a) => {
              const meta = txMeta(a.type)
              const sameDay = vnDateKey(a.createdAt) === today
              return (
                <li key={a.id} className="relative flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className={`absolute top-1 -left-6 flex h-5 w-5 items-center justify-center rounded-full ring-4 ring-surface-container-lowest ${ACTIVITY_TONE[a.type] ?? 'bg-outline text-white'}`}
                  >
                    <Icon name={meta.icon} size={12} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-body-sm font-semibold text-on-surface">
                        {a.customer ? `${a.customer.fullName} · ` : ''}
                        {meta.label}
                      </span>
                      <time dateTime={a.createdAt} className="shrink-0 text-caption text-on-surface-variant">
                        {sameDay ? fmtTime(a.createdAt) : `${fmtDate(a.createdAt)} ${fmtTime(a.createdAt)}`}
                      </time>
                    </div>
                    <p className="mt-0.5 text-caption text-on-surface-variant">
                      {a.description}
                      {a.description && ' '}(
                      <span className={`font-semibold ${a.points >= 0 ? 'text-amber-600' : 'text-indigo-600'}`}>
                        {a.points >= 0 ? '+' : '−'}
                        {fmtPoints(Math.abs(a.points))} điểm
                      </span>
                      )
                    </p>
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-surface-container pt-3 text-caption text-on-surface-variant">
        <span>{items.length} giao dịch gần nhất</span>
        <button type="button" {...COMING_SOON} className="flex cursor-pointer items-center gap-0.5 font-semibold text-primary hover:underline">
          Xem nhật ký kiểm toán
          <Icon name="chevron_right" size={16} />
        </button>
      </div>
    </section>
  )
}

// ---------------- Trạng thái rỗng (Stitch "Admin Dashboard - Refined Gradient UI") ----------------

function EmptyDashboard({ data, onLogout, onOpenShifts }: { data: Dashboard; onLogout: () => void; onOpenShifts: () => void }) {
  const { setup } = data
  const steps = [
    {
      done: setup.pointConfig,
      title: 'Cài đặt tỷ lệ tích điểm',
      text: 'Thiết lập quy tắc chuyển đổi tiêu chuẩn (ví dụ: 10.000₫ thanh toán giờ chơi = 1 điểm tích lũy).',
      cta: 'Đến cấu hình',
      icon: 'conversion_path',
      badge: 'from-[#0F5132] via-[#047857] to-[#2563EB]',
      link: 'text-emerald-700',
    },
    {
      done: setup.pos,
      title: 'Đồng bộ POS bàn Pocket / Carom',
      text: 'Ghép nối phần mềm tính tiền của câu lạc bộ để tự động tích điểm cho hội viên.',
      cta: 'Kết nối POS',
      icon: 'point_of_sale',
      badge: 'from-[#0F5132] via-[#0284C7] to-[#3B82F6]',
      link: 'text-blue-700',
    },
    {
      done: setup.campaign,
      title: 'Phát hành Voucher chào mừng',
      text: 'Tạo mã giảm giá giờ chơi đầu tiên nhằm kích thích hội viên mới quay lại trải nghiệm bàn bida.',
      cta: 'Tạo Voucher',
      icon: 'confirmation_number',
      badge: 'from-[#0F5132] via-[#4F46E5] to-[#7C3AED]',
      link: 'text-indigo-700',
    },
  ]
  return (
    <>
      <section aria-label="Chỉ số tổng quan" className="stagger grid grid-cols-1 gap-space-lg sm:grid-cols-2">
        <EmptyKpi label="Hội viên mới gia nhập" value={<CountUp value={data.customers.new} format={fmtPoints} />} unit="thành viên" icon="person_add" note="Chờ hội viên đầu tiên trong kỳ" tone="indigo" />
        <EmptyKpi label="Điểm thưởng đã cấp" value={<CountUp value={data.points.issued} format={fmtPoints} />} unit="điểm" icon="stars" note="Chưa có lịch sử tích điểm" tone="amber" />
      </section>

      <StaffToday onLogout={onLogout} onOpen={onOpenShifts} className="" />

      <section
        aria-labelledby="empty-title"
        className="relative flex w-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-surface-container-lowest p-space-lg shadow-[0_4px_24px_-4px_rgba(0,0,0,0.06),0_12px_24px_-8px_rgba(15,81,50,0.05)] lg:p-space-xl"
      >
        <div aria-hidden="true" className="pointer-events-none absolute -top-24 -right-24 h-96 w-96 rounded-full bg-[radial-gradient(circle,rgba(16,185,129,0.25)_0%,rgba(99,102,241,0.15)_50%,transparent_70%)] opacity-50 blur-3xl" />
        <div className="z-10 mx-auto my-space-md flex max-w-2xl flex-col items-center text-center">
          <BilliardIllustration />
          <span className="mb-space-sm inline-flex items-center gap-2 rounded-full border border-emerald-200/80 bg-gradient-to-br from-[#ECFDF5] to-[#EEF2FF] px-3.5 py-1.5 text-label-badge text-emerald-800 shadow-[0_2px_8px_rgba(16,185,129,0.12)]">
            <span className="h-2 w-2 rounded-full bg-emerald-500 shadow-[0_0_6px_#10b981]" />
            Hệ thống Điểm Hẹn CRM đã sẵn sàng vận hành
          </span>
          <h2 id="empty-title" className="mb-space-xs text-2xl font-bold tracking-tight text-on-surface md:text-3xl">
            Chưa có dữ liệu vận hành trong chu kỳ này
          </h2>
          <p className="mb-space-lg max-w-xl text-body-regular leading-relaxed text-on-surface-variant">
            Hãy bắt đầu nạp danh sách hội viên cũ từ file Excel hoặc kết nối máy POS thu ngân để tự động đồng bộ hóa đơn và điểm thưởng
            cho các bàn Pocket &amp; Carom.
          </p>
          <div className="flex w-full flex-col items-center justify-center gap-space-md sm:flex-row">
            <button
              type="button"
              {...COMING_SOON}
              className="flex w-full cursor-pointer items-center justify-center gap-space-xs rounded-xl bg-gradient-to-br from-[#0B3D26] via-[#0F5132] to-[#1E40AF] px-6 py-2.5 text-body-sm font-semibold text-white shadow-[0_4px_16px_-2px_rgba(15,81,50,0.4)] sm:w-auto"
            >
              <Icon name="upload_file" size={18} className="text-emerald-200" />
              Nhập danh sách khách hàng (.xlsx)
            </button>
            <button
              type="button"
              {...COMING_SOON}
              className="flex w-full cursor-pointer items-center justify-center gap-space-xs rounded-xl border border-amber-300/80 bg-gradient-to-br from-[#FEF3C7] via-[#FDE68A] to-[#F59E0B] px-6 py-2.5 text-body-sm font-semibold text-amber-950 shadow-sm sm:w-auto"
            >
              <Icon name="tune" size={18} className="text-amber-900" />
              Cấu hình quy tắc tích điểm
            </button>
          </div>
        </div>

        <div className="z-10 mt-space-xl rounded-xl border border-white/10 bg-gradient-to-b from-white/[0.06] to-white/[0.02] p-space-md">
          <div className="mb-space-md flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-body-semibold text-on-surface">
              <Icon name="rocket_launch" size={20} className="text-amber-500" />3 Bước khởi động nhanh dành cho Boss Admin
            </h3>
            <span
              aria-label={`Tiến độ ${setup.done}/${setup.total}`}
              className="rounded-full border border-white/10 bg-surface-container-low px-2.5 py-1 text-caption font-medium text-on-surface-variant"
            >
              Đã hoàn thành {setup.done}/{setup.total}
            </span>
          </div>
          <ol className="grid grid-cols-1 gap-space-md md:grid-cols-3">
            {steps.map((s, i) => (
              <li
                key={s.title}
                aria-label={`Bước ${i + 1}: ${s.title}${s.done ? ' (đã hoàn thành)' : ''}`}
                className="flex flex-col rounded-xl border border-white/10 bg-surface-container-lowest p-space-md shadow-sm"
              >
                <div className="mb-space-sm flex items-center justify-between">
                  <span className={`flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br text-xs font-bold text-white shadow-sm ${s.badge}`}>
                    {s.done ? <Icon name="check" size={16} /> : i + 1}
                  </span>
                  <Icon name={s.icon} size={18} className="text-outline" />
                </div>
                <h4 className="mb-1 text-body-sm font-semibold text-on-surface">{s.title}</h4>
                <p className="mb-space-md text-caption leading-relaxed text-on-surface-variant">{s.text}</p>
                {s.done ? (
                  <span className="mt-auto flex items-center gap-1 text-caption font-semibold text-emerald-700">
                    <Icon name="check_circle" size={14} />
                    Đã hoàn thành
                  </span>
                ) : (
                  <button type="button" {...COMING_SOON} className={`mt-auto flex cursor-pointer items-center gap-1 text-caption font-medium ${s.link}`}>
                    {s.cta}
                    <Icon name="arrow_forward" size={12} />
                  </button>
                )}
              </li>
            ))}
          </ol>
        </div>
      </section>
    </>
  )
}

const EMPTY_TONES = {
  emerald: { icon: 'text-emerald-700', bg: 'from-[#ECFDF5] via-[#D1FAE5] to-[#E0E7FF] border-emerald-300/40', note: 'text-emerald-600' },
  blue: { icon: 'text-blue-700', bg: 'from-[#EFF6FF] via-[#DBEAFE] to-[#E0E7FF] border-blue-300/40', note: 'text-blue-500' },
  indigo: { icon: 'text-indigo-700', bg: 'from-[#EEF2FF] via-[#E0E7FF] to-[#F5F3FF] border-indigo-300/40', note: 'text-indigo-500' },
  amber: { icon: 'text-amber-700', bg: 'from-[#FFFBEB] via-[#FEF3C7] to-[#FDE68A] border-amber-300/50', note: 'text-amber-500' },
} as const

function EmptyKpi({
  label,
  value,
  unit,
  icon,
  note,
  tone,
}: {
  label: string
  value: ReactNode
  unit: string
  icon: string
  note: string
  tone: keyof typeof EMPTY_TONES
}) {
  const t = EMPTY_TONES[tone]
  return (
    <div className="card-hover relative flex flex-col justify-between overflow-hidden rounded-xl border border-white/10 bg-surface-container-lowest p-space-md shadow-[0_4px_20px_-4px_rgba(0,0,0,0.05),0_10px_15px_-3px_rgba(15,81,50,0.03)]">
      <div className="relative z-10 flex items-start justify-between">
        <div className="flex flex-col">
          <span className="text-body-sm font-medium text-on-surface-variant">{label}</span>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className="text-2xl font-bold tracking-tight text-on-surface">{value}</span>
            <span className="text-sm font-medium text-outline">{unit}</span>
          </div>
        </div>
        <div className={`flex h-11 w-11 items-center justify-center rounded-xl border bg-gradient-to-br shadow-sm ${t.bg}`}>
          <Icon name={icon} size={20} className={t.icon} />
        </div>
      </div>
      <div className="mt-space-md flex items-center gap-1.5 text-caption text-outline">
        <Icon name="schedule" size={14} className={t.note} />
        {note}
      </div>
    </div>
  )
}

// Hình bàn bida trong trạng thái rỗng (SVG chép từ Stitch)
function BilliardIllustration() {
  return (
    <div aria-hidden="true" className="relative mb-space-md flex h-36 w-36 items-center justify-center">
      <div className="absolute inset-2 rounded-full bg-gradient-to-br from-[#10B981] to-[#6366F1] opacity-30 blur-md" />
      <svg className="relative z-10 h-32 w-32 drop-shadow-lg" fill="none" viewBox="0 0 120 120">
        <circle cx="60" cy="60" fill="#F0FDF4" r="54" stroke="#DCFCE7" strokeWidth="1.5" />
        <rect fill="#0F5132" height="56" rx="8" width="76" x="22" y="32" />
        <rect fill="#003820" height="48" rx="5" width="68" x="26" y="36" />
        {[28, 60, 92].flatMap((x) => [38, 82].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} fill="#121C2A" r="2.5" />))}
        <circle cx="60" cy="60" fill="#121C2A" r="14" />
        <circle cx="60" cy="60" fill="#FFFFFF" r="6" />
        <text dominantBaseline="middle" fill="#121C2A" fontFamily="Inter, sans-serif" fontSize="8" fontWeight="700" textAnchor="middle" x="60" y="63">
          8
        </text>
        <circle cx="44" cy="54" fill="#FEBF14" r="6" />
        <circle cx="76" cy="66" fill="#BA1A1A" r="6" />
        <circle cx="48" cy="68" fill="#FFFFFF" r="5" />
        <line stroke="#FFDEA0" strokeLinecap="round" strokeWidth="3" x1="88" x2="68" y1="28" y2="48" />
        <line stroke="#404942" strokeLinecap="round" strokeWidth="2.5" x1="68" x2="65" y1="48" y2="51" />
      </svg>
    </div>
  )
}

// ---------------- Định dạng kỳ ----------------

function periodLabel(d: Dashboard) {
  if (d.period.range === 'today') return 'Hôm nay'
  if (d.period.range === '7d') return '7 ngày qua'
  if (d.period.range === '30d') return '30 ngày qua'
  return 'Kỳ đã chọn'
}

// "22/11/2026" hoặc "16/11/2026 – 22/11/2026" (to là mốc không bao gồm → lùi 1 ms)
function periodRangeText(d: Dashboard) {
  const from = fmtDate(d.period.from)
  const to = fmtDate(new Date(Date.parse(d.period.to) - 1))
  return from === to ? from : `${from} – ${to}`
}
