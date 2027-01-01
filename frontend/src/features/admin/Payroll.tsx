import { useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { addAttendance, fixAttendance } from '../../api/attendance'
import type { FixInput } from '../../api/attendance'
import { downloadPayroll, getPayroll, getStaffPay, setDefaultOvertime, setOvertimeRate, setPayEntry, setPayrollCloseDay, setPayrollClosed, setStaffWage, setStoreRates } from '../../api/payroll'
import type { DefaultOvertime, PayItem, PayPart, Payroll as PayrollData, PayrollRow, StaffPay } from '../../api/payroll'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { Ring } from '../staff/employeeCharts'
import { MonthStepper, PendingNote } from '../staff/MyPay'
import { addMonths, dayMonth, fmtDuration, fmtMonth, fmtVnd } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal, Tabs } from './adminUi'
import { genericError, inputCls, vnToday } from './adminUiUtils'
import { DetailTable, EntryDialog, TotalTable, WageDialog, WorkFixBox } from './PayrollTable'

// Màn "Lương nhân viên" (Đợt 5, 23/12/2026): chủ quán + quản lý (30/12/2026).
// - 31/12/2026 chia 2 tab: Bảng lương (theo tháng) / Mức chung (ca tối thường, tăng ca). Lương từng người đặt ở Tài khoản nhân viên.
// - Bảng lương tổng theo mẫu của quán: bấm tên → bảng chi tiết từng ngày; nhập thưởng, phạt, ứng…; tải Excel.
// - Quản lý không sửa được lương / khoản của quản lý khác; của mình thì chỉ đặt được mức lương. Mức chung, chốt lương, hạn nhập: chỉ chủ quán.
// - Mức chung của quán: "mức ca tối thường" (giờ trước giờ khuya của nhân viên khuya) + giờ khuya (mặc định 22:00 → 06:00).
// - Lương tăng ca chung cho mọi nhân viên (31/12/2026): chủ quán và quản lý cùng đặt được; ai có mức riêng thì theo mức riêng.
// - Lương theo giờ từng người (đánh dấu nhân viên khuya), áp dụng từ 1 ngày: đổi lương không làm đổi tháng cũ.
// - Bảng lương tạm tính theo tháng (giờ công đã tính của chấm công), chi tiết từng ngày; chỉ ra lượt chưa tính (chờ duyệt).

