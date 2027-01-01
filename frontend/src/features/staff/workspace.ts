import type { AdminPage } from '../admin/AdminLayout'

// Tài khoản nhân viên có 2 loại (chủ quán / quản lý chọn ở màn Tài khoản nhân viên), mỗi loại 1 dashboard + 1 menu,
// KHÔNG chuyển qua lại được:
// - counter  "Tài khoản quầy" (staffType COUNTER): Dashboard Quầy, quét voucher / OTP, hội viên, trao quà, giao dịch điểm
// - employee "Nhân viên" (staffType EMPLOYEE, mặc định): Dashboard Nhân viên, chấm công, lịch làm việc
// 23/12/2026: bỏ loại "Máy chấm công"; quản lý (nhân viên có shift.manage) quản lý chấm công,
// có staff.manage thì quản lý cả tài khoản nhân viên. 30/12/2026: quản lý chỉ chấm công vào / ra, không có lịch và nhiệm vụ.
// Thông báo và Hồ sơ cá nhân: cả hai. Máy chủ cũng chặn theo loại tài khoản / quyền (403).
export type Workspace = 'counter' | 'employee'

const PAGES: Record<Workspace, AdminPage[]> = {
  counter: ['staffDashboard', 'counterScan', 'earnQr', 'customers', 'rewards', 'points'],
  employee: ['employeeDashboard', 'myAttendance', 'mySchedule', 'shiftSignup', 'myTasks', 'myPay'],
}
const HOME: Record<Workspace, AdminPage> = { counter: 'staffDashboard', employee: 'employeeDashboard' }
/** Màn của riêng nhân viên thường: quản lý không có lịch làm việc, đăng ký lịch, nhiệm vụ của mình (30/12/2026) */
export const NOT_FOR_MANAGER: AdminPage[] = ['mySchedule', 'shiftSignup', 'myTasks']
const SHARED_PAGES: AdminPage[] = ['notifications', 'profile']

type StaffLike = { staffType?: 'COUNTER' | 'EMPLOYEE' | null; canManageShifts?: boolean; canManageStaff?: boolean }

export const workspaceOfUser = (user: StaffLike): Workspace => (user.staffType === 'COUNTER' ? 'counter' : 'employee')
export const staffHomePage = (user: StaffLike): AdminPage => HOME[workspaceOfUser(user)]
/** Quản lý (tài khoản Nhân viên có quyền shift.manage): Dashboard quản lý, Quản lý chấm công */
export const isShiftManager = (user: StaffLike) => workspaceOfUser(user) === 'employee' && !!user.canManageShifts
/** Quản lý tài khoản nhân viên thường (quyền staff.manage) */
export const isStaffManager = (user: StaffLike) => workspaceOfUser(user) === 'employee' && !!user.canManageStaff
/** Nhân viên được mở màn này không (màn của loại tài khoản khác → không) */
export const staffCanOpen = (user: StaffLike, page: AdminPage) =>
  SHARED_PAGES.includes(page) ||
  (PAGES[workspaceOfUser(user)].includes(page) && !(isShiftManager(user) && NOT_FOR_MANAGER.includes(page))) ||
  ((page === 'shiftBoard' || page === 'rosterSetup' || page === 'rosterWeek' || page === 'taskBoard' || page === 'payroll' || page === 'earnQrDay') && isShiftManager(user)) ||
  (page === 'staff' && isStaffManager(user))
