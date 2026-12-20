import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { adjustPoints, listCustomers } from '../../api/customers'
import type { AdjustReasonType, CustomerListItem, PointTxType } from '../../api/customers'
import { getPointLedgerSummary, listPointLedger } from '../../api/points'
import type { LedgerActorType, LedgerItem, LedgerMeta, LedgerQuery, LedgerRange, LedgerSummary } from '../../api/points'
import { Icon } from '../../components/Icon'
import { COMING_SOON, DEFAULT_ERROR, ERROR_MESSAGES, fmtDate, fmtPoints, txMeta } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'

// Màn M21 "Nhật ký giao dịch điểm thưởng" (Stitch abff268544c944248955557b8098eef0), UC-29 phía quản trị + UC-57.
// Sổ cái chỉ thêm: không có nút sửa / xoá giao dịch (TC-M21-09).
// Điều chỉnh thủ công dùng API UC-30: Boss ghi sổ ngay; nhân viên có point.adjust → gửi Boss duyệt (quyết định F-06).
// Stitch ghi "từ 500 điểm trở lên vào hàng đợi duyệt" – trái với F-06 đã chốt nên không dùng.
// Chưa có: mã hóa đơn liên quan (module hóa đơn), xuất báo cáo (UC-59) → "—" / "Sắp ra mắt".

const SEARCH_DEBOUNCE_MS = 300
const TZ = 'Asia/Ho_Chi_Minh'

const RANGES: { value: LedgerRange; label: string }[] = [
  { value: '7d', label: '7 ngày' },
  { value: '14d', label: '14 ngày' },
  { value: '30d', label: '30 ngày' },
  { value: 'quarter', label: 'Quý này' },
]
const RANGE_TITLE: Record<LedgerRange, string> = { '7d': '7 ngày gần nhất', '14d': '14 ngày gần nhất', '30d': '30 ngày gần nhất', quarter: 'quý này' }

const TYPE_LABEL: Record<PointTxType, string> = {
  EARN: 'Tích điểm',
  REDEEM: 'Đổi quà',
  CLAIM_VOUCHER: 'Đổi voucher',
  REVERSAL: 'Hoàn tác',
  REDEEM_REFUND: 'Hoàn điểm',
  ADJUSTMENT: 'Bù / điều chỉnh',
  MERGE_IN: 'Gộp thẻ',
  MERGE_OUT: 'Chuyển khi gộp',
}
const TYPE_BADGE: Record<string, string> = {
  EARN: 'bg-primary-fixed/60 text-primary-container',
  CLAIM_VOUCHER: 'bg-tertiary-fixed text-on-tertiary-fixed-variant',
  REDEEM: 'bg-error-container/70 text-error',
  ADJUSTMENT: 'bg-secondary-fixed text-on-secondary-fixed',
  MERGE_IN: 'bg-surface-container-high text-tertiary',
  MERGE_OUT: 'bg-surface-container-high text-tertiary',
  REVERSAL: 'bg-surface-container-high text-on-surface-variant',
  REDEEM_REFUND: 'bg-tertiary-fixed text-tertiary',
}
const ACTORS: { value: '' | LedgerActorType; label: string }[] = [
  { value: '', label: 'Tất cả' },
  { value: 'STAFF', label: 'Thu ngân / nhân viên' },
  { value: 'BOSS', label: 'Boss' },
  { value: 'CUSTOMER', label: 'Khách tự đổi' },
  { value: 'SYSTEM', label: 'Hệ thống' },
]
const ACTOR_LABEL: Record<LedgerActorType, string> = { STAFF: 'Nhân viên', BOSS: 'Boss', CUSTOMER: 'Hội viên tự đổi', SYSTEM: 'Hệ thống Điểm Hẹn' }
// Chip lọc nhanh (TC-M21-06)
const CHIPS: { type: '' | PointTxType; label: string }[] = [
  { type: '', label: 'Tất cả' },
  { type: 'EARN', label: 'Tích bill' },
  { type: 'CLAIM_VOUCHER', label: 'Đổi voucher' },
  { type: 'ADJUSTMENT', label: 'Bù sự cố' },
  { type: 'REVERSAL', label: 'Hoàn huỷ' },
]

const LEDGER_ERRORS: Record<string, string> = { ...ERROR_MESSAGES, FORBIDDEN: 'Bạn chưa được cấp quyền xem nhật ký giao dịch điểm (point.view).' }
const errorOf = (err: unknown) =>
  err instanceof ApiError
    ? err.code === 'VALIDATION_ERROR' && err.details[0]?.message
      ? String(err.details[0].message)
      : (LEDGER_ERRORS[err.code] ?? DEFAULT_ERROR)
    : DEFAULT_ERROR
