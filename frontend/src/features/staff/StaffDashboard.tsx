import { CountUp } from '../../components/CountUp'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { listTables } from '../../api/catalog'
import type { PlayTable } from '../../api/catalog'
import { listCustomers } from '../../api/customers'
import { INVOICE_STATUS_LABEL, listInvoices } from '../../api/invoices'
import { getStaffDashboard } from '../../api/staff'
import type { ChartBucket, StaffActivity, StaffCampaign, StaffDashboard as Dashboard, StaffDashboardRange, StaffTask, TableSummary } from '../../api/staff'
import { Icon } from '../../components/Icon'
import { COMING_SOON, DEFAULT_ERROR, ERROR_MESSAGES, fmtPoints, fmtTime, TZ } from '../customer/format'
import type { AdminPage } from '../admin/AdminLayout'
import AttachCustomerDialog from './AttachCustomerDialog'
import type { AttachTarget } from './AttachCustomerDialog'
import { FilterChips } from '../admin/adminUi'
import { Ring, TwoBars } from './employeeCharts'
import StaffLayout from './StaffLayout'

// Màn M36 "Dashboard nhân viên" (UC-B09) theo Stitch "Dashboard Nhân Viên (Staff)" (dfc01b9b945843b195641a0491f5f4b5).
// - Mọi số liệu là của chính nhân viên đăng nhập (API lấy từ token).
// - Đã nối API: KPI, biểu đồ, tình trạng bàn (TC-M36-10), việc cần làm gồm bàn giữ chỗ (TC-M36-14), gắn hội viên
//   (UC-62, TC-M36-12), tìm nhanh hội viên / mã HĐ / bàn (TC-M36-24).
// - 21/12/2026: bỏ tính năng ca làm việc trên giao diện nhân viên (mở / kết ca, F4, lịch ca tuần, phạm vi "Ca hiện tại");
//   số liệu mặc định theo "Hôm nay".
// - "Sắp ra mắt" (cần màn khác chưa làm): "Tiếp tục" HĐ lưu tạm (POS M16). Nút "Quét QR" mở màn Quét QR / OTP (CounterScan).
// - "Chuẩn bị ra mắt": F2 / "Mở bàn" (API mở bàn UC-B02).
// - 21/12/2026: bỏ chức năng tạo hóa đơn POS (nút "Tạo hóa đơn" + phím F1).
// - Bỏ theo quyết định F-29 / F-32: banner Online/Offline POS, "Đạt % chỉ tiêu", ghi chú giao ca.

export const AUTO_REFRESH_MS = 30_000

const RANGES: { value: StaffDashboardRange; label: string }[] = [
  { value: 'today', label: 'Hôm nay' },
  { value: '7d', label: '7 ngày qua' },
]

const STAFF_ERRORS: Record<string, string> = {
  ...ERROR_MESSAGES,
  FORBIDDEN: 'Tài khoản chưa được cấp quyền xem số liệu ca cá nhân. Vui lòng liên hệ quản lý.',
}

// Phím tắt (TC-M36-19, F-26): bàn chưa có màn → báo "Chuẩn bị ra mắt" (F1 tạo hóa đơn POS đã bỏ)
const PREPARING = 'Chuẩn bị ra mắt'
const HOTKEYS: Record<string, string> = {
  F2: 'Mở bàn (sơ đồ bàn UC-B02)',
}

const TABLE_RE = /^[PC]\.?\d{1,2}$/i
const INVOICE_RE = /^#?HD/i
const normTable = (q: string) => q.replace('.', '').toUpperCase()

/** Một dòng mô tả trạng thái sống của bàn (tìm nhanh trên header) */
function describeTable(t: PlayTable) {
  const name = `Bàn ${t.tableCode} (${AREA_LABEL[t.area] ?? t.area})`
  switch (t.liveStatus) {
    case 'PLAYING':
      return `${name}: đang chơi từ ${t.session ? fmtTime(t.session.startAt) : '--'}${t.session?.invoiceCode ? ` • HĐ #${t.session.invoiceCode}` : ''}${t.session?.customerName ? ` • ${t.session.customerName}` : ''}.`
    case 'RESERVED':
      return `${name}: giữ chỗ lúc ${t.reservation ? fmtTime(t.reservation.reserveAt) : '--'}${t.reservation ? ` cho ${t.reservation.customerName}` : ''}${t.reservation?.depositAmount ? `, cọc ${fmtVnd(t.reservation.depositAmount)}` : ''}.`
    case 'MAINTENANCE':
      return `${name}: đang bảo trì${t.maintenanceNote ? ` (${t.maintenanceNote})` : ''}.`
    case 'INACTIVE':
      return `${name}: ngừng sử dụng.`
    default:
      return `${name}: đang trống.`
  }
}

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  onOpenCustomer?: (id: string, opts?: { tab?: 'points' }) => void
}

type Result = { range: StaffDashboardRange; data: Dashboard | null; error: string | null }

