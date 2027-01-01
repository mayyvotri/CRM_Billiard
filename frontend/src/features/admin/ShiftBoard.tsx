import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { addStoreWifi, FLAG_LABEL, getClockStaff, getDayBoard, getStoreWifi, removeStoreWifi, resetAttendanceDevice } from '../../api/attendance'
import type { ClockStaff, DayRow, StoreWifi, StoreWifiList } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { assignRosterStaff, getDoubleRequests, getLateReviews, getSwapReviews, getWeekBoard, unassignRosterStaff } from '../../api/roster'
import type { DoubleRequest, LateReviewItem, RosterRow, ShiftSwap, SwapShift, WeekBoard } from '../../api/roster'
import { cancelShift, listShifts } from '../../api/shifts'
import type { Shift } from '../../api/shifts'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { AttendanceReview, ReliefNote, ShiftClosings, WalkoutDialog } from '../staff/AttendanceRequests'
import { PenaltyButton, PenaltyDialog, PenaltyTab } from '../staff/Penalties'
import { LateDetail, needsAction } from '../staff/LateArrival'
import { DoubleDetail, SwapDetail } from '../staff/ShiftSwap'
import WeekGrid from '../staff/WeekGrid'
import type { GridShift } from '../staff/WeekGrid'
import { vnDateKey, fmtTime } from '../customer/format'
import { addDays, DAY_STATUS, dayMonth, fmtDuration, fmtOvertime, fmtRange, mondayOf, penaltyLabel, vnToIso, weekdayOf } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Avatar, AvatarStack, Banner, CancelBtn, FieldError, Modal, Who } from './adminUi'
import type { Person } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn "Lịch & Chấm công": xếp ca theo tuần + bảng công theo ngày + duyệt công + máy chấm công.
// Chủ quán và quản lý (nhân viên có quyền shift.manage) cùng dùng. 26/12/2026: bỏ mã QR chấm công.

