import { API_BASE, ApiError, apiRequest, freshAccessToken } from './client'
import { toQuery } from './query'
import type { PointTxType } from './customers'

// docs-api/points.yaml: M21 sổ điểm (point.view), M24 cấu hình (point.config), M23 duyệt (point.approve), M22 đối soát (point.reconcile).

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
  actor: { type: LedgerActorType; name: string | null }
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
export type PointCategory = 'TABLE_POCKET' | 'TABLE_CARAM' | 'DRINK' | 'FOOD' | 'OTHER'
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
  actorName: string | null
  createdAt: string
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

// ---------------- M22: đối soát sổ cái ----------------
export type ReconBadge = 'MATCHED' | 'BALANCED_BY_BOSS' | 'HAS_MISMATCH' | 'RUNNING' | 'FAILED'
export type ReconciliationSummary = {
  id: string
  runAt: string
  finishedAt: string | null
  triggeredBy: 'SYSTEM' | 'MANUAL'
  status: 'RUNNING' | 'DONE' | 'FAILED'
  badge: ReconBadge
  totalCustomers: number
  matchedCustomers: number
  totalTransactions: number
  mismatchCount: number
  totalDiff: number
  missingDebitCount: number
  matchRate: number
  durationMs: number | null
}
export type ReconMismatch = {
  customerId: string
  customerCode: string
  fullName: string
  phone: string | null
  walletBalance: number
  ledgerBalance: number
  diff: number // Ví − Sổ cái
  lastBalanceAfter: number | null
  transactionCount: number
  proposal: { id: string; status: AdjustmentStatus; points: number } | null
}
export type ReconciliationDetail = ReconciliationSummary & {
  mismatches: ReconMismatch[]
  missingDebits: { kind: 'VOUCHER' | 'REDEMPTION'; customerCode: string; code: string; points: number }[]
  error: string | null
}
export type ReconSchedule = { enabled: boolean; time: string }

// GET /points/reconciliations (listReconciliations)
export async function listReconciliations(signal?: AbortSignal) {
  const { body } = await apiRequest<ReconciliationSummary[]>('/points/reconciliations', { signal })
  return body.data
}
// GET /points/reconciliations/latest | /{id}
export async function getReconciliation(id: string | null, q: string, signal?: AbortSignal) {
  const { body } = await apiRequest<ReconciliationDetail | null>(`/points/reconciliations/${id ?? 'latest'}${toQuery({ q: q || undefined })}`, { signal })
  return body.data
}
// POST /points/reconciliations (runReconciliation): 409 ALREADY_RUNNING
export async function runReconciliation() {
  const { body } = await apiRequest<ReconciliationDetail>('/points/reconciliations', { method: 'POST' })
  return body.data
}
// POST /points/reconciliations/{id}/proposals
export async function createReconProposals(id: string, items: { customerId: string; reason: string }[], idempotencyKey: string) {
  const { body } = await apiRequest<{ created: { id: string; customerId: string; customerCode: string; points: number; status: AdjustmentStatus }[]; skipped: { customerId: string; reason: string }[] }>(
    `/points/reconciliations/${id}/proposals`,
    { method: 'POST', body: { items }, idempotencyKey },
  )
  return body.data
}
// GET / PUT /points/reconciliations/schedule
export async function getReconSchedule(signal?: AbortSignal) {
  const { body } = await apiRequest<ReconSchedule>('/points/reconciliations/schedule', { signal })
  return body.data
}
export async function updateReconSchedule(input: ReconSchedule) {
  const { body } = await apiRequest<ReconSchedule>('/points/reconciliations/schedule', { method: 'PUT', body: input })
  return body.data
}
// GET /points/reconciliations/{id}/export?format=csv|json → tải file (không phải JSON envelope)
export async function downloadReconciliation(id: string, format: 'csv' | 'json') {
  const token = await freshAccessToken()
  let res: Response
  try {
    res = await fetch(`${API_BASE}/points/reconciliations/${id}/export?format=${format}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new ApiError(res.status, json?.error ?? { code: 'INTERNAL_ERROR', message: 'Tải file thất bại' }, res.headers.get('X-Request-Id'))
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `doi-soat.${format}`
  return { blob: await res.blob(), filename: name }
}
