# Mẫu Validator (Zod 4)

Mẫu sống: `backend/src/validators/customer.validator.js`

```js
import { z } from 'zod';
import { normalizePhone } from '../utils/phone.js';

// UC-xx: <tên UC>. Mỗi schema ứng với 1 phần request (body / query / params).
export const create<Entity>Schema = z.object({
  name: z.string({ error: 'Tên là bắt buộc' }).trim().min(2, 'Tên tối thiểu 2 ký tự').max(100),

  // Chuẩn hoá ngay trong schema -> service nhận giá trị đã sạch
  phone: z.string({ error: 'Số điện thoại là bắt buộc' }).transform((value, ctx) => {
    const phone = normalizePhone(value);
    if (!phone) {
      ctx.addIssue({ code: 'custom', message: 'Số điện thoại không hợp lệ' });
      return z.NEVER;
    }
    return phone;
  }),

  // Tiền/điểm: số nguyên
  amount: z.number({ error: 'Số tiền phải là số' }).int('Số tiền phải là số nguyên').positive(),

  // abort: true -> sai định dạng thì dừng, không chạy refine phía sau (tránh 2 lỗi cho 1 trường)
  startAt: z.iso.datetime({ error: 'Thời gian phải theo ISO 8601', abort: true })
    .refine((d) => new Date(d) > new Date(), 'Thời gian phải ở tương lai')
    .optional(),

  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

// Query phân trang dùng chung (mục 8.5): ?page=1&limit=20 (tối đa 100)&sort=-createdAt
export const list<Entity>QuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().default('-createdAt'),
});

// Params có ObjectId
export const idParamSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, 'ID không hợp lệ'),
});
```

## Quy tắc
- `z.object` mặc định **bỏ trường lạ**. Đây là lớp chặn client gửi `pointBalance`, `status`,
  `totalAmount`... Không dùng `.passthrough()` / `.loose()`.
- Không nhận từ client các trường do backend tính: `totalAmount`, `points`, `remainingQuantity`,
  `customerCode`, `balanceBefore/After`.
- Message lỗi viết tiếng Việt, ngắn, hiển thị được ngay dưới ô nhập.
- Ràng buộc nghiệp vụ cần đọc DB (trùng SĐT, đủ điểm...) **không** đặt ở validator, mà đặt ở service.
- Dùng trong route: `validate({ body: schema, query: schema, params: schema })`. Controller đọc
  `req.validated.body`, không đọc `req.body`.
