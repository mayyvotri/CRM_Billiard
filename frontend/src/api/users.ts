import { API_BASE, ApiError, apiRequest, freshAccessToken } from './client'

// M32 – Tài khoản nhân viên (docs-api/users.yaml). Mọi API cần quyền user.manage (Boss).

export type StaffTemplate = 'BOSS' | 'STAFF' | 'MANAGER'
export type StaffPresence = 'LOCKED' | 'ON_SHIFT' | 'ONLINE' | 'OFFLINE'
// Loại tài khoản nhân viên: COUNTER = tài khoản quầy (việc quầy), EMPLOYEE = nhân viên (chấm công, lịch làm việc)
export type StaffType = 'COUNTER' | 'EMPLOYEE'
export const STAFF_TYPE_LABEL: Record<StaffType, string> = { COUNTER: 'Tài khoản quầy', EMPLOYEE: 'Nhân viên' }

// components.schemas.StaffUser
export type StaffUser = {
  id: string
  employeeCode: string | null
  fullName: string
  email: string | null // nhân viên có thể không có email
  phone: string | null
  role: 'BOSS' | 'STAFF'
  template: StaffTemplate
  templateLabel: string
  position: string | null
  staffType: StaffType | null // null: tài khoản chủ quán
  attendanceDevice?: { label: string | null; boundAt: string | null } | null // máy chấm công đã gắn (null: chưa gắn)
  permissions: string[]
  extraPermissions: string[]
  revokedPermissions: string[]
  status: 'ACTIVE' | 'LOCKED' | 'INACTIVE' | 'PENDING_VERIFICATION'
  presence: StaffPresence
  lastLoginAt: string | null
  lastLogin: { ip: string | null; device: string | null } | null
  lockReason: string | null
  lockedAt: string | null
  mustChangePassword: boolean
  tempPasswordExpiresAt: string | null
  isSelf: boolean
  createdAt: string
}

// components.schemas.StaffSummary
export type StaffSummary = {
  total: number
  active: number
  locked: number
  onShift: number
  newThisMonth: number
  byTemplate: Record<StaffTemplate, number>
}

export type SecurityPolicy = { bossTwoFactorRequired: boolean }

export type ListUsersMeta = {
  page: number
  limit: number
  total: number
  summary: StaffSummary
  securityPolicy: SecurityPolicy
}

export type ListUsersQuery = {
  page?: number
  limit?: number
  q?: string
  template?: StaffTemplate
  status?: 'ACTIVE' | 'LOCKED'
  sort?: string
}

// components.schemas.PermissionCatalog
export type PermissionFlag = 'SENSITIVE' | 'NEEDS_BOSS' | 'BOSS_ONLY' | null
export type PermissionCatalog = {
  groups: { key: string; label: string; permissions: { key: string; label: string; flag: PermissionFlag; bossOnly: boolean }[] }[]
  templates: { key: StaffTemplate; label: string; role: 'BOSS' | 'STAFF'; permissions: string[] }[]
  bossExclusive: string[]
}

// components.schemas.CreateUserRequest
export type CreateUserRequest = {
  fullName: string
  phone: string // nhân viên đăng nhập bằng số này
  email?: string
  template: StaffTemplate
  position?: string
  staffType?: StaffType // không gửi → EMPLOYEE
  permissions?: string[]
}

export type UserSession = {
  id: string
  ip: string | null
  device: string | null
  userAgent: string | null
  createdAt: string
  expiresAt: string
  revokedAt: string | null
  active: boolean
}

