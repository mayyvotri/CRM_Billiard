import { useEffect, useState } from 'react'
import { approveExcuse, approveTask, getTaskBoard, rejectExcuse, rejectTask } from '../../api/tasks'
import type { Taker, TaskItem } from '../../api/tasks'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Banner, CancelBtn, Modal, ReviewCard, Who } from '../admin/adminUi'
import { inputCls } from '../admin/adminUiUtils'
import { fmtTime } from '../customer/format'
import { Notice, Pill } from './taskUi'
import { dayMonth, fmtVnd, shortText } from './workFormat'

// Nhiệm vụ chờ đánh giá (Dashboard quản lý + Quản lý nhiệm vụ): chọn % hoàn thành → thưởng × % vào lương, 0% = huỷ thưởng;
// mỗi việc 1 card nhỏ, bấm vào mở chi tiết (30/12/2026); việc chung nhiều người chỉ 1 card, duyệt 1 lần cho cả nhóm (01/01/2027); yêu cầu làm lại khi còn ca; đồng ý / không đồng ý khi nhân viên báo khách đông không làm kịp.
const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-wait disabled:opacity-60'
const primary = `${btn} bg-primary text-on-primary`
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`

// Không có việc chờ duyệt thì không hiện gì. onPending: báo số việc tôi còn phải duyệt; onChanged: màn chứa tải lại
export default function TaskReview({ onLogout, onPending, onChanged }: { onLogout: () => void; onPending?: (n: number) => void; onChanged?: () => void }) {
  const { data, error, reload } = useLoad('taskReview', getTaskBoard, onLogout)
  useSocketEvent('task:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const rows = data?.open.flatMap(rowsOf) ?? []
  const opened = rows.find((r) => r.key === openId) // đã xử lý ở nơi khác → chi tiết tự tắt
  const todo = rows.filter((r) => !r.mine).length
  useEffect(() => {
    if (data) onPending?.(todo)
  }, [data, todo, onPending])
  if (!error && !notice && !rows.length) return null
  return (
    <>
      <section aria-label="Nhiệm vụ chờ đánh giá" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
        <div className="flex items-center gap-space-sm">
          <h2 className="text-headline-sm text-on-surface">Nhiệm vụ chờ đánh giá</h2>
          {todo > 0 && <Pill tone="bad">{todo} cần xem</Pill>}
        </div>
        <Banner msg={error} />
        <Notice text={notice} />
        <ul className="grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">
          {rows.map(({ key, t, x, who, team, mine }) => (
            <ReviewCard
              key={key}
              people={team}
              name={who}
              label={`Xem chi tiết: ${who}: ${t.name}`}
              lines={[t.name, whenOf(t, x)]}
              tags={
                <>
                  {x.status === 'EXCUSE' ? <Pill tone="warn">Không làm kịp</Pill> : t.reward > 0 && <Pill tone="good">Thưởng {fmtVnd(t.reward)}{t.needed > 1 && ' / người'}</Pill>}
                  {t.short && <Pill tone="warn">Chỉ có {t.takers.length} người làm</Pill>}
                  {mine && <Pill tone="mute">Của bạn</Pill>}
                </>
              }
              onOpen={() => {
                setNotice(null)
                setOpenId(key)
              }}
            />
          ))}
        </ul>
      </section>
      {/* Ngoài thẻ: nền mờ của thẻ làm hộp thoại bị nhốt bên trong */}
      {opened && (
        <TaskDetail
          key={openId}
          row={opened}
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

const PERCENTS = [100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0]
type Mode = 'redo' | 'refuse'

const whenOf = (t: TaskItem, x: Taker) => [t.shift && `${t.shift.name} ${dayMonth(t.shift.date)}`, x.reportedAt && `báo lúc ${fmtTime(x.reportedAt)}`].filter(Boolean).join(' · ')

const nameOf = (x: Taker) => x.fullName ?? 'Nhân viên'
type Row = { key: string; t: TaskItem; x: Taker; who: string; team: Taker[]; people: number; mine: boolean }
/** Việc cần xem: cả nhóm đã báo xong là 1 dòng, mỗi người xin bỏ qua là 1 dòng. */
function rowsOf(t: TaskItem): Row[] {
  const team = t.takers.filter((x) => x.status === 'REPORTED')
  return [
    ...(team.length ? [{ key: t.id, t, x: team[0], who: team.map(nameOf).join(', '), team, people: team.length, mine: team.some((x) => x.mine) }] : []),
    ...t.takers.filter((x) => x.status === 'EXCUSE').map((x) => ({ key: `${t.id}-${x.id}`, t, x, who: nameOf(x), team: [x], people: 1, mine: x.mine })),
  ]
}

function TaskDetail({ row: { t, x, who, team, people, mine }, onClose, onDone, onLogout }: { row: Row; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, setError, run } = useAction(onLogout)
  const [mode, setMode] = useState<Mode | null>(null)
  const [percent, setPercent] = useState(100)
  const [note, setNote] = useState('')
  const excuse = x.status === 'EXCUSE'
  const absent = excuse ? [] : t.takers.filter((k) => k.status === 'TAKEN')
  const each = people > 1 ? ' mỗi người' : ''
  const amount = Math.floor((t.reward * percent) / 100) // hiện trước, máy chủ tính lại
  const needNote = mode !== null || percent === 0
  const noteLabel = mode === 'refuse' ? 'Lý do không đồng ý' : mode === 'redo' ? 'Lý do cần làm lại' : percent === 0 ? 'Lý do huỷ thưởng' : 'Ghi chú (không bắt buộc)'
  const send = () => {
    const text = note.trim()
    if (needNote && text.length < 3) return setError('Ghi lý do (tối thiểu 3 ký tự).')
    if (mode === 'refuse') return void run(() => rejectExcuse(t.id, x.id, text), () => onDone(`Không đồng ý bỏ qua "${t.name}" cho ${who}.`))
    if (mode === 'redo') return void run(() => rejectTask(t.id, text), () => onDone(`Đã báo ${who} làm lại "${t.name}".`))
    void run(() => approveTask(t.id, percent, text), () => onDone(`Đã đánh giá ${who} hoàn thành ${percent}%${t.reward ? (amount ? `, cộng ${fmtVnd(amount)} thưởng${each}` : ', huỷ thưởng') : ''}.`))
  }
  const open = (m: Mode) => {
    setNote('')
    setError(null)
    setMode(m)
  }
  return (
    <Modal
      title={`${who}: ${t.name}`}
      people={team}
      subtitle={whenOf(t, x)}
      icon="task_alt"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (!mine && (mode || !excuse) && !busy) send()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      {(excuse || t.reward > 0) && <div>{excuse ? <Pill tone="warn">Không làm kịp</Pill> : <Pill tone="good">Thưởng {fmtVnd(t.reward)}{t.needed > 1 && ' / người'}</Pill>}</div>}
      {people > 1 && <p className="text-body-sm text-on-surface">Việc chung của {people} người: đánh giá 1 lần, áp dụng cho cả nhóm.</p>}
      {absent.length > 0 && <p className="text-body-sm text-on-surface">Không tính cho {absent.map((k) => <span key={k.id}><Who id={k.id} name={k.fullName} /> </span>)}vì chưa báo xong hoặc chưa vào ca.</p>}
      {t.short && <p className="text-body-sm text-on-surface">{shortText(t)}.</p>}
      {excuse && <p className="text-body-sm text-on-surface">Lý do: {x.excuseReason}</p>}
      <Banner msg={error} />
      {mine ? (
        <p className="text-caption text-on-surface-variant">Đây là việc của bạn: cần chủ quán hoặc quản lý khác xem</p>
      ) : (
        <div className="flex flex-wrap items-center gap-space-xs">
          {!excuse && !mode && (
            <select aria-label="Mức hoàn thành" value={percent} onChange={(e) => setPercent(Number(e.target.value))} className={`${inputCls()} min-w-44 flex-1`}>
              {PERCENTS.map((p) => (
                <option key={p} value={p}>
                  {p === 0 ? (t.reward ? '0%: chưa tốt, huỷ thưởng' : '0%: chưa tốt') : `Hoàn thành ${p}%`}
                </option>
              ))}
            </select>
          )}
          {(mode || (!excuse && percent < 100)) && <input aria-label={noteLabel} placeholder={noteLabel} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={`${inputCls()} min-w-48 flex-1`} />}
          {excuse && !mode && (
            <>
              <button type="button" disabled={busy} onClick={() => void run(() => approveExcuse(t.id, x.id), () => onDone(`Đã đồng ý, "${t.name}" không tính vào chỉ tiêu của ${who}.`))} className={primary}>
                <Icon name="check" size={16} /> Đồng ý bỏ qua
              </button>
              <button type="button" disabled={busy} onClick={() => open('refuse')} className={plain}>
                Không đồng ý
              </button>
            </>
          )}
          {!excuse && !mode && (
            <>
              <button type="button" disabled={busy} onClick={send} className={primary}>
                <Icon name="check" size={16} /> {!t.reward ? 'Đánh giá' : amount ? `Duyệt +${fmtVnd(amount)}${each}` : 'Huỷ thưởng'}
              </button>
              <button type="button" disabled={busy} onClick={() => open('redo')} className={plain}>
                Làm lại
              </button>
            </>
          )}
          {mode && (
            <>
              <button type="button" disabled={busy} onClick={send} className={primary}>
                {mode === 'redo' ? 'Yêu cầu làm lại' : 'Xác nhận không đồng ý'}
              </button>
              <button type="button" disabled={busy} onClick={() => setMode(null)} className={plain}>
                Quay lại
              </button>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}
