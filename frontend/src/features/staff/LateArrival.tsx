import { useEffect, useState } from 'react'
import { approveLate, assignLateCover, cancelLate, createLate, escalateLate, getLateReviews, getMyLate, rejectLate, settleLate } from '../../api/roster'
import type { LateRequest, LateReviewItem, LateStatus, MyLate, SwapShift } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Avatar, Banner, CancelBtn, Modal, ReviewCard, Who } from '../admin/adminUi'
import { inputCls } from '../admin/adminUiUtils'
import { fmtTime, vnDateKey } from '../customer/format'
import { addDays, dayMonth, fmtRange, vnToIso, weekdayOf } from './workFormat'

// Xin đến trễ (28/12/2026):
// - LatePanel (nhân viên, ở Dashboard + Lịch làm việc): gửi đơn, xem / rút đơn, thẻ "Ở lại hỗ trợ" khi được quản lý nhờ.
// - LateReview (quản lý, chủ quán): mỗi đơn 1 card nhỏ, bấm vào mở chi tiết (30/12/2026): duyệt đơn hơn 2 tiếng, chọn người ca trước ở lại, báo quản lý khác + chủ quán, tự sắp xếp.

const cardCls = 'space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-wait disabled:opacity-60'
const primary = `${btn} bg-primary text-on-primary`
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`
const pill = 'rounded-full px-2 py-0.5 text-caption font-semibold'
const warn = 'bg-tertiary-fixed text-on-tertiary-fixed-variant'
const good = 'bg-emerald-500/15 text-emerald-300'
const bad = 'bg-error-container text-on-error-container'
const mute = 'bg-surface-container-high text-on-surface-variant'

const nameOf = (p: { fullName: string | null }) => p.fullName ?? 'Nhân viên'
const dayOf = (iso: string) => `${weekdayOf(vnDateKey(iso))} ${dayMonth(vnDateKey(iso))}`
const shiftText = (s: SwapShift) => `${s.name} · ${dayOf(s.startAt)}, ${fmtRange(s.startAt, s.endAt)}${s.positionName ? ` · ${s.positionName}` : ''}`
const fmtLate = (m: number) => (m < 60 ? `${m} phút` : `${Math.floor(m / 60)} tiếng${m % 60 ? ` ${m % 60} phút` : ''}`)

const STATUS: Record<LateStatus, { label: string; cls: string }> = {
  PENDING: { label: 'Chờ quản lý duyệt', cls: warn },
  APPROVED: { label: 'Có phép', cls: good },
  REJECTED: { label: 'Không được duyệt', cls: bad },
  CANCELLED: { label: 'Đã huỷ', cls: mute },
  EXPIRED: { label: 'Không được duyệt kịp', cls: mute },
}

const Notice = ({ text }: { text: string | null }) =>
  text ? (
    <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
      {text}
    </p>
  ) : null

const Urgent = () => <span className={`${pill} ${bad}`}>Báo gấp</span>

// ---------------- Nhân viên ----------------

/** limit: chỉ hiện chừng này đơn, còn lại bấm "Xem thêm" (Dashboard) */
export function LatePanel({ onLogout, limit }: { onLogout: () => void; limit?: number }) {
  const [showAll, setShowAll] = useState(false)
  const { data, error, reload } = useLoad('myLate', getMyLate, onLogout)
  useSocketEvent('roster:changed', reload)
  const [asking, setAsking] = useState(false)
  const [dayAgo] = useState(() => Date.now() - 86_400_000)
  const [notice, setNotice] = useState<string | null>(null)
  if (!data) return error ? <Banner msg={error} /> : null
  // Đơn đang theo dõi + 2 đơn đã xong gần nhất
  const live = data.items.filter((r) => (r.status === 'PENDING' || r.status === 'APPROVED') && !r.arrivedAt && Date.parse(r.arriveAt) > dayAgo)
  const old = data.items.filter((r) => !live.includes(r)).slice(0, 2)
  const rows = [...live, ...old]
  if (!data.shifts.length && !live.length && !data.support.length && !notice) return null
  const done = (text: string) => {
    setNotice(text)
    setAsking(false)
    reload()
  }
  return (
    <section aria-label="Xin đến trễ" className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <h2 className="text-headline-sm text-on-surface">Xin đến trễ</h2>
        {!!data.shifts.length && (
          <button type="button" onClick={() => setAsking(true)} className={plain}>
            <Icon name="schedule" size={18} /> Gửi đơn
          </button>
        )}
      </div>
      <Banner msg={error} />
      <Notice text={notice} />
      {data.support.map((r) => (
        <div key={r.id} role="note" className={`rounded-xl p-space-md ${warn}`}>
          <p className="text-body-sm font-bold">
            Ở lại hỗ trợ {dayOf(r.shift.startAt).toLowerCase()} tới {fmtTime(r.arriveAt)}
          </p>
          <p className="text-caption">
            <Who id={r.user.id} name={r.user.fullName} /> đến trễ ({r.shift.name}
            {r.shift.positionName && `, ${r.shift.positionName}`}). Khi {nameOf(r.user)} vào ca, bạn dọn dẹp rồi bấm "Tan ca". Giờ ở lại được tính công, thêm tối đa 15 phút dọn dẹp.
          </p>
        </div>
      ))}
      {!live.length && !old.length && !data.support.length && <p className="text-body-sm text-on-surface-variant">Có việc bận thì gửi đơn trước giờ vào ca ít nhất {data.rules.noticeHours} tiếng để quản lý kịp xếp người.</p>}
      <ul className="divide-y divide-surface-container">
        {rows.slice(0, showAll ? undefined : limit).map((r) => (
          <MyLateRow key={r.id} r={r} live={live.includes(r)} onDone={done} onLogout={onLogout} />
        ))}
      </ul>
      {!!limit && !showAll && rows.length > limit && (
        <button type="button" onClick={() => setShowAll(true)} className="cursor-pointer text-body-sm font-semibold text-primary hover:underline">
          Xem thêm {rows.length - limit} đơn
        </button>
      )}
      {asking && <LateDialog data={data} onClose={() => setAsking(false)} onDone={done} onLogout={onLogout} />}
    </section>
  )
}

function MyLateRow({ r, live, onDone, onLogout }: { r: LateRequest; live: boolean; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  const [openedAt] = useState(() => Date.now())
  const canCancel = live && openedAt < Date.parse(r.shift.startAt)
  return (
    <li aria-label={`Xin trễ ${r.shift.name} ${dayOf(r.shift.startAt)}`} className="space-y-1 py-space-sm">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <p className="text-body-sm font-semibold text-on-surface">
          Đến lúc {fmtTime(r.arriveAt)} <span className="font-normal text-on-surface-variant">(trễ {fmtLate(r.lateMinutes)})</span>
        </p>
        <span className="flex gap-1">
          {r.urgent && live && <Urgent />}
          <span className={`${pill} ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
        </span>
      </div>
      <p className="text-caption text-on-surface-variant">{shiftText(r.shift)}</p>
      {live && r.cover && <p className="text-caption text-on-surface"><Who id={r.cover.id} name={r.cover.fullName} /> ở lại hỗ trợ tới khi bạn đến</p>}
      {r.status === 'PENDING' && <p className="text-caption text-on-surface">Chưa được duyệt thì bạn vẫn phải đến đúng giờ.</p>}
      {r.reviewNote && <p className="text-caption text-on-surface">Ghi chú: {r.reviewNote}</p>}
      <Banner msg={error} />
      {canCancel && (
        <button type="button" disabled={busy} onClick={() => void run(() => cancelLate(r.id), () => onDone('Đã rút đơn. Bạn đi làm đúng giờ như lịch.'))} className="min-h-9 cursor-pointer text-caption font-semibold text-primary underline-offset-2 hover:underline disabled:opacity-60">
          Rút đơn, đến đúng giờ
        </button>
      )}
    </li>
  )
}

