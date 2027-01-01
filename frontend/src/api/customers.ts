import { apiRequest } from './client'
import { toQuery } from './query'
import type { Redemption } from './rewards'
import type { CustomerVoucherStatus, MyVoucher } from './vouchers'

// docs-api/customers.yaml (UC-10, UC-11, UC-12; màn M19)

export type FavoriteGame = 'POCKET' | 'CARAM' | 'BOTH'
export type CustomerStatus = 'ACTIVE' | 'LOCKED' | 'MERGED' | 'ANONYMIZED'

// components.schemas.Customer
export type Customer = {
  id: string
  customerCode: string
  fullName: string
  phone: string | null // Boss: đầy đủ; Staff: che "0912***678"; null khi ANONYMIZED
  birthday: string | null // YYYY-MM-DD
  note: string
  favoriteGame: FavoriteGame | null
  pointBalance: number
  totalSpent: number // VND
  totalVisits: number
  customerTier: string
  status: CustomerStatus
  hasAccount: boolean // đã kích hoạt tài khoản đăng nhập
  createdAt: string
}

// components.schemas.CustomerListItem
export type CustomerListItem = Customer & { mergedIntoCode: string | null }

export type CustomerTab = 'all' | 'activated' | 'unactivated' | 'merged' | 'anonymized'
export type CustomerSort = '-createdAt' | 'createdAt' | 'fullName' | '-fullName' | 'pointBalance' | '-pointBalance' | 'totalSpent' | '-totalSpent'

export type ListCustomersQuery = {
  q?: string
  tab?: CustomerTab
  sort?: CustomerSort
  minPoints?: number
  maxPoints?: number
  createdWithinDays?: 7 | 30 | 90
  page?: number
  limit?: 20 | 50 | 100
}

export type CustomerListMeta = {
  page: number
  limit: number
  total: number
  counts: Record<CustomerTab, number> // theo q + bộ lọc hiện tại
  stats: { total: number; newLast30Days: number; activeLast7Days: number } // KPI, không theo bộ lọc
}

