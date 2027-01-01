import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { tableNote } from '../../api/vouchers'
import {
  closeCampaign,
  exportClaimLog,
  exportRecipients,
  getCampaignOverview,
  listCampaignRecipients,
  lockCampaignVoucher,
  setCampaignPaused,
  unlockCampaignVoucher,
  updateCampaignRules,
} from '../../api/campaigns'
import type { CampaignOverview, CampaignRecipient, LockReason, RecipientMeta, RecipientQuery, RecipientStatus } from '../../api/campaigns'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtDateTime, fmtPhone, fmtPoints, tierLabel } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal, Who } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'
import { weekdaysText } from './campaignFormat'

// Màn M28 "Chi tiết chiến dịch & quản lý voucher" (Stitch f2669445db0b4e70a29b67787d3984d8), UC-40/42/49/51/57/59.
// - Tạm dừng / tiếp tục phát hành, đóng chiến dịch ngay (thu hồi voucher chưa phát), sửa quy chế (không dưới số đã phát).
// - Bảng người nhận: tìm, lọc trạng thái, khóa / hủy (tùy chọn hoàn điểm), mở khóa, lịch sử khóa, xuất Excel + log.
// - Khóa có hoàn điểm = hủy vĩnh viễn; khóa không hoàn → mở khóa lại được (quyết định người dùng).
// - Chưa có module hóa đơn: "HĐ: —", doanh thu kéo theo / ROI "—"; chi phí trợ giá là ước tính.
// - Bỏ so với Stitch: ảnh nền banner, avatar khách, "Kỷ lục tốc độ", nguồn "Bàn 04 (Thu ngân …)".