type Props = {
  user: { id?: string; fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; canManageShifts?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const primaryBtn = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60'
const stepBtn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'

export default function ShiftBoard({ user, onLogout, onNavigate }: Props) {
  const [tab, setTab] = useState<'schedule' | 'attendance' | 'penalties' | 'wifi' | 'devices'>('schedule')
  const [walkouts, setWalkouts] = useState(0) // lần bỏ ca chưa đánh giá trong tháng
  const [fining, setFining] = useState(false)
  const [fined, setFined] = useState<{ text: string; month: string; n: number } | null>(null) // vừa phạt xong: mở tab Phạt đúng tháng
  return (
    <AdminLayout page="shiftBoard" title="Lịch & Chấm công" note="Xếp ca, giờ vào ca và tan ca của nhân viên" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <div role="tablist" aria-label="Lịch và chấm công" className="flex gap-space-sm overflow-x-auto border-b border-surface-container">
          {(
            [
              ['schedule', 'Xếp ca'],
              ['attendance', 'Bảng công'],
              ['penalties', 'Phạt'],
              ['wifi', 'Wi-Fi của quán'],
              ['devices', 'Điện thoại chấm công'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => setTab(value)}
              className={`-mb-px shrink-0 cursor-pointer whitespace-nowrap border-b-2 px-space-md py-space-sm text-body-sm font-semibold ${tab === value ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}
            >
              {label}
              {value === 'penalties' && walkouts > 0 && <span className="ml-1.5 rounded-full bg-error-container px-2 py-0.5 text-caption text-on-error-container">{walkouts}</span>}
            </button>
          ))}
        </div>
          <PenaltyButton onClick={() => setFining(true)} />
        </div>
        {tab === 'schedule' && (
          <>
            <Schedule onLogout={onLogout} onOpenSetup={() => onNavigate('rosterSetup')} />
          </>
        )}
        {tab === 'attendance' && (
          <>
            <ShiftClosings onLogout={onLogout} />
            <AttendanceReview meId={user.id} onLogout={onLogout} />
            <DayAttendance onLogout={onLogout} />
          </>
        )}
        {/* Chỉ ẩn, không gỡ: số trên tab luôn đúng */}
        <div hidden={tab !== 'penalties'}>
          <PenaltyTab key={fined?.n ?? 0} focus={fined} onLogout={onLogout} onPending={setWalkouts} />
        </div>
        {tab === 'wifi' && <WifiSettings onLogout={onLogout} />}
        {fining && (
          <PenaltyDialog
            onLogout={onLogout}
            onClose={() => setFining(false)}
            onDone={(text, month) => {
              setFining(false)
              setFined({ text, month, n: (fined?.n ?? 0) + 1 })
              setTab('penalties')
            }}
          />
        )}
        {tab === 'devices' && <Devices meId={user.id} onLogout={onLogout} />}
      </div>
    </AdminLayout>
  )
}

// ---------------- Xếp ca ----------------

// Bảng chỉ có các ca của quán (Thiết lập ca), giống Đăng ký lịch. Ca lẻ xếp tay trước đây gộp vào ca gần giờ nhất, ghi rõ giờ riêng.
// Đơn xin trễ / làm 2 ca / đổi ca nằm ngay trong ô của ca đó (31/12/2026), bấm vào để xem và duyệt.
type Cell = GridShift & { started: boolean; requests: Request[] }
type Request = { id: string; todo: boolean; urgent?: boolean; title: string; who: string; people: Person[]; note: ReactNode; shifts: SwapShift[] }

const nameOf = (p: { fullName: string | null }) => p.fullName ?? 'Nhân viên'
const doubleId = (r: DoubleRequest) => `double:${r.shift.id}:${r.user.id}`
function toRequests(late: LateReviewItem[], doubles: DoubleRequest[], swaps: ShiftSwap[]): Request[] {
  return [
    ...late.map((r) => ({
      id: `late:${r.id}`,
      todo: needsAction(r),
      urgent: r.urgent,
      title: `Xin trễ, đến ${fmtTime(r.arriveAt)}`,
      who: nameOf(r.user),
      people: [r.user],
      note: r.status === 'PENDING' ? 'Chờ duyệt' : r.cover ? <><Who id={r.cover.id} name={r.cover.fullName} size={16} /> ở lại</> : r.settled ? 'Đã sắp xếp' : 'Cần xếp người',
      shifts: [r.shift],
    })),
    ...doubles.map((r) => ({ id: doubleId(r), todo: !r.mine, title: 'Xin làm 2 ca', who: nameOf(r.user), people: [r.user], note: r.left === 0 ? 'Vị trí đã đủ người' : 'Chờ duyệt', shifts: [r.shift] })),
    ...swaps.map((s) => ({
      id: `swap:${s.id}`,
      todo: !s.myRole,
      title: s.targetShift ? 'Đổi ca' : 'Nhường ca',
      who: `${nameOf(s.requester)} ${s.targetShift ? '⇄' : '→'} ${nameOf(s.target)}`,
      people: [s.requester, s.target],
      note: `Duyệt trước ${fmtTime(s.deadlineAt)} ${dayMonth(vnDateKey(s.deadlineAt))}`,
      shifts: s.targetShift ? [s.requesterShift, s.targetShift] : [s.requesterShift], // đổi 2 ca: hiện ở cả 2 ngày
    })),
  ]
}
type Extra = { shift: Shift; note: string }
const EXTRA = 'rieng:'

function toCells(board: WeekBoard, shifts: Shift[], requests: Request[]) {
  const templates = board.templates ?? []
  const known = new Set(templates.map((t) => t.id))
  const extras = new Map<string, Extra>()
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
  const nearest = (iso: string) => {
    const at = minutes(fmtTime(iso))
    const gap = (t: RosterRow) => Math.min(Math.abs(minutes(t.startTime) - at), 1440 - Math.abs(minutes(t.startTime) - at))
    return [...templates].sort((a, b) => gap(a) - gap(b))[0]
  }
  const days = board.days.map(({ date, shifts: planned }) => {
    const cells = new Map<string, Cell>(planned.filter((s) => s.templateId && known.has(s.templateId)).map((s) => [s.templateId!, { ...s, requests: [] }]))
    const rowOf = new Map([...cells].map(([key, s]) => [s.id, key])) // ca → hàng đang chứa ca đó
    const inGrid = new Set(rowOf.keys())
    // Ngày chưa có ca của hàng này: tạo ô trống theo giờ của ca mẫu
    const cellAt = (startAt: string, endAt: string | null, name: string, id: string): [string, Cell] => {
      const t = nearest(startAt)
      const key = rowOf.get(id) ?? t?.id ?? name
      const cell = cells.get(key) ?? {
        id,
        templateId: key,
        name: t?.name ?? name,
        startAt: t ? vnToIso(date, t.startTime) : startAt,
        endAt: t ? (t.endTime ? vnToIso(t.endTime <= t.startTime ? addDays(date, 1) : date, t.endTime) : null) : endAt,
        untilClose: t ? !t.endTime : !endAt,
        started: true,
        slots: [],
        requests: [],
      }
      return [key, cell]
    }
    for (const s of shifts.filter((x) => x.shiftDate === date && x.staff.length && !inGrid.has(x.id))) {
      const startAt = s.plannedStartAt ?? s.startAt
      const [key, cell] = cellAt(startAt, s.plannedEndAt, s.name, s.id)
      rowOf.set(s.id, key)
      extras.set(s.id, { shift: s, note: fmtRange(startAt, s.plannedEndAt) })
      cells.set(key, { ...cell, slots: [...cell.slots, { positionId: `${EXTRA}${s.id}`, positionName: '', count: s.staff.length, left: 0, taken: s.staff.map((x) => ({ id: x.id, fullName: x.fullName ?? 'Tài khoản đã xoá', mine: false })) }] })
    }
    for (const r of requests) {
      for (const s of r.shifts.filter((x) => vnDateKey(x.startAt) === date)) {
        const [key, cell] = cellAt(s.startAt, s.endAt, s.name, s.id)
        if (!cell.requests.includes(r)) cells.set(key, { ...cell, requests: [...cell.requests, r] })
      }
    }
    return { date, shifts: [...cells.values()] }
  })
  return { days, extras }
}

type Adding = { date: string; templateId?: string; positionId?: string }
type Removing = { people: Person[]; title: string; text: string; ok: string; fn: () => Promise<unknown> }

function Schedule({ onLogout, onOpenSetup }: { onLogout: () => void; onOpenSetup: () => void }) {
  const [todayKey] = useState(() => vnDateKey(new Date()))
  const [monday, setMonday] = useState(() => mondayOf(todayKey))
  const [adding, setAdding] = useState<Adding | null>(null)
  const [removing, setRemoving] = useState<Removing | null>(null)
  // Lấy lịch tuần trước: máy chủ tạo sẵn ca của tuần này + tuần sau
  const { data, error, reload } = useLoad(
    monday,
    async (s) => {
      const board = await getWeekBoard(monday, s)
      return { board, shifts: await listShifts({ from: vnToIso(monday, '00:00'), to: vnToIso(addDays(monday, 7), '00:00') }, s) }
    },
    onLogout,
  )
  const late = useLoad('lateReviews', getLateReviews, onLogout)
  const doubles = useLoad('doubleReviews', getDoubleRequests, onLogout)
  const swaps = useLoad('swapReviews', getSwapReviews, onLogout)
  const [openId, setOpenId] = useState<string | null>(null) // đơn đang xem; xử lý ở nơi khác thì tự đóng
  const [notice, setNotice] = useState<string | null>(null)
  const refresh = () => {
    reload()
    late.reload()
    doubles.reload()
    swaps.reload()
  }
  useSocketEvent('roster:changed', refresh)
  const requests = toRequests(late.data ?? [], doubles.data ?? [], swaps.data ?? [])
  const grid = data && toCells(data.board, data.shifts, requests)
  const weeksOf = (r: Request) => [...new Set(r.shifts.map((s) => mondayOf(vnDateKey(s.startAt))))]
  const todo = requests.filter((r) => r.todo)
  const here = todo.filter((r) => weeksOf(r).includes(monday)).length
  // Đơn ở tuần khác không thấy trên bảng: báo để bấm sang
  const elsewhere = new Map<string, number>()
  for (const r of todo) if (!weeksOf(r).includes(monday)) elsewhere.set(weeksOf(r)[0], (elsewhere.get(weeksOf(r)[0]) ?? 0) + 1)
  const openLate = late.data?.find((r) => `late:${r.id}` === openId)
  const openDouble = doubles.data?.find((r) => doubleId(r) === openId)
  const openSwap = swaps.data?.find((r) => `swap:${r.id}` === openId)
  const detail = {
    onLogout,
    onClose: () => setOpenId(null),
    onDone: (text: string, keepOpen?: boolean) => {
      setNotice(text)
      if (!keepOpen) setOpenId(null)
      refresh()
    },
  }
  const canAdd = !!data?.board.planned && data.board.summary.slots > 0
  const removeBtn = 'flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-on-surface-variant hover:bg-surface-container-high hover:text-error'
  return (
    <section aria-label="Lịch xếp ca" className="space-y-space-md">
      <div className="flex flex-wrap items-center gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
        <div className="flex items-center gap-space-sm">
        <button type="button" aria-label="Xem tuần trước" onClick={() => setMonday((m) => addDays(m, -7))} className={stepBtn}>
          <Icon name="chevron_left" size={20} />
        </button>
        <span className="min-w-32 text-center text-body-lg font-bold text-on-surface">
          {dayMonth(monday)} – {dayMonth(addDays(monday, 6))}
        </span>
        <button type="button" aria-label="Xem tuần sau" onClick={() => setMonday((m) => addDays(m, 7))} className={stepBtn}>
          <Icon name="chevron_right" size={20} />
        </button>
        </div>
      {todo.length > 0 && (
        <div role="group" aria-label="Đơn cần xử lý" className="flex min-w-60 flex-1 flex-wrap items-center gap-space-sm text-body-sm text-on-surface">
          <span>{here ? <><b>{here} đơn cần xử lý</b> trong tuần này, bấm vào đơn trên lịch để duyệt.</> : 'Tuần này không có đơn cần xử lý.'}</span>
          {[...elsewhere].sort().map(([week, n]) => (
            <button key={week} type="button" onClick={() => setMonday(week)} className="cursor-pointer rounded-full bg-error-container px-3 py-1 text-caption font-semibold text-on-error-container">
              Tuần {dayMonth(week)} – {dayMonth(addDays(week, 6))}: {n} đơn
            </button>
          ))}
        </div>
      )}
        <button type="button" disabled={!canAdd} onClick={() => setAdding({ date: mondayOf(todayKey) === monday ? todayKey : monday })} className={`${primaryBtn} ml-auto`}>
          <Icon name="add" size={18} /> Xếp ca
        </button>
      </div>
      <Banner msg={error ?? late.error ?? doubles.error ?? swaps.error} />
      {notice && (
        <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
          {notice}
        </p>
      )}
      {!data && !error && (
        <p role="status" className="text-body-sm text-on-surface-variant">
          Đang tải lịch…
        </p>
      )}
      {data && grid && (
        <WeekGrid
          label="Lịch xếp ca trong tuần"
          compact
          today={todayKey}
          days={grid.days}
          baseRows={data.board.templates}
          pickLabel="Xếp người vào"
          canPick={(s) => !s.started}
          onPick={(s, slot, date) => setAdding({ date, templateId: s.templateId, positionId: slot.positionId })}
          dayAction={(d) =>
            canAdd && d >= todayKey ? (
              <button type="button" aria-label={`Xếp ca ${weekdayOf(d)} ${dayMonth(d)}`} onClick={() => setAdding({ date: d })} className="mx-auto mt-1 flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-primary hover:bg-surface-container">
                <Icon name="add" size={18} />
              </button>
            ) : null
          }
          shiftFooter={(s, date) =>
            s.requests.length > 0 && (
              <ul aria-label={`Đơn của ${s.name} ${weekdayOf(date).toLowerCase()} ${dayMonth(date)}`} className="mt-1.5 space-y-1.5">
                {s.requests.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      aria-label={`Xem đơn: ${r.who}, ${r.title}`}
                      onClick={() => {
                        setNotice(null)
                        setOpenId(r.id)
                      }}
                      className={`flex w-full cursor-pointer flex-col rounded-lg border-l-4 px-2 py-1.5 text-left hover:opacity-90 ${!r.todo ? 'border-emerald-500 bg-emerald-500/10 text-on-surface' : r.urgent ? 'border-error bg-error-container text-on-error-container' : 'border-tertiary bg-tertiary-fixed text-on-tertiary-fixed-variant'}`}
                    >
                      <span className="text-caption font-bold">{r.title}</span>
                      <span className="flex items-center gap-1 text-body-sm font-semibold">
                        <AvatarStack people={r.people} size={24} />
                        <span className="min-w-0 break-words">{r.who}</span>
                      </span>
                      <span className="text-caption">
                        {r.urgent && r.todo && 'Báo gấp · '}
                        {r.note}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          }
          personFooter={(p, s, slot, date) => {
            const extra = grid.extras.get(slot.positionId.slice(EXTRA.length))
            const name = p.fullName ?? 'nhân viên'
            const when = `${weekdayOf(date).toLowerCase()} ${dayMonth(date)}`
            if (extra) {
              return (
                <span className="flex items-center justify-between gap-1 text-caption text-on-surface-variant">
                  Xếp riêng {extra.note}
                  {extra.shift.status === 'SCHEDULED' && (
                    <button
                      type="button"
                      aria-label={`Hủy ${extra.shift.name} ${dayMonth(date)} của ${name}`}
                      onClick={() => setRemoving({ people: extra.shift.staff, title: 'Hủy ca đã xếp?', ok: 'Hủy ca', text: `${extra.shift.name}, ${when}, ${extra.note} (${extra.shift.staff.map((x) => x.fullName ?? 'Tài khoản đã xoá').join(', ')}). Nhân viên trong ca sẽ không còn thấy ca này trên lịch.`, fn: () => cancelShift(extra.shift.id) })}
                      className={removeBtn}
                    >
                      <Icon name="close" size={16} />
                    </button>
                  )}
                </span>
              )
            }
            if (s.started) return null
            return (
              <button
                type="button"
                aria-label={`Bỏ ${name} khỏi ${s.name} ${when}`}
                onClick={() => setRemoving({ people: [p], title: 'Bỏ người khỏi ca?', ok: 'Bỏ khỏi ca', text: `Bỏ ${name} khỏi ${slot.positionName} – ${s.name} ${when}? Người này sẽ nhận thông báo.`, fn: () => unassignRosterStaff(s.id, p.id) })}
                className={`${removeBtn} self-end`}
              >
                <Icon name="close" size={16} />
              </button>
            )
          }}
        />
      )}
      {data && !canAdd && (
        <p className="flex flex-wrap items-center gap-1 text-caption text-on-surface-variant">
          {!data.board.planned ? (
            'Chỉ xếp ca được cho tuần này và tuần sau.'
          ) : (
            <>
              Chưa nhập số người cần cho từng ca.
              <button type="button" onClick={onOpenSetup} className="cursor-pointer font-semibold text-primary underline">
                Mở Thiết lập ca
              </button>
            </>
          )}
        </p>
      )}
      {openLate && <LateDetail key={openId} r={openLate} {...detail} />}
      {openDouble && <DoubleDetail key={openId} r={openDouble} {...detail} />}
      {openSwap && <SwapDetail key={openId} s={openSwap} {...detail} />}
      {adding && data && (
        <AssignDialog
          start={adding}
          board={data.board}
          onClose={() => setAdding(null)}
          onLogout={onLogout}
          onDone={() => {
            setAdding(null)
            reload()
          }}
        />
      )}
      {removing && (
        <RemoveDialog
          item={removing}
          onClose={() => setRemoving(null)}
          onLogout={onLogout}
          onDone={() => {
            setRemoving(null)
            reload()
          }}
        />
      )}
    </section>
  )
}

/** Gửi 1 thao tác trong hộp thoại: khoá nút, hiện lỗi, hết phiên thì đăng xuất */
function useSubmit(onLogout: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (fn: () => Promise<unknown>, onDone: () => void) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      onDone()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      setError(genericError(err))
      setBusy(false)
    }
  }
  return { busy, error, run }
}

type DialogProps = { onClose: () => void; onDone: () => void; onLogout: () => void }

/** Xếp 1 người vào 1 chỗ trống của ca: chỉ chọn trong các ca của quán, giờ theo Thiết lập ca. */
function AssignDialog({ start, board, onClose, onDone, onLogout }: DialogProps & { start: Adding; board: WeekBoard }) {
  const [date, setDate] = useState(start.date)
  const shiftsOf = (d: string) => board.days.find((x) => x.date === d)?.shifts ?? []
  const open = (d: string, id?: string) => {
    const s = shiftsOf(d).find((x) => x.templateId === id)
    return s && !s.started ? s.slots.filter((sl) => sl.left > 0) : []
  }
  const templates = board.templates ?? []
  const [templateId, setTemplateId] = useState(start.templateId ?? templates.find((t) => open(start.date, t.id).length)?.id ?? templates[0]?.id)
  const [area, setArea] = useState(start.positionId)
  const [userId, setUserId] = useState('')
  const [invalid, setInvalid] = useState<string | undefined>()
  const staff = useLoad('staff', getClockStaff, onLogout)
  const { busy, error, run } = useSubmit(onLogout)
  const target = shiftsOf(date).find((s) => s.templateId === templateId)
  const slots = open(date, templateId)
  const positionId = slots.find((s) => s.positionId === area)?.positionId ?? slots[0]?.positionId
  const inShift = new Set(target?.slots.flatMap((s) => s.taken.map((t) => t.id)))
  // Quản lý không có lịch; người đã có trong ca này thì không chọn lại
  const people = staff.data?.filter((u) => !u.isManager && !inShift.has(u.id))
  const picked = people?.some((u) => u.id === userId) ? userId : ''
  // Người đã có ca trong ngày: máy chủ hỏi lại, bấm "Vẫn xếp ca thứ 2" mới lưu. Đổi ca / người thì hỏi lại từ đầu
  const pickKey = `${target?.id}|${picked}`
  const [doubleKey, setDoubleKey] = useState('')
  const allowDouble = doubleKey === pickKey

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setInvalid(picked ? undefined : 'Chọn nhân viên')
    if (busy || !picked || !target || !positionId) return
    void run(async () => {
      try {
        await assignRosterStaff(target.id, picked, positionId, allowDouble)
      } catch (err) {
        if (err instanceof ApiError && err.details[0]?.reason === 'DOUBLE_SHIFT') setDoubleKey(pickKey)
        throw err
      }
    }, onDone)
  }
  const label = 'block text-body-sm font-medium text-on-surface'
  return (
    <Modal
      title="Xếp ca làm việc"
      icon="calendar_add_on"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy || !positionId} className={primaryBtn}>
            {busy ? 'Đang lưu…' : allowDouble ? 'Vẫn xếp ca thứ 2' : 'Lưu ca'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <label className={label}>
        Ngày
        <select value={date} onChange={(e) => setDate(e.target.value)} className={`mt-1 ${inputCls(false)}`}>
          {board.days.map((d) => (
            <option key={d.date} value={d.date}>
              {weekdayOf(d.date)}, {dayMonth(d.date)}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend className={label}>Ca</legend>
        <div className="mt-1 grid gap-space-sm sm:grid-cols-3">
          {templates.map((t) => (
            <label key={t.id} className={`flex cursor-pointer items-start gap-2 rounded-lg px-space-sm py-2 text-body-sm text-on-surface ${templateId === t.id ? 'bg-primary-container/20 ring-1 ring-primary' : 'bg-surface-container-low'}`}>
              <input type="radio" name="shift" value={t.id} checked={templateId === t.id} onChange={() => setTemplateId(t.id)} className="mt-1" />
              <span>
                <span className="block font-semibold">{t.name}</span>
                <span className="block text-caption text-on-surface-variant">
                  {t.startTime} – {t.endTime ?? 'hết khách'}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {!positionId ? (
        <p role="note" className="rounded-lg bg-surface-container-low px-space-sm py-2 text-body-sm text-on-surface">
          {!target ? 'Ngày này không có ca đã chọn.' : target.started ? 'Ca này đã bắt đầu, không xếp thêm người được.' : 'Ca này đã đủ người. Cần thêm thì tăng số người ở Thiết lập ca.'}
        </p>
      ) : (
        <>
          <label className={label}>
            Khu vực
            <select value={positionId} onChange={(e) => setArea(e.target.value)} className={`mt-1 ${inputCls(false)}`}>
              {slots.map((s) => (
                <option key={s.positionId} value={s.positionId}>
                  {s.positionName} (thiếu {s.left})
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend className={label}>Nhân viên</legend>
            <Banner msg={staff.error} />
            {staff.loading && <p className="text-caption text-on-surface-variant">Đang tải danh sách…</p>}
            {people?.length === 0 && <p className="text-caption text-on-surface-variant">Không còn nhân viên nào để xếp.</p>}
            <div className="mt-1 max-h-48 space-y-1 overflow-y-auto">
              {people?.map((u) => (
                <label key={u.id} className="flex cursor-pointer items-center gap-space-sm rounded-lg bg-surface-container-low px-space-sm py-2 text-body-sm text-on-surface">
                  <input type="radio" name="staff" checked={picked === u.id} onChange={() => setUserId(u.id)} />
                  <Avatar id={u.id} name={u.fullName} size={28} />
                  {u.fullName}
                  {u.position && <span className="text-caption text-on-surface-variant">{u.position}</span>}
                </label>
              ))}
            </div>
            <FieldError id="shift-staff-err" msg={picked ? undefined : invalid} />
          </fieldset>
        </>
      )}
    </Modal>
  )
}

function RemoveDialog({ item, onClose, onDone, onLogout }: DialogProps & { item: Removing }) {
  const { busy, error, run } = useSubmit(onLogout)
  return (
    <Modal
      title={item.title}
      people={item.people}
      icon="delete"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy) void run(item.fn, onDone)
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Giữ lại" />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error disabled:opacity-60">
            {busy ? 'Đang lưu…' : item.ok}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface">{item.text}</p>
    </Modal>
  )
}

// ---------------- Bảng công ----------------

function DayAttendance({ onLogout }: { onLogout: () => void }) {
  const [date, setDate] = useState(() => vnDateKey(new Date()))
  const { data, error, reload } = useLoad(date, (s) => getDayBoard(date, s), onLogout)
  // Có người vừa chấm công → tải lại
  useSocketEvent('attendance:changed', reload)
  const [ending, setEnding] = useState<DayRow | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const s = data?.summary
  return (
    <section aria-label="Bảng công theo ngày" className="space-y-space-md">
      <div className="flex flex-wrap items-center gap-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
        <button type="button" aria-label="Xem ngày trước" onClick={() => setDate((d) => addDays(d, -1))} className={stepBtn}>
          <Icon name="chevron_left" size={20} />
        </button>
        <input type="date" aria-label="Ngày xem bảng công" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className={`${inputCls()} max-w-44`} />
        <button type="button" aria-label="Xem ngày sau" onClick={() => setDate((d) => addDays(d, 1))} className={stepBtn}>
          <Icon name="chevron_right" size={20} />
        </button>
        {s && (
          <p aria-label="Tổng hợp ngày" className="min-w-60 flex-1 text-body-sm text-on-surface">
            Đang làm {s.working} · Đã tan ca {s.closed} · Đi trễ {s.late} · Chưa vào hoặc vắng {s.notIn} · Quên tan ca {s.missingOut}
            {s.review > 0 && ` · Cần xem lại ${s.review}`}
          </p>
        )}
        <button type="button" onClick={reload} className="ml-auto flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-3 py-2 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high">
          <Icon name="refresh" size={18} /> Làm mới
        </button>
      </div>
      <Banner msg={error} />
      {notice && (
        <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
          {notice}
        </p>
      )}
      {!data && !error && (
        <p role="status" className="text-body-sm text-on-surface-variant">
          Đang tải bảng công…
        </p>
      )}
      {data && data.rows.length === 0 && <p className="rounded-2xl bg-surface-container-lowest p-space-lg text-center text-body-sm text-on-surface-variant">Ngày này chưa có ca nào được xếp và chưa có ai chấm công.</p>}
      {data && data.rows.length > 0 && (
        <div className="overflow-x-auto rounded-2xl bg-surface-container-lowest shadow-sm">
          <table className="w-full min-w-[760px] text-left text-body-sm">
            <thead className="text-caption text-on-surface-variant">
              <tr>
                {['Nhân viên', 'Ca', 'Vào ca', 'Tan ca', 'Giờ làm', 'Trạng thái'].map((h) => (
                  <th key={h} scope="col" className="px-space-md py-space-sm font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={`${r.staff.id}-${r.checkInAt ?? r.plannedStartAt}`} className="border-t border-surface-container text-on-surface">
                  <td className="px-space-md py-space-sm">
                    <div className="flex items-center gap-space-sm">
                      <Avatar id={r.staff.id} name={r.staff.fullName} />
                      <div>
                        <p className="font-semibold">{r.staff.fullName ?? 'Tài khoản đã xoá'}</p>
                        <p className="text-caption text-on-surface-variant">{[r.staff.employeeCode, r.staff.position].filter(Boolean).join(' · ')}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-space-md py-space-sm">
                    {r.shiftName && <p>{[r.shiftName, r.area].filter(Boolean).join(' · ')}</p>}
                    <p className="text-caption text-on-surface-variant">{fmtRange(r.plannedStartAt, r.plannedEndAt)}</p>
                    <ReliefNote r={r} />
                  </td>
                  <td className="px-space-md py-space-sm">
                    {r.checkInAt ? fmtTime(r.checkInAt) : '–'}
                    {r.lateMinutes > 0 && <p className="text-caption text-on-tertiary-fixed-variant">Trễ {r.lateMinutes} phút</p>}
                    {!!r.excusedLateMinutes && <p className="text-caption text-on-surface-variant">Trễ có phép {r.excusedLateMinutes} phút</p>}
                    {r.lateUntil && <p className="text-caption text-on-surface-variant">Xin đến {fmtTime(r.lateUntil)}</p>}
                  </td>
                  <td className="px-space-md py-space-sm">
                    {r.checkOutAt ? fmtTime(r.checkOutAt) : '–'}
                    {r.earlyMinutes > 0 && <p className="text-caption text-on-tertiary-fixed-variant">Sớm {r.earlyMinutes} phút</p>}
                  </td>
                  <td className="px-space-md py-space-sm">{r.workedMinutes ? fmtDuration(r.workedMinutes) : '–'}</td>
                  <td className="px-space-md py-space-sm">
                    <span className={`rounded-full px-2 py-0.5 text-caption font-semibold whitespace-nowrap ${DAY_STATUS[r.status].cls}`}>{DAY_STATUS[r.status].label}</span>
                    {(r.flags ?? []).map((f) => (
                      <p key={f} className="mt-1 text-caption whitespace-nowrap text-on-tertiary-fixed-variant">
                        {f === 'OVERTIME_PENDING' ? `Tăng ca ${fmtOvertime(r.overtimeMinutes)} chờ duyệt` : f === 'WALKOUT' && r.walkout ? `Bỏ ca · ${penaltyLabel(r.walkout.penalty)}` : FLAG_LABEL[f]}
                      </p>
                    ))}
                    {r.canEnd && (
                      <button type="button" aria-label={`Cho ${r.staff.fullName ?? 'nhân viên'} ra ca`} onClick={() => { setNotice(null); setEnding(r) }} className="mt-1 block cursor-pointer text-caption font-semibold whitespace-nowrap text-error underline">
                        {r.status === 'WORKING' ? 'Cho ra ca' : 'Ghi bỏ ca'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ending && (
        <WalkoutDialog
          row={ending}
          onLogout={onLogout}
          onClose={() => setEnding(null)}
          onDone={(text) => {
            setEnding(null)
            setNotice(text)
            reload()
          }}
        />
      )}
    </section>
  )
}

// ---------------- Điện thoại chấm công ----------------

// Mỗi nhân viên chỉ chấm công trên 1 máy. Đổi điện thoại / xoá dữ liệu trình duyệt → "Đổi máy" để lần chấm sau gắn máy mới.
// Không tự đổi máy của mình (máy chủ chặn): quản lý nhờ chủ quán.
function Devices({ meId, onLogout }: { meId?: string; onLogout: () => void }) {
  const { data, error, reload } = useLoad('clockStaff', getClockStaff, onLogout)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null)

  async function reset(u: ClockStaff) {
    setBusy(u.id)
    setMsg(null)
    try {
      await resetAttendanceDevice(u.id)
      setMsg({ text: `Đã bỏ máy cũ của ${u.fullName ?? 'nhân viên'}. Lần chấm công tiếp theo sẽ gắn máy mới.` })
      reload()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      setMsg({ text: genericError(err), bad: true })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section aria-label="Điện thoại chấm công" className="space-y-space-md">
      <p className="on-photo text-body-sm text-on-surface-variant">Mỗi nhân viên chỉ chấm công trên 1 điện thoại, mỗi điện thoại chỉ thuộc 1 nhân viên. Chấm bằng máy khác sẽ bị chặn và bạn nhận được thông báo. Nhân viên đổi điện thoại hoặc cài lại ứng dụng thì bấm "Đổi máy" để lần chấm sau gắn máy mới.</p>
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
      {data && data.length === 0 && <p className="rounded-2xl bg-surface-container-lowest p-space-lg text-center text-body-sm text-on-surface-variant">Quán chưa có tài khoản nhân viên nào.</p>}
      {data && data.length > 0 && (
        <ul className="divide-y divide-surface-container rounded-2xl bg-surface-container-lowest shadow-sm">
          {data.map((u) => (
            <li key={u.id} aria-label={u.fullName ?? 'Nhân viên'} className="flex flex-wrap items-center justify-between gap-space-sm px-space-md py-space-sm">
              <Avatar id={u.id} name={u.fullName} size={40} />
              <div className="min-w-0 flex-1">
                <p className="text-body-sm font-semibold text-on-surface">
                  {u.fullName ?? 'Nhân viên'}
                  {u.isManager && <span className="ml-2 rounded-full bg-primary-container/20 px-2 py-0.5 text-caption text-primary">Quản lý</span>}
                </p>
                <p className="text-caption text-on-surface-variant">
                  {u.device ? `${u.device.label ?? 'Thiết bị'}${u.device.boundAt ? ` · gắn từ ${fmtDayMonth(u.device.boundAt)}` : ''}` : 'Chưa gắn máy'}
                </p>
              </div>
              {u.id === meId ? (
                <span className="text-caption text-on-surface-variant">Máy của bạn: nhờ chủ quán đổi</span>
              ) : (
                u.device && (
                  <button
                    type="button"
                    disabled={busy === u.id}
                    onClick={() => void reset(u)}
                    aria-label={`Đổi máy chấm công của ${u.fullName ?? 'nhân viên'}`}
                    className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-primary hover:bg-surface-container-high disabled:cursor-wait disabled:opacity-60"
                  >
                    {busy === u.id ? 'Đang đổi…' : 'Đổi máy'}
                  </button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const fmtDayMonth = (iso: string) => dayMonth(vnDateKey(iso))

// ---------------- Wi-Fi của quán ----------------

// Lưu mạng Internet cố định của quán: điện thoại nhân viên phải dùng 1 mạng đã lưu mới chấm công được; chưa lưu mạng nào thì
// chưa ai chấm được. Trang web không đọc được tên Wi-Fi → "lưu" = lưu địa chỉ Internet máy này đang dùng,
// nên phải bấm khi máy đang nối Wi-Fi của quán. Nhà mạng đổi địa chỉ (khởi động lại modem) → lưu lại.
function WifiSettings({ onLogout }: { onLogout: () => void }) {
  const { data: loaded, error } = useLoad('storeWifi', getStoreWifi, onLogout)
  const [fresh, setFresh] = useState<StoreWifiList | null>(null) // kết quả mới nhất sau khi lưu / xoá
  const data = fresh ?? loaded
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState<string | null>(null) // 'add' | id đang xoá
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null)
  const [confirm, setConfirm] = useState<StoreWifi | null>(null)

  async function run(key: string, fn: () => Promise<StoreWifiList>, ok: string) {
    setBusy(key)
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
    } finally {
      setBusy(null)
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault()
    const name = label.trim()
    if (!name) {
      setMsg({ text: 'Vui lòng nhập tên Wi-Fi, ví dụ "Wi-Fi tầng 1".', bad: true })
      return
    }
    if (await run('add', () => addStoreWifi(name), `Đã lưu "${name}". Nhân viên nối Wi-Fi này là chấm công được.`)) setLabel('')
  }
  async function remove(w: StoreWifi) {
    setConfirm(null)
    await run(w.id, () => removeStoreWifi(w.id), `Đã xoá "${w.label}".`)
  }

  const items = data?.items ?? []
  const full = !!data && items.length >= data.max
  return (
    <section aria-label="Wi-Fi của quán" className="space-y-space-md">
      <p className="on-photo text-body-sm text-on-surface-variant">
        Nhân viên phải nối Wi-Fi đã lưu ở đây mới vào ca, tan ca được. Chưa lưu Wi-Fi nào thì chưa ai chấm công được.
      </p>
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
          <div aria-label="Mạng máy này đang dùng" className={`flex items-start gap-space-sm rounded-2xl p-space-md text-body-sm ${data.current.saved ? 'bg-emerald-500/15 text-on-surface' : 'bg-surface-container-lowest text-on-surface shadow-sm'}`}>
            <Icon name={data.current.saved ? 'wifi' : 'wifi_find'} size={20} />
            <div>
              <p className="font-semibold">
                {data.current.saved
                  ? `Máy này đang dùng Wi-Fi đã lưu "${items.find((w) => w.isCurrent)?.label ?? ''}"`
                  : `Máy này đang dùng mạng ${data.current.network ?? 'không xác định'} (chưa lưu)`}
              </p>
              {!data.current.saved && (
                <p className="mt-0.5 text-caption text-on-surface-variant">Chỉ lưu khi máy đang nối Wi-Fi của quán. Đang dùng 4G hoặc mạng ở nhà thì đừng lưu.</p>
              )}
            </div>
          </div>

          {!data.current.saved && !full && (
            <form onSubmit={add} className="flex flex-wrap items-end gap-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
              <div className="flex min-w-[220px] flex-1 flex-col gap-space-xs">
                <label htmlFor="wifi-label" className="text-body-sm font-semibold text-on-surface">
                  Tên Wi-Fi
                </label>
                <input id="wifi-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} placeholder="VD: Wi-Fi tầng 1" className={inputCls()} />
              </div>
              <button type="submit" disabled={busy === 'add'} className={primaryBtn}>
                <Icon name="add" size={18} /> {busy === 'add' ? 'Đang lưu…' : 'Lưu mạng đang dùng làm Wi-Fi quán'}
              </button>
            </form>
          )}
          {full && !data.current.saved && <p className="text-body-sm text-on-surface-variant">Đã lưu đủ {data.max} mạng. Xoá bớt mạng không dùng nữa để lưu mạng mới.</p>}

          {items.length === 0 ? (
            <p className="rounded-2xl bg-surface-container-lowest p-space-lg text-center text-body-sm text-on-surface-variant">Chưa lưu Wi-Fi nào. Nhân viên chưa chấm công được.</p>
          ) : (
            <ul aria-label="Wi-Fi đã lưu" className="divide-y divide-surface-container rounded-2xl bg-surface-container-lowest shadow-sm">
              {items.map((w) => (
                <li key={w.id} aria-label={w.label} className="flex flex-wrap items-center justify-between gap-space-sm px-space-md py-space-sm">
                  <div>
                    <p className="text-body-sm font-semibold text-on-surface">
                      {w.label}
                      {w.isCurrent && <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-caption text-on-surface">Máy này đang dùng</span>}
                    </p>
                    <p className="text-caption text-on-surface-variant">
                      Mạng {w.network} · lưu ngày {fmtDayMonth(w.addedAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy === w.id}
                    onClick={() => setConfirm(w)}
                    aria-label={`Xoá Wi-Fi ${w.label}`}
                    className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-error hover:bg-surface-container-high disabled:cursor-wait disabled:opacity-60"
                  >
                    {busy === w.id ? 'Đang xoá…' : 'Xoá'}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="on-photo flex items-start gap-space-xs text-caption text-on-surface-variant">
            <Icon name="info" size={16} /> Nhà mạng có thể đổi địa chỉ Internet của quán khi khởi động lại modem. Khi đó nhân viên chấm công sẽ báo chưa dùng Wi-Fi của quán:
            ra quán, nối Wi-Fi rồi lưu lại mạng mới (có thể xoá mạng cũ). Muốn không phải lưu lại, hãy đăng ký IP tĩnh với nhà mạng.
          </p>
        </>
      )}
      {confirm && (
        <Modal
          title="Xoá Wi-Fi của quán?"
          icon="wifi_off"
          iconCls="bg-error-container text-on-error-container"
          onClose={() => setConfirm(null)}
          onSubmit={(e) => {
            e.preventDefault()
            void remove(confirm)
          }}
          footer={
            <>
              <CancelBtn onClose={() => setConfirm(null)} label="Giữ lại" />
              <button type="submit" className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error">
                Xoá
              </button>
            </>
          }
        >
          <p className="text-body-sm text-on-surface">
            Xoá "{confirm.label}"? Nhân viên dùng mạng này sẽ không chấm công được nữa.
            {items.length === 1 && ' Đây là mạng cuối cùng: sau khi xoá, không ai chấm công được cho tới khi bạn lưu lại Wi-Fi.'}
          </p>
        </Modal>
      )}
    </section>
  )
}
