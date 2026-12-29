import { API_BASE, BACKEND_URL, apiRequest } from './client'
import { toQuery } from './query'

// docs-api/attendance.yaml – chấm công nhân viên bằng Wi-Fi quán + điện thoại đã gắn (26/12/2026: bỏ mã QR)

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
  lateMinutes: number // trễ không phép
  excusedLateMinutes?: number // trễ có phép (đơn xin đến trễ)
  earlyMinutes: number
  workedMinutes: number // giờ công được tính (trong khung ca + tăng ca đã duyệt)
  overtimeMinutes: number // phút ngoài khung ca (≥ 15)
  flags: AttendanceFlag[]
  status: AttendanceStatus
}

export type AttendanceFlag = 'OFF_SCHEDULE' | 'OVERTIME_PENDING' | 'OVERTIME_APPROVED' | 'OVERTIME_REJECTED' | 'CORRECTED' | 'SELF_QR' | 'UNSCHEDULED' | 'COVER'
export const FLAG_LABEL: Record<AttendanceFlag, string> = {
  OFF_SCHEDULE: 'Làm ngoài lịch',
  OVERTIME_PENDING: 'Tăng ca chờ duyệt',
  OVERTIME_APPROVED: 'Tăng ca đã duyệt',
  OVERTIME_REJECTED: 'Tăng ca bị từ chối',
  CORRECTED: 'Đã sửa công',
  UNSCHEDULED: 'Vào ca đột xuất', // quản lý đã duyệt
  COVER: 'Ở lại hỗ trợ', // ở lại thay người ca sau xin đến trễ
  SELF_QR: 'Tự chấm (cách cũ)', // chỉ còn ở lượt chấm thời dùng mã QR
}

export type AttendanceRequestType = 'CORRECTION' | 'OVERTIME' | 'UNSCHEDULED'
export type AttendanceRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED'
export type AttendanceRequest = {
  id: string
  type: AttendanceRequestType
  status: AttendanceRequestStatus
  requestedCheckInAt?: string | null // UNSCHEDULED: giờ vào ca = lúc gửi
  requestedCheckOutAt: string | null
  minutes: number
  reason: string | null
  reviewNote: string | null
  reviewedAt: string | null
  createdAt: string
  staff?: { id: string; fullName: string | null }
  attendance: Attendance | null
}

export type MyToday = {
  serverTime: string
  current: Attendance | null
  records: Attendance[]
  freeClock?: boolean // quản lý: vào ca không cần có ca
  canCheckIn: boolean // có ca trong giờ này (từ 30 phút trước giờ bắt đầu), hoặc là quản lý
  unscheduled: { id: string; requestedAt: string } | null // đơn vào ca đột xuất đang chờ duyệt
  nextShift: { id: string; name: string; startAt: string; endAt: string | null; checkInFrom: string } | null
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
  excusedLateMinutes?: number
  lateUntil?: string | null // chưa vào ca, đã xin đến lúc này
  earlyMinutes: number
  workedMinutes: number
  overtimeMinutes: number
  flags: AttendanceFlag[]
  status: DayRowStatus
}
export type DayBoard = {
  date: string
  summary: { working: number; closed: number; late: number; notIn: number; missingOut: number; review: number }
  rows: DayRow[]
}

// ---- Chống chấm công gian lận ----
// Vào ca / tan ca gọi THẲNG backend (production: Render) để máy chủ thấy địa chỉ mạng thật → kiểm tra Wi-Fi quán.
const CLOCK_BASE = `${BACKEND_URL}${API_BASE}`
// Mã máy: app tự sinh 1 lần, giữ trong localStorage (1 tài khoản 1 điện thoại, 1 điện thoại 1 tài khoản). Đăng xuất không mất;
// xoá dữ liệu / cài lại app = máy mới → phải nhờ quản lý "Đổi máy".
const DEVICE_KEY = 'attendanceDeviceId'
export function attendanceDeviceId() {
  let id = localStorage.getItem(DEVICE_KEY)
  if (!id) {
    const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    id = `dv-${rand}`
    localStorage.setItem(DEVICE_KEY, id)
  }
  return id
}
const clockHeaders = () => ({ 'X-Device-Id': attendanceDeviceId() })

