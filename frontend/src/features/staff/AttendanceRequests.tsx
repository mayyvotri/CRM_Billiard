import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { answerHandover, approveAttendanceRequest, createCorrection, endForWalkout, getAttendanceRequests, getClosings, getWalkouts, rejectAttendanceRequest, reviewWalkout, setClosing, undoWalkout } from '../../api/attendance'
import type { Attendance, AttendanceRequest, ClosingPerson, DayRow, Handover, ShiftClosing, Walkout } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Avatar, Banner, CancelBtn, FieldError, Modal, ReviewCard, Who } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import { fmtTime, vnDateKey } from '../customer/format'
import { addDays, dayMonth, fmtDuration, fmtOvertime, fmtRange, penaltyLabel, vnToIso, weekdayOf } from './workFormat'

// Sửa công & tăng ca (22/12/2026):
// - CorrectionDialog: nhân viên quên chấm tan ca → khai giờ về thật + lý do, chờ chủ quán duyệt.
// - AttendanceReview: khối "Duyệt công" ở màn Lịch & Chấm công của chủ quán (đơn sửa công + tăng ca đang chờ): mỗi đơn 1 card, bấm vào mở chi tiết.
// - WalkoutDialog + WalkoutReview (31/12/2026): cho nhân viên bỏ ca ra ca kèm phạt, và danh sách bỏ ca trong tháng để đánh giá.
// - ShiftClosings (01/01/2027): ca tới hết khách: quản lý xem giờ ra từng người, đúng thì duyệt, sai thì sửa rồi duyệt (02/01/2027).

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
  if (r.type === 'EARLY') {
    const asked = r.relieves ? `Xin thay ${r.relieves.fullName ?? 'người ca trước'}, người này ${r.handover === 'DECLINED' ? 'không đồng ý' : 'chưa xác nhận'} giao ca` : 'Không thay ai'
    return { title: `Vào ca sớm ${fmtOvertime(r.minutes)}`, when, detail: `${asked}. Duyệt thì tính công từ ${fmtTime(r.requestedCheckInAt ?? r.createdAt)}, từ chối thì tính từ ${a?.plannedStartAt ? fmtTime(a.plannedStartAt) : 'giờ bắt đầu ca'}` }
  }
  if (r.type === 'CORRECTION') {
    return { title: 'Sửa công (quên tan ca)', when, detail: `Vào ${a ? fmtTime(a.checkInAt) : '–'} · Xin ghi giờ về ${r.requestedCheckOutAt ? fmtTime(r.requestedCheckOutAt) : '–'}` }
  }
  return { title: `Tăng ca ${fmtOvertime(r.minutes)}`, when, detail: `Vào ${a ? fmtTime(a.checkInAt) : '–'} · Ra ${a?.checkOutAt ? fmtTime(a.checkOutAt) : '–'} · Đã tính ${a ? fmtDuration(a.workedMinutes) : '–'} trong ca${a?.relievedAt ? ` · Có người vào thay lúc ${fmtTime(a.relievedAt)}` : ''}` }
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
        <p className="text-caption text-on-surface-variant">Giờ công chỉ tính trong khung ca (tới giờ kết thúc, hoặc lúc có người vào thay, cộng 15 phút). Ở lại thêm có lý do, vào ca sớm, sửa công và vào ca đột xuất chỉ được tính khi chủ quán hoặc quản lý duyệt.</p>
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
              people={r.staff ? [r.staff] : []}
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
      people={r.staff ? [r.staff] : []}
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

