import { apiRequest } from './client'
import { toQuery } from './query'

// docs-api/notifications.yaml → components.schemas.NotificationType
// APPROVAL = Cảnh báo Boss & Phê duyệt (M14 bản Boss)
export type NotificationType = 'POINT_EARN' | 'POINT_SPEND' | 'VOUCHER' | 'EXPIRING' | 'CAMPAIGN' | 'APPROVAL' | 'SYSTEM'

// ALERT: cảnh báo bất thường gửi ADMIN (F1)
export type NotificationReferenceType = 'POINT_TRANSACTION' | 'REWARD_REDEMPTION' | 'CUSTOMER_VOUCHER' | 'CAMPAIGN' | 'POINT_ADJUSTMENT_REQUEST' | 'INVOICE' | 'CUSTOMER' | 'ALERT' | 'ATTENDANCE_REQUEST' | 'ATTENDANCE_DEVICE' | 'ATTENDANCE_RELIEF' | 'SHIFT_SWAP' | 'DOUBLE_SHIFT' | 'LATE_REQUEST' | 'TASK' | 'OPEN_SHIFT' | 'WORK_SHIFT' | 'PENALTY'

// Tình trạng yêu cầu điều chỉnh điểm gắn với thông báo (chỉ người có quyền duyệt mới nhận)
export type NotificationApproval = { requestId: string; status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED'; points: number; requiresOtp: boolean; selfRequested: boolean }

// components.schemas.Notification
export type AppNotification = {
  id: string
  type: NotificationType
  title: string
  message: string
  referenceType: NotificationReferenceType | null // mở đúng màn khi bấm vào
  referenceId: string | null
  referenceCode: string | null // mã RED-..., mã voucher...
  isRead: boolean
  readAt: string | null
  isStarred: boolean
  archivedAt?: string | null // null = chưa lưu trữ
  approval?: NotificationApproval | null
  createdAt: string // ISO 8601 UTC
}

export type NotificationCounts = { all: number; unread: number; starred: number; archived?: number }

// counts đếm trên toàn bộ thông báo của người đăng nhập (không theo type/q)
export type NotificationListMeta = { page: number; limit: number; total: number; counts: NotificationCounts; pendingApprovals?: number | null }

export type NotificationTab = 'all' | 'unread' | 'starred' | 'archived'

export type ListNotificationsQuery = {
  tab?: NotificationTab
  type?: NotificationType
  q?: string
  page?: number
  limit?: number // tối đa 100
}

// GET /notifications (listNotifications, UC-53). Lỗi: 400 VALIDATION_ERROR, 401.
export async function listNotifications(query: ListNotificationsQuery = {}, signal?: AbortSignal) {
  const { body } = await apiRequest<AppNotification[], NotificationListMeta>(`/notifications${toQuery(query)}`, { signal })
  return { items: body.data, meta: body.meta as NotificationListMeta }
}

// PATCH /notifications/:id/read (markNotificationRead). Lỗi: 404 NOT_FOUND.
export async function markNotificationRead(id: string) {
  const { body } = await apiRequest<AppNotification>(`/notifications/${id}/read`, { method: 'PATCH' })
  return body.data
}

// PATCH /notifications/read-all (markAllNotificationsRead)
export async function markAllNotificationsRead() {
  const { body } = await apiRequest<{ updated: number; unread: 0 }>('/notifications/read-all', { method: 'PATCH' })
  return body.data
}

// PATCH /notifications/:id/star (starNotification). Lỗi: 400, 404 NOT_FOUND.
export async function starNotification(id: string, starred: boolean) {
  const { body } = await apiRequest<AppNotification>(`/notifications/${id}/star`, { method: 'PATCH', body: { starred } })
  return body.data
}

// PATCH /notifications/:id/archive (M14). Lỗi: 400, 404.
export async function archiveNotification(id: string, archived: boolean) {
  const { body } = await apiRequest<AppNotification>(`/notifications/${id}/archive`, { method: 'PATCH', body: { archived } })
  return body.data
}

// POST /notifications/cleanup: đã đọc, không gắn sao, > 30 ngày → lưu trữ
export async function cleanupNotifications() {
  const { body } = await apiRequest<{ archived: number; olderThanDays: number }>('/notifications/cleanup', { method: 'POST' })
  return body.data
}

// UC-B07: kênh nhận thông báo (Boss, settings.manage)
export type NotificationChannels = { posBell: boolean; zaloZns: boolean; telegram: boolean }
export async function getNotificationChannels(signal?: AbortSignal) {
  const { body } = await apiRequest<NotificationChannels>('/notifications/channels', { signal })
  return body.data
}
export async function updateNotificationChannels(input: NotificationChannels) {
  const { body } = await apiRequest<NotificationChannels>('/notifications/channels', { method: 'PUT', body: input })
  return body.data
}
