import { useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { getTaskWeek, movePlannedTask, planTask, removeFromWeek, unassignTask } from '../../api/tasks'
import type { TaskItem, TaskRoster, TaskTemplate, WeekTask } from '../../api/tasks'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Pill, TaskSummary } from '../staff/taskUi'
import { addDays, areaText, dayMonth, fmtVnd, shortText, weekdayOf } from '../staff/workFormat'
import { Avatar, Banner, CancelBtn, Modal, Who } from './adminUi'

// Lịch tuần nhiệm vụ (tab đầu của Quản lý nhiệm vụ): 3 ca × 7 ngày (31/12/2026). Mỗi ô có:
// - Mặc định: ngày nào cũng làm, gắn sẵn vào ca + khu vực; ai đứng khu đó thì tự có việc. Ngày chưa tới chỉ xem trước theo lịch làm.
// - Được giao: quản lý kéo từ danh sách vào ô rồi chọn nhân viên trong lịch làm của ca đó. Ca chưa có ai thì không đặt được.
// - Nhận thêm (có thưởng): kéo vào ô, nhân viên có ca đó tự nhận hoặc giao thẳng; ca chưa có lịch làm vẫn đặt trước được (01/01/2027).
// Cột bên trái: "Chưa phân" (chưa giao, lần trước chưa xong) · "Chưa ai nhận" (nhiệm vụ thêm hết ca không ai nhận) · "Đang giao" · "Nhiệm vụ thêm".
// Thiếu người (cần 2 mà chỉ có 1) thì vẫn làm, ô ghi thêm "Chỉ có 1 người làm".
// Máy tính: kéo thả. Điện thoại / bàn phím: chạm chọn nhiệm vụ rồi chạm ô. Máy chủ kiểm tra lại mọi luật.

