import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import {
  CATEGORY_LABEL,
  createCatalogItem,
  createTable,
  deleteCatalogItem,
  listCatalogItems,
  listTables,
  setCatalogItemStatus,
  setTableStatus,
  updateCatalogItem,
  updateTable,
  uploadCatalogImage,
} from '../../api/catalog'
import type { ItemListMeta, PlayTable, ServiceCategory, ServiceItem, TableArea, TableStatus, TableSummary } from '../../api/catalog'
import { Icon } from '../../components/Icon'
import { fmtPoints, fmtTime } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn M18 "Danh mục dịch vụ & Bàn chơi" (UC-B01) theo Stitch 034344a7f7004e7599ce5b02e553e12a.
// - Boss: thêm / sửa / ngừng bán / xoá (món chưa có hóa đơn), thêm bàn, đổi giá, bảo trì. Staff: chỉ xem (TC-M18-15).
// - "Tỷ lệ tích điểm VIP 10% / 5%" trên thiết kế mâu thuẫn F-01 (tỷ lệ theo cấu hình điểm) → chỉ chọn Tích điểm / Không tích điểm.
// - Chi tiết kỹ thuật bàn (sưởi nhiệt, giờ vàng theo khu…) chưa có đặc tả → không hiển thị.

const LIMIT = 10
const SEARCH_DEBOUNCE_MS = 300
const IMAGE_MAX = 2 * 1024 * 1024
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const UNITS = ['Ly', 'Lon', 'Chai', 'Chiếc', 'Tô', 'Đĩa', 'Viên', 'Phần']
const AREA_LABEL: Record<TableArea, string> = { POCKET: 'Khu Bàn Pocket (Bida Lỗ)', CARAM: 'Khu Bàn Carom (3 Băng)' }
const fmtVnd = (n: number) => `${fmtPoints(n)} đ`
const pad2 = (n: number) => String(n).padStart(2, '0')
const displayCode = (c: string) => c.replace(/^([A-Z]+)(\d+)$/, '$1.$2')

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void }
type Tab = 'items' | 'tables'
type ItemsResult = { key: string; items: ServiceItem[]; meta: ItemListMeta | null; error: string | null }
type TablesResult = { key: number; items: PlayTable[]; summary: TableSummary | null; error: string | null }
type ModalState =
  | { kind: 'item'; item: ServiceItem | null }
  | { kind: 'deleteItem'; item: ServiceItem }
  | { kind: 'table'; table: PlayTable | null; area: TableArea }
  | { kind: 'tableStatus'; table: PlayTable }
  | null

