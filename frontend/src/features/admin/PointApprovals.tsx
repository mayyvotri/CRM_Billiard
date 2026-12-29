import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { approveAdjustment, bulkApproveSmall, listAdjustmentRequests, rejectAdjustment, sendAdjustmentOtp } from '../../api/points'
import type { AdjustmentListMeta, AdjustmentQuery, AdjustmentRequest, AdjustmentStatus } from '../../api/points'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtDateTime, fmtPoints, fmtTime, tierLabel, vnDateKey } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn M23 "Duyệt yêu cầu điều chỉnh điểm" (Stitch 4cc8c4148538440a9f5b2a113b7062e2), UC-30, quyền point.approve (Boss).
// - |điểm| ≥ 500: thẻ "Ký duyệt Boss Token" – lấy OTP qua Gmail rồi mới duyệt (TC-M23-05/06).
// - "Duyệt nhanh lô nhỏ": các yêu cầu |điểm| ≤ 100 (TC-M23-07). Người gửi không tự duyệt (TC-M23-12).
// - Tab Chờ duyệt tự cập nhật mỗi 30 giây.
// - Bỏ so với Stitch (chưa có dữ liệu): lọc cơ sở (1 cơ sở), hóa đơn gắn liền / chứng từ đính kèm, so sánh tháng trước.

