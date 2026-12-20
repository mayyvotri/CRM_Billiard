---
name: ui-stitch
description: Dựng giao diện frontend (React + Vite + TS + Tailwind v4) cho Điểm Hẹn CRM từ một file OpenAPI YAML trong docs-api/ và một màn thiết kế Google Stitch (lấy màn có sẵn hoặc sinh màn mới từ chức năng được chỉ định), theo quy trình đọc YAML → lấy/sinh màn Stitch → phân tích (xin duyệt) → triển khai → test (lỗi thì triển khai lại) → báo thành công. Dùng khi người dùng yêu cầu làm màn hình/form/trang gắn với một API, operationId hoặc UC và nhắc tới Stitch / Google Stitch.
argument-hint: "<file yaml> <operationId hoặc chức năng> [tên/ID màn Stitch]  (vd: docs-api/customers.yaml createCustomer \"Tạo khách hàng tại quầy\")"
---

# ui-stitch: dựng giao diện từ YAML + Google Stitch đến khi test pass

Yêu cầu đầu vào: **$ARGUMENTS**

Làm tuần tự 6 bước, không bỏ bước, không gộp bước. Trao đổi bằng tiếng Việt; comment code và
thông báo hiển thị cho người dùng cuối cũng bằng tiếng Việt.

- Thư mục làm việc: `frontend/` (Vite + React 19 + TypeScript, Tailwind v4, lint bằng `oxlint`).
- **Project Stitch mặc định:** `Gradient SaaS CRM Dashboard`, `projectId = 2005663056981468792`
  (đã có khoảng 40 màn "… - Điểm Hẹn CRM"). Người dùng chỉ định project khác thì dùng project đó.
- Code mẫu đầy đủ, **đã chạy pass**, cho `POST /customers` (UC-12) nằm ở **Phụ lục** cuối file.
- Skill anh em: `ui-feature` (cùng quy trình, cũng đọc thiết kế từ Stitch, bản rút gọn). Không dùng lẫn token Stitch với token cũ
  trong cùng một màn.

---

## Bước 0: Kiểm tra môi trường (chỉ lần đầu)

1. `package.json` đã có `vitest`, `jsdom`, `@testing-library/*`, `msw`, `tailwindcss`,
   `@tailwindcss/vite`. Stitch **không cần package mới**. Thiếu package nào thì đề xuất và chờ duyệt.
2. Phải có 3 thứ dùng chung cho màn Stitch. Thiếu thì **đề xuất, giải thích bằng tiếng Việt, chờ
   duyệt** rồi mới tạo (mẫu ở Phụ lục A):
   - `src/styles/stitch-theme.css`: token `@theme` chép từ Stitch, được `@import` trong `src/index.css`.
   - `<link>` font **Material Symbols Outlined** trong `index.html`, vì Stitch dùng icon dạng ligature.
   - `src/components/Icon.tsx`: bọc `<span class="material-symbols-outlined">`.
3. Kiểm tra MCP Stitch có chạy không: gọi `mcp__stitch__list_projects`. Lỗi xác thực thì dừng, báo
   người dùng kết nối lại Stitch (`/mcp`).

## Bước 1: Đọc YAML

1. Đọc `CLAUDE.md` ở gốc dự án (quy ước response, `error.code`, tiền/điểm, múi giờ).
2. Đọc file YAML được chỉ định (mặc định trong `docs-api/` ở gốc dự án; `frontend/docs-api/` là bản
   sao). Tìm operation theo `operationId`, hoặc theo mô tả chức năng.
3. Ghi lại: method + path, `security` / quyền ("Quyền cần có" trong `description`), request schema
   (trường, kiểu, bắt buộc, ràng buộc, `additionalProperties`), **mọi** response status + schema +
   example, các `error.code`, trường hợp đặc biệt trong `description` (vd `200 + meta.created=false`).
4. **Chỉ tin YAML.** Không đoán hành vi từ code backend. YAML thiếu/mơ hồ thì hỏi, hoặc đề xuất chạy
   `/api-feature` để cập nhật YAML.
5. Đọc code frontend sẵn có (`src/api/`, `src/features/`, `src/components/`, `src/utils/validators.ts`)
   để dùng lại (`apiRequest`, `ApiError`, `isVnPhone`, `EMAIL_RE`, `PASSWORD_RULES`...).

## Bước 2: Lấy hoặc sinh màn trên Google Stitch

### 2.1 Tìm màn có sẵn

1. `mcp__stitch__list_screens({ projectId })` → tìm theo `title` (người dùng đưa tên/ID màn, hoặc
   tên chứa chức năng/UC). Ưu tiên bản `DESKTOP` (1440) cho Boss/Staff, `MOBILE` (390) cho Customer,
   trừ khi người dùng chỉ định.
2. Có màn khớp → báo người dùng tên màn + `screenId`, sang 2.3.
3. Không có → sang 2.2. **Không tự bịa giao diện ngoài Stitch.**

### 2.2 Sinh màn mới từ chức năng được chỉ định

1. Lấy design system của project để màn mới đồng bộ:
   `mcp__stitch__list_design_systems({ projectId })` → lấy `assets/<id>`.
