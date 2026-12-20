---
name: ui-feature
description: Dựng giao diện frontend (React + Vite + TS) cho Điểm Hẹn CRM từ một file OpenAPI YAML trong docs-api/ và một màn thiết kế Google Stitch (đọc qua MCP Stitch), theo quy trình đọc YAML → đọc thiết kế Stitch → phân tích (xin duyệt) → triển khai → test (lỗi thì triển khai lại) → báo thành công. Dùng khi người dùng yêu cầu làm màn hình, form, trang hoặc chức năng giao diện gắn với một API/operationId/UC.
argument-hint: "<file yaml> <operationId hoặc chức năng> [tên màn hoặc screenId Stitch]  (vd: docs-api/customers.yaml createCustomer \"Đăng Ký Khách Hàng\")"
---

# ui-feature: dựng giao diện từ YAML + Google Stitch đến khi test pass

Yêu cầu đầu vào: **$ARGUMENTS**

Làm tuần tự 6 bước, không bỏ bước, không gộp bước. Trao đổi bằng tiếng Việt; comment code và
thông báo hiển thị cho người dùng cuối cũng bằng tiếng Việt.

Thư mục làm việc: `frontend/` (Vite + React 19 + TypeScript, lint bằng `oxlint`).
Code mẫu đầy đủ cho `POST /customers` (UC-12) nằm ở **Phụ lục** cuối file này.

Nguồn thiết kế: **Google Stitch**, đọc qua MCP `mcp__stitch__*`. Project mặc định là
`Gradient SaaS CRM Dashboard` (`projectId = 2005663056981468792`); người dùng chỉ định project khác
thì dùng project đó. Skill `ui-stitch` có hướng dẫn chi tiết hơn (sinh màn mới, mẫu prompt, Phụ lục A
dùng chung cho Stitch); khi cần thì đọc `.claude/skills/ui-stitch/SKILL.md`.

---

## Bước 0: Kiểm tra môi trường (chỉ lần đầu)

Trong `frontend/`, kiểm tra `package.json` đã có các package dưới đây chưa:

| Package | Vai trò |
|---|---|
| `vitest`, `jsdom` | Chạy test, giả lập trình duyệt |
| `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom` | Render component, mô phỏng thao tác người dùng, assert DOM |
| `msw` | Giả lập API theo ví dụ trong YAML (test không cần backend chạy) |
| `tailwindcss`, `@tailwindcss/vite` | CSS theo stack đã chốt trong CLAUDE.md |

Thiếu package nào thì **đề xuất bằng tiếng Việt và chờ người dùng đồng ý**, không tự cài.
Được duyệt thì cài và cấu hình theo **Phụ lục A**. Stitch **không cần package mới**.

Ngoài ra phải có 3 thứ dùng chung cho màn Stitch. Thiếu thì đề xuất rồi chờ duyệt (mẫu ở Phụ lục A
của skill `ui-stitch`):
- `src/styles/stitch-theme.css`: token `@theme` chép từ Stitch, được `@import` trong `src/index.css`.
- Thẻ `<link>` nạp font **Material Symbols Outlined** trong `index.html`, vì Stitch dùng icon dạng ligature.
- `src/components/Icon.tsx`: bọc `<span class="material-symbols-outlined">`.

Kiểm tra MCP Stitch bằng `mcp__stitch__list_projects`. Nếu lỗi xác thực thì dừng và báo người dùng
kết nối lại Stitch (`/mcp`).

## Bước 1: Đọc YAML

1. Đọc `CLAUDE.md` ở gốc dự án (quy ước response, `error.code`, tiền/điểm, múi giờ).
2. Đọc file YAML được chỉ định (mặc định tìm trong `docs-api/` ở gốc dự án; `frontend/docs-api/`
   là bản sao). Tìm operation theo `operationId`, hoặc theo mô tả chức năng nếu không có id.
3. Ghi lại: method + path, `security` / quyền cần có (dòng "Quyền cần có" trong `description`),
   request schema (trường, kiểu, bắt buộc, ràng buộc), **mọi** response status + schema + example,
   các `error.code` có thể trả về, các trường hợp đặc biệt trong `description`
   (vd `200 + meta.created=false`).
