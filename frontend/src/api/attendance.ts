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
  overtimeMinutes: number // phút ở lại thêm có ghi lý do
  flags: AttendanceFlag[]
  status: AttendanceStatus
  closePending?: boolean // ca tới hết khách, chờ quản lý duyệt giờ (chưa tính công)
  payUntil?: string | null // giờ công tính tới lúc này (null = không giới hạn); ở lại lâu hơn phải ghi lý do
  relievedAt?: string | null // có người vào thay từ lúc này
}

export type AttendanceFlag = 'OFF_SCHEDULE' | 'OVERTIME_PENDING' | 'OVERTIME_APPROVED' | 'OVERTIME_REJECTED' | 'CORRECTED' | 'SELF_QR' | 'UNSCHEDULED' | 'COVER' | 'WALKOUT' | 'CLOSE_PENDING' | 'EARLY_PENDING' | 'EARLY_APPROVED' | 'EARLY_REJECTED'
export const FLAG_LABEL: Record<AttendanceFlag, string> = {
  OFF_SCHEDULE: 'Làm ngoài lịch',
  OVERTIME_PENDING: 'Tăng ca chờ duyệt',
  OVERTIME_APPROVED: 'Tăng ca đã duyệt',
  OVERTIME_REJECTED: 'Tăng ca bị từ chối',
  CORRECTED: 'Đã sửa công',
  UNSCHEDULED: 'Vào ca đột xuất', // quản lý đã duyệt
  COVER: 'Ở lại hỗ trợ', // ở lại thay người ca sau xin đến trễ
  WALKOUT: 'Bỏ ca', // quản lý cho ra ca
  CLOSE_PENDING: 'Chờ quản lý duyệt giờ', // ca tới hết khách, chưa tính công
  EARLY_PENDING: 'Vào sớm chờ duyệt', // phần vào sớm chưa tính công
  EARLY_APPROVED: 'Vào ca sớm',
  EARLY_REJECTED: 'Vào sớm không duyệt', // tính công từ giờ bắt đầu ca
  SELF_QR: 'Tự chấm (cách cũ)', // chỉ còn ở lượt chấm thời dùng mã QR
}

export type AttendanceRequestType = 'CORRECTION' | 'OVERTIME' | 'UNSCHEDULED' | 'EARLY'
export type AttendanceRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED'
export type AttendanceRequest = {
  id: string
  type: AttendanceRequestType
  status: AttendanceRequestStatus
  requestedCheckInAt?: string | null // UNSCHEDULED: giờ vào ca = lúc gửi
  requestedCheckOutAt: string | null
  minutes: number
  relieves?: { id: string; fullName: string | null } | null // EARLY: xin vào thay ai
  handover?: 'ACCEPTED' | 'DECLINED' | 'NO_REPLY' | null // EARLY: người đó trả lời thế nào
  reason: string | null
  reviewNote: string | null
  reviewedAt: string | null
  createdAt: string
  staff?: { id: string; fullName: string | null }
  attendance: Attendance | null
}

// Người đang làm mà mình có thể vào thay
export type ReliefOption = { attendanceId: string; userId?: string; fullName: string | null; shiftName: string | null; area: string | null; plannedEndAt: string | null }

export type Handover = { id: string; staff: { id: string; fullName: string | null }; checkInAt: string }

export type MyToday = {
  reliefOptions?: ReliefOption[]
  relievedById?: string | null
  relievedBy?: string | null // tên người đã vào thay mình
  serverTime: string
  current: Attendance | null
  records: Attendance[]
  freeClock?: boolean // quản lý: vào ca không cần có ca
  canCheckIn: boolean // có ca trong giờ này (từ 5 phút trước giờ bắt đầu), hoặc là quản lý
  earlyShift?: { id: string; name: string; startAt: string } | null // ca sau trong hôm nay: bấm vào ca bây giờ là vào ca sớm
  early?: { waiting: 'STAFF' | 'MANAGER'; minutes: number; relieves: { id: string; fullName: string | null } | null } | null // đơn vào sớm chưa có kết quả
  handovers?: Handover[] // người ca sau vào sớm, chờ mình xác nhận giao ca
  unscheduled: { id: string; requestedAt: string } | null // đơn vào ca đột xuất đang chờ duyệt
  secondShift?: { name: string; startAt: string } | null // làm 2 ca hôm nay, ca thứ 2 chưa bắt đầu: tới giờ tự chuyển ca
  nextShift: { id: string; name: string; startAt: string; endAt: string | null; checkInFrom: string } | null
}

