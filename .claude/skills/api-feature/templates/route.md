# Mẫu Route

Mẫu sống: `backend/src/routes/customer.routes.js`, `backend/src/routes/index.js`

```js
import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { validate } from '../middlewares/validate.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { create<Entity>Schema, list<Entity>QuerySchema, idParamSchema } from '../validators/<module>.validator.js';
import * as <module>Controller from '../controllers/<module>.controller.js';

const router = Router();

// Thứ tự cố định (mục 8.3): authenticate -> authorize -> validate -> asyncHandler(controller)
router.get('/', authenticate, authorize('<module>.read'), validate({ query: list<Entity>QuerySchema }), asyncHandler(<module>Controller.list<Entity>));
router.post('/', authenticate, authorize('<module>.write'), validate({ body: create<Entity>Schema }), asyncHandler(<module>Controller.create<Entity>));
router.post('/:id/pay', authenticate, authorize('invoice.pay'), validate({ params: idParamSchema }), asyncHandler(<module>Controller.pay));

export default router;
```

Đăng ký trong `routes/index.js`:
```js
import <module>Routes from './<module>.routes.js';
router.use('/<module>', <module>Routes);   // -> /api/v1/<module>
```

## Quy tắc
- Route chỉ khai báo endpoint, không có logic.
- **Luôn** bọc controller bằng `asyncHandler`: Express 4 không tự bắt lỗi async, quên bọc thì request bị treo.
- Permission lấy từ `utils/permissions.js` (§3.1). Có permission mới thì thêm vào đó trước.
- API công khai (đăng ký, đăng nhập, webhook POS) không dùng `authenticate`. Webhook POS dùng
  middleware kiểm tra HMAC riêng và cần raw body.
- Path theo §8.2 tài liệu; hành động không phải CRUD dùng động từ con: `/:id/pay`, `/:id/refunds`.