4. **Chỉ tin YAML.** Không đoán hành vi từ code backend. YAML thiếu/mơ hồ thì hỏi người dùng,
   hoặc đề xuất chạy `/api-feature` để cập nhật YAML.
5. Đọc code frontend đang có (`src/api/`, `src/features/`, `src/components/`) để dùng lại,
   không viết trùng.

## Bước 2: Đọc thiết kế Google Stitch

1. **Tìm màn:** gọi `mcp__stitch__list_screens({ projectId })`, rồi tìm theo `title`. Người dùng có
   thể đưa tên màn hoặc `screenId`; nếu không thì tìm theo tên chức năng hoặc mã UC. Mặc định ưu tiên
   bản `DESKTOP` cho Boss/Staff và `MOBILE` cho Customer, trừ khi người dùng chỉ định khác.
   - Thấy màn khớp: báo người dùng tên màn và `screenId`.
   - Không thấy: **dừng và hỏi** người dùng chọn màn nào, hoặc có muốn sinh màn mới không (cách sinh
     màn mới xem bước 2.2 của `ui-stitch`). Không tự bịa giao diện ngoài Stitch.
2. **Tải HTML và screenshot:** `mcp__stitch__get_screen({ name: "projects/<p>/screens/<s>" })` trả về
   `htmlCode.name`, `screenshot.name`, `width` và `height`. Tải cả hai bằng
   `mcp__stitch__download_file({ name })`. **Không** fetch `downloadUrl` trực tiếp, vì URL đó cần credential.
   - HTML lớn sẽ bị lưu ra file `tool-results/...txt`. Trích ra bằng
     `jq -r .html <file> > <scratchpad>/stitch/<screen>.html`.
   - Screenshot luôn bị lưu ra file. Giải mã và thu nhỏ rồi mới `Read` để xem:
     ```bash
     mkdir -p <scratchpad>/stitch
     jq -r .image <file> | base64 -d > <scratchpad>/stitch/<screen>.png
     sips -Z 1400 <scratchpad>/stitch/<screen>.png --out <scratchpad>/stitch/<screen>-small.png
     ```
     Ảnh Stitch ở **tỉ lệ 2x**: màn 1440 cho ảnh rộng khoảng 2560–2900px, màn 390 cho ảnh 780px.
3. **Lấy token:** lấy từ `<script id="tailwind-config">` **của chính màn đó**, không lấy `designTheme`
   của project. Map sang `@theme` trong `src/styles/stitch-theme.css`:
   - `colors.x` → `--color-x`
   - `fontSize.x = [size, {lineHeight, fontWeight, letterSpacing}]` → `--text-x` cùng các biến
     `--text-x--line-height`, `--text-x--font-weight`, `--text-x--letter-spacing`
   - `spacing.x` → `--spacing-x`
   - Bỏ qua `fontFamily` toàn Inter, vì dự án đã có `--font-sans`.

   Nếu một token đã tồn tại nhưng mang **giá trị khác** thì dừng và hỏi người dùng, không ghi đè.
4. **Chuyển HTML sang React:** HTML Stitch là Tailwind CDN v3, chỉ dùng làm **tham khảo**.
   - Bỏ `<script>` CDN, `tailwind-config` và mọi script inline; thay bằng state React.
   - Đổi `class` → `className`, `for` → `htmlFor`, `href="javascript:void(0)"` → `<button type="button">`.
   - Icon `<span class="material-symbols-outlined">x</span>` → `<Icon name="x" />`.
   - Dữ liệu demo trong HTML (tên, email, banner hiện sẵn...) đổi sang dữ liệu thật từ API; banner chỉ
     hiện theo trạng thái.
   - Dùng lại component sẵn có. Bỏ header/footer giả lập nếu App đã có layout.

## Bước 3: Phân tích và xin duyệt

Trình bày bảng sau rồi **dừng chờ duyệt**:

