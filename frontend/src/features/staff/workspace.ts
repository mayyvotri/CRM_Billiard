import type { AdminPage } from '../admin/AdminLayout'

// Nhân viên có 2 dashboard riêng, mỗi bên 1 menu (22/12/2026):
// - counter  "Quầy": bán hàng, hội viên, quét voucher…
// - employee "Nhân viên": chấm công, lịch làm việc, (lương, nhiệm vụ – làm sau)
// Thông báo và Hồ sơ dùng chung → giữ nguyên bên đang dùng. Nhớ theo thiết bị: máy quầy mở lại vẫn vào Quầy,
// điện thoại nhân viên mở lại vẫn vào Nhân viên.
export type Workspace = 'counter' | 'employee'

const KEY = 'diemhen.staffWorkspace'
const EMPLOYEE_PAGES: AdminPage[] = ['employeeDashboard', 'myAttendance', 'mySchedule']
const SHARED_PAGES: AdminPage[] = ['notifications', 'profile']

export function savedWorkspace(): Workspace {
  try {
    return localStorage.getItem(KEY) === 'employee' ? 'employee' : 'counter'
  } catch {
    return 'counter'
  }
}
export function saveWorkspace(w: Workspace) {
  try {
    localStorage.setItem(KEY, w)
  } catch {
    // trình duyệt chặn lưu trữ → chỉ mất tính năng nhớ
  }
}
export const workspaceOf = (page: AdminPage): Workspace => (EMPLOYEE_PAGES.includes(page) ? 'employee' : SHARED_PAGES.includes(page) ? savedWorkspace() : 'counter')
export const staffHomePage = (): AdminPage => (savedWorkspace() === 'employee' ? 'employeeDashboard' : 'staffDashboard')