const SEARCH_DEBOUNCE_MS = 300
const LIMIT = 10
const STATUS_META: Record<string, { label: string; cls: string }> = {
  ACTIVE: { label: 'ĐANG MỞ', cls: 'bg-primary-fixed text-on-primary-fixed' },
  UPCOMING: { label: 'SẮP MỞ', cls: 'bg-secondary-fixed text-on-secondary-fixed' },
  SOLD_OUT: { label: 'HẾT LƯỢT', cls: 'bg-error-container text-error' },
  ENDED: { label: 'ĐÃ KẾT THÚC', cls: 'bg-surface-container-high text-on-surface-variant' },
  PAUSED: { label: 'TẠM DỪNG PHÁT HÀNH', cls: 'bg-secondary-container text-on-secondary-container' },
}
const FILTERS: { value: '' | RecipientStatus; label: string }[] = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'AVAILABLE', label: 'Chưa sử dụng (Sẵn sàng)' },
  { value: 'REDEEMED', label: 'Đã sử dụng tại POS' },
  { value: 'LOCKED', label: 'Đã khóa' },
  { value: 'CANCELLED', label: 'Hủy bỏ' },
  { value: 'EXPIRED', label: 'Hết hạn' },
]
const ROW_STATUS: Record<string, { label: string; cls: string; icon: string }> = {
  AVAILABLE: { label: 'Chưa sử dụng (Sẵn sàng)', cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant', icon: 'radio_button_checked' },
  RESERVED: { label: 'Đang giữ cho hóa đơn', cls: 'bg-secondary-fixed text-on-secondary-fixed', icon: 'hourglass_top' },
  REDEEMED: { label: 'Đã sử dụng tại POS', cls: 'bg-primary-fixed text-on-primary-fixed', icon: 'check_circle' },
  LOCKED: { label: 'Đã khóa bởi Boss', cls: 'bg-error-container text-error', icon: 'lock' },
  CANCELLED: { label: 'Đã hủy (hoàn điểm)', cls: 'bg-surface-container-high text-on-surface-variant', icon: 'cancel' },
  EXPIRED: { label: 'Hết hạn', cls: 'bg-surface-container-high text-outline', icon: 'event_busy' },
}
const REASONS: { value: LockReason; label: string }[] = [
  { value: 'FRAUD', label: 'Phát hiện gian lận đa tài khoản trên một thiết bị' },
  { value: 'CUSTOMER_REQUEST', label: 'Khách hàng yêu cầu hủy deal' },
  { value: 'WRONG_ISSUANCE', label: 'Nhầm lẫn kỹ thuật hệ thống khi cấp phát' },
  { value: 'OTHER', label: 'Lý do nghiệp vụ quản trị khác...' },
]
const AREA_LABEL: Record<string, string> = { POCKET: 'Khu Pocket', CARAM: 'Khu Carom', LOUNGE: 'Lounge & Bar' }

const money = (n: number) => `${fmtPoints(n)}đ`
const pct = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`)
const daysLeft = (iso: string) => Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000)
async function saveFile(p: Promise<{ blob: Blob; filename: string }>) {
  const { blob, filename } = await p
  const url = window.URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.URL.revokeObjectURL(url)
}

type Props = {
  user: { fullName: string; role: string }
  campaignId: string
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  onEdit?: (campaignId: string) => void // mở wizard (chiến dịch sắp mở)
}
type ListResult = { key: string; items: CampaignRecipient[]; meta: RecipientMeta | null; error: string | null }

export default function CampaignDetail({ user, campaignId, onLogout, onNavigate = () => {}, onEdit = () => {} }: Props) {
  const [overview, setOverview] = useState<{ data: CampaignOverview | null; error: string | null }>({ data: null, error: null })
  const [reloadOverview, setReloadOverview] = useState(0)
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<'' | RecipientStatus>('')
  const [page, setPage] = useState(1)
  const [reloadList, setReloadList] = useState(0)
  const [list, setList] = useState<ListResult | null>(null)
  const [modal, setModal] = useState<{ kind: 'close' } | { kind: 'rules' } | { kind: 'lock'; r: CampaignRecipient } | { kind: 'history'; r: CampaignRecipient } | null>(null)
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const query: RecipientQuery = { q: q || undefined, status: status || undefined, page, limit: LIMIT }
  const key = JSON.stringify([query, reloadList])
  const loading = list?.key !== key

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
  const forbidden = 'Bạn chưa được cấp quyền quản lý chiến dịch (campaign.manage).'

  useEffect(() => {
    const ctrl = new AbortController()
    getCampaignOverview(campaignId, ctrl.signal)
      .then((data) => setOverview({ data, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setOverview({ data: null, error: genericError(err, forbidden) })
      })
    return () => ctrl.abort()
  }, [campaignId, reloadOverview])

  useEffect(() => {
    if (searchText.trim() === q) return // chữ tìm không đổi → giữ nguyên trang đang xem
    const t = setTimeout(() => {
      setQ(searchText.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [searchText, q])

  useEffect(() => {
    const ctrl = new AbortController()
    const [params] = JSON.parse(key) as [RecipientQuery]
    listCampaignRecipients(campaignId, params, ctrl.signal)
      .then(({ items, meta }) => setList({ key, items, meta, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setList((prev) => ({ key, items: [], meta: prev?.meta ?? null, error: genericError(err, forbidden) }))
      })
    return () => ctrl.abort()
  }, [campaignId, key])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  function logout() {
    clearTokens()
    onLogout()
  }
  const done = (msg: string) => {
    setModal(null)
    setToast({ msg })
    setReloadOverview((n) => n + 1)
    setReloadList((n) => n + 1)
  }
  const fail = (err: unknown) => {
    if (!handleAuth.current(err)) setToast({ msg: genericError(err), error: true })
  }
  async function togglePause() {
    if (!overview.data || busy) return
    setBusy(true)
    try {
      const paused = overview.data.status !== 'PAUSED'
      const d = await setCampaignPaused(campaignId, paused)
      setOverview({ data: d, error: null })
      setToast({ msg: paused ? 'Đã tạm dừng phát hành. Khách không nhận thêm được; voucher đã nhận vẫn dùng bình thường.' : 'Đã tiếp tục phát hành chiến dịch.' })
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }
  async function unlock(r: CampaignRecipient) {
    try {
      done((await unlockCampaignVoucher(campaignId, r.id)).message)
    } catch (err) {
      fail(err)
    }
  }

  const c = overview.data
  const items = loading ? [] : (list?.items ?? [])
  const meta = list?.meta ?? null
  const totalPages = meta ? Math.max(1, Math.ceil(meta.total / LIMIT)) : 1

  return (
    <AdminLayout page="campaigns" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        <nav aria-label="Đường dẫn" className="on-photo flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
          <span>Loyalty &amp; Ưu đãi</span>
          <Icon name="chevron_right" size={14} />
          <button type="button" onClick={() => onNavigate('campaigns')} className="cursor-pointer hover:text-primary">
            Voucher &amp; Chiến dịch
          </button>
          <Icon name="chevron_right" size={14} />
          <span className="text-label-badge text-on-surface">Chi tiết: {c?.name ?? '...'}</span>
        </nav>

        {toast && (
          <div role={toast.error ? 'alert' : 'status'} className={`rounded-xl px-space-md py-space-sm text-body-sm-medium ${toast.error ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed text-on-primary-fixed'}`}>
            {toast.msg}
          </div>
        )}
        {overview.error && <Banner msg={overview.error} />}
        {!c && !overview.error && <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}

        {c && (
          <>
            {/* Banner */}
            <section aria-label="Thông tin chiến dịch" className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#a84a2a] via-[#7a3018] to-[#451b10] p-6 text-on-primary shadow-xl md:p-8">
              <Icon name="sports_score" size={160} className="pointer-events-none absolute -right-6 -bottom-8 text-white/5" />
              <div className="relative z-10 space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-3 py-1 text-label-badge ${STATUS_META[c.status]?.cls ?? ''}`}>{STATUS_META[c.status]?.label ?? c.status}</span>
                  <span className="rounded-full bg-black/25 px-3 py-1 font-mono text-label-badge text-primary-fixed">MÃ: {c.code}</span>
                  {c.voucher && (
                    <span className="flex items-center gap-1 rounded-full bg-secondary-container px-3 py-1 text-label-badge text-on-secondary-container">
                      <Icon name="confirmation_number" size={14} /> {c.voucher.codePrefix ?? c.voucher.name}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => (c.canEdit ? onEdit(c.id) : setModal({ kind: 'rules' }))}
                    disabled={c.status === 'ENDED'}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-body-sm-medium text-red-800 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <Icon name="edit" size={18} /> Chỉnh sửa chiến dịch
                  </button>
                  {c.status !== 'ENDED' && (
                    <button type="button" onClick={togglePause} disabled={busy} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-tertiary-fixed px-3 py-2 text-body-sm-medium text-on-tertiary-fixed-variant disabled:opacity-60">
                      <Icon name={c.status === 'PAUSED' ? 'play_circle' : 'pause_circle'} size={18} /> {c.status === 'PAUSED' ? 'Tiếp tục phát hành' : 'Tạm dừng phát hành'}
                    </button>
                  )}
                  {c.status !== 'ENDED' && (
                    <button type="button" onClick={() => setModal({ kind: 'close' })} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-error px-3 py-2 text-body-sm-medium text-on-error">
                      <Icon name="block" size={18} /> Đóng chiến dịch ngay
                    </button>
                  )}
                </div>
                <h1 className="text-headline-xl font-bold tracking-tight text-white uppercase">{c.name}</h1>
                <div className="grid grid-cols-1 gap-2 text-body-sm text-white/85 md:grid-cols-2">
                  <p className="flex items-center gap-1.5">
                    <Icon name="schedule" size={18} className="text-secondary-container" /> Khung giờ áp dụng:{' '}
                    <strong className="text-white">{c.flashDrop.enabled ? `${c.flashDrop.openTime} - ${c.flashDrop.closeTime} ${weekdaysText(c.flashDrop.weekdays)}` : 'Cả ngày'}</strong>
                  </p>
                  <p className="flex items-center gap-1.5">
                    <Icon name="date_range" size={18} className="text-secondary-container" /> Hiệu lực:{' '}
                    <strong className="text-white">
                      {c.claimStartAt ? fmtDate(c.claimStartAt) : '—'} – {c.noEndDate ? 'Không thời hạn' : c.claimEndAt ? fmtDate(c.claimEndAt) : '—'}
                    </strong>
                  </p>
                  <p className="flex items-center gap-1.5">
                    <Icon name="token" size={18} className="text-secondary-container" /> Điều kiện đổi:{' '}
                    <strong className="text-secondary-container">{c.claimMode === 'POINTS' ? `${fmtPoints(c.pointsRequired)} điểm thưởng` : 'Nhận miễn phí'}</strong>
                  </p>
                  <p className="flex items-center gap-1.5">
                    <Icon name="sports_score" size={18} className="text-secondary-container" /> Ưu đãi:{' '}
                    <strong className="text-white">
                      {c.voucher ? `${c.voucher.discountType === 'PERCENT' ? `Giảm ${c.voucher.discountValue}%` : `Giảm ${money(c.voucher.discountValue)}`} – ${c.voucher.name}` : '—'}
                    </strong>
                  </p>
                </div>
              </div>
            </section>

            {/* KPI */}
            <section aria-label="Chỉ số chiến dịch" className="stagger grid grid-cols-1 gap-space-md sm:grid-cols-2 xl:grid-cols-4">
              <Kpi label="Tổng voucher đã nhận" icon="download_done" tone="bg-primary-fixed text-on-primary-fixed">
                <p>
                  <span className="text-kpi-number text-on-surface"><CountUp value={c.kpis.claimedQuantity} format={fmtPoints} /></span> <span className="text-body-sm text-on-surface-variant">/ {fmtPoints(c.kpis.totalQuantity)}</span>
                </p>
                <Bar value={c.kpis.claimRate ?? 0} />
                <p className="text-caption font-semibold text-primary">{pct(c.kpis.claimRate)} công suất phát hành</p>
              </Kpi>
              <Kpi label="Voucher còn lại trong kho" icon="inventory_2" tone="bg-secondary-fixed text-on-secondary-fixed">
                <p>
                  <span className="text-kpi-number text-secondary"><CountUp value={c.kpis.remainingQuantity} format={fmtPoints} /></span> <span className="text-body-sm text-on-surface-variant">lượt khả dụng</span>
                </p>
                {c.kpis.lowStock && (
                  <p role="note" className="flex items-center gap-1 text-caption font-semibold text-secondary">
                    <Icon name="warning" size={16} /> Cảnh báo sắp hết lượt đổi
                  </p>
                )}
              </Kpi>
              <Kpi label="Đã dùng tại quầy POS (Burned)" icon="local_fire_department" tone="bg-primary-fixed text-on-primary-fixed">
                <p>
                  <span className="text-kpi-number text-primary"><CountUp value={c.kpis.redeemedCount} format={fmtPoints} /></span> <span className="text-body-sm text-on-surface-variant">voucher</span>
                </p>
                <Bar value={c.kpis.usageRate ?? 0} />
                <p className="text-caption text-on-surface-variant">Tỷ lệ sử dụng {pct(c.kpis.usageRate)}</p>
              </Kpi>
              <Kpi label="Chi phí trợ giá ngân sách (ước tính)" icon="query_stats" tone="bg-tertiary-fixed text-on-tertiary-fixed-variant">
                <p>
                  <span className="text-kpi-number text-on-surface"><CountUp value={c.kpis.estimatedCost} format={fmtPoints} /></span> <span className="text-body-sm text-on-surface-variant">đ</span>
                </p>
                <p className="text-caption text-on-surface-variant">Kéo theo doanh thu: — • ROI: — (chưa có dữ liệu hóa đơn)</p>
              </Kpi>
            </section>

            <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-3">
              <ClaimChart c={c} onExport={() => saveFile(exportClaimLog(campaignId)).catch(fail)} />
              <Rules c={c} onEditRules={() => setModal({ kind: 'rules' })} />
            </div>

            {/* Người nhận */}
            <section aria-label="Danh sách người nhận voucher" className="overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm">
              <div className="flex flex-col justify-between gap-3 p-space-lg lg:flex-row lg:items-start">
                <div>
                  <h2 className="flex items-center gap-2 text-headline-sm text-on-surface">
                    Danh Sách Người Nhận Voucher <span className="rounded-full bg-primary-fixed px-2 py-0.5 text-label-badge text-on-primary-fixed">{fmtPoints(meta?.counts.all ?? 0)} bản ghi</span>
                  </h2>
                  <p className="text-caption text-on-surface-variant">Theo dõi lịch sử nhận, đối soát sử dụng tại quầy và khóa / hủy mã gian lận (Boss).</p>
                </div>
                <div className="flex flex-wrap gap-2 lg:shrink-0 lg:flex-nowrap">
                  <label className="relative block w-full sm:w-64">
                    <span className="sr-only">Tìm người nhận</span>
                    <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                    <input
                      type="search"
                      value={searchText}
                      onChange={(e) => setSearchText(e.target.value)}
                      placeholder="Tìm tên, SĐT, mã voucher..."
                      className="w-full rounded-lg bg-surface-container-low py-2 pr-3 pl-9 text-body-sm focus:ring-1 focus:ring-primary-container focus:outline-none"
                    />
                  </label>
                  <label className="rounded-lg bg-surface-container-low px-3 py-2">
                    <span className="sr-only">Trạng thái voucher</span>
                    <select
                      value={status}
                      onChange={(e) => {
                        setStatus(e.target.value as '' | RecipientStatus)
                        setPage(1)
                      }}
                      className="cursor-pointer bg-transparent text-body-sm focus:outline-none"
                    >
                      {FILTERS.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                          {meta ? ` (${meta.counts[f.value || 'all']})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => saveFile(exportRecipients(campaignId, { q: q || undefined, status: status || undefined })).catch(fail)}
                    className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container-high px-3 py-2 text-body-sm-medium text-on-surface"
                  >
                    <Icon name="file_download" size={18} /> Xuất Excel
                  </button>
                </div>
              </div>
              {list?.error && !loading && (
                <div className="px-space-lg pb-space-md">
                  <Banner msg={list.error} />
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-left">
                  <thead className="bg-surface-container-low text-caption font-semibold tracking-wide text-on-surface-variant uppercase">
                    <tr>
                      <th className="px-space-md py-3">Khách hàng</th>
                      <th className="px-space-md py-3">Mã voucher cá nhân</th>
                      <th className="px-space-md py-3">Thời gian nhận &amp; nguồn</th>
                      <th className="px-space-md py-3">Hạn sử dụng</th>
                      <th className="px-space-md py-3">Trạng thái sử dụng</th>
                      <th className="px-space-md py-3 text-right">Thao tác Boss</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-container text-body-sm">
                    {loading && (
                      <tr>
                        <td colSpan={6} className="px-space-md py-8 text-center text-on-surface-variant">
                          Đang tải...
                        </td>
                      </tr>
                    )}
                    {!loading && !list?.error && items.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-space-md py-8 text-center text-on-surface-variant">
                          {q || status ? 'Không có người nhận phù hợp bộ lọc.' : 'Chưa có khách nào nhận voucher của chiến dịch này.'}
                        </td>
                      </tr>
                    )}
                    {items.map((r) => (
                      <RecipientRow key={r.id} r={r} onLock={() => setModal({ kind: 'lock', r })} onUnlock={() => unlock(r)} onHistory={() => setModal({ kind: 'history', r })} />
                    ))}
                  </tbody>
                </table>
              </div>
              {meta && meta.total > 0 && (
                <div className="flex items-center justify-between px-space-lg py-3 text-body-sm text-on-surface-variant">
                  <span>
                    Hiển thị {(page - 1) * LIMIT + 1} - {Math.min(page * LIMIT, meta.total)} trên {fmtPoints(meta.total)} voucher phát hành
                  </span>
                  {totalPages > 1 && (
                    <span className="flex items-center gap-1">
                      <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="cursor-pointer rounded-lg px-2 py-1 disabled:opacity-40">
                        Trước
                      </button>
                      <span className="rounded-lg bg-primary-container px-2.5 py-1 text-on-primary">{page}</span>/{totalPages}
                      <button type="button" disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="cursor-pointer rounded-lg px-2 py-1 disabled:opacity-40">
                        Tiếp theo
                      </button>
                    </span>
                  )}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {modal?.kind === 'close' && c && <CloseModal c={c} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'rules' && c && <RulesModal c={c} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'lock' && <LockModal campaignId={campaignId} r={modal.r} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'history' && <HistoryModal r={modal.r} onClose={() => setModal(null)} />}
    </AdminLayout>
  )
}

function Kpi({ label, icon, tone, children }: { label: string; icon: string; tone: string; children: ReactNode }) {
  return (
    <div className="card-hover space-y-2 rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
      <p className="flex items-start justify-between gap-2 text-body-sm text-on-surface-variant">
        {label}
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tone}`}>
          <Icon name={icon} size={20} />
        </span>
      </p>
      {children}
    </div>
  )
}
const Bar = ({ value }: { value: number }) => (
  <div className="h-1.5 overflow-hidden rounded-full bg-surface-container-high">
    <div className="h-full bg-primary-container" style={{ width: `${Math.min(100, value)}%` }} />
  </div>
)

// TC-M28-13: biểu đồ lượt nhận theo khung giờ (SVG đường + vùng, nhãn trục x mỗi ô)
function ClaimChart({ c, onExport }: { c: CampaignOverview; onExport: () => void }) {
  const slots = c.chart.slots
  const max = Math.max(1, ...slots.map((s) => s.count))
  const W = 560
  const H = 180
  const pad = 28
  const x = (i: number) => pad + (slots.length <= 1 ? 0 : (i * (W - pad * 2)) / (slots.length - 1))
  const y = (v: number) => H - pad - (v / max) * (H - pad * 2)
  const line = slots.map((s, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(s.count).toFixed(1)}`).join(' ')
  const area = slots.length ? `${line} L${x(slots.length - 1).toFixed(1)},${H - pad} L${x(0).toFixed(1)},${H - pad} Z` : ''
  const labelEvery = Math.ceil(slots.length / 9)
  const total = slots.reduce((s, v) => s + v.count, 0)
  return (
    <section aria-label="Phân bổ lượt nhận theo khung giờ" className="space-y-3 rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm xl:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex flex-wrap items-center gap-2 text-headline-sm text-on-surface">
          Phân Bổ Lượt Nhận Theo Khung Giờ
          {c.chart.peak && c.chart.peak.count > 0 && (
            <span className="rounded-full bg-tertiary-fixed px-2 py-0.5 text-label-badge text-on-tertiary-fixed-variant">
              Peak: {c.chart.peak.slot} – {c.chart.peak.until}
            </span>
          )}
        </h2>
        <button type="button" onClick={onExport} className="flex cursor-pointer items-center gap-1 text-caption font-semibold text-tertiary-container hover:underline">
          <Icon name="file_download" size={16} /> Xuất dữ liệu log
        </button>
      </div>
      <p className="text-caption text-on-surface-variant">
        Số lượt khách nhận voucher theo {c.chart.stepMinutes === 30 ? 'từng 30 phút trong khung giờ vàng' : 'từng giờ trong ngày'} (giờ Việt Nam), cộng dồn toàn chiến dịch.
      </p>
      {total === 0 ? (
        <p className="rounded-xl bg-surface-container-low p-6 text-center text-body-sm text-on-surface-variant">Chưa có lượt nhận nào.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H + 8}`} role="img" aria-label={`Biểu đồ lượt nhận, cao nhất ${c.chart.peak?.count ?? 0} lượt lúc ${c.chart.peak?.slot ?? ''}`} className="h-auto w-full">
          <defs>
            <linearGradient id="claimArea" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--color-primary-container)" stopOpacity="0.35" />
              <stop offset="100%" stopColor="var(--color-primary-container)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={pad} x2={W - pad} y1={y(max * f)} y2={y(max * f)} stroke="var(--color-surface-container-high)" />
              <text x={4} y={y(max * f) + 4} fontSize="10" fill="var(--color-outline)">
                {Math.round(max * f)}
              </text>
            </g>
          ))}
          <path d={area} fill="url(#claimArea)" />
          <path d={line} fill="none" stroke="var(--color-primary-container)" strokeWidth="2.5" strokeLinejoin="round" />
          {slots.map((s, i) => (
            <g key={s.slot}>
              <circle cx={x(i)} cy={y(s.count)} r="3" fill="var(--color-primary-container)">
                <title>
                  {s.slot}: {s.count} lượt
                </title>
              </circle>
              {i % labelEvery === 0 && (
                <text x={x(i)} y={H - 6} fontSize="10" textAnchor="middle" fill="var(--color-outline)">
                  {s.slot}
                </text>
              )}
            </g>
          ))}
        </svg>
      )}
      {c.chart.outsideCount > 0 && <p className="text-caption text-on-surface-variant">{fmtPoints(c.chart.outsideCount)} lượt nhận ngoài khung giờ hiển thị (trước khi đổi khung giờ).</p>}
    </section>
  )
}

