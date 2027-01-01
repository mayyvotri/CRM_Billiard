import { apiRequest } from './client'
import { toQuery } from './query'
import type { PointTxType } from './customers'

// docs-api/points.yaml: M21 sổ điểm (point.view), M24 cấu hình (point.config), M23 duyệt (point.approve).

export type LedgerActorType = 'STAFF' | 'BOSS' | 'CUSTOMER' | 'SYSTEM'

// components.schemas.LedgerItem
export type LedgerItem = {
  id: string
  transactionCode: string
  type: PointTxType
  points: number
  balanceBefore: number
  balanceAfter: number
  description: string
  createdAt: string
  customer: { id: string; customerCode: string; fullName: string; phone: string | null; status: string } | null
  actor: { type: LedgerActorType; id?: string; name: string | null }
  reference: { kind: 'VOUCHER' | 'REDEMPTION' | 'INVOICE'; code: string | null } | null
}

export type LedgerMeta = {
  page: number
  limit: number
  total: number
  counts: Partial<Record<PointTxType | 'all', number>> // theo q / actor / khoảng ngày, không theo type
  canAdjust: boolean // có point.adjust → hiện nút điều chỉnh
}

export type LedgerQuery = {
  q?: string
  type?: PointTxType
  actor?: LedgerActorType
  from?: string // YYYY-MM-DD giờ VN
  to?: string
  page?: number
  limit?: 20 | 50 | 100
}

