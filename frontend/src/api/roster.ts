import { apiRequest } from './client'

// docs-api/roster.yaml – lịch tuần, Đợt 2: thiết lập ca mẫu, vị trí, định biên (quyền shift.manage: chủ quán, quản lý).
// Mọi thao tác ghi trả lại toàn bộ thiết lập.

export type WorkPosition = { id: string; name: string; sortOrder: number }
export type StaffingRow = { weekday: number; positionId: string; count: number } // weekday 1 = thứ 2 … 7 = chủ nhật
export type ShiftTemplate = {
  id: string
  name: string
  startTime: string // HH:mm giờ VN
  endTime: string | null // null = tới hết khách
  untilClose: boolean
  overnight: boolean
  durationMinutes: number | null
  staffing: StaffingRow[]
}
export type RosterSetup = { positions: WorkPosition[]; templates: ShiftTemplate[]; limits: { positions: number; templates: number } }
export type TemplateInput = { name: string; startTime: string; endTime: string | null }

const send = async (path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: unknown) =>
  (await apiRequest<RosterSetup>(path, { method, body })).body.data

export async function getRosterSetup(signal?: AbortSignal) {
  return (await apiRequest<RosterSetup>('/roster/setup', { signal })).body.data
}
// 409 POSITION_EXISTS / POSITION_LIMIT
export const createPosition = (name: string) => send('/roster/positions', 'POST', { name })
export const renamePosition = (id: string, name: string) => send(`/roster/positions/${id}`, 'PATCH', { name })
export const archivePosition = (id: string) => send(`/roster/positions/${id}`, 'DELETE')
// 409 TEMPLATE_EXISTS / TEMPLATE_LIMIT; 400 SAME_TIME
export const createTemplate = (input: TemplateInput) => send('/roster/templates', 'POST', input)
export const updateTemplate = (id: string, input: Partial<TemplateInput>) => send(`/roster/templates/${id}`, 'PATCH', input)
export const archiveTemplate = (id: string) => send(`/roster/templates/${id}`, 'DELETE')
// 400 DUPLICATE_ROW / POSITION_NOT_FOUND
export const setStaffing = (id: string, staffing: StaffingRow[]) => send(`/roster/templates/${id}/staffing`, 'PUT', { staffing })

// ---- Đợt 3: thứ 7 nhân viên đăng ký lịch tuần sau (tài khoản Nhân viên) ----
export type SignupStatus = 'NOT_OPEN' | 'OPEN' | 'CLOSED'
export type SignupSlot = { positionId: string; positionName: string; count: number; left: number; taken: { id: string; fullName: string | null; mine: boolean; source?: 'SIGNUP' | 'MANAGER' }[] }
export type SignupShift = { id: string; name: string; startAt: string; endAt: string | null; untilClose: boolean; myPositionId: string | null; slots: SignupSlot[] }
export type SignupWeek = {
  weekStart: string
  weekEnd: string
  opensAt: string
  closesAt: string
  status: SignupStatus
  days: { date: string; weekday: number; shifts: SignupShift[] }[]
  mine: { count: number; minutes: number; untilCloseCount: number }
  summary?: { slots: number; filled: number; missing: number }
  published?: boolean
}
export async function getSignup(signal?: AbortSignal) {
  return (await apiRequest<SignupWeek>('/roster/signup', { signal })).body.data
}
// 409 SIGNUP_NOT_OPEN / SIGNUP_CLOSED / ALREADY_SIGNED / SLOT_FULL / SHIFT_OVERLAP
export async function signUpShift(shiftId: string, positionId: string) {
  return (await apiRequest<SignupWeek>('/roster/signup', { method: 'POST', body: { shiftId, positionId } })).body.data
}
export async function cancelShiftSignup(shiftId: string) {
  return (await apiRequest<SignupWeek>(`/roster/signup/${shiftId}`, { method: 'DELETE' })).body.data
}

// ---- Đợt 4: quản lý xếp lịch tuần (shift.manage) ----
export type WeekShift = Omit<SignupShift, 'myPositionId'> & { started: boolean }
export type WeekBoard = {
  weekStart: string
  weekEnd: string
  signupStatus: SignupStatus | 'STARTED'
  opensAt: string
  published: { at: string; by: string | null; count: number } | null
  summary: { slots: number; filled: number; missing: number }
  days: { date: string; weekday: number; shifts: WeekShift[] }[]
  notified?: number
}
export async function getWeekBoard(weekStart?: string, signal?: AbortSignal) {
  return (await apiRequest<WeekBoard>(`/roster/week${weekStart ? `?weekStart=${weekStart}` : ''}`, { signal })).body.data
}
// 409 SLOT_FULL / ALREADY_SIGNED / SHIFT_OVERLAP / SHIFT_STARTED; 400 STAFF_NOT_FOUND
export async function assignRosterStaff(shiftId: string, userId: string, positionId: string) {
  return (await apiRequest<WeekBoard>(`/roster/week/shifts/${shiftId}/staff`, { method: 'POST', body: { userId, positionId } })).body.data
}
export async function unassignRosterStaff(shiftId: string, userId: string) {
  return (await apiRequest<WeekBoard>(`/roster/week/shifts/${shiftId}/staff/${userId}`, { method: 'DELETE' })).body.data
}
// 409 EMPTY_WEEK / WEEK_PASSED
export async function publishRosterWeek(weekStart: string) {
  return (await apiRequest<WeekBoard>('/roster/week/publish', { method: 'POST', body: { weekStart } })).body.data
}
