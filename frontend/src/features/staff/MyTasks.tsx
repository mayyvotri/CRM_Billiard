import { useState } from 'react'
import { excuseTask, getMyTasks, reportTask, returnTask, takeTask } from '../../api/tasks'
import type { TaskItem, MyTask, MyTasks as MyTasksData, TaskShift } from '../../api/tasks'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner, CancelBtn, Modal, Tabs } from '../admin/adminUi'
import { inputCls } from '../admin/adminUiUtils'
import { vnDateKey } from '../customer/format'
import StaffLayout from './StaffLayout'
import { Notice, Pill, TaskSummary } from './taskUi'
import { areaText, dayMonth, fmtMonth, fmtRange, fmtVnd, weekdayOf } from './workFormat'

// Màn "Nhiệm vụ" của nhân viên (28/12/2026): việc của tôi, nhiệm vụ nhận thêm, thưởng tháng này.
// 31/12/2026 chia 3 tab: Việc của tôi (theo ngày) / Nhận thêm / Kết quả; mỗi việc 1 card gọn, bấm vào mở hộp chi tiết.
// 01/01/2027: việc bắt buộc tự có theo khu vực đứng trong ca (ngày chưa tới chỉ xem trước); nhiệm vụ thêm chỉ hiện của hôm nay và ngày mai, bấm nhận mới gắn vào mình.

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
const grid = 'grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3'
const myPart = (t: TaskItem) => t.takers.find((x) => x.mine)
const dayOf = (t: MyTask) => t.fromDate
type Tab = 'todo' | 'more' | 'result'

