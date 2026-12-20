import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { listCustomers } from '../../api/customers'
import type { CustomerListItem, CustomerListMeta, CustomerSort, CustomerTab, ListCustomersQuery } from '../../api/customers'
import { Icon } from '../../components/Icon'
import { COMING_SOON, DEFAULT_ERROR, ERROR_MESSAGES, fmtPoints, tierLabel } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import CreateCustomerModal from './CreateCustomerModal'

// Màn M19 "Danh Sách Khách Hàng & Hội Viên" (Stitch 33f3dbbc807045a99c0db0b11196dd0b), UC-10 / UC-11 / UC-12.
// Boss + Staff. Staff luôn thấy SĐT bị che (backend che); Boss nhận SĐT đầy đủ nhưng giao diện che sẵn, bấm 👁 mới hiện.
// Chưa có dữ liệu: lần ghé cuối, lọc theo lần ghé, tăng trưởng doanh thu hội viên (cần hóa đơn) → "—" / khoá.
// Chưa có màn/API: hồ sơ M20, hóa đơn M16, lịch sử điểm, gộp, gửi lại OTP, xuất file → "Sắp ra mắt".

const SEARCH_DEBOUNCE_MS = 300

const TABS: { value: CustomerTab; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'activated', label: 'Đã kích hoạt' },
  { value: 'unactivated', label: 'Chưa kích hoạt' },
  { value: 'merged', label: 'Đã gộp' },
  { value: 'anonymized', label: 'Đã ẩn danh' },
]

// Lọc nhanh theo khoảng điểm
const POINT_RANGES: Record<string, { label: string; min?: number; max?: number }> = {
  gt500: { label: '> 500 điểm', min: 501 },
  '100-500': { label: '100 – 500 điểm', min: 100, max: 500 },
  lt100: { label: '< 100 điểm', max: 99 },
}
const CREATED_OPTIONS = [7, 30, 90] as const

const LIST_ERRORS: Record<string, string> = {
  ...ERROR_MESSAGES,
  FORBIDDEN: 'Bạn không có quyền xem danh sách khách hàng.',
}

type Result = { filterKey: string; items: CustomerListItem[]; meta: CustomerListMeta | null; error: string | null }

type Props = {
  user: { fullName: string; role: string }
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  // Mở màn chi tiết M20 (tab điểm / hộp thoại gộp nếu có)
  onOpenCustomer?: (id: string, opts?: { tab?: 'points'; action?: 'merge' }) => void
}

const fmtVnd = (n: number) => `${fmtPoints(n)} đ`
// Boss: SĐT đầy đủ nhưng che sẵn cùng dạng backend (0912***678), bấm 👁 mới hiện
const maskPhoneDisplay = (p: string) => (p.length >= 7 ? `${p.slice(0, 4)}***${p.slice(-3)}` : p)
const fmtPhone = (p: string) => (/^\d{10}$/.test(p) ? `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}` : p)
const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}
const AVATAR_TONES = ['bg-gradient-to-tr from-[#6366F1] to-[#A855F7]', 'bg-[#004394]', 'bg-[#F59E0B]', 'bg-primary-container', 'bg-[#E11D48]']