export default function CatalogManager({ user, onLogout, onNavigate = () => {} }: Props) {
  const isBoss = user.role === 'BOSS'
  const [tab, setTab] = useState<Tab>('items')
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [category, setCategory] = useState<'' | ServiceCategory>('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [itemsRes, setItemsRes] = useState<ItemsResult | null>(null)
  const [tablesRes, setTablesRes] = useState<TablesResult | null>(null)
  const [modal, setModal] = useState<ModalState>(null)
  const [toast, setToast] = useState<{ title: string; msg: string; error?: boolean } | null>(null)

  const key = JSON.stringify([{ q: q || undefined, category: category || undefined, page, limit: LIMIT }, reload])
  const itemsLoading = itemsRes?.key !== key
  const meta = itemsRes?.meta ?? null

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
    const [query] = JSON.parse(key) as [Parameters<typeof listCatalogItems>[0]]
    listCatalogItems(query, ctrl.signal)
      .then(({ items, meta: m }) => setItemsRes({ key, items, meta: m, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setItemsRes((prev) => ({ key, items: [], meta: prev?.meta ?? null, error: genericError(err) }))
      })
    return () => ctrl.abort()
  }, [key])

  useEffect(() => {
    const ctrl = new AbortController()
    listTables({}, ctrl.signal)
      .then(({ items, summary }) => setTablesRes({ key: reload, items, summary, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setTablesRes({ key: reload, items: [], summary: null, error: genericError(err) })
      })
    return () => ctrl.abort()
  }, [reload])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  // Đọc ref khi hàm được gọi (không đọc lúc render)
  const authCheck = (err: unknown) => handleAuth.current(err)
  const done = (msg: string) => {
    setModal(null)
    setToast({ title: 'Cập nhật thành công', msg })
    setReload((r) => r + 1)
  }
  const fail = (err: unknown) => {
    if (!handleAuth.current(err)) setToast({ title: 'Không thực hiện được', msg: genericError(err), error: true })
  }
  async function toggleItem(it: ServiceItem) {
    try {
      const r = await setCatalogItemStatus(it.id, it.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE')
      done(r.status === 'ACTIVE' ? `Đã mở bán lại "${r.name}". Món hiện lại ở quầy POS.` : `Đã ngừng bán "${r.name}". Món không còn hiện ở quầy POS.`)
    } catch (err) {
      fail(err)
    }
  }

  const items = itemsLoading ? [] : (itemsRes?.items ?? [])
  const itemsError = itemsLoading ? null : (itemsRes?.error ?? null)
  const tables = tablesRes?.items ?? []
  const summary = tablesRes?.summary ?? null
  const stats = meta?.stats ?? null
  const totalPages = meta ? Math.max(1, Math.ceil(meta.total / LIMIT)) : 1
  const totalItemsCount = stats?.totalItems ?? 0

  return (
    <AdminLayout page="catalog" user={user} onNavigate={onNavigate} onLogout={() => { clearTokens(); onLogout() }}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        <div className="flex flex-col justify-between gap-space-md xl:flex-row xl:items-end">
          <div>
            <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
              <span>Hệ thống</span>
              <Icon name="chevron_right" size={14} />
              <span>Bảng giá &amp; Bàn chơi</span>
              <Icon name="chevron_right" size={14} />
              <span className="text-label-badge text-on-surface">Danh mục cấu hình</span>
            </nav>
            <h1 className="mt-1 text-headline-xl tracking-tight text-primary">Danh mục dịch vụ &amp; Bàn bida</h1>
            <p className="mt-1 max-w-2xl text-body-sm text-on-surface-variant">
              Quản lý đơn giá bàn Carom, Pocket, menu đồ uống, phụ kiện cơ bida đồng bộ toàn quầy POS.
              {!isBoss && ' Bạn đang ở chế độ chỉ xem.'}
            </p>
          </div>
        </div>

        {toast && (
          <div role={toast.error ? 'alert' : 'status'} className={`flex items-start gap-space-sm rounded-xl px-space-md py-space-sm text-body-sm ${toast.error ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed text-on-primary-fixed'}`}>
            <Icon name={toast.error ? 'error' : 'check'} size={18} />
            <span>
              <strong className="block font-semibold">{toast.title}</strong>
              {toast.msg}
            </span>
          </div>
        )}

        {/* KPI */}
        <section aria-label="Tổng quan danh mục" className="stagger grid grid-cols-1 gap-space-md md:grid-cols-3">
          <Kpi icon="category" label="Tổng dịch vụ & bàn" value={stats ? fmtPoints(stats.totalItems + stats.totalTables) : '–'} unit="mục" />
          <Kpi icon="storefront" label="Đang kinh doanh" value={stats ? fmtPoints(stats.activeItems + stats.activeTables) : '–'} unit="mục" />
          <div className="card-hover rounded-2xl bg-surface-container-lowest p-space-md shadow-sm" aria-label="Quy mô sàn đấu">
            <div className="flex items-center gap-space-sm text-body-sm text-on-surface-variant">
              <Icon name="sports_cricket" size={20} className="text-primary" /> Quy mô sàn đấu
            </div>
            <p className="mt-space-sm text-kpi-number text-on-surface">
              {stats?.pocketTables ?? '–'} <span className="text-body-sm text-on-surface-variant">Pocket</span> / {stats?.caramTables ?? '–'}{' '}
              <span className="text-body-sm text-on-surface-variant">Carom</span>
            </p>
          </div>
        </section>

        {/* Tab */}
        <div role="tablist" aria-label="Danh mục" className="flex gap-space-sm border-b border-surface-container">
          {(
            [
              ['items', 'local_cafe', 'Dịch vụ & Menu F&B', totalItemsCount],
              ['tables', 'sports_bar', 'Quản lý Bàn chơi (Pocket & Carom)', summary?.total ?? tables.length],
            ] as const
          ).map(([value, icon, label, count]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => setTab(value)}
              className={`-mb-px flex cursor-pointer items-center gap-2 border-b-2 px-space-md py-space-sm text-body-sm font-semibold ${
                tab === value ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <Icon name={icon} size={18} />
              {label}
              <span className="rounded-full bg-surface-container px-2 text-caption">{count}</span>
            </button>
          ))}
        </div>

        {tab === 'items' ? (
          <section aria-label="Danh sách hàng hóa & Dịch vụ quầy" className="space-y-space-md">
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative block w-full sm:w-72">
                <span className="sr-only">Tìm dịch vụ</span>
                <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                <input
                  type="search"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Tìm theo tên hoặc SKU..."
                  className="w-full rounded-lg bg-surface-container-lowest py-2 pr-3 pl-9 text-body-sm shadow-sm focus:ring-1 focus:ring-primary-container focus:outline-none"
                />
              </label>
              <label className="flex items-center gap-1 rounded-lg bg-surface-container-lowest px-3 py-2 shadow-sm">
                <span className="sr-only">Nhóm phân loại</span>
                <select
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value as '' | ServiceCategory)
                    setPage(1)
                  }}
                  className="cursor-pointer bg-transparent text-body-sm focus:outline-none"
                >
                  <option value="">Tất cả nhóm</option>
                  {(Object.keys(CATEGORY_LABEL) as ServiceCategory[]).map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABEL[c]}
                    </option>
                  ))}
                </select>
              </label>
              {isBoss && (
                <button
                  type="button"
                  onClick={() => setModal({ kind: 'item', item: null })}
                  className="ml-auto flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm font-semibold text-on-primary shadow-md"
                >
                  <Icon name="add_circle" size={18} /> Thêm dịch vụ mới
                </button>
              )}
            </div>
            <p className="flex items-center gap-2 rounded-lg bg-secondary-fixed/40 px-space-md py-2 text-caption text-on-surface">
              <Icon name="info" size={16} className="text-secondary" />
              Dịch vụ đã có hóa đơn không thể xóa vĩnh viễn nhằm đảm bảo toàn vẹn dữ liệu sổ sách kế toán.
            </p>
            <Banner msg={itemsError} />
            <div className="overflow-x-auto rounded-2xl bg-surface-container-lowest shadow-sm">
              <table className="w-full min-w-[860px] text-left text-body-sm">
                <thead className="bg-surface-container-low text-caption font-semibold text-on-surface-variant uppercase">
                  <tr>
                    <th className="px-space-md py-3">#</th>
                    <th className="px-space-md py-3">Tên dịch vụ &amp; Mã SKU</th>
                    <th className="px-space-md py-3">Phân nhóm</th>
                    <th className="px-space-md py-3">Đơn vị</th>
                    <th className="px-space-md py-3 text-right">Đơn giá niêm yết</th>
                    <th className="px-space-md py-3">Tích điểm</th>
                    <th className="px-space-md py-3">Trạng thái bán</th>
                    {isBoss && <th className="px-space-md py-3 text-right">Thao tác</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container">
                  {itemsLoading && (
                    <tr>
                      <td colSpan={8} className="px-space-md py-space-lg text-center text-on-surface-variant">
                        Đang tải danh mục…
                      </td>
                    </tr>
                  )}
                  {!itemsLoading && !itemsError && items.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-space-md py-space-lg text-center text-on-surface-variant">
                        Chưa có dịch vụ nào khớp bộ lọc.
                      </td>
                    </tr>
                  )}
                  {items.map((it, i) => (
                    <tr key={it.id} aria-label={it.name} className={it.status === 'INACTIVE' ? 'bg-surface-container-low/60 text-on-surface-variant' : ''}>
                      <td className="px-space-md py-3 text-caption">{pad2((page - 1) * LIMIT + i + 1)}</td>
                      <td className="px-space-md py-3">
                        <div className="flex items-center gap-space-sm">
                          {it.imageUrl ? (
                            <img src={it.imageUrl} alt="" className="h-9 w-9 rounded-lg object-cover" />
                          ) : (
                            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-surface-container">
                              <Icon name={it.category === 'DRINK' ? 'local_cafe' : it.category === 'FOOD' ? 'ramen_dining' : 'sports_cricket'} size={18} className="text-outline" />
                            </span>
                          )}
                          <div>
                            <p className="font-semibold text-on-surface">{it.name}</p>
                            <p className="text-caption text-on-surface-variant">SKU: {it.sku}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-space-md py-3">{CATEGORY_LABEL[it.category]}</td>
                      <td className="px-space-md py-3">Theo món ({it.unit})</td>
                      <td className="px-space-md py-3 text-right font-semibold">{fmtVnd(it.unitPrice)}</td>
                      <td className="px-space-md py-3">
                        {it.isPointEligible ? (
                          <span className="inline-flex items-center gap-1 text-primary">
                            <Icon name="verified" size={16} /> Tích điểm
                          </span>
                        ) : (
                          <span className="text-on-surface-variant">Không tích điểm</span>
                        )}
                      </td>
                      <td className="px-space-md py-3">
                        <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${it.status === 'ACTIVE' ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-surface-container-high text-on-surface-variant'}`}>
                          {it.status === 'ACTIVE' ? 'Đang bán' : 'Ngừng bán'}
                        </span>
                      </td>
                      {isBoss && (
                        <td className="px-space-md py-3">
                          <div className="flex justify-end gap-1">
                            <IconBtn icon="edit_note" label={`Sửa ${it.name}`} onClick={() => setModal({ kind: 'item', item: it })} />
                            {it.status === 'ACTIVE' ? (
                              <IconBtn icon="block" label={`Ngừng bán ${it.name}`} onClick={() => toggleItem(it)} />
                            ) : (
                              <IconBtn icon="replay" label={`Mở bán lại ${it.name}`} onClick={() => toggleItem(it)} />
                            )}
                            {it.hasInvoices ? (
                              <span title="Dịch vụ đã có lịch sử hóa đơn - chỉ có thể chuyển sang Ngừng bán">
                                <IconBtn icon="delete_forever" label={`Xóa ${it.name}`} disabled />
                              </span>
                            ) : (
                              <IconBtn icon="delete_forever" label={`Xóa ${it.name}`} onClick={() => setModal({ kind: 'deleteItem', item: it })} />
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {meta && meta.total > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-on-surface-variant">
                <span>
                  Hiển thị {(page - 1) * LIMIT + 1} - {Math.min(page * LIMIT, meta.total)} trên {meta.total} mục dịch vụ
                </span>
                <div className="flex items-center gap-1">
                  <IconBtn icon="chevron_left" label="Trang trước" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} />
                  <span className="px-2">
                    {page} / {totalPages}
                  </span>
                  <IconBtn icon="chevron_right" label="Trang sau" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} />
                </div>
              </div>
            )}
          </section>
        ) : (
          <section aria-label="Quản lý bàn chơi" className="space-y-space-lg">
            <Banner msg={tablesRes?.error ?? null} />
            {(['POCKET', 'CARAM'] as TableArea[]).map((area) => {
              const list = tables.filter((t) => t.area === area)
              const rate = list[0]?.hourlyRate
              return (
                <div key={area} aria-label={AREA_LABEL[area]} role="region" className="space-y-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-space-sm">
                    <div>
                      <h2 className="flex items-center gap-2 text-headline-sm text-on-surface">
                        <Icon name={area === 'POCKET' ? 'album' : 'radio_button_checked'} size={22} className="text-primary" />
                        {AREA_LABEL[area]}
                        <span className="rounded-full bg-surface-container px-2 text-caption">{list.length} Bàn</span>
                      </h2>
                      {rate && <p className="text-caption text-on-surface-variant">Giá gốc: {fmtPoints(rate)}đ/giờ</p>}
                    </div>
                    {isBoss && (
                      <button
                        type="button"
                        onClick={() => setModal({ kind: 'table', table: null, area })}
                        className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container px-3 py-2 text-body-sm font-semibold text-primary hover:bg-surface-container-high"
                      >
                        <Icon name="add" size={18} /> Thêm bàn {area === 'POCKET' ? 'Pocket' : 'Carom'}
                      </button>
                    )}
                  </div>
                  {list.length === 0 ? (
                    <p className="text-body-sm text-on-surface-variant">Chưa có bàn nào.</p>
                  ) : (
                    <ul className="grid grid-cols-1 gap-space-md sm:grid-cols-2 xl:grid-cols-3">
                      {list.map((t) => (
                        <TableCard key={t.id} t={t} isBoss={isBoss} onEdit={() => setModal({ kind: 'table', table: t, area })} onStatus={() => setModal({ kind: 'tableStatus', table: t })} />
                      ))}
                    </ul>
                  )}
                </div>
              )
            })}
          </section>
        )}
      </div>

      {modal?.kind === 'item' && <ItemForm item={modal.item} onClose={() => setModal(null)} onDone={done} onAuth={authCheck} />}
      {modal?.kind === 'deleteItem' && (
        <ConfirmDelete
          item={modal.item}
          onClose={() => setModal(null)}
          onConfirm={async () => {
            try {
              await deleteCatalogItem(modal.item.id)
              done(`Đã xóa "${modal.item.name}" khỏi danh mục.`)
            } catch (err) {
              setModal(null)
              fail(err)
            }
          }}
        />
      )}
      {modal?.kind === 'table' && <TableForm table={modal.table} area={modal.area} onClose={() => setModal(null)} onDone={done} onAuth={authCheck} />}
      {modal?.kind === 'tableStatus' && <TableStatusForm table={modal.table} onClose={() => setModal(null)} onDone={done} onAuth={authCheck} />}
    </AdminLayout>
  )
}

function Kpi({ icon, label, value, unit }: { icon: string; label: string; value: string; unit: string }) {
  return (
    <div className="card-hover rounded-2xl bg-surface-container-lowest p-space-md shadow-sm" aria-label={label}>
      <div className="flex items-center gap-space-sm text-body-sm text-on-surface-variant">
        <Icon name={icon} size={20} className="text-primary" /> {label}
      </div>
      <p className="mt-space-sm text-kpi-number text-on-surface">
        {value} <span className="text-body-sm text-on-surface-variant">{unit}</span>
      </p>
    </div>
  )
}

function IconBtn({ icon, label, onClick, disabled = false }: { icon: string; label: string; onClick?: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
    >
      <Icon name={icon} size={18} />
    </button>
  )
}

const LIVE_META: Record<PlayTable['liveStatus'], { label: string; cls: string }> = {
  AVAILABLE: { label: 'Bàn trống sẵn sàng', cls: 'bg-primary-fixed text-on-primary-fixed' },
  PLAYING: { label: 'Có khách', cls: 'bg-secondary-container text-on-secondary-container' },
  RESERVED: { label: 'Đã đặt', cls: 'bg-tertiary-fixed text-tertiary' },
  MAINTENANCE: { label: 'Bảo trì', cls: 'bg-error-container text-on-error-container' },
  INACTIVE: { label: 'Ngừng dùng', cls: 'bg-surface-container-high text-on-surface-variant' },
}

function TableCard({ t, isBoss, onEdit, onStatus }: { t: PlayTable; isBoss: boolean; onEdit: () => void; onStatus: () => void }) {
  const meta = LIVE_META[t.liveStatus]
  const h = t.session ? `${Math.floor(t.session.elapsedMinutes / 60)}h${pad2(t.session.elapsedMinutes % 60)}p` : ''
  const label = t.liveStatus === 'PLAYING' ? `${meta.label} (${h})` : t.liveStatus === 'RESERVED' && t.reservation ? `Đã đặt lúc ${fmtTime(t.reservation.reserveAt)}` : meta.label
  return (
    <li aria-label={`Bàn ${displayCode(t.tableCode)}`} className="space-y-2 rounded-xl border border-surface-container p-space-md">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-headline-sm font-bold text-on-surface">{displayCode(t.tableCode)}</p>
          <p className="text-caption text-on-surface-variant">{t.name || '—'}</p>
        </div>
        <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${meta.cls}`}>{label}</span>
      </div>
      <p className="text-body-sm">
        Đơn giá áp dụng: <strong>{fmtVnd(t.hourlyRate)}/h</strong>
      </p>
      <p className="text-caption text-on-surface-variant">
        {t.liveStatus === 'PLAYING'
          ? `Hóa đơn ${t.session?.invoiceCode ?? ''}${t.session?.customerName ? ` • ${t.session.customerName}` : ''}`
          : t.liveStatus === 'RESERVED'
            ? `Khách giữ: ${t.reservation?.customerName ?? ''} • cọc ${fmtVnd(t.reservation?.depositAmount ?? 0)}`
            : t.liveStatus === 'MAINTENANCE'
              ? `${t.maintenanceNote ?? 'Đang bảo trì'}${t.maintenanceUntil ? ` • dự kiến xong ${fmtTime(t.maintenanceUntil)}` : ''}`
              : t.liveStatus === 'INACTIVE'
                ? 'Không hiển thị ở quầy POS'
                : 'Sẵn sàng nhận khách'}
      </p>
      {isBoss && (
        <div className="flex justify-end gap-1 border-t border-surface-container pt-2">
          <IconBtn icon="edit" label={`Sửa bàn ${displayCode(t.tableCode)}`} onClick={onEdit} />
          <IconBtn icon="settings" label={`Trạng thái bàn ${displayCode(t.tableCode)}`} onClick={onStatus} />
        </div>
      )}
    </li>
  )
}

// ---------------- Hộp thoại ----------------

type FormProps<T> = { onClose: () => void; onDone: (msg: string) => void; onAuth: (err: unknown) => boolean } & T
type Errors = Partial<Record<string, string>>

function apiErrors(err: unknown): { fields: Errors; banner: string | null } {
  if (err instanceof ApiError && (err.code === 'VALIDATION_ERROR' || err.code === 'DUPLICATE')) {
    const fields: Errors = {}
    for (const d of err.details) if (d.field) fields[d.field.replace(/^body\./, '')] = String(d.message ?? '')
    if (Object.keys(fields).length) return { fields, banner: null }
  }
  return { fields: {}, banner: genericError(err) }
}

function ItemForm({ item, onClose, onDone, onAuth }: FormProps<{ item: ServiceItem | null }>) {
  const [f, setF] = useState({
    name: item?.name ?? '',
    sku: item?.sku ?? '',
    category: (item?.category ?? '') as '' | ServiceCategory,
    unit: item?.unit ?? '',
    unitPrice: item ? String(item.unitPrice) : '',
    isPointEligible: item?.isPointEligible ?? true,
    imageUrl: item?.imageUrl ?? null,
  })
  const [errors, setErrors] = useState<Errors>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)

  async function pickImage(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!IMAGE_TYPES.includes(file.type)) return setErrors((p) => ({ ...p, image: 'Chỉ nhận ảnh JPG, PNG hoặc WEBP' }))
    if (file.size > IMAGE_MAX) return setErrors((p) => ({ ...p, image: 'Ảnh tối đa 2MB' }))
    setErrors((p) => ({ ...p, image: undefined }))
    setUploading(true)
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('Không đọc được ảnh'))
        reader.readAsDataURL(file)
      })
      const up = await uploadCatalogImage(dataUrl)
      setF((p) => ({ ...p, imageUrl: up.url }))
    } catch (err) {
      if (!onAuth(err)) setErrors((p) => ({ ...p, image: err instanceof ApiError && err.details[0]?.message ? String(err.details[0].message) : genericError(err) }))
    } finally {
      setUploading(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || uploading) return
    const errs: Errors = {}
    if (f.name.trim().length < 2) errs.name = 'Nhập tên dịch vụ (tối thiểu 2 ký tự)'
    if (!f.category) errs.category = 'Chọn nhóm phân loại'
    if (!f.unit) errs.unit = 'Chọn đơn vị tính'
    const price = Number(f.unitPrice)
    if (!f.unitPrice.trim()) errs.unitPrice = 'Nhập đơn giá'
    else if (!Number.isInteger(price) || price <= 0) errs.unitPrice = 'Đơn giá phải là số nguyên dương (VND)'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    setBanner(null)
    const input = {
      name: f.name.trim(),
      ...(f.sku.trim() ? { sku: f.sku.trim() } : {}),
      category: f.category as ServiceCategory,
      unit: f.unit,
      unitPrice: price,
      isPointEligible: f.isPointEligible,
      imageUrl: f.imageUrl,
    }
    try {
      const r = item ? await updateCatalogItem(item.id, input) : await createCatalogItem(input)
      onDone(`"${r.name}" (SKU ${r.sku}): Dữ liệu đã được đồng bộ với quầy thu ngân.`)
    } catch (err) {
      if (onAuth(err)) return
      const { fields, banner: b } = apiErrors(err)
      setErrors(fields)
      setBanner(b)
    } finally {
      setBusy(false)
    }
  }

  const field = (name: string) => ({ 'aria-invalid': Boolean(errors[name]) || undefined, 'aria-describedby': errors[name] ? `item-${name}-err` : undefined })
  return (
    <Modal
      title={item ? 'Sửa dịch vụ / mặt hàng' : 'Thêm mới Dịch vụ / Mặt hàng F&B'}
      subtitle="Khai báo cấu hình và biểu giá bán niêm yết"
      icon="add_business"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy || uploading} className="flex cursor-pointer items-center gap-1 rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            <Icon name="save" size={18} /> {busy ? 'Đang lưu…' : 'Lưu dịch vụ'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <label className="block text-body-sm font-medium">
        Tên dịch vụ / Món đồ uống <span className="text-error">*</span>
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={`mt-1 ${inputCls(Boolean(errors.name))}`} {...field('name')} />
        <FieldError id="item-name-err" msg={errors.name} />
      </label>
      <div className="grid grid-cols-1 gap-space-md sm:grid-cols-2">
        <label className="block text-body-sm font-medium">
          Mã SKU
          <input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value.toUpperCase() })} placeholder="Bỏ trống để tự sinh" className={`mt-1 ${inputCls(Boolean(errors.sku))}`} {...field('sku')} />
          <FieldError id="item-sku-err" msg={errors.sku} />
        </label>
        <label className="block text-body-sm font-medium">
          Nhóm phân loại <span className="text-error">*</span>
          <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as ServiceCategory })} className={`mt-1 ${inputCls(Boolean(errors.category))}`} {...field('category')}>
            <option value="">Chọn nhóm</option>
            {(Object.keys(CATEGORY_LABEL) as ServiceCategory[]).map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
          <FieldError id="item-category-err" msg={errors.category} />
        </label>
        <label className="block text-body-sm font-medium">
          Đơn vị tính <span className="text-error">*</span>
          <select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} className={`mt-1 ${inputCls(Boolean(errors.unit))}`} {...field('unit')}>
            <option value="">Chọn đơn vị</option>
            {[...new Set([...UNITS, ...(item ? [item.unit] : [])])].map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
          <FieldError id="item-unit-err" msg={errors.unit} />
        </label>
        <label className="block text-body-sm font-medium">
          Đơn giá niêm yết (VNĐ) <span className="text-error">*</span>
          <input inputMode="numeric" value={f.unitPrice} onChange={(e) => setF({ ...f, unitPrice: e.target.value })} className={`mt-1 ${inputCls(Boolean(errors.unitPrice))}`} {...field('unitPrice')} />
          <FieldError id="item-unitPrice-err" msg={errors.unitPrice} />
        </label>
      </div>
      <label className="block text-body-sm font-medium">
        Tích điểm
        <select value={f.isPointEligible ? 'yes' : 'no'} onChange={(e) => setF({ ...f, isPointEligible: e.target.value === 'yes' })} className={`mt-1 ${inputCls()}`}>
          <option value="yes">Tích điểm (theo cấu hình tích điểm đang áp dụng)</option>
          <option value="no">Không tích điểm</option>
        </select>
      </label>
      <div className="text-body-sm font-medium">
        Ảnh đại diện sản phẩm
        <label className="mt-1 flex cursor-pointer items-center gap-space-sm rounded-lg border border-dashed border-outline-variant p-space-sm text-caption text-on-surface-variant hover:bg-surface-container-low">
          {f.imageUrl ? <img src={f.imageUrl} alt="Ảnh sản phẩm" className="h-12 w-12 rounded-lg object-cover" /> : <Icon name="add_photo_alternate" size={24} />}
          <span>{uploading ? 'Đang tải ảnh…' : 'Nhấn để tải ảnh lên quầy POS (JPG, PNG tối đa 2MB)'}</span>
          <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label="Chọn ảnh sản phẩm" onChange={pickImage} />
        </label>
        <FieldError id="item-image-err" msg={errors.image} />
      </div>
    </Modal>
  )
}

function ConfirmDelete({ item, onClose, onConfirm }: { item: ServiceItem; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title="Xóa vĩnh viễn dịch vụ?"
      subtitle={`${item.name} • SKU ${item.sku}`}
      icon="delete_forever"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={async (e) => {
        e.preventDefault()
        setBusy(true)
        await onConfirm()
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error disabled:opacity-60">
            Xóa dịch vụ
          </button>
        </>
      }
    >
      <p className="text-body-sm text-on-surface-variant">Dịch vụ chưa có hóa đơn nào. Sau khi xóa sẽ không khôi phục được.</p>
    </Modal>
  )
}

function TableForm({ table, area, onClose, onDone, onAuth }: FormProps<{ table: PlayTable | null; area: TableArea }>) {
  const [f, setF] = useState({ tableCode: table?.tableCode ?? '', area: table?.area ?? area, name: table?.name ?? '', description: table?.description ?? '', hourlyRate: table ? String(table.hourlyRate) : '' })
  const [errors, setErrors] = useState<Errors>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const errs: Errors = {}
    if (!/^[A-Za-z]{1,3}\.?\d{1,3}$/.test(f.tableCode.trim())) errs.tableCode = 'Mã bàn có dạng P01 / C02'
    const rate = Number(f.hourlyRate)
    if (!Number.isInteger(rate) || rate <= 0) errs.hourlyRate = 'Đơn giá giờ phải là số nguyên dương (VND)'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    setBanner(null)
    const input = { tableCode: f.tableCode.trim().toUpperCase(), area: f.area, name: f.name.trim(), description: f.description.trim(), hourlyRate: rate }
    try {
      const r = table ? await updateTable(table.id, input) : await createTable(input)
      onDone(`Bàn ${displayCode(r.tableCode)}: Dữ liệu đã được đồng bộ với quầy thu ngân.`)
    } catch (err) {
      if (onAuth(err)) return
      const { fields, banner: b } = apiErrors(err)
      setErrors(fields)
      setBanner(b)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={table ? `Sửa bàn ${displayCode(table.tableCode)}` : `Thêm bàn ${area === 'POCKET' ? 'Pocket' : 'Carom'}`}
      icon="table_bar"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            {busy ? 'Đang lưu…' : 'Lưu bàn'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <div className="grid grid-cols-1 gap-space-md sm:grid-cols-2">
        <label className="block text-body-sm font-medium">
          Mã bàn <span className="text-error">*</span>
          <input value={f.tableCode} onChange={(e) => setF({ ...f, tableCode: e.target.value })} placeholder="P01" className={`mt-1 ${inputCls(Boolean(errors.tableCode))}`} aria-invalid={Boolean(errors.tableCode) || undefined} />
          <FieldError id="table-code-err" msg={errors.tableCode} />
        </label>
        <label className="block text-body-sm font-medium">
          Khu vực
          <select value={f.area} onChange={(e) => setF({ ...f, area: e.target.value as TableArea })} className={`mt-1 ${inputCls()}`}>
            <option value="POCKET">Pocket (Bida lỗ)</option>
            <option value="CARAM">Carom (3 băng)</option>
          </select>
        </label>
        <label className="block text-body-sm font-medium">
          Dòng bàn
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Aileex 9020 Pro" className={`mt-1 ${inputCls()}`} />
        </label>
        <label className="block text-body-sm font-medium">
          Đơn giá giờ (VNĐ) <span className="text-error">*</span>
          <input inputMode="numeric" value={f.hourlyRate} onChange={(e) => setF({ ...f, hourlyRate: e.target.value })} className={`mt-1 ${inputCls(Boolean(errors.hourlyRate))}`} aria-invalid={Boolean(errors.hourlyRate) || undefined} />
          <FieldError id="table-rate-err" msg={errors.hourlyRate} />
        </label>
      </div>
      <label className="block text-body-sm font-medium">
        Mô tả
        <input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} className={`mt-1 ${inputCls()}`} />
      </label>
    </Modal>
  )
}

function TableStatusForm({ table, onClose, onDone, onAuth }: FormProps<{ table: PlayTable }>) {
  const [status, setStatus] = useState<TableStatus>(table.status)
  const [note, setNote] = useState(table.maintenanceNote ?? '')
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setBanner(null)
    try {
      const r = await setTableStatus(table.id, { status, maintenanceNote: status === 'MAINTENANCE' ? note.trim() : '' })
      onDone(`Bàn ${displayCode(r.tableCode)}: ${status === 'ACTIVE' ? 'đang kinh doanh' : status === 'MAINTENANCE' ? 'chuyển sang bảo trì' : 'ngừng dùng'}.`)
    } catch (err) {
      if (!onAuth(err)) setBanner(genericError(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Trạng thái bàn ${displayCode(table.tableCode)}`}
      icon="settings"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            Lưu trạng thái
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <fieldset className="space-y-2">
        <legend className="text-body-sm font-medium">Trạng thái</legend>
        {(
          [
            ['ACTIVE', 'Đang kinh doanh'],
            ['MAINTENANCE', 'Bảo trì (không chọn được ở POS)'],
            ['INACTIVE', 'Ngừng dùng (ẩn khỏi POS)'],
          ] as const
        ).map(([v, l]) => (
          <label key={v} className="flex cursor-pointer items-center gap-2 text-body-sm">
            <input type="radio" name="status" value={v} checked={status === v} onChange={() => setStatus(v)} /> {l}
          </label>
        ))}
      </fieldset>
      {status === 'MAINTENANCE' && (
        <label className="block text-body-sm font-medium">
          Ghi chú bảo trì
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Thay nỉ Simonis…" className={`mt-1 ${inputCls()}`} />
        </label>
      )}
    </Modal>
  )
}
