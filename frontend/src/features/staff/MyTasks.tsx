import { useState } from 'react'
import { excuseTask, getMyTasks, reportTask, returnTask, takeTask } from '../../api/tasks'
import type { TaskItem, MyTask, MyTasks as MyTasksData, TaskShift } from '../../api/tasks'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner } from '../admin/adminUi'
import { inputCls } from '../admin/adminUiUtils'
import { vnDateKey } from '../customer/format'
import StaffLayout from './StaffLayout'
import { Notice, Pill, TaskSummary } from './taskUi'
import { dayMonth, fmtMonth, fmtRange, fmtVnd, weekdayOf } from './workFormat'

// Màn "Nhiệm vụ" của nhân viên (28/12/2026): việc của tôi, việc bắt buộc của ca tôi làm, việc nhận thêm, thưởng tháng này.
// Nhận việc bằng 1 ca của mình; việc nhiều người thì phải cùng ca với người nhận đầu tiên (máy chủ kiểm tra lại).

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const card = 'space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60'
const primary = `${btn} bg-primary text-on-primary`
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`
const shiftText = (s: TaskShift) => `${s.name}, ${weekdayOf(s.date).toLowerCase()} ${dayMonth(s.date)} (${fmtRange(s.startAt, s.endAt)})`

export default function MyTasks({ user, onLogout, onNavigate }: Props) {
  const { data, error, reload } = useLoad('myTasks', getMyTasks, onLogout)
  useSocketEvent('task:changed', reload)
  useSocketEvent('roster:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  const done = (text: string) => {
    setNotice(text)
    reload()
  }
  const list = (items: MyTask[]) => (
    <ul className="divide-y divide-surface-container">
      {items.map((t) => (
        <TaskRow key={t.id} t={t} onDone={done} onLogout={onLogout} />
      ))}
    </ul>
  )
  const empty = (text: string) => <p className="text-body-sm text-on-surface-variant">{text}</p>
  return (
    <StaffLayout page="myTasks" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div>
          <h1 className="text-headline-lg tracking-tight text-on-surface">Nhiệm vụ</h1>
          <p className="mt-1 text-body-sm text-on-surface-variant">Làm xong bấm "Báo xong". Quản lý đánh giá mức hoàn thành, tiền thưởng tính theo phần trăm đó và cộng vào lương.</p>
        </div>
        <Banner msg={error} />
        <Notice text={notice} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        {data && (
          <>
            <section aria-label="Thưởng tháng này" className={card}>
              <p className="text-caption font-semibold text-on-surface-variant">Thưởng nhiệm vụ tháng {fmtMonth(data.bonus.month)}</p>
              <p className="text-headline-xl font-bold text-on-surface">{fmtVnd(data.bonus.amount)}</p>
              {data.bonus.pending > 0 && <p className="text-body-sm text-on-surface">Chờ đánh giá: {fmtVnd(data.bonus.pending)}</p>}
            </section>
            <MyGoal data={data} />
            <section aria-label="Việc của tôi" className={card}>
              <h2 className="text-headline-sm text-on-surface">Việc của tôi</h2>
              {data.mine.length ? list(data.mine) : empty('Bạn chưa nhận nhiệm vụ nào.')}
            </section>
            {data.mandatory.length > 0 && (
              <section aria-label="Bắt buộc trong ca của bạn" className={card}>
                <h2 className="text-headline-sm text-on-surface">Bắt buộc trong ca của bạn</h2>
                <p className="text-caption text-on-surface">Những việc này còn thiếu người. Quản lý hoặc hệ thống sẽ phân, bạn cũng có thể nhận luôn.</p>
                {list(data.mandatory)}
              </section>
            )}
            <section aria-label="Bảng nhiệm vụ" className={card}>
              <h2 className="text-headline-sm text-on-surface">Bảng nhiệm vụ có thưởng</h2>
              <p className="text-caption text-on-surface-variant">Ai nhận trước được trước, mỗi ngày tối đa {data.rules.maxPerDay} việc.</p>
              {data.available.length ? list(data.available) : empty('Bảng đang trống.')}
            </section>
            {data.done.length > 0 && (
              <section aria-label="Đã xong gần đây" className={card}>
                <h2 className="text-headline-sm text-on-surface">Đã xong gần đây</h2>
                <ul className="divide-y divide-surface-container">
                  {data.done.map((t) => (
                    <li key={t.id} className="flex items-center justify-between gap-space-sm py-space-xs text-body-sm text-on-surface">
                      <span>
                        {t.name}
                        {t.shift && <span className="text-on-surface-variant"> · {dayMonth(t.shift.date)}</span>}
                      </span>
                      <DoneResult t={t} />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </StaffLayout>
  )
}

function DoneResult({ t }: { t: TaskItem }) {
  const me = t.takers.find((x) => x.mine)
  if (!me) return null
  return (
    <Pill tone={me.percent === 0 ? 'bad' : 'good'}>
      {me.percent ?? 100}%{!!me.amount && ` · +${fmtVnd(me.amount)}`}
      {t.reward > 0 && me.amount === 0 && ' · không thưởng'}
    </Pill>
  )
}

/** Chỉ tiêu việc bắt buộc trong tháng của tôi. */
function MyGoal({ data }: { data: MyTasksData }) {
  const s = data.stats
  if (!s.done && !s.missed && !s.excused) return null
  return (
    <section aria-label="Chỉ tiêu tháng này" className={card}>
      <p className="text-caption font-semibold text-on-surface-variant">Chỉ tiêu việc bắt buộc tháng {fmtMonth(data.bonus.month)}</p>
      <p className="text-headline-xl font-bold text-on-surface">{s.rate === null ? 'Chưa có' : `${s.rate}%`}</p>
      <p className="text-body-sm text-on-surface">
        {s.done} việc đã làm · {s.missed} việc chưa làm
        {s.excused > 0 && ` · ${s.excused} việc được bỏ qua`}
      </p>
    </section>
  )
}

/** Xin bỏ qua việc không làm kịp: quản lý đồng ý thì không tính vào chỉ tiêu. */
function ExcuseForm({ t, onClose, onDone, onLogout }: { t: MyTask; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const [reason, setReason] = useState('')
  const { busy, error, setError, run } = useAction(onLogout)
  return (
    <div className="w-full space-y-space-xs">
      <Banner msg={error} />
      <div className="flex flex-wrap gap-space-xs">
        <input aria-label="Lý do không làm kịp" placeholder="Vd: khách đông, không rời quầy được" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className={`${inputCls()} min-w-48 flex-1`} />
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (reason.trim().length < 3) return setError('Ghi lý do (tối thiểu 3 ký tự).')
            void run(() => excuseTask(t.id, reason.trim()), () => onDone(`Đã báo quản lý không làm kịp "${t.name}". Quản lý đồng ý thì không tính là chưa hoàn thành.`))
          }}
          className={primary}
        >
          Gửi quản lý
        </button>
        <button type="button" disabled={busy} onClick={onClose} className={plain}>
          Quay lại
        </button>
      </div>
    </div>
  )
}

function TaskRow({ t, onDone, onLogout }: { t: MyTask; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  const [picked, setPicked] = useState('')
  const [excusing, setExcusing] = useState(false)
  const me = t.takers.find((x) => x.mine)
  const shift = t.myShifts.find((s) => s.id === picked) ?? t.myShifts[0]
  return (
    <li aria-label={t.name} className="space-y-space-sm py-space-md">
      <TaskSummary t={t} />
      {me?.note && (
        <p role="note" className="rounded-xl bg-tertiary-fixed px-space-md py-2 text-body-sm text-on-tertiary-fixed-variant">
          {me.excuseReason ? 'Quản lý không đồng ý bỏ qua' : 'Cần làm lại'}: {me.note}
        </p>
      )}
      <Banner msg={error} />
      {me?.status === 'TAKEN' && (
        <div className="flex flex-wrap items-center gap-space-xs">
          <button
            type="button"
            disabled={busy || !t.staffed}
            onClick={() => void run(() => reportTask(t.id), () => onDone(`Đã báo xong "${t.name}". Chờ quản lý đánh giá mức hoàn thành.`))}
            className={primary}
          >
            <Icon name="check" size={16} /> Báo xong
          </button>
          {!me.assigned && (
            <button type="button" disabled={busy} onClick={() => void run(() => returnTask(t.id), () => onDone(`Đã trả lại "${t.name}".`))} className={plain}>
              Trả lại
            </button>
          )}
          {(t.mandatory || me.assigned) && !me.excuseReason && !excusing && (
            <button type="button" disabled={busy} onClick={() => setExcusing(true)} className={plain}>
              Không làm kịp
            </button>
          )}
          {excusing && <ExcuseForm t={t} onClose={() => setExcusing(false)} onDone={onDone} onLogout={onLogout} />}
          {!t.staffed && <p className="w-full text-caption text-on-surface">Còn thiếu {t.left} người cùng ca. Đủ người mới báo xong được.</p>}
          {me.assigned && <p className="w-full text-caption text-on-surface-variant">{me.auto ? (t.planned && t.position ? `Việc của khu ${t.position.name} bạn đứng.` : 'Hệ thống chia cho bạn.') : 'Quản lý giao cho bạn.'} {t.mandatory && 'Hết ca chưa làm sẽ tính vào chỉ tiêu tháng.'}</p>}
        </div>
      )}
      {me?.status === 'REPORTED' && <Pill tone="warn">Chờ quản lý đánh giá</Pill>}
      {me?.status === 'EXCUSE' && <Pill tone="warn">Đã báo không kịp, chờ quản lý</Pill>}
      {me?.status === 'APPROVED' && <Pill tone="good">Phần của bạn đã được đánh giá</Pill>}
      {!me && shift && (
        <div className="flex flex-wrap items-center gap-space-xs">
          {t.myShifts.length > 1 ? (
            <select aria-label={`Ca làm ${t.name}`} value={shift.id} onChange={(e) => setPicked(e.target.value)} className={`${inputCls()} min-w-48 flex-1`}>
              {t.myShifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {shiftText(s)}
                </option>
              ))}
            </select>
          ) : (
            <p className="flex-1 text-caption text-on-surface">Ca của bạn: {shiftText(shift)}</p>
          )}
          <button type="button" disabled={busy} onClick={() => void run(() => takeTask(t.id, shift.id), () => onDone(`Đã nhận "${t.name}" cho ${shiftText(shift)}.`))} className={primary}>
            Nhận việc
          </button>
        </div>
      )}
      {!me && !shift && <p className="text-caption text-on-surface-variant">{t.shift ? 'Chỉ người cùng ca này mới nhận chung được.' : t.position ? `Chỉ dành cho người đứng ${t.position.name}.` : 'Bạn chưa có ca nào phù hợp trong 7 ngày tới.'}</p>}
    </li>
  )
}

/** Trong hộp Tan ca: nhắc việc bắt buộc chưa báo xong. Không tải được thì bỏ qua, không chặn tan ca. */
export function UnfinishedTasks({ onLogout }: { onLogout: () => void }) {
  const { data } = useLoad('myTasks', getMyTasks, onLogout)
  const [today] = useState(() => vnDateKey(new Date()))
  const left = data?.mine.filter((t) => t.mandatory && t.shift && t.shift.date <= today && t.takers.some((x) => x.mine && x.status === 'TAKEN')) ?? []
  if (!left.length) return null
  return (
    <div role="note" className="space-y-1 rounded-xl bg-tertiary-fixed px-space-md py-space-sm text-body-sm text-on-tertiary-fixed-variant">
      <p className="font-bold">Còn {left.length} việc bắt buộc chưa báo xong</p>
      <p>{left.map((t) => t.name).join(', ')}</p>
      <p>Đóng hộp này, vào Nhiệm vụ để bấm "Báo xong" hoặc "Không làm kịp". Quá {data?.rules.reportGraceHours} tiếng sau giờ hết ca sẽ tính là chưa hoàn thành.</p>
    </div>
  )
}

/** Thẻ gọn trên Dashboard nhân viên. Không có việc gì thì không hiện. */
export function TaskReminder({ onLogout, onOpen }: { onLogout: () => void; onOpen: () => void }) {
  const { data, reload } = useLoad('myTasks', getMyTasks, onLogout)
  useSocketEvent('task:changed', reload)
  if (!data) return null
  const doing = data.mine.filter((t) => t.takers.some((x) => x.mine && x.status === 'TAKEN')).length
  const free = data.available.filter((t) => t.myShifts.length).length
  const parts = [doing > 0 && `${doing} việc đang nhận`, data.mandatory.length > 0 && `${data.mandatory.length} việc bắt buộc trong ca của bạn chưa đủ người`, free > 0 && `${free} việc có thể nhận thêm`].filter(Boolean)
  if (!parts.length) return null
  return (
    <section aria-label="Nhiệm vụ của bạn" className="flex flex-wrap items-center justify-between gap-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div>
        <h2 className="text-headline-sm text-on-surface">Nhiệm vụ</h2>
        <p className="text-body-sm text-on-surface">{parts.join(' · ')}</p>
      </div>
      <button type="button" onClick={onOpen} className={plain}>
        <Icon name="task_alt" size={18} /> Xem nhiệm vụ
      </button>
    </section>
  )
}