2. Soạn prompt tiếng Việt từ kết quả bước 1 (mẫu bên dưới) và **cho người dùng xem prompt trước khi
   gửi**, vì việc sinh màn sẽ thêm màn vào project Stitch của họ.
3. `mcp__stitch__generate_screen_from_text({ projectId, prompt, deviceType, designSystem })`.
   - Mất vài phút. **Không retry.** Bị timeout hoặc lỗi kết nối thì cứ 30 giây gọi `list_screens`/`get_screen`
     một lần, tối đa 10 lần, để tìm màn mới.
   - `output_components` có text/gợi ý thì chuyển nguyên cho người dùng.
4. Cho người dùng xem screenshot (cách xem ở 2.3). Cần chỉnh thì dùng
   `mcp__stitch__edit_screens({ projectId, selectedScreenIds: [screenId], prompt })`. Muốn xem nhiều
   phương án thì dùng `generate_variants`. Lặp lại tới khi người dùng chốt màn.

Mẫu prompt sinh màn (thay `<...>`):

```
Màn "<Tên màn> - Điểm Hẹn CRM (<Desktop 1440 | Mobile 390>)" cho CLB bida Điểm Hẹn (POCKET/CARAM).
Người dùng: <BOSS/STAFF/CUSTOMER>. Mục đích: <UC-xx: mô tả chức năng>.
Form/Hiển thị gồm (đúng thứ tự, đúng nhãn tiếng Việt):
- <Nhãn> * (bắt buộc, <ràng buộc: 2–100 ký tự / SĐT VN / YYYY-MM-DD...>) — icon <tên Material Symbol>
- ...
Nút chính: "<Nhãn nút>". Có trạng thái đang gửi (nút mờ, chữ "Đang lưu...").
Vẽ sẵn: banner lỗi đỏ (role alert) phía trên form, banner thành công xanh (role status),
lỗi dưới từng ô. Trường hợp đặc biệt: <vd "SĐT đã có hồ sơ" → banner thông tin, không phải lỗi>.
Tiền hiển thị kiểu 150.000 ₫, điểm là số nguyên. Toàn bộ chữ tiếng Việt có dấu. Không dùng ảnh thật.
```

### 2.3 Tải HTML + screenshot về để đọc

`mcp__stitch__get_screen({ name: "projects/<p>/screens/<s>" })` trả `htmlCode.name`,
`screenshot.name`, `width`, `height`. Tải bằng `mcp__stitch__download_file({ name })`. **Không** fetch
`downloadUrl` trực tiếp, vì URL đó cần credential.

- **HTML** trả về field `html`. Màn lớn có thể vượt giới hạn và bị lưu ra file
  `.../tool-results/mcp-stitch-download_file-*.txt`. Khi đó trích bằng:
  `jq -r .html <file> > <scratchpad>/stitch/<screen>.html`
- **Screenshot** luôn lớn (base64), nên bị lưu ra file. Giải mã rồi thu nhỏ để xem:
  ```bash
  mkdir -p <scratchpad>/stitch
  jq -r .image <file> | base64 -d > <scratchpad>/stitch/<screen>.png
  sips -Z 1400 <scratchpad>/stitch/<screen>.png --out <scratchpad>/stitch/<screen>-small.png
  ```
  rồi `Read` file PNG để xem. Ảnh Stitch ở **tỉ lệ 2x**: màn 1440 cho ảnh 2560–2900px, màn 390 cho ảnh 780px.

### 2.4 Chuyển HTML Stitch → React + Tailwind v4 của dự án

HTML Stitch dùng Tailwind **CDN v3** + `<script id="tailwind-config">`. Quy tắc chuyển:

1. **Nguồn token là `tailwind-config` của chính màn đó**, KHÔNG lấy `designTheme` của project:
   hai nơi này có thể khác nhau, vd project có `designTheme` tím `#6366f1` còn các màn Điểm Hẹn dùng
   xanh `#003820` / vàng `#febf14`.
2. Map config sang `@theme` trong `src/styles/stitch-theme.css`:
   | `tailwind.config.theme.extend` | Tailwind v4 `@theme` | Class dùng |
   |---|---|---|
   | `colors["surface-container-low"]` | `--color-surface-container-low: #eff4ff;` | `bg-surface-container-low` |
   | `fontSize["body-sm-medium"] = ["14px", {lineHeight, fontWeight}]` | `--text-body-sm-medium: 14px;` `--text-body-sm-medium--line-height: 20px;` `--text-body-sm-medium--font-weight: 500;` | `text-body-sm-medium` |
   | `letterSpacing` trong fontSize | `--text-<tên>--letter-spacing: -0.02em;` | (đi kèm `text-<tên>`) |
   | `spacing["space-md"]` | `--spacing-space-md: 1rem;` | `p-space-md`, `gap-space-md` |
   | `borderRadius` | chỉ thêm nếu **khác** mặc định Tailwind (lg .5rem, xl .75rem) | |
   | `fontFamily` (toàn Inter) | không thêm: đã có `--font-sans: Inter` | bỏ class `font-body-sm`... |
   Token đã tồn tại mà màn mới có **giá trị khác** thì dừng và hỏi người dùng, không ghi đè im lặng.
   Không đặt trùng tên với token Figma đang có (`brand`, `ink`, `muted`, `placeholder`, `line`, `canvas`).
