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

// ---- Đợt 3: nhân viên đăng ký lịch tuần này khi quản lý mở (tài khoản Nhân viên) ----
// NOT_OPEN: quản lý chưa mở · OPEN: đang mở · CLOSED: quản lý đã khoá lại
export type SignupStatus = 'NOT_OPEN' | 'OPEN' | 'CLOSED'
// changeLeftMs: còn bao lâu người tự đăng ký được huỷ (null = đã giữ nguyên / quản lý xếp); changeUntil = mốc đó theo đồng hồ máy này
export type SignupPerson = { id: string; fullName: string | null; mine: boolean; source?: 'SIGNUP' | 'MANAGER'; changeLeftMs?: number | null; changeUntil?: number }
export type SignupSlot = { positionId: string; positionName: string; count: number; left: number; taken: SignupPerson[] }
export type SignupShift = { id: string; templateId?: string; name: string; startAt: string; endAt: string | null; untilClose: boolean; started?: boolean; myPositionId: string | null; myRequestPositionId?: string | null; slots: SignupSlot[] } // myRequestPositionId: xin làm ca thứ 2 trong ngày, chờ duyệt
// Ca mẫu đang dùng: vẽ sẵn khung bảng khi chưa có chỗ nào
export type RosterRow = { id: string; name: string; startTime: string; endTime: string | null }
export type SignupWeek = {
  templates?: RosterRow[]
  weekStart: string
  weekEnd: string
  status: SignupStatus
  weeks?: { weekStart: string; weekEnd: string; status: SignupStatus }[] // tuần này + tuần sau, để chuyển tuần
  days: { date: string; weekday: number; shifts: SignupShift[] }[]
  vacancies?: (SignupShift & { date: string })[] // chỗ trống do khoá tài khoản nhân viên, nhận được cả khi chưa mở / đã khoá đăng ký
  areaTasks?: { id: string; name: string; reward: number; date: string; shiftTemplateId: string; positionIds: string[] }[] // việc mặc định của ca, đứng khu đó thì tự có; positionIds rỗng = mọi người trong ca
  mine: { count: number; minutes: number; untilCloseCount: number }
  summary?: { slots: number; filled: number; missing: number }
  published?: boolean
}
// Đổi "còn X ms" thành mốc giờ của máy này ngay khi nhận (đồng hồ điện thoại sai vẫn đếm đúng)
function stamp<T extends { days: { shifts: { slots: SignupSlot[] }[] }[] }>(week: T): T {
  const now = Date.now()
  for (const d of week.days) for (const s of d.shifts) for (const sl of s.slots) for (const t of sl.taken) t.changeUntil = t.changeLeftMs ? now + t.changeLeftMs : undefined
  return week
}
// weekStart: tuần này hoặc tuần sau; bỏ trống = máy chủ chọn tuần đang mở
export async function getSignup(weekStart?: string, signal?: AbortSignal) {
  return stamp((await apiRequest<SignupWeek>(`/roster/signup${weekStart ? `?weekStart=${weekStart}` : ''}`, { signal })).body.data)
}
// 409 SIGNUP_NOT_OPEN / SIGNUP_CLOSED / ALREADY_SIGNED / SLOT_FULL / SHIFT_OVERLAP / DOUBLE_SHIFT (đã có ca trong ngày) / DOUBLE_PENDING
// double: gửi quản lý duyệt làm ca thứ 2 trong ngày (chưa có lịch cho tới khi duyệt)
export async function signUpShift(shiftId: string, positionId: string, double?: { reason?: string }) {
  return stamp((await apiRequest<SignupWeek>('/roster/signup', { method: 'POST', body: { shiftId, positionId, ...(double && { requestDouble: true, ...double }) } })).body.data)
}
// Trong 10 phút kể từ lúc đăng ký (yêu cầu ca thứ 2 chưa duyệt: rút lại lúc nào cũng được). 409 CHANGE_LOCKED
export async function cancelShiftSignup(shiftId: string) {
  return stamp((await apiRequest<SignupWeek>(`/roster/signup/${shiftId}`, { method: 'DELETE' })).body.data)
}

