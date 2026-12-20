# Mẫu Test (node:test + supertest + mongodb-memory-server)

Mẫu sống: `backend/tests/customers.create.test.js`, helper ở `backend/tests/setup.js`

```js
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestDB, stopTestDB, clearDB, signToken } from './setup.js'; // import setup.js TRƯỚC app
import app from '../src/app.js';
import { <Entity> } from '../src/models/<Entity>.js';

const URL = '/api/v1/<module>';
const auth = (role = 'BOSS', permissions = []) => `Bearer ${signToken({ role, permissions })}`;

describe('POST /api/v1/<module> – <tên UC> (UC-xx)', () => {
  before(startTestDB);   // MongoDB tạm, replica set -> chạy được transaction
  after(stopTestDB);
  beforeEach(clearDB);   // mỗi test bắt đầu với DB trống

  // ---- Luồng chính: kiểm tra status, body, VÀ trạng thái DB sau khi gọi ----
  it('201: <mô tả>', async () => {
    const res = await request(app).post(URL).set('Authorization', auth()).send({ /* ... */ });
    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(await <Entity>.countDocuments(), 1);
  });

  // ---- Mỗi luồng ngoại lệ trong đặc tả = 1 test, kiểm tra error.code ----
  it('409 INVALID_STATE: <mô tả>', async () => {
    const res = await request(app).post(URL).set('Authorization', auth()).send({ /* ... */ });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INVALID_STATE');
  });

  // ---- Client gửi trường cấm (totalAmount, points...) -> bị bỏ qua ----
  // ---- Validation: kiểm tra danh sách field lỗi trong error.details ----

  // ---- Race / idempotency: bắn song song, kiểm tra DB chỉ đổi đúng 1 lần ----
  it('request đồng thời chỉ xử lý 1 lần', async () => {
    const send = () => request(app).post(URL).set('Authorization', auth()).send({ /* ... */ });
    const results = await Promise.all([send(), send(), send()]);
    assert.equal(results.filter((r) => r.status === 201).length, 1);
  });

  // ---- Bảo mật: luôn có 401 (không token) và 403 (role/permission thiếu) ----
  it('401 UNAUTHENTICATED', async () => {
    const res = await request(app).post(URL).send({});
    assert.equal(res.status, 401);
  });
  it('403 FORBIDDEN', async () => {
    const res = await request(app).post(URL).set('Authorization', auth('CUSTOMER')).send({});
    assert.equal(res.status, 403);
  });
});
```

## Quy tắc
- Tên file `tests/<module>.<action>.test.js` (`npm test` chạy `tests/*.test.js`).
- Tên test bắt đầu bằng status + mã lỗi để đọc kết quả biết ngay case nào lỗi.
- Assert theo `error.code`, không theo `message`.
- Với API tiền/điểm: assert cả số dư trước/sau, số `pointTransactions`, audit log.
- `signToken({ role, permissions })` tạo token giả. Thêm `permissions: ['x.y']` để test Staff được cấp thêm quyền.
- Lần chạy đầu mongodb-memory-server tải MongoDB (~100MB), có thể mất 1–2 phút.
