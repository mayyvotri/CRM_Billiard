import { useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { downloadPayroll, getPayroll, getStaffPay, setOvertimeRate, setPayEntry, setPayrollCloseDay, setPayrollClosed, setStaffWage, setStoreRates } from '../../api/payroll'
import type { PayPart, Payroll as PayrollData, PayrollRow, StaffPay, WageInput } from '../../api/payroll'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { MonthStepper, PendingNote } from '../staff/MyPay'
import { addMonths, dayMonth, fmtDuration, fmtMonth, fmtVnd } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls, parseWage, vnToday, wageFormOf } from './adminUiUtils'
import { DetailTable, EntryDialog, TotalTable, WageFields } from './PayrollTable'

// Màn "Lương nhân viên" (Đợt 5, 23/12/2026): chủ quán + quản lý (30/12/2026).
// - Bảng lương tổng theo mẫu của quán: bấm tên → bảng chi tiết từng ngày; nhập thưởng, phạt, ứng…; tải Excel.
// - Quản lý không sửa được lương / khoản của mình và quản lý khác. Mức chung, chốt lương, hạn nhập: chỉ chủ quán.
// - Mức chung của quán: "mức ca tối thường" (giờ trước giờ khuya của nhân viên khuya) + giờ khuya (mặc định 22:00 → 06:00).
// - Lương theo giờ từng người (đánh dấu nhân viên khuya), áp dụng từ 1 ngày: đổi lương không làm đổi tháng cũ.
// - Bảng lương tạm tính theo tháng (giờ công đã tính của chấm công), chi tiết từng ngày; chỉ ra lượt chưa tính (chờ duyệt).

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const card = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const primaryBtn = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60'
const softBtn = 'flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-60'
// Đầu tháng (ngày 1–7) mở sẵn tháng vừa xong để chốt lương
const startMonth = () => (Number(vnToday().slice(8)) <= 7 ? addMonths(vnToday().slice(0, 7), -1) : undefined)
const label = (r: { fullName: string | null }) => r.fullName ?? 'Nhân viên'