type Props = {
  user: { fullName: string; role: string; canManageStaff?: boolean; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const card = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const primaryBtn = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60'
const softBtn = 'flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-60'
// Đầu tháng (ngày 1–7) mở sẵn tháng vừa xong để chốt lương
const startMonth = () => (Number(vnToday().slice(8)) <= 7 ? addMonths(vnToday().slice(0, 7), -1) : undefined)
const label = (r: { fullName: string | null }) => r.fullName ?? 'Nhân viên'

const kpi = 'card-hover flex min-h-32 flex-col justify-between gap-space-sm rounded-2xl bg-surface-container-lowest p-space-md shadow-sm'
const big = 'text-[28px] leading-none font-bold tracking-tight tabular-nums text-on-surface lg:text-[32px]'
const linkBtn = 'cursor-pointer text-left text-caption font-semibold text-primary underline'
function KpiHead({ icon, label }: { icon: string; label: string }) {
  return (
    <p className="flex items-center gap-1.5 text-body-sm font-medium text-on-surface">
      <Icon name={icon} size={17} className="text-on-surface-variant" /> {label}
    </p>
  )
}

export default function Payroll({ user, onLogout, onNavigate }: Props) {
  const [month, setMonth] = useState<string | undefined>(startMonth)
  const isOwner = user.role === 'BOSS'
  const canOpenStaff = isOwner || !!user.canManageStaff
  const { data: loaded, error, reload } = useLoad(`payroll-${month ?? 'now'}`, (s) => getPayroll(month, s), onLogout)
  const [fresh, setFresh] = useState<PayrollData | null>(null)
  const data = fresh && fresh.month === (month ?? loaded?.month) ? fresh : loaded
  const [tab, setTab] = useState<'sheet' | 'wage'>('sheet')
  const [msg, setMsg] = useState<string | null>(null)
  const [editStore, setEditStore] = useState(false)
  const [editOvertime, setEditOvertime] = useState(false)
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
    <AdminLayout page="payroll" title="Lương nhân viên" note="Tạm tính theo giờ công đã chấm, tăng ca chỉ tính khi đã duyệt" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <Tabs
          label="Lương nhân viên"
          items={[
            { key: 'sheet', text: 'Bảng lương' },
            { key: 'wage', text: 'Mức chung' },
          ]}
          value={tab}
          onChange={(key) => {
            setMsg(null)
            setBad(null)
            setTab(key)
          }}
        />
        {tab === 'sheet' && (data?.month ?? month) && (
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
        </div>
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

        {data && tab === 'sheet' && (
          <section aria-label="Tổng tháng" className="grid grid-cols-2 gap-space-md xl:grid-cols-[1.5fr_1fr_1fr_1fr]">
            <div className={`${kpi} max-xl:col-span-2`}>
              <KpiHead icon="payments" label={`Tổng tạm tính tháng ${fmtMonth(data.month)}`} />
              <p>
                <span className="block text-headline-xl-mobile font-bold tabular-nums text-on-surface lg:text-headline-xl">{fmtVnd(data.totals.amount + (data.totals.bonus ?? 0))}</span>
                {!!data.totals.bonus && <span className="text-caption text-on-surface-variant">Gồm {fmtVnd(data.totals.bonus)} thưởng nhiệm vụ</span>}
              </p>
            </div>
            <div className={kpi}>
              <KpiHead icon="groups" label="Có công" />
              <div className="flex items-center gap-space-sm">
                <Ring value={data.rows.length ? data.totals.staff / data.rows.length : 0} className="h-16 w-16">
                  <span className="text-body-sm font-bold">
                    {data.totals.staff}/{data.rows.length}
                  </span>
                </Ring>
                <p className="text-caption text-on-surface">
                  <b className="block text-body-lg tabular-nums">{fmtDuration(data.totals.minutes)}</b> giờ công
                </p>
              </div>
            </div>
            <div className={kpi}>
              <KpiHead icon="request_quote" label="Chưa đặt lương" />
              <p className={big}>{data.totals.noWage}</p>
              {data.totals.noWage === 0 ? (
                <p className="text-caption text-on-surface-variant">Ai có công cũng đã có mức lương</p>
              ) : canOpenStaff ? (
                <button type="button" aria-label={`${data.totals.noWage} người có công nhưng chưa đặt lương: mở Tài khoản nhân viên`} onClick={() => onNavigate('staff')} className={linkBtn}>
                  Mở Tài khoản nhân viên
                </button>
              ) : (
                <p className="text-caption text-on-surface-variant">người có công nhưng chưa đặt lương</p>
              )}
            </div>
            <div className={`${kpi} max-xl:col-span-2`}>
              <KpiHead icon="pending_actions" label="Chưa tính" />
              <p className={big}>{data.totals.pending + (data.totals.walkoutPending ?? 0)}</p>
              <div className="flex flex-col items-start gap-1">
                {data.totals.pending > 0 && (
                  <button type="button" aria-label={`${data.totals.pending} lượt chưa tính (quên tan ca / tăng ca chờ duyệt): mở Lịch & Chấm công để duyệt`} onClick={() => onNavigate('shiftBoard')} className={linkBtn}>
                    {data.totals.pending} lượt công chờ duyệt
                  </button>
                )}
                {!!data.totals.walkoutPending && (
                  <button type="button" aria-label={`${data.totals.walkoutPending} lần bỏ ca chưa đánh giá: mở Lịch & Chấm công, mục Phạt`} onClick={() => onNavigate('shiftBoard')} className={linkBtn}>
                    {data.totals.walkoutPending} lần bỏ ca chưa đánh giá
                  </button>
                )}
                {!data.totals.pending && !data.totals.walkoutPending && <p className="text-caption text-on-surface-variant">Không còn lượt nào chờ</p>}
              </div>
            </div>
          </section>
        )}

        {data && tab === 'wage' && (
          <section aria-label="Mức chung của quán" className={`${card} space-y-space-xs`}>
            <div className="flex items-start justify-between gap-space-sm">
              <div>
                <h2 className="text-body-lg font-bold text-on-surface">Mức chung của quán</h2>
                <p className="text-caption text-on-surface-variant">Nhân viên khuya: giờ trước giờ khuya tính theo mức ca tối thường, giờ khuya tính theo lương riêng.</p>
              </div>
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
            <div className="flex flex-wrap items-center justify-between gap-space-sm border-t border-surface-container pt-space-sm">
              <div>
                <p className="text-body-sm text-on-surface">
                  Tăng ca, mọi nhân viên: <b>{data.overtime?.current?.rate ? `${fmtVnd(data.overtime.current.rate)}/giờ` : 'như giờ thường'}</b>
                </p>
                {data.overtime?.upcoming && (
                  <p className="text-caption text-on-surface-variant">
                    Từ {dayMonth(data.overtime.upcoming.effectiveFrom)}: {data.overtime.upcoming.rate ? `${fmtVnd(data.overtime.upcoming.rate)}/giờ` : 'như giờ thường'}
                  </p>
                )}
              </div>
              <button type="button" onClick={() => setEditOvertime(true)} className={softBtn}>
                <Icon name="edit" size={16} /> Đổi mức tăng ca
              </button>
            </div>
          </section>
        )}

        {data && tab === 'sheet' && (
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

        {data && tab === 'wage' && canOpenStaff && (
          <section aria-label="Lương cơ bản" className={`${card} flex flex-wrap items-center justify-between gap-space-md`}>
            <div>
              <h2 className="text-body-lg font-bold text-on-surface">Lương cơ bản từng người</h2>
              <p className="text-caption text-on-surface-variant">Đặt ở màn Tài khoản nhân viên, cột "Mức lương".</p>
            </div>
            <button type="button" onClick={() => onNavigate('staff')} className={softBtn}>
              <Icon name="manage_accounts" size={16} /> Mở Tài khoản nhân viên
            </button>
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
          {!!data.totals.walkoutPending && (
            <p role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              Còn {data.totals.walkoutPending} lần bỏ ca chưa đánh giá. Chốt bây giờ thì các lần này không bị phạt.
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
      {editOvertime && data && (
        <OvertimeDialog
          data={data}
          onClose={() => setEditOvertime(false)}
          onSave={async (body) => {
            try {
              await setDefaultOvertime(body)
              setEditOvertime(false)
              setBad(null)
              setMsg(`Đã đặt lương tăng ca chung: ${body.rate ? `${fmtVnd(body.rate)}/giờ` : 'như giờ thường'}, áp dụng từ ${dayMonth(body.effectiveFrom)}.`)
              setFresh(null)
              reload()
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
          onWage={() => {
            setEditWage(data.rows.find((r) => r.id === detail.id) ?? detail)
            setDetail(null)
          }}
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

/** Lương tăng ca chung cho mọi nhân viên: chủ quán và quản lý đều đặt được. */
function OvertimeDialog({ data, onClose, onSave }: { data: PayrollData; onClose: () => void; onSave: (b: DefaultOvertime) => Promise<string | null> }) {
  const cur = data.overtime?.current
  const [rate, setRate] = useState(cur?.rate ? String(cur.rate) : '')
  // Lần đầu đặt: tính luôn từ đầu tháng; đổi mức: từ hôm nay
  const [from, setFrom] = useState(() => (cur ? vnToday() : `${vnToday().slice(0, 7)}-01`))
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const own = data.rows.filter((r) => r.wage?.overtimeRate)
  return (
    <Modal
      title="Lương tăng ca chung"
      subtitle="Áp dụng cho mọi nhân viên"
      icon="more_time"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={async (e) => {
        e.preventDefault()
        const n = rate.trim() ? Number(rate) : null
        if (n !== null && (!Number.isInteger(n) || n < 1000)) return setErr('Lương tăng ca là số nguyên, tối thiểu 1.000đ/giờ')
        setBusy(true)
        setErr(await onSave({ rate: n, effectiveFrom: from }))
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
        <span className="text-body-sm font-semibold text-on-surface">Lương tăng ca (đ/giờ)</span>
        <input type="number" inputMode="numeric" min={1000} step={1000} placeholder="Để trống = tính như giờ thường" value={rate} onChange={(e) => setRate(e.target.value)} className={inputCls(!!err)} aria-describedby="default-ot-error" />
      </label>
      <label className="block space-y-1">
        <span className="text-body-sm font-semibold text-on-surface">Áp dụng từ ngày</span>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls()} />
        <span className="block text-caption text-on-surface-variant">Ngày trước đó vẫn tính theo mức cũ. Chỉ chọn được từ đầu tháng trước trở đi, trừ tháng đã chốt.</span>
      </label>
      {own.length > 0 && (
        <p role="note" className="rounded-xl bg-surface-container-low px-space-md py-2 text-body-sm text-on-surface">
          Đang có mức tăng ca riêng, không theo mức chung: {own.map((r) => `${label(r)} (${fmtVnd(r.wage!.overtimeRate!)})`).join(', ')}. Muốn theo mức chung thì xoá ô "Tăng ca riêng" ở Đặt lương.
        </p>
      )}
      <FieldError id="default-ot-error" msg={err ?? undefined} />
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

function DetailDialog({ row, month, canEdit, fail, onWage, onChanged, onClose, onLogout }: { row: PayrollRow; month: string; canEdit: boolean; fail: (err: unknown) => string | null; onWage: () => void; onChanged: () => void; onClose: () => void; onLogout: () => void }) {
  const { data: loaded, error } = useLoad(`staffPay-${row.id}-${month}`, (s) => getStaffPay(row.id, month, s), onLogout)
  const [fresh, setFresh] = useState<StaffPay | null>(null)
  const data = fresh ?? loaded
  const [edit, setEdit] = useState<{ part: PayPart; date: string; rate: string } | null>(null)
  const [work, setWork] = useState<{ item: PayItem | null; date: string } | null>(null) // sửa / thêm công
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function saveWork(body: FixInput) {
    try {
      if (work?.item) await fixAttendance(work.item.id, body)
      else await addAttendance({ userId: row.id, ...body })
      setFresh(await getStaffPay(row.id, month))
      setWork(null)
      onChanged()
      return null
    } catch (e) {
      return fail(e)
    }
  }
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
      people={[row]}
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
          {data.warnings.includes('NO_OVERTIME_RATE') && (
            <p role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              Chưa đặt mức tăng ca: ca thứ 2 trong ngày đang tạm tính theo lương giờ thường. Đặt ở tab Mức chung hoặc mức riêng của nhân viên.
            </p>
          )}
          {data.warnings.includes('NO_STORE_RATE') && (
            <p role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              Quán chưa đặt mức ca tối thường: giờ trước giờ khuya đang tạm tính theo lương riêng.
            </p>
          )}
          <PendingNote pending={data.pending} self={false} />
          {row.canEditWage && (
            <button type="button" onClick={onWage} className={`${softBtn} self-start`}>
              <Icon name="payments" size={16} /> Đổi lương cơ bản
            </button>
          )}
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
          {work && <WorkFixBox key={`${work.item?.id}-${work.date}`} item={work.item} date={work.date} onSave={saveWork} onClose={() => setWork(null)} />}
          {canEdit && data.table && !work && !edit && <p className="text-caption text-on-surface-variant">Bấm giờ vào hoặc giờ ra để sửa công, bấm dấu + ở ngày trống để thêm công bị thiếu.</p>}
          {data.table && (
            <DetailTable
              name={label(row)}
              table={data.table}
              baseRate={data.wage?.hourlyRate}
              overtimeRate={data.overtimeRate}
              onOvertime={
                canEdit
                  ? (part, date) => {
                      setErr(null)
                      setWork(null)
                      setEdit({ part, date, rate: String(part.rate ?? '') })
                    }
                  : undefined
              }
              onWork={
                canEdit
                  ? (part, date) => {
                      setEdit(null)
                      setWork({ item: data.items.find((i) => i.id === part?.attendanceId) ?? null, date })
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
