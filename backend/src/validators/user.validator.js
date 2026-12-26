import { z } from 'zod';
import { normalizePhone } from '../utils/phone.js';
import { STAFF_TYPES, ALL_PERMISSIONS, TEMPLATE_KEYS } from '../utils/permissions.js';
import { passwordRule } from './auth.validator.js';

// M32 – UC-08 / UC-09: quản lý tài khoản nhân viên (Boss, quyền user.manage)

const objectId = (label) => z.string({ error: `${label} là bắt buộc` }).regex(/^[a-f\d]{24}$/i, `${label} không hợp lệ`);

const fullName = z
  .string({ error: 'Họ tên là bắt buộc' })
  .trim()
  .min(2, 'Họ tên tối thiểu 2 ký tự')
  .max(100, 'Họ tên tối đa 100 ký tự');

const phone = z.string({ error: 'Số điện thoại là bắt buộc' }).transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (!normalized) {
    ctx.addIssue({ code: 'custom', message: 'Số điện thoại không hợp lệ' });
    return z.NEVER;
  }
  return normalized;
});

const email = z
  .string({ error: 'Email không hợp lệ' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Email không hợp lệ' }));

const position = z.string().trim().max(60, 'Chức danh tối đa 60 ký tự');

const permissionList = z
  .array(z.enum(ALL_PERMISSIONS, { error: 'Quyền không tồn tại trong danh mục' }), { error: 'permissions phải là mảng' })
  .max(ALL_PERMISSIONS.length);

// Loại tài khoản nhân viên: COUNTER (tài khoản quầy) / EMPLOYEE (nhân viên)
const staffType = z.enum(STAFF_TYPES, { error: `staffType chỉ nhận: ${STAFF_TYPES.join(', ')}` });

const template = z.enum(TEMPLATE_KEYS, { error: `template chỉ nhận: ${TEMPLATE_KEYS.join(', ')}` });

export const userIdParamsSchema = z.object({ id: objectId('Mã tài khoản') });
// Đăng xuất từ xa 1 phiên
export const userSessionParamsSchema = z.object({ id: objectId('Mã tài khoản'), sessionId: objectId('Mã phiên') });

export const USER_SORTS = ['-createdAt', 'createdAt', 'fullName', '-fullName', 'employeeCode', '-employeeCode', '-lastLoginAt'];
export const USER_STATUS_FILTERS = ['ACTIVE', 'LOCKED'];

const filters = {
  // Tên, email, SĐT, mã NV (cho phép gõ "#NV-0001")
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
  template: template.optional(),
  status: z.enum(USER_STATUS_FILTERS, { error: `status chỉ nhận: ${USER_STATUS_FILTERS.join(', ')}` }).optional(),
  sort: z.enum(USER_SORTS, { error: `sort chỉ nhận: ${USER_SORTS.join(', ')}` }).default('-createdAt'),
};

export const listUsersQuerySchema = z.object({
  page: z.coerce.number({ error: 'page phải là số' }).int('page phải là số nguyên').min(1, 'page tối thiểu là 1').default(1),
  limit: z.coerce
    .number({ error: 'limit phải là số' })
    .int('limit phải là số nguyên')
    .min(1, 'limit tối thiểu là 1')
    .max(100, 'limit tối đa là 100')
    .default(20),
  ...filters,
});

export const exportUsersQuerySchema = z.object(filters);

// Tạo tài khoản. Trường lạ (status, role, employeeCode...) bị bỏ qua: role suy ra từ template.
export const createUserSchema = z.object({
  fullName,
  phone, // nhân viên đăng nhập bằng số này
  email: email.optional(),
  template: template.default('STAFF'),
  position: position.optional(),
  // Không gửi -> EMPLOYEE (bỏ qua với tài khoản chủ quán)
  staffType: staffType.default('EMPLOYEE'),
  // Không gửi -> dùng quyền mặc định của template
  permissions: permissionList.optional(),
  // Không gửi -> server sinh mã OTP 6 số hiệu lực 10 phút, luôn bắt đổi mật khẩu (giao diện dùng cách này, hiện mã QR).
  // 3 trường dưới chỉ có tác dụng khi tự đặt mật khẩu tạm (hết hạn sau 24h).
  tempPassword: passwordRule.optional(),
  requirePasswordChange: z.boolean({ error: 'requirePasswordChange phải là true/false' }).default(true),
  sendCredentials: z.boolean({ error: 'sendCredentials phải là true/false' }).default(true),
});

export const updateUserSchema = z
  .object({ fullName: fullName.optional(), phone: phone.optional(), position: position.nullable().optional(), staffType: staffType.optional() })
  .refine((v) => Object.keys(v).length > 0, 'Cần ít nhất một trường để cập nhật');

// Ma trận quyền: gửi DANH SÁCH QUYỀN THỰC TẾ mong muốn; server tự tính quyền cấp thêm / thu hồi
export const updatePermissionsSchema = z.object({
  permissions: permissionList,
  template: z.enum(['STAFF', 'MANAGER'], { error: 'template chỉ nhận: STAFF, MANAGER' }).optional(),
});

export const updateStatusSchema = z
  .object({
    status: z.enum(['ACTIVE', 'LOCKED'], { error: 'status chỉ nhận: ACTIVE, LOCKED' }),
    reason: z.string().trim().max(300, 'Lý do tối đa 300 ký tự').optional(),
  })
  .superRefine((v, ctx) => {
    if (v.status === 'LOCKED' && (!v.reason || v.reason.length < 3)) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Vui lòng chọn hoặc nhập lý do khóa tài khoản' });
    }
  });

export const resetPasswordSchema = z.object({
  requirePasswordChange: z.boolean({ error: 'requirePasswordChange phải là true/false' }).default(true),
  sendCredentials: z.boolean({ error: 'sendCredentials phải là true/false' }).default(true),
});

export const securityPolicySchema = z.object({
  bossTwoFactorRequired: z.boolean({ error: 'bossTwoFactorRequired phải là true/false' }),
});
