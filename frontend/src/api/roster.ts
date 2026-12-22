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
