import { useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { cancelShiftSignup, getSignup, signUpShift } from '../../api/roster'
import type { SignupShift, SignupSlot, SignupStatus, SignupWeek } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner, CancelBtn, FilterChips, Modal } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import StaffLayout from './StaffLayout'
import WeekGrid, { ChangeCountdown } from './WeekGrid'
import { dayMonth, fmtDuration, fmtRange, fmtVnd, weekdayOf } from './workFormat'

// Màn "Đăng ký lịch" (lịch tuần – Đợt 3, 23/12/2026): khi quản lý mở đăng ký, nhân viên chọn chỗ (ca + vị trí) cho tuần này hoặc tuần sau (mỗi tuần mở riêng), chỉ ca chưa bắt đầu.
// Bảng tuần (WeekGrid): bấm ô + → xác nhận làm ca → có lịch luôn, ai trước được trước. Có 10 phút để huỷ, sau đó giữ nguyên.
// Quản lý mở / khoá đăng ký ở Xếp lịch tuần (29/12/2026); chỗ còn trống quản lý xếp.
// Mỗi ngày 1 ca (27/12/2026): chọn ca thứ 2 trong ngày → gửi quản lý duyệt, duyệt rồi mới có lịch.
// Người khác đăng ký / huỷ → máy chủ gửi "roster:changed" → tải lại để thấy số chỗ còn lại mới nhất.

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const STATUS_NOTE: Record<SignupStatus, string> = { NOT_OPEN: 'chưa mở', OPEN: 'đang mở', CLOSED: 'đã khoá' }
const rangeOf = (w: { weekStart: string; weekEnd: string }) => `${dayMonth(w.weekStart)} – ${dayMonth(w.weekEnd)}`

