# Mẫu Controller

Mẫu sống: `backend/src/controllers/customer.controller.js`

```js
import * as <module>Service from '../services/<module>.service.js';
import { sendSuccess } from '../utils/response.js';

// POST /api/v1/<module>            <- ghi method + path trên mỗi hàm
export async function create<Entity>(req, res) {
  const result = await <module>Service.create<Entity>(req.validated.body, {
    actor: req.user,
    requestId: req.id,
  });
  return sendSuccess(res, <module>Service.to<Entity>DTO(result, req.user), { status: 201 });
}

// GET /api/v1/<module>?page=1&limit=20     <- danh sách có phân trang
export async function list<Entity>(req, res) {
  const { items, total } = await <module>Service.list<Entity>(req.validated.query, { actor: req.user });
  const { page, limit } = req.validated.query;
  return sendSuccess(res, items.map((i) => <module>Service.to<Entity>DTO(i, req.user)), {
    meta: { page, limit, total },
  });
}
```

## Quy tắc
- Controller chỉ làm 3 việc: lấy `req.validated.*` → gọi service → `sendSuccess`.
- Không try/catch: lỗi tự chảy tới errorHandler nhờ `asyncHandler` ở route.
- Không truy vấn Model trực tiếp, không chứa if/else nghiệp vụ.
- Status: 201 khi tạo mới, 200 cho còn lại. Thông tin phụ (created, phân trang) đặt trong `meta`.
