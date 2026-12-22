// Danh sách permission và bộ quyền mặc định theo vai trò (tài liệu mục 3.1).
// Role chỉ là bộ quyền mặc định; Boss có thể cấp/thu hồi thêm cho từng Staff
// (lưu ở users.permissions[]). Middleware authorize() kiểm tra theo permission, không theo role.
export const ROLES = Object.freeze({
  // Quản trị hệ thống (nhiều quán): tạo / khoá quán và tài khoản chủ quán, không thao tác nghiệp vụ
  ADMIN: 'ADMIN',
  // Chủ quán: toàn quyền nghiệp vụ trong quán của mình
  BOSS: 'BOSS',
  STAFF: 'STAFF',
  CUSTOMER: 'CUSTOMER',
});

const STAFF_DEFAULT = [
  'customer.read',
  'customer.write',
  'invoice.create',
  'invoice.update',
  'invoice.pay',
  'invoice.cancel',
  'invoice.attachCustomer',
  'reward.verify',
  'voucher.verify',
  'report.shift',
];

const BOSS_ONLY = [
  'customer.lock',
  'customer.merge',
  'customer.viewFullPhone',
  'invoice.refund',
  'invoice.import',
  'invoice.discountOverride',
  'point.config',
  'point.adjust',
  'point.approve',
  'point.reconcile',
  // M21: xem nhật ký giao dịch điểm toàn hệ thống (Staff chỉ xem khi được Boss cấp thêm)
  'point.view',
  'reward.manage',
  'voucher.manage',
  'campaign.manage',
  'reward.cancelRedemption',
  'voucher.cancel',
  'report.full',
  'report.export',
  'audit.view',
  'user.manage',
  'settings.manage',
  'integration.manage',
  'dataRequest.handle',
  'shift.manage',
  // Hiện mã QR chấm công trên máy của quán: chỉ có hiệu lực với chủ quán + loại tài khoản "Máy chấm công" (tự có)
  'attendance.kiosk',
];

// Quyền của Admin hệ thống: quản lý quán (store.manage) và tài khoản chủ quán (user.manage, phạm vi role BOSS)
const ADMIN_PERMISSIONS = ['store.manage', 'user.manage', 'integration.manage'];

export const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.ADMIN]: ADMIN_PERMISSIONS,
  [ROLES.BOSS]: [...STAFF_DEFAULT.filter((p) => p !== 'report.shift'), ...BOSS_ONLY],
  [ROLES.STAFF]: STAFF_DEFAULT,
  // Customer chỉ truy cập dữ liệu của chính mình, kiểm tra trong service (chặn IDOR).
  [ROLES.CUSTOMER]: [],
});

// Loại tài khoản nhân viên (users.staffType, 22/12/2026), chủ quán chọn khi tạo / sửa tài khoản:
// - COUNTER  "Tài khoản quầy": máy đặt ở quầy, làm việc quầy (quét voucher / OTP, hội viên, trao quà, giao dịch điểm…)
// - EMPLOYEE "Nhân viên": tài khoản riêng từng người (chấm công, lịch làm việc), KHÔNG làm được việc quầy.
// - KIOSK    "Máy chấm công": máy đặt ở quán, CHỈ hiện mã QR chấm công (22/12/2026).
// Chưa đặt (tài khoản cũ) = EMPLOYEE. Chỉ áp dụng cho role STAFF.
// Hiện mã QR chấm công (attendance.kiosk) chỉ còn ở chủ quán + Máy chấm công: nhân viên tự hiện mã trên máy của mình
// ở nhà rồi tự quét thì kiểm tra "cùng mạng với máy của quán" vô nghĩa.
export const STAFF_TYPES = Object.freeze(['COUNTER', 'EMPLOYEE', 'KIOSK']);
const TYPE_KEEP = {
  EMPLOYEE: ['shift.manage'], // quyền quản lý ca nếu được cấp (Quản lý sảnh); mọi quyền quầy bị bỏ
  KIOSK: ['attendance.kiosk'], // chỉ hiện mã
};
export const staffTypeOf = (user) =>
  user?.role === ROLES.STAFF ? (['COUNTER', 'KIOSK'].includes(user.staffType) ? user.staffType : 'EMPLOYEE') : null;

// Quyền thực tế của một người dùng = quyền mặc định theo role + quyền được cấp thêm − quyền bị thu hồi.
// revokedPermissions chỉ có tác dụng với quyền mặc định của role (M32: Boss tắt bớt quyền của Staff).
// staffType EMPLOYEE: bỏ mọi quyền nghiệp vụ quầy (chặn ở máy chủ, không chỉ ẩn menu); KIOSK: chỉ attendance.kiosk;
// COUNTER: không hiện mã chấm công.
export function resolvePermissions(role, extraPermissions = [], revokedPermissions = [], staffType = null) {
  const set = new Set([...(ROLE_PERMISSIONS[role] || []), ...(extraPermissions || [])]);
  for (const p of revokedPermissions || []) set.delete(p);
  if (role === ROLES.STAFF && TYPE_KEEP[staffType]) {
    for (const p of [...set]) if (!TYPE_KEEP[staffType].includes(p)) set.delete(p);
  }
  if (staffType === 'KIOSK') set.add('attendance.kiosk');
  if (staffType === 'COUNTER') set.delete('attendance.kiosk');
  return set;
}

// ===== M32: ma trận phân quyền nhân viên (UC-08) =====

// Quyền KHÔNG bao giờ cấp được cho STAFF (nhãn "CHỈ BOSS" trên thiết kế)
export const BOSS_EXCLUSIVE = Object.freeze(['point.approve', 'user.manage', 'settings.manage', 'integration.manage']);