// GET /points/transactions (listPointLedger). Lỗi: 400, 401, 403.
export async function listPointLedger(query: LedgerQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<LedgerItem[], LedgerMeta>(`/points/transactions${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as LedgerMeta }
}

export type LedgerRange = '7d' | '14d' | '30d' | 'quarter'
export type LedgerSummary = {
  range: LedgerRange
  from: string
  to: string
  bucket: 'day' | 'week'
  kpi: { issued: number; spent: number; revoked: number; transactionCount: number; outstanding: number; issuedChangePercent: number | null; revokedRate: number }
  buckets: { start: string; earn: number; redeem: number; adjust: number; count: number }[]
}

// GET /points/summary (getPointLedgerSummary)
export async function getPointLedgerSummary(range: LedgerRange, signal?: AbortSignal) {
  const { body } = await apiRequest<LedgerSummary>(`/points/summary${toQuery({ range })}`, { signal })
  return body.data
}

// ---------------- M24: cấu hình tích điểm ----------------
export type PointCategory = string // mã nhóm: TABLE_POCKET, TABLE_CARAM, DRINK, FOOD, OTHER hoặc NHOM_… (chủ quán tự thêm)
export type PointConfigStatus = 'SCHEDULED' | 'ACTIVE' | 'INACTIVE'
// components.schemas.PointConfig
export type PointConfig = {
  id: string
  code: string | null
  name: string
  conversionAmount: number
  pointsPerUnit: number
  minimumEligibleAmount: number
  eligibleCategories: PointCategory[]
  pointValue: number
  startAt: string
  endAt: string | null
  status: PointConfigStatus
  transactionCount: number
  pointsIssued: number
  locked: boolean // đã có giao dịch → khoá công thức
  createdAt: string
}
export type PointConfigInput = {
  name: string
  conversionAmount: number
  pointsPerUnit: number
  minimumEligibleAmount: number
  eligibleCategories: PointCategory[]
  startAt: string // ISO có múi giờ
  endAt: string | null
}
export type ConfigTab = 'all' | PointConfigStatus
export type PointConfigMeta = {
  counts: Record<ConfigTab, number>
  timeline: { ended: PointConfig | null; active: PointConfig | null; scheduled: PointConfig | null }
}
export type PointConfigHistoryItem = {
  id: string
  action: 'CREATE' | 'UPDATE' | 'ACTIVATE' | 'END'
  configId: string
  code: string | null
  name: string | null
  actorId?: string | null
  actorName: string | null
  createdAt: string
}

// Nhóm dịch vụ (01/01/2027): "Giờ chơi" gồm 2 mã (Pocket + Carom). active: false = đã xoá, chỉ để đọc tên ở cấu hình cũ
export type ServiceGroup = { codes: string[]; name: string; custom: boolean; active: boolean }
export const DEFAULT_GROUPS: ServiceGroup[] = [
  { codes: ['TABLE_POCKET', 'TABLE_CARAM'], name: 'Giờ chơi', custom: false, active: true },
  { codes: ['DRINK'], name: 'Nước uống', custom: false, active: true },
  { codes: ['FOOD'], name: 'Đồ ăn', custom: false, active: true },
  { codes: ['OTHER'], name: 'Khác', custom: false, active: true },
]
/** Tên nhóm ghi trên voucher: voucher chỉ dùng 4 nhóm có sẵn (không trùng "Giờ chơi" khi có cả 2 mã) */
export const groupNames = (codes: string[]) => DEFAULT_GROUPS.filter((g) => g.codes.some((c) => codes.includes(c))).map((g) => g.name)
export async function listServiceGroups(signal?: AbortSignal) {
  const { body } = await apiRequest<ServiceGroup[]>('/points/service-groups', { signal })
  return body.data
}
export async function addServiceGroup(name: string) {
  const { body } = await apiRequest<ServiceGroup>('/points/service-groups', { method: 'POST', body: { name } })
  return body.data
}
export async function removeServiceGroup(code: string) {
  await apiRequest(`/points/service-groups/${code}`, { method: 'DELETE' })
}

// GET /points/configs (listPointConfigs)
export async function listPointConfigs(query: { status?: ConfigTab; q?: string }, signal?: AbortSignal) {
  const { body } = await apiRequest<PointConfig[], PointConfigMeta>(`/points/configs${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as PointConfigMeta }
}
// POST /points/configs (createPointConfig): 201; 409 INVALID_STATE reason TIME_CONFLICT
export async function createPointConfig(input: PointConfigInput) {
  const { body } = await apiRequest<PointConfig>('/points/configs', { method: 'POST', body: input })
  return body.data
}
// PUT /points/configs/{id} (updatePointConfig): 409 FORMULA_LOCKED / NOT_EDITABLE / TIME_CONFLICT
export async function updatePointConfig(id: string, input: PointConfigInput) {
  const { body } = await apiRequest<PointConfig>(`/points/configs/${id}`, { method: 'PUT', body: input })
  return body.data
}
// PATCH /points/configs/{id}/activate | /end
export async function setPointConfigState(id: string, action: 'activate' | 'end') {
  const { body } = await apiRequest<PointConfig>(`/points/configs/${id}/${action}`, { method: 'PATCH' })
  return body.data
}
// GET /points/configs/history
export async function listPointConfigHistory(signal?: AbortSignal) {
  const { body } = await apiRequest<PointConfigHistoryItem[]>('/points/configs/history', { signal })
  return body.data
}

// ---------------- M23: duyệt điều chỉnh điểm ----------------
export type AdjustmentStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED'
// components.schemas.AdjustmentRequest
export type AdjustmentRequest = {
  id: string
  points: number
  reasonType: string
  reasonLabel: string
  reason: string
  status: AdjustmentStatus
  source: 'MANUAL' | 'RECONCILIATION'
  requiresOtp: boolean
  customer: { id: string; customerCode: string; fullName: string; phone: string | null; customerTier: string; status: string; pointBalance: number } | null
  projectedBalance: number
  requester: { id: string; fullName: string; role: string } | null
  reviewer: { id: string; fullName: string } | null
  reviewedAt: string | null
  reviewNote: string
  selfRequested: boolean
  createdAt: string
}
export type AdjustmentListMeta = {
  page: number
  limit: number
  total: number
  counts: Record<AdjustmentStatus, number>
  requesters: { id: string; fullName: string }[]
  thresholds: { otp: number; smallBatch: number }
  stats: { approved: number; rejected: number; approvalRate: number | null; avgProcessingMinutes: number | null; pointsAdded: number; pointsDeducted: number }
}
export type AdjustmentQuery = {
  status?: AdjustmentStatus
  requestedBy?: string
  direction?: 'PLUS' | 'MINUS'
  minPoints?: number
  maxPoints?: number
  page?: number
  limit?: number
}

// GET /points/adjustments (listAdjustmentRequests)
export async function listAdjustmentRequests(query: AdjustmentQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<AdjustmentRequest[], AdjustmentListMeta>(`/points/adjustments${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as AdjustmentListMeta }
}
// POST /points/adjustments/{id}/otp
export async function sendAdjustmentOtp(id: string) {
  const { body } = await apiRequest<{ sentTo: string; expiresInSeconds: number }>(`/points/adjustments/${id}/otp`, { method: 'POST' })
  return body.data
}
// POST /points/adjustments/{id}/approve: 400 body.otp, 409 SELF_APPROVAL / ALREADY_REVIEWED / ALREADY_BALANCED / GAP_CHANGED, 422 INSUFFICIENT_POINTS
export async function approveAdjustment(id: string, otp: string | undefined, idempotencyKey: string) {
  const { body } = await apiRequest<{ request: AdjustmentRequest; pointBalance: number; transactionCode: string }>(`/points/adjustments/${id}/approve`, {
    method: 'POST',
    body: otp ? { otp } : {},
    idempotencyKey,
  })
  return body.data
}
// POST /points/adjustments/{id}/reject
export async function rejectAdjustment(id: string, reason: string) {
  const { body } = await apiRequest<AdjustmentRequest>(`/points/adjustments/${id}/reject`, { method: 'POST', body: { reason } })
  return body.data
}
// POST /points/adjustments/bulk-approve
export type BulkApproveResult = {
  approved: { id: string; points: number; customerCode: string }[]
  skipped: { id: string; reason: string }[]
  approvedCount: number
  skippedCount: number
}
export async function bulkApproveSmall(idempotencyKey: string) {
  const { body } = await apiRequest<BulkApproveResult>('/points/adjustments/bulk-approve', { method: 'POST', idempotencyKey })
  return body.data
}
