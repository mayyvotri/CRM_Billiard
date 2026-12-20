import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent, ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import {
  cancelRedemption,
  createReward,
  deleteReward,
  exportAdminRedemptions,
  findRedemptionByCode,
  listAdminRedemptions,
  listManagedRewards,
  restockReward,
  setRewardVisibility,
  updateReward,
  uploadRewardImage,
  verifyRedemption,
  fmtRedeemLimit,
} from '../../api/rewards'
import type { AdminRedemption, AdminRedemptionMeta, AdminRedemptionQuery, AdminRedemptionStatus, LimitPeriod, ManagedReward, ManagedRewardMeta, RewardCategory, RewardManageQuery, StockStatus } from '../../api/rewards'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtDateTime, fmtPhone, fmtPoints, fmtTime, tierLabel, vnDateKey } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn M29 "Quản lý danh mục quà tặng & đổi thưởng" (Stitch e3062a408b24459eb49dcebc2a5e2f74), UC-33..UC-38, UC-57, UC-59, UC-66.
// - Boss: danh mục quà (tạo / sửa / ẩn-hiện / nhập kho / xóa), KPI, hủy & hoàn điểm. Staff: chỉ tab lượt đổi + trao quà (reward.verify).
// - Ảnh quà: JPG / PNG / WEBP ≤ 3MB, tải lên Cloudinary qua backend (kiểm tra cả ở client).
// - "Quét QR nhận quà": ô nhập mã RED (máy quét mã vạch gõ thẳng vào ô).
// - Bỏ so với Stitch (không có dữ liệu): "+2 mới tuần này", "+18.5%" so với tháng trước, bộ lọc nâng cao.

const SEARCH_DEBOUNCE_MS = 300
const LIMIT = 9
const RED_LIMIT = 10
const IMAGE_MAX = 3 * 1024 * 1024
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const CATEGORY_META: Record<RewardCategory, { label: string; icon: string }> = {
  TABLE_TIME: { label: 'Giờ chơi Bida', icon: 'sports_esports' },
  DRINK: { label: 'Đồ uống & F&B', icon: 'local_bar' },
  ACCESSORY: { label: 'Phụ kiện cơ thủ', icon: 'pan_tool' },
  CASH_VOUCHER: { label: 'Voucher tiền mặt', icon: 'confirmation_number' },
  OTHER: { label: 'Khác', icon: 'redeem' },
}
const CATEGORIES = Object.keys(CATEGORY_META) as RewardCategory[]
const STOCKS: { value: '' | StockStatus; label: string }[] = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'VISIBLE', label: 'Đang hiển thị' },
  { value: 'LOW_STOCK', label: 'Sắp hết hàng' },
  { value: 'OUT_OF_STOCK', label: 'Hết hàng' },
  { value: 'HIDDEN', label: 'Đang tạm ẩn' },
]
const RED_FILTERS: { value: '' | AdminRedemptionStatus; label: string }[] = [
  { value: '', label: 'Tất cả lượt đổi' },
  { value: 'PENDING', label: 'Chờ nhận tại quầy' },
  { value: 'COMPLETED', label: 'Đã trao cho khách' },
  { value: 'CANCELLED', label: 'Đã hủy' },
  { value: 'EXPIRED', label: 'Hết hạn' },
]

