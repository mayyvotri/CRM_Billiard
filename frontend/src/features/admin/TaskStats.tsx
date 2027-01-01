import { useState } from 'react'
import { getTaskStats } from '../../api/tasks'
import type { TaskResult, TaskStats as Stats } from '../../api/tasks'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { vnDateKey } from '../customer/format'
import { MonthStepper } from '../staff/MyPay'
import { Pill } from '../staff/taskUi'
import { addDays, dayMonth, fmtVnd, weekdayOf } from '../staff/workFormat'
import { Avatar, Banner, FilterChips } from './adminUi'

// Kết quả tháng (tab trong Quản lý nhiệm vụ, 30/12/2026): bảng như lịch tuần, cột = thứ 2 → chủ nhật, hàng = từng nhân viên.
// Chọn tháng rồi chọn tuần trong tháng; cột tên ghi tổng cả tháng.
// % = trung bình mức hoàn thành các việc bắt buộc; chưa làm tính 0%, quản lý đồng ý bỏ qua thì không tính.
const stickyCol = 'sticky left-0 z-10 bg-[#0f121c]'
const cellLine = 'border-t-2 border-outline-variant'
const toneOf = (rate: number) => (rate >= 80 ? 'good' : rate >= 50 ? 'warn' : 'bad')

/** Các thứ 2 của những tuần có ngày trong tháng. */
function mondaysOf(month: string) {
  const first = `${month}-01`
  const out: string[] = []
  for (let d = addDays(first, -((new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7)); d.slice(0, 7) <= month; d = addDays(d, 7)) out.push(d)
  return out
}

export default function TaskStats({ onLogout }: { onLogout: () => void }) {
  const [month, setMonth] = useState<string | undefined>(undefined)
  const { data, error, reload } = useLoad(`taskStats-${month ?? 'now'}`, (s) => getTaskStats(month, s), onLogout)
  useSocketEvent('task:changed', reload)
  const shown = data?.month ?? month
  return (
    <section aria-label="Chỉ tiêu tháng" className="space-y-space-md">
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        {shown && <MonthStepper month={shown} onChange={setMonth} />}
        <p className="on-photo flex flex-wrap items-center gap-space-xs text-caption text-on-surface-variant">
          <Pill tone="good">80–100%</Pill>
          <Pill tone="warn">50–79%</Pill>
          <Pill tone="bad">Dưới 50% hoặc chưa làm</Pill>
          <Pill tone="mute">Được bỏ qua</Pill>
        </p>
      </div>
      <Banner msg={error} />
      {!data && !error && (
        <p role="status" className="text-body-sm text-on-surface-variant">
          Đang tải…
        </p>
      )}
      {data && data.items.length === 0 && <p className="rounded-2xl bg-surface-container-lowest p-space-lg text-center text-body-sm text-on-surface-variant shadow-sm">Tháng này chưa có việc nào được đánh giá.</p>}
      {data && data.items.length > 0 && <ResultGrid key={data.month} data={data} />}
      {!!data?.shifts.length && (
        <div aria-label="Theo ca" role="group" className="flex flex-wrap gap-x-space-lg gap-y-1 rounded-2xl bg-surface-container-lowest p-space-md text-body-sm text-on-surface shadow-sm">
          <h3 className="font-bold">Cả tháng theo ca</h3>
          {data.shifts.map((s) => (
            <p key={s.name}>
              {s.name}: {s.done} đã làm, {s.missed} chưa làm{s.excused > 0 && `, ${s.excused} được bỏ qua`}
            </p>
          ))}
        </div>
      )}
      <p className="on-photo text-caption text-on-surface-variant">Phần trăm cạnh tên là mức hoàn thành trung bình cả tháng của việc bắt buộc. Việc chưa làm tính 0%, việc bạn đồng ý bỏ qua thì không tính.</p>
    </section>
  )
}

function ResultGrid({ data }: { data: Stats }) {
  const weeks = mondaysOf(data.month)
  // Mở sẵn tuần này; xem tháng khác thì mở tuần đầu tiên có kết quả
  const [week, setWeek] = useState(() => {
    const today = vnDateKey(new Date())
    const day = today.startsWith(data.month) ? today : data.items[0].date
    return weeks.findLast((w) => w <= day) ?? weeks[0]
  })
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i))
  const inMonth = (d: string) => d.startsWith(data.month)
  const countIn = (w: string) => data.items.filter((x) => x.date >= w && x.date <= addDays(w, 6)).length
  const nobody = data.items.filter((x) => x.userId === null)
  const rows = [...data.rows.map((r) => ({ id: r.id, name: r.fullName ?? 'Nhân viên', stat: r })), ...(nobody.length ? [{ id: null, name: 'Hết hạn chưa xong', stat: null }] : [])]
  return (
    <>
      <FilterChips
        label="Chọn tuần"
        value={week}
        onChange={setWeek}
        items={weeks.map((w) => {
          const inside = Array.from({ length: 7 }, (_, i) => addDays(w, i)).filter(inMonth)
          return { key: w, text: `${dayMonth(inside[0])} – ${dayMonth(inside[inside.length - 1])}`, note: countIn(w) ? `${countIn(w)} kết quả` : null }
        })}
      />
      <div className="overflow-x-auto rounded-2xl bg-surface-container-lowest shadow-sm">
        <table aria-label="Bảng kết quả nhiệm vụ" className="w-full border-separate border-spacing-0">
          <thead>
            <tr>
              <th scope="col" className={`${stickyCol} w-36 min-w-32 p-space-sm text-left text-caption font-semibold text-on-surface-variant`}>
                Nhân viên (cả tháng)
              </th>
              {days.map((d) => (
                <th key={d} scope="col" className={`min-w-36 p-space-sm text-center text-body-sm font-bold text-on-surface ${inMonth(d) ? '' : 'opacity-40'}`}>
                  {weekdayOf(d)}
                  <span className="block text-caption font-normal text-on-surface-variant">{dayMonth(d)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id ?? 'nobody'} aria-label={r.name}>
                <th scope="row" className={`${cellLine} ${stickyCol} space-y-1 p-space-sm text-left align-top text-body-sm font-bold text-on-surface`}>
                  <span className="flex items-center gap-1.5">
                    {r.id && <Avatar id={r.id} name={r.name} size={28} />}
                    <span className="min-w-0 break-words">{r.name}</span>
                  </span>
                  {r.stat && (
                    <>
                      <span className="block">
                        <Pill tone={r.stat.rate === null ? 'mute' : toneOf(r.stat.rate)}>{r.stat.rate === null ? 'Chưa tính' : `${r.stat.rate}%`}</Pill>
                      </span>
                      <span className="block text-caption font-normal text-on-surface-variant">
                        {r.stat.done} bắt buộc · {r.stat.extra} nhận thêm
                      </span>
                      {r.stat.missed > 0 && <span className="block text-caption font-normal text-on-surface-variant">{r.stat.missed} chưa làm</span>}
                      {r.stat.excused > 0 && <span className="block text-caption font-normal text-on-surface-variant">{r.stat.excused} được bỏ qua</span>}
                      {r.stat.bonus > 0 && <span className="block text-caption font-semibold text-emerald-300">+{fmtVnd(r.stat.bonus)}</span>}
                    </>
                  )}
                </th>
                {days.map((d) => {
                  const items = data.items.filter((x) => x.userId === r.id && x.date === d)
                  return (
                    <td key={d} className={`${cellLine} border-l border-l-outline-variant/40 p-1.5 align-top`}>
                      {items.length === 0 && inMonth(d) && <p className="py-space-sm text-center text-body-sm text-on-surface-variant opacity-40">–</p>}
                      {items.length > 0 && (
                        <ul aria-label={`${r.name} ${weekdayOf(d).toLowerCase()} ${dayMonth(d)}`} className="space-y-1.5">
                          {items.map((x, i) => (
                            <ResultBox key={`${x.taskId}-${i}`} x={x} />
                          ))}
                        </ul>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

const BOX = { good: 'border-emerald-400 bg-emerald-500/25', warn: 'border-violet-400 bg-violet-500/20', bad: 'border-red-400 bg-red-500/30', mute: 'border-outline-variant bg-surface-container' }
/** Tô cả ô theo kết quả, cùng màu với chú thích phía trên. */
function ResultBox({ x }: { x: TaskResult }) {
  const percent = x.percent ?? 100
  const tone = x.state === 'DONE' ? toneOf(percent) : x.state === 'EXCUSED' ? 'mute' : 'bad'
  return (
    <li className={`space-y-0.5 rounded-lg border-l-4 px-2 py-1.5 ${BOX[tone]}`}>
      <p className="text-body-sm font-bold break-words text-on-surface">{x.name}</p>
      <p className="text-caption text-on-surface">
        {x.mandatory ? 'Bắt buộc' : 'Nhận thêm'}
        {x.shiftName && ` · ${x.shiftName}`}
      </p>
      {x.state === 'DONE' ? <Pill tone={toneOf(percent)}>{percent}%</Pill> : <Pill tone={x.state === 'EXCUSED' ? 'mute' : 'bad'}>{x.state === 'EXCUSED' ? 'Được bỏ qua' : 'Chưa làm'}</Pill>}
    </li>
  )
}
