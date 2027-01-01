import { apiRequest } from './client'
import { toQuery } from './query'

// docs-api/catalog.yaml: chỉ còn đọc tình trạng bàn cho Dashboard quầy. Màn "Bảng giá & Bàn chơi" đã bỏ 01/01/2027.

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

export async function listTables(query: { area?: TableArea } = {}, signal?: AbortSignal) {
  const { body } = await apiRequest<PlayTable[], { summary: TableSummary }>(`/catalog/tables${toQuery(query)}`, { signal })
  return { items: body.data, summary: (body.meta as { summary: TableSummary }).summary }
}
