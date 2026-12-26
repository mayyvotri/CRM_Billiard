import { apiRequest } from './client'
import { toQuery } from './query'

// docs-api/shifts.yaml – UC-70 ca làm việc, UC-B03 kết ca

export type ShiftStatus = 'SCHEDULED' | 'OPEN' | 'CLOSED'

export type ClosingSummary = {
  invoiceCount: number
  totalRevenue: number
  cash: number
  transfer: number
  card: number
  other: number
  countedCash: number
  cashDifference: number
  pendingInvoices: number
  note: string
}

export type Shift = {
  id: string
  code: string | null
  name: string
  shiftDate: string
  status: ShiftStatus
  startAt: string
  plannedStartAt?: string | null // giờ Boss xếp (startAt đổi thành giờ thực tế khi mở ca)
  plannedEndAt: string | null
  endAt: string | null
  staff: { id: string; fullName: string | null; positionName?: string }[] // positionName: chỉ có ở ca lịch tuần
  closingSummary: ClosingSummary | null
}

export type PendingInvoice = { id: string; invoiceCode: string; tableCode: string | null; totalAmount: number }
export type ShiftSummary = { invoiceCount: number; totalRevenue: number; cash: number; transfer: number; card: number; other: number; pendingInvoices: PendingInvoice[] }

export type MyWeek = { weekStart: string; weekEnd: string; totalMinutes: number; days: { date: string; isToday: boolean; shifts: Shift[] }[] }

export async function getCurrentShift(signal?: AbortSignal) {
  return (await apiRequest<{ shift: (Shift & { workedMinutes: number }) | null; summary: ShiftSummary | null }>('/shifts/current', { signal })).body.data
}
// 409 INVALID_STATE (SHIFT_ALREADY_OPEN) khi đã có ca đang mở
export async function openShift(name?: string) {
  return (await apiRequest<{ shift: Shift & { workedMinutes: number }; summary: ShiftSummary }>('/shifts/open', { method: 'POST', body: name ? { name } : {} })).body.data
}
export async function getShiftSummary(id: string, signal?: AbortSignal) {
  return (await apiRequest<{ shift: Shift; summary: ShiftSummary }>(`/shifts/${id}/summary`, { signal })).body.data
}
// 409 INVALID_STATE: PENDING_INVOICES (gửi lại force = true) / SHIFT_NOT_OPEN
export async function closeShift(id: string, input: { countedCash: number; note?: string; force?: boolean }) {
  return (await apiRequest<Shift>(`/shifts/${id}/close`, { method: 'POST', body: input })).body.data
}
export async function getMyWeek(date?: string, signal?: AbortSignal) {
  return (await apiRequest<MyWeek>(`/shifts/my-week${toQuery({ date })}`, { signal })).body.data
}

// ---- Boss (shift.manage): xếp ca ----
export async function listShifts(query: { from: string; to: string }, signal?: AbortSignal) {
  return (await apiRequest<Shift[]>(`/shifts${toQuery(query)}`, { signal })).body.data
}
export async function scheduleShift(input: { name: string; startAt: string; plannedEndAt: string; staffIds: string[]; allowDouble?: boolean }) {
  return (await apiRequest<Shift>('/shifts', { method: 'POST', body: input })).body.data
}
// 409 INVALID_STATE (SHIFT_NOT_SCHEDULED) khi ca đã mở
export async function cancelShift(id: string) {
  await apiRequest(`/shifts/${id}`, { method: 'DELETE' })
}
