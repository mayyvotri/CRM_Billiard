import { useState } from 'react'
import { archiveTaskTemplate, assignTask, createTaskTemplate, getTaskBoard, getTaskCandidates, saveTaskSettings, updateTaskTemplate } from '../../api/tasks'
import type { TaskBoard as Board, TaskItem, TaskTemplate } from '../../api/tasks'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import TaskReview from '../staff/TaskReview'
import { Notice, Pill } from '../staff/taskUi'
import { areaText, dayMonth, fmtRange, fmtVnd, weekdayOf } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import TaskStats from './TaskStats'
import TaskWeek from './TaskWeek'
import type { AdminPage } from './AdminLayout'
import { Avatar, Banner, CancelBtn, Modal, Tabs } from './adminUi'
import { inputCls } from './adminUiUtils'

// Màn "Quản lý nhiệm vụ" (28/12/2026): chủ quán + quản lý (shift.manage).
// - 3 loại nhiệm vụ (sửa 01/01/2027): mặc định (chọn ca + các khu, ai đứng khu đó thì tự có) · quản lý giao (kéo vào ca rồi chọn nhân viên, xong thì thôi) · nhiệm vụ thêm (đặt vào ngày + ca, nhân viên tự nhận).
// - Cài đặt: số nhiệm vụ thêm tối đa mỗi người mỗi ngày, người không được tự gắn việc. Chỉ tiêu tháng: TaskStats.
// - Chia tab: Lịch tuần (3 ca × 7 ngày, TaskWeek) · Chờ đánh giá · Danh sách nhiệm vụ (mỗi loại 1 bảng) · Kết quả tháng.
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
const MAX_NEEDED = 10
type Kind = 'daily' | 'assigned' | 'reward'
const kindOf = (t: TaskTemplate): Kind => (!t.mandatory ? 'reward' : t.repeat === 'DAILY' ? 'daily' : 'assigned')
const KINDS: { kind: Kind; title: string; text: string; hint: string }[] = [
  { kind: 'daily', title: 'Nhiệm vụ mặc định', text: 'Mặc định mỗi ngày', hint: 'Chọn ca và khu vực. Ai đứng khu đó trong ca thì tự có việc.' },
  { kind: 'assigned', title: 'Nhiệm vụ quản lý giao', text: 'Quản lý giao', hint: 'Bạn kéo vào ca rồi chọn nhân viên. Làm xong thì tuần sau không hiện lại.' },
  { kind: 'reward', title: 'Nhiệm vụ thêm', text: 'Nhiệm vụ thêm, nhân viên tự nhận', hint: 'Bạn đặt vào ngày và ca trên lịch tuần, ai có ca đó thì bấm nhận.' },
]
/** Mặc định: làm ca nào · Quản lý giao: đã giao, xong chưa · Nhiệm vụ thêm: đã đặt tới ngày nào, có ai nhận không */
function whenText(t: TaskTemplate, shifts: Board['shiftTemplates']) {
  const kind = kindOf(t)
  if (kind === 'daily') return !t.shiftTemplateIds?.length || shifts.every((s) => t.shiftTemplateIds.includes(s.id)) ? 'Mọi ca' : shifts.filter((s) => t.shiftTemplateIds.includes(s.id)).map((s) => s.name).join(', ')
  const { state = 'TODO', date = null } = t.progress ?? {}
  const day = date ? ` ${dayMonth(date)}` : ''
  if (kind === 'reward') return <Pill tone={state === 'TODO' && date ? 'bad' : state === 'DONE' ? 'good' : 'mute'}>{state === 'DONE' ? `Đã làm${day}` : state === 'DOING' ? `Đã đặt tới${day}` : date ? `Chưa ai nhận${day}` : 'Chưa đặt ngày'}</Pill>
  return <Pill tone={state === 'DONE' ? 'good' : state === 'DOING' ? 'mute' : 'bad'}>{state === 'DONE' ? `Đã xong${day}` : state === 'DOING' ? `Đã giao${day}` : date ? `Chưa xong${day}` : 'Chưa giao'}</Pill>
}
type Tab = 'week' | 'review' | 'list' | 'result'