export default function MyTasks({ user, onLogout, onNavigate }: Props) {
  const { data, error, reload } = useLoad('myTasks', getMyTasks, onLogout)
  useSocketEvent('task:changed', reload)
  useSocketEvent('roster:changed', reload)
  const [today] = useState(() => vnDateKey(new Date()))
  const [tab, setTab] = useState<Tab>('todo')
  const [openId, setOpenId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const done = (text: string) => {
    setNotice(text)
    setOpenId(null)
    reload()
  }
  const mine = [...(data?.mine ?? [])].sort((a, b) => dayOf(a).localeCompare(dayOf(b)) || Number(b.mandatory) - Number(a.mandatory))
  const todo = mine.filter((t) => myPart(t)?.status === 'TAKEN')
  const waiting = mine.filter((t) => myPart(t)?.status !== 'TAKEN')
  const free = data?.available ?? []
  const opened = [...mine, ...free].find((t) => t.id === openId)

  const group = (title: string, items: MyTask[], hint?: string) =>
    items.length > 0 && (
      <section aria-label={title} className={card}>
        <h2 className="text-headline-sm text-on-surface">
          {title} <span className="text-body-sm font-normal text-on-surface-variant">· {items.length} việc</span>
        </h2>
        {hint && <p className="text-caption text-on-surface-variant">{hint}</p>}
        <ul className={grid}>
          {items.map((t) => (
            <TaskCard
              key={t.id}
              t={t}
              ready={dayOf(t) <= today}
              onOpen={() => {
                setNotice(null)
                setOpenId(t.id)
              }}
              onDone={done}
              onLogout={onLogout}
            />
          ))}
        </ul>
      </section>
    )
  const empty = (text: string) => <p className="rounded-2xl bg-surface-container-lowest p-space-lg text-center text-body-sm text-on-surface-variant shadow-sm">{text}</p>
  return (
    <StaffLayout page="myTasks" title="Nhiệm vụ" note={'Làm xong bấm "Báo xong" để quản lý đánh giá thưởng'} user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-md pb-space-xl">
        <Banner msg={error} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        {data && (
          <>
            <div className="grid grid-cols-2 gap-space-sm lg:grid-cols-3">
              <Tile label="Cần làm hôm nay" value={`${todo.filter((t) => dayOf(t) <= today).length} việc`} note={waiting.length ? `${waiting.length} việc chờ quản lý` : null} className="col-span-2 lg:col-span-1" />
              <Tile label={`Thưởng tháng ${fmtMonth(data.bonus.month)}`} region="Thưởng tháng này" value={fmtVnd(data.bonus.amount)} note={data.bonus.pending > 0 ? `Chờ đánh giá: ${fmtVnd(data.bonus.pending)}` : null} />
              <Tile label="Chỉ tiêu bắt buộc" region="Chỉ tiêu tháng này" value={data.stats.rate === null ? 'Chưa có' : `${data.stats.rate}%`} note={goalText(data)} />
            </div>
            <Tabs
              label="Nhiệm vụ của tôi"
              items={[
                { key: 'todo', text: 'Việc của tôi', count: todo.filter((t) => dayOf(t) <= today).length },
                { key: 'more', text: 'Nhận thêm', count: free.length },
                { key: 'result', text: 'Kết quả' },
              ]}
              value={tab}
              onChange={(key) => {
                setNotice(null)
                setTab(key)
              }}
            />
            <Notice text={notice} />
            {tab === 'todo' && (
              <>
                {!mine.length && empty('Bạn chưa có nhiệm vụ nào. Có ca làm thì việc của khu bạn đứng sẽ tự hiện ở đây.')}
                {group('Ca trước chưa báo xong', todo.filter((t) => dayOf(t) < today), 'Báo xong sớm, để quá hạn sẽ không được tính.')}
                {group('Hôm nay', todo.filter((t) => dayOf(t) === today))}
                {group('Sắp tới', todo.filter((t) => dayOf(t) > today), 'Việc theo lịch bạn đã đăng ký, tới ngày làm mới báo xong được.')}
                {group('Chờ quản lý', waiting, 'Bạn đã báo, không cần làm gì thêm.')}
              </>
            )}
            {tab === 'more' && (
              <>
                {!free.length && empty('Hôm nay và ngày mai chưa có nhiệm vụ thêm nào trong ca của bạn.')}
                {group('Nhận thêm hôm nay', free.filter((t) => dayOf(t) <= today), `Ai nhận trước được trước, mỗi ngày tối đa ${data.rules.maxPerDay} việc.`)}
                {group('Nhận thêm ngày mai', free.filter((t) => dayOf(t) > today))}
              </>
            )}
            {tab === 'result' &&
              (data.done.length ? (
                <section aria-label="Đã xong gần đây" className={card}>
                  <h2 className="text-headline-sm text-on-surface">Đã xong gần đây</h2>
                  <ul className="divide-y divide-surface-container">
                    {data.done.map((t) => (
                      <li key={t.id} className="flex items-center justify-between gap-space-sm py-space-sm text-body-sm text-on-surface">
                        <span>
                          {t.name}
                          {t.shift && <span className="text-on-surface-variant"> · {dayMonth(t.shift.date)}</span>}
                        </span>
                        <DoneResult t={t} />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : (
                empty('Chưa có việc nào được đánh giá gần đây.')
              ))}
          </>
        )}
      </div>
      {opened && <TaskDetail key={opened.id} t={opened} onClose={() => setOpenId(null)} onDone={done} onLogout={onLogout} />}
    </StaffLayout>
  )
}

function Tile({ label, region = label, value, note, className = '' }: { label: string; region?: string; value: string; note?: string | null; className?: string }) {
  return (
    <section aria-label={region} className={`rounded-2xl bg-surface-container-lowest p-space-md shadow-sm ${className}`}>
      <p className="text-body-sm font-medium text-on-surface-variant">{label}</p>
      <p className="text-kpi-number font-bold text-on-surface">{value}</p>
      {note && <p className="text-caption text-on-surface-variant">{note}</p>}
    </section>
  )
}

/** Card gọn 1 việc: tên, ca, nhãn. Bấm vào mở chi tiết; việc tới ngày làm (ready) thì có sẵn nút "Báo xong". */
function TaskCard({ t, ready, onOpen, onDone, onLogout }: { t: MyTask; ready: boolean; onOpen: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  const me = myPart(t)
  const taking = me?.status === 'TAKEN'
  return (
    <li aria-label={t.name} className={`flex flex-col rounded-xl border-l-4 bg-surface-container-low ${t.mandatory ? 'border-amber-400' : 'border-emerald-400'}`}>
      <button type="button" aria-label={`Xem chi tiết: ${t.name}`} onClick={onOpen} className="flex w-full flex-1 cursor-pointer flex-col gap-space-xs rounded-xl p-space-md text-left hover:bg-surface-container-high">
        <span className="flex w-full items-center justify-between gap-space-sm">
          <span className="min-w-0 text-body-sm font-bold text-on-surface">{t.name}</span>
          <Icon name="chevron_right" size={18} className="shrink-0 text-on-surface-variant" />
        </span>
        <span className="text-caption text-on-surface-variant">
          {t.onlyShift.name}, {weekdayOf(t.fromDate).toLowerCase()} {dayMonth(t.fromDate)}
          {t.positions.length > 0 && ` · ${areaText(t)}`}
        </span>
        <span className="flex flex-wrap gap-1">
          {t.mandatory && <Pill tone="warn">Bắt buộc</Pill>}
          {t.reward > 0 && <Pill tone="good">+{fmtVnd(t.reward)}</Pill>}
          {t.needed > 1 && t.repeat !== 'DAILY' && <Pill tone="mute">{t.takers.length}/{t.needed} người</Pill>}
          {taking && me.note && <Pill tone="bad">{me.excuseReason ? 'Không được bỏ qua' : 'Cần làm lại'}</Pill>}
          {me && !taking && <Pill tone="mute">{STATUS_TEXT[me.status]}</Pill>}
        </span>
      </button>
      {taking && ready && (
        <div className="space-y-space-xs px-space-md pb-space-md">
          <Banner msg={error} />
          <button type="button" aria-label={`Báo xong ${t.name}`} disabled={busy} onClick={() => void run(() => reportTask(t.id), () => onDone(reported(t)))} className={`${primary} w-full`}>
            <Icon name="check" size={16} /> Báo xong
          </button>
        </div>
      )}
    </li>
  )
}
const STATUS_TEXT = { TAKEN: '', REPORTED: 'Chờ quản lý đánh giá', EXCUSE: 'Đã báo không kịp, chờ quản lý', APPROVED: 'Phần của bạn đã được đánh giá' }
const reported = (t: MyTask) => `Đã báo xong "${t.name}"${t.takers.length > 1 ? ' cho cả nhóm đang trong ca' : ''}. Chờ quản lý đánh giá mức hoàn thành.`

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
const goalText = ({ stats: s }: MyTasksData) => (s.done + s.missed + s.excused ? `${s.done} việc đã làm · ${s.missed} việc chưa làm${s.excused > 0 ? ` · ${s.excused} việc được bỏ qua` : ''}` : null)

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

/** Hộp chi tiết 1 việc: nội dung đầy đủ + các nút nhận, báo xong, trả lại, không làm kịp. */
function TaskDetail({ t, onClose, onDone, onLogout }: { t: MyTask; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  const [excusing, setExcusing] = useState(false)
  const me = myPart(t)
  const shift = t.myShifts[0] // mỗi việc nằm ở đúng 1 ca của 1 ngày
  return (
    <Modal title={t.name} icon="task_alt" iconCls="bg-primary-container text-on-primary" onClose={onClose} onSubmit={(e) => e.preventDefault()} footer={<CancelBtn onClose={onClose} label="Đóng" />}>
      <TaskSummary t={t} showName={false} />
      {me?.note && (
        <p role="note" className="rounded-xl bg-tertiary-fixed px-space-md py-2 text-body-sm text-on-tertiary-fixed-variant">
          {me.excuseReason ? 'Quản lý không đồng ý bỏ qua' : 'Cần làm lại'}: {me.note}
        </p>
      )}
      <Banner msg={error} />
      {t.preview && <p className="text-body-sm text-on-surface">{t.positions.length ? `Việc của khu ${areaText(t)} bạn đứng.` : 'Việc chung của ca.'} Tới ngày làm mới báo xong được, đổi ca thì việc chuyển cho người thay bạn.</p>}
      {me?.status === 'TAKEN' && t.takers.length > 1 && <p className="text-body-sm text-on-surface">Việc chung: chỉ cần 1 người bấm "Báo xong" cho cả nhóm.</p>}
      {me?.status === 'TAKEN' && !t.preview && (
        <div className="flex flex-wrap items-center gap-space-xs">
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => reportTask(t.id), () => onDone(reported(t)))}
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
          {me.assigned && <p className="w-full text-caption text-on-surface-variant">{me.auto ? (t.positions.length ? `Việc của khu ${areaText(t)} bạn đứng.` : 'Việc chung của ca.') : 'Quản lý giao cho bạn.'} {t.mandatory && 'Hết ca chưa làm sẽ tính vào chỉ tiêu tháng.'}</p>}
        </div>
      )}
      {me && me.status !== 'TAKEN' && <p className="text-body-sm font-semibold text-on-surface">{STATUS_TEXT[me.status]}</p>}
      {!me && shift && (
        <div className="flex flex-wrap items-center gap-space-xs">
          <p className="flex-1 text-caption text-on-surface">Ca của bạn: {shiftText(shift)}</p>
          <button type="button" disabled={busy} onClick={() => void run(() => takeTask(t.id, shift.id), () => onDone(`Đã nhận "${t.name}" cho ${shiftText(shift)}.`))} className={primary}>
            Nhận việc
          </button>
        </div>
      )}
    </Modal>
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
  const [today] = useState(() => vnDateKey(new Date()))
  if (!data) return null
  const doing = data.mine.filter((t) => dayOf(t) <= today && myPart(t)?.status === 'TAKEN').length
  const free = data.available.length
  const parts = [doing > 0 && `${doing} việc cần làm hôm nay`, free > 0 && `${free} nhiệm vụ có thể nhận thêm`].filter(Boolean)
  if (!parts.length) return null
  return (
    <section aria-label="Nhiệm vụ của bạn" className="flex flex-col items-start justify-between gap-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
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
