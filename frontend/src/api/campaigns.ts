import { API_BASE, ApiError, apiRequest, freshAccessToken } from './client'
import { toQuery } from './query'

// docs-api/campaigns.yaml → components.schemas.Campaign
export type Campaign = {
  id: string
  name: string
  description: string
  bannerUrl: string | null
  campaignType: string
  claimMode: 'FREE' | 'POINTS'
  pointsRequired: number
  announceAt: string
  claimStartAt: string
  claimEndAt: string
  maxClaimsPerCustomer: number
  displayStatus: 'UPCOMING' | 'ACTIVE' | 'SOLD_OUT' | 'ENDED' // ENDED chỉ có ở tab=ended
  totalQuantity: number
  remainingQuantity: number // tham khảo
  myClaimedCount: number
  canClaim: boolean
  voucher?: { applicableAreas: string[]; tableTypes?: string[] } | null // áp dụng cho bàn nào
}

export type CampaignListMeta = {
  page: number
  limit: number
  total: number
  counts: { active: number; upcoming: number; ended: number } // số chương trình từng tab (có áp claimMode)
  pointBalance: number // số dư điểm hiện tại của khách
  serverTime: string
}

export type CampaignTab = 'active' | 'upcoming' | 'ended'

export type CampaignListQuery = {
  page?: number
  limit?: number
  tab?: CampaignTab // bỏ trống = mọi chương trình đã công bố và chưa kết thúc
  claimMode?: 'FREE' | 'POINTS'
}

