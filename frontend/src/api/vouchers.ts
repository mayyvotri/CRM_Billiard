import { apiRequest } from './client'
import { toQuery } from './query'

// LOCKED: Boss tạm khóa (M28)
export type CustomerVoucherStatus = 'AVAILABLE' | 'RESERVED' | 'REDEEMED' | 'EXPIRED' | 'CANCELLED' | 'LOCKED'

// docs-api/vouchers.yaml → components.schemas.VoucherTemplate
export type VoucherTemplate = {
  id: string
  name: string
  description: string
  discountType: 'PERCENT' | 'FIXED'
  discountValue: number // PERCENT: %; FIXED: VND
  maxDiscountAmount: number | null // VND
  minInvoiceAmount: number // VND
  applicableCategories: string[]
  applicableAreas: string[]
  stackingPolicy: 'NONE' | 'WITH_OTHERS'
}

// components.schemas.MyVoucher
export type MyVoucher = {
  id: string
  voucherCode: string
  status: CustomerVoucherStatus // trạng thái hiệu lực (AVAILABLE quá hạn → EXPIRED)
  claimMode: 'FREE' | 'POINTS'
  pointsUsed: number
  campaignId: string | null
  issuedAt: string
  expiresAt: string
  usedAt: string | null
  daysLeft: number | null // chỉ với AVAILABLE/RESERVED
  expiringSoon: boolean // AVAILABLE và còn ≤ 3 ngày
  voucher: VoucherTemplate | null
}

export type MyVoucherListMeta = {
  page: number
  limit: number
  total: number // theo bộ lọc status
  counts: Record<CustomerVoucherStatus, number> // không phụ thuộc bộ lọc status
}

export type ListMyVouchersQuery = {
  page?: number
  limit?: number
  status?: CustomerVoucherStatus
}

// GET /vouchers/my (listMyVouchers, UC-47), chỉ CUSTOMER
// Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN, 404 NOT_FOUND, 423 ACCOUNT_LOCKED, 500
export async function listMyVouchers(query: ListMyVouchersQuery = {}, signal?: AbortSignal) {
  const { body } = await apiRequest<MyVoucher[], MyVoucherListMeta>(`/vouchers/my${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as MyVoucherListMeta }
}

// components.schemas.CustomerVoucherLookup
export type CustomerVoucherLookup = MyVoucher & {
  lockedAt: string | null
  campaign: { id: string; name: string } | null
  customer: { id: string; customerCode: string; fullName: string; phone: string | null; customerTier: string; status: string } | null
}
export const VOUCHER_STATUS_LABEL: Record<CustomerVoucherStatus, string> = {
  AVAILABLE: 'Còn dùng được',
  RESERVED: 'Đang giữ cho hóa đơn',
  REDEEMED: 'Đã dùng',
  EXPIRED: 'Hết hạn',
  CANCELLED: 'Đã hủy',
  LOCKED: 'Đang khóa',
}

// GET /vouchers/by-code/{code} (findCustomerVoucherByCode), quyền customer.read (Boss, Staff)
// Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN, 404 NOT_FOUND, 500
export async function findCustomerVoucherByCode(code: string, signal?: AbortSignal) {
  const { body } = await apiRequest<CustomerVoucherLookup>(`/vouchers/by-code/${encodeURIComponent(code)}`, { signal })
  return body.data
}

// GET /vouchers/search?q= (searchCustomerVouchers): gợi ý theo đoạn mã voucher hoặc tên / SĐT / mã khách, q 2–100 ký tự, limit ≤ 10
// Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN, 500
export async function searchCustomerVouchers(q: string, limit = 5, signal?: AbortSignal) {
  const { body } = await apiRequest<CustomerVoucherLookup[]>(`/vouchers/search${toQuery({ q, limit })}`, { signal })
  return body.data
}

// ---------------- M25: mẫu voucher (docs-api/vouchers.yaml, quyền voucher.manage) ----------------
export type ServiceCategory = 'TABLE_POCKET' | 'TABLE_CARAM' | 'DRINK' | 'FOOD' | 'OTHER'
export type VoucherArea = 'POCKET' | 'CARAM' | 'LOUNGE'
export type TemplateStatus = 'DRAFT' | 'ACTIVE' | 'INACTIVE'
export type TemplateTab = 'all' | VoucherArea
export type TemplateSort = 'newest' | 'oldest' | 'name'
// components.schemas.VoucherTemplate (bản quản trị)
export type ManagedTemplate = {
  id: string
  name: string
  description: string
  discountType: 'PERCENT' | 'FIXED'
  discountValue: number
  maxDiscountAmount: number | null
  minInvoiceAmount: number
  applicableCategories: ServiceCategory[]
  applicableAreas: VoucherArea[] // rỗng = mọi khu
  validDurationDays: number
  codePrefix: string | null
  stackingPolicy: 'NONE' | 'WITH_OTHERS'
  status: TemplateStatus
  campaignCount: number
  issuedCount: number
  redeemedCount: number
  usageRate: number | null
  locked: boolean // đã phát → chỉ sửa tên / mô tả
  createdAt: string
}
export type TemplateInput = {
  name: string
  description: string
  discountType: 'PERCENT' | 'FIXED'
  discountValue: number
  maxDiscountAmount: number | null
  minInvoiceAmount: number
  applicableCategories: ServiceCategory[]
  applicableAreas: VoucherArea[]
  validDurationDays: number
  codePrefix: string | null
  stackingPolicy: 'NONE' | 'WITH_OTHERS'
  status: 'DRAFT' | 'ACTIVE'
}
export type TemplateListMeta = { page: number; limit: number; total: number; counts: Record<TemplateTab, number>; activeCount: number }
export type TemplateQuery = { tab?: TemplateTab; status?: TemplateStatus; q?: string; sort?: TemplateSort; page?: number; limit?: number }

// GET /vouchers/templates (listVoucherTemplates)
export async function listTemplates(query: TemplateQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<ManagedTemplate[], TemplateListMeta>(`/vouchers/templates${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as TemplateListMeta }
}
// POST /vouchers/templates: 409 DUPLICATE (body.codePrefix)
export async function createTemplate(input: TemplateInput) {
  const { body } = await apiRequest<ManagedTemplate>('/vouchers/templates', { method: 'POST', body: input })
  return body.data
}
// PUT /vouchers/templates/{id}: 409 INVALID_STATE reason TEMPLATE_LOCKED
export async function updateTemplate(id: string, input: TemplateInput) {
  const { body } = await apiRequest<ManagedTemplate>(`/vouchers/templates/${id}`, { method: 'PUT', body: input })
  return body.data
}
// PATCH /vouchers/templates/{id}/status
export async function setTemplateStatus(id: string, action: 'activate' | 'pause') {
  const { body } = await apiRequest<ManagedTemplate>(`/vouchers/templates/${id}/status`, { method: 'PATCH', body: { action } })
  return body.data
}
