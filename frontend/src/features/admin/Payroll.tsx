import { useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getPayroll, getStaffPay, setStaffWage, setStoreRates } from '../../api/payroll'
import type { Payroll as PayrollData, PayrollRow, StaffPay } from '../../api/payroll'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { MonthStepper, PayMonthView, PendingNote } from '../staff/MyPay'
import { dayMonth, fmtDuration, fmtMonth, fmtVnd } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn "Lương nhân viên" (Đợt 5, 23/12/2026): chủ quán (payroll.manage).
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
const vnToday = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10)
const label = (r: { fullName: string | null }) => r.fullName ?? 'Nhân viên'

export default function Payroll({ user, onLogout, onNavigate }: Props) {
  const [month, setMonth] = useState<string | undefined>(undefined)
  const { data: loaded, error, reload } = useLoad(`payroll-${month ?? 'now'}`, (s) => getPayroll(month, s), onLogout)
  const [fresh, setFresh] = useState<PayrollData | null>(null)
  const data = fresh && fresh.month === loaded?.month ? fresh : loaded
  const [msg, setMsg] = useState<string | null>(null)
  const [editStore, setEditStore] = useState(false)
  const [editWage, setEditWage] = useState<PayrollRow | null>(null)
  const [detail, setDetail] = useState<PayrollRow | null>(null)
  const fail = (err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogout()
      return null
    }
    return genericError(err)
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
              setMonth(m)
            }}
          />
        )}
        <Banner msg={error} />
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
                <button type="button" onClick={() => setEditStore(true)} className={softBtn}>
                  <Icon name="edit" size={16} /> Đổi mức
                </button>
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
            <h2 className="text-body-lg font-bold text-on-surface">Từng nhân viên</h2>
            {data.rows.length === 0 && <p className="text-body-sm text-on-surface-variant">Chưa có tài khoản nhân viên nào.</p>}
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
                      {r.wage ? `${fmtVnd(r.wage.hourlyRate)}/giờ${r.wage.nightShift ? ' · nhân viên khuya' : ''}` : 'Chưa đặt lương'}
                      {r.upcomingWage && ` · từ ${dayMonth(r.upcomingWage.effectiveFrom)}: ${fmtVnd(r.upcomingWage.hourlyRate)}/giờ`}
                    </p>
                    <p className="text-caption text-on-surface-variant">
                      {fmtDuration(r.summary.minutes)} công
                      {r.summary.nightMinutes > 0 && ` (khuya ${fmtDuration(r.summary.nightMinutes)})`}
                      {r.pending.missingOut + r.pending.overtimePending > 0 && ` · ${r.pending.missingOut + r.pending.overtimePending} lượt chưa tính`}
                      {!!r.bonus?.amount && ` · thưởng nhiệm vụ ${fmtVnd(r.bonus.amount)}`}
                    </p>
                  </div>
                  <p className="text-body-lg font-bold text-on-surface">{fmtVnd(r.summary.amount + (r.bonus?.amount ?? 0))}</p>
                  <div className="flex gap-space-xs">
                    <button type="button" aria-label={`Đặt lương ${label(r)}`} disabled={!r.hasProfile} onClick={() => setEditWage(r)} className={softBtn}>
                      <Icon name="payments" size={16} /> Đặt lương
                    </button>
                    <button type="button" aria-label={`Chi tiết ${label(r)}`} onClick={() => setDetail(r)} className={softBtn}>
                      Chi tiết
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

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
              setMsg(`Đã đặt lương ${label(editWage)}: ${fmtVnd(body.hourlyRate)}/giờ${body.nightShift ? ' (nhân viên khuya)' : ''}, áp dụng từ ${dayMonth(body.effectiveFrom)}.`)
              setFresh(null)
              reload()
              return null
            } catch (err) {
              return fail(err)
            }
          }}
        />
      )}
      {detail && data && <DetailDialog row={detail} month={data.month} onClose={() => setDetail(null)} onLogout={onLogout} />}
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

function WageDialog({ row, onClose, onSave }: { row: PayrollRow; onClose: () => void; onSave: (b: { hourlyRate: number; nightShift: boolean; effectiveFrom: string }) => Promise<string | null> }) {
  const [rate, setRate] = useState(row.wage ? String(row.wage.hourlyRate) : '')
  const [night, setNight] = useState(row.wage?.nightShift ?? false)
  const [from, setFrom] = useState(vnToday())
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
        const n = Number(rate)
        if (!Number.isInteger(n) || n < 1000) return setErr('Nhập lương theo giờ (số nguyên, tối thiểu 1.000đ/giờ)')
        setBusy(true)
        setErr(await onSave({ hourlyRate: n, nightShift: night, effectiveFrom: from }))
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
      <label className="block space-y-1">
        <span className="text-body-sm font-semibold text-on-surface">Lương theo giờ (đ/giờ)</span>
        <input type="number" inputMode="numeric" min={1000} step={1000} value={rate} onChange={(e) => setRate(e.target.value)} className={inputCls(!!err)} aria-describedby="wage-error" />
      </label>
      <label className="flex cursor-pointer items-start gap-space-sm">
        <input type="checkbox" checked={night} onChange={(e) => setNight(e.target.checked)} className="mt-1 h-4 w-4" />
        <span className="text-body-sm text-on-surface">
          Nhân viên khuya
          <span className="block text-caption text-on-surface-variant">Giờ trước giờ khuya tính theo mức ca tối thường của quán, giờ khuya tính theo lương này.</span>
        </span>
      </label>
      <label className="block space-y-1">
        <span className="text-body-sm font-semibold text-on-surface">Áp dụng từ ngày</span>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls()} />
        <span className="block text-caption text-on-surface-variant">Ngày trước đó vẫn tính theo lương cũ. Chỉ chọn được từ đầu tháng trước trở đi.</span>
      </label>
      <FieldError id="wage-error" msg={err ?? undefined} />
    </Modal>
  )
}

function DetailDialog({ row, month, onClose, onLogout }: { row: PayrollRow; month: string; onClose: () => void; onLogout: () => void }) {
  const { data, error } = useLoad(`staffPay-${row.id}-${month}`, (s) => getStaffPay(row.id, month, s), onLogout)
  return (
    <Modal
      title={`Lương ${label(row)}`}
      subtitle={`Tháng ${fmtMonth(month)}`}
      icon="receipt_long"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => e.preventDefault()}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <Banner msg={error} />
      {!data && !error && <p className="text-body-sm text-on-surface-variant">Đang tải…</p>}
      {data && (
        <div className="max-h-[60vh] space-y-space-md overflow-y-auto">
          <PayMonthView data={data} self={false} />
          <History data={data} />
        </div>
      )}
      {!data && <PendingNote pending={row.pending} self={false} />}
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
            Từ {dayMonth(h.effectiveFrom)}/{h.effectiveFrom.slice(0, 4)}: {fmtVnd(h.hourlyRate)}/giờ{h.nightShift ? ' · nhân viên khuya' : ''}
          </li>
        ))}
      </ul>
    </section>
  )
}
