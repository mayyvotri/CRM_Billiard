import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { FLAG_LABEL, getMyMonth, getMyRequests, getMyToday } from '../../api/attendance'
import type { Attendance, MyMonth, MyToday } from '../../api/attendance'
import type { SignupSlot } from '../../api/roster'
import { getMyWeek } from '../../api/shifts'
import type { Shift } from '../../api/shifts'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner } from '../admin/adminUi'
import { fmtTime, greeting, vnDateKey } from '../customer/format'
import { CorrectionDialog } from './AttendanceRequests'
import ClockDialog from './ClockDialog'
import type { ClockAction } from './ClockDialog'
import { LatePanel } from './LateArrival'
import ManagerToday from './ManagerToday'
import { TaskReminder } from './MyTasks'
import { SignupReminder } from './ShiftSignup'
import { SwapArea } from './ShiftSwap'
import StaffLayout from './StaffLayout'
import WeekGrid from './WeekGrid'
import { isShiftManager } from './workspace'
import { addDays, addMonths, dayMonth, fmtDuration, fmtOvertime, fmtRange, mondayOf, weekdayOf } from './workFormat'

// Dashboard Nhân viên (22/12/2026), tách riêng khỏi Dashboard Quầy: chấm công + lịch làm việc của chính mình.
// 3 màn dùng chung file: employeeDashboard (tổng quan), myAttendance (lịch sử theo tháng), mySchedule (lịch theo tuần).
// 23/12/2026: quản lý (quyền shift.manage) → Dashboard quản lý: thêm Ca hôm nay / Nhân viên hôm nay / Đơn chờ duyệt
// (ManagerToday). 30/12/2026: chia tab Hôm nay / Cần duyệt / Công của tôi.
// 30/12/2026: quản lý chỉ vào ca / tan ca, không có lịch, đăng ký ca, xin trễ, nhiệm vụ của mình.

