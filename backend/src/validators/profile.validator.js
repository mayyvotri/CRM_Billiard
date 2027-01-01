import { z } from 'zod';
import { normalizePhone } from '../utils/phone.js';

// Hồ sơ cá nhân (UC-07). Chỉ nhận các trường được phép; trường lạ (role, pointBalance...) bị từ chối.
const phone = z
  .string({ error: 'Vui lòng nhập số điện thoại' })
  .transform((v, ctx) => {
    const n = normalizePhone(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: 'Số điện thoại không hợp lệ' });
      return z.NEVER;
    }
    return n;
  });

export const updateProfileSchema = z
  .strictObject(
    {
      fullName: z.string({ error: 'Họ tên phải là chuỗi' }).trim().min(2, 'Họ tên tối thiểu 2 ký tự').max(100, 'Họ tên tối đa 100 ký tự').optional(),
      address: z.string({ error: 'Địa chỉ phải là chuỗi' }).trim().max(255, 'Địa chỉ tối đa 255 ký tự').nullable().optional(),
    },
    { error: (iss) => (iss.code === 'unrecognized_keys' ? `Không được tự sửa: ${iss.keys.join(', ')}` : undefined) },
  )
  .refine((v) => v.fullName !== undefined || v.address !== undefined, { message: 'Không có thông tin nào để cập nhật' });

// Ảnh base64 (data URL) ≤ 2MB; định dạng + dung lượng thật kiểm tra ở service (validateImageDataUrl)
export const imageUploadSchema = z.object({ dataUrl: z.string({ error: 'Chọn ảnh' }).min(1, 'Chọn ảnh').max(3_000_000, 'Ảnh tối đa 2MB') });

// Ảnh đại diện của nhân viên / khách đang hiện trên màn: ?ids=a,b,c (tối đa 100)
export const avatarsQuerySchema = z.object({
  ids: z
    .string({ error: 'Thiếu danh sách ids' })
    .transform((v) => [...new Set(v.split(',').map((x) => x.trim()).filter(Boolean))])
    .pipe(z.array(z.string().regex(/^[a-f\d]{24}$/i, 'Mã không hợp lệ')).min(1, 'Thiếu danh sách ids').max(100, 'Tối đa 100 người mỗi lần')),
});

export const requestPhoneChangeSchema = z.object({ phone });
// Khách chưa có SĐT (đăng ký bằng Google) cập nhật lần đầu, không cần mã
export const setInitialPhoneSchema = z.object({ phone });
export const verifyPhoneChangeSchema = z.object({
  phone,
  code: z.string({ error: 'Vui lòng nhập mã xác nhận' }).regex(/^\d{6}$/, 'Mã xác nhận gồm 6 chữ số'),
});
