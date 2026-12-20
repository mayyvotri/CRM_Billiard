import type { PointTransactionType } from '../../api/me'
import type { AppNotification, NotificationType } from '../../api/notifications'

// Hàm định dạng + hằng số dùng chung cho các màn khách hàng (Trang chủ, Ví điểm)

export const TZ = 'Asia/Ho_Chi_Minh'

// Thông báo theo error.code (mục 8.5). UNAUTHENTICATED xử lý riêng: quay về đăng nhập.
export const ERROR_MESSAGES: Record<string, string> = {
  FORBIDDEN: 'Trang này chỉ dành cho khách hàng.',
  NOT_FOUND: 'Không tìm thấy hồ sơ hội viên của bạn. Nếu bạn chưa tham gia quán nào, bấm "Chọn quán" ở góc trên để tham gia.',
  ACCOUNT_LOCKED: 'Tài khoản đang bị khóa, vui lòng liên hệ quán.',
  NETWORK_ERROR: 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.',
  VALIDATION_ERROR: 'Bộ lọc không hợp lệ, vui lòng chọn lại.',
}
export const DEFAULT_ERROR = 'Có lỗi xảy ra, vui lòng thử lại.'

// Hạng thành viên (docs-api/tiers.yaml): tên cố định, chủ quán chỉ đặt ngưỡng điểm + quyền lợi
export const TIER_LABEL: Record<string, string> = { MEMBER: 'Member', SILVER: 'Bạc', GOLD: 'Vàng', PLATINUM: 'Bạch kim' }
export const tierLabel = (tier: string) => TIER_LABEL[tier] ?? tier