| Mục | Nội dung |
|---|---|
| Chức năng | UC + tên màn hình, vai trò dùng (BOSS/STAFF/CUSTOMER) |
| API | method + path + operationId, quyền cần có |
| Màn Stitch | tiêu đề màn + `screenId`, device, kích thước, kèm ảnh screenshot |
| Token | token mới thêm vào `stitch-theme.css` (hoặc "dùng lại, không thêm") |
| Phần bỏ/giữ | phần nào của HTML Stitch bị bỏ (dữ liệu demo, header giả, chức năng chưa có API...) và lý do |
| Field ↔ schema | mỗi ô nhập/hiển thị ↔ trường trong schema, validate phía client (bắt buộc, min/max, định dạng) |
| Trạng thái UI | idle / loading (khoá nút) / thành công / lỗi; trạng thái đặc biệt từ `description` |
| Map lỗi | mỗi `error.code` → thông báo tiếng Việt + cách hiển thị (dưới field hay banner); `VALIDATION_ERROR.details` → lỗi theo field |
| Idempotency-Key | có nếu là thao tác tiền/điểm/voucher (CLAUDE.md); sinh `crypto.randomUUID()` 1 lần mỗi lượt submit, gửi lại cùng key khi retry |
| Hiển thị | tiền `Intl.NumberFormat('vi-VN')` + "₫", điểm số nguyên, ngày giờ theo `Asia/Ho_Chi_Minh` |
| File | danh sách file tạo/sửa, mỗi file 1 dòng giải thích |
| Package mới | nếu cần, nêu lý do; không tự cài |

**Không** tính lại tiền/điểm ở frontend để gửi lên làm giá trị thật: backend là nguồn sự thật.

## Bước 4: Triển khai

Thứ tự viết (theo mẫu ở Phụ lục B):

1. `src/api/client.ts`: chỉ tạo nếu chưa có. Đây là `fetch` dùng chung, gắn `Authorization`,
   tạo `ApiError` với `code`/`status`/`details`/`requestId`.
2. `src/api/<module>.ts`: type TypeScript chép **đúng tên trường** từ schema YAML, cùng hàm gọi API.
   Module đã có file thì thêm hàm vào đó.
3. `src/styles/stitch-theme.css`: thêm các token còn thiếu (theo bước 2.3).
4. `src/features/<module>/<TênComponent>.tsx`: dựng theo HTML Stitch đã chuyển đổi, bằng Tailwind.
   - Rẽ nhánh theo `error.code`, **không** theo `message`.
   - Label gắn với input (`htmlFor`/`id`), có `role="alert"` cho lỗi, `role="status"` cho thành công.
     Vừa tốt cho a11y vừa giúp test truy vấn ổn định.
5. Gắn component vào `App.tsx` (hoặc router nếu đã có) để xem được bằng `npm run dev`.
   **Không làm vỡ luồng hiện có**: `App.test.tsx` phải tiếp tục pass.

Quy ước TypeScript của dự án: `verbatimModuleSyntax` (import type phải dùng `import type`),
`erasableSyntaxOnly` (không dùng `enum`, không dùng parameter properties trong constructor).

Lưu ý khi chuyển HTML Stitch sang Tailwind v4:
- Dùng class token của Stitch (`bg-primary`, `text-body-sm`, `p-space-md`...), không rải mã hex khắp
  component. Màu nào chưa có token thì thêm vào `stitch-theme.css`.
- Không đặt token trùng tên với token cũ (`brand`, `ink`, `muted`, `placeholder`, `line`, `canvas`).
- Gắn a11y đầy đủ:
  - `label htmlFor` ↔ `input id`.
  - Lỗi dùng `role="alert"`.
  - Ô bị lỗi có `aria-invalid` và `aria-describedby`.
  - Icon `aria-hidden`; không dùng icon làm tên của nút.
- `VALIDATION_ERROR.details[].field` có dạng `body.<tên trường>` → lấy phần sau dấu chấm cuối.

## Bước 5: Test (vòng lặp: lỗi thì triển khai lại)

1. Viết test `src/features/<module>/<TênComponent>.test.tsx` theo mẫu Phụ lục B.4.
   Handler MSW trả **đúng example trong YAML**. Phải phủ:
   - Luồng thành công (từng status 2xx trong YAML, vd 201 và 200).
   - **Từng** `error.code` liệt kê ở bước 3 (400 VALIDATION_ERROR có `details`, 401, 403, ...).
   - Validate phía client (không gọi API khi dữ liệu sai).
   - Request body gửi lên khớp schema (không gửi trường thừa).
   - Nút bị khoá khi đang gửi (chống bấm 2 lần).
