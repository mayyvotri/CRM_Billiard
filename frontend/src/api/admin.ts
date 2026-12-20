import { apiRequest } from './client'
import type { Store } from './stores'

// docs-api/admin.yaml + stores.yaml (overview): màn quản trị hệ thống (ADMIN), chỉ số liệu tổng hợp.

export type MonthTotals = { revenue: number; invoices: number; newCustomers: number }
export type MonthlyStat = MonthTotals & { month: string; pointsEarned: number; pointsRedeemed: number }

export type AdminDashboard = {
  stores: { total: number; active: number; locked: number }
  totals: { customers: number; staff: number; owners: number }
  openAlerts: number // cảnh báo bất thường đang mở
  thisMonth: MonthTotals
  lastMonth: MonthTotals
  monthly: MonthlyStat[]
  storeRanking: { id: string; code: string; name: string; status: 'ACTIVE' | 'LOCKED'; revenueThisMonth: number; invoicesThisMonth: number; customers: number }[]
}

export type AuditLogEntry = {
  id: string
  action: string
  entityType: string
  entityId: string | null
  entityLabel: string | null
  actor: { id: string; fullName: string; role: string } | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  reason: string | null
  createdAt: string
}
export type AuditLogMeta = { page: number; limit: number; total: number; actions: string[] }

export type StoreOverview = { store: Store; monthly: MonthlyStat[]; history: AuditLogEntry[] }

// GET /admin/dashboard
export async function getAdminDashboard(signal?: AbortSignal) {
  return (await apiRequest<AdminDashboard>('/admin/dashboard', { signal })).body.data
}

// GET /admin/audit-logs
export async function listAuditLogs(query: { page?: number; limit?: number; action?: string; from?: string; to?: string }, signal?: AbortSignal) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') qs.set(k, String(v))
  const { body } = await apiRequest<AuditLogEntry[], AuditLogMeta>(`/admin/audit-logs${qs.size ? `?${qs}` : ''}`, { signal })
  return { items: body.data, meta: body.meta as AuditLogMeta }
}

// GET /stores/:id/overview
export async function getStoreOverview(id: string, months = 6, signal?: AbortSignal) {
  return (await apiRequest<StoreOverview>(`/stores/${id}/overview?months=${months}`, { signal })).body.data
}

// ---- Cảnh báo bất thường (F1) ----
export type AlertType = 'POINTS_SPIKE' | 'MANUAL_ADJUSTMENTS' | 'REFUND_RATE' | 'LOGIN_LOCKOUT'
export type AnomalyAlert = {
  id: string
  type: AlertType
  label: string
  status: 'OPEN' | 'RESOLVED'
  store: { id: string; code: string; name: string } | null
  message: string
  metrics: Record<string, number>
  firstDetectedAt: string
  lastDetectedAt: string
  resolvedAt: string | null
  resolvedBy: { id: string; fullName: string } | null
  note: string | null
}
export type AlertSettings = {
  pointsSpikeMultiplier: number
  pointsSpikeMinPoints: number
  adjustmentsMaxCount: number
  adjustmentsMaxPoints: number
  refundRateMaxPercent: number
  loginLockoutEnabled: boolean
  updatedAt?: string | null
}

// GET /admin/alerts
export async function listAlerts(query: { status: 'OPEN' | 'RESOLVED'; page?: number; limit?: number }, signal?: AbortSignal) {
  const qs = new URLSearchParams({ status: query.status, page: String(query.page ?? 1), limit: String(query.limit ?? 20) })
  const { body } = await apiRequest<AnomalyAlert[], { page: number; limit: number; total: number; openCount: number }>(`/admin/alerts?${qs}`, { signal })
  return { items: body.data, meta: body.meta! }
}
// POST /admin/alerts/:id/resolve
export async function resolveAlert(id: string, note?: string) {
  return (await apiRequest<AnomalyAlert>(`/admin/alerts/${id}/resolve`, { method: 'POST', body: note ? { note } : {} })).body.data
}
// POST /admin/alerts/scan
export async function scanAlerts() {
  return (await apiRequest<{ scanned: number; created: number; updated: number }>('/admin/alerts/scan', { method: 'POST' })).body.data
}
// GET / PUT /admin/alert-settings
export async function getAlertSettings(signal?: AbortSignal) {
  return (await apiRequest<AlertSettings>('/admin/alert-settings', { signal })).body.data
}
export async function updateAlertSettings(input: Omit<AlertSettings, 'updatedAt'>) {
  const { body } = await apiRequest<AlertSettings, { changed: boolean }>('/admin/alert-settings', { method: 'PUT', body: input })
  return { settings: body.data, changed: body.meta?.changed ?? true }
}

// '2026-12' → 'T12/2026'
export const monthLabel = (m: string) => `T${Number(m.slice(5))}/${m.slice(0, 4)}`

// Nhãn tiếng Việt cho action trong nhật ký
export const ACTION_LABEL: Record<string, string> = {
  STORE_CREATE: 'Mở quán',
  STORE_UPDATE: 'Sửa thông tin quán',
  STORE_LOCK: 'Khoá quán',
  STORE_UNLOCK: 'Mở khoá quán',
  STORE_OWNER_CHANGE: 'Đổi chủ quán',
  USER_PROFILE_UPDATE: 'Sửa hồ sơ cá nhân',
  USER_PHONE_CHANGE: 'Đổi số điện thoại',
  USER_SESSION_REVOKE: 'Đăng xuất từ xa 1 phiên',
  USER_SESSIONS_REVOKE_ALL: 'Đăng xuất từ xa mọi phiên',
  ALERT_RESOLVE: 'Xử lý cảnh báo',
  ALERT_SETTINGS_UPDATE: 'Đổi ngưỡng cảnh báo',
  USER_LOCK: 'Khoá tài khoản',
  USER_UNLOCK: 'Mở khoá tài khoản',
  USER_RESET_PASSWORD: 'Cấp mật khẩu tạm',
  USER_UPDATE: 'Sửa tài khoản',
  USER_PASSWORD_CHANGE: 'Đổi mật khẩu',
  SECURITY_POLICY_UPDATE: 'Đổi chính sách bảo mật',
}
export const actionLabel = (a: string) => ACTION_LABEL[a] ?? a