type Page = 'employeeDashboard' | 'myAttendance' | 'mySchedule'
type Props = {
  page: Page
  user: { id: string; fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const cardCls = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'

export default function EmployeeDashboard({ page, user, onLogout, onNavigate }: Props) {
  const [clock, setClock] = useState<ClockAction | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [month, setMonth] = useState(() => vnDateKey(new Date()).slice(0, 7))
  const today = useLoad('today', getMyToday, onLogout)
  // Đang chờ duyệt vào ca đột xuất: tự tải lại để thấy kết quả
  const waiting = !!today.data?.unscheduled
  const reloadToday = today.reload
  useEffect(() => {
    if (!waiting) return
    const t = window.setInterval(reloadToday, 20_000)
    return () => window.clearInterval(t)
  }, [waiting, reloadToday])
  const history = useLoad(month, (s) => getMyMonth(month, s), onLogout)
  // Đơn sửa công đang chờ → lượt đó hiện "Chờ duyệt sửa công" thay vì nút "Sửa công"
  const requests = useLoad('myRequests', getMyRequests, onLogout)
  const pendingFix = new Set((requests.data ?? []).filter((r) => r.type === 'CORRECTION' && r.status === 'PENDING').map((r) => r.attendance?.id))
  const [fixing, setFixing] = useState<Attendance | null>(null)
  const records = { pendingFix, onFix: setFixing }
  const manager = isShiftManager(user)

  const done = (a: Attendance) => {
    setNotice(
      a.status === 'OPEN'
        ? `Đã vào ca lúc ${fmtTime(a.checkInAt)}${a.lateMinutes ? `, trễ ${a.lateMinutes} phút` : ''}.`
        : `Đã tan ca lúc ${fmtTime(a.checkOutAt ?? '')}, tính công ${fmtDuration(a.workedMinutes)}.${
            a.overtimeMinutes ? ` Phần ngoài giờ ca ${fmtOvertime(a.overtimeMinutes)} đang chờ chủ quán duyệt tăng ca.` : ''
          }`,
    )
    setClock(null)
    today.reload()
    history.reload()
  }

  const recent = (
    <section aria-label="Chấm công gần đây" className={cardCls}>
      <CardHead title="Chấm công gần đây" action="Xem tất cả" onAction={() => onNavigate('myAttendance')} />
      <Records items={history.data?.items.slice(0, 5) ?? null} failed={!!history.error} {...records} />
    </section>
  )

  return (
    <StaffLayout page={page} user={user} onNavigate={onNavigate} onLogout={onLogout}>
      {page !== 'mySchedule' && <ClockHero name={user.fullName} today={today.data} onClock={setClock} manager={manager} />}
      {notice && (
        <div role="status" className="animate-slide-down flex items-center justify-between gap-space-sm rounded-xl bg-emerald-500/15 px-space-md py-2.5 text-body-sm text-on-surface">
          {notice}
          <button type="button" aria-label="Đóng thông báo" onClick={() => setNotice(null)} className="cursor-pointer rounded p-1 text-on-surface-variant hover:bg-surface-container">
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {page !== 'mySchedule' && <Banner msg={today.error ?? history.error} />}

      {page === 'employeeDashboard' && manager && (
        <ManagerToday meId={user.id} onLogout={onLogout} onOpenBoard={() => onNavigate('shiftBoard')}>
          <MonthKpis data={history.data} manager />
          {recent}
        </ManagerToday>
      )}
      {page === 'employeeDashboard' && !manager && (
        <>
          <SignupReminder onLogout={onLogout} onOpen={() => onNavigate('shiftSignup')} />
          <TaskReminder onLogout={onLogout} onOpen={() => onNavigate('myTasks')} />
          <LatePanel onLogout={onLogout} />
          <MonthKpis data={history.data} manager={false} />
          <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-2">
            <WeekSchedule userId={user.id} onLogout={onLogout} />
            {recent}
          </div>
        </>
      )}
      {page === 'myAttendance' && (
        <>
          <Stepper label={`Tháng ${month.slice(5)}/${month.slice(0, 4)}`} unit="tháng" onStep={(n) => setMonth((m) => addMonths(m, n))} />
          <MonthKpis data={history.data} manager={manager} />
          <section aria-label="Lịch sử chấm công" className={cardCls}>
            <CardHead title="Lịch sử chấm công" />
            <Records items={history.data?.items ?? null} failed={!!history.error} {...records} />
          </section>
        </>
      )}
      {page === 'mySchedule' && <LatePanel onLogout={onLogout} />}
      {page === 'mySchedule' && <WeekSchedule userId={user.id} onLogout={onLogout} onSignup={() => onNavigate('shiftSignup')} />}

      {clock && (
        <ClockDialog
          action={clock}
          manager={manager}
          onClose={() => setClock(null)}
          onDone={done}
          onRequested={() => {
            setClock(null)
            setNotice('Đã gửi yêu cầu vào ca đột xuất. Quản lý duyệt xong bạn sẽ nhận được thông báo.')
            today.reload()
          }}
          onLogout={onLogout}
        />
      )}
      {fixing && (
        <CorrectionDialog
          record={fixing}
          onClose={() => setFixing(null)}
          onLogout={onLogout}
          onSent={() => {
            setFixing(null)
            setNotice('Đã gửi đơn sửa công. Chủ quán duyệt xong bạn sẽ nhận được thông báo.')
            requests.reload()
          }}
        />
      )}
    </StaffLayout>
  )
}

// ---------------- Khối chấm công ----------------

function ClockHero({ name, today, onClock, manager = false }: { name: string; today: MyToday | null; onClock: (a: ClockAction) => void; manager?: boolean }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [])
  const current = today?.current ?? null
  const next = today?.nextShift ?? null
  const worked = current ? Math.max(0, Math.floor((now - Date.parse(current.checkInAt)) / 60_000)) : 0
  const nextDay = next ? vnDateKey(next.startAt) : null
  const waiting = !current ? (today?.unscheduled ?? null) : null
  // Quản lý vào ca lúc nào cũng được (máy chủ trả canCheckIn). Nhân viên: chỉ người có ca mới vào ca được, từ 30 phút trước giờ bắt đầu (máy chủ kiểm tra lại)
  const canCheckIn = !!today && (today.canCheckIn || (!!next && now >= Date.parse(next.checkInFrom)))
  const action: ClockAction = current ? 'OUT' : canCheckIn ? 'IN' : 'UNSCHEDULED'
  return (
    <section aria-label="Chấm công hôm nay" className="relative overflow-hidden rounded-[24px] bg-gradient-to-r from-[#4f46e5] via-[#6366f1] to-[#8b5cf6] p-space-lg text-white shadow-lg lg:p-space-xl">
      <div aria-hidden="true" className="pointer-events-none absolute -top-20 -right-16 h-80 w-80 rounded-full bg-white/10 blur-3xl" />
      <div className="relative z-10 flex flex-col gap-space-lg md:flex-row md:items-center md:justify-between">
        <div className="space-y-space-xs">
          {manager && (
            <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2.5 py-0.5 text-caption font-semibold text-white">
              <Icon name="manage_history" size={14} /> Quản lý ca
            </span>
          )}
          <h1 className="text-headline-xl-mobile tracking-tight text-white lg:text-headline-xl">
            {greeting(new Date(now))}, {name.trim().split(/\s+/).pop()}
          </h1>
          <p className="text-body-regular text-white/90">
            {!today
              ? 'Đang tải…'
              : current
                ? `Đang làm từ ${fmtTime(current.checkInAt)}${current.shiftName ? ` · ${current.shiftName}` : ' · Ngoài lịch'} · đã được ${fmtDuration(worked)}`
                : waiting
                  ? `Đã xin vào ca đột xuất lúc ${fmtTime(waiting.requestedAt)}, đang chờ quản lý duyệt. Duyệt xong giờ công tính từ lúc gửi.`
                  : next && nextDay
                  ? `Ca sắp tới: ${next.name}, ${nextDay === vnDateKey(new Date(now)) ? 'hôm nay' : `${weekdayOf(nextDay)} ${dayMonth(nextDay)}`} ${fmtRange(next.startAt, next.endAt)}${canCheckIn ? '' : `. Vào ca được từ ${fmtTime(next.checkInFrom)}`}`
                  : manager
                    ? 'Bấm "Vào ca" khi bắt đầu làm và "Tan ca" khi về. Giờ công tính theo giờ thật.'
                    : 'Bạn chưa có ca nào sắp tới nên chưa vào ca được.'}
          </p>
        </div>
        {today && !waiting && (
          <button
            type="button"
            onClick={() => onClock(action)}
            className="flex shrink-0 cursor-pointer items-center justify-center gap-space-sm rounded-xl bg-white px-space-xl py-3.5 text-body-semibold text-[#4338ca] shadow-lg transition-transform hover:scale-[1.02]"
          >
            <Icon name={action === 'OUT' ? 'logout' : action === 'IN' ? 'login' : 'add_alert'} size={22} />
            {action === 'OUT' ? 'Tan ca' : action === 'IN' ? 'Vào ca' : 'Xin vào ca đột xuất'}
          </button>
        )}
      </div>
    </section>
  )
}

function MonthKpis({ data, manager }: { data: MyMonth | null; manager: boolean }) {
  const s = data?.summary
  const cards: [string, string, string, string][] = [
    ['Ngày công', 'event_available', s ? String(s.workDays) : '–', 'ngày'],
    ['Tổng giờ làm', 'schedule', s ? fmtDuration(s.workedMinutes) : '–', ''],
    // Quản lý không có giờ ca nên không tính trễ
    ...(manager ? [] : [['Đi trễ', 'running_with_errors', s ? String(s.lateCount) : '–', s?.lateMinutes ? `lần · ${s.lateMinutes} phút` : 'lần'] as [string, string, string, string]]),
    ['Quên chấm tan ca', 'notification_important', s ? String(s.missingCount) : '–', 'lần'],
  ]
  return (
    <section aria-label="Tổng hợp công trong tháng" className={`stagger grid grid-cols-2 gap-space-md ${manager ? 'xl:grid-cols-3' : 'xl:grid-cols-4'}`}>
      {cards.map(([label, icon, value, unit]) => (
        <div key={label} aria-label={label} className="card-hover rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
          <div className="flex items-start justify-between gap-space-xs">
            <span className="text-body-sm font-medium text-on-surface-variant">{label}</span>
            <Icon name={icon} size={22} className="text-primary" />
          </div>
          <p className="pt-space-sm">
            <span className="text-kpi-number text-on-surface">{value}</span> <span className="text-body-sm text-on-surface-variant">{unit}</span>
          </p>
        </div>
      ))}
    </section>
  )
}

function CardHead({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <div className="mb-space-md flex items-center justify-between gap-space-sm">
      <h2 className="text-headline-sm text-on-surface">{title}</h2>
      {action && (
        <button type="button" onClick={onAction} className="cursor-pointer text-body-sm font-semibold text-primary hover:underline">
          {action}
        </button>
      )}
    </div>
  )
}

const Tag = ({ tone, children }: { tone: 'ok' | 'warn' | 'bad'; children: ReactNode }) => (
  <span
    className={`rounded-full px-2 py-0.5 text-caption font-semibold ${
      tone === 'ok' ? 'bg-emerald-500/15 text-emerald-300' : tone === 'warn' ? 'bg-tertiary-fixed text-on-tertiary-fixed-variant' : 'bg-error-container text-on-error-container'
    }`}
  >
    {children}
  </span>
)

type RecordsProps = { items: Attendance[] | null; failed: boolean; pendingFix: Set<string | undefined>; onFix: (a: Attendance) => void }
function Records({ items, failed, pendingFix, onFix }: RecordsProps) {
  if (!items) return <p className="text-body-sm text-on-surface-variant">{failed ? 'Chưa tải được dữ liệu.' : 'Đang tải…'}</p>
  if (!items.length) return <p className="rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant">Chưa có lượt chấm công nào trong tháng.</p>
  return (
    <ul className="divide-y divide-surface-container">
      {items.map((a) => (
        <li key={a.id} className="flex flex-wrap items-center justify-between gap-space-sm py-space-sm">
          <div>
            <p className="text-body-sm font-semibold text-on-surface">
              {weekdayOf(a.workDate)}, {dayMonth(a.workDate)} · {a.shiftName ?? 'Ngoài lịch'}
            </p>
            <p className="text-caption text-on-surface-variant">
              Vào {fmtTime(a.checkInAt)}
              {a.checkOutAt ? ` · Ra ${fmtTime(a.checkOutAt)} · ${fmtDuration(a.workedMinutes)}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap gap-1">
            {a.status === 'OPEN' && <Tag tone="ok">Đang làm</Tag>}
            {a.status === 'MISSING_OUT' && <Tag tone="bad">Quên tan ca</Tag>}
            {(a.flags ?? []).map((f) => (
              <Tag key={f} tone={f === 'OVERTIME_REJECTED' ? 'bad' : f === 'OVERTIME_APPROVED' || f === 'CORRECTED' || f === 'UNSCHEDULED' || f === 'COVER' ? 'ok' : 'warn'}>
                {f === 'OVERTIME_PENDING' ? `Tăng ca ${fmtOvertime(a.overtimeMinutes)} chờ duyệt` : FLAG_LABEL[f]}
              </Tag>
            ))}
            {a.status === 'MISSING_OUT' &&
              (pendingFix.has(a.id) ? (
                <Tag tone="warn">Chờ duyệt sửa công</Tag>
              ) : (
                <button type="button" onClick={() => onFix(a)} className="cursor-pointer rounded-full bg-primary px-2.5 py-0.5 text-caption font-semibold text-on-primary hover:opacity-90">
                  Sửa công
                </button>
              ))}
            {a.lateMinutes > 0 && <Tag tone="warn">Trễ {a.lateMinutes} phút</Tag>}
            {!!a.excusedLateMinutes && <Tag tone="ok">Trễ có phép {a.excusedLateMinutes} phút</Tag>}
            {a.earlyMinutes > 0 && <Tag tone="warn">Về sớm {a.earlyMinutes} phút</Tag>}
            {a.status === 'CLOSED' && !a.lateMinutes && !a.excusedLateMinutes && !a.earlyMinutes && a.shiftId && !a.flags?.length && <Tag tone="ok">Đúng giờ</Tag>}
          </div>
        </li>
      ))}
    </ul>
  )
}

function Stepper({ label, unit, onStep }: { label: string; unit: string; onStep: (n: number) => void }) {
  const btn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'
  return (
    <div className="flex items-center gap-space-sm">
      <button type="button" aria-label={`Xem ${unit} trước`} onClick={() => onStep(-1)} className={btn}>
        <Icon name="chevron_left" size={20} />
      </button>
      <span className="min-w-32 text-center text-body-sm font-semibold text-on-surface">{label}</span>
      <button type="button" aria-label={`Xem ${unit} sau`} onClick={() => onStep(1)} className={btn}>
        <Icon name="chevron_right" size={20} />
      </button>
    </div>
  )
}

// ---------------- Lịch làm việc ----------------

// Ca của tôi → ô trên bảng tuần (WeekGrid): mỗi người trong ca 1 ô, ô của mình đứng đầu và được tô màu
function toGridShift(s: Shift, userId: string) {
  const people = [...s.staff].sort((a, b) => Number(b.id === userId) - Number(a.id === userId))
  const slots: SignupSlot[] = people.map((p) => ({ positionId: p.id, positionName: p.positionName ?? '', count: 1, left: 0, taken: [{ id: p.id, fullName: p.fullName, mine: p.id === userId }] }))
  return { id: s.id, name: s.name, startAt: s.plannedStartAt ?? s.startAt, endAt: s.plannedEndAt, untilClose: !s.plannedEndAt, slots }
}

// Có onSignup = màn "Lịch làm việc" (vẽ bảng cả tuần, bấm "Đổi ca" ngay trong ô ca của mình); không có = thẻ gọn trên Dashboard (danh sách)

function WeekSchedule({ userId, onLogout, onSignup }: { userId: string; onLogout: () => void; onSignup?: () => void }) {
  const [monday, setMonday] = useState(() => mondayOf(vnDateKey(new Date())))
  const { data, error, reload } = useLoad(monday, (s) => getMyWeek(monday, s), onLogout)
  const heading = !!onSignup
  const Title = heading ? 'h1' : 'h2'
  return (
    <section aria-label="Lịch làm việc" className={cardCls}>
      <div className="mb-space-md flex flex-wrap items-center justify-between gap-space-sm">
        <div>
          <Title className={heading ? 'text-headline-lg text-on-surface' : 'text-headline-sm text-on-surface'}>Lịch làm việc</Title>
          {data && <p className="text-caption text-on-surface-variant">Cả tuần: {fmtDuration(data.totalMinutes)}</p>}
        </div>
        <Stepper label={`${dayMonth(monday)} – ${dayMonth(addDays(monday, 6))}`} unit="tuần" onStep={(n) => setMonday((m) => addDays(m, n * 7))} />
      </div>
      <Banner msg={error} />
      {!data && !error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
      {onSignup && (
        <SwapArea onLogout={onLogout} onChanged={reload}>
          {(swapAction) =>
            data && (
              <>
                {data.days.every((d) => d.shifts.length === 0) && <p className="text-body-sm text-on-surface-variant">Bạn chưa có ca nào trong tuần này.</p>}
                <WeekGrid
                  label="Bảng lịch làm việc"
                  days={data.days.map((d) => ({ date: d.date, shifts: d.shifts.map((s) => toGridShift(s, userId)) }))}
                  personFooter={(p, s) => p.mine && swapAction(s.id)}
                />
                <button type="button" onClick={onSignup} className="flex cursor-pointer items-center gap-space-xs rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary">
                  <Icon name="event_available" size={18} /> Đăng ký lịch tuần này
                </button>
              </>
            )
          }
        </SwapArea>
      )}
      {data && !onSignup && (
        <ul className="space-y-1">
          {data.days.map((d) => (
            <li key={d.date} aria-label={`${weekdayOf(d.date)} ${dayMonth(d.date)}`} className={`flex gap-space-md rounded-xl p-space-sm ${d.isToday ? 'bg-primary-container/20' : ''}`}>
              <div className="w-20 shrink-0">
                <p className={`text-body-sm font-semibold ${d.isToday ? 'text-primary' : 'text-on-surface'}`}>{d.isToday ? 'Hôm nay' : weekdayOf(d.date)}</p>
                <p className="text-caption text-on-surface-variant">{dayMonth(d.date)}</p>
              </div>
              <div className="min-w-0 flex-1 space-y-space-xs">
                {d.shifts.length === 0 && <p className="text-body-sm text-on-surface-variant">Nghỉ</p>}
                {d.shifts.map((s) => {
                  const mates = s.staff.filter((x) => x.id !== userId && x.fullName).map((x) => x.fullName)
                  return (
                    <div key={s.id}>
                      <p className="text-body-sm font-semibold text-on-surface">
                        {fmtRange(s.plannedStartAt ?? s.startAt, s.plannedEndAt)} · {s.name}
                      </p>
                      <p className="text-caption text-on-surface-variant">{mates.length ? `Cùng ca: ${mates.join(', ')}` : 'Làm một mình'}</p>
                    </div>
                  )
                })}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
