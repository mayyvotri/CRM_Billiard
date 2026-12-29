import { useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { getTaskWeek, movePlannedTask, planTask, postTaskToBoard, removeFromWeek, unassignTask } from '../../api/tasks'
import type { ListedTask, TaskBoard, TaskItem, TaskSlot, TaskTemplate, WeekTask } from '../../api/tasks'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Pill, TaskSummary } from '../staff/taskUi'
import { addDays, dayMonth, fmtVnd, weekdayOf } from '../staff/workFormat'
import { Banner, CancelBtn, Modal } from './adminUi'

// Lịch tuần nhiệm vụ (tab đầu của Quản lý nhiệm vụ, 30/12/2026): kéo nhiệm vụ từ danh sách bỏ vào ngày + ca để nhân viên làm.
// - Máy tính: kéo thả. Điện thoại / bàn phím: chạm chọn nhiệm vụ rồi chạm ô muốn đặt.
// - Chỉ việc bắt buộc nằm trên lịch. Thả vào ô xong thì chọn khu vực: ai đăng ký khu đó ngày đó sẽ được gắn việc luôn.
// - Cột bên trái: "Chưa phân" (việc thưởng quá hạn trên bảng + nhiệm vụ chưa xếp đủ số lần trong tuần) · "Đã phân" · việc có thưởng (đưa lên bảng để nhân viên tự nhận).
// - Hàng "Cả ngày" = ca nào trong ngày cũng làm được. Ngày đã qua chỉ xem.
// - Bấm 1 việc trên lịch: xem người làm, giao thêm người, dời ngày, bỏ khỏi lịch. Máy chủ kiểm tra lại mọi luật.

