import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { createChurnCampaign, getCustomerReport, getPointsReport, getReportSchedule } from '../../api/reports'
import type { CustomerReport, Granularity, PointsReport, ReportFilters, ReportSchedule } from '../../api/reports'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtPoints, tierLabel, vnDateKey } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { genericError } from './adminUiUtils'
import { ExportDialog, ScheduleDialog } from './ReportCenterDialogs'

// Màn M31 "Báo Cáo & Thống Kê Chuyên Sâu" (UC-56 → UC-59), chỉ Boss (report.full / report.export).
// Thiết kế: Stitch d9d0cf22ee1a4e6cbdf072293e500812. Số liệu lấy hoàn toàn từ API (docs-api/reports.yaml);
// doanh thu do KiotViet tính nên không hiện ở đây (bỏ 29/12/2026); phần không có nguồn dữ liệu (công suất lấp đầy bàn, IoT đèn bàn, cohort chi tiết) được bỏ, không bịa số.

type Tab = 'customers' | 'points'
type Period = 'thisMonth' | 'lastMonth' | 'last7' | 'last30' | 'custom'
type Filters = { period: Period; from: string; to: string; granularity: Granularity; area: '' | 'POCKET' | 'CARAM' | 'LOUNGE' }
type Data = { tab: 'customers'; d: CustomerReport } | { tab: 'points'; d: PointsReport }
type Result = { key: string; data: Data | null; error: string | null }

const PERIODS: { value: Period; label: string }[] = [
  { value: 'thisMonth', label: 'Tháng này' },
  { value: 'lastMonth', label: 'Tháng trước' },
  { value: 'last7', label: '7 ngày qua' },
  { value: 'last30', label: '30 ngày qua' },
  { value: 'custom', label: 'Tùy chọn' },
]
const GRANULARITIES: { value: Granularity; label: string }[] = [
  { value: 'day', label: 'Ngày' },
  { value: 'week', label: 'Tuần' },
  { value: 'month', label: 'Tháng' },
]
const TABS: { value: Tab; label: string; icon: string }[] = [
  { value: 'customers', label: 'Khách hàng & Giữ chân (Retention)', icon: 'group_work' },
  { value: 'points', label: 'Điểm thưởng & Voucher', icon: 'stars' },
]