// GET /customers (listCustomers), quyền customer.read (Boss, Staff).
// Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN.
export async function listCustomers(query: ListCustomersQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<CustomerListItem[], CustomerListMeta>(`/customers${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as CustomerListMeta }
}

// components.schemas.CreateCustomerRequest
export type CreateCustomerRequest = {
  fullName?: string // 2–100; bỏ trống → "Khách <3 số cuối>"
  phone: string // SĐT VN, backend chuẩn hoá
  birthday?: string // YYYY-MM-DD, không ở tương lai
  note?: string // ≤ 500
  favoriteGame?: FavoriteGame
}

// POST /customers (createCustomer, UC-12), quyền customer.write.
// 201 → tạo mới (created = true); 200 → SĐT đã có hồ sơ, trả hồ sơ cũ (created = false), KHÔNG phải lỗi.
// Lỗi: 400 VALIDATION_ERROR (details body.*), 401, 403.
export async function createCustomer(input: CreateCustomerRequest) {
  const { status, body } = await apiRequest<Customer, { created: boolean }>('/customers', { method: 'POST', body: input })
  return { customer: body.data, created: body.meta?.created ?? status === 201 }
}

// ---------------- M20: chi tiết khách (docs-api/customers.yaml v0.3.0) ----------------

export type PointTxType = 'EARN' | 'REDEEM' | 'CLAIM_VOUCHER' | 'REVERSAL' | 'REDEEM_REFUND' | 'ADJUSTMENT' | 'MERGE_IN' | 'MERGE_OUT'

// components.schemas.PointTransactionAdmin
export type PointTransactionAdmin = {
  id: string
  transactionCode: string
  type: PointTxType
  points: number
  balanceBefore: number
  balanceAfter: number
  description: string
  performedById?: string | null
  performedByName: string | null
  createdAt: string
}

// components.schemas.CustomerDetail
export type CustomerDetail = Customer & {
  totalPointsEarned: number
  totalPointsSpent: number
  updatedAt: string
  mergedInto: { id: string; customerCode: string } | null // hồ sơ MERGED → chuyển sang hồ sơ chính
  pointsLock: { locked: boolean; reason: string; lockedAt: string | null }
  stats: {
    availableVoucherCount: number
    voucherCount: number
    redemptionCount: number
    pendingRedemptionCount: number
    pointTransactionCount: number
    pendingAdjustmentCount: number
    invoiceCount: number // luôn 0 – chưa có module hóa đơn
    lastVisitAt: string | null // luôn null – cần hóa đơn
  }
  balanceHistory: { month: string; balance: number }[] // 6 tháng, tháng cuối = tháng hiện tại
  recentActivities: PointTransactionAdmin[]
}

export type PageMeta = { page: number; limit: number; total: number }

// GET /customers/:id (getCustomer, UC-14). Lỗi: 400, 401, 403, 404 NOT_FOUND.
export async function getCustomer(id: string, signal?: AbortSignal) {
  const { body } = await apiRequest<CustomerDetail>(`/customers/${id}`, { signal })
  return body.data
}

export type UpdateCustomerRequest = {
  fullName?: string
  phone?: string // chỉ Boss
  birthday?: string | null
  note?: string
  favoriteGame?: FavoriteGame | null
}

// PATCH /customers/:id (updateCustomer, UC-13). Lỗi: 400, 403, 404, 409 DUPLICATE / INVALID_STATE.
export async function updateCustomer(id: string, input: UpdateCustomerRequest) {
  const { body } = await apiRequest<Customer, { changed: string[] }>(`/customers/${id}`, { method: 'PATCH', body: input })
  return { customer: body.data, changed: body.meta?.changed ?? [] }
}

// POST /customers/:id/reset-password (resetCustomerPassword, UC-60): mở tài khoản đăng nhập bằng SĐT / đặt lại mật khẩu mặc định.
// linked = true: đã gắn vào tài khoản khách có sẵn, mật khẩu giữ nguyên. Lỗi 409: PHONE_HAS_ACCOUNT (gửi lại linkAccount),
// HAS_EMAIL, NO_PHONE, ACCOUNT_LOCKED, ALREADY_MEMBER, CONCURRENT_UPDATE.
export type CustomerPasswordReset = { customer: Customer; linked: boolean; tempPassword: string | null; expiresAt: string | null }
export async function resetCustomerPassword(id: string, input: { linkAccount?: boolean } = {}) {
  const { body } = await apiRequest<CustomerPasswordReset>(`/customers/${id}/reset-password`, { method: 'POST', body: input })
  return body.data
}

// GET /customers/:id/point-transactions (UC-16)
export async function listCustomerPointTransactions(id: string, query: { page?: number; limit?: number; type?: PointTxType }, signal?: AbortSignal) {
  const { body } = await apiRequest<PointTransactionAdmin[], PageMeta>(`/customers/${id}/point-transactions${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as PageMeta }
}

// GET /customers/:id/vouchers
export async function listCustomerVouchers(id: string, query: { page?: number; limit?: number; status?: CustomerVoucherStatus }, signal?: AbortSignal) {
  const { body } = await apiRequest<MyVoucher[], PageMeta>(`/customers/${id}/vouchers${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as PageMeta }
}

// GET /customers/:id/redemptions
export async function listCustomerRedemptions(id: string, query: { page?: number; limit?: number }, signal?: AbortSignal) {
  const { body } = await apiRequest<Redemption[], PageMeta>(`/customers/${id}/redemptions${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as PageMeta }
}

export type AdjustReasonType = 'INCIDENT' | 'PROMOTION' | 'CORRECTION' | 'RECONCILIATION' | 'OTHER'
export type AdjustPointsRequest = { direction: 'PLUS' | 'MINUS'; points: number; reasonType: AdjustReasonType; reason: string }
export type AdjustPointsResult =
  | { applied: true; pointBalance: number; transaction: PointTransactionAdmin }
  | { applied: false; pointBalance: number; request: { id: string; points: number; status: 'PENDING_APPROVAL'; reasonType: AdjustReasonType; reason: string; createdAt: string } }

// POST /customers/:id/point-adjustments (adjustPoints, UC-30). Idempotency-Key bắt buộc.
// 201 áp dụng ngay (Boss) | 202 chờ duyệt. Lỗi: 400, 403, 404, 409, 422 INSUFFICIENT_POINTS.
export async function adjustPoints(id: string, input: AdjustPointsRequest, idempotencyKey: string) {
  const { body } = await apiRequest<AdjustPointsResult>(`/customers/${id}/point-adjustments`, { method: 'POST', body: input, idempotencyKey })
  return body.data
}

// PATCH /customers/:id/points-lock (Boss)
export async function setPointsLock(id: string, input: { locked: boolean; reason?: string }) {
  const { body } = await apiRequest<{ locked: boolean; reason: string; lockedAt: string | null }, { changed: boolean }>(`/customers/${id}/points-lock`, {
    method: 'PATCH',
    body: input,
  })
  return { ...body.data, changed: body.meta?.changed ?? true }
}

export type VoucherTemplateOption = {
  id: string
  name: string
  description: string
  discountType: 'PERCENT' | 'FIXED'
  discountValue: number
  maxDiscountAmount: number | null
  minInvoiceAmount: number
  applicableAreas?: string[]
  tableTypes?: string[]
  validDurationDays: number
}

// GET /customers/voucher-templates (UC-76)
export async function listVoucherTemplates(signal?: AbortSignal) {
  const { body } = await apiRequest<VoucherTemplateOption[]>('/customers/voucher-templates', { signal })
  return body.data
}

// POST /customers/:id/vouchers (assignVoucher, UC-76). Idempotency-Key bắt buộc. Lỗi: 404, 409 DUPLICATE / INVALID_STATE.
export async function assignVoucher(id: string, voucherId: string, idempotencyKey: string) {
  const { body } = await apiRequest<MyVoucher>(`/customers/${id}/vouchers`, { method: 'POST', body: { voucherId }, idempotencyKey })
  return body.data
}

export type MergeCustomersRequest = { primaryId: string; secondaryId: string; reason: string; confirmCode: string }

// POST /customers/merge (mergeCustomers, UC-61). Idempotency-Key bắt buộc.
// Lỗi: 400 (confirmCode / secondaryId), 403, 404, 409 INVALID_STATE (details[0].reason).
export async function mergeCustomers(input: MergeCustomersRequest, idempotencyKey: string) {
  const { body } = await apiRequest<{ primary: Customer; secondary: Customer & { mergedIntoCode: string }; moved: { points: number; vouchers: number; redemptions: number; claims: number } }>(
    '/customers/merge',
    { method: 'POST', body: input, idempotencyKey },
  )
  return body.data
}
