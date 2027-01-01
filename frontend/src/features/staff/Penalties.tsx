import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { cancelPenalty, createPenalty, getPenalties, updatePenalty } from '../../api/attendance'
import type { Penalty } from '../../api/attendance'
import { ApiError } from '../../api/client'
import { Icon } from '../../components/Icon'
import { useAction } from '../../hooks/useAction'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { Banner, CancelBtn, FieldError, Modal, ReviewCard, Who } from '../admin/adminUi'
import { inputCls } from '../admin/adminUiUtils'
import { fmtTime, vnDateKey } from '../customer/format'
import { WalkoutReview } from './AttendanceRequests'
import { MonthStepper } from './MyPay'
import { addMonths, dayMonth, fmtMonth, fmtVnd, weekdayOf } from './workFormat'

// Phạt nhân viên (31/12/2026), chủ quán + quản lý:
// - PenaltyButton + PenaltyDialog: nút "Phạt nhân viên" và popup chọn người, ngày, số tiền, lý do. Có hiệu lực ngay, tự trừ vào lương tháng đó.
// - PenaltyTab: tab "Phạt" ở Lịch & Chấm công = bỏ ca + các khoản phạt trong tháng, mỗi lần 1 card, bấm vào để sửa / huỷ.

const nameOf = (p: Penalty) => p.staff.fullName ?? 'Nhân viên'
const okBtn = 'cursor-pointer rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary disabled:cursor-wait disabled:opacity-60'
const pill = (text: string, warn = false) => <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${warn ? 'bg-error-container text-on-error-container' : 'bg-surface-container-high text-on-surface'}`}>{text}</span>
const parse = (money: string, reason: string) => {
  const amount = /^\d+$/.test(money.trim()) ? Number(money) : 0
  return { amount, errors: { ...(amount > 0 ? {} : { money: 'Nhập số tiền phạt lớn hơn 0.' }), ...(reason.trim().length >= 3 ? {} : { reason: 'Ghi lý do phạt (tối thiểu 3 ký tự).' }) } as Errors }
}
type Errors = { user?: string; money?: string; reason?: string }

/** Ô số tiền + lý do, dùng chung cho phạt mới và sửa */
function MoneyReason({ money, reason, errors, onMoney, onReason }: { money: string; reason: string; errors: Errors; onMoney: (v: string) => void; onReason: (v: string) => void }) {
  return (
    <>
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Số tiền phạt (đ)
        <input type="number" inputMode="numeric" min={0} step={1000} value={money} onChange={(e) => onMoney(e.target.value)} aria-invalid={!!errors.money} aria-describedby="penalty-money-err" className={inputCls()} />
      </label>
      <FieldError id="penalty-money-err" msg={errors.money} />
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Lý do
        <textarea rows={2} maxLength={300} value={reason} onChange={(e) => onReason(e.target.value)} aria-invalid={!!errors.reason} aria-describedby="penalty-reason-err" placeholder="Vd: nghe điện thoại khi đang phục vụ khách" className={inputCls()} />
      </label>
      <FieldError id="penalty-reason-err" msg={errors.reason} />
    </>
  )
}

export function PenaltyButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex cursor-pointer items-center gap-1 rounded-lg bg-error-container px-3 py-2 text-body-sm font-semibold text-on-error-container hover:opacity-80">
      <Icon name="gavel" size={18} /> Phạt nhân viên
    </button>
  )
}

/** Mở ngoài các khối <section> (khối có hiệu ứng mờ làm popup lệch chỗ). */
export function PenaltyDialog({ onClose, onDone, onLogout }: { onClose: () => void; onDone: (text: string, month: string) => void; onLogout: () => void }) {
  const [today] = useState(() => vnDateKey(new Date()))
  const { data, error: loadError } = useLoad('penaltyStaff', (s) => getPenalties(undefined, s), onLogout)
  const [userId, setUserId] = useState('')
  const [date, setDate] = useState(today)
  const [money, setMoney] = useState('')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [warn, setWarn] = useState<string | null>(null) // ngày đó đã bị phạt: hỏi lại trước khi phạt thêm
  const { busy, error, run } = useAction(onLogout)
  const staff = data?.staff ?? []

  function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const { amount, errors: next } = parse(money, reason)
    if (!userId) next.user = 'Chọn nhân viên.'
    setErrors(next)
    if (Object.keys(next).length) return
    void run(
      async () => {
        try {
          await createPenalty({ userId, date, amount, reason: reason.trim(), ...(warn ? { confirm: true } : {}) })
          return null
        } catch (err) {
          if (err instanceof ApiError && err.details[0]?.reason === 'ALREADY_FINED') return err.message
          throw err
        }
      },
      (again) => {
        if (again) return setWarn(again)
        onDone(`Đã phạt ${staff.find((s) => s.id === userId)?.fullName ?? 'nhân viên'} ${fmtVnd(amount)}, trừ vào lương tháng ${fmtMonth(date)}.`, date.slice(0, 7))
      },
    )
  }
  return (
    <Modal
      title="Phạt nhân viên"
      people={staff.filter((s) => s.id === userId)}
      subtitle="Có hiệu lực ngay, tự trừ vào lương tháng"
      icon="gavel"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy || !date} className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error disabled:cursor-not-allowed disabled:opacity-60">
            {warn ? 'Vẫn phạt thêm' : 'Phạt'}
          </button>
        </>
      }
    >
      <Banner msg={error ?? loadError} />
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Nhân viên
        <select
          value={userId}
          onChange={(e) => {
            setUserId(e.target.value)
            setWarn(null)
          }}
          aria-invalid={!!errors.user}
          aria-describedby="penalty-user-err"
          className={inputCls()}
        >
          <option value="">{data ? 'Chọn nhân viên' : 'Đang tải…'}</option>
          {staff.map((s) => (
            <option key={s.id} value={s.id}>
              {s.fullName ?? 'Nhân viên'}
            </option>
          ))}
        </select>
      </label>
      <FieldError id="penalty-user-err" msg={errors.user} />
      <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
        Ngày vi phạm
        <input
          type="date"
          value={date}
          min={`${addMonths(today.slice(0, 7), -1)}-01`}
          max={today}
          onChange={(e) => {
            setDate(e.target.value)
            setWarn(null)
          }}
          className={inputCls()}
        />
      </label>
      <MoneyReason money={money} reason={reason} errors={errors} onMoney={setMoney} onReason={setReason} />
      <p className="text-caption text-on-surface-variant">Nhân viên, chủ quán và các quản lý khác sẽ nhận thông báo kèm lý do.</p>
      {warn && (
        <p role="alert" className="rounded-xl bg-tertiary-fixed px-space-md py-2 text-body-sm text-on-tertiary-fixed-variant">
          {warn}
        </p>
      )}
    </Modal>
  )
}

/** Tab "Phạt". focus: vừa phạt xong ở nút phía trên → mở tháng đó, hiện câu báo. */
export function PenaltyTab({ onLogout, onPending, focus }: { onLogout: () => void; onPending?: (n: number) => void; focus?: { text: string; month: string } | null }) {
  // Tháng này = undefined: chỉ khi đó mới báo số chưa đánh giá lên tab
  const pick = (m?: string) => (m === vnDateKey(new Date()).slice(0, 7) ? undefined : m)
  const [month, setMonth] = useState(() => pick(focus?.month))
  const { data, error, reload } = useLoad(`penalties-${month ?? 'now'}`, (s) => getPenalties(month, s), onLogout)
  useSocketEvent('attendance:changed', reload)
  const [notice, setNotice] = useState<string | null>(focus?.text ?? null)
  const [openId, setOpenId] = useState<string | null>(null)
  const items = data?.items ?? []
  const active = items.filter((p) => !p.cancelledAt)
  const opened = items.find((p) => p.id === openId)
  const shown = data?.month ?? month
  return (
    <div className="space-y-space-md">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        {shown && (
          <MonthStepper
            month={shown}
            onChange={(m) => {
              setNotice(null)
              setMonth(pick(m))
            }}
          />
        )}
        <p className="on-photo text-caption text-on-surface-variant">Tiền phạt tự trừ vào bảng lương của tháng đó. Sửa được tới khi chốt lương.</p>
      </div>
      {data?.lock && (
        <p role="note" className="rounded-xl bg-surface-container px-space-md py-2 text-body-sm text-on-surface">
          {data.lock === 'CLOSED' ? 'Lương tháng này đã chốt, chỉ xem.' : 'Đã qua hạn nhập lương tháng này, chủ quán xử lý phần còn lại.'}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
          {notice}
        </p>
      )}
      <WalkoutReview key={month ?? 'now'} month={month} onLogout={onLogout} onPending={onPending} />
      <section aria-label="Phạt khác" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
        <h2 className="flex flex-wrap items-center gap-space-sm text-headline-sm text-on-surface">
          Phạt khác {active.length > 0 && pill(`${active.length} khoản · ${fmtVnd(active.reduce((n, p) => n + p.amount, 0))}`)}
        </h2>
        <Banner msg={error} />
        {!data && !error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
        {data && items.length === 0 && <p className="rounded-xl bg-surface-container-low p-space-md text-center text-body-sm text-on-surface-variant">Tháng này chưa phạt ai.</p>}
        <ul className="grid gap-space-sm sm:grid-cols-2 xl:grid-cols-3">
          {items.map((p) => (
            <ReviewCard
              key={p.id}
              people={[p.staff]}
              name={nameOf(p)}
              label={`Xem chi tiết: Phạt ${nameOf(p)} ngày ${dayMonth(p.date)}`}
              lines={[`${weekdayOf(p.date)}, ${dayMonth(p.date)}`, p.reason]}
              tags={
                <>
                  {p.cancelledAt ? <s className="text-caption text-on-surface-variant">{fmtVnd(p.amount)}</s> : pill(`Phạt ${fmtVnd(p.amount)}`, true)}
                  {p.cancelledAt && pill('Đã huỷ')}
                </>
              }
              onOpen={() => {
                setNotice(null)
                setOpenId(p.id)
              }}
            />
          ))}
        </ul>
      </section>
      {opened && (
        <PenaltyDetail
          key={opened.id}
          p={opened}
          onLogout={onLogout}
          onClose={() => setOpenId(null)}
          onDone={(text) => {
            setNotice(text)
            setOpenId(null)
            reload()
          }}
        />
      )}
    </div>
  )
}

function PenaltyDetail({ p, onClose, onDone, onLogout }: { p: Penalty; onClose: () => void; onDone: (text: string) => void; onLogout: () => void }) {
  const [money, setMoney] = useState(String(p.amount))
  const [reason, setReason] = useState(p.reason)
  const [errors, setErrors] = useState<Errors>({})
  const [cancelling, setCancelling] = useState(false)
  const { busy, error, run } = useAction(onLogout)
  const line = (label: string, value: ReactNode) => (
    <p className="text-body-sm text-on-surface">
      <span className="text-on-surface-variant">{label}:</span> {value}
    </p>
  )
  const when = (id: string | null | undefined, name: string | null, iso: string) => <><Who id={id} name={name ?? '–'} />, {fmtTime(iso)} {dayMonth(vnDateKey(iso))}</>
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!p.canEdit || busy) return
    const { amount, errors: next } = parse(money, reason)
    setErrors(next)
    if (Object.keys(next).length) return
    void run(() => updatePenalty(p.id, { amount, reason: reason.trim() }), () => onDone(`Đã sửa khoản phạt của ${nameOf(p)}: ${fmtVnd(amount)}.`))
  }
  return (
    <Modal
      title={`Phạt ${nameOf(p)}`}
      people={[p.staff]}
      subtitle={`${weekdayOf(p.date)}, ${dayMonth(p.date)} · lương tháng ${fmtMonth(p.date)}`}
      icon="gavel"
      iconCls="bg-error-container text-on-error-container"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          {p.canEdit && (
            <button type="submit" disabled={busy} className={okBtn}>
              Lưu
            </button>
          )}
        </>
      }
    >
      <Banner msg={error} />
      <div className="space-y-space-xs">
        {!p.canEdit && line('Số tiền', fmtVnd(p.amount))}
        {!p.canEdit && line('Lý do', p.reason)}
        {line('Người phạt', when(p.createdById, p.createdBy, p.createdAt))}
        {p.editedAt && line('Sửa lần cuối', when(p.editedById, p.editedBy, p.editedAt))}
        {p.cancelledAt && line('Đã huỷ', when(p.cancelledById, p.cancelledBy, p.cancelledAt))}
      </div>
      {p.canEdit ? (
        <>
          <MoneyReason money={money} reason={reason} errors={errors} onMoney={setMoney} onReason={setReason} />
          {cancelling ? (
            <div className="space-y-space-xs rounded-xl bg-surface-container-low p-space-sm">
              <p className="text-body-sm text-on-surface">Huỷ khoản phạt này? Lương không bị trừ nữa và nhân viên được báo. Khoản đã huỷ vẫn nằm trong danh sách.</p>
              <button type="button" disabled={busy} onClick={() => void run(() => cancelPenalty(p.id), () => onDone(`Đã huỷ khoản phạt của ${nameOf(p)}.`))} className="cursor-pointer rounded-lg bg-error px-3 py-1.5 text-body-sm font-semibold text-on-error disabled:opacity-60">
                Xác nhận huỷ
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setCancelling(true)} className="cursor-pointer text-body-sm font-semibold text-error hover:underline">
              Huỷ khoản phạt
            </button>
          )}
        </>
      ) : (
        !p.cancelledAt && <p className="text-caption text-on-surface-variant">Bạn chỉ xem được khoản này.</p>
      )}
    </Modal>
  )
}