const AUTO_REFRESH_MS = 30_000
const TABS: { value: AdjustmentStatus; label: string }[] = [
  { value: 'PENDING_APPROVAL', label: 'Chờ duyệt' },
  { value: 'APPROVED', label: 'Đã duyệt gần đây' },
  { value: 'REJECTED', label: 'Đã từ chối' },
]
type RangeKey = '' | 'small' | 'mid' | 'large' | 'minus' | 'plus'
const RANGES: { value: RangeKey; label: string; q: Partial<AdjustmentQuery> }[] = [
  { value: '', label: 'Mọi khoảng điểm', q: {} },
  { value: 'small', label: '≤ 100 điểm (lô nhỏ)', q: { maxPoints: 100 } },
  { value: 'mid', label: '101 – 499 điểm', q: { minPoints: 101, maxPoints: 499 } },
  { value: 'large', label: '≥ 500 điểm (cần OTP)', q: { minPoints: 500 } },
  { value: 'minus', label: 'Điều chỉnh giảm (−)', q: { direction: 'MINUS' } },
  { value: 'plus', label: 'Điều chỉnh tăng (+)', q: { direction: 'PLUS' } },
]
const REJECT_TEMPLATES = ['Chứng từ không rõ ràng', 'Sai lệch số tiền quy đổi', 'Trùng lặp với giao dịch khác', 'Thiếu duyệt trưởng ca']
const SKIP_LABEL: Record<string, string> = {
  ABOVE_SMALL_BATCH: 'vượt lô nhỏ',
  SELF_APPROVAL: 'do bạn gửi',
  INSUFFICIENT_POINTS: 'không đủ số dư',
  CUSTOMER_NOT_ACTIVE: 'khách không còn hoạt động',
  ALREADY_REVIEWED: 'đã được xử lý',
  ALREADY_BALANCED: 'sổ cái đã khớp ví',
  GAP_CHANGED: 'mức lệch đã thay đổi',
}

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtPoints(Math.abs(n))}`
const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}
function ago(iso: string, now: number) {
  const min = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000))
  const rel = min < 1 ? 'Vừa xong' : min < 60 ? `${min} phút trước` : min < 1440 ? `${Math.floor(min / 60)} giờ trước` : `${Math.floor(min / 1440)} ngày trước`
  const day = vnDateKey(iso) === vnDateKey(new Date(now)) ? 'Hôm nay' : fmtDate(iso)
  return `${rel} (${fmtTime(iso)} ${day})`
}
const newKey = () => crypto.randomUUID()

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  onOpenCustomer?: (id: string) => void
}
type ListResult = { key: string; items: AdjustmentRequest[]; meta: AdjustmentListMeta | null; error: string | null; loadedAt: number }

export default function PointApprovals({ user, onLogout, onNavigate = () => {}, onOpenCustomer = () => {} }: Props) {
  const [tab, setTab] = useState<AdjustmentStatus>('PENDING_APPROVAL')
  const [requestedBy, setRequestedBy] = useState('')
  const [range, setRange] = useState<RangeKey>('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<ListResult | null>(null)
  const [rejecting, setRejecting] = useState<AdjustmentRequest | null>(null)
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const query: AdjustmentQuery = { status: tab, requestedBy: requestedBy || undefined, page, ...RANGES.find((r) => r.value === range)?.q }
  const key = JSON.stringify([query, reload])
  const loading = list?.key !== key
  const meta = list?.meta ?? null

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
    const ctrl = new AbortController()
    const [params] = JSON.parse(key) as [AdjustmentQuery]
    listAdjustmentRequests(params, ctrl.signal)
      .then(({ items, meta: m }) => setList({ key, items, meta: m, error: null, loadedAt: Date.now() }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setList((prev) => ({ key, items: [], meta: prev?.meta ?? null, error: genericError(err, 'Bạn chưa được cấp quyền duyệt điều chỉnh điểm (point.approve).'), loadedAt: Date.now() }))
      })
    return () => ctrl.abort()
  }, [key])

  // Đồng hồ "Cập nhật tự động: N giây trước" + tự tải lại tab Chờ duyệt
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    if (tab !== 'PENDING_APPROVAL') return
    const t = setInterval(() => setReload((r) => r + 1), AUTO_REFRESH_MS)
    return () => clearInterval(t)
  }, [tab])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  const refresh = (msg?: string, error = false) => {
    if (msg) setToast({ msg, error })
    setReload((r) => r + 1)
  }
  function logout() {
    clearTokens()
    onLogout()
  }
  async function bulk() {
    if (bulkBusy) return
    setBulkBusy(true)
    try {
      const r = await bulkApproveSmall(newKey())
      const reasons = [...new Set(r.skipped.map((s) => SKIP_LABEL[s.reason] ?? s.reason))]
      refresh(
        r.approvedCount === 0 && r.skippedCount === 0
          ? 'Không có yêu cầu nào đang chờ duyệt.'
          : `Đã duyệt ${r.approvedCount} yêu cầu lô nhỏ${r.skippedCount ? `, bỏ qua ${r.skippedCount} (${reasons.join(', ')})` : ''}.`,
      )
    } catch (err) {
      if (!handleAuth.current(err)) setToast({ msg: genericError(err), error: true })
    } finally {
      setBulkBusy(false)
    }
  }

  const items = loading ? [] : (list?.items ?? [])
  const error = loading ? null : (list?.error ?? null)
  const secondsAgo = list ? Math.max(0, Math.round((now - list.loadedAt) / 1000)) : 0
  const threshold = meta?.thresholds.otp ?? 500
  const small = meta?.thresholds.smallBatch ?? 100
  const normal = items.filter((r) => !(tab === 'PENDING_APPROVAL' && r.requiresOtp))
  const large = items.filter((r) => tab === 'PENDING_APPROVAL' && r.requiresOtp)
  const totalPages = meta ? Math.max(1, Math.ceil(meta.total / meta.limit)) : 1

  return (
    <AdminLayout page="pointApprovals" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        {/* Tiêu đề */}
        <div className="flex flex-col justify-between gap-space-md lg:flex-row lg:items-start">
          <div>
            <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
              <span>Hệ thống</span>
              <Icon name="chevron_right" size={14} />
              <span>Loyalty &amp; Ưu đãi</span>
              <Icon name="chevron_right" size={14} />
              <span className="text-primary">Phê duyệt điều chỉnh điểm [UC-30]</span>
            </nav>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-headline-xl tracking-tight text-primary">Duyệt yêu cầu điều chỉnh điểm</h1>
              <span className="rounded-full bg-primary-fixed px-2.5 py-0.5 text-label-badge text-on-primary-fixed">Sổ Cái Audit Safe</span>
            </div>
            <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">Kiểm soát phê duyệt tăng/giảm điểm thủ công từ thu ngân và quản lý ca trước khi kết chuyển dữ liệu vào sổ cái.</p>
          </div>
          <div className="flex items-start gap-3 rounded-2xl bg-secondary-fixed/60 p-4 lg:max-w-xs">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary-container text-on-secondary-container">
              <Icon name="verified_user" size={22} />
            </span>
            <div>
              <p className="text-body-sm-medium text-on-secondary-fixed">Xác thực kép cho biến động lớn</p>
              <p className="text-caption text-on-secondary-fixed/80">Bắt buộc OTP cho yêu cầu từ {fmtPoints(threshold)} điểm trở lên</p>
            </div>
          </div>
        </div>

        {/* Tab + bộ lọc */}
        <section aria-label="Bộ lọc" className="space-y-3 rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
          <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
            <div role="tablist" aria-label="Trạng thái" className="flex flex-wrap gap-1 rounded-xl bg-surface-container-low p-1">
              {TABS.map((t) => {
                const n = meta?.counts[t.value] ?? 0
                const on = tab === t.value
                return (
                  <button
                    key={t.value}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => {
                      setTab(t.value)
                      setPage(1)
                    }}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-body-sm-medium ${on ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
                  >
                    {t.label}{' '}
                    <span className={`rounded-full px-2 py-0.5 text-label-badge ${t.value === 'PENDING_APPROVAL' && n > 0 ? 'bg-error text-on-error' : 'bg-surface-container-high text-on-surface-variant'}`}>
                      {t.value === 'PENDING_APPROVAL' ? `${n} chờ` : n}
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onNavigate('points')}
                className="flex cursor-pointer items-center gap-2 rounded-lg bg-surface-container-low px-4 py-2 text-body-sm-medium text-on-surface hover:bg-surface-container-high"
              >
                <Icon name="history" size={18} /> Lịch sử sổ cái
              </button>
              {tab === 'PENDING_APPROVAL' && (
                <button
                  type="button"
                  onClick={bulk}
                  disabled={bulkBusy}
                  className="flex cursor-pointer items-center gap-2 rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary shadow-sm disabled:opacity-60"
                >
                  <Icon name="done_all" size={18} /> {bulkBusy ? 'Đang duyệt...' : `Duyệt nhanh lô nhỏ (≤${fmtPoints(small)} điểm)`}
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-2 md:flex-row md:items-center">
            <label className="flex items-center gap-2 rounded-lg bg-surface-container-low px-3 py-2 md:w-72">
              <Icon name="person_search" size={18} className="text-outline" />
              <span className="sr-only">Nhân viên đề xuất</span>
              <select
                value={requestedBy}
                onChange={(e) => {
                  setRequestedBy(e.target.value)
                  setPage(1)
                }}
                className="w-full cursor-pointer bg-transparent text-body-sm focus:outline-none"
              >
                <option value="">Tất cả nhân viên đề xuất</option>
                {meta?.requesters.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 rounded-lg bg-surface-container-low px-3 py-2 md:w-64">
              <Icon name="filter_list" size={18} className="text-outline" />
              <span className="sr-only">Khoảng điểm</span>
              <select
                value={range}
                onChange={(e) => {
                  setRange(e.target.value as RangeKey)
                  setPage(1)
                }}
                className="w-full cursor-pointer bg-transparent text-body-sm focus:outline-none"
              >
                {RANGES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            {tab === 'PENDING_APPROVAL' && list && (
              <span className="flex items-center gap-1 text-caption text-on-surface-variant md:ml-auto">
                <Icon name="sync" size={14} /> Cập nhật tự động: {secondsAgo} giây trước
              </span>
            )}
          </div>
        </section>

        {toast && (
          <div role={toast.error ? 'alert' : 'status'} className={`rounded-xl px-space-md py-space-sm text-body-sm-medium ${toast.error ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed text-on-primary-fixed'}`}>
            {toast.msg}
          </div>
        )}
        {error && <Banner msg={error} />}
        {loading && <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}
        {!loading && !error && items.length === 0 && (
          <div className="rounded-2xl bg-surface-container-lowest p-space-xl text-center text-body-sm text-on-surface-variant shadow-sm">
            {tab === 'PENDING_APPROVAL' ? 'Không có yêu cầu nào đang chờ duyệt.' : tab === 'APPROVED' ? 'Chưa có yêu cầu được duyệt.' : 'Chưa có yêu cầu bị từ chối.'}
          </div>
        )}

        {normal.length > 0 && (
          <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-2">
            {normal.map((r) => (
              <RequestCard key={r.id} r={r} now={now} onOpenCustomer={onOpenCustomer} onReject={() => setRejecting(r)} onApproved={(m) => refresh(m)} onError={(m) => refresh(m, true)} />
            ))}
          </div>
        )}
        {large.map((r) => (
          <OtpCard key={r.id} r={r} now={now} threshold={threshold} onOpenCustomer={onOpenCustomer} onReject={() => setRejecting(r)} onApproved={(m) => refresh(m)} onError={(m) => refresh(m, true)} />
        ))}

        {meta && totalPages > 1 && (
          <nav aria-label="Phân trang" className="flex items-center justify-end gap-2 text-body-sm">
            <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="cursor-pointer rounded-lg bg-surface-container-lowest px-3 py-1.5 shadow-sm disabled:opacity-40">
              Trang trước
            </button>
            <span>
              Trang {page}/{totalPages}
            </span>
            <button type="button" disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="cursor-pointer rounded-lg bg-surface-container-lowest px-3 py-1.5 shadow-sm disabled:opacity-40">
              Trang sau
            </button>
          </nav>
        )}

        {meta && <StatsFooter stats={meta.stats} />}
      </div>
      {rejecting && (
        <RejectModal
          r={rejecting}
          onClose={() => setRejecting(null)}
          onDone={(m, isError) => {
            setRejecting(null)
            refresh(m, isError)
          }}
        />
      )}
    </AdminLayout>
  )
}