3. Bỏ: `<script src="cdn.tailwindcss.com">`, `<script id="tailwind-config">`, mọi `<script>` inline
   (`onclick`, `togglePass`...). Thay bằng state React. Bỏ header/footer giả lập nếu App đã có layout.
4. `class` → `className`, `for` → `htmlFor`, `viewbox` → `viewBox`, thẻ tự đóng `<input/>`,
   `href="javascript:void(0)"` → `<button type="button">`.
5. Icon `<span class="material-symbols-outlined">person</span>` → `<Icon name="person" />`
   (`aria-hidden`). Không dùng icon làm tên truy cập của nút.
6. **Dữ liệu demo trong HTML** (tên "Nguyễn Văn Minh", `value="nguyenvana@gmail.com"`, banner "Email
   đã tồn tại" hiện sẵn...) chỉ là minh hoạ: thay bằng state + dữ liệu thật từ API, banner chỉ hiện
   theo trạng thái.
7. Gắn a11y: `label htmlFor` ↔ `input id`, lỗi dùng `role="alert"`, thành công dùng `role="status"`,
   ô lỗi có `aria-invalid` + `aria-describedby`.
8. Phần trang trí lớn (hero, thẻ VIP mockup, SVG bi bida) chỉ giữ nếu người dùng muốn. Hỏi ở bước 3.

## Bước 3: Phân tích và xin duyệt

Trình bày bảng sau (kèm ảnh screenshot Stitch) rồi **dừng chờ duyệt**:

| Mục | Nội dung |
|---|---|
| Chức năng | UC + tên màn, vai trò dùng (BOSS/STAFF/CUSTOMER) |
| API | method + path + operationId, quyền cần có |
| Màn Stitch | tiêu đề + `screenId` (có sẵn hay vừa sinh), device, kích thước |
| Token | token mới thêm vào `stitch-theme.css` (hoặc "dùng lại, không thêm") |
| Field ↔ schema | mỗi ô nhập/hiển thị ↔ trường schema, validate client (bắt buộc, min/max, định dạng) |
| Phần bỏ/giữ | phần nào của HTML Stitch bỏ (demo, header giả, SSO chưa có API...) và lý do |
| Trạng thái UI | idle / loading (khoá nút) / thành công / lỗi; trạng thái đặc biệt từ `description` |
| Map lỗi | mỗi `error.code` → thông báo tiếng Việt + vị trí (dưới field / banner); `VALIDATION_ERROR.details` → lỗi theo field |
| Idempotency-Key | có nếu là thao tác tiền/điểm/voucher; `crypto.randomUUID()` 1 lần mỗi lượt submit, retry gửi lại cùng key |
| Hiển thị | tiền `Intl.NumberFormat('vi-VN')` + "₫", điểm số nguyên, ngày giờ theo `Asia/Ho_Chi_Minh` |
| File | danh sách file tạo/sửa, mỗi file 1 dòng giải thích |
| Package mới | nếu cần, nêu lý do; không tự cài |

**Không** tính lại tiền/điểm ở frontend để gửi lên làm giá trị thật: backend là nguồn sự thật.

## Bước 4: Triển khai

Thứ tự viết (theo mẫu ở Phụ lục B):

1. `src/api/client.ts`: **đã có** (`apiRequest`, `ApiError`, `saveTokens`, tuỳ chọn `auth: false`
   cho API công khai). Không viết lại.
2. `src/api/<module>.ts`: type TypeScript chép **đúng tên trường** từ schema YAML và hàm gọi API.
   Module đã có file thì thêm hàm vào đó.
3. `src/styles/stitch-theme.css`: thêm token còn thiếu (theo 2.4).
4. `src/features/<module>/<TênComponent>.tsx`: dựng theo HTML Stitch đã chuyển đổi.
   Rẽ nhánh theo `error.code`, **không** theo `message`.
5. Gắn vào `App.tsx` (hoặc router nếu đã có) để xem bằng `npm run dev`. **Không làm vỡ luồng hiện có**:
   `App.test.tsx` phải tiếp tục pass.

Quy ước TypeScript: `verbatimModuleSyntax` (import type dùng `import type`), `erasableSyntaxOnly`
(không `enum`, không parameter properties). Trên macOS `sed` không hiểu `\b`, nên thay hàng loạt bằng `perl -pi -e`.

## Bước 5: Test (vòng lặp: lỗi thì triển khai lại)

1. Viết `src/features/<module>/<TênComponent>.test.tsx` theo mẫu Phụ lục B.4. Handler MSW trả
   **đúng example trong YAML**. Phải phủ:
   - Nội dung chính theo Stitch (heading, nhãn, placeholder).
   - Luồng thành công cho từng status 2xx trong YAML (vd 201 và 200).
   - **Từng** `error.code` ở bước 3, cộng thêm `NETWORK_ERROR` (dùng `HttpResponse.error()`).
   - Validate client (không gọi API khi sai) và chấp nhận các example hợp lệ trong YAML.
   - Body gửi lên khớp schema (không gửi trường thừa hay trường rỗng) và có Bearer token nếu API cần auth.
   - Nút bị khoá khi đang gửi, API chỉ được gọi 1 lần.
2. Chạy trong `frontend/`, **đủ cả 4 lệnh**:
   ```bash
   npx vitest run src/features/<module>   # test vừa viết
   npm test                                # toàn bộ test (kể cả App.test.tsx)
   npx tsc -b                              # kiểm tra kiểu
   npm run lint && npm run build           # oxlint + build production
   ```
3. Kiểm tra token đã vào CSS build: `grep -o '\.p-space-lg{[^}]*}' dist/assets/*.css`. Class nào
   không sinh ra (thiếu token) thì tính là fail.
4. Đối chiếu giao diện với screenshot Stitch: chạy `npm run dev` ở nền, chụp với
   **cửa sổ = kích thước ảnh Stitch / 2**, rồi so bố cục, màu, khoảng cách, chữ, bo góc. Lệch rõ rệt
   (vd card lệch > ~8px, sai màu nền/nút) thì tính là fail:
   ```bash
   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu \
     --hide-scrollbars --user-data-dir=<scratchpad>/chrome --window-size=<W/2>,<H/2> \
     --force-device-scale-factor=2 --virtual-time-budget=4000 \
     --screenshot=<scratchpad>/ui.png http://localhost:5173/ &
   ```
   Chrome có thể không tự thoát: đợi file ảnh xuất hiện rồi `pkill -f "user-data-dir=<scratchpad>/chrome"`.
   Màn cần đăng nhập thì tạm render thẳng component trong một file ở scratchpad, không sửa luồng App
   chỉ để chụp. Xong thì tắt dev server.
5. **Có lỗi** (test fail, tsc/lint/build lỗi, thiếu class, hoặc lệch Stitch):
   - Đọc lỗi, xác định nguyên nhân ở code hay ở test.
   - Mặc định sửa **code** cho khớp YAML + Stitch. Chỉ sửa test khi test sai so với YAML, và phải
     nói rõ lý do. Không xoá, `skip` hay `only` test để cho qua.
   - **Quay lại bước 4**, sửa, rồi chạy lại **toàn bộ** bước 5.
   - Đếm vòng. Sau **3 vòng** vẫn lỗi thì dừng, báo người dùng: lỗi gì (trích output), đã thử gì,
     đề xuất hướng xử lý.
6. **Tất cả pass** → sang bước 6. Lấy số liệu thật từ output vitest (dòng `Tests  N passed`).

## Bước 6: Thông báo kết quả

Chỉ khi bước 5 pass hết mới báo theo mẫu:

```
✅ THÀNH CÔNG: <tên chức năng> (<operationId>)

- API: <METHOD> <path>, quyền <permission>
- Stitch: <tiêu đề màn> (projects/<p>/screens/<s>), <có sẵn | vừa sinh>
- File đã tạo/sửa:
  - src/api/...
  - src/features/...
- Test: <N> passed, 0 failed (vitest) | tsc OK | lint OK | build OK | so ảnh Stitch OK
- Số vòng sửa lỗi: <k>
- Chạy thử: cd frontend && npm run dev → http://localhost:5173
- Dữ liệu mẫu để xem màn: cd backend && npm run seed -- --only=<module> --customer=<mã khách>
  (module chưa có seed → tạo bằng /seed-feature trước khi báo xong)
- Còn để sau / điểm mơ hồ: <nếu có>
```

Không commit/push nếu người dùng chưa yêu cầu. Không xoá hay sửa màn Stitch của người dùng nếu chưa hỏi.

---

# Phụ lục: code mẫu hoàn chỉnh cho `POST /customers` (UC-12, operationId `createCustomer`)

Đã chạy thật trên bản sao `frontend/` (2026-11-20): **53/53 test pass** (11 test mới + 42 test cũ),
`tsc -b` OK, `oxlint` OK, `vite build` OK, CSS build có đủ class token Stitch.

Nguồn: `docs-api/customers.yaml` + token của màn Stitch "Đăng Ký Khách Hàng - Điểm Hẹn CRM (Desktop 1440)"
(`projects/2005663056981468792/screens/6e3151de44fc4985b8d2c5574f6fcff7`).
- Request: `fullName` (2–100, bắt buộc), `phone` (SĐT VN, bắt buộc), `birthday` (YYYY-MM-DD, không ở
  tương lai), `note` (≤ 500). `additionalProperties: false`.
- 201: tạo mới (`meta.created = true`). **200: SĐT đã có hồ sơ** (`meta.created = false`), không phải lỗi.
- Lỗi: 400 `VALIDATION_ERROR` (có `details`), 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 500 `INTERNAL_ERROR`.
- Quyền: `customer.write` (Boss, Staff).

Prompt Stitch đã dùng cho màn này nếu cần sinh lại (2.2):

```
Màn "Tạo Khách Hàng Tại Quầy - Điểm Hẹn CRM (Desktop 1440)" cho CLB bida Điểm Hẹn (POCKET/CARAM).
Người dùng: STAFF/BOSS. Mục đích: UC-12 tạo nhanh hồ sơ cho khách chưa có tài khoản.
Card trắng bo 24px giữa nền surface, badge "Tại quầy", tiêu đề "Tạo khách hàng".
Form: Họ và tên * (icon person), Số điện thoại * (icon call), Ngày sinh (date, icon cake),
Ghi chú (textarea 3 dòng, icon sticky_note_2). Nút chính "Tạo khách hàng" + icon arrow_forward.
Vẽ sẵn banner lỗi đỏ, banner thành công xanh "Đã tạo khách hàng KH000001.",
banner "Khách đã có hồ sơ (KH000001): Nguyễn Văn A, 120 điểm." (không phải lỗi), lỗi dưới từng ô.
```

## A. Thiết lập dùng chung cho màn Stitch (một lần, sau khi người dùng duyệt)

`index.html`: thêm trong `<head>`, trước `<title>`:

```html
<!-- Icon Material Symbols dùng trong thiết kế Google Stitch -->
<link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200" rel="stylesheet" />
```

`src/index.css`: thêm ngay sau `@import "tailwindcss";`

```css
@import "./styles/stitch-theme.css";
```

`src/styles/stitch-theme.css` (chỉ chứa token mà các màn đang dùng; màn sau cần thêm thì bổ sung):

```css
/* Token lấy từ <script id="tailwind-config"> của màn Stitch
   "Đăng Ký Khách Hàng - Điểm Hẹn CRM" (projects/2005663056981468792/screens/6e3151de44fc4985b8d2c5574f6fcff7).
   Tailwind v4: colors → --color-*, fontSize → --text-* (+ --line-height / --font-weight), spacing → --spacing-* */
@theme {
  --color-primary: #003820;
  --color-primary-container: #0f5132;
  --color-on-primary: #ffffff;
  --color-secondary-container: #febf14;
  --color-surface: #f8f9ff;
  --color-surface-container-lowest: #ffffff;
  --color-surface-container-low: #eff4ff;
  --color-surface-container-high: #dee9fc;
  --color-on-surface: #121c2a;
  --color-on-surface-variant: #404942;
  --color-outline: #707971;
  --color-error: #ba1a1a;
  --color-error-container: #ffdad6;
  --color-on-error-container: #93000a;

  --text-caption: 12px;
  --text-caption--line-height: 16px;
  --text-body-sm: 14px;
  --text-body-sm--line-height: 20px;
  --text-body-sm-medium: 14px;
  --text-body-sm-medium--line-height: 20px;
  --text-body-sm-medium--font-weight: 500;
  --text-body-regular: 16px;
  --text-body-regular--line-height: 24px;
  --text-body-semibold: 16px;
  --text-body-semibold--line-height: 24px;
  --text-body-semibold--font-weight: 600;
  --text-headline-xl: 32px;
  --text-headline-xl--line-height: 40px;
  --text-headline-xl--letter-spacing: -0.02em;
  --text-headline-xl--font-weight: 700;

  --spacing-space-xs: 0.25rem;
  --spacing-space-sm: 0.5rem;
  --spacing-space-md: 1rem;
  --spacing-space-lg: 1.5rem;
  --spacing-space-xl: 2rem;
}

/* Icon Material Symbols (font nạp trong index.html) */
.material-symbols-outlined {
  font-variation-settings: 'FILL' 0, 'wght' 400, 'GRAD' 0, 'opsz' 24;
  line-height: 1;
}
```

`src/components/Icon.tsx`:

```tsx
// Icon Material Symbols như trong HTML của Stitch: <span class="material-symbols-outlined">person</span>
// Chỉ để trang trí → aria-hidden, test không truy vấn theo icon
export function Icon({ name, className = '' }: { name: string; className?: string }) {
  return (
    <span aria-hidden="true" className={`material-symbols-outlined select-none ${className}`}>
      {name}
    </span>
  )
}
```

## B.1 `src/api/client.ts`

Đã có trong dự án, dùng lại: `apiRequest<T, M>(path, { method, body, idempotencyKey, auth, signal })`
trả `{ status, body }`; lỗi ném `ApiError { code, status, details, requestId }`; mất mạng ném `code = 'NETWORK_ERROR'`.
Token đọc từ `sessionStorage` rồi tới `localStorage` (`accessToken`).

## B.2 `src/api/customers.ts`: type + hàm gọi API (chép đúng schema YAML)

```ts
import { apiRequest } from './client'

// docs-api/customers.yaml → components.schemas.CreateCustomerRequest
export type CreateCustomerRequest = {
  fullName: string // 2–100
  phone: string // SĐT VN, backend chuẩn hoá về 0xxxxxxxxx
  birthday?: string // YYYY-MM-DD, không ở tương lai
  note?: string // ≤ 500
}

// components.schemas.Customer
export type Customer = {
  id: string
  customerCode: string
  fullName: string
  phone: string // bị che (0912***678) nếu thiếu quyền customer.viewFullPhone
  birthday: string | null
  note: string
  pointBalance: number
  totalSpent: number // VND
  totalVisits: number
  customerTier: string
  status: 'ACTIVE' | 'LOCKED' | 'MERGED' | 'ANONYMIZED'
  hasAccount: boolean
  createdAt: string // ISO 8601 UTC
}

// POST /customers (createCustomer, UC-12), quyền customer.write
// 201 → tạo mới (created=true); 200 → SĐT đã có hồ sơ, trả hồ sơ cũ (created=false), KHÔNG phải lỗi
// Lỗi: 400 VALIDATION_ERROR (details), 401 UNAUTHENTICATED, 403 FORBIDDEN, 500 INTERNAL_ERROR
export async function createCustomer(input: CreateCustomerRequest) {
  const { status, body } = await apiRequest<Customer, { created: boolean }>('/customers', {
    method: 'POST',
    body: input,
  })
  return { customer: body.data, created: body.meta?.created ?? status === 201 }
}
```

## B.3 `src/features/customers/CreateCustomerForm.tsx`: component chuyển từ HTML Stitch

```tsx
import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ApiError } from '../../api/client'
import { createCustomer } from '../../api/customers'
import type { CreateCustomerRequest, Customer } from '../../api/customers'
import { Icon } from '../../components/Icon'
import { isVnPhone } from '../../utils/validators'

type Field = 'fullName' | 'phone' | 'birthday' | 'note'
type FieldErrors = Partial<Record<Field, string>>

// Thông báo theo error.code (mục 8.5). Không hiển thị message thô từ server.
const ERROR_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR: 'Thông tin chưa hợp lệ, vui lòng kiểm tra lại.',
  UNAUTHENTICATED: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.',
  FORBIDDEN: 'Bạn không có quyền tạo hồ sơ khách hàng.',
  NETWORK_ERROR: 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.',
}
const DEFAULT_ERROR = 'Có lỗi xảy ra, vui lòng thử lại.'

// Ngày hôm nay theo giờ Việt Nam (YYYY-MM-DD), dùng chặn ngày sinh ở tương lai
const todayVN = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date())

// Validate phía client, khớp ràng buộc trong YAML (backend vẫn validate lại)
function validate(v: CreateCustomerRequest): FieldErrors {
  const e: FieldErrors = {}
  const name = v.fullName.trim()
  if (name.length < 2 || name.length > 100) e.fullName = 'Họ tên từ 2 đến 100 ký tự.'
  if (!isVnPhone(v.phone)) e.phone = 'Số điện thoại không hợp lệ.'
  if (v.birthday && v.birthday > todayVN()) e.birthday = 'Ngày sinh không được ở tương lai.'
  if (v.note && v.note.length > 500) e.note = 'Ghi chú tối đa 500 ký tự.'
  return e
}

// Ô nhập theo mẫu Stitch: nền surface-container-low, icon trái, focus nổi lên nền trắng
function StitchField({ id, label, icon, required, error, children }: {
  id: string
  label: string
  icon: string
  required?: boolean
  error?: string
  children: ReactNode
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-body-sm-medium text-on-surface">
        {label} {required && <span className="text-error">*</span>}
      </label>
      <div
        className={`relative rounded-xl bg-surface-container-low transition-all focus-within:bg-surface-container-lowest focus-within:shadow-md ${
          error ? 'ring-1 ring-error' : ''
        }`}
      >
        <div className="pointer-events-none absolute top-3 left-0 flex pl-space-sm text-on-surface-variant">
          <Icon name={icon} className="text-[20px]" />
        </div>
        {children}
      </div>
      {error && (
        <p id={`${id}-error`} className="text-caption text-error">
          {error}
        </p>
      )}
    </div>
  )
}

const inputClass =
  'w-full rounded-xl bg-transparent pr-space-md pl-10 text-body-regular text-on-surface placeholder:text-outline focus:outline-none'

type Props = { onCreated?: (customer: Customer, created: boolean) => void }

export default function CreateCustomerForm({ onCreated }: Props) {
  const [values, setValues] = useState<Required<CreateCustomerRequest>>({
    fullName: '',
    phone: '',
    birthday: '',
    note: '',
  })
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [result, setResult] = useState<{ customer: Customer; created: boolean } | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const bind = (field: Field) => ({
    id: field,
    value: values[field],
    'aria-invalid': fieldErrors[field] ? true : undefined,
    'aria-describedby': fieldErrors[field] ? `${field}-error` : undefined,
    onChange: (ev: { target: { value: string } }) => setValues((s) => ({ ...s, [field]: ev.target.value })),
  })

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault()
    if (submitting) return
    setFormError(null)
    setResult(null)

    const errors = validate(values)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    // Chỉ gửi trường có giá trị; không gửi trường ngoài schema (additionalProperties: false)
    const payload: CreateCustomerRequest = {
      fullName: values.fullName.trim(),
      phone: values.phone.trim(),
      ...(values.birthday ? { birthday: values.birthday } : {}),
      ...(values.note.trim() ? { note: values.note.trim() } : {}),
    }

    setSubmitting(true)
    try {
      const res = await createCustomer(payload)
      setResult(res)
      onCreated?.(res.customer, res.created)
    } catch (err) {
      if (err instanceof ApiError) {
        // VALIDATION_ERROR.details[].field = "body.phone" → lấy phần sau dấu chấm cuối
        if (err.code === 'VALIDATION_ERROR') {
          const fe: FieldErrors = {}
          for (const d of err.details) {
            const key = d.field?.split('.').pop() as Field | undefined
            if (key && d.message) fe[key] = d.message
          }
          setFieldErrors(fe)
        }
        setFormError(ERROR_MESSAGES[err.code] ?? DEFAULT_ERROR)
      } else {
        setFormError(DEFAULT_ERROR)
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface px-4 py-space-xl">
      <form
        onSubmit={handleSubmit}
        noValidate
        className="w-full max-w-[560px] space-y-space-md rounded-3xl bg-surface-container-lowest p-space-lg shadow-xl lg:p-space-xl"
      >
        <div className="space-y-space-xs">
          <span className="inline-block rounded-full bg-primary-container/10 px-3 py-1 text-caption font-semibold tracking-wider text-primary-container uppercase">
            Tại quầy
          </span>
          <h1 className="text-headline-xl text-on-surface">Tạo khách hàng</h1>
          <p className="text-body-sm text-on-surface-variant">
            Tạo nhanh hồ sơ cho khách chưa có tài khoản. Khách tự kích hoạt sau.
          </p>
        </div>

        {formError && (
          <div role="alert" className="flex items-start gap-space-sm rounded-xl bg-error-container p-space-sm text-body-sm text-on-error-container">
            <Icon name="error" className="text-[20px] text-error" />
            <span>{formError}</span>
          </div>
        )}

        {result && (
          <div role="status" className="flex items-start gap-space-sm rounded-xl bg-primary-container/10 p-space-sm text-body-sm text-primary-container">
            <Icon name="check_circle" className="text-[20px]" />
            <span>
              {result.created
                ? `Đã tạo khách hàng ${result.customer.customerCode}.`
                : `Khách đã có hồ sơ (${result.customer.customerCode}): ${result.customer.fullName}, ${new Intl.NumberFormat('vi-VN').format(result.customer.pointBalance)} điểm.`}
            </span>
          </div>
        )}

        <StitchField id="fullName" label="Họ và tên" icon="person" required error={fieldErrors.fullName}>
          <input {...bind('fullName')} type="text" placeholder="Nguyễn Văn A" className={`${inputClass} h-11`} />
        </StitchField>

        <StitchField id="phone" label="Số điện thoại" icon="call" required error={fieldErrors.phone}>
          <input {...bind('phone')} type="tel" placeholder="0901 234 567" className={`${inputClass} h-11`} />
        </StitchField>

        <StitchField id="birthday" label="Ngày sinh" icon="cake" error={fieldErrors.birthday}>
          <input {...bind('birthday')} type="date" max={todayVN()} className={`${inputClass} h-11`} />
        </StitchField>

        <StitchField id="note" label="Ghi chú" icon="sticky_note_2" error={fieldErrors.note}>
          <textarea {...bind('note')} rows={3} maxLength={500} placeholder="Khách quen bàn Pool 3" className={`${inputClass} resize-none py-2.5`} />
        </StitchField>

        <button
          type="submit"
          disabled={submitting}
          className="flex h-12 w-full cursor-pointer items-center justify-center gap-space-xs rounded-xl bg-primary-container text-body-semibold text-on-primary shadow-lg transition-all hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span>{submitting ? 'Đang lưu...' : 'Tạo khách hàng'}</span>
          {!submitting && <Icon name="arrow_forward" className="text-[20px]" />}
        </button>
      </form>
    </div>
  )
}
```

## B.4 `src/features/customers/CreateCustomerForm.test.tsx`: test theo YAML

```tsx
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse, delay } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import CreateCustomerForm from './CreateCustomerForm'

const URL = '/api/v1/customers'

// Lấy nguyên example 201 trong docs-api/customers.yaml
const created = {
  id: '6740a1f2c3b4d5e6f7a8b9c0',
  customerCode: 'KH000001',
  fullName: 'Nguyễn Văn A',
  phone: '0912345678',
  birthday: '1995-03-20',
  note: 'Khách quen bàn Pool 3',
  pointBalance: 0,
  totalSpent: 0,
  totalVisits: 0,
  customerTier: 'MEMBER',
  status: 'ACTIVE',
  hasAccount: false,
  createdAt: '2026-11-19T08:30:00.000Z',
}
// Example 200 (SĐT đã có hồ sơ)
const existing = {
  ...created,
  phone: '0912***678',
  note: '',
  pointBalance: 1200,
  totalSpent: 1500000,
  totalVisits: 4,
  hasAccount: true,
  createdAt: '2026-10-02T12:00:00.000Z',
}

const ok = (data: unknown, isNew: boolean) =>
  HttpResponse.json({ success: true, data, meta: { created: isNew } }, { status: isNew ? 201 : 200 })
const fail = (status: number, code: string, details?: unknown[]) =>
  HttpResponse.json({ success: false, error: { code, message: 'x', ...(details ? { details } : {}) } }, { status })

async function fillAndSubmit(fullName = 'Nguyễn Văn A', phone = '0912345678') {
  const user = userEvent.setup()
  render(<CreateCustomerForm />)
  if (fullName) await user.type(screen.getByLabelText(/Họ và tên/), fullName)
  if (phone) await user.type(screen.getByLabelText(/Số điện thoại/), phone)
  await user.click(screen.getByRole('button', { name: /Tạo khách hàng/ }))
  return user
}

describe('CreateCustomerForm (POST /customers, UC-12)', () => {
  it('hiển thị đúng nội dung theo Stitch', () => {
    render(<CreateCustomerForm />)
    expect(screen.getByRole('heading', { name: 'Tạo khách hàng' })).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Nguyễn Văn A')).toBeInTheDocument()
    expect(screen.getByLabelText(/Ngày sinh/)).toHaveAttribute('type', 'date')
    expect(screen.getByLabelText(/Ghi chú/)).toBeInTheDocument()
  })

  it('201: tạo mới, gửi đúng body + Bearer token, hiện mã khách, gọi onCreated', async () => {
    sessionStorage.setItem('accessToken', 'tok123')
    let sent: unknown
    let auth: string | null = null
    server.use(
      http.post(URL, async ({ request }) => {
        sent = await request.json()
        auth = request.headers.get('Authorization')
        return ok(created, true)
      }),
    )
    const onCreated = vi.fn()
    const user = userEvent.setup()
    render(<CreateCustomerForm onCreated={onCreated} />)
    await user.type(screen.getByLabelText(/Họ và tên/), '  Nguyễn Văn A ')
    await user.type(screen.getByLabelText(/Số điện thoại/), '0912345678')
    await user.type(screen.getByLabelText(/Ghi chú/), 'Khách quen bàn Pool 3')
    await user.click(screen.getByRole('button', { name: /Tạo khách hàng/ }))

    expect(await screen.findByRole('status')).toHaveTextContent('Đã tạo khách hàng KH000001.')
    // Không gửi trường thừa / trường rỗng; họ tên đã cắt khoảng trắng
    expect(sent).toEqual({ fullName: 'Nguyễn Văn A', phone: '0912345678', note: 'Khách quen bàn Pool 3' })
    expect(auth).toBe('Bearer tok123')
    expect(onCreated).toHaveBeenCalledWith(created, true)
  })

  it('200 + created=false: báo khách đã có hồ sơ, không phải lỗi', async () => {
    server.use(http.post(URL, () => ok(existing, false)))
    await fillAndSubmit()
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Khách đã có hồ sơ (KH000001): Nguyễn Văn A, 1.200 điểm.',
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('validate phía client: không gọi API khi dữ liệu sai', async () => {
    const spy = vi.fn()
    server.use(http.post(URL, () => { spy(); return ok(created, true) }))
    await fillAndSubmit('A', '123')
    expect(screen.getByText('Họ tên từ 2 đến 100 ký tự.')).toBeInTheDocument()
    expect(screen.getByText('Số điện thoại không hợp lệ.')).toBeInTheDocument()
    expect(screen.getByLabelText(/Số điện thoại/)).toHaveAttribute('aria-invalid', 'true')
    expect(spy).not.toHaveBeenCalled()
  })

  it('chấp nhận SĐT dạng +84 có dấu cách (example minimal trong YAML)', async () => {
    let sent: unknown
    server.use(http.post(URL, async ({ request }) => { sent = await request.json(); return ok(created, true) }))
    await fillAndSubmit('Trần Thị B', '+84 987 654 321')
    await screen.findByRole('status')
    expect(sent).toEqual({ fullName: 'Trần Thị B', phone: '+84 987 654 321' })
  })

  it('400 VALIDATION_ERROR: hiện lỗi dưới đúng field từ details', async () => {
    server.use(http.post(URL, () => fail(400, 'VALIDATION_ERROR', [{ field: 'body.phone', message: 'SĐT không hợp lệ' }])))
    await fillAndSubmit()
    expect(await screen.findByText('SĐT không hợp lệ')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Thông tin chưa hợp lệ')
  })

  it.each([
    [401, 'UNAUTHENTICATED', 'Phiên đăng nhập đã hết hạn'],
    [403, 'FORBIDDEN', 'Bạn không có quyền tạo hồ sơ khách hàng'],
    [500, 'INTERNAL_ERROR', 'Có lỗi xảy ra'],
  ])('%i %s: hiện thông báo theo error.code', async (status, code, text) => {
    server.use(http.post(URL, () => fail(status, code)))
    await fillAndSubmit()
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
  })

  it('mất mạng: báo NETWORK_ERROR', async () => {
    server.use(http.post(URL, () => HttpResponse.error()))
    await fillAndSubmit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ')
  })

  it('khoá nút khi đang gửi (chống bấm 2 lần)', async () => {
    const spy = vi.fn()
    server.use(
      http.post(URL, async () => {
        spy()
        await delay(50)
        return ok(created, true)
      }),
    )
    const user = await fillAndSubmit()
    const busy = screen.getByRole('button', { name: 'Đang lưu...' })
    expect(busy).toBeDisabled()
    await user.click(busy)
    await screen.findByRole('status')
    expect(spy).toHaveBeenCalledTimes(1)
  })
})
```

## B.5 Gắn vào `App.tsx` (không phá luồng Login → Đăng ký → Xác thực)

```tsx
import CreateCustomerForm from './features/customers/CreateCustomerForm'

// ...trong switch (view.name):
    case 'home':
      // Staff/Boss có quyền customer.write → màn tạo khách tại quầy (UC-12). Backend vẫn kiểm quyền (403).
      if (view.user.role !== 'CUSTOMER') return <CreateCustomerForm />
      return ( /* màn chào Customer giữ nguyên */ )
```