// ---- Đợt 4: quản lý xếp lịch tuần (shift.manage) ----
export type WeekShift = Omit<SignupShift, 'myPositionId' | 'myRequestPositionId'> & { started: boolean }
export type WeekBoard = {
  templates?: RosterRow[]
  weekStart: string
  weekEnd: string
  signupStatus: SignupStatus | 'PAST' | 'UPCOMING' // PAST: tuần đã qua · UPCOMING: sau tuần sau
  planned?: boolean // tuần này + tuần sau: ca tự tạo từ ca mẫu, xếp người được
  canSetSignup?: boolean // tuần này + tuần sau: mở / khoá đăng ký được
  published: { at: string; byId?: string | null; by: string | null; count: number } | null
  summary: { slots: number; filled: number; missing: number }
  days: { date: string; weekday: number; shifts: WeekShift[] }[]
  notified?: number
}
export async function getWeekBoard(weekStart?: string, signal?: AbortSignal) {
  return stamp((await apiRequest<WeekBoard>(`/roster/week${weekStart ? `?weekStart=${weekStart}` : ''}`, { signal })).body.data)
}
// 409 SLOT_FULL / ALREADY_SIGNED / SHIFT_OVERLAP / SHIFT_STARTED / DOUBLE_SHIFT (cần allowDouble); 400 STAFF_NOT_FOUND; 403 tự xếp ca thứ 2 cho mình
export async function assignRosterStaff(shiftId: string, userId: string, positionId: string, allowDouble = false) {
  return stamp((await apiRequest<WeekBoard>(`/roster/week/shifts/${shiftId}/staff`, { method: 'POST', body: { userId, positionId, ...(allowDouble && { allowDouble }) } })).body.data)
}
export async function unassignRosterStaff(shiftId: string, userId: string) {
  return stamp((await apiRequest<WeekBoard>(`/roster/week/shifts/${shiftId}/staff/${userId}`, { method: 'DELETE' })).body.data)
}
// Mở / khoá đăng ký lịch tuần này; mở thì báo mọi nhân viên. 409 NOT_THIS_WEEK / EMPTY_WEEK (không còn ca nào chưa bắt đầu)
export async function setSignupOpen(weekStart: string, open: boolean) {
  return stamp((await apiRequest<WeekBoard>('/roster/week/signup', { method: 'PUT', body: { weekStart, open } })).body.data)
}
// 409 EMPTY_WEEK / WEEK_PASSED
export async function publishRosterWeek(weekStart: string) {
  return stamp((await apiRequest<WeekBoard>('/roster/week/publish', { method: 'POST', body: { weekStart } })).body.data)
}

// ---- Duyệt làm 2 ca trong 1 ngày (27/12/2026, shift.manage) ----
export type DoubleRequest = {
  user: SwapPerson
  shift: SwapShift // ca thứ 2 xin làm
  sameDay: SwapShift[] // ca đã có trong ngày đó
  left: number // số chỗ còn trống ở vị trí xin làm
  reason: string | null
  createdAt: string
  mine: boolean // yêu cầu của chính mình: không tự duyệt
}
export async function getDoubleRequests(signal?: AbortSignal) {
  return (await apiRequest<DoubleRequest[]>('/roster/double-shifts', { signal })).body.data
}
// 409 SLOT_FULL / SHIFT_OVERLAP / ALREADY_REVIEWED / SHIFT_STARTED; 403 tự duyệt
const doublePost = async (r: DoubleRequest, action: 'approve' | 'reject', body?: unknown) =>
  (await apiRequest<DoubleRequest[]>(`/roster/double-shifts/${r.shift.id}/${r.user.id}/${action}`, { method: 'POST', body })).body.data
export const approveDouble = (r: DoubleRequest) => doublePost(r, 'approve')
export const rejectDouble = (r: DoubleRequest, note: string) => doublePost(r, 'reject', { note })

// ---- Đổi ca giữa 2 nhân viên (26/12/2026): 2 bên đồng ý + quản lý duyệt trước giờ vào ca 9 tiếng, lịch mới đổi ----
export type SwapStatus = 'WAITING_TARGET' | 'WAITING_MANAGER' | 'APPROVED' | 'DECLINED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED'
export type SwapShift = { id: string; name: string; startAt: string; endAt: string | null; positionName: string | null }
export type SwapPerson = { id: string; fullName: string | null }
export type ShiftSwap = {
  id: string
  status: SwapStatus
  reason: string | null
  reviewNote: string | null
  createdAt: string
  deadlineAt: string // quản lý phải duyệt trước giờ này
  requester: SwapPerson
  target: SwapPerson
  requesterShift: SwapShift // ca của người gửi
  targetShift: SwapShift | null // null = nhường ca (người kia làm thay, không đưa lại ca nào)
  myRole: 'REQUESTER' | 'TARGET' | null
  needsManager?: boolean // đang chờ: người kia đồng ý rồi còn phải chờ quản lý duyệt (lịch tuần đã chốt, hoặc thành 2 ca trong ngày)
  doubles?: { user: SwapPerson; date: string }[] // (danh sách chờ duyệt) đổi xong ai sẽ làm 2 ca trong ngày nào
}
/** left: số lượt đổi / nhường còn lại trong tuần đã chốt lịch; null = tuần chưa chốt, đổi tự do */
export type SwapMine = SwapShift & { waiting: boolean; left?: number | null }
export type SwapOptions = { perWeek?: number; mine: SwapMine[]; candidates: { user: SwapPerson; shift: SwapShift; needsManager?: boolean }[]; receivers: { user: SwapPerson; sameDay: boolean }[] } // receivers: người nhường được, sameDay = đã có ca khác hôm đó
const swapPost = async (path: string, body?: unknown) => (await apiRequest<ShiftSwap[]>(`/roster/swaps${path}`, { method: 'POST', body })).body.data