/** Người ca sau vào sớm để thay mình: xác nhận thì giờ công của mình dừng ở lúc bấm + 15 phút. */
export function HandoverAsk({ h, onDone, onStale, onLogout }: { h: Handover; onDone: (text: string) => void; onStale: () => void; onLogout: () => void }) {
  const { busy, error, send } = useSend(onLogout)
  const name = h.staff.fullName ?? 'Người ca sau'
  const answer = (accept: boolean) =>
    send(async () => {
      try {
        const r = await answerHandover(h.id, accept)
        onDone(r.accepted && r.payUntil ? `Đã giao ca cho ${name}. Dọn dẹp xong hãy bấm "Tan ca", giờ công tính tới ${fmtTime(r.payUntil)}.` : `Bạn chưa giao ca cho ${name}. Ca của bạn giữ nguyên.`)
      } catch (err) {
        if (err instanceof ApiError && err.details[0]?.reason === 'HANDOVER_GONE') onStale()
        throw err
      }
    }, () => {})
  const btn = 'cursor-pointer rounded-lg px-4 py-2 text-body-sm font-semibold disabled:cursor-wait disabled:opacity-60'
  return (
    <section aria-label={`${name} xin vào thay bạn`} className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="flex items-center gap-space-sm">
        <Avatar id={h.staff.id} name={h.staff.fullName} />
        <h2 className="text-body-lg font-semibold text-on-surface">{name} vào sớm lúc {fmtTime(h.checkInAt)} để thay bạn</h2>
      </div>
      <p className="text-body-sm text-on-surface">Xác nhận thì giờ công của bạn tính tới lúc bấm cộng 15 phút dọn dẹp. Chưa giao thì ca của bạn giữ nguyên.</p>
      <Banner msg={error} />
      <div className="flex flex-wrap gap-space-xs">
        <button type="button" disabled={busy} onClick={() => void answer(true)} className={`${btn} bg-primary text-on-primary`}>Xác nhận giao ca</button>
        <button type="button" disabled={busy} onClick={() => void answer(false)} className={`${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`}>Chưa giao</button>
      </div>
    </section>
  )
}

// ---------------- Bỏ ca (31/12/2026) ----------------

/** Giao ca: ai vào thay ai, kèm ảnh (Lịch & Chấm công, Dashboard quản lý) */
export function ReliefNote({ r }: { r: Pick<DayRow, 'relieves' | 'relievesId' | 'relievedBy'> }) {
  if (!r.relieves && !r.relievedBy) return null
  return (
    <p className="flex flex-wrap items-center gap-x-space-sm text-caption text-on-surface">
      {r.relieves && <span>Vào thay <Who id={r.relievesId} name={r.relieves} /></span>}
      {r.relievedBy && <span><Who id={r.relievedBy.id} name={r.relievedBy.fullName} /> vào thay lúc {fmtTime(r.relievedBy.at)}</span>}
    </p>
  )
}

/** Gửi 1 thao tác trong hộp thoại: khoá nút, hiện lỗi, hết phiên thì đăng xuất */
function useSend(onLogout: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function send(fn: () => Promise<unknown>, onOk: () => void) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      onOk()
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
  return { busy, error, send }
}
const parseMoney = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : null)
/** Giờ HH:mm đầu tiên kể từ lúc vào ca (ca khuya qua 0h thì là ngày hôm sau). Màn hình chỉ chọn tới phút nên cho lệch dưới 1 phút. */
function afterCheckIn(checkInAt: string, time: string) {
  const day = vnDateKey(checkInAt)
  const iso = vnToIso(day, time)
  return Date.parse(iso) > Date.parse(checkInAt) - 60_000 ? iso : vnToIso(addDays(day, 1), time)
}

