import { apiRequest } from './client'

// docs-api/tiers.yaml: hạng thành viên theo từng quán.
// Lên hạng theo điểm tích luỹ (tierPoints); không có hoá đơn tích điểm inactivityDays ngày → tụt 1 hạng.

export type TierCode = 'MEMBER' | 'SILVER' | 'GOLD' | 'PLATINUM'
export const TIER_CODES: TierCode[] = ['MEMBER', 'SILVER', 'GOLD', 'PLATINUM']

export type Tier = { code: TierCode; name: string; minPoints: number; benefits: string }
export type TierConfig = { tiers: Tier[]; inactivityDays: number; updatedAt: string | null }
export type TierConfigInput = { tiers: { code: TierCode; minPoints: number; benefits?: string }[]; inactivityDays: number }

export type MyTier = {
  current: Tier
  next: Tier | null // null: đã ở hạng cao nhất
  tierPoints: number
  pointsToNext: number
  inactivityDays: number
  lastActivityAt: string | null
  downgradeAt: string | null // null: hạng thấp nhất hoặc quán tắt tụt hạng
  tiers: Tier[]
}

// GET /tiers
export async function getTierConfig(signal?: AbortSignal) {
  const { body } = await apiRequest<TierConfig>('/tiers', { signal })
  return body.data
}

// PUT /tiers (chủ quán, quyền point.config). Lỗi: 400 VALIDATION_ERROR (field body.tiers.N.minPoints, body.inactivityDays)
export async function updateTierConfig(input: TierConfigInput) {
  const { body } = await apiRequest<TierConfig, { changed: boolean; recalculated: number }>('/tiers', { method: 'PUT', body: input })
  return { config: body.data, changed: body.meta?.changed ?? true, recalculated: body.meta?.recalculated ?? 0 }
}

// GET /me/tier (khách). 404 khi chưa là hội viên quán nào
export async function getMyTier(signal?: AbortSignal) {
  const { body } = await apiRequest<MyTier>('/me/tier', { signal })
  return body.data
}
