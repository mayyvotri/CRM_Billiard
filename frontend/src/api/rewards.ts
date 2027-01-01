import { API_BASE, ApiError, apiRequest, freshAccessToken } from './client'
import { toQuery } from './query'

// components.schemas.RedeemLimit: null = không giới hạn; mỗi khách tối đa count lần mỗi ngày / tuần / tháng (giờ VN)
export type LimitPeriod = 'DAY' | 'WEEK' | 'MONTH'
export type RedeemLimit = { count: number; period: LimitPeriod } | null
export const PERIOD_LABEL: Record<LimitPeriod, string> = { DAY: 'ngày', WEEK: 'tuần', MONTH: 'tháng' }
export const fmtRedeemLimit = (l: RedeemLimit) => (l ? `${l.count} lần/${PERIOD_LABEL[l.period]}` : 'Không giới hạn')

// docs-api/rewards.yaml → components.schemas.Reward
export type Reward = {
  id: string
  name: string
  description: string
  imageUrl: string | null
  requiredPoints: number
  remainingQuantity: number // tồn kho tham khảo
  startAt: string | null // ISO 8601 UTC, null = không giới hạn
  endAt: string | null
  conditions: string
  pickupDays: number // số ngày được nhận quà tại quầy sau khi đổi
  outOfStock: boolean // remainingQuantity = 0 → hiện "Hết quà", khoá nút Đổi
  redeemLimit: RedeemLimit
  myUsage: { holding: boolean; used: number } // holding = đang giữ quà này chưa nhận; used = số lượt trong chu kỳ
  blockedReason: 'HOLDING_UNUSED' | 'PERIOD_LIMIT' | null
  canRedeem: boolean // backend tính: còn quà, đủ điểm, không đang giữ quà, chưa hết lượt
}

export type RewardListMeta = { page: number; limit: number; total: number; pointBalance: number }

export type ListRewardsQuery = {
  page?: number
  limit?: number // tối đa 100
  sort?: 'requiredPoints' | '-requiredPoints' | '-createdAt'
  q?: string // tìm theo tên
  minPoints?: number // khoảng điểm, bao gồm 2 đầu
  maxPoints?: number
  affordable?: 'true' // chỉ quà ≤ số dư
}