const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60'
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`
const stepBtn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'
const stickyCol = 'sticky left-0 z-10 bg-[#0f121c]'
const cellLine = 'border-t-2 border-outline-variant'

/** Thứ đang cầm: nhiệm vụ trong danh sách hoặc việc đã nằm trên lịch. onlyShift: chỉ đặt được vào ca này. */
type Held = { kind: 'template' | 'task'; id: string; name: string; onlyShift: string | null; askArea: boolean; dragging: boolean } // askArea: đặt xong hỏi khu vực
type Ask = { h: Held; slot: TaskSlot; where: string }
type Props = { templates: TaskTemplate[]; positions: TaskBoard['positions']; onLogout: () => void; onAssign: (t: TaskItem) => void; onDone: (text: string) => void; onAdd: () => void }

export default function TaskWeek({ templates, positions, onLogout, onAssign, onDone, onAdd }: Props) {
  const [week, setWeek] = useState<string | undefined>(undefined) // undefined = tuần này
  const { data, error, reload } = useLoad(`taskWeek-${week ?? 'now'}`, (s) => getTaskWeek(week, s), onLogout)
  useSocketEvent('task:changed', reload)
  const [held, setHeld] = useState<Held | null>(null)
  const [over, setOver] = useState<string | null>(null) // ô đang rê qua
  const [ask, setAsk] = useState<Ask | null>(null) // vừa thả vào ô, chờ chọn khu vực
  const [openId, setOpenId] = useState<string | null>(null)
  const { busy, error: failed, run } = useAction(onLogout)
  const opened = data?.tasks.find((t) => t.id === openId) ?? null
  const done = (text: string) => {
    onDone(text)
    reload()
  }
  const days = data ? Array.from({ length: 7 }, (_, i) => addDays(data.weekStart, i)) : []
  const rows = data ? [{ id: null, name: 'Cả ngày', time: 'Ca nào cũng được' }, ...data.shifts.map((s) => ({ id: s.id, name: s.name, time: `${s.startTime} – ${s.endTime ?? 'hết khách'}` }))] : []
  const canPut = (h: Held | null, slot: TaskSlot) => !!h && !!data && !busy && slot.date >= data.today && slot.date <= data.lastDate && (!h.onlyShift || h.onlyShift === slot.shiftTemplateId)
  const put = (h: Held, slot: TaskSlot, where: string) => {
    setOver(null)
    // Chạm chọn: giữ nguyên nhiệm vụ để đặt tiếp ngày khác; kéo hoặc dời việc thì xong là buông
    if (h.dragging || h.kind === 'task') setHeld(null)
    if (h.askArea && positions.length) setAsk({ h, slot, where })
    else save(h, slot, where)
  }
  /** area: bỏ trống = theo nhiệm vụ / giữ khu vực đang có; null = cả ca */
  const save = (h: Held, slot: TaskSlot, where: string, area?: TaskBoard['positions'][number] | null) => {
    setAsk(null)
    const place = area === undefined ? slot : { ...slot, positionId: area?.id ?? null }
    void run(() => (h.kind === 'task' ? movePlannedTask(h.id, place) : planTask(h.id, place)), () => done(`Đã xếp "${h.name}" vào ${where}${area ? `, khu ${area.name}` : ''}.`))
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
  const countOf = (t: TaskTemplate) => data?.planned[t.id] ?? 0
  const must = templates.filter((t) => t.mandatory)
  const byHand = must.filter((t) => t.repeat === 'MANUAL')
  const waiting = data?.unassigned ?? []
  const short = byHand.filter((t) => countOf(t) < t.times)
  const planned = byHand.filter((t) => countOf(t) >= t.times)
  const auto = must.filter((t) => t.repeat !== 'MANUAL')
  const free = templates.filter((t) => !t.mandatory)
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
    <div className="grid grid-cols-1 items-start gap-space-md xl:grid-cols-[15rem_minmax(0,1fr)]">
      <section aria-label="Nhiệm vụ để kéo" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm xl:sticky xl:top-24 xl:max-h-[calc(100vh-7rem)] xl:overflow-y-auto">
        <p className="text-caption text-on-surface-variant">Kéo việc bắt buộc vào ngày cần làm, hoặc chạm để chọn rồi chạm ô trên lịch.</p>
        {templates.length === 0 && (
          <button type="button" onClick={onAdd} className={plain}>
            <Icon name="add" size={18} /> Thêm nhiệm vụ đầu tiên
          </button>
        )}
        {data && (
          <>
            {(waiting.length > 0 || short.length > 0) && (
              <Group title="Chưa phân" count={waiting.length + short.length} warn>
                {waiting.map((t) => pickCard({ kind: 'task', id: t.id, name: t.name, onlyShift: templates.find((x) => x.id === t.templateId)?.shiftTemplateId ?? null, askArea: !t.position }, [t.position?.name, t.reward > 0 && fmtVnd(t.reward), t.overdueFrom && `trên bảng từ ${dayMonth(t.overdueFrom)}`], <Pill tone="bad">Việc thưởng chưa ai làm</Pill>))}
                {short.map((t) => pickCard(heldTemplate(t), about(t), <Pill tone="warn">Đã phân {countOf(t)}/{t.times} lần</Pill>))}
              </Group>
            )}
            {(planned.length > 0 || auto.length > 0) && (
              <Group title="Đã phân" count={planned.length + auto.length}>
                {planned.map((t) => pickCard(heldTemplate(t), about(t), <Pill tone="good">Đã phân {countOf(t)}/{t.times} lần</Pill>))}
                {auto.map((t) => pickCard(heldTemplate(t), about(t), <Pill tone="mute">{t.repeat === 'DAILY' ? 'Tự chia mỗi ngày' : t.repeat === 'WEEKLY' ? 'Tự chia mỗi tuần' : 'Tự chia 1 lần'}</Pill>))}
              </Group>
            )}
            {free.length > 0 && (
              <Group title="Có thưởng, nhân viên tự nhận" count={free.length}>
                {free.map((t) => (
                  <BoardCard key={t.id} t={t} info={about(t)} on={data.board.find((x) => x.templateId === t.id)} late={waiting.some((x) => x.templateId === t.id)} busy={busy} onPost={() => void run(() => postTaskToBoard(t.id), () => done(`Đã đưa "${t.name}" lên bảng nhiệm vụ.`))} />
                ))}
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
        )}
        {data && (
          <ul aria-label="Chú thích màu" className="flex flex-wrap gap-space-xs">
            {(['done', 'doing', 'missed', 'next'] as const).map((k) => (
              <li key={k} className={`pointer-events-none flex items-center gap-1 rounded-lg border-l-4 px-2 py-1 text-caption font-semibold text-on-surface ${STATE[k].box}`}>
                <Icon name={STATE[k].icon} size={16} className={STATE[k].ink} /> {STATE[k].text}: {data.tasks.filter((t) => stateOf(t, data) === k).length}
              </li>
            ))}
          </ul>
        )}
        {picked && (
          <p role="status" className="flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
            <span>
              Đang chọn <b>{picked.name}</b>: chạm vào ô muốn {picked.kind === 'task' ? 'dời tới' : 'đặt'}.
            </span>
            <button type="button" onClick={() => setHeld(null)} className={plain}>
              Thôi chọn
            </button>
          </p>
        )}
        {data && (
          <div className="overflow-x-auto rounded-2xl bg-surface-container-lowest shadow-sm">
            <table aria-label="Lịch tuần nhiệm vụ" className="w-full border-separate border-spacing-0">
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
                  <tr key={r.id ?? 'any'}>
                    <th scope="row" className={`${cellLine} ${stickyCol} p-space-sm text-left align-top text-body-sm font-bold text-on-surface`}>
                      {r.name}
                      <span className="block text-caption font-normal text-on-surface-variant">{r.time}</span>
                    </th>
                    {days.map((d) => {
                      const slot = { date: d, shiftTemplateId: r.id }
                      const key = `${d}|${r.id}`
                      const where = `${r.name === 'Cả ngày' ? 'cả ngày' : r.name} ${weekdayOf(d).toLowerCase()} ${dayMonth(d)}`
                      const ok = canPut(held, slot)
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
                            {data.tasks
                              .filter((t) => t.place.date === d && t.place.shiftTemplateId === r.id)
                              .map((t) => (
                                <li key={t.id}>
                                  <TaskCard t={t} state={stateOf(t, data)} onOpen={() => setOpenId(t.id)} drag={canMove(t) ? drag(heldTask(t, templates)) : undefined} />
                                </li>
                              ))}
                          </ul>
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
        <p className="text-caption text-on-surface-variant">Việc có khu vực: ai đăng ký khu đó sẽ được gắn việc ngay. Việc cho cả ca: hệ thống chia từ 5 giờ sáng ngày đó, muốn chọn người thì bấm vào việc để giao trước.</p>
      </div>

      {ask && (
        <Modal title="Khu vực nào làm?" subtitle={`${ask.h.name} · ${ask.where}`} icon="location_on" iconCls="bg-primary-container text-on-primary" onClose={() => setAsk(null)} onSubmit={(e) => e.preventDefault()} footer={<CancelBtn onClose={() => setAsk(null)} label="Thôi" />}>
          <p className="text-body-sm text-on-surface-variant">Nhân viên đăng ký khu nào sẽ được gắn luôn việc của khu đó.</p>
          <div className="grid gap-space-xs sm:grid-cols-2">
            {positions.map((p) => (
              <button key={p.id} type="button" onClick={() => save(ask.h, ask.slot, ask.where, p)} className={`${plain} min-h-12`}>
                {p.name}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => save(ask.h, ask.slot, ask.where, null)} className={`${plain} w-full`}>
            Cả ca, không chia khu vực
          </button>
        </Modal>
      )}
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
              setHeld({ ...heldTask(opened, templates), askArea: !templates.find((x) => x.id === opened.templateId)?.positionId, dragging: false })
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
const about = (t: TaskTemplate): Info => [t.positionName, t.needed > 1 && `${t.needed} người`, t.reward > 0 && fmtVnd(t.reward), t.shiftTemplateName && `chỉ ${t.shiftTemplateName}`]
const heldTemplate = (t: TaskTemplate) => ({ kind: 'template' as const, id: t.id, name: t.name, onlyShift: t.shiftTemplateId, askArea: !t.positionId })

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

/** Việc có thưởng: đang trên bảng thì hiện hạn, chưa có thì có nút đưa lên. late: đã quá hạn, đang ở "Chưa phân". */
function BoardCard({ t, info, on, late, busy, onPost }: { t: TaskTemplate; info: Info; on?: ListedTask; late: boolean; busy: boolean; onPost: () => void }) {
  return (
    <div role="group" aria-label={t.name} className={`${sideCard} bg-surface-container text-on-surface`}>
      <CardText
        name={t.name}
        info={info}
        tag={
          on ? (
            <Pill tone="good">{on.left ? `Trên bảng${on.becomesMandatoryOn ? ` tới ${dayMonth(addDays(on.becomesMandatoryOn, -1))}` : ''}` : 'Đã có người nhận'}</Pill>
          ) : late ? (
            <Pill tone="bad">Chờ phân</Pill>
          ) : (
            <button type="button" aria-label={`Đưa ${t.name} lên bảng`} disabled={busy} onClick={onPost} className="mt-1 inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-lg bg-surface-container-high px-2 text-caption font-semibold disabled:opacity-60">
              <Icon name="campaign" size={16} /> Đưa lên bảng
            </button>
          )
        }
      />
    </div>
  )
}

/** Dời được khi việc do quản lý xếp và chưa ai làm. */
const canMove = (t: WeekTask) => !!t.planned && t.status === 'OPEN' && !t.takers.length && !t.misses.length
/** Nhiệm vụ gốc chỉ dành cho 1 ca thì chỉ dời trong ca đó; còn lại dời sang ca nào cũng được. */
const heldTask = (t: WeekTask, templates: TaskTemplate[]) => {
  const from = templates.find((x) => x.id === t.templateId)
  return { kind: 'task' as const, id: t.id, name: t.name, onlyShift: from?.shiftTemplateId ?? null, askArea: false } // kéo sang ô khác: giữ khu vực
}

type StateKey = 'done' | 'doing' | 'missed' | 'next'
/** Màu cả ô theo tình trạng, kèm biểu tượng + chữ đậm để không chỉ dựa vào màu. */
const STATE: Record<StateKey, { text: string; icon: string; box: string; ink: string }> = {
  done: { text: 'Đã hoàn thành', icon: 'check_circle', box: 'border-emerald-400 bg-emerald-500/25 hover:bg-emerald-500/35', ink: 'text-emerald-300' },
  doing: { text: 'Đang làm', icon: 'hourglass_top', box: 'border-amber-400 bg-amber-500/25 hover:bg-amber-500/35', ink: 'text-amber-300' },
  missed: { text: 'Chưa hoàn thành', icon: 'cancel', box: 'border-red-400 bg-red-500/30 hover:bg-red-500/40', ink: 'text-red-200' },
  next: { text: 'Chưa tới lượt', icon: 'schedule', box: 'border-outline-variant bg-surface-container hover:bg-surface-container-high', ink: 'text-on-surface-variant' },
}
const vnTime = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(11, 16)

/** Đang làm = đã có người và ca đã bắt đầu, hoặc đã báo xong chờ đánh giá. Có người nhưng chưa tới ca thì vẫn là "chưa tới lượt". */
function stateOf(t: WeekTask, week: { today: string; shifts: { id: string; startTime: string }[] }): StateKey {
  if (t.status === 'DONE') return 'done'
  if (t.status === 'MISSED') return 'missed'
  if (t.takers.some((x) => x.status !== 'TAKEN')) return 'doing'
  const start = week.shifts.find((s) => s.id === t.place.shiftTemplateId)?.startTime ?? '00:00'
  const started = t.place.date < week.today || (t.place.date === week.today && start <= vnTime())
  return t.takers.length && started ? 'doing' : 'next'
}

/** 1 việc trên lịch: tên, loại, ai làm, tình trạng (tô màu cả ô). */
function TaskCard({ t, state, onOpen, drag }: { t: WeekTask; state: StateKey; onOpen: () => void; drag?: object }) {
  const s = STATE[state]
  const text =
    state === 'missed' && !t.mandatory ? 'Không ai nhận'
    : state === 'doing' && t.takers.some((x) => x.status === 'REPORTED' || x.status === 'EXCUSE') ? 'Chờ đánh giá'
    : state !== 'next' ? s.text
    : t.takers.length ? 'Đã có người'
    : t.position && t.planned ? 'Chờ đăng ký'
    : 'Chưa có người'
  return (
    <button type="button" {...drag} data-state={state} onClick={onOpen} className={`w-full rounded-lg border-l-4 px-2 py-1.5 text-left ${s.box} ${drag ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}>
      <span className="block text-body-sm font-bold break-words text-on-surface">{t.name}</span>
      <span className="block text-caption text-on-surface">{t.mandatory ? 'Bắt buộc' : 'Tự nguyện'}{t.position && ` · ${t.position.name}`}{t.turned && ' · từ việc thưởng'}</span>
      {t.takers.length > 0 && <span className="block text-caption break-words text-on-surface">{t.takers.map((x) => x.fullName ?? 'Nhân viên').join(', ')}</span>}
      <span className={`mt-0.5 flex items-center gap-1 text-caption font-bold ${s.ink}`}>
        <Icon name={s.icon} size={16} /> {text}
      </span>
      {t.status === 'OPEN' && t.left > 0 && t.needed > 1 && <span className="block text-caption font-semibold text-on-surface">thiếu {t.left} người</span>}
    </button>
  )
}

/** Chi tiết 1 việc: người làm, giao thêm, dời ngày, bỏ khỏi lịch. */
function TaskDetail({ t, onAssign, onMove, onDone, onLogout }: { t: WeekTask; onAssign: () => void; onMove: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  const open = t.status === 'OPEN'
  const started = t.takers.some((x) => x.status !== 'TAKEN')
  return (
    <div className="space-y-space-md">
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
              {open && x.status === 'TAKEN' && (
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
              <Icon name="event_repeat" size={16} /> Dời ngày, đổi khu vực
            </button>
          )}
          {!started && (
            <button type="button" disabled={busy} onClick={() => void run(() => removeFromWeek(t.id), () => onDone(`Đã bỏ "${t.name}" khỏi lịch ngày ${dayMonth(t.place.date)}.`))} className={plain}>
              <Icon name="delete" size={16} /> Bỏ khỏi lịch
            </button>
          )}
          {!t.planned && t.repeat !== 'ONCE' && <p className="w-full text-caption text-on-surface-variant">Việc này tự lặp. Bỏ khỏi lịch chỉ áp dụng cho {t.repeat === 'WEEKLY' ? 'tuần này' : 'hôm nay'}.</p>}
        </div>
      )}
    </div>
  )
}
