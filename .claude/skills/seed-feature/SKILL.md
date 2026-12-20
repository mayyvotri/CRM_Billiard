---
name: seed-feature
description: Tạo dữ liệu mẫu (db ảo) cho một tính năng của Điểm Hẹn CRM, dạng module backend/scripts/seeds/<module>.seed.js chạy bằng `npm run seed`, có test tự động (chạy lại không trùng, reset sạch). Dùng sau MỖI lần tạo/sửa một tính năng có model/collection mới (được /api-feature gọi ở bước 6), hoặc khi người dùng yêu cầu tạo dữ liệu mẫu, dữ liệu ảo, db ảo, seed, demo data cho một chức năng.
argument-hint: "<module hoặc tính năng, vd: invoices / UC-20 tạo hóa đơn>"
---

# seed-feature: tạo dữ liệu mẫu (db ảo) cho một tính năng

Yêu cầu đầu vào: **$ARGUMENTS**

Mục tiêu: sau khi làm xong một tính năng, chạy `npm run seed` là giao diện có dữ liệu để xem và test tay
**mọi trạng thái hiển thị**, không phải nhập tay trong DB.
Trao đổi bằng tiếng Việt; comment code bằng tiếng Việt.

Làm tuần tự 5 bước, không bỏ bước.

---

## Kiến trúc (đã có, không viết lại)

| File | Vai trò |
|---|---|
| `backend/scripts/seed.js` | Runner: `--only`, `--customer`, `--reset`, `--list`; sắp module theo `dependsOn`; chặn `NODE_ENV=production`; kiểm tra mã khách trước khi ghi |
| `backend/scripts/seeds/index.js` | Danh sách `SEEDS` (đăng ký module ở đây) |
| `backend/scripts/seeds/_helpers.js` | `DAY`, `HOUR`, `MINUTE`, `UPSERT`, `DEMO_PREFIX`, `demoCodeRegex()` |
| `backend/scripts/seeds/*.seed.js` | Mỗi tính năng một module. Mẫu đã chạy thật: `vouchers` (có dữ liệu theo khách + refs), `rewards` (đơn giản nhất), `campaigns` (có `dependsOn`, dùng refs) |
| `backend/tests/seed.test.js` | Test **tự chạy cho mọi module đã đăng ký** + test nội dung riêng |

Lệnh (trong `backend/`):

```bash
npm run seed -- --list                                # liệt kê module
npm run seed                                          # chạy tất cả
npm run seed -- --only=<module> --customer=KH000002   # 1 module (+ phụ thuộc), có dữ liệu theo khách
npm run seed:reset -- --only=<module>                 # xoá dữ liệu mẫu của module
```

## Quy tắc bắt buộc

1. **Chạy lại không trùng:** ghi bằng `findOneAndUpdate(<khoá tự nhiên>, { $set }, UPSERT)`.
   Khoá tự nhiên = tên (quà, chiến dịch…) hoặc mã có tiền tố `DEMO-` (voucherCode, transactionCode, invoiceCode…).
   Không dùng `insertMany`/`create` không điều kiện.
2. **Reset chỉ xoá dữ liệu mẫu:** xoá theo đúng danh sách tên hoặc `demoCodeRegex()`. Không `deleteMany({})`.
   Bản ghi mẫu đang bị dữ liệu thật tham chiếu (vd mẫu voucher) thì giữ lại và báo trong kết quả.
3. **Đủ trạng thái hiển thị:** mỗi trạng thái UI trong YAML/Stitch có ít nhất 1 bản ghi
   (vd: đổi được / chưa đủ điểm / hết hàng / có thời hạn; UPCOMING / ACTIVE / SOLD_OUT; sắp hết hạn).
   Liệt kê trạng thái từ `description` của operation trong `docs-api/<module>.yaml` và enum trong model.
4. **Thời gian tương đối theo `ctx.now`** (`now + 4 * DAY`…), không ghi cứng ngày, để chạy lại là dữ liệu vẫn "đang diễn ra".
5. **Tôn trọng nghiệp vụ & model:** dữ liệu phải qua validate của model (`UPSERT` có `runValidators`).
   Số liệu phải nhất quán (vd `remainingQuantity = totalQuantity − claimedQuantity`, `balanceAfter = balanceBefore + points`).
   Không tự tính điểm/tiền theo công thức khác backend.
6. **Không đi qua nghiệp vụ ghi tiền/điểm:** seed không gọi service nghiệp vụ, không trừ điểm khách để "mua" dữ liệu mẫu.
   Ngoại lệ duy nhất đã được người dùng duyệt: module `points` (sổ điểm mẫu) **cộng** tổng điểm mẫu vào
   `pointBalance`/`totalPointsEarned`/`totalPointsSpent` để màn hình khớp sổ điểm. Làm theo đúng mẫu `points.seed.js`:
   ghi giao dịch + `$inc` trong một Mongo transaction, chỉ `$inc` phần chênh lệch so với giao dịch `DEMO-` đã có
   (chạy lại không cộng 2 lần), reset `$inc` ngược đúng phần đó rồi mới xoá. Module khác cần sửa số dư/tiền của
   khách thì hỏi người dùng trước.
7. **Dữ liệu theo khách** chỉ tạo cho `ctx.customers` (từ `--customer`), mã gắn mã khách: `DEMO-<customerCode>-<n>`.
8. **Không dữ liệu cá nhân thật:** tên/SĐT/email trong seed phải là giả. Không tạo User/Customer mới nếu chưa hỏi.
9. **Không tự chạy trên DB thật** (MongoDB Atlas trong `.env`). Chỉ chạy khi người dùng yêu cầu; mã khách không
   tồn tại thì liệt kê mã đang có (chỉ mã + trạng thái) và hỏi.

