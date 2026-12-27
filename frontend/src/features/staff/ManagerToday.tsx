import { useState } from 'react'
import { FLAG_LABEL, getDayBoard } from '../../api/attendance'
import type { DayRow } from '../../api/attendance'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Banner } from '../admin/adminUi'
import { fmtTime, vnDateKey } from '../customer/format'
import { AttendanceReview } from './AttendanceRequests'
import { LateReview } from './LateArrival'
import { DoubleReview, SwapReview } from './ShiftSwap'
import TaskReview from './TaskReview'
import { DAY_STATUS, fmtOvertime, fmtRange } from './workFormat'

// Dashboard quản lý (23/12/2026): phần chỉ quản lý (nhân viên có quyền shift.manage) thấy trên Dashboard của mình.
// - Ca hôm nay: ô số đang làm / chưa vào ca / đi trễ / quên tan ca / đơn chờ duyệt (bấm → màn Quản lý chấm công)
// - Nhân viên hôm nay: ai có ca, giờ ca, giờ vào / ra, trạng thái
// - Đơn chờ duyệt: duyệt / từ chối ngay (đơn của chính mình → cần chủ quán duyệt)
// Có người chấm công / gửi đơn → tự tải lại (Socket.IO "attendance:changed").

type Props = { meId: string; onLogout: () => void; onOpenBoard: () => void }

const cardCls = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'

export default function ManagerToday({ meId, onLogout, onOpenBoard }: Props) {
  const [today] = useState(() => vnDateKey(new Date()))
  const board = useLoad(`board-${today}`, (s) => getDayBoard(today, s), onLogout)
  useSocketEvent('attendance:changed', board.reload)
  // Số đơn chờ duyệt: khối Duyệt công tự tải rồi báo lên
  const [pending, setPending] = useState<number | null>(null)
  const [swaps, setSwaps] = useState(0) // yêu cầu đổi ca chờ duyệt
  const [doubles, setDoubles] = useState(0) // yêu cầu làm 2 ca trong ngày chờ duyệt
  const [lates, setLates] = useState(0) // đơn xin đến trễ còn phải xử lý
  const [tasks, setTasks] = useState(0) // nhiệm vụ đã báo xong, chờ duyệt
  const others = swaps + doubles + lates + tasks
  const s = board.data?.summary

  const tiles: { label: string; icon: string; value: number | null; alert?: boolean }[] = [
    { label: 'Đang làm', icon: 'groups', value: s ? s.working : null },
    { label: 'Chưa vào ca / Vắng', icon: 'person_off', value: s ? s.notIn : null, alert: !!s?.notIn },
    { label: 'Đi trễ', icon: 'running_with_errors', value: s ? s.late : null, alert: !!s?.late },
    { label: 'Quên tan ca', icon: 'notification_important', value: s ? s.missingOut : null, alert: !!s?.missingOut },
    { label: 'Đơn chờ duyệt', icon: 'pending_actions', value: pending === null ? null : pending + others, alert: !!pending || others > 0 },
  ]

  return (
    <div className="flex flex-col gap-space-md">
      <section aria-label="Ca hôm nay" className="space-y-space-sm">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
          <h2 className="text-headline-sm text-on-surface">Ca hôm nay</h2>
          <button type="button" onClick={onOpenBoard} className="flex cursor-pointer items-center gap-1 text-body-sm font-semibold text-primary hover:underline">
            Mở Quản lý chấm công <Icon name="arrow_forward" size={16} />
          </button>
        </div>
        <div className="stagger grid grid-cols-2 gap-space-md md:grid-cols-3 xl:grid-cols-5">
          {tiles.map((t) => (
            <button
              key={t.label}
              type="button"
              aria-label={t.label}
              onClick={onOpenBoard}
              className="card-hover cursor-pointer rounded-2xl bg-surface-container-lowest p-space-md text-left shadow-sm"
            >
              <span className="flex items-start justify-between gap-space-xs">
                <span className="text-body-sm font-medium text-on-surface-variant">{t.label}</span>
                <Icon name={t.icon} size={22} className={t.alert ? 'text-error' : 'text-primary'} />
              </span>
              <span className="block pt-space-sm text-kpi-number text-on-surface">{t.value ?? '–'}</span>
            </button>
          ))}
        </div>
      </section>

      <LateReview onLogout={onLogout} onPending={setLates} />
      <DoubleReview onLogout={onLogout} onPending={setDoubles} />
      <SwapReview onLogout={onLogout} onPending={setSwaps} />
      <TaskReview onLogout={onLogout} onPending={setTasks} />
      <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-2">
        <section aria-label="Nhân viên hôm nay" className={cardCls}>
          <h2 className="mb-space-md text-headline-sm text-on-surface">Nhân viên hôm nay</h2>
          <Banner msg={board.error} />
          {!board.data && !board.error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
          {board.data && board.data.rows.length === 0 && (
            <p className="rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant">Hôm nay chưa có ca nào được xếp và chưa có ai chấm công.</p>
          )}
          {board.data && board.data.rows.length > 0 && (
            <ul className="divide-y divide-surface-container">
              {board.data.rows.map((r) => (
                <StaffRow key={`${r.staff.id}-${r.checkInAt ?? r.plannedStartAt}`} r={r} />
              ))}
            </ul>
          )}
        </section>
        <AttendanceReview meId={meId} onLogout={onLogout} onPending={setPending} onChanged={board.reload} />
      </div>
    </div>
  )
}

function StaffRow({ r }: { r: DayRow }) {
  const name = r.staff.fullName ?? 'Tài khoản đã xoá'
  const st = DAY_STATUS[r.status]
  return (
    <li aria-label={name} className="flex flex-wrap items-center justify-between gap-space-sm py-space-sm">
      <div className="min-w-0">
        <p className="text-body-sm font-semibold text-on-surface">
          {name}
          {r.staff.position && <span className="font-normal text-on-surface-variant"> · {r.staff.position}</span>}
        </p>
        <p className="text-caption text-on-surface-variant">
          {r.shiftName ? `${r.shiftName} ` : ''}
          {fmtRange(r.plannedStartAt, r.plannedEndAt)}
          {r.checkInAt && ` · Vào ${fmtTime(r.checkInAt)}`}
          {r.checkOutAt && ` · Ra ${fmtTime(r.checkOutAt)}`}
        </p>
      </div>
      <div className="flex flex-wrap justify-end gap-1">
        <span className={`rounded-full px-2 py-0.5 text-caption font-semibold whitespace-nowrap ${st.cls}`}>{st.label}</span>
        {r.lateMinutes > 0 && <span className="rounded-full bg-tertiary-fixed px-2 py-0.5 text-caption font-semibold text-on-tertiary-fixed-variant">Trễ {r.lateMinutes} phút</span>}
        {!!r.excusedLateMinutes && <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-caption font-semibold text-on-surface">Trễ có phép {r.excusedLateMinutes} phút</span>}
        {r.lateUntil && <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-caption font-semibold text-on-surface">Xin đến {fmtTime(r.lateUntil)}</span>}
        {(r.flags ?? []).map((f) => (
          <span key={f} className="rounded-full bg-tertiary-fixed px-2 py-0.5 text-caption font-semibold whitespace-nowrap text-on-tertiary-fixed-variant">
            {f === 'OVERTIME_PENDING' ? `Tăng ca ${fmtOvertime(r.overtimeMinutes)} chờ duyệt` : FLAG_LABEL[f]}
          </span>
        ))}
      </div>
    </li>
  )
}