const fmtVnd = (n: number) => `${fmtPoints(n)} đ`
const fmtMillion = (n: number) => `${String(Math.round(n / 100_000) / 10).replace('.', ',')}M đ`
const fmtPct = (n: number | null) => (n === null ? '—' : `${String(n).replace('.', ',')}%`)
const ddmm = (key: string) => (key.length === 7 ? `${key.slice(5, 7)}/${key.slice(0, 4)}` : `${key.slice(8, 10)}/${key.slice(5, 7)}`)
const ddmmyyyy = (key: string) => `${key.slice(8, 10)}/${key.slice(5, 7)}/${key.slice(0, 4)}`
const addDays = (key: string, n: number) => new Date(Date.parse(`${key}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

// Kỳ báo cáo theo ngày giờ VN
function periodRange(period: Exclude<Period, 'custom'>, now = new Date()) {
  const today = vnDateKey(now)
  if (period === 'last7') return { from: addDays(today, -6), to: today }
  if (period === 'last30') return { from: addDays(today, -29), to: today }
  const first = `${today.slice(0, 8)}01`
  if (period === 'lastMonth') {
    const lastPrev = addDays(first, -1)
    return { from: `${lastPrev.slice(0, 8)}01`, to: lastPrev }
  }
  return { from: first, to: today }
}
const defaultFilters = (): Filters => ({ period: 'thisMonth', ...periodRange('thisMonth'), granularity: 'day', area: '' })
const toApiFilters = (f: Filters): ReportFilters => ({
  from: f.from,
  to: f.to,
  granularity: f.granularity,
  area: f.area || undefined,
})

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
  // "Tạo Campaign Kích Cầu" → mở wizard M27 với bản nháp vừa tạo
  onOpenWizard: (campaignId: string) => void
  pollMs?: number
}

export default function ReportCenter({ user, onLogout, onNavigate, onOpenWizard, pollMs }: Props) {
  const [tab, setTab] = useState<Tab>('customers')
  const [filters, setFilters] = useState<Filters>(defaultFilters)
  const [custom, setCustom] = useState({ from: filters.from, to: filters.to })
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [schedule, setSchedule] = useState<ReportSchedule | null>(null)
  const [dialog, setDialog] = useState<'export' | 'schedule' | null>(null)
  const [notice, setNotice] = useState<{ msg: string; error?: boolean } | null>(null)
  const [creating, setCreating] = useState(false)

  const apiFilters = toApiFilters(filters)
  const key = JSON.stringify([tab, apiFilters, reload])
  const loading = result?.key !== key
  const data = loading ? null : (result?.data ?? null)
  const error = loading ? null : (result?.error ?? null)

  // Hết phiên → về đăng nhập
  const handleAuth = useRef((err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogout()
      return true
    }
    return false
  })

  useEffect(() => {
    const ctrl = new AbortController()
    const f = JSON.parse(key)[1] as ReportFilters
    const load = async (): Promise<Data> => {
      if (tab === 'customers') return { tab, d: await getCustomerReport(f, ctrl.signal) }
      return { tab, d: await getPointsReport(f, ctrl.signal) }
    }
    load().then(
      (d) => setResult({ key, data: d, error: null }),
      (err) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setResult({ key, data: null, error: genericError(err, 'Bạn không có quyền xem báo cáo chuyên sâu.') })
      },
    )
    return () => ctrl.abort()
  }, [key, tab])

  useEffect(() => {
    const ctrl = new AbortController()
    getReportSchedule(ctrl.signal).then(setSchedule, () => {})
    return () => ctrl.abort()
  }, [])

  const patch = (p: Partial<Filters>) => setFilters((f) => ({ ...f, ...p }))
  const choosePeriod = (period: Period) => {
    if (period === 'custom') {
      setCustom({ from: filters.from, to: filters.to })
      patch({ period })
    } else patch({ period, ...periodRange(period) })
  }
  // TC-M31-04: "Đặt lại" → bộ lọc mặc định (tháng này, theo ngày, tất cả khu)
  const resetFilters = () => {
    const d = defaultFilters()
    setFilters(d)
    setCustom({ from: d.from, to: d.to })
  }

  async function createCampaign() {
    setCreating(true)
    try {
      const c = await createChurnCampaign()
      onOpenWizard(c.id)
    } catch (err) {
      if (!handleAuth.current(err)) {
        const empty = err instanceof ApiError && err.code === 'INVALID_STATE'
        setNotice({ msg: empty ? 'Hiện không có khách nào lâu không ghé để kích cầu.' : genericError(err, 'Bạn không có quyền tạo chiến dịch.'), error: true })
      }
    } finally {
      setCreating(false)
    }
  }

  return (
    <AdminLayout page="reports" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="mx-auto w-full max-w-[1600px] space-y-6 p-4 md:p-8">
        {/* Tiêu đề + tab */}
        <section className="rounded-2xl bg-surface-container-lowest p-5 shadow-sm md:p-6">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
            <div>
              <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-1.5 text-caption text-on-surface-variant">
                <Icon name="analytics" size={16} /> Báo cáo &amp; Phân tích <Icon name="chevron_right" size={14} />
                <span className="font-medium text-primary-container">Trung tâm Báo cáo Khách hàng &amp; Điểm thưởng</span>
                <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-label-badge text-tertiary">UC-56 → UC-59</span>
              </nav>
              <h1 className="mt-2 text-headline-lg font-bold tracking-tight text-primary">Báo Cáo &amp; Thống Kê Chuyên Sâu</h1>
              <p className="mt-1 max-w-2xl text-body-sm text-on-surface-variant">
                Tăng trưởng hội viên, vòng quay điểm tích lũy và hiệu quả chiến dịch voucher.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setDialog('schedule')}
                className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface-container-low px-4 py-2.5 text-body-sm-medium text-on-surface hover:bg-surface-container"
              >
                <Icon name="schedule_send" size={18} className="text-tertiary" /> Lập lịch gửi tự động{' '}
                <span className="rounded-md bg-surface-container-lowest px-1.5 py-0.5 text-label-badge text-on-surface-variant">
                  {schedule?.enabled ? schedule.time : 'Tắt'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setDialog('export')}
                className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm-medium text-on-primary shadow-sm hover:bg-primary"
              >
                <Icon name="bolt" size={18} className="text-secondary-container" /> Xuất Excel / CSV (Export)
              </button>
            </div>
          </div>
          <div role="tablist" aria-label="Nhóm báo cáo" className="mt-5 flex gap-1 overflow-x-auto border-b border-surface-container">
            {TABS.map((t) => (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={tab === t.value}
                onClick={() => setTab(t.value)}
                className={`flex shrink-0 cursor-pointer items-center gap-2 border-b-2 px-3 py-2.5 text-body-sm-medium whitespace-nowrap ${
                  tab === t.value ? 'border-primary-container text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'
                }`}
              >
                <Icon name={t.icon} size={18} />
                {t.label}
              </button>
            ))}
          </div>
        </section>

        {notice && (
          <div role={notice.error ? 'alert' : 'status'} className={`flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-body-sm ${notice.error ? 'bg-error-container text-on-error-container' : 'bg-primary-container/10 text-primary'}`}>
            <span>{notice.msg}</span>
            <button type="button" aria-label="Đóng thông báo" onClick={() => setNotice(null)} className="cursor-pointer">
              <Icon name="close" size={18} />
            </button>
          </div>
        )}

        {/* Bộ lọc */}
        <section aria-label="Bộ lọc báo cáo" className="space-y-3 rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex h-10 items-center gap-2 rounded-xl bg-surface-container-low px-3 text-body-sm-medium text-on-surface">
              <Icon name="calendar_month" size={18} className="text-outline" />
              <span className="sr-only">Kỳ báo cáo</span>
              <select aria-label="Kỳ báo cáo" value={filters.period} onChange={(e) => choosePeriod(e.target.value as Period)} className="cursor-pointer bg-transparent focus:outline-none">
                {PERIODS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
              <span className="text-on-surface-variant">
                {ddmmyyyy(filters.from)} - {ddmmyyyy(filters.to)}
              </span>
            </label>
            {/* Báo cáo điểm & voucher chỉ lọc theo kỳ */}
            {tab === 'customers' && (
              <>
                <div role="group" aria-label="Độ chi tiết" className="inline-flex rounded-xl bg-surface-container-low p-1 text-body-sm font-medium">
                  {GRANULARITIES.map((g) => (
                    <button
                      key={g.value}
                      type="button"
                      aria-pressed={filters.granularity === g.value}
                      onClick={() => patch({ granularity: g.value })}
                      className={`cursor-pointer rounded-lg px-3 py-1 ${filters.granularity === g.value ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant'}`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
                <select
                  aria-label="Khu vực"
                  value={filters.area}
                  onChange={(e) => patch({ area: e.target.value as Filters['area'] })}
                  className="h-10 min-w-56 cursor-pointer rounded-xl bg-surface-container-low px-3 text-body-sm text-on-surface"
                >
                  <option value="">Tất cả khu vực (Pocket, Carom &amp; Lounge)</option>
                  <option value="POCKET">Khu Pocket</option>
                  <option value="CARAM">Khu Carom</option>
                  <option value="LOUNGE">Khu Lounge &amp; Bar</option>
                </select>
              </>
            )}
          </div>
          {filters.period === 'custom' && (
            <form
              aria-label="Khoảng thời gian tùy chọn"
              onSubmit={(e) => {
                e.preventDefault()
                patch({ from: custom.from, to: custom.to })
              }}
              className="flex flex-wrap items-end gap-2"
            >
              <label className="flex flex-col gap-1 text-caption text-on-surface-variant">
                Từ ngày
                <input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} className="h-10 rounded-xl bg-surface-container-low px-3 text-body-sm text-on-surface" />
              </label>
              <label className="flex flex-col gap-1 text-caption text-on-surface-variant">
                Đến ngày
                <input type="date" value={custom.to} min={custom.from || undefined} onChange={(e) => setCustom({ ...custom, to: e.target.value })} className="h-10 rounded-xl bg-surface-container-low px-3 text-body-sm text-on-surface" />
              </label>
              <button
                type="submit"
                disabled={!custom.from || !custom.to || custom.to < custom.from}
                className="h-10 cursor-pointer rounded-xl bg-primary-container px-4 text-body-sm font-semibold text-on-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                Áp dụng
              </button>
            </form>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="flex items-center gap-3 text-caption">
              <button type="button" onClick={() => setReload((n) => n + 1)} className="flex cursor-pointer items-center gap-1 text-on-surface-variant hover:text-on-surface">
                <Icon name="sync" size={16} /> Làm mới
              </button>
              <button type="button" onClick={resetFilters} className="flex cursor-pointer items-center gap-1 font-semibold text-primary-container hover:text-primary">
                <Icon name="restart_alt" size={16} /> Đặt lại
              </button>
            </div>
          </div>
        </section>

        {loading && (
          <div role="status" className="rounded-2xl bg-surface-container-lowest p-10 text-center text-body-sm text-on-surface-variant shadow-sm">
            Đang tải báo cáo...
          </div>
        )}
        {error && (
          <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl bg-surface-container-lowest p-10 text-center shadow-sm">
            <Icon name="error" size={32} className="text-error" />
            <p className="text-body-sm text-on-surface">{error}</p>
            <button type="button" onClick={() => setReload((n) => n + 1)} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary">
              Thử lại
            </button>
          </div>
        )}
        {data?.tab === 'customers' && <CustomersTab d={data.d} creating={creating} onCreateCampaign={createCampaign} />}
        {data?.tab === 'points' && <PointsTab d={data.d} />}
      </div>

      {dialog === 'export' && (
        <ExportDialog
          filters={apiFilters}
          pollMs={pollMs}
          onClose={() => setDialog(null)}
          onAuthError={(err) => handleAuth.current(err)}
          onDone={(filename) => {
            setDialog(null)
            setNotice({ msg: `Đã tạo và tải xuống ${filename}.` })
          }}
        />
      )}
      {dialog === 'schedule' && (
        <ScheduleDialog
          initial={schedule}
          onClose={() => setDialog(null)}
          onAuthError={(err) => handleAuth.current(err)}
          onSaved={(s) => {
            setSchedule(s)
            setDialog(null)
            setNotice({ msg: s.enabled ? `Đã bật gửi báo cáo tự động lúc ${s.time} tới ${s.recipients.length} email.` : 'Đã tắt gửi báo cáo tự động.' })
          }}
        />
      )}
    </AdminLayout>
  )
}

