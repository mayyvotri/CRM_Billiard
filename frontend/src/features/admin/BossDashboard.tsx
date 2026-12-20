import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getDashboard } from '../../api/reports'
import type { Dashboard, DashboardActivity, DashboardCampaign, DashboardQuery, DashboardRange, DashboardTopCustomer } from '../../api/reports'
import { Icon } from '../../components/Icon'
import { COMING_SOON, DEFAULT_ERROR, ERROR_MESSAGES, fmtDate, fmtPoints, fmtTime, tierLabel, txMeta, vnDateKey } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'

// Màn M30 Dashboard quản trị (UC-54), Boss. Theo quyết định của người dùng:
// - Kỳ có dữ liệu → bố cục Stitch "Tổng Quan Dashboard Quản Trị Boss" (52c0937fb1b0456396ff875b468fe0af)
// - Kỳ rỗng (isEmpty) → bố cục Stitch "Admin Dashboard (Refined Gradient UI)" (d5a2b3b9a0b34ec0a759df8ea2fcf2db)
// - Doanh thu / hoá đơn / biểu đồ doanh thu / khu vực / ca: chưa có module hoá đơn → hiện 0 / trạng thái trống, KHÔNG số liệu giả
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
    <AdminLayout page="dashboard" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        {data && !data.isEmpty && <Hero name={user.fullName} data={data} />}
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

        {data && data.isEmpty && <EmptyDashboard data={data} />}
        {data && !data.isEmpty && <FullDashboard data={data} />}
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
          <div className="hidden h-6 w-px bg-surface-container-highest sm:block" />
          {/* Khu vực / ca: cần module hoá đơn (UC-17) và ca làm (UC-70) */}
          <LockedSelect label="Lọc theo khu vực" text="Tất cả khu vực (Pocket & Carom)" />
          <LockedSelect label="Lọc theo ca" text="Toàn ngày (tất cả ca)" />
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

function LockedSelect({ label, text }: { label: string; text: string }) {
  return (
    <div className="relative" title="Sắp ra mắt: cần dữ liệu hóa đơn và ca làm việc">
      <select
        aria-label={label}
        disabled
        className="h-10 cursor-not-allowed appearance-none rounded-xl bg-surface-container-low pr-8 pl-3.5 text-body-sm font-medium text-on-surface-variant"
      >
        <option>{text}</option>
      </select>
      <Icon name="expand_more" size={18} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-outline" />
    </div>
  )
}

// ---------------- Trạng thái có dữ liệu ----------------

