---
name: api-feature
description: Triển khai một API backend cho Điểm Hẹn CRM theo quy trình đọc yêu cầu → phân tích → triển khai → test (lỗi thì sửa lại) → xuất OpenAPI YAML vào docs-api/ cho frontend → tạo dữ liệu mẫu (db ảo) cho tính năng. Dùng khi người dùng yêu cầu làm/thêm/sửa một API, endpoint hoặc use case (UC-xx) của backend.
argument-hint: "<mô tả API hoặc mã UC, ví dụ: UC-13 cập nhật hồ sơ khách hàng>"
---

# api-feature: triển khai 1 API từ yêu cầu đến tài liệu

Yêu cầu đầu vào: **$ARGUMENTS**

Làm tuần tự 6 bước. Không bỏ bước, không gộp bước. Trao đổi với người dùng bằng tiếng Việt.

API mẫu đầy đủ để học theo là `POST /api/v1/customers` (UC-12). Mẫu từng tầng nằm trong
`templates/` cạnh file này; code chạy thật nằm trong `backend/src/**/customer.*` và
`backend/tests/customers.create.test.js`.

---

## Bước 1: Đọc yêu cầu

1. Đọc `CLAUDE.md` ở gốc dự án (quy ước API + quy tắc nghiệp vụ bắt buộc).
2. Tìm đặc tả trong `Diem_Hen_CRM_Tai_lieu_Dac_ta_UC_Ke_hoach_Trien_khai.docx`. File .docx
   không đọc trực tiếp được; chuyển sang text vào scratchpad rồi grep:
   ```bash
   textutil -convert txt -output <scratchpad>/spec.txt Diem_Hen_CRM_Tai_lieu_Dac_ta_UC_Ke_hoach_Trien_khai.docx
   grep -n "UC-13" <scratchpad>/spec.txt
   ```
   Các mục cần đọc: §6 (UC chi tiết: luồng chính, ngoại lệ, hậu điều kiện), §3.1 (permission),
   §7 (collection, index), §8.2 (endpoint), §8.5 (mã lỗi).
3. Đọc code đang có liên quan (model, service cùng module) để không viết trùng.

## Bước 2: Phân tích và xin duyệt

Trình bày cho người dùng bảng phân tích sau, rồi **dừng lại chờ duyệt** (người dùng yêu cầu
mọi file mới phải được giải thích và đồng ý trước khi tạo):

| Mục | Nội dung |
|---|---|
| UC | mã + tên, actor |
| Endpoint | method + path (theo §8.2; nếu §8.2 không có, đề xuất theo REST và nói rõ) |
| Quyền | permission dùng trong `authorize(...)` (§3.1) |
| Input | từng trường: kiểu, bắt buộc?, ràng buộc |
| Output | các trường trả về (DTO), trường nào bị che/ẩn |
| Luồng chính / ngoại lệ | từng ngoại lệ → mã lỗi + HTTP status (§8.5) |
| Transaction? | có nếu ghi > 1 document hoặc đụng tiền/điểm/voucher |
| Idempotency-Key? | bắt buộc với: tạo hóa đơn, pay, refunds, redeem, claim, adjustments, verify, attach-customer |
| Chống race | unique index / update có điều kiện nào |
| Audit log | action name, before/after |
| File | danh sách file tạo/sửa, mỗi file 1 dòng giải thích bằng tiếng Việt |
| Package mới | nếu cần, nêu lý do; không tự `npm install` |

Chỗ nào đặc tả không nói rõ thì **hỏi**, không tự bịa quy tắc nghiệp vụ.
Nếu cần một middleware chưa có (ví dụ `idempotency.js`, chưa được xây), đề xuất tạo nó như một
phần của kế hoạch.

## Bước 3: Triển khai

Thứ tự viết, mỗi tầng theo mẫu tương ứng:

1. Model: `templates/model.md` → `backend/src/models/<Entity>.js`
2. Validator: `templates/validator.md` → `backend/src/validators/<module>.validator.js`
3. Service: `templates/service.md` → `backend/src/services/<module>.service.js`
4. Controller: `templates/controller.md` → `backend/src/controllers/<module>.controller.js`
5. Route: `templates/route.md` → `backend/src/routes/<module>.routes.js` và đăng ký trong
   `backend/src/routes/index.js`

