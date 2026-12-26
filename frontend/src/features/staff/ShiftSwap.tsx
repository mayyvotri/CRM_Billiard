import { useEffect, useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { acceptSwap, approveDouble, approveSwap, cancelSwap, createSwap, declineSwap, getDoubleRequests, getMySwaps, getSwapOptions, getSwapReviews, rejectDouble, rejectSwap } from '../../api/roster'
import type { DoubleRequest, ShiftSwap as Swap, SwapShift, SwapStatus } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner, CancelBtn, Modal } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import { fmtTime, vnDateKey } from '../customer/format'
import StaffLayout from './StaffLayout'
import { dayMonth, fmtRange, weekdayOf } from './workFormat'

// Đổi ca giữa 2 nhân viên (26/12/2026):
// - Màn "Đổi ca" (nhân viên): chọn ca của mình → chọn ca của đồng nghiệp → người đó đồng ý → quản lý duyệt → lịch mới đổi.
// - SwapReview: khối "Duyệt đổi ca" cho quản lý / chủ quán (Dashboard quản lý, Quản lý chấm công, Xếp lịch tuần).
// - DoubleReview: khối "Duyệt làm 2 ca trong ngày" (27/12/2026), hiện cùng chỗ với SwapReview.
// Quá hạn duyệt (9 tiếng trước ca sớm hơn) → máy chủ tự huỷ, ai cũng làm theo lịch cũ.

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const cardCls = 'space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const btn = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:cursor-wait disabled:opacity-60'
const primary = `${btn} bg-primary text-on-primary`
const plain = `${btn} bg-surface-container text-on-surface hover:bg-surface-container-high`

const dayOf = (iso: string) => {
  const d = vnDateKey(iso)
  return `${weekdayOf(d)} ${dayMonth(d)}`
}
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