const money = (n: number) => `${fmtPoints(n)} đ`
const shortMoney = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}M đ` : money(n))
function whenText(iso: string) {
  const key = vnDateKey(iso)
  const today = vnDateKey(new Date())
  const yesterday = vnDateKey(new Date(Date.now() - 86_400_000))
  return key === today ? `Hôm nay, ${fmtTime(iso)}` : key === yesterday ? `Hôm qua, ${fmtTime(iso)}` : fmtDateTime(iso)
}
function leftText(iso: string) {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return 'Đã quá hạn nhận'
  const h = Math.floor(ms / 3_600_000)
  if (h >= 24) return `Còn ${Math.ceil(ms / 86_400_000)} ngày`
  return `Còn ${Math.max(1, h)} giờ (Hết hạn ${vnDateKey(iso) === vnDateKey(new Date()) ? 'hôm nay' : 'ngày mai'})`
}
function statusBadge(r: AdminRedemption) {
  if (r.status === 'PENDING') return { label: 'Chờ nhận tại quầy', cls: 'bg-secondary-fixed text-on-secondary-fixed' }
  if (r.status === 'COMPLETED') return { label: 'Đã trao cho khách', cls: 'bg-primary-fixed text-on-primary-fixed' }
  if (r.status === 'CANCELLED') return { label: r.refundedPoints ? 'Đã hủy (Đã hoàn điểm)' : 'Đã hủy', cls: 'bg-surface-container-high text-on-surface-variant' }
  return { label: r.refundedPoints ? 'Hết hạn (Đã tự hoàn điểm)' : 'Hết hạn (Không hoàn điểm)', cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant' }
}
async function saveFile(p: Promise<{ blob: Blob; filename: string }>) {
  const { blob, filename } = await p
  const url = window.URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.URL.revokeObjectURL(url)
}

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void }
type CatalogResult = { key: string; items: ManagedReward[]; meta: ManagedRewardMeta | null; error: string | null }
type RedResult = { key: string; items: AdminRedemption[]; meta: AdminRedemptionMeta | null; error: string | null }
type ModalState =
  | { kind: 'form'; reward: ManagedReward | null }
  | { kind: 'restock'; reward: ManagedReward }
  | { kind: 'delete'; reward: ManagedReward }
  | { kind: 'cancel'; r: AdminRedemption }
  | { kind: 'slip'; r: AdminRedemption }
  | null

export default function RewardManager({ user, onLogout, onNavigate = () => {} }: Props) {
  const isBoss = user.role === 'BOSS'
  const [tab, setTab] = useState<'catalog' | 'history'>(isBoss ? 'catalog' : 'history')
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [category, setCategory] = useState<'' | RewardCategory>('')
  const [stock, setStock] = useState<'' | StockStatus>('')
  const [page, setPage] = useState(1)
  const [redSearch, setRedSearch] = useState('')
  const [redQ, setRedQ] = useState('')
  const [redStatus, setRedStatus] = useState<'' | AdminRedemptionStatus>('')
  const [redPage, setRedPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [catalog, setCatalog] = useState<CatalogResult | null>(null)
  const [reds, setReds] = useState<RedResult | null>(null)
  const [modal, setModal] = useState<ModalState>(null)
  const [scan, setScan] = useState('')
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null)

  const catQuery: RewardManageQuery = { q: q || undefined, category: category || undefined, stock: stock || undefined, page, limit: LIMIT }
  const catKey = JSON.stringify([catQuery, reload])
  const redQuery: AdminRedemptionQuery = { q: redQ || undefined, status: redStatus || undefined, page: redPage, limit: RED_LIMIT }
  const redKey = JSON.stringify([redQuery, reload])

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
    const t = setTimeout(() => {
      setRedQ(redSearch.trim())
      setRedPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [redSearch])

  useEffect(() => {
    if (!isBoss) return
    const ctrl = new AbortController()
    const [query] = JSON.parse(catKey) as [RewardManageQuery]
    listManagedRewards(query, ctrl.signal)
      .then(({ items, meta }) => setCatalog({ key: catKey, items, meta, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setCatalog((prev) => ({ key: catKey, items: [], meta: prev?.meta ?? null, error: genericError(err, 'Bạn chưa được cấp quyền quản lý quà tặng (reward.manage).') }))
      })
    return () => ctrl.abort()
  }, [catKey, isBoss])

  useEffect(() => {
    const ctrl = new AbortController()
    const [query] = JSON.parse(redKey) as [AdminRedemptionQuery]
    listAdminRedemptions(query, ctrl.signal)
      .then(({ items, meta }) => setReds({ key: redKey, items, meta, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setReds((prev) => ({ key: redKey, items: [], meta: prev?.meta ?? null, error: genericError(err, 'Bạn chưa được cấp quyền xem lượt đổi quà (reward.verify).') }))
      })
    return () => ctrl.abort()
  }, [redKey])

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
    setReload((n) => n + 1)
  }
  const fail = (err: unknown) => {
    if (!handleAuth.current(err)) setToast({ msg: genericError(err), error: true })
  }
  async function toggleVisible(r: ManagedReward) {
    try {
      const x = await setRewardVisibility(r.id, !r.visible)
      done(x.visible ? `Đã hiển thị "${x.name}" trên app khách.` : `Đã ẩn "${x.name}" khỏi app khách. Lượt đổi cũ không bị ảnh hưởng.`)
    } catch (err) {
      fail(err)
    }
  }
  async function verify(r: AdminRedemption) {
    try {
      const x = await verifyRedemption(r.id)
      done(`Đã trao "${x.reward?.name ?? 'quà'}" cho ${x.customer?.fullName ?? 'khách'} (${x.redemptionCode}).`)
    } catch (err) {
      fail(err)
    }
  }
  async function lookup(e: FormEvent) {
    e.preventDefault()
    const code = scan.trim()
    if (!code) return
    try {
      const r = await findRedemptionByCode(code)
      setScan('')
      setModal({ kind: 'slip', r })
    } catch (err) {
      if (handleAuth.current(err)) return
      setToast({ msg: err instanceof ApiError && err.code === 'NOT_FOUND' ? `Không tìm thấy mã nhận quà "${code}".` : err instanceof ApiError && err.code === 'VALIDATION_ERROR' ? 'Mã nhận quà có dạng RED-2026-00001.' : genericError(err), error: true })
    }
  }

  const catLoading = catalog?.key !== catKey
  const redLoading = reds?.key !== redKey
  const items = catLoading ? [] : (catalog?.items ?? [])
  const rows = redLoading ? [] : (reds?.items ?? [])
  const k = catalog?.meta?.kpis
  const pendingCount = reds?.meta?.counts.PENDING ?? 0
  const catPages = catalog?.meta ? Math.max(1, Math.ceil(catalog.meta.total / LIMIT)) : 1
  const redPages = reds?.meta ? Math.max(1, Math.ceil(reds.meta.total / RED_LIMIT)) : 1

  return (
    <AdminLayout page="rewards" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        {/* Tiêu đề */}
        <div className="flex flex-col justify-between gap-space-md xl:flex-row xl:items-end">
          <div>
            <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
              <span>Quản lý Loyalty</span>
              <Icon name="chevron_right" size={14} />
              <span>Kho vật phẩm</span>
              <Icon name="chevron_right" size={14} />
              <span className="text-label-badge text-primary">UC-33 → UC-38</span>
            </nav>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-headline-xl tracking-tight text-primary">Quản Lý Danh Mục Quà Tặng &amp; Đổi Thưởng</h1>
              <span className="rounded-full bg-primary-fixed px-3 py-1 text-label-badge text-on-primary-fixed">CLUB REWARDS</span>
            </div>
            <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">Thiết lập vật phẩm đổi điểm thưởng, quản lý tồn kho tại quầy, trao quà và xử lý hoàn điểm tự động khi hết hạn nhận.</p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <button type="button" onClick={() => saveFile(exportAdminRedemptions({ q: redQ || undefined, status: redStatus || undefined })).catch(fail)} className="flex cursor-pointer items-center gap-2 rounded-xl bg-surface-container-lowest px-4 py-2.5 text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container-low">
              <Icon name="file_download" size={18} /> Xuất báo cáo đổi quà
            </button>
            {isBoss && (
              <button type="button" onClick={() => setModal({ kind: 'form', reward: null })} className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm-medium text-on-primary shadow-md">
                <Icon name="add" size={18} /> Tạo quà tặng mới
              </button>
            )}
          </div>
        </div>

        {/* KPI */}
        <section aria-label="Chỉ số quà tặng" className="stagger grid grid-cols-1 gap-space-md md:grid-cols-3">
          {isBoss && (
            <Kpi label="Quà đang hiển thị" icon="inventory_2" tone="bg-surface-container-high text-primary" value={k ? `${fmtPoints(k.visibleCount)} món` : '—'}>
              <p className="flex justify-between text-caption text-on-surface-variant">
                Tổng trữ kho vật lý <span className="rounded-full bg-surface-container-high px-2 font-semibold text-on-surface">{k ? fmtPoints(k.totalStock) : '—'} sản phẩm</span>
              </p>
            </Kpi>
          )}
          {isBoss && (
            <Kpi label="Lượt đổi tháng này" icon="loyalty" tone="bg-secondary-fixed text-on-secondary-fixed" value={k ? `${fmtPoints(k.monthRedemptions)} lượt` : '—'}>
              <p className="text-caption text-on-surface-variant">
                Giá trị điểm đã cấn trừ: <strong className="text-secondary">{k ? `${fmtPoints(k.monthPoints)} điểm (~ ${shortMoney(k.monthPointsValue)})` : '—'}</strong>
              </p>
            </Kpi>
          )}
          <Kpi label="Chờ nhận tại quầy" icon="counter_0" tone="bg-error-container text-error" value={`${fmtPoints(k?.pendingCount ?? pendingCount)} phần`} danger>
            <p className="text-caption text-on-surface-variant">
              {k && k.urgentPendingCount > 0 && <span className="mr-2 rounded-full bg-error-container px-2 font-semibold text-error">{k.urgentPendingCount} món gấp (hết hạn trong 24 giờ)</span>}
              Quy tắc tự động: quá hạn nhận → hết hạn &amp; hoàn điểm (nếu quà bật)
            </p>
          </Kpi>
        </section>

        {/* Tab + bộ lọc */}
        <section aria-label="Bộ lọc" className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm">
          <div role="tablist" aria-label="Khu vực" className="flex flex-wrap gap-1 rounded-xl bg-surface-container-low p-1">
            {isBoss && (
              <button type="button" role="tab" aria-selected={tab === 'catalog'} onClick={() => setTab('catalog')} className={`flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-body-sm-medium ${tab === 'catalog' ? 'bg-primary-container text-on-primary shadow-sm' : 'text-on-surface-variant'}`}>
                <Icon name="card_giftcard" size={18} /> Danh mục quà tặng <span className="rounded-full bg-white/20 px-1.5 text-label-badge">{catalog?.meta?.total ?? 0}</span>
              </button>
            )}
            <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')} className={`flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-body-sm-medium ${tab === 'history' ? 'bg-primary-container text-on-primary shadow-sm' : 'text-on-surface-variant'}`}>
              <Icon name="history" size={18} /> Lịch sử &amp; Lượt đổi <span className="rounded-full bg-secondary-container px-1.5 text-label-badge text-on-secondary-container">{pendingCount} chờ nhận</span>
            </button>
          </div>
          {tab === 'catalog' ? (
            <>
              <label className="relative block min-w-56 flex-1">
                <span className="sr-only">Tìm quà tặng</span>
                <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                <input type="search" value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Tìm tên quà tặng..." className="w-full rounded-lg bg-surface-container-low py-2 pr-3 pl-9 text-body-sm focus:ring-1 focus:ring-primary-container focus:outline-none" />
              </label>
              <label className="rounded-lg bg-surface-container-low px-3 py-2">
                <span className="sr-only">Danh mục</span>
                <select
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value as '' | RewardCategory)
                    setPage(1)
                  }}
                  className="cursor-pointer bg-transparent text-body-sm focus:outline-none"
                >
                  <option value="">Tất cả danh mục</option>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_META[c].label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="rounded-lg bg-surface-container-low px-3 py-2">
                <span className="sr-only">Trạng thái kho</span>
                <select
                  value={stock}
                  onChange={(e) => {
                    setStock(e.target.value as '' | StockStatus)
                    setPage(1)
                  }}
                  className="cursor-pointer bg-transparent text-body-sm focus:outline-none"
                >
                  {STOCKS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <>
              <label className="relative block min-w-56 flex-1">
                <span className="sr-only">Tìm lượt đổi</span>
                <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                <input type="search" value={redSearch} onChange={(e) => setRedSearch(e.target.value)} placeholder="Tìm khách, SĐT, mã RED..." className="w-full rounded-lg bg-surface-container-low py-2 pr-3 pl-9 text-body-sm focus:ring-1 focus:ring-primary-container focus:outline-none" />
              </label>
              <label className="rounded-lg bg-surface-container-low px-3 py-2">
                <span className="sr-only">Trạng thái lượt đổi</span>
                <select
                  value={redStatus}
                  onChange={(e) => {
                    setRedStatus(e.target.value as '' | AdminRedemptionStatus)
                    setRedPage(1)
                  }}
                  className="cursor-pointer bg-transparent text-body-sm focus:outline-none"
                >
                  {RED_FILTERS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                      {reds?.meta ? ` (${reds.meta.counts[s.value || 'all']})` : ''}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </section>

        {toast && (
          <div role={toast.error ? 'alert' : 'status'} className={`rounded-xl px-space-md py-space-sm text-body-sm-medium ${toast.error ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed text-on-primary-fixed'}`}>
            {toast.msg}
          </div>
        )}

        {tab === 'catalog' && (
          <section aria-label="Danh mục quà tặng" className="space-y-space-md">
            {catalog?.error && !catLoading && <Banner msg={catalog.error} />}
            {catLoading && <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}
            {!catLoading && !catalog?.error && items.length === 0 && (
              <div className="rounded-2xl bg-surface-container-lowest p-space-xl text-center text-body-sm text-on-surface-variant shadow-sm">
                {q || category || stock ? 'Không có quà phù hợp bộ lọc.' : 'Chưa có quà tặng nào. Bấm "Tạo quà tặng mới" để bắt đầu.'}
              </div>
            )}
            <div className="grid grid-cols-1 gap-space-lg md:grid-cols-2 xl:grid-cols-3">
              {items.map((r) => (
                <RewardCard
                  key={r.id}
                  r={r}
                  onToggle={() => toggleVisible(r)}
                  onEdit={() => setModal({ kind: 'form', reward: r })}
                  onRestock={() => setModal({ kind: 'restock', reward: r })}
                  onDelete={() => setModal({ kind: 'delete', reward: r })}
                />
              ))}
            </div>
            {catalog?.meta && catPages > 1 && <Pager page={page} pages={catPages} onPage={setPage} total={catalog.meta.total} limit={LIMIT} unit="món quà" />}
          </section>
        )}

        {tab === 'history' && (
          <section aria-label="Lịch sử lượt đổi" className="overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm">
            <div className="flex flex-col justify-between gap-3 p-space-lg lg:flex-row lg:items-center">
              <div>
                <h2 className="text-headline-sm text-on-surface">Lịch Sử Giao Dịch &amp; Quản Lý Trao Quà Quầy</h2>
                <p className="text-caption text-on-surface-variant">Quét mã hoặc đối soát mã nhận quà của khách khi đến nhận tại bàn thu ngân.</p>
              </div>
              <form onSubmit={lookup} className="flex gap-2" aria-label="Quét QR nhận quà">
                <label className="relative block">
                  <span className="sr-only">Mã nhận quà</span>
                  <Icon name="qr_code_scanner" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                  <input aria-label="Mã nhận quà" value={scan} onChange={(e) => setScan(e.target.value)} placeholder="Quét / nhập mã RED-…" className="w-56 rounded-lg bg-surface-container-low py-2 pr-3 pl-9 font-mono text-body-sm focus:ring-1 focus:ring-primary-container focus:outline-none" />
                </label>
                <button type="submit" className="cursor-pointer rounded-lg bg-surface-container-high px-3 py-2 text-body-sm-medium text-on-surface">
                  Quét QR nhận quà
                </button>
              </form>
            </div>
            {reds?.error && !redLoading && (
              <div className="px-space-lg pb-space-md">
                <Banner msg={reds.error} />
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left">
                <thead className="bg-surface-container-low text-caption font-semibold tracking-wide text-on-surface-variant uppercase">
                  <tr>
                    <th className="px-space-md py-3">Mã nhận quà</th>
                    <th className="px-space-md py-3">Khách hàng</th>
                    <th className="px-space-md py-3">Quà tặng đổi</th>
                    <th className="px-space-md py-3">Thời gian &amp; hạn nhận</th>
                    <th className="px-space-md py-3">Trạng thái</th>
                    <th className="px-space-md py-3 text-right">Thao tác xử lý</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container text-body-sm">
                  {redLoading && (
                    <tr>
                      <td colSpan={6} className="px-space-md py-8 text-center text-on-surface-variant">
                        Đang tải...
                      </td>
                    </tr>
                  )}
                  {!redLoading && !reds?.error && rows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-space-md py-8 text-center text-on-surface-variant">
                        Chưa có lượt đổi phù hợp.
                      </td>
                    </tr>
                  )}
                  {rows.map((r) => (
                    <RedemptionRow key={r.id} r={r} canCancel={isBoss} onVerify={() => verify(r)} onCancel={() => setModal({ kind: 'cancel', r })} onSlip={() => setModal({ kind: 'slip', r })} />
                  ))}
                </tbody>
              </table>
            </div>
            {reds?.meta && reds.meta.total > 0 && <Pager page={redPage} pages={redPages} onPage={setRedPage} total={reds.meta.total} limit={RED_LIMIT} unit="lượt đổi" />}
          </section>
        )}
      </div>

      {modal?.kind === 'form' && <RewardForm reward={modal.reward} pointValue={catalog?.meta?.pointValue ?? 100} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'restock' && <RestockModal reward={modal.reward} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'delete' && <DeleteModal reward={modal.reward} onClose={() => setModal(null)} onDone={done} onHide={() => toggleVisible(modal.reward)} />}
      {modal?.kind === 'cancel' && <CancelRedemptionModal r={modal.r} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'slip' && <SlipModal r={modal.r} onClose={() => setModal(null)} onVerify={() => verify(modal.r)} />}
    </AdminLayout>
  )
}