const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60'
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`
const stepBtn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'
const stickyCol = 'sticky left-0 z-10 bg-[#0f121c]'
const cellLine = 'border-t-2 border-outline-variant'

/** Thứ đang cầm: nhiệm vụ trong danh sách hoặc việc đã nằm trên lịch. areas: chỉ giao cho người đứng các khu này. free: nhiệm vụ thêm, nhân viên tự nhận được. */
type Held = { kind: 'template' | 'task'; id: string; name: string; needed: number; areas: string[]; free: boolean; picked: string[]; dragging: boolean }
type Person = TaskRoster['staff'][number]
type Cell = { date: string; shiftTemplateId: string }
type Ask = { h: Held; slot: Cell; where: string; people: Person[] }
/** start: vừa bấm "Giao lại" ở Danh sách nhiệm vụ, cầm sẵn nhiệm vụ đó */
type Props = { templates: TaskTemplate[]; start?: TaskTemplate | null; onLogout: () => void; onAssign: (t: TaskItem) => void; onDone: (text: string) => void; onAdd: () => void }

export default function TaskWeek({ templates, start = null, onLogout, onAssign, onDone, onAdd }: Props) {
  const [week, setWeek] = useState<string | undefined>(undefined) // undefined = tuần này
  const { data, error, reload } = useLoad(`taskWeek-${week ?? 'now'}`, (s) => getTaskWeek(week, s), onLogout)
  useSocketEvent('task:changed', reload)
  const [held, setHeld] = useState<Held | null>(() => (start ? { ...heldTemplate(start), dragging: false } : null))
  const [over, setOver] = useState<string | null>(null) // ô đang rê qua
  const [ask, setAsk] = useState<Ask | null>(null) // vừa thả vào ô, chờ chọn nhân viên
  const [openId, setOpenId] = useState<string | null>(null)
  const { busy, error: failed, run } = useAction(onLogout)
  const opened = data?.tasks.find((t) => t.id === openId) ?? null
  const done = (text: string) => {
    onDone(text)
    reload()
  }
  const days = data ? Array.from({ length: 7 }, (_, i) => addDays(data.weekStart, i)) : []
  const rows = data ? data.shifts.map((s) => ({ id: s.id, name: s.name, time: `${s.startTime} – ${s.endTime ?? 'hết khách'}` })) : []
  /** Người giao được việc đang cầm trong 1 ô: có lịch làm ca đó, đúng khu vực. */
  const peopleOf = (h: Held, slot: Cell) => (data?.roster.find((r) => r.date === slot.date && r.shiftTemplateId === slot.shiftTemplateId)?.staff ?? []).filter((p) => !h.areas.length || p.positionIds.some((id) => h.areas.includes(id)))
  const inTime = (h: Held | null, slot: Cell) => !!h && !!data && !busy && slot.date >= data.today && slot.date <= data.lastDate
  const save = ({ h, slot, where, people }: Ask, userIds: string[]) => {
    const names = people.filter((p) => userIds.includes(p.id)).map((p) => p.fullName ?? 'Nhân viên').join(', ')
    const place = { ...slot, userIds }
    setAsk(null)
    void run(() => (h.kind === 'task' ? movePlannedTask(h.id, place) : planTask(h.id, place)), () => done(names ? `Đã giao "${h.name}" cho ${names}, ${where}.` : `Đã đặt "${h.name}" vào ${where}, chờ nhân viên nhận.`))
  }
  const put = (h: Held, slot: Cell, where: string) => {
    setOver(null)
    setHeld(null)
    const people = peopleOf(h, slot)
    if (people.length) setAsk({ h, slot, where, people })
    else save({ h, slot, where, people }, []) // nhiệm vụ thêm đặt trước khi có lịch làm
  }
  const drag = (h: Omit<Held, 'dragging'>) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', h.name) // Firefox cần có dữ liệu mới cho kéo
      setHeld({ ...h, dragging: true })
    },
    onDragEnd: () => {
      setHeld(null)
      setOver(null)
    },
  })
  const picked = held && !held.dragging ? held : null
  const byHand = templates.filter((t) => t.mandatory && t.repeat !== 'DAILY')
  const todo = byHand.filter((t) => (t.progress?.state ?? 'TODO') === 'TODO')
  const doing = byHand.filter((t) => t.progress?.state === 'DOING')
  const free = templates.filter((t) => !t.mandatory)
  const nobodyTook = free.filter((t) => t.progress?.state === 'TODO' && t.progress.date)
  const pickCard = (h: Omit<Held, 'dragging'>, info: Info, tag: ReactNode) => {
    const on = picked?.kind === h.kind && picked.id === h.id
    return (
      <button key={h.id} type="button" aria-pressed={on} {...drag(h)} onClick={() => setHeld(on ? null : { ...h, dragging: false })} className={`${sideCard} cursor-grab active:cursor-grabbing ${on ? 'bg-primary-container text-on-primary' : 'bg-surface-container text-on-surface hover:bg-surface-container-high'}`}>
        <Icon name="drag_indicator" size={18} />
        <CardText name={h.name} info={info} tag={tag} />
      </button>
    )
  }
  return (
    <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-[14rem_minmax(0,1fr)]">
      <section aria-label="Nhiệm vụ để kéo" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm g31-solid xl:sticky xl:top-24 xl:max-h-[calc(100vh-7rem)] xl:overflow-y-auto">
        <p className="text-caption text-on-surface-variant">Kéo nhiệm vụ vào ca cần làm. Hoặc chạm để chọn, sau đó chạm ô trên lịch.</p>
        {templates.length === 0 && (
          <button type="button" onClick={onAdd} className={plain}>
            <Icon name="add" size={18} /> Thêm nhiệm vụ đầu tiên
          </button>
        )}
        {data && (
          <>
            <Group title="Chưa phân" count={todo.length} warn={todo.length > 0}>
              {todo.map((t) => pickCard(heldTemplate(t), about(t), <Pill tone={t.progress?.date ? 'bad' : 'warn'}>{t.progress?.date ? `Chưa xong ${dayMonth(t.progress.date)}, giao lại` : 'Chưa giao'}</Pill>))}
              {todo.length === 0 && <p className="text-caption text-on-surface-variant">Không còn việc nào cần giao.</p>}
            </Group>
            {nobodyTook.length > 0 && (
              <Group title="Chưa ai nhận" count={nobodyTook.length} warn>
                {nobodyTook.map((t) => pickCard(heldTemplate(t), about(t), <Pill tone="bad">{`Hết ca ${dayMonth(t.progress!.date!)}, đặt lại`}</Pill>))}
              </Group>
            )}
            {doing.length > 0 && (
              <Group title="Đang giao" count={doing.length}>
                {doing.map((t) => pickCard(heldTemplate(t), about(t), <Pill tone="good">{t.progress?.date ? `Đã giao ${dayMonth(t.progress.date)}` : 'Đã giao'}</Pill>))}
              </Group>
            )}
            {free.length > nobodyTook.length && (
              <Group title="Nhiệm vụ thêm" count={free.length - nobodyTook.length}>
                {free
                  .filter((t) => !nobodyTook.includes(t))
                  .map((t) => pickCard(heldTemplate(t), about(t), <Pill tone={t.progress?.state === 'DOING' ? 'good' : 'mute'}>{t.progress?.date ? `${t.progress.state === 'DOING' ? 'Đã đặt tới' : 'Đã làm'} ${dayMonth(t.progress.date)}` : 'Chưa đặt ngày'}</Pill>))}
              </Group>
            )}
          </>
        )}
      </section>

      <div className="min-w-0 space-y-space-sm">
        <Banner msg={error ?? failed} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        {data && (
          <div className="flex flex-wrap items-center gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
            <div className="flex flex-wrap items-center gap-space-sm">
            <button type="button" aria-label="Tuần trước" onClick={() => setWeek(addDays(data.weekStart, -7))} className={stepBtn}>
              <Icon name="chevron_left" size={20} />
            </button>
            <p aria-live="polite" className="min-w-32 text-center text-body-lg font-bold text-on-surface">
              {dayMonth(data.weekStart)} – {dayMonth(days[6])}
            </p>
            <button type="button" aria-label="Tuần sau" onClick={() => setWeek(addDays(data.weekStart, 7))} className={stepBtn}>
              <Icon name="chevron_right" size={20} />
            </button>
            {!days.includes(data.today) && (
              <button type="button" onClick={() => setWeek(undefined)} className={plain}>
                Về tuần này
              </button>
            )}
            </div>
          <ul aria-label="Chú thích màu" className="flex flex-wrap gap-space-xs">
            {(['done', 'doing', 'missed', 'empty', 'next'] as const).map((k) => (
              <li key={k} className={`pointer-events-none flex items-center gap-1 rounded-lg border-l-4 px-2 py-1 text-caption font-semibold text-on-surface ${STATE[k].box}`}>
                <Icon name={STATE[k].icon} size={16} className={STATE[k].ink} /> {STATE[k].text}: {data.tasks.filter((t) => stateOf(t, data) === k).length}
              </li>
            ))}
          </ul>
          </div>
        )}
        {picked && (
          <p role="status" className="flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
            <span>
              Đang chọn <b>{picked.name}</b>: chạm vào ca muốn đặt.
            </span>
            <button type="button" onClick={() => setHeld(null)} className={plain}>
              Thôi chọn
            </button>
          </p>
        )}
        {data && rows.length === 0 && <p className="rounded-2xl bg-surface-container-lowest p-space-lg text-body-sm text-on-surface">Quán chưa có ca làm nào. Mở Xếp lịch tuần, bấm Thiết lập ca để tạo ca trước.</p>}
        {data && rows.length > 0 && (
          <div className="overflow-x-auto rounded-2xl bg-surface-container-lowest shadow-sm">
            <table aria-label="Lịch tuần nhiệm vụ" className="w-full min-w-[56rem] table-fixed xl:min-w-[48rem] border-separate border-spacing-0">
              <thead>
                <tr>
                  <th scope="col" className={`${stickyCol} w-24 min-w-24 p-space-sm text-left text-caption font-semibold text-on-surface-variant`}>
                    Ca
                  </th>
                  {days.map((d) => (
                    <th key={d} scope="col" aria-current={d === data.today ? 'date' : undefined} className={`min-w-32 p-space-sm text-center text-body-sm font-bold ${d === data.today ? 'text-primary' : 'text-on-surface'} ${d < data.today ? 'opacity-50' : ''}`}>
                      {weekdayOf(d)}
                      <span className="block text-caption font-normal">{d === data.today ? `Hôm nay ${dayMonth(d)}` : dayMonth(d)}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <th scope="row" className={`${cellLine} ${stickyCol} p-space-sm text-left align-top text-body-sm font-bold text-on-surface`}>
                      {r.name}
                      <span className="block text-caption font-normal text-on-surface-variant">{r.time}</span>
                    </th>
                    {days.map((d) => {
                      const slot = { date: d, shiftTemplateId: r.id }
                      const key = `${d}|${r.id}`
                      const where = `${r.name} ${weekdayOf(d).toLowerCase()} ${dayMonth(d)}`
                      const open = inTime(held, slot)
                      const ok = open && !!held && (held.free || peopleOf(held, slot).length > 0)
                      const list = data.tasks.filter((t) => t.place.date === d && t.place.shiftTemplateId === r.id)
                      return (
                        <td
                          key={d}
                          data-slot={key}
                          onDragOver={(e) => {
                            if (!ok) return
                            e.preventDefault()
                            if (over !== key) setOver(key)
                          }}
                          onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((k) => (k === key ? null : k))
                          }}
                          onDrop={(e) => {
                            e.preventDefault()
                            if (held && ok) put(held, slot, where)
                          }}
                          className={`${cellLine} h-20 border-l border-l-outline-variant/40 p-1.5 align-top ${over === key && ok ? 'bg-emerald-500/25' : held?.dragging && ok ? 'bg-emerald-500/10' : ''}`}
                        >
                          <ul aria-label={where} className="space-y-1.5">
                            {PARTS.map(({ title, has }) => {
                              const part = list.filter(has)
                              return part.map((t, i) => (
                                <li key={t.id}>
                                  {i === 0 && <span className="mb-1 block text-caption font-semibold text-on-surface-variant">{title}</span>}
                                  <TaskCard t={t} state={stateOf(t, data)} onOpen={() => setOpenId(t.id)} drag={canMove(t) ? drag(heldTask(t)) : undefined} />
                                </li>
                              ))
                            })}
                          </ul>
                          {open && !ok && <p className="mt-1.5 px-1 text-caption text-on-surface-variant">{held?.areas.length ? 'Chưa có ai đứng khu này' : 'Chưa có lịch làm'}</p>}
                          {picked && ok && (
                            <button type="button" aria-label={`Đặt "${picked.name}" vào ${where}`} onClick={() => put(picked, slot, where)} className="mt-1.5 flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg border border-dashed border-emerald-500/60 px-2 py-2 text-caption font-semibold text-emerald-300 hover:bg-emerald-500/15">
                              <Icon name="add" size={16} /> Đặt vào đây
                            </button>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-caption text-on-surface-variant">Việc mặc định tự gắn cho người đứng khu đó trong ca, đổi ca thì việc theo người thay. Nhiệm vụ thêm: nhân viên chỉ thấy của hôm nay và ngày mai.</p>
      </div>

      {ask && <PeopleDialog ask={ask} onClose={() => setAsk(null)} onPick={(ids) => save(ask, ids)} />}
      {opened && (
        <Modal title={opened.name} subtitle={`${weekdayOf(opened.place.date)} ${dayMonth(opened.place.date)}`} icon="task_alt" iconCls="bg-primary-container text-on-primary" onClose={() => setOpenId(null)} onSubmit={(e) => e.preventDefault()} footer={<CancelBtn onClose={() => setOpenId(null)} label="Đóng" />}>
          <TaskDetail
            t={opened}
            onAssign={() => {
              setOpenId(null)
              onAssign(opened)
            }}
            onMove={() => {
              setOpenId(null)
              setHeld({ ...heldTask(opened), dragging: false })
            }}
            onDone={(text) => {
              setOpenId(null)
              done(text)
            }}
            onLogout={onLogout}
          />
        </Modal>
      )}
    </div>
  )
}

type Info = (string | false | null | undefined)[]
const sideCard = 'flex w-52 shrink-0 items-start gap-1 rounded-lg px-2 py-2 text-left xl:w-full'
const about = (t: TaskTemplate): Info => [areaText(t), t.needed > 1 && `${t.needed} người`, t.reward > 0 && fmtVnd(t.reward)]
const heldTemplate = (t: TaskTemplate) => ({ kind: 'template' as const, id: t.id, name: t.name, needed: t.needed, areas: t.positions.map((p) => p.id), free: !t.mandatory, picked: [] })
const isDefault = (t: WeekTask) => t.mandatory && t.repeat === 'DAILY'
/** 3 nhóm việc trong 1 ô */
const PARTS = [
  { title: 'Mặc định', has: isDefault },
  { title: 'Được giao', has: (t: WeekTask) => t.mandatory && !isDefault(t) },
  { title: 'Nhận thêm', has: (t: WeekTask) => !t.mandatory },
]

/** Chọn nhân viên trong ca vừa đặt, tối đa đủ số người cần. Nhiệm vụ thêm không chọn ai thì để nhân viên tự nhận. */
function PeopleDialog({ ask: { h, where, people }, onClose, onPick }: { ask: Ask; onClose: () => void; onPick: (ids: string[]) => void }) {
  const [ids, setIds] = useState(() => (people.length === 1 && !h.free ? [people[0].id] : h.picked.filter((id) => people.some((p) => p.id === id))))
  const one = h.needed === 1
  return (
    <Modal
      title="Giao cho ai?"
      subtitle={`${h.name} · ${where}`}
      icon="person_add"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (ids.length || h.free) onPick(ids)
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Thôi" />
          <button type="submit" disabled={!ids.length && !h.free} className={`${btn} bg-primary text-on-primary`}>
            {ids.length || !h.free ? 'Giao việc' : 'Đặt lên lịch'}
          </button>
        </>
      }
    >
      <fieldset className="space-y-space-xs">
        <legend className="mb-1 text-body-sm font-semibold text-on-surface">Nhân viên làm ca này{!one && ` (cần ${h.needed} người)`}</legend>
        {h.free && (
          <label className={`flex min-h-12 cursor-pointer items-center gap-space-sm rounded-lg px-space-md text-body-sm font-semibold ${ids.length ? 'bg-surface-container text-on-surface hover:bg-surface-container-high' : 'bg-primary-container text-on-primary'}`}>
            <input type={one ? 'radio' : 'checkbox'} name="nguoi-lam" checked={!ids.length} onChange={() => setIds([])} className="h-4 w-4" />
            Để nhân viên tự nhận
          </label>
        )}
        {people.map((p) => {
          const on = ids.includes(p.id)
          return (
            <label key={p.id} className={`flex min-h-12 cursor-pointer items-center gap-space-sm rounded-lg px-space-md text-body-sm font-semibold ${on ? 'bg-primary-container text-on-primary' : 'bg-surface-container text-on-surface hover:bg-surface-container-high'}`}>
              <input type={one ? 'radio' : 'checkbox'} name="nguoi-lam" checked={on} disabled={!one && !on && ids.length >= h.needed} onChange={() => setIds(one ? [p.id] : on ? ids.filter((x) => x !== p.id) : [...ids, p.id])} className="h-4 w-4" />
              <Avatar id={p.id} name={p.fullName} size={28} />
              {p.fullName ?? 'Nhân viên'}
            </label>
          )
        })}
      </fieldset>
      {!one && ids.length > 0 && ids.length < h.needed && <p className="text-caption text-on-surface-variant">Còn thiếu {h.needed - ids.length} người. Người được giao vẫn làm và báo xong được, bạn giao thêm sau cũng được.</p>}
    </Modal>
  )
}

function Group({ title, count, warn = false, children }: { title: string; count: number; warn?: boolean; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="space-y-space-xs">
      <h3 className="flex items-center gap-1 text-caption font-bold text-on-surface">
        {title} <Pill tone={warn ? 'bad' : 'mute'}>{count}</Pill>
      </h3>
      <div className="flex gap-space-xs overflow-x-auto pb-1 xl:flex-col xl:overflow-visible">{children}</div>
    </div>
  )
}

function CardText({ name, info, tag }: { name: string; info: Info; tag: ReactNode }) {
  const text = info.filter(Boolean).join(' · ')
  return (
    <span className="min-w-0 space-y-1">
      <span className="block text-body-sm font-semibold break-words">{name}</span>
      {text && <span className="block text-caption opacity-80">{text}</span>}
      <span className="flex flex-wrap">{tag}</span>
    </span>
  )
}

/** Dời, đổi người được khi việc do quản lý giao và chưa ai báo xong. */
const canMove = (t: WeekTask) => !!t.planned && t.status === 'OPEN' && t.takers.every((x) => x.status === 'TAKEN') && !t.misses.length
const heldTask = (t: WeekTask) => ({ kind: 'task' as const, id: t.id, name: t.name, needed: t.needed, areas: t.positions.map((p) => p.id), free: !t.mandatory, picked: t.takers.map((x) => x.id) })

type StateKey = 'done' | 'doing' | 'missed' | 'empty' | 'next'
/** Màu cả ô theo tình trạng, kèm biểu tượng + chữ đậm để không chỉ dựa vào màu. */
const STATE: Record<StateKey, { text: string; icon: string; box: string; ink: string }> = {
  done: { text: 'Đã hoàn thành', icon: 'check_circle', box: 'border-emerald-400 bg-emerald-500/25 hover:bg-emerald-500/35', ink: 'text-emerald-300' },
  doing: { text: 'Đang làm', icon: 'hourglass_top', box: 'border-amber-400 bg-amber-500/25 hover:bg-amber-500/35', ink: 'text-amber-300' },
  missed: { text: 'Chưa hoàn thành', icon: 'cancel', box: 'border-red-400 bg-red-500/30 hover:bg-red-500/40', ink: 'text-red-200' },
  empty: { text: 'Chưa có người thực hiện', icon: 'person_off', box: 'border-orange-400 bg-orange-500/20 hover:bg-orange-500/30', ink: 'text-orange-200' },
  next: { text: 'Chưa tới lượt', icon: 'schedule', box: 'border-outline-variant bg-surface-container hover:bg-surface-container-high', ink: 'text-on-surface-variant' },
}
const vnTime = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(11, 16)

/** Đang làm = đã có người và ca đã bắt đầu, hoặc đã báo xong chờ đánh giá. Có người nhưng chưa tới ca thì vẫn là "chưa tới lượt". */
function stateOf(t: WeekTask, week: { today: string; shifts: { id: string; startTime: string }[] }): StateKey {
  if (t.status === 'DONE') return 'done'
  if (t.status === 'MISSED') return 'missed'
  if (t.nobody) return 'empty'
  if (t.takers.some((x) => x.status !== 'TAKEN')) return 'doing'
  const start = week.shifts.find((s) => s.id === t.place.shiftTemplateId)?.startTime ?? '00:00'
  const started = t.place.date < week.today || (t.place.date === week.today && start <= vnTime())
  return t.takers.length && started ? 'doing' : 'next'
}

/** Tên người chưa làm việc này (31/12/2026). Làm hụt ở ngày khác với ô đang xem thì ghi kèm ngày. */
function notDone(t: WeekTask) {
  const on = (date: string) => (date === t.place.date ? '' : ` ${dayMonth(date)}`)
  const list = [
    ...t.misses.map((x) => ({ key: `${x.id}-${x.shiftDate}-${x.shiftName}`, id: x.id, name: x.fullName ?? 'Nhân viên', note: `${x.state === 'EXCUSED' ? 'được bỏ qua' : 'chưa làm'}${on(x.shiftDate)}` })),
    ...(t.dropped ?? []).map((x) => ({ key: `${x.id}-${x.shiftDate}-${x.shiftName}-d`, id: x.id, name: x.fullName ?? 'Nhân viên', note: `không vào ca${on(x.shiftDate)}` })),
  ]
  return [...new Map(list.map((x) => [x.key, x])).values()]
}

/** 1 việc trên lịch: tên, loại, ai làm, ai chưa làm, tình trạng (tô màu cả ô). */
function TaskCard({ t, state, onOpen, drag }: { t: WeekTask; state: StateKey; onOpen: () => void; drag?: object }) {
  const s = STATE[state]
  const undone = notDone(t)
  const text =
    state === 'missed' && !t.mandatory ? 'Không ai làm'
    : state === 'doing' && t.takers.some((x) => x.status === 'REPORTED' || x.status === 'EXCUSE') ? 'Chờ đánh giá'
    : state !== 'next' ? s.text
    : t.takers.length ? 'Đã có người'
    : t.mandatory ? 'Chưa có người'
    : 'Chưa ai nhận'
  return (
    <button type="button" {...drag} data-state={state} onClick={onOpen} className={`w-full rounded-lg border-l-4 px-2 py-1.5 text-left ${s.box} ${drag ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}>
      <span className="block text-body-sm font-bold break-words text-on-surface">{t.name}</span>
      {t.positions.length > 0 && <span className="block text-caption text-on-surface">{areaText(t)}</span>}
      {t.takers.length > 0 && <span className="mt-0.5 flex flex-wrap gap-x-space-sm gap-y-0.5 text-caption text-on-surface">{t.takers.map((x) => <Who key={x.id} id={x.id} name={x.fullName} />)}</span>}
      <span className={`mt-0.5 flex items-center gap-1 text-caption font-bold ${s.ink}`}>
        <Icon name={s.icon} size={16} /> {text}
      </span>
      {undone.length > 0 && (
        <span className="mt-1 block space-y-0.5 rounded-md bg-red-500/30 px-1.5 py-1">
          {undone.map((x) => (
            <span key={x.key} className="flex items-start gap-1 text-caption text-on-surface">
              <Avatar id={x.id} name={x.name} size={20} />
              <span className="min-w-0 break-words">
                <b>{x.name}</b> {x.note}
              </span>
            </span>
          ))}
        </span>
      )}
      {state === 'missed' && t.mandatory && !undone.length && <span className="block text-caption text-on-surface">Không có người thực hiện</span>}
      {t.short && (
        <span className="mt-0.5 flex items-start gap-1 text-caption font-semibold text-on-surface">
          <Icon name="group_off" size={16} className="shrink-0" /> {shortText(t)}
        </span>
      )}
    </button>
  )
}