/** Gọi API, hết phiên → về đăng nhập, lỗi khác → câu báo lỗi. */
function useAction(onLogout: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run(fn: () => Promise<unknown>, ok: () => void) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      ok()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      setError(genericError(err))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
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

export default function ShiftSwap({ user, onLogout, onNavigate }: Props) {
  const options = useLoad('swapOptions', (s) => getSwapOptions(undefined, s), onLogout)
  const swaps = useLoad('mySwaps', getMySwaps, onLogout)
  const [picking, setPicking] = useState<SwapShift | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const reload = () => {
    options.reload()
    swaps.reload()
  }
  useSocketEvent('roster:changed', reload)
  const done = (text: string) => {
    setNotice(text)
    setPicking(null)
    reload()
  }
  const mine = options.data?.mine
  return (
    <StaffLayout page="shiftSwap" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div>
        <h1 className="text-headline-lg tracking-tight text-on-surface">Đổi ca</h1>
        <p role="note" className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">
          Gửi chậm nhất là ngày hôm trước. Đồng nghiệp đồng ý, rồi quản lý duyệt trước giờ vào ca ít nhất 9 tiếng thì lịch mới đổi. Chưa được duyệt thì đi làm theo lịch cũ.
        </p>
      </div>
      <Notice text={notice} />
      <Banner msg={options.error ?? swaps.error} />
      <section aria-label="Yêu cầu đổi ca" className={cardCls}>
        <h2 className="text-headline-sm text-on-surface">Yêu cầu đổi ca</h2>
        {!swaps.data && !swaps.error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
        {swaps.data?.length === 0 && <p className="text-body-sm text-on-surface-variant">Chưa có yêu cầu nào.</p>}
        <ul className="divide-y divide-surface-container">
          {swaps.data?.map((s) => (
            <MySwapRow key={s.id} s={s} onDone={done} onLogout={onLogout} />
          ))}
        </ul>
      </section>
      <section aria-label="Ca của tôi" className={cardCls}>
        <h2 className="text-headline-sm text-on-surface">Ca của tôi còn đổi được</h2>
        {!mine && !options.error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
        {mine?.length === 0 && <p className="text-body-sm text-on-surface-variant">Bạn không có ca nào còn đổi được trong 3 tuần tới.</p>}
        <ul className="divide-y divide-surface-container">
          {mine?.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-space-sm py-space-sm">
              <ShiftText s={s} />
              {s.waiting ? (
                <span className="text-caption text-on-surface-variant">Đang có yêu cầu chờ</span>
              ) : (
                <button type="button" onClick={() => setPicking(s)} aria-label={`Đổi ${s.name} ${dayOf(s.startAt)}`} className={plain}>
                  <Icon name="swap_horiz" size={18} /> Đổi ca này
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
      {picking && <PickSwap shift={picking} onClose={() => setPicking(null)} onSent={(name) => done(`Đã gửi cho ${name}. Trong lúc chờ, lịch của bạn vẫn như cũ.`)} onLogout={onLogout} />}
    </StaffLayout>
  )
}

function MySwapRow({ s, onDone, onLogout }: { s: Swap; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, run } = useAction(onLogout)
  const sent = s.myRole === 'REQUESTER'
  const other = nameOf(sent ? s.target : s.requester)
  const [give, take] = sent ? [s.requesterShift, s.targetShift] : [s.targetShift, s.requesterShift]
  const open = s.status === 'WAITING_TARGET' || s.status === 'WAITING_MANAGER'
  return (
    <li aria-label={`Đổi ca với ${other}`} className="space-y-space-sm py-space-md">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <p className="text-body-sm font-semibold text-on-surface">{sent ? `Bạn muốn đổi ca với ${other}` : `${other} muốn đổi ca với bạn`}</p>
        <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${STATUS[s.status].cls}`}>{STATUS[s.status].label}</span>
      </div>
      <div className="grid gap-space-sm sm:grid-cols-2">
        <div className="rounded-xl bg-surface-container-low p-space-sm">
          <p className="text-caption text-on-surface-variant">Ca của bạn</p>
          <ShiftText s={give} />
        </div>
        <div className="rounded-xl bg-surface-container-low p-space-sm">
          <p className="text-caption text-on-surface-variant">Đổi lấy ca của {other}</p>
          <ShiftText s={take} />
        </div>
      </div>
      {s.reason && <p className="text-caption text-on-surface">Lý do: {s.reason}</p>}
      {s.reviewNote && <p className="text-caption text-on-surface">Ghi chú: {s.reviewNote}</p>}
      {open && <p className="text-caption text-on-surface-variant">Quản lý cần duyệt trước {deadline(s.deadlineAt)}</p>}
      <Banner msg={error} />
      {open && (
        <div className="flex flex-wrap gap-space-xs">
          {!sent && s.status === 'WAITING_TARGET' && (
            <>
              <button type="button" disabled={busy} onClick={() => void run(() => acceptSwap(s.id), () => onDone('Đã đồng ý đổi ca. Chờ quản lý duyệt, trong lúc chờ lịch vẫn như cũ.'))} className={primary}>
                <Icon name="check" size={16} /> Đồng ý
              </button>
              <button type="button" disabled={busy} onClick={() => void run(() => declineSwap(s.id), () => onDone(`Đã báo ${other} là bạn không đổi ca.`))} className={plain}>
                Không đồng ý
              </button>
            </>
          )}
          {sent && (
            <button type="button" disabled={busy} onClick={() => void run(() => cancelSwap(s.id), () => onDone('Đã huỷ yêu cầu đổi ca.'))} className={plain}>
              Huỷ yêu cầu
            </button>
          )}
        </div>
      )}
    </li>
  )
}

function PickSwap({ shift, onClose, onSent, onLogout }: { shift: SwapShift; onClose: () => void; onSent: (name: string) => void; onLogout: () => void }) {
  const { data, error: loadError } = useLoad(`swap-${shift.id}`, (s) => getSwapOptions(shift.id, s), onLogout)
  const [picked, setPicked] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const { busy, error, setError, run } = useAction(onLogout)
  const keyOf = (c: { user: { id: string }; shift: { id: string } }) => `${c.user.id}-${c.shift.id}`
  const choice = data?.candidates.find((c) => keyOf(c) === picked)
  return (
    <Modal
      title="Chọn ca muốn đổi"
      subtitle={`Ca của bạn: ${shift.name} ${dayOf(shift.startAt)}, ${fmtRange(shift.startAt, shift.endAt)}`}
      icon="swap_horiz"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (!choice) return setError('Chọn ca của đồng nghiệp.')
        void run(
          () => createSwap({ shiftId: shift.id, targetUserId: choice.user.id, targetShiftId: choice.shift.id, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
          () => onSent(nameOf(choice.user)),
        )
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          <button type="submit" disabled={busy || !data?.candidates.length} className={primary}>
            {busy ? 'Đang gửi…' : 'Gửi yêu cầu'}
          </button>
        </>
      }
    >
      <Banner msg={error ?? loadError} />
      {!data && !loadError && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
      {data?.candidates.length === 0 && <p className="text-body-sm text-on-surface-variant">Không có ca nào của đồng nghiệp đổi được với ca này (trùng giờ hoặc quá hạn).</p>}
      {!!data?.candidates.length && (
        <>
          <ul aria-label="Ca của đồng nghiệp" className="max-h-72 space-y-space-xs overflow-y-auto">
            {data.candidates.map((c) => (
              <li key={keyOf(c)}>
                <label className={`flex cursor-pointer items-center gap-space-sm rounded-xl p-space-sm ${picked === keyOf(c) ? 'bg-primary-container/30 ring-1 ring-primary' : 'bg-surface-container-low'}`}>
                  <input type="radio" name="swap" checked={picked === keyOf(c)} onChange={() => setPicked(keyOf(c))} />
                  <span>
                    <span className="block text-body-sm font-bold text-on-surface">{nameOf(c.user)}</span>
                    <ShiftText s={c.shift} />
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
  useEffect(() => {
    if (data) onPending?.(data.length)
  }, [data, onPending])
  if (!error && !notice && !data?.length) return null
  return (
    <section aria-label="Duyệt đổi ca" className={cardCls}>
      <div className="flex items-center gap-space-sm">
        <h2 className="text-headline-sm text-on-surface">Duyệt đổi ca</h2>
        {!!data?.length && <span className="rounded-full bg-error-container px-2 py-0.5 text-caption font-semibold text-on-error-container">{data.length} chờ duyệt</span>}
      </div>
      <p className="text-caption text-on-surface-variant">Hai nhân viên đã đồng ý. Không duyệt kịp hạn thì yêu cầu tự huỷ và lịch giữ nguyên.</p>
      <Banner msg={error} />
      <Notice text={notice} />
      <ul className="divide-y divide-surface-container">
        {data?.map((s) => (
          <ReviewRow
            key={s.id}
            s={s}
            onLogout={onLogout}
            onDone={(text) => {
              setNotice(text)
              reload()
              onChanged?.()
            }}
          />
        ))}
      </ul>
    </section>
  )
}

function ReviewRow({ s, onDone, onLogout }: { s: Swap; onDone: (text: string) => void; onLogout: () => void }) {
  const { busy, error, setError, run } = useAction(onLogout)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState('')
  const [a, b] = [nameOf(s.requester), nameOf(s.target)]
  const reject = () => {
    if (note.trim().length < 3) return setError('Ghi lý do từ chối (tối thiểu 3 ký tự).')
    void run(() => rejectSwap(s.id, note.trim()), () => onDone(`Đã từ chối đổi ca của ${a} và ${b}, lịch giữ nguyên.`))
  }
  return (
    <li aria-label={`${a} đổi ca với ${b}`} className="space-y-space-sm py-space-md">
      <div className="grid gap-space-sm sm:grid-cols-2">
        {([[a, s.requesterShift], [b, s.targetShift]] as const).map(([name, shift]) => (
          <div key={shift.id} className="rounded-xl bg-surface-container-low p-space-sm">
            <p className="text-body-sm font-bold text-on-surface">{name}</p>
            <ShiftText s={shift} />
          </div>
        ))}
      </div>
      {s.reason && <p className="text-caption text-on-surface">Lý do: {s.reason}</p>}
      {s.doubles?.map((d) => (
        <p key={d.user.id} role="note" className="rounded-lg bg-tertiary-fixed px-space-sm py-1.5 text-caption font-semibold text-on-tertiary-fixed-variant">
          Đổi xong {nameOf(d.user)} sẽ làm 2 ca trong {weekdayOf(d.date).toLowerCase()} {dayMonth(d.date)}
        </p>
      ))}
      <p className="text-caption font-semibold text-on-surface">Duyệt trước {deadline(s.deadlineAt)}</p>
      <Banner msg={error} />
      {s.myRole && <p className="text-caption text-on-surface-variant">Bạn có tên trong lượt đổi này: cần chủ quán hoặc quản lý khác duyệt</p>}
      {!s.myRole && !rejecting && (
        <div className="flex gap-space-xs">
          <button type="button" disabled={busy} onClick={() => void run(() => approveSwap(s.id), () => onDone(`Đã đổi ca giữa ${a} và ${b}.`))} className={primary}>
            <Icon name="check" size={16} /> Duyệt đổi ca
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
    </li>
  )
}

// ---------------- Quản lý / chủ quán: Duyệt làm 2 ca trong 1 ngày ----------------

// Không có yêu cầu nào thì không hiện gì (giống SwapReview)
export function DoubleReview({ onLogout, onPending, onChanged }: { onLogout: () => void; onPending?: (n: number) => void; onChanged?: () => void }) {
  const { data, error, reload } = useLoad('doubleReviews', getDoubleRequests, onLogout)
  useSocketEvent('roster:changed', reload)
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    if (data) onPending?.(data.length)
  }, [data, onPending])
  if (!error && !notice && !data?.length) return null
  return (
    <section aria-label="Duyệt làm 2 ca trong ngày" className={cardCls}>
      <div className="flex items-center gap-space-sm">
        <h2 className="text-headline-sm text-on-surface">Duyệt làm 2 ca trong ngày</h2>
        {!!data?.length && <span className="rounded-full bg-error-container px-2 py-0.5 text-caption font-semibold text-on-error-container">{data.length} chờ duyệt</span>}
      </div>
      <p className="text-caption text-on-surface-variant">Mỗi nhân viên chỉ làm 1 ca mỗi ngày. Duyệt thì ca thứ 2 mới vào lịch, chưa duyệt thì chỗ vẫn trống cho người khác.</p>
      <Banner msg={error} />
      <Notice text={notice} />
      <ul className="divide-y divide-surface-container">
        {data?.map((r) => (
          <DoubleRow
            key={`${r.shift.id}-${r.user.id}`}
            r={r}
            onLogout={onLogout}
            onDone={(text) => {
              setNotice(text)
              reload()
              onChanged?.()
            }}
          />
        ))}
      </ul>
    </section>
  )
}

function DoubleRow({ r, onDone, onLogout }: { r: DoubleRequest; onDone: (text: string) => void; onLogout: () => void }) {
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
    <li aria-label={`${name} xin làm 2 ca`} className="space-y-space-sm py-space-md">
      <p className="text-body-sm font-bold text-on-surface">{name}</p>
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
      {r.reason && <p className="text-caption text-on-surface">Lý do: {r.reason}</p>}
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
    </li>
  )
}
