import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { createTemplate, listTemplates, setTemplateStatus, TABLE_TYPES, tableNote, tablesOf, updateTemplate } from '../../api/vouchers'
import type { ManagedTemplate, ServiceCategory, TableType, TemplateInput, TemplateListMeta, TemplateSort, TemplateStatus, TemplateTab, VoucherArea } from '../../api/vouchers'
import { Icon } from '../../components/Icon'
import { fmtPoints } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, FieldError } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn M25 "Quản lý mẫu voucher" (Stitch 7efd2d02cab448e2b373a92e9fff4dee), UC-39 + số liệu UC-51, quyền voucher.manage (Boss).
// - Tab khu vực: mẫu có khu đó hoặc áp dụng mọi khu. Lưu nháp (DRAFT) / Lưu & Kích hoạt (ACTIVE) / Tạm dừng (INACTIVE).
// - Mẫu đã phát voucher: khoá các trường giá trị, chỉ sửa tên + mô tả (TC-M25-11).
// - Bỏ so với Stitch: nhãn "V-2026" / tag chiến dịch trên thẻ (không có dữ liệu), khung giờ áp dụng của mẫu (chưa có trường).

const SEARCH_DEBOUNCE_MS = 300
const LIMIT = 8
const TABS: { value: TemplateTab; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'POCKET', label: 'Khu Pocket' },
  { value: 'CARAM', label: 'Khu Carom 3 Băng' },
  { value: 'LOUNGE', label: 'Lounge & Combo' },
]
const SORTS: { value: TemplateSort; label: string }[] = [
  { value: 'newest', label: 'Mới nhất' },
  { value: 'oldest', label: 'Cũ nhất' },
  { value: 'name', label: 'Tên A → Z' },
]
const STATUS_BADGE: Record<TemplateStatus, { label: string; cls: string }> = {
  ACTIVE: { label: 'Đang bật', cls: 'bg-primary-fixed text-on-primary-fixed' },
  DRAFT: { label: 'Nháp', cls: 'bg-surface-container-high text-on-surface-variant' },
  INACTIVE: { label: 'Tạm dừng', cls: 'bg-secondary-fixed text-on-secondary-fixed' },
}
const CATEGORY_LABEL: Record<ServiceCategory, string> = {
  TABLE_POCKET: 'Bàn Pocket',
  TABLE_CARAM: 'Bàn Carom',
  DRINK: 'Đồ uống Lounge Bar',
  FOOD: 'Đồ ăn',
  OTHER: 'Dịch vụ khác',
}
const CATEGORIES = Object.keys(CATEGORY_LABEL) as ServiceCategory[]
const AREA_LABEL: Record<VoucherArea, string> = { POCKET: 'Khu Pocket', CARAM: 'Khu Carom', LOUNGE: 'Lounge & Bar' }
const AREAS = Object.keys(AREA_LABEL) as VoucherArea[]
// Màu khối giá trị theo khu (như Stitch: Pocket xanh lá, Carom xanh dương, Lounge vàng)
const AREA_STYLE: Record<VoucherArea | 'ALL', { box: string; tag: string; icon: string; label: string }> = {
  POCKET: { box: 'bg-gradient-to-br from-primary-container to-primary text-on-primary', tag: 'bg-white/15 text-primary-fixed', icon: 'sports_cricket', label: 'Pocket' },
  CARAM: { box: 'bg-gradient-to-br from-tertiary-container to-tertiary text-white', tag: 'bg-white/15 text-tertiary-fixed', icon: 'adjust', label: 'Carom' },
  LOUNGE: { box: 'bg-gradient-to-br from-secondary-container to-secondary-fixed-dim text-on-secondary-fixed', tag: 'bg-black/10 text-on-secondary-fixed', icon: 'local_bar', label: 'F&B Combo' },
  ALL: { box: 'bg-gradient-to-br from-surface-tint to-primary text-on-primary', tag: 'bg-white/15 text-primary-fixed', icon: 'confirmation_number', label: 'Toàn sàn' },
}

const money = (n: number) => `${fmtPoints(n)}đ`
const valueText = (t: Pick<ManagedTemplate, 'discountType' | 'discountValue'>) => (t.discountType === 'PERCENT' ? `-${t.discountValue}%` : money(t.discountValue))
const areaText = (areas: VoucherArea[]) => (areas.length === 0 ? 'Tất cả khu vực' : areas.map((a) => AREA_LABEL[a]).join(', '))
const styleOf = (areas: VoucherArea[]) => AREA_STYLE[areas.length === 1 ? areas[0] : 'ALL']

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void }
type ListResult = { key: string; items: ManagedTemplate[]; meta: TemplateListMeta | null; error: string | null }
type FormMode = { kind: 'create' } | { kind: 'edit'; t: ManagedTemplate } | { kind: 'clone'; t: ManagedTemplate }

