import { useState } from 'react'
import type { FormEvent } from 'react'
import { FLAG_LABEL, getDayBoard } from '../../api/attendance'
import type { DayRowStatus } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { cancelShift, listShifts, scheduleShift } from '../../api/shifts'
import type { Shift } from '../../api/shifts'
import { listUsers } from '../../api/users'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { AttendanceReview } from '../staff/AttendanceRequests'
import { vnDateKey, fmtTime } from '../customer/format'
import { addDays, dayMonth, fmtDuration, fmtOvertime, fmtRange, mondayOf, vnToIso, weekdayOf } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn "Lịch & Chấm công" của chủ quán: xếp ca theo tuần + bảng công theo ngày.

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const STATUS: Record<DayRowStatus, { label: string; cls: string }> = {
  WORKING: { label: 'Đang làm', cls: 'bg-emerald-500/15 text-emerald-300' },
  CLOSED: { label: 'Đã tan ca', cls: 'bg-surface-container-high text-on-surface' },
  MISSING_OUT: { label: 'Quên tan ca', cls: 'bg-error-container text-on-error-container' },
  UPCOMING: { label: 'Chưa tới giờ', cls: 'bg-surface-container-high text-on-surface-variant' },
  NOT_IN: { label: 'Chưa vào ca', cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant' },
  ABSENT: { label: 'Vắng', cls: 'bg-error-container text-on-error-container' },
}
const primaryBtn = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60'
const stepBtn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'

export default function ShiftBoard({ user, onLogout, onNavigate }: Props) {
  const [tab, setTab] = useState<'schedule' | 'attendance'>('schedule')
  return (
    <AdminLayout page="shiftBoard" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div className="flex flex-wrap items-end justify-between gap-space-md">
          <div>
            <h1 className="text-headline-lg tracking-tight text-on-surface">Lịch &amp; Chấm công</h1>
            <p className="mt-1 text-body-sm text-on-surface-variant">Xếp ca cho nhân viên và theo dõi giờ vào ca, tan ca.</p>
          </div>
          <button type="button" onClick={() => onNavigate('attendanceQr')} className="flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-4 py-2 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high">
            <Icon name="qr_code_2" size={18} /> Mở mã QR chấm công
          </button>
        </div>
        <div role="tablist" aria-label="Lịch và chấm công" className="flex gap-space-sm border-b border-surface-container">
          {(
            [
              ['schedule', 'Xếp ca'],
              ['attendance', 'Bảng công'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              onClick={() => setTab(value)}
              className={`-mb-px cursor-pointer border-b-2 px-space-md py-space-sm text-body-sm font-semibold ${tab === value ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'schedule' ? (
          <Schedule onLogout={onLogout} />
        ) : (
          <>
            <AttendanceReview onLogout={onLogout} />
            <DayAttendance onLogout={onLogout} />
          </>
        )}
      </div>
    </AdminLayout>
  )
}

// ---------------- Xếp ca ----------------

function Schedule({ onLogout }: { onLogout: () => void }) {
  const [todayKey] = useState(() => vnDateKey(new Date()))
  const [monday, setMonday] = useState(() => mondayOf(todayKey))
  const [adding, setAdding] = useState<string | null>(null) // ngày đang thêm ca
  const [removing, setRemoving] = useState<Shift | null>(null)
  const { data, error, reload } = useLoad(monday, (s) => listShifts({ from: vnToIso(monday, '00:00'), to: vnToIso(addDays(monday, 7), '00:00') }, s), onLogout)
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i))
  return (
    <section aria-label="Lịch xếp ca" className="space-y-space-md">
      <div className="flex flex-wrap items-center gap-space-sm">
        <button type="button" aria-label="Xem tuần trước" onClick={() => setMonday((m) => addDays(m, -7))} className={stepBtn}>
          <Icon name="chevron_left" size={20} />
        </button>
        <span className="min-w-32 text-center text-body-sm font-semibold text-on-surface">
          {dayMonth(monday)} – {dayMonth(addDays(monday, 6))}
        </span>
        <button type="button" aria-label="Xem tuần sau" onClick={() => setMonday((m) => addDays(m, 7))} className={stepBtn}>
          <Icon name="chevron_right" size={20} />
        </button>
        <button type="button" onClick={() => setAdding(days.includes(todayKey) ? todayKey : monday)} className={`${primaryBtn} ml-auto`}>
          <Icon name="add" size={18} /> Xếp ca
        </button>
      </div>
      <Banner msg={error} />
      {!data && !error && (
        <p role="status" className="text-body-sm text-on-surface-variant">
          Đang tải lịch…
        </p>
      )}
      {data && (
        <ul className="grid grid-cols-1 gap-space-md md:grid-cols-2 xl:grid-cols-4">
          {days.map((d) => {
            const list = data.filter((s) => s.shiftDate === d).sort((a, b) => a.startAt.localeCompare(b.startAt))
            return (
              <li key={d} aria-label={`${weekdayOf(d)} ${dayMonth(d)}`} className={`space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm ${d === todayKey ? 'ring-1 ring-primary' : ''}`}>
                <div className="flex items-center justify-between">
                  <h2 className="text-body-semibold text-on-surface">
                    {weekdayOf(d)} <span className="text-caption text-on-surface-variant">{dayMonth(d)}</span>
                  </h2>
                  <button type="button" aria-label={`Xếp ca ${weekdayOf(d)} ${dayMonth(d)}`} onClick={() => setAdding(d)} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-primary hover:bg-surface-container">
                    <Icon name="add" size={18} />
                  </button>
                </div>
                {list.length === 0 && <p className="text-caption text-on-surface-variant">Chưa xếp ca.</p>}
                {list.map((s) => (
                  <div key={s.id} className="flex items-start justify-between gap-1 rounded-xl bg-surface-container-low p-space-sm">
                    <div className="min-w-0">
                      <p className="text-body-sm font-semibold text-on-surface">{s.name}</p>
                      <p className="text-caption text-on-surface-variant">{fmtRange(s.plannedStartAt ?? s.startAt, s.plannedEndAt)}</p>
                      <p className="text-caption text-on-surface">{s.staff.map((x) => x.fullName ?? 'Tài khoản đã xoá').join(', ')}</p>
                    </div>
                    {s.status === 'SCHEDULED' && (
                      <button type="button" aria-label={`Hủy ${s.name} ${dayMonth(d)}`} onClick={() => setRemoving(s)} className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container hover:text-error">
                        <Icon name="delete" size={16} />
                      </button>
                    )}
                  </div>
                ))}
              </li>
            )
          })}
        </ul>
      )}
      {adding && (
        <ShiftForm
          day={adding}
          onClose={() => setAdding(null)}
          onLogout={onLogout}
          onDone={() => {
            setAdding(null)
            reload()
          }}
        />
      )}
      {removing && (
        <CancelShiftDialog
          shift={removing}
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

function ShiftForm({ day, onClose, onDone, onLogout }: DialogProps & { day: string }) {
  const [f, setF] = useState({ name: 'Ca sáng', day, start: '08:00', end: '16:00' })
  const [picked, setPicked] = useState<string[]>([])
  const [invalid, setInvalid] = useState<{ name?: string; time?: string; staff?: string }>({})
  const staff = useLoad('staff', async () => (await listUsers({ limit: 100, status: 'ACTIVE' })).items.filter((u) => u.role === 'STAFF'), onLogout)
  const { busy, error, run } = useSubmit(onLogout)
  const overnight = f.end < f.start

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const errs = {
      ...(f.name.trim().length < 2 ? { name: 'Tên ca tối thiểu 2 ký tự' } : {}),
      ...(!f.day || !f.start || !f.end ? { time: 'Nhập đủ ngày và giờ' } : f.start === f.end ? { time: 'Giờ kết thúc phải khác giờ bắt đầu' } : {}),
      ...(!picked.length ? { staff: 'Chọn ít nhất 1 nhân viên' } : {}),
    }
    setInvalid(errs)
    if (busy || Object.keys(errs).length) return
    void run(
      () => scheduleShift({ name: f.name.trim(), startAt: vnToIso(f.day, f.start), plannedEndAt: vnToIso(overnight ? addDays(f.day, 1) : f.day, f.end), staffIds: picked }),
      onDone,
    )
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
          <button type="submit" disabled={busy} className={primaryBtn}>
            {busy ? 'Đang lưu…' : 'Lưu ca'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <div>
        <label className={label}>
          Tên ca
          <input value={f.name} maxLength={40} onChange={(e) => setF({ ...f, name: e.target.value })} className={`mt-1 ${inputCls(!!invalid.name)}`} />
        </label>
        <FieldError id="shift-name-err" msg={invalid.name} />
      </div>
      <div>
        <div className="grid grid-cols-1 gap-space-sm sm:grid-cols-3">
          <label className={label}>
            Ngày
            <input type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} className={`mt-1 ${inputCls(!!invalid.time)}`} />
          </label>
          <label className={label}>
            Bắt đầu
            <input type="time" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} className={`mt-1 ${inputCls(!!invalid.time)}`} />
          </label>
          <label className={label}>
            Kết thúc
            <input type="time" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} className={`mt-1 ${inputCls(!!invalid.time)}`} />
          </label>
        </div>
        {overnight && <p className="mt-1 text-caption text-on-surface-variant">Ca qua đêm, kết thúc vào hôm sau.</p>}
        <FieldError id="shift-time-err" msg={invalid.time} />
      </div>
      <fieldset>
        <legend className={label}>Nhân viên</legend>
        <Banner msg={staff.error} />
        {staff.loading && <p className="text-caption text-on-surface-variant">Đang tải danh sách…</p>}
        {staff.data?.length === 0 && <p className="text-caption text-on-surface-variant">Quán chưa có nhân viên nào đang hoạt động.</p>}
        <div className="mt-1 max-h-48 space-y-1 overflow-y-auto">
          {staff.data?.map((u) => (
            <label key={u.id} className="flex cursor-pointer items-center gap-space-sm rounded-lg bg-surface-container-low px-space-sm py-2 text-body-sm text-on-surface">
              <input type="checkbox" checked={picked.includes(u.id)} onChange={() => setPicked((p) => (p.includes(u.id) ? p.filter((x) => x !== u.id) : [...p, u.id]))} />
              {u.fullName}
              {u.position && <span className="text-caption text-on-surface-variant">{u.position}</span>}
            </label>
          ))}
        </div>
        <FieldError id="shift-staff-err" msg={invalid.staff} />
      </fieldset>
    </Modal>
  )
}

function CancelShiftDialog({ shift, onClose, onDone, onLogout }: DialogProps & { shift: Shift }) {
  const { busy, error, run } = useSubmit(onLogout)
  return (
    <Modal
      title="Hủy ca đã xếp?"
      icon="delete"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy) void run(() => cancelShift(shift.id), onDone)
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Giữ lại" />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error disabled:opacity-60">
            {busy ? 'Đang hủy…' : 'Hủy ca'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface">
        {shift.name}, {weekdayOf(shift.shiftDate)} {dayMonth(shift.shiftDate)}, {fmtRange(shift.plannedStartAt ?? shift.startAt, shift.plannedEndAt)}. Nhân viên trong ca sẽ không còn thấy ca này trên lịch.
      </p>
    </Modal>
  )
}

// ---------------- Bảng công ----------------

function DayAttendance({ onLogout }: { onLogout: () => void }) {
  const [date, setDate] = useState(() => vnDateKey(new Date()))
  const { data, error, reload } = useLoad(date, (s) => getDayBoard(date, s), onLogout)
  // Có người vừa quét mã → tải lại
  useSocketEvent('attendance:changed', reload)
  const s = data?.summary
  return (
    <section aria-label="Bảng công theo ngày" className="space-y-space-md">
      <div className="flex flex-wrap items-center gap-space-sm">
        <button type="button" aria-label="Xem ngày trước" onClick={() => setDate((d) => addDays(d, -1))} className={stepBtn}>
          <Icon name="chevron_left" size={20} />
        </button>
        <input type="date" aria-label="Ngày xem bảng công" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className={`${inputCls()} max-w-44`} />
        <button type="button" aria-label="Xem ngày sau" onClick={() => setDate((d) => addDays(d, 1))} className={stepBtn}>
          <Icon name="chevron_right" size={20} />
        </button>
        <button type="button" onClick={reload} className="ml-auto flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-3 py-2 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high">
          <Icon name="refresh" size={18} /> Làm mới
        </button>
      </div>
      {s && (
        <p aria-label="Tổng hợp ngày" className="text-body-sm text-on-surface-variant">
          Đang làm {s.working} · Đã tan ca {s.closed} · Đi trễ {s.late} · Chưa vào hoặc vắng {s.notIn} · Quên tan ca {s.missingOut}
          {s.review > 0 && ` · Cần xem lại ${s.review}`}
        </p>
      )}
      <Banner msg={error} />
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
                    <p className="font-semibold">{r.staff.fullName ?? 'Tài khoản đã xoá'}</p>
                    <p className="text-caption text-on-surface-variant">{[r.staff.employeeCode, r.staff.position].filter(Boolean).join(' · ')}</p>
                  </td>
                  <td className="px-space-md py-space-sm">
                    {r.shiftName && <p>{r.shiftName}</p>}
                    <p className="text-caption text-on-surface-variant">{fmtRange(r.plannedStartAt, r.plannedEndAt)}</p>
                  </td>
                  <td className="px-space-md py-space-sm">
                    {r.checkInAt ? fmtTime(r.checkInAt) : '–'}
                    {r.lateMinutes > 0 && <p className="text-caption text-on-tertiary-fixed-variant">Trễ {r.lateMinutes} phút</p>}
                  </td>
                  <td className="px-space-md py-space-sm">
                    {r.checkOutAt ? fmtTime(r.checkOutAt) : '–'}
                    {r.earlyMinutes > 0 && <p className="text-caption text-on-tertiary-fixed-variant">Sớm {r.earlyMinutes} phút</p>}
                  </td>
                  <td className="px-space-md py-space-sm">{r.workedMinutes ? fmtDuration(r.workedMinutes) : '–'}</td>
                  <td className="px-space-md py-space-sm">
                    <span className={`rounded-full px-2 py-0.5 text-caption font-semibold whitespace-nowrap ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
                    {(r.flags ?? []).map((f) => (
                      <p key={f} className="mt-1 text-caption whitespace-nowrap text-on-tertiary-fixed-variant">
                        {f === 'OVERTIME_PENDING' ? `Tăng ca ${fmtOvertime(r.overtimeMinutes)} chờ duyệt` : FLAG_LABEL[f]}
                      </p>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
