import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { addCampaignBudget, cloneCampaign, exportManagedCampaigns, listManagedCampaigns } from '../../api/campaigns'
import type { ManageListMeta, ManageQuery, ManageTab, ManagedCampaign, ManagedStatus } from '../../api/campaigns'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtPoints } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'
import { weekdaysText } from './campaignFormat'

// Màn M26 "Danh sách chiến dịch ưu đãi" (Stitch 9cde96c74362460dbc89e28bc4439c96), UC-40/41/42/51/59, quyền campaign.manage.
// - Trạng thái tính theo giờ server: Sắp mở → Đang mở → Hết lượt / Đã kết thúc tự chuyển (TC-M26-02).
// - "Chỉnh sửa" chỉ với Sắp mở (và bản nháp) → mở wizard M27; "Tăng ngân sách" với Đang mở / Hết lượt;
//   "Nhân bản" với Đã kết thúc → bản nháp mới mở trong wizard (TC-M26-05/06/08).
// - "Chi tiết" / "Báo cáo" → màn M28 chi tiết chiến dịch.
// - Bỏ so với Stitch (không có dữ liệu): ảnh banner, avatar khách đã nhận, % so với tuần trước, "đăng ký nhận thông báo sớm".

const SEARCH_DEBOUNCE_MS = 300
const LIMIT = 6
const TABS: { value: ManageTab; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'ACTIVE', label: 'Đang mở' },
  { value: 'UPCOMING', label: 'Sắp mở' },
  { value: 'SOLD_OUT', label: 'Hết lượt' },
  { value: 'ENDED', label: 'Đã kết thúc' },
  { value: 'PAUSED', label: 'Tạm dừng' },
  { value: 'DRAFT', label: 'Nháp' },
]
const STATUS_META: Record<ManagedStatus, { label: string; icon: string; badge: string; band: string }> = {
  ACTIVE: { label: 'ĐANG MỞ', icon: 'play_circle', badge: 'bg-primary-fixed text-on-primary-fixed', band: 'from-primary-container to-surface-tint' },
  UPCOMING: { label: 'SẮP MỞ', icon: 'timer', badge: 'bg-secondary-fixed text-on-secondary-fixed', band: 'from-secondary to-secondary-container' },
  SOLD_OUT: { label: 'HẾT LƯỢT', icon: 'block', badge: 'bg-error-container text-error', band: 'from-inverse-surface to-error' },
  ENDED: { label: 'ĐÃ KẾT THÚC', icon: 'event_busy', badge: 'bg-surface-container-high text-on-surface-variant', band: 'from-outline to-inverse-surface' },
  DRAFT: { label: 'NHÁP', icon: 'edit_note', badge: 'bg-surface-container-high text-tertiary', band: 'from-tertiary-container to-tertiary' },
  PAUSED: { label: 'TẠM DỪNG', icon: 'pause_circle', badge: 'bg-secondary-fixed text-on-secondary-fixed', band: 'from-outline to-secondary' },
  CANCELLED: { label: 'ĐÃ HUỶ', icon: 'cancel', badge: 'bg-surface-container-high text-on-surface-variant', band: 'from-outline to-inverse-surface' },
}

