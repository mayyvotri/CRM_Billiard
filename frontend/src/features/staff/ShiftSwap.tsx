import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { acceptSwap, approveDouble, approveSwap, cancelSwap, createSwap, declineSwap, getDoubleRequests, getMySwaps, getSwapOptions, getSwapReviews, rejectDouble, rejectSwap } from '../../api/roster'
import type { DoubleRequest, ShiftSwap as Swap, SwapMine, SwapPerson, SwapShift, SwapStatus } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Avatar, Banner, CancelBtn, Modal, ReviewCard, Who } from '../admin/adminUi'
import { fmtTime, vnDateKey } from '../customer/format'
import { dayMonth, fmtRange, weekdayOf } from './workFormat'

// Đổi ca giữa 2 nhân viên (26/12/2026):
// - SwapArea (nhân viên, trong màn Lịch làm việc; 29/12/2026 bỏ màn "Đổi ca" riêng): 2 nút ngay trong ô ca của mình:
//   "Đổi ca" → chọn ca của đồng nghiệp, "Nhường ca" (chỉ chọn người làm thay, không nhận lại ca) → người đó đồng ý → lịch đổi.
//   Lịch tuần chưa chốt: đồng ý là đổi luôn. Đã chốt (01/01/2027): còn phải chờ quản lý duyệt, mỗi người 2 lượt mỗi tuần.
// - SwapReview: khối "Duyệt đổi ca" cho quản lý / chủ quán (Dashboard quản lý, Quản lý chấm công, Xếp lịch tuần).
// - DoubleReview: khối "Duyệt làm 2 ca trong ngày" (27/12/2026), hiện cùng chỗ với SwapReview.
// Hai khối duyệt: mỗi yêu cầu 1 card nhỏ, bấm vào mở chi tiết + nút duyệt (30/12/2026).
// Quá hạn duyệt (9 tiếng trước ca sớm hơn) → máy chủ tự huỷ, ai cũng làm theo lịch cũ.

