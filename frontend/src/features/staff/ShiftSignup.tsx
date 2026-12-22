import { useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { cancelShiftSignup, getSignup, signUpShift } from '../../api/roster'
import type { SignupShift, SignupSlot, SignupWeek } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import { fmtTime } from '../customer/format'
import StaffLayout from './StaffLayout'
import { dayMonth, fmtDuration, weekdayOf } from './workFormat'

// Màn "Đăng ký lịch" (lịch tuần – Đợt 3, 23/12/2026): thứ 7 nhân viên chọn chỗ (ca + vị trí) cho tuần sau.
// Đăng ký là có lịch luôn, ai trước được trước; huỷ được tới hết thứ 7. Chủ nhật khoá, quản lý xếp chỗ còn trống.
// Người khác đăng ký / huỷ → máy chủ gửi "roster:changed" → tải lại để thấy số chỗ còn lại mới nhất.

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const card = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const vnDay = (iso: string) => new Date(new Date(iso).getTime() + 7 * 3_600_000).toISOString().slice(0, 10)
const shiftTime = (s: SignupShift) => `${fmtTime(s.startAt)} – ${s.untilClose ? 'hết khách' : s.endAt ? fmtTime(s.endAt) : ''}`

export default function ShiftSignup({ user, onLogout, onNavigate }: Props) {
  const { data: loaded, error, reload } = useLoad('shiftSignup', getSignup, onLogout)
  const [fresh, setFresh] = useState<SignupWeek | null>(null)
  const data = fresh ?? loaded
  const [busy, setBusy] = useState<string | null>(null) // "<ca>:<vị trí>" đang gửi
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null)
  // Người khác vừa đăng ký / huỷ → tải lại (bỏ kết quả cũ của mình để lấy số chỗ mới nhất)
  useSocketEvent('roster:changed', () => {
    setFresh(null)
    reload()
  })

  async function act(key: string, fn: () => Promise<SignupWeek>, ok: string) {
    setBusy(key)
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
      setBusy(null)
    }
  }

  const label = (s: SignupShift, date: string) => `${s.name} ${weekdayOf(date).toLowerCase()} ${dayMonth(date)}`
  return (
    <StaffLayout page="shiftSignup" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div>
          <h1 className="text-headline-lg tracking-tight text-on-surface">Đăng ký lịch tuần sau</h1>
          {data && (
            <p className="mt-1 text-body-sm text-on-surface-variant">
              Tuần {dayMonth(data.weekStart)} – {dayMonth(data.weekEnd)}. Đăng ký là có lịch luôn, ai đăng ký trước được trước.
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
            {data.days.every((d) => d.shifts.length === 0) ? (
              <p className={`${card} text-center text-body-sm text-on-surface-variant`}>Tuần sau chưa có ca nào cần người. Hãy báo quản lý.</p>
            ) : (
              <div className="grid grid-cols-1 gap-space-md lg:grid-cols-2">
                {data.days
                  .filter((d) => d.shifts.length > 0)
                  .map((d) => (
                    <section key={d.date} aria-label={`${weekdayOf(d.date)} ${dayMonth(d.date)}`} className={`${card} space-y-space-sm`}>
                      <h2 className="text-body-lg font-bold text-on-surface">
                        {weekdayOf(d.date)} · {dayMonth(d.date)}
                      </h2>
                      {d.shifts.map((s) => (
                        <div key={s.id} className={`rounded-xl p-space-sm ${s.myPositionId ? 'bg-emerald-500/10 ring-1 ring-emerald-500/40' : 'bg-surface-container'}`}>
                          <p className="text-body-sm font-semibold text-on-surface">
                            {s.name} <span className="font-normal text-on-surface-variant">{shiftTime(s)}</span>                          </p>
                          <ul className="mt-space-xs space-y-space-xs">
                            {s.slots.map((sl) => (
                              <SlotRow
                                key={sl.positionId}
                                slot={sl}
                                shift={s}
                                open={data.status === 'OPEN'}
                                busy={busy === `${s.id}:${sl.positionId}`}
                                onSign={() => void act(`${s.id}:${sl.positionId}`, () => signUpShift(s.id, sl.positionId), `Đã đăng ký ${sl.positionName} – ${label(s, d.date)}.`)}
                                onCancel={() => void act(`${s.id}:${sl.positionId}`, () => cancelShiftSignup(s.id), `Đã huỷ ${sl.positionName} – ${label(s, d.date)}.`)}
                              />
                            ))}
                          </ul>
                        </div>
                      ))}
                    </section>
                  ))}
              </div>
            )}
          </>
        )}
      </div>
    </StaffLayout>
  )
}