const money = (n: number) => `${fmtPoints(n)}đ`
const pct = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`)
function scheduleText(c: ManagedCampaign) {
  const range = c.claimStartAt ? `${fmtDate(c.claimStartAt)} – ${c.noEndDate ? 'Không thời hạn' : c.claimEndAt ? fmtDate(c.claimEndAt) : '?'}` : 'Chưa đặt thời gian'
  if (!c.flashDrop.enabled) return range
  return `${c.flashDrop.openTime} – ${c.flashDrop.closeTime} (${weekdaysText(c.flashDrop.weekdays)}) • ${range}`
}
const voucherText = (c: ManagedCampaign) =>
  c.voucher ? `${c.voucher.discountType === 'PERCENT' ? `Giảm ${c.voucher.discountValue}%` : `Giảm ${money(c.voucher.discountValue)}`} • ${c.voucher.name}` : 'Chưa chọn mẫu voucher'

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  onOpenWizard?: (campaignId?: string) => void
  onOpenDetail?: (campaignId: string) => void
  notice?: string | null // thông báo mang về từ wizard (vd vừa công bố)
}
type ListResult = { key: string; items: ManagedCampaign[]; meta: ManageListMeta | null; error: string | null }

export default function CampaignList({ user, onLogout, onNavigate = () => {}, onOpenWizard = () => {}, onOpenDetail = () => {}, notice = null }: Props) {
  const [tab, setTab] = useState<ManageTab>('all')
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [claimMode, setClaimMode] = useState<'' | 'FREE' | 'POINTS'>('')
  const [month, setMonth] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<ListResult | null>(null)
  const [budgetFor, setBudgetFor] = useState<ManagedCampaign | null>(null)
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(() => (notice ? { msg: notice } : null))

  const filters: Omit<ManageQuery, 'page' | 'limit'> = { tab, q: q || undefined, claimMode: claimMode || undefined, month: month || undefined }
  const key = JSON.stringify([{ ...filters, page, limit: LIMIT }, reload])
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
    const t = setTimeout(() => {
      setQ(searchText.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [searchText])

  useEffect(() => {
    const ctrl = new AbortController()
    const [query] = JSON.parse(key) as [ManageQuery]
    listManagedCampaigns(query, ctrl.signal)
      .then(({ items, meta: m }) => setList({ key, items, meta: m, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setList((prev) => ({ key, items: [], meta: prev?.meta ?? null, error: genericError(err, 'Bạn chưa được cấp quyền quản lý chiến dịch (campaign.manage).') }))
      })
    return () => ctrl.abort()
  }, [key])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  function logout() {
    clearTokens()
    onLogout()
  }
  const reset = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v)
    setPage(1)
  }
  async function exportReport() {
    try {
      const { blob, filename } = await exportManagedCampaigns(filters)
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
  async function clone(c: ManagedCampaign) {
    try {
      const copy = await cloneCampaign(c.id)
      onOpenWizard(copy.id)
    } catch (err) {
      if (!handleAuth.current(err)) setToast({ msg: genericError(err), error: true })
    }
  }

  const items = loading ? [] : (list?.items ?? [])
  const error = loading ? null : (list?.error ?? null)
  const totalPages = meta ? Math.max(1, Math.ceil(meta.total / LIMIT)) : 1
  const k = meta?.kpis

  return (
    <AdminLayout page="campaigns" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        {/* Tiêu đề */}
        <div className="flex flex-col justify-between gap-space-md xl:flex-row xl:items-end">
          <div>
            <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
              <span>Loyalty &amp; Ưu đãi</span>
              <Icon name="chevron_right" size={14} />
              <span>Voucher &amp; Chiến dịch</span>
              <Icon name="chevron_right" size={14} />
              <span className="text-label-badge text-primary">Danh sách chiến dịch</span>
            </nav>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-headline-xl tracking-tight text-primary">Chiến Dịch Phát Hành Voucher &amp; Săn Ưu Đãi</h1>
              {meta && <span className="rounded-full bg-surface-container-high px-3 py-1 text-label-badge text-tertiary">{meta.counts.all} Chiến Dịch</span>}
            </div>
            <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">Thiết lập các khung giờ săn quà, phân phối voucher qua điểm thưởng tích lũy và điều hướng khách hàng giờ thấp điểm.</p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <button type="button" onClick={() => onNavigate('voucherTemplates')} className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface-container-lowest px-4 py-2.5 text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container-low">
              <Icon name="confirmation_number" size={18} /> Quản lý mẫu voucher
            </button>
            <button type="button" onClick={exportReport} className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface-container-lowest px-4 py-2.5 text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container-low">
              <Icon name="file_download" size={18} /> Xuất báo cáo hiệu quả
            </button>
            <button type="button" onClick={() => onOpenWizard()} className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm-medium text-on-primary shadow-md">
              <Icon name="add_circle" size={18} /> Tạo chiến dịch mới (Wizard)
            </button>
          </div>
        </div>

        {/* KPI */}
        <section aria-label="Chỉ số chiến dịch" className="stagger grid grid-cols-1 gap-space-md sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Chiến dịch đang mở" icon="play_circle" tone="bg-primary-fixed text-on-primary-fixed" value={k ? fmtPoints(k.activeCount) : '—'} unit="chiến dịch" />
          <Kpi label="Sắp diễn ra" icon="alarm_on" tone="bg-secondary-fixed text-on-secondary-fixed" value={k ? fmtPoints(k.upcomingCount) : '—'} unit="chiến dịch" note="Sẵn sàng tự động kích hoạt" />
          <Kpi label="Lượt nhận hôm nay" icon="confirmation_number" tone="bg-surface-container-high text-tertiary" value={k ? fmtPoints(k.claimsToday) : '—'} unit="lượt nhận" />
          <Kpi label="Tỷ lệ sử dụng (Burn Rate)" icon="insights" tone="bg-tertiary-fixed text-on-tertiary-fixed-variant" value={k ? pct(k.burnRate) : '—'} note="Voucher đã dùng tại quầy / đã phát" />
        </section>

        {/* Bộ lọc */}
        <section aria-label="Bộ lọc" className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm">
          <div role="tablist" aria-label="Trạng thái" className="flex flex-wrap gap-1 rounded-xl bg-surface-container-low p-1">
            {TABS.map((t) => (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={tab === t.value}
                onClick={() => reset(setTab)(t.value)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-body-sm-medium ${tab === t.value ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
              >
                {t.label}{' '}
                <span className={`rounded-full px-1.5 text-label-badge ${t.value === 'ACTIVE' ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-surface-container-high'}`}>{meta?.counts[t.value] ?? 0}</span>
              </button>
            ))}
          </div>
          <label className="relative block min-w-56 flex-1">
            <span className="sr-only">Tìm chiến dịch</span>
            <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
            <input
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Tìm theo tên, mã chiến dịch..."
              className="w-full rounded-lg bg-surface-container-low py-2 pr-3 pl-9 text-body-sm focus:ring-1 focus:ring-primary-container focus:outline-none"
            />
          </label>
          <label className="rounded-lg bg-surface-container-low px-3 py-2">
            <span className="sr-only">Loại phát hành</span>
            <select value={claimMode} onChange={(e) => reset(setClaimMode)(e.target.value as '' | 'FREE' | 'POINTS')} className="cursor-pointer bg-transparent text-body-sm focus:outline-none">
              <option value="">Tất cả loại phát hành</option>
              <option value="POINTS">Đổi bằng điểm thưởng</option>
              <option value="FREE">Nhận miễn phí (FREE)</option>
            </select>
          </label>
          <label className="flex items-center gap-1 rounded-lg bg-surface-container-low px-3 py-1.5">
            <span className="sr-only">Lọc theo tháng</span>
            <input type="month" value={month} onChange={(e) => reset(setMonth)(e.target.value)} className="bg-transparent text-body-sm focus:outline-none" />
            {month && (
              <button type="button" aria-label="Bỏ lọc tháng" onClick={() => reset(setMonth)('')} className="cursor-pointer text-outline">
                <Icon name="close" size={16} />
              </button>
            )}
          </label>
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
            {q || claimMode || month || tab !== 'all' ? 'Không có chiến dịch phù hợp bộ lọc.' : 'Chưa có chiến dịch nào. Bấm "Tạo chiến dịch mới (Wizard)" để bắt đầu.'}
          </div>
        )}

        <div className="grid grid-cols-1 gap-space-lg md:grid-cols-2 xl:grid-cols-3">
          {items.map((c) => (
            <CampaignCard key={c.id} c={c} onEdit={() => onOpenWizard(c.id)} onBudget={() => setBudgetFor(c)} onClone={() => clone(c)} onDetail={() => onOpenDetail(c.id)} />
          ))}
        </div>

        {meta && meta.total > 0 && (
          <div className="flex items-center justify-between rounded-2xl bg-surface-container-lowest px-space-md py-3 text-body-sm text-on-surface-variant shadow-sm">
            <span>
              Hiển thị {(page - 1) * LIMIT + 1} - {Math.min(page * LIMIT, meta.total)} trong tổng số {meta.total} chiến dịch
            </span>
            {totalPages > 1 && (
              <span className="flex items-center gap-1">
                <button type="button" aria-label="Trang trước" disabled={page <= 1} onClick={() => setPage(page - 1)} className="cursor-pointer rounded-lg p-1 disabled:opacity-40">
                  <Icon name="chevron_left" size={18} />
                </button>
                <span className="rounded-lg bg-primary-container px-2.5 py-1 text-on-primary">{page}</span>/{totalPages}
                <button type="button" aria-label="Trang sau" disabled={page >= totalPages} onClick={() => setPage(page + 1)} className="cursor-pointer rounded-lg p-1 disabled:opacity-40">
                  <Icon name="chevron_right" size={18} />
                </button>
              </span>
            )}
          </div>
        )}
      </div>
      {budgetFor && (
        <BudgetModal
          c={budgetFor}
          onClose={() => setBudgetFor(null)}
          onDone={(c, added) => {
            setBudgetFor(null)
            setToast({ msg: `Đã tăng thêm ${fmtPoints(added)} voucher cho "${c.name}". Tổng phát hành: ${fmtPoints(c.stats.totalQuantity)}.` })
            setReload((r) => r + 1)
          }}
        />
      )}
    </AdminLayout>
  )
}