const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}
const fmtPhone = (p: string) => (/^\d{10}$/.test(p) ? `${p.slice(0, 4)}.${p.slice(4, 7)}.${p.slice(7)}` : p)
const fmtClock = (iso: string) => new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso))
// "dd/mm" theo giờ VN (cắt từ dd/mm/yyyy)
const fmtDayMonth = (iso: string) => fmtDate(iso).slice(0, 5)
const weekday = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(new Date(iso))
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtPoints(Math.abs(n))}`

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  onOpenCustomer?: (id: string) => void
}

type ListResult = { key: string; items: LedgerItem[]; meta: LedgerMeta | null; error: string | null }
type SummaryResult = { key: string; data: LedgerSummary | null; error: string | null }

export default function PointLedger({ user, onLogout, onNavigate = () => {}, onOpenCustomer = () => {} }: Props) {
  const [range, setRange] = useState<LedgerRange>('14d')
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [type, setType] = useState<'' | PointTxType>('')
  const [actor, setActor] = useState<'' | LedgerActorType>('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState<20 | 50 | 100>(20)
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<ListResult | null>(null)
  const [summary, setSummary] = useState<SummaryResult | null>(null)
  const [adjusting, setAdjusting] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const query: LedgerQuery = { q: q || undefined, type: type || undefined, actor: actor || undefined, from: from || undefined, to: to || undefined, page, limit }
  const listKey = JSON.stringify([query, reload])
  const sumKey = JSON.stringify([range, reload])
  const listLoading = list?.key !== listKey
  // Giữ meta cũ trong lúc tải để chip / nút không nhảy
  const meta = list?.meta ?? null
  const hasFilters = Boolean(q || type || actor || from || to)

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  const handleAuth = useRef((err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return true
    }
    return false
  })

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(searchText.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchText])

  useEffect(() => {
    const ctrl = new AbortController()
    const params = (JSON.parse(listKey) as [LedgerQuery, number])[0]
    listPointLedger(params, ctrl.signal)
      .then(({ items, meta: m }) => setList({ key: listKey, items, meta: m, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setList((prev) => ({ key: listKey, items: [], meta: prev?.meta ?? null, error: errorOf(err) }))
      })
    return () => ctrl.abort()
  }, [listKey])

  useEffect(() => {
    const ctrl = new AbortController()
    getPointLedgerSummary(range, ctrl.signal)
      .then((d) => setSummary({ key: sumKey, data: d, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setSummary({ key: sumKey, data: null, error: errorOf(err) })
      })
    return () => ctrl.abort()
  }, [sumKey, range])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  function logout() {
    clearTokens()
    onLogout()
  }
  function clearFilters() {
    setSearchText('')
    setQ('')
    setType('')
    setActor('')
    setFrom('')
    setTo('')
    setPage(1)
  }
  const setAndReset = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v)
    setPage(1)
  }

  const sum = summary?.key === sumKey ? summary.data : (summary?.data ?? null)
  const sumError = summary?.key === sumKey ? summary.error : null
  const listError = !listLoading ? (list?.error ?? null) : null
  const items = !listLoading ? (list?.items ?? []) : []
  const forbidden = Boolean(listError?.includes('point.view'))

  return (
    <AdminLayout page="points" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        {/* Tiêu đề */}
        <div className="flex flex-col justify-between gap-space-md lg:flex-row lg:items-center">
          <div className="flex flex-col space-y-1">
            <nav aria-label="Đường dẫn" className="flex items-center gap-2 text-caption text-on-surface-variant">
              <span>Loyalty &amp; Ưu đãi</span>
              <Icon name="chevron_right" size={14} />
              <span className="font-medium text-primary">Nhật ký giao dịch điểm</span>
            </nav>
            <h1 className="pt-1 text-headline-xl-mobile tracking-tight text-on-surface md:text-headline-xl">Nhật ký giao dịch điểm thưởng</h1>
            <p className="max-w-3xl text-body-sm text-on-surface-variant">
              Theo dõi toàn vẹn lịch sử biến động điểm: tích lũy từ hóa đơn, khấu trừ voucher, đổi quà, hoàn tác sự cố và lệnh điều chỉnh trên toàn CLB Điểm Hẹn.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-space-sm self-start lg:self-center">
            <button type="button" {...COMING_SOON} className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface-container-lowest px-space-md py-2.5 text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container">
              <Icon name="download" size={18} className="text-on-surface-variant" />
              Xuất báo cáo (CSV/Excel)
            </button>
            {meta?.canAdjust && (
              <button
                type="button"
                onClick={() => setAdjusting(true)}
                aria-haspopup="dialog"
                className="flex cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-primary-container via-primary to-surface-tint px-space-lg py-2.5 text-body-sm-medium text-on-primary shadow-md hover:opacity-95"
              >
                <Icon name="tune" size={18} />
                Tạo điều chỉnh thủ công
              </button>
            )}
          </div>
        </div>

        {forbidden ? (
          <div role="alert" className="animate-slide-down rounded-xl bg-error-container px-space-md py-space-md text-body-sm text-on-error-container">
            {listError}
          </div>
        ) : (
          <>
            {/* KPI */}
            <section aria-label="Chỉ số điểm" className="grid grid-cols-1 gap-space-lg sm:grid-cols-2 lg:grid-cols-4">
              <Kpi label="Điểm phát hành" sub="Total issued" icon="add_circle" iconCls="bg-primary-fixed/60 text-primary-container" value={sum?.kpi.issued}>
                {sum &&
                  (sum.kpi.issuedChangePercent === null ? (
                    <span className="text-on-surface-variant">Chưa có kỳ trước để so sánh</span>
                  ) : (
                    <span className={`flex items-center gap-1 font-semibold ${sum.kpi.issuedChangePercent >= 0 ? 'text-primary-container' : 'text-error'}`}>
                      <Icon name={sum.kpi.issuedChangePercent >= 0 ? 'trending_up' : 'trending_down'} size={16} />
                      {sum.kpi.issuedChangePercent >= 0 ? '+' : '−'}
                      {String(Math.abs(sum.kpi.issuedChangePercent)).replace('.', ',')}%<span className="font-normal text-on-surface-variant">so với kỳ trước</span>
                    </span>
                  ))}
              </Kpi>
              <Kpi label="Điểm đã tiêu" sub="Redeemed" icon="shopping_cart" iconCls="bg-tertiary-fixed text-tertiary" value={sum?.kpi.spent}>
                <span className="text-on-surface-variant">Đổi quà &amp; voucher</span>
              </Kpi>
              <Kpi label="Thu hồi / Hoàn tác" sub="Revoked" icon="history" iconCls="bg-error-container/70 text-error" value={sum?.kpi.revoked}>
                {sum && <span className="rounded-full bg-surface-container-high px-2 py-0.5 font-semibold text-on-surface-variant">Tỷ lệ hoàn hủy {String(sum.kpi.revokedRate).replace('.', ',')}%</span>}
              </Kpi>
              <Kpi label="Đang lưu hành" sub="Outstanding" icon="account_balance_wallet" iconCls="bg-secondary-container text-on-secondary-fixed" value={sum?.kpi.outstanding} highlight>
                <span className="text-on-surface-variant">Tổng số dư sẵn sàng đổi thưởng của hội viên</span>
              </Kpi>
            </section>
            {sumError && (
              <p role="alert" className="animate-slide-down rounded-lg bg-error-container px-3 py-2 text-body-sm text-on-error-container">
                {sumError}
              </p>
            )}

            {/* Biểu đồ */}
            <section aria-label="Biểu đồ biến động điểm" className="rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
              <div className="mb-4 flex flex-col justify-between gap-3 lg:flex-row lg:items-start">
                <div>
                  <h2 className="text-headline-sm text-on-surface">Biến động điểm tích &amp; tiêu {RANGE_TITLE[range]}</h2>
                  <p className="text-caption text-on-surface-variant">Tích lũy (EARN), tiêu dùng (đổi quà + voucher) và điều chỉnh {sum?.bucket === 'week' ? 'theo tuần' : 'theo ngày'}</p>
                </div>
                <div className="flex flex-col items-start gap-2 lg:items-end">
                  <div className="flex flex-wrap items-center gap-3 text-caption text-on-surface-variant">
                    <Legend color="bg-primary-container" label="Tích luỹ (EARN)" />
                    <Legend color="bg-tertiary-container" label="Tiêu dùng (REDEEM)" />
                    <Legend color="bg-secondary-container" label="Điều chỉnh (ADJUST)" />
                  </div>
                  <div role="group" aria-label="Kỳ biểu đồ" className="inline-flex rounded-xl bg-surface-container-low p-1 text-caption">
                    {RANGES.map((r) => (
                      <button
                        key={r.value}
                        type="button"
                        aria-pressed={range === r.value}
                        onClick={() => setRange(r.value)}
                        className={`cursor-pointer rounded-lg px-3 py-1 ${range === r.value ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              {sum ? <BarChart data={sum} /> : <div className="h-[240px] animate-pulse rounded-xl bg-surface-container" />}
            </section>

            {/* Bộ lọc */}
            <section aria-label="Bộ lọc giao dịch" className="space-y-3 rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px] flex-1">
                  <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" />
                  <input
                    type="search"
                    aria-label="Tìm khách hàng"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    maxLength={100}
                    placeholder="Tìm tên, SĐT (09...), mã KH (KH000...)"
                    className="w-full rounded-xl bg-surface-container-low py-2.5 pr-4 pl-9 text-body-sm text-on-surface placeholder:text-outline focus:ring-2 focus:ring-primary/30 focus:outline-none"
                  />
                </div>
                <Select label="Loại giao dịch" value={type} onChange={setAndReset(setType)} options={[{ value: '', label: 'Tất cả' }, ...Object.entries(TYPE_LABEL).map(([v, l]) => ({ value: v, label: `${l} (${v})` }))]} />
                <Select label="Người tạo" value={actor} onChange={setAndReset(setActor)} options={ACTORS} />
                <label className="flex items-center gap-1.5 rounded-xl bg-surface-container-low px-3 py-1.5 text-body-sm text-on-surface">
                  <Icon name="calendar_month" size={18} className="text-on-surface-variant" />
                  <span className="sr-only">Từ ngày</span>
                  <input type="date" aria-label="Từ ngày" value={from} max={to || undefined} onChange={(e) => setAndReset(setFrom)(e.target.value)} className="bg-transparent text-body-sm" />
                  <span aria-hidden="true">–</span>
                  <input type="date" aria-label="Đến ngày" value={to} min={from || undefined} onChange={(e) => setAndReset(setTo)(e.target.value)} className="bg-transparent text-body-sm" />
                </label>
                <button
                  type="button"
                  onClick={clearFilters}
                  disabled={!hasFilters}
                  aria-label="Xóa bộ lọc"
                  title="Xóa bộ lọc"
                  className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl bg-surface-container-low text-on-surface-variant hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Icon name="filter_alt_off" size={20} />
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div role="group" aria-label="Lọc nhanh" className="flex flex-wrap items-center gap-2 text-caption">
                  <span className="text-on-surface-variant">Lọc nhanh:</span>
                  {CHIPS.map((c) => {
                    const n = c.type ? (meta?.counts[c.type] ?? 0) : (meta?.counts.all ?? 0)
                    const active = type === c.type
                    return (
                      <button
                        key={c.label}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setAndReset(setType)(c.type)}
                        className={`cursor-pointer rounded-full px-3 py-1 font-medium ${active ? 'bg-primary-container text-on-primary' : 'bg-surface-container-low text-on-surface hover:bg-surface-container'}`}
                      >
                        {c.label} ({c.type ? '+' : ''}
                        {fmtPoints(n)})
                      </button>
                    )
                  })}
                </div>
                <span className="text-caption text-on-surface-variant" aria-live="polite">
                  Tìm thấy <strong className="text-on-surface">{meta ? fmtPoints(meta.total) : '–'}</strong> giao dịch điểm
                </span>
              </div>
            </section>

            {listError && (
              <div role="alert" className="animate-slide-down flex items-center justify-between gap-2 rounded-xl bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
                <span>{listError}</span>
                <button type="button" onClick={() => setReload((r) => r + 1)} className="cursor-pointer font-semibold underline">
                  Thử lại
                </button>
              </div>
            )}

            {/* Bảng */}
            <section aria-label="Bảng giao dịch điểm" className="overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm">
              {listLoading ? (
                <div role="status" aria-label="Đang tải giao dịch" className="space-y-3 p-space-md">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-14 animate-pulse rounded-lg bg-surface-container" />
                  ))}
                </div>
              ) : items.length === 0 && !listError ? (
                <div className="flex flex-col items-center gap-1 py-12 text-center">
                  <Icon name="receipt_long" size={40} className="text-outline" />
                  <span className="text-body-semibold text-on-surface">{hasFilters ? 'Không có giao dịch phù hợp bộ lọc' : 'Chưa có giao dịch điểm nào'}</span>
                  {hasFilters && (
                    <button type="button" onClick={clearFilters} className="mt-2 cursor-pointer rounded-lg bg-primary-container px-space-md py-2 text-body-sm font-medium text-on-primary">
                      Xóa bộ lọc
                    </button>
                  )}
                </div>
              ) : (
                <div className="relative overflow-x-auto">
                  <table className="w-full min-w-[1000px] border-collapse text-left">
                    <thead>
                      <tr className="bg-surface-container-low text-label-badge tracking-wider text-on-surface-variant uppercase">
                        <th className="px-4 py-3">Thời gian</th>
                        <th className="px-4 py-3">Khách hàng</th>
                        <th className="px-4 py-3">Loại giao dịch</th>
                        <th className="px-4 py-3 text-right">Biến động</th>
                        <th className="px-4 py-3 text-right">Số dư sau</th>
                        <th className="px-4 py-3">Chứng từ liên quan</th>
                        <th className="px-4 py-3">Người thực hiện &amp; lý do</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-surface-container">
                      {items.map((t) => (
                        <Row key={t.id} t={t} onOpenCustomer={onOpenCustomer} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {meta && !listLoading && meta.total > 0 && (
                <div className="flex flex-col justify-between gap-3 border-t border-surface-container px-space-md py-3 text-body-sm text-on-surface-variant sm:flex-row sm:items-center">
                  <label className="flex items-center gap-2">
                    Hiển thị
                    <select
                      value={limit}
                      onChange={(e) => {
                        setLimit(Number(e.target.value) as 20 | 50 | 100)
                        setPage(1)
                      }}
                      className="rounded bg-surface-container-low px-2 py-1 text-body-sm text-on-surface"
                    >
                      {[20, 50, 100].map((n) => (
                        <option key={n} value={n}>
                          {n} dòng/trang
                        </option>
                      ))}
                    </select>
                    trên tổng số <strong className="text-on-surface">{fmtPoints(meta.total)}</strong> kết quả
                  </label>
                  <Pagination page={page} pages={Math.max(1, Math.ceil(meta.total / limit))} onPage={setPage} />
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {adjusting && (
        <ManualAdjustModal
          isBoss={user.role === 'BOSS'}
          onClose={() => setAdjusting(false)}
          onDone={(msg) => {
            setAdjusting(false)
            setToast(msg)
            setReload((r) => r + 1)
          }}
        />
      )}
      {toast && (
        <div role="status" aria-live="polite" className="fixed right-4 bottom-4 z-[60] flex items-center gap-2 rounded-xl bg-inverse-surface px-4 py-3 text-body-sm text-white shadow-xl">
          <Icon name="check_circle" size={18} className="text-emerald-300" />
          {toast}
        </div>
      )}
    </AdminLayout>
  )
}

function Kpi({
  label,
  sub,
  icon,
  iconCls,
  value,
  highlight = false,
  children,
}: {
  label: string
  sub: string
  icon: string
  iconCls: string
  value: number | undefined
  highlight?: boolean
  children?: ReactNode
}) {
  return (
    <div
      className={`relative flex flex-col justify-between overflow-hidden rounded-2xl p-space-lg shadow-sm ${
        highlight ? 'bg-gradient-to-br from-secondary-fixed/40 to-surface-container-lowest ring-1 ring-secondary-container/40' : 'bg-surface-container-lowest'
      }`}
    >
      <div className="flex items-start justify-between">
        <div className="flex flex-col">
          <span className="text-caption font-semibold tracking-wider text-on-surface-variant uppercase">
            {label} <span className="normal-case">({sub})</span>
          </span>
          <span className={`mt-1 text-kpi-number ${highlight ? 'text-secondary' : 'text-on-surface'}`} data-testid={`kpi-${sub.toLowerCase().replace(/\s/g, '-')}`}>
            {value === undefined ? '–' : <CountUp value={value} format={fmtPoints} />} <span className="text-base font-normal text-on-surface-variant">điểm</span>
          </span>
        </div>
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${iconCls}`}>
          <Icon name={icon} size={22} />
        </div>
      </div>
      <div className="mt-4 flex items-center gap-1 text-caption">{children}</div>
    </div>
  )
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-2.5 w-2.5 rounded-full ${color}`} />
      {label}
    </span>
  )
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: never) => void; options: { value: string; label: string }[] }) {
  return (
    <label className="relative flex items-center gap-1 rounded-xl bg-surface-container-low py-2.5 pr-8 pl-3 text-body-sm text-on-surface">
      <span className="whitespace-nowrap">{label}:</span>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as never)} className="cursor-pointer appearance-none bg-transparent font-medium focus:outline-none">
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="expand_more" size={18} className="pointer-events-none absolute right-2 text-on-surface-variant" />
    </label>
  )
}