function Hero({ name, data }: { name: string; data: Dashboard }) {
  const label = periodLabel(data)
  return (
    <div className="relative overflow-hidden rounded-[24px] bg-gradient-to-r from-[#6366F1] via-[#7557F4] to-[#8B5CF6] p-6 text-white shadow-xl shadow-[#6366F1]/15 lg:p-8">
      <div aria-hidden="true" className="pointer-events-none absolute -top-24 -right-16 h-80 w-80 rounded-full bg-white/10 blur-3xl" />
      <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 left-1/3 h-96 w-96 rounded-full bg-secondary-container/15 blur-3xl" />
      <div className="relative z-10 flex flex-col gap-6 xl:flex-row xl:items-center xl:justify-between">
        <div className="max-w-3xl space-y-2">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/15 px-3 py-1 text-caption font-semibold tracking-wide backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            Billiards &amp; Lounge CRM
          </div>
          <h1 className="text-headline-xl-mobile text-white md:text-headline-xl">Chào Boss {name} 👋</h1>
          <p className="text-body-regular leading-relaxed text-white/90">
            {label} có{' '}
            <span className="font-semibold text-white underline decoration-white/40 underline-offset-4">{fmtPoints(data.customers.new)} khách mới</span>,{' '}
            <span className="font-semibold text-white">{fmtPoints(data.customers.active)} khách có giao dịch điểm</span> và{' '}
            <span className="font-semibold text-amber-200">{fmtPoints(data.points.issued)} điểm</span> được phát hành.
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1 text-caption text-white/80">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/15 px-2.5 py-1 backdrop-blur-sm">
              <Icon name="calendar_today" size={15} className="text-amber-300" />
              {periodRangeText(data)}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-black/15 px-2.5 py-1 backdrop-blur-sm">
              <Icon name="confirmation_number" size={15} className="text-emerald-300" />
              {data.campaigns.length} chiến dịch đang chạy
            </span>
          </div>
        </div>
        <nav aria-label="Thao tác nhanh" className="grid shrink-0 grid-cols-2 gap-2.5 sm:grid-cols-4 xl:w-[380px] xl:grid-cols-2">
          {[
            { icon: 'point_of_sale', label: 'Tạo đơn POS' },
            { icon: 'bolt', label: 'Tạo chiến dịch', tone: 'bg-amber-400/30 text-amber-200' },
            { icon: 'publish', label: 'Import dữ liệu' },
            { icon: 'analytics', label: 'Xem báo cáo' },
          ].map((a) => (
            <button
              key={a.label}
              type="button"
              {...COMING_SOON}
              className="group flex cursor-pointer items-center gap-2.5 rounded-xl border border-white/20 bg-white/15 px-3.5 py-2.5 text-white backdrop-blur-md transition-all hover:border-white/40 hover:bg-white/25"
            >
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${a.tone ?? 'bg-white/20'}`}>
                <Icon name={a.icon} size={18} />
              </span>
              <span className="truncate text-body-sm font-medium">{a.label}</span>
            </button>
          ))}
        </nav>
      </div>
    </div>
  )
}

function FullDashboard({ data }: { data: Dashboard }) {
  const { customers, points, revenue } = data
  const compare = data.period.range === 'today' ? 'so với hôm qua' : 'so với kỳ trước'
  // Tăng trưởng hội viên = khách mới / số khách đầu kỳ
  const base = customers.total - customers.new
  const growth = base > 0 ? Math.round((customers.new / base) * 1000) / 10 : null

  return (
    <>
      <section aria-label="Chỉ số khách hàng" className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Tổng khách hàng" value={<CountUp value={customers.total} format={fmtPoints} />} icon="group" gradient="from-[#6366F1] to-[#8B5CF6]">
          <span className="text-on-surface-variant">Hồ sơ đang hoạt động</span>
        </StatCard>
        <StatCard label="Khách hàng mới" value={<CountUp value={customers.new} format={fmtPoints} />} unit="hội viên" icon="person_add" gradient="from-[#0EA5E9] to-[#06B6D4]">
          <Trend value={customers.newChangePercent} label={compare} />
        </StatCard>
        <StatCard label="Khách có giao dịch" value={<CountUp value={customers.active} format={fmtPoints} />} unit="khách" icon="vital_signs" gradient="from-[#F43F5E] to-[#FB7185]">
          <Trend value={customers.activeChangePercent} label={compare} />
        </StatCard>
        <StatCard
          label="Tăng trưởng hội viên"
          value={growth === null ? '—' : `+${String(growth).replace('.', ',')}%`}
          valueClass="text-primary"
          icon="trending_up"
          gradient="from-[#10B981] to-[#059669]"
        >
          <span className="text-on-surface-variant">Khách mới / số khách đầu kỳ</span>
        </StatCard>
      </section>

      <section aria-label="Chỉ số tài chính và điểm" className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MiniCard label="Doanh thu thực nhận" icon="payments" tone="bg-emerald-50 text-emerald-700">
          <div className="mt-2 text-kpi-number font-bold text-on-surface">
            <CountUp value={revenue.total} format={fmtPoints} />
            <span className="text-headline-sm font-semibold">đ</span>
          </div>
          <NoInvoiceNote available={revenue.available} />
        </MiniCard>
        <MiniCard label="Số lượng hóa đơn" icon="receipt_long" tone="bg-sky-50 text-sky-700">
          <div className="mt-2 text-kpi-number font-bold text-on-surface">
            <CountUp value={revenue.invoiceCount} format={fmtPoints} /> <span className="text-headline-sm font-medium text-on-surface-variant">hóa đơn</span>
          </div>
          <NoInvoiceNote available={revenue.available} />
        </MiniCard>
        <MiniCard label="Điểm phát hành" icon="loyalty" tone="bg-amber-50 text-amber-700">
          <div className="mt-2 text-kpi-number font-bold text-amber-600" data-testid="points-issued">
            +<CountUp value={points.issued} format={fmtPoints} /> <span className="text-headline-sm font-medium">điểm</span>
          </div>
          <div className="mt-2 flex items-center justify-between text-caption">
            <span className="text-on-surface-variant">Tích điểm + điều chỉnh cộng</span>
            <Trend value={points.issuedChangePercent} />
          </div>
        </MiniCard>
        <MiniCard label="Điểm đã tiêu / đổi" icon="redeem" tone="bg-indigo-50 text-indigo-700">
          <div className="mt-2 text-kpi-number font-bold text-indigo-600" data-testid="points-spent">
            {points.spent > 0 ? '−' : ''}
            <CountUp value={points.spent} format={fmtPoints} /> <span className="text-headline-sm font-medium">điểm</span>
          </div>
          <div className="mt-2 flex items-center justify-between text-caption">
            <span className="text-on-surface-variant">Đổi quà &amp; voucher</span>
            <Trend value={points.spentChangePercent} />
          </div>
        </MiniCard>
      </section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <Panel
          className="xl:col-span-8"
          title="Biến động Doanh thu & Khách hàng theo giờ"
          subtitle="Khung giờ hoạt động từ 08:00 đến 23:00"
        >
          <EmptyChart height="h-[260px]" icon="show_chart" />
        </Panel>
        <Panel className="xl:col-span-4" title="Cơ cấu Doanh Thu & Hóa Đơn" subtitle="Tỷ trọng đóng góp theo từng mảng kinh doanh" small>
          <div className="relative my-4 flex items-center justify-center">
            <svg viewBox="0 0 120 120" className="h-40 w-40" aria-hidden="true">
              <circle cx="60" cy="60" r="46" fill="none" stroke="var(--color-surface-container)" strokeWidth="16" />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="text-[11px] font-medium text-on-surface-variant uppercase">Tổng thực thu</span>
              <span className="text-body-semibold font-bold text-on-surface">{fmtVnd(revenue.total)}</span>
            </div>
          </div>
          <p className="border-t border-surface-container pt-2 text-center text-caption text-on-surface-variant">Chưa có dữ liệu hóa đơn để chia cơ cấu.</p>
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <Panel className="xl:col-span-7" title="Hiệu Suất: Pocket vs Carom" subtitle="So sánh doanh số giờ chơi theo khu vực">
          <EmptyChart height="h-[200px]" icon="bar_chart" />
        </Panel>
        <CampaignCard campaigns={data.campaigns} />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <TopCustomers rows={data.topCustomers} total={customers.total} periodLabel={periodLabel(data)} />
        <RecentActivities items={data.recentActivities} generatedAt={data.generatedAt} />
      </div>
    </>
  )
}

function StatCard({
  label,
  value,
  unit,
  icon,
  gradient,
  valueClass = 'text-on-surface',
  children,
}: {
  label: string
  value: ReactNode
  unit?: string
  icon: string
  gradient: string
  valueClass?: string
  children: ReactNode
}) {
  return (
    <div className="card-hover relative overflow-hidden rounded-2xl bg-surface-container-lowest p-5 shadow-sm">
      <div className="flex items-start justify-between">
        <div>
          <span className="text-caption font-medium text-on-surface-variant">{label}</span>
          <div className={`mt-1 text-kpi-number tracking-tight ${valueClass}`}>
            {value}
            {unit && <span className="text-body-sm font-normal text-on-surface-variant"> {unit}</span>}
          </div>
        </div>
        <div className={`flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-tr text-white shadow-sm ${gradient}`}>
          <Icon name={icon} size={22} />
        </div>
      </div>
      <div className="mt-3 flex items-center gap-1 text-caption">{children}</div>
    </div>
  )
}

function MiniCard({ label, icon, tone, children }: { label: string; icon: string; tone: string; children: ReactNode }) {
  return (
    <div className="card-hover rounded-2xl bg-surface-container-lowest p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <span className="text-caption font-medium tracking-wider text-on-surface-variant uppercase">{label}</span>
        <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${tone}`}>
          <Icon name={icon} size={18} />
        </span>
      </div>
      {children}
    </div>
  )
}

function NoInvoiceNote({ available }: { available: boolean }) {
  if (available) return null
  return (
    <div className="mt-2 flex items-center gap-1 text-caption text-on-surface-variant">
      <Icon name="schedule" size={14} className="text-outline" />
      Chưa có hóa đơn
    </div>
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

function Panel({
  title,
  subtitle,
  className = '',
  small = false,
  children,
}: {
  title: string
  subtitle: string
  className?: string
  small?: boolean
  children: ReactNode
}) {
  return (
    <section aria-label={title} className={`flex flex-col rounded-2xl bg-surface-container-lowest p-6 shadow-sm ${className}`}>
      <h2 className={small ? 'text-body-semibold font-bold text-on-surface' : 'text-headline-sm font-bold text-on-surface'}>{title}</h2>
      <p className="mb-4 text-caption text-on-surface-variant">{subtitle}</p>
      {children}
    </section>
  )
}

function EmptyChart({ height, icon }: { height: string; icon: string }) {
  return (
    <div className={`flex ${height} flex-col items-center justify-center gap-1 rounded-xl bg-surface-container-low/60 text-center`}>
      <Icon name={icon} size={32} className="text-outline" />
      <span className="text-body-sm font-medium text-on-surface">Chưa có dữ liệu hóa đơn</span>
      <span className="max-w-xs text-caption text-on-surface-variant">Biểu đồ sẽ hiển thị khi hệ thống ghi nhận hóa đơn từ quầy POS.</span>
    </div>
  )
}

// UC-51: chiến dịch đang chạy (lấy chiến dịch sắp hết hạn nhận nhất)
function CampaignCard({ campaigns }: { campaigns: DashboardCampaign[] }) {
  const c = campaigns[0]
  const r = 40
  const circ = 2 * Math.PI * r
  return (
    <section aria-label="Chiến dịch đang chạy" className="flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-6 shadow-sm xl:col-span-5">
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
                <circle cx="50" cy="50" r={r} fill="none" stroke="var(--color-surface-container)" strokeWidth="10" />
                <circle
                  cx="50"
                  cy="50"
                  r={r}
                  fill="none"
                  stroke="#6366F1"
                  strokeWidth="10"
                  strokeLinecap="round"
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
              <Row label="Đã sử dụng:" value={`${fmtPoints(c.usedCount)} mã`} valueClass="text-[#6366F1]" />
              <Row label="Còn lại:" value={`${fmtPoints(c.remainingQuantity)} / ${fmtPoints(c.totalQuantity)} mã`} valueClass="text-emerald-700" />
            </dl>
          </div>
          <div className="flex items-center justify-between border-t border-surface-container pt-3">
            <span className="rounded-lg bg-emerald-50 px-2.5 py-1 text-caption font-bold text-emerald-800">
              Hạn nhận: {fmtDate(c.claimEndAt)}
              {campaigns.length > 1 && ` · +${campaigns.length - 1} chiến dịch khác`}
            </span>
            <button type="button" {...COMING_SOON} className="inline-flex cursor-pointer items-center gap-1 text-body-sm font-semibold text-[#6366F1] hover:text-[#4f46e5]">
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

const AVATAR_TONES = ['from-[#6366F1] to-[#8B5CF6]', 'from-amber-500 to-amber-600', 'from-slate-600 to-slate-800', 'from-rose-400 to-rose-600', 'from-emerald-500 to-emerald-700']

function TopCustomers({ rows, total, periodLabel: label }: { rows: DashboardTopCustomer[]; total: number; periodLabel: string }) {
  return (
    <section aria-label="Khách hàng nổi bật" className="flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-6 shadow-sm xl:col-span-7">
      <div>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-headline-sm font-bold text-on-surface">Khách Hàng Nổi Bật</h2>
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
                          {initials(c.fullName)}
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
  CLAIM_VOUCHER: 'bg-[#6366F1] text-white',
  REVERSAL: 'bg-error text-on-error',
  REDEEM_REFUND: 'bg-tertiary-container text-white',
  ADJUSTMENT: 'bg-primary text-on-primary',
}

function RecentActivities({ items, generatedAt }: { items: DashboardActivity[]; generatedAt: string }) {
  const today = vnDateKey(generatedAt)
  return (
    <section aria-label="Hoạt động gần đây" className="flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-6 shadow-sm xl:col-span-5">
      <div>
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-headline-sm font-bold text-on-surface">Hoạt Động Gần Đây</h2>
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

function EmptyDashboard({ data }: { data: Dashboard }) {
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
      text: 'Ghép nối phần mềm tính tiền của câu lạc bộ để tự động cập nhật doanh thu và thời lượng chơi.',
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
      <section aria-label="Chỉ số tổng quan" className="stagger grid grid-cols-1 gap-space-lg sm:grid-cols-2 lg:grid-cols-4">
        <EmptyKpi label="Doanh thu chu kỳ" value={<CountUp value={data.revenue.total} format={fmtPoints} />} unit="₫" icon="payments" note="Đang đợi giao dịch đầu tiên" tone="emerald" />
        <EmptyKpi label="Hóa đơn trong kỳ" value={<CountUp value={data.revenue.invoiceCount} format={fmtPoints} />} unit="hóa đơn" icon="receipt_long" note="Chưa có hóa đơn từ quầy POS" tone="blue" />
        <EmptyKpi label="Hội viên mới gia nhập" value={<CountUp value={data.customers.new} format={fmtPoints} />} unit="thành viên" icon="person_add" note="Chờ hội viên đầu tiên trong kỳ" tone="indigo" />
        <EmptyKpi label="Điểm thưởng đã cấp" value={<CountUp value={data.points.issued} format={fmtPoints} />} unit="điểm" icon="stars" note="Chưa có lịch sử tích điểm" tone="amber" />
      </section>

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