function Kpi({ label, icon, tone, value, danger = false, children }: { label: string; icon: string; tone: string; value: string; danger?: boolean; children?: ReactNode }) {
  return (
    <div className="card-hover space-y-2 rounded-2xl bg-surface-container-lowest p-4 shadow-sm">
      <p className="flex items-start justify-between gap-2 text-body-sm text-on-surface-variant">
        {label}
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone}`}>
          <Icon name={icon} size={20} />
        </span>
      </p>
      <p className={`text-kpi-number ${danger ? 'text-error' : 'text-on-surface'}`}>{value}</p>
      {children}
    </div>
  )
}

function Pager({ page, pages, onPage, total, limit, unit }: { page: number; pages: number; onPage: (p: number) => void; total: number; limit: number; unit: string }) {
  return (
    <div className="flex items-center justify-between px-space-lg py-3 text-body-sm text-on-surface-variant">
      <span>
        Hiển thị {(page - 1) * limit + 1} - {Math.min(page * limit, total)} trên tổng số {fmtPoints(total)} {unit}
      </span>
      {pages > 1 && (
        <span className="flex items-center gap-1">
          <button type="button" aria-label="Trang trước" disabled={page <= 1} onClick={() => onPage(page - 1)} className="cursor-pointer rounded-lg p-1 disabled:opacity-40">
            <Icon name="chevron_left" size={18} />
          </button>
          <span className="rounded-lg bg-primary-container px-2.5 py-1 text-on-primary">{page}</span>/{pages}
          <button type="button" aria-label="Trang sau" disabled={page >= pages} onClick={() => onPage(page + 1)} className="cursor-pointer rounded-lg p-1 disabled:opacity-40">
            <Icon name="chevron_right" size={18} />
          </button>
        </span>
      )}
    </div>
  )
}

function RewardCard({ r, onToggle, onEdit, onRestock, onDelete }: { r: ManagedReward; onToggle: () => void; onEdit: () => void; onRestock: () => void; onDelete: () => void }) {
  const cat = CATEGORY_META[r.category] ?? CATEGORY_META.OTHER
  const ratio = r.quantity ? (r.remainingQuantity / r.quantity) * 100 : 0
  const low = r.stockStatus === 'LOW_STOCK' || r.stockStatus === 'OUT_OF_STOCK'
  const iconBtn = 'flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg'
  return (
    <article aria-label={`Quà ${r.name}`} className={`flex flex-col overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm ${r.visible ? '' : 'opacity-75'}`}>
      <div className="relative h-40 bg-gradient-to-br from-primary-container to-primary">
        {r.imageUrl ? <img src={r.imageUrl} alt={r.name} className="h-full w-full object-cover" /> : <Icon name={cat.icon} size={64} className="absolute inset-0 m-auto h-fit w-fit text-white/30" />}
        <span className="absolute top-2 left-2 flex items-center gap-1 rounded-full bg-black/50 px-2.5 py-1 text-label-badge text-white">
          <Icon name={cat.icon} size={14} /> {cat.label}
        </span>
        <span className="absolute right-2 bottom-2 rounded-full bg-secondary-container px-2.5 py-1 text-label-badge text-on-secondary-container">{fmtPoints(r.requiredPoints)} điểm</span>
        {r.stockStatus === 'HIDDEN' && <span className="absolute top-2 right-2 rounded-full bg-surface-container-highest px-2 py-0.5 text-label-badge text-on-surface">Đang tạm ẩn</span>}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <h2 className="truncate text-body-semibold text-on-surface">{r.name}</h2>
        <p className="line-clamp-2 text-caption text-on-surface-variant">{r.description || '—'}</p>
        <p className="flex justify-between text-caption">
          <span className={low ? 'font-semibold text-error' : 'text-on-surface-variant'}>
            Tồn kho tại quầy: <strong>{fmtPoints(r.remainingQuantity)}/{fmtPoints(r.quantity)}</strong>
            {r.stockStatus === 'LOW_STOCK' && ' (Sắp hết)'}
            {r.stockStatus === 'OUT_OF_STOCK' && ' (Hết hàng)'}
          </span>
          <span className="font-semibold text-primary">Hạn nhận: {r.pickupDays} ngày</span>
        </p>
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-container-high">
          <div className={`h-full ${low ? 'bg-error' : 'bg-primary-container'}`} style={{ width: `${Math.min(100, ratio)}%` }} />
        </div>
        {(r.redeemLimit || !r.autoRefundOnExpiry) && (
          <p className="text-caption text-on-surface-variant">
            {r.redeemLimit && `Mỗi khách ${fmtRedeemLimit(r.redeemLimit)}. `}
            {!r.autoRefundOnExpiry && 'Không tự hoàn điểm khi quá hạn.'}
          </p>
        )}
        <div className="mt-auto flex items-center justify-between border-t border-surface-container pt-3">
          <label className="flex cursor-pointer items-center gap-2 text-caption text-on-surface">
            <input type="checkbox" role="switch" checked={r.visible} onChange={onToggle} aria-label={`Hiển thị ${r.name}`} className="h-4 w-8 accent-primary-container" />
            Hiển thị
          </label>
          <span className="flex gap-1">
            <button type="button" onClick={onEdit} aria-label={`Sửa ${r.name}`} title="Sửa" className={`${iconBtn} text-on-surface-variant hover:bg-surface-container`}>
              <Icon name="edit" size={18} />
            </button>
            <button type="button" onClick={onRestock} aria-label={`Nhập thêm kho ${r.name}`} title="Nhập thêm kho" className={`${iconBtn} text-on-surface-variant hover:bg-surface-container`}>
              <Icon name="add_box" size={18} />
            </button>
            <button type="button" onClick={onDelete} aria-label={`Xóa ${r.name}`} title="Xóa" className={`${iconBtn} text-error hover:bg-error-container/60`}>
              <Icon name="delete" size={18} />
            </button>
          </span>
        </div>
      </div>
    </article>
  )
}

function RedemptionRow({ r, canCancel, onVerify, onCancel, onSlip }: { r: AdminRedemption; canCancel: boolean; onVerify: () => void; onCancel: () => void; onSlip: () => void }) {
  const badge = statusBadge(r)
  const c = r.customer
  const iconBtn = 'flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg'
  const refunded = r.refundedPoints > 0
  return (
    <tr className="align-top hover:bg-surface-container-low/60">
      <td className="px-space-md py-3">
        <code className="rounded-lg bg-surface-container-low px-2 py-1 font-mono text-caption font-semibold text-on-surface">#{r.redemptionCode}</code>
      </td>
      <td className="px-space-md py-3">
        <p className="font-semibold text-on-surface">{c?.fullName ?? '—'}</p>
        <p className="text-caption text-on-surface-variant">
          {c?.phone ? fmtPhone(c.phone) : '—'}
          {c && ` • ${tierLabel(c.customerTier)}`}
        </p>
      </td>
      <td className="px-space-md py-3">
        <p className="text-on-surface">{r.reward?.name ?? '—'}</p>
        <p className={`text-caption font-semibold ${refunded ? 'text-primary' : 'text-secondary'}`}>{refunded ? `+${fmtPoints(r.refundedPoints)} điểm hoàn` : `-${fmtPoints(r.pointsUsed)} điểm`}</p>
      </td>
      <td className="px-space-md py-3 text-caption">
        <p className="text-body-sm text-on-surface">{whenText(r.createdAt)}</p>
        {r.status === 'PENDING' && <p className="flex items-center gap-1 text-error">{leftText(r.pickupDeadline)}</p>}
        {r.status === 'COMPLETED' && r.verifiedAt && <p className="text-on-surface-variant">Đã nhận: {fmtDateTime(r.verifiedAt)}</p>}
        {r.status === 'EXPIRED' && <p className="text-error">Hết hạn: {fmtDate(r.pickupDeadline)}</p>}
        {r.status === 'CANCELLED' && r.cancelledAt && <p className="text-on-surface-variant">Hủy: {fmtDateTime(r.cancelledAt)}</p>}
      </td>
      <td className="px-space-md py-3">
        <span className={`inline-block rounded-full px-2.5 py-1 text-caption font-semibold ${badge.cls}`}>{badge.label}</span>
        {r.status === 'CANCELLED' && r.cancelReason && <p className="mt-1 text-caption text-on-surface-variant">Lý do: {r.cancelReason}</p>}
      </td>
      <td className="px-space-md py-3">
        <div className="flex items-center justify-end gap-1">
          {r.canVerify && (
            <button type="button" onClick={onVerify} aria-label={`Trao quà ${r.redemptionCode}`} className="flex cursor-pointer items-center gap-1 rounded-lg bg-primary-container px-3 py-1.5 text-caption font-semibold text-on-primary">
              <Icon name="done" size={16} /> Trao quà
            </button>
          )}
          {r.canCancel && canCancel && (
            <button type="button" onClick={onCancel} aria-label={`Hủy & hoàn điểm ${r.redemptionCode}`} title={`Hủy & Hoàn ${fmtPoints(r.pointsUsed)} điểm`} className={`${iconBtn} text-error hover:bg-error-container/60`}>
              <Icon name="replay" size={18} />
            </button>
          )}
          {r.status === 'COMPLETED' && <span className="text-caption text-on-surface-variant italic">Nhân viên: {r.verifiedByName ?? '—'}</span>}
          {r.status === 'EXPIRED' && r.autoProcessed && <span className="text-caption text-on-surface-variant">Hệ thống xử lý tự động</span>}
          <button type="button" onClick={onSlip} aria-label={`${r.status === 'PENDING' ? 'In phiếu nhận' : 'Xem phiếu chi tiết'} ${r.redemptionCode}`} title={r.status === 'PENDING' ? 'In phiếu nhận' : 'Xem phiếu chi tiết'} className={`${iconBtn} text-on-surface-variant hover:bg-surface-container`}>
            <Icon name={r.status === 'PENDING' ? 'print' : 'visibility'} size={18} />
          </button>
        </div>
      </td>
    </tr>
  )
}

// ---------------- Hộp thoại ----------------

// limited = có giới hạn số lần đổi mỗi khách; limitCount / limitPeriod chỉ dùng khi limited
type FormState = { name: string; description: string; category: RewardCategory; requiredPoints: string; quantity: string; pickupDays: string; autoRefund: boolean; limited: boolean; limitCount: string; limitPeriod: LimitPeriod; visible: boolean; imageUrl: string | null; imagePublicId: string | null }
type FormErrors = Partial<Record<'name' | 'requiredPoints' | 'quantity' | 'pickupDays' | 'image' | 'limitCount', string>>

function RewardForm({ reward, pointValue, onClose, onDone }: { reward: ManagedReward | null; pointValue: number; onClose: () => void; onDone: (msg: string) => void }) {
  const [f, setF] = useState<FormState>(() =>
    reward
      ? { name: reward.name, description: reward.description, category: reward.category, requiredPoints: String(reward.requiredPoints), quantity: String(reward.quantity), pickupDays: String(reward.pickupDays), autoRefund: reward.autoRefundOnExpiry, limited: Boolean(reward.redeemLimit), limitCount: String(reward.redeemLimit?.count ?? 1), limitPeriod: reward.redeemLimit?.period ?? 'MONTH', visible: reward.visible, imageUrl: reward.imageUrl, imagePublicId: reward.imagePublicId }
      : { name: '', description: '', category: 'TABLE_TIME', requiredPoints: '', quantity: '50', pickupDays: '7', autoRefund: true, limited: false, limitCount: '1', limitPeriod: 'MONTH', visible: true, imageUrl: null, imagePublicId: null },
  )
  const [errors, setErrors] = useState<FormErrors>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((p) => ({ ...p, [k]: v }))
  const points = Number(f.requiredPoints)

  // TC-M29-05: chỉ JPG / PNG / WEBP ≤ 3MB
  async function pickImage(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!IMAGE_TYPES.includes(file.type)) return setErrors((p) => ({ ...p, image: 'Chỉ nhận ảnh JPG, PNG hoặc WEBP' }))
    if (file.size > IMAGE_MAX) return setErrors((p) => ({ ...p, image: 'Ảnh tối đa 3MB' }))
    setErrors((p) => ({ ...p, image: undefined }))
    setUploading(true)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('Không đọc được ảnh'))
        reader.readAsDataURL(file)
      })
      const up = await uploadRewardImage(dataUrl)
      setF((p) => ({ ...p, imageUrl: up.url, imagePublicId: up.publicId }))
    } catch (err) {
      setErrors((p) => ({ ...p, image: err instanceof ApiError && err.details[0]?.message ? String(err.details[0].message) : genericError(err) }))
    } finally {
      setUploading(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || uploading) return
    const errs: FormErrors = {}
    if (!f.name.trim()) errs.name = 'Nhập tên quà tặng'
    else if (f.name.trim().length > 100) errs.name = 'Tên quà tối đa 100 ký tự'
    if (!f.requiredPoints) errs.requiredPoints = 'Nhập số điểm đổi'
    else if (!/^\d+$/.test(f.requiredPoints) || points <= 0) errs.requiredPoints = 'Số điểm đổi phải lớn hơn 0'
    if (!reward && (!/^\d+$/.test(f.quantity) || Number(f.quantity) < 0)) errs.quantity = 'Tồn kho không được âm'
    if (!/^\d+$/.test(f.pickupDays) || Number(f.pickupDays) < 1) errs.pickupDays = 'Hạn nhận phải từ 1 ngày'
    else if (Number(f.pickupDays) > 365) errs.pickupDays = 'Hạn nhận tối đa 365 ngày'
    if (f.limited && (!/^\d+$/.test(f.limitCount) || Number(f.limitCount) < 1)) errs.limitCount = 'Số lần đổi phải từ 1'
    else if (f.limited && Number(f.limitCount) > 1000) errs.limitCount = 'Số lần đổi tối đa 1000'
    setErrors(errs)
    setBanner(null)
    if (Object.keys(errs).length) return
    const input = {
      name: f.name.trim(),
      description: f.description.trim(),
      category: f.category,
      imageUrl: f.imageUrl,
      imagePublicId: f.imagePublicId,
      requiredPoints: points,
      pickupDays: Number(f.pickupDays),
      autoRefundOnExpiry: f.autoRefund,
      redeemLimit: f.limited ? { count: Number(f.limitCount), period: f.limitPeriod } : null,
      visible: f.visible,
    }
    setBusy(true)
    try {
      const r = reward ? await updateReward(reward.id, input) : await createReward({ ...input, quantity: Number(f.quantity) })
      onDone(reward ? `Đã lưu quà "${r.name}".` : `Đã tạo quà "${r.name}"${r.visible ? ' và hiển thị trên app khách' : ''}.`)
    } catch (err) {
      setBusy(false)
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.details.length) {
        const map: Record<string, keyof FormErrors> = { 'body.name': 'name', 'body.requiredPoints': 'requiredPoints', 'body.quantity': 'quantity', 'body.pickupDays': 'pickupDays', 'body.imageUrl': 'image', 'body.redeemLimit.count': 'limitCount' }
        const next: FormErrors = {}
        for (const d of err.details) {
          const key = map[String(d.field)]
          if (key && !next[key]) next[key] = String(d.message)
        }
        if (Object.keys(next).length) return setErrors(next)
      }
      setBanner(genericError(err))
    }
  }
  const errAttr = (k: keyof FormErrors) => (errors[k] ? { 'aria-invalid': true as const, 'aria-describedby': `rw-${k}-err` } : {})
  return (
    <Modal
      title={reward ? 'Sửa Quà Tặng' : 'Tạo Quà Tặng Mới'}
      subtitle="Cấu hình thông số quy đổi và hạn mức đổi thưởng"
      icon="featured_seasonal_and_gifts"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      wide
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy || uploading} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Lưu cấu hình quà tặng'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <div>
        <span className="text-body-sm-medium text-on-surface">Hình ảnh quà tặng</span>
        <label className="mt-1 flex cursor-pointer items-center gap-3 rounded-xl border-2 border-dashed border-outline-variant p-3 hover:bg-surface-container-low">
          {f.imageUrl ? <img src={f.imageUrl} alt="Ảnh quà" className="h-16 w-28 rounded-lg object-cover" /> : <Icon name="cloud_upload" size={32} className="text-outline" />}
          <span className="text-caption text-on-surface-variant">
            {uploading ? 'Đang tải ảnh lên...' : 'Bấm để chọn ảnh'}
            <br />
            Định dạng JPG, PNG, WEBP (tối đa 3MB, tỉ lệ 16:9)
          </span>
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={pickImage} aria-label="Chọn ảnh quà tặng" className="sr-only" />
        </label>
        <FieldError id="rw-image-err" msg={errors.image} />
        {f.imageUrl && (
          <button type="button" onClick={() => setF((p) => ({ ...p, imageUrl: null, imagePublicId: null }))} className="mt-1 cursor-pointer text-caption text-error hover:underline">
            Bỏ ảnh
          </button>
        )}
      </div>
      <div>
        <label htmlFor="rw-name" className="text-body-sm-medium text-on-surface">
          Tên quà tặng <span className="text-error">*</span>
        </label>
        <input id="rw-name" value={f.name} maxLength={120} onChange={(e) => set('name', e.target.value)} placeholder="Ví dụ: 01 Giờ chơi Bida Pocket tiêu chuẩn" className={`mt-1 ${inputCls(!!errors.name)}`} {...errAttr('name')} />
        <FieldError id="rw-name-err" msg={errors.name} />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="rw-cat" className="text-body-sm-medium text-on-surface">
            Danh mục
          </label>
          <select id="rw-cat" value={f.category} onChange={(e) => set('category', e.target.value as RewardCategory)} className={`mt-1 cursor-pointer ${inputCls()}`}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_META[c].label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="rw-days" className="text-body-sm-medium text-on-surface">
            Hạn nhận sau đổi (ngày)
          </label>
          <input id="rw-days" inputMode="numeric" value={f.pickupDays} onChange={(e) => set('pickupDays', e.target.value.replace(/[^\d-]/g, ''))} className={`mt-1 ${inputCls(!!errors.pickupDays)}`} {...errAttr('pickupDays')} />
          <FieldError id="rw-pickupDays-err" msg={errors.pickupDays} />
        </div>
        <div>
          <label htmlFor="rw-points" className="text-body-sm-medium text-on-surface">
            Số điểm đổi <span className="text-error">*</span>
          </label>
          <input id="rw-points" inputMode="numeric" value={f.requiredPoints} onChange={(e) => set('requiredPoints', e.target.value.replace(/[^\d-]/g, ''))} placeholder="450" className={`mt-1 ${inputCls(!!errors.requiredPoints)}`} {...errAttr('requiredPoints')} />
          <FieldError id="rw-requiredPoints-err" msg={errors.requiredPoints} />
          {points > 0 && (
            <p data-testid="estimate" className="mt-1 text-caption text-secondary">
              Ước tính: ~{money(points * pointValue)}
            </p>
          )}
        </div>
        {reward ? (
          <div>
            <span className="text-body-sm-medium text-on-surface">Tồn kho</span>
            <p className="mt-1 rounded-lg bg-surface-container-low px-3.5 py-2.5 text-body-sm text-on-surface-variant">
              {fmtPoints(reward.remainingQuantity)}/{fmtPoints(reward.quantity)} – dùng "Nhập thêm kho" để cộng
            </p>
          </div>
        ) : (
          <div>
            <label htmlFor="rw-qty" className="text-body-sm-medium text-on-surface">
              Tồn kho ban đầu
            </label>
            <div className="mt-1 flex items-center gap-2">
              <button type="button" aria-label="Giảm tồn kho" onClick={() => set('quantity', String(Math.max(0, (Number(f.quantity) || 0) - 1)))} className="h-10 w-10 cursor-pointer rounded-lg bg-surface-container-high">
                −
              </button>
              <input id="rw-qty" inputMode="numeric" value={f.quantity} onChange={(e) => set('quantity', e.target.value.replace(/[^\d-]/g, ''))} className={`text-center ${inputCls(!!errors.quantity)}`} {...errAttr('quantity')} />
              <button type="button" aria-label="Tăng tồn kho" onClick={() => set('quantity', String((Number(f.quantity) || 0) + 1))} className="h-10 w-10 cursor-pointer rounded-lg bg-surface-container-high">
                +
              </button>
            </div>
            <FieldError id="rw-quantity-err" msg={errors.quantity} />
          </div>
        )}
      </div>
      <div>
        <label htmlFor="rw-desc" className="text-body-sm-medium text-on-surface">
          Mô tả &amp; điều kiện áp dụng
        </label>
        <textarea id="rw-desc" rows={3} maxLength={1000} value={f.description} onChange={(e) => set('description', e.target.value)} placeholder="Ghi chú khung giờ áp dụng, hạn dùng và quy tắc hoàn điểm khi quá hạn..." className={`mt-1 ${inputCls()}`} />
      </div>
      <fieldset className="space-y-2 rounded-xl bg-surface-container-low p-3">
        <legend className="sr-only">Số lần đổi của mỗi khách</legend>
        <p className="text-body-sm-medium text-on-surface">Số lần đổi của mỗi khách</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-body-sm text-on-surface">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="radio" name="rw-limit" checked={!f.limited} onChange={() => set('limited', false)} className="accent-primary-container" />
            Không giới hạn
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="radio" name="rw-limit" checked={f.limited} onChange={() => set('limited', true)} className="accent-primary-container" />
            Giới hạn
          </label>
          {f.limited && (
            <span className="flex items-center gap-2">
              <input
                inputMode="numeric"
                aria-label="Số lần đổi tối đa"
                value={f.limitCount}
                onChange={(e) => set('limitCount', e.target.value.replace(/[^\d]/g, ''))}
                className={`w-16 text-center ${inputCls(!!errors.limitCount)}`}
                {...errAttr('limitCount')}
              />
              <span>lần /</span>
              <select aria-label="Chu kỳ giới hạn" value={f.limitPeriod} onChange={(e) => set('limitPeriod', e.target.value as LimitPeriod)} className={`w-auto ${inputCls()}`}>
                <option value="DAY">ngày</option>
                <option value="WEEK">tuần</option>
                <option value="MONTH">tháng</option>
              </select>
            </span>
          )}
        </div>
        <FieldError id="rw-limitCount-err" msg={errors.limitCount} />
        <p className="text-caption text-on-surface-variant">
          Khách đang giữ quà này chưa nhận thì không đổi thêm được; nhận quà xong mới được đổi tiếp. Tuần tính từ thứ Hai, tháng từ ngày 1.
        </p>
      </fieldset>
      <div className="space-y-2 rounded-xl bg-surface-container-low p-3">
        {(
          [
            ['autoRefund', 'Tự động hoàn điểm nếu khách không nhận'],
            ['visible', 'Kích hoạt hiển thị lên Loyalty App ngay'],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className="flex cursor-pointer items-center justify-between gap-3 text-body-sm text-on-surface">
            {label}
            <input type="checkbox" role="switch" checked={f[k]} onChange={(e) => set(k, e.target.checked)} className="h-4 w-8 accent-primary-container" />
          </label>
        ))}
      </div>
    </Modal>
  )
}

function RestockModal({ reward, onClose, onDone }: { reward: ManagedReward; onClose: () => void; onDone: (msg: string) => void }) {
  const [qty, setQty] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!/^\d+$/.test(qty) || Number(qty) <= 0) return setErr('Số lượng nhập thêm phải lớn hơn 0')
    setErr(null)
    setBusy(true)
    try {
      const r = await restockReward(reward.id, Number(qty))
      onDone(`Đã nhập thêm ${fmtPoints(Number(qty))} vào kho "${r.name}". Tồn kho: ${fmtPoints(r.remainingQuantity)}/${fmtPoints(r.quantity)}.`)
    } catch (e2) {
      setBusy(false)
      setBanner(genericError(e2))
    }
  }
  return (
    <Modal
      title="Nhập thêm kho"
      subtitle={reward.name}
      icon="add_box"
      iconCls="bg-primary-fixed text-on-primary-fixed"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Xác nhận nhập kho'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="rounded-xl bg-surface-container-low p-3 text-body-sm">
        Tồn kho hiện tại: <strong>{fmtPoints(reward.remainingQuantity)}</strong> / {fmtPoints(reward.quantity)}
      </p>
      <div>
        <label htmlFor="restock-qty" className="text-body-sm-medium text-on-surface">
          Số lượng nhập thêm *
        </label>
        <input id="restock-qty" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d-]/g, ''))} aria-invalid={err ? true : undefined} aria-describedby={err ? 'restock-qty-err' : undefined} className={`mt-1 ${inputCls(!!err)}`} />
        <FieldError id="restock-qty-err" msg={err ?? undefined} />
      </div>
    </Modal>
  )
}

function DeleteModal({ reward, onClose, onDone, onHide }: { reward: ManagedReward; onClose: () => void; onDone: (msg: string) => void; onHide: () => void }) {
  const [busy, setBusy] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (!reward.canDelete) {
      onHide()
      return
    }
    setBusy(true)
    try {
      await deleteReward(reward.id)
      onDone(`Đã xóa quà "${reward.name}".`)
    } catch (err) {
      setBusy(false)
      const reason = err instanceof ApiError ? (err.details[0] as { reason?: string } | undefined)?.reason : undefined
      setBanner(reason === 'HAS_REDEMPTIONS' ? 'Quà đã có lượt đổi, chỉ có thể ẩn khỏi app.' : genericError(err))
    }
  }
  return (
    <Modal
      title={reward.canDelete ? 'Xóa quà tặng' : 'Không thể xóa quà'}
      subtitle={reward.name}
      icon="delete"
      iconCls="bg-error-container text-error"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          {(reward.canDelete || reward.visible) && (
            <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm-medium text-on-error disabled:opacity-60">
              {reward.canDelete ? (busy ? 'Đang xóa...' : 'Xác nhận xóa') : 'Ẩn quà khỏi app'}
            </button>
          )}
        </>
      }
    >
      <Banner msg={banner} />
      <p className="text-body-sm text-on-surface">
        {reward.canDelete
          ? 'Quà chưa có lượt đổi nào. Xóa vĩnh viễn khỏi danh mục?'
          : `Quà đã có ${fmtPoints(reward.redemptionCount)} lượt đổi nên không thể xóa (giữ lịch sử đổi quà). ${reward.visible ? 'Bạn có thể ẩn quà khỏi app khách.' : 'Quà đang tạm ẩn.'}`}
      </p>
    </Modal>
  )
}

function CancelRedemptionModal({ r, onClose, onDone }: { r: AdminRedemption; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [idemKey] = useState(() => crypto.randomUUID())
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    if (reason.trim().length < 5) return setErr('Lý do hủy tối thiểu 5 ký tự')
    setErr(null)
    setBusy(true)
    try {
      const x = await cancelRedemption(r.id, reason.trim(), idemKey)
      onDone(`Đã hủy lượt ${x.redemptionCode} và hoàn ${fmtPoints(x.refundedPoints)} điểm cho khách.`)
    } catch (e2) {
      setBusy(false)
      const code = e2 instanceof ApiError ? (e2.details[0] as { reason?: string } | undefined)?.reason : undefined
      setBanner(code === 'ALREADY_COMPLETED' ? 'Lượt đổi đã trao quà, không thể hủy.' : genericError(e2))
    }
  }
  return (
    <Modal
      title={`Hủy & Hoàn ${fmtPoints(r.pointsUsed)} điểm`}
      subtitle={`#${r.redemptionCode} – ${r.reward?.name ?? ''}`}
      icon="replay"
      iconCls="bg-error-container text-error"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm-medium text-on-error disabled:opacity-60">
            {busy ? 'Đang hủy...' : 'Xác nhận hủy & hoàn điểm'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="text-body-sm text-on-surface">
        Khách <strong>{r.customer?.fullName ?? '—'}</strong> sẽ được hoàn <strong>{fmtPoints(r.pointsUsed)} điểm</strong> và quà được trả lại 1 phần vào kho.
      </p>
      <div>
        <label htmlFor="cancel-reason" className="text-body-sm-medium text-on-surface">
          Lý do hủy *
        </label>
        <textarea id="cancel-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={err ? true : undefined} aria-describedby={err ? 'cancel-reason-err' : undefined} className={`mt-1 ${inputCls(!!err)}`} />
        <FieldError id="cancel-reason-err" msg={err ?? undefined} />
      </div>
    </Modal>
  )
}