function Parties({ r, onOpenCustomer }: { r: AdjustmentRequest; onOpenCustomer: (id: string) => void }) {
  const plus = r.points > 0
  const c = r.customer
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-container-high text-primary">
          <Icon name={r.source === 'RECONCILIATION' ? 'balance' : 'badge'} size={20} />
        </span>
        <div className="min-w-0">
          <p className="text-label-badge text-on-surface-variant uppercase">{r.source === 'RECONCILIATION' ? 'Đề xuất đối soát' : 'Nhân viên gửi'}</p>
          <p className="truncate text-body-sm-medium text-on-surface">{r.requester?.fullName ?? '—'}</p>
        </div>
      </div>
      <div className={`flex shrink-0 flex-col items-center text-caption font-semibold ${plus ? 'text-primary' : 'text-error'}`}>
        <Icon name="trending_flat" size={22} />
        {plus ? 'CỘNG ĐIỂM' : 'THU HỒI ĐIỂM'}
      </div>
      <div className="flex min-w-0 items-center gap-3 text-right">
        <div className="min-w-0">
          <p className="text-label-badge text-on-surface-variant uppercase">{plus ? 'Khách hàng nhận' : 'Khách hàng khấu trừ'}</p>
          {c ? (
            <>
              <button type="button" onClick={() => onOpenCustomer(c.id)} className="max-w-full cursor-pointer truncate text-body-sm-medium text-on-surface hover:text-primary hover:underline">
                {c.fullName}
              </button>
              <p className="text-caption text-on-surface-variant">
                <span className="mr-1 rounded bg-secondary-fixed px-1.5 py-0.5 text-label-badge text-on-secondary-fixed">{tierLabel(c.customerTier).toUpperCase()}</span>
                Mã: {c.customerCode}
              </p>
            </>
          ) : (
            <p className="text-body-sm text-on-surface-variant">—</p>
          )}
        </div>
        {c && <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary-fixed text-body-sm-medium text-on-secondary-fixed">{initials(c.fullName)}</span>}
      </div>
    </div>
  )
}