// Cột chồng: EARN (xanh) + REDEEM (xanh dương) + ADJUST (vàng, trị tuyệt đối). Rê chuột / focus để xem chi tiết.
function BarChart({ data }: { data: LedgerSummary }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(...data.buckets.map((b) => b.earn + b.redeem + Math.abs(b.adjust)), 1)
  const active = hover ?? data.buckets.length - 1
  const b = data.buckets[active]
  const label = (start: string, i: number) => {
    if (data.bucket === 'week') return `T${i + 1}`
    const wd = weekday(start)
    return wd === 'Sat' ? 'T7' : wd === 'Sun' ? 'CN' : fmtDayMonth(start)
  }
  const tooltipTitle = (start: string) => (data.bucket === 'week' ? `Tuần từ ${fmtDate(start)}` : fmtDate(start))
  return (
    <div className="relative">
      {b && (
        <div data-testid="chart-tooltip" className="absolute top-0 right-0 z-10 rounded-xl bg-surface-container-lowest p-3 text-caption shadow-lg ring-1 ring-surface-container">
          <div className="mb-1 font-semibold text-on-surface">
            {tooltipTitle(b.start)} • {b.count} giao dịch
          </div>
          <div className="flex justify-between gap-4">
            <span>
              <span className="text-primary-container">●</span> Phát hành:
            </span>
            <strong className="text-primary">+{fmtPoints(b.earn)} điểm</strong>
          </div>
          <div className="flex justify-between gap-4">
            <span>
              <span className="text-tertiary-container">●</span> Tiêu dùng:
            </span>
            <strong className="text-tertiary">−{fmtPoints(b.redeem)} điểm</strong>
          </div>
          <div className="flex justify-between gap-4">
            <span>
              <span className="text-secondary-container">●</span> Điều chỉnh:
            </span>
            <strong className="text-secondary">{signed(b.adjust)} điểm</strong>
          </div>
        </div>
      )}
      <div role="img" aria-label="Biểu đồ cột điểm tích, tiêu và điều chỉnh" className="flex h-[240px] items-end gap-1 pt-16 sm:gap-2">
        {data.buckets.map((bk, i) => {
          const h = (v: number) => `${(v / max) * 100}%`
          return (
            <button
              key={bk.start}
              type="button"
              aria-label={`${tooltipTitle(bk.start)}: phát hành ${bk.earn}, tiêu dùng ${bk.redeem}, điều chỉnh ${bk.adjust}`}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              className={`flex h-full min-w-0 flex-1 cursor-pointer flex-col justify-end overflow-hidden rounded-t-md ${i === active ? 'ring-2 ring-primary ring-offset-1' : ''}`}
            >
              <span className="block w-full bg-secondary-container" style={{ height: h(Math.abs(bk.adjust)) }} />
              <span className="block w-full bg-tertiary-container" style={{ height: h(bk.redeem) }} />
              <span className="block w-full bg-primary-container" style={{ height: h(bk.earn) }} />
            </button>
          )
        })}
      </div>
      <div className="mt-2 flex gap-1 text-center text-[11px] text-on-surface-variant sm:gap-2">
        {data.buckets.map((bk, i) => (
          <span key={bk.start} className={`min-w-0 flex-1 truncate ${i === data.buckets.length - 1 ? 'font-bold text-on-surface' : ''}`}>
            {label(bk.start, i)}
          </span>
        ))}
      </div>
    </div>
  )
}

