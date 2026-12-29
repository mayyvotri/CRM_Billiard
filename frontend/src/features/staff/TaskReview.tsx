import { useEffect, useState } from 'react'
import { approveExcuse, approveTask, getTaskBoard, rejectExcuse, rejectTask } from '../../api/tasks'
import type { Taker, TaskItem } from '../../api/tasks'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Banner, CancelBtn, Modal, ReviewCard } from '../admin/adminUi'
import { inputCls } from '../admin/adminUiUtils'
import { fmtTime } from '../customer/format'
import { Notice, Pill } from './taskUi'
import { dayMonth, fmtVnd } from './workFormat'

// Nhiệm vụ chờ đánh giá (Dashboard quản lý + Quản lý nhiệm vụ): chọn % hoàn thành → thưởng × % vào lương, 0% = huỷ thưởng;
// mỗi việc 1 card nhỏ, bấm vào mở chi tiết (30/12/2026); yêu cầu làm lại khi còn ca; đồng ý / không đồng ý khi nhân viên báo khách đông không làm kịp.
const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-wait disabled:opacity-60'
const primary = `${btn} bg-primary text-on-primary`
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`

// Không có việc chờ duyệt thì không hiện gì. onPending: báo số việc tôi còn phải duyệt; onChanged: màn chứa tải lại
export default function TaskReview({ onLogout, onPending, onChanged }: { onLogout: () => void; onPending?: (n: number) => void; onChanged?: () => void }) {
  const { data, error, reload } = useLoad('taskReview', getTaskBoard, onLogout)
  useSocketEvent('task:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const rows = data?.open.flatMap((t) => t.takers.filter((x) => x.status === 'REPORTED' || x.status === 'EXCUSE').map((x) => ({ t, x }))) ?? []
  const opened = rows.find(({ t, x }) => `${t.id}-${x.id}` === openId) // đã xử lý ở nơi khác → chi tiết tự tắt
  const todo = rows.filter((r) => !r.x.mine).length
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
          {rows.map(({ t, x }) => (
            <ReviewCard
              key={`${t.id}-${x.id}`}
              name={x.fullName ?? 'Nhân viên'}
              label={`Xem chi tiết: ${x.fullName ?? 'Nhân viên'}: ${t.name}`}
              lines={[t.name, whenOf(t, x)]}
              tags={
                <>
                  {x.status === 'EXCUSE' ? <Pill tone="warn">Không làm kịp</Pill> : t.reward > 0 && <Pill tone="good">Thưởng {fmtVnd(t.reward)}</Pill>}
                  {x.mine && <Pill tone="mute">Của bạn</Pill>}
                </>
              }
              onOpen={() => {
                setNotice(null)
                setOpenId(`${t.id}-${x.id}`)
              }}
            />
          ))}
        </ul>
      </section>
      {/* Ngoài thẻ: nền mờ của thẻ làm hộp thoại bị nhốt bên trong */}
      {opened && (
        <TaskDetail
          key={openId}
          {...opened}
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

function TaskDetail({ t, x, onClose, onDone, onLogout }: { t: TaskItem; x: Taker; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, setError, run } = useAction(onLogout)
  const [mode, setMode] = useState<Mode | null>(null)
  const [percent, setPercent] = useState(100)
  const [note, setNote] = useState('')
  const who = x.fullName ?? 'Nhân viên'
  const excuse = x.status === 'EXCUSE'
  const amount = Math.floor((t.reward * percent) / 100) // hiện trước, máy chủ tính lại
  const needNote = mode !== null || percent === 0
  const noteLabel = mode === 'refuse' ? 'Lý do không đồng ý' : mode === 'redo' ? 'Lý do cần làm lại' : percent === 0 ? 'Lý do huỷ thưởng' : 'Ghi chú (không bắt buộc)'
  const send = () => {
    const text = note.trim()
    if (needNote && text.length < 3) return setError('Ghi lý do (tối thiểu 3 ký tự).')
    if (mode === 'refuse') return void run(() => rejectExcuse(t.id, x.id, text), () => onDone(`Không đồng ý bỏ qua "${t.name}" cho ${who}.`))
    if (mode === 'redo') return void run(() => rejectTask(t.id, x.id, text), () => onDone(`Đã báo ${who} làm lại "${t.name}".`))
    void run(() => approveTask(t.id, x.id, percent, text), () => onDone(`Đã đánh giá ${who} hoàn thành ${percent}%${t.reward ? (amount ? `, cộng ${fmtVnd(amount)} thưởng` : ', huỷ thưởng') : ''}.`))
  }
  const open = (m: Mode) => {
    setNote('')
    setError(null)
    setMode(m)
  }
  return (
    <Modal
      title={`${who}: ${t.name}`}
      subtitle={whenOf(t, x)}
      icon="task_alt"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (!x.mine && (mode || !excuse) && !busy) send()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      {(excuse || t.reward > 0) && <div>{excuse ? <Pill tone="warn">Không làm kịp</Pill> : <Pill tone="good">Thưởng {fmtVnd(t.reward)}</Pill>}</div>}
      {excuse && <p className="text-body-sm text-on-surface">Lý do: {x.excuseReason}</p>}
      <Banner msg={error} />
      {x.mine ? (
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
                <Icon name="check" size={16} /> {!t.reward ? 'Đánh giá' : amount ? `Duyệt +${fmtVnd(amount)}` : 'Huỷ thưởng'}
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