Dùng lại file nền, không viết lại: `AppError`, `sendSuccess`, `normalizePhone`/`maskPhone`,
`authenticate`, `authorize`, `validate`, `asyncHandler`.
Nếu module đã có file thì thêm hàm vào file đó, không tạo file mới.

## Bước 4: Test (vòng lặp sửa lỗi)

1. Viết test theo `templates/test.md` → `backend/tests/<module>.<action>.test.js`.
   Test phải phủ: luồng chính, **từng** luồng ngoại lệ ở bước 2, validation, 401, 403, và
   race/idempotency nếu có.
2. Chạy test (trong `backend/`):
   ```bash
   node --test tests/<module>.<action>.test.js   # file vừa viết
   npm test                                       # toàn bộ, để chắc không làm hỏng API cũ
   ```
3. **Có test fail:**
   - Đọc lỗi, xác định nguyên nhân nằm ở code hay ở test.
   - Mặc định sửa **code** cho đúng đặc tả. Chỉ sửa test khi test sai so với đặc tả, và phải
     nói rõ lý do với người dùng. Không xoá/skip test để cho qua.
   - Quay lại bước 3 → chạy lại bước 4.
   - Sau **3 vòng** vẫn fail: dừng, báo người dùng lỗi gì, đã thử gì, đề xuất hướng xử lý.
4. **Toàn bộ pass** → sang bước 5. Báo số test pass thật (dòng `# pass` / `# fail`).

## Bước 5: Xuất tài liệu API cho frontend

Viết theo `templates/openapi.md`, vào `docs-api/<module>.yaml` ở gốc dự án (OpenAPI 3.1).

- Mỗi module một file (`customers.yaml`, `invoices.yaml`...). File đã có thì **thêm** path/schema
  vào, không ghi đè phần cũ.
- Mô tả phải khớp đúng code vừa test: status code, tên trường, ví dụ lấy từ response thật.
- Kiểm tra YAML hợp lệ:
  ```bash
  ruby -ryaml -e 'YAML.load_file("docs-api/<module>.yaml"); puts "OK"'
  ```

## Bước 6: Tạo dữ liệu mẫu (db ảo) cho tính năng

Mỗi tính năng đều phải có dữ liệu mẫu để xem giao diện và test tay. Làm theo skill **`/seed-feature`**
(`.claude/skills/seed-feature/SKILL.md`), đối số là module vừa làm:

- Tính năng có collection mới, hoặc trạng thái hiển thị mới → tạo/sửa `backend/scripts/seeds/<module>.seed.js`,
  đăng ký trong `seeds/index.js`, thêm test nội dung vào `tests/seed.test.js`.
- Phủ **mọi trạng thái hiển thị** đã liệt kê ở bước 2 (status, cờ như `canRedeem`, `expiringSoon`...).
- Chạy `npm test` lại sau khi thêm seed (test seed tự kiểm tra: chạy lại không trùng, reset sạch).
- Chỉ bỏ qua bước này khi tính năng **không đọc dữ liệu nào để hiển thị** (vd API chỉ ghi như logout,
  hoặc đọc collection đã có seed đủ trạng thái); khi đó ghi rõ lý do trong phần Kết thúc.
- **Không tự chạy seed lên DB thật** trong `.env`; chỉ chạy khi người dùng yêu cầu.

## Kết thúc

Tóm tắt ngắn cho người dùng:
- Endpoint đã làm, quyền cần có.
- File đã tạo/sửa.
- Kết quả test (số pass/fail).
- Đường dẫn file YAML.
- Dữ liệu mẫu: module seed + lệnh chạy (`npm run seed -- --only=<module> [--customer=<mã khách>]`),
  hoặc lý do không cần seed.
- Điểm đặc tả còn mơ hồ hoặc việc còn để sau (nếu có).

Không commit/push nếu người dùng chưa yêu cầu.