export default function TaskBoard({ user, onLogout, onNavigate }: Props) {
  const { data, error, reload } = useLoad('taskBoard', getTaskBoard, onLogout)
  useSocketEvent('task:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  const [edit, setEdit] = useState<TaskTemplate | 'new' | null>(null)
  const [settings, setSettings] = useState(false)
  const [remove, setRemove] = useState<TaskTemplate | null>(null)
  const [assign, setAssign] = useState<TaskItem | null>(null)
  const [tab, setTab] = useState<Tab>('week')
  const [again, setAgain] = useState<TaskTemplate | null>(null) // bấm "Giao lại": sang Lịch tuần, cầm sẵn nhiệm vụ này
  const [pending, setPending] = useState<number | null>(null) // số việc chờ đánh giá, null = chưa tải xong
  const done = (text: string) => {
    setNotice(text)
    setEdit(null)
    setRemove(null)
    setAssign(null)
    setSettings(false)
    reload()
  }
  return (
    <AdminLayout page="taskBoard" title="Quản lý nhiệm vụ" note="Giao việc theo ca, đánh giá và xem kết quả tháng" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
          <Tabs
            label="Quản lý nhiệm vụ"
            value={tab}
            items={[
              { key: 'week', text: 'Lịch tuần', count: data?.unassigned ?? 0 }, // số việc cần quản lý giao
              { key: 'review', text: 'Chờ đánh giá', count: pending ?? 0 },
              { key: 'list', text: 'Danh sách nhiệm vụ' },
              { key: 'result', text: 'Kết quả tháng' },
            ]}
            onChange={(key) => {
              setTab(key)
              setAgain(null)
              setNotice(null)
            }}
          />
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
        {!data && !error && tab !== 'review' && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        {/* Luôn gắn để tab đếm được số việc chờ */}
        <div hidden={tab !== 'review'} className="space-y-space-md">
          <TaskReview onLogout={onLogout} onPending={setPending} onChanged={reload} />
          {pending === 0 && <p className={`${card} text-center text-body-sm text-on-surface-variant`}>Không có việc nào chờ bạn đánh giá.</p>}
        </div>
        {data && tab === 'week' && <TaskWeek templates={data.templates} start={again} onLogout={onLogout} onAssign={setAssign} onDone={done} onAdd={() => setEdit('new')} />}
        {data && tab === 'list' && (
          <>
            <p className="on-photo text-caption text-on-surface-variant">Nhiệm vụ thêm hết ca chưa ai nhận sẽ báo bạn và nằm ở "Chưa ai nhận" trong Lịch tuần để đặt lại hoặc giao thẳng.</p>
            <div className="grid grid-cols-1 items-start gap-space-lg xl:grid-cols-2">
              {KINDS.map(({ kind, title }) => (
                <TemplateTable
                  key={kind}
                  title={title}
                  kind={kind}
                  shifts={data.shiftTemplates}
                  rows={data.templates.filter((t) => kindOf(t) === kind)}
                  onEdit={setEdit}
                  onRemove={setRemove}
                  onAgain={(t) => {
                    setAgain(t)
                    setNotice(null)
                    setTab('week')
                  }}
                />
              ))}
            </div>
          </>
        )}
        {tab === 'result' && <TaskStats onLogout={onLogout} />}
      </div>
      {settings && data && <SettingsDialog data={data} onClose={() => setSettings(false)} onDone={done} onLogout={onLogout} />}
      {edit && data && <TemplateDialog data={data} template={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={(text) => {
        done(text)
        if (tab !== 'week') setTab('list') // lịch tuần có sẵn danh sách bên cạnh; tab khác thì mở danh sách để thấy việc vừa thêm
      }} onLogout={onLogout} />}
      {remove && <RemoveDialog template={remove} onClose={() => setRemove(null)} onDone={done} onLogout={onLogout} />}
      {assign && <AssignDialog task={assign} onClose={() => setAssign(null)} onDone={done} onLogout={onLogout} />}
    </AdminLayout>
  )
}

/** Bảng nhiệm vụ đã đặt: mỗi loại 1 bảng. */
function TemplateTable({ title, kind, rows, shifts, onEdit, onRemove, onAgain }: { title: string; kind: Kind; rows: TaskTemplate[]; shifts: Board['shiftTemplates']; onEdit: (t: TaskTemplate) => void; onRemove: (t: TaskTemplate) => void; onAgain: (t: TaskTemplate) => void }) {
  const head = 'p-space-sm text-left text-caption font-semibold whitespace-nowrap text-on-surface-variant'
  const cell = 'border-t border-surface-container p-space-sm align-middle whitespace-nowrap'
  const icon = 'inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg text-on-surface hover:bg-surface-container-high'
  return (
    <section aria-label={title} className={card}>
      <h2 className="flex items-center gap-space-sm text-headline-sm text-on-surface">
        {title} <Pill tone="mute">{rows.length}</Pill>
      </h2>
      {rows.length === 0 ? (
        <p className="text-body-sm text-on-surface-variant">Chưa có nhiệm vụ nào. Bấm "Thêm nhiệm vụ" ở góc trên để tạo.</p>
      ) : (
        <div className="overflow-x-auto">
          <table aria-label={title} className="w-full text-body-sm text-on-surface">
            <thead>
              <tr>
                <th scope="col" className={head}>Nhiệm vụ</th>
                <th scope="col" className={head}>{kind === 'daily' ? 'Ca làm' : 'Tình trạng'}</th>
                <th scope="col" className={`${head} hidden sm:table-cell`}>{kind === 'daily' ? 'Khu vực' : 'Số người'}</th>
                <th scope="col" className={head}>Thưởng</th>
                <th scope="col" className={head}>
                  <span className="sr-only">Sửa, bỏ</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <th scope="row" className="min-w-24 border-t border-surface-container p-space-sm text-left align-middle font-bold">
                    {t.name}
                    <span className="block text-caption font-normal text-on-surface-variant">
                      {t.positions.length ? `Khu ${areaText(t)}` : kind === 'daily' ? 'Mọi người trong ca' : 'Chung'}
                      {kind !== 'daily' && <span className="sm:hidden"> · {t.needed} người</span>}
                    </span>
                  </th>
                  <td className={kind === 'daily' ? cell.replace(' whitespace-nowrap', '') : cell}>
                    {whenText(t, shifts)}
                    {t.mandatory && t.progress?.state === 'DONE' && (
                      <button type="button" aria-label={`Giao lại ${t.name}`} onClick={() => onAgain(t)} className="mt-1 flex min-h-9 cursor-pointer items-center gap-1 rounded-lg bg-surface-container px-2 text-caption font-semibold hover:bg-surface-container-high">
                        <Icon name="replay" size={16} /> Giao lại
                      </button>
                    )}
                  </td>
                  <td className={`${cell} hidden sm:table-cell`}>{kind !== 'daily' ? `${t.needed} người` : t.positions.length ? `${t.positions.length} khu` : 'Cả ca'}</td>
                  <td className={cell}>{t.reward ? `${fmtVnd(t.reward)} / người` : 'Không'}</td>
                  <td className={`${cell} text-right`}>
                    <button type="button" aria-label={`Sửa ${t.name}`} title="Sửa" onClick={() => onEdit(t)} className={icon}>
                      <Icon name="edit" size={18} />
                    </button>
                    <button type="button" aria-label={`Bỏ ${t.name}`} title="Bỏ" onClick={() => onRemove(t)} className={icon}>
                      <Icon name="delete" size={18} />
                    </button>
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
        <p className="text-body-sm font-semibold text-on-surface">Số nhiệm vụ thêm tối đa mỗi người mỗi ngày</p>
        <Stepper value={max} max={20} unit="việc" onChange={setMax} />
        <p className="text-caption text-on-surface-variant">Không tính việc bắt buộc và việc bạn giao.</p>
      </div>
      <fieldset className="space-y-1">
        <legend className="text-body-sm font-semibold text-on-surface">Tự gắn việc mặc định cho</legend>
        <p className="text-caption text-on-surface-variant">Bỏ chọn người không phải làm việc mặc định, dù đứng khu đó. Việc đã gắn trước đó giữ nguyên.</p>
        {data.staff.map((s) => (
          <label key={s.id} className="flex min-h-10 cursor-pointer items-center gap-space-sm text-body-sm text-on-surface">
            <input type="checkbox" checked={!out.includes(s.id)} onChange={(e) => setOut(e.target.checked ? out.filter((id) => id !== s.id) : [...out, s.id])} className="h-4 w-4" />
            <Avatar id={s.id} name={s.fullName} size={28} />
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
  const [kind, setKind] = useState<Kind>(template ? kindOf(template) : 'daily')
  const [shiftIds, setShiftIds] = useState(() => {
    const kept = data.shiftTemplates.filter((s) => template?.shiftTemplateIds?.includes(s.id)).map((s) => s.id)
    return kept.length ? kept : data.shiftTemplates.map((s) => s.id) // chưa chọn = mọi ca
  })
  const [reward, setReward] = useState(template ? String(template.reward) : '')
  const [positionIds, setPositionIds] = useState(() => data.positions.filter((p) => template?.positions.some((x) => x.id === p.id)).map((p) => p.id))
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
        if (kind === 'daily' && data.shiftTemplates.length > 0 && !shiftIds.length) return setError('Chọn ít nhất 1 ca.')
        if (kind === 'daily' && data.positions.length > 0 && !positionIds.length) return setError('Chọn ít nhất 1 khu vực làm việc này.')
        const body = { name: name.trim(), description: description.trim() || null, mandatory: kind !== 'reward', repeat: kind === 'daily' ? ('DAILY' as const) : ('MANUAL' as const), reward: money, needed: kind === 'daily' ? Math.max(1, positionIds.length) : needed, positionIds, shiftTemplateIds: kind === 'daily' ? shiftIds : [] }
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
      <fieldset className="space-y-space-xs">
        <legend className="mb-1 text-body-sm font-semibold text-on-surface">Loại nhiệm vụ</legend>
        {KINDS.map((k) => (
          <label key={k.kind} className={`flex cursor-pointer items-start gap-space-sm rounded-lg px-space-md py-2 text-body-sm text-on-surface ${kind === k.kind ? 'bg-surface-container-high' : 'bg-surface-container'}`}>
            <input type="radio" name="loai-nhiem-vu" checked={kind === k.kind} onChange={() => setKind(k.kind)} className="mt-1 h-4 w-4" />
            <span>
              <b>{k.text}</b>
              <span className="block text-caption text-on-surface-variant">{k.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {kind === 'daily' && (
        <fieldset>
          <legend className="mb-1 text-body-sm font-semibold text-on-surface">Làm trong ca nào</legend>
          <div className="flex flex-wrap gap-space-xs">
            {data.shiftTemplates.map((s) => (
              <label key={s.id} className="flex min-h-11 cursor-pointer items-center gap-space-sm rounded-lg bg-surface-container px-space-md text-body-sm font-semibold text-on-surface">
                <input type="checkbox" checked={shiftIds.includes(s.id)} onChange={(e) => setShiftIds(e.target.checked ? [...shiftIds, s.id] : shiftIds.filter((id) => id !== s.id))} className="h-4 w-4" />
                {s.name}
              </label>
            ))}
          </div>
          <p className="mt-1 text-caption text-on-surface-variant">Mỗi ca có một việc riêng, đánh dấu hoàn thành riêng.</p>
        </fieldset>
      )}
      <fieldset>
        <legend className="mb-1 text-body-sm font-semibold text-on-surface">{kind === 'daily' ? 'Khu vực nào làm (chọn bao nhiêu khu cũng được)' : 'Chỉ dành cho khu vực (không bắt buộc)'}</legend>
        <div className="flex flex-wrap gap-space-xs">
          {data.positions.map((p) => (
            <label key={p.id} className="flex min-h-11 cursor-pointer items-center gap-space-sm rounded-lg bg-surface-container px-space-md text-body-sm font-semibold text-on-surface">
              <input type="checkbox" checked={positionIds.includes(p.id)} onChange={(e) => setPositionIds(e.target.checked ? [...positionIds, p.id] : positionIds.filter((id) => id !== p.id))} className="h-4 w-4" />
              {p.name}
            </label>
          ))}
        </div>
        <p className="mt-1 text-caption text-on-surface-variant">
          {data.positions.length === 0
            ? `Quán chưa có khu vực nào, tạo trong Thiết lập ca.${kind === 'daily' ? ' Tạm thời mọi người trong ca đều có việc này.' : ''}`
            : kind !== 'daily'
              ? 'Không chọn thì ai trong ca cũng làm được.'
              : positionIds.length > 1
                ? `Cần người của cả ${positionIds.length} khu, 1 người báo xong là xong cho cả nhóm. Hôm nào thiếu người thì ai có mặt vẫn làm, bạn sẽ thấy báo thiếu khu nào.`
                : 'Ai đứng khu này trong ca thì tự có việc. Hai người cùng khu thì làm chung, 1 người báo xong là đủ.'}
        </p>
      </fieldset>
      <label className={field}>
        Tiền thưởng mỗi người (đ)
        <input type="number" inputMode="numeric" min={0} step={1000} value={reward} onChange={(e) => setReward(e.target.value)} placeholder="0" className={inputCls()} />
      </label>
      {kind !== 'daily' && <div className="space-y-1">
        <p className="text-body-sm font-semibold text-on-surface">Số nhân viên cần</p>
        <Stepper value={needed} max={MAX_NEEDED} unit="người" onChange={setNeeded} />
        {needed > 1 && (
          <p className="text-caption text-on-surface-variant">
            Thiếu người thì người có mặt vẫn làm và báo xong được.{money > 0 && Number.isInteger(money) && ` Tổng thưởng tối đa mỗi lần: ${fmtVnd(money * needed)}.`}
          </p>
        )}
      </div>}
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
  const chosen = data?.flatMap((s) => s.staff).find((x) => x.id === picked.split('|')[1])
  return (
    <Modal
      title="Giao việc"
      people={chosen ? [chosen] : []}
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
      {data?.length === 0 && <p className="text-body-sm text-on-surface">{task.shift ? `Không còn ai khác trong ${task.shift.name} ngày ${dayMonth(task.shift.date)}.` : 'Chưa có ai được xếp vào ca phù hợp.'}</p>}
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
