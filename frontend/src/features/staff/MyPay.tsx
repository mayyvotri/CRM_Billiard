import { useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getMyPay, setStaffWage } from '../../api/payroll'
import type { PayMonth, PayPending, PayWarning, Wage } from '../../api/payroll'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner, Who } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import { DetailTable, WageDialog } from '../admin/PayrollTable'
import StaffLayout from './StaffLayout'
import { isShiftManager } from './workspace'
import { addMonths, dayMonth, fmtDuration, fmtMonth, fmtVnd } from './workFormat'

// Màn "Lương" của nhân viên (Đợt 5, 23/12/2026): lương tạm tính của chính mình theo tháng, từng ngày bao nhiêu giờ, bao nhiêu tiền.
// Nhân viên khuya: giờ trước giờ khuya tính theo mức ca tối thường của quán, giờ khuya theo lương riêng. Máy chủ tính, màn này chỉ hiện.

type Props = {
  user: { id?: string; fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const card = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const stepBtn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'
const WARNING_TEXT: Record<PayWarning, string> = {
  NO_WAGE: 'Chưa có lương theo giờ cho các ngày này, chưa tính được tiền. Hãy báo chủ quán.',
  NO_OVERTIME_RATE: 'Chưa đặt mức tăng ca: ca thứ 2 trong ngày đang tạm tính theo lương giờ thường.',
  NO_STORE_RATE: 'Quán chưa đặt mức ca tối thường: giờ trước giờ khuya đang tạm tính theo lương của bạn.',
}
const rateText = (w: Wage) => `${fmtVnd(w.hourlyRate)}/giờ${w.overtimeRate ? ` · tăng ca ${fmtVnd(w.overtimeRate)}/giờ` : ''}${w.nightShift ? ' · nhân viên khuya' : ''}`

export default function MyPay({ user, onLogout, onNavigate }: Props) {
  const [month, setMonth] = useState<string | undefined>(undefined)
  const { data, error, reload } = useLoad(`myPay-${month ?? 'now'}`, (s) => getMyPay(month, s), onLogout)
  const shown = data?.month ?? month
  // Quản lý tự đặt mức lương của mình (31/12/2026), chủ quán được báo
  const canSetWage = isShiftManager(user) && !!user.id
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  return (
    <StaffLayout page="myPay" title="Lương của tôi" note="Tạm tính theo giờ công và thưởng đã duyệt" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
          {shown && <MonthStepper month={shown} onChange={setMonth} />}
          {canSetWage && data && (
            <button
              type="button"
              onClick={() => {
                setNotice(null)
                setEditing(true)
              }}
              className="flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-3 py-2 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high"
            >
              <Icon name="payments" size={18} /> Đổi mức lương của tôi
            </button>
          )}
        </div>
        {notice && (
          <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
            {notice}
          </p>
        )}
        <Banner msg={error} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        {data?.slip && <Slip slip={data.slip} />}
        {data && <PayMonthView data={data} name={user.fullName} />}
        <p className="on-photo text-caption text-on-surface-variant">Khoản quản lý nhập tay (ứng, âm quầy…) hiện khi chủ quán chốt lương tháng.</p>
      </div>
      {editing && data && (
        <WageDialog
          row={{ id: user.id, fullName: user.fullName, wage: data.wage }}
          onClose={() => setEditing(false)}
          onSave={async (body) => {
            try {
              await setStaffWage(user.id!, body)
              setEditing(false)
              setNotice(`Đã đặt mức lương ${fmtVnd(body.hourlyRate)}/giờ, áp dụng từ ${dayMonth(body.effectiveFrom)}. Chủ quán đã được báo.`)
              reload()
              return null
            } catch (err) {
              if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
                clearTokens()
                onLogout()
                return null
              }
              return genericError(err)
            }
          }}
        />
      )}
    </StaffLayout>
  )
}

/** Tháng chủ quán đã chốt: các khoản cộng trừ và số thực nhận. */
function Slip({ slip: s }: { slip: NonNullable<PayMonth['slip']> }) {
  const lines: [string, number][] = [['Lương', s.salary], ['Thưởng', s.bonus], ['Trả áo', s.shirtReturn], ['Phạt', -s.penalty], ['Âm quầy/kho', -s.shortage], ['Giữ áo', -s.shirtHold], ['Ứng', -s.advance]]
  return (
    <section aria-label="Lương đã chốt" className={`${card} space-y-space-sm`}>
      <p className="text-caption font-semibold text-on-surface-variant">Đã chốt · Thực nhận</p>
      <p className="text-headline-xl font-bold text-on-surface">{fmtVnd(s.net)}</p>
      <ul className="divide-y divide-surface-container">
        {lines
          .filter(([, n]) => n !== 0)
          .map(([name, n]) => (
            <li key={name} className="flex justify-between gap-space-md py-space-xs text-body-sm text-on-surface">
              <span>{name}</span>
              <b>{fmtVnd(n)}</b>
            </li>
          ))}
      </ul>
    </section>
  )
}

export function MonthStepper({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  return (
    <div className="on-photo flex items-center gap-space-sm">
      <button type="button" aria-label="Tháng trước" onClick={() => onChange(addMonths(month, -1))} className={stepBtn}>
        <Icon name="chevron_left" size={20} />
      </button>
      <p className="min-w-32 text-center text-body-lg font-bold text-on-surface">Tháng {fmtMonth(month)}</p>
      <button type="button" aria-label="Tháng sau" onClick={() => onChange(addMonths(month, 1))} className={stepBtn}>
        <Icon name="chevron_right" size={20} />
      </button>
    </div>
  )
}

/** Tiền từ đâu ra: mỗi khoản 1 thanh, dài theo số tiền. */
function PayBars({ rows }: { rows: [string, number, string][] }) {
  const max = Math.max(1, ...rows.map(([, n]) => Math.abs(n)))
  return (
    <dl className="space-y-space-sm">
      {rows.map(([name, n, color]) => (
        <div key={name}>
          <div className="flex justify-between text-body-sm">
            <dt className="text-on-surface-variant">{name}</dt>
            <dd className="font-bold text-on-surface tabular-nums">{n < 0 ? `−${fmtVnd(-n)}` : fmtVnd(n)}</dd>
          </div>
          <div aria-hidden="true" className="mt-1 h-2 rounded-full bg-white/10">
            {n !== 0 && <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.max(2, (Math.abs(n) / max) * 100)}%` }} />}
          </div>
        </div>
      ))}
    </dl>
  )
}

/** Tổng + cảnh báo + bảng chi tiết từng ngày của 1 tháng (31/12/2026: cùng bảng DetailTable với quản lý, chỉ xem). */
function PayMonthView({ data, name }: { data: PayMonth; name: string }) {
  const s = data.summary
  const bonus = data.bonus
  const walkout = data.walkout
  const fines = data.fines?.amount ?? 0
  const penalties = data.penaltyItems ?? []
  const notes = data.items.filter((i) => i.note)
  return (
    <>
      <section aria-label="Tạm tính" className={`${card} grid items-center gap-space-lg lg:grid-cols-[3fr_2fr]`}>
        <div className="space-y-space-sm">
        <p className="text-caption font-semibold text-on-surface-variant">Tạm tính tháng {fmtMonth(data.month)}</p>
        <p className="text-[44px] leading-none font-bold tracking-tight text-on-surface tabular-nums sm:text-[56px]">{fmtVnd(s.amount + (bonus?.amount ?? 0) - (walkout?.penalty ?? 0) - fines)}</p>
        {(!!bonus?.amount || !!walkout?.penalty || fines > 0) && (
          <p className="text-body-sm text-on-surface">
            Giờ công {fmtVnd(s.amount)}
            {!!bonus?.amount && ` + thưởng nhiệm vụ ${fmtVnd(bonus.amount)}`}
            {!!walkout?.penalty && ` − phạt bỏ ca ${fmtVnd(walkout.penalty)}`}
            {fines > 0 && ` − phạt ${fmtVnd(fines)}`}
          </p>
        )}
        {!!bonus?.pending && <p className="text-caption text-on-surface-variant">Thưởng chờ đánh giá: {fmtVnd(bonus.pending)} (chưa cộng)</p>}
        {!!walkout?.pending && <p className="text-caption text-on-surface-variant">Có {walkout.pending} lần bỏ ca chờ xem xét mức phạt (chưa trừ)</p>}
        <p className="text-body-sm text-on-surface">
          {fmtDuration(s.minutes)} công · {s.days} ngày
          {s.nightMinutes > 0 && (
            <>
              {' '}
              · giờ thường {fmtDuration(s.dayMinutes)}, giờ khuya {fmtDuration(s.nightMinutes)}
            </>
          )}
        </p>
        <p className="text-caption text-on-surface-variant">
          {data.wage ? `Lương: ${rateText(data.wage)}` : 'Chưa đặt lương theo giờ'}
          {data.wage?.nightShift && data.store?.eveningRate
            ? ` (giờ trước ${data.store.nightStart} tính ${fmtVnd(data.store.eveningRate)}/giờ, từ ${data.store.nightStart} tới ${data.store.nightEnd} tính lương riêng)`
            : ''}
          {data.upcomingWage && ` · Từ ${dayMonth(data.upcomingWage.effectiveFrom)}: ${rateText(data.upcomingWage)}`}
        </p>
        </div>
        <PayBars rows={[['Giờ công', s.amount, 'bg-[#f7b23b]'], ['Thưởng nhiệm vụ', bonus?.amount ?? 0, 'bg-[#46b97d]'], ['Phạt', -((walkout?.penalty ?? 0) + fines), 'bg-error']]} />
      </section>
      {data.warnings.map((w) => (
        <p key={w} role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
          {WARNING_TEXT[w]}
        </p>
      ))}
      <PendingNote pending={data.pending} />
      {penalties.length > 0 && (
        <section aria-label="Khoản phạt" className={`${card} space-y-space-sm`}>
          <h2 className="text-body-lg font-bold text-on-surface">Khoản phạt</h2>
          <ul className="divide-y divide-surface-container">
            {penalties.map((p) => (
              <li key={`${p.kind}-${p.id}`} className="flex items-start justify-between gap-space-md py-space-xs text-body-sm text-on-surface">
                <span className="min-w-0">
                  <b>{dayMonth(p.date)}</b> · {p.kind === 'WALKOUT' ? `Bỏ ca: ${p.reason}` : p.reason}
                  {p.by && <span className="block text-caption text-on-surface-variant">Người phạt: <Who id={p.byId} name={p.by} /></span>}
                </span>
                <b className="shrink-0">{p.amount === null ? 'Chờ đánh giá' : `−${fmtVnd(p.amount)}`}</b>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data.table && (
        <section aria-label="Bảng chi tiết" className={`${card} space-y-space-sm`}>
          <h2 className="text-body-lg font-bold text-on-surface">Bảng lương chi tiết</h2>
          <p className="text-caption text-on-surface-variant xl:hidden">Kéo ngang để xem phần tăng ca.</p>
          <DetailTable name={name} table={data.table} baseRate={data.wage?.hourlyRate} overtimeRate={data.overtimeRate} />
          {notes.length > 0 && (
            <ul aria-label="Ghi chú từng ngày" className="space-y-1 text-caption text-on-surface-variant">
              {notes.map((i) => (
                <li key={i.id}>
                  <b className="text-on-surface">
                    {dayMonth(i.workDate)}
                    {i.shiftName && ` · ${i.shiftName}`}
                  </b>
                  : {i.note}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {!!bonus?.items.length && (
        <section aria-label="Thưởng nhiệm vụ" className={`${card} space-y-space-sm`}>
          <h2 className="text-body-lg font-bold text-on-surface">Thưởng nhiệm vụ</h2>
          <ul className="divide-y divide-surface-container">
            {bonus.items.map((b) => (
              <li key={b.id} className="flex justify-between gap-space-md py-space-xs text-body-sm text-on-surface">
                <span>
                  {b.name} <span className="text-on-surface-variant">· {dayMonth(b.workDate)}{b.percent != null && b.percent < 100 && ` · hoàn thành ${b.percent}%`}</span>
                </span>
                <b>{fmtVnd(b.amount)}</b>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

export function PendingNote({ pending, self = true }: { pending: PayPending; self?: boolean }) {
  const parts = [
    pending.missingOut > 0 && `${pending.missingOut} lượt quên tan ca (chờ duyệt sửa công)`,
    !!pending.closing && `${pending.closing} lượt ca khuya chờ quản lý duyệt giờ`,
    pending.overtimePending > 0 && `${pending.overtimePending} lượt tăng ca chờ duyệt (${pending.overtimeMinutes} phút)`,
    pending.open > 0 && `${pending.open} lượt đang làm`,
  ].filter(Boolean)
  if (!parts.length) return null
  return (
    <p role="note" className="rounded-xl bg-amber-500/15 px-space-md py-2 text-body-sm text-on-surface">
      Chưa tính: {parts.join(', ')}.{self ? ' Được duyệt xong sẽ cộng vào.' : ''}
    </p>
  )
}