function LateDialog({ data, onClose, onDone, onLogout }: { data: MyLate; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const [shiftId, setShiftId] = useState(data.shifts[0].id)
  const [time, setTime] = useState('')
  const [reason, setReason] = useState('')
  const [openedAt] = useState(() => Date.now())
  const { busy, error, setError, run } = useAction(onLogout)
  const shift = data.shifts.find((s) => s.id === shiftId) ?? data.shifts[0]
  // Giờ nhỏ hơn giờ bắt đầu ca = qua 0h (ca đêm)
  const day = vnDateKey(shift.startAt)
  const arriveAt = time ? vnToIso(time < fmtTime(shift.startAt) ? addDays(day, 1) : day, time) : null
  const minutes = arriveAt ? Math.round((Date.parse(arriveAt) - Date.parse(shift.startAt)) / 60_000) : 0
  const valid = minutes > 5 && (!shift.endAt || Date.parse(arriveAt ?? '') < Date.parse(shift.endAt))
  const long = minutes > data.rules.maxMinutes
  const urgent = Date.parse(shift.startAt) - openedAt < data.rules.noticeHours * 3_600_000
  return (
    <Modal
      title="Xin đến trễ"
      subtitle="Quản lý sẽ xếp người ca trước ở lại hỗ trợ tới khi bạn đến"
      icon="schedule"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (!arriveAt || !valid) return setError(`Chọn giờ đến sau ${fmtTime(shift.startAt)} hơn 5 phút và trước khi hết ca.`)
        if (reason.trim().length < 3) return setError('Ghi lý do (tối thiểu 3 ký tự).')
        void run(
          () => createLate({ shiftId: shift.id, arriveAt, reason: reason.trim() }),
          () => onDone(long ? 'Đã gửi đơn, chờ quản lý duyệt. Chưa duyệt thì bạn vẫn phải đến đúng giờ.' : `Đã báo quản lý. Bạn được đến lúc ${time}.`),
        )
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          <button type="submit" disabled={busy} className={primary}>
            {busy ? 'Đang gửi…' : 'Gửi đơn'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Ca làm
        <select value={shift.id} onChange={(e) => setShiftId(e.target.value)} className={inputCls()}>
          {data.shifts.map((s) => (
            <option key={s.id} value={s.id}>
              {shiftText(s)}
            </option>
          ))}
        </select>
      </label>
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Giờ bạn sẽ đến
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={inputCls()} />
      </label>
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Lý do
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} className={inputCls()} />
      </label>
      {valid && (
        <p role="note" className={`rounded-xl px-space-md py-2 text-body-sm ${long ? warn : 'bg-surface-container-low text-on-surface'}`}>
          Trễ {fmtLate(minutes)}. {long ? `Hơn ${data.rules.maxMinutes / 60} tiếng nên phải chờ quản lý duyệt.` : 'Được tính là có phép ngay khi gửi.'}
        </p>
      )}
      {urgent && (
        <p className="text-caption text-on-surface">
          Còn dưới {data.rules.noticeHours} tiếng là vào ca nên đơn sẽ gắn nhãn <Urgent />
        </p>
      )}
    </Modal>
  )
}

// ---------------- Quản lý / chủ quán ----------------

// eslint-disable-next-line react/only-export-components
export const needsAction = (r: LateRequest) => !r.mine && (r.status === 'PENDING' || (!r.cover && !r.settled))

// Không có đơn nào thì không hiện gì. onPending: báo số đơn còn phải xử lý
export function LateReview({ onLogout, onPending }: { onLogout: () => void; onPending?: (n: number) => void }) {
  const { data, error, reload } = useLoad('lateReviews', getLateReviews, onLogout)
  useSocketEvent('roster:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const opened = data?.find((r) => r.id === openId) // đơn vừa đóng / bị từ chối → chi tiết tự tắt
  const todo = data?.filter(needsAction).length ?? 0
  useEffect(() => {
    if (data) onPending?.(todo)
  }, [data, todo, onPending])
  if (!error && !notice && !data?.length) return null
  return (
    <>
      <section aria-label="Nhân viên xin đến trễ" className={cardCls}>
        <div className="flex items-center gap-space-sm">
          <h2 className="text-headline-sm text-on-surface">Nhân viên xin đến trễ</h2>
          {todo > 0 && <span className={`${pill} ${bad}`}>{todo} cần xử lý</span>}
        </div>
        <Banner msg={error} />
        <Notice text={notice} />
        <ul className="grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">
          {data?.map((r) => (
            <LateCard
              key={r.id}
              r={r}
              onOpen={() => {
                setNotice(null)
                setOpenId(r.id)
              }}
            />
          ))}
        </ul>
      </section>
      {/* Ngoài thẻ: nền mờ của thẻ làm hộp thoại bị nhốt bên trong */}
      {opened && (
        <LateDetail
          key={opened.id}
          r={opened}
          onLogout={onLogout}
          onClose={() => setOpenId(null)}
          onDone={(text, keepOpen) => {
            setNotice(text)
            if (!keepOpen) setOpenId(null)
            reload()
          }}
        />
      )}
    </>
  )
}

function LateState({ r }: { r: LateReviewItem }) {
  return (
    <span className="flex flex-wrap gap-1">
      {r.urgent && <Urgent />}
      {r.status === 'PENDING' ? <span className={`${pill} ${warn}`}>Chờ duyệt</span> : r.cover || r.settled ? <span className={`${pill} ${good}`}>Đã sắp xếp</span> : <span className={`${pill} ${warn}`}>Cần xếp người</span>}
    </span>
  )
}

// Lý do và nút xử lý nằm trong chi tiết
function LateCard({ r, onOpen }: { r: LateReviewItem; onOpen: () => void }) {
  return (
    <ReviewCard
      people={[r.user]}
      name={nameOf(r.user)}
      label={`Xem đơn của ${nameOf(r.user)}`}
      lines={[`Đến lúc ${fmtTime(r.arriveAt)} · trễ ${fmtLate(r.lateMinutes)}`, `${r.shift.name} · ${dayOf(r.shift.startAt)}`]}
      tags={<LateState r={r} />}
      onOpen={onOpen}
    />
  )
}

type Ask = 'reject' | 'escalate' | 'settle'
const ASK: Record<Ask, { label: string; confirm: string }> = {
  reject: { label: 'Lý do từ chối', confirm: 'Xác nhận từ chối' },
  escalate: { label: 'Ghi chú cho quản lý khác, chủ quán (không bắt buộc)', confirm: 'Nhờ quản lý khác' },
  settle: { label: 'Sắp xếp thế nào (không bắt buộc)', confirm: 'Xác nhận tự sắp xếp' },
}

// Chi tiết 1 đơn. Xử lý xong thì đóng; riêng "Duyệt" giữ mở để chọn luôn người ở lại
export function LateDetail({ r, onClose, onDone, onLogout }: { r: LateReviewItem; onClose: () => void; onDone: (text: string, keepOpen?: boolean) => void; onLogout: () => void }) {
  const { busy, error, setError, run } = useAction(onLogout)
  const [picked, setPicked] = useState('')
  const [changing, setChanging] = useState(false)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [note, setNote] = useState('')
  const who = nameOf(r.user)
  const time = fmtTime(r.arriveAt)
  const pending = r.status === 'PENDING'
  const arranging = !pending && ((!r.cover && !r.settled) || changing)
  const candidates = r.candidates.filter((c) => c.user.id !== r.cover?.id)
  const finish = (text: string, keepOpen = false) => () => {
    setAsk(null)
    setNote('')
    setChanging(false)
    setPicked('')
    onDone(text, keepOpen)
  }
  const openAsk = (a: Ask) => {
    setNote('')
    setError(null)
    setAsk(a)
  }
  const confirm = () => {
    const text = note.trim()
    if (ask === 'reject') {
      if (text.length < 3) return setError('Ghi lý do từ chối (tối thiểu 3 ký tự).')
      return void run(() => rejectLate(r.id, text), finish(`Đã từ chối đơn của ${who}.`))
    }
    if (ask === 'escalate') return void run(() => escalateLate(r.id, text), finish('Đã báo quản lý khác và chủ quán sắp xếp.'))
    void run(() => settleLate(r.id, text), finish(`Đã ghi nhận: không cần ai ở lại chờ ${who}.`))
  }
  const assign = () => {
    const c = candidates.find((x) => x.user.id === picked)
    if (!c) return setError('Chọn người ở lại hỗ trợ.')
    void run(() => assignLateCover(r.id, c), finish(`Đã báo ${nameOf(c.user)} ở lại tới ${time}.`))
  }
  return (
    <Modal
      title={`${who} xin đến trễ`}
      people={[r.user]}
      subtitle={shiftText(r.shift)}
      icon="schedule"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (ask && !busy) confirm()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <p className="text-body-sm font-bold text-on-surface">
          Đến lúc {time} <span className="font-normal text-on-surface-variant">(trễ {fmtLate(r.lateMinutes)})</span>
        </p>
        <LateState r={r} />
      </div>
      <p className="text-body-sm text-on-surface">Lý do: {r.reason}</p>
      {r.escalated && <p className="text-caption text-on-surface">Ca trước không có người ở lại{r.escalateNote && `: ${r.escalateNote}`}. Cần quản lý khác hoặc chủ quán sắp xếp.</p>}
      {r.cover && <p className="text-body-sm text-on-surface"><Who id={r.cover.id} name={r.cover.fullName} /> ở lại tới {time}</p>}
      {r.settled && <p className="text-body-sm text-on-surface">Tự sắp xếp trong ca{r.settleNote && `: ${r.settleNote}`}</p>}
      <Banner msg={error} />
      {r.mine && <p className="text-caption text-on-surface-variant">Đây là đơn của bạn: cần chủ quán hoặc quản lý khác xử lý</p>}
      {!r.mine && ask && (
        <div className="flex flex-wrap gap-space-xs">
          <input aria-label={ASK[ask].label} placeholder={ASK[ask].label} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={`${inputCls()} min-w-48 flex-1`} />
          <button type="button" disabled={busy} onClick={confirm} className={primary}>
            {ASK[ask].confirm}
          </button>
          <button type="button" disabled={busy} onClick={() => setAsk(null)} className={plain}>
            Quay lại
          </button>
        </div>
      )}
      {!r.mine && !ask && pending && (
        <div className="flex gap-space-xs">
          <button type="button" disabled={busy} onClick={() => void run(() => approveLate(r.id), finish(`Đã duyệt cho ${who} đến lúc ${time}. Hãy chọn người ở lại hỗ trợ.`, true))} className={primary}>
            <Icon name="check" size={16} /> Duyệt
          </button>
          <button type="button" disabled={busy} onClick={() => openAsk('reject')} className={plain}>
            Từ chối
          </button>
        </div>
      )}
      {!r.mine && !ask && arranging && (
        <div className="flex flex-wrap items-center gap-space-xs">
          {candidates.length ? (
            <>
              <p className="w-full text-caption text-on-surface-variant">Người ở lại nhận thông báo ngay, giờ ở lại tự tính công.</p>
              {picked && <Avatar id={picked} name={candidates.find((c) => c.user.id === picked)?.user.fullName} />}
              <select aria-label="Người ở lại hỗ trợ" value={picked} onChange={(e) => setPicked(e.target.value)} className={`${inputCls()} min-w-48 flex-1`}>
                <option value="">Chọn người ca trước ở lại</option>
                {candidates.map((c) => (
                  <option key={c.user.id} value={c.user.id}>
                    {nameOf(c.user)} – {c.shift.name}
                    {c.shift.positionName && `, ${c.shift.positionName}`}
                    {c.samePosition && ' (cùng vị trí)'}
                  </option>
                ))}
              </select>
              <button type="button" disabled={busy} onClick={assign} className={primary}>
                Báo ở lại
              </button>
            </>
          ) : (
            <p className="w-full text-caption text-on-surface">Không có ai ở ca trước có thể ở lại.</p>
          )}
          {!r.escalated && (
            <button type="button" disabled={busy} onClick={() => openAsk('escalate')} className={plain}>
              Nhờ quản lý khác
            </button>
          )}
          {!r.settled && (
            <button type="button" disabled={busy} onClick={() => openAsk('settle')} className={plain}>
              Tự sắp xếp
            </button>
          )}
        </div>
      )}
      {!r.mine && !ask && !pending && !arranging && (
        <button type="button" onClick={() => setChanging(true)} className={plain}>
          Đổi cách sắp xếp
        </button>
      )}
    </Modal>
  )
}