// GET /campaigns (listCampaigns, UC-43), chỉ CUSTOMER
// Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN, 404 NOT_FOUND, 423 ACCOUNT_LOCKED, 500
export async function listCampaigns(query: CampaignListQuery = {}, signal?: AbortSignal) {
  const { body } = await apiRequest<Campaign[], CampaignListMeta>(`/campaigns${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as CampaignListMeta }
}

// components.schemas.ClaimResponse.data
export type ClaimResult = {
  customerVoucher: {
    id: string
    voucherCode: string
    status: 'AVAILABLE'
    claimMode: 'FREE' | 'POINTS'
    pointsUsed: number
    issuedAt: string
    expiresAt: string
    voucher: {
      id: string
      name: string
      description: string
      discountType: 'PERCENT' | 'FIXED'
      discountValue: number
      maxDiscountAmount: number | null
      minInvoiceAmount: number
    }
  }
  pointsUsed: number
  pointBalance: number // số dư sau khi nhận
  campaign: { id: string; remainingQuantity: number; myClaimedCount: number }
}

// POST /campaigns/{id}/claim (claimCampaign, UC-44/45/46), chỉ CUSTOMER. Bắt buộc Idempotency-Key:
// sinh mới cho mỗi lần bấm; thử lại sau lỗi mạng thì gửi lại CÙNG key.
// Lỗi: 400 VALIDATION_ERROR, 401, 403, 404 NOT_FOUND, 409 SOLD_OUT | INVALID_STATE,
//      422 CAMPAIGN_NOT_OPEN | CLAIM_LIMIT_REACHED | INSUFFICIENT_POINTS (details: pointsRequired, pointBalance), 423, 500
export async function claimCampaign(id: string, idempotencyKey: string): Promise<ClaimResult> {
  const { body } = await apiRequest<ClaimResult>(`/campaigns/${encodeURIComponent(id)}/claim`, {
    method: 'POST',
    idempotencyKey,
  })
  return body.data
}

// ---------------- M26 / M27: quản lý chiến dịch (docs-api/campaigns.yaml, quyền campaign.manage) ----------------
export type ManagedStatus = 'DRAFT' | 'UPCOMING' | 'ACTIVE' | 'SOLD_OUT' | 'ENDED' | 'PAUSED' | 'CANCELLED'
export type ManageTab = 'all' | 'DRAFT' | 'ACTIVE' | 'UPCOMING' | 'SOLD_OUT' | 'ENDED' | 'PAUSED'
export type FlashDrop = { enabled: boolean; openTime: string | null; closeTime: string | null; weekdays: number[] } // 1 = T2 … 7 = CN
// components.schemas.ManagedCampaign
export type ManagedCampaign = {
  id: string
  code: string | null
  name: string
  description: string
  claimMode: 'FREE' | 'POINTS'
  pointsRequired: number
  voucherId: string | null
  voucher: {
    id: string
    name: string
    codePrefix: string | null
    discountType: 'PERCENT' | 'FIXED'
    discountValue: number
    maxDiscountAmount: number | null
    minInvoiceAmount: number
    validDurationDays: number
    applicableAreas: string[]
    tableTypes?: string[]
    status: string
  } | null
  totalQuantity: number | null
  maxClaimsPerCustomer: number
  claimStartAt: string | null
  claimEndAt: string | null // null: chưa chọn hoặc không thời hạn
  noEndDate: boolean
  flashDrop: FlashDrop
  // M31: CUSTOMER_LIST = chỉ khách trong danh sách (kích cầu churn) thấy & nhận
  audience?: 'ALL' | 'CUSTOMER_LIST'
  targetCustomerCount?: number
  status: ManagedStatus
  publishedAt: string | null
  stats: { totalQuantity: number; claimedQuantity: number; remainingQuantity: number; claimRate: number | null; redeemedCount: number; burnRate: number | null; customerCount: number }
  canEdit: boolean
  canAddBudget: boolean
  paused?: boolean
  closedAt?: string | null
  createdAt: string
  updatedAt: string
}
export type ManageListMeta = {
  page: number
  limit: number
  total: number
  counts: Record<ManageTab, number>
  kpis: { activeCount: number; upcomingCount: number; claimsToday: number; burnRate: number | null }
  serverTime: string
}
export type ManageQuery = { tab?: ManageTab; q?: string; claimMode?: 'FREE' | 'POINTS'; month?: string; page?: number; limit?: number }
export type CampaignInput = Partial<{
  name: string
  code: string | null
  description: string
  claimMode: 'FREE' | 'POINTS'
  pointsRequired: number | null
  voucherId: string | null
  totalQuantity: number | null
  maxClaimsPerCustomer: number | null
  claimStartAt: string | null
  claimEndAt: string | null
  noEndDate: boolean
  flashDrop: FlashDrop
}>

// GET /campaigns/manage (listManagedCampaigns)
export async function listManagedCampaigns(query: ManageQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<ManagedCampaign[], ManageListMeta>(`/campaigns/manage${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as ManageListMeta }
}
// GET /campaigns/manage/{id}
export async function getManagedCampaign(id: string, signal?: AbortSignal) {
  const { body } = await apiRequest<ManagedCampaign>(`/campaigns/manage/${id}`, { signal })
  return body.data
}
// POST /campaigns/manage (tạo bản nháp): 409 DUPLICATE body.code
export async function createCampaignDraft(input: CampaignInput) {
  const { body } = await apiRequest<ManagedCampaign>('/campaigns/manage', { method: 'POST', body: input })
  return body.data
}
// PUT /campaigns/manage/{id}: 409 NOT_EDITABLE
export async function updateManagedCampaign(id: string, input: CampaignInput) {
  const { body } = await apiRequest<ManagedCampaign>(`/campaigns/manage/${id}`, { method: 'PUT', body: input })
  return body.data
}
// POST /campaigns/manage/{id}/publish: 400 VALIDATION_ERROR (body.*)
export async function publishCampaign(id: string) {
  const { body } = await apiRequest<ManagedCampaign>(`/campaigns/manage/${id}/publish`, { method: 'POST' })
  return body.data
}
// POST /campaigns/manage/{id}/budget
export async function addCampaignBudget(id: string, quantity: number, idempotencyKey: string) {
  const { body } = await apiRequest<ManagedCampaign>(`/campaigns/manage/${id}/budget`, { method: 'POST', body: { quantity }, idempotencyKey })
  return body.data
}
// POST /campaigns/manage/{id}/clone
export async function cloneCampaign(id: string) {
  const { body } = await apiRequest<ManagedCampaign>(`/campaigns/manage/${id}/clone`, { method: 'POST' })
  return body.data
}
// GET /campaigns/manage/export → file CSV
export async function exportManagedCampaigns(query: Omit<ManageQuery, 'page' | 'limit'>) {
  const token = await freshAccessToken()
  let res: Response
  try {
    res = await fetch(`${API_BASE}/campaigns/manage/export${toQuery(query)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new ApiError(res.status, json?.error ?? { code: 'INTERNAL_ERROR', message: 'Xuất báo cáo thất bại' }, res.headers.get('X-Request-Id'))
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'bao-cao-chien-dich.csv'
  return { blob: await res.blob(), filename: name }
}

// ---------------- M28: chi tiết chiến dịch & quản lý voucher ----------------
export type CampaignOverview = ManagedCampaign & {
  createdById?: string | null
  createdByName: string | null
  kpis: {
    claimedQuantity: number
    totalQuantity: number
    claimRate: number | null
    remainingQuantity: number
    lowStock: boolean
    redeemedCount: number
    usageRate: number | null
    estimatedCost: number
    revenue: number | null
    roi: number | null
    lockedCount: number
    cancelledCount: number
  }
  chart: { stepMinutes: number; slots: { slot: string; count: number }[]; peak: { slot: string; until: string; count: number } | null; outsideCount: number }
}
export type RecipientStatus = 'AVAILABLE' | 'REDEEMED' | 'LOCKED' | 'CANCELLED' | 'EXPIRED'
export type LockReason = 'FRAUD' | 'CUSTOMER_REQUEST' | 'WRONG_ISSUANCE' | 'OTHER'
// components.schemas.CampaignRecipient
export type CampaignRecipient = {
  id: string
  voucherCode: string
  status: RecipientStatus | 'RESERVED'
  issuedAt: string
  expiresAt: string
  claimMode: 'FREE' | 'POINTS'
  pointsUsed: number
  usedAt: string | null
  usedInvoice: null
  customer: { id: string; customerCode: string; fullName: string; phone: string | null; customerTier: string } | null
  lock: { at: string; byName: string | null; reasonType: LockReason; reasonLabel: string; note: string; refundedPoints: number } | null
  lockHistory: { action: 'LOCK' | 'UNLOCK'; at: string; byName: string | null; reasonLabel: string; note: string; refundedPoints: number }[]
  canLock: boolean
  canUnlock: boolean
}
export type RecipientMeta = { page: number; limit: number; total: number; counts: Record<'all' | RecipientStatus, number> }
export type RecipientQuery = { q?: string; status?: RecipientStatus; page?: number; limit?: number }

// GET /campaigns/manage/{id}/overview
export async function getCampaignOverview(id: string, signal?: AbortSignal) {
  const { body } = await apiRequest<CampaignOverview>(`/campaigns/manage/${id}/overview`, { signal })
  return body.data
}
// PATCH /campaigns/manage/{id}/pause
export async function setCampaignPaused(id: string, paused: boolean) {
  const { body } = await apiRequest<CampaignOverview>(`/campaigns/manage/${id}/pause`, { method: 'PATCH', body: { paused } })
  return body.data
}
// POST /campaigns/manage/{id}/close
export async function closeCampaign(id: string) {
  const { body } = await apiRequest<{ campaign: CampaignOverview; revokedQuantity: number; message: string }>(`/campaigns/manage/${id}/close`, { method: 'POST' })
  return body.data
}
// PATCH /campaigns/manage/{id}/rules: 400 BELOW_CLAIMED
export async function updateCampaignRules(id: string, input: { description?: string; maxClaimsPerCustomer?: number; totalQuantity?: number }) {
  const { body } = await apiRequest<CampaignOverview>(`/campaigns/manage/${id}/rules`, { method: 'PATCH', body: input })
  return body.data
}
// GET /campaigns/manage/{id}/vouchers
export async function listCampaignRecipients(id: string, query: RecipientQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<CampaignRecipient[], RecipientMeta>(`/campaigns/manage/${id}/vouchers${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as RecipientMeta }
}
// POST /campaigns/manage/{id}/vouchers/{voucherId}/lock
export async function lockCampaignVoucher(id: string, voucherId: string, input: { reasonType: LockReason; note: string; refundPoints: boolean }, idempotencyKey: string) {
  const { body } = await apiRequest<{ voucherCode: string; status: string; refundedPoints: number; pointBalance: number | null; transactionCode: string | null; message: string }>(
    `/campaigns/manage/${id}/vouchers/${voucherId}/lock`,
    { method: 'POST', body: input, idempotencyKey },
  )
  return body.data
}
// POST /campaigns/manage/{id}/vouchers/{voucherId}/unlock
export async function unlockCampaignVoucher(id: string, voucherId: string) {
  const { body } = await apiRequest<{ voucherCode: string; status: string; message: string }>(`/campaigns/manage/${id}/vouchers/${voucherId}/unlock`, { method: 'POST' })
  return body.data
}

// Tải file CSV từ API (Excel người nhận / log lượt nhận)
export async function downloadCsv(path: string) {
  const token = await freshAccessToken()
  let res: Response
  try {
    res = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new ApiError(res.status, json?.error ?? { code: 'INTERNAL_ERROR', message: 'Tải file thất bại' }, res.headers.get('X-Request-Id'))
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'du-lieu.csv'
  return { blob: await res.blob(), filename: name }
}
export const exportRecipients = (id: string, query: Omit<RecipientQuery, 'page' | 'limit'>) => downloadCsv(`/campaigns/manage/${id}/vouchers/export${toQuery(query)}`)
export const exportClaimLog = (id: string) => downloadCsv(`/campaigns/manage/${id}/claims/export`)