function Kpi({ label, icon, tone, value, unit, note }: { label: string; icon: string; tone: string; value: string; unit?: string; note?: string }) {
  return (
    <div className="card-hover rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
      <p className="flex items-start justify-between gap-2 text-body-sm text-on-surface-variant">
        {label}
        <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${tone}`}>
          <Icon name={icon} size={20} />
        </span>
      </p>
      <p className="mt-1">
        <span className="text-kpi-number text-on-surface">{value}</span> {unit && <span className="text-caption text-on-surface-variant">{unit}</span>}
      </p>
      {note && <p className="mt-1 text-caption text-on-surface-variant">{note}</p>}
    </div>
  )
}

function CampaignCard({ c, onEdit, onBudget, onClone, onDetail }: { c: ManagedCampaign; onEdit: () => void; onBudget: () => void; onClone: () => void; onDetail: () => void }) {
  const st = STATUS_META[c.status]
  const s = c.stats
  const full = c.status === 'SOLD_OUT'
  const done = c.status === 'ENDED'
  const btn = 'flex cursor-pointer items-center gap-1 rounded-lg px-3 py-2 text-body-sm-medium'
  return (
    <article aria-label={`Chiến dịch ${c.name}`} className="flex flex-col overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm">
      <div className={`relative flex h-24 items-start justify-between bg-gradient-to-br p-3 ${st.band}`}>
        <span className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-label-badge ${st.badge}`}>
          <Icon name={st.icon} size={14} /> {st.label}
        </span>
        <span className={`rounded-full px-2.5 py-1 text-label-badge ${c.claimMode === 'POINTS' ? 'bg-secondary-container text-on-secondary-container' : 'bg-white text-red-800'}`}>
          {c.claimMode === 'POINTS' ? `Đổi ${fmtPoints(c.pointsRequired)} Điểm` : 'Miễn Phí (FREE)'}
        </span>
        <Icon name="sports_score" size={56} className="absolute right-3 bottom-1 text-white/15" />
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <p className="flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
          <span className="font-mono">Mã: {c.code ?? '—'}</span>
          <span>• Tối đa {c.maxClaimsPerCustomer} voucher/hội viên</span>
        </p>
        <h2 className="text-body-semibold text-on-surface uppercase">{c.name}</h2>
        <div className="flex items-start gap-2 rounded-xl bg-surface-container-low p-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-fixed text-on-primary-fixed">
            <Icon name="local_activity" size={18} />
          </span>
          <div className="min-w-0 text-caption">
            <p className="text-body-sm-medium text-on-surface">{voucherText(c)}</p>
            {c.voucher && <p className="text-on-surface-variant">Mẫu voucher: {c.voucher.codePrefix ?? c.voucher.name}</p>}
          </div>
        </div>
        <p className="flex items-start gap-1.5 text-caption text-on-surface-variant">
          <Icon name="schedule" size={16} /> {scheduleText(c)}
        </p>
        {c.status === 'DRAFT' || c.status === 'UPCOMING' ? (
          <p className="text-caption text-on-surface-variant">
            Hạn mức dự kiến: <strong className="text-on-surface">{fmtPoints(c.totalQuantity ?? 0)}</strong> suất
            {c.status === 'UPCOMING' && c.claimStartAt && <span className="ml-2 font-semibold text-secondary">Tự động mở {fmtDate(c.claimStartAt)}</span>}
          </p>
        ) : (
          <div className="space-y-2 text-caption text-on-surface-variant">
            <div>
              <p className="flex justify-between">
                <span>
                  Đã phát: <strong className="text-on-surface">{fmtPoints(s.claimedQuantity)}</strong> / {fmtPoints(s.totalQuantity)} voucher
                </span>
                <span className={`font-semibold ${full ? 'text-error' : 'text-primary'}`}>{full ? '100% Đầy' : done ? `Hoàn thành ${pct(s.claimRate)}` : pct(s.claimRate)}</span>
              </p>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-container-high" role="progressbar" aria-label="Tỷ lệ đã phát" aria-valuenow={s.claimRate ?? 0} aria-valuemin={0} aria-valuemax={100}>
                <div className={`h-full ${full ? 'bg-error' : done ? 'bg-outline' : 'bg-primary-container'}`} style={{ width: `${Math.min(100, s.claimRate ?? 0)}%` }} />
              </div>
            </div>
            <p className="flex justify-between">
              <span>
                Đã sử dụng tại quầy: <strong className="text-on-surface">{fmtPoints(s.redeemedCount)}</strong> lượt
              </span>
              <span className="font-semibold text-primary">{pct(s.burnRate)} Burn Rate</span>
            </p>
          </div>
        )}
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-surface-container pt-3">
          <span className="text-caption text-on-surface-variant">{s.customerCount > 0 ? `${fmtPoints(s.customerCount)} khách đã nhận` : ''}</span>
          <span className="flex flex-wrap gap-2">
            {c.status === 'DRAFT' && (
              <button type="button" onClick={onEdit} aria-label={`Tiếp tục soạn ${c.name}`} className={`${btn} bg-primary-container text-on-primary`}>
                <Icon name="edit_note" size={18} /> Tiếp tục soạn
              </button>
            )}
            {c.status === 'UPCOMING' && (
              <button type="button" onClick={onEdit} aria-label={`Chỉnh sửa ${c.name}`} className={`${btn} bg-surface-container-high text-on-surface`}>
                <Icon name="edit" size={18} /> Chỉnh sửa
              </button>
            )}
            {c.canAddBudget && (
              <button type="button" onClick={onBudget} aria-label={`Tăng thêm ngân sách ${c.name}`} className={`${btn} text-primary hover:bg-primary-fixed/40`}>
                <Icon name="add_circle" size={18} /> Tăng thêm ngân sách voucher
              </button>
            )}
            {c.status === 'ENDED' && (
              <button type="button" onClick={onClone} aria-label={`Nhân bản ${c.name}`} className={`${btn} text-primary hover:bg-primary-fixed/40`}>
                <Icon name="content_copy" size={18} /> Nhân bản chiến dịch này
              </button>
            )}
            {c.status !== 'DRAFT' && (
              <button type="button" onClick={onDetail} aria-label={`${c.status === 'ENDED' ? 'Báo cáo' : 'Chi tiết'} ${c.name}`} className={`${btn} bg-surface-container-low text-on-surface hover:bg-surface-container-high`}>
                {c.status === 'ENDED' ? 'Báo cáo' : 'Chi tiết'}
              </button>
            )}
          </span>
        </div>
      </div>
    </article>
  )
}