function Row({ t, onOpenCustomer }: { t: LedgerItem; onOpenCustomer: (id: string) => void }) {
  const c = t.customer
  return (
    <tr className={`align-top hover:bg-surface-container-low/40 ${t.type === 'ADJUSTMENT' ? 'bg-secondary-fixed/10' : ''}`}>
      <td className="px-4 py-3 whitespace-nowrap">
        <div className="text-body-sm font-medium text-on-surface">{fmtClock(t.createdAt)}</div>
        <div className="text-caption text-on-surface-variant">{fmtDate(t.createdAt)}</div>
      </td>
      <td className="px-4 py-3">
        {c ? (
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-container text-caption font-bold text-on-primary">{initials(c.fullName)}</span>
            <div className="min-w-0">
              <button type="button" onClick={() => onOpenCustomer(c.id)} className="cursor-pointer text-left text-body-sm font-semibold text-on-surface hover:underline">
                {c.fullName}
              </button>
              <div className="text-caption text-on-surface-variant">
                <span className="font-mono">{c.customerCode}</span>
                {c.phone && ` • ${fmtPhone(c.phone)}`}
              </div>
            </div>
          </div>
        ) : (
          '—'
        )}
      </td>
      <td className="px-4 py-3">
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-caption font-semibold whitespace-nowrap ${TYPE_BADGE[t.type] ?? ''}`}>
          <Icon name={txMeta(t.type).icon} size={14} />
          {TYPE_LABEL[t.type]} ({t.type})
        </span>
      </td>
      <td className={`px-4 py-3 text-right text-body-semibold whitespace-nowrap ${t.points >= 0 ? 'text-primary-container' : 'text-error'}`}>{signed(t.points)}</td>
      <td className="px-4 py-3 text-right text-body-semibold whitespace-nowrap text-on-surface">{fmtPoints(t.balanceAfter)}</td>
      <td className="px-4 py-3 text-caption text-on-surface-variant">
        {t.reference?.kind === 'VOUCHER' && (
          <>
            Voucher: <span className="font-mono text-on-surface">{t.reference.code}</span>
          </>
        )}
        {t.reference?.kind === 'REDEMPTION' && (
          <>
            Đổi quà: <span className="font-mono text-on-surface">{t.reference.code}</span>
          </>
        )}
        {t.reference?.kind === 'INVOICE' && <span title="Module hóa đơn chưa có">Hóa đơn —</span>}
        {!t.reference && <span>N/A</span>}
      </td>
      <td className="max-w-[280px] px-4 py-3">
        <div className="flex items-center gap-1.5 text-body-sm text-on-surface">
          {t.actor.type === 'BOSS' && <span className="rounded bg-secondary-container px-1.5 py-0.5 text-[10px] font-bold text-on-secondary-fixed">BOSS</span>}
          <span className="font-medium">{t.actor.name ?? ACTOR_LABEL[t.actor.type]}</span>
          {t.actor.name && t.actor.type !== 'BOSS' && <span className="text-caption text-on-surface-variant">({ACTOR_LABEL[t.actor.type]})</span>}
        </div>
        {t.description && <p className="text-caption text-on-surface-variant">{t.description}</p>}
      </td>
    </tr>
  )
}

function Pagination({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  const nums = [...new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages))].sort((a, b) => a - b)
  return (
    <nav aria-label="Phân trang" className="flex items-center gap-1">
      <button type="button" aria-label="Trang trước" disabled={page <= 1} onClick={() => onPage(page - 1)} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-40">
        <Icon name="chevron_left" size={18} />
      </button>
      {nums.map((p, i) => (
        <span key={p} className="flex items-center gap-1">
          {i > 0 && p - nums[i - 1] > 1 && <span className="px-1">...</span>}
          <button
            type="button"
            aria-label={`Trang ${p}`}
            aria-current={p === page ? 'page' : undefined}
            onClick={() => onPage(p)}
            className={`h-8 w-8 cursor-pointer rounded text-body-sm font-medium ${p === page ? 'bg-primary-container text-on-primary' : 'hover:bg-surface-container'}`}
          >
            {p}
          </button>
        </span>
      ))}
      <button type="button" aria-label="Trang sau" disabled={page >= pages} onClick={() => onPage(page + 1)} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-40">
        <Icon name="chevron_right" size={18} />
      </button>
    </nav>
  )
}

// ---------------- Modal "Điều chỉnh điểm thủ công" (TC-M21-10, 11) ----------------

const REASONS: { value: AdjustReasonType; label: string }[] = [
  { value: 'INCIDENT', label: 'Bù sự cố' },
  { value: 'PROMOTION', label: 'Khuyến mãi' },
  { value: 'CORRECTION', label: 'Sửa sai' },
  { value: 'RECONCILIATION', label: 'Đối soát' },
  { value: 'OTHER', label: 'Khác' },
]

function ManualAdjustModal({ isBoss, onClose, onDone }: { isBoss: boolean; onClose: () => void; onDone: (msg: string) => void }) {
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<CustomerListItem[] | null>(null)
  const [customer, setCustomer] = useState<CustomerListItem | null>(null)
  const [direction, setDirection] = useState<'PLUS' | 'MINUS'>('PLUS')
  const [pointsText, setPointsText] = useState('')
  const [reasonType, setReasonType] = useState<AdjustReasonType>('INCIDENT')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<{ customer?: string; points?: string; reason?: string }>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const keyRef = useRef<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const qq = search.trim()
    if (customer || qq.length < 2) return
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      listCustomers({ q: qq, tab: 'all', limit: 20 }, ctrl.signal)
        .then(({ items }) => setResults(items))
        .catch(() => !ctrl.signal.aborted && setResults([]))
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [search, customer])

  const points = /^\d+$/.test(pointsText) ? Number(pointsText) : NaN
  const live = (c: CustomerListItem) => c.status === 'ACTIVE' || c.status === 'LOCKED'

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const errs: typeof errors = {}
    if (!customer) errs.customer = 'Chọn hội viên cần điều chỉnh'
    if (!Number.isInteger(points) || points <= 0) errs.points = 'Nhập số điểm nguyên lớn hơn 0'
    else if (direction === 'MINUS' && customer && points > customer.pointBalance) errs.points = `Vượt quá số dư hiện tại (${fmtPoints(customer.pointBalance)} điểm)`
    if (reason.trim().length < 5) errs.reason = 'Nhập lý do điều chỉnh (tối thiểu 5 ký tự)'
    setErrors(errs)
    setBanner(null)
    if (Object.values(errs).some(Boolean) || !customer) return
    keyRef.current ??= crypto.randomUUID()
    setSaving(true)
    try {
      const r = await adjustPoints(customer.id, { direction, points, reasonType, reason: reason.trim() }, keyRef.current)
      onDone(
        r.applied
          ? `Đã ghi sổ điều chỉnh cho ${customer.customerCode}. Số dư mới: ${fmtPoints(r.pointBalance)} điểm.`
          : `Đã gửi yêu cầu điều chỉnh cho ${customer.customerCode} lên Boss duyệt. Số dư chưa thay đổi.`,
      )
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INSUFFICIENT_POINTS') {
        setErrors({ points: `Vượt quá số dư hiện tại (${fmtPoints(Number(err.details[0]?.pointBalance ?? 0))} điểm)` })
        keyRef.current = null
      } else {
        setBanner(
          err instanceof ApiError && err.code === 'FORBIDDEN'
            ? 'Bạn chưa được cấp quyền điều chỉnh điểm (point.adjust).'
            : err instanceof ApiError && err.code === 'INVALID_STATE'
              ? 'Hồ sơ đã gộp hoặc ẩn danh, không thể điều chỉnh.'
              : err instanceof ApiError && err.code === 'NETWORK_ERROR'
                ? 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.'
                : 'Có lỗi xảy ra, vui lòng thử lại.',
        )
        if (!(err instanceof ApiError && err.code === 'NETWORK_ERROR')) keyRef.current = null
      }
    } finally {
      setSaving(false)
    }
  }

  const fieldCls = (bad?: string) =>
    `w-full rounded-xl bg-surface-container-low px-4 py-2.5 text-body-sm text-on-surface focus:ring-2 focus:outline-none ${bad ? 'ring-2 ring-error' : 'focus:ring-primary/40'}`

  return (
    <div className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-inverse-surface/50 p-4 backdrop-blur-sm">
      <form role="dialog" aria-modal="true" aria-label="Điều chỉnh điểm thủ công" noValidate onSubmit={submit} className="animate-dialog-in flex max-h-[calc(100vh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-surface-container-lowest shadow-xl">
        <div className="flex items-center justify-between bg-surface-container-low px-space-lg py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-container text-on-primary">
              <Icon name="tune" size={20} />
            </div>
            <div>
              <h2 className="text-headline-sm leading-snug text-on-surface">Điều chỉnh điểm thủ công</h2>
              <span className="text-caption text-on-surface-variant">Lệnh này ghi vào sổ cái điểm, không sửa giao dịch cũ</span>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Đóng hộp thoại" className="cursor-pointer rounded-lg p-1 text-on-surface-variant hover:bg-surface-container hover:text-on-surface">
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="space-y-4 overflow-y-auto p-space-lg">
          {banner && (
            <div role="alert" className="animate-slide-down rounded-lg bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
              {banner}
            </div>
          )}
          <div>
            <label htmlFor="ma-customer" className="mb-1.5 block text-body-sm-medium text-on-surface">
              Chọn hội viên cần xử lý *
            </label>
            {customer ? (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-surface-container-low px-4 py-2.5 text-body-sm">
                <span data-testid="ma-selected">
                  <strong>{customer.fullName}</strong>
                  {customer.phone && ` (${fmtPhone(customer.phone)})`} – {customer.customerCode} – Số dư: <strong className="text-primary">{fmtPoints(customer.pointBalance)} điểm</strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomer(null)
                    keyRef.current = null
                  }}
                  className="cursor-pointer text-caption font-medium text-primary hover:underline"
                >
                  Đổi
                </button>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Icon name="person_search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" />
                  <input
                    id="ma-customer"
                    type="search"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value)
                      setErrors((x) => ({ ...x, customer: undefined }))
                    }}
                    placeholder="Tìm theo tên, SĐT hoặc mã khách hàng..."
                    aria-invalid={Boolean(errors.customer)}
                    aria-describedby={errors.customer ? 'ma-customer-err' : undefined}
                    className={`${fieldCls(errors.customer)} pl-9`}
                  />
                </div>
                {search.trim().length >= 2 && results && (
                  <ul aria-label="Kết quả tìm hội viên" className="mt-2 max-h-44 divide-y divide-surface-container overflow-y-auto rounded-xl ring-1 ring-surface-container">
                    {results.length === 0 && <li className="px-3 py-2 text-caption text-on-surface-variant">Không tìm thấy hội viên.</li>}
                    {results.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          disabled={!live(c)}
                          onClick={() => {
                            setCustomer(c)
                            keyRef.current = null
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-body-sm hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <span>
                            <strong>{c.customerCode}</strong> – {c.fullName}
                          </span>
                          <span className="text-caption text-on-surface-variant">{live(c) ? `${fmtPoints(c.pointBalance)} điểm` : c.status === 'MERGED' ? 'Đã gộp' : 'Đã ẩn danh'}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {errors.customer && (
              <p id="ma-customer-err" role="alert" className="animate-shake mt-1 text-caption text-error">
                {errors.customer}
              </p>
            )}
          </div>

          <div role="radiogroup" aria-label="Loại điều chỉnh" className="grid grid-cols-2 gap-3">
            {(
              [
                ['PLUS', 'add_circle', 'Cộng điểm (Bù lỗi)', 'Thêm vào số dư', 'text-primary-container', 'bg-primary-fixed/40 ring-2 ring-primary'],
                ['MINUS', 'remove_circle', 'Thu hồi / Phạt', 'Khấu trừ số dư', 'text-error', 'bg-error-container/40 ring-2 ring-error'],
              ] as const
            ).map(([d, icon, title, sub, iconCls, activeCls]) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={direction === d}
                onClick={() => {
                  setDirection(d)
                  keyRef.current = null
                }}
                className={`flex cursor-pointer items-center gap-2 rounded-xl p-3 text-left ${direction === d ? activeCls : 'bg-surface-container-low'}`}
              >
                <Icon name={icon} className={iconCls} />
                <span className="flex flex-col">
                  <span className="text-body-sm font-medium text-on-surface">{title}</span>
                  <span className="text-[11px] text-on-surface-variant">{sub}</span>
                </span>
              </button>
            ))}
          </div>

          <div>
            <label htmlFor="ma-points" className="mb-1.5 block text-body-sm-medium text-on-surface">
              Số điểm điều chỉnh *
            </label>
            <div className="relative">
              <input
                id="ma-points"
                inputMode="numeric"
                value={pointsText}
                onChange={(e) => {
                  setPointsText(e.target.value.replace(/\D/g, ''))
                  setErrors((x) => ({ ...x, points: undefined }))
                  keyRef.current = null
                }}
                placeholder="Nhập số điểm (ví dụ: 100)"
                aria-invalid={Boolean(errors.points)}
                aria-describedby={errors.points ? 'ma-points-err' : undefined}
                className={`${fieldCls(errors.points)} pr-12 text-body-semibold`}
              />
              <span className="absolute top-1/2 right-4 -translate-y-1/2 text-caption text-on-surface-variant">điểm</span>
            </div>
            {errors.points && (
              <p id="ma-points-err" role="alert" className="animate-shake mt-1 text-caption text-error">
                {errors.points}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="ma-reasonType" className="mb-1.5 block text-body-sm-medium text-on-surface">
              Loại lý do *
            </label>
            <select id="ma-reasonType" value={reasonType} onChange={(e) => setReasonType(e.target.value as AdjustReasonType)} className={fieldCls()}>
              {REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ma-reason" className="mb-1.5 block text-body-sm-medium text-on-surface">
              Lý do điều chỉnh (Bắt buộc) *
            </label>
            <textarea
              id="ma-reason"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value)
                setErrors((x) => ({ ...x, reason: undefined }))
                keyRef.current = null
              }}
              placeholder="Ghi rõ lý do: ví dụ đền bù lỗi máy quét QR ca tối..."
              aria-invalid={Boolean(errors.reason)}
              aria-describedby={errors.reason ? 'ma-reason-err' : undefined}
              className={`${fieldCls(errors.reason)} resize-none`}
            />
            {errors.reason && (
              <p id="ma-reason-err" role="alert" className="animate-shake mt-1 text-caption text-error">
                {errors.reason}
              </p>
            )}
          </div>
          <div className="flex items-start gap-2.5 rounded-xl bg-secondary-fixed/30 p-3">
            <Icon name="info" size={20} className="shrink-0 text-secondary" />
            <p className="text-caption leading-relaxed text-on-surface-variant">
              {isBoss ? (
                <>
                  Quyền <strong>Boss</strong>: lệnh được ghi sổ ngay (giao dịch ADJUSTMENT) và lưu nhật ký kiểm toán.
                </>
              ) : (
                <>
                  Điều chỉnh của nhân viên luôn được gửi vào hàng đợi <strong>Duyệt điều chỉnh điểm</strong> để Boss phê duyệt; số dư chưa thay đổi.
                </>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-space-sm bg-surface-container-low px-space-lg py-3">
          <button type="button" onClick={onClose} className="cursor-pointer rounded-xl px-4 py-2 text-body-sm-medium text-on-surface-variant hover:bg-surface-container hover:text-on-surface">
            Hủy bỏ
          </button>
          <button type="submit" disabled={saving} className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-primary-container px-5 py-2 text-body-sm-medium text-on-primary shadow-sm hover:bg-primary disabled:opacity-60">
            <Icon name={isBoss ? 'verified' : 'send'} size={18} />
            {saving ? 'Đang xử lý...' : isBoss ? 'Xác nhận ghi sổ' : 'Gửi yêu cầu duyệt'}
          </button>
        </div>
      </form>
    </div>
  )
}
