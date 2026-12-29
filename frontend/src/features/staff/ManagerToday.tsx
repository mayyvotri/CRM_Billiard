import { useState } from 'react'
import type { ReactNode } from 'react'
import { FLAG_LABEL, getDayBoard } from '../../api/attendance'
import type { DayRow } from '../../api/attendance'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Banner, FilterChips, Tabs } from '../admin/adminUi'
import { fmtTime, vnDateKey } from '../customer/format'
import { AttendanceReview } from './AttendanceRequests'
import { LateReview } from './LateArrival'
import { DoubleReview, SwapReview } from './ShiftSwap'
import TaskReview from './TaskReview'
import { DAY_STATUS, fmtOvertime, fmtRange } from './workFormat'

// Dashboard quản lý (23/12/2026): phần chỉ quản lý (nhân viên có quyền shift.manage) thấy trên Dashboard của mình.
// 30/12/2026 chia 3 tab cho dễ nhìn (khung vào ca / tan ca luôn nằm trên):
// - Hôm nay: 4 ô số (bấm để lọc danh sách) + nhân viên hôm nay
// - Cần duyệt: xin trễ, làm 2 ca, đổi ca, nhiệm vụ, duyệt công; lọc theo loại. Đơn của chính mình → cần người khác duyệt
// - Công của tôi: children (EmployeeDashboard truyền vào)
// Các tab chỉ ẩn đi chứ không gỡ ra: số trên tab "Cần duyệt" luôn đúng dù đang xem tab khác.
// Có người chấm công / gửi đơn → tự tải lại (Socket.IO "attendance:changed").

type Props = { meId: string; onLogout: () => void; onOpenBoard: () => void; children: ReactNode }
type Tab = 'today' | 'review' | 'mine'
type Kind = 'late' | 'double' | 'swap' | 'task' | 'attendance'

const KINDS: { key: Kind; text: string }[] = [
  { key: 'late', text: 'Xin đến trễ' },
  { key: 'double', text: 'Làm 2 ca' },
  { key: 'swap', text: 'Đổi ca' },
  { key: 'task', text: 'Nhiệm vụ' },
  { key: 'attendance', text: 'Duyệt công' },
]
const TILES: { label: string; icon: string; key: 'working' | 'notIn' | 'late' | 'missingOut'; bad?: boolean; match: (r: DayRow) => boolean }[] = [
  { label: 'Đang làm', icon: 'groups', key: 'working', match: (r) => r.status === 'WORKING' },
  { label: 'Chưa vào ca / Vắng', icon: 'person_off', key: 'notIn', bad: true, match: (r) => r.status === 'NOT_IN' || r.status === 'ABSENT' },
  { label: 'Đi trễ', icon: 'running_with_errors', key: 'late', bad: true, match: (r) => r.lateMinutes > 0 },
  { label: 'Quên tan ca', icon: 'notification_important', key: 'missingOut', bad: true, match: (r) => r.status === 'MISSING_OUT' },
]
const cardCls = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const emptyCls = 'rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant'

