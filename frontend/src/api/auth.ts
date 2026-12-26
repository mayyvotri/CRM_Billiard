import { apiRequest, getSavedSession, isAccessTokenFresh, saveTokens } from './client'

// docs-api/auth.yaml → components.schemas.AuthUser
export type AuthUser = {
  id: string
  email: string | null // nhân viên có thể không có email (đăng nhập bằng SĐT)
  fullName: string
  phone: string | null
  role: 'ADMIN' | 'BOSS' | 'STAFF' | 'CUSTOMER' // ADMIN: quản trị hệ thống (quản lý quán + chủ quán)
  avatarUrl?: string | null // ảnh đại diện (Cloudinary)
  // Nhân viên: COUNTER = tài khoản quầy (Dashboard Quầy), EMPLOYEE = nhân viên (Dashboard Nhân viên); vai trò khác: null.
  // Phiên cũ lưu trước 22/12/2026 không có trường này → coi là EMPLOYEE (giống backend)
  staffType?: 'COUNTER' | 'EMPLOYEE' | null
  canManageShifts?: boolean // quản lý chấm công / xếp ca (chủ quán, nhân viên mẫu QUẢN LÝ)
  canManageStaff?: boolean // quản lý tài khoản nhân viên thường (quyền staff.manage, quản lý)
  customerId: string | null // chỉ có với CUSTOMER
  customerCode: string | null
  // Quán đang làm việc (chủ quán / nhân viên) hoặc quán đang chọn (khách); ADMIN: null
  store?: { id: string; code: string; name: string; logoUrl?: string | null } | null
}

// components.schemas.AuthTokens
export type AuthTokens = {
  tokenType: 'Bearer'
  accessToken: string // JWT, sống 2 giờ
  expiresIn: number // giây
  refreshToken: string // chỉ dùng 1 lần, lưu đè sau mỗi lần refresh
  refreshExpiresAt: string // ISO 8601 UTC
  user: AuthUser
}

// components.schemas.RegisterRequest
export type RegisterRequest = {
  fullName: string // 2–100
  email: string
  phone: string // SĐT VN
  password: string // 8–72, ký tự đầu in hoa, có chữ số, có ký tự đặc biệt
  acceptTerms: true // UC-65: bắt buộc đồng ý Điều khoản + Quyền riêng tư + Thể lệ tích điểm
  marketingOptIn?: boolean // UC-65: nhận tin khuyến mãi (không bắt buộc)
  storeId?: string // quán đăng ký hội viên (bắt buộc khi hệ thống có từ 2 quán đang mở)
}

// components.schemas.CodeSent
export type CodeSent = {
  email: string // đã chuẩn hoá chữ thường
  codeExpiresAt: string // ISO 8601 UTC
  codeExpiresIn: number // giây (600)
}

// POST /auth/register (register, UC-01 bước 1): tạo tài khoản chờ xác thực + gửi mã 6 số. Chưa trả token.
// Lỗi: 400 VALIDATION_ERROR, 409 DUPLICATE (EMAIL_TAKEN | PHONE_TAKEN | PHONE_HAS_COUNTER_PROFILE),
//      429 RATE_LIMITED (retryAfter), 500 INTERNAL_ERROR (không gửi được email)
export async function register(input: RegisterRequest): Promise<CodeSent> {
  const { body } = await apiRequest<CodeSent>('/auth/register', { method: 'POST', body: input, auth: false })
  return body.data
}

// POST /auth/verify-email (verifyEmail, UC-01 bước 2): mã đúng → kích hoạt + trả token như login
// Lỗi: 400 VALIDATION_ERROR (remainingAttempts | hết hạn), 409 INVALID_STATE | DUPLICATE (PHONE_TAKEN),
//      429 RATE_LIMITED (sai quá 5 lần)
export async function verifyEmail(input: { email: string; code: string }): Promise<AuthTokens> {
  const { body } = await apiRequest<AuthTokens>('/auth/verify-email', { method: 'POST', body: input, auth: false })
  return body.data
}

// POST /auth/resend-code (resendVerificationCode): luôn 200; 429 RATE_LIMITED (retryAfter) nếu < 60s
export async function resendVerificationCode(input: { email: string }): Promise<void> {
  await apiRequest<{ message: string }>('/auth/resend-code', { method: 'POST', body: input, auth: false })
}