function BudgetModal({ c, onClose, onDone }: { c: ManagedCampaign; onClose: () => void; onDone: (c: ManagedCampaign, added: number) => void }) {
  const [qty, setQty] = useState('')
  const [fieldErr, setFieldErr] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [idemKey] = useState(() => crypto.randomUUID())
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const n = Number(qty)
    if (!/^\d+$/.test(qty) || n <= 0) {
      setFieldErr('Nhập số lượng tăng thêm lớn hơn 0')
      return
    }
    setFieldErr(null)
    setBanner(null)
    setBusy(true)
    try {
      onDone(await addCampaignBudget(c.id, n, idemKey), n)
    } catch (err) {
      setBusy(false)
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.details[0]) return setFieldErr(String(err.details[0].message))
      setBanner(genericError(err))
    }
  }
  return (
    <Modal
      title="Tăng thêm ngân sách voucher"
      subtitle={c.name}
      icon="add_circle"
      iconCls="bg-primary-fixed text-on-primary-fixed"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Xác nhận tăng'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="rounded-xl bg-surface-container-low p-3 text-body-sm">
        Đã phát <strong>{fmtPoints(c.stats.claimedQuantity)}</strong> / {fmtPoints(c.stats.totalQuantity)} voucher.
      </p>
      <div>
        <label htmlFor="budget-qty" className="text-body-sm-medium text-on-surface">
          Số lượng voucher tăng thêm *
        </label>
        <input
          id="budget-qty"
          inputMode="numeric"
          value={qty}
          onChange={(e) => setQty(e.target.value.replace(/[^\d-]/g, ''))}
          aria-invalid={fieldErr ? true : undefined}
          aria-describedby={fieldErr ? 'budget-qty-err' : undefined}
          className={`mt-1 ${inputCls(!!fieldErr)}`}
        />
        <FieldError id="budget-qty-err" msg={fieldErr ?? undefined} />
        <p className="mt-1 text-caption text-on-surface-variant">Chiến dịch hết lượt sẽ tự mở lại nếu còn trong thời gian.</p>
      </div>
    </Modal>
  )
}
