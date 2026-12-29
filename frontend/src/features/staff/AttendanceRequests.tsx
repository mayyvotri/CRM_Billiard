import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { approveAttendanceRequest, createCorrection, getAttendanceRequests, rejectAttendanceRequest } from '../../api/attendance'
import type { Attendance, AttendanceRequest } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Banner, CancelBtn, FieldError, Modal, ReviewCard } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import { fmtTime, vnDateKey } from '../customer/format'
import { dayMonth, fmtDuration, fmtOvertime, fmtRange, vnToIso, weekdayOf } from './workFormat'

// Sửa công & tăng ca (22/12/2026):
// - CorrectionDialog: nhân viên quên chấm tan ca → khai giờ về thật + lý do, chờ chủ quán duyệt.
// - AttendanceReview: khối "Duyệt công" ở màn Lịch & Chấm công của chủ quán (đơn sửa công + tăng ca đang chờ): mỗi đơn 1 card, bấm vào mở chi tiết.

const inputCls = 'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none'
const vnClock = (iso: string) => new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(11, 16)

export function CorrectionDialog({ record, onClose, onSent, onLogout }: { record: Attendance; onClose: () => void; onSent: () => void; onLogout: () => void }) {
  // Mặc định: giờ kết thúc ca (nếu có) – ngày theo ngày giờ VN của giờ kết thúc / giờ vào
  const base = record.plannedEndAt ?? record.checkInAt
  const [day, setDay] = useState(() => vnDateKey(base))
  const [time, setTime] = useState(() => (record.plannedEndAt ? vnClock(record.plannedEndAt) : ''))
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<{ time?: string; reason?: string }>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const next: typeof errors = {}
    if (!day || !/^\d{2}:\d{2}$/.test(time)) next.time = 'Chọn giờ bạn đã về.'
    else if (Date.parse(vnToIso(day, time)) <= Date.parse(record.checkInAt)) next.time = `Giờ về phải sau giờ vào ca (${fmtTime(record.checkInAt)}).`
    if (reason.trim().length < 3) next.reason = 'Ghi lý do (tối thiểu 3 ký tự).'
    setErrors(next)
    if (Object.keys(next).length) return
    setBusy(true)
    setError(null)
    try {
      await createCorrection({ attendanceId: record.id, checkOutAt: vnToIso(day, time), reason: reason.trim() })
      onSent()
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

  return (
    <Modal
      title="Sửa công"
      subtitle={`${weekdayOf(record.workDate)}, ${dayMonth(record.workDate)} · ${record.shiftName ?? 'Ngoài lịch'} · vào ${fmtTime(record.checkInAt)}`}
      icon="edit_calendar"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => void submit(e)}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary disabled:cursor-wait disabled:opacity-60">
            {busy ? 'Đang gửi…' : 'Gửi chủ quán duyệt'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface-variant">Bạn quên chấm tan ca. Ghi giờ về thật và lý do; chủ quán duyệt xong mới tính công (tối đa tới giờ kết thúc ca + 15 phút).</p>
      <div className="grid grid-cols-2 gap-space-sm">
        <label className="space-y-1 text-body-sm font-semibold text-on-surface">
          Ngày về
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className={inputCls} />
        </label>
        <label className="space-y-1 text-body-sm font-semibold text-on-surface">
          Giờ về
          <input type="time" aria-label="Giờ về" value={time} onChange={(e) => setTime(e.target.value)} aria-describedby="fix-time-err" className={inputCls} />
        </label>
      </div>
      <FieldError id="fix-time-err" msg={errors.time} />
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Lý do
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={300} placeholder="Vd: điện thoại hết pin nên quên chấm tan ca" aria-describedby="fix-reason-err" className={inputCls} />
      </label>
      <FieldError id="fix-reason-err" msg={errors.reason} />
    </Modal>
  )
}

// ---------------- Chủ quán: Duyệt công ----------------

function describe(r: AttendanceRequest) {
  if (r.type === 'UNSCHEDULED') {
    const at = r.requestedCheckInAt ?? r.createdAt
    const day = vnDateKey(at)
    return { title: 'Vào ca đột xuất', when: `${weekdayOf(day)}, ${dayMonth(day)} · Không có ca trong lịch`, detail: `Duyệt thì tính công từ ${fmtTime(at)}` }
  }
  const a = r.attendance
  const when = a ? `${weekdayOf(a.workDate)}, ${dayMonth(a.workDate)} · ${a.shiftName ?? 'Ngoài lịch'}${a.plannedStartAt ? ` ${fmtRange(a.plannedStartAt, a.plannedEndAt)}` : ''}` : ''
  if (r.type === 'CORRECTION') {
    return { title: 'Sửa công (quên tan ca)', when, detail: `Vào ${a ? fmtTime(a.checkInAt) : '–'} · Xin ghi giờ về ${r.requestedCheckOutAt ? fmtTime(r.requestedCheckOutAt) : '–'}` }
  }
  return { title: `Tăng ca ${fmtOvertime(r.minutes)}`, when, detail: `Vào ${a ? fmtTime(a.checkInAt) : '–'} · Ra ${a?.checkOutAt ? fmtTime(a.checkOutAt) : '–'} · Đã tính ${a ? fmtDuration(a.workedMinutes) : '–'} trong ca` }
}

// meId: người đang xem (quản lý) → đơn của chính mình không có nút duyệt (máy chủ cũng chặn)
// onPending: báo số đơn đang chờ (Dashboard quản lý hiện ở ô số); onChanged: vừa duyệt / từ chối 1 đơn
type ReviewProps = { meId?: string; onLogout: () => void; onPending?: (n: number) => void; onChanged?: () => void }
export function AttendanceReview({ meId, onLogout, onPending, onChanged }: ReviewProps) {
  const { data, error, reload } = useLoad('pending', (s) => getAttendanceRequests('PENDING', s), onLogout)
  useSocketEvent('attendance:changed', reload)
  useEffect(() => {
    if (data) onPending?.(data.pending)
  }, [data, onPending])
  const [notice, setNotice] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const items = data?.items ?? []
  const opened = items.find((r) => r.id === openId) // đã xử lý ở nơi khác → chi tiết tự tắt
  const isMine = (r: AttendanceRequest) => !!meId && r.staff?.id === meId
  return (
    <>
      <section aria-label="Duyệt công" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="flex items-center gap-space-sm">
          <h2 className="text-headline-sm text-on-surface">Duyệt công</h2>
          {data && (
            <span aria-label="Số đơn chờ duyệt" className={`rounded-full px-2 py-0.5 text-caption font-semibold ${data.pending ? 'bg-error-container text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
              {data.pending} chờ duyệt
            </span>
          )}
        </div>
        <p className="text-caption text-on-surface-variant">Giờ công chỉ tính trong khung ca (tới giờ kết thúc + 15 phút). Tăng ca, sửa công và vào ca đột xuất chỉ được tính khi chủ quán hoặc quản lý duyệt.</p>
        <Banner msg={error} />
        {notice && (
          <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
            {notice}
          </p>
        )}
        {!data && !error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
        {data && items.length === 0 && <p className="rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant">Không có đơn nào đang chờ duyệt.</p>}
        <ul className="grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">
          {items.map((r) => (
            <ReviewCard
              key={r.id}
              name={r.staff?.fullName ?? 'Nhân viên'}
              label={`Xem chi tiết: Đơn của ${r.staff?.fullName ?? 'Nhân viên'}`}
              lines={[describe(r).title, describe(r).when]}
              tags={
                <>
                  <span className="rounded-full bg-tertiary-fixed px-2 py-0.5 text-caption font-semibold text-on-tertiary-fixed-variant">Chờ duyệt</span>
                  {isMine(r) && <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-caption font-semibold text-on-surface-variant">Của bạn</span>}
                </>
              }
              onOpen={() => {
                setNotice(null)
                setOpenId(r.id)
              }}
            />
          ))}
        </ul>
      </section>
      {/* Ngoài thẻ: nền mờ của thẻ làm hộp thoại bị nhốt bên trong */}
      {opened && (
        <RequestDetail
          key={opened.id}
          r={opened}
          mine={isMine(opened)}
          onLogout={onLogout}
          onClose={() => setOpenId(null)}
          onDone={(text) => {
            setNotice(text)
            setOpenId(null)
            reload()
            onChanged?.()
          }}
        />
      )}
    </>
  )
}

function RequestDetail({ r, mine, onClose, onDone, onLogout }: { r: AttendanceRequest; mine: boolean; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const [busy, setBusy] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const d = describe(r)
  const name = r.staff?.fullName ?? 'Nhân viên'

  async function run(fn: () => Promise<unknown>, text: string) {
    setBusy(true)
    setErr(null)
    try {
      await fn()
      onDone(text)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      setErr(genericError(e))
      setBusy(false)
    }
  }
  const approve = () => run(() => approveAttendanceRequest(r.id), `Đã duyệt ${d.title.toLowerCase()} của ${name}.`)
  const reject = () => {
    if (note.trim().length < 3) return setErr('Ghi lý do từ chối (tối thiểu 3 ký tự).')
    return run(() => rejectAttendanceRequest(r.id, note.trim()), `Đã từ chối đơn của ${name}.`)
  }
  const btn = 'cursor-pointer rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-wait disabled:opacity-60'

  return (
    <Modal
      title={`Đơn của ${name}`}
      subtitle={d.when}
      icon="fact_check"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (rejecting && !busy) void reject()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <div className="space-y-space-xs">
        <p className="text-body-sm font-semibold text-primary">{d.title}</p>
        <p className="text-body-sm text-on-surface">{d.detail}</p>
        {r.reason && <p className="text-body-sm text-on-surface">Lý do: {r.reason}</p>}
      </div>
      {mine && <p className="text-caption text-on-surface-variant">Đơn của bạn: cần chủ quán hoặc quản lý khác duyệt</p>}
      {!rejecting && !mine && (
        <div className="flex gap-space-xs">
          <button type="button" disabled={busy} onClick={() => void approve()} className={`${btn} bg-primary text-on-primary`}>
            <Icon name="check" size={16} /> Duyệt
          </button>
          <button type="button" disabled={busy} onClick={() => setRejecting(true)} className={`${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`}>
            Từ chối
          </button>
        </div>
      )}
      {rejecting && (
        <div className="flex flex-wrap items-center gap-space-xs">
          <input aria-label="Lý do từ chối" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Vd: camera thấy về lúc 22:00" className={`${inputCls} max-w-md flex-1`} />
          <button type="button" disabled={busy} onClick={() => void reject()} className={`${btn} bg-error text-on-error`}>
            Xác nhận từ chối
          </button>
          <button type="button" onClick={() => setRejecting(false)} className={`${btn} text-on-surface-variant`}>
            Huỷ
          </button>
        </div>
      )}
      {err && (
        <p role="alert" className="text-caption text-error">
          {err}
        </p>
      )}
    </Modal>
  )
}