export default function CustomerList({ user, onLogout, onNavigate = () => {}, onOpenCustomer = () => {} }: Props) {
  const isBoss = user.role === 'BOSS'
  const [tab, setTab] = useState<CustomerTab>('all')
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [pointRange, setPointRange] = useState('')
  const [createdWithin, setCreatedWithin] = useState<'' | 7 | 30 | 90>('')
  const [sort, setSort] = useState<CustomerSort>('-createdAt')
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState<20 | 50 | 100>(20)
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [revealed, setRevealed] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  const range = POINT_RANGES[pointRange]
  const query: ListCustomersQuery = {
    q: q || undefined,
    tab,
    sort,
    minPoints: range?.min,
    maxPoints: range?.max,
    createdWithinDays: createdWithin || undefined,
    page,
    limit,
  }
  const filterKey = JSON.stringify(query)
  const key = JSON.stringify([filterKey, reload])
  const loading = result?.filterKey !== filterKey
  const meta = result?.meta ?? null // giữ số đếm cũ trong lúc tải để tab không nhảy
  const items = loading ? [] : (result?.items ?? [])
  const error = loading ? null : (result?.error ?? null)
  const hasFilters = Boolean(q || pointRange || createdWithin)

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })

  // Gõ tìm kiếm → chờ 300ms rồi mới gọi API
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(searchText.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchText])

  useEffect(() => {
    const ctrl = new AbortController()
    const params = JSON.parse(filterKey) as ListCustomersQuery
    listCustomers(params, ctrl.signal)
      .then(({ items: rows, meta: m }) => setResult({ filterKey, items: rows, meta: m, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        const message = err instanceof ApiError ? (LIST_ERRORS[err.code] ?? DEFAULT_ERROR) : DEFAULT_ERROR
        setResult((prev) => ({ filterKey, items: [], meta: prev?.meta ?? null, error: message }))
      })
    return () => ctrl.abort()
  }, [key, filterKey])

  // ⌘K / Ctrl+K → con trỏ vào ô tìm kiếm (TC-M19-17)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Đóng menu thao tác dòng khi bấm ra ngoài / Esc
  useEffect(() => {
    if (!menuFor) return
    const close = () => setMenuFor(null)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuFor])

  function logout() {
    clearTokens()
    onLogout()
  }

  const resetPage = () => {
    setPage(1)
    setSelected(new Set())
  }
  function clearFilters() {
    setSearchText('')
    setQ('')
    setPointRange('')
    setCreatedWithin('')
    resetPage()
  }
  // Bấm tiêu đề cột: lần đầu theo chiều mặc định của cột, bấm lại thì đảo chiều
  function toggleSort(field: 'fullName' | 'pointBalance' | 'totalSpent') {
    const asc = field as CustomerSort
    const desc = `-${field}` as CustomerSort
    setSort((s) => (s === asc ? desc : s === desc ? asc : field === 'fullName' ? asc : desc))
    resetPage()
  }
  const toggleReveal = (id: string) =>
    setRevealed((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const toggleSelect = (id: string) =>
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const allSelected = items.length > 0 && items.every((c) => selected.has(c.id))

  const from = meta && meta.total ? (page - 1) * limit + 1 : 0
  const to = meta ? Math.min(page * limit, meta.total) : 0

  return (
    <AdminLayout page="customers" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-16">
        {/* Tiêu đề + nút */}
        <div className="flex flex-col justify-between gap-space-md lg:flex-row lg:items-center">
          <div className="space-y-space-xs">
            <nav aria-label="Đường dẫn" className="flex items-center gap-space-xs text-caption text-on-surface-variant">
              <span>Khách hàng</span>
              <Icon name="chevron_right" size={14} />
              <span className="font-medium text-on-surface">Danh sách hội viên &amp; Khách quầy</span>
            </nav>
            <h1 className="text-headline-xl-mobile text-on-surface md:text-headline-lg">Danh sách khách hàng &amp; Hội viên</h1>
            <p className="max-w-3xl text-body-sm text-on-surface-variant">
              Quản lý cơ sở dữ liệu khách chơi bida, tích điểm thưởng, lịch sử chi tiêu và cấp mã kích hoạt tài khoản di động.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-space-sm">
            {isBoss && (
              <button
                type="button"
                {...COMING_SOON}
                className="flex h-11 cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container-lowest px-space-md text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container"
              >
                <Icon name="file_download" size={20} className="text-on-surface-variant" />
                Xuất file (Excel/CSV)
              </button>
            )}
            <button
              type="button"
              onClick={() => setCreating(true)}
              aria-haspopup="dialog"
              className="flex h-11 cursor-pointer items-center gap-space-xs rounded-lg bg-gradient-to-r from-[#6366F1] to-[#8B5CF6] px-space-lg text-body-sm-medium text-white shadow-md hover:opacity-95"
            >
              <Icon name="person_add" size={20} />+ Tạo khách tại quầy
            </button>
          </div>
        </div>

        {/* 4 KPI */}
        <section aria-label="Chỉ số khách hàng" className="stagger grid grid-cols-1 gap-space-md md:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Tổng khách hàng" value={meta ? fmtPoints(meta.stats.total) : '–'} unit="hội viên" icon="groups" iconCls="bg-[#6366F1]/10 text-[#6366F1]" note="Hồ sơ đang hoạt động" />
          <Kpi label="Khách mới (30 ngày)" value={meta ? fmtPoints(meta.stats.newLast30Days) : '–'} unit="người" icon="person_add_alt" iconCls="bg-primary-fixed text-primary" note="Tạo hồ sơ trong 30 ngày" />
          <Kpi
            label="Khách hoạt động"
            value={meta ? fmtPoints(meta.stats.activeLast7Days) : '–'}
            unit="trong tuần"
            icon="sports_esports"
            iconCls="bg-tertiary-fixed text-tertiary"
            note="Có giao dịch điểm 7 ngày qua"
          />
          <Kpi
            label="Tăng trưởng doanh thu hội viên"
            value="—"
            icon="workspace_premium"
            iconCls="bg-secondary-fixed text-on-secondary-container"
            note="Chưa có dữ liệu hóa đơn"
          />
        </section>

        {/* Thanh công cụ: tìm, tab, lọc nhanh */}
        <section aria-label="Tìm kiếm và lọc" className="space-y-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
          <div className="relative max-w-2xl">
            <Icon name="search" size={20} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-on-surface-variant" />
            <input
              ref={searchRef}
              type="search"
              aria-label="Tìm khách hàng"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              maxLength={100}
              placeholder="Tìm theo SĐT, tên (có/không dấu), mã khách hàng..."
              className="h-11 w-full rounded-lg bg-surface-container-low pr-14 pl-11 text-body-sm text-on-surface focus:ring-2 focus:ring-primary-container focus:outline-none"
            />
            <span className="absolute top-1/2 right-3 -translate-y-1/2 rounded bg-surface-container-highest px-2 py-0.5 text-caption font-semibold text-on-surface-variant">
              ⌘K
            </span>
          </div>

          <div role="tablist" aria-label="Trạng thái khách hàng" className="flex flex-wrap items-center gap-space-xs">
            {TABS.map((t) => {
              const active = tab === t.value
              return (
                <button
                  key={t.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setTab(t.value)
                    resetPage()
                  }}
                  className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-body-sm font-medium transition-colors ${
                    active ? 'bg-primary-container text-on-primary' : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
                  }`}
                >
                  {t.label}{' '}
                  <span
                    className={`rounded-full px-1.5 text-caption ${active ? 'bg-white/20 font-bold' : 'bg-surface-container-highest text-on-surface-variant'}`}
                  >
                    {meta ? fmtPoints(meta.counts[t.value]) : '–'}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-space-sm pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-1 flex items-center gap-1 text-caption text-on-surface-variant">
                <Icon name="tune" size={16} />
                Lọc nhanh:
              </span>
              <FilterSelect
                label="Khoảng điểm"
                value={pointRange}
                onChange={(v) => {
                  setPointRange(v)
                  resetPage()
                }}
                options={[{ value: '', label: 'Tất cả' }, ...Object.entries(POINT_RANGES).map(([value, r]) => ({ value, label: r.label }))]}
              />
              <FilterSelect
                label="Ngày tạo"
                value={String(createdWithin)}
                onChange={(v) => {
                  setCreatedWithin(v ? (Number(v) as 7 | 30 | 90) : '')
                  resetPage()
                }}
                options={[{ value: '', label: 'Tất cả' }, ...CREATED_OPTIONS.map((d) => ({ value: String(d), label: `${d} ngày gần nhất` }))]}
              />
              <FilterSelect label="Lần ghé" value="" onChange={() => {}} disabled options={[{ value: '', label: 'Sắp ra mắt' }]} />
              {range && (
                <Chip
                  onRemove={() => {
                    setPointRange('')
                    resetPage()
                  }}
                  label="Bỏ lọc khoảng điểm"
                >
                  Điểm: <strong>{range.label}</strong>
                </Chip>
              )}
              {createdWithin && (
                <Chip
                  onRemove={() => {
                    setCreatedWithin('')
                    resetPage()
                  }}
                  label="Bỏ lọc ngày tạo"
                >
                  Ngày tạo: <strong>{createdWithin} ngày</strong>
                </Chip>
              )}
            </div>
            {hasFilters && (
              <button type="button" onClick={clearFilters} className="flex cursor-pointer items-center gap-1 text-body-sm font-medium text-error hover:underline">
                <Icon name="refresh" size={16} />
                Xóa bộ lọc
              </button>
            )}
          </div>
        </section>

        {error && (
          <div role="alert" className="animate-slide-down flex items-center justify-between gap-space-sm rounded-xl bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
            <span>{error}</span>
            <button type="button" onClick={() => setReload((r) => r + 1)} className="cursor-pointer font-semibold underline">
              Thử lại
            </button>
          </div>
        )}

        {loading && (
          <div role="status" aria-label="Đang tải danh sách khách hàng" className="space-y-3 rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex animate-pulse items-center gap-3">
                <div className="h-10 w-10 rounded-full bg-surface-container" />
                <div className="h-4 flex-1 rounded bg-surface-container" />
                <div className="h-4 w-24 rounded bg-surface-container" />
                <div className="h-4 w-20 rounded bg-surface-container" />
              </div>
            ))}
          </div>
        )}

        {!loading && !error && items.length === 0 && (
          <div className="flex flex-col items-center justify-center space-y-4 rounded-xl bg-surface-container-lowest p-12 text-center shadow-sm">
            <div className="flex h-20 w-20 items-center justify-center rounded-full bg-surface-container-low text-primary-container">
              <Icon name={hasFilters ? 'person_search' : 'groups'} size={44} />
            </div>
            <div className="max-w-md space-y-1">
              <h2 className="text-headline-sm text-on-surface">{hasFilters ? 'Không tìm thấy khách hàng phù hợp' : 'Chưa có khách hàng nào'}</h2>
              <p className="text-body-sm text-on-surface-variant">
                {hasFilters
                  ? 'Không có kết quả nào cho bộ lọc hiện tại. Thử thay đổi từ khóa số điện thoại hoặc xóa tiêu chí phân loại, hoặc tạo hồ sơ mới cho khách tại quầy.'
                  : 'Tạo hồ sơ cho khách đến quầy để bắt đầu tích điểm.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {hasFilters && (
                <button type="button" onClick={clearFilters} className="flex h-10 cursor-pointer items-center gap-1 rounded-lg bg-primary-container px-space-md text-body-sm-medium text-on-primary shadow-sm">
                  <Icon name="refresh" size={18} />
                  Xóa tất cả bộ lọc
                </button>
              )}
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex h-10 cursor-pointer items-center gap-1 rounded-lg bg-surface-container-low px-space-md text-body-sm-medium text-on-surface hover:bg-surface-container"
              >
                <Icon name="person_add" size={18} />
                Tạo khách tại quầy
              </button>
            </div>
          </div>
        )}

        {!loading && items.length > 0 && meta && (
          <section aria-label="Bảng khách hàng" className="flex flex-col overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
            {selected.size > 0 && (
              <div role="status" className="flex items-center justify-between bg-primary-fixed/40 px-space-md py-2 text-body-sm text-on-surface">
                <span>
                  Đã chọn <strong>{selected.size}</strong> khách hàng
                </span>
                <button type="button" onClick={() => setSelected(new Set())} className="cursor-pointer font-medium text-primary hover:underline">
                  Bỏ chọn
                </button>
              </div>
            )}
            {/* relative: giữ phần tử sr-only (định vị tuyệt đối) trong vùng cuộn, không làm tràn ngang trang */}
            <div className="relative overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="h-12 bg-surface-container-low text-label-badge tracking-wider text-on-surface-variant uppercase">
                    <th className="w-12 px-4 py-3 text-center">
                      <input
                        type="checkbox"
                        aria-label="Chọn tất cả trên trang"
                        checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((c) => c.id)))}
                        className="h-4 w-4 cursor-pointer rounded"
                      />
                    </th>
                    <SortHeader label="Khách hàng" field="fullName" sort={sort} onSort={toggleSort} />
                    <th className="px-4 py-3 font-semibold">Số điện thoại</th>
                    <SortHeader label="Điểm hiện có" field="pointBalance" sort={sort} onSort={toggleSort} right />
                    <SortHeader label="Tổng chi tiêu" field="totalSpent" sort={sort} onSort={toggleSort} right />
                    <th className="px-4 py-3 text-center font-semibold">Số lần ghé</th>
                    <th className="px-4 py-3 font-semibold">Lần ghé cuối</th>
                    <th className="px-4 py-3 text-center font-semibold">Trạng thái</th>
                    <th className="w-20 px-4 py-3 text-right font-semibold">
                      <span className="sr-only">Thao tác</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container">
                  {items.map((c, i) => (
                    <Row
                      key={c.id}
                      c={c}
                      tone={AVATAR_TONES[i % AVATAR_TONES.length]}
                      isBoss={isBoss}
                      revealed={revealed.has(c.id)}
                      onReveal={() => toggleReveal(c.id)}
                      selected={selected.has(c.id)}
                      onSelect={() => toggleSelect(c.id)}
                      menuOpen={menuFor === c.id}
                      onMenu={() => setMenuFor((m) => (m === c.id ? null : c.id))}
                      onOpen={(opts) => {
                        setMenuFor(null)
                        onOpenCustomer(c.id, opts)
                      }}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-col justify-between gap-space-sm border-t border-surface-container bg-surface-container-lowest px-space-md py-3.5 sm:flex-row sm:items-center">
              <div className="flex flex-wrap items-center gap-4 text-body-sm text-on-surface-variant">
                <span>
                  Hiển thị{' '}
                  <strong>
                    {from} - {to}
                  </strong>{' '}
                  trên <strong>{fmtPoints(meta.total)}</strong> khách hàng
                </span>
                <label className="flex items-center gap-2">
                  Số dòng:
                  <select
                    value={limit}
                    onChange={(e) => {
                      setLimit(Number(e.target.value) as 20 | 50 | 100)
                      resetPage()
                    }}
                    className="h-8 rounded bg-surface-container-low px-2 text-body-sm text-on-surface"
                  >
                    {[20, 50, 100].map((n) => (
                      <option key={n} value={n}>
                        {n} dòng / trang
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <Pagination page={page} pages={Math.max(1, Math.ceil(meta.total / limit))} onPage={(p) => setPage(p)} />
            </div>
          </section>
        )}
      </div>

      {creating && (
        <CreateCustomerModal
          onClose={() => setCreating(false)}
          onCreated={() => setReload((r) => r + 1)}
          onOpenExisting={(c) => {
            setCreating(false)
            onOpenCustomer(c.id)
          }}
          onUseExisting={(c) => {
            // Hiện đúng hồ sơ cũ trong danh sách
            setCreating(false)
            setTab('all')
            setPointRange('')
            setCreatedWithin('')
            setSearchText(c.customerCode)
            setQ(c.customerCode)
            resetPage()
          }}
        />
      )}
    </AdminLayout>
  )
}

function Kpi({ label, value, unit, icon, iconCls, note }: { label: string; value: string; unit?: string; icon: string; iconCls: string; note: string }) {
  return (
    <div className="card-hover relative flex flex-col justify-between overflow-hidden rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <p className="text-body-sm text-on-surface-variant">{label}</p>
          <div className="flex items-baseline gap-2">
            <span className="text-kpi-number tracking-tight text-on-surface">{value}</span>
            {unit && <span className="text-caption text-on-surface-variant">{unit}</span>}
          </div>
        </div>
        <div className={`flex h-10 w-10 items-center justify-center rounded-lg ${iconCls}`}>
          <Icon name={icon} size={22} />
        </div>
      </div>
      <p className="mt-3 text-caption text-on-surface-variant">{note}</p>
    </div>
  )
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  disabled = false,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
  disabled?: boolean
}) {
  return (
    <label
      title={disabled ? 'Sắp ra mắt: cần dữ liệu hóa đơn' : undefined}
      className={`relative flex h-9 items-center gap-1 rounded-lg bg-surface-container-low pr-8 pl-3 text-body-sm text-on-surface ${
        disabled ? 'cursor-not-allowed opacity-60' : 'hover:bg-surface-container'
      }`}
    >
      <span className="whitespace-nowrap">{label}:</span>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="cursor-pointer appearance-none bg-transparent font-semibold focus:outline-none disabled:cursor-not-allowed"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="expand_more" size={16} className="pointer-events-none absolute right-2 text-on-surface-variant" />
    </label>
  )
}

function Chip({ children, onRemove, label }: { children: ReactNode; onRemove: () => void; label: string }) {
  return (
    <span className="flex h-9 items-center gap-1.5 rounded-lg bg-secondary-fixed px-3 text-body-sm text-on-secondary-fixed">
      <span>{children}</span>
      <button type="button" onClick={onRemove} aria-label={label} className="flex cursor-pointer items-center hover:text-error">
        <Icon name="close" size={16} />
      </button>
    </span>
  )
}

function SortHeader({
  label,
  field,
  sort,
  onSort,
  right = false,
}: {
  label: string
  field: 'fullName' | 'pointBalance' | 'totalSpent'
  sort: CustomerSort
  onSort: (f: 'fullName' | 'pointBalance' | 'totalSpent') => void
  right?: boolean
}) {
  const dir = sort === field ? 'ascending' : sort === `-${field}` ? 'descending' : 'none'
  return (
    <th aria-sort={dir} className={`px-4 py-3 font-semibold ${right ? 'text-right' : ''}`}>
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`inline-flex cursor-pointer items-center gap-1 uppercase hover:text-on-surface ${right ? 'justify-end' : ''}`}
      >
        {label}
        <Icon
          name={dir === 'ascending' ? 'arrow_upward' : dir === 'descending' ? 'arrow_downward' : 'unfold_more'}
          size={16}
          className={dir === 'none' ? '' : 'text-primary'}
        />
      </button>
    </th>
  )
}

function StatusBadge({ c }: { c: CustomerListItem }) {
  if (c.status === 'MERGED')
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-tertiary-fixed px-2.5 py-1 text-label-badge whitespace-nowrap text-tertiary">
        <Icon name="call_merge" size={14} />
        Đã gộp
      </span>
    )
  if (c.status === 'ANONYMIZED')
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-surface-container-high px-2.5 py-1 text-label-badge whitespace-nowrap text-on-surface-variant">
        <Icon name="shield" size={14} />
        Đã ẩn danh
      </span>
    )
  return (
    <div className="flex flex-col items-center gap-0.5">
      {c.hasAccount ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-[#ECFDF5] px-2.5 py-1 text-label-badge whitespace-nowrap text-[#047857]">
          <Icon name="check_circle" size={14} />
          Đã kích hoạt
        </span>
      ) : (
        <>
          <span className="inline-flex items-center gap-1 rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-label-badge whitespace-nowrap text-[#B45309]">
            <Icon name="hourglass_top" size={14} />
            Chưa kích hoạt
          </span>
          {/* UC-60: gửi lại OTP kích hoạt – chưa làm */}
          <button type="button" {...COMING_SOON} className="mt-0.5 flex cursor-pointer items-center gap-0.5 text-caption font-semibold text-primary-container hover:underline">
            <Icon name="send" size={13} />
            Gửi lại OTP
          </button>
        </>
      )}
      {c.status === 'LOCKED' && (
        <span className="inline-flex items-center gap-1 rounded-full bg-error-container px-2 py-0.5 text-caption font-semibold whitespace-nowrap text-on-error-container">
          <Icon name="lock" size={12} />
          Đã khoá
        </span>
      )}
    </div>
  )
}

function Row({
  c,
  tone,
  isBoss,
  revealed,
  onReveal,
  selected,
  onSelect,
  menuOpen,
  onMenu,
  onOpen,
}: {
  c: CustomerListItem
  tone: string
  isBoss: boolean
  revealed: boolean
  onReveal: () => void
  selected: boolean
  onSelect: () => void
  menuOpen: boolean
  onMenu: () => void
  onOpen: (opts?: { tab?: 'points'; action?: 'merge' }) => void
}) {
  const merged = c.status === 'MERGED'
  const anonymized = c.status === 'ANONYMIZED'
  const muted = merged || anonymized
  // Backend đã che (Staff) khi SĐT có dấu *
  const serverMasked = Boolean(c.phone?.includes('*'))
  return (
    <tr className={`transition-colors hover:bg-surface-container-low/50 ${merged ? 'bg-surface-container-lowest/60' : ''}`}>
      <td className="px-4 py-3.5 text-center">
        <input type="checkbox" aria-label={`Chọn ${c.customerCode}`} checked={selected} onChange={onSelect} className="h-4 w-4 cursor-pointer rounded" />
      </td>
      <td className="min-w-[290px] px-4 py-3.5">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-body-sm font-bold shadow-xs ${
              muted ? 'bg-surface-container-highest text-on-surface-variant' : `${tone} text-white`
            }`}
          >
            {anonymized ? <Icon name="person_off" size={20} /> : initials(c.fullName)}
          </div>
          <div className="flex min-w-0 flex-col">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpen()}
                className={`cursor-pointer truncate text-left text-body-semibold hover:underline ${merged ? 'text-on-surface-variant line-through' : 'text-on-surface'}`}
              >
                {c.fullName}
              </button>
              {!muted && (
                <span className="shrink-0 rounded-full bg-surface-container-high px-2 py-0.5 text-label-badge text-on-surface-variant">{tierLabel(c.customerTier)}</span>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-caption text-on-surface-variant">
              <span className="font-mono">{c.customerCode}</span>
              {merged && c.mergedIntoCode && <span>→ sang {c.mergedIntoCode}</span>}
            </div>
          </div>
        </div>
      </td>
      <td className="px-4 py-3.5">
        {!c.phone ? (
          <span className="text-body-sm text-on-surface-variant">—</span>
        ) : serverMasked ? (
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-body-sm font-medium text-on-surface-variant">{c.phone}</span>
            <span title="Bị ẩn theo quyền thu ngân quầy" className="text-on-surface-variant">
              <Icon name="visibility_off" size={18} />
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <span className={`font-mono text-body-sm font-medium whitespace-nowrap ${muted ? 'text-on-surface-variant' : 'text-on-surface'}`}>
              {revealed ? fmtPhone(c.phone) : maskPhoneDisplay(c.phone)}
            </span>
            {isBoss && (
              <button
                type="button"
                onClick={onReveal}
                aria-label={revealed ? `Ẩn SĐT ${c.customerCode}` : `Hiện đầy đủ SĐT ${c.customerCode}`}
                aria-pressed={revealed}
                className="cursor-pointer text-on-surface-variant hover:text-primary"
              >
                <Icon name={revealed ? 'visibility_off' : 'visibility'} size={18} />
              </button>
            )}
          </div>
        )}
      </td>
      <td className="px-4 py-3.5 text-right">
        {muted ? (
          <span className="text-body-sm whitespace-nowrap text-on-surface-variant">{fmtPoints(c.pointBalance)} điểm</span>
        ) : (
          <span
            className={`inline-block rounded px-2 py-1 text-body-sm font-semibold whitespace-nowrap ${
              c.pointBalance > 500 ? 'bg-[#6366F1]/10 text-[#6366F1]' : 'bg-surface-container text-on-surface'
            }`}
          >
            {fmtPoints(c.pointBalance)} điểm
          </span>
        )}
      </td>
      <td className={`px-4 py-3.5 text-right text-body-sm whitespace-nowrap ${muted ? 'text-on-surface-variant' : 'font-semibold text-on-surface'}`}>
        {fmtVnd(c.totalSpent)}
      </td>
      <td className="px-4 py-3.5 text-center text-body-sm whitespace-nowrap text-on-surface">{fmtPoints(c.totalVisits)} lượt</td>
      <td className="px-4 py-3.5 text-body-sm text-on-surface-variant" title="Chưa có dữ liệu hóa đơn">
        —
      </td>
      <td className="px-4 py-3.5 text-center">
        <StatusBadge c={c} />
      </td>
      <td className="relative px-4 py-3.5 text-right">
        <button
          type="button"
          aria-label={`Thao tác ${c.customerCode}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => {
            e.stopPropagation()
            onMenu()
          }}
          className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
        >
          <Icon name="more_vert" size={20} />
        </button>
        {menuOpen && (
          <div
            role="menu"
            aria-label={`Thao tác ${c.customerCode}`}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-12 right-4 z-30 w-56 rounded-xl bg-surface-container-lowest py-1 text-left shadow-xl"
          >
            <MenuItem icon="account_circle" label="Xem hồ sơ chi tiết" onClick={() => onOpen()} />
            {/* Tạo hóa đơn: màn M16 chưa có */}
            <MenuItem icon="receipt_long" label="Tạo hóa đơn POS" className="font-medium text-primary-container" />
            <MenuItem icon="history" label="Lịch sử tích điểm" onClick={() => onOpen({ tab: 'points' })} />
            {/* Gộp hồ sơ (UC-61): chỉ Boss, hồ sơ còn hoạt động */}
            {isBoss && !muted && (
              <>
                <div className="my-1 h-px bg-surface-container" />
                <MenuItem icon="merge" label="Gộp vào tài khoản khác" className="text-error" onClick={() => onOpen({ action: 'merge' })} />
              </>
            )}
          </div>
        )}
      </td>
    </tr>
  )
}

function MenuItem({ icon, label, className = 'text-on-surface', onClick }: { icon: string; label: string; className?: string; onClick?: () => void }) {
  return (
    <button type="button" role="menuitem" {...(onClick ? { onClick } : COMING_SOON)} className={`flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-body-sm hover:bg-surface-container ${className}`}>
      <Icon name={icon} size={18} />
      {label}
    </button>
  )
}

// Trang: 1 2 3 … N (tối đa 5 nút quanh trang hiện tại)
function Pagination({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  const nums = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages))
  const list = [...nums].sort((a, b) => a - b)
  return (
    <nav aria-label="Phân trang" className="flex items-center gap-1 self-center">
      <button
        type="button"
        aria-label="Trang trước"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded text-on-surface hover:bg-surface-container disabled:cursor-not-allowed disabled:text-on-surface-variant/40"
      >
        <Icon name="chevron_left" size={18} />
      </button>
      {list.map((p, i) => (
        <span key={p} className="flex items-center gap-1">
          {i > 0 && p - list[i - 1] > 1 && <span className="px-1 text-on-surface-variant">...</span>}
          <button
            type="button"
            aria-label={`Trang ${p}`}
            aria-current={p === page ? 'page' : undefined}
            onClick={() => onPage(p)}
            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded text-body-sm font-medium ${
              p === page ? 'bg-primary-container text-on-primary' : 'text-on-surface hover:bg-surface-container'
            }`}
          >
            {p}
          </button>
        </span>
      ))}
      <button
        type="button"
        aria-label="Trang sau"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded text-on-surface hover:bg-surface-container disabled:cursor-not-allowed disabled:text-on-surface-variant/40"
      >
        <Icon name="chevron_right" size={18} />
      </button>
    </nav>
  )
}