/** Nhân viên bỏ ca → cho ra ca từ lúc rời đi, phạt ngay hoặc đánh dấu để cuối tháng đánh giá. */
export function WalkoutDialog({ row, onClose, onDone, onLogout }: { row: DayRow; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const name = row.staff.fullName ?? 'Nhân viên'
  const working = row.status === 'WORKING'
  const [start] = useState(() => (working ? vnClock(new Date().toISOString()) : ''))
  const [time, setTime] = useState(start)
  const [reason, setReason] = useState('')
  const [now, setNow] = useState(false) // phạt ngay
  const [money, setMoney] = useState('')
  const [errors, setErrors] = useState<{ time?: string; reason?: string; money?: string }>({})
  const { busy, error, send } = useSend(onLogout)

  function submit(e: FormEvent) {
    e.preventDefault()
    const next: typeof errors = {}
    // Giữ nguyên giờ mặc định = bây giờ: để máy chủ lấy giờ của nó
    const leftAt = working && time === start ? undefined : /^\d{2}:\d{2}$/.test(time) ? afterCheckIn(row.checkInAt!, time) : null
    if (leftAt === null) next.time = 'Chọn giờ nhân viên rời đi.'
    else if (leftAt && Date.parse(leftAt) > Date.now()) next.time = `Giờ rời đi phải từ lúc vào ca (${fmtTime(row.checkInAt!)}) tới bây giờ.`
    if (reason.trim().length < 3) next.reason = 'Ghi lý do (tối thiểu 3 ký tự).'
    const penalty = now ? parseMoney(money) : null
    if (now && !penalty) next.money = 'Nhập số tiền phạt (số nguyên, lớn hơn 0).'
    setErrors(next)
    if (Object.keys(next).length) return
    void send(
      () => endForWalkout(row.attendanceId!, { ...(leftAt ? { leftAt } : {}), reason: reason.trim(), penalty }),
      () => onDone(`Đã cho ${name} ra ca. ${penalty === null ? 'Cuối tháng đánh giá mức phạt ở Quản lý chấm công, mục "Bỏ ca".' : `${penaltyLabel(penalty)}, tự trừ vào lương tháng.`}`),
    )
  }
  const choice = (value: boolean, title: string, hint: string) => (
    <label className={`flex cursor-pointer items-start gap-space-sm rounded-xl p-space-sm ring-1 ${now === value ? 'ring-2 ring-primary' : 'ring-surface-container-highest'}`}>
      <input type="radio" name="walkout-penalty" checked={now === value} onChange={() => setNow(value)} className="mt-1 h-4 w-4" />
      <span className="text-body-sm text-on-surface">
        {title}
        <span className="block text-caption text-on-surface-variant">{hint}</span>
      </span>
    </label>
  )
  return (
    <Modal
      title={`Cho ${name} ra ca`}
      people={[row.staff]}
      subtitle={[row.shiftName, row.area, `vào ${fmtTime(row.checkInAt!)}`].filter(Boolean).join(' · ')}
      icon="person_off"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error disabled:cursor-wait disabled:opacity-60">
            {busy ? 'Đang lưu…' : 'Cho ra ca'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface-variant">Dùng khi nhân viên bỏ ca. Giờ công chỉ tính tới lúc rời đi; nhân viên và chủ quán nhận được thông báo.</p>
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Rời đi lúc
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-describedby="walkout-time-err" className={inputCls} />
      </label>
      <FieldError id="walkout-time-err" msg={errors.time} />
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Lý do
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} placeholder="Vd: không có ở quán từ 19:00, gọi không nghe máy" aria-describedby="walkout-reason-err" className={inputCls} />
      </label>
      <FieldError id="walkout-reason-err" msg={errors.reason} />
      <fieldset className="space-y-space-xs">
        <legend className="mb-1 text-body-sm font-semibold text-on-surface">Mức phạt</legend>
        {choice(false, 'Đánh dấu, cuối tháng đánh giá', 'Chưa trừ tiền. Nằm trong danh sách "Bỏ ca" để xem lại.')}
        {choice(true, 'Phạt ngay', 'Tự trừ vào cột PHẠT của bảng lương, vẫn sửa được tới khi chốt lương.')}
      </fieldset>
      {now && (
        <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
          Tiền phạt (đ)
          <input type="number" inputMode="numeric" min={0} step={1000} value={money} onChange={(e) => setMoney(e.target.value)} aria-describedby="walkout-money-err" className={inputCls} />
        </label>
      )}
      <FieldError id="walkout-money-err" msg={errors.money} />
    </Modal>
  )
}

const pill = (text: ReactNode, warn = false) => <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${warn ? 'bg-tertiary-fixed text-on-tertiary-fixed-variant' : 'bg-surface-container-high text-on-surface'}`}>{text}</span>

/** Danh sách bỏ ca trong tháng (nằm trong tab "Phạt", Penalties.tsx giữ tháng đang xem): chưa đánh giá lên trước, kèm số lần của từng người. onPending: số lần chưa đánh giá của tháng này. */
export function WalkoutReview({ month, onLogout, onPending }: { month?: string; onLogout: () => void; onPending?: (n: number) => void }) {
  const { data, error, reload } = useLoad(`walkouts-${month ?? 'now'}`, (s) => getWalkouts(month, s), onLogout)
  useSocketEvent('attendance:changed', reload)
  useEffect(() => {
    if (data && month === undefined) onPending?.(data.pending)
  }, [data, month, onPending])
  const [openId, setOpenId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const items = data?.items ?? []
  const opened = items.find((x) => x.id === openId)
  const times = new Map<string, number>()
  for (const x of items) times.set(x.staff.id, (times.get(x.staff.id) ?? 0) + 1)
  return (
    <>
      <section aria-label="Bỏ ca" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
          <h2 className="flex items-center gap-space-sm text-headline-sm text-on-surface">
            Bỏ ca {data && pill(data.pending ? `${data.pending} chưa đánh giá` : 'Đã đánh giá hết', data.pending > 0)}
          </h2>
        </div>
        <p className="text-caption text-on-surface-variant">Bấm vào từng lần để đặt mức phạt.</p>
        <Banner msg={error} />
        {notice && (
          <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
            {notice}
          </p>
        )}
        {!data && !error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
        {data && items.length === 0 && <p className="rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant">Tháng này không có ai bỏ ca.</p>}
        <ul className="grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">
          {items.map((x) => (
            <ReviewCard
              key={x.id}
              people={[x.staff]}
              name={x.staff.fullName ?? 'Nhân viên'}
              label={`Xem chi tiết: Bỏ ca của ${x.staff.fullName ?? 'Nhân viên'} ngày ${dayMonth(x.workDate)}`}
              lines={[`${weekdayOf(x.workDate)}, ${dayMonth(x.workDate)} · ${x.shiftName ?? 'Ngoài lịch'}`, `Rời đi ${x.leftAt ? fmtTime(x.leftAt) : '–'} · ${x.reason}`]}
              tags={
                <>
                  {pill(penaltyLabel(x.penalty), x.penalty === null)}
                  {times.get(x.staff.id)! > 1 && pill(`${times.get(x.staff.id)} lần trong tháng`)}
                </>
              }
              onOpen={() => {
                setNotice(null)
                setOpenId(x.id)
              }}
            />
          ))}
        </ul>
      </section>
      {opened && (
        <WalkoutDetail
          key={opened.id}
          x={opened}
          times={times.get(opened.staff.id) ?? 1}
          onLogout={onLogout}
          onClose={() => setOpenId(null)}
          onDone={(text) => {
            setNotice(text)
            setOpenId(null)
            reload()
          }}
        />
      )}
    </>
  )
}

function WalkoutDetail({ x, times, onClose, onDone, onLogout }: { x: Walkout; times: number; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const name = x.staff.fullName ?? 'Nhân viên'
  const [money, setMoney] = useState(x.penalty === null ? '' : String(x.penalty))
  const [note, setNote] = useState(x.note)
  const [undoing, setUndoing] = useState(false)
  const [bad, setBad] = useState<string | undefined>()
  const { busy, error, send } = useSend(onLogout)
  const line = (label: string, value: ReactNode) => (
    <p className="text-body-sm text-on-surface">
      <span className="text-on-surface-variant">{label}:</span> {value}
    </p>
  )
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!x.canEdit || busy) return
    const penalty = parseMoney(money)
    if (penalty === null) return setBad('Nhập số tiền phạt, 0 nếu không phạt.')
    setBad(undefined)
    void send(() => reviewWalkout(x.id, { penalty, note: note.trim() }), () => onDone(`Đã đánh giá lần bỏ ca của ${name}: ${penaltyLabel(penalty).toLowerCase()}.`))
  }
  return (
    <Modal
      title={`Bỏ ca của ${name}`}
      people={[x.staff]}
      subtitle={`${weekdayOf(x.workDate)}, ${dayMonth(x.workDate)} · ${x.shiftName ?? 'Ngoài lịch'} ${x.plannedStartAt ? fmtRange(x.plannedStartAt, x.plannedEndAt) : ''}`}
      icon="person_off"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          {x.canEdit && (
            <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary disabled:cursor-wait disabled:opacity-60">
              Lưu đánh giá
            </button>
          )}
        </>
      }
    >
      <Banner msg={error} />
      <div className="space-y-space-xs">
        {line('Vào ca', fmtTime(x.checkInAt))}
        {line('Rời đi', `${x.leftAt ? fmtTime(x.leftAt) : '–'}${x.earlyMinutes ? ` (sớm ${fmtOvertime(x.earlyMinutes)})` : ''}`)}
        {line('Giờ công tính', fmtDuration(x.workedMinutes))}
        {line('Lý do', x.reason)}
        {line('Người ghi', <><Who id={x.markedById} name={x.markedBy ?? '–'} />, {fmtTime(x.markedAt)} {dayMonth(vnDateKey(x.markedAt))}</>)}
        {x.reviewedAt && line('Đánh giá', <>{penaltyLabel(x.penalty)}, bởi <Who id={x.reviewedById} name={x.reviewedBy ?? '–'} /></>)}
        {line('Số lần bỏ ca trong tháng', times)}
      </div>
      {x.canEdit ? (
        <>
          <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
            Tiền phạt (đ), 0 = không phạt
            <input type="number" inputMode="numeric" min={0} step={1000} value={money} onChange={(e) => setMoney(e.target.value)} aria-describedby="walkout-review-err" className={inputCls} />
          </label>
          <FieldError id="walkout-review-err" msg={bad} />
          <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
            Ghi chú
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Vd: đã nhắc nhở lần 2" className={inputCls} />
          </label>
          {undoing ? (
            <div className="space-y-space-xs rounded-xl bg-surface-container-low p-space-sm">
              <p className="text-body-sm text-on-surface">Bỏ ghi nhận này? Nhân viên trở lại "Đang làm", nếu ca đã quá 16 giờ thì thành "Quên tan ca".</p>
              <button type="button" disabled={busy} onClick={() => void send(() => undoWalkout(x.id), () => onDone(`Đã bỏ ghi nhận bỏ ca của ${name}.`))} className="cursor-pointer rounded-lg bg-error px-3 py-1.5 text-body-sm font-semibold text-on-error disabled:opacity-60">
                Xác nhận bỏ
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setUndoing(true)} className="cursor-pointer text-body-sm font-semibold text-primary hover:underline">
              Đánh dấu nhầm?
            </button>
          )}
        </>
      ) : (
        <p className="text-caption text-on-surface-variant">Bạn chỉ xem được lần này.</p>
      )}
    </Modal>
  )
}

/** Ca tới hết khách: chưa duyệt giờ ra thì chưa tính công. Không có ca nào thì ẩn cả khối. */
export function ShiftClosings({ onLogout, onChanged }: { onLogout: () => void; onChanged?: () => void }) {
  const { data, error, reload } = useLoad('closings', getClosings, onLogout)
  useSocketEvent('attendance:changed', reload)
  const [opened, setOpened] = useState<ShiftClosing | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  if (error) return <Banner msg={error} />
  if (!data?.items.length) return null
  const done = data.items.filter((x) => x.status === 'DONE')
  const card = (x: ShiftClosing) => {
    const title = `${x.shiftName} ${weekdayOf(x.workDate).toLowerCase()} ${dayMonth(x.workDate)}`
    const noPress = x.people.filter((p) => !p.decided && !p.closeAt && !p.pressedOutAt && !p.working).length
    return (
      <ReviewCard
        key={x.shiftId}
        people={[...new Map(x.people.map((p) => [p.staff.id, p.staff])).values()]}
        name={title}
        label={x.status === 'PENDING' ? `Duyệt giờ ${title}` : `Xem giờ đã duyệt ${title}`}
        lines={[
          `${new Set(x.people.map((p) => p.staff.id)).size} người, bắt đầu ${fmtTime(x.startAt)}`,
          x.people.map((p) => p.staff.fullName ?? 'Nhân viên').filter((n, i, all) => all.indexOf(n) === i).join(', '),
        ]}
        tags={x.status === 'DONE' ? pill(x.closedBy ? <><Who id={x.closedById} name={x.closedBy} size={16} /> duyệt</> : 'Đã duyệt') : x.working ? pill(`${x.working} người đang làm`) : noPress ? pill(`${noPress} người quên bấm tan ca`, true) : pill(`${x.waiting} người chờ duyệt`, true)}
        onOpen={() => {
          setNotice(null)
          setOpened(x)
        }}
      />
    )
  }
  return (
    <section aria-label="Duyệt giờ ca khuya" className="rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="mb-space-sm flex flex-wrap items-center justify-between gap-space-sm">
        <h2 className="text-headline-sm text-on-surface">Duyệt giờ ca khuya</h2>
        {done.length > 0 && (
          <button type="button" aria-expanded={showDone} onClick={() => setShowDone(!showDone)} className="cursor-pointer text-body-sm font-semibold text-primary hover:underline">
            {showDone ? 'Ẩn ca đã duyệt' : `Ca đã duyệt (${done.length})`}
          </button>
        )}
      </div>
      {notice && (
        <p role="status" className="mb-space-sm rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
          {notice}
        </p>
      )}
      <p className="mb-space-sm text-body-sm text-on-surface-variant">{data.pending ? 'Xem giờ ra của từng người. Duyệt xong giờ mới vào bảng lương.' : 'Các ca khuya đều đã duyệt giờ.'}</p>
      <ul className="grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">{data.items.filter((x) => x.status === 'PENDING').map(card)}</ul>
      {showDone && <ul className="mt-space-sm grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">{done.map(card)}</ul>}
      {opened && (
        <ClosingDialog
          shift={opened}
          onLogout={onLogout}
          onClose={() => setOpened(null)}
          onDone={(text) => {
            setOpened(null)
            setNotice(text)
            reload()
            onChanged?.()
          }}
        />
      )}
    </section>
  )
}

function ClosingDialog({ shift, onClose, onDone, onLogout }: { shift: ShiftClosing; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const locked = shift.lock !== null
  const editable = locked ? [] : shift.people.filter((p) => p.canEdit)
  // Giờ ra từng người: đã duyệt → giờ đã duyệt, chưa → giờ nhân viên bấm (quên bấm / đang làm thì để trống)
  const baseOf = (p: ClosingPerson) => p.closeAt ?? p.pressedOutAt
  const [times, setTimes] = useState<Record<string, string>>(() => Object.fromEntries(editable.map((p) => [p.attendanceId, baseOf(p) ? vnClock(baseOf(p)!) : ''])))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const { busy, error, send } = useSend(onLogout)
  // Không sửa thì giữ đúng giờ đã bấm (cả giây), sửa thì lấy giờ HH:mm đầu tiên sau lúc vào ca
  function endOf(p: ClosingPerson) {
    const t = times[p.attendanceId] ?? ''
    const base = baseOf(p)
    if (base && t === vnClock(base)) return base
    return /^\d{2}:\d{2}$/.test(t) ? afterCheckIn(p.checkInAt, t) : null
  }
  const changed = (p: ClosingPerson) => !p.closeAt || endOf(p) !== p.closeAt
  const filled = editable.filter((p) => times[p.attendanceId] && changed(p))

  function approve(list: ClosingPerson[]) {
    const next: Record<string, string> = {}
    for (const p of list) {
      const end = endOf(p)
      if (!end) next[p.attendanceId] = 'Nhập giờ ra.'
      else if (Date.parse(end) <= Date.parse(p.checkInAt)) next[p.attendanceId] = `Giờ ra phải sau giờ vào ca (${fmtTime(p.checkInAt)}).`
      else if (Date.parse(end) > Date.now()) next[p.attendanceId] = `Giờ này chưa tới. Chọn giờ từ ${fmtTime(p.checkInAt)} tới bây giờ.`
    }
    setErrors(next)
    if (Object.keys(next).length) return
    void send(
      () => setClosing(shift.shiftId, { people: list.map((p) => ({ attendanceId: p.attendanceId, endAt: endOf(p)! })) }),
      () => onDone(`Đã duyệt giờ ${list.length === 1 ? (list[0].staff.fullName ?? 'nhân viên') : `${list.length} người`}, ${shift.shiftName} ${dayMonth(shift.workDate)}. Giờ đã vào bảng lương.`),
    )
  }

  return (
    <Modal
      title={`Duyệt giờ ${shift.shiftName}`}
      subtitle={`${weekdayOf(shift.workDate)}, ${dayMonth(shift.workDate)}, bắt đầu ${fmtTime(shift.startAt)}`}
      icon="nights_stay"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        approve(filled)
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          {!locked && (
            <button type="submit" disabled={busy || !filled.length} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60">
              {busy ? 'Đang lưu…' : filled.length > 1 ? `Duyệt ${filled.length} người` : 'Duyệt'}
            </button>
          )}
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface-variant">
        {locked
          ? shift.lock === 'CLOSED'
            ? 'Lương tháng này đã chốt nên không đổi được giờ.'
            : 'Đã quá hạn quản lý nhập lương, cần chủ quán duyệt giờ.'
          : 'Giờ ra đúng thì duyệt luôn, chưa đúng thì sửa rồi duyệt. Công tính tới đúng giờ ra này.'}
      </p>
      <ul className="divide-y divide-surface-container">
        {shift.people.map((p) => {
          const name = p.staff.fullName ?? 'Nhân viên'
          const id = p.attendanceId
          const canEdit = !locked && p.canEdit
          const end = canEdit ? endOf(p) : p.closeAt
          const minutes = end ? Math.max(0, Math.floor((Date.parse(end) - Date.parse(p.payFrom)) / 60_000)) : 0
          const late = p.lateMinutes + p.excusedLateMinutes
          return (
            <li key={id} className="space-y-space-xs py-space-sm">
              <div className="flex flex-wrap items-center justify-between gap-space-sm">
                <span className="flex min-w-0 items-center gap-space-sm">
                  <Avatar id={p.staff.id} name={name} />
                  <span className="min-w-0 text-body-sm text-on-surface">
                    <span className="block font-semibold">{name}</span>
                    <span className="block text-caption text-on-surface-variant">
                      Vào {fmtTime(p.checkInAt)}, {late ? `trễ ${late} phút${p.lateMinutes ? '' : ' có phép'}` : 'đúng giờ'}
                    </span>
                    <span className="block text-caption text-on-surface-variant">{p.pressedOutAt ? `Bấm tan ca ${fmtTime(p.pressedOutAt)}` : p.working ? 'Chưa tan ca' : 'Quên bấm tan ca'}</span>
                  </span>
                </span>
                {canEdit ? (
                  <span className="flex items-center gap-space-sm">
                    <input
                      type="time"
                      aria-label={`Giờ ra của ${name}`}
                      aria-invalid={!!errors[id]}
                      aria-describedby={`closing-${id}-err`}
                      value={times[id]}
                      onChange={(e) => setTimes({ ...times, [id]: e.target.value })}
                      className={`${inputCls} !w-32`}
                    />
                    {changed(p) ? (
                      <button type="button" disabled={busy} aria-label={`Duyệt giờ của ${name}`} onClick={() => approve([p])} className="cursor-pointer rounded-lg bg-surface-container-high px-3 py-2 text-body-sm font-semibold text-on-surface hover:bg-surface-container-highest disabled:opacity-60">
                        Duyệt
                      </button>
                    ) : (
                      <span className="text-body-sm font-semibold text-emerald-300">Đã duyệt</span>
                    )}
                  </span>
                ) : (
                  <span className="text-right text-body-sm text-on-surface">
                    {p.decided ? (p.decided === 'WALKOUT' ? 'Đã ghi bỏ ca' : 'Đã sửa công riêng') : p.closeAt ? `Đã duyệt tới ${fmtTime(p.closeAt)}` : locked ? 'Chưa duyệt' : 'Cần người khác duyệt'}
                  </span>
                )}
              </div>
              {end && !p.decided && <p className="text-right text-caption text-on-surface-variant">Tính công {fmtDuration(minutes)}</p>}
              <FieldError id={`closing-${id}-err`} msg={errors[id]} />
              {canEdit && p.working && <p className="text-caption text-on-surface-variant">Người này chưa bấm tan ca. Nhập giờ ra và duyệt thì họ ra ca luôn.</p>}
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}
