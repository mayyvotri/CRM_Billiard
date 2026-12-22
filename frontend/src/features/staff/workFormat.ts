import { fmtTime } from '../customer/format'

// Định dạng + ngày tháng dùng chung cho lịch làm việc và chấm công (ngày dạng YYYY-MM-DD theo giờ VN)

export const fmtDuration = (minutes: number) => `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`
// Tăng ca: dưới 1 giờ ghi "45 phút" cho dễ đọc
export const fmtOvertime = (minutes: number) => (minutes < 60 ? `${minutes} phút` : fmtDuration(minutes))
export const fmtRange = (start: string | null, end: string | null) => (start ? `${fmtTime(start)} – ${end ? fmtTime(end) : '…'}` : 'Ngoài lịch')

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
export const mondayOf = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))
export const addMonths = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}
export const dayMonth = (day: string) => `${day.slice(8)}/${day.slice(5, 7)}`
const WEEKDAYS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
export const weekdayOf = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]
/** Ngày + giờ VN → ISO UTC */
export const vnToIso = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`).toISOString()
