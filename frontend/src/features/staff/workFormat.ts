import type { DayRow, DayRowStatus } from '../../api/attendance'
import type { TaskItem } from '../../api/tasks'
import { fmtTime } from '../customer/format'

// Định dạng + ngày tháng dùng chung cho lịch làm việc và chấm công (ngày dạng YYYY-MM-DD theo giờ VN)

// Tiền VND (số nguyên) → "220.000đ"
export const fmtVnd = (n: number) => `${new Intl.NumberFormat('vi-VN').format(n)}đ`
// "2026-12" → "12/2026"
export const fmtMonth = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`
export const fmtDuration = (minutes: number) => `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`
// Giao ca: ai vào thay ai
export const reliefText = (r: Pick<DayRow, 'relieves' | 'relievedBy'>) =>
  [r.relieves && `Vào thay ${r.relieves}`, r.relievedBy && `${r.relievedBy.fullName ?? 'Nhân viên'} vào thay lúc ${fmtTime(r.relievedBy.at)}`].filter(Boolean).join(' · ')
// Tăng ca: dưới 1 giờ ghi "45 phút" cho dễ đọc
export const fmtOvertime = (minutes: number) => (minutes < 60 ? `${minutes} phút` : fmtDuration(minutes))
export const fmtRange = (start: string | null, end: string | null) => (start ? `${fmtTime(start)} – ${end ? fmtTime(end) : 'hết khách'}` : 'Ngoài lịch') // không có giờ kết thúc = ca tới hết khách

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
export const mondayOf = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))
export const addMonths = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}
export const dayMonth = (day: string) => `${day.slice(8)}/${day.slice(5, 7)}`
const WEEKDAYS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
export const weekdayOf = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]
// Trạng thái 1 dòng bảng công trong ngày (màn Quản lý chấm công + Dashboard quản lý)
export const DAY_STATUS: Record<DayRowStatus, { label: string; cls: string }> = {
  WORKING: { label: 'Đang làm', cls: 'bg-emerald-500/15 text-emerald-300' },
  CLOSED: { label: 'Đã tan ca', cls: 'bg-surface-container-high text-on-surface' },
  MISSING_OUT: { label: 'Quên tan ca', cls: 'bg-error-container text-on-error-container' },
  UPCOMING: { label: 'Chưa tới giờ', cls: 'bg-surface-container-high text-on-surface-variant' },
  NOT_IN: { label: 'Chưa vào ca', cls: 'bg-tertiary-fixed text-on-tertiary-fixed-variant' },
  ABSENT: { label: 'Vắng', cls: 'bg-error-container text-on-error-container' },
}
/** Mức phạt 1 lần bỏ ca: null = chưa đánh giá */
export const penaltyLabel = (p: number | null) => (p === null ? 'Chờ đánh giá' : p === 0 ? 'Không phạt' : `Phạt ${fmtVnd(p)}`)
/** Ngày + giờ VN → ISO UTC */
export const vnToIso = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`).toISOString()

/** "Bàn líp, Quầy"; rỗng = chung */
export const areaText = (t: { positions: { name: string }[] }) => t.positions.map((p) => p.name).join(', ')
/** Thiếu người: việc bắt buộc vẫn làm với số người có mặt; nhiệm vụ thêm còn chỗ thì đang chờ người nhận. */
export const shortText = (t: TaskItem) =>
  !t.short ? null : !t.mandatory && t.status === 'OPEN' ? `Mới có ${t.takers.length}/${t.needed} người nhận` : `Chỉ có ${t.takers.length} người làm${t.missing.length ? `, thiếu ${t.missing.join(', ')}` : ''}`
