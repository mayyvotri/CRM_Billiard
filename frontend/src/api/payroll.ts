import { API_BASE, ApiError, apiRequest, freshAccessToken } from './client'

// Lương theo giờ (Đợt 5) – docs-api/payroll.yaml. Tiền = số nguyên VND.
export type Wage = { effectiveFrom: string; hourlyRate: number; overtimeRate?: number | null; nightShift: boolean } // overtimeRate null = theo mức tăng ca chung
export type WageInput = { hourlyRate: number; overtimeRate: number | null; nightShift: boolean; effectiveFrom: string }
export type StoreRates = { effectiveFrom: string; eveningRate: number | null; nightStart: string; nightEnd: string }
export type PayWarning = 'NO_WAGE' | 'NO_STORE_RATE' | 'NO_OVERTIME_RATE'
export type PayPending = { open: number; missingOut: number; closing?: number; overtimePending: number; overtimeMinutes: number }
export type PaySummary = { minutes: number; dayMinutes: number; nightMinutes: number; amount: number; days: number }
/** Thưởng nhiệm vụ: amount đã duyệt, pending chờ duyệt. Thiếu khi máy chủ còn bản cũ */
export type PayBonus = { amount: number; pending: number }
/** Bỏ ca: penalty = tiền phạt đã định, pending = số lần chưa đánh giá. Thiếu ở tháng chốt trước 31/12/2026 */
export type PayWalkout = { count: number; pending: number; penalty: number }
/** Phạt nhân viên (không gồm bỏ ca). Thiếu ở tháng chốt trước 31/12/2026 */
export type PayFines = { count: number; amount: number }
/** Từng khoản phạt kèm lý do; amount null = bỏ ca chưa định mức phạt */
export type PenaltyItem = { id: string; kind: 'FINE' | 'WALKOUT'; date: string; amount: number | null; reason: string; byId?: string | null; by: string | null }
export type PayItem = {
  id: string
  workDate: string
  shiftName: string | null
  checkInAt: string
  checkOutAt: string | null
  status: 'CLOSED' | 'MISSING_OUT'
  minutes: number
  dayMinutes: number
  nightMinutes: number
  dayRate: number | null
  nightRate: number | null
  amount: number | null
  overtime?: { minutes: number; rate: number; amount: number } | null // tăng ca tính theo mức riêng
  note: string | null
  overtimeApproved?: boolean
  second?: boolean // ca thứ 2 trong ngày: tính mức tăng ca
  fix?: PayFix | null // quản lý đã sửa / thêm lượt này
}
/** Sửa công trực tiếp: added = lượt do quản lý thêm */
export type PayFix = { reason: string; added: boolean }
/** 1 bên của 1 dòng bảng chi tiết */
export type PayPart = { inAt: string; outAt: string | null; minutes: number; rate: number | null; amount: number; attendanceId?: string; fix?: PayFix; second?: boolean } // second: ca thứ 2 trong ngày, cả lượt nằm bên tăng ca
export type PayTable = {
  // rate / overtimeRate: giá tiền/h áp dụng ngày đó, có cả ngày nghỉ (thiếu ở tháng chốt trước 01/01/2027)
  rows: { day: number; date: string; rate?: number | null; overtimeRate?: number | null; work: PayPart | null; overtime: PayPart | null }[]
  total: { workMinutes: number; workAmount: number; overtimeMinutes: number; overtimeAmount: number }
}
/** Các cột tiền của bảng lương tổng; net = thực nhận */
export type PayColumns = { salary: number; bonus: number; penalty: number; shortage: number; shirtHold: number; shirtReturn: number; advance: number; net: number }
export type PayEntry = { bonusExtra: number; penalty: number; shortage: number; shirtHold: number; shirtReturn: number; advance: number; note: string }
export type PayMonth = {
  month: string
  wage: Wage | null
  overtimeRate?: number | null // mức tăng ca đang áp dụng (riêng hoặc chung); thiếu ở tháng chốt trước 31/12/2026
  upcomingWage: Wage | null
  store: StoreRates | null
  summary: PaySummary // chỉ tiền giờ công; tổng nhận = summary.amount + bonus.amount
  bonus?: PayBonus & { items: { id: string; name: string; workDate: string; percent?: number; amount: number }[] }
  walkout?: PayWalkout
  fines?: PayFines
  penaltyItems?: PenaltyItem[]
  pending: PayPending
  warnings: PayWarning[]
  items: PayItem[]
  table?: PayTable
  slip?: (PayColumns & { closedAt: string }) | null // tháng chủ quán đã chốt (chỉ có ở /payroll/me)
}
export type StaffPay = PayMonth & { user: { id: string; fullName: string | null; employeeCode: string | null }; history: Wage[] }
export type PayrollRow = {
  id: string
  fullName: string | null
  employeeCode: string | null
  position: string | null
  isManager: boolean
  active: boolean
  hasProfile: boolean
  wage: Wage | null
  upcomingWage: Wage | null
  summary: PaySummary
  bonus?: PayBonus
  walkout?: PayWalkout // đã nằm trong pay.penalty
  fines?: PayFines // đã nằm trong pay.penalty
  pending: PayPending
  warnings: PayWarning[]
  entry: PayEntry
  pay: PayColumns
  canEdit: boolean
  canEditWage: boolean
}
/** Mức tăng ca chung cho mọi nhân viên; rate null = tính như giờ thường */
export type DefaultOvertime = { effectiveFrom: string; rate: number | null }
export type Payroll = {
  month: string
  overtime?: { current: DefaultOvertime | null; upcoming: DefaultOvertime | null }
  store: { current: StoreRates | null; upcoming: StoreRates | null; defaults: { nightStart: string; nightEnd: string } }
  // lock: CLOSED đã chốt · DEADLINE quá hạn nhập (quản lý); deadline = ngày cuối quản lý còn nhập được
  sheet: { lock: 'CLOSED' | 'DEADLINE' | null; closedAt: string | null; closeDay: number | null; deadline: string | null; monthOver: boolean }
  rows: PayrollRow[]
  totals: { pay: PayColumns; staff: number; minutes: number; amount: number; bonus?: number; noWage: number; pending: number; walkoutPending?: number }
}