/** Chi tiết 1 việc: người làm, giao thêm, dời ngày, bỏ khỏi lịch. */
function TaskDetail({ t, onAssign, onMove, onDone, onLogout }: { t: WeekTask; onAssign: () => void; onMove: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  const open = t.status === 'OPEN' && !t.preview
  const started = t.takers.some((x) => x.status !== 'TAKEN')
  return (
    <div className="space-y-space-md">
      <TaskSummary t={t} showPeople={false} />
      {t.preview && <p className="text-body-sm text-on-surface">Việc mặc định, gắn theo lịch làm của ngày này. Đổi lịch thì người làm đổi theo.</p>}
      {t.preview && t.takers.length > 0 && <p className="flex flex-wrap gap-space-sm text-body-sm text-on-surface">{t.takers.map((x) => <Who key={x.id} id={x.id} name={x.fullName} size={24} />)}</p>}
      {t.short && <p className="rounded-xl bg-orange-500/20 px-space-md py-2 text-body-sm text-on-surface">{shortText(t)}.{(t.mandatory || t.status !== 'OPEN') && ' Người có mặt vẫn làm và báo xong được.'}</p>}
      {t.nobody && <p className="rounded-xl bg-orange-500/20 px-space-md py-2 text-body-sm text-on-surface">{t.planned ? 'Người được giao không còn làm ca này, hãy giao cho người khác.' : `Ca này chưa có ai trong lịch làm${t.positions.length ? ` đứng ${areaText(t)}` : ''}. Xếp người vào thì việc tự gắn cho người đó.`}</p>}
      {t.misses.map((x) => (
        <p key={`${x.id}-${x.shiftDate}`} className="text-caption text-on-surface">
          <Who id={x.id} name={x.fullName} /> {x.state === 'EXCUSED' ? 'được bỏ qua' : 'chưa làm'} ({x.shiftName} {dayMonth(x.shiftDate)})
        </p>
      ))}
      {t.dropped?.map((x) => (
        <p key={`${x.id}-${x.shiftDate}-d`} className="text-caption text-on-surface">
          <Who id={x.id} name={x.fullName} /> không vào ca, không tính vào chỉ tiêu ({x.shiftName} {dayMonth(x.shiftDate)})
        </p>
      ))}
      <Banner msg={error} />
      <div className="flex flex-wrap items-center gap-space-xs">
        {!t.preview && t.takers.map((x) => {
          const who = x.fullName ?? 'Nhân viên'
          return (
            <span key={x.id} className="inline-flex items-center gap-1 rounded-full bg-surface-container py-1 pr-1 pl-1 text-body-sm text-on-surface">
              <Avatar id={x.id} name={who} size={24} />
              {who}
              <Pill tone={x.status === 'APPROVED' ? 'good' : x.status === 'TAKEN' ? 'mute' : 'warn'}>{x.status === 'APPROVED' ? `${x.percent ?? 100}%` : x.status === 'REPORTED' ? 'Chờ đánh giá' : x.status === 'EXCUSE' ? 'Báo không kịp' : 'Đang làm'}</Pill>
              {open && (x.status === 'TAKEN' || x.status === 'REPORTED') && (
                <button type="button" aria-label={`Bỏ ${who} khỏi ${t.name}`} disabled={busy} onClick={() => void run(() => unassignTask(t.id, x.id), () => onDone(`Đã bỏ ${who} khỏi "${t.name}".`))} className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full hover:bg-surface-container-high">
                  <Icon name="close" size={16} />
                </button>
              )}
            </span>
          )
        })}
        {open && t.left > 0 && (
          <button type="button" aria-label={`Giao việc ${t.name}`} onClick={onAssign} className={plain}>
            <Icon name="person_add" size={16} /> Giao việc (còn thiếu {t.left})
          </button>
        )}
      </div>
      {open && (
        <div className="flex flex-wrap gap-space-xs border-t border-surface-container pt-space-md">
          {canMove(t) && (
            <button type="button" onClick={onMove} className={plain}>
              <Icon name="event_repeat" size={16} /> Dời ca, đổi người
            </button>
          )}
          {!started && (
            <button type="button" disabled={busy} onClick={() => void run(() => removeFromWeek(t.id), () => onDone(`Đã bỏ "${t.name}" khỏi lịch ngày ${dayMonth(t.place.date)}.`))} className={plain}>
              <Icon name="delete" size={16} /> Bỏ khỏi lịch
            </button>
          )}
          {isDefault(t) && <p className="w-full text-caption text-on-surface-variant">Việc mặc định. Bỏ khỏi lịch chỉ áp dụng cho ca này của hôm nay, ngày mai vẫn có.</p>}
        </div>
      )}
    </div>
  )
}