// ---------------- Khung dùng chung ----------------

function Panel({ title, subtitle, icon, aside, className = '', children }: { title: string; subtitle?: string; icon?: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col rounded-2xl bg-surface-container-lowest p-5 shadow-sm md:p-6 ${className}`}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-body-semibold font-bold text-on-surface">
            {icon && <Icon name={icon} size={20} className="text-primary-container" />}
            {title}
          </h2>
          {subtitle && <p className="text-caption text-on-surface-variant">{subtitle}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Kpi({ label, value, unit, icon, iconCls, children }: { label: string; value: ReactNode; unit?: string; icon: string; iconCls: string; children: ReactNode }) {
  return (
    <div className="card-hover rounded-2xl bg-surface-container-lowest p-5 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <span className="text-caption font-semibold tracking-wider text-on-surface-variant uppercase">{label}</span>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${iconCls}`}>
          <Icon name={icon} size={20} />
        </span>
      </div>
      <div className="mt-2 text-kpi-number tracking-tight text-on-surface">
        {value}
        {unit && <span className="text-body-sm font-normal text-on-surface-variant"> {unit}</span>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-on-surface-variant">{children}</div>
    </div>
  )
}

// ---------------- Tab Khách hàng (UC-56) ----------------

function CustomersTab({ d, creating, onCreateCampaign }: { d: CustomerReport; creating: boolean; onCreateCampaign: () => void }) {
  const k = d.kpis
  const max = Math.max(1, ...d.chart.map((b) => b.newCustomers + b.returningCustomers))
  const every = Math.max(1, Math.ceil(d.chart.length / 10))
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Khách có hóa đơn" value={<CountUp value={k.activeCustomers} format={fmtPoints} />} unit="khách" icon="groups" iconCls="bg-primary-container/10 text-primary-container">
          <span>Trung bình {String(k.averageVisits).replace('.', ',')} lượt/khách</span>
        </Kpi>
        <Kpi label="Khách mới" value={<CountUp value={k.newCustomers} format={fmtPoints} />} unit="khách" icon="person_add" iconCls="bg-secondary-fixed text-on-secondary-fixed">
          <span>{fmtPoints(k.newRegistrations)} hội viên đăng ký mới</span>
        </Kpi>
        <Kpi label="Khách quay lại" value={<CountUp value={k.returningCustomers} format={fmtPoints} />} unit="khách" icon="autorenew" iconCls="bg-tertiary-fixed text-on-tertiary-fixed-variant">
          <span className="font-semibold text-primary-container">Tỷ lệ giữ chân {fmtPct(k.retentionRate)}</span>
        </Kpi>
        <Kpi label="Cảnh báo churn" value={<CountUp value={d.churn.total} format={fmtPoints} />} unit="hội viên" icon="warning" iconCls="bg-error-container text-on-error-container">
          <span>Không ghé quá {d.churn.thresholdDays} ngày</span>
        </Kpi>
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Panel
          className="xl:col-span-2"
          title="Khách mới vs khách quay lại"
          subtitle="Phân tích hành vi ghé quán của hội viên để đánh giá mức độ gắn bó"
          icon="group_add"
          aside={<span className="rounded-full bg-secondary-fixed px-2.5 py-1 text-label-badge text-on-secondary-fixed">Giữ chân: {fmtPct(k.retentionRate)}</span>}
        >
          <div className="mb-3 flex flex-wrap gap-4 text-caption text-on-surface-variant">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-tertiary" /> Khách quay lại
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-primary-container" /> Khách mới
            </span>
          </div>
          {k.activeCustomers === 0 ? (
            <p className="flex h-56 items-center justify-center rounded-xl bg-surface-container-low/60 text-body-sm text-on-surface-variant">Chưa có khách hội viên phát sinh hóa đơn trong kỳ.</p>
          ) : (
            <>
              <div role="img" aria-label="Biểu đồ khách mới và quay lại" className="flex h-56 items-end gap-1 border-b border-surface-container">
                {d.chart.map((b) => (
                  <div key={b.start} title={`${ddmm(b.start)}: ${b.newCustomers} mới, ${b.returningCustomers} quay lại`} className="flex h-full min-w-0 flex-1 flex-col justify-end">
                    {b.returningCustomers > 0 && <div className="rounded-t bg-tertiary" style={{ height: `${(b.returningCustomers / max) * 100}%` }} />}
                    {b.newCustomers > 0 && <div className="bg-primary-container" style={{ height: `${(b.newCustomers / max) * 100}%` }} />}
                  </div>
                ))}
              </div>
              <div className="mt-1 flex gap-1 text-caption text-on-surface-variant">
                {d.chart.map((b, i) => (
                  <span key={b.start} className="flex min-w-0 flex-1 justify-center whitespace-nowrap">
                    {i % every === 0 ? ddmm(b.start) : ''}
                  </span>
                ))}
              </div>
            </>
          )}
        </Panel>
        <Panel
          title={`Cảnh báo churn (>${d.churn.thresholdDays} ngày)`}
          subtitle="Hội viên lâu không ghé câu lạc bộ, cần kích cầu"
          icon="warning"
          aside={<span className="rounded-full bg-error-container px-2.5 py-1 text-label-badge text-on-error-container">{d.churn.total} hội viên</span>}
        >
          {d.churn.items.length === 0 ? (
            <p className="flex-1 rounded-xl bg-surface-container-low p-4 text-center text-body-sm text-on-surface-variant">Chưa có hội viên nào quá {d.churn.thresholdDays} ngày không ghé.</p>
          ) : (
            <ul aria-label="Danh sách khách lâu không ghé" className="flex-1 space-y-2">
              {d.churn.items.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 rounded-xl bg-surface-container-low px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-1.5 text-body-sm-medium text-on-surface">
                      <span className="truncate">{c.fullName}</span>
                      <span className="rounded bg-secondary-container px-1.5 text-label-badge text-on-secondary-fixed">{tierLabel(c.customerTier)}</span>
                    </p>
                    <p className="text-caption text-on-surface-variant">
                      {c.phone} • Chi tiêu: {fmtMillion(c.totalSpent)}
                    </p>
                  </div>
                  <span className="shrink-0 text-caption font-semibold text-error" title={`Lần ghé gần nhất ${fmtDate(c.lastVisitAt)}`}>
                    {c.daysSinceVisit} ngày trước
                  </span>
                </li>
              ))}
            </ul>
          )}
          {d.churn.total > d.churn.items.length && <p className="mt-2 text-caption text-on-surface-variant">Và {d.churn.total - d.churn.items.length} hội viên khác.</p>}
          <button
            type="button"
            disabled={creating || d.churn.total === 0}
            onClick={onCreateCampaign}
            className="mt-4 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-secondary-fixed-dim to-secondary-container px-4 py-3 text-body-sm font-bold text-on-secondary-fixed shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon name="campaign" size={18} />
            {creating ? 'Đang tạo bản nháp...' : `Tạo Campaign Kích Cầu (${d.churn.total} khách)`}
          </button>
        </Panel>
      </div>
    </div>
  )
}

