import { useState } from 'react'
import { archiveTaskTemplate, assignTask, createTaskTemplate, getTaskBoard, getTaskCandidates, saveTaskSettings, unassignTask, updateTaskTemplate } from '../../api/tasks'
import type { TaskBoard as Board, TaskItem, TaskRepeat, TaskTemplate } from '../../api/tasks'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { vnDateKey } from '../customer/format'
import TaskReview from '../staff/TaskReview'
import { Notice, Pill, TaskSummary } from '../staff/taskUi'
import { dayMonth, fmtRange, fmtVnd, weekdayOf } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import TaskStats from './TaskStats'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, Modal } from './adminUi'
import { inputCls } from './adminUiUtils'

// Màn "Quản lý nhiệm vụ" (28/12/2026): chủ quán + quản lý (shift.manage).
// - Đặt nhiệm vụ: bắt buộc / tự nguyện, mỗi ngày / mỗi tuần / 1 lần, tiền thưởng mỗi người, số người cần (cùng 1 ca),
//   chung cho mọi người hoặc riêng 1 khu vực (vị trí trong Thiết lập ca) / 1 ca. Việc bắt buộc hệ thống tự chia đều.
// - Cài đặt: số việc tự nguyện tối đa mỗi người mỗi ngày, người không được chia việc. Chỉ tiêu tháng: TaskStats.
// - Theo dõi việc đang mở, giao việc cho người trong ca, đánh giá việc đã báo xong (TaskReview), xem 14 ngày qua.

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; canManageShifts?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}
const card = 'space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60'
const primary = `${btn} bg-primary text-on-primary`
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`
const step = 'flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-40'
const field = 'block space-y-1 text-body-sm font-semibold text-on-surface'
const REPEAT: [TaskRepeat, string][] = [['DAILY', 'Mỗi ngày'], ['WEEKLY', 'Mỗi tuần'], ['ONCE', 'Một lần']]
const repeatText = (t: TaskTemplate) => (t.repeat === 'ONCE' && t.date ? `Ngày ${dayMonth(t.date)}` : REPEAT.find(([k]) => k === t.repeat)?.[1])
const MAX_NEEDED = 10

export default function TaskBoard({ user, onLogout, onNavigate }: Props) {
  const { data, error, reload } = useLoad('taskBoard', getTaskBoard, onLogout)
  useSocketEvent('task:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  const [edit, setEdit] = useState<TaskTemplate | 'new' | null>(null)
  const [settings, setSettings] = useState(false)
  const [remove, setRemove] = useState<TaskTemplate | null>(null)
  const [assign, setAssign] = useState<TaskItem | null>(null)
  const done = (text: string) => {
    setNotice(text)
    setEdit(null)
    setRemove(null)
    setAssign(null)
    setSettings(false)
    reload()
  }
  return (
    <AdminLayout page="taskBoard" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div className="flex flex-wrap items-end justify-between gap-space-md">
          <div>
            <h1 className="text-headline-lg tracking-tight text-on-surface">Quản lý nhiệm vụ</h1>
            <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">
              Việc bắt buộc được chia đều cho người có ca. Việc tự nguyện sau {data?.rules.mandatoryAfterDays ?? 3} ngày chưa đủ người nhận sẽ thành bắt buộc. Tiền thưởng tính theo mức hoàn thành bạn đánh giá.
            </p>
          </div>
          <div className="flex flex-wrap gap-space-xs">
            <button type="button" disabled={!data} onClick={() => setSettings(true)} className={plain}>
              <Icon name="tune" size={18} /> Cài đặt chia việc
            </button>
            <button type="button" disabled={!data} onClick={() => setEdit('new')} className={primary}>
              <Icon name="add" size={18} /> Thêm nhiệm vụ
            </button>
          </div>
        </div>
        <Banner msg={error} />
        <Notice text={notice} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        <TaskReview onLogout={onLogout} onChanged={reload} />
        {data && (
          <>
            <section aria-label="Việc đang mở" className={card}>
              <h2 className="text-headline-sm text-on-surface">Việc đang mở</h2>
              {data.open.length === 0 && <p className="text-body-sm text-on-surface-variant">Không có việc nào đang mở.</p>}
              <ul className="divide-y divide-surface-container">
                {data.open.map((t) => (
                  <OpenRow key={t.id} t={t} onAssign={() => setAssign(t)} onDone={done} onLogout={onLogout} />
                ))}
              </ul>
            </section>
            <section aria-label="Danh sách nhiệm vụ" className={card}>
              <h2 className="text-headline-sm text-on-surface">Danh sách nhiệm vụ</h2>
              {data.templates.length === 0 && <p className="text-body-sm text-on-surface-variant">Chưa có nhiệm vụ nào. Bấm "Thêm nhiệm vụ" để bắt đầu, ví dụ Lau kính, thưởng 5.000đ, cần 2 người.</p>}
              <ul className="divide-y divide-surface-container">
                {data.templates.map((t) => (
                  <li key={t.id} aria-label={`Nhiệm vụ ${t.name}`} className="flex flex-wrap items-center justify-between gap-space-sm py-space-sm">
                    <div>
                      <p className="flex flex-wrap items-center gap-space-xs text-body-sm font-bold text-on-surface">
                        {t.name} <Pill tone={t.mandatory ? 'warn' : 'mute'}>{t.mandatory ? 'Bắt buộc' : 'Tự nguyện'}</Pill>
                      </p>
                      <p className="text-caption text-on-surface-variant">
                        {t.positionName ? `Riêng ${t.positionName}` : 'Chung'}
                        {t.shiftTemplateName && `, chỉ ${t.shiftTemplateName}`} · {repeatText(t)} · {t.needed} người · {t.reward ? `thưởng ${fmtVnd(t.reward)} / người` : 'không thưởng'}
                      </p>
                    </div>
                    <div className="flex gap-space-xs">
                      <button type="button" aria-label={`Sửa ${t.name}`} onClick={() => setEdit(t)} className={plain}>
                        <Icon name="edit" size={16} /> Sửa
                      </button>
                      <button type="button" aria-label={`Bỏ ${t.name}`} onClick={() => setRemove(t)} className={plain}>
                        <Icon name="delete" size={16} /> Bỏ
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
            <TaskStats onLogout={onLogout} />
            {data.closed.length > 0 && (
              <section aria-label="14 ngày qua" className={card}>
                <h2 className="text-headline-sm text-on-surface">14 ngày qua</h2>
                <ul className="divide-y divide-surface-container">
                  {data.closed.map((t) => (
                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-space-sm py-space-xs">
                      <p className="text-body-sm text-on-surface">
                        {t.name}{' '}
                        <span className="text-on-surface-variant">
                          · {dayMonth(t.shift?.date ?? t.fromDate)}
                          {t.takers.length > 0 && ` · ${t.takers.map((x) => `${x.fullName ?? 'Nhân viên'} ${x.percent ?? 100}%`).join(', ')}`}
                        </span>
                      </p>
                      <Pill tone={t.status === 'DONE' ? 'good' : 'bad'}>{t.status === 'DONE' ? 'Đã xong' : 'Chưa làm'}</Pill>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
      {settings && data && <SettingsDialog data={data} onClose={() => setSettings(false)} onDone={done} onLogout={onLogout} />}
      {edit && data && <TemplateDialog data={data} template={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={done} onLogout={onLogout} />}
      {remove && <RemoveDialog template={remove} onClose={() => setRemove(null)} onDone={done} onLogout={onLogout} />}
      {assign && <AssignDialog task={assign} onClose={() => setAssign(null)} onDone={done} onLogout={onLogout} />}
    </AdminLayout>
  )
}

function OpenRow({ t, onAssign, onDone, onLogout }: { t: TaskItem; onAssign: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  return (
    <li aria-label={t.name} className="space-y-space-sm py-space-md">
      <TaskSummary t={t} showPeople={false} />
      {t.misses.map((x) => (
        <p key={`${x.id}-${x.shiftDate}`} className="text-caption text-on-surface">
          {x.fullName ?? 'Nhân viên'} {x.state === 'EXCUSED' ? 'được bỏ qua' : 'chưa làm'} ({x.shiftName} {dayMonth(x.shiftDate)})
        </p>
      ))}
      <Banner msg={error} />
      <div className="flex flex-wrap items-center gap-space-xs">
        {t.takers.map((x) => {
          const who = x.fullName ?? 'Nhân viên'
          return (
            <span key={x.id} className="inline-flex items-center gap-1 rounded-full bg-surface-container py-1 pr-1 pl-3 text-body-sm text-on-surface">
              {who}
              <Pill tone={x.status === 'APPROVED' ? 'good' : x.status === 'TAKEN' ? 'mute' : 'warn'}>{x.status === 'APPROVED' ? `${x.percent ?? 100}%` : x.status === 'REPORTED' ? 'Chờ đánh giá' : x.status === 'EXCUSE' ? 'Báo không kịp' : 'Đang làm'}</Pill>
              {x.status === 'TAKEN' && (
                <button type="button" aria-label={`Bỏ ${who} khỏi ${t.name}`} disabled={busy} onClick={() => void run(() => unassignTask(t.id, x.id), () => onDone(`Đã bỏ ${who} khỏi "${t.name}".`))} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full hover:bg-surface-container-high">
                  <Icon name="close" size={16} />
                </button>
              )}
            </span>
          )
        })}
        {t.left > 0 && (
          <button type="button" aria-label={`Giao việc ${t.name}`} onClick={onAssign} className={plain}>
            <Icon name="person_add" size={16} /> Giao việc (còn thiếu {t.left})
          </button>
        )}
      </div>
    </li>
  )
}

function SettingsDialog({ data, onClose, onDone, onLogout }: { data: Board; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const [max, setMax] = useState(data.settings.maxPerDay)
  const [out, setOut] = useState(data.settings.excludedIds)
  const { busy, error, run } = useAction(onLogout)
  return (
    <Modal
      title="Cài đặt chia việc"
      icon="tune"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        // Người đã nghỉ việc không còn trong danh sách thì bỏ luôn
        const excludedIds = out.filter((id) => data.staff.some((s) => s.id === id))
        void run(() => saveTaskSettings({ maxPerDay: max, excludedIds }), () => onDone('Đã lưu cài đặt chia việc.'))
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          <button type="submit" disabled={busy} className={primary}>
            {busy ? 'Đang lưu…' : 'Lưu cài đặt'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <div className="space-y-1">
        <p className="text-body-sm font-semibold text-on-surface">Số việc tự nguyện tối đa mỗi người mỗi ngày</p>
        <Stepper value={max} max={20} unit="việc" onChange={setMax} />
        <p className="text-caption text-on-surface-variant">Không tính việc bắt buộc và việc bạn giao.</p>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-body-sm font-semibold text-on-surface">Chia việc bắt buộc cho</legend>
        <p className="text-caption text-on-surface-variant">Bỏ chọn người không cần chia. Việc đã chia trước đó giữ nguyên.</p>
        {data.staff.map((s) => (
          <label key={s.id} className="flex min-h-10 cursor-pointer items-center gap-space-sm text-body-sm text-on-surface">
            <input type="checkbox" checked={!out.includes(s.id)} onChange={(e) => setOut(e.target.checked ? out.filter((id) => id !== s.id) : [...out, s.id])} className="h-4 w-4" />
            {s.fullName ?? 'Nhân viên'}
          </label>
        ))}
        {data.staff.length === 0 && <p className="text-body-sm text-on-surface-variant">Chưa có tài khoản nhân viên nào.</p>}
      </fieldset>
    </Modal>
  )
}

function Stepper({ value, max, unit, onChange }: { value: number; max: number; unit: string; onChange: (n: number) => void }) {
  return (
    <div className="flex items-center gap-space-sm">
      <button type="button" aria-label={`Bớt 1 ${unit}`} disabled={value <= 1} onClick={() => onChange(value - 1)} className={step}>
        <Icon name="remove" size={20} />
      </button>
      <span aria-live="polite" className="min-w-16 text-center text-body-lg font-bold text-on-surface">
        {value} {unit}
      </span>
      <button type="button" aria-label={`Thêm 1 ${unit}`} disabled={value >= max} onClick={() => onChange(value + 1)} className={step}>
        <Icon name="add" size={20} />
      </button>
    </div>
  )
}

function TemplateDialog({ data, template, onClose, onDone, onLogout }: { data: Board; template: TaskTemplate | null; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const [name, setName] = useState(template?.name ?? '')
  const [description, setDescription] = useState(template?.description ?? '')
  const [mandatory, setMandatory] = useState(template?.mandatory ?? false)
  const [repeat, setRepeat] = useState<TaskRepeat>(template?.repeat ?? 'DAILY')
  const [date, setDate] = useState(() => template?.date ?? vnDateKey(new Date()))
  const [reward, setReward] = useState(template ? String(template.reward) : '')
  const [positionId, setPositionId] = useState(template?.positionId ?? '')
  const [shiftTemplateId, setShiftTemplateId] = useState(template?.shiftTemplateId ?? '')
  const [needed, setNeeded] = useState(template?.needed ?? 1)
  const { busy, error, setError, run } = useAction(onLogout)
  const money = Number(reward || 0)
  return (
    <Modal
      title={template ? 'Sửa nhiệm vụ' : 'Thêm nhiệm vụ'}
      icon="task_alt"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return setError('Nhập tên nhiệm vụ.')
        if (!Number.isInteger(money) || money < 0) return setError('Tiền thưởng là số nguyên, không âm.')
        if (repeat === 'ONCE' && !date) return setError('Chọn ngày làm.')
        const body = { name: name.trim(), description: description.trim() || null, mandatory, repeat, date: repeat === 'ONCE' ? date : null, reward: money, needed, positionId: positionId || null, shiftTemplateId: shiftTemplateId || null }
        void run(() => (template ? updateTaskTemplate(template.id, body) : createTaskTemplate(body)), () => onDone(template ? `Đã lưu "${body.name}".` : `Đã thêm "${body.name}".`))
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          <button type="submit" disabled={busy} className={primary}>
            {busy ? 'Đang lưu…' : 'Lưu nhiệm vụ'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <label className={field}>
        Tên nhiệm vụ
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Lau kính" className={inputCls()} />
      </label>
      <label className={field}>
        Hướng dẫn (không bắt buộc)
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={500} className={inputCls()} />
      </label>
      <label className={field}>
        Lặp lại
        <select value={repeat} onChange={(e) => setRepeat(e.target.value as TaskRepeat)} className={inputCls()}>
          {REPEAT.map(([k, text]) => (
            <option key={k} value={k}>
              {text}
            </option>
          ))}
        </select>
      </label>
      {repeat === 'ONCE' && (
        <label className={field}>
          Ngày làm
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls()} />
        </label>
      )}
      <label className={field}>
        Khu vực
        <select value={positionId} onChange={(e) => setPositionId(e.target.value)} className={inputCls()}>
          <option value="">Chung, mọi người trong ca</option>
          {data.positions.map((p) => (
            <option key={p.id} value={p.id}>
              Riêng {p.name}
            </option>
          ))}
        </select>
        <span className="block text-caption font-normal text-on-surface-variant">Khu vực lấy từ các vị trí trong Thiết lập ca.</span>
      </label>
      <label className={field}>
        Ca làm
        <select value={shiftTemplateId} onChange={(e) => setShiftTemplateId(e.target.value)} className={inputCls()}>
          <option value="">Ca nào cũng được</option>
          {data.shiftTemplates.map((s) => (
            <option key={s.id} value={s.id}>
              Chỉ {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex cursor-pointer items-start gap-space-sm">
        <input type="checkbox" checked={mandatory} onChange={(e) => setMandatory(e.target.checked)} className="mt-1 h-4 w-4" />
        <span className="text-body-sm text-on-surface">
          Bắt buộc phải làm
          <span className="block text-caption text-on-surface-variant">
            {mandatory ? `Hệ thống tự chia cho người có ca. Hết ca chưa làm thì tính vào chỉ tiêu tháng của người được chia.` : 'Ai muốn thì nhận. Sau 3 ngày chưa đủ người sẽ thành bắt buộc.'}
          </span>
        </span>
      </label>
      <label className={field}>
        Tiền thưởng mỗi người (đ)
        <input type="number" inputMode="numeric" min={0} step={1000} value={reward} onChange={(e) => setReward(e.target.value)} placeholder="0" className={inputCls()} />
      </label>
      <div className="space-y-1">
        <p className="text-body-sm font-semibold text-on-surface">Số nhân viên cần</p>
        <Stepper value={needed} max={MAX_NEEDED} unit="người" onChange={setNeeded} />
        {needed > 1 && (
          <p className="text-caption text-on-surface-variant">
            {needed} người phải cùng 1 ca.{money > 0 && Number.isInteger(money) && ` Tổng thưởng tối đa mỗi lần: ${fmtVnd(money * needed)}.`}
          </p>
        )}
      </div>
    </Modal>
  )
}

function RemoveDialog({ template, onClose, onDone, onLogout }: { template: TaskTemplate; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  return (
    <Modal
      title="Bỏ nhiệm vụ"
      subtitle={template.name}
      icon="delete"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        void run(() => archiveTaskTemplate(template.id), () => onDone(`Đã bỏ "${template.name}".`))
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Giữ lại" />
          <button type="submit" disabled={busy} className={`${btn} bg-error text-on-error`}>
            Bỏ nhiệm vụ
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface">Nhiệm vụ này sẽ không xuất hiện nữa. Ai đã nhận vẫn làm tiếp và được tính thưởng, tiền thưởng cũ giữ nguyên.</p>
    </Modal>
  )
}

function AssignDialog({ task, onClose, onDone, onLogout }: { task: TaskItem; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { data, error } = useLoad(`taskCandidates-${task.id}`, (s) => getTaskCandidates(task.id, s), onLogout)
  const action = useAction(onLogout)
  const [picked, setPicked] = useState('') // "ca|người"
  return (
    <Modal
      title="Giao việc"
      subtitle={task.name}
      icon="person_add"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        const [shiftId, userId] = picked.split('|')
        const who = data?.flatMap((s) => s.staff).find((x) => x.id === userId)
        if (!who) return action.setError('Chọn nhân viên.')
        void action.run(() => assignTask(task.id, userId, shiftId), () => onDone(`Đã giao "${task.name}" cho ${who.fullName ?? 'nhân viên'}.`))
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          <button type="submit" disabled={action.busy || !data?.length} className={primary}>
            Giao việc
          </button>
        </>
      }
    >
      <Banner msg={error ?? action.error} />
      {!data && !error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
      {data?.length === 0 && <p className="text-body-sm text-on-surface">{task.shift ? `Không còn ai khác trong ${task.shift.name} ngày ${dayMonth(task.shift.date)}.` : 'Chưa có ca nào phù hợp trong 7 ngày tới.'}</p>}
      {!!data?.length && (
        <label className={field}>
          Nhân viên
          <select value={picked} onChange={(e) => setPicked(e.target.value)} className={inputCls()}>
            <option value="">Chọn người trong ca</option>
            {data.map((s) => (
              <optgroup key={s.id} label={`${s.name} ${weekdayOf(s.date).toLowerCase()} ${dayMonth(s.date)} (${fmtRange(s.startAt, s.endAt)})`}>
                {s.staff.map((x) => (
                  <option key={x.id} value={`${s.id}|${x.id}`}>
                    {x.fullName ?? 'Nhân viên'}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      )}
    </Modal>
  )
}
