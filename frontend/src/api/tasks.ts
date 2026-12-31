import { apiRequest } from './client'

// Nhiệm vụ của nhân viên (28/12/2026) – docs-api/tasks.yaml. Thưởng = VND cho mỗi người làm.
export type TaskRepeat = 'MANUAL' | 'DAILY' | 'WEEKLY' | 'ONCE'
export type TakerStatus = 'TAKEN' | 'REPORTED' | 'APPROVED' | 'EXCUSE'
export type Taker = { id: string; fullName: string | null; status: TakerStatus; assigned: boolean; auto: boolean; percent: number | null; amount: number | null; excuseReason: string | null; reportedAt: string | null; note: string | null; mine: boolean }
/** Người nhận việc bắt buộc mà hết ca chưa làm (MISSED), hoặc quản lý đồng ý bỏ qua (EXCUSED) */
export type TaskMiss = { id: string; fullName: string | null; state: 'MISSED' | 'EXCUSED'; shiftName: string | null; shiftDate: string; reason: string | null; mine: boolean }
type Named = { id: string; name: string }
export type TaskShift = { id: string; name: string; date: string; startAt: string; endAt: string | null }
export type TaskItem = {
  id: string
  name: string
  description: string | null
  repeat: TaskRepeat
  reward: number
  needed: number
  left: number
  staffed: boolean // đủ người để báo xong
  mandatory: boolean
  overdueFrom: string | null // tự nguyện từ ngày này, quá hạn trên bảng chưa đủ người nên thành bắt buộc
  becomesMandatoryOn: string | null
  fromDate: string
  toDate: string | null
  status: 'OPEN' | 'DONE' | 'MISSED' | 'CANCELLED'
  shift: { id: string; name: string; date: string } | null // ca của người nhận đầu tiên, người sau phải cùng ca
  takers: Taker[]
  misses: TaskMiss[]
  position: Named | null // riêng 1 khu vực; null = chung
  onlyShift: Named | null // chỉ làm trong ca này
  planned?: boolean // quản lý xếp trên lịch tuần
  turned?: boolean // vốn là việc thưởng, quá hạn trên bảng nên thành bắt buộc
  closedAt: string | null
}
/** Lịch tuần: mỗi việc nằm ở 1 ô (ngày + ca mẫu; null chỉ khi quán chưa có ca nào) */
export type TaskSlot = { date: string; shiftTemplateId: string | null }
/** Giao việc: ô + nhân viên trong lịch làm của ca đó */
export type TaskPlace = { date: string; shiftTemplateId: string; userIds: string[] }
export type ListedTask = TaskItem & { templateId: string }
/** Được giao mà hết ca chưa làm, không tính chỉ tiêu: absent = không vào ca, còn lại = thiếu người làm cùng */
export type TaskDropped = { id: string; fullName: string | null; shiftName: string | null; shiftDate: string; absent: boolean }
export type WeekTask = TaskItem & { templateId: string; place: TaskSlot; dropped?: TaskDropped[]; preview?: boolean; nobody?: boolean } // preview: việc mặc định của ngày chưa tới, chỉ xem trước · nobody: chưa có người thực hiện
/** Người làm 1 ca của 1 ngày; ca trống thì không có dòng */
export type TaskRoster = { date: string; shiftTemplateId: string; staff: { id: string; fullName: string | null; positionIds: string[] }[] }
export type TaskWeek = { weekStart: string; today: string; lastDate: string; shifts: { id: string; name: string; startTime: string; endTime: string | null }[]; roster: TaskRoster[]; tasks: WeekTask[]; unassigned: ListedTask[]; board: ListedTask[] } // unassigned: việc thưởng quá hạn chờ giao · board: việc thưởng đang trên bảng
/** myShifts: các ca của tôi dùng để nhận việc này được */
export type MyTask = TaskItem & { myShifts: TaskShift[] }
export type MyTasks = { mine: MyTask[]; mandatory: MyTask[]; available: MyTask[]; done: TaskItem[]; bonus: { month: string; amount: number; pending: number }; stats: TaskStat; rules: { maxPerDay: number; reportGraceHours: number } }
/** rate: % hoàn thành trung bình của việc bắt buộc (chưa làm = 0%, được bỏ qua thì không tính); extra: việc tự nguyện đã làm */
export type TaskStat = { done: number; missed: number; excused: number; rate: number | null; extra: number }
/** 1 kết quả trong ngày; userId null = việc bắt buộc hết hạn mà chưa xong (date = hạn) */
export type TaskResult = { taskId: string; userId: string | null; date: string; name: string; shiftName: string | null; mandatory: boolean; state: 'DONE' | 'MISSED' | 'EXCUSED'; percent: number | null }
export type TaskStats = { month: string; rows: (TaskStat & { id: string; fullName: string | null; bonus: number })[]; shifts: { name: string; done: number; missed: number; excused: number }[]; nobody: number; items: TaskResult[] }
export type TaskTemplateInput = { name: string; description: string | null; mandatory: boolean; repeat: TaskRepeat; date: string | null; reward: number; needed: number; positionId: string | null; shiftTemplateId: string | null; shiftTemplateIds: string[] } // shiftTemplateIds: các ca của nhiệm vụ mặc định, rỗng = mọi ca
/** Nhiệm vụ quản lý giao: TODO chưa giao / lần trước chưa xong, DOING đang giao, DONE đã xong; null = loại khác */
export type TaskProgress = { state: 'TODO' | 'DOING' | 'DONE'; date: string | null }
export type TaskTemplate = TaskTemplateInput & { id: string; progress?: TaskProgress | null; positionName: string | null; shiftTemplateName: string | null }
export type TaskSettings = { maxPerDay: number; excludedIds: string[]; boardDays: number }
export type TaskBoard = { open: TaskItem[]; closed: TaskItem[]; templates: TaskTemplate[]; settings: TaskSettings; staff: { id: string; fullName: string | null }[]; positions: Named[]; shiftTemplates: Named[]; unassigned?: number; rules: { mandatoryAfterDays: number } } // unassigned: số nhiệm vụ cần quản lý giao
export type Candidates = (TaskShift & { staff: { id: string; fullName: string | null }[] })[]

