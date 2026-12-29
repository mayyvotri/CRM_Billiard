import { useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { archivePosition, archiveTemplate, createPosition, createTemplate, getRosterSetup, renamePosition, setStaffing, updateTemplate } from '../../api/roster'
import type { RosterSetup as Setup, ShiftTemplate, StaffingRow, WorkPosition } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn "Thiết lập ca" (lịch tuần – Đợt 2, 23/12/2026): chủ quán + quản lý (shift.manage) đặt
// - vị trí làm việc (Quầy, Chạy khu…),
// - ca mẫu (mặc định Sáng 08–16, Tối 16–23, Khuya 22–hết khách; sửa / thêm / xoá),
// - định biên: mỗi ca, mỗi thứ cần bao nhiêu người ở từng vị trí (vd thứ 2 ca tối: 1 Quầy + 3 Chạy khu).
// Lịch từng tuần (nhân viên đăng ký khi quản lý mở, quản lý xếp chỗ trống) tạo chỗ theo định biên này.

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'] as const
const WEEKDAY_FULL = ['Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật']
const primaryBtn = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60'
const ghostBtn = 'cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-60'
const card = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'

const fmtHours = (m: number) => (m % 60 ? `${Math.floor(m / 60)} giờ ${m % 60} phút` : `${m / 60} giờ`)
const templateTime = (t: ShiftTemplate) =>
  t.untilClose ? `${t.startTime} – hết khách` : `${t.startTime} – ${t.endTime}${t.overnight ? ' (hôm sau)' : ''}${t.durationMinutes ? ` · ${fmtHours(t.durationMinutes)}` : ''}`

type Run = (fn: () => Promise<Setup>, ok: string) => Promise<boolean>

export default function RosterSetup({ user, onLogout, onNavigate }: Props) {
  const { data: loaded, error } = useLoad('rosterSetup', getRosterSetup, onLogout)
  const [fresh, setFresh] = useState<Setup | null>(null) // kết quả mới nhất sau khi lưu
  const data = fresh ?? loaded
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null)

  // Chạy 1 thao tác ghi: thành công → vẽ lại theo thiết lập máy chủ trả về; lỗi → báo lý do
  const run: Run = async (fn, ok) => {
    setMsg(null)
    try {
      setFresh(await fn())
      setMsg({ text: ok })
      return true
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return false
      }
      setMsg({ text: genericError(err), bad: true })
      return false
    }
  }

  return (
    // Không có mục riêng trong menu (30/12/2026): mở từ nút góc phải "Xếp lịch tuần", nên menu sáng ở mục đó
    <AdminLayout page="rosterWeek" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div>
          <button type="button" onClick={() => onNavigate('rosterWeek')} className="mb-space-sm flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high">
            <Icon name="arrow_back" size={18} /> Về Xếp lịch tuần
          </button>
          <h1 className="text-headline-lg tracking-tight text-on-surface">Thiết lập ca</h1>
          <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">
            Đặt vị trí làm việc, giờ từng ca và số người cần cho mỗi ca theo từng thứ. Lịch từng tuần (nhân viên đăng ký khi bạn mở, chỗ còn trống bạn xếp) tạo chỗ theo
            thiết lập này.
          </p>
        </div>
        <Banner msg={error} />
        {msg && (
          <p role={msg.bad ? 'alert' : 'status'} className={`rounded-xl px-space-md py-2 text-body-sm ${msg.bad ? 'bg-error-container/60 text-on-error-container' : 'bg-emerald-500/15 text-on-surface'}`}>
            {msg.text}
          </p>
        )}
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        {data && (
          <>
            <div className="grid grid-cols-1 items-start gap-space-lg xl:grid-cols-2">
              <Positions data={data} run={run} />
              <Templates data={data} run={run} />
            </div>
            <Staffing data={data} run={run} />
          </>
        )}
      </div>
    </AdminLayout>
  )
}

// ---------------- Vị trí ----------------

