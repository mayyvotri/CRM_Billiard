import { apiRequest } from './client'
import { toQuery } from './query'

// docs-api/attendance.yaml – chấm công nhân viên bằng mã QR của quán

export type AttendanceStatus = 'OPEN' | 'CLOSED' | 'MISSING_OUT'

export type Attendance = {
  id: string
  workDate: string // YYYY-MM-DD
  shiftId: string | null // null = làm ngoài lịch
  shiftName: string | null
  plannedStartAt: string | null
  plannedEndAt: string | null
  checkInAt: string
  checkOutAt: string | null
  lateMinutes: number
  earlyMinutes: number
  workedMinutes: number
  status: AttendanceStatus
}

export type MyToday = {
  serverTime: string
  current: Attendance | null
  records: Attendance[]
  nextShift: { id: string; name: string; startAt: string; endAt: string | null } | null
}

export type MyMonth = {
  month: string
  summary: { workDays: number; workedMinutes: number; lateCount: number; lateMinutes: number; earlyCount: number; missingCount: number }
  items: Attendance[]
}

export type DayRowStatus = 'WORKING' | 'CLOSED' | 'MISSING_OUT' | 'UPCOMING' | 'NOT_IN' | 'ABSENT'
export type DayRow = {
  staff: { id: string; fullName: string | null; employeeCode: string | null; position: string | null }
  shiftName: string | null
  plannedStartAt: string | null
  plannedEndAt: string | null
  checkInAt: string | null
  checkOutAt: string | null
  lateMinutes: number
  earlyMinutes: number
  workedMinutes: number
  status: DayRowStatus
}
export type DayBoard = { date: string; summary: { working: number; closed: number; late: number; notIn: number; missingOut: number }; rows: DayRow[] }

// Quyền attendance.kiosk (Boss, Quản lý sảnh, tài khoản quầy được cấp). Lỗi: 403
export async function getAttendanceQr(signal?: AbortSignal) {
  return (await apiRequest<{ token: string; refreshInMs: number }>('/attendance/qr', { signal })).body.data
}
// 400 QR_INVALID / QR_OTHER_STORE; 409 QR_EXPIRED / ALREADY_CHECKED_IN / NOT_CHECKED_IN / MISSING_OUT
export async function scanAttendance(token: string, action: 'IN' | 'OUT') {
  return (await apiRequest<Attendance>('/attendance/scan', { method: 'POST', body: { token, action } })).body.data
}
export async function getMyToday(signal?: AbortSignal) {
  return (await apiRequest<MyToday>('/attendance/me/today', { signal })).body.data
}
export async function getMyMonth(month?: string, signal?: AbortSignal) {
  return (await apiRequest<MyMonth>(`/attendance/me${toQuery({ month })}`, { signal })).body.data
}
// Quyền shift.manage
export async function getDayBoard(date: string, signal?: AbortSignal) {
  return (await apiRequest<DayBoard>(`/attendance${toQuery({ date })}`, { signal })).body.data
}
