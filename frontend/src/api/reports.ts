import { API_BASE, ApiError, apiRequest, freshAccessToken } from './client'
import { toQuery } from './query'

// docs-api/reports.yaml → components.schemas.Dashboard (UC-54, màn M30)

export type DashboardRange = 'today' | '7d' | '30d' | 'custom'

export type DashboardQuery = {
  range: DashboardRange
  from?: string // YYYY-MM-DD, bắt buộc khi custom
  to?: string
}

export type DashboardCampaign = {
  id: string
  name: string
  description: string
  claimMode: 'FREE' | 'POINTS'
  pointsRequired: number
  claimStartAt: string
  claimEndAt: string
  totalQuantity: number
  remainingQuantity: number
  issuedCount: number
  usedCount: number
  usageRate: number // %, đã dùng / đã phát
}

export type DashboardTopCustomer = {
  id: string
  customerCode: string
  fullName: string
  phone: string // luôn bị che: 0903***882
  customerTier: string
  pointsEarned: number // điểm tích trong kỳ
  pointBalance: number
  totalSpent: number // VND, từ trước tới nay
}

export type DashboardActivity = {
  id: string
  transactionCode: string
  type: string // PointTransaction.type
  points: number
  description: string
  customer: { id: string; fullName: string; customerCode: string } | null
  createdAt: string
}

export type Dashboard = {
  period: { range: DashboardRange; from: string; to: string; days: number; previousFrom: string; previousTo: string }
  generatedAt: string
  isEmpty: boolean // kỳ chưa có dữ liệu → trạng thái rỗng + 3 bước khởi động
  customers: {
    total: number
    new: number
    newPrevious: number
    newChangePercent: number | null
    active: number
    activePrevious: number
    activeChangePercent: number | null
  }
  // Chưa có module hoá đơn: available = false, số liệu 0, mảng rỗng
  revenue: {
    available: boolean
    total: number
    invoiceCount: number
    averagePerInvoice: number
    previousTotal: number
    changePercent: number | null
    hourly: unknown[]
    breakdown: unknown[]
    byArea: unknown[]
  }
  points: {
    issued: number
    spent: number
    transactionCount: number
    issuedPrevious: number
    spentPrevious: number
    issuedChangePercent: number | null
    spentChangePercent: number | null
  }
  campaigns: DashboardCampaign[]
  topCustomers: DashboardTopCustomer[]
  recentActivities: DashboardActivity[]
  setup: { pointConfig: boolean; pos: boolean; campaign: boolean; done: number; total: number }
}

// GET /reports/dashboard (getDashboard), quyền report.full (Boss).
// Lỗi: 400 VALIDATION_ERROR (details query.*), 401, 403 FORBIDDEN.
export async function getDashboard(query: DashboardQuery, signal?: AbortSignal) {
  const { body } = await apiRequest<Dashboard>(`/reports/dashboard${toQuery(query)}`, { signal })
  return body.data
}

// ---------------- M31: báo cáo chuyên sâu & xuất dữ liệu (docs-api/reports.yaml) ----------------
export type Granularity = 'day' | 'week' | 'month'
export type ReportFilters = { from?: string; to?: string; granularity?: Granularity; area?: 'POCKET' | 'CARAM' | 'LOUNGE' }
export type ChurnCustomer = { id: string; customerCode: string; fullName: string; customerTier: string; phone: string; totalSpent: number; lastVisitAt: string; daysSinceVisit: number }
export type CustomerReport = {
  range: { from: string; to: string; granularity: Granularity }
  kpis: { activeCustomers: number; newCustomers: number; returningCustomers: number; retentionRate: number | null; averageVisits: number; newRegistrations: number }
  chart: { start: string; newCustomers: number; returningCustomers: number }[]
  churn: { thresholdDays: number; total: number; items: ChurnCustomer[] }
}
export type PointsReport = {
  range: { from: string; to: string }
  points: { outstanding: number; pointValue: number; liability: number; issued: number; spent: number; refunded: number; reversed: number }
  topRewards: { rank: number; rewardId: string; name: string; count: number; points: number }[]
  redemptionTotal: number
  vouchers: { issued: number; redeemed: number; burnRate: number | null; discountTotal: number }
  campaigns: { campaignId: string; code: string | null; name: string; issued: number; redeemed: number; burnRate: number | null }[]
}
export type ExportScope = 'CUSTOMERS' | 'CHURN' | 'POINTS' | 'VOUCHERS'
export type ReportExportJob = { id: string; status: 'PROCESSING' | 'DONE' | 'FAILED'; progress: number; rowCount: number; format: 'xlsx' | 'csv'; scopes: ExportScope[]; filename: string | null; error: string | null; createdAt: string }
export type ReportScheduleInput = { enabled: boolean; time: string; frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY'; recipients: string[]; format: 'xlsx' | 'csv'; scopes: ExportScope[] }
export type ReportSchedule = ReportScheduleInput & { lastSentAt: string | null }

const filterQuery = (f: ReportFilters) => toQuery(f)

// GET /reports/customers | /points
export async function getCustomerReport(f: ReportFilters, signal?: AbortSignal) {
  return (await apiRequest<CustomerReport>(`/reports/customers${filterQuery(f)}`, { signal })).body.data
}
export async function getPointsReport(f: ReportFilters, signal?: AbortSignal) {
  return (await apiRequest<PointsReport>(`/reports/points${filterQuery(f)}`, { signal })).body.data
}
// POST /reports/churn/campaign → bản nháp chiến dịch kích cầu (mở wizard M27)
export async function createChurnCampaign() {
  return (await apiRequest<{ id: string; name: string; targetCustomerCount: number }>('/reports/churn/campaign', { method: 'POST' })).body.data
}
// POST /reports/exports (202) → GET /reports/exports/{id} → /download
export async function startReportExport(input: { format: 'xlsx' | 'csv'; scopes: ExportScope[]; filters: ReportFilters }) {
  return (await apiRequest<ReportExportJob>('/reports/exports', { method: 'POST', body: input })).body.data
}
export async function getReportExport(id: string) {
  return (await apiRequest<ReportExportJob>(`/reports/exports/${id}`)).body.data
}
export async function downloadReportExport(id: string) {
  const token = await freshAccessToken()
  let res: Response
  try {
    res = await fetch(`${API_BASE}/reports/exports/${id}/download`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new ApiError(res.status, json?.error ?? { code: 'INTERNAL_ERROR', message: 'Tải file thất bại' }, res.headers.get('X-Request-Id'))
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'bao-cao.xlsx'
  return { blob: await res.blob(), filename: name }
}
// GET / PUT /reports/schedule
export async function getReportSchedule(signal?: AbortSignal) {
  return (await apiRequest<ReportSchedule>('/reports/schedule', { signal })).body.data
}
export async function updateReportSchedule(input: ReportScheduleInput) {
  return (await apiRequest<ReportSchedule>('/reports/schedule', { method: 'PUT', body: input })).body.data
}