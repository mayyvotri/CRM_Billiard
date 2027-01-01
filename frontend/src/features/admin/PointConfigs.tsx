import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { addServiceGroup, createPointConfig, listPointConfigHistory, listPointConfigs, removeServiceGroup, setPointConfigState, updatePointConfig } from '../../api/points'
import type { ConfigTab, PointCategory, PointConfig, PointConfigHistoryItem, PointConfigInput, PointConfigMeta, ServiceGroup } from '../../api/points'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtDateTime, fmtPoints, vnDateKey } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal, Who } from './adminUi'
import { genericError, groupIcon, groupsOf, inputCls, useServiceGroups } from './adminUiUtils'

// Màn M24 "Cấu hình quy tắc tích điểm" (Stitch ad345bac4c1f4af0b4f71897d4278860), UC-26/27/28, quyền point.config (Boss).
// - Thẻ cấu hình đang chạy + lộ trình (đã kết thúc / đang chạy / lên lịch) + bảng theo tab + mô phỏng tích điểm.
// - Cấu hình đã có giao dịch bị khoá công thức → chỉ "Nhân bản" thành cấu hình mới (TC-M24-08/09).
// - Mô phỏng chỉ để xem trước; điểm thật luôn do backend tính khi hóa đơn PAID.
// - Bỏ so với Stitch (chưa có dữ liệu thật): huy hiệu "ISO-27001", khối "Hiệu suất Loyalty", "bill/ngày".

const SEARCH_DEBOUNCE_MS = 300
const TABS: { value: ConfigTab; label: string }[] = [
  { value: 'all', label: 'Tất cả' },
  { value: 'ACTIVE', label: 'Đang chạy' },
  { value: 'SCHEDULED', label: 'Lên lịch' },
  { value: 'INACTIVE', label: 'Đã dừng' },
]
const STATUS_BADGE: Record<PointConfig['status'], { label: string; cls: string }> = {
  ACTIVE: { label: 'Đang chạy', cls: 'bg-primary-fixed text-on-primary-fixed' },
  SCHEDULED: { label: 'Lên lịch', cls: 'bg-secondary-fixed text-on-secondary-fixed' },
  INACTIVE: { label: 'Đã dừng', cls: 'bg-surface-container-high text-on-surface-variant' },
}
const HISTORY_LABEL: Record<PointConfigHistoryItem['action'], string> = { CREATE: 'Tạo cấu hình', UPDATE: 'Sửa cấu hình', ACTIVATE: 'Kích hoạt', END: 'Kết thúc đợt' }
const PRESETS = [50000, 100000, 250000, 1250000]

const money = (n: number) => `${fmtPoints(n)} đ`
const formula = (c: Pick<PointConfig, 'conversionAmount' | 'pointsPerUnit'>) => `${fmtPoints(c.conversionAmount)} đ = ${fmtPoints(c.pointsPerUnit)} Điểm`
// % hoàn lại quy ước = điểm × giá trị điểm / số tiền
const cashback = (c: Pick<PointConfig, 'conversionAmount' | 'pointsPerUnit' | 'pointValue'>) =>
  `${((c.pointsPerUnit * c.pointValue * 100) / c.conversionAmount).toLocaleString('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%`
const period = (c: PointConfig) => `${fmtDate(c.startAt)} — ${c.endAt ? fmtDate(c.endAt) : 'Vô thời hạn'}`
// Mô phỏng (chỉ hiển thị): dưới bill tối thiểu → 0; làm tròn xuống theo bậc conversionAmount
const simulate = (c: PointConfig, amount: number) =>
  !Number.isFinite(amount) || amount <= 0 || amount < c.minimumEligibleAmount ? 0 : Math.floor(amount / c.conversionAmount) * c.pointsPerUnit

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void }
type ListResult = { key: string; items: PointConfig[]; meta: PointConfigMeta | null; error: string | null }
type FormMode = { kind: 'create' } | { kind: 'edit'; config: PointConfig } | { kind: 'clone'; config: PointConfig }
type Confirm = { kind: 'activate' | 'end'; config: PointConfig }