export default function VoucherTemplates({ user, onLogout, onNavigate = () => {} }: Props) {
  const [tab, setTab] = useState<TemplateTab>('all')
  const [sort, setSort] = useState<TemplateSort>('newest')
  const [status, setStatus] = useState<'' | TemplateStatus>('')
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<ListResult | null>(null)
  const [form, setForm] = useState<FormMode | null>(null)
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null)

  const key = JSON.stringify([{ tab, sort, status: status || undefined, q: q || undefined, page, limit: LIMIT }, reload])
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
    const [query] = JSON.parse(key) as [Parameters<typeof listTemplates>[0]]
    listTemplates(query, ctrl.signal)
      .then(({ items, meta: m }) => setList({ key, items, meta: m, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setList((prev) => ({ key, items: [], meta: prev?.meta ?? null, error: genericError(err, 'Bạn chưa được cấp quyền quản lý mẫu voucher (voucher.manage).') }))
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
  const refresh = (msg: string, error = false) => {
    setToast({ msg, error })
    setReload((r) => r + 1)
  }
  async function toggle(t: ManagedTemplate) {
    try {
      const r = await setTemplateStatus(t.id, t.status === 'ACTIVE' ? 'pause' : 'activate')
      refresh(r.status === 'ACTIVE' ? `Đã bật mẫu "${r.name}".` : `Đã tạm dừng mẫu "${r.name}". Chiến dịch đang chạy không bị ảnh hưởng.`)
    } catch (err) {
      if (!handleAuth.current(err)) refresh(genericError(err), true)
    }
  }

  const items = loading ? [] : (list?.items ?? [])
  const error = loading ? null : (list?.error ?? null)
  const totalPages = meta ? Math.max(1, Math.ceil(meta.total / LIMIT)) : 1

  return (
    <AdminLayout page="voucherTemplates" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        {/* Tiêu đề */}
        <div className="flex flex-col justify-between gap-space-md xl:flex-row xl:items-end">
          <div>
            <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
              <span>Loyalty &amp; Ưu đãi</span>
              <Icon name="chevron_right" size={14} />
              <button type="button" onClick={() => onNavigate('campaigns')} className="cursor-pointer hover:text-primary">
                Voucher &amp; Chiến dịch
              </button>
              <Icon name="chevron_right" size={14} />
              <span className="text-label-badge text-on-surface">Mẫu voucher</span>
            </nav>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-headline-xl tracking-tight text-primary">Quản Lý Mẫu Voucher &amp; Khuyến Mãi</h1>
              {meta && <span className="rounded-full bg-primary-fixed px-3 py-1 text-label-badge text-on-primary-fixed">{meta.activeCount} Bản Mẫu Hoạt Động</span>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative block w-full sm:w-64">
              <span className="sr-only">Tìm mẫu voucher</span>
              <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
              <input
                type="search"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Tìm theo tên, tiền tố mã..."
                className="w-full rounded-lg bg-surface-container-lowest py-2 pr-3 pl-9 text-body-sm shadow-sm focus:ring-1 focus:ring-primary-container focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-1 rounded-lg bg-surface-container-lowest px-3 py-2 shadow-sm">
              <Icon name="filter_list" size={18} className="text-outline" />
              <span className="sr-only">Trạng thái mẫu</span>
              <select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value as '' | TemplateStatus)
                  setPage(1)
                }}
                className="cursor-pointer bg-transparent text-body-sm focus:outline-none"
              >
                <option value="">Mọi trạng thái</option>
                <option value="ACTIVE">Đang bật</option>
                <option value="DRAFT">Nháp</option>
                <option value="INACTIVE">Tạm dừng</option>
              </select>
            </label>
            <button
              type="button"
              onClick={() => setForm({ kind: 'create' })}
              className="flex cursor-pointer items-center gap-2 rounded-xl bg-primary-container px-4 py-2.5 text-body-sm-medium text-on-primary shadow-md"
            >
              <Icon name="add_circle" size={18} /> Tạo mẫu voucher mới
            </button>
          </div>
        </div>

        {toast && (
          <div role={toast.error ? 'alert' : 'status'} className={`rounded-xl px-space-md py-space-sm text-body-sm-medium ${toast.error ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed text-on-primary-fixed'}`}>
            {toast.msg}
          </div>
        )}

        <div className={`grid grid-cols-1 gap-space-lg ${form ? 'xl:grid-cols-12' : ''}`}>
          <section aria-label="Danh sách mẫu voucher" className={`space-y-space-md ${form ? 'xl:col-span-7' : ''}`}>
            <div className="flex flex-col gap-3 rounded-2xl bg-surface-container-lowest p-space-sm shadow-sm sm:flex-row sm:items-center sm:justify-between">
              <div role="tablist" aria-label="Khu vực" className="flex flex-wrap gap-1">
                {TABS.map((t) => (
                  <button
                    key={t.value}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.value}
                    onClick={() => {
                      setTab(t.value)
                      setPage(1)
                    }}
                    className={`cursor-pointer rounded-lg px-3 py-1.5 text-body-sm-medium ${tab === t.value ? 'bg-primary-container text-on-primary shadow-sm' : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'}`}
                  >
                    {t.label} ({meta?.counts[t.value] ?? 0})
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-2 px-2 text-caption text-on-surface-variant">
                Sắp xếp:
                <select
                  value={sort}
                  onChange={(e) => {
                    setSort(e.target.value as TemplateSort)
                    setPage(1)
                  }}
                  className="cursor-pointer bg-transparent text-body-sm-medium text-on-surface focus:outline-none"
                >
                  {SORTS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {error && <Banner msg={error} />}
            {loading && <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}
            {!loading && !error && items.length === 0 && (
              <div className="rounded-2xl bg-surface-container-lowest p-space-xl text-center text-body-sm text-on-surface-variant shadow-sm">
                {q || status ? 'Không tìm thấy mẫu voucher phù hợp.' : 'Chưa có mẫu voucher nào. Bấm "Tạo mẫu voucher mới" để bắt đầu.'}
              </div>
            )}
            {items.map((t) => (
              <TemplateCard key={t.id} t={t} onEdit={() => setForm({ kind: 'edit', t })} onClone={() => setForm({ kind: 'clone', t })} onToggle={() => toggle(t)} />
            ))}

            {meta && meta.total > 0 && (
              <div className="flex items-center justify-between rounded-2xl bg-surface-container-lowest px-space-md py-3 text-body-sm text-on-surface-variant shadow-sm">
                <span>
                  Hiển thị {(page - 1) * LIMIT + 1} - {Math.min(page * LIMIT, meta.total)} trên {meta.total} mẫu voucher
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
          </section>

          {form && (
            <aside className="xl:col-span-5">
              <TemplateForm
                key={form.kind === 'create' ? 'create' : `${form.kind}-${form.t.id}`}
                mode={form}
                onClose={() => setForm(null)}
                onSaved={(t, verb) => {
                  setForm(null)
                  refresh(`${verb} mẫu "${t.name}".`)
                }}
              />
            </aside>
          )}
        </div>
      </div>
    </AdminLayout>
  )
}

function TemplateCard({ t, onEdit, onClone, onToggle }: { t: ManagedTemplate; onEdit: () => void; onClone: () => void; onToggle: () => void }) {
  const st = styleOf(t.applicableAreas)
  const badge = STATUS_BADGE[t.status]
  const subtitle = t.applicableCategories.length ? t.applicableCategories.map((c) => CATEGORY_LABEL[c]).join(' · ') : 'Mọi dịch vụ'
  return (
    <article aria-label={`Mẫu ${t.name}`} className="flex flex-col overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm sm:flex-row">
      <div className={`relative flex w-full shrink-0 flex-col justify-between gap-4 p-4 sm:w-48 ${st.box}`}>
        <span className={`inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-label-badge uppercase ${st.tag}`}>
          <Icon name={st.icon} size={14} /> {st.label}
        </span>
        <div>
          <p className="text-headline-xl leading-none font-bold">{valueText(t)}</p>
          <p className="mt-1 text-caption opacity-80">{subtitle}</p>
        </div>
        <div className="flex items-center justify-between text-caption opacity-90">
          <span className="flex items-center gap-1">
            <Icon name="lock_clock" size={14} /> {t.validDurationDays} ngày
          </span>
          {t.codePrefix && <span className="rounded bg-black/20 px-1.5 py-0.5 font-mono">{t.codePrefix}</span>}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-headline-sm text-on-surface">{t.name}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
              Mã tiền tố: <code className="rounded bg-surface-container-low px-1.5 font-mono text-primary">{t.codePrefix ?? 'Mặc định (VC…)'}</code>
              <span className={`rounded-full px-2 py-0.5 text-label-badge ${t.stackingPolicy === 'WITH_OTHERS' ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-primary-fixed/60 text-on-primary-fixed'}`}>
                {t.stackingPolicy === 'WITH_OTHERS' ? 'Cho phép dùng chung' : 'Dùng độc lập'}
              </span>
            </p>
          </div>
          <span className={`shrink-0 rounded-lg px-2 py-1 text-label-badge ${badge.cls}`}>{badge.label}</span>
        </div>
        <dl className="grid grid-cols-1 gap-2 rounded-xl bg-surface-container-low/60 p-3 text-caption text-on-surface-variant sm:grid-cols-2">
          <Cond label="Đơn tối thiểu" value={money(t.minInvoiceAmount)} />
          <Cond label="Giảm tối đa" value={t.discountType === 'PERCENT' && t.maxDiscountAmount !== null ? money(t.maxDiscountAmount) : `${money(t.discountValue)} (Cố định)`} />
          <Cond label="Khu vực" value={areaText(t.applicableAreas)} />
          <Cond label="Loại bàn" value={tableNote(t)} />
          <Cond label="HSD" value={`${t.validDurationDays} ngày từ khi nhận`} />
        </dl>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-caption text-on-surface-variant">
          <span className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1">
              <Icon name="campaign" size={16} /> {fmtPoints(t.campaignCount)} Chiến dịch
            </span>
            •
            <span className="flex items-center gap-1">
              <Icon name="confirmation_number" size={16} /> {fmtPoints(t.issuedCount)} đã cấp
            </span>
            {t.usageRate !== null && <span>• Đã dùng {t.usageRate.toLocaleString('vi-VN')}%</span>}
          </span>
          <span className="flex gap-1">
            <button type="button" onClick={onClone} aria-label={`Nhân bản ${t.name}`} title="Nhân bản" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-surface-container">
              <Icon name="content_copy" size={18} />
            </button>
            <button type="button" onClick={onEdit} aria-label={`Sửa ${t.name}`} title="Sửa" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-surface-container">
              <Icon name="edit" size={18} />
            </button>
            <button
              type="button"
              onClick={onToggle}
              aria-label={`${t.status === 'ACTIVE' ? 'Tạm dừng' : 'Bật'} ${t.name}`}
              title={t.status === 'ACTIVE' ? 'Tạm dừng' : 'Bật mẫu'}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg hover:bg-surface-container"
            >
              <Icon name={t.status === 'ACTIVE' ? 'pause_circle' : 'play_circle'} size={18} />
            </button>
          </span>
        </div>
      </div>
    </article>
  )
}

function Cond({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-1.5">
      <Icon name="check_circle" size={16} className="text-primary-container" />
      <span>
        {label}: <b className="text-on-surface">{value}</b>
      </span>
    </div>
  )
}

// ---------------- Panel tạo / sửa / nhân bản ----------------

type FormState = {
  name: string
  description: string
  discountType: 'PERCENT' | 'FIXED'
  discountValue: string
  maxDiscountAmount: string
  minInvoiceAmount: string
  categories: ServiceCategory[]
  areas: VoucherArea[]
  tables: TableType[]
  validDurationDays: string
  codePrefix: string
  stacking: boolean
}
type Errors = Partial<Record<'name' | 'discountValue' | 'maxDiscountAmount' | 'minInvoiceAmount' | 'validDurationDays' | 'codePrefix' | 'categories' | 'areas', string>>

function initial(mode: FormMode): FormState {
  if (mode.kind === 'create')
    return { name: '', description: '', discountType: 'FIXED', discountValue: '', maxDiscountAmount: '', minInvoiceAmount: '', categories: [], areas: [], tables: [], validDurationDays: '14', codePrefix: '', stacking: false }
  const t = mode.t
  return {
    name: mode.kind === 'clone' ? `${t.name} (bản sao)`.slice(0, 60) : t.name,
    description: t.description,
    discountType: t.discountType,
    discountValue: String(t.discountValue),
    maxDiscountAmount: t.maxDiscountAmount === null ? '' : String(t.maxDiscountAmount),
    minInvoiceAmount: String(t.minInvoiceAmount),
    categories: [...t.applicableCategories],
    areas: [...t.applicableAreas],
    // Mẫu cũ chưa chọn loại bàn: điền sẵn theo khu; mẫu đã phát mã bị khoá nên giữ nguyên
    tables: mode.kind === 'edit' && t.locked ? [...(t.tableTypes ?? [])] : tablesOf(t).map((x) => x.value),
    validDurationDays: String(t.validDurationDays),
    // Tiền tố không được trùng → bản sao để trống cho Boss nhập mới
    codePrefix: mode.kind === 'clone' ? '' : (t.codePrefix ?? ''),
    stacking: t.stackingPolicy === 'WITH_OTHERS',
  }
}
const digits = (s: string) => s.replace(/\D/g, '')
const isInt = (s: string) => /^\d+$/.test(s)

function validate(f: FormState): Errors {
  const e: Errors = {}
  if (!f.name.trim()) e.name = 'Nhập tên mẫu voucher'
  else if (f.name.trim().length > 60) e.name = 'Tên mẫu tối đa 60 ký tự'
  if (!f.discountValue) e.discountValue = 'Nhập giá trị giảm'
  else if (Number(f.discountValue) <= 0) e.discountValue = 'Giá trị giảm phải lớn hơn 0'
  else if (f.discountType === 'PERCENT' && Number(f.discountValue) > 100) e.discountValue = 'Giảm theo % phải từ 1 đến 100'
  if (f.discountType === 'PERCENT' && (!f.maxDiscountAmount || Number(f.maxDiscountAmount) <= 0)) e.maxDiscountAmount = 'Giảm theo % bắt buộc nhập "Giảm tối đa"'
  if (!f.minInvoiceAmount) e.minInvoiceAmount = 'Nhập hóa đơn tối thiểu (0 nếu không giới hạn)'
  if (!isInt(f.validDurationDays) || Number(f.validDurationDays) <= 0) e.validDurationDays = 'Thời hạn hiệu lực phải lớn hơn 0 ngày'
  else if (Number(f.validDurationDays) > 3650) e.validDurationDays = 'Thời hạn tối đa 3650 ngày'
  if (f.codePrefix && !/^[A-Z0-9]{2,12}$/.test(f.codePrefix)) e.codePrefix = 'Tiền tố gồm 2–12 chữ cái in hoa hoặc số'
  return e
}
const FIELD_OF: Record<string, keyof Errors> = {
  'body.name': 'name',
  'body.discountValue': 'discountValue',
  'body.maxDiscountAmount': 'maxDiscountAmount',
  'body.minInvoiceAmount': 'minInvoiceAmount',
  'body.validDurationDays': 'validDurationDays',
  'body.codePrefix': 'codePrefix',
  'body.applicableCategories': 'categories',
  'body.applicableAreas': 'areas',
  'body.tableTypes': 'areas',
}

function TemplateForm({ mode, onClose, onSaved }: { mode: FormMode; onClose: () => void; onSaved: (t: ManagedTemplate, verb: string) => void }) {
  const [f, setF] = useState<FormState>(() => initial(mode))
  const [errors, setErrors] = useState<Errors>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((p) => ({ ...p, [k]: v }))
  // Khu và loại bàn luôn khớp nhau: chọn khu → chọn mọi loại bàn của khu; bỏ hết loại bàn → bỏ khu
  const toggleArea = (a: VoucherArea) =>
    setF((p) => {
      const on = p.areas.includes(a)
      return {
        ...p,
        areas: AREAS.filter((x) => (x === a ? !on : p.areas.includes(x))),
        tables: TABLE_TYPES.filter((x) => (x.area === a ? !on : p.tables.includes(x.value))).map((x) => x.value),
      }
    })
  const toggleTable = (v: TableType) =>
    setF((p) => {
      const tables = TABLE_TYPES.filter((x) => (x.value === v ? !p.tables.includes(v) : p.tables.includes(x.value)))
      return { ...p, tables: tables.map((x) => x.value), areas: AREAS.filter((a) => (a === 'LOUNGE' ? p.areas.includes(a) : tables.some((x) => x.area === a))) }
    })
  const editing = mode.kind === 'edit' ? mode.t : null
  const locked = Boolean(editing?.locked)
  const isDraft = !editing || editing.status === 'DRAFT'
  const title = mode.kind === 'edit' ? 'Sửa Mẫu Voucher' : mode.kind === 'clone' ? 'Nhân Bản Mẫu Voucher' : 'Tạo Mẫu Voucher Mới'

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function save(statusWanted: 'DRAFT' | 'ACTIVE') {
    if (busy) return
    const errs = validate(f)
    setErrors(errs)
    setBanner(null)
    if (Object.keys(errs).length) return
    const input: TemplateInput = {
      name: f.name.trim(),
      description: f.description.trim(),
      discountType: f.discountType,
      discountValue: Number(f.discountValue),
      maxDiscountAmount: f.discountType === 'PERCENT' ? Number(f.maxDiscountAmount) : null,
      minInvoiceAmount: Number(f.minInvoiceAmount),
      applicableCategories: f.categories,
      applicableAreas: f.areas,
      tableTypes: f.tables,
      validDurationDays: Number(f.validDurationDays),
      codePrefix: f.codePrefix || null,
      stackingPolicy: f.stacking ? 'WITH_OTHERS' : 'NONE',
      status: statusWanted,
    }
    setBusy(true)
    try {
      const t = editing ? await updateTemplate(editing.id, input) : await createTemplate(input)
      onSaved(t, editing ? (statusWanted === 'ACTIVE' && editing.status === 'DRAFT' ? 'Đã lưu & kích hoạt' : 'Đã lưu') : statusWanted === 'ACTIVE' ? 'Đã tạo & kích hoạt' : 'Đã lưu nháp')
    } catch (err) {
      setBusy(false)
      if (err instanceof ApiError && err.details.length && (err.code === 'VALIDATION_ERROR' || err.code === 'DUPLICATE')) {
        const next: Errors = {}
        for (const d of err.details) {
          const k = FIELD_OF[String(d.field).replace(/\.\d+$/, '')]
          if (k && !next[k]) next[k] = String(d.message)
        }
        if (Object.keys(next).length) return setErrors(next)
      }
      setBanner(genericError(err))
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    save(isDraft ? 'ACTIVE' : 'DRAFT')
  }

  const err = (k: keyof Errors) => (errors[k] ? { 'aria-invalid': true as const, 'aria-describedby': `tpl-${k}-err` } : {})
  const previewValue = f.discountValue ? valueText({ discountType: f.discountType, discountValue: Number(f.discountValue) }) : '—'
  const st = styleOf(f.areas)
  return (
    <form role="dialog" aria-label={title} noValidate onSubmit={submit} className="sticky top-20 space-y-4 rounded-2xl bg-surface-container-lowest p-space-lg shadow-lg">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-container text-on-primary">
            <Icon name="confirmation_number" size={22} />
          </span>
          <div>
            <h2 className="flex flex-wrap items-center gap-2 text-headline-sm text-on-surface">
              {title} <span className="rounded bg-secondary-fixed px-1.5 py-0.5 text-label-badge text-on-secondary-fixed">UC-39 BOSS</span>
            </h2>
            <p className="text-caption text-on-surface-variant">Cấu hình tham số mẫu trước khi gán vào chiến dịch</p>
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Đóng hộp thoại" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-outline hover:bg-surface-container">
          <Icon name="close" size={20} />
        </button>
      </div>

      <Banner msg={banner} />
      {locked && (
        <p role="note" className="flex gap-2 rounded-xl bg-secondary-fixed/50 p-3 text-caption text-on-secondary-fixed">
          <Icon name="lock" size={16} /> Mẫu đã phát {fmtPoints(editing?.issuedCount ?? 0)} voucher: chỉ sửa được tên và mô tả. Muốn đổi giá trị hãy dùng "Nhân bản".
        </p>
      )}

      <div>
        <label htmlFor="tpl-name" className="flex justify-between text-body-sm-medium text-on-surface">
          <span>
            Tên mẫu voucher <span className="text-error">*</span>
          </span>
          <span className="text-caption text-outline">Tối đa 60 ký tự ({f.name.trim().length}/60)</span>
        </label>
        <input id="tpl-name" value={f.name} maxLength={80} onChange={(e) => set('name', e.target.value)} placeholder="VD: Ưu đãi Giờ Vàng..." className={`mt-1 ${inputCls(!!errors.name)}`} {...err('name')} />
        <FieldError id="tpl-name-err" msg={errors.name} />
      </div>

      <fieldset disabled={locked}>
        <legend className="text-body-sm-medium text-on-surface">
          Loại chiết khấu <span className="text-error">*</span>
        </legend>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {(['PERCENT', 'FIXED'] as const).map((d) => (
            <label key={d} className={`flex cursor-pointer items-start gap-2 rounded-xl p-3 ring-1 ${f.discountType === d ? 'bg-primary-fixed/30 ring-2 ring-primary-container' : 'ring-surface-container-highest'}`}>
              <input
                type="radio"
                name="discountType"
                value={d}
                checked={f.discountType === d}
                onChange={() => setF((p) => ({ ...p, discountType: d, maxDiscountAmount: d === 'FIXED' ? '' : p.maxDiscountAmount }))}
                className="mt-1 accent-primary-container"
              />
              <span>
                <span className="block text-body-sm-medium text-on-surface">{d === 'PERCENT' ? 'PERCENT (%)' : 'FIXED (VNĐ)'}</span>
                <span className="block text-caption text-on-surface-variant">{d === 'PERCENT' ? 'Giảm theo tỷ lệ %' : 'Giảm số tiền cố định'}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="tpl-value" className="text-body-sm-medium text-on-surface">
            Giá trị giảm <span className="text-error">*</span>
          </label>
          <div className="relative mt-1">
            <input id="tpl-value" inputMode="numeric" disabled={locked} value={f.discountValue} onChange={(e) => set('discountValue', digits(e.target.value))} className={`${inputCls(!!errors.discountValue)} pr-12`} {...err('discountValue')} />
            <span className="absolute top-1/2 right-3 -translate-y-1/2 text-caption text-outline">{f.discountType === 'PERCENT' ? '%' : 'VNĐ'}</span>
          </div>
          <FieldError id="tpl-discountValue-err" msg={errors.discountValue} />
        </div>
        <div>
          <label htmlFor="tpl-max" className="text-body-sm-medium text-on-surface">
            Giảm tối đa {f.discountType === 'PERCENT' && <span className="text-error">*</span>}
          </label>
          <div className="relative mt-1">
            <input
              id="tpl-max"
              inputMode="numeric"
              disabled={locked || f.discountType === 'FIXED'}
              placeholder={f.discountType === 'FIXED' ? 'Không áp dụng' : ''}
              value={f.discountType === 'FIXED' ? '' : f.maxDiscountAmount}
              onChange={(e) => set('maxDiscountAmount', digits(e.target.value))}
              className={`${inputCls(!!errors.maxDiscountAmount)} pr-12 disabled:bg-surface-container-low`}
              {...err('maxDiscountAmount')}
            />
            <span className="absolute top-1/2 right-3 -translate-y-1/2 text-caption text-outline">VNĐ</span>
          </div>
          <FieldError id="tpl-maxDiscountAmount-err" msg={errors.maxDiscountAmount} />
        </div>
      </div>

      <div>
        <label htmlFor="tpl-min" className="text-body-sm-medium text-on-surface">
          Hóa đơn tối thiểu để áp dụng <span className="text-error">*</span>
        </label>
        <div className="relative mt-1">
          <input id="tpl-min" inputMode="numeric" disabled={locked} value={f.minInvoiceAmount} onChange={(e) => set('minInvoiceAmount', digits(e.target.value))} className={`${inputCls(!!errors.minInvoiceAmount)} pr-12`} {...err('minInvoiceAmount')} />
          <span className="absolute top-1/2 right-3 -translate-y-1/2 text-caption text-outline">VNĐ</span>
        </div>
        <FieldError id="tpl-minInvoiceAmount-err" msg={errors.minInvoiceAmount} />
      </div>

      <fieldset disabled={locked}>
        <legend className="text-body-sm-medium text-on-surface">Nhóm dịch vụ áp dụng</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {CATEGORIES.map((c) => {
            const on = f.categories.includes(c)
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                onClick={() => set('categories', on ? f.categories.filter((x) => x !== c) : CATEGORIES.filter((x) => x === c || f.categories.includes(x)))}
                className={`flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-caption ${on ? 'bg-primary-container text-on-primary' : 'bg-surface-container-low text-on-surface-variant'}`}
              >
                <Icon name={on ? 'check' : 'add'} size={14} /> {CATEGORY_LABEL[c]}
              </button>
            )
          })}
        </div>
        <p className="mt-1 text-caption text-outline">Không chọn = áp dụng mọi dịch vụ.</p>
      </fieldset>

      <fieldset disabled={locked}>
        <legend className="text-body-sm-medium text-on-surface">Khu vực bàn áp dụng</legend>
        <div className="mt-1 flex flex-wrap gap-1 rounded-xl bg-surface-container-low p-1">
          <button type="button" aria-pressed={f.areas.length === 0} onClick={() => setF((p) => ({ ...p, areas: [], tables: [] }))} className={`cursor-pointer rounded-lg px-3 py-1 text-caption ${f.areas.length === 0 ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant'}`}>
            Tất cả khu vực
          </button>
          {AREAS.map((a) => {
            const on = f.areas.includes(a)
            return (
              <button
                key={a}
                type="button"
                aria-pressed={on}
                onClick={() => toggleArea(a)}
                className={`cursor-pointer rounded-lg px-3 py-1 text-caption ${on ? 'bg-surface-container-lowest font-semibold text-primary shadow-sm' : 'text-on-surface-variant'}`}
              >
                {AREA_LABEL[a]}
              </button>
            )
          })}
        </div>
        <div role="group" aria-label="Loại bàn áp dụng" className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-caption text-on-surface-variant">Loại bàn:</span>
          {TABLE_TYPES.map((x) => {
            const on = f.tables.includes(x.value)
            return (
              <button
                key={x.value}
                type="button"
                aria-pressed={on}
                onClick={() => toggleTable(x.value)}
                className={`flex cursor-pointer items-center gap-1 rounded-full px-3 py-1 text-caption ${on ? 'bg-primary-container text-on-primary' : 'bg-surface-container-low text-on-surface-variant'}`}
              >
                <Icon name={on ? 'check' : 'add'} size={14} /> {x.label}
              </button>
            )
          })}
        </div>
        <FieldError id="tpl-areas-err" msg={errors.areas} />
        <p className="mt-1 text-caption text-outline">Ghi trên voucher để khách và thu ngân biết: {tableNote({ applicableAreas: f.areas, tableTypes: f.tables })}.</p>
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="tpl-days" className="text-body-sm-medium text-on-surface">
            Thời hạn hiệu lực
          </label>
          <div className="relative mt-1">
            <input id="tpl-days" type="number" min={1} disabled={locked} value={f.validDurationDays} onChange={(e) => set('validDurationDays', e.target.value)} className={`${inputCls(!!errors.validDurationDays)} pr-12`} {...err('validDurationDays')} />
            <span className="absolute top-1/2 right-3 -translate-y-1/2 text-caption text-outline">ngày</span>
          </div>
          <FieldError id="tpl-validDurationDays-err" msg={errors.validDurationDays} />
          <p className="mt-1 text-caption text-outline">Tính từ lúc khách nhận ví</p>
        </div>
        <div>
          <label htmlFor="tpl-prefix" className="text-body-sm-medium text-on-surface">
            Mã tiền tố (Prefix)
          </label>
          <input
            id="tpl-prefix"
            disabled={locked}
            value={f.codePrefix}
            maxLength={12}
            onChange={(e) => set('codePrefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
            placeholder="VD: PKT50"
            className={`mt-1 font-mono ${inputCls(!!errors.codePrefix)}`}
            {...err('codePrefix')}
          />
          <FieldError id="tpl-codePrefix-err" msg={errors.codePrefix} />
          <p className="mt-1 text-caption text-outline">Hệ thống sinh chuỗi sau tiền tố</p>
        </div>
      </div>

      <div>
        <label htmlFor="tpl-desc" className="text-body-sm-medium text-on-surface">
          Mô tả
        </label>
        <textarea id="tpl-desc" rows={2} maxLength={500} value={f.description} onChange={(e) => set('description', e.target.value)} className={`mt-1 ${inputCls()}`} />
      </div>

      <label className={`flex items-center justify-between gap-3 rounded-xl bg-surface-container-low p-3 ${locked ? 'opacity-60' : 'cursor-pointer'}`}>
        <span>
          <span className="block text-body-sm-medium text-on-surface">Cho phép dùng chung ưu đãi</span>
          <span className="block text-caption text-on-surface-variant">Kết hợp cùng voucher khác hoặc tích điểm thành viên</span>
        </span>
        <input type="checkbox" role="switch" disabled={locked} checked={f.stacking} onChange={(e) => set('stacking', e.target.checked)} className="h-5 w-9 accent-primary-container" />
      </label>

      {/* Live Preview (TC-M25-13) */}
      <section aria-label="Xem trước voucher" className="space-y-2">
        <p className="flex items-center justify-between text-caption font-semibold text-on-surface-variant uppercase">
          <span className="flex items-center gap-1">
            <Icon name="visibility" size={16} /> Live Preview (hiển thị thực tế)
          </span>
          <span className="normal-case text-secondary">Khách hàng sẽ thấy</span>
        </p>
        <div className="flex overflow-hidden rounded-xl shadow-md">
          <div className={`flex w-32 shrink-0 flex-col justify-between gap-2 p-3 ${st.box}`}>
            <span className={`w-fit rounded px-1.5 py-0.5 text-label-badge ${st.tag}`}>{st.label}</span>
            <p className="text-headline-sm font-bold" data-testid="preview-value">
              {previewValue}
            </p>
            <p className="text-caption opacity-90">HSD: {f.validDurationDays || '—'} ngày</p>
          </div>
          <div className="flex flex-1 flex-col justify-between gap-1 bg-surface-container-lowest p-3">
            <p className="truncate text-body-sm-medium text-on-surface">{f.name.trim() || 'Tên mẫu voucher'}</p>
            <p className="text-caption text-on-surface-variant">Áp dụng đơn từ {f.minInvoiceAmount ? money(Number(f.minInvoiceAmount)) : '—'}</p>
            <p className="text-caption font-semibold text-on-surface">{tableNote({ applicableAreas: f.areas, tableTypes: f.tables })}</p>
            <p className="flex flex-wrap items-center gap-2 text-caption">
              <span className="rounded bg-secondary-fixed px-1.5 py-0.5 text-label-badge text-on-secondary-fixed">{f.stacking ? 'Dùng chung OK' : 'Dùng độc lập'}</span>
              <code data-testid="preview-code" className="font-mono text-on-surface-variant">
                {f.codePrefix ? `${f.codePrefix}-XXXXXX` : 'VCXXXXXXXXXX'}
              </code>
            </p>
            <p className="text-right text-caption text-outline">CLB Điểm Hẹn Bida</p>
          </div>
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-surface-container pt-3">
        <button type="button" onClick={onClose} className="cursor-pointer rounded-lg px-4 py-2 text-body-sm-medium text-on-surface-variant hover:bg-surface-container">
          Hủy bỏ
        </button>
        {isDraft ? (
          <>
            <button type="button" disabled={busy} onClick={() => save('DRAFT')} className="cursor-pointer rounded-lg bg-surface-container-high px-4 py-2 text-body-sm-medium text-on-surface disabled:opacity-60">
              Lưu nháp
            </button>
            <button type="submit" disabled={busy} className="flex cursor-pointer items-center gap-1 rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary shadow-sm disabled:opacity-60">
              <Icon name="verified" size={18} /> {busy ? 'Đang lưu...' : 'Lưu & Kích hoạt mẫu'}
            </button>
          </>
        ) : (
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary shadow-sm disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Lưu thay đổi'}
          </button>
        )}
      </div>
    </form>
  )
}