const qs = (query: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

// GET /users/permission-catalog (getPermissionCatalog)
export async function getPermissionCatalog() {
  return (await apiRequest<PermissionCatalog>('/users/permission-catalog')).body.data
}

// GET /users (listUsers): meta.summary tính trên toàn bộ nhân sự, không theo bộ lọc
export async function listUsers(query: ListUsersQuery) {
  const { body } = await apiRequest<StaffUser[], ListUsersMeta>(`/users${qs(query)}`)
  return { items: body.data, meta: body.meta as ListUsersMeta }
}

// POST /users (createUser, UC-08): 201, tempPassword = mã OTP 6 số hiệu lực 10 phút, chỉ trả 1 lần (hiện mã QR)
// Lỗi: 400 VALIDATION_ERROR (field / forbidden), 409 DUPLICATE (field body.email | body.phone)
export async function createUser(input: CreateUserRequest) {
  const { body } = await apiRequest<{ user: StaffUser; tempPassword: string }, { credentialsSent: boolean }>('/users', {
    method: 'POST',
    body: input,
  })
  return { ...body.data, credentialsSent: body.meta?.credentialsSent ?? false }
}

// PATCH /users/:id (updateUser): sửa họ tên / SĐT / chức danh / loại tài khoản. 409 DUPLICATE nếu SĐT trùng.
// Đổi loại tài khoản → nhân viên bị đăng xuất mọi thiết bị (đăng nhập lại vào đúng dashboard)
export async function updateUser(id: string, input: { fullName?: string; phone?: string; position?: string | null; staffType?: StaffType }) {
  const { body } = await apiRequest<StaffUser, { changed: boolean }>(`/users/${id}`, { method: 'PATCH', body: input })
  return { user: body.data, changed: body.meta?.changed ?? true }
}

// PATCH /users/:id/permissions (updateUserPermissions): gửi danh sách quyền thực tế mong muốn
// 409 INVALID_STATE (BOSS_FULL_ACCESS), 400 VALIDATION_ERROR (forbidden = quyền CHỈ BOSS)
export async function updateUserPermissions(id: string, input: { permissions: string[]; template?: 'STAFF' | 'MANAGER' }) {
  const { body } = await apiRequest<StaffUser, { changed: boolean }>(`/users/${id}/permissions`, { method: 'PATCH', body: input })
  return { user: body.data, changed: body.meta?.changed ?? true }
}

// PATCH /users/:id/status (updateUserStatus, UC-09). Khóa bắt buộc reason.
// 200 + changed=false: đã ở trạng thái đích. 409 SELF_LOCK | CONCURRENT_UPDATE
export async function updateUserStatus(id: string, input: { status: 'ACTIVE' | 'LOCKED'; reason?: string }) {
  const { body } = await apiRequest<StaffUser, { changed: boolean; revokedSessions: number; heldShifts?: number; restoredShifts?: number; lostShifts?: number }>(`/users/${id}/status`, {
    method: 'PATCH',
    body: input,
  })
  return { user: body.data, changed: body.meta?.changed ?? true, revokedSessions: body.meta?.revokedSessions ?? 0, heldShifts: body.meta?.heldShifts ?? 0, restoredShifts: body.meta?.restoredShifts ?? 0, lostShifts: body.meta?.lostShifts ?? 0 }
}

// POST /users/:id/reset-password (resetUserPassword): trả 1 lần. Nhân viên: mã OTP 6 số, 10 phút; chủ quán: mật khẩu tạm 24h.
// 409 INVALID_STATE (ACCOUNT_LOCKED | SELF_RESET | NO_PHONE)
export async function resetUserPassword(id: string) {
  const { body } = await apiRequest<{ user: StaffUser; tempPassword: string }, { credentialsSent: boolean; revokedSessions: number }>(
    `/users/${id}/reset-password`,
    { method: 'POST', body: {} },
  )
  return { ...body.data, credentialsSent: body.meta?.credentialsSent ?? false }
}

// GET /users/:id/sessions (listUserSessions): nhật ký truy cập
export async function listUserSessions(id: string) {
  return (await apiRequest<UserSession[]>(`/users/${id}/sessions`)).body.data
}

// GET /users/security-policy (getSecurityPolicy)
export async function getSecurityPolicy(signal?: AbortSignal) {
  return (await apiRequest<SecurityPolicy>('/users/security-policy', { signal })).body.data
}

// POST /users/:id/sessions/:sessionId/revoke · /users/:id/sessions/revoke-all: đăng xuất từ xa
export async function revokeUserSession(id: string, sessionId?: string) {
  const path = sessionId ? `/users/${id}/sessions/${sessionId}/revoke` : `/users/${id}/sessions/revoke-all`
  return (await apiRequest<{ revokedSessions: number }>(path, { method: 'POST' })).body.data
}

// PATCH /users/security-policy (updateSecurityPolicy)
export async function updateSecurityPolicy(input: SecurityPolicy) {
  return (await apiRequest<SecurityPolicy, { changed: boolean }>('/users/security-policy', { method: 'PATCH', body: input })).body.data
}

// GET /users/export (exportUsers): file xlsx → trả Blob + tên file
export async function exportUsers(query: Omit<ListUsersQuery, 'page' | 'limit'>) {
  const token = await freshAccessToken()
  let res: Response
  try {
    res = await fetch(`${API_BASE}/users/export${qs(query)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new ApiError(res.status, json?.error ?? { code: 'INTERNAL_ERROR', message: 'Xuất file thất bại' }, res.headers.get('X-Request-Id'))
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'nhan-vien.xlsx'
  return { blob: await res.blob(), filename: name }
}