// TC-M29-16: "In phiếu nhận" / "Xem phiếu chi tiết" (và kết quả "Quét QR nhận quà")
function SlipModal({ r, onClose, onVerify }: { r: AdminRedemption; onClose: () => void; onVerify: () => void }) {
  const badge = statusBadge(r)
  const rows: [string, string][] = [
    ['Mã nhận quà', r.redemptionCode],
    ['Khách hàng', `${r.customer?.fullName ?? '—'}${r.customer ? ` (${r.customer.customerCode})` : ''}`],
    ['SĐT', r.customer?.phone ? fmtPhone(r.customer.phone) : '—'],
    ['Quà tặng', r.reward?.name ?? '—'],
    ['Điểm đã đổi', `${fmtPoints(r.pointsUsed)} điểm`],
    ['Thời gian đổi', fmtDateTime(r.createdAt)],
    ['Hạn nhận', fmtDateTime(r.pickupDeadline)],
    ['Trạng thái', badge.label],
  ]
  if (r.verifiedAt) rows.push(['Đã trao lúc', `${fmtDateTime(r.verifiedAt)} – ${r.verifiedByName ?? ''}`])
  if (r.refundedPoints) rows.push(['Điểm đã hoàn', `${fmtPoints(r.refundedPoints)} điểm`])
  if (r.cancelReason) rows.push(['Lý do hủy', r.cancelReason])
  return (
    <Modal
      title="Phiếu nhận quà"
      subtitle="CLB Điểm Hẹn Billiards & Lounge"
      icon="receipt_long"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        window.print()
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          {r.canVerify && (
            <button
              type="button"
              onClick={() => {
                onClose()
                onVerify()
              }}
              className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary"
            >
              Trao quà
            </button>
          )}
          <button type="submit" className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container-high px-4 py-2 text-body-sm-medium text-on-surface">
            <Icon name="print" size={16} /> In phiếu
          </button>
        </>
      }
    >
      <dl aria-label="Chi tiết phiếu" className="divide-y divide-surface-container rounded-xl bg-surface-container-low px-3">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 py-2 text-body-sm">
            <dt className="text-on-surface-variant">{k}</dt>
            <dd className="text-right font-semibold text-on-surface">{v}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  )
}
