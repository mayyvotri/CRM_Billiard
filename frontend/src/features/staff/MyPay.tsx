import { useState } from 'react'
import { getMyPay } from '../../api/payroll'
import type { PayItem, PayMonth, PayPending, PayWarning, Wage } from '../../api/payroll'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import type { AdminPage } from '../admin/AdminLayout'
import { Banner } from '../admin/adminUi'
import { fmtTime } from '../customer/format'
import StaffLayout from './StaffLayout'
import { addMonths, dayMonth, fmtDuration, fmtMonth, fmtVnd, weekdayOf } from './workFormat'

// Màn "Lương" của nhân viên (Đợt 5, 23/12/2026): lương tạm tính của chính mình theo tháng, từng ngày bao nhiêu giờ, bao nhiêu tiền.
// Nhân viên khuya: giờ trước giờ khuya tính theo mức ca tối thường của quán, giờ khuya theo lương riêng. Máy chủ tính, màn này chỉ hiện.

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

const card = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const stepBtn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'
const WARNING_TEXT: Record<PayWarning, string> = {
  NO_WAGE: 'Chưa có lương theo giờ cho các ngày này, chưa tính được tiền. Hãy báo chủ quán.',
  NO_STORE_RATE: 'Quán chưa đặt mức ca tối thường: giờ trước giờ khuya đang tạm tính theo lương của bạn.',
}
const rateText = (w: Wage) => `${fmtVnd(w.hourlyRate)}/giờ${w.overtimeRate ? ` · tăng ca ${fmtVnd(w.overtimeRate)}/giờ` : ''}${w.nightShift ? ' · nhân viên khuya' : ''}`

export default function MyPay({ user, onLogout, onNavigate }: Props) {
  const [month, setMonth] = useState<string | undefined>(undefined)
  const { data, error } = useLoad(`myPay-${month ?? 'now'}`, (s) => getMyPay(month, s), onLogout)
  const shown = data?.month ?? month
  return (
    <StaffLayout page="myPay" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div>
          <h1 className="text-headline-lg tracking-tight text-on-surface">Lương của tôi</h1>
          <p className="mt-1 text-body-sm text-on-surface-variant">Tạm tính theo giờ chấm công và thưởng nhiệm vụ đã duyệt. Khoản phạt, ứng… hiện khi chủ quán chốt lương tháng.</p>
        </div>
        {shown && <MonthStepper month={shown} onChange={setMonth} />}
        <Banner msg={error} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}
        {data?.slip && <Slip slip={data.slip} />}
        {data && <PayMonthView data={data} />}
      </div>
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
    <div className="flex items-center gap-space-sm">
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

/** Tổng + cảnh báo + từng ngày của 1 tháng (dùng ở màn nhân viên và hộp chi tiết của chủ quán). */
export function PayMonthView({ data, self = true }: { data: PayMonth; self?: boolean }) {
  const s = data.summary
  const bonus = data.bonus
  return (
    <>
      <section aria-label="Tạm tính" className={`${card} space-y-space-sm`}>
        <p className="text-caption font-semibold text-on-surface-variant">Tạm tính tháng {fmtMonth(data.month)}</p>
        <p className="text-headline-xl font-bold text-on-surface">{fmtVnd(s.amount + (bonus?.amount ?? 0))}</p>
        {!!bonus?.amount && (
          <p className="text-body-sm text-on-surface">
            Giờ công {fmtVnd(s.amount)} + thưởng nhiệm vụ {fmtVnd(bonus.amount)}
          </p>
        )}
        {!!bonus?.pending && <p className="text-caption text-on-surface-variant">Thưởng chờ đánh giá: {fmtVnd(bonus.pending)} (chưa cộng)</p>}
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
      </section>
      {data.warnings.map((w) => (
        <p key={w} role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
          {self ? WARNING_TEXT[w] : w === 'NO_WAGE' ? 'Chưa đặt lương theo giờ cho nhân viên này (các ngày có công chưa tính tiền).' : 'Quán chưa đặt mức ca tối thường: giờ trước giờ khuya đang tạm tính theo lương riêng.'}
        </p>
      ))}
      <PendingNote pending={data.pending} self={self} />
      <section aria-label="Từng ngày" className={`${card} space-y-space-sm`}>
        <h2 className="text-body-lg font-bold text-on-surface">Từng ngày</h2>
        {data.items.length === 0 ? (
          <p className="text-body-sm text-on-surface-variant">Tháng này chưa có ngày công nào.</p>
        ) : (
          <ul className="divide-y divide-surface-container">
            {data.items.map((i) => (
              <PayRow key={i.id} item={i} />
            ))}
          </ul>
        )}
      </section>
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

function PayRow({ item: i }: { item: PayItem }) {
  return (
    <li aria-label={`Ngày ${dayMonth(i.workDate)}`} className="flex items-start justify-between gap-space-md py-space-xs">
      <div className="min-w-0">
        <p className="text-body-sm font-semibold text-on-surface">
          {weekdayOf(i.workDate)} {dayMonth(i.workDate)}
          {i.shiftName && <span className="font-normal text-on-surface-variant"> · {i.shiftName}</span>}
        </p>
        <p className="text-caption text-on-surface-variant">
          {fmtTime(i.checkInAt)} – {i.checkOutAt ? fmtTime(i.checkOutAt) : '?'} · {fmtDuration(i.minutes)} công
          {i.nightMinutes > 0 && ` (${fmtDuration(i.dayMinutes)} × ${fmtVnd(i.dayRate ?? 0)} + ${fmtDuration(i.nightMinutes)} khuya × ${fmtVnd(i.nightRate ?? 0)})`}
          {i.nightMinutes === 0 && i.dayRate != null && i.minutes > 0 && (i.overtime ? ` (${fmtDuration(i.dayMinutes)} × ${fmtVnd(i.dayRate)})` : ` × ${fmtVnd(i.dayRate)}/giờ`)}
          {i.overtime && ` + ${fmtDuration(i.overtime.minutes)} tăng ca × ${fmtVnd(i.overtime.rate)}`}
        </p>
        {i.note && <p className="text-caption text-on-surface-variant italic">{i.note}</p>}
      </div>
      <p className={`shrink-0 text-body-sm font-bold ${i.status === 'MISSING_OUT' ? 'text-on-surface-variant' : 'text-on-surface'}`}>
        {i.status === 'MISSING_OUT' ? 'Chưa tính' : i.amount == null ? '—' : fmtVnd(i.amount)}
      </p>
    </li>
  )
}
