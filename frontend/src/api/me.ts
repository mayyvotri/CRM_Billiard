import { apiRequest } from './client'

// docs-api/me.yaml → components.schemas.MyCustomer
export type MyCustomer = {
  id: string
  customerCode: string // mã hội viên, dùng làm nội dung QR tại quầy
  fullName: string
  phone: string | null // SĐT đầy đủ của chính khách; null: đăng ký bằng Google chưa bổ sung SĐT
  customerTier: string // MVP luôn là MEMBER
  pointBalance: number
  totalPointsEarned: number
  totalPointsSpent: number
  totalSpent: number // VND
  totalVisits: number
  status: 'ACTIVE'
}

export type PointTransactionType =
  | 'EARN'
  | 'REDEEM'
  | 'CLAIM_VOUCHER'
  | 'REVERSAL'
  | 'REDEEM_REFUND'
  | 'ADJUSTMENT'
  | 'MERGE_IN'
  | 'MERGE_OUT'

// components.schemas.PointTransaction
export type PointTransaction = {
  id: string
  transactionCode: string
  type: PointTransactionType
  points: number // dương = cộng, âm = trừ
  balanceBefore: number
  balanceAfter: number
  description: string
  invoiceId: string | null
  rewardRedemptionId: string | null
  customerVoucherId: string | null
  createdAt: string // ISO 8601 UTC
}

export type MyDashboard = {
  customer: MyCustomer
  recentTransactions: PointTransaction[] // tối đa 5, mới → cũ
}

// GET /me/dashboard (getMyDashboard, §9.4), chỉ CUSTOMER
// Lỗi: 401 UNAUTHENTICATED, 403 FORBIDDEN, 404 NOT_FOUND, 423 ACCOUNT_LOCKED, 500 INTERNAL_ERROR
export async function getMyDashboard(signal?: AbortSignal): Promise<MyDashboard> {
  const { body } = await apiRequest<MyDashboard>('/me/dashboard', { signal })
  return body.data
}

// ---- Ví điểm (UC-29 phía khách, màn M10) ----

// components.schemas.PointSummaryResponse.data
export type PointMonth = {
  month: number // 1–12
  earned: number // tổng điểm cộng trong tháng
  spent: number // tổng điểm trừ trong tháng (số dương)
}

export type PointSummary = {
  customer: MyCustomer
  year: number
  months: PointMonth[] // luôn đủ 12 tháng
  yearEarned: number
  yearSpent: number
  previousYearEarned: number // tổng điểm cộng năm trước, để tính "Tăng trưởng điểm"
  previousYearSpent: number
}

// GET /me/points/summary (getMyPointSummary), chỉ CUSTOMER
// Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN, 404 NOT_FOUND, 423 ACCOUNT_LOCKED, 500
export async function getMyPointSummary(params: { year?: number } = {}, signal?: AbortSignal): Promise<PointSummary> {
  const qs = params.year ? `?year=${params.year}` : ''
  const { body } = await apiRequest<PointSummary>(`/me/points/summary${qs}`, { signal })
  return body.data
}

export type PointTransactionsQuery = {
  page?: number
  limit?: number // tối đa 100
  direction?: 'plus' | 'minus'
  month?: string // YYYY-MM theo giờ VN
  q?: string
}

// components.schemas.PointTransactionListResponse.meta
export type PointTransactionsMeta = {
  page: number
  limit: number
  total: number // theo mọi bộ lọc
  counts: { all: number; plus: number; minus: number } // theo month + q, không theo direction
}

// GET /me/points/transactions (listMyPointTransactions), chỉ CUSTOMER
// Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN, 404 NOT_FOUND, 423 ACCOUNT_LOCKED, 500
export async function listMyPointTransactions(query: PointTransactionsQuery = {}, signal?: AbortSignal) {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    // Không gửi tham số rỗng
    if (v !== undefined && v !== '') params.set(k, String(v))
  }
  const qs = params.toString()
  const { body } = await apiRequest<PointTransaction[], PointTransactionsMeta>(
    `/me/points/transactions${qs ? `?${qs}` : ''}`,
    { signal },
  )
  return { items: body.data, meta: body.meta as PointTransactionsMeta }
}
