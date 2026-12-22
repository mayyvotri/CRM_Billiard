import { useState } from 'react'
import { getClockStaff } from '../../api/attendance'
import type { ClockStaff } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { assignRosterStaff, getWeekBoard, publishRosterWeek, unassignRosterStaff } from '../../api/roster'
import type { SignupSlot, WeekBoard, WeekShift } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { fmtTime } from '../customer/format'
import { addDays, dayMonth, fmtDuration, weekdayOf } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, Modal } from './adminUi'
import { genericError } from './adminUiUtils'

// Màn "Xếp lịch tuần" (lịch tuần – Đợt 4, 23/12/2026): chủ quán + quản lý (shift.manage).
// - Mặc định tuần sau: thứ 7 nhân viên tự đăng ký, chủ nhật quản lý xếp người vào chỗ còn trống, bỏ / đổi người, rồi "Chốt lịch tuần"
//   (báo cho mọi người có ca). Xem / sửa được cả tuần đang làm (thay người nghỉ) tới trước giờ bắt đầu ca.
// - Máy chủ kiểm tra lại mọi luật (còn chỗ, trùng giờ…); màn này chỉ gợi ý trước (vd làm mờ người trùng giờ).

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; canManageShifts?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}
type Pick = { shift: WeekShift; slot: SignupSlot; date: string }
type Remove = { shift: WeekShift; person: SignupSlot['taken'][number]; positionName: string; date: string }

const card = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const primaryBtn = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60'
const stepBtn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'
const HOUR = 3_600_000
const endMs = (s: WeekShift) => (s.endAt ? Date.parse(s.endAt) : Date.parse(s.startAt) + 8 * HOUR) // tới hết khách: coi như 8 tiếng
const shiftTime = (s: WeekShift) => `${fmtTime(s.startAt)} – ${s.untilClose ? 'hết khách' : s.endAt ? fmtTime(s.endAt) : ''}`
const STATUS_TEXT: Record<WeekBoard['signupStatus'], string> = {
  NOT_OPEN: 'Chưa mở đăng ký (mở vào thứ 7)',
  OPEN: 'Nhân viên đang đăng ký (hết hôm nay)',
  CLOSED: 'Đã khoá đăng ký: xếp người vào chỗ còn trống',
  STARTED: 'Tuần đang làm: chỉ đổi được ca chưa bắt đầu',
}

