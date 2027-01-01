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

// ---- Quét mã QR tích điểm ở quầy (01/01/2027) ----
export type EarnClaim = { invoiceCode: string; amount: number; points: number; pointBalance: number }

/** POST /me/points/claim: mã dùng 1 lần. Lỗi 404 (mã sai / của quán khác), 409 ALREADY_CLAIMED | EARN_QR_EXPIRED | POINTS_LOCKED */
export async function claimEarnQr(code: string, idempotencyKey: string) {
  const { body } = await apiRequest<EarnClaim>('/me/points/claim', { method: 'POST', body: { code }, idempotencyKey })
  return body.data
}

// Mã QR là 1 đường link: quét bằng nút "Quét mã" trong ứng dụng hoặc bằng camera điện thoại đều được.
// Mã nằm sau dấu # nên không gửi lên máy chủ khi mở link.
const EARN_PREFIX = '#tich-diem?ma='
const EARN_KEY = 'earnCode'
export const earnQrUrl = (code: string) => `${window.location.origin}/${EARN_PREFIX}${code}`
export function readEarnCode(text: string) {
  const at = text.indexOf(EARN_PREFIX)
  const code = at < 0 ? '' : text.slice(at + EARN_PREFIX.length)
  return /^[A-Za-z0-9_-]{16,64}$/.test(code) ? code : null
}
/** Mở app bằng link trong mã QR: giữ mã lại tới khi khách đăng nhập xong (CustomerLayout lấy ra dùng 1 lần) */
export function keepEarnCode(code: string) {
  try {
    sessionStorage.setItem(EARN_KEY, code)
  } catch {
    // trình duyệt chặn lưu trữ → khách quét lại trong ứng dụng
  }
  window.dispatchEvent(new Event('earn-code'))
}
export function takeEarnCode() {
  try {
    const code = sessionStorage.getItem(EARN_KEY)
    sessionStorage.removeItem(EARN_KEY)
    return code
  } catch {
    return null
  }
}
