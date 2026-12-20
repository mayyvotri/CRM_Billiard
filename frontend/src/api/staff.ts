import { apiRequest } from './client'
import { toQuery } from './query'

// docs-api/staff.yaml → getStaffDashboard (M36, UC-B09). Quyền report.shift (Staff); Boss/Customer → 403.

export type StaffDashboardRange = 'shift' | 'today' | '7d'

export type Change = { value: number; previous: number; changePercent: number | null }

export type CustomerBrief = { id: string; customerCode: string; fullName: string; phone: string } | null // phone luôn bị che

export type StaffTask =
  | { type: 'PENDING_INVOICE'; id: string; invoiceCode: string; area: string | null; tableCode: string | null; summary: string; totalAmount: number; createdAt: string }
  | { type: 'UNATTACHED_INVOICE'; id: string; invoiceCode: string; area: string | null; tableCode: string | null; totalAmount: number; paidAt: string; attachDeadline: string }
  | { type: 'REDEMPTION_PICKUP'; id: string; redemptionCode: string; rewardName: string | null; customer: CustomerBrief; pickupDeadline: string; createdAt: string }
  | {
      type: 'ADJUSTMENT_REQUEST'
      id: string
      status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED'
      points: number
      reason: string
      reviewNote: string | null
      customer: CustomerBrief
      createdAt: string
      reviewedAt: string | null
    }
  | {
      type: 'RESERVATION_SOON'
      id: string // id bàn
      tableCode: string
      area: string
      customerName: string
      phone: string | null // đã che
      reserveAt: string
      depositAmount: number
      note: string | null
    }

export type StaffActivity = {
  type: 'INVOICE_PAID' | 'VOUCHER_REDEEMED' | 'GIFT_HANDED' | 'CUSTOMER_CREATED' | 'ADJUSTMENT_REQUESTED'
  at: string
  referenceId: string
  referenceCode: string | null
  name?: string | null
  area?: string | null
  tableCode?: string | null
  amount?: number
  paymentMethod?: string | null
  points?: number
  status?: string
  customer: CustomerBrief
}

export type StaffCampaign = {
  id: string
  code: string | null
  name: string
  description: string
  claimMode: 'FREE' | 'POINTS'
  pointsRequired: number
  claimEndAt: string | null
  remainingQuantity: number
  voucher: { name: string; discountType: 'PERCENT' | 'FIXED'; discountValue: number; maxDiscountAmount: number | null } | null
}

export type AreaTables = { total: number; available: number; playing: number; reserved: number; maintenance: number }
export type TableSummary = AreaTables & { areas: Partial<Record<'POCKET' | 'CARAM', AreaTables>> }

export type ChartBucket = { startAt: string; label: string; invoices: number; revenue: number; future: boolean; current: boolean }

export type StaffDashboard = {
  staff: { id: string; fullName: string | null; employeeCode: string | null; position: string | null }
  shift: { id: string; name: string; shiftDate: string; startAt: string; endAt: string | null; status: 'OPEN' | 'CLOSED'; workedMinutes: number } | null
  period: { range: StaffDashboardRange; effectiveRange: StaffDashboardRange; from: string; to: string; previousFrom: string; previousTo: string }
  kpis: {
    paidInvoices: Change & { pendingCount: number }
    revenue: Change & { cash: number; transfer: number; other: number }
    membersServed: Change & { newMembers: number }
    handedOut: Change & { vouchers: number; gifts: number }
  }
  chart: { granularity: 'hour' | 'day'; peakStartAt: string | null; buckets: ChartBucket[] }
  // Tình trạng bàn chơi (TC-M36-10), cùng cách đếm với summary của GET /catalog/tables
  tables: TableSummary
  tasks: StaffTask[]
  activities: StaffActivity[]
  campaigns: StaffCampaign[]
  generatedAt: string
}

// GET /staff/dashboard?range=shift|today|7d. Lỗi: 400 VALIDATION_ERROR, 401, 403 FORBIDDEN.
export async function getStaffDashboard(range: StaffDashboardRange, signal?: AbortSignal) {
  const { body } = await apiRequest<StaffDashboard>(`/staff/dashboard${toQuery({ range })}`, { signal })
  return body.data
}