// Đăng nhập bằng email (mọi vai trò) hoặc SĐT (chỉ nhân viên)
export type LoginId = { email: string } | { phone: string }
// Một số có cả tài khoản nhân viên và khách, trùng mật khẩu → 409 CHOOSE_ACCOUNT, gửi lại kèm accountType
export type AccountType = 'STAFF' | 'CUSTOMER'
export type LoginRequest = LoginId & { password: string; accountType?: AccountType }

// ===== Mã QR đăng nhập lần đầu của nhân viên / khách mở tài khoản tại quầy (27/12/2026) =====
// Quán tạo tài khoản → QR chứa link mở trang Đăng nhập, điền sẵn SĐT + mã OTP 6 số.
// Dữ liệu nằm sau dấu # nên trình duyệt không gửi lên máy chủ (không lọt vào nhật ký truy cập).
export type LoginInvite = { phone: string; code: string; expiresAt: number } // expiresAt: mili giây

const INVITE_PREFIX = '#dang-nhap?'

export const loginInviteUrl = (i: LoginInvite) =>
  `${window.location.origin}/${INVITE_PREFIX}${new URLSearchParams({ sdt: i.phone, ma: i.code, het: String(i.expiresAt) })}`

export function readLoginInvite(hash: string = window.location.hash): LoginInvite | null {
  if (!hash.startsWith(INVITE_PREFIX)) return null
  const p = new URLSearchParams(hash.slice(INVITE_PREFIX.length))
  const phone = p.get('sdt') ?? ''
  const code = p.get('ma') ?? ''
  const expiresAt = Number(p.get('het'))
  return /^0\d{9}$/.test(phone) && /^\d{6}$/.test(code) && expiresAt > 0 ? { phone, code, expiresAt } : null
}

// POST /auth/login (login, UC-02)
// Lỗi: 400 VALIDATION_ERROR, 401 UNAUTHENTICATED, 409 INVALID_STATE (EMAIL_NOT_VERIFIED),
//      423 ACCOUNT_LOCKED (TOO_MANY_FAILED_LOGINS | ACCOUNT_DISABLED)
export async function login(input: LoginRequest): Promise<AuthTokens> {
  const { body } = await apiRequest<AuthTokens>('/auth/login', {
    method: 'POST',
    body: input,
    auth: false,
  })
  return body.data
}

// ===== M32: đổi mật khẩu tạm lần đầu (nhân viên) & đăng nhập 2 lớp (Boss) =====

// POST /auth/change-temp-password (changeTempPassword): gọi khi login trả 409 PASSWORD_CHANGE_REQUIRED.
// 200 → token như login. Lỗi: 400 VALIDATION_ERROR, 401 (sai mật khẩu tạm), 409 TWO_FACTOR_REQUIRED (Boss),
//      423 TEMP_PASSWORD_EXPIRED / ACCOUNT_DISABLED
export async function changeTempPassword(input: LoginId & { accountType?: AccountType; currentPassword: string; newPassword: string }): Promise<AuthTokens> {
  const { body } = await apiRequest<AuthTokens>('/auth/change-temp-password', { method: 'POST', body: input, auth: false })
  return body.data
}

// POST /auth/login/2fa (loginTwoFactor): mã 6 số gửi email khi login trả 409 TWO_FACTOR_REQUIRED.
// Lỗi: 400 VALIDATION_ERROR (remainingAttempts), 429 RATE_LIMITED (sai 5 lần → đăng nhập lại), 423 ACCOUNT_DISABLED
export async function loginTwoFactor(input: { email: string; code: string }): Promise<AuthTokens> {
  const { body } = await apiRequest<AuthTokens>('/auth/login/2fa', { method: 'POST', body: input, auth: false })
  return body.data
}

// ===== UC-06: Quên và đặt lại mật khẩu =====

// components.schemas.PasswordResetCodeSent
export type PasswordResetCodeSent = {
  message: string
  codeExpiresIn: number // giây (600)
  resendAfter: number // giây phải đợi trước khi gửi lại (60)
}

// POST /auth/forgot-password (forgotPassword): LUÔN 200 cùng nội dung (không lộ email nào đã đăng ký).
// Bấm lại trong 60 giây: vẫn 200 nhưng không gửi thêm → frontend tự đếm ngược resendAfter.
// Lỗi: 400 VALIDATION_ERROR, 500 INTERNAL_ERROR (không gửi được email)
export async function forgotPassword(input: { email: string }): Promise<PasswordResetCodeSent> {
  const { body } = await apiRequest<PasswordResetCodeSent>('/auth/forgot-password', {
    method: 'POST',
    body: input,
    auth: false,
  })
  return body.data
}

