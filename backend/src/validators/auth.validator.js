import { z } from 'zod';
import { normalizePhone } from '../utils/phone.js';

// Mã quán (ObjectId) cho đăng ký nhiều quán
export const storeIdField = z.string({ error: 'Mã quán không hợp lệ' }).regex(/^[a-f\d]{24}$/i, 'Mã quán không hợp lệ');

// Email: cắt khoảng trắng, đưa về chữ thường rồi mới kiểm tra định dạng
const email = z
  .string({ error: 'Email là bắt buộc' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Email không hợp lệ' }));

// Quy tắc mật khẩu: tối thiểu 8 ký tự, ký tự đầu là chữ in hoa, có chữ số, có ký tự đặc biệt.
// Mỗi quy tắc báo một lỗi riêng để frontend hiển thị checklist.
// Tối đa 72 ký tự vì bcrypt chỉ dùng 72 byte đầu.
export const passwordRule = z
  .string({ error: 'Mật khẩu là bắt buộc' })
  .min(8, 'Mật khẩu tối thiểu 8 ký tự')
  .max(72, 'Mật khẩu tối đa 72 ký tự')
  .regex(/^[A-Z]/, 'Ký tự đầu tiên phải là chữ in hoa')
  .regex(/\d/, 'Mật khẩu phải có ít nhất 1 chữ số')
  .regex(/[^A-Za-z0-9]/, 'Mật khẩu phải có ít nhất 1 ký tự đặc biệt');

const phone = z.string({ error: 'Số điện thoại là bắt buộc' }).transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'Số điện thoại không hợp lệ' });
    return z.NEVER;
  }
  return normalized;
});

// UC-01: Đăng ký
export const registerSchema = z.object({
  fullName: z
    .string({ error: 'Họ tên là bắt buộc' })
    .trim()
    .min(2, 'Họ tên tối thiểu 2 ký tự')
    .max(100, 'Họ tên tối đa 100 ký tự'),
  email,
  phone,
  password: passwordRule,
  // UC-65: bắt buộc đồng ý Điều khoản + Quyền riêng tư + Thể lệ tích điểm (1 ô tick, không tick sẵn)
  acceptTerms: z.literal(true, {
    error: 'Bạn cần đồng ý Điều khoản sử dụng, Chính sách quyền riêng tư và Thể lệ tích điểm',
  }),
  // UC-65: nhận tin khuyến mãi là ô riêng, không bắt buộc
  marketingOptIn: z.boolean({ error: 'marketingOptIn phải là true hoặc false' }).default(false),
  // Nhiều quán: quán khách muốn làm hội viên (GET /stores/public). Bỏ trống: hệ thống chỉ có 1 quán thì dùng quán đó,
  // nhiều quán thì khách chọn quán sau khi đăng nhập.
  storeId: storeIdField.optional(),
});

// UC-01 bước xác thực mã gửi qua email
export const verifyEmailSchema = z.object({
  email,
  code: z.string({ error: 'Mã xác thực là bắt buộc' }).trim().regex(/^\d{6}$/, 'Mã xác thực gồm 6 chữ số'),
});

export const resendCodeSchema = z.object({ email });

// Định danh đăng nhập: email (mọi vai trò) hoặc phone (nhân viên, khách không có email; 27/12/2026). Phải có 1 trong 2; có cả 2 thì dùng email.
const loginId = {
  email: email.optional(),
  phone: phone.optional(),
  // Một số có cả tài khoản nhân viên và khách, trùng mật khẩu → người dùng chọn (409 CHOOSE_ACCOUNT)
  accountType: z.enum(['STAFF', 'CUSTOMER'], { error: 'accountType chỉ nhận: STAFF, CUSTOMER' }).optional(),
};
const requireLoginId = (schema) =>
  schema.refine((v) => Boolean(v.email || v.phone), {
    path: ['email'],
    error: 'Vui lòng nhập số điện thoại hoặc email',
    // Báo cùng lúc với lỗi của các ô khác; email / SĐT sai định dạng thì đã có lỗi riêng
    when: (payload) => !payload.issues.some((i) => ['email', 'phone'].includes(i.path?.[0])),
  });

// UC-02: Đăng nhập. Không áp quy tắc mật khẩu ở đây (tài khoản Staff/Boss có thể tạo theo quy tắc khác).
export const loginSchema = requireLoginId(
  z.object({
    ...loginId,
    password: z.string({ error: 'Mật khẩu là bắt buộc' }).min(1, 'Mật khẩu là bắt buộc').max(72),
  }),
);

export const refreshSchema = z.object({
  refreshToken: z.string({ error: 'Refresh token là bắt buộc' }).min(1, 'Refresh token là bắt buộc'),
});

// UC-06: Quên mật khẩu (gửi mã về email)
export const forgotPasswordSchema = z.object({ email });

const resetCode = z.string({ error: 'Mã đặt lại mật khẩu là bắt buộc' }).trim().regex(/^\d{6}$/, 'Mã gồm 6 chữ số');

// UC-06: Kiểm tra mã đặt lại mật khẩu (trước khi cho nhập mật khẩu mới)
export const verifyResetCodeSchema = z.object({ email, code: resetCode });

// UC-06: Đặt lại mật khẩu bằng mã
export const resetPasswordSchema = z.object({
  email,
  code: resetCode,
  newPassword: passwordRule,
});

// M32 (UC-08): đổi mật khẩu tạm ở lần đăng nhập đầu của nhân viên
export const changeTempPasswordSchema = requireLoginId(
  z.object({
    ...loginId,
    currentPassword: z.string({ error: 'Mật khẩu tạm là bắt buộc' }).min(1, 'Mật khẩu tạm là bắt buộc').max(72),
    newPassword: passwordRule,
  }),
);

// M32: bước 2 đăng nhập Boss khi bật 2FA
export const loginTwoFactorSchema = z.object({
  email,
  code: z.string({ error: 'Mã xác thực là bắt buộc' }).trim().regex(/^\d{6}$/, 'Mã xác thực gồm 6 chữ số'),
});

// UC-03: Đăng ký/đăng nhập bằng Google.
// Email mới: tạo ngay tài khoản CUSTOMER, không bắt buộc phone (bổ sung sau ở Hồ sơ cá nhân).
// Đồng ý điều khoản: bấm "Tiếp tục với Google" là đồng ý (dòng chú thích dưới nút) → backend tự ghi consents.
// phone / acceptTerms vẫn nhận nếu client gửi (tương thích ngược); phone có thì kiểm tra định dạng + trùng.
export const googleSchema = z.object({
  credential: z
    .string({ error: 'Thiếu credential từ Google' })
    .min(1, 'Thiếu credential từ Google')
    .max(4096, 'Credential không hợp lệ'),
  phone: phone.optional(),
  acceptTerms: z
    .literal(true, { error: 'Bạn cần đồng ý Điều khoản sử dụng, Chính sách quyền riêng tư và Thể lệ tích điểm' })
    .optional(),
  marketingOptIn: z.boolean({ error: 'marketingOptIn phải là true hoặc false' }).default(false),
  storeId: storeIdField.optional(),
});

// Đổi mật khẩu khi đang đăng nhập (POST /me/password)
export const changePasswordSchema = z.object({
  currentPassword: z.string({ error: 'Vui lòng nhập mật khẩu hiện tại' }).min(1, 'Vui lòng nhập mật khẩu hiện tại').max(200),
  newPassword: passwordRule,
});
