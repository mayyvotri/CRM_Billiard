import { CountUp } from '../../components/CountUp'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { listTables } from '../../api/catalog'
import type { PlayTable } from '../../api/catalog'
import { listCustomers } from '../../api/customers'
import { INVOICE_STATUS_LABEL, listInvoices } from '../../api/invoices'
import { getMyWeek, openShift } from '../../api/shifts'
import type { MyWeek } from '../../api/shifts'
import { getStaffDashboard } from '../../api/staff'
import type { ChartBucket, StaffActivity, StaffCampaign, StaffDashboard as Dashboard, StaffDashboardRange, StaffTask, TableSummary } from '../../api/staff'
import { Icon } from '../../components/Icon'
import { COMING_SOON, DEFAULT_ERROR, ERROR_MESSAGES, fmtPoints, fmtTime, TZ } from '../customer/format'
import type { AdminPage } from '../admin/AdminLayout'
import AttachCustomerDialog from './AttachCustomerDialog'
import type { AttachTarget } from './AttachCustomerDialog'
import ShiftCloseDialog from './ShiftCloseDialog'
import StaffLayout from './StaffLayout'

// Màn M36 "Dashboard nhân viên" (UC-B09) theo Stitch "Dashboard Nhân Viên (Staff)" (dfc01b9b945843b195641a0491f5f4b5).
// - Mọi số liệu là của chính nhân viên đăng nhập (API lấy từ token).
// - Đã nối API: KPI, biểu đồ, tình trạng bàn (TC-M36-10), việc cần làm gồm bàn giữ chỗ (TC-M36-14), gắn hội viên
//   (UC-62, TC-M36-12), mở / kết ca (UC-70, UC-B03), lịch ca tuần, tìm nhanh hội viên / mã HĐ / bàn (TC-M36-24).
// - "Sắp ra mắt" (cần màn khác chưa làm): F1 Tạo HĐ & "Tiếp tục" HĐ lưu tạm (POS M16), Quét QR (M17),
//   F2 / "Mở bàn" (API mở bàn UC-B02), "Đăng ký đổi ca" (F-32 chưa có đặc tả).
// - Bỏ theo quyết định F-29 / F-32: banner Online/Offline POS, "Đạt % chỉ tiêu", ghi chú giao ca.

export const AUTO_REFRESH_MS = 30_000

const RANGES: { value: StaffDashboardRange; label: string }[] = [
  { value: 'shift', label: 'Ca hiện tại' },
  { value: 'today', label: 'Hôm nay' },
  { value: '7d', label: '7 ngày qua' },
]

const STAFF_ERRORS: Record<string, string> = {
  ...ERROR_MESSAGES,
  FORBIDDEN: 'Tài khoản chưa được cấp quyền xem số liệu ca cá nhân. Vui lòng liên hệ quản lý.',
}