export type MyMonth = {
  month: string
  summary: { workDays: number; workedMinutes: number; lateCount: number; lateMinutes: number; earlyCount: number; missingCount: number }
  items: Attendance[]
}

export type DayRowStatus = 'WORKING' | 'CLOSED' | 'MISSING_OUT' | 'UPCOMING' | 'NOT_IN' | 'ABSENT'
export type DayRow = {
  attendanceId?: string | null
  area?: string | null // khu vực đứng trong ca
  canEnd?: boolean // người đang xem được cho ra ca vì bỏ ca
  walkout?: { reason: string; penalty: number | null } | null
  relievedBy?: { id?: string; fullName: string | null; at: string } | null // người vào thay người này
  relievesId?: string | null
  relieves?: string | null // người này vào thay ai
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
// / EARLY_CHECKIN (sớm hơn 5 phút mà không gửi early) / TOO_EARLY / NOT_SCHEDULED (không có ca trong lịch) / ALREADY_CHECKED_IN / NOT_CHECKED_IN / MISSING_OUT; 400 DEVICE_REQUIRED
// relieves (IN): vào thay ai · reason (OUT): lý do ở lại thêm. 409 RELIEF_GONE: người đó vừa tan ca / đã có người thay
export async function clockAttendance(action: 'IN' | 'OUT', extra: { relieves?: string; reason?: string; early?: boolean } = {}) {
  return (await apiRequest<Attendance>('/attendance/clock', { method: 'POST', body: { action, ...extra }, base: CLOCK_BASE, headers: clockHeaders() })).body.data
}
// Người ca sau vào sớm để thay mình: đồng ý → công của mình tính tới bây giờ + 15 phút. 409 HANDOVER_GONE: không còn chờ trả lời
export async function answerHandover(id: string, accept: boolean) {
  return (await apiRequest<{ accepted: boolean; payUntil: string | null }>(`/attendance/handover/${id}`, { method: 'POST', body: { accept } })).body.data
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

// ---- Bỏ ca (shift.manage) ----
export type Walkout = {
  id: string
  staff: { id: string; fullName: string | null }
  workDate: string
  shiftName: string | null
  plannedStartAt: string | null
  plannedEndAt: string | null
  checkInAt: string
  leftAt: string | null
  workedMinutes: number
  earlyMinutes: number
  reason: string
  penalty: number | null // null = chưa đánh giá, 0 = không phạt
  note: string
  markedById?: string | null
  markedBy: string | null
  markedAt: string
  reviewedById?: string | null
  reviewedBy: string | null
  reviewedAt: string | null
  canEdit: boolean
}
export type WalkoutMonth = { month: string; lock: 'CLOSED' | 'DEADLINE' | null; pending: number; items: Walkout[] }
// Cho ra ca từ leftAt (bỏ trống = bây giờ); penalty null = cuối tháng đánh giá. 409 ALREADY_CLOSED / REQUEST_PENDING / PAYROLL_CLOSED, 403 OWN_ATTENDANCE / MANAGER_ATTENDANCE
export async function endForWalkout(id: string, body: { leftAt?: string; reason: string; penalty: number | null }) {
  return (await apiRequest<Attendance>(`/attendance/${id}/end`, { method: 'POST', body })).body.data
}
/** Sửa công trực tiếp. 409 STILL_WORKING / REQUEST_PENDING / OVERLAP / ATTENDANCE_CHANGED / PAYROLL_CLOSED / PAYROLL_DEADLINE, 403 OWN_ATTENDANCE / MANAGER_ATTENDANCE */
export type FixInput = { checkInAt: string; checkOutAt: string; reason: string; overtime: boolean }
export async function fixAttendance(id: string, body: FixInput) {
  return (await apiRequest<Attendance>(`/attendance/${id}/times`, { method: 'PUT', body })).body.data
}
/** Thêm lượt chấm công bị thiếu; có ca trong lịch trùng giờ thì tự gắn vào ca đó */
export async function addAttendance(body: FixInput & { userId: string }) {
  return (await apiRequest<Attendance>('/attendance/manual', { method: 'POST', body })).body.data
}
export async function getWalkouts(month?: string, signal?: AbortSignal) {
  return (await apiRequest<WalkoutMonth>(`/attendance/walkouts${toQuery({ month })}`, { signal })).body.data
}
export async function reviewWalkout(id: string, body: { penalty: number; note: string }) {
  return (await apiRequest<WalkoutMonth>(`/attendance/walkouts/${id}`, { method: 'PUT', body })).body.data
}
// Đánh dấu nhầm. 409 ALREADY_BACK (đã vào ca lại)
export async function undoWalkout(id: string) {
  return (await apiRequest<WalkoutMonth>(`/attendance/walkouts/${id}`, { method: 'DELETE' })).body.data
}

// ---- Duyệt giờ ca tới hết khách (shift.manage) ----
export type ClosingPerson = {
  attendanceId: string
  staff: { id: string; fullName: string | null }
  checkInAt: string
  pressedOutAt: string | null // null = chưa bấm / quên bấm tan ca
  working: boolean
  closeAt: string | null // giờ ra đã duyệt
  payFrom: string // giờ công tính từ lúc này
  lateMinutes: number
  excusedLateMinutes: number
  workedMinutes: number
  decided: 'WALKOUT' | 'FIXED' | null // đã xử lý riêng, không duyệt ở đây
  canEdit: boolean
}
export type ShiftClosing = {
  shiftId: string
  shiftName: string
  workDate: string
  startAt: string
  status: 'PENDING' | 'DONE'
  waiting: number // số lượt chưa duyệt
  closedById?: string | null
  closedBy: string | null
  working: number
  lock: 'CLOSED' | 'DEADLINE' | null
  people: ClosingPerson[]
}
export type ShiftClosings = { pending: number; items: ShiftClosing[] }
export async function getClosings(signal?: AbortSignal) {
  return (await apiRequest<ShiftClosings>('/attendance/closings', { signal })).body.data
}
// people = giờ ra được duyệt của từng người. 409 ATTENDANCE_CHANGED / OVERLAP / PAYROLL_CLOSED / PAYROLL_DEADLINE
export async function setClosing(shiftId: string, body: { people: { attendanceId: string; endAt: string }[] }) {
  return (await apiRequest<ShiftClosings>(`/attendance/closings/${shiftId}`, { method: 'PUT', body })).body.data
}

// ---- Phạt nhân viên (shift.manage), tự trừ vào lương tháng ----
export type Penalty = {
  id: string
  staff: { id: string; fullName: string | null }
  date: string
  amount: number
  reason: string
  createdById?: string | null
  editedById?: string | null
  cancelledById?: string | null
  createdBy: string | null
  createdAt: string
  editedBy: string | null
  editedAt: string | null
  cancelledBy: string | null
  cancelledAt: string | null
  canEdit: boolean
}
/** staff = những người mà người đang xem được phạt */
export type PenaltyMonth = { month: string; lock: 'CLOSED' | 'DEADLINE' | null; staff: { id: string; fullName: string | null }[]; items: Penalty[] }
export async function getPenalties(month?: string, signal?: AbortSignal) {
  return (await apiRequest<PenaltyMonth>(`/attendance/penalties${toQuery({ month })}`, { signal })).body.data
}
// 409 ALREADY_FINED (ngày đó đã bị phạt, gửi lại kèm confirm) / PAYROLL_CLOSED / PAYROLL_DEADLINE, 403 OWN_PENALTY / MANAGER_PENALTY
export async function createPenalty(body: { userId: string; date: string; amount: number; reason: string; confirm?: boolean }) {
  return (await apiRequest<PenaltyMonth>('/attendance/penalties', { method: 'POST', body })).body.data
}
export async function updatePenalty(id: string, body: { amount: number; reason: string }) {
  return (await apiRequest<PenaltyMonth>(`/attendance/penalties/${id}`, { method: 'PUT', body })).body.data
}
// Huỷ: thôi trừ lương, bản ghi vẫn giữ
export async function cancelPenalty(id: string) {
  return (await apiRequest<PenaltyMonth>(`/attendance/penalties/${id}`, { method: 'DELETE' })).body.data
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