function Positions({ data, run }: { data: Setup; run: Run }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null)
  const [confirm, setConfirm] = useState<WorkPosition | null>(null)
  const full = data.positions.length >= data.limits.positions

  async function add(e: FormEvent) {
    e.preventDefault()
    const n = name.trim()
    if (!n) return
    setBusy(true)
    if (await run(() => createPosition(n), `Đã thêm vị trí "${n}".`)) setName('')
    setBusy(false)
  }
  async function rename(e: FormEvent) {
    e.preventDefault()
    if (!editing) return
    const n = editing.name.trim()
    if (!n) return
    setBusy(true)
    if (await run(() => renamePosition(editing.id, n), `Đã đổi tên thành "${n}".`)) setEditing(null)
    setBusy(false)
  }

  return (
    <section aria-label="Vị trí làm việc" className={`${card} space-y-space-md`}>
      <div>
        <h2 className="text-headline-sm font-bold text-on-surface">Vị trí làm việc</h2>
        <p className="text-caption text-on-surface-variant">Ví dụ: Quầy, Chạy khu. Nhân viên đăng ký vào vị trí nào thì làm vị trí đó.</p>
      </div>
      {data.positions.length === 0 ? (
        <p className="rounded-xl bg-surface-container p-space-md text-center text-body-sm text-on-surface-variant">Chưa có vị trí nào.</p>
      ) : (
        <ul className="divide-y divide-surface-container">
          {data.positions.map((p) => (
            <li key={p.id} aria-label={p.name} className="flex items-center justify-between gap-space-sm py-space-xs">
              {editing?.id === p.id ? (
                <form onSubmit={rename} className="flex flex-1 gap-space-xs">
                  <input
                    aria-label={`Tên mới cho ${p.name}`}
                    value={editing.name}
                    onChange={(e) => setEditing({ id: p.id, name: e.target.value })}
                    maxLength={40}
                    autoFocus
                    className={inputCls()}
                  />
                  <button type="submit" disabled={busy || !editing.name.trim()} className={ghostBtn}>
                    Lưu
                  </button>
                  <button type="button" onClick={() => setEditing(null)} className={ghostBtn}>
                    Huỷ
                  </button>
                </form>
              ) : (
                <>
                  <span className="text-body-sm font-semibold text-on-surface">{p.name}</span>
                  <span className="flex gap-space-xs">
                    <button type="button" aria-label={`Đổi tên ${p.name}`} onClick={() => setEditing({ id: p.id, name: p.name })} className={ghostBtn}>
                      <Icon name="edit" size={16} />
                    </button>
                    <button type="button" aria-label={`Xoá vị trí ${p.name}`} onClick={() => setConfirm(p)} className={`${ghostBtn} text-error`}>
                      <Icon name="delete" size={16} />
                    </button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className="text-caption text-on-surface-variant">Đã đủ {data.limits.positions} vị trí.</p>
      ) : (
        <form onSubmit={add} className="flex gap-space-sm">
          <input aria-label="Tên vị trí mới" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="VD: Chạy khu" className={inputCls()} />
          <button type="submit" disabled={busy || !name.trim()} className={`${primaryBtn} shrink-0`}>
            <Icon name="add" size={18} /> Thêm vị trí
          </button>
        </form>
      )}
      {confirm && (
        <ConfirmDelete
          title="Xoá vị trí?"
          text={`Xoá "${confirm.name}"? Vị trí này sẽ bị bỏ khỏi định biên của mọi ca.`}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            const p = confirm
            setConfirm(null)
            await run(() => archivePosition(p.id), `Đã xoá vị trí "${p.name}".`)
          }}
        />
      )}
    </section>
  )
}

// ---------------- Ca mẫu ----------------

function Templates({ data, run }: { data: Setup; run: Run }) {
  const [form, setForm] = useState<ShiftTemplate | 'new' | null>(null)
  const [confirm, setConfirm] = useState<ShiftTemplate | null>(null)
  const full = data.templates.length >= data.limits.templates
  return (
    <section aria-label="Ca làm việc" className={`${card} space-y-space-md`}>
      <div className="flex flex-wrap items-start justify-between gap-space-sm">
        <div>
          <h2 className="text-headline-sm font-bold text-on-surface">Ca làm việc</h2>
          <p className="text-caption text-on-surface-variant">Ca "tới hết khách" tính công theo giờ tan ca thực tế, không có tăng ca.</p>
        </div>
        {!full && (
          <button type="button" onClick={() => setForm('new')} className={primaryBtn}>
            <Icon name="add" size={18} /> Thêm ca
          </button>
        )}
      </div>
      {data.templates.length === 0 ? (
        <p className="rounded-xl bg-surface-container p-space-md text-center text-body-sm text-on-surface-variant">Chưa có ca nào. Bấm "Thêm ca" để tạo.</p>
      ) : (
        <ul className="divide-y divide-surface-container">
          {data.templates.map((t) => (
            <li key={t.id} aria-label={t.name} className="flex items-center justify-between gap-space-sm py-space-xs">
              <div>
                <p className="text-body-sm font-semibold text-on-surface">{t.name}</p>
                <p className="text-caption text-on-surface-variant">{templateTime(t)}</p>
              </div>
              <span className="flex gap-space-xs">
                <button type="button" aria-label={`Sửa ${t.name}`} onClick={() => setForm(t)} className={ghostBtn}>
                  <Icon name="edit" size={16} />
                </button>
                <button type="button" aria-label={`Xoá ${t.name}`} onClick={() => setConfirm(t)} className={`${ghostBtn} text-error`}>
                  <Icon name="delete" size={16} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {form && <TemplateForm template={form === 'new' ? null : form} run={run} onClose={() => setForm(null)} />}
      {confirm && (
        <ConfirmDelete
          title="Xoá ca?"
          text={`Xoá "${confirm.name}" (${templateTime(confirm)})? Định biên của ca này cũng mất. Lịch đã xếp trước đó không đổi.`}
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            const t = confirm
            setConfirm(null)
            await run(() => archiveTemplate(t.id), `Đã xoá "${t.name}".`)
          }}
        />
      )}
    </section>
  )
}

function TemplateForm({ template, run, onClose }: { template: ShiftTemplate | null; run: Run; onClose: () => void }) {
  const [name, setName] = useState(template?.name ?? '')
  const [start, setStart] = useState(template?.startTime ?? '08:00')
  const [end, setEnd] = useState(template?.endTime ?? '16:00')
  const [untilClose, setUntilClose] = useState(template?.untilClose ?? false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const n = name.trim()
    if (!n) return setErr('Vui lòng nhập tên ca.')
    if (!start || (!untilClose && !end)) return setErr('Vui lòng chọn giờ bắt đầu và giờ kết thúc.')
    if (!untilClose && start === end) return setErr('Giờ kết thúc phải khác giờ bắt đầu.')
    setErr(null)
    setBusy(true)
    const input = { name: n, startTime: start, endTime: untilClose ? null : end }
    const ok = await run(() => (template ? updateTemplate(template.id, input) : createTemplate(input)), template ? `Đã lưu "${n}".` : `Đã thêm "${n}".`)
    setBusy(false)
    if (ok) onClose()
  }

  const overnight = !untilClose && !!end && !!start && end < start
  return (
    <Modal
      title={template ? 'Sửa ca' : 'Thêm ca'}
      icon="schedule"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => void submit(e)}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className={primaryBtn}>
            {busy ? 'Đang lưu…' : 'Lưu ca'}
          </button>
        </>
      }
    >
      <label className="flex flex-col gap-space-xs text-body-sm font-semibold text-on-surface">
        Tên ca
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="VD: Ca tối" className={inputCls()} />
      </label>
      <div className="grid grid-cols-2 gap-space-sm">
        <label className="flex flex-col gap-space-xs text-body-sm font-semibold text-on-surface">
          Bắt đầu
          <input type="time" value={start} onChange={(e) => setStart(e.target.value)} className={inputCls()} />
        </label>
        <label className="flex flex-col gap-space-xs text-body-sm font-semibold text-on-surface">
          Kết thúc
          <input type="time" value={untilClose ? '' : end} disabled={untilClose} onChange={(e) => setEnd(e.target.value)} className={inputCls()} />
        </label>
      </div>
      <label className="flex cursor-pointer items-center gap-space-sm text-body-sm text-on-surface">
        <input type="checkbox" checked={untilClose} onChange={(e) => setUntilClose(e.target.checked)} className="h-4 w-4" />
        Làm tới hết khách (không có giờ kết thúc)
      </label>
      {overnight && <p className="text-caption text-on-surface-variant">Ca qua đêm: kết thúc lúc {end} hôm sau.</p>}
      <FieldError id="template-error" msg={err ?? undefined} />
    </Modal>
  )
}

// ---------------- Định biên ----------------

function Staffing({ data, run }: { data: Setup; run: Run }) {
  const [selected, setSelected] = useState<string | null>(null)
  const template = data.templates.find((t) => t.id === selected) ?? data.templates[0]
  if (!template) return null
  return (
    <section aria-label="Định biên" className={`${card} space-y-space-md`}>
      <div>
        <h2 className="text-headline-sm font-bold text-on-surface">Số người mỗi ca</h2>
        <p className="text-caption text-on-surface-variant">Chọn ca rồi nhập số người cần ở từng vị trí cho mỗi thứ. Để 0 = ngày đó ca này không cần người ở vị trí đó.</p>
      </div>
      <div role="tablist" aria-label="Chọn ca" className="flex flex-wrap gap-space-xs">
        {data.templates.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === template.id}
            onClick={() => setSelected(t.id)}
            className={`cursor-pointer rounded-full px-3 py-1.5 text-body-sm font-semibold ${t.id === template.id ? 'bg-primary-container text-on-primary' : 'bg-surface-container text-on-surface hover:bg-surface-container-high'}`}
          >
            {t.name}
          </button>
        ))}
      </div>
      {data.positions.length === 0 ? (
        <p className="rounded-xl bg-surface-container p-space-md text-center text-body-sm text-on-surface-variant">Thêm vị trí làm việc trước để đặt số người cho từng ca.</p>
      ) : (
        // key: đổi ca hoặc máy chủ trả định biên mới → nhập lại từ đầu
        <StaffingGrid key={`${template.id}-${JSON.stringify(template.staffing)}`} template={template} positions={data.positions} run={run} />
      )}
    </section>
  )
}

