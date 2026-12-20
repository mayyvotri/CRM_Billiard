import { apiRequest } from './client'
import type { AuthTokens } from './auth'

// docs-api/stores.yaml: nhiều quán (chốt 14/12/2026).
// Admin: quản lý quán + tài khoản chủ quán. Khách: một đăng nhập, mỗi quán một thẻ hội viên riêng (điểm không cộng dồn).

export type StoreStatus = 'ACTIVE' | 'LOCKED'

export type StoreOwner = {
  id: string
  fullName: string
  email: string
  phone: string | null
  status: string
  lastLoginAt: string | null
  mustChangePassword: boolean
}

// components.schemas.Store (bản Admin, có thống kê tổng hợp, không có dữ liệu cá nhân của khách)
export type Store = {
  id: string
  code: string // CH001…
  name: string
  address: string | null
  phone: string | null
  status: StoreStatus
  lockReason: string | null
  lockedAt: string | null
  owner: StoreOwner | null
  stats: { customers: number; staff: number; revenueThisMonth: number; invoicesThisMonth: number }
  createdAt: string
}

export type StoreListMeta = { page: number; limit: number; total: number; summary: { total: number; active: number; locked: number } }

// Quán đang mở (đăng ký / tham gia quán)
export type PublicStore = { id: string; code: string; name: string; address: string | null; phone: string | null; logoUrl?: string | null }

// GET /me/stores: mọi quán đang mở + thẻ hội viên của tôi ở quán đó
export type MyStore = PublicStore & {
  isMember: boolean
  isCurrent: boolean
  membership: { customerId: string; customerCode: string; pointBalance: number; customerTier: string } | null
}

export type CreateStoreInput = {
  name: string
  address?: string
  phone?: string
  owner: { fullName: string; email: string; phone: string; password?: string }
}
export type UpdateStoreInput = { name?: string; address?: string | null; phone?: string | null }

// ---- Admin ----

// GET /stores (quyền store.manage)
export async function listStores(params: { page?: number; limit?: number; q?: string; status?: StoreStatus } = {}, signal?: AbortSignal) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v))
  const { body } = await apiRequest<Store[], StoreListMeta>(`/stores${qs.size ? `?${qs}` : ''}`, { signal })
  return { items: body.data, meta: body.meta as StoreListMeta }
}

// POST /stores: mở quán + tài khoản chủ quán. Không gửi owner.password → tempPassword (chỉ hiện 1 lần).
// Lỗi: 400 VALIDATION_ERROR, 409 DUPLICATE (email / SĐT chủ quán đã dùng)
export async function createStore(input: CreateStoreInput) {
  const { body } = await apiRequest<{ store: Store; tempPassword: string | null }>('/stores', { method: 'POST', body: input })
  return body.data
}

// PATCH /stores/:id
export async function updateStore(id: string, input: UpdateStoreInput) {
  const { body } = await apiRequest<Store, { changed: boolean }>(`/stores/${id}`, { method: 'PATCH', body: input })
  return { store: body.data, changed: body.meta?.changed ?? true }
}

// PATCH /stores/:id/status: khoá (bắt buộc lý do; đăng xuất chủ quán + nhân viên) / mở khoá
export async function setStoreStatus(id: string, status: StoreStatus, reason?: string) {
  const { body } = await apiRequest<Store, { changed: boolean; revokedSessions: number }>(`/stores/${id}/status`, {
    method: 'PATCH',
    body: { status, ...(reason ? { reason } : {}) },
  })
  return { store: body.data, revokedSessions: body.meta?.revokedSessions ?? 0 }
}

// POST /stores/:id/owner: đổi chủ quán – chủ cũ bị khoá vĩnh viễn; không gửi password → tempPassword (hiện 1 lần).
// Lỗi: 400 VALIDATION_ERROR, 409 DUPLICATE (email / SĐT đã dùng), 404
export async function changeStoreOwner(id: string, input: { fullName: string; email: string; phone: string; password?: string; reason: string }) {
  const { body } = await apiRequest<{ store: Store; tempPassword: string | null }>(`/stores/${id}/owner`, { method: 'POST', body: input })
  return body.data
}

// ---- Công khai / khách ----

// GET /stores/public (không cần đăng nhập)
export async function listPublicStores(signal?: AbortSignal) {
  const { body } = await apiRequest<PublicStore[]>('/stores/public', { auth: false, signal })
  return body.data
}

// GET /me/stores
export async function listMyStores(signal?: AbortSignal) {
  const { body } = await apiRequest<MyStore[]>('/me/stores', { signal })
  return body.data
}

// POST /me/stores/:storeId/switch → token mới cho quán đó. 404 NOT_MEMBER
export async function switchStore(storeId: string) {
  const { body } = await apiRequest<AuthTokens>(`/me/stores/${storeId}/switch`, { method: 'POST' })
  return body.data
}

// POST /me/stores/:storeId/join → thẻ hội viên mới (0 điểm) + token của quán đó.
// Lỗi: 409 DUPLICATE (ALREADY_MEMBER | PHONE_TAKEN), 400 VALIDATION_ERROR (chưa có SĐT)
export async function joinStore(storeId: string) {
  const { body } = await apiRequest<AuthTokens>(`/me/stores/${storeId}/join`, { method: 'POST' })
  return body.data
}
