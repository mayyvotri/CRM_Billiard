import { z } from 'zod';
import { normalizePhone } from '../utils/phone.js';
import { STORE_STATUS } from '../models/Store.js';
import { passwordRule } from './auth.validator.js';

// Nhiều quán (14/12/2026): Admin quản lý quán + tài khoản chủ quán; khách tham gia / chuyển quán.

const objectId = (label) => z.string({ error: `${label} là bắt buộc` }).regex(/^[a-f\d]{24}$/i, `${label} không hợp lệ`);

const phone = (label) =>
  z.string({ error: `${label} là bắt buộc` }).transform((value, ctx) => {
    const normalized = normalizePhone(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: `${label} không hợp lệ` });
      return z.NEVER;
    }
    return normalized;
  });

// SĐT quán: nhận cả số bàn 11 chữ số (02x xxxx xxxx, vd 028 3822 1234) ngoài số di động 10 chữ số
const storePhone = (label) =>
  z.string({ error: `${label} là bắt buộc` }).transform((value, ctx) => {
    let digits = value.replace(/[\s.\-()]/g, '');
    if (digits.startsWith('+84')) digits = '0' + digits.slice(3);
    else if (digits.startsWith('84') && digits.length >= 11) digits = '0' + digits.slice(2);
    const normalized = /^0[1-9]\d{8}$/.test(digits) || /^02\d{9}$/.test(digits) ? digits : null;
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: `${label} không hợp lệ` });
      return z.NEVER;
    }
    return normalized;
  });

export const storeName = z
  .string({ error: 'Tên quán là bắt buộc' })
  .trim()
  .min(2, 'Tên quán tối thiểu 2 ký tự')
  .max(100, 'Tên quán tối đa 100 ký tự');
const address = z.string().trim().max(200, 'Địa chỉ tối đa 200 ký tự');

export const storeIdParamsSchema = z.object({ id: objectId('Mã quán') });
// /me/stores/:storeId/...
export const myStoreParamsSchema = z.object({ storeId: objectId('Mã quán') });

export const listStoresQuerySchema = z.object({
  page: z.coerce.number({ error: 'page phải là số' }).int('page phải là số nguyên').min(1, 'page tối thiểu là 1').default(1),
  limit: z.coerce
    .number({ error: 'limit phải là số' })
    .int('limit phải là số nguyên')
    .min(1, 'limit tối thiểu là 1')
    .max(100, 'limit tối đa là 100')
    .default(20),
  // Tên quán, mã quán (CH001)
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
  status: z.enum(STORE_STATUS, { error: `status chỉ nhận: ${STORE_STATUS.join(', ')}` }).optional(),
});

// Mở quán mới kèm tài khoản chủ quán. Không gửi owner.password -> server sinh mật khẩu tạm (bắt đổi lần đầu).
export const createStoreSchema = z.object({
  name: storeName,
  address: address.optional(),
  phone: storePhone('Số điện thoại quán').optional(),
  owner: z.object(
    {
      fullName: z
        .string({ error: 'Họ tên chủ quán là bắt buộc' })
        .trim()
        .min(2, 'Họ tên tối thiểu 2 ký tự')
        .max(100, 'Họ tên tối đa 100 ký tự'),
      email: z
        .string({ error: 'Email chủ quán là bắt buộc' })
        .trim()
        .toLowerCase()
        .pipe(z.email({ error: 'Email không hợp lệ' })),
      phone: phone('Số điện thoại chủ quán'),
      password: passwordRule.optional(),
    },
    { error: 'Thông tin chủ quán là bắt buộc' },
  ),
});

export const updateStoreSchema = z
  .object({
    name: storeName.optional(),
    address: address.nullable().optional(),
    phone: storePhone('Số điện thoại quán').nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Cần ít nhất một trường để cập nhật');

// Chủ quán tự sửa thông tin quán của mình (16/12/2026): tên, địa chỉ, SĐT quán. Trạng thái / chủ quán vẫn do Admin.
export const myStoreSchema = z
  .strictObject(
    {
      name: storeName.optional(),
      address: address.nullable().optional(),
      phone: storePhone('Số điện thoại quán').nullable().optional(),
    },
    { error: (iss) => (iss.code === 'unrecognized_keys' ? `Không được sửa: ${iss.keys.join(', ')}` : undefined) },
  )
  .refine((v) => Object.keys(v).length > 0, 'Cần ít nhất một trường để cập nhật');

export const updateStoreStatusSchema = z
  .object({
    status: z.enum(STORE_STATUS, { error: `status chỉ nhận: ${STORE_STATUS.join(', ')}` }),
    reason: z.string().trim().max(300, 'Lý do tối đa 300 ký tự').optional(),
  })
  .superRefine((v, ctx) => {
    if (v.status === 'LOCKED' && (!v.reason || v.reason.length < 3)) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Vui lòng nhập lý do khóa quán' });
    }
  });

// Đổi chủ quán: tài khoản chủ mới + lý do (bắt buộc). Không gửi password → mật khẩu tạm.
export const changeOwnerSchema = z.object({
  fullName: z.string({ error: 'Họ tên chủ quán là bắt buộc' }).trim().min(2, 'Họ tên tối thiểu 2 ký tự').max(100, 'Họ tên tối đa 100 ký tự'),
  email: z.string({ error: 'Email chủ quán là bắt buộc' }).trim().toLowerCase().pipe(z.email({ error: 'Email không hợp lệ' })),
  phone: phone('Số điện thoại chủ quán'),
  password: passwordRule.optional(),
  reason: z.string({ error: 'Vui lòng nhập lý do đổi chủ quán' }).trim().min(3, 'Lý do tối thiểu 3 ký tự').max(300, 'Lý do tối đa 300 ký tự'),
});