const fmtVnd = (n: number) => `${fmtPoints(n)}đ`
// 5.200.000 → "5.200k"
const fmtK = (n: number) => `${fmtPoints(Math.round(n / 1000))}k`
const pct = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 100) : 0)
const pad2 = (n: number) => String(n).padStart(2, '0')
// "0912***456" → "0912•••456"
const fmtMasked = (p: string) => p.replace(/\*+/, '•••')
const vnHour = (d: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(d)) % 24
const greeting = (d: Date) => {
  const h = vnHour(d)
  return h < 11 ? 'Chào buổi sáng' : h < 13 ? 'Chào buổi trưa' : h < 18 ? 'Chào buổi chiều' : 'Chào buổi tối'
}
const TODAY = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ })
const firstName = (name: string) => name.trim().split(/\s+/).pop() ?? name
const AREA_LABEL: Record<string, string> = { POCKET: 'Pocket', CARAM: 'Carom', LOUNGE: 'Lounge' }
const tableLabel = (area: string | null | undefined, table: string | null | undefined) =>
  [area ? `Bàn ${AREA_LABEL[area] ?? area}` : null, table].filter(Boolean).join(' ')
const METHOD_LABEL: Record<string, string> = { CASH: 'Tiền mặt', TRANSFER: 'Chuyển khoản', CARD: 'Thẻ' }

