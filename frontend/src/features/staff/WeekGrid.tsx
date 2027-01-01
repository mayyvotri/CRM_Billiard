import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { RosterRow, SignupPerson, SignupSlot } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { dayMonth, fmtRange, weekdayOf } from './workFormat'
import { Avatar } from '../admin/adminUi'

// Bảng lịch tuần dùng chung (26/12/2026): Đăng ký lịch + Lịch làm việc (nhân viên), Xếp lịch tuần, tab Xếp ca (chủ quán, quản lý).
// - Cột = thứ 2 → chủ nhật, hàng = từng ca, ngăn nhau bằng gạch đậm. Điện thoại: vuốt ngang, cột tên ca đứng yên.
// - Mỗi chỗ cần người = 1 ô: có người → tên, vị trí, giờ làm; còn trống → dấu + mờ. Số ô lấy từ Thiết lập ca.

export type GridShift = { id: string; templateId?: string; name: string; startAt: string; endAt: string | null; untilClose: boolean; slots: SignupSlot[] }
type Day<S> = { date: string; shifts: S[] }
type Row<S> = { key: string; name: string; time: string | null; order: number; byDate: Map<string, S> }

const VN_MS = 7 * 3_600_000
const DAY_MS = 86_400_000
// Cột tên ca đứng yên khi vuốt ngang: nền đặc (nền thẻ của giao diện tối trong suốt, chữ sẽ chồng lên nhau)
const stickyCol = 'sticky left-0 z-10 bg-[#0f121c]'
const cellLine = 'border-t-2 border-outline-variant'
const smallBox = 'flex w-full flex-col rounded-lg px-2 py-1.5 text-left'
const box = 'flex min-h-20 w-full flex-col rounded-lg px-2.5 py-2 text-left'

/** Gom các ngày của cùng 1 ca mẫu thành 1 hàng, xếp theo giờ bắt đầu trong ngày. */
function toRows<S extends GridShift>(days: Day<S>[], baseRows: RosterRow[]): Row<S>[] {
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
  const rows = new Map<string, Row<S>>(
    baseRows.map((t) => [t.id, { key: t.id, name: t.name, time: `${t.startTime} – ${t.endTime ?? 'hết khách'}`, order: minutes(t.startTime) * 60_000, byDate: new Map() }]),
  )
  for (const d of days) {
    for (const s of d.shifts) {
      const key = s.templateId ?? s.name
      const time = fmtRange(s.startAt, s.endAt)
      const order = (Date.parse(s.startAt) + VN_MS) % DAY_MS
      const row = rows.get(key)
      if (!row) rows.set(key, { key, name: s.name, time, order, byDate: new Map([[d.date, s]]) })
      else {
        row.byDate.set(d.date, s)
        row.order = Math.min(row.order, order)
        if (row.time !== time) row.time = null // giờ khác nhau giữa các ngày: xem trong từng ô
      }
    }
  }
  return [...rows.values()].sort((a, b) => a.order - b.order)
}

type Props<S> = {
  label: string
  days: Day<S>[]
  /** Vẽ sẵn các hàng này dù chưa có ca nào (ca mẫu của quán) */
  baseRows?: RosterRow[]
  /** Ô trống của ca này bấm được không */
  canPick?: (shift: S) => boolean
  /** Tên nút của ô trống, vd "Đăng ký" / "Xếp người vào" */
  pickLabel?: string
  onPick?: (shift: S, slot: SignupSlot, date: string) => void
  /** Phần cuối ô có người: nút huỷ / bỏ, ghi chú */
  personFooter?: (person: SignupPerson, shift: S, slot: SignupSlot, date: string) => ReactNode
  /** Bảng gọn cho quản lý: các chỗ trống cùng vị trí gộp 1 nút "thiếu n", không lặp lại giờ đã ghi ở đầu hàng */
  compact?: boolean
  /** Nút dưới ngày ở đầu cột */
  dayAction?: (date: string) => ReactNode
  /** Phần cuối ô của 1 ca trong ngày, vd đơn xin trễ / đổi ca */
  shiftFooter?: (shift: S, date: string) => ReactNode
  /** Tô đậm cột hôm nay */
  today?: string
}