const cardCls = 'space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-wait disabled:opacity-60'
const primary = `${btn} bg-primary text-on-primary`
const cellBtn = 'inline-flex min-h-9 w-full cursor-pointer items-center justify-center gap-1 rounded-md px-2 py-1 text-caption font-semibold' // nút trong ô ca
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`

const dayOf = (iso: string) => {
  const d = vnDateKey(iso)
  return `${weekdayOf(d)} ${dayMonth(d)}`
}
const tagCls = 'rounded-full px-2 py-0.5 text-caption font-semibold'
const tagWarn = `${tagCls} bg-tertiary-fixed text-on-tertiary-fixed-variant`
const tagMute = `${tagCls} bg-surface-container-high text-on-surface-variant`
const deadline = (iso: string) => `${fmtTime(iso)} ${dayMonth(vnDateKey(iso))}`
const nameOf = (p: { fullName: string | null }) => p.fullName ?? 'Nhân viên'

function ShiftText({ s }: { s: SwapShift }) {
  return (
    <span>
      <span className="block text-body-sm font-semibold text-on-surface">
        {s.name} · {dayOf(s.startAt)}
      </span>
      <span className="block text-caption text-on-surface-variant">
        {fmtRange(s.startAt, s.endAt)}
        {s.positionName && ` · ${s.positionName}`}
      </span>
    </span>
  )
}

const Notice = ({ text }: { text: string | null }) =>
  text ? (
    <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
      {text}
    </p>
  ) : null

const STATUS: Record<SwapStatus, { label: string; cls: string }> = {
  WAITING_TARGET: { label: 'Chờ đồng nghiệp trả lời', cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant' },
  WAITING_MANAGER: { label: 'Chờ quản lý duyệt', cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant' },
  APPROVED: { label: 'Đã đổi ca', cls: 'bg-emerald-500/15 text-emerald-300' },
  DECLINED: { label: 'Không đồng ý', cls: 'bg-error-container text-on-error-container' },
  REJECTED: { label: 'Quản lý từ chối', cls: 'bg-error-container text-on-error-container' },
  CANCELLED: { label: 'Đã huỷ', cls: 'bg-surface-container-high text-on-surface-variant' },
  EXPIRED: { label: 'Quá hạn duyệt, lịch giữ nguyên', cls: 'bg-surface-container-high text-on-surface-variant' },
}

const isOpen = (s: Swap) => s.status === 'WAITING_TARGET' || s.status === 'WAITING_MANAGER'
const myShiftOf = (s: Swap) => (s.myRole === 'REQUESTER' ? s.requesterShift : s.targetShift)

/** Bọc bảng Lịch làm việc: children(action) vẽ bảng, action(id ca) = 2 nút "Đổi ca", "Nhường ca" / ghi chú đặt trong ô ca của mình. */
export function SwapArea({ onLogout, onChanged, children }: { onLogout: () => void; onChanged: () => void; children: (action: (shiftId: string) => ReactNode) => ReactNode }) {
  const options = useLoad('swapOptions', (s) => getSwapOptions(undefined, s), onLogout)
  const swaps = useLoad('mySwaps', getMySwaps, onLogout)
  const [picking, setPicking] = useState<{ shift: SwapMine; giving: boolean } | null>(null) // giving: bấm "Nhường ca"
  const [notice, setNotice] = useState<string | null>(null)
  const reload = () => {
    options.reload()
    swaps.reload()
    onChanged()
  }
  useSocketEvent('roster:changed', reload)
  const done = (text: string) => {
    setNotice(text)
    setPicking(null)
    reload()
  }
  const open = swaps.data?.filter(isOpen) ?? []
  const history = swaps.data?.filter((s) => !isOpen(s)) ?? []
  const action = (shiftId: string) => {
    if (open.some((s) => myShiftOf(s)?.id === shiftId)) return <span className="mt-1 text-caption font-semibold text-on-surface">Đang chờ {open.some((s) => myShiftOf(s)?.id === shiftId && !s.targetShift) ? 'nhường ca' : 'đổi ca'}</span>
    const s = options.data?.mine.find((x) => x.id === shiftId)
    if (!s) return null
    if (s.left === 0) return <span className="mt-1 text-caption text-on-surface-variant">Hết lượt đổi ca tuần này</span>
    return (
      <span className="mt-1.5 flex flex-col gap-1">
        <button type="button" onClick={() => setPicking({ shift: s, giving: false })} aria-label={`Đổi ${s.name} ${dayOf(s.startAt)}`} className={`${cellBtn} bg-primary-container text-on-primary hover:bg-primary`}>
          <Icon name="swap_horiz" size={16} /> Đổi ca
        </button>
        <button type="button" onClick={() => setPicking({ shift: s, giving: true })} aria-label={`Nhường ${s.name} ${dayOf(s.startAt)}`} className={`${cellBtn} bg-surface-container-high text-on-surface hover:bg-surface-container-highest`}>
          <Icon name="person_add" size={16} /> Nhường ca
        </button>
      </span>
    )
  }
  return (
    <div className="space-y-space-md">
      <Notice text={notice} />
      <Banner msg={options.error ?? swaps.error} />
      {open.length > 0 && (
        <section aria-label="Yêu cầu đổi ca">
          <ul className="grid gap-space-sm lg:grid-cols-2 2xl:grid-cols-3 [&>li]:rounded-2xl [&>li]:bg-white/[0.07] [&>li]:p-space-md">
            {open.map((s) => (
              <MySwapRow key={s.id} s={s} onDone={done} onLogout={onLogout} />
            ))}
          </ul>
        </section>
      )}
      {children(action)}
      {history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-body-sm font-semibold text-on-surface-variant">Lịch sử đổi ca ({history.length})</summary>
          <ul className="divide-y divide-surface-container">
            {history.map((s) => (
              <MySwapRow key={s.id} s={s} onDone={done} onLogout={onLogout} />
            ))}
          </ul>
        </details>
      )}
      {picking && <PickSwap {...picking} perWeek={options.data?.perWeek ?? 2} onClose={() => setPicking(null)} onSent={(name) => done(`Đã gửi cho ${name}. Trong lúc chờ, lịch của bạn vẫn như cũ.`)} onLogout={onLogout} />}
    </div>
  )
}

function MySwapRow({ s, onDone, onLogout }: { s: Swap; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  const sent = s.myRole === 'REQUESTER'
  const other = nameOf(sent ? s.target : s.requester)
  const giving = !s.targetShift // nhường ca: chỉ có 1 ca
  const word = giving ? 'nhường ca' : 'đổi ca'
  const boxes: [string, SwapShift][] = !s.targetShift
    ? [[sent ? 'Ca bạn nhường' : 'Ca bạn làm thay', s.requesterShift]]
    : sent
      ? [['Ca của bạn', s.requesterShift], [`Đổi lấy ca của ${other}`, s.targetShift]]
      : [['Ca của bạn', s.targetShift], [`Đổi lấy ca của ${other}`, s.requesterShift]]
  const title = giving ? (sent ? `Bạn muốn nhường ca cho ${other}` : `${other} muốn nhường ca cho bạn`) : sent ? `Bạn muốn đổi ca với ${other}` : `${other} muốn đổi ca với bạn`
  const open = isOpen(s)
  return (
    <li aria-label={giving ? `Nhường ca: ${other}` : `Đổi ca với ${other}`} className="space-y-space-sm py-space-md">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <p className="flex min-w-0 items-center gap-space-sm text-body-sm font-semibold text-on-surface">
          <Avatar id={(sent ? s.target : s.requester).id} name={other} /> <span className="min-w-0">{title}</span>
        </p>
        <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${STATUS[s.status].cls}`}>{giving && s.status === 'APPROVED' ? 'Đã nhường ca' : STATUS[s.status].label}</span>
      </div>
      <div className="grid gap-space-sm sm:grid-cols-2">
        {boxes.map(([label, shift]) => (
          <div key={label} className="rounded-xl bg-surface-container-low p-space-sm">
            <p className="text-caption text-on-surface-variant">{label}</p>
            <ShiftText s={shift} />
          </div>
        ))}
      </div>
      {s.reason && <p className="text-caption text-on-surface">Lý do: {s.reason}</p>}
      {s.reviewNote && <p className="text-caption text-on-surface">Ghi chú: {s.reviewNote}</p>}
      {open && <p className="text-caption text-on-surface-variant">{s.needsManager === false ? `${sent ? other : 'Bạn'} cần trả lời trước ${deadline(s.deadlineAt)}. Đồng ý là lịch đổi luôn.` : `Quản lý cần duyệt trước ${deadline(s.deadlineAt)}`}</p>}
      <Banner msg={error} />
      {open && (
        <div className="flex flex-wrap gap-space-xs">
          {!sent && s.status === 'WAITING_TARGET' && (
            <>
              <button type="button" disabled={busy} onClick={() => void run(() => acceptSwap(s.id), (list) => onDone(`Đã đồng ý ${giving ? 'nhận ca' : 'đổi ca'}. ${list.find((x) => x.id === s.id)?.status === 'APPROVED' ? 'Lịch của bạn đã đổi.' : 'Chờ quản lý duyệt, trong lúc chờ lịch vẫn như cũ.'}`))} className={primary}>
                <Icon name="check" size={16} /> {giving ? 'Đồng ý nhận ca' : 'Đồng ý'}
              </button>
              <button type="button" disabled={busy} onClick={() => void run(() => declineSwap(s.id), () => onDone(`Đã báo ${other} là bạn không ${giving ? 'nhận ca' : 'đổi ca'}.`))} className={plain}>
                Không đồng ý
              </button>
            </>
          )}
          {sent && (
            <button type="button" disabled={busy} onClick={() => void run(() => cancelSwap(s.id), () => onDone(`Đã huỷ yêu cầu ${word}.`))} className={plain}>
              Huỷ yêu cầu
            </button>
          )}
        </div>
      )}
    </li>
  )
}