export async function getMySwaps(signal?: AbortSignal) {
  return (await apiRequest<ShiftSwap[]>('/roster/swaps', { signal })).body.data
}
export async function getSwapOptions(shiftId?: string, signal?: AbortSignal) {
  return (await apiRequest<SwapOptions>(`/roster/swaps/options${shiftId ? `?shiftId=${shiftId}` : ''}`, { signal })).body.data
}
// 409 SWAP_TOO_LATE / SWAP_PENDING / SHIFT_OVERLAP / SWAP_STALE
export const createSwap = (input: { shiftId: string; targetUserId: string; targetShiftId?: string; reason?: string }) => swapPost('', input)
export const acceptSwap = (id: string) => swapPost(`/${id}/accept`)
export const declineSwap = (id: string) => swapPost(`/${id}/decline`)
export const cancelSwap = (id: string) => swapPost(`/${id}/cancel`)
// Quản lý / chủ quán. 409 SWAP_EXPIRED / SWAP_STALE / SHIFT_OVERLAP / ALREADY_REVIEWED; 403 nếu có tên trong lượt đổi
export async function getSwapReviews(signal?: AbortSignal) {
  return (await apiRequest<ShiftSwap[]>('/roster/swaps/review', { signal })).body.data
}
export const approveSwap = (id: string) => swapPost(`/${id}/approve`, {})
export const rejectSwap = (id: string, note: string) => swapPost(`/${id}/reject`, { note })

// ---- Xin đến trễ (28/12/2026): tối đa 2 tiếng có phép ngay, hơn thì chờ duyệt; quản lý xếp người ca trước ở lại ----
export type LateStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED'
export type LateRequest = {
  id: string
  status: LateStatus
  user: SwapPerson
  shift: SwapShift
  arriveAt: string // giờ xin đến
  lateMinutes: number
  urgent: boolean // báo gấp: gửi khi còn dưới 6 tiếng
  reason: string
  cover: SwapPerson | null // người ở lại hỗ trợ
  escalated: boolean // ca trước không xếp được → đã báo quản lý khác + chủ quán
  escalateNote: string | null
  settled: boolean // quản lý tự sắp xếp, không cần ai ở lại
  settleNote: string | null
  reviewNote: string | null
  arrivedAt: string | null
  createdAt: string
  mine: boolean
}
export type MyLate = {
  shifts: SwapShift[] // ca còn xin trễ được
  items: LateRequest[]
  support: LateRequest[] // các lần tôi được nhờ ở lại, người đó chưa đến
  rules: { noticeHours: number; maxMinutes: number }
}
export type LateCandidate = { user: SwapPerson; shift: SwapShift; samePosition: boolean }
export type LateReviewItem = LateRequest & { candidates: LateCandidate[] }

export async function getMyLate(signal?: AbortSignal) {
  return (await apiRequest<MyLate>('/roster/late', { signal })).body.data
}
// 409 SHIFT_STARTED / LATE_EXISTS / ALREADY_CHECKED_IN; 400 BAD_ARRIVE_TIME
export async function createLate(input: { shiftId: string; arriveAt: string; reason: string }) {
  return (await apiRequest<MyLate>('/roster/late', { method: 'POST', body: input })).body.data
}
// 409 LATE_CLOSED (ca đã bắt đầu / đã xử lý)
export async function cancelLate(id: string) {
  return (await apiRequest<MyLate>(`/roster/late/${id}/cancel`, { method: 'POST' })).body.data
}
// Quản lý / chủ quán. 403 nếu là đơn của mình; 409 ALREADY_REVIEWED / COVER_NOT_AVAILABLE / ALREADY_ESCALATED
export async function getLateReviews(signal?: AbortSignal) {
  return (await apiRequest<LateReviewItem[]>('/roster/late/review', { signal })).body.data
}
const latePost = async (id: string, action: string, body: unknown = {}) => (await apiRequest<LateReviewItem[]>(`/roster/late/${id}/${action}`, { method: 'POST', body })).body.data
export const approveLate = (id: string) => latePost(id, 'approve')
export const rejectLate = (id: string, note: string) => latePost(id, 'reject', { note })
export const assignLateCover = (id: string, c: LateCandidate) => latePost(id, 'cover', { userId: c.user.id, shiftId: c.shift.id })
export const escalateLate = (id: string, note?: string) => latePost(id, 'escalate', note ? { note } : {})
export const settleLate = (id: string, note?: string) => latePost(id, 'settle', note ? { note } : {})