function Rules({ c, onEditRules }: { c: CampaignOverview; onEditRules: () => void }) {
  const v = c.voucher
  return (
    <section aria-label="Quy định và ràng buộc" className="flex flex-col gap-3 rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <h2 className="flex items-center justify-between text-headline-sm text-on-surface">
        Quy Định &amp; Ràng Buộc <Icon name="tune" size={22} className="text-secondary" />
      </h2>
      <RuleItem icon="verified_user" title="Giới hạn mỗi hội viên" text={`Tối đa ${String(c.maxClaimsPerCustomer).padStart(2, '0')} voucher / hội viên trong chiến dịch.`} />
      <RuleItem icon="sports_score" title="Khu vực áp dụng" text={v ? (v.applicableAreas.length ? v.applicableAreas.map((a) => AREA_LABEL[a] ?? a).join(', ') : 'Tất cả khu vực') : '—'} />
      <RuleItem icon="table_restaurant" title="Loại bàn áp dụng" text={v ? tableNote(v) : '—'} />
      <RuleItem
        icon="hourglass_bottom"
        title="Hiệu lực mã cá nhân"
        text={v ? `Hạn dùng ${v.validDurationDays} ngày kể từ khi khách nhận${c.claimMode === 'POINTS' ? ` (trừ ${fmtPoints(c.pointsRequired)} điểm)` : ''}. Đơn tối thiểu ${money(v.minInvoiceAmount)}.` : '—'}
      />
      {c.description && <RuleItem icon="description" title="Mô tả" text={c.description} />}
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-surface-container pt-3 text-caption text-on-surface-variant">
        <span>
          Người lập chiến dịch: <strong className="text-on-surface">{c.createdByName ? <Who id={c.createdById} name={c.createdByName} /> : '—'}</strong>
        </span>
        {c.status !== 'ENDED' && (
          <button type="button" onClick={onEditRules} className="cursor-pointer font-semibold text-primary hover:underline">
            Sửa quy chế
          </button>
        )}
      </div>
    </section>
  )
}
const RuleItem = ({ icon, title, text }: { icon: string; title: string; text: string }) => (
  <div className="flex gap-2 rounded-xl bg-surface-container-low p-3">
    <Icon name={icon} size={18} className="text-primary-container" />
    <div>
      <p className="text-body-sm-medium text-on-surface">{title}</p>
      <p className="text-caption text-on-surface-variant">{text}</p>
    </div>
  </div>
)