// giving = false: đổi lấy ca khác · true: nhường hẳn ca
function PickSwap({ shift, giving, perWeek, onClose, onSent, onLogout }: { shift: SwapMine; giving: boolean; perWeek: number; onClose: () => void; onSent: (name: string) => void; onLogout: () => void }) {
  const { data, error: loadError } = useLoad(`swap-${shift.id}`, (s) => getSwapOptions(shift.id, s), onLogout)
  const [picked, setPicked] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const { busy, error, setError, run } = useAction(onLogout)
  const choices: { key: string; user: SwapPerson; shift?: SwapShift; sameDay?: boolean; needsManager?: boolean }[] = giving
    ? (data?.receivers ?? []).map((r) => ({ key: r.user.id, ...r }))
    : (data?.candidates ?? []).map((c) => ({ key: `${c.user.id}-${c.shift.id}`, ...c }))
  const choice = choices.find((c) => c.key === picked)
  const free = shift.left === null // lịch tuần chưa chốt
  return (
    <Modal
      title={giving ? 'Nhường ca' : 'Đổi ca'}
      subtitle={`Ca của bạn: ${shift.name} ${dayOf(shift.startAt)}, ${fmtRange(shift.startAt, shift.endAt)}`}
      icon={giving ? 'person_add' : 'swap_horiz'}
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (!choice) return setError(giving ? 'Chọn người làm thay bạn.' : 'Chọn ca của đồng nghiệp.')
        void run(
          () => createSwap({ shiftId: shift.id, targetUserId: choice.user.id, ...(choice.shift ? { targetShiftId: choice.shift.id } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) }),
          () => onSent(nameOf(choice.user)),
        )
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          <button type="submit" disabled={busy || !choices.length} className={primary}>
            {busy ? 'Đang gửi…' : 'Gửi yêu cầu'}
          </button>
        </>
      }
    >
      <p className="text-body-sm text-on-surface">{giving ? 'Chọn người làm thay. Bạn nghỉ ca này và không nhận lại ca nào.' : 'Chọn ca của đồng nghiệp để hai người đổi cho nhau.'}</p>
      <p role="note" className="text-caption text-on-surface-variant">
        {free
          ? 'Lịch tuần này chưa chốt: đồng nghiệp đồng ý là lịch đổi luôn. Gửi chậm nhất là ngày hôm trước.'
          : `Lịch tuần đã chốt: đồng nghiệp đồng ý, rồi quản lý duyệt trước giờ vào ca ít nhất 9 tiếng thì lịch mới đổi. Chưa được duyệt thì đi làm theo lịch cũ.${shift.left === undefined ? '' : ` Bạn còn ${shift.left}/${perWeek} lượt đổi hoặc nhường trong tuần.`}`}
      </p>
      <Banner msg={error ?? loadError} />
      {!data && !loadError && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
      {data && !choices.length && <p className="text-body-sm text-on-surface-variant">{giving ? 'Không có ai nhận được ca này: mọi người đều có ca trùng giờ.' : 'Không có ca nào của đồng nghiệp đổi được với ca này (trùng giờ hoặc quá hạn). Bạn có thể dùng nút Nhường ca.'}</p>}
      {!!choices.length && (
        <>
          <ul aria-label={giving ? 'Người làm thay' : 'Ca của đồng nghiệp'} className="max-h-72 space-y-space-xs overflow-y-auto">
            {choices.map((c) => (
              <li key={c.key}>
                <label className={`flex cursor-pointer items-center gap-space-sm rounded-xl p-space-sm ${picked === c.key ? 'bg-primary-container/30 ring-1 ring-primary' : 'bg-surface-container-low'}`}>
                  <input type="radio" name="swap" checked={picked === c.key} onChange={() => setPicked(c.key)} />
                  <Avatar id={c.user.id} name={c.user.fullName} />
                  <span>
                    <span className="block text-body-sm font-bold text-on-surface">{nameOf(c.user)}</span>
                    {c.shift && <ShiftText s={c.shift} />}
                    {c.sameDay && <span className="block text-caption text-on-surface-variant">Đã có ca khác hôm đó, nhận thêm là làm 2 ca{free && ', cần quản lý duyệt'}</span>}
                    {free && c.needsManager && <span className="block text-caption text-on-surface-variant">Lượt này cần quản lý duyệt</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
            Lý do (không bắt buộc)
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none" />
          </label>
        </>
      )}
    </Modal>
  )
}

// ---------------- Quản lý / chủ quán: Duyệt đổi ca ----------------

// Không có yêu cầu nào thì không hiện gì. onPending: báo số đang chờ; onChanged: vừa duyệt / từ chối
export function SwapReview({ onLogout, onPending, onChanged }: { onLogout: () => void; onPending?: (n: number) => void; onChanged?: () => void }) {
  const { data, error, reload } = useLoad('swapReviews', getSwapReviews, onLogout)
  useSocketEvent('roster:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const opened = data?.find((s) => s.id === openId) // đã xử lý ở nơi khác → chi tiết tự tắt
  useEffect(() => {
    if (data) onPending?.(data.length)
  }, [data, onPending])
  if (!error && !notice && !data?.length) return null
  return (
    <>
      <section aria-label="Duyệt đổi ca" className={cardCls}>
        <div className="flex items-center gap-space-sm">
          <h2 className="text-headline-sm text-on-surface">Duyệt đổi ca</h2>
          {!!data?.length && <span className="rounded-full bg-error-container px-2 py-0.5 text-caption font-semibold text-on-error-container">{data.length} chờ duyệt</span>}
        </div>
        <p className="text-caption text-on-surface-variant">Hai nhân viên đã đồng ý. Không duyệt kịp hạn thì yêu cầu tự huỷ và lịch giữ nguyên.</p>
        <Banner msg={error} />
        <Notice text={notice} />
        <ul className="grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">
          {data?.map((s) => (
            <ReviewCard
              key={s.id}
              people={[s.requester, s.target]}
              name={s.targetShift ? `${nameOf(s.requester)} ⇄ ${nameOf(s.target)}` : `${nameOf(s.requester)} → ${nameOf(s.target)}`}
              label={`Xem chi tiết: ${swapTitle(s)}`}
              lines={[`${s.requesterShift.name} · ${dayOf(s.requesterShift.startAt)}`, s.targetShift && `Đổi với ${s.targetShift.name} · ${dayOf(s.targetShift.startAt)}`, `Duyệt trước ${deadline(s.deadlineAt)}`]}
              tags={
                <>
                  <span className={tagWarn}>{s.targetShift ? 'Đổi ca' : 'Nhường ca'}</span>
                  {!!s.doubles?.length && <span className={tagMute}>Làm 2 ca</span>}
                  {s.myRole && <span className={tagMute}>Có tên bạn</span>}
                </>
              }
              onOpen={() => {
                setNotice(null)
                setOpenId(s.id)
              }}
            />
          ))}
        </ul>
      </section>
      {/* Ngoài thẻ: nền mờ của thẻ làm hộp thoại bị nhốt bên trong */}
      {opened && (
        <SwapDetail
          key={opened.id}
          s={opened}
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

const swapTitle = (s: Swap) => `${nameOf(s.requester)} ${s.targetShift ? 'đổi ca với' : 'nhường ca cho'} ${nameOf(s.target)}`

export function SwapDetail({ s, onClose, onDone, onLogout }: { s: Swap; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, setError, run } = useAction(onLogout)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const [a, b] = [nameOf(s.requester), nameOf(s.target)]
  const reject = () => {
    if (note.trim().length < 3) return setError('Ghi lý do từ chối (tối thiểu 3 ký tự).')
    void run(() => rejectSwap(s.id, note.trim()), () => onDone(`Đã từ chối ${s.targetShift ? 'đổi ca' : 'nhường ca'} của ${a} và ${b}, lịch giữ nguyên.`))
  }
  return (
    <Modal
      title={swapTitle(s)}
      people={[s.requester, s.target]}
      subtitle={`Duyệt trước ${deadline(s.deadlineAt)}`}
      icon="swap_horiz"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (rejecting && !busy) reject()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      {!s.targetShift && (
        <p className="text-body-sm font-semibold text-on-surface">
          Nhường ca: {b} làm thay {a}
        </p>
      )}
      <div className="grid gap-space-sm sm:grid-cols-2">
        {([[s.requester, s.requesterShift], [s.target, s.targetShift]] as const).map(([p, shift]) => shift && (
          <div key={shift.id} className="rounded-xl bg-surface-container-low p-space-sm">
            <p className="text-body-sm font-bold text-on-surface"><Who id={p.id} name={p.fullName} /></p>
            <ShiftText s={shift} />
          </div>
        ))}
      </div>
      {s.reason && <p className="text-body-sm text-on-surface">Lý do: {s.reason}</p>}
      {s.doubles?.map((d) => (
        <p key={d.user.id} role="note" className="rounded-lg bg-tertiary-fixed px-space-sm py-1.5 text-caption font-semibold text-on-tertiary-fixed-variant">
          {s.targetShift ? 'Đổi' : 'Nhường'} xong {nameOf(d.user)} sẽ làm 2 ca trong {weekdayOf(d.date).toLowerCase()} {dayMonth(d.date)}
        </p>
      ))}
      <Banner msg={error} />
      {s.myRole && <p className="text-caption text-on-surface-variant">Bạn có tên trong lượt đổi này: cần chủ quán hoặc quản lý khác duyệt</p>}
      {!s.myRole && !rejecting && (
        <div className="flex gap-space-xs">
          <button type="button" disabled={busy} onClick={() => void run(() => approveSwap(s.id), () => onDone(s.targetShift ? `Đã đổi ca giữa ${a} và ${b}.` : `Đã duyệt: ${b} làm thay ca của ${a}.`))} className={primary}>
            <Icon name="check" size={16} /> {s.targetShift ? 'Duyệt đổi ca' : 'Duyệt nhường ca'}
          </button>
          <button type="button" disabled={busy} onClick={() => setRejecting(true)} className={plain}>
            Từ chối
          </button>
        </div>
      )}
      {!s.myRole && rejecting && (
        <div className="flex flex-wrap gap-space-xs">
          <input aria-label="Lý do từ chối" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Lý do từ chối" className="min-w-48 flex-1 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none" />
          <button type="button" disabled={busy} onClick={reject} className={primary}>
            Xác nhận từ chối
          </button>
          <button type="button" disabled={busy} onClick={() => setRejecting(false)} className={plain}>
            Quay lại
          </button>
        </div>
      )}
    </Modal>
  )
}

// ---------------- Quản lý / chủ quán: Duyệt làm 2 ca trong 1 ngày ----------------

// Không có yêu cầu nào thì không hiện gì (giống SwapReview)
export function DoubleReview({ onLogout, onPending, onChanged }: { onLogout: () => void; onPending?: (n: number) => void; onChanged?: () => void }) {
  const { data, error, reload } = useLoad('doubleReviews', getDoubleRequests, onLogout)
  useSocketEvent('roster:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const keyOf = (r: DoubleRequest) => `${r.shift.id}-${r.user.id}`
  const opened = data?.find((r) => keyOf(r) === openId)
  useEffect(() => {
    if (data) onPending?.(data.length)
  }, [data, onPending])
  if (!error && !notice && !data?.length) return null
  return (
    <>
      <section aria-label="Duyệt làm 2 ca trong ngày" className={cardCls}>
        <div className="flex items-center gap-space-sm">
          <h2 className="text-headline-sm text-on-surface">Duyệt làm 2 ca trong ngày</h2>
          {!!data?.length && <span className="rounded-full bg-error-container px-2 py-0.5 text-caption font-semibold text-on-error-container">{data.length} chờ duyệt</span>}
        </div>
        <p className="text-caption text-on-surface-variant">Mỗi nhân viên chỉ làm 1 ca mỗi ngày. Duyệt thì ca thứ 2 mới vào lịch và tính mức tăng ca, chưa duyệt thì chỗ vẫn trống cho người khác.</p>
        <Banner msg={error} />
        <Notice text={notice} />
        <ul className="grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">
          {data?.map((r) => (
            <ReviewCard
              key={keyOf(r)}
              people={[r.user]}
              name={nameOf(r.user)}
              label={`Xem chi tiết: ${nameOf(r.user)} xin làm 2 ca`}
              lines={[`Xin thêm ${r.shift.name} · ${dayOf(r.shift.startAt)}`, r.sameDay.length > 0 && `Đã có ${r.sameDay.map((s) => s.name).join(', ')}`]}
              tags={
                <>
                  {r.left === 0 ? <span className={tagMute}>Đã đủ người</span> : <span className={tagWarn}>Chờ duyệt</span>}
                  {r.mine && <span className={tagMute}>Của bạn</span>}
                </>
              }
              onOpen={() => {
                setNotice(null)
                setOpenId(keyOf(r))
              }}
            />
          ))}
        </ul>
      </section>
      {/* Ngoài thẻ: nền mờ của thẻ làm hộp thoại bị nhốt bên trong */}
      {opened && (
        <DoubleDetail
          key={openId}
          r={opened}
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

export function DoubleDetail({ r, onClose, onDone, onLogout }: { r: DoubleRequest; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, setError, run } = useAction(onLogout)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const name = nameOf(r.user)
  const what = `${r.shift.name} ${dayOf(r.shift.startAt).toLowerCase()}`
  const reject = () => {
    if (note.trim().length < 3) return setError('Ghi lý do từ chối (tối thiểu 3 ký tự).')
    void run(() => rejectDouble(r, note.trim()), () => onDone(`Đã từ chối ${name} làm thêm ${what}.`))
  }
  return (
    <Modal
      title={`${name} xin làm 2 ca`}
      people={[r.user]}
      subtitle={dayOf(r.shift.startAt)}
      icon="event_repeat"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (rejecting && !busy) reject()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <div className="grid gap-space-sm sm:grid-cols-2">
        <div className="rounded-xl bg-surface-container-low p-space-sm">
          <p className="text-caption text-on-surface-variant">Đã có trong ngày</p>
          {r.sameDay.map((s) => (
            <ShiftText key={s.id} s={s} />
          ))}
          {!r.sameDay.length && <p className="text-body-sm text-on-surface">Không còn ca nào khác</p>}
        </div>
        <div className="rounded-xl bg-surface-container-low p-space-sm">
          <p className="text-caption text-on-surface-variant">Xin làm thêm</p>
          <ShiftText s={r.shift} />
        </div>
      </div>
      {r.reason && <p className="text-body-sm text-on-surface">Lý do: {r.reason}</p>}
      {r.left === 0 && <p className="text-caption font-semibold text-error">Vị trí này đã đủ người, muốn duyệt phải bỏ bớt người trong ca</p>}
      <Banner msg={error} />
      {r.mine && <p className="text-caption text-on-surface-variant">Đây là yêu cầu của bạn: cần chủ quán hoặc quản lý khác duyệt</p>}
      {!r.mine && !rejecting && (
        <div className="flex gap-space-xs">
          <button type="button" disabled={busy || r.left === 0} onClick={() => void run(() => approveDouble(r), () => onDone(`Đã duyệt ${name} làm thêm ${what}.`))} className={primary}>
            <Icon name="check" size={16} /> Duyệt làm 2 ca
          </button>
          <button type="button" disabled={busy} onClick={() => setRejecting(true)} className={plain}>
            Từ chối
          </button>
        </div>
      )}
      {!r.mine && rejecting && (
        <div className="flex flex-wrap gap-space-xs">
          <input aria-label="Lý do từ chối" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Lý do từ chối" className="min-w-48 flex-1 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none" />
          <button type="button" disabled={busy} onClick={reject} className={primary}>
            Xác nhận từ chối
          </button>
          <button type="button" disabled={busy} onClick={() => setRejecting(false)} className={plain}>
            Quay lại
          </button>
        </div>
      )}
    </Modal>
  )
}