// 409 STORE_WIFI_NOT_SET / NOT_STORE_NETWORK / DEVICE_OF_OTHER / DEVICE_NOT_REGISTERED (2 lỗi máy: đã báo quản lý)
// / TOO_EARLY / NOT_SCHEDULED (không có ca trong lịch) / ALREADY_CHECKED_IN / NOT_CHECKED_IN / MISSING_OUT; 400 DEVICE_REQUIRED
export async function clockAttendance(action: 'IN' | 'OUT') {
  return (await apiRequest<Attendance>('/attendance/clock', { method: 'POST', body: { action }, base: CLOCK_BASE, headers: clockHeaders() })).body.data
}
// Xin vào ca đột xuất (không có ca trong lịch), quản lý duyệt mới tính công. 409 như trên + HAS_SHIFT / REQUEST_PENDING
export async function requestUnscheduled(reason: string) {
  return (await apiRequest<AttendanceRequest>('/attendance/unscheduled', { method: 'POST', body: { reason }, base: CLOCK_BASE, headers: clockHeaders() })).body.data
}
// ---- Wi-Fi cố định của quán (shift.manage). Gọi THẲNG backend: máy chủ cần địa chỉ mạng thật của máy quản lý ----
export type StoreWifi = { id: string; label: string; network: string; addedAt: string; isCurrent: boolean }
export type StoreWifiList = { items: StoreWifi[]; current: { network: string | null; saved: boolean }; max: number }
export async function getStoreWifi(signal?: AbortSignal) {
  return (await apiRequest<StoreWifiList>('/attendance/wifi', { signal, base: CLOCK_BASE })).body.data
}
// Lưu mạng máy đang dùng. 409 WIFI_EXISTS (DUPLICATE) / WIFI_LIMIT; 400 NETWORK_UNKNOWN
export async function addStoreWifi(label: string) {
  return (await apiRequest<StoreWifiList>('/attendance/wifi', { method: 'POST', body: { label }, base: CLOCK_BASE })).body.data
}
export async function removeStoreWifi(id: string) {
  return (await apiRequest<StoreWifiList>(`/attendance/wifi/${id}`, { method: 'DELETE', base: CLOCK_BASE })).body.data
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

// ---- Sửa công / tăng ca ----
// Nhân viên: gửi sửa công cho lượt quên tan ca. 409 NOT_MISSING_OUT / REQUEST_PENDING
export async function createCorrection(input: { attendanceId: string; checkOutAt: string; reason: string }) {
  return (await apiRequest<AttendanceRequest>('/attendance/requests', { method: 'POST', body: input })).body.data
}
export async function getMyRequests(signal?: AbortSignal) {
  return (await apiRequest<AttendanceRequest[]>('/attendance/requests/me', { signal })).body.data
}
// Chủ quán (shift.manage)
export async function getAttendanceRequests(status: AttendanceRequestStatus | 'ALL' = 'PENDING', signal?: AbortSignal) {
  const { body } = await apiRequest<AttendanceRequest[], { pending: number }>(`/attendance/requests${toQuery({ status })}`, { signal })
  return { items: body.data, pending: body.meta?.pending ?? 0 }
}
export async function approveAttendanceRequest(id: string, note?: string) {
  return (await apiRequest<AttendanceRequest>(`/attendance/requests/${id}/approve`, { method: 'POST', body: note ? { note } : {} })).body.data
}
export async function rejectAttendanceRequest(id: string, note: string) {
  return (await apiRequest<AttendanceRequest>(`/attendance/requests/${id}/reject`, { method: 'POST', body: { note } })).body.data
}
// Nhân viên chấm công của quán (loại Nhân viên) + máy đã gắn: xếp ca, đổi máy (shift.manage: chủ quán, quản lý)
export type ClockStaff = {
  id: string
  fullName: string | null
  employeeCode: string | null
  position: string | null
  isManager: boolean
  device: { label: string | null; boundAt: string | null } | null
}
export async function getClockStaff(signal?: AbortSignal) {
  return (await apiRequest<ClockStaff[]>('/attendance/staff', { signal })).body.data
}
// Đổi máy chấm công (shift.manage; không tự đổi máy của mình → 403)
export async function resetAttendanceDevice(userId: string) {
  return (await apiRequest<{ reset: true }>(`/attendance/devices/${userId}`, { method: 'DELETE' })).body.data
}