## Bước 1: Đọc tính năng

1. Đọc model của tính năng (`backend/src/models/`), service (để biết DTO và cách tính trạng thái),
   `docs-api/<module>.yaml` (trạng thái hiển thị, example).
2. Nếu có màn Stitch/frontend, đọc component để biết khối nào cần dữ liệu và trạng thái nào được vẽ.
3. Xem `scripts/seeds/index.js`: module đã có chưa (có thì **sửa module đó**, không tạo trùng),
   và tính năng cần dữ liệu của module nào (→ `dependsOn`).

## Bước 2: Thiết kế bộ dữ liệu

Trình bày ngắn cho người dùng (không cần chờ duyệt nếu chỉ thêm module seed theo đúng quy tắc trên):

| Mục | Nội dung |
|---|---|
| Module | tên (= tên module API, số nhiều: `invoices`, `rewards`…), `dependsOn` |
| Collection ghi | collection + khoá upsert của từng loại |
| Bản ghi | danh sách, mỗi dòng ghi trạng thái UI mà nó phủ |
| Theo khách | có/không; bản ghi nào gắn với `--customer` |
| Refs | giá trị đưa vào `ctx.refs` cho module khác (vd `refs.vouchers[key]`) |
| Reset | xoá theo gì; bản ghi nào giữ lại nếu đang được dùng |

## Bước 3: Viết module

Tạo `backend/scripts/seeds/<module>.seed.js` theo mẫu, rồi thêm vào `SEEDS` trong `seeds/index.js`.

```js
import { Thing } from '../../src/models/Thing.js';
import { DAY, DEMO_PREFIX, UPSERT, demoCodeRegex } from './_helpers.js';

// Dữ liệu mẫu cho module Things (UC-xx <khối/màn hình>).
// Đủ trạng thái hiển thị: <liệt kê>.

// Export hàm dữ liệu để test/module khác dùng lại; thời gian tính theo now
export function demoThings(now) {
  return [
    { name: 'Mục đang mở', status: 'ACTIVE', endAt: new Date(now + 3 * DAY) },
    { name: 'Mục đã hết', status: 'ACTIVE', remainingQuantity: 0 }, // trạng thái "hết"
  ];
}

export default {
  name: 'things',
  description: 'Mô tả ngắn hiện ở --list',
  dependsOn: [], // vd ['vouchers'] nếu cần ctx.refs.vouchers

  // ctx = { now, customers: Customer[] (từ --customer), refs: {} dùng chung giữa các module }
  async seed({ now, customers, refs }) {
    const items = demoThings(now);
    refs.things = {};
    for (const data of items) {
      const doc = await Thing.findOneAndUpdate({ name: data.name }, { $set: data }, UPSERT);
      refs.things[data.name] = doc._id;
    }
    // Dữ liệu theo khách: mã DEMO-<customerCode>-<n>, upsert theo mã
    let perCustomer = 0;
    for (const c of customers) {
      await Thing.findOneAndUpdate(
        { code: `${DEMO_PREFIX}${c.customerCode}-1` },
        { $set: { name: `Của ${c.customerCode}`, customerId: c._id } },
        UPSERT,
      );
      perCustomer += 1;
    }
    // Kết quả: { nhãn tiếng Việt: số lượng } → runner in "things: 2 mục, 1 mục của khách"
    return { mục: items.length, 'mục của khách': perCustomer };
  },

  async reset({ now }) {
    const byName = await Thing.deleteMany({ name: { $in: demoThings(now).map((t) => t.name) } });
    const byCode = await Thing.deleteMany({ code: demoCodeRegex() });
    return { mục: byName.deletedCount, 'mục của khách': byCode.deletedCount };
  },
};
```

Lưu ý:
- Tên trong `demoThings` là khoá upsert **và** khoá reset: đổi tên một mục = lần chạy sau tạo mục mới, mục cũ thành rác.
  Muốn đổi tên thì chạy `npm run seed:reset -- --only=<module>` trước (với DB dev đã seed).
- Module con (có `dependsOn`) phải tự reset phần của nó; reset chạy ngược thứ tự nên module con xoá trước.

## Bước 4: Test (vòng lặp sửa lỗi, tối đa 3 vòng)

1. `tests/seed.test.js` **tự** kiểm tra module mới (đăng ký hợp lệ, chạy riêng được, chạy lại không trùng,
   reset sạch). Không cần viết lại phần đó.
2. Thêm test nội dung vào `describe('nội dung')`: gọi API thật của tính năng sau `runSeeds(...)` và assert
   **mỗi trạng thái hiển thị** ở bước 2 đều xuất hiện (giống test rewards/campaigns/vouchers đang có).
3. Chạy trong `backend/`:
   ```bash
   node --test tests/seed.test.js
   npm test
   npm run seed -- --list          # module mới có trong danh sách
   ```
4. Fail → sửa module (mặc định sửa code, không sửa test cho qua) → chạy lại. Sau 3 vòng vẫn fail: dừng, báo lỗi.

## Bước 5: Báo kết quả

```
✅ Dữ liệu mẫu: <module>

- File: backend/scripts/seeds/<module>.seed.js (+ seeds/index.js, tests/seed.test.js)
- Bản ghi: <n> <loại> — phủ trạng thái: <liệt kê>
- Theo khách (--customer): <có/không, gì>
- Test: <N> passed, 0 failed (npm test)
- Chạy: cd backend && npm run seed -- --only=<module> [--customer=<mã khách>]
- Xoá: npm run seed:reset -- --only=<module>
```

Không tự chạy lên DB thật, không commit/push nếu người dùng chưa yêu cầu.