const q = (month?: string) => (month ? `?month=${month}` : '')
/** Nhân viên: lương tạm tính của mình */
export async function getMyPay(month?: string, signal?: AbortSignal) {
  return (await apiRequest<PayMonth>(`/payroll/me${q(month)}`, { signal })).body.data
}
/** Chủ quán + quản lý */
export async function getPayroll(month?: string, signal?: AbortSignal) {
  return (await apiRequest<Payroll>(`/payroll${q(month)}`, { signal })).body.data
}
export async function getStaffPay(userId: string, month?: string, signal?: AbortSignal) {
  return (await apiRequest<StaffPay>(`/payroll/staff/${userId}${q(month)}`, { signal })).body.data
}
// 400 EFFECTIVE_TOO_OLD / COUNTER_ACCOUNT
export async function setStaffWage(userId: string, body: WageInput) {
  return (await apiRequest<StaffPay>(`/payroll/staff/${userId}/wage`, { method: 'PUT', body })).body.data
}
export async function setStoreRates(body: { eveningRate: number; nightStart: string; nightEnd: string; effectiveFrom: string }) {
  return (await apiRequest<Payroll>('/payroll/store-rates', { method: 'PUT', body })).body.data
}
// Chủ quán + quản lý. 409 PAYROLL_CLOSED / PAYROLL_DEADLINE
export async function setDefaultOvertime(body: DefaultOvertime) {
  return (await apiRequest<Payroll>('/payroll/default-overtime', { method: 'PUT', body })).body.data
}
// 409 PAYROLL_CLOSED / PAYROLL_DEADLINE, 403 MANAGER_PAY
export async function setPayEntry(userId: string, body: PayEntry & { month: string }) {
  return (await apiRequest<Payroll>(`/payroll/staff/${userId}/entry`, { method: 'PUT', body })).body.data
}
/** Giá tăng ca riêng của 1 lượt; null = về mức của nhân viên */
export async function setOvertimeRate(userId: string, body: { attendanceId: string; rate: number | null }) {
  return (await apiRequest<StaffPay>(`/payroll/staff/${userId}/overtime-rate`, { method: 'PUT', body })).body.data
}
/** Chỉ chủ quán */
export async function setPayrollClosed(body: { month: string; closed: boolean }) {
  return (await apiRequest<Payroll>('/payroll/close', { method: 'PUT', body })).body.data
}
export async function setPayrollCloseDay(body: { day: number | null; month: string }) {
  return (await apiRequest<Payroll>('/payroll/close-day', { method: 'PUT', body })).body.data
}
export async function downloadPayroll(month: string) {
  const token = await freshAccessToken()
  let res: Response
  try {
    res = await fetch(`${API_BASE}/payroll/export?month=${month}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new ApiError(res.status, json?.error ?? { code: 'INTERNAL_ERROR', message: 'Tải file thất bại' }, res.headers.get('X-Request-Id'))
  }
  return { blob: await res.blob(), filename: `bang-luong-${month}.xlsx` }
}