// GET /rewards (listRewards, UC-34), chỉ CUSTOMER
// Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN, 404 NOT_FOUND, 423 ACCOUNT_LOCKED, 500
export async function listRewards(query: ListRewardsQuery = {}, signal?: AbortSignal) {
  const { body } = await apiRequest<Reward[], RewardListMeta>(`/rewards${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as RewardListMeta }
}

// ---- UC-36: đổi quà + "Quà của tôi" (M13) ----

// docs-api/rewards.yaml → components.schemas.Redemption
export type RedemptionStatus = 'PENDING' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED'

export type Redemption = {
  id: string
  redemptionCode: string // nội dung QR nhận quà (RED-2026-00001)
  status: RedemptionStatus // EXPIRED gồm PENDING đã quá hạn nhận
  pointsUsed: number
  createdAt: string // thời điểm đổi
  pickupDeadline: string // hạn nhận quà tại quầy
  verifiedAt: string | null // thời điểm nhận quà
  verifiedById?: string | null // chỉ có ở màn của quán, để hiện ảnh
  verifiedByName: string | null // nhân viên trao quà
  cancelReason: string
  cancelledAt: string | null
  refundedPoints: number // 0 = không hoàn điểm
  reward: { id: string; name: string; description: string; imageUrl: string | null } | null
}

export type RedeemResult = { redemption: Redemption; pointBalance: number; remainingQuantity: number }

// POST /rewards/{id}/redeem (redeemReward, UC-36), chỉ CUSTOMER. Không gửi body: điểm lấy từ DB.
// Bắt buộc Idempotency-Key: mới cho mỗi lần xác nhận; thử lại sau lỗi mạng thì gửi lại CÙNG key.
// Lỗi: 400, 401, 403, 404 NOT_FOUND, 409 SOLD_OUT | INVALID_STATE, 422 INSUFFICIENT_POINTS (details: pointsRequired, pointBalance), 423, 500
export async function redeemReward(id: string, idempotencyKey: string): Promise<RedeemResult> {
  const { body } = await apiRequest<RedeemResult>(`/rewards/${encodeURIComponent(id)}/redeem`, {
    method: 'POST',
    idempotencyKey,
  })
  return body.data
}

export type RedemptionTab = 'pending' | 'completed' | 'cancelled'

// docs-api/me.yaml → RedemptionListResponse.meta
export type RedemptionListMeta = {
  page: number
  limit: number
  total: number
  counts: { pending: number; completed: number; cancelled: number }
  monthStats: { count: number; points: number } // đã đổi trong tháng (giờ VN)
  pointBalance: number
}

// GET /me/redemptions (listMyRedemptions), chỉ CUSTOMER
// Lỗi: 400 VALIDATION_ERROR, 401, 403, 404, 423, 500
export async function listMyRedemptions(
  query: { page?: number; limit?: number; status?: RedemptionTab } = {},
  signal?: AbortSignal,
) {
  const { body } = await apiRequest<Redemption[], RedemptionListMeta>(`/me/redemptions${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as RedemptionListMeta }
}

// ---------------- M29: quản lý quà tặng & lượt đổi (docs-api/rewards.yaml) ----------------
export type RewardCategory = 'TABLE_TIME' | 'DRINK' | 'ACCESSORY' | 'CASH_VOUCHER' | 'OTHER'
export type StockStatus = 'VISIBLE' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'HIDDEN'
// components.schemas.ManagedReward
export type ManagedReward = {
  id: string
  name: string
  description: string
  category: RewardCategory
  categoryLabel: string
  imageUrl: string | null
  imagePublicId: string | null
  requiredPoints: number
  quantity: number
  remainingQuantity: number
  pickupDays: number
  autoRefundOnExpiry: boolean
  redeemLimit: RedeemLimit
  visible: boolean
  stockStatus: StockStatus
  redemptionCount: number
  canDelete: boolean
  createdAt: string
}
export type ManagedRewardMeta = {
  page: number
  limit: number
  total: number
  pointValue: number
  kpis: { visibleCount: number; totalStock: number; monthRedemptions: number; monthPoints: number; monthPointsValue: number; pendingCount: number; urgentPendingCount: number }
}
export type RewardManageQuery = { q?: string; category?: RewardCategory; stock?: StockStatus; page?: number; limit?: number }
export type RewardInput = {
  name: string
  description: string
  category: RewardCategory
  imageUrl: string | null
  imagePublicId: string | null
  requiredPoints: number
  pickupDays: number
  autoRefundOnExpiry: boolean
  redeemLimit: RedeemLimit
  visible: boolean
}

// GET /rewards/manage
export async function listManagedRewards(query: RewardManageQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<ManagedReward[], ManagedRewardMeta>(`/rewards/manage${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as ManagedRewardMeta }
}
// POST /rewards/manage
export async function createReward(input: RewardInput & { quantity: number }) {
  const { body } = await apiRequest<ManagedReward>('/rewards/manage', { method: 'POST', body: input })
  return body.data
}
// PUT /rewards/manage/{id}
export async function updateReward(id: string, input: RewardInput) {
  const { body } = await apiRequest<ManagedReward>(`/rewards/manage/${id}`, { method: 'PUT', body: input })
  return body.data
}
// PATCH /rewards/manage/{id}/visibility
export async function setRewardVisibility(id: string, visible: boolean) {
  const { body } = await apiRequest<ManagedReward>(`/rewards/manage/${id}/visibility`, { method: 'PATCH', body: { visible } })
  return body.data
}
// POST /rewards/manage/{id}/restock
export async function restockReward(id: string, quantity: number) {
  const { body } = await apiRequest<ManagedReward>(`/rewards/manage/${id}/restock`, { method: 'POST', body: { quantity } })
  return body.data
}
// DELETE /rewards/manage/{id}: 409 HAS_REDEMPTIONS
export async function deleteReward(id: string) {
  await apiRequest<{ id: string; deleted: boolean }>(`/rewards/manage/${id}`, { method: 'DELETE' })
}
// POST /rewards/manage/images: data URL base64 → URL Cloudinary
export async function uploadRewardImage(dataUrl: string) {
  const { body } = await apiRequest<{ url: string; publicId: string }>('/rewards/manage/images', { method: 'POST', body: { dataUrl } })
  return body.data
}

export type AdminRedemptionStatus = 'PENDING' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED'
// components.schemas.AdminRedemption
export type AdminRedemption = {
  id: string
  redemptionCode: string
  status: AdminRedemptionStatus
  pointsUsed: number
  createdAt: string
  pickupDeadline: string
  verifiedAt: string | null
  verifiedById?: string | null
  verifiedByName: string | null
  cancelledAt: string | null
  cancelledByName: string | null
  cancelReason: string
  refundedPoints: number
  expiredAt: string | null
  autoProcessed: boolean
  customer: { id: string; customerCode: string; fullName: string; phone: string | null; customerTier: string } | null
  reward: { id: string; name: string; category: RewardCategory; imageUrl: string | null } | null
  canVerify: boolean
  canCancel: boolean
}
export type AdminRedemptionMeta = { page: number; limit: number; total: number; counts: Record<'all' | AdminRedemptionStatus, number> }
export type AdminRedemptionQuery = { status?: AdminRedemptionStatus; q?: string; rewardId?: string; page?: number; limit?: number }

// GET /rewards/redemptions
export async function listAdminRedemptions(query: AdminRedemptionQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<AdminRedemption[], AdminRedemptionMeta>(`/rewards/redemptions${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as AdminRedemptionMeta }
}
// GET /rewards/redemptions/by-code/{code}
export async function findRedemptionByCode(code: string) {
  const { body } = await apiRequest<AdminRedemption>(`/rewards/redemptions/by-code/${encodeURIComponent(code)}`)
  return body.data
}
// POST /customers/{id}/redemptions (redeemAtCounter): chủ quán đổi quà hộ khách tại quầy. Chỉ gửi rewardId; điểm lấy từ DB.
// Bắt buộc Idempotency-Key. Lỗi: 404 NOT_FOUND, 409 SOLD_OUT, 422 INSUFFICIENT_POINTS | CLAIM_LIMIT_REACHED, 423 ACCOUNT_LOCKED
export async function redeemAtCounter(customerId: string, rewardId: string, idempotencyKey: string): Promise<RedeemResult> {
  const { body } = await apiRequest<RedeemResult>(`/customers/${encodeURIComponent(customerId)}/redemptions`, { method: 'POST', body: { rewardId }, idempotencyKey })
  return body.data
}
// POST /rewards/redemptions/{id}/verify
export async function verifyRedemption(id: string) {
  const { body } = await apiRequest<AdminRedemption>(`/rewards/redemptions/${id}/verify`, { method: 'POST' })
  return body.data
}
// POST /rewards/redemptions/{id}/cancel
export async function cancelRedemption(id: string, reason: string, idempotencyKey: string) {
  const { body } = await apiRequest<AdminRedemption & { pointBalance: number }>(`/rewards/redemptions/${id}/cancel`, { method: 'POST', body: { reason }, idempotencyKey })
  return body.data
}
// GET /rewards/redemptions/export → CSV
export async function exportAdminRedemptions(query: Omit<AdminRedemptionQuery, 'page' | 'limit'>) {
  const token = await freshAccessToken()
  let res: Response
  try {
    res = await fetch(`${API_BASE}/rewards/redemptions/export${toQuery(query)}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new ApiError(res.status, json?.error ?? { code: 'INTERNAL_ERROR', message: 'Xuất báo cáo thất bại' }, res.headers.get('X-Request-Id'))
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'bao-cao-doi-qua.csv'
  return { blob: await res.blob(), filename: name }
}