export default function StaffDashboard({ user, onLogout, onNavigate = () => {}, onOpenCustomer = () => {} }: Props) {
  const [range, setRange] = useState<StaffDashboardRange>('today')
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [notice, setNotice] = useState<string | null>(null)
  const [searchMessage, setSearchMessage] = useState<string | null>(null)
  const [attaching, setAttaching] = useState<AttachTarget | null>(null)

  const loading = result?.range !== range
  const data = loading ? null : (result?.data ?? null)
  const error = loading ? null : (result?.error ?? null)

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  // Hết phiên → về đăng nhập; trả true nếu đã xử lý (ổn định để truyền xuống hộp thoại)
  const authCheck = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return true
    }
    return false
  }, [])

  useEffect(() => {
    const ctrl = new AbortController()
    getStaffDashboard(range, ctrl.signal)
      .then((d) => {
        setResult({ range, data: d, error: null })
        setNow(Date.now())
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        const message = err instanceof ApiError ? (STAFF_ERRORS[err.code] ?? DEFAULT_ERROR) : DEFAULT_ERROR
        setResult({ range, data: null, error: message })
      })
    return () => ctrl.abort()
  }, [range, reload])

  // Hoạt động "thời gian thực": làm mới định kỳ; đồng hồ đếm ngược gắn khách chạy mỗi phút
  useEffect(() => {
    const timer = window.setInterval(() => setReload((r) => r + 1), AUTO_REFRESH_MS)
    const clock = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => {
      window.clearInterval(timer)
      window.clearInterval(clock)
    }
  }, [])

  // Kết quả tìm nhanh nằm đè lên nội dung → tự ẩn sau 8 giây
  useEffect(() => {
    if (!searchMessage) return
    const timer = window.setTimeout(() => setSearchMessage(null), 8000)
    return () => window.clearTimeout(timer)
  }, [searchMessage])

  // Phím tắt F2 (bàn chưa có màn)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const label = HOTKEYS[e.key]
      if (!label) return
      e.preventDefault()
      setNotice(`${e.key} · ${label}: ${PREPARING}`)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Tìm nhanh trên header (TC-M36-24): số bàn (P03, C.02) → trạng thái bàn; mã HĐ → hóa đơn
  // (chưa gắn khách & còn hạn → mở hộp thoại gắn hội viên); còn lại (SĐT / mã KH / tên) → hội viên.
  const searchTable = async (q: string) => {
    const code = normTable(q)
    const { items } = await listTables()
    const t = items.find((x) => x.tableCode === code)
    setSearchMessage(t ? describeTable(t) : `Không có bàn ${code}.`)
  }
  const searchInvoice = async (q: string) => {
    const code = q.replace(/^#/, '').toUpperCase()
    const { items } = await listInvoices({ q: code, limit: 20 })
    const exact = items.find((i) => i.invoiceCode.toUpperCase() === code)
    const inv = exact ?? (items.length === 1 ? items[0] : null)
    if (!inv) {
      setSearchMessage(items.length ? `Có ${items.length} hóa đơn khớp "${q}". Nhập đủ mã hóa đơn để mở.` : `Không tìm thấy hóa đơn "${q}".`)
      return
    }
    if (inv.attach && !inv.attach.expired) {
      setSearchMessage(null)
      setAttaching({ id: inv.id, invoiceCode: inv.invoiceCode, totalAmount: inv.totalAmount, paidAt: inv.paidAt, attachDeadline: inv.attach.deadline })
      return
    }
    const parts = [
      `HĐ #${inv.invoiceCode}: ${INVOICE_STATUS_LABEL[inv.status] ?? inv.status}`,
      fmtVnd(inv.totalAmount),
      tableLabel(inv.area, inv.tableCode),
      inv.customer ? `${inv.customer.fullName} (${fmtMasked(inv.customer.phone)})` : inv.attach?.expired ? 'quá 24h, chỉ Boss gắn khách được' : null,
    ]
    const tail = inv.status === 'PENDING' ? ' • Mở trên POS: Sắp ra mắt' : ''
    setSearchMessage(parts.filter(Boolean).join(' • ') + tail)
  }
  const search = async (q: string) => {
    setSearchMessage('Đang tìm…')
    try {
      if (TABLE_RE.test(q)) return await searchTable(q)
      if (INVOICE_RE.test(q)) return await searchInvoice(q)
      const { items } = await listCustomers({ q, limit: 20 })
      if (items.length === 1) {
        setSearchMessage(null)
        onOpenCustomer(items[0].id)
      } else if (items.length === 0) setSearchMessage(`Không tìm thấy hội viên khớp "${q}".`)
      else setSearchMessage(`Có ${items.length} hội viên khớp "${q}". Mở Danh sách hội viên để lọc thêm.`)
    } catch (err) {
      if (authCheck(err)) return
      setSearchMessage(err instanceof ApiError ? (err.code === 'FORBIDDEN' ? 'Bạn không có quyền tra cứu dữ liệu này.' : (STAFF_ERRORS[err.code] ?? DEFAULT_ERROR)) : DEFAULT_ERROR)
    }
  }

  const displayName = data?.staff.fullName ?? user.fullName

  return (
    <StaffLayout
      page="staffDashboard"
      user={{ ...user, fullName: displayName }}
      position={data?.staff.position}
      onNavigate={onNavigate}
      onLogout={onLogout}
      onSearch={search}
      searchMessage={searchMessage}
      title={`${greeting(new Date(now))}, ${firstName(displayName)} 👋`}
      note={data?.staff.position ? `${TODAY.format(new Date(now))} · ${data.staff.position}` : null}
    >
      {notice && (
        <div role="status" className="animate-slide-down flex items-center justify-between gap-space-sm rounded-xl bg-secondary-fixed/60 px-space-md py-2.5 text-body-sm text-on-surface">
          <span className="flex items-center gap-space-sm">
            <Icon name="info" size={18} className="text-secondary" />
            {notice}
          </span>
          <button type="button" aria-label="Đóng thông báo" onClick={() => setNotice(null)} className="cursor-pointer rounded p-1 text-on-surface-variant hover:bg-white/50">
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      {/* Phạm vi số liệu + 2 việc hay làm nhất ở quầy */}
      <section aria-label="Tổng quan của tôi" className="flex flex-wrap items-center gap-space-sm rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm">
        <div role="group" aria-label="Phạm vi số liệu" className="inline-flex rounded-lg bg-surface-container p-1">
          {RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              aria-pressed={range === r.value}
              onClick={() => setRange(r.value)}
              className={`cursor-pointer rounded-md px-space-md py-1.5 text-body-sm transition-colors ${
                range === r.value ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'font-medium text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <p className="px-1 text-caption text-on-surface-variant">
          Thu ngân: {displayName}
          {data?.staff.employeeCode ? ` (#${data.staff.employeeCode})` : ''} · Số liệu cá nhân
        </p>
        <div className="ml-auto flex max-w-full flex-wrap gap-2">
          <button
            type="button"
            {...COMING_SOON}
            onClick={() => setNotice(`F2 · Mở bàn (sơ đồ bàn UC-B02): ${PREPARING}`)}
            className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface-container-low px-4 py-2.5 text-body-sm font-medium text-on-surface hover:bg-surface-container"
          >
            <Icon name="table_bar" size={18} />
            Mở bàn
            <kbd className="rounded bg-white/10 px-1.5 py-0.5 text-caption text-on-surface-variant">F2</kbd>
          </button>
          <button type="button" onClick={() => onNavigate('earnQr')} className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm font-semibold text-on-primary hover:bg-primary">
            <Icon name="qr_code_2" size={18} />
            Tạo mã tích điểm
          </button>
          <button type="button" onClick={() => onNavigate('counterScan')} className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm font-semibold text-on-primary hover:bg-primary">
            <Icon name="qr_code_scanner" size={18} />
            Quét QR
          </button>
        </div>
      </section>

      {loading && (
        <p role="status" className="rounded-2xl bg-surface-container-lowest p-space-lg text-center text-body-sm text-on-surface-variant shadow-sm">
          Đang tải số liệu…
        </p>
      )}
      {error && (
        <div role="alert" className="animate-slide-down flex flex-col items-center gap-space-sm rounded-2xl bg-error-container/60 p-space-lg text-center text-body-sm text-on-error-container">
          <span>{error}</span>
          <button type="button" onClick={() => setReload((r) => r + 1)} className="cursor-pointer rounded-lg bg-surface-container-lowest px-space-md py-1.5 font-semibold text-on-surface shadow-sm">
            Thử lại
          </button>
        </div>
      )}

      {data && (
        <>
          <Kpis data={data} onNavigate={onNavigate} />

          <div className="grid grid-cols-1 gap-space-md xl:grid-cols-12">
            <HourlyChart data={data} name={firstName(displayName)} />
            <TableStatus summary={data.tables} />
          </div>

          <div className="grid grid-cols-1 gap-space-md xl:grid-cols-12">
            <Tasks
              tasks={data.tasks}
              now={now}
              onNavigate={onNavigate}
              onOpenCustomer={onOpenCustomer}
              onAttach={setAttaching}
              onSoon={(label, status = 'Sắp ra mắt') => setNotice(`${label}: ${status}`)}
            />
            <Activities items={data.activities} />
          </div>

          <div className="grid grid-cols-1 gap-space-md pb-space-lg xl:grid-cols-12">
            <Campaigns items={data.campaigns} />
          </div>
        </>
      )}
      {attaching && (
        <AttachCustomerDialog
          invoice={attaching}
          onAuth={authCheck}
          onClose={() => setAttaching(null)}
          onDone={(msg) => {
            setAttaching(null)
            setNotice(msg)
            setReload((x) => x + 1)
          }}
        />
      )}
    </StaffLayout>
  )
}

// ---------------- KPI ----------------

function ChangeBadge({ value }: { value: number | null }) {
  if (value === null) return null // kỳ trước = 0 → không hiện % (TC-M36-07)
  const up = value >= 0
  return (
    <span className={`mr-2 inline-flex items-center align-bottom text-caption font-semibold ${up ? 'text-emerald-300' : 'text-error'}`}>
      <Icon name={up ? 'arrow_upward' : 'arrow_downward'} size={14} />
      {up ? '+' : ''}
      {String(value).replace('.', ',')}%
    </span>
  )
}

function KpiCard({
  label,
  figure,
  value,
  unit,
  change,
  footer,
  onClick,
}: {
  label: string
  figure: ReactNode
  value: ReactNode
  unit: string
  change: number | null
  footer: ReactNode
  onClick?: () => void
}) {
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      aria-label={label}
      className={`card-hover flex min-h-32 flex-col justify-between gap-2 rounded-2xl bg-surface-container-lowest p-5 text-left shadow-sm ${onClick ? 'cursor-pointer' : ''}`}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="text-body-sm font-medium text-on-surface-variant">{label}</span>
          <div className="flex flex-wrap items-baseline gap-x-1.5 pt-1">
            <span className="text-kpi-number text-on-surface">{value}</span>
            <span className="text-body-sm text-on-surface-variant">{unit}</span>
          </div>
        </div>
        {figure}
      </div>
      <p className="text-caption text-on-surface-variant">
        <ChangeBadge value={change} />
        {footer}
      </p>
    </Tag>
  )
}

/** Cột kỳ trước / kỳ này; kỳ trước suy từ % thay đổi, không có → không vẽ. */
function Bars({ value, change }: { value: number; change: number | null }) {
  if (change === null || change <= -100) return null
  return <TwoBars before={Math.round(value / (1 + change / 100))} now={value} />
}

/** Vòng tỷ lệ chuyển khoản trên tổng tiền đã thu. */
function TransferShare({ part, total }: { part: number; total: number }) {
  if (!total) return null
  return (
    <Ring value={part / total} className="h-16 w-16">
      <span className="text-body-sm leading-none font-bold">{pct(part, total)}%</span>
      <span className="pt-0.5 text-[10px] leading-none text-on-surface-variant">CK</span>
    </Ring>
  )
}

function Kpis({ data, onNavigate }: { data: Dashboard; onNavigate: (p: AdminPage) => void }) {
  const { paidInvoices, revenue, membersServed, handedOut } = data.kpis
  const parts = [
    `TM: ${fmtK(revenue.cash)} (${pct(revenue.cash, revenue.value)}%)`,
    `CK: ${fmtK(revenue.transfer)} (${pct(revenue.transfer, revenue.value)}%)`,
    ...(revenue.other ? [`Khác: ${fmtK(revenue.other)} (${pct(revenue.other, revenue.value)}%)`] : []),
  ]
  return (
    <section aria-label="Chỉ số cá nhân" className="stagger grid grid-cols-1 gap-space-md sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard
        label="Hóa đơn đã thanh toán"
        figure={<Bars value={paidInvoices.value} change={paidInvoices.changePercent} />}
        value={<CountUp value={paidInvoices.value} format={fmtPoints} />}
        unit="bills"
        change={paidInvoices.changePercent}
        footer={`${pad2(paidInvoices.pendingCount)} đơn đang lưu tạm`}
      />
      <KpiCard
        label={data.period.effectiveRange === 'shift' ? 'Tiền đã thu trong ca' : 'Tiền đã thu'}
        figure={<TransferShare part={revenue.transfer} total={revenue.value} />}
        value={<CountUp value={revenue.value} format={fmtPoints} />}
        unit="đ"
        change={revenue.changePercent}
        footer={revenue.value > 0 ? parts.join(' • ') : 'Chưa có khoản thu'}
      />
      <KpiCard
        label="Hội viên đã phục vụ"
        figure={<Bars value={membersServed.value} change={membersServed.changePercent} />}
        value={<CountUp value={membersServed.value} format={fmtPoints} />}
        unit="khách"
        change={membersServed.changePercent}
        footer={`${pad2(membersServed.newMembers)} hội viên mới tạo tại quầy`}
        onClick={() => onNavigate('customers')}
      />
      <KpiCard
        label="Voucher & Quà đã giao"
        figure={
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/10 text-primary">
            <Icon name="featured_seasonal_and_gifts" size={24} />
          </span>
        }
        value={<CountUp value={handedOut.value} format={fmtPoints} />}
        unit="lượt"
        change={handedOut.changePercent}
        footer={`${pad2(handedOut.vouchers)} voucher • ${pad2(handedOut.gifts)} quà`}
        onClick={() => onNavigate('rewards')}
      />
    </section>
  )
}

// ---------------- Biểu đồ ----------------

function HourlyChart({ data, name }: { data: Dashboard; name: string }) {
  const { chart } = data
  const [picked, setPicked] = useState<string | null>(null)
  const max = Math.max(1, ...chart.buckets.map((b) => b.invoices))
  const peak = chart.buckets.find((b) => b.startAt === chart.peakStartAt) ?? null
  const shown = chart.buckets.find((b) => b.startAt === picked && !b.future) ?? peak
  const daily = chart.granularity === 'day'
  const title = daily ? 'Hóa đơn theo ngày' : data.period.effectiveRange === 'shift' ? 'Hóa đơn theo giờ trong ca' : 'Hóa đơn theo giờ hôm nay'
  const total = chart.buckets.reduce((s, b) => s + b.invoices, 0)
  const many = chart.buckets.length > 12
  return (
    <section aria-label={title} className="flex flex-col rounded-2xl bg-surface-container-lowest p-5 shadow-sm lg:p-6 xl:col-span-8">
      <div className="mb-space-md flex flex-wrap items-start justify-between gap-space-sm">
        <div>
          <h2 className="text-headline-sm font-bold text-on-surface">{title}</h2>
          <p className="text-caption text-on-surface-variant">
            {name} đã chốt {fmtPoints(total)} hóa đơn
          </p>
        </div>
        {shown && total > 0 && (
          <div className="rounded-xl bg-surface-container-low px-3 py-2 text-right">
            <p className="text-caption text-on-surface-variant">
              {shown.label}
              {shown === peak ? ' • Cao điểm' : ''}
            </p>
            <p className="text-body-sm font-semibold text-on-surface">
              {shown.invoices} hóa đơn • {fmtVnd(shown.revenue)} thu ngân
            </p>
          </div>
        )}
      </div>
      {total === 0 ? (
        <p className="flex min-h-56 flex-1 items-center justify-center rounded-xl bg-surface-container-low text-body-sm text-on-surface-variant">Chưa có hóa đơn nào trong phạm vi này</p>
      ) : (
        <div className="flex flex-1 flex-col">
          <ul aria-label="Số hóa đơn từng khung" className="flex min-h-56 flex-1 items-stretch gap-[2px] border-b border-white/20 sm:gap-1" onMouseLeave={() => setPicked(null)}>
            {chart.buckets.map((b, i) => (
              <Bar key={b.startAt} b={b} i={i} max={max} strong={b === shown} onPick={() => setPicked(b.startAt)} />
            ))}
          </ul>
          <div aria-hidden="true" className="flex gap-[2px] pt-1.5 text-caption text-on-surface-variant sm:gap-1">
            {chart.buckets.map((b, i) => (
              <span key={b.startAt} className={`flex min-w-0 flex-1 justify-center whitespace-nowrap ${b.current ? 'font-semibold text-primary' : ''} ${many && i % 4 !== 0 ? 'invisible' : ''}`}>
                {b.label}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function Bar({ b, i, max, strong, onPick }: { b: ChartBucket; i: number; max: number; strong: boolean; onPick: () => void }) {
  const label = b.future ? `${b.label}: chưa tới` : `${b.label}: ${b.invoices} hóa đơn`
  return (
    <li
      aria-label={label}
      aria-current={b.current ? 'time' : undefined}
      tabIndex={b.invoices ? 0 : undefined}
      onMouseEnter={onPick}
      onFocus={onPick}
      onClick={onPick}
      className="flex flex-1 flex-col items-center justify-end rounded-t-lg pt-2 outline-none hover:bg-white/5 focus-visible:bg-white/10"
    >
      {b.future ? (
        <span className="mb-1 text-caption text-on-surface-variant">--</span>
      ) : (
        b.invoices > 0 && (
          <span className="flex w-full flex-col items-center justify-end" style={{ height: `${Math.max(14, (b.invoices / max) * 100)}%` }}>
            <span className={`mb-1 text-caption ${strong ? 'font-bold text-on-surface' : 'text-on-surface-variant'}`}>{b.invoices}</span>
            <span className="g31-up w-full max-w-7 flex-1 rounded-t bg-[#e8704a] transition-opacity" style={{ opacity: strong ? 1 : 0.6, animationDelay: `${i * 25}ms` }} />
          </span>
        )
      )}
    </li>
  )
}

// ---------------- Tình trạng bàn chơi (TC-M36-10) ----------------

const AREA_ROWS = [
  { key: 'POCKET', label: 'Bàn Pocket (Lỗ)' },
  { key: 'CARAM', label: 'Bàn Carom (3 Băng)' },
] as const

const TABLE_TONES = { playing: 'bg-[#e8704a]', reserved: 'bg-[#5b9bd5]', maintenance: 'border border-dashed border-white/40', available: 'bg-white/20' }

function TableStatus({ summary }: { summary: TableSummary }) {
  return (
    <section aria-label="Tình trạng bàn chơi" className="flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-5 shadow-sm lg:p-6 xl:col-span-4">
      <div className="flex items-center justify-between">
        <h2 className="text-headline-sm font-bold text-on-surface">Tình trạng bàn chơi</h2>
        <span className="text-body-sm font-semibold text-on-surface">
          {summary.available}/{summary.total} Trống
        </span>
      </div>
      {summary.total === 0 ? (
        <p className="rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant">Chưa có bàn chơi nào trong danh mục.</p>
      ) : (
        <>
          {AREA_ROWS.map((r) => {
            const a = summary.areas[r.key]
            if (!a) return null
            const cells = (['playing', 'reserved', 'maintenance'] as const).flatMap((k) => Array.from({ length: a[k] }, () => k as keyof typeof TABLE_TONES))
            while (cells.length < a.total) cells.push('available')
            return (
              <div key={r.key} aria-label={`${r.label}: ${a.available}/${a.total} trống`} className="space-y-2.5 rounded-xl bg-surface-container-low p-space-md">
                <div className="flex items-center justify-between text-body-sm">
                  <span className="font-semibold text-on-surface">{r.label}</span>
                  <span className="text-on-surface-variant">
                    <strong className="text-on-surface">{a.available}</strong> / {a.total} trống
                  </span>
                </div>
                {/* Mỗi ô = 1 bàn */}
                <div aria-hidden="true" className="flex flex-wrap gap-1.5">
                  {cells.map((k, i) => (
                    <span key={i} className={`h-5 w-7 rounded-md ${TABLE_TONES[k]}`} />
                  ))}
                </div>
                <p className="text-caption text-on-surface-variant">
                  Đang chơi {a.playing} • Giữ chỗ {a.reserved}
                  {a.maintenance ? ` • Bảo trì ${a.maintenance}` : ''}
                </p>
              </div>
            )
          })}
          <p aria-hidden="true" className="mt-auto flex flex-wrap gap-x-4 gap-y-1 text-caption text-on-surface-variant">
            {([['playing', 'Đang chơi'], ['reserved', 'Giữ chỗ'], ['available', 'Trống'], ['maintenance', 'Bảo trì']] as const).map(([k, t]) => (
              <span key={k} className="flex items-center gap-1.5">
                <span className={`h-2.5 w-3.5 rounded-sm ${TABLE_TONES[k]}`} />
                {t}
              </span>
            ))}
          </p>
        </>
      )}
    </section>
  )
}

// ---------------- Việc cần làm ----------------

function countdown(deadline: string, now: number) {
  const ms = new Date(deadline).getTime() - now
  if (ms <= 0) return null
  const m = Math.floor(ms / 60_000)
  return `${Math.floor(m / 60)}h ${pad2(m % 60)}m`
}

const ADJ_STATUS: Record<string, { text: string; cls: string }> = {
  PENDING_APPROVAL: { text: 'Đã gửi Boss duyệt', cls: 'text-on-surface-variant' },
  APPROVED: { text: 'Boss đã duyệt', cls: 'font-medium text-primary' },
  REJECTED: { text: 'Boss đã từ chối', cls: 'font-medium text-error' },
}

function TaskRow({ icon, iconCls, title, detail, detailCls = 'text-on-surface-variant', action }: { icon: string; iconCls: string; title: ReactNode; detail: ReactNode; detailCls?: string; action: ReactNode }) {
  return (
    <li className="flex items-center justify-between gap-space-md rounded-lg px-space-xs py-space-sm transition-colors hover:bg-surface/50">
      <div className="flex min-w-0 items-start gap-space-sm">
        <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${iconCls}`}>
          <Icon name={icon} size={18} />
        </div>
        <div className="min-w-0">
          <p className="line-clamp-2 text-body-sm font-medium text-on-surface sm:line-clamp-1">{title}</p>
          <p className={`line-clamp-2 text-caption sm:line-clamp-1 ${detailCls}`}>{detail}</p>
        </div>
      </div>
      {action}
    </li>
  )
}

const actionCls = 'shrink-0 cursor-pointer rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors'

const TASK_GROUPS: { key: string; text: string; types: StaffTask['type'][] }[] = [
  { key: 'invoice', text: 'Hóa đơn', types: ['PENDING_INVOICE', 'UNATTACHED_INVOICE'] },
  { key: 'gift', text: 'Trao quà', types: ['REDEMPTION_PICKUP'] },
  { key: 'table', text: 'Giữ chỗ', types: ['RESERVATION_SOON'] },
  { key: 'points', text: 'Yêu cầu điểm', types: ['ADJUSTMENT_REQUEST'] },
]

function Tasks({
  tasks,
  now,
  onNavigate,
  onOpenCustomer,
  onAttach,
  onSoon,
}: {
  tasks: StaffTask[]
  now: number
  onNavigate: (p: AdminPage) => void
  onOpenCustomer: (id: string, opts?: { tab?: 'points' }) => void
  onAttach: (inv: AttachTarget) => void
  onSoon: (label: string, status?: string) => void
}) {
  // Hóa đơn hết hạn gắn khách trong lúc đang mở màn → ẩn ngay (TC-M36-12)
  const visible = tasks.filter((t) => t.type !== 'UNATTACHED_INVOICE' || countdown(t.attachDeadline, now))
  const [group, setGroup] = useState<string | null>(null)
  const groups = TASK_GROUPS.map((g) => ({ ...g, n: visible.filter((t) => g.types.includes(t.type)).length })).filter((g) => g.n)
  const current = groups.find((g) => g.key === group) ?? null
  const rows = current ? visible.filter((t) => current.types.includes(t.type)) : visible
  return (
    <section aria-label="Việc cần làm" className="rounded-2xl bg-surface-container-lowest p-5 shadow-sm lg:p-6 xl:col-span-7">
      <div className="flex items-center justify-between border-b border-surface-container pb-space-sm">
        <div className="flex items-center gap-space-sm">
          <h2 className="text-headline-sm font-bold text-on-surface">Việc cần làm</h2>
          <span className={`rounded-full px-2 py-0.5 text-label-badge ${visible.length ? 'bg-error-container text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
            {pad2(visible.length)} việc
          </span>
        </div>
      </div>
      {groups.length > 1 && (
        <div className="py-space-sm">
          <FilterChips label="Lọc việc" value={current?.key ?? null} onChange={setGroup} items={[{ key: null as string | null, text: 'Tất cả' }, ...groups.map((g) => ({ key: g.key as string | null, text: g.text, note: String(g.n) }))]} />
        </div>
      )}
      {visible.length === 0 ? (
        <p className="py-space-lg text-center text-body-sm text-on-surface-variant">Tuyệt vời! Không còn việc nào cần xử lý.</p>
      ) : (
        <ul className="divide-y divide-surface-container">
          {rows.map((t) => {
            if (t.type === 'PENDING_INVOICE')
              return (
                <TaskRow
                  key={`${t.type}-${t.id}`}
                  icon="pending_actions"
                  iconCls="bg-white/10 text-primary"
                  title={
                    <>
                      Hóa đơn đang lưu tạm <strong className="font-semibold">#{t.invoiceCode}</strong>
                    </>
                  }
                  detail={[tableLabel(t.area, t.tableCode), t.summary].filter(Boolean).join(' - ')}
                  action={
                    <button
                      type="button"
                      {...COMING_SOON}
                      onClick={() => onSoon(`Tiếp tục hóa đơn #${t.invoiceCode} trên POS (M16)`)}
                      aria-label={`Tiếp tục hóa đơn ${t.invoiceCode}`}
                      className={`${actionCls} bg-surface-container text-on-surface-variant`}
                    >
                      Tiếp tục
                    </button>
                  }
                />
              )
            if (t.type === 'UNATTACHED_INVOICE')
              return (
                <TaskRow
                  key={`${t.type}-${t.id}`}
                  icon="person_add"
                  iconCls="bg-white/10 text-primary"
                  title={
                    <>
                      Hóa đơn đã xuất chưa gắn khách <strong className="font-semibold">#{t.invoiceCode}</strong>
                    </>
                  }
                  detail={`Còn ${countdown(t.attachDeadline, now)} đếm ngược để tích điểm hồi tố`}
                  detailCls="font-medium text-secondary"
                  action={
                    <button
                      type="button"
                      onClick={() => onAttach({ id: t.id, invoiceCode: t.invoiceCode, totalAmount: t.totalAmount, paidAt: t.paidAt, attachDeadline: t.attachDeadline })}
                      aria-label={`Gắn hội viên cho ${t.invoiceCode}`}
                      className={`${actionCls} bg-primary-container text-on-primary hover:bg-primary`}
                    >
                      Gắn hội viên
                    </button>
                  }
                />
              )
            if (t.type === 'REDEMPTION_PICKUP')
              return (
                <TaskRow
                  key={`${t.type}-${t.id}`}
                  icon="coffee"
                  iconCls="bg-white/10 text-primary"
                  title={
                    <>
                      {t.customer?.fullName ?? 'Khách'} đổi quà <strong className="font-semibold">{t.rewardName ?? 'quà tặng'}</strong> tại quầy
                    </>
                  }
                  detail={`Mã giao nhận: #${t.redemptionCode}${t.customer ? ` (${fmtMasked(t.customer.phone)})` : ''}`}
                  action={
                    <button
                      type="button"
                      onClick={() => onNavigate('rewards')}
                      aria-label={`Xem mã ${t.redemptionCode}`}
                      className={`${actionCls} bg-primary-container text-on-primary hover:bg-primary`}
                    >
                      Xem mã
                    </button>
                  }
                />
              )
            if (t.type === 'RESERVATION_SOON') {
              const late = new Date(t.reserveAt).getTime() <= now
              return (
                <TaskRow
                  key={`${t.type}-${t.id}`}
                  icon="event_seat"
                  iconCls="bg-white/10 text-primary"
                  title={
                    <>
                      {tableLabel(t.area, t.tableCode)} giữ chỗ {late ? 'đã tới giờ' : 'sắp tới giờ'} <strong className="font-semibold">{fmtTime(t.reserveAt)}</strong>
                    </>
                  }
                  detail={[`Khách ${t.customerName}${t.phone ? ` (${fmtMasked(t.phone)})` : ''}`, t.depositAmount ? `đã cọc ${fmtVnd(t.depositAmount)}` : 'chưa cọc', t.note].filter(Boolean).join(' • ')}
                  detailCls={late ? 'font-medium text-error' : 'text-on-surface-variant'}
                  action={
                    <button
                      type="button"
                      {...COMING_SOON}
                      onClick={() => onSoon(`Mở bàn ${t.tableCode} (UC-B02)`, PREPARING)}
                      aria-label={`Mở bàn ${t.tableCode}`}
                      className={`${actionCls} bg-surface-container text-on-surface-variant`}
                    >
                      Mở bàn
                    </button>
                  }
                />
              )
            }
            const st = ADJ_STATUS[t.status] ?? ADJ_STATUS.PENDING_APPROVAL
            const customer = t.customer
            return (
              <TaskRow
                key={`${t.type}-${t.id}`}
                icon="rule"
                iconCls="bg-white/10 text-primary"
                title={`Yêu cầu ${t.points > 0 ? 'bù +' : 'trừ −'}${fmtPoints(Math.abs(t.points))} điểm cho ${customer?.fullName ?? 'khách'}`}
                detail={`${st.text} (${t.status === 'REJECTED' && t.reviewNote ? t.reviewNote : t.reason})`}
                detailCls={st.cls}
                action={
                  <button
                    type="button"
                    {...(customer ? { onClick: () => onOpenCustomer(customer.id, { tab: 'points' }) } : COMING_SOON)}
                    aria-label={`Xem yêu cầu điểm của ${customer?.fullName ?? 'khách'}`}
                    className={`${actionCls} bg-surface-container text-on-surface hover:bg-surface-container-high`}
                  >
                    Xem
                  </button>
                }
              />
            )
          })}
        </ul>
      )}
    </section>
  )
}

// ---------------- Hoạt động gần đây ----------------

const ACT_META: Record<StaffActivity['type'], { icon: string; cls: string }> = {
  INVOICE_PAID: { icon: 'done', cls: 'bg-[#3a2f2a]' },
  VOUCHER_REDEEMED: { icon: 'confirmation_number', cls: 'bg-[#3a2f2a]' },
  GIFT_HANDED: { icon: 'card_giftcard', cls: 'bg-[#3a2f2a]' },
  CUSTOMER_CREATED: { icon: 'person_add', cls: 'bg-[#3a2f2a]' },
  ADJUSTMENT_REQUESTED: { icon: 'rule', cls: 'bg-[#3a2f2a]' },
}

function activityText(a: StaffActivity): { title: string; detail: string } {
  const who = a.customer ? `${a.customer.fullName} (${fmtMasked(a.customer.phone)})` : ''
  switch (a.type) {
    case 'INVOICE_PAID':
      return {
        title: `Thanh toán HĐ #${a.referenceCode}`,
        detail: [tableLabel(a.area, a.tableCode), `${fmtVnd(a.amount ?? 0)}${a.paymentMethod ? ` (${METHOD_LABEL[a.paymentMethod] ?? a.paymentMethod})` : ''}`].filter(Boolean).join(' • '),
      }
    case 'VOUCHER_REDEEMED':
      return { title: `Xác nhận voucher ${a.name ?? a.referenceCode}`, detail: `Áp dụng cho KH ${who}` }
    case 'GIFT_HANDED':
      return { title: `Giao quà ${a.name ?? ''}`.trim(), detail: `Đổi quà hội viên ${who} (#${a.referenceCode})` }
    case 'CUSTOMER_CREATED':
      return { title: 'Tạo hội viên mới tại quầy', detail: `Hội viên: ${who} • #${a.referenceCode}` }
    default:
      return {
        title: `Gửi yêu cầu ${(a.points ?? 0) > 0 ? 'bù +' : 'trừ −'}${fmtPoints(Math.abs(a.points ?? 0))} điểm`,
        detail: `Khách ${who}${a.status === 'PENDING_APPROVAL' ? ' • chờ Boss duyệt' : ''}`,
      }
  }
}

function Activities({ items }: { items: StaffActivity[] }) {
  return (
    <section aria-label="Hoạt động gần đây của tôi" className="rounded-2xl bg-surface-container-lowest p-5 shadow-sm lg:p-6 xl:col-span-5">
      <div className="flex items-center justify-between border-b border-surface-container pb-space-sm">
        <h2 className="text-headline-sm font-bold text-on-surface">Hoạt động gần đây của tôi</h2>
        <span className="text-caption font-medium text-primary">Thời gian thực</span>
      </div>
      {items.length === 0 ? (
        <p className="py-space-lg text-center text-body-sm text-on-surface-variant">Chưa có hoạt động nào.</p>
      ) : (
        <ol className="relative space-y-space-md pt-space-md">
          <div aria-hidden="true" className="absolute top-6 bottom-4 left-3.5 w-0.5 bg-surface-container" />
          {items.map((a) => {
            const meta = ACT_META[a.type]
            const { title, detail } = activityText(a)
            return (
              <li key={`${a.type}-${a.referenceId}`} className="relative flex items-start gap-space-md">
                <div className={`z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-primary ring-1 ring-white/15 ${meta.cls}`}>
                  <Icon name={meta.icon} size={14} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-space-sm">
                    <span className="truncate text-body-sm font-medium text-on-surface">{title}</span>
                    <time dateTime={a.at} className="shrink-0 text-caption text-on-surface-variant">
                      {fmtTime(a.at)}
                    </time>
                  </div>
                  <p className="truncate text-caption text-on-surface-variant">{detail}</p>
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

// ---------------- Chiến dịch đang chạy ----------------

function voucherText(c: StaffCampaign) {
  const v = c.voucher
  if (!v) return c.description
  const value = v.discountType === 'PERCENT' ? `${v.discountValue}%` : fmtVnd(v.discountValue)
  return `${c.description ? `${c.description}. ` : ''}Voucher giảm ${value}${v.maxDiscountAmount ? ` (tối đa ${fmtVnd(v.maxDiscountAmount)})` : ''}${
    c.claimMode === 'POINTS' ? ` · đổi ${fmtPoints(c.pointsRequired)} điểm` : ' · miễn phí'
  }.`
}

function Campaigns({ items }: { items: StaffCampaign[] }) {
  return (
    <section aria-label="Chiến dịch đang chạy" className="space-y-space-md rounded-2xl bg-surface-container-lowest p-5 shadow-sm lg:p-6 xl:col-span-12">
      <div className="flex items-center justify-between border-b border-surface-container pb-space-sm">
        <h2 className="text-headline-sm font-bold text-on-surface">Chiến dịch đang chạy</h2>
        <span className="text-caption font-semibold text-secondary">Áp dụng tại POS</span>
      </div>
      {items.length === 0 ? (
        <p className="py-space-md text-center text-body-sm text-on-surface-variant">Hiện không có chiến dịch nào đang mở.</p>
      ) : (
        <div className="grid grid-cols-1 gap-space-md md:grid-cols-2 xl:grid-cols-3">
        {items.map((c) => (
          <article key={c.id} aria-label={c.name} className="flex items-start gap-space-md rounded-xl bg-surface-container-low p-space-md">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary-container text-on-secondary-container">
              <Icon name="campaign" size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-start justify-between gap-space-sm">
                <h3 className="line-clamp-2 text-body-sm font-semibold text-on-surface">{c.name}</h3>
                <span className="shrink-0 rounded bg-secondary-container px-2 py-0.5 text-label-badge text-on-secondary-container">Còn {fmtPoints(c.remainingQuantity)} mã</span>
              </div>
              <p className="mt-0.5 text-caption text-on-surface-variant">{voucherText(c)}</p>
            </div>
          </article>
        ))}
        </div>
      )}
    </section>
  )
}