export default function ShiftSignup({ user, onLogout, onNavigate }: Props) {
  const [week, setWeek] = useState<string | undefined>(undefined) // undefined = máy chủ chọn tuần đang mở
  const { data: loaded, error, reload } = useLoad(`shiftSignup-${week ?? ''}`, (s) => getSignup(week, s), onLogout)
  const [fresh, setFresh] = useState<SignupWeek | null>(null)
  const data = fresh ?? loaded
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState<{ shift: SignupShift; slot: SignupSlot; date: string; vacancy?: boolean } | null>(null) // ô + vừa bấm, chờ xác nhận
  const [forceDouble, setForceDouble] = useState(false) // máy chủ báo đã có ca khác trong ngày (ca xếp tay không có trên bảng này)
  const [reason, setReason] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null)
  // Người khác vừa đăng ký / huỷ → tải lại (bỏ kết quả cũ của mình để lấy số chỗ mới nhất)
  useSocketEvent('roster:changed', () => {
    setFresh(null)
    reload()
  })

  async function act(fn: () => Promise<SignupWeek>, ok: string, onDouble?: () => void) {
    setBusy(true)
    setMsg(null)
    try {
      const next = await fn()
      setFresh(next)
      setWeek(next.weekStart)
      setMsg({ text: ok })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      if (onDouble && err instanceof ApiError && err.details[0]?.reason === 'DOUBLE_SHIFT') onDouble()
      else setMsg({ text: genericError(err), bad: true })
      // Chỗ vừa hết / đã khoá → tải lại để thấy tình trạng mới
      setFresh(null)
      reload()
    } finally {
      setBusy(false)
    }
  }

  const empty = !!data && data.days.every((d) => d.shifts.length === 0)
  const label = (s: SignupShift, date: string) => `${s.name} ${weekdayOf(date).toLowerCase()} ${dayMonth(date)}`
  // Ca mình đã có trong ngày của ô vừa bấm → ca này là ca thứ 2
  const first = pick && data?.days.find((d) => d.date === pick.date)?.shifts.find((s) => s.myPositionId && s.id !== pick.shift.id)
  const isDouble = !!first || forceDouble
  const tasks = pick ? (data?.areaTasks ?? []).filter((t) => t.date === pick.date && t.shiftTemplateId === pick.shift.templateId && (!t.positionIds.length || t.positionIds.includes(pick.slot.positionId))) : []
  const waiting = data?.days.flatMap((d) => d.shifts.filter((s) => s.myRequestPositionId).map((s) => ({ s, date: d.date }))) ?? []
  const openPick = (p: NonNullable<typeof pick>, double = false) => {
    setReason('')
    setForceDouble(double)
    setPick(p)
  }
  return (
    <StaffLayout page="shiftSignup" title="Đăng ký lịch tuần" note={data ? `Tuần ${rangeOf(data)}. Bấm ô có dấu + để nhận ca` : undefined} user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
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
        {data && !!data.vacancies?.length && (
          <section aria-label="Ca trống cần người" className="space-y-space-xs rounded-xl bg-tertiary-fixed px-space-md py-2.5 text-body-sm text-on-tertiary-fixed-variant">
            <p className="font-semibold">Ca trống cần người (ai nhận trước được trước)</p>
            <ul className="space-y-space-xs">
              {data.vacancies.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center justify-between gap-space-sm">
                  <span>
                    {label(v, v.date)} · {fmtRange(v.startAt, v.endAt)}
                  </span>
                  <span className="flex flex-wrap gap-space-xs">
                    {v.myRequestPositionId ? (
                      <button type="button" disabled={busy} aria-label={`Rút lại ${label(v, v.date)}`} onClick={() => void act(() => cancelShiftSignup(v.id), `Đã rút lại yêu cầu làm ${label(v, v.date)}.`)} className="min-h-10 cursor-pointer rounded-lg bg-surface-container-high px-3 py-1.5 font-semibold text-on-surface disabled:opacity-60">
                        Chờ duyệt · Rút lại
                      </button>
                    ) : (
                      v.slots.map((slot) => (
                        <button key={slot.positionId} type="button" disabled={busy} aria-label={`Nhận ${slot.positionName} – ${label(v, v.date)}`} onClick={() => openPick({ shift: v, slot, date: v.date, vacancy: true })} className="min-h-10 cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 font-semibold text-on-primary disabled:opacity-60">
                          Nhận {slot.positionName}
                        </button>
                      ))
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {data?.weeks && (
          <FilterChips
            label="Chọn tuần đăng ký"
            value={data.weekStart}
            onChange={(w) => {
              setFresh(null)
              setMsg(null)
              setWeek(w)
            }}
            items={data.weeks.map((w, i) => ({ key: w.weekStart, text: `${i ? 'Tuần sau' : 'Tuần này'} ${rangeOf(w)}`, note: STATUS_NOTE[w.status] }))}
          />
        )}
        {data && <StatusNote data={data} />}
        {data && data.status !== 'NOT_OPEN' && (
          <>
            <p aria-label="Lịch đã đăng ký" className="on-photo self-start text-body-sm text-on-surface">
              Bạn đã đăng ký <b>{data.mine.count}</b> ca
              {data.mine.minutes > 0 && ` · ${fmtDuration(data.mine.minutes)}`}
              {data.mine.untilCloseCount > 0 && ` (+ ${data.mine.untilCloseCount} ca tới hết khách)`}
            </p>
            {waiting.length > 0 && (
              <section aria-label="Chờ duyệt làm 2 ca" className="space-y-space-xs rounded-xl bg-tertiary-fixed px-space-md py-2.5 text-body-sm text-on-tertiary-fixed-variant">
                <p className="font-semibold">Chờ quản lý duyệt làm 2 ca trong ngày (chưa có lịch, chưa giữ chỗ)</p>
                <ul className="space-y-space-xs">
                  {waiting.map(({ s, date }) => (
                    <li key={s.id} className="flex flex-wrap items-center justify-between gap-space-sm">
                      <span>
                        {label(s, date)} · {fmtRange(s.startAt, s.endAt)} · {s.slots.find((sl) => sl.positionId === s.myRequestPositionId)?.positionName}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Rút lại ${label(s, date)}`}
                        onClick={() => void act(() => cancelShiftSignup(s.id), `Đã rút lại yêu cầu làm ${label(s, date)}.`)}
                        className="min-h-10 cursor-pointer rounded-lg bg-surface-container-high px-3 py-1.5 font-semibold text-on-surface disabled:opacity-60"
                      >
                        Rút lại
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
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
              label="Bảng đăng ký lịch tuần"
              days={data.days}
              baseRows={empty ? data.templates : undefined}
              pickLabel="Đăng ký"
              canPick={(s) => data.status === 'OPEN' && !s.started && !s.myPositionId && !s.myRequestPositionId && !busy}
              onPick={(shift, slot, date) => openPick({ shift, slot, date })}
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
          title={isDouble ? 'Xin làm 2 ca trong ngày?' : 'Làm ca này?'}
          icon="event_available"
          iconCls="bg-primary-container text-on-primary"
          onClose={() => setPick(null)}
          onSubmit={(e) => {
            e.preventDefault()
            const p = pick
            setPick(null)
            if (isDouble) {
              const why = reason.trim()
              void act(() => signUpShift(p.shift.id, p.slot.positionId, why ? { reason: why } : {}), `Đã gửi quản lý duyệt: ${p.slot.positionName} – ${label(p.shift, p.date)}. Được duyệt thì ca này mới vào lịch.`)
            } else {
              void act(() => signUpShift(p.shift.id, p.slot.positionId), `Đã đăng ký ${p.slot.positionName} – ${label(p.shift, p.date)}. ${p.vacancy ? 'Cần đổi hãy báo quản lý.' : 'Bạn có 10 phút để đổi ý.'}`, () => openPick(p, true))
            }
          }}
          footer={
            <>
              <CancelBtn onClose={() => setPick(null)} label="Để sau" />
              <button type="submit" className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary">
                {isDouble ? 'Gửi quản lý duyệt' : 'Xác nhận làm ca'}
              </button>
            </>
          }
        >
          <p className="text-body-sm text-on-surface">
            <b>{pick.slot.positionName}</b> – {label(pick.shift, pick.date)} ({fmtRange(pick.shift.startAt, pick.shift.endAt)}).
          </p>
          {tasks.length > 0 && (
            <div role="note" className="rounded-xl bg-tertiary-fixed px-space-md py-2 text-body-sm text-on-tertiary-fixed-variant">
              <p className="font-semibold">Việc bắt buộc của khu này</p>
              <p>{tasks.map((t) => (t.reward ? `${t.name} (+${fmtVnd(t.reward)})` : t.name)).join(', ')}</p>
            </div>
          )}
          {isDouble ? (
            <>
              <p className="text-body-sm text-on-surface-variant">
                {first ? `Bạn đã có ${label(first, pick.date)}` : 'Bạn đã có ca khác trong ngày này'}. Mỗi ngày chỉ làm 1 ca, muốn làm thêm phải được quản lý duyệt. Trong lúc chờ, chỗ này chưa được giữ cho bạn.
              </p>
              <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
                Lý do (không bắt buộc)
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none" />
              </label>
            </>
          ) : (
            <p className="text-body-sm text-on-surface-variant">{pick.vacancy ? 'Nhận xong ca vào lịch của bạn ngay, cần đổi phải báo quản lý.' : 'Bạn có 10 phút để huỷ. Sau đó ca được giữ nguyên, cần đổi phải báo quản lý.'}</p>
          )}
        </Modal>
      )}
    </StaffLayout>
  )
}

function StatusNote({ data }: { data: SignupWeek }) {
  const text =
    data.status === 'NOT_OPEN'
      ? `Quản lý chưa mở đăng ký lịch tuần ${rangeOf(data)}. Khi mở bạn sẽ nhận được thông báo.`
      : data.status === 'OPEN'
        ? `Đang mở đăng ký, quản lý có thể khoá bất cứ lúc nào nên hãy chọn sớm. Đăng ký xong có 10 phút để đổi ý, sau đó ca được giữ nguyên. Mỗi ngày 1 ca, làm ca thứ 2 phải được quản lý duyệt.`
        : data.published
          ? 'Lịch tuần đã chốt. Lịch của bạn có trong mục Lịch làm việc; cần đổi hãy báo quản lý.'
          : 'Đã khoá đăng ký. Quản lý sẽ xếp các chỗ còn trống, cần đổi lịch hãy báo quản lý.'
  return (
    <p role="note" className={`flex items-start gap-space-sm rounded-xl px-space-md py-2.5 text-body-sm ${data.status === 'OPEN' ? 'bg-emerald-500/15 text-on-surface' : 'bg-surface-container text-on-surface'}`}>
      <Icon name={data.status === 'OPEN' ? 'event_available' : data.status === 'CLOSED' ? 'lock' : 'schedule'} size={18} />
      {text}
    </p>
  )
}

/** Thẻ nhắc trên Dashboard nhân viên: chỉ hiện khi quản lý đang mở đăng ký. */
export function SignupReminder({ onLogout, onOpen }: { onLogout: () => void; onOpen: () => void }) {
  const { data, reload } = useLoad('signupReminder', (s) => getSignup(undefined, s), onLogout)
  useSocketEvent('roster:changed', reload)
  const open = data?.vacancies?.length ?? 0
  const opened = (data?.weeks ?? (data ? [data] : [])).filter((w) => w.status === 'OPEN')
  if (!data || (data.status !== 'OPEN' && !open)) return null
  return (
    <section aria-label="Đăng ký lịch tuần" className="flex flex-col items-start justify-between gap-space-sm rounded-2xl bg-surface-container-lowest p-space-lg">
      <p className="flex items-start gap-space-sm text-body-sm text-on-surface">
        <Icon name="event_available" size={20} />
        <span>
          {open > 0 && <b>Có {open} ca trống cần người. </b>}
          {data.status === 'OPEN' && `Đang mở đăng ký lịch tuần ${opened.map(rangeOf).join(' và ')}.${opened.length === 1 ? ` Bạn đã đăng ký ${data.mine.count} ca.` : ''}`}
        </span>
      </p>
      <button type="button" onClick={onOpen} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary">
        Đăng ký ngay
      </button>
    </section>
  )
}