export default function Payroll({ user, onLogout, onNavigate }: Props) {
  const [month, setMonth] = useState<string | undefined>(startMonth)
  const isOwner = user.role === 'BOSS'
  const { data: loaded, error, reload } = useLoad(`payroll-${month ?? 'now'}`, (s) => getPayroll(month, s), onLogout)
  const [fresh, setFresh] = useState<PayrollData | null>(null)
  const data = fresh && fresh.month === (month ?? loaded?.month) ? fresh : loaded
  const [msg, setMsg] = useState<string | null>(null)
  const [editStore, setEditStore] = useState(false)
  const [editWage, setEditWage] = useState<PayrollRow | null>(null)
  const [detail, setDetail] = useState<PayrollRow | null>(null)
  const [entry, setEntry] = useState<PayrollRow | null>(null)
  const [closing, setClosing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [bad, setBad] = useState<string | null>(null)
  const fail = (err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogout()
      return null
    }
    return genericError(err)
  }
  async function act(fn: () => Promise<PayrollData | void>, done: string) {
    setBusy(true)
    setBad(null)
    setMsg(null)
    try {
      const d = await fn()
      if (d) setFresh(d)
      setMsg(done)
    } catch (err) {
      setBad(fail(err))
      setFresh(null)
      reload()
    } finally {
      setBusy(false)
    }
  }
  async function saveExcel(m: string) {
    const { blob, filename } = await downloadPayroll(m)
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    window.URL.revokeObjectURL(url)
  }

  return (
    <AdminLayout page="payroll" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div>
          <h1 className="text-headline-lg tracking-tight text-on-surface">Lương nhân viên</h1>
          <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">
            Tạm tính theo giờ công đã chấm (tăng ca chỉ tính khi đã duyệt). Nhân viên khuya: giờ trước giờ khuya tính theo mức ca tối thường của quán, giờ khuya tính theo lương riêng.
          </p>
        </div>
        {(data?.month ?? month) && (
          <MonthStepper
            month={data?.month ?? month!}
            onChange={(m) => {
              setFresh(null)
              setMsg(null)
              setBad(null)
              setMonth(m)
            }}
          />
        )}
        <Banner msg={error ?? bad} />
        {msg && (
          <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
            {msg}
          </p>
        )}
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}

        {data && (
          <div className="grid grid-cols-1 gap-space-md lg:grid-cols-2">
            <section aria-label="Mức chung của quán" className={`${card} space-y-space-xs`}>
              <div className="flex items-start justify-between gap-space-sm">
                <h2 className="text-body-lg font-bold text-on-surface">Mức chung của quán</h2>
                {isOwner && (
                  <button type="button" onClick={() => setEditStore(true)} className={softBtn}>
                    <Icon name="edit" size={16} /> Đổi mức
                  </button>
                )}
              </div>
              {data.store.current?.eveningRate ? (
                <p className="text-body-sm text-on-surface">
                  Ca tối thường: <b>{fmtVnd(data.store.current.eveningRate)}/giờ</b> · Giờ khuya {data.store.current.nightStart} – {data.store.current.nightEnd}
                </p>
              ) : (
                <p className="text-body-sm text-error">Chưa đặt mức ca tối thường (dùng cho giờ trước giờ khuya của nhân viên khuya).</p>
              )}
              {data.store.upcoming && (
                <p className="text-caption text-on-surface-variant">
                  Từ {dayMonth(data.store.upcoming.effectiveFrom)}: {fmtVnd(data.store.upcoming.eveningRate ?? 0)}/giờ, giờ khuya {data.store.upcoming.nightStart} – {data.store.upcoming.nightEnd}
                </p>
              )}
            </section>
            <section aria-label="Tổng tháng" className={`${card} space-y-space-xs`}>
              <p className="text-caption font-semibold text-on-surface-variant">Tổng tạm tính tháng {fmtMonth(data.month)}</p>
              <p className="text-headline-xl font-bold text-on-surface">{fmtVnd(data.totals.amount + (data.totals.bonus ?? 0))}</p>
              {!!data.totals.bonus && <p className="text-caption text-on-surface">Gồm {fmtVnd(data.totals.bonus)} thưởng nhiệm vụ</p>}
              <p className="text-body-sm text-on-surface">
                {data.totals.staff} người có công · {fmtDuration(data.totals.minutes)} công
              </p>
              {data.totals.noWage > 0 && <p className="text-caption font-semibold text-error">{data.totals.noWage} người có công nhưng chưa đặt lương</p>}
              {data.totals.pending > 0 && (
                <button type="button" onClick={() => onNavigate('shiftBoard')} className="cursor-pointer text-left text-caption font-semibold text-primary underline">
                  {data.totals.pending} lượt chưa tính (quên tan ca / tăng ca chờ duyệt): mở Lịch &amp; Chấm công để duyệt
                </button>
              )}
            </section>
          </div>
        )}

        {data && (
          <section aria-label="Bảng lương" className={`${card} space-y-space-sm`}>
            <div className="flex flex-wrap items-center justify-between gap-space-sm">
              <div>
                <h2 className="text-body-lg font-bold text-on-surface">Bảng lương tổng</h2>
                <p className="text-caption text-on-surface-variant">Bấm tên để xem bảng chi tiết từng ngày, bấm bút để nhập thưởng, phạt, ứng.</p>
              </div>
              <button type="button" disabled={busy || !data.rows.length} onClick={() => void act(() => saveExcel(data.month), 'Đã tải file Excel bảng lương.')} className={softBtn}>
                <Icon name="download" size={16} /> Tải Excel
              </button>
            </div>
            {data.rows.length === 0 ? <p className="text-body-sm text-on-surface-variant">Chưa có tài khoản nhân viên nào.</p> : <TotalTable data={data} onOpen={setDetail} onEdit={setEntry} />}
            <CloseBar
              key={`${data.month}-${data.sheet.closeDay}`}
              data={data}
              isOwner={isOwner}
              busy={busy}
              onClose={() => setClosing(true)}
              onReopen={() => void act(() => setPayrollClosed({ month: data.month, closed: false }), 'Đã mở lại bảng lương, số liệu tính theo chấm công hiện tại.')}
              onDay={(day) => void act(() => setPayrollCloseDay({ day, month: data.month }), day ? `Đã đặt hạn nhập: hết ngày ${day} của tháng sau.` : 'Đã bỏ hạn nhập.')}
            />
          </section>
        )}

        {data && data.rows.length > 0 && (
          <section aria-label="Mức lương" className={`${card} space-y-space-sm`}>
            <h2 className="text-body-lg font-bold text-on-surface">Mức lương từng người</h2>
            <ul className="divide-y divide-surface-container">
              {data.rows.map((r) => (
                <li key={r.id} aria-label={label(r)} className="flex flex-wrap items-center justify-between gap-space-md py-space-sm">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-body-sm font-semibold text-on-surface">
                      {label(r)}
                      {r.employeeCode && <span className="font-normal text-on-surface-variant"> · {r.employeeCode}</span>}
                      {r.isManager && <span className="ml-2 rounded-full bg-primary-container/20 px-2 py-0.5 text-caption text-primary">Quản lý</span>}
                      {!r.active && <span className="ml-2 rounded-full bg-surface-container px-2 py-0.5 text-caption text-on-surface-variant">Đã khoá</span>}
                    </p>
                    <p className={`text-caption ${r.wage ? 'text-on-surface-variant' : 'font-semibold text-error'}`}>
                      {r.wage ? `${fmtVnd(r.wage.hourlyRate)}/giờ${r.wage.overtimeRate ? ` · tăng ca ${fmtVnd(r.wage.overtimeRate)}/giờ` : ''}${r.wage.nightShift ? ' · nhân viên khuya' : ''}` : 'Chưa đặt lương'}
                      {r.upcomingWage && ` · từ ${dayMonth(r.upcomingWage.effectiveFrom)}: ${fmtVnd(r.upcomingWage.hourlyRate)}/giờ`}
                    </p>
                    <p className="text-caption text-on-surface-variant">
                      {fmtDuration(r.summary.minutes)} công
                      {r.summary.nightMinutes > 0 && ` (khuya ${fmtDuration(r.summary.nightMinutes)})`}
                      {r.pending.missingOut + r.pending.overtimePending > 0 && ` · ${r.pending.missingOut + r.pending.overtimePending} lượt chưa tính`}
                      {!!r.bonus?.amount && ` · thưởng nhiệm vụ ${fmtVnd(r.bonus.amount)}`}
                    </p>
                  </div>
                  {r.canEditWage && (
                    <button type="button" aria-label={`Đặt lương ${label(r)}`} onClick={() => setEditWage(r)} className={softBtn}>
                      <Icon name="payments" size={16} /> Đặt lương
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {entry && data && (
        <EntryDialog
          row={entry}
          onClose={() => setEntry(null)}
          onSave={async (body) => {
            try {
              setFresh(await setPayEntry(entry.id, { ...body, month: data.month }))
              setEntry(null)
              setBad(null)
              setMsg(`Đã lưu các khoản của ${label(entry)}.`)
              return null
            } catch (err) {
              return fail(err)
            }
          }}
        />
      )}
      {closing && data && (
        <Modal
          title={`Chốt lương tháng ${fmtMonth(data.month)}?`}
          icon="lock"
          iconCls="bg-primary-container text-on-primary"
          onClose={() => setClosing(false)}
          onSubmit={(e) => {
            e.preventDefault()
            setClosing(false)
            void act(() => setPayrollClosed({ month: data.month, closed: true }), `Đã chốt lương tháng ${fmtMonth(data.month)}.`)
          }}
          footer={
            <>
              <CancelBtn onClose={() => setClosing(false)} />
              <button type="submit" className={primaryBtn}>
                Chốt lương
              </button>
            </>
          }
        >
          {data.totals.pending + data.totals.noWage > 0 && (
            <p role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              Còn {[data.totals.pending > 0 && `${data.totals.pending} lượt chấm công chưa tính`, data.totals.noWage > 0 && `${data.totals.noWage} người chưa đặt lương`].filter(Boolean).join(', ')}. Chốt bây giờ thì phần này không được trả.
            </p>
          )}
          <p className="text-body-sm text-on-surface">
            Tổng thực nhận {fmtVnd(data.totals.pay.net)}. Sau khi chốt, số liệu tháng này không đổi nữa và nhân viên thấy số thực nhận của mình.
          </p>
        </Modal>
      )}
      {editStore && data && (
        <StoreRatesDialog
          data={data}
          onClose={() => setEditStore(false)}
          onSave={async (body) => {
            try {
              setFresh(await setStoreRates(body))
              setEditStore(false)
              setMsg(`Đã lưu mức ca tối thường ${fmtVnd(body.eveningRate)}/giờ, áp dụng từ ${dayMonth(body.effectiveFrom)}.`)
              if (month) reload()
              return null
            } catch (err) {
              return fail(err)
            }
          }}
        />
      )}
      {editWage && (
        <WageDialog
          row={editWage}
          onClose={() => setEditWage(null)}
          onSave={async (body) => {
            try {
              await setStaffWage(editWage.id, body)
              setEditWage(null)
              setMsg(`Đã đặt lương ${label(editWage)}: ${fmtVnd(body.hourlyRate)}/giờ${body.overtimeRate ? `, tăng ca ${fmtVnd(body.overtimeRate)}/giờ` : ''}${body.nightShift ? ' (nhân viên khuya)' : ''}, áp dụng từ ${dayMonth(body.effectiveFrom)}.`)
              setFresh(null)
              reload()
              return null
            } catch (err) {
              return fail(err)
            }
          }}
        />
      )}
      {detail && data && (
        <DetailDialog
          row={detail}
          month={data.month}
          canEdit={!!data.rows.find((r) => r.id === detail.id)?.canEdit}
          fail={fail}
          onChanged={() => {
            setFresh(null)
            reload()
          }}
          onClose={() => setDetail(null)}
          onLogout={onLogout}
        />
      )}
    </AdminLayout>
  )
}

function StoreRatesDialog({ data, onClose, onSave }: { data: PayrollData; onClose: () => void; onSave: (b: { eveningRate: number; nightStart: string; nightEnd: string; effectiveFrom: string }) => Promise<string | null> }) {
  const cur = data.store.current
  const [rate, setRate] = useState(cur?.eveningRate ? String(cur.eveningRate) : '')
  const [nightStart, setNightStart] = useState(cur?.nightStart ?? data.store.defaults.nightStart)
  const [nightEnd, setNightEnd] = useState(cur?.nightEnd ?? data.store.defaults.nightEnd)
  const [from, setFrom] = useState(vnToday())
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title="Mức chung của quán"
      icon="storefront"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={async (e) => {
        e.preventDefault()
        const n = Number(rate)
        if (!Number.isInteger(n) || n < 1000) return setErr('Nhập mức ca tối thường (số nguyên, tối thiểu 1.000đ/giờ)')
        setBusy(true)
        setErr(await onSave({ eveningRate: n, nightStart, nightEnd, effectiveFrom: from }))
        setBusy(false)
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className={primaryBtn}>
            Lưu
          </button>
        </>
      }
    >
      <label className="block space-y-1">
        <span className="text-body-sm font-semibold text-on-surface">Mức ca tối thường (đ/giờ)</span>
        <input type="number" inputMode="numeric" min={1000} step={1000} value={rate} onChange={(e) => setRate(e.target.value)} className={inputCls(!!err)} aria-describedby="store-rate-error" />
        <span className="block text-caption text-on-surface-variant">Nhân viên khuya lên ca sớm: giờ trước giờ khuya tính theo mức này.</span>
      </label>
      <div className="grid grid-cols-2 gap-space-sm">
        <label className="block space-y-1">
          <span className="text-body-sm font-semibold text-on-surface">Giờ khuya từ</span>
          <input type="time" value={nightStart} onChange={(e) => setNightStart(e.target.value)} className={inputCls()} />
        </label>
        <label className="block space-y-1">
          <span className="text-body-sm font-semibold text-on-surface">đến</span>
          <input type="time" value={nightEnd} onChange={(e) => setNightEnd(e.target.value)} className={inputCls()} />
        </label>
      </div>
      <label className="block space-y-1">
        <span className="text-body-sm font-semibold text-on-surface">Áp dụng từ ngày</span>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls()} />
        <span className="block text-caption text-on-surface-variant">Ngày trước đó vẫn tính theo mức cũ. Chỉ chọn được từ đầu tháng trước trở đi.</span>
      </label>
      <FieldError id="store-rate-error" msg={err ?? undefined} />
    </Modal>
  )
}

function WageDialog({ row, onClose, onSave }: { row: PayrollRow; onClose: () => void; onSave: (b: WageInput) => Promise<string | null> }) {
  const [form, setForm] = useState(() => wageFormOf(row.wage))
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      title="Đặt lương theo giờ"
      subtitle={label(row)}
      icon="payments"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={async (e) => {
        e.preventDefault()
        const body = parseWage(form)
        if (typeof body === 'string') return setErr(body)
        setBusy(true)
        setErr(await onSave(body))
        setBusy(false)
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className={primaryBtn}>
            Lưu lương
          </button>
        </>
      }
    >
      <WageFields value={form} onChange={setForm} errorId="wage-error" invalid={!!err} />
      <FieldError id="wage-error" msg={err ?? undefined} />
    </Modal>
  )
}

/** Trạng thái chốt lương + hạn nhập. Chủ quán có nút, quản lý chỉ xem. */
function CloseBar({ data, isOwner, busy, onClose, onReopen, onDay }: { data: PayrollData; isOwner: boolean; busy: boolean; onClose: () => void; onReopen: () => void; onDay: (d: number | null) => void }) {
  const { lock, closedAt, closeDay, deadline, monthOver } = data.sheet
  const [day, setDay] = useState(String(closeDay ?? ''))
  const text =
    lock === 'CLOSED'
      ? `Đã chốt lương ngày ${dayMonth(new Date(Date.parse(closedAt!) + 7 * 3_600_000).toISOString().slice(0, 10))}. Số liệu không đổi nữa.`
      : lock === 'DEADLINE'
        ? `Đã quá hạn nhập (hết ngày ${dayMonth(deadline!)}). Cần sửa thì báo chủ quán.`
        : monthOver
          ? 'Chưa chốt lương tháng này.'
          : 'Tháng này chưa hết, số liệu còn thay đổi.'
  return (
    <div role="group" aria-label="Chốt lương" className="flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-surface-container-low p-space-sm">
      <div>
        <p className="flex items-center gap-1 text-body-sm font-semibold text-on-surface">
          <Icon name={lock ? 'lock' : 'lock_open'} size={18} /> {text}
        </p>
        {!lock && deadline && <p className="text-caption text-on-surface-variant">Quản lý nhập được tới hết ngày {dayMonth(deadline)}.</p>}
      </div>
      {isOwner && (
        <div className="flex flex-wrap items-center gap-space-sm">
          <label className="flex items-center gap-1 text-body-sm text-on-surface">
            Hạn quản lý nhập
            <select
              value={day}
              disabled={busy}
              onChange={(e) => {
                setDay(e.target.value)
                onDay(e.target.value ? Number(e.target.value) : null)
              }}
              className="rounded-lg bg-surface-container px-2 py-1.5 text-body-sm text-on-surface"
            >
              <option value="">Không đặt</option>
              {Array.from({ length: 28 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  Ngày {i + 1} tháng sau
                </option>
              ))}
            </select>
          </label>
          {lock === 'CLOSED' ? (
            <button type="button" disabled={busy} onClick={onReopen} className={softBtn}>
              <Icon name="lock_open" size={16} /> Mở lại
            </button>
          ) : (
            monthOver && (
              <button type="button" disabled={busy} onClick={onClose} className={primaryBtn}>
                <Icon name="lock" size={16} /> Chốt lương
              </button>
            )
          )}
        </div>
      )}
    </div>
  )
}

function DetailDialog({ row, month, canEdit, fail, onChanged, onClose, onLogout }: { row: PayrollRow; month: string; canEdit: boolean; fail: (err: unknown) => string | null; onChanged: () => void; onClose: () => void; onLogout: () => void }) {
  const { data: loaded, error } = useLoad(`staffPay-${row.id}-${month}`, (s) => getStaffPay(row.id, month, s), onLogout)
  const [fresh, setFresh] = useState<StaffPay | null>(null)
  const data = fresh ?? loaded
  const [edit, setEdit] = useState<{ part: PayPart; date: string; rate: string } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function save(rate: number | null) {
    if (!edit) return
    if (rate !== null && (!Number.isInteger(rate) || rate < 1000)) return setErr('Giá tăng ca là số nguyên, tối thiểu 1.000đ/giờ')
    setBusy(true)
    setErr(null)
    try {
      setFresh(await setOvertimeRate(row.id, { attendanceId: edit.part.attendanceId!, rate }))
      setEdit(null)
      onChanged()
    } catch (e) {
      setErr(fail(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Lương ${label(row)}`}
      subtitle={`Tháng ${fmtMonth(month)}`}
      icon="receipt_long"
      iconCls="bg-primary-container text-on-primary"
      wide="full"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (edit) void save(Number(edit.rate))
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <Banner msg={error} />
      {!data && !error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
      {data && (
        <>
          {data.warnings.includes('NO_WAGE') && (
            <p role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              Chưa đặt lương cho nhân viên này, các ngày có công chưa tính tiền.
            </p>
          )}
          {data.warnings.includes('NO_STORE_RATE') && (
            <p role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              Quán chưa đặt mức ca tối thường: giờ trước giờ khuya đang tạm tính theo lương riêng.
            </p>
          )}
          <PendingNote pending={data.pending} self={false} />
          {edit && (
            <div role="group" aria-label="Giá tăng ca riêng" className="space-y-space-xs rounded-xl bg-surface-container-low p-space-sm">
              <label className="block space-y-1">
                <span className="text-body-sm font-semibold text-on-surface">Giá tăng ca ngày {dayMonth(edit.date)} (đ/giờ)</span>
                <input autoFocus type="number" inputMode="numeric" min={1000} step={1000} value={edit.rate} onChange={(e) => setEdit({ ...edit, rate: e.target.value })} className={inputCls(!!err)} aria-describedby="ot-error" />
              </label>
              <FieldError id="ot-error" msg={err ?? undefined} />
              <div className="flex flex-wrap gap-space-xs">
                <button type="submit" disabled={busy} className={primaryBtn}>
                  Lưu giá
                </button>
                <button type="button" disabled={busy} onClick={() => void save(null)} className={softBtn}>
                  Về mức chung của nhân viên
                </button>
                <CancelBtn onClose={() => setEdit(null)} label="Thôi" />
              </div>
            </div>
          )}
          {data.table && (
            <DetailTable
              name={label(row)}
              table={data.table}
              onOvertime={
                canEdit
                  ? (part, date) => {
                      setErr(null)
                      setEdit({ part, date, rate: String(part.rate ?? '') })
                    }
                  : undefined
              }
            />
          )}
          {!!data.bonus?.items.length && (
            <section aria-label="Thưởng nhiệm vụ" className="space-y-1">
              <h3 className="text-body-sm font-bold text-on-surface">Thưởng nhiệm vụ: {fmtVnd(data.bonus.amount)}</h3>
              <ul className="text-caption text-on-surface-variant">
                {data.bonus.items.map((b) => (
                  <li key={b.id}>
                    {dayMonth(b.workDate)} · {b.name}: {fmtVnd(b.amount)}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <History data={data} />
        </>
      )}
    </Modal>
  )
}

function History({ data }: { data: StaffPay }) {
  if (!data.history.length) return null
  return (
    <section aria-label="Lịch sử lương" className="space-y-1">
      <h3 className="text-body-sm font-bold text-on-surface">Lịch sử lương</h3>
      <ul className="text-caption text-on-surface-variant">
        {data.history.map((h) => (
          <li key={h.effectiveFrom}>
            Từ {dayMonth(h.effectiveFrom)}/{h.effectiveFrom.slice(0, 4)}: {fmtVnd(h.hourlyRate)}/giờ{h.overtimeRate ? ` · tăng ca ${fmtVnd(h.overtimeRate)}/giờ` : ''}{h.nightShift ? ' · nhân viên khuya' : ''}
          </li>
        ))}
      </ul>
    </section>
  )
}
