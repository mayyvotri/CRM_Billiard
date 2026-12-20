import { apiRequest } from './client'
import { toQuery } from './query'

// docs-api/catalog.yaml (UC-B01, M18) – xem: Boss + Staff; sửa: Boss (settings.manage)

export type ServiceCategory = 'DRINK' | 'FOOD' | 'OTHER'
export type ServiceItemStatus = 'ACTIVE' | 'INACTIVE'

export type ServiceItem = {
  id: string
  sku: string
  name: string
  category: ServiceCategory
  unit: string
  unitPrice: number
  isPointEligible: boolean
  imageUrl: string | null
  status: ServiceItemStatus
  hasInvoices: boolean // true → chỉ ngừng bán, không xoá
  createdAt: string
  updatedAt: string
}

export type ServiceItemInput = {
  name: string
  sku?: string // trống → tự sinh
  category: ServiceCategory
  unit: string
  unitPrice: number
  isPointEligible: boolean
  imageUrl?: string | null
}

export type CatalogStats = { totalItems: number; activeItems: number; totalTables: number; activeTables: number; pocketTables: number; caramTables: number }
export type ItemListMeta = { page: number; limit: number; total: number; counts: Partial<Record<ServiceCategory, number>>; stats: CatalogStats }

export type TableArea = 'POCKET' | 'CARAM'
export type TableStatus = 'ACTIVE' | 'MAINTENANCE' | 'INACTIVE'
export type TableLiveStatus = 'AVAILABLE' | 'PLAYING' | 'RESERVED' | 'MAINTENANCE' | 'INACTIVE'

export type PlayTable = {
  id: string
  tableCode: string
  area: TableArea
  name: string
  description: string
  hourlyRate: number
  status: TableStatus
  liveStatus: TableLiveStatus
  maintenanceNote: string | null
  maintenanceUntil: string | null
  session: { invoiceId: string | null; invoiceCode: string | null; customerName: string | null; startAt: string; elapsedMinutes: number; guests: number } | null
  reservation: { customerId: string | null; customerName: string; phone: string | null; reserveAt: string; depositAmount: number; note: string | null } | null
}

export type AreaSummary = { total: number; available: number; playing: number; reserved: number; maintenance: number }
export type TableSummary = AreaSummary & { areas: Partial<Record<TableArea, AreaSummary>> }
export type TableInput = { tableCode: string; area: TableArea; name: string; description: string; hourlyRate: number }

export const CATEGORY_LABEL: Record<ServiceCategory, string> = { DRINK: 'Đồ uống F&B', FOOD: 'Đồ ăn nhẹ', OTHER: 'Phụ kiện & khác' }

export async function listCatalogItems(query: { q?: string; category?: ServiceCategory; status?: ServiceItemStatus; page?: number; limit?: number }, signal?: AbortSignal) {
  const { body } = await apiRequest<ServiceItem[], ItemListMeta>(`/catalog/items${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as ItemListMeta }
}
export async function createCatalogItem(input: ServiceItemInput) {
  return (await apiRequest<ServiceItem>('/catalog/items', { method: 'POST', body: input })).body.data
}
export async function updateCatalogItem(id: string, input: ServiceItemInput) {
  return (await apiRequest<ServiceItem>(`/catalog/items/${id}`, { method: 'PUT', body: input })).body.data
}
export async function setCatalogItemStatus(id: string, status: ServiceItemStatus) {
  return (await apiRequest<ServiceItem>(`/catalog/items/${id}/status`, { method: 'PATCH', body: { status } })).body.data
}
// 409 INVALID_STATE (HAS_INVOICES) khi món đã có hóa đơn
export async function deleteCatalogItem(id: string) {
  await apiRequest(`/catalog/items/${id}`, { method: 'DELETE' })
}
export async function uploadCatalogImage(dataUrl: string) {
  return (await apiRequest<{ url: string; publicId: string }>('/catalog/images', { method: 'POST', body: { dataUrl } })).body.data
}

export async function listTables(query: { area?: TableArea } = {}, signal?: AbortSignal) {
  const { body } = await apiRequest<PlayTable[], { summary: TableSummary }>(`/catalog/tables${toQuery(query)}`, { signal })
  return { items: body.data, summary: (body.meta as { summary: TableSummary }).summary }
}
export async function createTable(input: TableInput) {
  return (await apiRequest<PlayTable>('/catalog/tables', { method: 'POST', body: input })).body.data
}
export async function updateTable(id: string, input: TableInput) {
  return (await apiRequest<PlayTable>(`/catalog/tables/${id}`, { method: 'PUT', body: input })).body.data
}
export async function setTableStatus(id: string, input: { status: TableStatus; maintenanceNote?: string; maintenanceUntil?: string | null }) {
  return (await apiRequest<PlayTable>(`/catalog/tables/${id}/status`, { method: 'PATCH', body: input })).body.data
}