export default function PointConfigs({ user, onLogout, onNavigate = () => {} }: Props) {
  const [tab, setTab] = useState<ConfigTab>('all')
  const [groups, setGroups] = useServiceGroups()
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<ListResult | null>(null)
  const [form, setForm] = useState<FormMode | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const key = JSON.stringify([tab, q, reload])
  const loading = list?.key !== key
  const meta = list?.meta ?? null
  const active = meta?.timeline.active ?? null

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })

  useEffect(() => {
    const t = setTimeout(() => setQ(searchText.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [searchText])

  useEffect(() => {
    const ctrl = new AbortController()
    const [status, query] = JSON.parse(key) as [ConfigTab, string]
    listPointConfigs({ status, q: query || undefined }, ctrl.signal)
      .then(({ items, meta: m }) => setList({ key, items, meta: m, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setList((prev) => ({ key, items: [], meta: prev?.meta ?? null, error: genericError(err, 'Bạn chưa được cấp quyền cấu hình tích điểm (point.config).') }))
      })
    return () => ctrl.abort()
  }, [key])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const done = (msg: string) => {
    setToast(msg)
    setReload((r) => r + 1)
  }
  function logout() {
    clearTokens()
    onLogout()
  }

  const items = loading ? [] : (list?.items ?? [])
  const error = loading ? null : (list?.error ?? null)

  return (
    <AdminLayout page="pointConfigs" user={user} title="Cấu hình tích điểm" note="Đổi tiền hoá đơn ra điểm thưởng" onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-md pb-space-xl">
        {/* Nút */}
        <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="flex cursor-pointer items-center gap-2 rounded-lg bg-surface-container-lowest px-4 py-2 text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container-low"
              >
                <Icon name="history" size={18} className="text-on-surface-variant" />
                Lịch sử thay đổi quy tắc
              </button>
              <button
                type="button"
                onClick={() => setForm({ kind: 'create' })}
                className="flex cursor-pointer items-center gap-2 rounded-lg bg-gradient-to-r from-primary-container to-surface-tint px-4 py-2 text-body-sm-medium text-on-primary shadow-md hover:opacity-95"
              >
                <Icon name="add_circle" size={18} />
                Tạo cấu hình mới
              </button>
            </div>

        {toast && (
          <div role="status" className="animate-slide-down flex items-center gap-2 rounded-xl bg-primary-fixed px-space-md py-space-sm text-body-sm-medium text-on-primary-fixed">
            <Icon name="check_circle" size={18} />
            {toast}
          </div>
        )}
        {error && <Banner msg={error} />}

        {/* Thẻ cấu hình đang chạy */}
        {meta && (active ? <ActiveHero groups={groups} config={active} onClone={() => setForm({ kind: 'clone', config: active })} onEnd={() => setConfirm({ kind: 'end', config: active })} /> : <NoActive onCreate={() => setForm({ kind: 'create' })} />)}

        {/* Lộ trình */}
        {meta && <Timeline meta={meta} />}

        <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-12">
          {/* Bảng cấu hình */}
          <section aria-label="Danh sách cấu hình" className="space-y-space-lg xl:col-span-8">
            <div className="overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm">
              <div className="flex flex-col gap-3 p-space-md md:flex-row md:items-center md:justify-between">
                <div role="tablist" aria-label="Trạng thái" className="flex flex-wrap gap-1 rounded-xl bg-surface-container-low p-1">
                  {TABS.map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      role="tab"
                      aria-selected={tab === t.value}
                      onClick={() => setTab(t.value)}
                      className={`cursor-pointer rounded-lg px-3 py-1.5 text-body-sm-medium ${tab === t.value ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}
                    >
                      {t.label} ({meta?.counts[t.value] ?? 0})
                    </button>
                  ))}
                </div>
                <label className="relative block md:w-64">
                  <span className="sr-only">Tìm cấu hình</span>
                  <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
                  <input
                    type="search"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Tìm theo tên/mã..."
                    className="w-full rounded-lg bg-surface-container-low py-2 pr-3 pl-9 text-body-sm ring-1 ring-transparent focus:ring-primary-container focus:outline-none"
                  />
                </label>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-left">
                  <thead className="bg-surface-container-low text-caption font-semibold tracking-wide text-on-surface-variant uppercase">
                    <tr>
                      <th className="px-space-md py-3">Tên quy tắc &amp; mã</th>
                      <th className="px-space-md py-3">Tỉ lệ quy đổi</th>
                      <th className="px-space-md py-3">Bill tối thiểu</th>
                      <th className="px-space-md py-3">Dịch vụ áp dụng</th>
                      <th className="px-space-md py-3">Hiệu lực</th>
                      <th className="px-space-md py-3 text-right">Thao tác</th>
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
                    {!loading && !error && items.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-space-md py-8 text-center text-on-surface-variant">
                          {q ? 'Không tìm thấy cấu hình phù hợp.' : 'Chưa có cấu hình tích điểm nào.'}
                        </td>
                      </tr>
                    )}
                    {items.map((c) => (
                      <ConfigRow
                        key={c.id}
                        c={c}
                        groups={groups}
                        onEdit={() => setForm({ kind: 'edit', config: c })}
                        onClone={() => setForm({ kind: 'clone', config: c })}
                        onActivate={() => setConfirm({ kind: 'activate', config: c })}
                        onEnd={() => setConfirm({ kind: 'end', config: c })}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
              {!loading && items.length > 0 && <p className="px-space-md py-3 text-caption text-on-surface-variant">Hiển thị {items.length} cấu hình quy tắc</p>}
            </div>

            {active?.locked && <LockNotice config={active} onClone={() => setForm({ kind: 'clone', config: active })} />}
          </section>

          {/* Mô phỏng */}
          <aside className="xl:col-span-4">
            <Simulator config={active} />
          </aside>
        </div>
      </div>

      {form && (
        <ConfigFormModal
          mode={form}
          groups={groups}
          onGroups={setGroups}
          activeId={active?.id ?? null}
          onClose={() => setForm(null)}
          onSaved={(c) => {
            setForm(null)
            done(form.kind === 'edit' ? `Đã lưu cấu hình ${c.code ?? c.name}.` : c.status === 'ACTIVE' ? `Đã tạo và áp dụng ngay ${c.code ?? c.name}.` : `Đã lên lịch ${c.code ?? c.name}.`)
          }}
        />
      )}
      {confirm && (
        <ConfirmModal
          confirm={confirm}
          active={active}
          onClose={() => setConfirm(null)}
          onDone={(c) => {
            setConfirm(null)
            done(confirm.kind === 'end' ? `Đã kết thúc đợt ${c.code ?? c.name}.` : `Đã kích hoạt ${c.code ?? c.name}.`)
          }}
        />
      )}
      {historyOpen && <HistoryModal onClose={() => setHistoryOpen(false)} />}
    </AdminLayout>
  )
}

function ActiveHero({ config: c, groups, onClone, onEnd }: { config: PointConfig; groups: ServiceGroup[]; onClone: () => void; onEnd: () => void }) {
  return (
    <section aria-label="Cấu hình đang chạy" className="relative w-full overflow-hidden rounded-2xl bg-gradient-to-br from-[#a84a2a] via-[#7a3018] to-[#451b10] p-6 text-on-primary shadow-xl md:p-8">
      <div aria-hidden="true" className="pointer-events-none absolute -top-16 -right-16 h-80 w-80 rounded-full bg-white/5 blur-2xl" />
      <div className="relative z-10 flex flex-col justify-between gap-8 lg:flex-row lg:items-center">
        <div className="flex-1 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/30 px-3 py-1 text-label-badge text-primary-fixed">
              <span className="h-2 w-2 animate-pulse rounded-full bg-primary-fixed-dim" /> ĐANG HOẠT ĐỘNG
            </span>
            {c.code && <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-caption text-primary-fixed-dim">Mã: {c.code}</span>}
          </div>
          <div>
            <h2 className="text-headline-lg font-bold text-white">{c.name}</h2>
            <p className="mt-1 text-body-sm text-white/80">
              Thời gian hiệu lực: <strong className="text-white">{period(c)}</strong>
            </p>
          </div>
          <div className="inline-flex flex-wrap items-center gap-3 rounded-xl bg-black/25 p-3">
            <span className="flex items-center gap-2 text-headline-sm text-secondary-container">
              <Icon name="currency_exchange" size={24} />
              {fmtPoints(c.conversionAmount)} đ = {fmtPoints(c.pointsPerUnit)} Điểm Thưởng
            </span>
            <span className="text-white/40">|</span>
            <span className="text-caption text-white/90">
              Hoàn tiền quy ước: <strong className="font-semibold text-white">{cashback(c)}</strong> tổng bill
            </span>
            <span className="text-white/40">|</span>
            <span className="text-caption text-white/90">
              Hóa đơn tối thiểu: <strong className="font-semibold text-white">{money(c.minimumEligibleAmount)}</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-caption text-white/70">Dịch vụ tích điểm:</span>
            {groupsOf(c.eligibleCategories, groups).map((g) => (
              <span key={g.name} className="flex items-center gap-1 rounded-lg bg-white/15 px-2.5 py-1 text-caption text-white">
                <Icon name={groupIcon(g)} size={14} /> {g.name}
              </span>
            ))}
          </div>
        </div>
        <div className="w-full space-y-4 rounded-2xl bg-white/10 p-5 lg:w-[330px]">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-caption text-white/70">Giao dịch đã áp dụng</p>
              <p className="text-kpi-number text-white"><CountUp value={c.transactionCount} format={fmtPoints} /></p>
            </div>
            <div>
              <p className="text-caption text-white/70">Điểm đã phát hành</p>
              <p className="text-kpi-number text-secondary-container"><CountUp value={c.pointsIssued} format={fmtPoints} /></p>
              <p className="text-caption text-white/70">≈ {money(c.pointsIssued * c.pointValue)}</p>
            </div>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClone} className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-white px-3 whitespace-nowrap py-2 text-body-sm-medium text-red-800 hover:bg-white/90">
              <Icon name="content_copy" size={16} /> Nhân bản
            </button>
            <button type="button" onClick={onEnd} className="flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-error px-3 whitespace-nowrap py-2 text-body-sm-medium text-on-error hover:opacity-90">
              <Icon name="stop_circle" size={16} /> Kết thúc đợt
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}

function NoActive({ onCreate }: { onCreate: () => void }) {
  return (
    <section aria-label="Cấu hình đang chạy" className="flex flex-col items-start gap-3 rounded-2xl bg-secondary-fixed/60 p-6 md:flex-row md:items-center md:justify-between">
      <div className="flex items-start gap-3">
        <Icon name="warning" size={24} className="text-on-secondary-fixed" />
        <div>
          <h2 className="text-body-semibold text-on-secondary-fixed">Chưa có cấu hình đang chạy</h2>
          <p className="text-body-sm text-on-secondary-fixed/80">Hóa đơn mới sẽ không được tích điểm cho tới khi có cấu hình hoạt động.</p>
        </div>
      </div>
      <button type="button" onClick={onCreate} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary">
        Tạo cấu hình
      </button>
    </section>
  )
}

function Timeline({ meta }: { meta: PointConfigMeta }) {
  const steps: { label: string; icon: string; c: PointConfig | null; cls: string; card: string }[] = [
    { label: 'ĐÃ KẾT THÚC', icon: 'check_circle', c: meta.timeline.ended, cls: 'bg-surface-container-high text-on-surface-variant', card: 'bg-surface-container-low' },
    { label: 'ĐANG CHẠY', icon: 'play_arrow', c: meta.timeline.active, cls: 'bg-primary-container text-on-primary ring-4 ring-primary-fixed', card: 'bg-primary-fixed/40' },
    { label: 'ĐÃ LÊN LỊCH', icon: 'schedule', c: meta.timeline.scheduled, cls: 'bg-secondary-fixed text-on-secondary-fixed', card: 'bg-secondary-fixed/30' },
  ]
  return (
    <section aria-label="Lộ trình thực thi" className="rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <h2 className="mb-space-lg flex items-center gap-2 text-headline-sm text-on-surface">
        <Icon name="route" size={22} className="text-primary" />
        Lộ trình thực thi chính sách tích điểm
      </h2>
      <ol className="stagger grid grid-cols-1 gap-space-md md:grid-cols-3">
        {steps.map((s) => (
          <li key={s.label} className="space-y-3">
            <div className="flex items-center gap-3">
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${s.cls}`}>
                <Icon name={s.icon} size={20} />
              </span>
              <div>
                <p className="text-label-badge text-on-surface">{s.label}</p>
                <p className="text-caption text-on-surface-variant">{s.c ? period(s.c) : '—'}</p>
              </div>
            </div>
            <div className={`rounded-xl p-4 ${s.card}`}>
              {s.c ? (
                <>
                  <p className="text-body-sm-medium text-on-surface">{s.c.name}</p>
                  <div className="mt-2 flex items-center justify-between gap-2 text-caption">
                    <span className="rounded bg-surface-container-lowest px-2 py-0.5 text-primary">{formula(s.c)}</span>
                    <span className="text-on-surface-variant">{s.c.status === 'SCHEDULED' ? 'Chờ kích hoạt' : `${fmtPoints(s.c.transactionCount)} giao dịch`}</span>
                  </div>
                </>
              ) : (
                <p className="text-body-sm text-on-surface-variant">Chưa có</p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

function ConfigRow({ c, groups, onEdit, onClone, onActivate, onEnd }: { c: PointConfig; groups: ServiceGroup[]; onEdit: () => void; onClone: () => void; onActivate: () => void; onEnd: () => void }) {
  const badge = STATUS_BADGE[c.status]
  const cats = groupsOf(c.eligibleCategories, groups)
  const btn = 'flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg'
  return (
    <tr className="align-top hover:bg-surface-container-low/60">
      <td className="px-space-md py-3">
        <p className="font-semibold text-on-surface">{c.name}</p>
        <p className="font-mono text-caption text-outline">{c.code ?? '—'}</p>
        <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-label-badge ${badge.cls}`}>{badge.label}</span>
        {c.locked && (
          <span className="mt-1 ml-1 inline-flex items-center gap-0.5 text-caption text-on-surface-variant" title="Đã có giao dịch: khoá công thức">
            <Icon name="lock" size={12} /> Đã khoá
          </span>
        )}
      </td>
      <td className="px-space-md py-3">
        <span className={`rounded-lg px-2.5 py-1 text-body-sm-medium whitespace-nowrap ${c.status === 'ACTIVE' ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-surface-container-high text-on-surface'}`}>{formula(c)}</span>
      </td>
      <td className="px-space-md py-3 text-on-surface">{money(c.minimumEligibleAmount)}</td>
      <td className="px-space-md py-3">
        <div className="flex flex-wrap gap-1">
          {cats.slice(0, 2).map((g) => (
            <span key={g.name} className="rounded bg-surface-container-high px-1.5 py-0.5 text-caption text-on-surface-variant">
              {g.name}
            </span>
          ))}
          {cats.length > 2 && (
            <span className="rounded bg-surface-container-high px-1.5 py-0.5 text-caption text-on-surface-variant" title={cats.slice(2).map((g) => g.name).join(', ')}>
              +{cats.length - 2}
            </span>
          )}
        </div>
      </td>
      <td className="px-space-md py-3">
        <p className="text-on-surface">{fmtDate(c.startAt)}</p>
        <p className="text-caption text-on-surface-variant">{c.endAt ? fmtDate(c.endAt) : 'Vô thời hạn'}</p>
      </td>
      <td className="px-space-md py-3">
        <div className="flex flex-wrap justify-end gap-1">
          {c.status === 'SCHEDULED' && !c.locked && (
            <button type="button" onClick={onEdit} aria-label={`Sửa ${c.name}`} title={`Sửa ${c.name}`} className={`${btn} text-primary hover:bg-surface-container`}>
              <Icon name="edit" size={18} />
            </button>
          )}
          {c.status === 'SCHEDULED' && (
            <button type="button" onClick={onActivate} aria-label={`Kích hoạt ngay ${c.name}`} title={`Kích hoạt ngay ${c.name}`} className={`${btn} text-secondary hover:bg-secondary-fixed/40`}>
              <Icon name="play_circle" size={18} />
            </button>
          )}
          {c.status === 'ACTIVE' && (
            <button type="button" onClick={onEnd} aria-label={`Kết thúc đợt ${c.name}`} title={`Kết thúc đợt ${c.name}`} className={`${btn} text-error hover:bg-error-container/60`}>
              <Icon name="stop_circle" size={18} />
            </button>
          )}
          <button type="button" onClick={onClone} aria-label={`Nhân bản ${c.name}`} title={`Nhân bản ${c.name}`} className={`${btn} text-on-surface-variant hover:bg-surface-container`}>
            <Icon name="content_copy" size={18} />
          </button>
        </div>
      </td>
    </tr>
  )
}

function LockNotice({ config: c, onClone }: { config: PointConfig; onClone: () => void }) {
  return (
    <section aria-label="Khóa bảo toàn dữ liệu" className="flex gap-4 rounded-2xl bg-secondary-fixed/50 p-space-lg">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-secondary-container text-on-secondary-container">
        <Icon name="lock" size={22} />
      </span>
      <div className="space-y-2">
        <h2 className="text-body-semibold text-on-secondary-fixed">Khóa bảo toàn dữ liệu giao dịch kế toán (Audit &amp; Integrity Safeguard)</h2>
        <p className="text-body-sm text-on-secondary-fixed/90">
          Cấu hình <strong>"{c.name}"</strong> đã ghi nhận <strong>{fmtPoints(c.transactionCount)} giao dịch</strong> phát sinh điểm thưởng thực tế. Hệ thống đã tự động khóa công thức quy đổi để
          bảo toàn lịch sử điểm của khách hàng.
        </p>
        <p className="text-caption text-on-secondary-fixed/80">
          Cần thay đổi tỉ lệ tích lũy?{' '}
          <button type="button" onClick={onClone} className="cursor-pointer font-semibold text-primary underline-offset-2 hover:underline">
            Nhân bản &amp; Lên lịch cấu hình thay thế mới →
          </button>
        </p>
      </div>
    </section>
  )
}

function Simulator({ config }: { config: PointConfig | null }) {
  const [amount, setAmount] = useState('100000')
  const value = Number(amount)
  const points = config ? simulate(config, value) : 0
  return (
    <section aria-label="Mô phỏng tích điểm" className="space-y-4 rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <h2 className="flex items-center gap-2 text-headline-sm text-on-surface">
          <Icon name="calculate" size={22} className="text-primary" />
          Mô phỏng tích điểm
        </h2>
        <span className="rounded-full bg-surface-container-high px-2.5 py-1 text-label-badge text-primary">Tính thử</span>
      </div>
      <p className="text-caption text-on-surface-variant">Công cụ thử nghiệm chuyển đổi giá trị thực tế cho thu ngân và quản lý kiểm tra độ chính xác trước khi ban hành.</p>
      <label className="block">
        <span className="text-caption font-semibold tracking-wide text-on-surface-variant uppercase">Số tiền thanh toán giả định (VNĐ)</span>
        <div className="mt-1 flex items-center rounded-xl bg-surface-container-low px-4 py-3 ring-1 ring-transparent focus-within:ring-primary-container">
          <input
            type="number"
            min={0}
            step={10000}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="w-full bg-transparent text-headline-sm text-on-surface focus:outline-none"
          />
          <span className="text-caption text-outline">VND</span>
        </div>
      </label>
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((p) => (
          <button key={p} type="button" onClick={() => setAmount(String(p))} className="cursor-pointer rounded-lg bg-surface-container-low px-2.5 py-1 text-caption text-on-surface hover:bg-surface-container-high">
            {money(p)}
          </button>
        ))}
      </div>
      {config ? (
        <div className="space-y-3 rounded-2xl bg-gradient-to-br from-[#8f4026] to-[#4a2015] p-4 text-on-primary">
          <p className="flex justify-between gap-2 text-caption text-white/80">
            <span>Quy tắc áp dụng: {config.name}</span>
            <strong className="text-secondary-container">{formula(config)}</strong>
          </p>
          <p className="flex items-baseline justify-between">
            <span className="text-body-sm-medium">Khách nhận được:</span>
            <span>
              <span aria-label="Điểm mô phỏng" aria-live="polite" className="text-kpi-number text-secondary-container">
                {fmtPoints(points)}
              </span>{' '}
              <span className="text-body-sm">Điểm</span>
            </span>
          </p>
          {value > 0 && value < config.minimumEligibleAmount && <p className="text-caption text-secondary-fixed">Dưới hóa đơn tối thiểu {money(config.minimumEligibleAmount)} → không tích điểm.</p>}
          <p className="flex justify-between border-t border-white/15 pt-2 text-caption text-white/80">
            <span>Giá trị quy đổi Voucher (1 điểm = {money(config.pointValue)}):</span>
            <strong className="text-white">{money(points * config.pointValue)}</strong>
          </p>
        </div>
      ) : (
        <p className="rounded-xl bg-surface-container-low p-4 text-body-sm text-on-surface-variant">Chưa có cấu hình đang chạy để mô phỏng.</p>
      )}
      <div className="rounded-xl bg-surface-container-low p-3 text-caption text-on-surface-variant">
        <p className="flex items-center gap-1 font-semibold text-on-surface">
          <Icon name="info" size={16} /> Lưu ý nghiệp vụ quầy POS:
        </p>
        <p className="mt-1">Hệ thống tự động làm tròn xuống theo bậc quy đổi (ví dụ 10.000đ = 1 điểm thì 95.000đ tích lũy = 9 điểm).</p>
      </div>
    </section>
  )
}

// ---------------- Hộp thoại tạo / sửa / nhân bản ----------------

type FormState = { name: string; conversionAmount: string; pointsPerUnit: string; minimumEligibleAmount: string; categories: PointCategory[]; start: string; end: string }
type FieldErrors = Partial<Record<'name' | 'conversionAmount' | 'pointsPerUnit' | 'minimumEligibleAmount' | 'categories' | 'start' | 'end', string>>
const tomorrowKey = () => vnDateKey(new Date(Date.now() + 86_400_000))

function initialForm(mode: FormMode, groups: ServiceGroup[]): FormState {
  if (mode.kind === 'create') return { name: '', conversionAmount: '10000', pointsPerUnit: '1', minimumEligibleAmount: '0', categories: groups.filter((g) => g.active).flatMap((g) => g.codes), start: tomorrowKey(), end: '' }
  const c = mode.config
  return {
    name: mode.kind === 'clone' ? `${c.name} (bản sao)`.slice(0, 60) : c.name,
    conversionAmount: String(c.conversionAmount),
    pointsPerUnit: String(c.pointsPerUnit),
    minimumEligibleAmount: String(c.minimumEligibleAmount),
    categories: [...c.eligibleCategories],
    start: mode.kind === 'clone' ? tomorrowKey() : vnDateKey(c.startAt),
    end: mode.kind === 'clone' || !c.endAt ? '' : vnDateKey(c.endAt),
  }
}

const isInt = (s: string) => /^\d+$/.test(s.trim())
function validate(f: FormState): FieldErrors {
  const e: FieldErrors = {}
  if (!f.name.trim()) e.name = 'Nhập tên cấu hình'
  else if (f.name.trim().length > 60) e.name = 'Tên tối đa 60 ký tự'
  if (!isInt(f.conversionAmount) || Number(f.conversionAmount) < 1) e.conversionAmount = 'Số tiền quy đổi phải là số nguyên lớn hơn 0'
  else if (Number(f.conversionAmount) > 100_000_000) e.conversionAmount = 'Số tiền quy đổi tối đa 100.000.000 đ'
  if (!isInt(f.pointsPerUnit) || Number(f.pointsPerUnit) < 1) e.pointsPerUnit = 'Số điểm phải là số nguyên lớn hơn 0'
  else if (Number(f.pointsPerUnit) > 1000) e.pointsPerUnit = 'Số điểm tối đa 1.000'
  if (!isInt(f.minimumEligibleAmount)) e.minimumEligibleAmount = 'Hóa đơn tối thiểu là số nguyên không âm'
  if (f.categories.length === 0) e.categories = 'Chọn ít nhất 1 nhóm dịch vụ'
  if (!f.start) e.start = 'Chọn ngày bắt đầu'
  if (f.start && f.end && f.end < f.start) e.end = 'Ngày kết thúc phải sau ngày bắt đầu'
  return e
}
const FIELD_OF: Record<string, keyof FieldErrors> = {
  'body.name': 'name',
  'body.conversionAmount': 'conversionAmount',
  'body.pointsPerUnit': 'pointsPerUnit',
  'body.minimumEligibleAmount': 'minimumEligibleAmount',
  'body.eligibleCategories': 'categories',
  'body.startAt': 'start',
  'body.endAt': 'end',
}

function ConfigFormModal({ mode, groups, onGroups, activeId, onClose, onSaved }: { mode: FormMode; groups: ServiceGroup[]; onGroups: (g: ServiceGroup[]) => void; activeId: string | null; onClose: () => void; onSaved: (c: PointConfig) => void }) {
  const [f, setF] = useState<FormState>(() => initialForm(mode, groups))
  const [errors, setErrors] = useState<FieldErrors>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [today] = useState(() => vnDateKey(new Date()))
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((prev) => ({ ...prev, [k]: v }))
  // Thêm / xoá nhóm dịch vụ ngay trong form (lưu cho cả quán, không cần lưu cấu hình)
  const [groupName, setGroupName] = useState('')
  const [groupBusy, setGroupBusy] = useState(false)
  const groupError = (e: unknown) => setErrors((prev) => ({ ...prev, categories: e instanceof ApiError && ['DUPLICATE', 'INVALID_STATE', 'VALIDATION_ERROR'].includes(e.code) ? e.message : genericError(e) }))
  async function addGroup() {
    const name = groupName.trim()
    if (!name || groupBusy) return
    setGroupBusy(true)
    try {
      const g = await addServiceGroup(name)
      onGroups([...groups.filter((x) => x.codes[0] !== g.codes[0]), g])
      setF((prev) => ({ ...prev, categories: [...prev.categories.filter((c) => c !== g.codes[0]), ...g.codes] }))
      setErrors((prev) => ({ ...prev, categories: undefined }))
      setGroupName('')
    } catch (e) {
      groupError(e)
    } finally {
      setGroupBusy(false)
    }
  }
  async function dropGroup(g: ServiceGroup) {
    setGroupBusy(true)
    try {
      await removeServiceGroup(g.codes[0])
      onGroups(groups.map((x) => (x === g ? { ...g, active: false } : x)))
      setF((prev) => ({ ...prev, categories: prev.categories.filter((c) => !g.codes.includes(c)) }))
    } catch (e) {
      groupError(e)
    } finally {
      setGroupBusy(false)
    }
  }
  const conv = Number(f.conversionAmount)
  const ppu = Number(f.pointsPerUnit)
  const title = mode.kind === 'edit' ? 'Sửa cấu hình tích điểm' : mode.kind === 'clone' ? 'Nhân bản cấu hình' : 'Tạo quy tắc tích điểm mới'

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    const errs = validate(f)
    setErrors(errs)
    setBanner(null)
    setConflict(null)
    if (Object.keys(errs).length) return
    const input: PointConfigInput = {
      name: f.name.trim(),
      conversionAmount: conv,
      pointsPerUnit: ppu,
      minimumEligibleAmount: Number(f.minimumEligibleAmount),
      eligibleCategories: f.categories,
      startAt: `${f.start}T00:00:00+07:00`,
      endAt: f.end ? `${f.end}T23:59:59+07:00` : null,
    }
    setSubmitting(true)
    try {
      const saved = mode.kind === 'edit' ? await updatePointConfig(mode.config.id, input) : await createPointConfig(input)
      onSaved(saved)
    } catch (err) {
      setSubmitting(false)
      if (err instanceof ApiError) {
        const d = err.details[0] as { reason?: string; message?: string } | undefined
        if (d?.reason === 'TIME_CONFLICT') return setConflict(String(d.message ?? err.message))
        if (err.code === 'VALIDATION_ERROR' && err.details.length) {
          const next: FieldErrors = {}
          for (const x of err.details) {
            const k = FIELD_OF[String(x.field).replace(/\.\d+$/, '')]
            if (k && !next[k]) next[k] = String(x.message)
          }
          if (Object.keys(next).length) return setErrors(next)
        }
      }
      setBanner(genericError(err, 'Bạn chưa được cấp quyền cấu hình tích điểm (point.config).'))
    }
  }

  const err = (k: keyof FieldErrors) => (errors[k] ? { 'aria-invalid': true as const, 'aria-describedby': `cfg-${k}-err` } : {})
  return (
    <Modal
      title={title}
      subtitle="Nghiệp vụ UC-26 • Áp dụng cho hội viên toàn hệ thống"
      icon="tune"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      wide
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={submitting} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm-medium text-on-primary disabled:cursor-not-allowed disabled:opacity-60">
            {submitting ? 'Đang lưu...' : mode.kind === 'edit' ? 'Lưu thay đổi' : 'Lưu cấu hình'}
          </button>
        </>
      }
    >
      {conflict && (
        <div role="alert" className="animate-slide-down flex gap-3 rounded-xl bg-secondary-fixed/60 p-3 text-on-secondary-fixed">
          <Icon name="warning" size={20} />
          <div>
            <p className="text-body-sm-medium">Cảnh báo xung đột thời gian (Conflict Alert)</p>
            <p className="text-caption">{conflict}. Vui lòng kiểm tra lại ngày hiệu lực.</p>
          </div>
        </div>
      )}
      <Banner msg={banner} />
      <div>
        <label htmlFor="cfg-name" className="flex justify-between text-body-sm-medium text-on-surface">
          <span>Tên cấu hình quy tắc *</span>
          <span className="text-caption text-outline">{f.name.trim().length}/60</span>
        </label>
        <input id="cfg-name" value={f.name} maxLength={80} onChange={(e) => set('name', e.target.value)} placeholder="Nhập tên chiến dịch..." className={`mt-1 ${inputCls(!!errors.name)}`} {...err('name')} />
        <FieldError id="cfg-name-err" msg={errors.name} />
      </div>
      <fieldset>
        <legend className="text-body-sm-medium text-on-surface">Tỉ lệ quy đổi điểm thưởng *</legend>
        <div className="mt-1 grid grid-cols-1 gap-3 rounded-xl bg-surface-container-low p-3 sm:grid-cols-2">
          <div>
            <label htmlFor="cfg-conv" className="text-caption text-on-surface-variant">
              Cứ mỗi số tiền chi tiêu (VNĐ)
            </label>
            <input id="cfg-conv" type="number" min={1} value={f.conversionAmount} onChange={(e) => set('conversionAmount', e.target.value)} className={`mt-1 ${inputCls(!!errors.conversionAmount)}`} {...err('conversionAmount')} />
            <FieldError id="cfg-conversionAmount-err" msg={errors.conversionAmount} />
          </div>
          <div>
            <label htmlFor="cfg-ppu" className="text-caption text-on-surface-variant">
              Khách nhận được (Điểm)
            </label>
            <input id="cfg-ppu" type="number" min={1} value={f.pointsPerUnit} onChange={(e) => set('pointsPerUnit', e.target.value)} className={`mt-1 ${inputCls(!!errors.pointsPerUnit)}`} {...err('pointsPerUnit')} />
            <FieldError id="cfg-pointsPerUnit-err" msg={errors.pointsPerUnit} />
          </div>
          {conv > 0 && ppu > 0 && <p className="text-caption text-on-surface-variant sm:col-span-2">Tương đương hoàn lại {cashback({ conversionAmount: conv, pointsPerUnit: ppu, pointValue: 100 })} giá trị mỗi giao dịch (1 điểm = 100 đ).</p>}
        </div>
      </fieldset>
      <div>
        <label htmlFor="cfg-min" className="text-body-sm-medium text-on-surface">
          Giá trị hóa đơn tối thiểu để tích điểm (VNĐ)
        </label>
        <input id="cfg-min" type="number" min={0} value={f.minimumEligibleAmount} onChange={(e) => set('minimumEligibleAmount', e.target.value)} className={`mt-1 ${inputCls(!!errors.minimumEligibleAmount)}`} {...err('minimumEligibleAmount')} />
        <FieldError id="cfg-minimumEligibleAmount-err" msg={errors.minimumEligibleAmount} />
      </div>
      <fieldset aria-describedby={errors.categories ? 'cfg-categories-err' : undefined}>
        <legend className="text-body-sm-medium text-on-surface">Nhóm dịch vụ áp dụng *</legend>
        <div className="mt-1 flex flex-wrap gap-2">
          {groups
            .filter((g) => g.active || g.codes.some((c) => f.categories.includes(c)))
            .map((g) => {
              const on = g.codes.some((c) => f.categories.includes(c))
              return (
                <span key={g.codes[0]} className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-body-sm ring-1 ${on ? 'bg-primary-fixed/50 text-on-primary-fixed ring-primary-container' : 'bg-surface-container-lowest text-on-surface-variant ring-surface-container-highest'}`}>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => set('categories', on ? f.categories.filter((c) => !g.codes.includes(c)) : groups.flatMap((x) => x.codes).filter((c) => g.codes.includes(c) || f.categories.includes(c)))}
                      className="accent-primary-container"
                    />
                    {g.name}
                  </label>
                  {g.custom && g.active && (
                    <button type="button" disabled={groupBusy} onClick={() => void dropGroup(g)} aria-label={`Xoá nhóm ${g.name}`} title="Xoá nhóm" className="-mr-1 flex h-6 w-6 cursor-pointer items-center justify-center rounded-md hover:bg-black/20 disabled:opacity-50">
                      <Icon name="close" size={14} />
                    </button>
                  )}
                </span>
              )
            })}
        </div>
        <div className="mt-2 flex gap-2">
          <input
            value={groupName}
            maxLength={30}
            onChange={(e) => setGroupName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault() // Enter ở ô này chỉ thêm nhóm, không lưu cả cấu hình
              void addGroup()
            }}
            aria-label="Tên nhóm mới"
            placeholder="Thêm nhóm khác, vd: Phụ kiện"
            className={`min-w-0 flex-1 ${inputCls()}`}
          />
          <button type="button" disabled={!groupName.trim() || groupBusy} onClick={() => void addGroup()} className="shrink-0 cursor-pointer rounded-lg bg-surface-container-high px-4 text-body-sm-medium text-on-surface hover:bg-surface-container-highest disabled:cursor-not-allowed disabled:opacity-50">
            Thêm nhóm
          </button>
        </div>
        <FieldError id="cfg-categories-err" msg={errors.categories} />
      </fieldset>
      <fieldset>
        <legend className="text-body-sm-medium text-on-surface">Khung thời gian áp dụng</legend>
        <div className="mt-1 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="cfg-start" className="text-caption text-on-surface-variant">
              Ngày bắt đầu *
            </label>
            <input id="cfg-start" type="date" value={f.start} onChange={(e) => set('start', e.target.value)} className={`mt-1 ${inputCls(!!errors.start)}`} {...err('start')} />
            <FieldError id="cfg-start-err" msg={errors.start} />
          </div>
          <div>
            <label htmlFor="cfg-end" className="text-caption text-on-surface-variant">
              Ngày kết thúc (để trống = vô thời hạn)
            </label>
            <input id="cfg-end" type="date" value={f.end} min={f.start || undefined} onChange={(e) => set('end', e.target.value)} className={`mt-1 ${inputCls(!!errors.end)}`} {...err('end')} />
            <FieldError id="cfg-end-err" msg={errors.end} />
          </div>
        </div>
        {mode.kind !== 'edit' && f.start && f.start <= today && (
          <p className="mt-2 text-caption text-secondary">Ngày bắt đầu là hôm nay hoặc trước đó → áp dụng ngay{activeId ? ', cấu hình đang chạy sẽ kết thúc' : ''}.</p>
        )}
      </fieldset>
    </Modal>
  )
}

function ConfirmModal({ confirm, active, onClose, onDone }: { confirm: Confirm; active: PointConfig | null; onClose: () => void; onDone: (c: PointConfig) => void }) {
  const [busy, setBusy] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  const c = confirm.config
  const isEnd = confirm.kind === 'end'
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setBanner(null)
    try {
      onDone(await setPointConfigState(c.id, confirm.kind))
    } catch (err) {
      setBusy(false)
      setBanner(genericError(err))
    }
  }
  return (
    <Modal
      title={isEnd ? 'Kết thúc đợt tích điểm' : 'Kích hoạt cấu hình ngay'}
      icon={isEnd ? 'stop_circle' : 'play_circle'}
      iconCls={isEnd ? 'bg-error-container text-error' : 'bg-secondary-fixed text-on-secondary-fixed'}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className={`cursor-pointer rounded-lg px-4 py-2 text-body-sm-medium disabled:opacity-60 ${isEnd ? 'bg-error text-on-error' : 'bg-primary-container text-on-primary'}`}>
            {busy ? 'Đang xử lý...' : isEnd ? 'Xác nhận kết thúc' : 'Xác nhận kích hoạt'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="text-body-sm text-on-surface">
        {isEnd ? (
          <>
            Kết thúc <strong>"{c.name}"</strong> ngay bây giờ? Hóa đơn mới sẽ không được tích điểm cho tới khi có cấu hình khác chạy.
          </>
        ) : (
          <>
            Kích hoạt <strong>"{c.name}"</strong> ngay bây giờ?
            {active && (
              <>
                {' '}
                Cấu hình đang chạy <strong>"{active.name}"</strong> sẽ kết thúc.
              </>
            )}
          </>
        )}
      </p>
    </Modal>
  )
}

function HistoryModal({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<{ items: PointConfigHistoryItem[] | null; error: string | null }>({ items: null, error: null })
  useEffect(() => {
    const ctrl = new AbortController()
    listPointConfigHistory(ctrl.signal)
      .then((items) => setState({ items, error: null }))
      .catch((err: unknown) => !ctrl.signal.aborted && setState({ items: [], error: genericError(err) }))
    return () => ctrl.abort()
  }, [])
  return (
    <Modal
      title="Lịch sử thay đổi quy tắc"
      subtitle="50 thay đổi gần nhất"
      icon="history"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onClose()
      }}
      wide
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <Banner msg={state.error} />
      {state.items === null && <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}
      {state.items?.length === 0 && !state.error && <p className="text-body-sm text-on-surface-variant">Chưa có thay đổi nào.</p>}
      {state.items && state.items.length > 0 && (
        <ol aria-label="Lịch sử" className="space-y-3">
          {state.items.map((h) => (
            <li key={h.id} className="flex items-start justify-between gap-3 rounded-xl bg-surface-container-low p-3">
              <div>
                <p className="text-body-sm-medium text-on-surface">
                  {HISTORY_LABEL[h.action] ?? h.action}: {h.name ?? '—'} {h.code && <span className="font-mono text-caption text-outline">({h.code})</span>}
                </p>
                <p className="text-caption text-on-surface-variant">Bởi {h.actorName ? <Who id={h.actorId} name={h.actorName} /> : 'Hệ thống'}</p>
              </div>
              <time className="shrink-0 text-caption text-on-surface-variant" dateTime={h.createdAt}>
                {fmtDateTime(h.createdAt)}
              </time>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  )
}