2. Chạy trong `frontend/`, **đủ cả 4 lệnh**:
   ```bash
   npx vitest run src/features/<module>   # test vừa viết
   npm test                                # toàn bộ test
   npx tsc -b                              # kiểm tra kiểu
   npm run lint && npm run build           # oxlint + build production
   ```
3. Kiểm tra token đã vào CSS build, ví dụ `grep -o '\.p-space-lg{[^}]*}' dist/assets/*.css`. Class nào
   không được sinh ra (do thiếu token) thì tính là fail.
4. Đối chiếu giao diện: chạy `npm run dev` ở nền, chụp với **cửa sổ = kích thước ảnh Stitch / 2** rồi
   so với screenshot Stitch ở bước 2: bố cục, màu, khoảng cách, chữ, bo góc. Lệch rõ rệt
   (vd card lệch > ~8px, sai màu nền hoặc màu nút) thì tính là fail. Chụp bằng Chrome headless trên macOS:
   ```bash
   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu \
     --hide-scrollbars --user-data-dir=<scratchpad>/chrome --window-size=<W/2>,<H/2> \
     --force-device-scale-factor=2 --virtual-time-budget=4000 \
     --screenshot=<scratchpad>/ui.png http://localhost:5173/ &
   ```
   - Chrome có thể không tự thoát: đợi file ảnh xuất hiện rồi `pkill -f "user-data-dir=<scratchpad>/chrome"`.
   - Màn cần đăng nhập thì tạm render thẳng component trong một file ở scratchpad. Không sửa luồng
     App chỉ để chụp.
   - Xong thì tắt dev server.
   - Trên macOS, `sed` không hiểu `\b`, nên thay hàng loạt bằng `perl -pi -e`.
5. **Có lỗi (test fail, tsc/lint/build lỗi, thiếu class, hoặc lệch Stitch):**
   - Đọc lỗi, xác định nguyên nhân ở code hay ở test.
   - Mặc định sửa **code** cho khớp YAML + Stitch. Chỉ sửa test khi test sai so với YAML, và phải
     nói rõ lý do. Không xoá, `skip` hay `only` test để cho qua.
   - **Quay lại bước 4**, sửa, rồi chạy lại toàn bộ bước 5.
   - Đếm vòng. Sau **3 vòng** vẫn lỗi thì dừng, báo người dùng: lỗi gì (trích output), đã thử gì,
     đề xuất hướng xử lý.
6. **Tất cả pass** → sang bước 6. Lấy số liệu thật từ output vitest (dòng `Tests  N passed`).

## Bước 6: Thông báo kết quả

Chỉ khi bước 5 pass hết mới báo theo mẫu:

```
✅ THÀNH CÔNG: <tên chức năng> (<operationId>)

- API: <METHOD> <path>, quyền <permission>
- Stitch: <tiêu đề màn> (projects/<p>/screens/<s>)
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

Nguồn: `docs-api/customers.yaml`.
- Request: `fullName` (2–100, bắt buộc), `phone` (SĐT VN, bắt buộc), `birthday` (YYYY-MM-DD,
  không ở tương lai), `note` (≤ 500).
- 201: tạo mới, `meta.created = true`. **200: SĐT đã có hồ sơ**, `meta.created = false`, không phải lỗi.
- Lỗi: 400 `VALIDATION_ERROR` (có `details`), 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 500 `INTERNAL_ERROR`.
- Quyền: `customer.write`.

## A. Cấu hình test + Tailwind (một lần, sau khi người dùng duyệt)

```bash
npm i -D vitest jsdom @testing-library/react @testing-library/user-event @testing-library/jest-dom msw tailwindcss @tailwindcss/vite
```

`package.json` → `scripts`: thêm `"test": "vitest run"`.

`vite.config.ts` (giữ nguyên phần `server` đang có):

```ts
/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { /* ...giữ nguyên port 5173, strictPort, proxy /api → :5001 */ },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
})
```

`src/index.css`: thêm dòng đầu `@import "tailwindcss";`.

`src/test/setup.ts`:

```ts
// Thiết lập chung cho mọi test: matcher DOM + server API giả lập (MSW)
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'

// Mỗi file test tự thêm handler bằng server.use(...)
export const server = setupServer()

