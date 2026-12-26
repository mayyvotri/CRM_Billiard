import { useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { cancelShiftSignup, getSignup, signUpShift } from '../../api/roster'
import type { SignupShift, SignupSlot, SignupWeek } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner, CancelBtn, Modal } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import StaffLayout from './StaffLayout'
import WeekGrid, { ChangeCountdown } from './WeekGrid'
import { addDays, dayMonth, fmtDuration, fmtRange, weekdayOf } from './workFormat'

// Màn "Đăng ký lịch" (lịch tuần – Đợt 3, 23/12/2026): thứ 2 – thứ 7 nhân viên chọn chỗ (ca + vị trí) cho tuần sau.
// Bảng tuần (WeekGrid): bấm ô + → xác nhận làm ca → có lịch luôn, ai trước được trước. Có 10 phút để huỷ, sau đó giữ nguyên.
// Chủ nhật khoá, quản lý xếp chỗ còn trống.
// Người khác đăng ký / huỷ → máy chủ gửi "roster:changed" → tải lại để thấy số chỗ còn lại mới nhất.

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const vnDay = (iso: string) => new Date(new Date(iso).getTime() + 7 * 3_600_000).toISOString().slice(0, 10)

export default function ShiftSignup({ user, onLogout, onNavigate }: Props) {
  const { data: loaded, error, reload } = useLoad('shiftSignup', getSignup, onLogout)
  const [fresh, setFresh] = useState<SignupWeek | null>(null)
  const data = fresh ?? loaded
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState<{ shift: SignupShift; slot: SignupSlot; date: string } | null>(null) // ô + vừa bấm, chờ xác nhận
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null)
  // Người khác vừa đăng ký / huỷ → tải lại (bỏ kết quả cũ của mình để lấy số chỗ mới nhất)
  useSocketEvent('roster:changed', () => {
    setFresh(null)
    reload()
  })

  async function act(fn: () => Promise<SignupWeek>, ok: string) {
    setBusy(true)
    setMsg(null)
    try {
      setFresh(await fn())
      setMsg({ text: ok })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      setMsg({ text: genericError(err), bad: true })
      // Chỗ vừa hết / đã khoá → tải lại để thấy tình trạng mới
      setFresh(null)
      reload()
    } finally {
      setBusy(false)
    }
  }

  const empty = !!data && data.days.every((d) => d.shifts.length === 0)
  const label = (s: SignupShift, date: string) => `${s.name} ${weekdayOf(date).toLowerCase()} ${dayMonth(date)}`
  return (
    <StaffLayout page="shiftSignup" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div>
          <h1 className="text-headline-lg tracking-tight text-on-surface">Đăng ký lịch tuần sau</h1>
          {data && (
            <p className="mt-1 text-body-sm text-on-surface-variant">
              Tuần {dayMonth(data.weekStart)} – {dayMonth(data.weekEnd)}. Bấm ô có dấu + để nhận ca, ai đăng ký trước được trước.
            </p>
          )}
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
        {data && <StatusNote data={data} />}
        {data && data.status !== 'NOT_OPEN' && (
          <>
            <p aria-label="Lịch đã đăng ký" className="text-body-sm text-on-surface">
              Bạn đã đăng ký <b>{data.mine.count}</b> ca
              {data.mine.minutes > 0 && ` · ${fmtDuration(data.mine.minutes)}`}
              {data.mine.untilCloseCount > 0 && ` (+ ${data.mine.untilCloseCount} ca tới hết khách)`}
            </p>
            {empty && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-tertiary-fixed px-space-md py-2.5 text-body-sm text-on-tertiary-fixed-variant">
                <p>Quán chưa nhập số người cần cho từng ca nên chưa có ô + để đăng ký.{user.canManageShifts ? '' : ' Hãy báo quản lý vào "Thiết lập ca".'}</p>
                {user.canManageShifts && (
                  <button type="button" onClick={() => onNavigate('rosterSetup')} className="cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 font-semibold text-on-primary hover:bg-primary">
                    Mở Thiết lập ca
                  </button>
                )}
              </div>
            )}
            <WeekGrid
              label="Bảng đăng ký lịch tuần sau"
              days={data.days}
              baseRows={empty ? data.templates : undefined}
              pickLabel="Đăng ký"
              canPick={(s) => data.status === 'OPEN' && !s.myPositionId && !busy}
              onPick={(shift, slot, date) => setPick({ shift, slot, date })}
              personFooter={(t, s, sl, date) =>
                t.mine && (
                  <ChangeCountdown until={t.changeUntil} fallback={<span className="mt-1 text-caption font-semibold text-on-surface">Ca của bạn</span>}>
                    {(left) => (
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Huỷ ${label(s, date)}`}
                        onClick={() => void act(() => cancelShiftSignup(s.id), `Đã huỷ ${sl.positionName} – ${label(s, date)}.`)}
                        className="mt-1 cursor-pointer self-start rounded-md bg-surface-container-high px-2 py-1 text-caption font-semibold text-error disabled:opacity-60"
                      >
                        Huỷ · còn {left}
                      </button>
                    )}
                  </ChangeCountdown>
                )
              }
            />
          </>
        )}
      </div>
      {pick && (
        <Modal
          title="Làm ca này?"
          icon="event_available"
          iconCls="bg-primary-container text-on-primary"
          onClose={() => setPick(null)}
          onSubmit={(e) => {
            e.preventDefault()
            const p = pick
            setPick(null)
            void act(() => signUpShift(p.shift.id, p.slot.positionId), `Đã đăng ký ${p.slot.positionName} – ${label(p.shift, p.date)}. Bạn có 10 phút để đổi ý.`)
          }}
          footer={
            <>
              <CancelBtn onClose={() => setPick(null)} label="Để sau" />
              <button type="submit" className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary">
                Xác nhận làm ca
              </button>
            </>
          }
        >
          <p className="text-body-sm text-on-surface">
            <b>{pick.slot.positionName}</b> – {label(pick.shift, pick.date)} ({fmtRange(pick.shift.startAt, pick.shift.endAt)}).
          </p>
          <p className="text-body-sm text-on-surface-variant">Bạn có 10 phút để huỷ. Sau đó ca được giữ nguyên, cần đổi phải báo quản lý.</p>
        </Modal>
      )}
    </StaffLayout>
  )
}

function StatusNote({ data }: { data: SignupWeek }) {
  const opens = vnDay(data.opensAt)
  const text =
    data.status === 'NOT_OPEN'
      ? `Lịch tuần sau mở đăng ký vào ${weekdayOf(opens).toLowerCase()} ${dayMonth(opens)}. Tới hôm đó hãy vào đây chọn ca và vị trí.`
      : data.status === 'OPEN'
        ? `Đang mở đăng ký tới hết thứ 7 (${dayMonth(addDays(data.weekStart, -2))}). Đăng ký xong có 10 phút để đổi ý, sau đó ca được giữ nguyên.`
        : data.published
          ? 'Lịch tuần sau đã chốt. Lịch của bạn có trong mục Lịch làm việc; cần đổi hãy báo quản lý.'
          : 'Đã khoá đăng ký. Quản lý sẽ xếp các chỗ còn trống, cần đổi lịch hãy báo quản lý.'
  return (
    <p role="note" className={`flex items-start gap-space-sm rounded-xl px-space-md py-2.5 text-body-sm ${data.status === 'OPEN' ? 'bg-emerald-500/15 text-on-surface' : 'bg-surface-container text-on-surface'}`}>
      <Icon name={data.status === 'OPEN' ? 'event_available' : data.status === 'CLOSED' ? 'lock' : 'schedule'} size={18} />
      {text}
    </p>
  )
}

/** Thẻ nhắc trên Dashboard nhân viên: chỉ hiện khi đang mở đăng ký (thứ 2 – thứ 7). */
export function SignupReminder({ onLogout, onOpen }: { onLogout: () => void; onOpen: () => void }) {
  const { data } = useLoad('signupReminder', getSignup, onLogout)
  if (data?.status !== 'OPEN') return null
  return (
    <section aria-label="Đăng ký lịch tuần sau" className="flex flex-wrap items-center justify-between gap-space-sm rounded-2xl bg-emerald-500/15 p-space-md">
      <p className="flex items-center gap-space-sm text-body-sm text-on-surface">
        <Icon name="event_available" size={20} />
        Đang mở đăng ký lịch tuần {dayMonth(data.weekStart)} – {dayMonth(data.weekEnd)} tới hết thứ 7. Bạn đã đăng ký {data.mine.count} ca.
      </p>
      <button type="button" onClick={onOpen} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary">
        Đăng ký ngay
      </button>
    </section>
  )
}
