import { useState } from 'react'
import type { FormEvent } from 'react'
import type { FixInput } from '../../api/attendance'
import type { PayColumns, PayEntry, PayItem, PayPart, PayTable, Payroll, PayrollRow, WageInput } from '../../api/payroll'
import { Icon } from '../../components/Icon'
import { fmtTime } from '../customer/format'
import { addDays, dayMonth, fmtDuration, fmtVnd } from '../staff/workFormat'
import { Avatar, CancelBtn, FieldError, Modal } from './adminUi'
import { inputCls, parseWage, vnToday, wageFormOf } from './adminUiUtils'
import type { WageForm } from './adminUiUtils'
import { fromVnInput, toVnInput } from './campaignFormat'

// Hai bảng lương vẽ đúng mẫu Google Sheet của quán (30/12/2026): nền trắng, tiêu đề xanh, đầu cột vàng.
// - TotalTable: bảng tổng "BẢNG CHỐT LƯƠNG THƯỞNG PHẠT", bấm tên → bảng chi tiết, nút bút → nhập khoản.
// - DetailTable: từng ngày trong tháng, bên trái giờ làm, bên phải tăng ca.

const cell = 'border border-neutral-400 px-2 py-1.5 whitespace-nowrap'
const money = `${cell} text-right tabular-nums`
const COLS: { key: keyof PayColumns; label: string }[] = [
  { key: 'salary', label: 'LƯƠNG' },
  { key: 'bonus', label: 'THƯỞNG' },
  { key: 'penalty', label: 'PHẠT' },
  { key: 'shortage', label: 'ÂM QUẦY/KHO' },
  { key: 'shirtHold', label: 'Giữ Áo' },
  { key: 'shirtReturn', label: 'Trả Áo' },
  { key: 'advance', label: 'ỨNG' },
  { key: 'net', label: 'THỰC NHẬN' },
]
const nameOf = (r: { fullName: string | null }) => r.fullName ?? 'Nhân viên'