function PointsBox({ r }: { r: AdjustmentRequest }) {
  const plus = r.points > 0
  const pending = r.status === 'PENDING_APPROVAL'
  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-surface-container-low p-4 sm:flex-row sm:items-center">
      <div className="flex flex-1 items-center gap-3">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${plus ? 'bg-primary-container text-on-primary' : 'bg-error text-on-error'}`}>
          <Icon name={plus ? 'add_circle' : 'remove_circle'} size={22} />
        </span>
        <div>
          <p className="text-caption text-on-surface-variant">{plus ? 'Mức điểm yêu cầu ghi nhận' : 'Mức điểm yêu cầu thu hồi'}</p>
          <p className={`text-headline-lg font-bold ${plus ? 'text-primary' : 'text-error'}`}>{signed(r.points)} ĐIỂM</p>
        </div>
      </div>
      {pending && r.customer && (
        <div className="flex items-center gap-3 rounded-xl bg-surface-container-lowest px-4 py-2 shadow-sm">
          <div>
            <p className="text-caption text-on-surface-variant">Số dư hiện tại</p>
            <p className="text-body-semibold text-on-surface">{fmtPoints(r.customer.pointBalance)}</p>
          </div>
          <Icon name="arrow_forward" size={18} className="text-outline" />
          <div>
            <p className={`text-caption ${plus ? 'text-primary' : 'text-error'}`}>Dự kiến sau duyệt</p>
            <p className={`text-body-semibold ${plus ? 'text-primary' : 'text-error'}`}>{fmtPoints(r.projectedBalance)}</p>
          </div>
        </div>
      )}
    </div>
  )
}

function Reason({ r }: { r: AdjustmentRequest }) {
  return (
    <div className="rounded-xl bg-surface-container-low/60 p-3">
      <p className="text-caption font-semibold text-on-surface-variant">
        Lý do điều chỉnh ({r.reasonLabel}){r.source === 'RECONCILIATION' && <span className="ml-2 rounded bg-surface-container-high px-1.5 py-0.5 text-label-badge text-tertiary">Đối soát sổ cái</span>}:
      </p>
      <p className="mt-1 text-body-sm text-on-surface">"{r.reason}"</p>
    </div>
  )
}

function ReviewedInfo({ r }: { r: AdjustmentRequest }) {
  if (r.status === 'PENDING_APPROVAL') return null
  const ok = r.status === 'APPROVED'
  return (
    <div className={`rounded-xl p-3 text-caption ${ok ? 'bg-primary-fixed/40 text-on-primary-fixed' : 'bg-error-container/60 text-on-error-container'}`}>
      <p className="font-semibold">
        {ok ? 'Đã duyệt' : 'Đã từ chối'} bởi {r.reviewer?.fullName ?? '—'}
        {r.reviewedAt && ` • ${fmtDateTime(r.reviewedAt)}`}
      </p>
      {!ok && r.reviewNote && <p className="mt-1">Lý do: {r.reviewNote}</p>}
    </div>
  )
}

// Thông báo lỗi khi duyệt theo error.code (TC-M23-10/11/12)
function approveError(err: unknown) {
  if (err instanceof ApiError) {
    if (err.code === 'INSUFFICIENT_POINTS') {
      const d = err.details[0] as { pointBalance?: number } | undefined
      return `Số dư hiện tại${d?.pointBalance !== undefined ? ` (${fmtPoints(d.pointBalance)} điểm)` : ''} nhỏ hơn mức trừ, không thể duyệt.`
    }
    const reason = (err.details[0] as { reason?: string } | undefined)?.reason
    if (reason === 'ALREADY_REVIEWED') return 'Yêu cầu đã được người khác xử lý.'
    if (reason === 'ALREADY_BALANCED') return 'Sổ cái đã khớp số dư ví, không cần điều chỉnh nữa. Hãy từ chối yêu cầu này.'
    if (reason === 'GAP_CHANGED') return 'Mức lệch đã thay đổi và vượt ngưỡng duyệt. Hãy từ chối rồi tạo đề xuất mới từ màn Đối soát.'
    if (reason === 'SELF_APPROVAL') return 'Bạn không thể tự duyệt yêu cầu do chính mình gửi.'
  }
  return genericError(err)
}

type CardProps = {
  r: AdjustmentRequest
  now: number
  onOpenCustomer: (id: string) => void
  onReject: () => void
  onApproved: (msg: string) => void
  onError: (msg: string) => void
}

function RequestCard({ r, now, onOpenCustomer, onReject, onApproved, onError }: CardProps) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const plus = r.points > 0
  const pending = r.status === 'PENDING_APPROVAL'
  async function approve() {
    if (busy) return
    setBusy(true)
    setErr(null)
    try {
      const res = await approveAdjustment(r.id, undefined, newKey())
      onApproved(`Đã duyệt ${signed(res.request.points)} điểm cho ${r.customer?.customerCode ?? 'khách'} (${res.transactionCode}). Số dư mới: ${fmtPoints(res.pointBalance)}.`)
    } catch (e) {
      setBusy(false)
      const msg = approveError(e)
      if (e instanceof ApiError && (e.details[0] as { reason?: string } | undefined)?.reason === 'ALREADY_REVIEWED') onError(msg)
      else setErr(msg)
    }
  }
  return (
    <article aria-label={`Yêu cầu ${signed(r.points)} điểm cho ${r.customer?.fullName ?? 'khách'}`} className="flex flex-col gap-4 overflow-hidden rounded-2xl bg-surface-container-lowest p-5 shadow-sm">
      <div aria-hidden="true" className={`-mx-5 -mt-5 h-1.5 ${plus ? 'bg-gradient-to-r from-primary-container to-secondary-container' : 'bg-gradient-to-r from-error to-secondary-container'}`} />
      <Parties r={r} onOpenCustomer={onOpenCustomer} />
      <PointsBox r={r} />
      <Reason r={r} />
      <ReviewedInfo r={r} />
      {err && (
        <p role="alert" className="animate-slide-down rounded-lg bg-error-container px-3 py-2 text-body-sm text-on-error-container">
          {err}
        </p>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-3">
        <span className="flex items-center gap-1 text-caption text-on-surface-variant">
          <Icon name="schedule" size={14} /> {ago(r.createdAt, now)}
        </span>
        {pending &&
          (r.selfRequested && r.source !== 'RECONCILIATION' ? (
            <span className="text-caption text-on-surface-variant">Yêu cầu do bạn gửi – cần người khác duyệt</span>
          ) : (
            <div className="flex gap-2">
              <button type="button" onClick={onReject} disabled={busy} className="flex cursor-pointer items-center gap-1 rounded-xl bg-error-container/70 px-4 py-2 text-body-sm-medium text-error hover:bg-error-container">
                <Icon name="close" size={18} /> Từ chối
              </button>
              <button type="button" onClick={approve} disabled={busy} className="flex cursor-pointer items-center gap-1 rounded-xl bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary shadow-sm disabled:opacity-60">
                <Icon name="check_circle" size={18} /> {busy ? 'Đang duyệt...' : 'Phê duyệt ngay'}
              </button>
            </div>
          ))}
      </div>
    </article>
  )
}

function OtpCard({ r, now, threshold, onOpenCustomer, onReject, onApproved, onError }: CardProps & { threshold: number }) {
  const [otp, setOtp] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [otpErr, setOtpErr] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const self = r.selfRequested && r.source !== 'RECONCILIATION'

  async function getCode() {
    if (sending) return
    setSending(true)
    setErr(null)
    try {
      const res = await sendAdjustmentOtp(r.id)
      setSent(`Đã gửi mã tới ${res.sentTo}, hiệu lực ${Math.round(res.expiresInSeconds / 60)} phút.`)
    } catch (e) {
      setErr(approveError(e))
    } finally {
      setSending(false)
    }
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!/^\d{6}$/.test(otp)) {
      setOtpErr('Nhập đủ 6 chữ số OTP')
      return
    }
    setBusy(true)
    setOtpErr(null)
    setErr(null)
    try {
      const res = await approveAdjustment(r.id, otp, newKey())
      onApproved(`Đã ký duyệt ${signed(res.request.points)} điểm cho ${r.customer?.customerCode ?? 'khách'} (${res.transactionCode}). Số dư mới: ${fmtPoints(res.pointBalance)}.`)
    } catch (e2) {
      setBusy(false)
      if (e2 instanceof ApiError && e2.code === 'VALIDATION_ERROR' && e2.details[0]?.field === 'body.otp') setOtpErr(String(e2.details[0].message))
      else if (e2 instanceof ApiError && (e2.details[0] as { reason?: string } | undefined)?.reason === 'ALREADY_REVIEWED') onError(approveError(e2))
      else setErr(approveError(e2))
    }
  }
  const c = r.customer
  return (
    <article aria-label={`Yêu cầu ${signed(r.points)} điểm cho ${c?.fullName ?? 'khách'}`} className="overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm">
      <div aria-hidden="true" className="h-1.5 bg-gradient-to-r from-primary-container via-secondary-container to-primary" />
      <div className="flex flex-wrap items-center justify-between gap-2 bg-secondary-fixed/40 px-5 py-3">
        <p className="flex items-center gap-2 text-body-sm-medium text-on-secondary-fixed">
          <Icon name="shield_person" size={20} /> GIAO DỊCH ĐIỂM ĐẶC BIỆT: YÊU CẦU XÁC THỰC OTP CỦA BOSS
        </p>
        <span className="rounded-full bg-secondary-container px-2.5 py-0.5 text-label-badge text-on-secondary-container">BIẾN ĐỘNG ≥ {fmtPoints(threshold)} ĐIỂM</span>
      </div>
      <div className="grid grid-cols-1 gap-5 p-5 lg:grid-cols-3">
        <div className="space-y-4">
          <div>
            <p className="text-label-badge text-on-surface-variant uppercase">{r.source === 'RECONCILIATION' ? 'Đề xuất đối soát' : 'Nhân viên gửi'}</p>
            <p className="text-body-sm-medium text-on-surface">{r.requester?.fullName ?? '—'}</p>
          </div>
          <div>
            <p className="text-label-badge text-on-surface-variant uppercase">Hội viên thụ hưởng</p>
            {c && (
              <>
                <button type="button" onClick={() => onOpenCustomer(c.id)} className="cursor-pointer text-body-sm-medium text-on-surface hover:text-primary hover:underline">
                  {c.fullName}
                </button>
                <p className="text-caption text-on-surface-variant">Mã: {c.customerCode}</p>
              </>
            )}
          </div>
          <p className="flex items-center gap-1 text-caption text-on-surface-variant">
            <Icon name="schedule" size={14} /> Gửi lúc {ago(r.createdAt, now)}
          </p>
        </div>
        <div className="space-y-3 rounded-2xl bg-surface-container-low p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-caption text-on-surface-variant">{r.points > 0 ? 'Điểm thưởng trao tặng' : 'Điểm thu hồi'}</p>
              <p className={`text-headline-lg font-bold ${r.points > 0 ? 'text-primary' : 'text-error'}`}>{signed(r.points)} ĐIỂM</p>
            </div>
            {c && (
              <div className="text-right">
                <p className="text-caption text-on-surface-variant">Dự kiến số dư</p>
                <p className="text-body-sm-medium text-on-surface">
                  {fmtPoints(c.pointBalance)} → {fmtPoints(r.projectedBalance)}
                </p>
              </div>
            )}
          </div>
          <div>
            <p className="text-caption font-semibold text-on-surface-variant">Căn cứ điều chỉnh ({r.reasonLabel}):</p>
            <p className="text-body-sm text-on-surface">"{r.reason}"</p>
          </div>
        </div>
        <form onSubmit={submit} noValidate aria-label="Ký duyệt Boss Token" className="space-y-3 rounded-2xl bg-surface-container-low p-4">
          <p className="flex items-center justify-between text-body-sm-medium text-on-surface">
            Ký duyệt Boss Token <Icon name="key" size={20} className="text-secondary" />
          </p>
          {self ? (
            <p className="text-caption text-on-surface-variant">Yêu cầu do bạn gửi – cần người khác duyệt.</p>
          ) : (
            <>
              <p className="text-caption text-on-surface-variant">Nhập mã OTP gửi tới Gmail của tài khoản duyệt:</p>
              <div className="flex gap-2">
                <label className="flex-1">
                  <span className="sr-only">Mã OTP</span>
                  <input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Nhập 6 số OTP"
                    aria-invalid={otpErr ? true : undefined}
                    aria-describedby={otpErr ? `otp-err-${r.id}` : undefined}
                    className={`${inputCls(!!otpErr)} text-center tracking-[0.3em]`}
                  />
                </label>
                <button type="button" onClick={getCode} disabled={sending} className="cursor-pointer rounded-lg bg-surface-container-high px-3 text-caption font-semibold text-on-surface hover:bg-surface-container-highest disabled:opacity-60">
                  {sending ? 'Đang gửi...' : sent ? 'Gửi lại' : 'Lấy mã'}
                </button>
              </div>
              <FieldError id={`otp-err-${r.id}`} msg={otpErr ?? undefined} />
              {sent && (
                <p role="status" className="text-caption text-primary">
                  {sent}
                </p>
              )}
              {err && (
                <p role="alert" className="animate-slide-down rounded-lg bg-error-container px-3 py-2 text-caption text-on-error-container">
                  {err}
                </p>
              )}
              <div className="flex gap-2">
                <button type="button" onClick={onReject} disabled={busy} className="cursor-pointer rounded-xl bg-error-container/70 px-3 py-2 text-body-sm-medium text-error hover:bg-error-container">
                  Từ chối
                </button>
                <button type="submit" disabled={busy} className="flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-xl bg-primary-container px-3 py-2 text-body-sm-medium text-on-primary disabled:opacity-60">
                  <Icon name="verified" size={18} /> {busy ? 'Đang duyệt...' : 'Xác nhận & Duyệt điểm'}
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </article>
  )
}

function StatsFooter({ stats }: { stats: AdjustmentListMeta['stats'] }) {
  const rejectRate = stats.approvalRate === null ? null : Math.round((100 - stats.approvalRate) * 10) / 10
  const fmtPct = (n: number) => `${n.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`
  return (
    <section aria-label="Thống kê tháng này" className="grid grid-cols-1 gap-space-md md:grid-cols-3">
      <div className="flex items-center gap-3 rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-surface-container-high text-primary">
          <Icon name="speed" size={22} />
        </span>
        <div>
          <p className="text-caption text-on-surface-variant">Thời gian xử lý trung bình (tháng này)</p>
          <p className="text-headline-sm text-on-surface">{stats.avgProcessingMinutes === null ? '—' : `${fmtPoints(stats.avgProcessingMinutes)} phút / yêu cầu`}</p>
        </div>
      </div>
      <div className="flex items-center gap-3 rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-secondary-fixed text-on-secondary-fixed">
          <Icon name="verified" size={22} />
        </span>
        <div className="flex-1">
          <p className="text-caption text-on-surface-variant">Tỷ lệ duyệt tháng này</p>
          <p className="text-headline-sm text-on-surface">
            {stats.approvalRate === null ? '—' : fmtPct(stats.approvalRate)}
            {rejectRate !== null && <span className="ml-2 text-caption text-error">Từ chối: {fmtPct(rejectRate)}</span>}
          </p>
          {stats.approvalRate !== null && (
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-error">
              <div className="h-full bg-primary-container" style={{ width: `${stats.approvalRate}%` }} />
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3 rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-surface-container-high text-tertiary">
          <Icon name="balance" size={22} />
        </span>
        <div>
          <p className="text-caption text-on-surface-variant">Tổng can thiệp sổ cái tháng này</p>
          <p className="text-headline-sm">
            <span className="text-primary">{signed(stats.pointsAdded)}</span> <span className="text-outline">/</span> <span className="text-error">{signed(stats.pointsDeducted)}</span>
          </p>
          <p className="text-caption text-on-surface-variant">{fmtPoints(stats.approved)} yêu cầu đã duyệt</p>
        </div>
      </div>
    </section>
  )
}

function RejectModal({ r, onClose, onDone }: { r: AdjustmentRequest; onClose: () => void; onDone: (msg: string, isError?: boolean) => void }) {
  const [reason, setReason] = useState('')
  const [fieldErr, setFieldErr] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const text = reason.trim()
    if (text.length < 5) {
      setFieldErr('Lý do từ chối tối thiểu 5 ký tự')
      return
    }
    setFieldErr(null)
    setBanner(null)
    setBusy(true)
    try {
      await rejectAdjustment(r.id, text)
      onDone(`Đã từ chối yêu cầu ${signed(r.points)} điểm của ${r.customer?.customerCode ?? 'khách'}. Nhân viên sẽ nhận lý do.`)
    } catch (err) {
      setBusy(false)
      const reasonCode = err instanceof ApiError ? (err.details[0] as { reason?: string } | undefined)?.reason : undefined
      if (reasonCode === 'ALREADY_REVIEWED') return onDone('Yêu cầu đã được người khác xử lý.', true)
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.details[0]?.field === 'body.reason') return setFieldErr(String(err.details[0].message))
      setBanner(approveError(err))
    }
  }
  return (
    <Modal
      title="Từ chối yêu cầu điều chỉnh"
      icon="error"
      iconCls="bg-error-container text-error"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="flex cursor-pointer items-center gap-1 rounded-lg bg-error px-4 py-2 text-body-sm-medium text-on-error disabled:opacity-60">
            <Icon name="send" size={16} /> {busy ? 'Đang gửi...' : 'Xác nhận từ chối & Trả hồ sơ'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="rounded-xl bg-surface-container-low p-3 text-body-sm">
        Mục tiêu: <strong>{r.customer?.fullName ?? '—'}</strong> <span className={r.points > 0 ? 'text-primary' : 'text-error'}>{signed(r.points)} Điểm</span>
      </p>
      <div>
        <p className="text-caption font-semibold text-on-surface-variant">Chọn nhanh mẫu lý do:</p>
        <div className="mt-1 flex flex-wrap gap-2">
          {REJECT_TEMPLATES.map((t) => (
            <button key={t} type="button" onClick={() => setReason(t)} className="cursor-pointer rounded-full bg-surface-container-low px-3 py-1 text-caption text-on-surface hover:bg-surface-container-high">
              {t}
            </button>
          ))}
        </div>
      </div>
      <div>
        <label htmlFor="reject-reason" className="text-body-sm-medium text-on-surface">
          Chi tiết lý do từ chối (gửi phản hồi cho nhân viên) *
        </label>
        <textarea
          id="reject-reason"
          rows={3}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Nhập lý do chi tiết..."
          aria-invalid={fieldErr ? true : undefined}
          aria-describedby={fieldErr ? 'reject-reason-err' : undefined}
          className={`mt-1 ${inputCls(!!fieldErr)}`}
        />
        <FieldError id="reject-reason-err" msg={fieldErr ?? undefined} />
        <p className="mt-1 text-caption text-on-surface-variant">* Khi từ chối, điểm của hội viên giữ nguyên và nhân viên đề xuất nhận thông báo kèm lý do.</p>
      </div>
    </Modal>
  )
}
