import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { FLAG_LABEL, getDayBoard } from '../../api/attendance'
import type { DayRow } from '../../api/attendance'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Avatar, Banner, FilterChips, Tabs } from '../admin/adminUi'
import { fmtTime, vnDateKey } from '../customer/format'
import { AttendanceReview, ShiftClosings, WalkoutDialog } from './AttendanceRequests'
import { Ring } from './employeeCharts'
import { LateReview } from './LateArrival'
import { PenaltyButton, PenaltyDialog } from './Penalties'
import { DoubleReview, SwapReview } from './ShiftSwap'
import TaskReview from './TaskReview'
import { DAY_STATUS, fmtDuration, fmtOvertime, fmtRange, penaltyLabel, reliefText } from './workFormat'

// Dashboard quản lý (23/12/2026): phần chỉ quản lý (nhân viên có quyền shift.manage) thấy trên Dashboard của mình.
// 30/12/2026 chia 3 tab cho dễ nhìn (khung vào ca / tan ca luôn hiện):
// - Hôm nay: đơn chờ duyệt, 4 ô số (bấm để lọc danh sách) + nhân viên hôm nay trên trục giờ, người đang trong ca lên đầu; ai bỏ ca thì "Cho ra ca" ngay tại đây (31/12/2026); chốt giờ ca tới hết khách (01/01/2027)
// - Cần duyệt: xin trễ, làm 2 ca, đổi ca, nhiệm vụ, duyệt công; lọc theo loại. Đơn của chính mình → cần người khác duyệt
// - Công của tôi: children (EmployeeDashboard truyền vào)
// Các tab chỉ ẩn đi chứ không gỡ ra: số trên tab "Cần duyệt" luôn đúng dù đang xem tab khác.
// Có người chấm công / gửi đơn → tự tải lại (Socket.IO "attendance:changed").

type Props = { meId: string; onLogout: () => void; onOpenBoard: () => void; clock: ReactNode; children: ReactNode }
type Tab = 'today' | 'review' | 'mine'
type Kind = 'late' | 'double' | 'swap' | 'task' | 'attendance'

const KINDS: { key: Kind; text: string; icon: string }[] = [
  { key: 'late', text: 'Xin đến trễ', icon: 'schedule' },
  { key: 'double', text: 'Làm 2 ca', icon: 'event_repeat' },
  { key: 'swap', text: 'Đổi ca', icon: 'swap_horiz' },
  { key: 'task', text: 'Nhiệm vụ', icon: 'assignment' },
  { key: 'attendance', text: 'Duyệt công', icon: 'fact_check' },
]
const TILES: { label: string; icon: string; key: 'working' | 'notIn' | 'late' | 'missingOut'; bad?: boolean; match: (r: DayRow) => boolean }[] = [
  { label: 'Đang làm', icon: 'groups', key: 'working', match: (r) => r.status === 'WORKING' },
  { label: 'Chưa vào ca / Vắng', icon: 'person_off', key: 'notIn', bad: true, match: (r) => r.status === 'NOT_IN' || r.status === 'ABSENT' },
  { label: 'Đi trễ', icon: 'running_with_errors', key: 'late', bad: true, match: (r) => r.lateMinutes > 0 },
  { label: 'Quên tan ca', icon: 'notification_important', key: 'missingOut', bad: true, match: (r) => r.status === 'MISSING_OUT' },
]
const cardCls = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const emptyCls = 'rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant'