export function TotalTable({ data, onOpen, onEdit }: { data: Payroll; onOpen: (r: PayrollRow) => void; onEdit: (r: PayrollRow) => void }) {
  return (
    <div className="overflow-x-auto rounded-xl bg-white">
      <table aria-label="Bảng lương tổng" className="w-full border-collapse text-body-sm text-neutral-900">
        <thead>
          <tr>
            <th colSpan={10} className="border border-neutral-400 bg-[#00ffff] px-2 py-2 text-center text-body-lg font-bold">
              BẢNG CHỐT LƯƠNG THƯỞNG PHẠT NHÂN VIÊN THÁNG {Number(data.month.slice(5))}
            </th>
          </tr>
          <tr className="bg-[#ffff00]">
            <th className={`${cell} sticky left-0 bg-[#ffff00] text-left font-medium`}>TÊN NV</th>
            {COLS.map((c) => (
              <th key={c.key} className={`${cell} text-center font-medium`}>
                {c.label}
              </th>
            ))}
            <th className={`${cell} text-left font-medium`}>GHI CHÚ</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.id}>
              <th scope="row" className={`${cell} sticky left-0 bg-white text-left font-normal`}>
                <span className="flex items-center gap-2">
                  <Avatar id={r.id} name={r.fullName} size={28} />
                  <button type="button" aria-label={`Bảng chi tiết ${nameOf(r)}`} onClick={() => onOpen(r)} className="flex-1 cursor-pointer text-left font-semibold text-blue-700 underline">
                    {nameOf(r)}
                  </button>
                  {r.canEdit && (
                    <button type="button" aria-label={`Nhập khoản ${nameOf(r)}`} onClick={() => onEdit(r)} className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-700 hover:bg-neutral-200">
                      <Icon name="edit" size={18} />
                    </button>
                  )}
                </span>
              </th>
              {COLS.map((c) => (
                <td key={c.key} className={`${money} ${c.key === 'net' ? 'font-bold' : ''} ${r.pay[c.key] < 0 ? 'text-red-600' : ''}`}>
                  {r.pay[c.key] || c.key === 'salary' || c.key === 'net' ? fmtVnd(r.pay[c.key]) : ''}
                </td>
              ))}
              <td className={`${cell} max-w-60 truncate`} title={r.entry.note || undefined}>
                {r.entry.note}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-bold">
            <th scope="row" className={`${cell} sticky left-0 bg-white text-center text-headline-sm text-red-600`}>
              TỔNG
            </th>
            {COLS.map((c) => (
              <td key={c.key} className={money}>
                {fmtVnd(data.totals.pay[c.key])}
              </td>
            ))}
            <td className={cell} />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** baseRate / overtimeRate: mức đang áp dụng, ghi ở đầu mỗi bên. onOvertime: bấm giá tiền/h của lượt tăng ca để đặt giá riêng (không truyền = chỉ xem).
 * Giá tiền/h ghi đủ mọi ngày, ngày không có công thì chữ nhạt (01/01/2027). onWork: bấm giờ vào / ra để sửa công, ngày trống bấm dấu + để thêm công (part null). */
export function DetailTable({ name, table, baseRate, overtimeRate, onOvertime, onWork }: { name: string; table: PayTable; baseRate?: number | null; overtimeRate?: number | null; onOvertime?: (p: PayPart, date: string) => void; onWork?: (p: PayPart | null, date: string) => void }) {
  const head = ['Ngày', 'Giờ vào', 'Giờ ra', 'Tổng giờ làm', 'Giá tiền/h', 'Tổng tiền']
  const today = vnToday()
  const fixes = [...new Map(table.rows.flatMap((r) => [r.work, r.overtime].flatMap((p) => (p?.fix ? [[p.attendanceId, { date: r.date, fix: p.fix }] as const] : [])))).values()]
  const clock = (day: number, date: string, p: PayPart | null, overtime: boolean, out: boolean) => {
    const text = !p ? '' : out ? (p.outAt ? fmtTime(p.outAt) : '?') : fmtTime(p.inAt)
    if ((overtime && !p?.second) || !onWork) return text // bên tăng ca chỉ sửa giờ được ở lượt của ca thứ 2
    if (p?.attendanceId)
      return (
        <button type="button" aria-label={`Sửa công ngày ${day}: giờ ${out ? 'ra' : 'vào'}`} onClick={() => onWork(p, date)} className="cursor-pointer text-blue-700 underline">
          {text}
        </button>
      )
    if (p || out || date > today) return text
    return (
      <button type="button" aria-label={`Thêm công ngày ${day}`} onClick={() => onWork(null, date)} className="w-full cursor-pointer text-center font-bold text-blue-700">
        +
      </button>
    )
  }
  const side = (day: number, date: string, p: PayPart | null, overtime: boolean, dayRate?: number | null) => (
    <>
      <td className={`${cell} text-[#c55a11]`}>Ngày {day}</td>
      <td className={money}>{clock(day, date, p, overtime, false)}</td>
      <td className={money}>
        {clock(day, date, p, overtime, true)}
        {p?.fix && '*'}
      </td>
      <td className={money}>{fmtDuration(p?.minutes ?? 0)}</td>
      <td className={money}>
        {p?.rate == null ? (
          dayRate != null && <span className="text-neutral-500">{fmtVnd(dayRate)}</span>
        ) : overtime && onOvertime ? (
          <button type="button" aria-label={`Đổi giá tăng ca ngày ${day}`} onClick={() => onOvertime(p, date)} className="cursor-pointer text-blue-700 underline">
            {fmtVnd(p.rate)}
          </button>
        ) : (
          fmtVnd(p.rate)
        )}
      </td>
      <td className={`${money} text-red-600`}>{fmtVnd(p?.amount ?? 0)}</td>
    </>
  )
  const total = (minutes: number, amount: number) => (
    <>
      <td className={cell} colSpan={3}>
        Tổng cộng
      </td>
      <td className={money}>{fmtDuration(minutes)}</td>
      <td className={cell} />
      <td className={`${money} text-red-600`}>{fmtVnd(amount)}</td>
    </>
  )
  const gap = <td className="w-4 border-y border-neutral-400" />
  return (
    <div className="overflow-x-auto rounded-xl bg-white">
      <table aria-label="Bảng lương chi tiết" className="w-full border-collapse text-body-sm text-neutral-900">
        <thead>
          <tr className="text-body-lg">
            <th colSpan={6} className={`${cell} text-center font-medium`}>
              Tên nhân viên: {name}
              {!!baseRate && <span className="block text-body-sm text-neutral-600">Lương cơ bản {fmtVnd(baseRate)}/giờ</span>}
            </th>
            {gap}
            <th colSpan={6} className={`${cell} text-center font-medium`}>
              Tăng Ca
              {!!overtimeRate && <span className="block text-body-sm text-neutral-600">{fmtVnd(overtimeRate)}/giờ</span>}
            </th>
          </tr>
          <tr>
            {[0, 1].flatMap((s) => [
              ...(s ? [<td key="gap" className="w-4 border-y border-neutral-400" />] : []),
              ...head.map((h) => (
                <th key={h + s} className={`${cell} bg-[#ffff00] text-center font-bold text-red-600`}>
                  {h}
                </th>
              )),
            ])}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((r, i) => (
            <tr key={i}>
              {side(r.day, r.date, r.work, false, r.rate)}
              {gap}
              {side(r.day, r.date, r.overtime, true, r.overtimeRate)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-bold">
            {total(table.total.workMinutes, table.total.workAmount)}
            {gap}
            {total(table.total.overtimeMinutes, table.total.overtimeAmount)}
          </tr>
        </tfoot>
      </table>
      {fixes.length > 0 && (
        <ul aria-label="Công đã sửa" className="space-y-0.5 px-2 py-2 text-caption text-neutral-700">
          {fixes.map((f) => (
            <li key={f.date + f.fix.reason}>
              * Ngày {dayMonth(f.date)}: quản lý {f.fix.added ? 'thêm' : 'sửa'} công – {f.fix.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Sửa / thêm công ngay trong bảng lương (01/01/2027). item null = thêm lượt bị thiếu.
 * Chỉ nhập ngày vào + 2 giờ: giờ ra nhỏ hơn giờ vào thì hiểu là hôm sau. Máy chủ tính lại giờ công, tiền.
 */
export function WorkFixBox({ item, date, onSave, onClose }: { item: PayItem | null; date: string; onSave: (body: FixInput) => Promise<string | null>; onClose: () => void }) {
  const was = { in: toVnInput(item?.checkInAt ?? null), out: toVnInput(item?.checkOutAt ?? null) }
  const [form, setForm] = useState({ day: was.in.slice(0, 10) || date, in: was.in.slice(11), out: was.out.slice(11), overtime: item?.overtimeApproved ?? false, reason: '' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nextDay = !!form.in && !!form.out && form.out < form.in
  async function save() {
    if (!form.day || !form.in || !form.out) return setErr('Chọn đủ ngày, giờ vào và giờ ra')
    if (form.reason.trim().length < 3) return setErr('Vui lòng nhập lý do (tối thiểu 3 ký tự)')
    const [inAt, outAt] = [`${form.day}T${form.in}`, `${nextDay ? addDays(form.day, 1) : form.day}T${form.out}`]
    setBusy(true)
    setErr(null)
    // Giờ nào không đổi thì gửi lại đúng giờ cũ (ô nhập chỉ tới phút, giờ chấm có cả giây)
    const msg = await onSave({
      checkInAt: item && inAt === was.in ? item.checkInAt : fromVnInput(inAt)!,
      checkOutAt: item?.checkOutAt && outAt === was.out ? item.checkOutAt : fromVnInput(outAt)!,
      overtime: form.overtime,
      reason: form.reason.trim(),
    })
    setBusy(false)
    if (msg) setErr(msg)
  }
  const field = (key: 'day' | 'in' | 'out' | 'reason', text: string, type: string) => (
    <label className="block space-y-1">
      <span className="text-body-sm font-semibold text-on-surface">{text}</span>
      <input autoFocus={key === 'in'} type={type} value={form[key]} maxLength={key === 'reason' ? 300 : undefined} onChange={(e) => setForm({ ...form, [key]: e.target.value })} className={inputCls()} aria-describedby="work-fix-error" />
    </label>
  )
  return (
    <div role="group" aria-label={item ? 'Sửa công' : 'Thêm công'} className="space-y-space-sm rounded-xl bg-surface-container-low p-space-md">
      <p className="text-body-md font-bold text-on-surface">
        {item ? 'Sửa công' : 'Thêm công'} ngày {dayMonth(date)}
        {item?.shiftName ? ` · ${item.shiftName}` : ''}
      </p>
      <div className="grid gap-space-sm sm:grid-cols-3">
        {field('day', 'Ngày vào', 'date')}
        {field('in', 'Giờ vào', 'time')}
        {field('out', nextDay ? 'Giờ ra (hôm sau)' : 'Giờ ra', 'time')}
      </div>
      <label className="flex items-start gap-space-sm text-body-sm text-on-surface">
        <input type="checkbox" checked={form.overtime} onChange={(e) => setForm({ ...form, overtime: e.target.checked })} className="mt-1" />
        Phần ở lại sau giờ hết ca tính là tăng ca. Không chọn thì chỉ tính tới hết ca cộng 15 phút.
      </label>
      {field('reason', 'Lý do', 'text')}
      <p className="text-caption text-on-surface-variant">
        Nhân viên được báo giờ mới và lý do.{item ? ' Nếu chấm nhầm, đặt giờ ra bằng giờ vào để tính 0 giờ.' : ' Có ca trong lịch trùng giờ thì tính theo ca đó.'}
      </p>
      <FieldError id="work-fix-error" msg={err ?? undefined} />
      <div className="flex flex-wrap gap-space-xs">
        <button type="button" disabled={busy} onClick={() => void save()} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60">
          {busy ? 'Đang lưu…' : 'Lưu công'}
        </button>
        <CancelBtn onClose={onClose} label="Thôi" />
      </div>
    </div>
  )
}

const FIELDS: { key: Exclude<keyof PayEntry, 'note'>; label: string }[] = [
  { key: 'bonusExtra', label: 'Thưởng thêm' },
  { key: 'penalty', label: 'Phạt khác' },
  { key: 'shortage', label: 'Âm quầy/kho' },
  { key: 'shirtHold', label: 'Giữ áo (trừ)' },
  { key: 'shirtReturn', label: 'Trả áo (cộng lại)' },
  { key: 'advance', label: 'Ứng' },
]

export function EntryDialog({ row, onClose, onSave }: { row: PayrollRow; onClose: () => void; onSave: (e: PayEntry) => Promise<string | null> }) {
  const [form, setForm] = useState(() => Object.fromEntries(FIELDS.map((f) => [f.key, row.entry[f.key] ? String(row.entry[f.key]) : ''])) as Record<(typeof FIELDS)[number]['key'], string>)
  const [note, setNote] = useState(row.entry.note)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const num = (k: (typeof FIELDS)[number]['key']) => Number(form[k] || 0)
  const valid = FIELDS.every((f) => Number.isInteger(num(f.key)) && num(f.key) >= 0)
  const taskBonus = row.bonus?.amount ?? 0
  const walkout = row.walkout?.penalty ?? 0
  const fines = row.fines?.amount ?? 0
  const net = row.pay.salary + taskBonus - walkout - fines + num('bonusExtra') - num('shirtHold') + num('shirtReturn') - num('penalty') - num('shortage') - num('advance')
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!valid) return setErr('Số tiền là số nguyên, không âm')
    setBusy(true)
    setErr(await onSave({ ...(Object.fromEntries(FIELDS.map((f) => [f.key, num(f.key)])) as Omit<PayEntry, 'note'>), note: note.trim() }))
    setBusy(false)
  }
  return (
    <Modal
      title="Nhập khoản tháng này"
      subtitle={nameOf(row)}
      people={[row]}
      icon="edit_note"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:opacity-60">
            Lưu
          </button>
        </>
      }
    >
      <p className="text-body-sm text-on-surface-variant">
        Lương {fmtVnd(row.pay.salary)}
        {taskBonus > 0 && ` · thưởng nhiệm vụ ${fmtVnd(taskBonus)} (tự cộng)`}
        {walkout > 0 && ` · phạt bỏ ca ${fmtVnd(walkout)} (tự trừ)`}
        {fines > 0 && ` · phạt nhân viên ${fmtVnd(fines)} (tự trừ)`}
      </p>
      <div className="grid grid-cols-2 gap-space-sm">
        {FIELDS.map((f) => (
          <label key={f.key} className="block space-y-1">
            <span className="text-body-sm font-semibold text-on-surface">{f.label}</span>
            <input type="number" inputMode="numeric" min={0} step={1000} placeholder="0" value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} className={inputCls()} />
          </label>
        ))}
      </div>
      <label className="block space-y-1">
        <span className="text-body-sm font-semibold text-on-surface">Ghi chú</span>
        <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="vd: thế ca Bảo" className={inputCls()} />
      </label>
      <p className="text-body-lg font-bold text-on-surface">Thực nhận: {valid ? fmtVnd(net) : '—'}</p>
      <FieldError id="entry-error" msg={err ?? undefined} />
    </Modal>
  )
}

/** Các ô đặt mức lương, dùng ở màn Lương nhân viên và trong thông tin nhân viên. */
export function WageFields({ value: v, onChange, errorId, invalid }: { value: WageForm; onChange: (v: WageForm) => void; errorId: string; invalid: boolean }) {
  return (
    <>
      <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-body-sm font-semibold text-on-surface">Mức lương cơ bản (đ/giờ)</span>
          <input type="number" inputMode="numeric" min={1000} step={1000} value={v.rate} onChange={(e) => onChange({ ...v, rate: e.target.value })} className={inputCls(invalid)} aria-describedby={errorId} />
        </label>
        <label className="block space-y-1">
          <span className="text-body-sm font-semibold text-on-surface">Tăng ca riêng (đ/giờ)</span>
          <input type="number" inputMode="numeric" min={1000} step={1000} placeholder="Theo mức chung" value={v.overtime} onChange={(e) => onChange({ ...v, overtime: e.target.value })} className={inputCls()} />
        </label>
      </div>
      <label className="flex cursor-pointer items-start gap-space-sm">
        <input type="checkbox" checked={v.night} onChange={(e) => onChange({ ...v, night: e.target.checked })} className="mt-1 h-4 w-4" />
        <span className="text-body-sm text-on-surface">
          Nhân viên khuya
          <span className="block text-caption text-on-surface-variant">Giờ trước giờ khuya tính theo mức ca tối thường của quán, giờ khuya tính theo mức lương cơ bản này.</span>
        </span>
      </label>
      <label className="block space-y-1">
        <span className="text-body-sm font-semibold text-on-surface">Áp dụng từ ngày</span>
        <input type="date" value={v.from} onChange={(e) => onChange({ ...v, from: e.target.value })} className={inputCls()} />
        <span className="block text-caption text-on-surface-variant">Ngày trước đó vẫn tính theo lương cũ. Chỉ chọn được từ đầu tháng trước trở đi.</span>
      </label>
    </>
  )
}

/** Hộp đặt lương 1 người: mở từ Tài khoản nhân viên và từ bảng lương chi tiết. */
export function WageDialog({ row, onClose, onSave }: { row: Pick<PayrollRow, 'fullName' | 'wage'> & { id?: string }; onClose: () => void; onSave: (b: WageInput) => Promise<string | null> }) {
  const [form, setForm] = useState(() => wageFormOf(row.wage))
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title="Đặt lương theo giờ"
      subtitle={row.fullName ?? 'Nhân viên'}
      people={[row]}
      icon="payments"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={async (e) => {
        e.preventDefault()
        const body = parseWage(form)
        if (typeof body === 'string') return setErr(body)
        setBusy(true)
        setErr(await onSave(body))
        setBusy(false)
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:opacity-60">
            Lưu lương
          </button>
        </>
      }
    >
      <WageFields value={form} onChange={setForm} errorId="wage-error" invalid={!!err} />
      <FieldError id="wage-error" msg={err ?? undefined} />
    </Modal>
  )
}
