import { fmtPoints } from '../customer/format'
import { useState } from 'react'
import type { ReactNode } from 'react'
import type { Attendance } from '../../api/attendance'
import { fmtTime } from '../customer/format'
import { dayMonth, fmtDuration, mondayOf, weekdayOf } from './workFormat'

// Hình vẽ riêng cho màn nhân viên: vòng giờ ca, cột giờ làm từng ngày, lịch công trong tháng.

type DaySum = { date: string; minutes: number; late: boolean; missing: boolean; open: boolean; lines: string[] }

/** Đủ các ngày trong tháng, gộp nhiều lượt chấm công của cùng 1 ngày. */
function daysOf(month: string, items: Attendance[]): DaySum[] {
  const [y, m] = month.split('-').map(Number)
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return Array.from({ length: count }, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, '0')}`
    const mine = items.filter((a) => a.workDate === date)
    return {
      date,
      minutes: mine.reduce((n, a) => n + a.workedMinutes, 0),
      late: mine.some((a) => a.lateMinutes > 0),
      missing: mine.some((a) => a.status === 'MISSING_OUT'),
      open: mine.some((a) => a.status === 'OPEN'),
      lines: mine.map((a) => `${a.shiftName ?? 'Ngoài lịch'}: ${fmtTime(a.checkInAt)} – ${a.checkOutAt ? fmtTime(a.checkOutAt) : a.status === 'OPEN' ? 'đang làm' : 'quên tan ca'}`),
    }
  })
}

const noteOf = (d: DaySum) => [d.missing && 'Quên tan ca, chưa tính công', d.late && 'Có đi trễ'].filter(Boolean).join(' · ')

/** Vòng tròn 0 → 1. */
export function Ring({ value, className, children }: { value: number; className: string; children: ReactNode }) {
  const r = 52
  const len = 2 * Math.PI * r
  return (
    <div className={`relative shrink-0 ${className}`}>
      <svg viewBox="0 0 120 120" aria-hidden="true" className="h-full w-full -rotate-90">
        <circle cx="60" cy="60" r={r} fill="none" stroke="rgba(255,255,255,.16)" strokeWidth="9" />
        <circle className="emp-ring" cx="60" cy="60" r={r} fill="none" stroke="#e8704a" strokeWidth="9" strokeLinecap="round" strokeDasharray={len} strokeDashoffset={len * (1 - Math.min(1, Math.max(0, value)))} style={{ ['--len' as string]: len, opacity: value > 0 ? 1 : 0 }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center text-on-surface">{children}</div>
    </div>
  )
}

/** Hai cột nhỏ: kỳ trước (mờ) và kỳ này. */
export function TwoBars({ before, now }: { before: number; now: number }) {
  const top = Math.max(before, now, 1)
  const h = (v: number) => `${Math.max(6, (v / top) * 100)}%`
  return (
    <div className="flex h-12 items-end gap-1.5" title={`Kỳ trước ${fmtPoints(before)}, kỳ này ${fmtPoints(now)}`}>
      <span className="g31-up w-3.5 rounded-t bg-white/25" style={{ height: h(before) }} />
      <span className="g31-up w-3.5 rounded-t bg-[#e8704a]" style={{ height: h(now) }} />
    </div>
  )
}

/** Đường cong mềm đi qua các điểm, không vọt quá điểm cao / thấp. */
const curve = (p: [number, number][]) => p.map(([x, y], i) => (i ? `C${(p[i - 1][0] + x) / 2},${p[i - 1][1]} ${(p[i - 1][0] + x) / 2},${y} ${x},${y}` : `M${x},${y}`)).join('')

/** Đường nhỏ trong thẻ số liệu từ đầu tháng tới hôm nay: số ngày công cộng dồn, hoặc giờ làm từng ngày. */
export function MonthSpark({ month, items, today, kind, color }: { month: string; items: Attendance[]; today: string; kind: 'days' | 'hours'; color: string }) {
  const daily = daysOf(month, items).filter((d) => d.date <= today).map((d) => d.minutes)
  const values = kind === 'hours' ? daily : daily.map((_, i) => daily.slice(0, i + 1).filter((m) => m > 0).length)
  if (values.length < 2) return null
  const top = Math.max(1, ...values)
  const pts = values.map((v, i) => [(i / (values.length - 1)) * 96 + 1, 34 - (v / top) * 28] as [number, number])
  const last = pts[pts.length - 1]
  return (
    <svg viewBox="0 0 102 40" aria-hidden="true" className="h-10 w-24 shrink-0 overflow-visible">
      <path className="g31-draw" pathLength={1} d={curve(pts)} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" />
      <circle className="g31-fade" cx={last[0]} cy={last[1]} r="3.5" fill={color} />
    </svg>
  )
}

/** Tổng giờ cộng dồn trong tháng (nét liền) so với tháng trước (nét đứt). Rê chuột / chạm để xem từng ngày. */
export function TotalChart({ month, items, prev, today }: { month: string; items: Attendance[]; prev: { month: string; items: Attendance[] } | null; today: string }) {
  const [picked, setPicked] = useState<number | null>(null)
  const sum = (m: string, list: Attendance[], until: string) => {
    let n = 0
    return daysOf(m, list).filter((d) => d.date <= until).map((d) => (n += d.minutes))
  }
  const now = sum(month, items, today)
  const before = prev?.items.some((a) => a.workedMinutes > 0) ? sum(prev.month, prev.items, '9999') : []
  const count = daysOf(month, []).length
  const topH = Math.max(8, Math.ceil(Math.max(0, ...now, ...before) / 60 / 8) * 8)
  const W = 600, H = 200
  const x = (i: number) => (i / (count - 1)) * W
  const y = (min: number) => H - (min / 60 / topH) * H
  const line = curve(now.map((v, i) => [x(i), y(v)]))
  const at = Math.min(picked ?? now.length - 1, count - 1)
  const dateOf = `${month}-${String(at + 1).padStart(2, '0')}`
  return (
    <div className="flex flex-1 flex-col">
      <p aria-live="polite" className="flex flex-wrap items-baseline gap-x-space-sm gap-y-1">
        <span className="text-headline-xl-mobile font-bold tabular-nums text-on-surface lg:text-headline-xl">{now[at] === undefined ? '–' : fmtDuration(now[at])}</span>
        <span className="text-body-sm text-on-surface-variant">
          tới {dayMonth(dateOf)}
          {before[at] !== undefined && ` · tháng trước cùng ngày ${fmtDuration(before[at])}`}
        </span>
        <span aria-hidden="true" className="ml-auto flex gap-space-md text-caption text-on-surface-variant">
          <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 rounded bg-[#e8704a]" /> Tháng này</span>
          {before.length > 0 && <span className="flex items-center gap-1.5"><i className="w-4 border-t-2 border-dashed border-[#cfc6be]" /> Tháng trước</span>}
        </span>
      </p>
      <div className="mt-space-md flex min-h-48 flex-1 gap-2">
        <div aria-hidden="true" className="flex w-8 flex-col justify-between text-right text-[11px] leading-none text-on-surface-variant">
          {[1, 0.75, 0.5, 0.25, 0].map((k) => (
            <span key={k}>{topH * k}h</span>
          ))}
        </div>
        <div
          role="img"
          aria-label={`Tổng giờ làm cộng dồn: ${fmtDuration(now[now.length - 1] ?? 0)}`}
          className="relative min-w-0 flex-1 touch-pan-y"
          onPointerMove={(e) => {
            const b = e.currentTarget.getBoundingClientRect()
            setPicked(Math.max(0, Math.min(count - 1, Math.round(((e.clientX - b.left) / b.width) * (count - 1)))))
          }}
          onPointerLeave={() => setPicked(null)}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
            <defs>
              <linearGradient id="emp-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#e8704a" stopOpacity=".62" />
                <stop offset="1" stopColor="#e8704a" stopOpacity=".08" />
              </linearGradient>
            </defs>
            {[0, 0.25, 0.5, 0.75, 1].map((k) => (
              <line key={k} x1="0" x2={W} y1={H * k} y2={H * k} stroke="rgba(255,255,255,.12)" vectorEffect="non-scaling-stroke" />
            ))}
            {now.length > 1 && <path className="g31-fade" d={`${line}L${x(now.length - 1)},${H}L0,${H}Z`} fill="url(#emp-area)" />}
            {before.length > 1 && <path className="g31-fade" d={curve(before.slice(0, count).map((v, i) => [x(i), y(v)]))} fill="none" stroke="#cfc6be" strokeWidth="1.5" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />}
            {now.length > 1 && <path className="g31-draw" pathLength={1} d={line} fill="none" stroke="#f08a63" strokeWidth="4" strokeLinecap="round" />}
          </svg>
          {now[at] !== undefined && (
            <>
              {picked !== null && <i aria-hidden="true" className="absolute inset-y-0 w-px bg-white/40" style={{ left: `${(x(at) / W) * 100}%` }} />}
              <i aria-hidden="true" className="g31-fade absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#f08a63] ring-2 ring-[#2a211c]" style={{ left: `${(x(at) / W) * 100}%`, top: `${(y(now[at]) / H) * 100}%` }} />
            </>
          )}
        </div>
      </div>
      <div aria-hidden="true" className="relative mt-2 ml-10 h-4 text-[11px] text-on-surface-variant">
        {Array.from({ length: count }, (_, i) => i).filter((i) => i === 0 || ((i + 1) % 5 === 0 && i + 1 < count) || i === count - 1).filter((i) => !(i + 1 === 30 && count === 31)).map((i) => (
          <span key={i} className="absolute -translate-x-1/2" style={{ left: `${(x(i) / W) * 100}%` }}>{i + 1}</span>
        ))}
      </div>
    </div>
  )
}

/** Cột giờ công từng ngày trong tháng. Rê chuột / chạm vào cột để xem chi tiết. */
export function HoursChart({ month, items, today }: { month: string; items: Attendance[]; today: string }) {
  const days = daysOf(month, items)
  const [picked, setPicked] = useState<string | null>(null)
  const lastWorked = [...days].reverse().find((d) => d.lines.length)
  const shown = days.find((d) => d.date === picked) ?? lastWorked
  const top = Math.max(8, Math.ceil(Math.max(...days.map((d) => d.minutes)) / 240) * 4) // giờ, làm tròn lên bội số 4
  return (
    <div className="flex flex-1 flex-col">
      <p aria-live="polite" className="min-h-10 text-body-sm text-on-surface">
        {shown ? (
          <>
            <b>
              {weekdayOf(shown.date)} {dayMonth(shown.date)}: {fmtDuration(shown.minutes)}
            </b>
            <span className="block text-caption text-on-surface-variant">{[shown.lines.join(' · ') || 'Không có lượt chấm công', noteOf(shown)].filter(Boolean).join(' · ')}</span>
          </>
        ) : (
          'Chưa có giờ công trong tháng.'
        )}
      </p>
      <div className="mt-space-sm flex h-40 min-h-48 flex-1 gap-2">
        <div aria-hidden="true" className="flex w-6 flex-col justify-between text-right text-[11px] leading-none text-on-surface-variant">
          <span>{top}h</span>
          <span>{top / 2}h</span>
          <span>0</span>
        </div>
        <ul aria-label="Giờ công từng ngày" className="relative flex min-w-0 flex-1 items-end gap-0.5 border-b border-outline-variant bg-[linear-gradient(to_bottom,rgba(255,255,255,.12)_1px,transparent_1px)] bg-[length:100%_50%]" onMouseLeave={() => setPicked(null)}>
          {days.map((d, i) => (
            <li key={d.date} className="flex h-full min-w-0 flex-1 items-end justify-center" onMouseEnter={() => setPicked(d.date)} onClick={() => setPicked(d.date)} aria-label={`${dayMonth(d.date)}: ${fmtDuration(d.minutes)}${noteOf(d) ? `, ${noteOf(d)}` : ''}`}>
              {d.minutes > 0 && <span className={`emp-bar w-full max-w-4 rounded-t bg-gradient-to-t from-[#c9532f] to-[#f08a63] ${shown?.date === d.date ? 'brightness-125' : ''}`} style={{ height: `${(d.minutes / 60 / top) * 100}%`, animationDelay: `${i * 14}ms` }} />}
              {!d.minutes && d.missing && <span className="mb-1 grid h-4 w-4 place-items-center rounded-full bg-error-container text-[11px] font-bold text-on-error-container">!</span>}
            </li>
          ))}
        </ul>
      </div>
      <div aria-hidden="true" className="mt-1 flex gap-0.5 pl-8 text-[11px] text-on-surface-variant">
        {days.map((d, i) => (
          <span key={d.date} className={`flex min-w-0 flex-1 justify-center overflow-visible whitespace-nowrap ${d.date === today ? 'font-bold text-on-surface' : ''}`}>
            {i === 0 || (i + 1) % 5 === 0 ? i + 1 : ''}
          </span>
        ))}
      </div>
    </div>
  )
}