const call = async <T>(path: string, method?: 'POST' | 'PUT' | 'DELETE', body?: unknown) => (await apiRequest<T>(`/tasks${path}`, { method, body })).body.data

// Nhân viên
export const getMyTasks = async (signal?: AbortSignal) => (await apiRequest<MyTasks>('/tasks/me', { signal })).body.data
export const takeTask = (id: string, shiftId: string) => call<MyTasks>(`/${id}/take`, 'POST', { shiftId })
export const returnTask = (id: string) => call<MyTasks>(`/${id}/return`, 'POST')
export const reportTask = (id: string) => call<MyTasks>(`/${id}/report`, 'POST')
export const excuseTask = (id: string, reason: string) => call<MyTasks>(`/${id}/excuse`, 'POST', { reason })
// Quản lý / chủ quán (shift.manage)
export const getTaskBoard = async (signal?: AbortSignal) => (await apiRequest<TaskBoard>('/tasks/board', { signal })).body.data
export const getTaskWeek = async (week?: string, signal?: AbortSignal) => (await apiRequest<TaskWeek>(`/tasks/week${week ? `?week=${week}` : ''}`, { signal })).body.data
export const postTaskToBoard = (templateId: string) => call<TaskWeek>(`/board/${templateId}`, 'POST')
export const planTask = (templateId: string, slot: TaskPlace) => call<TaskWeek>('/plan', 'POST', { templateId, ...slot })
export const movePlannedTask = (id: string, slot: TaskPlace) => call<TaskWeek>(`/${id}/plan`, 'PUT', slot)
export const removeFromWeek = (id: string) => call<TaskWeek>(`/${id}/plan`, 'DELETE')
export const createTaskTemplate = (body: TaskTemplateInput) => call<TaskBoard>('/templates', 'POST', body)
export const updateTaskTemplate = (id: string, body: TaskTemplateInput) => call<TaskBoard>(`/templates/${id}`, 'PUT', body)
export const archiveTaskTemplate = (id: string) => call<TaskBoard>(`/templates/${id}`, 'DELETE')
export const getTaskCandidates = async (id: string, signal?: AbortSignal) => (await apiRequest<Candidates>(`/tasks/${id}/candidates`, { signal })).body.data
export const assignTask = (id: string, userId: string, shiftId: string) => call<TaskBoard>(`/${id}/assign`, 'POST', { userId, shiftId })
export const unassignTask = (id: string, userId: string) => call<TaskBoard>(`/${id}/takers/${userId}`, 'DELETE')
export const approveTask = (id: string, userId: string, percent: number, note?: string) => call<TaskBoard>(`/${id}/takers/${userId}/approve`, 'POST', { percent, note: note || null })
export const approveExcuse = (id: string, userId: string) => call<TaskBoard>(`/${id}/takers/${userId}/excuse/approve`, 'POST')
export const rejectExcuse = (id: string, userId: string, note: string) => call<TaskBoard>(`/${id}/takers/${userId}/excuse/reject`, 'POST', { note })
export const saveTaskSettings = (body: TaskSettings) => call<TaskBoard>('/settings', 'PUT', body)
export const getTaskStats = async (month?: string, signal?: AbortSignal) => (await apiRequest<TaskStats>(`/tasks/stats${month ? `?month=${month}` : ''}`, { signal })).body.data
export const rejectTask = (id: string, userId: string, note: string) => call<TaskBoard>(`/${id}/takers/${userId}/reject`, 'POST', { note })