// Request nào chưa có handler thì báo lỗi ngay, tránh gọi nhầm API thật
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  cleanup()
  localStorage.clear()
})
afterAll(() => server.close())
```

## B.1 `src/api/client.ts`: fetch dùng chung

```ts
// Client gọi API backend. Vite proxy /api → http://localhost:5001 (xem vite.config.ts)
export const API_BASE = '/api/v1'
const TOKEN_KEY = 'accessToken'

export type ApiSuccess<T, M = Record<string, unknown>> = {
  success: true
  data: T
  meta?: M
}

export type ApiErrorBody = {
  success: false
  error: { code: string; message: string; details?: Array<{ field?: string; message: string }> }
}

// Lỗi chuẩn hoá: UI rẽ nhánh theo `code`, KHÔNG theo `message`
export class ApiError extends Error {
  code: string
  status: number
  details: Array<{ field?: string; message: string }>
  requestId: string | null

  constructor(status: number, body: ApiErrorBody['error'], requestId: string | null) {
    super(body.message)
    this.name = 'ApiError'
    this.code = body.code
    this.status = status
    this.details = body.details ?? []
    this.requestId = requestId
  }
}

export const getAccessToken = () => localStorage.getItem(TOKEN_KEY)
export const setAccessToken = (token: string | null) =>
  token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY)

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  idempotencyKey?: string // bắt buộc với thao tác tiền/điểm/voucher
  signal?: AbortSignal
}

export async function apiRequest<T, M = Record<string, unknown>>(
  path: string,
  { method = 'GET', body, idempotencyKey, signal }: RequestOptions = {},
): Promise<{ status: number; body: ApiSuccess<T, M> }> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const token = getAccessToken()
  if (token) headers.Authorization = `Bearer ${token}`
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

  let res: Response
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch {
    // Mất mạng / backend chưa chạy
    throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Không kết nối được máy chủ' }, null)
  }

  const requestId = res.headers.get('X-Request-Id')
  const json = await res.json().catch(() => null)

  if (!res.ok || !json || json.success !== true) {
    const err = (json as ApiErrorBody | null)?.error ?? {
      code: 'INTERNAL_ERROR',
      message: 'Phản hồi không hợp lệ từ máy chủ',
    }
    throw new ApiError(res.status, err, requestId)
  }
  return { status: res.status, body: json as ApiSuccess<T, M> }
}
```

## B.2 `src/api/customers.ts`: type + hàm gọi API (chép đúng schema YAML)

```ts
import { apiRequest } from './client'