// POST /auth/verify-reset-code (verifyResetCode): chỉ kiểm tra mã, mã vẫn còn hiệu lực để gửi kèm reset-password.
// Lỗi: 400 VALIDATION_ERROR (body.code: remainingAttempts | hết hạn), 429 RATE_LIMITED (sai 5 lần → xin mã mới)
export async function verifyResetCode(input: { email: string; code: string }): Promise<void> {
  await apiRequest<{ message: string }>('/auth/verify-reset-code', { method: 'POST', body: input, auth: false })
}

// components.schemas.ResetPasswordRequest
export type ResetPasswordRequest = { email: string; code: string; newPassword: string }

// POST /auth/reset-password (resetPassword): đổi mật khẩu + thu hồi mọi phiên. KHÔNG trả token → về màn đăng nhập.
// Lỗi: 400 VALIDATION_ERROR (body.code: remainingAttempts | hết hạn; body.newPassword: mỗi quy tắc 1 dòng),
//      429 RATE_LIMITED (sai 5 lần → xin mã mới)
export async function resetPassword(input: ResetPasswordRequest): Promise<void> {
  await apiRequest<{ message: string }>('/auth/reset-password', { method: 'POST', body: input, auth: false })
}

// ===== UC-03: Đăng ký/đăng nhập bằng Google =====

// components.schemas.GoogleLoginRequest
export type GoogleLoginRequest = {
  credential: string // ID token Google Identity Services trả về
  phone?: string // không bắt buộc (email mới vẫn tạo tài khoản ngay; khách bổ sung SĐT sau ở Hồ sơ)
  acceptTerms?: true
  marketingOptIn?: boolean
}

// POST /auth/google (googleLogin): 200 AuthTokens + meta.isNewUser (email mới → tạo ngay khách hàng, user.phone = null)
// Lỗi: 400 VALIDATION_ERROR, 401 UNAUTHENTICATED (GOOGLE_TOKEN_INVALID | GOOGLE_EMAIL_NOT_VERIFIED),
//      409 DUPLICATE (EMAIL_TAKEN |
//      GOOGLE_ACCOUNT_CONFLICT | PHONE_TAKEN | PHONE_HAS_COUNTER_PROFILE), 423 ACCOUNT_LOCKED (ACCOUNT_DISABLED)
export async function googleLogin(input: GoogleLoginRequest): Promise<{ tokens: AuthTokens; isNewUser: boolean }> {
  const { body } = await apiRequest<AuthTokens, { isNewUser: boolean }>('/auth/google', {
    method: 'POST',
    body: input,
    auth: false,
  })
  return { tokens: body.data, isNewUser: body.meta?.isNewUser ?? false }
}

// POST /me/password (changePassword): đổi mật khẩu khi đang đăng nhập → token mới (phiên cũ bị thu hồi).
// Lỗi: 400 VALIDATION_ERROR (body.currentPassword sai | body.newPassword yếu / trùng), 409 INVALID_STATE (NO_PASSWORD: tài khoản Google)
export async function changePassword(input: { currentPassword: string; newPassword: string }): Promise<AuthTokens> {
  const { body } = await apiRequest<AuthTokens>('/me/password', { method: 'POST', body: input })
  return body.data
}

// ===== Khôi phục phiên khi tải lại trang (F5) =====

let restoring: Promise<AuthUser | null> | null = null

/**
 * Tải lại trang: access token còn hạn → dùng luôn người dùng đã lưu; hết hạn → gọi POST /auth/refresh MỘT lần
 * (refresh token xoay vòng, gọi trùng sẽ bị coi là dùng lại và thu hồi mọi phiên). Không khôi phục được → null.
 */
export function restoreSession(): Promise<AuthUser | null> {
  const saved = getSavedSession<AuthUser>()
  if (!saved) return Promise.resolve(null)
  if (saved.user && isAccessTokenFresh()) return Promise.resolve(saved.user)
  restoring ??= apiRequest<AuthTokens>('/auth/refresh', { method: 'POST', body: { refreshToken: saved.refreshToken }, auth: false })
    .then(({ body }) => {
      saveTokens(body.data, saved.remember)
      return body.data.user
    })
    .catch(() => null)
    .finally(() => {
      restoring = null
    })
  return restoring
}