export default function WeekGrid<S extends GridShift>({ label, days, baseRows = [], canPick, pickLabel = 'Chọn', onPick, personFooter, compact = false, dayAction, shiftFooter, today }: Props<S>) {
  const rows = toRows(days, baseRows)
  return (
    <div className="overflow-x-auto rounded-2xl bg-surface-container-lowest shadow-sm">
      <table aria-label={label} className="w-full border-separate border-spacing-0">
        <thead>
          <tr>
            <th scope="col" className={`${stickyCol} w-24 min-w-24 p-space-sm text-left text-caption font-semibold text-on-surface-variant`}>
              Ca
            </th>
            {days.map((d) => (
              <th key={d.date} scope="col" className={`min-w-36 p-space-sm text-center text-body-sm font-bold ${d.date === today ? 'text-primary' : 'text-on-surface'}`}>
                {weekdayOf(d.date)}
                <span className="block text-caption font-normal text-on-surface-variant">{dayMonth(d.date)}{d.date === today && ' · Hôm nay'}</span>
                {dayAction?.(d.date)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row" className={`${cellLine} ${stickyCol} p-space-sm text-left align-top text-body-sm font-bold text-on-surface`}>
                {r.name}
                {r.time && <span className="block text-caption font-normal text-on-surface-variant">{r.time}</span>}
              </th>
              {days.map((d) => {
                const s = r.byDate.get(d.date)
                return (
                  <td key={d.date} className={`${cellLine} border-l border-l-outline-variant/40 p-1.5 align-top`}>
                    {!s && <p className="py-space-md text-center text-body-sm text-on-surface-variant opacity-40">–</p>}
                    {s && (
                      <ul aria-label={`${s.name} ${weekdayOf(d.date).toLowerCase()} ${dayMonth(d.date)}`} className="space-y-1.5">
                        {s.slots.flatMap((sl) => [
                          ...sl.taken.map((t) => (
                            <li key={`${sl.positionId}-${t.id}`} className={`${compact ? smallBox : box} ${t.mine ? 'bg-emerald-500/15 ring-1 ring-emerald-500/50' : 'bg-surface-container'}`}>
                              <span className="flex items-center gap-1.5">
                                <Avatar id={t.id} name={t.fullName} size={24} />
                                <span className="min-w-0 text-body-sm font-semibold break-words text-on-surface">{t.fullName ?? 'Nhân viên'}</span>
                              </span>
                              {sl.positionName && <span className="text-caption text-on-surface">{sl.positionName}</span>}
                              {!(compact && r.time) && <span className="text-caption text-on-surface-variant">{fmtRange(s.startAt, s.endAt)}</span>}
                              {personFooter?.(t, s, sl, d.date)}
                            </li>
                          )),
                          ...(compact && sl.left > 0
                            ? [
                                <li key={`${sl.positionId}-trong`}>
                                  <button
                                    type="button"
                                    disabled={!canPick?.(s)}
                                    onClick={() => onPick?.(s, sl, d.date)}
                                    aria-label={`${pickLabel} ${sl.positionName} – ${s.name} ${weekdayOf(d.date).toLowerCase()} ${dayMonth(d.date)} (thiếu ${sl.left})`}
                                    className="flex w-full cursor-pointer items-center gap-1 rounded-lg border border-dashed border-outline-variant px-2 py-1.5 text-left text-caption text-on-surface-variant hover:bg-surface-container disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                                  >
                                    <Icon name="add" size={16} />
                                    <span className="min-w-0 flex-1 break-words">{sl.positionName}</span>
                                    <span className="shrink-0 font-semibold text-on-surface">thiếu {sl.left}</span>
                                  </button>
                                </li>,
                              ]
                            : []),
                          ...Array.from({ length: compact ? 0 : sl.left }, (_, i) => (
                            <li key={`${sl.positionId}-trong-${i}`}>
                              <button
                                type="button"
                                disabled={!canPick?.(s)}
                                onClick={() => onPick?.(s, sl, d.date)}
                                aria-label={`${pickLabel} ${sl.positionName} – ${s.name} ${weekdayOf(d.date).toLowerCase()} ${dayMonth(d.date)}${sl.left > 1 ? ` (chỗ ${i + 1})` : ''}`}
                                className={`${box} cursor-pointer items-center justify-center border border-dashed border-outline-variant text-on-surface-variant hover:bg-surface-container disabled:cursor-default disabled:hover:bg-transparent`}
                              >
                                <span className="opacity-40">
                                  <Icon name="add" size={24} />
                                </span>
                                <span className="text-caption">{sl.positionName}</span>
                              </button>
                            </li>
                          )),
                        ])}
                      </ul>
                    )}
                    {s && shiftFooter?.(s, d.date)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Hiện children(mm:ss) khi còn trong 10 phút đổi ý, hết giờ tự chuyển sang fallback. */
export function ChangeCountdown({ until, children, fallback = null }: { until?: number; children: (left: string) => ReactNode; fallback?: ReactNode }) {
  const [now, setNow] = useState(() => Date.now())
  const active = until !== undefined && now < until
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  if (!active) return fallback
  const sec = Math.ceil((until - now) / 1000)
  return children(`${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`)
}
