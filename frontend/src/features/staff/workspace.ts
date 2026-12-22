import type { AdminPage } from '../admin/AdminLayout'

// Tài khoản nhân viên có 3 loại (chủ quán chọn ở màn Tài khoản nhân viên, 22/12/2026), mỗi loại 1 dashboard + 1 menu,
// KHÔNG chuyển qua lại được:
// - counter  "Tài khoản quầy" (staffType COUNTER): Dashboard Quầy, quét voucher / OTP, hội viên, trao quà, giao dịch điểm
// - employee "Nhân viên" (staffType EMPLOYEE, mặc định): Dashboard Nhân viên, chấm công, lịch làm việc
// - kiosk    "Máy chấm công" (staffType KIOSK): chỉ màn Mã QR chấm công (máy tính bảng đặt ở quán)
// Thông báo và Hồ sơ cá nhân: cả ba. Máy chủ cũng chặn theo loại tài khoản (403).
export type Workspace = 'counter' | 'employee' | 'kiosk'

const PAGES: Record<Workspace, AdminPage[]> = {
  counter: ['staffDashboard', 'counterScan', 'customers', 'rewards', 'points'],
  employee: ['employeeDashboard', 'myAttendance', 'mySchedule'],
  kiosk: ['attendanceQr'],
}
const HOME: Record<Workspace, AdminPage> = { counter: 'staffDashboard', employee: 'employeeDashboard', kiosk: 'attendanceQr' }
const SHARED_PAGES: AdminPage[] = ['notifications', 'profile']

type StaffLike = { staffType?: 'COUNTER' | 'EMPLOYEE' | 'KIOSK' | null; canManageShifts?: boolean }

export const workspaceOfUser = (user: StaffLike): Workspace => (user.staffType === 'COUNTER' ? 'counter' : user.staffType === 'KIOSK' ? 'kiosk' : 'employee')
export const staffHomePage = (user: StaffLike): AdminPage => HOME[workspaceOfUser(user)]
/** Quản lý (tài khoản Nhân viên có quyền shift.manage): thêm màn Lịch & Chấm công (xếp ca, bảng công, duyệt công) */
export const isShiftManager = (user: StaffLike) => workspaceOfUser(user) === 'employee' && !!user.canManageShifts
/** Nhân viên được mở màn này không (màn của loại tài khoản khác → không) */
export const staffCanOpen = (user: StaffLike, page: AdminPage) =>
  SHARED_PAGES.includes(page) || PAGES[workspaceOfUser(user)].includes(page) || (page === 'shiftBoard' && isShiftManager(user))