// components.schemas.CreateCustomerRequest
export type CreateCustomerRequest = {
  fullName: string
  phone: string
  birthday?: string // YYYY-MM-DD
  note?: string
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

// POST /customers (createCustomer, UC-12)
// 201 → tạo mới (created=true); 200 → SĐT đã có hồ sơ, trả hồ sơ cũ (created=false)
export async function createCustomer(input: CreateCustomerRequest) {
  const { body } = await apiRequest<Customer, { created: boolean }>('/customers', {
    method: 'POST',
    body: input,
  })
  return { customer: body.data, created: body.meta?.created ?? true }
}
```

## B.3 `src/features/customers/CreateCustomerForm.tsx`: component theo Stitch

Màn Stitch tương ứng: "Đăng Ký Khách Hàng - Điểm Hẹn CRM (Desktop 1440)"
(`projects/2005663056981468792/screens/6e3151de44fc4985b8d2c5574f6fcff7`). Code dưới đây rút gọn
phần trang trí. Bản đầy đủ dùng token Stitch và `<Icon>` nằm ở Phụ lục B.3 của skill `ui-stitch`.

```tsx
import { useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { createCustomer } from '../../api/customers'
import type { CreateCustomerRequest, Customer } from '../../api/customers'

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

const PHONE_RE = /^(0|\+?84)\d{9}$/

// Validate phía client, khớp ràng buộc trong YAML (backend vẫn validate lại)
function validate(v: CreateCustomerRequest): FieldErrors {
  const e: FieldErrors = {}
  const name = v.fullName.trim()
  if (name.length < 2 || name.length > 100) e.fullName = 'Họ tên từ 2 đến 100 ký tự.'
  if (!PHONE_RE.test(v.phone.replace(/[\s.-]/g, ''))) e.phone = 'Số điện thoại không hợp lệ.'
  if (v.birthday && v.birthday > new Date().toISOString().slice(0, 10))
    e.birthday = 'Ngày sinh không được ở tương lai.'
  if (v.note && v.note.length > 500) e.note = 'Ghi chú tối đa 500 ký tự.'
  return e
}

type Props = { onCreated?: (customer: Customer, created: boolean) => void }

export default function CreateCustomerForm({ onCreated }: Props) {
  const [values, setValues] = useState<CreateCustomerRequest>({
    fullName: '',
    phone: '',
    birthday: '',
    note: '',
  })
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [result, setResult] = useState<{ customer: Customer; created: boolean } | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const set = (field: Field) => (ev: { target: { value: string } }) =>
    setValues((s) => ({ ...s, [field]: ev.target.value }))

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault()
    if (submitting) return
    setFormError(null)
    setResult(null)

    const errors = validate(values)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    // Chỉ gửi trường có giá trị; không gửi trường ngoài schema
    const payload: CreateCustomerRequest = {
      fullName: values.fullName.trim(),
      phone: values.phone.trim(),
      ...(values.birthday ? { birthday: values.birthday } : {}),
      ...(values.note?.trim() ? { note: values.note.trim() } : {}),
    }

    setSubmitting(true)
    try {
      const res = await createCustomer(payload)
      setResult(res)
      onCreated?.(res.customer, res.created)
    } catch (err) {
      if (err instanceof ApiError) {
        // Lỗi theo từng field từ backend: VALIDATION_ERROR.details[].field = "body.phone"
        if (err.code === 'VALIDATION_ERROR') {
          const fe: FieldErrors = {}
          for (const d of err.details) {
            const key = d.field?.split('.').pop() as Field | undefined
            if (key) fe[key] = d.message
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

  // Class Tailwind lấy theo HTML của màn Stitch (khi dựng thật thì dùng token trong stitch-theme.css)
  const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 focus:border-emerald-600 focus:outline-none'
  const errText = 'mt-1 text-sm text-red-600'

  return (
    <form onSubmit={handleSubmit} noValidate className="mx-auto max-w-md space-y-4 rounded-2xl bg-white p-6 shadow">
      <h1 className="text-xl font-semibold text-slate-900">Tạo khách hàng tại quầy</h1>

      <div>
        <label htmlFor="fullName" className="mb-1 block text-sm font-medium">Họ tên *</label>
        <input id="fullName" className={input} value={values.fullName} onChange={set('fullName')} />
        {fieldErrors.fullName && <p className={errText}>{fieldErrors.fullName}</p>}
      </div>

      <div>
        <label htmlFor="phone" className="mb-1 block text-sm font-medium">Số điện thoại *</label>
        <input id="phone" type="tel" className={input} value={values.phone} onChange={set('phone')} />
        {fieldErrors.phone && <p className={errText}>{fieldErrors.phone}</p>}
      </div>

      <div>
        <label htmlFor="birthday" className="mb-1 block text-sm font-medium">Ngày sinh</label>
        <input id="birthday" type="date" className={input} value={values.birthday} onChange={set('birthday')} />
        {fieldErrors.birthday && <p className={errText}>{fieldErrors.birthday}</p>}
      </div>

      <div>
        <label htmlFor="note" className="mb-1 block text-sm font-medium">Ghi chú</label>
        <textarea id="note" rows={3} className={input} value={values.note} onChange={set('note')} />
        {fieldErrors.note && <p className={errText}>{fieldErrors.note}</p>}
      </div>

      {formError && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{formError}</p>
      )}

      {result && (
        <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {result.created
            ? `Đã tạo khách hàng ${result.customer.customerCode}.`
            : `Khách đã có hồ sơ (${result.customer.customerCode}): ${result.customer.fullName}, ${result.customer.pointBalance} điểm.`}
        </p>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-lg bg-emerald-600 py-2 font-medium text-white disabled:opacity-60"
      >
        {submitting ? 'Đang lưu...' : 'Tạo khách hàng'}
      </button>
    </form>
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

// Lấy nguyên example từ docs-api/customers.yaml
const customer = {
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

const errorBody = (code: string, message = 'x', details?: unknown[]) => ({
  success: false,
  error: { code, message, ...(details ? { details } : {}) },
})

async function fillAndSubmit(fullName = 'Nguyễn Văn A', phone = '0912345678') {
  const user = userEvent.setup()
  render(<CreateCustomerForm />)
  await user.type(screen.getByLabelText(/Họ tên/), fullName)
  await user.type(screen.getByLabelText(/Số điện thoại/), phone)
  await user.click(screen.getByRole('button', { name: 'Tạo khách hàng' }))
  return user
}

describe('CreateCustomerForm (POST /customers, UC-12)', () => {
  it('201: tạo mới, gửi đúng body, hiện mã khách', async () => {
    let sent: unknown
    server.use(
      http.post(URL, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ success: true, data: customer, meta: { created: true } }, { status: 201 })
      }),
    )
    await fillAndSubmit()
    expect(await screen.findByRole('status')).toHaveTextContent('Đã tạo khách hàng KH000001')
    expect(sent).toEqual({ fullName: 'Nguyễn Văn A', phone: '0912345678' }) // không gửi trường thừa
  })

  it('200 + created=false: báo khách đã có hồ sơ, không phải lỗi', async () => {
    server.use(
      http.post(URL, () =>
        HttpResponse.json(
          { success: true, data: { ...customer, phone: '0912***678', pointBalance: 120 }, meta: { created: false } },
          { status: 200 },
        ),
      ),
    )
    await fillAndSubmit()
    expect(await screen.findByRole('status')).toHaveTextContent('Khách đã có hồ sơ (KH000001)')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('validate phía client: không gọi API khi dữ liệu sai', async () => {
    const spy = vi.fn()
    server.use(http.post(URL, () => { spy(); return HttpResponse.json({}) }))
    await fillAndSubmit('A', '123')
    expect(screen.getByText('Họ tên từ 2 đến 100 ký tự.')).toBeInTheDocument()
    expect(screen.getByText('Số điện thoại không hợp lệ.')).toBeInTheDocument()
    expect(spy).not.toHaveBeenCalled()
  })

  it('400 VALIDATION_ERROR: hiện lỗi dưới đúng field từ details', async () => {
    server.use(
      http.post(URL, () =>
        HttpResponse.json(
          errorBody('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'body.phone', message: 'SĐT đã bị khoá' }]),
          { status: 400 },
        ),
      ),
    )
    await fillAndSubmit()
    expect(await screen.findByText('SĐT đã bị khoá')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Thông tin chưa hợp lệ')
  })

  it.each([
    [401, 'UNAUTHENTICATED', 'Phiên đăng nhập đã hết hạn'],
    [403, 'FORBIDDEN', 'Bạn không có quyền tạo hồ sơ khách hàng'],
    [500, 'INTERNAL_ERROR', 'Có lỗi xảy ra'],
  ])('%i %s: hiện thông báo theo error.code', async (status, code, text) => {
    server.use(http.post(URL, () => HttpResponse.json(errorBody(code), { status })))
    await fillAndSubmit()
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
  })

  it('gửi Bearer token nếu đã đăng nhập', async () => {
    localStorage.setItem('accessToken', 'tok123')
    let auth: string | null = null
    server.use(
      http.post(URL, ({ request }) => {
        auth = request.headers.get('Authorization')
        return HttpResponse.json({ success: true, data: customer, meta: { created: true } }, { status: 201 })
      }),
    )
    await fillAndSubmit()
    await screen.findByRole('status')
    expect(auth).toBe('Bearer tok123')
  })

  it('khoá nút khi đang gửi (chống bấm 2 lần)', async () => {
    server.use(
      http.post(URL, async () => {
        await delay(50)
        return HttpResponse.json({ success: true, data: customer, meta: { created: true } }, { status: 201 })
      }),
    )
    await fillAndSubmit()
    expect(screen.getByRole('button', { name: 'Đang lưu...' })).toBeDisabled()
    await screen.findByRole('status')
  })
})
```

## B.5 Gắn vào `App.tsx` để xem thử

```tsx
import CreateCustomerForm from './features/customers/CreateCustomerForm'

export default function App() {
  return (
    <main className="min-h-screen bg-slate-100 py-10">
      <CreateCustomerForm />
    </main>
  )
}
```