const cellKey = (weekday: number, positionId: string) => `${weekday}:${positionId}`
const toCells = (rows: StaffingRow[]) => Object.fromEntries(rows.map((r) => [cellKey(r.weekday, r.positionId), r.count]))

function StaffingGrid({ template, positions, run }: { template: ShiftTemplate; positions: WorkPosition[]; run: Run }) {
  const [cells, setCells] = useState<Record<string, number>>(() => toCells(template.staffing))
  const [busy, setBusy] = useState(false)
  const initial = toCells(template.staffing)
  const valueOf = (wd: number, pid: string) => cells[cellKey(wd, pid)] ?? 0
  const dirty = positions.some((p) => WEEKDAYS.some((_, i) => valueOf(i + 1, p.id) !== (initial[cellKey(i + 1, p.id)] ?? 0)))
  const set = (wd: number, pid: string, raw: string) => {
    const n = Math.max(0, Math.min(20, Math.floor(Number(raw) || 0)))
    setCells((c) => ({ ...c, [cellKey(wd, pid)]: n }))
  }
  // Chép số người của thứ 2 cho cả tuần
  const copyMonday = () =>
    setCells((c) => {
      const next = { ...c }
      for (const p of positions) for (let wd = 2; wd <= 7; wd += 1) next[cellKey(wd, p.id)] = c[cellKey(1, p.id)] ?? 0
      return next
    })

  async function save() {
    const rows: StaffingRow[] = []
    for (const p of positions) for (let wd = 1; wd <= 7; wd += 1) if (valueOf(wd, p.id) > 0) rows.push({ weekday: wd, positionId: p.id, count: valueOf(wd, p.id) })
    setBusy(true)
    await run(() => setStaffing(template.id, rows), `Đã lưu số người của ${template.name}.`)
    setBusy(false)
  }

  return (
    <div className="space-y-space-sm">
      <p className="text-body-sm text-on-surface-variant">
        {template.name}: {templateTime(template)}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1060px] text-left text-body-sm">
          <thead className="text-caption text-on-surface-variant">
            <tr>
              <th scope="col" className="py-space-xs pr-space-sm font-semibold">
                Vị trí
              </th>
              {WEEKDAYS.map((d, i) => (
                <th key={d} scope="col" title={WEEKDAY_FULL[i]} className="px-1 py-space-xs text-center font-semibold">
                  {d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => (
              <tr key={p.id} className="border-t border-surface-container">
                <th scope="row" className="sticky left-0 z-10 bg-[#0f121c] py-space-xs pr-space-sm font-semibold text-on-surface">
                  {p.name}
                </th>
                {WEEKDAYS.map((_, i) => (
                  <td key={i} className="px-1 py-space-xs">
                    <CountStepper label={`${p.name} ${WEEKDAY_FULL[i]}`} value={valueOf(i + 1, p.id)} onChange={(v) => set(i + 1, p.id, v)} />
                  </td>
                ))}
              </tr>
            ))}
            <tr className="border-t border-surface-container text-on-surface-variant">
              <th scope="row" className="py-space-xs pr-space-sm font-semibold">
                Tổng
              </th>
              {WEEKDAYS.map((d, i) => (
                <td key={d} aria-label={`Tổng ${WEEKDAY_FULL[i]}`} className="px-1 py-space-xs text-center font-semibold">
                  {positions.reduce((s, p) => s + valueOf(i + 1, p.id), 0)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap justify-end gap-space-sm">
        <button type="button" onClick={copyMonday} className={ghostBtn}>
          Chép thứ 2 cho cả tuần
        </button>
        <button type="button" onClick={() => void save()} disabled={busy || !dirty} className={primaryBtn}>
          {busy ? 'Đang lưu…' : 'Lưu số người'}
        </button>
      </div>
    </div>
  )
}

// Ô số người: nút − bên trái, + bên phải (44px cho dễ bấm trên điện thoại), vẫn gõ số trực tiếp được
const MAX_COUNT = 20
const countBtn = 'flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center text-on-surface hover:bg-surface-container-high active:bg-surface-container-highest disabled:cursor-not-allowed disabled:opacity-30'
function CountStepper({ label, value, onChange }: { label: string; value: number; onChange: (v: string) => void }) {
  return (
    <div className="mx-auto flex w-fit items-center overflow-hidden rounded-lg border border-outline-variant bg-surface-container">
      <button type="button" aria-label={`Giảm ${label}`} disabled={value <= 0} onClick={() => onChange(String(value - 1))} className={countBtn}>
        <Icon name="remove" size={22} />
      </button>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={MAX_COUNT}
        aria-label={label}
        value={value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-10 [appearance:textfield] bg-transparent text-center text-body-lg font-bold text-on-surface outline-none focus:bg-surface-container-high [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <button type="button" aria-label={`Tăng ${label}`} disabled={value >= MAX_COUNT} onClick={() => onChange(String(value + 1))} className={countBtn}>
        <Icon name="add" size={22} />
      </button>
    </div>
  )
}

function ConfirmDelete({ title, text, onClose, onConfirm }: { title: string; text: string; onClose: () => void; onConfirm: () => void }) {
  return (
    <Modal
      title={title}
      icon="delete"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onConfirm()
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Giữ lại" />
          <button type="submit" className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error">
            Xoá
          </button>
        </>
      }
    >
      <p className="text-body-sm text-on-surface">{text}</p>
    </Modal>
  )
}
