import type { AdminPage } from '../admin/AdminLayout'

// Tài khoản nhân viên có 2 loại (chủ quán / quản lý chọn ở màn Tài khoản nhân viên), mỗi loại 1 dashboard + 1 menu,
// KHÔNG chuyển qua lại được:
// - counter  "Tài khoản quầy" (staffType COUNTER): Dashboard Quầy, quét voucher / OTP, hội viên, trao quà, giao dịch điểm
// - employee "Nhân viên" (staffType EMPLOYEE, mặc định): Dashboard Nhân viên, chấm công, lịch làm việc
// 23/12/2026: bỏ loại "Máy chấm công"; quản lý (nhân viên có shift.manage) hiện mã QR chấm công + quản lý chấm công,
// có staff.manage thì quản lý cả tài khoản nhân viên.
// Thông báo và Hồ sơ cá nhân: cả hai. Máy chủ cũng chặn theo loại tài khoản / quyền (403).
export type Workspace = 'counter' | 'employee'

const PAGES: Record<Workspace, AdminPage[]> = {
  counter: ['staffDashboard', 'counterScan', 'customers', 'rewards', 'points'],
  employee: ['employeeDashboard', 'myAttendance', 'mySchedule', 'shiftSignup', 'myPay'],
}
const HOME: Record<Workspace, AdminPage> = { counter: 'staffDashboard', employee: 'employeeDashboard' }
const SHARED_PAGES: AdminPage[] = ['notifications', 'profile']

type StaffLike = { staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }

export const workspaceOfUser = (user: StaffLike): Workspace => (user.staffType === 'COUNTER' ? 'counter' : 'employee')
export const staffHomePage = (user: StaffLike): AdminPage => HOME[workspaceOfUser(user)]
/** Quản lý (tài khoản Nhân viên có quyền shift.manage): Dashboard quản lý, Quản lý chấm công, Mã QR chấm công */
export const isShiftManager = (user: StaffLike) => workspaceOfUser(user) === 'employee' && !!user.canManageShifts
/** Quản lý tài khoản nhân viên thường (quyền staff.manage) */
export const isStaffManager = (user: StaffLike) => workspaceOfUser(user) === 'employee' && !!user.canManageStaff
/** Nhân viên được mở màn này không (màn của loại tài khoản khác → không) */
export const staffCanOpen = (user: StaffLike, page: AdminPage) =>
  SHARED_PAGES.includes(page) ||
  PAGES[workspaceOfUser(user)].includes(page) ||
  ((page === 'shiftBoard' || page === 'attendanceQr' || page === 'rosterSetup' || page === 'rosterWeek') && isShiftManager(user)) ||
  (page === 'staff' && isStaffManager(user))