// Mẫu quyền (role template) trên giao diện. QUẢN LÝ không phải role riêng: là role STAFF
// với bộ quyền mặc định rộng hơn (quyết định Phần D mục 8, chốt 23/11/2026).
export const ROLE_TEMPLATES = Object.freeze({
  BOSS: { role: ROLES.BOSS, label: 'Boss / Quản trị viên', permissions: ROLE_PERMISSIONS[ROLES.BOSS] },
  STAFF: { role: ROLES.STAFF, label: 'Thu ngân / Staff', permissions: STAFF_DEFAULT },
  MANAGER: {
    role: ROLES.STAFF,
    label: 'Quản lý sảnh',
    permissions: [...STAFF_DEFAULT, 'point.adjust', 'point.view', 'shift.manage', 'attendance.kiosk', 'customer.viewFullPhone'],
  },
});
export const TEMPLATE_KEYS = Object.keys(ROLE_TEMPLATES);

// Nhóm quyền hiển thị trên ma trận. flag: SENSITIVE (BẢO MẬT) | NEEDS_BOSS (CẦN BOSS) | BOSS_ONLY (CHỈ BOSS)
export const PERMISSION_GROUPS = Object.freeze([
  {
    key: 'customer',
    label: 'Khách hàng & Hội viên',
    permissions: [
      { key: 'customer.read', label: 'Xem danh sách & tra cứu hội viên' },
      { key: 'customer.write', label: 'Tạo, cập nhật hồ sơ & ghi chú khách' },
      { key: 'customer.viewFullPhone', label: 'Xem đầy đủ số điện thoại khách', flag: 'SENSITIVE' },
      { key: 'customer.lock', label: 'Khóa / mở khóa tài khoản khách' },
      { key: 'customer.merge', label: 'Gộp hồ sơ khách trùng' },
    ],
  },
  {
    key: 'invoice',
    label: 'Bán hàng & Hóa đơn POS',
    permissions: [
      { key: 'invoice.create', label: 'Tạo hóa đơn, in bill' },
      { key: 'invoice.update', label: 'Sửa hóa đơn chưa thanh toán' },
      { key: 'invoice.pay', label: 'Xác nhận thanh toán, thu tiền' },
      { key: 'invoice.cancel', label: 'Hủy hóa đơn' },
      { key: 'invoice.attachCustomer', label: 'Gắn khách vào hóa đơn đã thanh toán' },
      { key: 'invoice.discountOverride', label: 'Giảm giá vượt hạn mức', flag: 'NEEDS_BOSS' },
      { key: 'invoice.refund', label: 'Hoàn tiền hóa đơn' },
      { key: 'invoice.import', label: 'Nhập hóa đơn từ file' },
    ],
  },
  {
    key: 'loyalty',
    label: 'Điểm thưởng & Ưu đãi',
    permissions: [
      { key: 'point.adjust', label: 'Tạo phiếu yêu cầu bù / điều chỉnh điểm' },
      { key: 'point.approve', label: 'Duyệt cấp bù điểm trực tiếp', flag: 'BOSS_ONLY' },
      { key: 'point.view', label: 'Xem nhật ký giao dịch điểm' },
      { key: 'point.config', label: 'Cấu hình tích điểm' },
      { key: 'point.reconcile', label: 'Đối soát sổ cái điểm' },
      { key: 'reward.verify', label: 'Xác nhận trao quà' },
      { key: 'voucher.verify', label: 'Xác nhận dùng voucher' },
      { key: 'reward.manage', label: 'Quản lý quà tặng' },
      { key: 'reward.cancelRedemption', label: 'Hủy lượt đổi quà, hoàn điểm' },
      { key: 'voucher.manage', label: 'Quản lý mẫu voucher' },
      { key: 'voucher.cancel', label: 'Khóa / hủy voucher' },
      { key: 'campaign.manage', label: 'Quản lý chiến dịch' },
    ],
  },
  {
    key: 'report',
    label: 'Báo cáo & Kiểm toán',
    permissions: [
      { key: 'report.shift', label: 'Xem doanh thu ca trực hiện tại' },
      { key: 'report.full', label: 'Xem báo cáo doanh thu tổng' },
      { key: 'report.export', label: 'Xuất báo cáo Excel/CSV' },
      { key: 'audit.view', label: 'Xem nhật ký thao tác (Audit Log)' },
    ],
  },
  {
    key: 'system',
    label: 'Hệ thống',
    permissions: [
      { key: 'shift.manage', label: 'Tạo ca, phân công nhân viên' },
      { key: 'attendance.kiosk', label: 'Hiện mã QR chấm công (chỉ loại tài khoản Máy chấm công)' },
      { key: 'dataRequest.handle', label: 'Xử lý yêu cầu dữ liệu cá nhân' },
      { key: 'user.manage', label: 'Quản lý tài khoản nhân viên', flag: 'BOSS_ONLY' },
      { key: 'settings.manage', label: 'Cấu hình hệ thống', flag: 'BOSS_ONLY' },
      { key: 'integration.manage', label: 'Tích hợp POS', flag: 'BOSS_ONLY' },
    ],
  },
]);

export const ALL_PERMISSIONS = Object.freeze(PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => p.key)));

// Tách danh sách quyền mong muốn thành { permissions: cấp thêm, revokedPermissions: thu hồi } so với mặc định của role
export function diffPermissions(role, desired) {
  const defaults = new Set(ROLE_PERMISSIONS[role] || []);
  const want = new Set(desired);
  return {
    permissions: [...want].filter((p) => !defaults.has(p)).sort(),
    revokedPermissions: [...defaults].filter((p) => !want.has(p)).sort(),
  };
}
