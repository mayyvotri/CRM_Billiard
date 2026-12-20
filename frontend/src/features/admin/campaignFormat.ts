// Hàm định dạng dùng chung cho màn chiến dịch M26 / M27 (tách khỏi file component để giữ fast refresh)

export const WEEKDAY_LABEL = ['', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'] // 1 = Thứ 2 … 7 = Chủ nhật
const WEEKDAY_FULL = ['', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7', 'Chủ nhật']

/** [1..5] → "T2–T6"; đủ 7 ngày → "hàng ngày"; rời rạc → "T2, T4". */
export function weekdaysText(days: number[]) {
  const s = [...days].sort((a, b) => a - b)
  if (s.length === 7) return 'hàng ngày'
  if (s.length > 2 && s.every((d, i) => i === 0 || d === s[i - 1] + 1)) return `${WEEKDAY_LABEL[s[0]]}–${WEEKDAY_LABEL[s[s.length - 1]]}`
  return s.map((d) => WEEKDAY_LABEL[d]).join(', ')
}

/** Nhãn "(Đang chọn …)" của bước 3 (TC-M27-10). */
export function weekdaysSelectedText(days: number[]) {
  const s = [...days].sort((a, b) => a - b)
  if (s.length === 0) return 'Chưa chọn ngày nào'
  if (s.length === 7) return 'Đang chọn cả tuần'
  if (s.length > 2 && s.every((d, i) => i === 0 || d === s[i - 1] + 1)) return `Đang chọn ${WEEKDAY_FULL[s[0]]} - ${WEEKDAY_FULL[s[s.length - 1]]}`
  return `Đang chọn ${s.map((d) => WEEKDAY_FULL[d]).join(', ')}`
}

/** ISO → "YYYY-MM-DDTHH:mm" theo giờ VN (giá trị cho input datetime-local). */
export function toVnInput(iso: string | null) {
  if (!iso) return ''
  return new Date(new Date(iso).getTime() + 7 * 3_600_000).toISOString().slice(0, 16)
}
/** "YYYY-MM-DDTHH:mm" (giờ VN) → ISO có múi giờ +07:00. */
export const fromVnInput = (v: string) => (v ? `${v}:00+07:00` : null)