function RecipientRow({ r, onLock, onUnlock, onHistory }: { r: CampaignRecipient; onLock: () => void; onUnlock: () => void; onHistory: () => void }) {
  const st = ROW_STATUS[r.status] ?? ROW_STATUS.EXPIRED
  const c = r.customer
  const left = daysLeft(r.expiresAt)
  const iconBtn = 'flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg'
  return (
    <tr className="align-top hover:bg-surface-container-low/60">
      <td className="px-space-md py-3">
        <p className="flex flex-wrap items-center gap-1.5 font-semibold text-on-surface">
          {c?.fullName ?? '—'}
          {c && <span className="rounded bg-secondary-fixed px-1.5 py-0.5 text-label-badge text-on-secondary-fixed">{tierLabel(c.customerTier).toUpperCase()}</span>}
        </p>
        <p className="text-caption text-on-surface-variant">{c?.phone ? fmtPhone(c.phone) : '—'}</p>
      </td>
      <td className="px-space-md py-3">
        <code className={`rounded-lg bg-primary-fixed/60 px-2 py-1 font-mono text-caption font-semibold text-on-primary-fixed ${r.status === 'LOCKED' || r.status === 'CANCELLED' ? 'line-through opacity-60' : ''}`}>#{r.voucherCode}</code>
      </td>
      <td className="px-space-md py-3">
        <p className="text-on-surface">{fmtDateTime(r.issuedAt)}</p>
        <p className="flex items-center gap-1 text-caption text-on-surface-variant">
          <Icon name="smartphone" size={14} /> App KH ({r.claimMode === 'POINTS' ? `-${fmtPoints(r.pointsUsed)} điểm` : 'miễn phí'})
        </p>
      </td>
      <td className="px-space-md py-3 text-caption">
        {r.status === 'REDEEMED' ? (
          <span className="text-on-surface-variant">Đã tất toán xong</span>
        ) : r.status === 'AVAILABLE' || r.status === 'RESERVED' ? (
          <>
            <span className="rounded bg-primary-fixed px-2 py-0.5 font-semibold text-on-primary-fixed">Còn {left} ngày</span>
            <p className="mt-1 text-on-surface-variant">Hết hạn: {fmtDate(r.expiresAt)}</p>
          </>
        ) : r.lock ? (
          <>
            <span className="font-semibold text-error">{r.status === 'CANCELLED' ? 'Hủy vĩnh viễn' : 'Khóa tạm thời'}</span>
            <p className="text-on-surface-variant">
              Bởi {r.lock.byName ?? 'Boss'} ({fmtDate(r.lock.at).slice(0, 5)})
            </p>
          </>
        ) : (
          <span className="text-on-surface-variant">Hết hạn: {fmtDate(r.expiresAt)}</span>
        )}
      </td>
      <td className="px-space-md py-3">
        <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-caption font-semibold ${st.cls}`}>
          <Icon name={st.icon} size={14} /> {st.label}
        </span>
        {r.status === 'REDEEMED' && (
          <p className="mt-1 text-caption text-on-surface-variant" title="Chưa có module hóa đơn">
            HĐ: — {r.usedAt && `• ${fmtDateTime(r.usedAt)}`}
          </p>
        )}
        {r.lock && (
          <p className="mt-1 text-caption text-error">
            Lý do: {r.lock.reasonLabel}
            {r.lock.note && ` – ${r.lock.note}`}
            {r.lock.refundedPoints > 0 && ` • Đã hoàn ${fmtPoints(r.lock.refundedPoints)} điểm`}
          </p>
        )}
      </td>
      <td className="px-space-md py-3">
        <div className="flex justify-end gap-1">
          {r.lockHistory.length > 0 && (
            <button type="button" onClick={onHistory} aria-label={`Lịch sử khóa ${r.voucherCode}`} title="Lịch sử khóa" className={`${iconBtn} text-on-surface-variant hover:bg-surface-container`}>
              <Icon name="history" size={18} />
            </button>
          )}
          {r.canUnlock && (
            <button type="button" onClick={onUnlock} aria-label={`Mở khóa lại cho khách ${r.voucherCode}`} title="Mở khóa lại cho khách" className={`${iconBtn} text-primary hover:bg-primary-fixed/40`}>
              <Icon name="lock_open" size={18} />
            </button>
          )}
          {r.canLock && (
            <button type="button" onClick={onLock} aria-label={`Khóa / hủy ${r.voucherCode}`} title="Khóa / hủy voucher" className={`${iconBtn} text-error hover:bg-error-container/60`}>
              <Icon name="cancel" size={18} />
            </button>
          )}
        </div>
      </td>
    </tr>
  )
}

function CloseModal({ c, onClose, onDone }: { c: CampaignOverview; onClose: () => void; onDone: (msg: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      onDone((await closeCampaign(c.id)).message)
    } catch (err) {
      setBusy(false)
      setBanner(genericError(err))
    }
  }
  return (
    <Modal
      title="Đóng chiến dịch ngay"
      icon="block"
      iconCls="bg-error-container text-error"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm-medium text-on-error disabled:opacity-60">
            {busy ? 'Đang đóng...' : 'Xác nhận đóng chiến dịch'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="text-body-sm text-on-surface">
        Đóng chiến dịch <strong>{c.code}</strong> ngay bây giờ? Khách sẽ không nhận thêm được voucher. <strong>{fmtPoints(c.kpis.remainingQuantity)} voucher chưa phát hành sẽ bị thu hồi.</strong> Voucher khách đã nhận vẫn dùng bình thường.
      </p>
    </Modal>
  )
}

function RulesModal({ c, onClose, onDone }: { c: CampaignOverview; onClose: () => void; onDone: (msg: string) => void }) {
  const [desc, setDesc] = useState(c.description)
  const [maxClaims, setMaxClaims] = useState(String(c.maxClaimsPerCustomer))
  const [total, setTotal] = useState(String(c.kpis.totalQuantity))
  const [errors, setErrors] = useState<{ total?: string; maxClaims?: string }>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const errs: typeof errors = {}
    const t = Number(total)
    const m = Number(maxClaims)
    if (!/^\d+$/.test(total) || t < 1) errs.total = 'Tổng số lượng phải lớn hơn 0'
    else if (t < c.kpis.claimedQuantity) errs.total = `Tổng số lượng không được nhỏ hơn số đã phát (${fmtPoints(c.kpis.claimedQuantity)})`
    if (!/^\d+$/.test(maxClaims) || m < 1 || m > 100) errs.maxClaims = 'Hạn mức mỗi hội viên từ 1 đến 100'
    setErrors(errs)
    setBanner(null)
    if (Object.keys(errs).length) return
    setBusy(true)
    try {
      await updateCampaignRules(c.id, { description: desc.trim(), maxClaimsPerCustomer: m, totalQuantity: t })
      onDone('Đã cập nhật quy chế chiến dịch.')
    } catch (err) {
      setBusy(false)
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.details[0]?.field === 'body.totalQuantity') return setErrors({ total: String(err.details[0].message) })
      setBanner(genericError(err))
    }
  }
  return (
    <Modal
      title="Sửa quy chế chiến dịch"
      subtitle={c.code ?? c.name}
      icon="tune"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Lưu quy chế'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="rules-total" className="text-body-sm-medium text-on-surface">
            Tổng số lượng voucher
          </label>
          <input id="rules-total" inputMode="numeric" value={total} onChange={(e) => setTotal(e.target.value.replace(/[^\d]/g, ''))} aria-invalid={errors.total ? true : undefined} aria-describedby={errors.total ? 'rules-total-err' : undefined} className={`mt-1 ${inputCls(!!errors.total)}`} />
          <FieldError id="rules-total-err" msg={errors.total} />
          <p className="mt-1 text-caption text-on-surface-variant">Đã phát {fmtPoints(c.kpis.claimedQuantity)}</p>
        </div>
        <div>
          <label htmlFor="rules-max" className="text-body-sm-medium text-on-surface">
            Hạn mức mỗi hội viên
          </label>
          <input id="rules-max" inputMode="numeric" value={maxClaims} onChange={(e) => setMaxClaims(e.target.value.replace(/[^\d]/g, ''))} aria-invalid={errors.maxClaims ? true : undefined} aria-describedby={errors.maxClaims ? 'rules-max-err' : undefined} className={`mt-1 ${inputCls(!!errors.maxClaims)}`} />
          <FieldError id="rules-max-err" msg={errors.maxClaims} />
        </div>
      </div>
      <div>
        <label htmlFor="rules-desc" className="text-body-sm-medium text-on-surface">
          Mô tả / quy chế
        </label>
        <textarea id="rules-desc" rows={3} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} className={`mt-1 ${inputCls()}`} />
      </div>
    </Modal>
  )
}

function LockModal({ campaignId, r, onClose, onDone }: { campaignId: string; r: CampaignRecipient; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState<'' | LockReason>('')
  const [note, setNote] = useState('')
  const [refund, setRefund] = useState(r.pointsUsed > 0)
  const [errors, setErrors] = useState<{ reason?: string; note?: string }>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [idemKey] = useState(() => crypto.randomUUID())
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const errs: typeof errors = {}
    if (!reason) errs.reason = 'Chọn lý do khóa / hủy'
    if (reason === 'OTHER' && note.trim().length < 5) errs.note = 'Lý do khác: nhập ghi chú tối thiểu 5 ký tự'
    setErrors(errs)
    setBanner(null)
    if (Object.keys(errs).length || !reason) return
    setBusy(true)
    try {
      onDone((await lockCampaignVoucher(campaignId, r.id, { reasonType: reason, note: note.trim(), refundPoints: refund }, idemKey)).message)
    } catch (err) {
      setBusy(false)
      const reasonCode = err instanceof ApiError ? (err.details[0] as { reason?: string } | undefined)?.reason : undefined
      setBanner(reasonCode === 'ALREADY_USED' ? 'Voucher đã được sử dụng, không thể khóa.' : genericError(err))
    }
  }
  return (
    <Modal
      title="Xác Nhận Khóa / Hủy Voucher"
      icon="gavel"
      iconCls="bg-error-container text-error"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="flex cursor-pointer items-center gap-1 rounded-lg bg-error px-4 py-2 text-body-sm-medium text-on-error disabled:opacity-60">
            <Icon name="lock" size={16} /> {busy ? 'Đang khóa...' : 'Thực hiện Khóa Voucher'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <div className="grid grid-cols-2 gap-3 rounded-xl bg-surface-container-low p-3 text-body-sm">
        <div>
          <p className="text-caption text-on-surface-variant">Mã voucher:</p>
          <p className="font-mono font-semibold">#{r.voucherCode}</p>
        </div>
        <div>
          <p className="text-caption text-on-surface-variant">Hội viên sở hữu:</p>
          <p className="font-semibold">{r.customer?.fullName ?? '—'}</p>
        </div>
      </div>
      <div>
        <label htmlFor="lock-reason" className="flex justify-between text-body-sm-medium text-on-surface">
          Lý do khóa / hủy bỏ (Bắt buộc) <span className="text-caption text-error">* Bắt buộc nhập</span>
        </label>
        <select
          id="lock-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value as '' | LockReason)}
          aria-invalid={errors.reason ? true : undefined}
          aria-describedby={errors.reason ? 'lock-reason-err' : undefined}
          className={`mt-1 cursor-pointer ${inputCls(!!errors.reason)}`}
        >
          <option value="">-- Chọn lý do --</option>
          {REASONS.map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
        </select>
        <FieldError id="lock-reason-err" msg={errors.reason} />
      </div>
      <div>
        <label htmlFor="lock-note" className="text-body-sm-medium text-on-surface">
          Ghi chú chi tiết cho kiểm toán
        </label>
        <textarea
          id="lock-note"
          rows={3}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Nhập chi tiết bằng chứng hoặc nội dung giải trình..."
          aria-invalid={errors.note ? true : undefined}
          aria-describedby={errors.note ? 'lock-note-err' : undefined}
          className={`mt-1 ${inputCls(!!errors.note)}`}
        />
        <FieldError id="lock-note-err" msg={errors.note} />
      </div>
      {r.pointsUsed > 0 ? (
        <label className="flex cursor-pointer items-start gap-2 rounded-xl bg-secondary-fixed/40 p-3 text-body-sm text-on-secondary-fixed">
          <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} className="mt-0.5 accent-primary-container" />
          <span>
            Tự động hoàn trả <strong>{fmtPoints(r.pointsUsed)} điểm thưởng</strong> vào ví hội viên ngay sau khi khóa (voucher bị hủy vĩnh viễn, không mở khóa lại được).
          </span>
        </label>
      ) : (
        <p className="rounded-xl bg-surface-container-low p-3 text-caption text-on-surface-variant">Voucher nhận miễn phí, không có điểm để hoàn. Voucher bị khóa có thể mở khóa lại sau.</p>
      )}
    </Modal>
  )
}

function HistoryModal({ r, onClose }: { r: CampaignRecipient; onClose: () => void }) {
  return (
    <Modal
      title="Lịch sử khóa voucher"
      subtitle={`#${r.voucherCode} – ${r.customer?.fullName ?? ''}`}
      icon="history"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onClose()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <ol aria-label="Lịch sử khóa" className="space-y-2">
        {r.lockHistory.map((h, i) => (
          <li key={i} className="rounded-xl bg-surface-container-low p-3 text-body-sm">
            <p className="font-semibold text-on-surface">
              {h.action === 'LOCK' ? (h.refundedPoints > 0 ? 'Khóa & hoàn điểm' : 'Khóa') : 'Mở khóa'} – Bởi {h.byName ?? 'Boss'} ({fmtDateTime(h.at)})
            </p>
            {h.action === 'LOCK' && (
              <p className="text-caption text-on-surface-variant">
                Lý do: {h.reasonLabel}
                {h.note && ` – ${h.note}`}
                {h.refundedPoints > 0 && ` • Hoàn ${fmtPoints(h.refundedPoints)} điểm`}
              </p>
            )}
          </li>
        ))}
      </ol>
    </Modal>
  )
}