export default function RosterWeek({ user, onLogout, onNavigate }: Props) {
  const [week, setWeek] = useState<string | undefined>(undefined) // undefined = tuần sau (máy chủ quyết định)
  const board = useLoad(`rosterWeek-${week ?? 'next'}`, (s) => getWeekBoard(week, s), onLogout)
  const staff = useLoad('clockStaff', getClockStaff, onLogout)
  const [fresh, setFresh] = useState<WeekBoard | null>(null)
  const data = fresh && fresh.weekStart === (week ?? board.data?.weekStart) ? fresh : board.data
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null)
  const [pick, setPick] = useState<Pick | null>(null)
  const [remove, setRemove] = useState<Remove | null>(null)
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [busy, setBusy] = useState(false)
  useSocketEvent('roster:changed', () => {
    setFresh(null)
    board.reload()
  })

  async function run(fn: () => Promise<WeekBoard>, ok: (b: WeekBoard) => string) {
    setBusy(true)
    setMsg(null)
    try {
      const b = await fn()
      setFresh(b)
      setMsg({ text: ok(b) })
      return true
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return false
      }
      setMsg({ text: genericError(err), bad: true })
      setFresh(null)
      board.reload()
      return false
    } finally {
      setBusy(false)
    }
  }
  const go = (n: number) => {
    if (!data) return
    setFresh(null)
    setMsg(null)
    setWeek(addDays(data.weekStart, n * 7))
  }

  const label = (s: WeekShift, date: string) => `${s.name} ${weekdayOf(date).toLowerCase()} ${dayMonth(date)}`
  return (
    <AdminLayout page="rosterWeek" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div className="flex flex-wrap items-end justify-between gap-space-md">
          <div>
            <h1 className="text-headline-lg tracking-tight text-on-surface">Xếp lịch tuần</h1>
            <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">
              Thứ 7 nhân viên tự đăng ký, chủ nhật xếp người vào chỗ còn trống rồi bấm "Chốt lịch tuần" để báo cho mọi người. Mỗi lần xếp hoặc bỏ ai, người đó nhận thông báo.
            </p>
          </div>
          <button type="button" onClick={() => onNavigate('rosterSetup')} className="flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-4 py-2 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high">
            <Icon name="tune" size={18} /> Thiết lập ca
          </button>
        </div>

        {data && (
          <div className="flex flex-wrap items-center gap-space-sm">
            <button type="button" aria-label="Tuần trước" onClick={() => go(-1)} className={stepBtn}>
              <Icon name="chevron_left" size={20} />
            </button>
            <p className="min-w-40 text-center text-body-lg font-bold text-on-surface">
              {dayMonth(data.weekStart)} – {dayMonth(data.weekEnd)}
            </p>
            <button type="button" aria-label="Tuần sau" onClick={() => go(1)} className={stepBtn}>
              <Icon name="chevron_right" size={20} />
            </button>
            <span className="rounded-full bg-surface-container px-3 py-1 text-caption font-semibold text-on-surface">{STATUS_TEXT[data.signupStatus]}</span>
          </div>
        )}
        <Banner msg={board.error} />
        {msg && (
          <p role={msg.bad ? 'alert' : 'status'} className={`rounded-xl px-space-md py-2 text-body-sm ${msg.bad ? 'bg-error-container/60 text-on-error-container' : 'bg-emerald-500/15 text-on-surface'}`}>
            {msg.text}
          </p>
        )}
        {!data && !board.error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}

        {data && (
          <section aria-label="Tổng hợp tuần" className={`${card} flex flex-wrap items-center justify-between gap-space-md`}>
            <div className="space-y-1">
              <p className={`text-body-lg font-bold ${data.summary.missing ? 'text-error' : 'text-on-surface'}`}>
                {data.summary.slots === 0 ? 'Tuần này chưa có ca nào' : data.summary.missing ? `Còn ${data.summary.missing} chỗ trống` : 'Đã đủ người mọi ca'}
              </p>
              <p className="text-caption text-on-surface-variant">
                {data.summary.filled}/{data.summary.slots} chỗ đã có người
                {data.published && ` · Đã chốt lúc ${fmtTime(data.published.at)} ${dayMonth(data.published.at.slice(0, 10))}${data.published.by ? ` bởi ${data.published.by}` : ''}`}
              </p>
            </div>
            {data.signupStatus !== 'STARTED' && data.summary.slots > 0 && (
              <button type="button" disabled={busy} onClick={() => setConfirmPublish(true)} className={primaryBtn}>
                <Icon name="send" size={18} /> {data.published ? 'Chốt lại và báo cập nhật' : 'Chốt lịch tuần'}
              </button>
            )}
          </section>
        )}

        {data && data.summary.slots === 0 && (
          <p className={`${card} text-center text-body-sm text-on-surface-variant`}>
            {data.signupStatus === 'NOT_OPEN' || data.signupStatus === 'STARTED'
              ? 'Tuần này không có lịch tạo từ ca mẫu.'
              : 'Chưa có ca nào cần người. Vào Thiết lập ca để nhập số người cho từng ca.'}
          </p>
        )}

        {data && data.summary.slots > 0 && (
          <div className="grid grid-cols-1 gap-space-md xl:grid-cols-2">
            {data.days
              .filter((d) => d.shifts.length)
              .map((d) => (
                <section key={d.date} aria-label={`${weekdayOf(d.date)} ${dayMonth(d.date)}`} className={`${card} space-y-space-sm`}>
                  <h2 className="text-body-lg font-bold text-on-surface">
                    {weekdayOf(d.date)} · {dayMonth(d.date)}
                  </h2>
                  {d.shifts.map((s) => (
                    <div key={s.id} className="rounded-xl bg-surface-container p-space-sm">
                      <p className="text-body-sm font-semibold text-on-surface">
                        {s.name} <span className="font-normal text-on-surface-variant">{shiftTime(s)}</span>
                        {s.started && <span className="ml-2 text-caption text-on-surface-variant">(đã bắt đầu)</span>}
                      </p>
                      <ul className="mt-space-xs space-y-space-xs">
                        {s.slots.map((sl) => (
                          <li key={sl.positionId} aria-label={`${s.name} – ${sl.positionName}`} className="space-y-1">
                            <p className={`text-caption font-semibold ${sl.left ? 'text-error' : 'text-on-surface-variant'}`}>
                              {sl.positionName} · {sl.count - sl.left}/{sl.count}
                              {sl.left > 0 && ` (thiếu ${sl.left})`}
                            </p>
                            <div className="flex flex-wrap gap-space-xs">
                              {sl.taken.map((t) => (
                                <span key={t.id} className="flex items-center gap-1 rounded-full bg-surface-container-lowest py-0.5 pr-1 pl-2.5 text-caption text-on-surface">
                                  {t.fullName ?? 'Nhân viên'}
                                  <span className="text-on-surface-variant">· {t.source === 'MANAGER' ? 'quản lý xếp' : 'tự đăng ký'}</span>
                                  {!s.started && (
                                    <button
                                      type="button"
                                      aria-label={`Bỏ ${t.fullName ?? 'nhân viên'} khỏi ${label(s, d.date)}`}
                                      onClick={() => setRemove({ shift: s, person: t, positionName: sl.positionName, date: d.date })}
                                      className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-on-surface-variant hover:bg-surface-container-high hover:text-error"
                                    >
                                      <Icon name="close" size={14} />
                                    </button>
                                  )}
                                </span>
                              ))}
                              {!s.started && sl.left > 0 && (
                                <button
                                  type="button"
                                  onClick={() => setPick({ shift: s, slot: sl, date: d.date })}
                                  aria-label={`Xếp người vào ${sl.positionName} – ${label(s, d.date)}`}
                                  className="flex cursor-pointer items-center gap-1 rounded-full border border-dashed border-error/60 px-2.5 py-0.5 text-caption font-semibold text-error hover:bg-error-container/30"
                                >
                                  <Icon name="person_add" size={14} /> Xếp người
                                </button>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>
              ))}
          </div>
        )}
      </div>

      {pick && data && (
        <PickStaff
          pick={pick}
          board={data}
          staff={staff.data ?? []}
          loading={!staff.data && !staff.error}
          busy={busy}
          onClose={() => setPick(null)}
          onPick={async (u) => {
            const ok = await run(() => assignRosterStaff(pick.shift.id, u.id, pick.slot.positionId), () => `Đã xếp ${u.fullName ?? 'nhân viên'} vào ${pick.slot.positionName} – ${label(pick.shift, pick.date)}.`)
            if (ok) setPick(null)
          }}
        />
      )}
      {remove && (
        <Modal
          title="Bỏ người khỏi ca?"
          icon="person_remove"
          iconCls="bg-error-container text-on-error-container"
          onClose={() => setRemove(null)}
          onSubmit={(e) => {
            e.preventDefault()
            const r = remove
            setRemove(null)
            void run(() => unassignRosterStaff(r.shift.id, r.person.id), () => `Đã bỏ ${r.person.fullName ?? 'nhân viên'} khỏi ${label(r.shift, r.date)}.`)
          }}
          footer={
            <>
              <CancelBtn onClose={() => setRemove(null)} label="Giữ lại" />
              <button type="submit" className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error">
                Bỏ khỏi ca
              </button>
            </>
          }
        >
          <p className="text-body-sm text-on-surface">
            Bỏ {remove.person.fullName ?? 'nhân viên'} khỏi {remove.positionName} – {label(remove.shift, remove.date)} ({shiftTime(remove.shift)})? Người này sẽ nhận thông báo.
          </p>
        </Modal>
      )}
      {confirmPublish && data && (
        <Modal
          title={data.published ? 'Chốt lại lịch tuần?' : 'Chốt lịch tuần?'}
          icon="send"
          iconCls="bg-primary-container text-on-primary"
          onClose={() => setConfirmPublish(false)}
          onSubmit={(e) => {
            e.preventDefault()
            setConfirmPublish(false)
            void run(() => publishRosterWeek(data.weekStart), (b) => `Đã chốt lịch tuần ${dayMonth(b.weekStart)} – ${dayMonth(b.weekEnd)}, đã báo cho ${b.notified ?? 0} nhân viên.`)
          }}
          footer={
            <>
              <CancelBtn onClose={() => setConfirmPublish(false)} />
              <button type="submit" className={primaryBtn}>
                Chốt và báo cho nhân viên
              </button>
            </>
          }
        >
          {data.summary.missing > 0 && (
            <p role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              Còn {data.summary.missing} chỗ trống chưa có người. Vẫn chốt được, xếp thêm sau thì người được xếp sẽ nhận thông báo.
            </p>
          )}
          <p className="text-body-sm text-on-surface">
            Mỗi nhân viên có ca trong tuần {dayMonth(data.weekStart)} – {dayMonth(data.weekEnd)} sẽ nhận thông báo kèm lịch của mình. Lịch vẫn sửa được sau khi chốt.
          </p>
        </Modal>
      )}
    </AdminLayout>
  )
}

function PickStaff({ pick, board, staff, loading, busy, onClose, onPick }: { pick: Pick; board: WeekBoard; staff: ClockStaff[]; loading: boolean; busy: boolean; onClose: () => void; onPick: (u: ClockStaff) => void }) {
  // Ca của từng người trong tuần (để gợi ý trùng giờ, số ca)
  const all = board.days.flatMap((d) => d.shifts.map((s) => ({ s, date: d.date })))
  const shiftsOf = (id: string) => all.filter(({ s }) => s.slots.some((sl) => sl.taken.some((t) => t.id === id)))
  const target = pick.shift
  const rows = staff
    .filter((u) => !target.slots.some((sl) => sl.taken.some((t) => t.id === u.id)))
    .map((u) => {
      const mine = shiftsOf(u.id)
      const clash = mine.find(({ s }) => Date.parse(s.startAt) < endMs(target) && Date.parse(target.startAt) < endMs(s))
      const minutes = mine.filter(({ s }) => s.endAt).reduce((m, { s }) => m + Math.round((endMs(s) - Date.parse(s.startAt)) / 60000), 0)
      return { u, count: mine.length, minutes, clash }
    })
    .sort((a, b) => Number(!!a.clash) - Number(!!b.clash) || a.count - b.count)
  return (
    <Modal
      title="Xếp người vào ca"
      subtitle={`${pick.slot.positionName} – ${target.name} ${weekdayOf(pick.date).toLowerCase()} ${dayMonth(pick.date)} (${shiftTime(target)})`}
      icon="person_add"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => e.preventDefault()}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      {loading && <p className="text-body-sm text-on-surface-variant">Đang tải nhân viên…</p>}
      {!loading && rows.length === 0 && <p className="text-body-sm text-on-surface-variant">Không còn nhân viên nào để xếp.</p>}
      <ul aria-label="Chọn nhân viên" className="max-h-80 divide-y divide-surface-container overflow-y-auto">
        {rows.map(({ u, count, minutes, clash }) => (
          <li key={u.id} className="flex items-center justify-between gap-space-sm py-space-xs">
            <div className="min-w-0">
              <p className="truncate text-body-sm font-semibold text-on-surface">{u.fullName ?? 'Nhân viên'}</p>
              <p className="text-caption text-on-surface-variant">
                {clash ? `Trùng giờ: ${clash.s.name} ${weekdayOf(clash.date).toLowerCase()}` : count ? `Đã có ${count} ca tuần này${minutes ? ` · ${fmtDuration(minutes)}` : ''}` : 'Chưa có ca tuần này'}
              </p>
            </div>
            <button type="button" disabled={busy || !!clash} onClick={() => onPick(u)} aria-label={`Chọn ${u.fullName ?? 'nhân viên'}`} className={primaryBtn}>
              Chọn
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