/** Lịch công cả tháng: ngày có làm hiện số giờ, ngày trễ / quên tan ca có nhãn chữ. */
export function MonthCalendar({ month, items, today }: { month: string; items: Attendance[]; today: string }) {
  const days = daysOf(month, items)
  const blanks = Math.round((Date.parse(days[0].date) - Date.parse(mondayOf(days[0].date))) / 86_400_000)
  return (
    <div>
      <div aria-hidden="true" className="mb-1 grid grid-cols-7 gap-1.5 text-center text-caption text-on-surface-variant">
        {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <ul aria-label="Lịch công trong tháng" className="grid grid-cols-7 gap-1.5">
        {Array.from({ length: blanks }, (_, i) => (
          <li key={`t${i}`} aria-hidden="true" />
        ))}
        {days.map((d) => {
          const worked = d.lines.length > 0
          return (
            <li
              key={d.date}
              title={d.lines.join('\n') || undefined}
              className={`flex min-h-15 flex-col justify-between rounded-xl p-1.5 sm:p-2 ${d.missing ? 'bg-transparent ring-1 ring-error' : worked ? 'bg-[#5a3526]' : 'bg-white/[0.05]'} ${d.date === today ? 'ring-2 ring-accent' : ''}`}
            >
              <span className={`text-caption ${worked ? 'text-on-surface' : 'text-on-surface-variant'}`}>{Number(d.date.slice(8))}</span>
              {worked && (
                <span className="text-caption leading-tight font-bold text-on-surface">
                  {d.open ? 'Đang làm' : d.missing && !d.minutes ? 'Quên ra' : fmtDuration(d.minutes)}
                  {d.late && <span className="block text-[11px] font-semibold text-[#ffd49b]">Trễ</span>}
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
