import { createContext, useEffect, useState } from 'react'
import { DEFAULT_GROUPS, listServiceGroups } from '../../api/points'
import type { ServiceGroup } from '../../api/points'
import { ApiError } from '../../api/client'
import type { CounterCategory } from '../../api/invoices'
import type { Wage, WageInput } from '../../api/payroll'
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
): 'pointApprovals' | 'points' | 'rewards' | 'campaigns' | 'shiftBoard' | 'rosterWeek' | 'mySchedule' | 'myPay' | 'taskBoard' | 'myTasks' | 'shiftSignup' | 'payroll' | 'employeeDashboard' | null {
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
    // Có người vào thay mình: về Dashboard để tan ca
    case 'ATTENDANCE_RELIEF':
      return 'employeeDashboard'
    // Đổi ca: quản lý duyệt ở Xếp lịch tuần; nhân viên xem / trả lời ngay trong Lịch làm việc
    case 'SHIFT_SWAP':
      return n.type === 'APPROVAL' ? 'rosterWeek' : 'mySchedule'
    // Làm 2 ca trong ngày: quản lý duyệt ở Xếp lịch tuần; nhân viên xem lịch của mình
    case 'DOUBLE_SHIFT':
      return n.type === 'APPROVAL' ? 'rosterWeek' : 'mySchedule'
    // Xin đến trễ: quản lý xếp người ở Quản lý chấm công; nhân viên xem ở Lịch làm việc
    case 'LATE_REQUEST':
      return n.type === 'APPROVAL' ? 'shiftBoard' : 'mySchedule'
    // Quản lý xếp / huỷ ca, trả lại ca sau khi mở khoá: xem Lịch làm việc
    case 'WORK_SHIFT':
      return 'mySchedule'
    // Có ca trống cần người: mở Đăng ký lịch để nhận
    case 'OPEN_SHIFT':
      return 'shiftSignup'
    // Bảng lương tháng: chủ quán + quản lý
    case 'PAYROLL':
      return 'payroll'
    // Phạt nhân viên: người bị phạt xem ở màn Lương, chủ quán + quản lý khác xem ở Lịch & Chấm công
    case 'PENALTY':
      return n.type === 'APPROVAL' ? 'shiftBoard' : 'myPay'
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

// Ô nhập mức lương (Lương nhân viên + thông tin nhân viên)
export type WageForm = { rate: string; overtime: string; night: boolean; from: string }
export const vnToday = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10)
export const wageFormOf = (w: Wage | null): WageForm => ({ rate: w ? String(w.hourlyRate) : '', overtime: w?.overtimeRate ? String(w.overtimeRate) : '', night: w?.nightShift ?? false, from: vnToday() })
/** Trả nội dung gửi máy chủ, hoặc câu báo lỗi */
export function parseWage(f: WageForm): WageInput | string {
  const ok = (n: number) => Number.isInteger(n) && n >= 1000
  if (!ok(Number(f.rate))) return 'Nhập mức lương cơ bản (số nguyên, tối thiểu 1.000đ/giờ)'
  if (f.overtime.trim() && !ok(Number(f.overtime))) return 'Lương tăng ca là số nguyên, tối thiểu 1.000đ/giờ (để trống nếu theo mức chung)'
  return { hourlyRate: Number(f.rate), overtimeRate: f.overtime.trim() ? Number(f.overtime) : null, nightShift: f.night, effectiveFrom: f.from }
}

// Nhóm dịch vụ của quán (có sẵn + chủ quán tự thêm). Chưa tải xong / lỗi → 4 nhóm có sẵn
export function useServiceGroups() {
  const [groups, setGroups] = useState<ServiceGroup[]>(DEFAULT_GROUPS)
  useEffect(() => {
    const ctrl = new AbortController()
    listServiceGroups(ctrl.signal)
      .then(setGroups)
      .catch(() => {})
    return () => ctrl.abort()
  }, [])
  return [groups, setGroups] as const
}
const GROUP_ICONS: Record<string, string> = { TABLE_POCKET: 'sports_esports', DRINK: 'local_cafe', FOOD: 'restaurant', OTHER: 'more_horiz' }
export const groupIcon = (g: ServiceGroup) => GROUP_ICONS[g.codes[0]] ?? 'sell'
/** Các nhóm ứng với mã đã lưu (2 mã giờ chơi → 1 nhóm) */
export const groupsOf = (codes: string[], groups: ServiceGroup[]) => groups.filter((g) => g.codes.some((c) => codes.includes(c)))