export default function ManagerToday({ meId, onLogout, onOpenBoard, children }: Props) {
  const [today] = useState(() => vnDateKey(new Date()))
  const board = useLoad(`board-${today}`, (s) => getDayBoard(today, s), onLogout)
  useSocketEvent('attendance:changed', board.reload)
  const [tab, setTab] = useState<Tab>('today')
  const [tile, setTile] = useState<string | null>(null)
  const [kind, setKind] = useState<Kind | null>(null)
  // Số việc chờ của từng loại: mỗi khối tự tải rồi báo lên
  const [late, setLate] = useState(0)
  const [double, setDouble] = useState(0)
  const [swap, setSwap] = useState(0)
  const [task, setTask] = useState(0)
  const [attendance, setAttendance] = useState(0)
  const counts: Record<Kind, number> = { late, double, swap, task, attendance }
  const total = late + double + swap + task + attendance
  const waiting = KINDS.filter((k) => counts[k.key] > 0)
  // Loại đang lọc đã duyệt hết → quay về Tất cả
  const shown = kind && counts[kind] > 0 ? kind : null
  const hide = (k: Kind) => shown !== null && shown !== k

  const picked = TILES.find((t) => t.label === tile)
  const rows = board.data?.rows.filter((r) => !picked || picked.match(r)) ?? []

  return (
    <div className="flex flex-col gap-space-md">
      <Tabs
        label="Dashboard quản lý"
        items={[
          { key: 'today', text: 'Hôm nay' },
          { key: 'review', text: 'Cần duyệt', count: total },
          { key: 'mine', text: 'Công của tôi' },
        ]}
        value={tab}
        onChange={setTab}
      />

      <div hidden={tab !== 'today'} className="space-y-space-md">
        <section aria-label="Ca hôm nay" className="stagger grid grid-cols-2 gap-space-md xl:grid-cols-4">
          {TILES.map((t) => {
            const value = board.data?.summary[t.key]
            return (
              <button
                key={t.label}
                type="button"
                aria-label={t.label}
                aria-pressed={tile === t.label}
                onClick={() => setTile(tile === t.label ? null : t.label)}
                className={`card-hover cursor-pointer rounded-2xl bg-surface-container-lowest p-space-md text-left shadow-sm ${tile === t.label ? 'ring-2 ring-primary' : ''}`}
              >
                <span className="flex items-start justify-between gap-space-xs">
                  <span className="text-body-sm font-medium text-on-surface-variant">{t.label}</span>
                  <Icon name={t.icon} size={22} className={t.bad && value ? 'text-error' : 'text-primary'} />
                </span>
                <span className="block pt-space-sm text-kpi-number text-on-surface">{value ?? '–'}</span>
              </button>
            )
          })}
        </section>
        <section aria-label="Nhân viên hôm nay" className={cardCls}>
          <div className="mb-space-md flex flex-wrap items-center justify-between gap-space-sm">
            <h2 className="text-headline-sm text-on-surface">
              Nhân viên hôm nay{picked && <span className="text-body-sm font-normal text-on-surface-variant"> · {picked.label}</span>}
            </h2>
            <span className="flex flex-wrap gap-space-md">
              {picked && (
                <button type="button" onClick={() => setTile(null)} className="cursor-pointer text-body-sm font-semibold text-primary hover:underline">
                  Xem tất cả
                </button>
              )}
              <button type="button" onClick={onOpenBoard} className="flex cursor-pointer items-center gap-1 text-body-sm font-semibold text-primary hover:underline">
                Mở Quản lý chấm công <Icon name="arrow_forward" size={16} />
              </button>
            </span>
          </div>
          <Banner msg={board.error} />
          {!board.data && !board.error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
          {board.data && !rows.length && <p className={emptyCls}>{picked ? 'Không có ai.' : 'Hôm nay chưa có ca nào được xếp và chưa có ai chấm công.'}</p>}
          <ul className="grid gap-space-sm xl:grid-cols-2">
            {rows.map((r) => (
              <StaffRow key={`${r.staff.id}-${r.checkInAt ?? r.plannedStartAt}`} r={r} />
            ))}
          </ul>
        </section>
      </div>

      <div hidden={tab !== 'review'} className="space-y-space-md">
        {waiting.length > 1 && (
          <FilterChips label="Loại đơn" items={[{ key: null, text: 'Tất cả', note: String(total) }, ...waiting.map((k) => ({ ...k, note: String(counts[k.key]) }))]} value={shown} onChange={setKind} />
        )}
        <div className="empty:hidden" hidden={hide('late')}>
          <LateReview onLogout={onLogout} onPending={setLate} />
        </div>
        <div className="empty:hidden" hidden={hide('double')}>
          <DoubleReview onLogout={onLogout} onPending={setDouble} />
        </div>
        <div className="empty:hidden" hidden={hide('swap')}>
          <SwapReview onLogout={onLogout} onPending={setSwap} />
        </div>
        <div className="empty:hidden" hidden={hide('task')}>
          <TaskReview onLogout={onLogout} onPending={setTask} />
        </div>
        <div className="empty:hidden" hidden={hide('attendance')}>
          <AttendanceReview meId={meId} onLogout={onLogout} onPending={setAttendance} onChanged={board.reload} />
        </div>
      </div>

      <div hidden={tab !== 'mine'} className="space-y-space-md">
        {children}
      </div>
    </div>
  )
}

function StaffRow({ r }: { r: DayRow }) {
  const name = r.staff.fullName ?? 'Tài khoản đã xoá'
  const st = DAY_STATUS[r.status]
  return (
    <li aria-label={name} className="flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-surface-container-low px-space-md py-space-sm">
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
