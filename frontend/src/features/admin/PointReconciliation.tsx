import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { createReconProposals, downloadReconciliation, getReconSchedule, getReconciliation, listReconciliations, runReconciliation, updateReconSchedule } from '../../api/points'
import type { ReconBadge, ReconciliationDetail, ReconciliationSummary, ReconMismatch } from '../../api/points'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtPoints, TZ } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn M22 "Đối soát dữ liệu điểm & Sổ cái" (Stitch 84f09b0427134ed1a8e80f546bca6b09), UC-32, quyền point.reconcile (Boss).
// - Chênh lệch = Ví hiện tại − Tổng sổ cái. Hệ thống không tự sửa số dư: "Tạo điều chỉnh" gửi đề xuất sang màn M23;
//   khi được duyệt, sổ cái được ghi bổ sung cho khớp ví (ví không đổi).
// - Bỏ so với Stitch (không có dữ liệu thật): SHA-256 / Merkle root, "AI Diagnostics", "Trạng thái kỹ thuật", ISO-27001.
//   Cột chẩn đoán thay bằng dữ liệu thật: số dư sau giao dịch cuối + số giao dịch.

const SEARCH_DEBOUNCE_MS = 300
const BADGE: Record<ReconBadge, { label: string; cls: string; icon: string }> = {
  MATCHED: { label: 'KHỚP 100% (0 LỆCH)', cls: 'bg-primary-fixed text-on-primary-fixed', icon: 'check' },
  BALANCED_BY_BOSS: { label: 'ĐÃ CÂN BẰNG BỞI BOSS', cls: 'bg-surface-container-high text-tertiary', icon: 'done_all' },
  HAS_MISMATCH: { label: 'CÓ SAI LỆCH', cls: 'bg-error-container text-error', icon: 'warning' },
  RUNNING: { label: 'ĐANG CHẠY', cls: 'bg-secondary-fixed text-on-secondary-fixed', icon: 'sync' },
  FAILED: { label: 'LỖI', cls: 'bg-error text-on-error', icon: 'error' },
}
const SKIP_LABEL: Record<string, string> = {
  ALREADY_PROPOSED: 'đã có đề xuất, duyệt hoặc từ chối đề xuất đó trước',
  ALREADY_BALANCED: 'sổ cái đã khớp ví',
  NOT_IN_REPORT: 'không có trong lần quét này',
}
const PROPOSAL_LABEL: Record<string, string> = { PENDING_APPROVAL: 'Chờ duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Bị từ chối' }

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtPoints(Math.abs(n))}`
const clock = (iso: string) => new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso))
const when = (iso: string) => `${fmtDate(iso)} • ${clock(iso)}`
const secs = (ms: number | null) => (ms === null ? '—' : `${(ms / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}s`)
const pct = (n: number) => `${n.toLocaleString('vi-VN', { maximumFractionDigits: 2 })}%`
const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}
const canPropose = (m: ReconMismatch) => !m.proposal || m.proposal.status === 'REJECTED'

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  onOpenCustomer?: (id: string) => void
}
type DetailResult = { key: string; data: ReconciliationDetail | null; error: string | null }
type HistoryResult = { key: number; items: ReconciliationSummary[]; error: string | null }

export default function PointReconciliation({ user, onLogout, onNavigate = () => {}, onOpenCustomer = () => {} }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [reload, setReload] = useState(0)
  const [detail, setDetail] = useState<DetailResult | null>(null)
  const [history, setHistory] = useState<HistoryResult | null>(null)
  const [running, setRunning] = useState(false)
  const [proposing, setProposing] = useState<ReconMismatch[] | null>(null)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null)

  const key = JSON.stringify([selectedId, q, reload])
  const loading = detail?.key !== key
  const report = detail?.data ?? null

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
  const forbiddenMsg = 'Bạn chưa được cấp quyền đối soát sổ cái (point.reconcile).'

  useEffect(() => {
    const t = setTimeout(() => setQ(searchText.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [searchText])

  useEffect(() => {
    const ctrl = new AbortController()
    const [id, query] = JSON.parse(key) as [string | null, string]
    getReconciliation(id, query, ctrl.signal)
      .then((data) => setDetail({ key, data, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setDetail((prev) => ({ key, data: prev?.data ?? null, error: genericError(err, forbiddenMsg) }))
      })
    return () => ctrl.abort()
  }, [key])

  useEffect(() => {
    const ctrl = new AbortController()
    listReconciliations(ctrl.signal)
      .then((items) => setHistory({ key: reload, items, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setHistory({ key: reload, items: [], error: genericError(err, forbiddenMsg) })
      })
    return () => ctrl.abort()
  }, [reload])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  function logout() {
    clearTokens()
    onLogout()
  }
  async function runNow() {
    if (running) return
    setRunning(true)
    try {
      const r = await runReconciliation()
      setSelectedId(null)
      setSearchText('')
      setQ('')
      setReload((n) => n + 1)
      setToast({ msg: r.mismatchCount === 0 ? `Đối soát xong: khớp 100% (${fmtPoints(r.totalCustomers)} tài khoản).` : `Đối soát xong: phát hiện ${r.mismatchCount} tài khoản sai lệch.` })
    } catch (err) {
      if (handleAuth.current(err)) return
      const reason = err instanceof ApiError ? (err.details[0] as { reason?: string } | undefined)?.reason : undefined
      setToast({ msg: reason === 'ALREADY_RUNNING' ? 'Đang có lần đối soát khác đang chạy, vui lòng đợi hoàn tất.' : genericError(err, forbiddenMsg), error: true })
    } finally {
      setRunning(false)
    }
  }
  async function download(format: 'csv' | 'json') {
    if (!report) return
    try {
      const { blob, filename } = await downloadReconciliation(report.id, format)
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      window.URL.revokeObjectURL(url)
    } catch (err) {
      if (!handleAuth.current(err)) setToast({ msg: genericError(err), error: true })
    }
  }

  const error = loading ? null : (detail?.error ?? null)
  const open = report?.mismatches.filter(canPropose) ?? []
  const historyItems = history?.items ?? []
  const doneCount = historyItems.filter((h) => h.status === 'DONE').length

  return (
    <AdminLayout page="reconciliation" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        {/* Tiêu đề */}
        <div className="flex flex-col justify-between gap-space-md lg:flex-row lg:items-end">
          <div>
            <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
              <span>Hệ thống</span>
              <Icon name="chevron_right" size={14} />
              <span>Loyalty &amp; Ưu đãi</span>
              <Icon name="chevron_right" size={14} />
              <span className="text-primary">Đối soát sổ cái &amp; Kiểm toán [UC-32]</span>
            </nav>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-headline-xl tracking-tight text-primary">Đối soát dữ liệu điểm &amp; Sổ cái</h1>
              <span className="rounded-full bg-surface-container-high px-2.5 py-0.5 text-label-badge text-primary">APPEND-ONLY LEDGER</span>
            </div>
            <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">
              Đối chiếu định kỳ giữa tổng bản ghi giao dịch điểm (sổ cái chỉ thêm) và số dư điểm thực tế trên ví hội viên. Hệ thống không tự sửa số dư.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-3">
            <button
              type="button"
              onClick={() => setScheduleOpen(true)}
              className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface-container-lowest px-4 py-2.5 text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container-low"
            >
              <Icon name="tune" size={18} /> Cấu hình lịch tự động
            </button>
            <button
              type="button"
              onClick={runNow}
              disabled={running}
              className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm-medium text-on-primary shadow-md disabled:opacity-60"
            >
              <Icon name="bolt" size={18} className="text-secondary-container" /> {running ? 'Đang đối soát...' : 'Chạy đối soát ngay'}
            </button>
          </div>
        </div>

        {toast && (
          <div role={toast.error ? 'alert' : 'status'} className={`rounded-xl px-space-md py-space-sm text-body-sm-medium ${toast.error ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed text-on-primary-fixed'}`}>
            {toast.msg}
          </div>
        )}
        {error && <Banner msg={error} />}
        {loading && !report && <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}
        {!loading && !error && !report && (
          <div className="rounded-2xl bg-surface-container-lowest p-space-xl text-center shadow-sm">
            <p className="text-body-semibold text-on-surface">Chưa có lần đối soát nào</p>
            <p className="mt-1 text-body-sm text-on-surface-variant">Bấm "Chạy đối soát ngay" để quét lần đầu, hoặc đợi lịch chạy tự động.</p>
          </div>
        )}

        {report && (
          <>
            <ResultCard report={report} openCount={open.length} isLatest={selectedId === null} onDownload={download} onBulk={() => setProposing(open)} onBackToLatest={() => setSelectedId(null)} />
            <section aria-label="Danh sách sai lệch" className="rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
              <div className="mb-space-md flex flex-col justify-between gap-3 md:flex-row md:items-center">
                <div>
                  <h2 className="flex items-center gap-2 text-headline-sm text-on-surface">
                    Danh sách sai lệch cần xử lý
                    <span className="rounded-full bg-error px-2 py-0.5 text-label-badge text-on-error">{report.mismatchCount} hồ sơ</span>
                  </h2>
                  <p className="text-caption text-on-surface-variant">
                    Đối chiếu số dư ví <code className="rounded bg-surface-container-low px-1">pointBalance</code> với tổng sổ cái{' '}
                    <code className="rounded bg-surface-container-low px-1">∑ pointTransactions</code>.
                  </p>
                </div>
                <label className="relative block md:w-72">
                  <span className="sr-only">Tìm sai lệch</span>
                  <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                  <input
                    type="search"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Tìm theo tên, SĐT, mã KH..."
                    className="w-full rounded-lg bg-surface-container-low py-2 pr-3 pl-9 text-body-sm focus:ring-1 focus:ring-primary-container focus:outline-none"
                  />
                </label>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left">
                  <thead className="bg-surface-container-low text-caption font-semibold tracking-wide text-on-surface-variant uppercase">
                    <tr>
                      <th className="px-space-md py-3">Khách hàng &amp; hội viên</th>
                      <th className="px-space-md py-3 text-right">Ví hiện tại</th>
                      <th className="px-space-md py-3 text-right">Tổng sổ cái</th>
                      <th className="px-space-md py-3 text-center">Chênh lệch</th>
                      <th className="px-space-md py-3">Dữ liệu sổ cái</th>
                      <th className="px-space-md py-3 text-right">Hành động khắc phục</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-container text-body-sm">
                    {report.mismatches.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-space-md py-8 text-center text-on-surface-variant">
                          {q ? 'Không tìm thấy sai lệch phù hợp.' : 'Không có sai lệch: mọi ví khớp với sổ cái.'}
                        </td>
                      </tr>
                    )}
                    {report.mismatches.map((m) => (
                      <MismatchRow key={m.customerId} m={m} onOpenCustomer={onOpenCustomer} onPropose={() => setProposing([m])} />
                    ))}
                  </tbody>
                </table>
              </div>
              {report.missingDebits.length > 0 && (
                <div className="mt-space-md rounded-xl bg-secondary-fixed/50 p-3 text-caption text-on-secondary-fixed">
                  <p className="font-semibold">Phát hiện {report.missingDebits.length} chứng từ đổi điểm thiếu giao dịch trừ điểm:</p>
                  <ul className="mt-1 list-disc pl-5">
                    {report.missingDebits.map((d) => (
                      <li key={`${d.kind}-${d.code}`}>
                        {d.kind === 'VOUCHER' ? 'Voucher' : 'Đổi quà'} {d.code} – khách {d.customerCode} – {fmtPoints(d.points)} điểm
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="mt-space-md flex flex-col justify-between gap-2 rounded-xl bg-surface-container-low p-3 text-caption text-on-surface-variant md:flex-row md:items-center">
                <span className="flex items-center gap-1">
                  <Icon name="verified_user" size={16} /> Mọi điều chỉnh từ đối soát đều chờ Boss phê duyệt trước khi ghi sổ (UC-30).
                </span>
                <button type="button" onClick={() => onNavigate('pointApprovals')} className="flex cursor-pointer items-center gap-1 font-semibold text-primary hover:underline">
                  Xem danh sách hàng đợi duyệt điều chỉnh <Icon name="arrow_forward" size={16} />
                </button>
              </div>
            </section>
          </>
        )}

        {/* Lịch sử 7 ngày */}
        <section aria-label="Lịch sử đối soát" className="rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
          <div className="mb-space-md flex items-start justify-between gap-3">
            <div>
              <h2 className="text-headline-sm text-on-surface">Lịch sử các đợt đối soát 7 ngày gần nhất</h2>
              <p className="text-caption text-on-surface-variant">Bấm vào một đợt để xem chi tiết.</p>
            </div>
            <span className="rounded-full bg-surface-container-high px-2.5 py-1 text-label-badge text-on-surface-variant">
              {doneCount}/{historyItems.length} đợt hoàn tất
            </span>
          </div>
          {history?.error && <Banner msg={history.error} />}
          {history && !history.error && historyItems.length === 0 && <p className="text-body-sm text-on-surface-variant">Chưa có lần đối soát nào trong 7 ngày qua.</p>}
          <ul className="space-y-2">
            {historyItems.map((h) => {
              const b = BADGE[h.badge]
              const current = report?.id === h.id
              return (
                <li key={h.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedId(h.id)
                      setSearchText('')
                      setQ('')
                    }}
                    aria-current={current ? 'true' : undefined}
                    className={`flex w-full cursor-pointer flex-wrap items-center gap-3 rounded-xl p-3 text-left ${current ? 'bg-primary-fixed/40 ring-1 ring-primary-container' : 'bg-surface-container-low hover:bg-surface-container'}`}
                  >
                    <span className={`flex h-9 w-9 items-center justify-center rounded-lg ${b.cls}`}>
                      <Icon name={b.icon} size={18} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-body-sm-medium text-on-surface">
                        {when(h.runAt)} <span className="text-caption text-on-surface-variant">• {h.triggeredBy === 'SYSTEM' ? 'Tự động' : 'Thủ công'}</span>
                      </span>
                      <span className="block text-caption text-on-surface-variant">
                        Quét {fmtPoints(h.totalCustomers)} tài khoản • {h.mismatchCount === 0 ? `${fmtPoints(h.totalTransactions)} giao dịch` : `Phát hiện ${h.mismatchCount} sai lệch (${signed(h.totalDiff)} điểm)`}
                      </span>
                    </span>
                    <span className="flex w-full items-center justify-between gap-2 sm:w-auto">
                      <span className={`rounded-full px-2.5 py-0.5 text-label-badge ${b.cls}`}>{b.label}</span>
                      <span className="w-12 text-right text-caption text-on-surface-variant">{secs(h.durationMs)}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      </div>

      {proposing && report && (
        <ProposalModal
          reportId={report.id}
          runAt={report.runAt}
          items={proposing}
          onClose={() => setProposing(null)}
          onDone={(msg) => {
            setProposing(null)
            setToast({ msg })
            setReload((n) => n + 1)
          }}
        />
      )}
      {scheduleOpen && <ScheduleModal onClose={() => setScheduleOpen(false)} onSaved={(msg) => (setScheduleOpen(false), setToast({ msg }))} />}
    </AdminLayout>
  )
}

function ResultCard({
  report: r,
  openCount,
  isLatest,
  onDownload,
  onBulk,
  onBackToLatest,
}: {
  report: ReconciliationDetail
  openCount: number
  isLatest: boolean
  onDownload: (f: 'csv' | 'json') => void
  onBulk: () => void
  onBackToLatest: () => void
}) {
  const ok = r.mismatchCount === 0
  return (
    <section aria-label="Kết quả đối soát" className="rounded-2xl bg-gradient-to-br from-surface-container-lowest to-secondary-fixed/20 p-space-lg shadow-sm">
      <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
        <div className="flex items-start gap-3">
          <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${ok ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-error-container text-error'}`}>
            <Icon name={ok ? 'verified' : 'warning'} size={24} />
          </span>
          <div>
            <h2 className="flex flex-wrap items-center gap-2 text-headline-sm text-on-surface">
              {isLatest ? 'Kết quả đối soát gần nhất' : 'Kết quả đối soát'}
              <span className={`rounded-full px-2 py-0.5 text-label-badge ${ok ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-error-container text-error'}`}>{ok ? 'KHỚP 100%' : `CẦN XỬ LÝ (${openCount})`}</span>
            </h2>
            <p className="flex items-center gap-1 text-caption text-on-surface-variant">
              <Icon name="schedule" size={14} />
              {r.status === 'FAILED' ? 'Lỗi' : 'Hoàn tất'} lúc {clock(r.finishedAt ?? r.runAt)} ngày {fmtDate(r.runAt)} • {r.triggeredBy === 'SYSTEM' ? 'Chạy tự động' : 'Chạy thủ công'}
              {!isLatest && (
                <button type="button" onClick={onBackToLatest} className="ml-2 cursor-pointer font-semibold text-primary hover:underline">
                  Về kết quả mới nhất
                </button>
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="flex items-center gap-1 rounded-xl bg-surface-container-lowest p-1 shadow-sm">
            <Icon name="download" size={18} className="ml-2 text-on-surface-variant" />
            <span className="px-1 text-caption text-on-surface-variant">Tải log chi tiết</span>
            <button type="button" onClick={() => onDownload('csv')} className="cursor-pointer rounded-lg px-2.5 py-1.5 text-body-sm-medium text-primary hover:bg-surface-container-low">
              CSV
            </button>
            <button type="button" onClick={() => onDownload('json')} className="cursor-pointer rounded-lg px-2.5 py-1.5 text-body-sm-medium text-primary hover:bg-surface-container-low">
              JSON
            </button>
          </div>
          {openCount > 0 && (
            <button type="button" onClick={onBulk} className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary shadow-sm">
              <Icon name="auto_fix_high" size={18} className="text-secondary-container" /> Tạo điều chỉnh hàng loạt cho {openCount} lỗi
            </button>
          )}
        </div>
      </div>
      {r.error && <p className="mt-3 rounded-lg bg-error-container px-3 py-2 text-caption text-on-error-container">Lỗi: {r.error}</p>}
      <div className="stagger mt-space-lg grid grid-cols-1 gap-space-md sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Tỷ lệ khớp sổ cái" icon="verified" value={pct(r.matchRate)} sub={`${fmtPoints(r.matchedCustomers)} / ${fmtPoints(r.totalCustomers)} tài khoản khớp 100%`} bar={r.matchRate} />
        <Kpi
          label="Tổng chênh lệch phát hiện"
          icon="difference"
          value={`${signed(r.totalDiff)} điểm`}
          sub={ok ? 'Không có tài khoản bị lệch' : `${r.mismatchCount} tài khoản bị lệch số dư ví`}
          danger={!ok}
        />
        <Kpi label="Thời gian quét" icon="timer" value={secs(r.durationMs)} sub={`Quét qua ${fmtPoints(r.totalTransactions)} giao dịch`} />
        <Kpi
          label="Chứng từ thiếu giao dịch trừ"
          icon="receipt_long"
          value={<CountUp value={r.missingDebitCount} format={fmtPoints} />}
          sub={r.missingDebitCount ? 'Voucher / đổi quà chưa có dòng trừ điểm' : 'Mọi voucher / đổi quà đều có dòng trừ điểm'}
          danger={r.missingDebitCount > 0}
        />
      </div>
    </section>
  )
}

function Kpi({ label, icon, value, sub, bar, danger = false }: { label: string; icon: string; value: ReactNode; sub: string; bar?: number; danger?: boolean }) {
  return (
    <div className={`card-hover rounded-2xl p-4 shadow-sm ${danger ? 'bg-error-container/40' : 'bg-surface-container-lowest'}`}>
      <p className={`flex items-center justify-between text-caption font-semibold tracking-wide uppercase ${danger ? 'text-error' : 'text-on-surface-variant'}`}>
        {label} <Icon name={icon} size={18} />
      </p>
      <p className={`mt-2 text-kpi-number ${danger ? 'text-error' : 'text-on-surface'}`}>{value}</p>
      <p className={`text-caption ${danger ? 'text-error' : 'text-on-surface-variant'}`}>{sub}</p>
      {bar !== undefined && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-container-high">
          <div className="h-full bg-primary-container" style={{ width: `${Math.min(100, bar)}%` }} />
        </div>
      )}
    </div>
  )
}

function MismatchRow({ m, onOpenCustomer, onPropose }: { m: ReconMismatch; onOpenCustomer: (id: string) => void; onPropose: () => void }) {
  const more = m.diff > 0
  return (
    <tr className="hover:bg-surface-container-low/60">
      <td className="px-space-md py-3">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-fixed text-caption font-bold text-on-primary-fixed">{initials(m.fullName)}</span>
          <div>
            <button type="button" onClick={() => onOpenCustomer(m.customerId)} className="cursor-pointer text-left font-semibold text-on-surface hover:text-primary hover:underline">
              {m.fullName}
            </button>
            <p className="text-caption text-on-surface-variant">
              <span className="font-mono">{m.customerCode}</span>
              {m.phone && ` • ${m.phone}`}
            </p>
          </div>
        </div>
      </td>
      <td className="px-space-md py-3 text-right font-mono">{fmtPoints(m.walletBalance)}</td>
      <td className="px-space-md py-3 text-right font-mono text-on-surface-variant">{fmtPoints(m.ledgerBalance)}</td>
      <td className="px-space-md py-3 text-center">
        <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-caption font-semibold ${more ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-error-container text-error'}`}>
          <Icon name={more ? 'trending_up' : 'trending_down'} size={14} />
          {signed(m.diff)} {more ? 'điểm thừa' : 'điểm lệch'}
        </span>
      </td>
      <td className="px-space-md py-3 text-caption text-on-surface-variant">
        <p>{fmtPoints(m.transactionCount)} giao dịch</p>
        <p>Số dư sau GD cuối: {m.lastBalanceAfter === null ? '—' : fmtPoints(m.lastBalanceAfter)}</p>
      </td>
      <td className="px-space-md py-3 text-right">
        {m.proposal && (
          <span className={`mb-1 inline-block rounded-full px-2 py-0.5 text-label-badge ${m.proposal.status === 'APPROVED' ? 'bg-primary-fixed text-on-primary-fixed' : m.proposal.status === 'REJECTED' ? 'bg-error-container text-error' : 'bg-secondary-fixed text-on-secondary-fixed'}`}>
            Đề xuất: {PROPOSAL_LABEL[m.proposal.status] ?? m.proposal.status}
          </span>
        )}
        {canPropose(m) && (
          <button type="button" onClick={onPropose} aria-label={`Tạo điều chỉnh cho ${m.fullName}`} className="ml-auto flex cursor-pointer items-center gap-1 rounded-xl bg-primary-container px-3 py-2 text-caption font-semibold text-on-primary">
            <Icon name="build" size={16} /> Tạo điều chỉnh
          </button>
        )}
      </td>
    </tr>
  )
}

function ProposalModal({ reportId, runAt, items, onClose, onDone }: { reportId: string; runAt: string; items: ReconMismatch[]; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState(`Cân bằng sổ cái theo kết quả đối soát ngày ${fmtDate(runAt)}`)
  const [fieldErr, setFieldErr] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Giữ cùng Idempotency-Key cho các lần bấm lại của cùng hộp thoại
  const [idemKey] = useState(() => crypto.randomUUID())
  const single = items.length === 1 ? items[0] : null

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const text = reason.trim()
    if (text.length < 5) {
      setFieldErr('Lý do tối thiểu 5 ký tự')
      return
    }
    setFieldErr(null)
    setBanner(null)
    setBusy(true)
    try {
      const r = await createReconProposals(reportId, items.map((m) => ({ customerId: m.customerId, reason: text })), idemKey)
      const why = [...new Set(r.skipped.map((s) => SKIP_LABEL[s.reason] ?? s.reason))].join('; ')
      onDone(
        r.created.length === 0
          ? `Không tạo đề xuất nào: ${why}.`
          : `Đã gửi ${r.created.length} đề xuất điều chỉnh sang hàng đợi duyệt${r.skipped.length ? `, bỏ qua ${r.skipped.length} (${why})` : ''}.`,
      )
    } catch (err) {
      setBusy(false)
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && String(err.details[0]?.field ?? '').includes('reason')) return setFieldErr(String(err.details[0].message))
      setBanner(genericError(err))
    }
  }
  return (
    <Modal
      title="Tạo đề xuất điều chỉnh điểm"
      subtitle="Cân bằng sổ cái giao dịch với số dư ví"
      icon="build"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="flex cursor-pointer items-center gap-1 rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary disabled:opacity-60">
            <Icon name="send" size={16} /> {busy ? 'Đang gửi...' : 'Gửi đề xuất duyệt'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      {single ? (
        <div className="grid grid-cols-2 gap-3 rounded-xl bg-surface-container-low p-3 text-body-sm">
          <div>
            <p className="text-caption text-on-surface-variant">Hội viên</p>
            <p className="font-semibold">{single.fullName}</p>
            <p className="font-mono text-caption text-on-surface-variant">{single.customerCode}</p>
          </div>
          <div>
            <p className="text-caption text-on-surface-variant">Điểm ghi bổ sung sổ cái</p>
            <p className={`text-headline-sm ${single.diff > 0 ? 'text-primary' : 'text-error'}`}>{signed(single.diff)} điểm</p>
            <p className="text-caption text-on-surface-variant">
              Sổ cái {fmtPoints(single.ledgerBalance)} → {fmtPoints(single.walletBalance)}
            </p>
          </div>
        </div>
      ) : (
        <ul aria-label="Các sai lệch" className="max-h-48 space-y-1 overflow-y-auto rounded-xl bg-surface-container-low p-3 text-body-sm">
          {items.map((m) => (
            <li key={m.customerId} className="flex justify-between gap-2">
              <span>
                {m.fullName} <span className="font-mono text-caption text-on-surface-variant">{m.customerCode}</span>
              </span>
              <span className={m.diff > 0 ? 'text-primary' : 'text-error'}>{signed(m.diff)} điểm</span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <label htmlFor="recon-reason" className="text-body-sm-medium text-on-surface">
          Lý do điều chỉnh *
        </label>
        <textarea
          id="recon-reason"
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={fieldErr ? true : undefined}
          aria-describedby={fieldErr ? 'recon-reason-err' : undefined}
          className={`mt-1 ${inputCls(!!fieldErr)}`}
        />
        <FieldError id="recon-reason-err" msg={fieldErr ?? undefined} />
      </div>
      <p className="flex gap-2 rounded-xl bg-secondary-fixed/40 p-3 text-caption text-on-secondary-fixed">
        <Icon name="info" size={16} />
        <span>
          Đề xuất được chuyển tới mục <strong>"Duyệt điều chỉnh điểm"</strong>. Khi được duyệt, hệ thống ghi bổ sung một dòng điều chỉnh vào sổ cái cho khớp với số dư ví (số dư ví không đổi).
        </span>
      </p>
    </Modal>
  )
}

function ScheduleModal({ onClose, onSaved }: { onClose: () => void; onSaved: (msg: string) => void }) {
  const [state, setState] = useState<{ enabled: boolean; time: string } | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [fieldErr, setFieldErr] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    getReconSchedule(ctrl.signal)
      .then(setState)
      .catch((err: unknown) => !ctrl.signal.aborted && setLoadErr(genericError(err)))
    return () => ctrl.abort()
  }, [])
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !state) return
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(state.time)) {
      setFieldErr('Giờ chạy có dạng HH:mm (00:00 – 23:59)')
      return
    }
    setFieldErr(null)
    setBanner(null)
    setBusy(true)
    try {
      const s = await updateReconSchedule(state)
      onSaved(s.enabled ? `Đã lưu lịch: đối soát tự động lúc ${s.time} mỗi ngày.` : 'Đã tắt đối soát tự động.')
    } catch (err) {
      setBusy(false)
      setBanner(genericError(err))
    }
  }
  return (
    <Modal
      title="Cấu hình lịch tự động"
      subtitle="Giờ Việt Nam, chạy 1 lần mỗi ngày"
      icon="tune"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy || !state} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Lưu lịch'}
          </button>
        </>
      }
    >
      <Banner msg={loadErr ?? banner} />
      {!state && !loadErr && <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}
      {state && (
        <>
          <label className="flex cursor-pointer items-center gap-3 text-body-sm text-on-surface">
            <input type="checkbox" checked={state.enabled} onChange={(e) => setState({ ...state, enabled: e.target.checked })} className="h-4 w-4 accent-primary-container" />
            Bật đối soát tự động hằng ngày
          </label>
          <div>
            <label htmlFor="recon-time" className="text-body-sm-medium text-on-surface">
              Giờ chạy
            </label>
            <input
              id="recon-time"
              type="time"
              value={state.time}
              disabled={!state.enabled}
              onChange={(e) => setState({ ...state, time: e.target.value })}
              aria-invalid={fieldErr ? true : undefined}
              aria-describedby={fieldErr ? 'recon-time-err' : undefined}
              className={`mt-1 ${inputCls(!!fieldErr)} disabled:opacity-50`}
            />
            <FieldError id="recon-time-err" msg={fieldErr ?? undefined} />
          </div>
        </>
      )}
    </Modal>
  )
}