export const fmtPoints = (n: number) => new Intl.NumberFormat('vi-VN').format(n)
// Dấu trừ dùng ký tự "−" (U+2212) như Stitch
export const fmtSigned = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtPoints(Math.abs(n))} điểm`

export const fmtDateTime = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', {
    timeZone: TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso))

export const fmtDate = (iso: string | Date) =>
  new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(
    new Date(iso),
  )

export const fmtTime = (iso: string) =>
  new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(
    new Date(iso),
  )

// Khoá ngày theo giờ VN, dạng YYYY-MM-DD (để nhóm giao dịch theo ngày)
export const vnDateKey = (d: string | Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(d),
  )

// 0987654321 → "0987 654 321"
export const fmtPhone = (p: string) => (/^\d{10}$/.test(p) ? `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}` : p)

// Nhãn + icon cho từng loại giao dịch điểm (UC-29)
export const TX_META: Record<PointTransactionType, { label: string; icon: string }> = {
  EARN: { label: 'Tích điểm hóa đơn', icon: 'add' },
  REDEEM: { label: 'Đổi quà', icon: 'redeem' },
  CLAIM_VOUCHER: { label: 'Đổi điểm lấy voucher', icon: 'confirmation_number' },
  REVERSAL: { label: 'Thu hồi điểm do hoàn tiền', icon: 'undo' },
  REDEEM_REFUND: { label: 'Hoàn điểm đổi quà', icon: 'replay' },
  ADJUSTMENT: { label: 'Điều chỉnh điểm', icon: 'tune' },
  MERGE_IN: { label: 'Nhận điểm từ hồ sơ gộp', icon: 'merge' },
  MERGE_OUT: { label: 'Chuyển điểm khi gộp hồ sơ', icon: 'call_split' },
}
export const txMeta = (type: string) =>
  TX_META[type as PointTransactionType] ?? { label: type, icon: 'swap_vert' }

// Nút của chức năng chưa làm: vẫn hiện như Stitch nhưng không làm gì, báo "Sắp ra mắt"
export const COMING_SOON = { 'aria-disabled': true, title: 'Sắp ra mắt' } as const

// ---- Thông báo (M14) ----

// Nhóm thông báo theo Stitch: nhãn pill/badge, icon, màu ô icon + vạch nhấn bên trái thẻ chưa đọc
export const NOTIF_META: Record<NotificationType, { label: string; icon: string; tone: string; accent: string; dot: string }> = {
  POINT_EARN: { label: 'Cộng điểm', icon: 'add_circle', tone: 'bg-emerald-500/15 text-emerald-300', accent: 'bg-emerald-400', dot: 'bg-emerald-400' },
  POINT_SPEND: { label: 'Trừ / Đổi điểm', icon: 'redeem', tone: 'bg-error-container text-on-error-container', accent: 'bg-error', dot: 'bg-error' },
  VOUCHER: { label: 'Voucher & Khuyến mãi', icon: 'confirmation_number', tone: 'bg-tertiary-fixed text-on-tertiary-fixed-variant', accent: 'bg-tertiary', dot: 'bg-tertiary' },
  EXPIRING: { label: 'Sắp hết hạn', icon: 'hourglass_bottom', tone: 'bg-secondary-fixed text-on-secondary-fixed', accent: 'bg-secondary', dot: 'bg-secondary' },
  CAMPAIGN: { label: 'Chiến dịch mới', icon: 'rocket_launch', tone: 'bg-tertiary-container text-on-tertiary-container', accent: 'bg-tertiary-container', dot: 'bg-tertiary-container' },
  APPROVAL: { label: 'Cảnh báo Boss & Phê duyệt', icon: 'gpp_maybe', tone: 'bg-secondary-container text-on-secondary-container', accent: 'bg-secondary-container', dot: 'bg-secondary-container' },
  SYSTEM: { label: 'Hệ thống', icon: 'info', tone: 'bg-surface-container-high text-on-surface-variant', accent: 'bg-outline', dot: 'bg-outline' },
}
export const notifMeta = (type: string) => NOTIF_META[type as NotificationType] ?? NOTIF_META.SYSTEM

// Bấm vào thông báo → mở màn liên quan (null = không có màn để mở)
export function notificationTarget(n: Pick<AppNotification, 'type' | 'referenceType'>): 'wallet' | 'vouchers' | 'rewards' | null {
  switch (n.referenceType) {
    case 'POINT_TRANSACTION':
      return 'wallet'
    case 'REWARD_REDEMPTION':
      return 'rewards'
    case 'CUSTOMER_VOUCHER':
    case 'CAMPAIGN':
      return 'vouchers'
  }
  if (n.type === 'POINT_EARN' || n.type === 'POINT_SPEND') return 'wallet'
  if (n.type === 'VOUCHER' || n.type === 'CAMPAIGN') return 'vouchers'
  return null
}

// Thời gian tương đối so với lúc tải dữ liệu: "Vừa xong", "15 phút trước", "2 giờ trước", "Hôm qua · 19:10", "18/05/2026 · 16:30"
export function fmtRelative(iso: string, nowMs: number) {
  const diff = nowMs - Date.parse(iso)
  if (diff < 60_000) return 'Vừa xong'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} phút trước`
  const today = vnDateKey(new Date(nowMs))
  const day = vnDateKey(iso)
  if (day === today) return `${Math.floor(diff / 3_600_000)} giờ trước`
  const yesterday = vnDateKey(new Date(nowMs - 86_400_000))
  if (day === yesterday) return `Hôm qua · ${fmtTime(iso)}`
  return `${fmtDate(iso)} · ${fmtTime(iso)}`
}

// Báo cho chuông / Trung tâm thông báo tải lại sau khi đánh dấu đọc, gắn sao (đồng bộ 2 nơi)
export const NOTIFICATIONS_CHANGED = 'diemhen:notifications-changed'
export const emitNotificationsChanged = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED))

// Lời chào theo giờ Việt Nam
export function greeting(now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(now))
  if (hour >= 4 && hour < 11) return 'Chào buổi sáng'
  if (hour >= 11 && hour < 13) return 'Chào buổi trưa'
  if (hour >= 13 && hour < 18) return 'Chào buổi chiều'
  return 'Chào buổi tối'
}
