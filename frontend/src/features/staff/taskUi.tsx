import type { ReactNode } from 'react'
import type { TakerStatus, TaskItem } from '../../api/tasks'
import { dayMonth, fmtVnd, weekdayOf } from './workFormat'

// Mảnh giao diện dùng chung cho 2 màn nhiệm vụ: "Nhiệm vụ" (nhân viên) và "Quản lý nhiệm vụ" (quản lý, chủ quán).
type Tone = 'warn' | 'good' | 'bad' | 'mute'
const TONE: Record<Tone, string> = {
  warn: 'bg-tertiary-fixed text-on-tertiary-fixed-variant',
  good: 'bg-emerald-500/15 text-emerald-300',
  bad: 'bg-error-container text-on-error-container',
  mute: 'bg-surface-container-high text-on-surface-variant',
}
export const Pill = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className={`rounded-full px-2 py-0.5 text-caption font-semibold whitespace-nowrap ${TONE[tone]}`}>{children}</span>

export const Notice = ({ text }: { text: string | null }) =>
  text ? (
    <p role="status" className="rounded-xl bg-emerald-500/15 px-space-md py-2 text-body-sm text-on-surface">
      {text}
    </p>
  ) : null

const REPEAT = { MANUAL: 'Quản lý giao', DAILY: 'Mỗi ngày', WEEKLY: 'Mỗi tuần', ONCE: 'Một lần' }
const TAKER: Record<TakerStatus, string> = { TAKEN: 'đang làm', REPORTED: 'chờ đánh giá', APPROVED: 'đã xong', EXCUSE: 'xin bỏ qua' }
const fullDay = (d: string) => `${weekdayOf(d).toLowerCase()} ${dayMonth(d)}`

/** Tên, nhãn, thưởng, hạn, ca và những người đang làm của 1 việc. */
export function TaskSummary({ t, showPeople = true, showName = true }: { t: TaskItem; showPeople?: boolean; showName?: boolean }) {
  const time = t.toDate ? (t.toDate === t.fromDate ? `Làm trong ${fullDay(t.fromDate)}` : `Hạn tới hết ${fullDay(t.toDate)}`) : `Từ ${fullDay(t.fromDate)}`
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        {showName && <p className="text-body-sm font-bold text-on-surface">{t.name}</p>}
        <span className="flex flex-wrap gap-1">
          {t.mandatory && <Pill tone="warn">Bắt buộc</Pill>}
          {t.reward > 0 && <Pill tone="good">+{fmtVnd(t.reward)}{t.needed > 1 && ' / người'}</Pill>}
        </span>
      </div>
      {t.description && <p className="text-caption text-on-surface">{t.description}</p>}
      <p className="text-caption text-on-surface-variant">
        {t.position ? `Riêng ${t.position.name}` : 'Chung'}
        {t.onlyShift && `, chỉ ${t.onlyShift.name}`} · {REPEAT[t.repeat]} · {time} · {t.needed > 1 ? `${t.takers.length}/${t.needed} người, cùng 1 ca` : 'Cần 1 người'}
      </p>
      {t.overdueFrom && <p className="text-caption text-on-surface">Để từ {fullDay(t.overdueFrom)} chưa đủ người nhận nên đã thành bắt buộc.</p>}
      {t.status === 'OPEN' && t.becomesMandatoryOn && t.left > 0 && <p className="text-caption text-on-surface-variant">Thành bắt buộc từ {fullDay(t.becomesMandatoryOn)} nếu chưa đủ người.</p>}
      {t.shift && (
        <p className="text-caption text-on-surface">
          {t.shift.name} {fullDay(t.shift.date)}
          {showPeople && t.takers.length > 0 && `: ${t.takers.map((x) => `${x.mine ? 'Bạn' : (x.fullName ?? 'Nhân viên')} (${TAKER[x.status]})`).join(', ')}`}
        </p>
      )}
    </div>
  )
}