export default function ManagerToday({ meId, onLogout, onOpenBoard, clock, children }: Props) {
  const [today] = useState(() => vnDateKey(new Date()))
  const board = useLoad(`board-${today}`, (s) => getDayBoard(today, s), onLogout)
  useSocketEvent('attendance:changed', board.reload)
  const [tab, setTab] = useState<Tab>('today')
  const [tile, setTile] = useState<string | null>(null)
  const [kind, setKind] = useState<Kind | null>(null)
  // Số việc chờ của từng loại: mỗi khối tự tải rồi báo lên
  const [late, setLate] = useState(0)
  const [double, setDouble] = useState(0)
  const [swap, setSwap] = useState(0)
  const [task, setTask] = useState(0)
  const [attendance, setAttendance] = useState(0)
  const counts: Record<Kind, number> = { late, double, swap, task, attendance }
  const total = late + double + swap + task + attendance
  const waiting = KINDS.filter((k) => counts[k.key] > 0)
  // Loại đang lọc đã duyệt hết → quay về Tất cả
  const shown = kind && counts[kind] > 0 ? kind : null
  const hide = (k: Kind) => shown !== null && shown !== k

  // Vạch "bây giờ" trên trục giờ
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(t)
  }, [])

  const [fining, setFining] = useState(false)
  const [ending, setEnding] = useState<DayRow | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const axis = axisOf(board.data?.rows ?? [], now)
  const picked = TILES.find((t) => t.label === tile)
  const rows = board.data?.rows.filter((r) => !picked || picked.match(r)) ?? []
  // Đang trong ca lên đầu để đi kiểm tra; đang lọc thì chỉ 1 danh sách
  const inShift = rows.filter((r) => r.status === 'WORKING')
  const groups = picked
    ? [{ title: null, list: rows }]
    : [
        { title: `Đang trong ca (${inShift.length})`, list: inShift },
        { title: 'Còn lại', list: rows.filter((r) => r.status !== 'WORKING') },
      ].filter((g) => g.list.length > 0)

  return (
    <div className="flex flex-col gap-space-md">
      <Tabs
        label="Dashboard quản lý"
        items={[
          { key: 'today', text: 'Hôm nay' },
          { key: 'review', text: 'Cần duyệt', count: total },
          { key: 'mine', text: 'Công của tôi' },
        ]}
        value={tab}
        onChange={setTab}
      />

      <div className="empty:hidden" hidden={tab !== 'today'}>
        <ShiftClosings onLogout={onLogout} onChanged={board.reload} />
      </div>

      {/* Máy tính: 4 ô số ở trên, dưới là nội dung tab bên trái, chấm công + đơn chờ bên phải. Điện thoại: chấm công lên đầu (tab Hôm nay) */}
      <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section aria-label="Ca hôm nay" hidden={tab !== 'today'} className="stagger order-2 grid grid-cols-2 gap-space-md xl:order-1 xl:col-span-2 xl:grid-cols-4">
          {TILES.map((t) => {
            const value = board.data?.summary[t.key]
            const all = board.data?.rows.length ?? 0
            return (
              <button
                key={t.label}
                type="button"
                aria-label={t.label}
                aria-pressed={tile === t.label}
                onClick={() => setTile(tile === t.label ? null : t.label)}
                className={`card-hover flex min-h-24 cursor-pointer flex-col justify-between gap-space-sm rounded-2xl bg-surface-container-lowest p-space-md text-left sm:min-h-32 shadow-sm ${tile === t.label ? 'ring-2 ring-primary' : ''}`}
              >
                <span className="flex items-center gap-1.5 text-body-sm font-medium text-on-surface">
                  <Icon name={t.icon} size={17} className={t.bad && value ? 'text-error' : 'text-on-surface-variant'} /> {t.label}
                </span>
                <span className="flex w-full items-end justify-between gap-1">
                  <span className="whitespace-nowrap">
                    <span className="text-[28px] leading-none font-bold tracking-tight tabular-nums text-on-surface lg:text-[32px]">{value ?? '–'}</span>
                    {all > 0 && <span className="text-body-sm text-on-surface-variant"> / {all} lượt</span>}
                  </span>
                  {all > 0 && value !== undefined && (
                    <Ring value={value / all} className="h-14 w-14 max-sm:hidden">
                      <span className="text-caption font-bold">{Math.round((value / all) * 100)}%</span>
                    </Ring>
                  )}
                </span>
              </button>
            )
          })}
        </section>
        <section aria-label="Nhân viên hôm nay" hidden={tab !== 'today'} className={`${cardCls} order-3 min-w-0 xl:order-2`}>
          <div className="mb-space-md flex flex-wrap items-center justify-between gap-space-sm">
            <h2 className="text-headline-sm text-on-surface">
              Nhân viên hôm nay{picked && <span className="text-body-sm font-normal text-on-surface-variant"> · {picked.label}</span>}
            </h2>
            <span className="flex flex-wrap items-center gap-space-md">
              <PenaltyButton
                onClick={() => {
                  setNotice(null)
                  setFining(true)
                }}
              />
              {picked && (
                <button type="button" onClick={() => setTile(null)} className="cursor-pointer text-body-sm font-semibold text-primary hover:underline">
                  Xem tất cả
                </button>
              )}
              <button type="button" onClick={onOpenBoard} className="flex cursor-pointer items-center gap-1 text-body-sm font-semibold text-primary hover:underline">
                Mở Quản lý chấm công <Icon name="arrow_forward" size={16} />
              </button>
            </span>
          </div>
          <Banner msg={board.error} />
          {!board.data && !board.error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
          {board.data && !rows.length && <p className={emptyCls}>{picked ? 'Không có ai.' : 'Hôm nay chưa có ca nào được xếp và chưa có ai chấm công.'}</p>}
          {notice && (
            <p role="status" className="mb-space-md rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
              {notice}
            </p>
          )}
          {rows.length > 0 && <HourScale axis={axis} />}
          <div className="space-y-space-md">
            {groups.map((g) => (
              <div key={g.title} className="space-y-space-xs">
                {g.title && <h3 className="text-body-sm font-semibold text-on-surface-variant">{g.title}</h3>}
                <ul className="grid gap-space-sm">
                  {g.list.map((r) => (
                    <StaffRow
                      key={`${r.staff.id}-${r.checkInAt ?? r.plannedStartAt}`}
                      r={r}
                      axis={axis}
                      onEnd={() => {
                        setNotice(null)
                        setEnding(r)
                      }}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      <div hidden={tab !== 'review'} className="order-2 min-w-0 space-y-space-md">
        {total === 0 && <p className={`${cardCls} text-center text-body-sm text-on-surface-variant`}>Đã duyệt hết, không còn đơn nào.</p>}
        {waiting.length > 1 && (
          <FilterChips label="Loại đơn" items={[{ key: null, text: 'Tất cả', note: String(total) }, ...waiting.map((k) => ({ ...k, note: String(counts[k.key]) }))]} value={shown} onChange={setKind} />
        )}
        <div className="empty:hidden" hidden={hide('late')}>
          <LateReview onLogout={onLogout} onPending={setLate} />
        </div>
        <div className="empty:hidden" hidden={hide('double')}>
          <DoubleReview onLogout={onLogout} onPending={setDouble} />
        </div>
        <div className="empty:hidden" hidden={hide('swap')}>
          <SwapReview onLogout={onLogout} onPending={setSwap} />
        </div>
        <div className="empty:hidden" hidden={hide('task')}>
          <TaskReview onLogout={onLogout} onPending={setTask} />
        </div>
        <div className="empty:hidden" hidden={hide('attendance')}>
          <AttendanceReview meId={meId} onLogout={onLogout} onPending={setAttendance} onChanged={board.reload} />
        </div>
      </div>

      <div hidden={tab !== 'mine'} className="order-2 min-w-0 space-y-space-md">
        {children}
      </div>
        <div className={`flex min-w-0 flex-col gap-space-md xl:order-3 ${tab === 'today' ? 'order-1' : 'order-4'}`}>
        {clock}
        <section aria-label="Chờ bạn duyệt" hidden={tab !== 'today'} className={cardCls}>
          <h2 className="mb-space-sm flex items-center justify-between text-body-lg font-semibold text-on-surface">
            Chờ bạn duyệt <span className="text-[28px] leading-none font-bold tabular-nums">{total}</span>
          </h2>
          {total === 0 && <p className="text-body-sm text-on-surface-variant">Đã duyệt hết, không còn đơn nào.</p>}
          <ul className="space-y-1">
            {waiting.map((k) => (
              <li key={k.key}>
                <button
                  type="button"
                  aria-label={`Xem ${counts[k.key]} đơn ${k.text}`}
                  onClick={() => {
                    setKind(k.key)
                    setTab('review')
                  }}
                  className="flex min-h-11 w-full cursor-pointer items-center gap-space-sm rounded-xl px-2 text-left text-body-sm text-on-surface hover:bg-surface-container"
                >
                  <Icon name={k.icon} size={18} className="shrink-0 text-on-surface-variant" />
                  <span className="w-24 shrink-0">{k.text}</span>
                  <span aria-hidden="true" className="h-1.5 flex-1 rounded-full bg-white/15">
                    <i className="g31-grow block h-full rounded-full bg-[#e8704a]" style={{ width: `${(counts[k.key] / Math.max(...waiting.map((w) => counts[w.key]))) * 100}%` }} />
                  </span>
                  <b className="w-5 text-right tabular-nums">{counts[k.key]}</b>
                  <Icon name="chevron_right" size={18} className="text-on-surface-variant" />
                </button>
              </li>
            ))}
          </ul>
        </section>
        </div>
      </div>
      {fining && (
        <PenaltyDialog
          onLogout={onLogout}
          onClose={() => setFining(false)}
          onDone={(text) => {
            setFining(false)
            setNotice(text)
          }}
        />
      )}
      {ending && (
        <WalkoutDialog
          row={ending}
          onLogout={onLogout}
          onClose={() => setEnding(null)}
          onDone={(text) => {
            setEnding(null)
            setNotice(text)
            board.reload()
          }}
        />
      )}
    </div>
  )
}

// ---- Trục giờ trong ngày: mỗi người 1 thanh, nền mờ = giờ ca, đậm = giờ đã làm ----
type Axis = { from: number; to: number; now: number }
const HOUR = 3_600_000
const ends = (r: DayRow, now: number) => {
  const start = r.plannedStartAt ? Date.parse(r.plannedStartAt) : null
  // Ca làm đến hết khách chưa có giờ kết thúc: coi như 8 tiếng
  const end = r.plannedEndAt ? Date.parse(r.plannedEndAt) : start ? start + 8 * HOUR : null
  const came = r.checkInAt ? Date.parse(r.checkInAt) : null
  const left = came === null ? null : r.checkOutAt ? Date.parse(r.checkOutAt) : r.status === 'WORKING' ? now : came
  return { start, end, came, left }
}
/** Trục vừa đủ chứa mọi ca hôm nay, làm tròn theo giờ. */
function axisOf(rows: DayRow[], now: number): Axis {
  const all = [now, ...rows.flatMap((r) => Object.values(ends(r, now)))].filter((x): x is number => x !== null)
  return { from: Math.floor(Math.min(...all) / HOUR) * HOUR, to: Math.ceil((Math.max(...all) + 1) / HOUR) * HOUR, now }
}
const at = (a: Axis, t: number) => ((t - a.from) / (a.to - a.from)) * 100

function HourScale({ axis }: { axis: Axis }) {
  const hours = (axis.to - axis.from) / HOUR
  const step = Math.max(1, Math.ceil(hours / 6))
  const marks = Array.from({ length: Math.floor(hours / step) + 1 }, (_, i) => axis.from + i * step * HOUR)
  return (
    <div aria-hidden="true" className="relative mx-space-md mb-space-xs h-5 text-[11px] text-on-surface-variant">
      {marks.map((t, i) => {
        const x = at(axis, t)
        return Math.abs(x - at(axis, axis.now)) < 8 ? null : (
          <span key={t} className={`absolute tabular-nums ${i % 2 ? 'max-sm:hidden' : ''}`} style={{ left: `${x}%`, transform: `translateX(${x < 4 ? 0 : x > 96 ? -100 : -50}%)` }}>
            {fmtTime(new Date(t).toISOString())}
          </span>
        )
      })}
      <span className="absolute -translate-x-1/2 rounded-full bg-white px-1.5 font-semibold text-[#2a211c] tabular-nums" style={{ left: `${Math.min(95, Math.max(5, at(axis, axis.now)))}%` }}>
        {fmtTime(new Date(axis.now).toISOString())}
      </span>
    </div>
  )
}

function HourBar({ r, axis }: { r: DayRow; axis: Axis }) {
  const { start, end, came, left } = ends(r, axis.now)
  const span = (a: number, b: number) => ({ left: `${at(axis, a)}%`, width: `${Math.max(0.8, at(axis, b) - at(axis, a))}%` })
  return (
    <div aria-hidden="true" className="relative mt-space-sm h-2.5 w-full rounded-full bg-white/8">
      {start !== null && end !== null && <i className="absolute inset-y-0 rounded-full bg-white/20" style={span(start, end)} />}
      {came !== null && left !== null && <i className="g31-grow absolute inset-y-0 rounded-full bg-[#e8704a]" style={span(came, left)} />}
      <i className="absolute -inset-y-1 w-0.5 rounded bg-white" style={{ left: `${at(axis, axis.now)}%` }} />
    </div>
  )
}

function StaffRow({ r, axis, onEnd }: { r: DayRow; axis: Axis; onEnd: () => void }) {
  const name = r.staff.fullName ?? 'Tài khoản đã xoá'
  const st = DAY_STATUS[r.status]
  return (
    <li aria-label={name} className="flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-surface-container-low px-space-md py-space-sm">
      <Avatar id={r.staff.id} name={name} size={40} />
      <div className="min-w-0 flex-1">
        <p className="text-body-sm font-semibold text-on-surface">
          {name}
          {(r.area ?? r.staff.position) && <span className="font-normal text-on-surface-variant"> · {r.area ?? r.staff.position}</span>}
        </p>
        <p className="text-caption text-on-surface-variant">
          {r.shiftName ? `${r.shiftName} ` : ''}
          {fmtRange(r.plannedStartAt, r.plannedEndAt)}
          {r.checkInAt && ` · Vào ${fmtTime(r.checkInAt)}`}
          {r.checkOutAt && ` · Ra ${fmtTime(r.checkOutAt)}`}
          {r.status === 'WORKING' && ` · Đã làm ${fmtDuration(r.workedMinutes)}`}
        </p>
        {(r.relieves || r.relievedBy) && (
          <p className="text-caption text-on-surface">{reliefText(r)}</p>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-1">
        <span className={`rounded-full px-2 py-0.5 text-caption font-semibold whitespace-nowrap ${st.cls}`}>{st.label}</span>
        {r.lateMinutes > 0 && <span className="rounded-full bg-tertiary-fixed px-2 py-0.5 text-caption font-semibold text-on-tertiary-fixed-variant">Trễ {r.lateMinutes} phút</span>}
        {!!r.excusedLateMinutes && <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-caption font-semibold text-on-surface">Trễ có phép {r.excusedLateMinutes} phút</span>}
        {r.lateUntil && <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-caption font-semibold text-on-surface">Xin đến {fmtTime(r.lateUntil)}</span>}
        {(r.flags ?? []).map((f) => (
          <span key={f} className="rounded-full bg-tertiary-fixed px-2 py-0.5 text-caption font-semibold whitespace-nowrap text-on-tertiary-fixed-variant">
            {f === 'OVERTIME_PENDING' ? `Tăng ca ${fmtOvertime(r.overtimeMinutes)} chờ duyệt` : f === 'WALKOUT' && r.walkout ? `Bỏ ca · ${penaltyLabel(r.walkout.penalty)}` : FLAG_LABEL[f]}
          </span>
        ))}
        {r.canEnd && (
          <button type="button" aria-label={`Cho ${name} ra ca`} onClick={onEnd} className="cursor-pointer rounded-lg bg-error-container px-3 py-1 text-caption font-semibold whitespace-nowrap text-on-error-container hover:opacity-90">
            {r.status === 'WORKING' ? 'Cho ra ca' : 'Ghi bỏ ca'}
          </button>
        )}
      </div>
      <HourBar r={r} axis={axis} />
    </li>
  )
}