// ---------------- Tab Điểm & Voucher (UC-57) ----------------

function PointsTab({ d }: { d: PointsReport }) {
  const p = d.points
  const v = d.vouchers
  const maxFlow = Math.max(1, p.issued, p.spent)
  const maxReward = Math.max(1, ...d.topRewards.map((r) => r.count))
  const bestCampaign = d.campaigns[0]
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <section aria-label="Công nợ dự phòng tích điểm" className="flex flex-col rounded-2xl bg-gradient-to-br from-primary to-primary-container p-6 text-on-primary shadow-sm">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-caption font-semibold tracking-wider text-on-primary/80 uppercase">Công nợ dự phòng tích điểm</h2>
          <span className="rounded-full bg-secondary-container px-2.5 py-1 text-label-badge text-on-secondary-fixed">1 Điểm = {fmtPoints(p.pointValue)}đ</span>
        </div>
        <p className="mt-3 text-headline-xl">
          {fmtPoints(p.outstanding)} <span className="text-body-regular font-normal text-on-primary/80">Điểm</span>
        </p>
        <p className="text-body-sm font-semibold text-secondary-container">Tương đương: {fmtVnd(p.liability)} quỹ quà thưởng</p>
        <div className="mt-6 space-y-4 text-caption">
          <div>
            <div className="flex justify-between">
              <span className="text-on-primary/80">Điểm phát hành (+) trong kỳ</span>
              <span className="font-bold">{p.issued ? '+' : ''}{fmtPoints(p.issued)} điểm</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-on-primary/20">
              <div className="h-1.5 rounded-full bg-secondary-container" style={{ width: `${(p.issued / maxFlow) * 100}%` }} />
            </div>
          </div>
          <div>
            <div className="flex justify-between">
              <span className="text-on-primary/80">Điểm đã tiêu đổi quà (-) trong kỳ</span>
              <span className="font-bold">{p.spent ? '-' : ''}{fmtPoints(p.spent)} điểm</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-on-primary/20">
              <div className="h-1.5 rounded-full bg-on-primary" style={{ width: `${(p.spent / maxFlow) * 100}%` }} />
            </div>
          </div>
        </div>
        {(p.refunded > 0 || p.reversed > 0) && (
          <p className="mt-4 rounded-lg bg-on-primary/10 px-3 py-2 text-caption">
            Hoàn điểm đổi quà: +{fmtPoints(p.refunded)} • Thu hồi do hoàn tiền: -{fmtPoints(p.reversed)}
          </p>
        )}
      </section>

      <Panel title="Top 5 quà đổi nhiều nhất" subtitle="Quà tặng kích cầu hội viên tích cực đổi điểm" icon="redeem">
        {d.topRewards.length === 0 ? (
          <p className="flex-1 rounded-xl bg-surface-container-low p-4 text-center text-body-sm text-on-surface-variant">Chưa có lượt đổi quà trong kỳ.</p>
        ) : (
          <ol className="flex-1 space-y-3">
            {d.topRewards.map((r) => (
              <li key={r.rewardId}>
                <div className="flex justify-between text-body-sm">
                  <span className="font-medium text-on-surface">
                    {r.rank}. {r.name}
                  </span>
                  <span className="font-semibold text-on-surface">{fmtPoints(r.count)} lượt</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-surface-container">
                  <div className="h-1.5 rounded-full bg-primary-container" style={{ width: `${(r.count / maxReward) * 100}%` }} />
                </div>
              </li>
            ))}
          </ol>
        )}
        <p className="mt-4 border-t border-surface-container pt-3 text-caption text-on-surface-variant">Tổng cộng: {fmtPoints(d.redemptionTotal)} lượt quy đổi</p>
      </Panel>

      <Panel title="Hiệu quả voucher" subtitle="Tỷ lệ dùng và chi phí trợ giá" icon="confirmation_number">
        <div>
          <div className="rounded-xl bg-surface-container-low p-3">
            <p className="text-caption font-semibold text-on-surface-variant uppercase">Tỷ lệ dùng (Burn rate)</p>
            <p className="mt-1 text-headline-sm font-bold text-primary">{fmtPct(v.burnRate)}</p>
            <p className="text-caption text-on-surface-variant">
              {fmtPoints(v.redeemed)}/{fmtPoints(v.issued)} mã
            </p>
          </div>
        </div>
        <dl className="mt-3 space-y-2 text-body-sm">
          <div className="flex justify-between rounded-lg bg-surface-container-low px-3 py-2">
            <dt className="text-on-surface-variant">Ngân sách đã trợ giá giảm:</dt>
            <dd className="font-semibold text-error">{fmtVnd(v.discountTotal)}</dd>
          </div>
        </dl>
        {bestCampaign && (
          <p className="mt-3 flex items-start gap-2 rounded-lg bg-primary-container/10 px-3 py-2 text-caption text-primary">
            <Icon name="verified" size={16} />
            <span>
              Chiến dịch phát nhiều nhất: "{bestCampaign.name}" – {fmtPoints(bestCampaign.issued)} mã, đã dùng {fmtPct(bestCampaign.burnRate)}
            </span>
          </p>
        )}
      </Panel>
    </div>
  )
}
