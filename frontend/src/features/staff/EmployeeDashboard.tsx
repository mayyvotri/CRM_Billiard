import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { FLAG_LABEL, getMyMonth, getMyRequests, getMyToday } from '../../api/attendance'
import type { Attendance, MyMonth, MyToday } from '../../api/attendance'
import type { SignupSlot } from '../../api/roster'
import { getMyWeek } from '../../api/shifts'
import type { Shift } from '../../api/shifts'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner, Who } from '../admin/adminUi'
import { fmtTime, greeting, vnDateKey } from '../customer/format'
import { CorrectionDialog, HandoverAsk } from './AttendanceRequests'
import ClockDialog from './ClockDialog'
import type { ClockAction } from './ClockDialog'
import { LatePanel } from './LateArrival'
import { HoursChart, MonthCalendar, MonthSpark, Ring, TotalChart } from './employeeCharts'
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
  useSocketEvent('attendance:changed', reloadToday) // có người vào thay mình, đơn đột xuất vừa duyệt…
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
  const [todayKey] = useState(() => vnDateKey(new Date()))
  const [hello] = useState(() => greeting(new Date()))

  const done = (a: Attendance) => {
    setNotice(
      a.status === 'OPEN' && a.flags?.includes('EARLY_PENDING')
        ? `Đã vào ca sớm lúc ${fmtTime(a.checkInAt)}. Được đồng ý thì giờ công tính từ lúc này.`
        : a.status === 'OPEN'
        ? `Đã vào ca lúc ${fmtTime(a.checkInAt)}${a.lateMinutes ? `, trễ ${a.lateMinutes} phút` : a.shiftId ? ', đúng giờ' : ''}.`
        : a.closePending
          ? `Đã tan ca lúc ${fmtTime(a.checkOutAt ?? '')}. Quản lý duyệt giờ xong thì giờ công vào bảng lương.`
          : `Đã tan ca lúc ${fmtTime(a.checkOutAt ?? '')}, tính công ${fmtDuration(a.workedMinutes)}.${
            a.overtimeMinutes
              ? ` Đã gửi quản lý duyệt thêm ${fmtOvertime(a.overtimeMinutes)} ở lại.`
              : a.payUntil && a.checkOutAt && Date.parse(a.checkOutAt) - Date.parse(a.payUntil) >= 60_000
                ? ` Giờ công tính tới ${fmtTime(a.payUntil)}.`
                : ''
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

  const clockPanel = <ClockPanel today={today.data} onClock={(a) => (today.reload(), setClock(a))} manager={manager} wide={manager && page === 'myAttendance'} />

  return (
    <StaffLayout
      page={page}
      user={user}
      title={page === 'employeeDashboard' ? `${hello}, ${user.fullName.trim().split(/\s+/).pop()}` : page === 'myAttendance' ? 'Chấm công' : 'Lịch làm việc'}
      onNavigate={onNavigate}
      onLogout={onLogout}
    >
      {notice && (
        <div role="status" className="animate-slide-down flex items-center justify-between gap-space-sm rounded-xl bg-emerald-500/15 px-space-md py-2.5 text-body-sm text-on-surface">
          {notice}
          <button type="button" aria-label="Đóng thông báo" onClick={() => setNotice(null)} className="cursor-pointer rounded p-1 text-on-surface-variant hover:bg-surface-container">
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {page !== 'mySchedule' && <Banner msg={today.error ?? history.error} />}
      {today.data?.handovers?.map((h) => <HandoverAsk key={h.id} h={h} onLogout={onLogout} onStale={today.reload} onDone={(text) => (setNotice(text), today.reload())} />)}

      {manager && page === 'myAttendance' && clockPanel}
      {page === 'employeeDashboard' && manager && (
        <ManagerToday meId={user.id} onLogout={onLogout} onOpenBoard={() => onNavigate('shiftBoard')} clock={clockPanel}>
          <MonthKpis data={history.data} manager month={month} today={todayKey} />
          {recent}
        </ManagerToday>
      )}
      {page === 'employeeDashboard' && !manager && (
        <>
          <div className="flex flex-col gap-space-md">
            <MonthKpis data={history.data} manager={false} month={month} today={todayKey} />
            <div className="grid grid-cols-1 gap-space-md max-xl:order-first xl:grid-cols-[2fr_1fr]">
              <div className="flex min-w-0 max-xl:order-last [&>*]:flex-1">
                <HoursCard month={month} items={history.data?.items ?? []} today={todayKey} onLogout={onLogout} onOpen={() => onNavigate('myAttendance')} />
              </div>
              {clockPanel}
            </div>
          </div>
          <WeekSchedule userId={user.id} onLogout={onLogout} />
          <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-[3fr_2fr]">
            {recent}
            <div className="flex flex-col gap-space-md empty:hidden">
              <TaskReminder onLogout={onLogout} onOpen={() => onNavigate('myTasks')} />
              <SignupReminder onLogout={onLogout} onOpen={() => onNavigate('shiftSignup')} />
              <LatePanel onLogout={onLogout} limit={3} />
            </div>
          </div>
        </>
      )}
      {page === 'myAttendance' && (
        <>
          <Stepper label={`Tháng ${month.slice(5)}/${month.slice(0, 4)}`} unit="tháng" onStep={(n) => setMonth((m) => addMonths(m, n))} />
          <MonthKpis data={history.data} manager={manager} month={month} today={todayKey} />
          <div className={`grid grid-cols-1 items-start gap-space-md ${manager ? '' : 'xl:grid-cols-[2fr_1fr]'}`}>
            <section aria-label="Bảng công tháng" className={`${cardCls} max-xl:order-last`}>
              <CardHead title="Bảng công tháng" />
              <MonthCalendar month={month} items={history.data?.items ?? []} today={todayKey} />
            </section>
            {!manager && clockPanel}
          </div>
          <section aria-label="Lịch sử chấm công" className={cardCls}>
            <CardHead title="Lịch sử chấm công" />
            <Records items={history.data?.items ?? null} failed={!!history.error} {...records} />
          </section>
        </>
      )}
      {page === 'mySchedule' && <WeekSchedule userId={user.id} onLogout={onLogout} onSignup={() => onNavigate('shiftSignup')} />}
      {page === 'mySchedule' && <LatePanel onLogout={onLogout} />}

      {clock && (
        <ClockDialog
          action={clock}
          manager={manager}
          today={today.data}
          onStale={today.reload}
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

function ClockPanel({ today, onClock, manager = false, wide = false }: { today: MyToday | null; onClock: (a: ClockAction) => void; manager?: boolean; wide?: boolean }) {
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
  // Quản lý vào ca lúc nào cũng được (máy chủ trả canCheckIn). Nhân viên: chỉ người có ca mới vào ca được, từ 5 phút trước giờ bắt đầu;
  // sớm hơn thì bấm "Vào ca" ra mục Vào ca sớm, hôm nay không có ca thì xin vào ca đột xuất (máy chủ kiểm tra lại)
  const canCheckIn = !!today && (today.canCheckIn || (!!next && now >= Date.parse(next.checkInFrom)))
  const action: ClockAction = current ? 'OUT' : canCheckIn ? 'IN' : today?.earlyShift ? 'EARLY' : 'UNSCHEDULED'
  // Thanh giờ: đang làm = đi được bao nhiêu phần của ca; chưa vào = đếm ngược 3 tiếng cuối trước giờ ca
  const endAt = current?.plannedEndAt ? Date.parse(current.plannedEndAt) : null
  const startIn = next ? Math.floor((Date.parse(next.startAt) - now) / 60_000) : null
  const soon = !current && startIn !== null && startIn > 0 && startIn < 1440
  const value = current ? (endAt ? (now - Date.parse(current.checkInAt)) / Math.max(1, endAt - Date.parse(current.checkInAt)) : 1) : soon ? 1 - startIn / 180 : 0
  const pct = Math.min(1, Math.max(0, value)) * 100
  const big = current ? fmtDuration(worked) : soon ? fmtDuration(startIn) : fmtTime(new Date(now).toISOString())
  const small = current ? 'đã làm' : soon ? 'nữa tới ca' : 'bây giờ'
  const title = current ? (current.shiftName ?? 'Ngoài lịch') : waiting ? 'Chờ quản lý duyệt' : next ? next.name : manager ? 'Quản lý ca' : 'Chưa có ca'
  const label = action === 'OUT' ? 'Tan ca' : action === 'UNSCHEDULED' ? 'Xin vào ca đột xuất' : 'Vào ca'
  return (
    <section aria-label="Chấm công hôm nay" className={`flex min-w-0 flex-col gap-space-md ${wide ? 'lg:flex-row lg:[&>*]:flex-1' : ''}`}>
      <div className={`${cardCls} flex-1`}>
        <div className="flex items-center gap-space-md">
          <Ring value={value} className="h-24 w-24">
            <span className="text-body-lg leading-tight font-bold tabular-nums">{big}</span>
            <span className="text-[11px] leading-tight text-on-surface-variant">{small}</span>
          </Ring>
          <div className="min-w-0">
            <h2 className="text-headline-sm text-on-surface">{title}</h2>
            <p className="text-body-sm text-on-surface-variant">
              {current ? `${fmtTime(current.checkInAt)} – ${endAt ? fmtTime(current.plannedEndAt!) : 'hết khách'}` : next && !waiting ? fmtRange(next.startAt, next.endAt) : ''}
            </p>
          </div>
        </div>
        <p className="mt-space-md text-body-sm text-on-surface">
          {!today
            ? 'Đang tải…'
            : current
              ? <>Vào ca lúc {fmtTime(current.checkInAt)}{today.relievedBy && <>. <Who id={today.relievedById} name={today.relievedBy} /> đã vào thay bạn, bàn giao xong hãy bấm "Tan ca"</>}{today.early && <>. Vào sớm {fmtOvertime(today.early.minutes)}, chờ {today.early.waiting === 'STAFF' ? <><Who id={today.early.relieves?.id} name={today.early.relieves?.fullName ?? 'người ca trước'} /> xác nhận giao ca</> : 'quản lý duyệt'}</>}</>
              : waiting
                ? `Đã xin vào ca đột xuất lúc ${fmtTime(waiting.requestedAt)}, đang chờ quản lý duyệt. Duyệt xong giờ công tính từ lúc gửi.`
                : next && nextDay
                  ? `Ca sắp tới: ${nextDay === vnDateKey(new Date(now)) ? 'hôm nay' : `${weekdayOf(nextDay)} ${dayMonth(nextDay)}`}${canCheckIn ? '' : action === 'EARLY' ? `. Bấm vào ca trước ${fmtTime(next.checkInFrom)} là vào ca sớm, cần được đồng ý` : `. Vào ca được từ ${fmtTime(next.checkInFrom)}`}`
                  : manager
                    ? 'Bấm "Vào ca" khi bắt đầu làm và "Tan ca" khi về. Giờ công tính theo giờ thật.'
                    : 'Bạn chưa có ca nào sắp tới nên chưa vào ca được.'}
        </p>
      </div>
      {today && !waiting && (
        <div className={cardCls}>
          <div aria-hidden="true" className="relative mb-space-sm h-1.5 rounded-full bg-white/15">
            <i className="absolute inset-y-0 left-0 rounded-full bg-[#e8704a] transition-[width] duration-700" style={{ width: `${pct}%` }} />
            <i className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow transition-[left] duration-700" style={{ left: `${pct}%` }} />
          </div>
          <button type="button" onClick={() => onClock(action)} className="group mx-auto flex cursor-pointer flex-col items-center gap-2 pt-1 text-body-semibold text-on-surface">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-white shadow-lg transition-transform group-hover:scale-105 group-active:scale-90">
              <Icon name={action === 'OUT' ? 'logout' : action === 'UNSCHEDULED' ? 'add_alert' : 'fingerprint'} size={28} />
            </span>
            {label}
          </button>
        </div>
      )}
    </section>
  )
}

// Biểu đồ lớn trên Dashboard: tổng giờ cộng dồn so với tháng trước, hoặc từng ngày
function HoursCard({ month, items, today, onLogout, onOpen }: { month: string; items: Attendance[]; today: string; onLogout: () => void; onOpen: () => void }) {
  const [daily, setDaily] = useState(false)
  const before = addMonths(month, -1)
  const prev = useLoad(before, (s) => getMyMonth(before, s), onLogout)
  return (
    <section aria-label="Giờ làm trong tháng" className={`${cardCls} flex min-w-0 flex-col`}>
      <div className="mb-space-md flex flex-wrap items-center gap-space-sm">
        <span aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-xl bg-white/10">
          <Icon name="trending_up" size={20} />
        </span>
        <div className="mr-auto">
          <h2 className="text-body-lg font-semibold text-on-surface">Giờ làm tháng {month.slice(5)}</h2>
          <button type="button" onClick={onOpen} className="cursor-pointer text-caption text-on-surface-variant hover:underline">
            Xem bảng công
          </button>
        </div>
        <div role="group" aria-label="Kiểu xem giờ làm" className="flex rounded-full bg-white/10 p-1">
          {(['Cộng dồn', 'Từng ngày'] as const).map((t, i) => (
            <button key={t} type="button" aria-pressed={daily === !!i} onClick={() => setDaily(!!i)} className={`cursor-pointer rounded-full px-3 py-1.5 text-caption font-semibold ${daily === !!i ? 'bg-white/20 text-on-surface' : 'text-on-surface-variant'}`}>
              {t}
            </button>
          ))}
        </div>
      </div>
      {daily ? <HoursChart month={month} items={items} today={today} /> : <TotalChart month={month} items={items} prev={prev.data ? { month: before, items: prev.data.items } : null} today={today} />}
    </section>
  )
}

function MonthKpis({ data, manager, month, today }: { data: MyMonth | null; manager: boolean; month: string; today: string }) {
  const s = data?.summary
  const spark = { month, items: data?.items ?? [], today }
  const onTime = s && s.workDays ? Math.max(0, 1 - s.lateCount / s.workDays) : 0
  const cell = 'card-hover flex min-h-32 flex-col justify-between rounded-2xl bg-surface-container-lowest p-space-md shadow-sm'
  const head = (label: string, icon: string) => (
    <span className="flex items-center gap-1.5 text-body-sm font-medium text-on-surface">
      <Icon name={icon} size={17} className="text-on-surface-variant" /> {label}
    </span>
  )
  const big = 'text-[28px] leading-none font-bold tracking-tight tabular-nums text-on-surface lg:text-[32px]'
  return (
    <section aria-label="Tổng hợp công trong tháng" className={`grid grid-cols-2 gap-space-md ${manager ? 'xl:grid-cols-3' : 'xl:grid-cols-4'}`}>
      <div aria-label="Ngày công" className={cell}>
        {head('Ngày công', 'event_available')}
        <div className="flex items-end justify-between gap-1">
          <p className="whitespace-nowrap">
            <span className={big}>{s ? s.workDays : '–'}</span> <span className="text-body-sm text-on-surface-variant">ngày</span>
          </p>
          <span className="max-sm:hidden"><MonthSpark {...spark} kind="days" color="#f08a63" /></span>
        </div>
      </div>
      <div aria-label="Tổng giờ làm" className={cell}>
        {head('Tổng giờ làm', 'schedule')}
        <div className="flex items-end justify-between gap-1">
          <p className={big}>{s ? fmtDuration(s.workedMinutes) : '–'}</p>
          <span className="max-sm:hidden"><MonthSpark {...spark} kind="hours" color="#6fb1ea" /></span>
        </div>
      </div>
      {/* Quản lý không có giờ ca nên không tính trễ */}
      {!manager && (
        <div aria-label="Đi trễ" className={cell}>
          {head('Đi trễ', 'running_with_errors')}
          <div className="flex items-center gap-space-sm">
            <Ring value={onTime} className="h-16 w-16 lg:h-18 lg:w-18">
              <span className="text-body-sm font-bold">{s?.workDays ? `${Math.round(onTime * 100)}%` : '–'}</span>
            </Ring>
            <p className="text-caption text-on-surface">
              <b>{s ? s.lateCount : '–'}</b> {s?.lateMinutes ? `lần · ${s.lateMinutes} phút` : 'lần'}
              <span className="block text-on-surface-variant max-sm:hidden">còn lại đúng giờ</span>
            </p>
          </div>
        </div>
      )}
      <div aria-label="Quên chấm tan ca" className={cell}>
        {head('Quên tan ca', 'notification_important')}
        <p>
          <span className={big}>{s ? s.missingCount : '–'}</span> <span className="text-body-sm text-on-surface-variant">lần</span>
          <span className="block pt-1 text-caption text-on-surface-variant">{!s ? '' : s.missingCount ? 'Gửi sửa công để được tính giờ' : 'Không có lượt nào'}</span>
        </p>
      </div>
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

// Ca tới hết khách: không có giờ kết thúc, quản lý duyệt giờ ra
const untilClose = (a: Attendance) => !!a.shiftId && !a.plannedEndAt

type RecordsProps = { items: Attendance[] | null; failed: boolean; pendingFix: Set<string | undefined>; onFix: (a: Attendance) => void }
function Records({ items, failed, pendingFix, onFix }: RecordsProps) {
  if (!items) return <p className="text-body-sm text-on-surface-variant">{failed ? 'Chưa tải được dữ liệu.' : 'Đang tải…'}</p>
  if (!items.length) return <p className="rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant">Chưa có lượt chấm công nào trong tháng.</p>
  return (
    <ul className="divide-y divide-surface-container">
      {items.map((a) => (
        <li key={a.id} className="flex flex-wrap items-center justify-between gap-space-sm py-space-sm">
          <div className="flex min-w-0 items-center gap-space-sm">
            <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/10 text-body-lg font-bold text-on-surface">{a.workDate.slice(8)}</span>
            <div className="min-w-0">
            <p className="text-body-sm font-semibold text-on-surface">
              {weekdayOf(a.workDate)}, {dayMonth(a.workDate)} · {a.shiftName ?? 'Ngoài lịch'}
            </p>
            <p className="text-caption text-on-surface-variant">
              Vào {fmtTime(a.checkInAt)}
              {a.checkOutAt ? ` · Ra ${fmtTime(a.checkOutAt)}${a.closePending ? '' : ` · ${fmtDuration(a.workedMinutes)}`}` : ''}
              {untilClose(a) && a.payUntil && a.checkOutAt && Date.parse(a.checkOutAt) > Date.parse(a.payUntil) ? ` · tính tới ${fmtTime(a.payUntil)}` : ''}
            </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {a.status === 'OPEN' && <Tag tone="ok">Đang làm</Tag>}
            {a.status === 'MISSING_OUT' && (a.closePending ? <Tag tone="warn">{FLAG_LABEL.CLOSE_PENDING}</Tag> : <Tag tone="bad">Quên tan ca</Tag>)}
            {(a.flags ?? []).map((f) => (
              <Tag key={f} tone={f === 'OVERTIME_REJECTED' || f === 'EARLY_REJECTED' ? 'bad' : f === 'OVERTIME_APPROVED' || f === 'EARLY_APPROVED' || f === 'CORRECTED' || f === 'UNSCHEDULED' || f === 'COVER' ? 'ok' : 'warn'}>
                {f === 'OVERTIME_PENDING' ? `Tăng ca ${fmtOvertime(a.overtimeMinutes)} chờ duyệt` : FLAG_LABEL[f]}
              </Tag>
            ))}
            {a.status === 'MISSING_OUT' && !a.closePending &&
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
    <div className="on-photo flex items-center gap-space-sm">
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
  return (
    <section aria-label="Lịch làm việc" className={cardCls}>
      <div className="mb-space-md flex flex-wrap items-center justify-between gap-space-sm">
        <div>
          <h2 className="text-headline-sm text-on-surface">{onSignup ? 'Cả tuần' : 'Lịch làm việc'}</h2>
          {data && <p className="text-caption text-on-surface-variant">Tổng giờ xếp: {fmtDuration(data.totalMinutes)}</p>}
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
                  <Icon name="event_available" size={18} /> Đăng ký lịch tuần
                </button>
              </>
            )
          }
        </SwapArea>
      )}
      {data && !onSignup && (
        <ul className="stagger grid gap-2 lg:grid-cols-7">
          {data.days.map((d) => (
            <li
              key={d.date}
              aria-label={`${weekdayOf(d.date)} ${dayMonth(d.date)}`}
              className={`flex gap-space-md rounded-2xl p-space-sm lg:min-h-36 lg:flex-col lg:gap-space-sm ${d.isToday ? 'bg-gradient-to-b from-[#a8482a] to-[#7d3420] shadow-lg' : d.shifts.length ? 'bg-white/10' : 'bg-white/[0.04]'}`}
            >
              <div className="flex w-20 shrink-0 flex-col lg:w-auto lg:flex-row lg:items-baseline lg:justify-between">
                <p className={`text-body-sm font-semibold ${d.isToday ? 'text-white' : 'text-on-surface'}`}>{d.isToday ? 'Hôm nay' : weekdayOf(d.date)}</p>
                <p className={`text-caption ${d.isToday ? 'text-white/90' : 'text-on-surface-variant'}`}>{dayMonth(d.date)}</p>
              </div>
              <div className="min-w-0 flex-1 space-y-space-sm">
                {d.shifts.length === 0 && <p className="text-body-sm text-on-surface-variant">Nghỉ</p>}
                {d.shifts.map((s) => {
                  const mates = s.staff.filter((x) => x.id !== userId && x.fullName)
                  return (
                    <div key={s.id}>
                      <p className="text-body-sm font-semibold text-on-surface">
                        <span className="whitespace-nowrap">{fmtRange(s.plannedStartAt ?? s.startAt, s.plannedEndAt)}</span>
                        <span className="lg:sr-only"> · </span>
                        <span className="lg:block lg:font-normal">{s.name}</span>
                      </p>
                      <p className={`text-caption ${d.isToday ? 'text-white/90' : 'text-on-surface-variant'}`}>{mates.length ? <span className="flex flex-wrap items-center gap-x-space-sm gap-y-1">Cùng ca: {mates.map((x) => <Who key={x.id} id={x.id} name={x.fullName} />)}</span> : 'Làm một mình'}</p>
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