// Phím tắt POS (TC-M36-19, F-26): chức năng chưa có → báo "Sắp ra mắt"
const HOTKEYS: Record<string, string> = {
  F1: 'Tạo hóa đơn (POS M16)',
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
const firstName = (name: string) => name.trim().split(/\s+/).pop() ?? name
const fmtDuration = (minutes: number) => `${Math.floor(minutes / 60)} giờ ${pad2(minutes % 60)} phút`
const fmtShort = (minutes: number) => `${Math.floor(minutes / 60)}h ${pad2(minutes % 60)}m`
const AREA_LABEL: Record<string, string> = { POCKET: 'Pocket', CARAM: 'Carom', LOUNGE: 'Lounge' }
const tableLabel = (area: string | null | undefined, table: string | null | undefined) =>
  [area ? `Bàn ${AREA_LABEL[area] ?? area}` : null, table].filter(Boolean).join(' ')
const METHOD_LABEL: Record<string, string> = { CASH: 'Tiền mặt', TRANSFER: 'Chuyển khoản', CARD: 'Thẻ' }

export default function StaffDashboard({ user, onLogout, onNavigate = () => {}, onOpenCustomer = () => {} }: Props) {
  const [range, setRange] = useState<StaffDashboardRange>('shift')
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [notice, setNotice] = useState<string | null>(null)
  const [searchMessage, setSearchMessage] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [week, setWeek] = useState<MyWeek | null>(null)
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

  // Lịch ca tuần (UC-70, TC-M36-20)
  useEffect(() => {
    const ctrl = new AbortController()
    getMyWeek(undefined, ctrl.signal)
      .then(setWeek)
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted) authCheck(err)
      })
    return () => ctrl.abort()
  }, [reload, authCheck])

  // Hoạt động "thời gian thực": làm mới định kỳ; đồng hồ đếm ngược gắn khách chạy mỗi phút
  useEffect(() => {
    const timer = window.setInterval(() => setReload((r) => r + 1), AUTO_REFRESH_MS)
    const clock = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => {
      window.clearInterval(timer)
      window.clearInterval(clock)
    }
  }, [])

  const shiftId = data?.shift?.id ?? null
  // Phím tắt F1 / F2 (chưa có màn) và F4 kết ca
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F4') {
        e.preventDefault()
        if (shiftId) setClosing(true)
        else setNotice('F4 · Kết ca: bạn chưa mở ca làm việc.')
        return
      }
      const label = HOTKEYS[e.key]
      if (!label) return
      e.preventDefault()
      setNotice(`${e.key} · ${label}: Sắp ra mắt`)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shiftId])

  async function startShift() {
    try {
      const r = await openShift()
      setNotice(`Đã mở ${r.shift.name}${r.shift.code ? ` (${r.shift.code})` : ''}. Hóa đơn tạo từ giờ được tính vào ca này.`)
      setReload((x) => x + 1)
    } catch (err) {
      if (!authCheck(err)) setNotice(err instanceof ApiError && err.code === 'INVALID_STATE' ? 'Bạn đang có ca làm việc chưa kết thúc.' : (STAFF_ERRORS[err instanceof ApiError ? err.code : ''] ?? DEFAULT_ERROR))
    }
  }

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

  const shift = data?.shift ?? null
  const shiftBadge = data ? (shift ? { label: `Đang mở (${fmtShort(shift.workedMinutes)})`, open: true } : { label: 'Chưa mở ca', open: false }) : null
  const displayName = data?.staff.fullName ?? user.fullName

  return (
    <StaffLayout
      page="staffDashboard"
      user={{ ...user, fullName: displayName }}
      position={data?.staff.position}
      shiftBadge={shiftBadge}
      onNavigate={onNavigate}
      onLogout={onLogout}
      onSearch={search}
      searchMessage={searchMessage}
    >
      <Hero name={displayName} data={data} now={now} onNotice={setNotice} onOpenShift={startShift} onCloseShift={() => setClosing(true)} />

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

      {/* Bộ lọc phạm vi + thông tin ca */}
      <div className="flex flex-col justify-between gap-space-sm rounded-xl bg-surface-container-lowest p-space-sm shadow-sm md:flex-row md:items-center">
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
        {data && (
          <div className="flex flex-wrap items-center gap-space-sm px-space-sm text-caption text-on-surface-variant">
            {shift ? (
              <>
                <span className="inline-flex items-center gap-1 font-medium text-on-surface">
                  <Icon name="point_of_sale" size={16} className="text-primary" />
                  {shift.name}
                </span>
                <span className="text-outline-variant">•</span>
                <span>Bắt đầu lúc: {fmtTime(shift.startAt)}</span>
              </>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Icon name="info" size={16} className="text-secondary" />
                Chưa mở ca
              </span>
            )}
            {data.period.range === 'shift' && data.period.effectiveRange === 'today' && (
              <>
                <span className="text-outline-variant">•</span>
                <span className="rounded bg-surface-container px-2 py-0.5 font-medium text-on-surface">Số liệu tính theo hôm nay</span>
              </>
            )}
          </div>
        )}
      </div>

      {loading && (
        <p role="status" className="rounded-2xl bg-surface-container-lowest p-space-lg text-center text-body-sm text-on-surface-variant shadow-sm">
          Đang tải số liệu ca…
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

          <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-12">
            <HourlyChart data={data} name={firstName(displayName)} />
            <TableStatus summary={data.tables} onOpen={() => onNavigate('catalog')} />
          </div>

          <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-12">
            <Tasks
              tasks={data.tasks}
              now={now}
              onNavigate={onNavigate}
              onOpenCustomer={onOpenCustomer}
              onAttach={setAttaching}
              onSoon={(label) => setNotice(`${label}: Sắp ra mắt`)}
            />
            <Activities items={data.activities} />
          </div>

          <div className="grid grid-cols-1 items-start gap-space-md pb-space-lg xl:grid-cols-12">
            <Roster week={week} />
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
      {closing && shiftId && (
        <ShiftCloseDialog
          shiftId={shiftId}
          onAuth={authCheck}
          onClose={() => setClosing(false)}
          onClosed={(s) => {
            setClosing(false)
            const d = s.closingSummary?.cashDifference ?? 0
            setNotice(`Đã kết ${s.name}. Tiền mặt ${d === 0 ? 'khớp' : d > 0 ? `thừa ${fmtVnd(d)}` : `thiếu ${fmtVnd(-d)}`}.`)
            setReload((x) => x + 1)
          }}
        />
      )}
    </StaffLayout>
  )
}

// ---------------- Hero ----------------

function Hero({
  name,
  data,
  now,
  onNotice,
  onOpenShift,
  onCloseShift,
}: {
  name: string
  data: Dashboard | null
  now: number
  onNotice: (m: string) => void
  onOpenShift: () => void
  onCloseShift: () => void
}) {
  const shift = data?.shift ?? null
  const code = data?.staff.employeeCode
  const soon = (label: string) => () => onNotice(`${label}: Sắp ra mắt`)
  return (
    <section aria-label="Ca làm việc của tôi" className="relative overflow-hidden rounded-[24px] bg-gradient-to-r from-[#4f46e5] via-[#6366f1] to-[#8b5cf6] p-space-lg text-white shadow-lg lg:p-space-xl">
      <div aria-hidden="true" className="pointer-events-none absolute -top-20 -right-16 h-80 w-80 rounded-full bg-white/10 blur-3xl" />
      <div aria-hidden="true" className="pointer-events-none absolute right-48 -bottom-24 h-72 w-72 rounded-full bg-amber-400/15 blur-2xl" />
      <div className="relative z-10 flex flex-col gap-space-lg xl:flex-row xl:items-center xl:justify-between">
        <div className="max-w-xl space-y-space-xs">
          <div className="flex flex-wrap items-center gap-space-sm">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/20 px-3 py-1 text-label-badge tracking-wide text-white backdrop-blur-md">
              <span className={`h-2 w-2 rounded-full ${shift ? 'animate-pulse bg-emerald-400' : 'bg-white/60'}`} />
              {!data ? 'Đang tải ca…' : shift ? 'Đang mở ca làm việc' : 'Chưa mở ca làm việc'}
            </span>
            <span className="rounded-full bg-black/20 px-2.5 py-0.5 text-caption text-white/90">
              Thu ngân: {name}
              {code ? ` (#${code})` : ''}
            </span>
          </div>
          <h1 className="pt-1 text-headline-xl-mobile tracking-tight text-white drop-shadow-sm lg:text-headline-xl">
            {greeting(new Date(now))}, {firstName(name)} 👋
          </h1>
          <p className="text-body-regular text-white/90">
            {shift ? (
              <>
                {shift.name} từ {fmtTime(shift.startAt)} · Đã làm <strong className="font-semibold text-white">{fmtDuration(shift.workedMinutes)}</strong> ·{' '}
              </>
            ) : data ? (
              <>Chưa có ca đang mở · </>
            ) : null}
            Phân quyền: <span className="text-white/80 italic">Số liệu ca cá nhân</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-space-sm">
          <button
            type="button"
            {...COMING_SOON}
            onClick={soon('F1 · Tạo hóa đơn (POS M16)')}
            className="flex cursor-pointer items-center gap-space-sm rounded-xl bg-white px-space-md py-3 text-body-sm font-semibold text-primary shadow-md transition-all hover:scale-[1.02] hover:bg-white/95"
          >
            <Icon name="add_shopping_cart" size={20} />
            Tạo hóa đơn
            <kbd className="rounded bg-surface-container px-1.5 py-0.5 text-caption text-primary">F1</kbd>
          </button>
          <button
            type="button"
            {...COMING_SOON}
            onClick={soon('Quét QR voucher & quà (M17)')}
            className="flex cursor-pointer items-center gap-space-sm rounded-xl bg-white/20 px-space-md py-3 text-body-sm font-medium text-white backdrop-blur-md transition-all hover:scale-[1.02] hover:bg-white/30"
          >
            <Icon name="qr_code_scanner" size={20} />
            Quét QR
          </button>
          <button
            type="button"
            {...COMING_SOON}
            onClick={soon('F2 · Mở bàn (sơ đồ bàn UC-B02)')}
            className="flex cursor-pointer items-center gap-space-sm rounded-xl bg-white/20 px-space-md py-3 text-body-sm font-medium text-white backdrop-blur-md transition-all hover:scale-[1.02] hover:bg-white/30"
          >
            <Icon name="table_bar" size={20} />
            Mở bàn
            <kbd className="rounded bg-black/20 px-1.5 py-0.5 text-caption text-white/90">F2</kbd>
          </button>
          {data && !shift ? (
            <button
              type="button"
              onClick={onOpenShift}
              className="flex cursor-pointer items-center gap-space-sm rounded-xl bg-emerald-500 px-space-md py-3 text-body-sm font-semibold text-white shadow-sm transition-all hover:scale-[1.02] hover:bg-emerald-600"
            >
              <Icon name="login" size={20} />
              Mở ca
            </button>
          ) : (
            <button
              type="button"
              disabled={!shift}
              onClick={onCloseShift}
              className="flex cursor-pointer items-center gap-space-sm rounded-xl bg-amber-500/80 px-space-md py-3 text-body-sm font-semibold text-white shadow-sm transition-all hover:scale-[1.02] hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Icon name="logout" size={20} />
              Kết ca
              <kbd className="rounded bg-black/25 px-1.5 py-0.5 text-caption text-white">F4</kbd>
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

// ---------------- KPI ----------------

function ChangeBadge({ value }: { value: number | null }) {
  if (value === null) return null // kỳ trước = 0 → không hiện % (TC-M36-07)
  const up = value >= 0
  return (
    <span className={`ml-2 inline-flex items-center text-caption font-semibold ${up ? 'text-primary-container' : 'text-error'}`}>
      <Icon name={up ? 'arrow_upward' : 'arrow_downward'} size={14} />
      {up ? '+' : ''}
      {String(value).replace('.', ',')}%
    </span>
  )
}

function KpiCard({
  label,
  icon,
  iconCls,
  value,
  unit,
  change,
  footer,
  footerCls = '',
  onClick,
}: {
  label: string
  icon: string
  iconCls: string
  value: ReactNode
  unit: string
  change: number | null
  footer: ReactNode
  footerCls?: string
  onClick?: () => void
}) {
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      aria-label={label}
      className={`card-hover flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-space-md text-left shadow-sm ${onClick ? 'cursor-pointer' : ''}`}
    >
      <div className="flex w-full items-start justify-between">
        <span className="text-body-sm font-medium text-on-surface-variant">{label}</span>
        <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${iconCls}`}>
          <Icon name={icon} size={22} />
        </div>
      </div>
      <div className="pt-space-md pb-space-xs">
        <div className="flex items-baseline gap-space-xs">
          <span className="text-kpi-number text-on-surface">{value}</span>
          <span className="text-body-sm text-on-surface-variant">{unit}</span>
          <ChangeBadge value={change} />
        </div>
      </div>
      <div className="flex w-full items-center justify-between border-t border-surface-container pt-2 text-caption text-on-surface-variant">
        <span className={`truncate ${footerCls}`}>{footer}</span>
        {onClick && <Icon name="chevron_right" size={16} />}
      </div>
    </Tag>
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
    <section aria-label="Chỉ số ca cá nhân" className="stagger grid grid-cols-1 gap-space-md sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard
        label="Hóa đơn đã thanh toán"
        icon="receipt_long"
        iconCls="bg-primary-fixed/30 text-primary"
        value={<CountUp value={paidInvoices.value} format={fmtPoints} />}
        unit="bills"
        change={paidInvoices.changePercent}
        footer={`${pad2(paidInvoices.pendingCount)} đơn đang lưu tạm`}
        footerCls="font-medium text-secondary"
      />
      <KpiCard
        label={data.period.effectiveRange === 'shift' ? 'Tiền đã thu trong ca' : 'Tiền đã thu'}
        icon="payments"
        iconCls="bg-secondary-fixed/50 text-secondary"
        value={<CountUp value={revenue.value} format={fmtPoints} />}
        unit="đ"
        change={revenue.changePercent}
        footer={revenue.value > 0 ? parts.join(' • ') : 'Chưa có khoản thu'}
      />
      <KpiCard
        label="Hội viên đã phục vụ"
        icon="badge"
        iconCls="bg-tertiary-fixed text-tertiary"
        value={<CountUp value={membersServed.value} format={fmtPoints} />}
        unit="khách"
        change={membersServed.changePercent}
        footer={`${pad2(membersServed.newMembers)} hội viên mới tạo tại quầy`}
        footerCls="font-medium text-primary"
        onClick={() => onNavigate('customers')}
      />
      <KpiCard
        label="Voucher & Quà đã giao"
        icon="featured_seasonal_and_gifts"
        iconCls="bg-rose-100 text-rose-700"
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
  const max = Math.max(1, ...chart.buckets.map((b) => b.invoices))
  const peak = chart.buckets.find((b) => b.startAt === chart.peakStartAt) ?? null
  const daily = chart.granularity === 'day'
  const first = chart.buckets[0]
  const last = chart.buckets[chart.buckets.length - 1]
  const title = daily ? 'Hóa đơn theo ngày' : data.period.effectiveRange === 'shift' ? 'Hóa đơn theo giờ trong ca' : 'Hóa đơn theo giờ hôm nay'
  const total = chart.buckets.reduce((s, b) => s + b.invoices, 0)
  return (
    <section aria-label={title} className="flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-8">
      <div className="mb-space-md flex flex-wrap items-center justify-between gap-space-sm">
        <div>
          <h2 className="text-headline-sm text-on-surface">{title}</h2>
          <p className="text-caption text-on-surface-variant">
            Số lượng bills {name} chốt theo {daily ? 'ngày' : 'khung giờ'} ({first?.label} – {last?.label})
          </p>
        </div>
        <div className="flex items-center gap-space-sm text-caption text-on-surface-variant">
          <span className="inline-flex items-center gap-1">
            <span className="h-3 w-3 rounded-sm bg-gradient-to-t from-[#6366f1] to-[#8b5cf6]" /> Số hóa đơn
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Giờ cao điểm
          </span>
        </div>
      </div>
      {total === 0 ? (
        <p className="flex h-56 items-center justify-center rounded-xl bg-surface-container-low text-body-sm text-on-surface-variant">
          Chưa có hóa đơn nào trong phạm vi này
        </p>
      ) : (
        <div className="relative pt-12">
          {peak && (
            <div className="absolute top-0 left-1/2 z-20 -translate-x-1/2 rounded-lg border border-surface-container bg-surface/95 px-3 py-1.5 text-on-surface shadow-lg backdrop-blur-md">
              <div className="flex items-center gap-1 text-caption font-semibold text-primary">
                <span className="h-1.5 w-1.5 animate-ping rounded-full bg-primary" />
                {peak.label} • Cao điểm
              </div>
              <div className="text-caption font-medium text-on-surface">
                {peak.invoices} hóa đơn • {fmtVnd(peak.revenue)} thu ngân
              </div>
            </div>
          )}
          <ul aria-label="Số hóa đơn từng khung" className="flex h-48 items-end gap-1 border-b border-surface-dim sm:gap-2">
            {chart.buckets.map((b) => (
              <Bar key={b.startAt} b={b} max={max} peak={b.startAt === chart.peakStartAt} />
            ))}
          </ul>
          <div className="flex gap-1 pt-2 text-center text-caption text-on-surface-variant sm:gap-2">
            {chart.buckets.map((b, i) => (
              <span
                key={b.startAt}
                className={`flex-1 truncate ${b.current ? 'font-semibold text-tertiary-container' : b.future ? 'text-outline' : b.startAt === chart.peakStartAt ? 'font-semibold text-primary' : ''} ${
                  chart.buckets.length > 12 && i % 3 !== 0 && !b.current ? 'invisible' : ''
                }`}
              >
                {b.label}
                {b.current && chart.buckets.length <= 12 ? ' (Hiện tại)' : ''}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

function Bar({ b, max, peak }: { b: ChartBucket; max: number; peak: boolean }) {
  const label = b.future ? `${b.label}: chưa tới` : `${b.label}: ${b.invoices} hóa đơn`
  return (
    <li aria-label={label} className="flex h-full flex-1 flex-col items-center justify-end">
      <span className={`mb-1 text-[11px] font-semibold ${peak ? 'text-primary' : 'text-on-surface-variant'}`}>{b.future ? '--' : b.invoices || ''}</span>
      <div
        className={`w-full max-w-[46px] rounded-md ${
          b.future
            ? 'h-2.5 border border-dashed border-tertiary-fixed bg-surface-container'
            : peak
              ? 'bg-gradient-to-b from-[#10b981] to-[#0f5132]'
              : 'bg-gradient-to-b from-[#8b5cf6] to-[#4f46e5]'
        } ${b.current ? 'opacity-90' : ''}`}
        style={b.future ? undefined : { height: `${Math.max(b.invoices ? 6 : 0, (b.invoices / max) * 100)}%` }}
      />
    </li>
  )
}

// ---------------- Tình trạng bàn chơi (TC-M36-10) ----------------

const AREA_ROWS = [
  { key: 'POCKET', label: 'Bàn Pocket (Lỗ)', dot: 'bg-emerald-500', bar: 'bg-emerald-500' },
  { key: 'CARAM', label: 'Bàn Carom (3 Băng)', dot: 'bg-amber-500', bar: 'bg-amber-500' },
] as const

function TableStatus({ summary, onOpen }: { summary: TableSummary; onOpen: () => void }) {
  return (
    <section aria-label="Tình trạng bàn chơi" className="flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-4">
      <div className="flex items-center justify-between">
        <h2 className="text-headline-sm text-on-surface">Tình trạng bàn chơi</h2>
        <span className="rounded-full bg-primary-fixed/40 px-2 py-0.5 text-caption font-semibold text-primary">
          {summary.available}/{summary.total} Trống
        </span>
      </div>
      {summary.total === 0 ? (
        <p className="my-space-md rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant">Chưa có bàn chơi nào trong danh mục.</p>
      ) : (
        <div className="my-space-md space-y-space-md">
          {AREA_ROWS.map((r) => {
            const a = summary.areas[r.key]
            if (!a) return null
            return (
              <div key={r.key} aria-label={`${r.label}: ${a.available}/${a.total} trống`} className="space-y-space-xs rounded-xl bg-surface-container-low p-space-sm">
                <div className="flex items-center justify-between text-body-sm">
                  <span className="flex items-center gap-1.5 font-semibold text-on-surface">
                    <span className={`h-2.5 w-2.5 rounded-full ${r.dot}`} /> {r.label}
                  </span>
                  <span className="text-on-surface-variant">
                    <strong className="text-on-surface">{a.available}</strong> / {a.total} trống
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-surface-container-highest">
                  <div className={`h-full rounded-full ${r.bar}`} style={{ width: `${pct(a.available, a.total)}%` }} />
                </div>
                <p className="text-caption text-on-surface-variant">
                  Đang chơi {a.playing} • Giữ chỗ {a.reserved}
                  {a.maintenance ? ` • Bảo trì ${a.maintenance}` : ''}
                </p>
              </div>
            )
          })}
        </div>
      )}
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full cursor-pointer items-center justify-center gap-1 rounded-xl bg-surface-container py-2.5 text-body-sm font-semibold text-on-surface transition-colors hover:bg-surface-variant"
      >
        Xem sơ đồ bàn chi tiết
        <Icon name="arrow_forward" size={18} />
      </button>
    </section>
  )
}

const WEEKDAY = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']
const fmtHours = (m: number) => `${Math.floor(m / 60)}${m % 60 ? `h${pad2(m % 60)}` : ''} giờ`
const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`

function Roster({ week }: { week: MyWeek | null }) {
  return (
    <section aria-label="Lịch ca của tôi" className="rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-6">
      <div className="flex items-center justify-between border-b border-surface-container pb-space-sm">
        <div>
          <h2 className="text-headline-sm text-on-surface">Lịch ca của tôi tuần này</h2>
          <p className="text-caption text-on-surface-variant">{week ? `${ddmm(week.weekStart)} - ${ddmm(week.weekEnd)}/${week.weekEnd.slice(0, 4)}` : 'Đang tải lịch ca…'}</p>
        </div>
        {week && <span className="rounded bg-surface-container px-2 py-0.5 text-caption text-on-surface">Tổng: {fmtHours(week.totalMinutes)}</span>}
      </div>
      {week && (
        <ol className="grid grid-cols-7 gap-2 pt-space-md text-center">
          {week.days.map((d, i) => {
            const s = d.shifts[0]
            const label = s ? (d.isToday && s.status === 'OPEN' ? `${fmtTime(s.startAt)}${s.plannedEndAt ? `-${fmtTime(s.plannedEndAt)}` : ''}` : s.name.replace(/\s*\(.*\)$/, '')) : 'Nghỉ'
            return (
              <li
                key={d.date}
                aria-label={`${WEEKDAY[i]} ${ddmm(d.date)}: ${s ? `${s.name}${s.status === 'CLOSED' ? ' (đã kết)' : s.status === 'OPEN' ? ' (đang mở)' : ''}` : 'Nghỉ'}`}
                className={`flex flex-col items-center rounded-xl p-2 ${d.isToday ? 'border-2 border-indigo-500 bg-gradient-to-b from-indigo-50 to-purple-50 shadow-sm' : 'bg-surface-container-low'}`}
              >
                <span className={`text-caption font-medium ${d.isToday ? 'font-semibold text-indigo-700' : 'text-on-surface-variant'}`}>{d.isToday ? 'Hôm nay' : WEEKDAY[i]}</span>
                <span className={`py-1 text-body-sm font-semibold ${d.isToday ? 'text-indigo-900' : 'text-on-surface'}`}>{d.date.slice(8, 10)}</span>
                <span
                  className={`w-full truncate rounded px-1 py-0.5 text-[10px] ${
                    !s ? 'bg-rose-100 font-medium text-rose-700' : d.isToday ? 'bg-indigo-600 font-semibold text-white' : s.status === 'CLOSED' ? 'bg-surface-container text-on-surface-variant line-through' : 'bg-surface-container text-on-surface'
                  }`}
                >
                  {label}
                </span>
              </li>
            )
          })}
        </ol>
      )}
      <div className="mt-space-md flex items-center justify-between pt-space-xs text-caption text-on-surface-variant">
        <span>Yêu cầu đổi ca: Cần gửi trước 24h</span>
        <button type="button" {...COMING_SOON} className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-primary hover:underline">
          Đăng ký đổi ca <Icon name="arrow_forward" size={14} />
        </button>
      </div>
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
          <p className="truncate text-body-sm font-medium text-on-surface">{title}</p>
          <p className={`truncate text-caption ${detailCls}`}>{detail}</p>
        </div>
      </div>
      {action}
    </li>
  )
}

const actionCls = 'shrink-0 cursor-pointer rounded-lg px-3 py-1.5 text-caption font-semibold transition-colors'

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
  onSoon: (label: string) => void
}) {
  // Hóa đơn hết hạn gắn khách trong lúc đang mở màn → ẩn ngay (TC-M36-12)
  const visible = tasks.filter((t) => t.type !== 'UNATTACHED_INVOICE' || countdown(t.attachDeadline, now))
  return (
    <section aria-label="Việc cần làm trong ca" className="rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-7">
      <div className="flex items-center justify-between border-b border-surface-container pb-space-sm">
        <div className="flex items-center gap-space-sm">
          <h2 className="text-headline-sm text-on-surface">Việc cần làm trong ca</h2>
          <span className={`rounded-full px-2 py-0.5 text-label-badge ${visible.length ? 'bg-error-container text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
            {pad2(visible.length)} việc
          </span>
        </div>
        <span className="text-caption text-on-surface-variant">Cần xử lý trước giờ giao ca</span>
      </div>
      {visible.length === 0 ? (
        <p className="py-space-lg text-center text-body-sm text-on-surface-variant">Tuyệt vời! Không còn việc nào cần xử lý.</p>
      ) : (
        <ul className="divide-y divide-surface-container">
          {visible.map((t) => {
            if (t.type === 'PENDING_INVOICE')
              return (
                <TaskRow
                  key={`${t.type}-${t.id}`}
                  icon="pending_actions"
                  iconCls="bg-amber-100 text-amber-800"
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
                      className={`${actionCls} bg-primary text-on-primary hover:bg-primary-container`}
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
                  iconCls="bg-blue-100 text-blue-800"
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
                      className={`${actionCls} bg-surface-container text-on-surface hover:bg-surface-variant`}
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
                  iconCls="bg-emerald-100 text-emerald-800"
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
                      className={`${actionCls} bg-secondary-container text-on-secondary-container hover:opacity-90`}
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
                  iconCls="bg-indigo-100 text-indigo-800"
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
                      onClick={() => onSoon(`Mở bàn ${t.tableCode} (UC-B02)`)}
                      aria-label={`Mở bàn ${t.tableCode}`}
                      className={`${actionCls} bg-indigo-600 text-white hover:bg-indigo-700`}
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
                iconCls="bg-rose-100 text-rose-800"
                title={`Yêu cầu ${t.points > 0 ? 'bù +' : 'trừ −'}${fmtPoints(Math.abs(t.points))} điểm cho ${customer?.fullName ?? 'khách'}`}
                detail={`${st.text} (${t.status === 'REJECTED' && t.reviewNote ? t.reviewNote : t.reason})`}
                detailCls={st.cls}
                action={
                  <button
                    type="button"
                    {...(customer ? { onClick: () => onOpenCustomer(customer.id, { tab: 'points' }) } : COMING_SOON)}
                    aria-label={`Xem yêu cầu điểm của ${customer?.fullName ?? 'khách'}`}
                    className={`${actionCls} bg-surface-container text-on-surface-variant hover:text-on-surface`}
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
  INVOICE_PAID: { icon: 'done', cls: 'bg-emerald-500' },
  VOUCHER_REDEEMED: { icon: 'confirmation_number', cls: 'bg-indigo-500' },
  GIFT_HANDED: { icon: 'card_giftcard', cls: 'bg-amber-500' },
  CUSTOMER_CREATED: { icon: 'person_add', cls: 'bg-blue-500' },
  ADJUSTMENT_REQUESTED: { icon: 'rule', cls: 'bg-rose-500' },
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
    <section aria-label="Hoạt động gần đây của tôi" className="rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-5">
      <div className="flex items-center justify-between border-b border-surface-container pb-space-sm">
        <h2 className="text-headline-sm text-on-surface">Hoạt động gần đây của tôi</h2>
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
                <div className={`z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white ring-4 ring-surface-container-lowest ${meta.cls}`}>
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
    <section aria-label="Chiến dịch đang chạy" className="space-y-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-6">
      <div className="flex items-center justify-between border-b border-surface-container pb-space-sm">
        <h2 className="text-headline-sm text-on-surface">Chiến dịch đang chạy &amp; Nhắc nhở</h2>
        <span className="text-caption font-semibold text-secondary">Áp dụng tại POS</span>
      </div>
      {items.length === 0 ? (
        <p className="py-space-md text-center text-body-sm text-on-surface-variant">Hiện không có chiến dịch nào đang mở.</p>
      ) : (
        items.map((c) => (
          <article key={c.id} aria-label={c.name} className="flex items-start gap-space-md rounded-xl border border-secondary-fixed bg-gradient-to-r from-amber-50 to-orange-50 p-space-md">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary-container text-on-secondary-container">
              <Icon name="campaign" size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-space-sm">
                <h3 className="truncate text-body-sm font-semibold text-on-surface">{c.name}</h3>
                <span className="shrink-0 rounded bg-secondary-container px-2 py-0.5 text-label-badge text-on-secondary-container">Còn {fmtPoints(c.remainingQuantity)} mã</span>
              </div>
              <p className="mt-0.5 text-caption text-on-surface-variant">{voucherText(c)}</p>
            </div>
          </article>
        ))
      )}
    </section>
  )
}
