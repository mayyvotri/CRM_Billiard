import { apiRequest } from './client'

// Lương theo giờ (Đợt 5) – docs-api/payroll.yaml. Tiền = số nguyên VND.
export type Wage = { effectiveFrom: string; hourlyRate: number; nightShift: boolean }
export type StoreRates = { effectiveFrom: string; eveningRate: number | null; nightStart: string; nightEnd: string }
export type PayWarning = 'NO_WAGE' | 'NO_STORE_RATE'
export type PayPending = { open: number; missingOut: number; overtimePending: number; overtimeMinutes: number }
export type PaySummary = { minutes: number; dayMinutes: number; nightMinutes: number; amount: number; days: number }
/** Thưởng nhiệm vụ: amount đã duyệt, pending chờ duyệt. Thiếu khi máy chủ còn bản cũ */
export type PayBonus = { amount: number; pending: number }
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
  note: string | null
}
export type PayMonth = {
  month: string
  wage: Wage | null
  upcomingWage: Wage | null
  store: StoreRates | null
  summary: PaySummary // chỉ tiền giờ công; tổng nhận = summary.amount + bonus.amount
  bonus?: PayBonus & { items: { id: string; name: string; workDate: string; percent?: number; amount: number }[] }
  pending: PayPending
  warnings: PayWarning[]
  items: PayItem[]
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
  pending: PayPending
  warnings: PayWarning[]
}
export type Payroll = {
  month: string
  store: { current: StoreRates | null; upcoming: StoreRates | null; defaults: { nightStart: string; nightEnd: string } }
  rows: PayrollRow[]
  totals: { staff: number; minutes: number; amount: number; bonus?: number; noWage: number; pending: number }
}

const q = (month?: string) => (month ? `?month=${month}` : '')
/** Nhân viên: lương tạm tính của mình */
export async function getMyPay(month?: string, signal?: AbortSignal) {
  return (await apiRequest<PayMonth>(`/payroll/me${q(month)}`, { signal })).body.data
}
/** Chủ quán (payroll.manage) */
export async function getPayroll(month?: string, signal?: AbortSignal) {
  return (await apiRequest<Payroll>(`/payroll${q(month)}`, { signal })).body.data
}
export async function getStaffPay(userId: string, month?: string, signal?: AbortSignal) {
  return (await apiRequest<StaffPay>(`/payroll/staff/${userId}${q(month)}`, { signal })).body.data
}
// 400 EFFECTIVE_TOO_OLD / COUNTER_ACCOUNT
export async function setStaffWage(userId: string, body: { hourlyRate: number; nightShift: boolean; effectiveFrom: string }) {
  return (await apiRequest<StaffPay>(`/payroll/staff/${userId}/wage`, { method: 'PUT', body })).body.data
}
export async function setStoreRates(body: { eveningRate: number; nightStart: string; nightEnd: string; effectiveFrom: string }) {
  return (await apiRequest<Payroll>('/payroll/store-rates', { method: 'PUT', body })).body.data
}
