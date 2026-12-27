import { createContext } from 'react'
import { ApiError } from '../../api/client'
import type { CounterCategory } from '../../api/invoices'
import type { PointConfig } from '../../api/points'

// Hàm dùng chung cho hộp thoại quản trị (tách khỏi adminUi.tsx để giữ fast refresh: file component chỉ export component).

export const genericError = (err: unknown, forbidden = 'Bạn không có quyền thực hiện thao tác này.') =>
  err instanceof ApiError
    ? err.code === 'FORBIDDEN'
      ? forbidden
      : err.code === 'NETWORK_ERROR'
        ? 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.'
        : err.code === 'NOT_FOUND'
          ? 'Không tìm thấy dữ liệu, có thể đã bị thay đổi. Vui lòng tải lại.'
          : (err.message && err.code !== 'INTERNAL_ERROR' ? err.message : 'Có lỗi xảy ra, vui lòng thử lại.')
    : 'Có lỗi xảy ra, vui lòng thử lại.'

export const inputCls = (invalid = false) =>
  `w-full rounded-lg bg-surface-container-lowest px-3.5 py-2.5 text-body-sm text-on-surface ring-1 focus:ring-2 focus:outline-none ${
    invalid ? 'ring-error' : 'ring-surface-container-highest focus:ring-primary-container'
  }`

// Bấm 1 thông báo ở phía quản trị (M14 bản Boss / Staff) → màn liên quan; null = không có màn để mở.
// CUSTOMER mở chi tiết khách theo referenceId (xử lý riêng ở nơi gọi).
export function adminNotificationTarget(
  n: { type: string; referenceType: string | null },
  isBoss: boolean,
): 'pointApprovals' | 'points' | 'rewards' | 'campaigns' | 'shiftBoard' | 'rosterWeek' | 'shiftSwap' | 'mySchedule' | 'taskBoard' | 'myTasks' | null {
  switch (n.referenceType) {
    case 'POINT_ADJUSTMENT_REQUEST':
      return isBoss ? 'pointApprovals' : null
    case 'POINT_TRANSACTION':
      return isBoss ? 'points' : null
    case 'REWARD_REDEMPTION':
      return 'rewards'
    case 'CAMPAIGN':
      return isBoss ? 'campaigns' : null
    // Máy chấm công lạ / dùng máy người khác, đơn chờ duyệt: chủ quán + quản lý (nhân viên nhận kết quả đơn thì type = SYSTEM)
    case 'ATTENDANCE_DEVICE':
    case 'ATTENDANCE_REQUEST':
      return n.type === 'APPROVAL' ? 'shiftBoard' : null
    // Đổi ca: quản lý duyệt ở Xếp lịch tuần; nhân viên xem / trả lời ở màn Đổi ca
    case 'SHIFT_SWAP':
      return n.type === 'APPROVAL' ? 'rosterWeek' : 'shiftSwap'
    // Làm 2 ca trong ngày: quản lý duyệt ở Xếp lịch tuần; nhân viên xem lịch của mình
    case 'DOUBLE_SHIFT':
      return n.type === 'APPROVAL' ? 'rosterWeek' : 'mySchedule'
    // Xin đến trễ: quản lý xếp người ở Quản lý chấm công; nhân viên xem ở Lịch làm việc
    case 'LATE_REQUEST':
      return n.type === 'APPROVAL' ? 'shiftBoard' : 'mySchedule'
    // Nhiệm vụ: quản lý giao / duyệt ở Quản lý nhiệm vụ; nhân viên xem ở Nhiệm vụ
    case 'TASK':
      return n.type === 'APPROVAL' ? 'taskBoard' : 'myTasks'
  }
  return null
}

// Màn "Tích & Đổi điểm" (PointDesk)
/** Điểm dự kiến (chỉ hiển thị, backend tính thật): nhóm phải nằm trong eligibleCategories (rỗng = mọi nhóm), đạt mức tối thiểu. */
export function estimatePoints(config: Pick<PointConfig, 'conversionAmount' | 'pointsPerUnit' | 'minimumEligibleAmount' | 'eligibleCategories'> | null, amount: number, category: CounterCategory) {
  if (!config || amount <= 0) return 0
  if (config.eligibleCategories.length && !config.eligibleCategories.includes(category)) return 0
  if (amount < config.minimumEligibleAmount) return 0
  return Math.floor(amount / config.conversionAmount) * config.pointsPerUnit
}

// Điều hướng sang màn chi tiết (App cung cấp): dùng cho ô tìm nhanh trên header quản trị
// tab: mở sẵn tab của hồ sơ khách (vd 'vouchers' khi tìm theo mã voucher)
export type AdminNav = { openCustomer?: (customerId: string, tab?: 'points' | 'invoices' | 'vouchers' | 'redemptions') => void; openStore?: (storeId: string) => void }
export const AdminNavContext = createContext<AdminNav>({})

// Bỏ dấu tiếng Việt để so khớp tên chức năng ("tich diem" khớp "Tích điểm")
export const foldVi = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