function StatusNote({ data }: { data: SignupWeek }) {
  const opens = vnDay(data.opensAt)
  const text =
    data.status === 'NOT_OPEN'
      ? `Lịch tuần sau mở đăng ký vào ${weekdayOf(opens).toLowerCase()} ${dayMonth(opens)} (cả ngày). Tới hôm đó hãy vào đây chọn ca và vị trí.`
      : data.status === 'OPEN'
        ? 'Đang mở đăng ký tới hết hôm nay (thứ 7). Huỷ được tới hết hôm nay.'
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

function SlotRow({ slot, shift, open, busy, onSign, onCancel }: { slot: SignupSlot; shift: SignupShift; open: boolean; busy: boolean; onSign: () => void; onCancel: () => void }) {
  const mine = shift.myPositionId === slot.positionId
  const names = slot.taken.map((t) => (t.mine ? 'Bạn' : (t.fullName ?? 'Nhân viên'))).join(', ')
  return (
    <li aria-label={`${shift.name} – ${slot.positionName}`} className="flex flex-wrap items-center justify-between gap-space-sm">
      <div className="min-w-0">
        <p className="text-body-sm text-on-surface">
          <span className="font-semibold">{slot.positionName}</span> · {slot.left > 0 ? `còn ${slot.left}/${slot.count} chỗ` : `đủ ${slot.count} người`}
        </p>
        {names && <p className="truncate text-caption text-on-surface-variant">{names}</p>}
      </div>
      {mine ? (
        open ? (
          <button type="button" disabled={busy} onClick={onCancel} className="cursor-pointer rounded-lg bg-surface-container-high px-3 py-1.5 text-body-sm font-semibold text-error disabled:opacity-60">
            {busy ? 'Đang huỷ…' : 'Huỷ'}
          </button>
        ) : (
          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-caption font-semibold text-on-surface">Ca của bạn</span>
        )
      ) : (
        open &&
        !shift.myPositionId && (
          <button
            type="button"
            disabled={busy || slot.left === 0}
            onClick={onSign}
            className="cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? 'Đang gửi…' : slot.left === 0 ? 'Hết chỗ' : 'Đăng ký'}
          </button>
        )
      )}
    </li>
  )
}

/** Thẻ nhắc trên Dashboard nhân viên: chỉ hiện khi đang mở đăng ký (thứ 7). */
export function SignupReminder({ onLogout, onOpen }: { onLogout: () => void; onOpen: () => void }) {
  const { data } = useLoad('signupReminder', getSignup, onLogout)
  if (data?.status !== 'OPEN') return null
  return (
    <section aria-label="Đăng ký lịch tuần sau" className="flex flex-wrap items-center justify-between gap-space-sm rounded-2xl bg-emerald-500/15 p-space-md">
      <p className="flex items-center gap-space-sm text-body-sm text-on-surface">
        <Icon name="event_available" size={20} />
        Đang mở đăng ký lịch tuần {dayMonth(data.weekStart)} – {dayMonth(data.weekEnd)} tới hết hôm nay. Bạn đã đăng ký {data.mine.count} ca.
      </p>
      <button type="button" onClick={onOpen} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary">
        Đăng ký ngay
      </button>
    </section>
  )
}
