import { apiRequest } from './client'

// Hóa đơn (UC-17…UC-20, UC-62). Hiện màn M36 dùng: tìm nhanh hóa đơn (TC-M36-24) và gắn khách
// vào hóa đơn đã thanh toán (TC-M36-12). Backend: src/routes/invoice.routes.js.

export type InvoiceStatus = 'PENDING' | 'PAID' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'CANCELLED'

export type InvoiceSummary = {
  id: string
  invoiceCode: string
  status: InvoiceStatus
  customer: { id: string; customerCode: string; fullName: string; phone: string } | null
  area: string | null
  tableCode: string | null
  totalAmount: number
  paymentMethod: string | null
  paidAt: string | null
  // Còn gắn khách được không (null = đã có khách / chưa thanh toán / đã hủy)
  attach: { deadline: string; expired: boolean; remainingMinutes: number } | null
  createdAt: string
}

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  PENDING: 'đang lưu tạm',
  PAID: 'đã thanh toán',
  PARTIALLY_REFUNDED: 'hoàn tiền một phần',
  REFUNDED: 'đã hoàn tiền',
  CANCELLED: 'đã hủy',
}

export async function listInvoices(query: { q?: string; status?: InvoiceStatus; mine?: boolean; page?: number; limit?: number }, signal?: AbortSignal) {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params.set(k, String(v))
  const qs = params.toString()
  const { body } = await apiRequest<InvoiceSummary[], { page: number; limit: number; total: number }>(`/invoices${qs ? `?${qs}` : ''}`, { signal })
  return { items: body.data, meta: body.meta }
}

// ---- Tích điểm tại quầy (màn "Tích & Đổi điểm"): tạo hóa đơn 1 dòng tổng tiền rồi thanh toán ----
export type CounterCategory = 'TABLE_POCKET' | 'TABLE_CARAM' | 'DRINK' | 'FOOD' | 'OTHER'
export type PaymentMethod = 'CASH' | 'TRANSFER' | 'CARD'
export type CreateInvoiceInput = {
  customerId: string | null
  area: 'POCKET' | 'CARAM' | null
  items: { name: string; category: CounterCategory; quantity: number; unitPrice: number }[]
  note?: string
}
// Trường dùng ở màn quầy (backend trả thêm nhiều trường khác)
export type InvoiceDetail = InvoiceSummary & { pointsPreview: number | null; earnedPoints: number }

/** POST /invoices (UC-17): bắt buộc Idempotency-Key; tổng tiền / điểm dự kiến do backend tính. */
export async function createInvoice(input: CreateInvoiceInput, idempotencyKey: string) {
  const { body } = await apiRequest<InvoiceDetail>('/invoices', { method: 'POST', body: input, idempotencyKey })
  return body.data
}

export type PayResult = InvoiceDetail & { alreadyPaid: boolean; pointsEarned: number; pointBalance: number | null }

/** POST /invoices/{id}/pay (UC-19): PAID + tự cộng điểm 1 lần. Bấm lại cùng key → phát lại kết quả cũ. */
export async function payInvoice(id: string, paymentMethod: PaymentMethod, idempotencyKey: string) {
  const { body } = await apiRequest<PayResult>(`/invoices/${id}/pay`, { method: 'POST', body: { paymentMethod }, idempotencyKey })
  return body.data
}

/** UC-62: gắn hội viên (theo SĐT hoặc customerId) vào hóa đơn đã thanh toán. idempotencyKey giữ nguyên khi bấm lại. */
export async function attachCustomer(id: string, input: { phone?: string; customerId?: string; reason?: string }, idempotencyKey: string) {
  const { body } = await apiRequest<InvoiceSummary & { pointsEarned: number }>(`/invoices/${id}/attach-customer`, { method: 'POST', body: input, idempotencyKey })
  return body.data
}

// ---- Mã QR tích điểm (01/01/2027): quầy nhập số tiền, khách quét 1 lần để nhận điểm ----
export type EarnQr = { invoiceId: string; invoiceCode: string; amount: number; points: number; code: string; expiresAt: string }

/** POST /invoices/earn-qr. Lỗi 409: NO_CONFIG (quán chưa đặt quy tắc tích điểm) | ZERO_POINTS (số tiền quá nhỏ) */
export async function createEarnQr(amount: number, idempotencyKey: string) {
  const { body } = await apiRequest<EarnQr>('/invoices/earn-qr', { method: 'POST', body: { amount }, idempotencyKey })
  return body.data
}

export type EarnQrStatus = 'WAITING' | 'CLAIMED' | 'EXPIRED' | 'CANCELLED'
type Brief = { id: string; fullName: string } | null
export type EarnQrItem = Omit<EarnQr, 'code'> & { code: string | null; status: EarnQrStatus; createdAt: string; claimedAt: string | null; cancelledAt: string | null; staff: Brief; cancelledBy: Brief; customer: Brief }
export type EarnQrDay = { date: string; totals: Record<'created' | 'claimed' | 'waiting' | 'expired' | 'cancelled', { count: number; amount: number; points: number }>; items: EarnQrItem[] }

/** GET /invoices/earn-qr: mã tạo trong 1 ngày + tổng (quầy, chủ quán, quản lý). code chỉ có ở mã chưa quét do chính mình tạo */
export async function listEarnQrs(date: string, signal?: AbortSignal) {
  const { body } = await apiRequest<EarnQrDay>(`/invoices/earn-qr?date=${date}`, { signal })
  return body.data
}

export async function getInvoice(id: string, signal?: AbortSignal) {
  const { body } = await apiRequest<InvoiceDetail>(`/invoices/${id}`, { signal })
  return body.data
}

export async function cancelInvoice(id: string, reason: string) {
  const { body } = await apiRequest<InvoiceDetail>(`/invoices/${id}/cancel`, { method: 'POST', body: { reason } })
  return body.data
}
