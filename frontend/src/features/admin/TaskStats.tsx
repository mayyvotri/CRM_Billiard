import { useState } from 'react'
import { getTaskStats } from '../../api/tasks'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { MonthStepper } from '../staff/MyPay'
import { Pill } from '../staff/taskUi'
import { fmtVnd } from '../staff/workFormat'
import { Banner } from './adminUi'

// Chỉ tiêu hoàn thành theo tháng (trong Quản lý nhiệm vụ): từng nhân viên + từng ca.
// % = trung bình mức hoàn thành các việc bắt buộc; chưa làm tính 0%, quản lý đồng ý bỏ qua thì không tính.
export default function TaskStats({ onLogout }: { onLogout: () => void }) {
  const [month, setMonth] = useState<string | undefined>(undefined)
  const { data, error, reload } = useLoad(`taskStats-${month ?? 'now'}`, (s) => getTaskStats(month, s), onLogout)
  useSocketEvent('task:changed', reload)
  const shown = data?.month ?? month
  return (
    <section aria-label="Chỉ tiêu tháng" className="space-y-space-sm rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <h2 className="text-headline-sm text-on-surface">Chỉ tiêu hoàn thành</h2>
        {shown && <MonthStepper month={shown} onChange={setMonth} />}
      </div>
      <p className="text-caption text-on-surface-variant">Phần trăm là mức hoàn thành trung bình của việc bắt buộc. Việc chưa làm tính 0%, việc bạn đồng ý bỏ qua thì không tính.</p>
      <Banner msg={error} />
      {data && data.rows.length === 0 && <p className="text-body-sm text-on-surface-variant">Tháng này chưa có việc nào được đánh giá.</p>}
      <ul className="divide-y divide-surface-container">
        {data?.rows.map((r) => (
          <li key={r.id} aria-label={r.fullName ?? 'Nhân viên'} className="flex items-center justify-between gap-space-sm py-space-sm">
            <div>
              <p className="text-body-sm font-bold text-on-surface">{r.fullName ?? 'Nhân viên'}</p>
              <p className="text-caption text-on-surface-variant">
                {r.done} đã làm · {r.missed} chưa làm · {r.excused} được bỏ qua · {r.extra} tự nguyện
                {r.bonus > 0 && ` · thưởng ${fmtVnd(r.bonus)}`}
              </p>
            </div>
            <Pill tone={r.rate === null ? 'mute' : r.rate >= 80 ? 'good' : r.rate >= 50 ? 'warn' : 'bad'}>{r.rate === null ? 'Chưa tính' : `${r.rate}%`}</Pill>
          </li>
        ))}
      </ul>
      {!!data?.shifts.length && (
        <div aria-label="Theo ca" role="group" className="space-y-1">
          <h3 className="text-body-sm font-bold text-on-surface">Theo ca</h3>
          {data.shifts.map((s) => (
            <p key={s.name} className="text-body-sm text-on-surface">
              {s.name}: {s.done} đã làm, {s.missed} chưa làm{s.excused > 0 && `, ${s.excused} được bỏ qua`}
            </p>
          ))}
        </div>
      )}
      {!!data?.nobody && <p className="text-body-sm text-on-surface">{data.nobody} việc bắt buộc hết hạn mà chưa xong.</p>}
    </section>
  )
}
