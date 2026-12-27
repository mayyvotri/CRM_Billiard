# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Điểm Hẹn CRM: customer, loyalty-point and voucher management for a billiards club (areas POCKET / CARAM).
Roles: ADMIN (system admin), BOSS (store owner), STAFF, CUSTOMER. Multi-store since 14/12/2026 (see "Multi-store" below). The source of truth for business rules is
`Diem_Hen_CRM_Tai_lieu_Dac_ta_UC_Ke_hoach_Trien_khai.docx` (80 use cases; §7 DB, §8 API, §10 sprints, §16 security).
Sprint progress is tracked in `Diem_Hen_CRM_Theo_doi_Sprint.xlsx`. Do not edit the `_backup_` docx.
The folder is not a git repo yet.

Stack:
- `frontend/`: React 19 + Vite + TypeScript + Tailwind v4. It runs on http://localhost:5173 (= CLIENT_URL, `strictPort`),
  and Vite proxies `/api` → `http://localhost:5001`. Tests use vitest + Testing Library + MSW (`npm test`); lint uses `oxlint`.
- `backend/`: Node.js + Express + Mongoose on MongoDB Atlas (db name `diem_hen_crm`).

## Working style (user preference)

Build step by step. Before creating any file/folder or installing/upgrading a package, propose it,
explain in Vietnamese what it is and why it's needed, and wait for approval. Code comments and
user-facing messages are in Vietnamese.

## Commands (run inside `backend/`)

- `npm run dev`: start with `--watch`, loads `.env` via Node's `--env-file` (no dotenv package)
- `npm start`: start without watch
- `npm test`: run all `tests/*.test.js` (node:test + supertest)
- `node --test tests/customers.create.test.js`: run a single test file
- `npm run seed [-- --only=<module>] [--customer=KH000002]`: write dev demo data ("db ảo") from `scripts/seeds/*.seed.js`;
  `npm run seed:reset` removes it, `--list` lists modules. Refuses `NODE_ENV=production`. Don't run it against the real `.env` DB unless asked.
- No lint script yet.

Requires `backend/.env` (copy from `.env.example`). Default PORT is 5001.
Tests don't use `.env`: `tests/setup.js` starts an in-memory MongoDB replica set (mongodb-memory-server,
so transactions work), sets a test JWT secret, and provides `signToken({ role, permissions })`.
Import `./setup.js` before `../src/app.js` in test files.

## Adding an API

Use the `/api-feature` skill (`.claude/skills/api-feature/`). It runs the workflow
read → analyze (ask for approval) → implement → test (fix loop) → write OpenAPI YAML to `docs-api/<module>.yaml` → demo data (`/seed-feature`).
Reference implementation: `POST /api/v1/customers` (UC-12) across `src/**/customer.*`,
`tests/customers.create.test.js`, `docs-api/customers.yaml`.

Every feature also gets demo data (step 6 of `/api-feature`, skill `/seed-feature`, `.claude/skills/seed-feature/`):
one module `backend/scripts/seeds/<module>.seed.js` registered in `seeds/index.js`, covering every UI state,
idempotent upserts, reset by name or `DEMO-` code. `tests/seed.test.js` checks every registered module automatically.

## Building a UI screen (frontend/)

Both skills take a `docs-api/*.yaml` file plus an operationId or feature name, and run
read YAML → read design → analyze (ask for approval) → implement → test (fix loop, max 3 rounds) → report success.
- `/ui-stitch` (`.claude/skills/ui-stitch/`): design from Google Stitch (MCP `mcp__stitch__*`). Default project
  `2005663056981468792` ("Gradient SaaS CRM Dashboard"). It reuses an existing screen or generates one from the feature.
  Tokens come from each screen's `tailwind-config`, not the project `designTheme`, and go into `src/styles/stitch-theme.css`.
  Its appendix has a tested sample for `POST /customers` (UC-12).
- `/ui-feature` (`.claude/skills/ui-feature/`): same workflow, also reading the design from Google Stitch (shorter version of `/ui-stitch`; no screen generation, asks when no matching screen exists).

## Backend architecture

ES modules (`"type": "module"`), so imports need the `.js` extension. Express 4: wrap every async
controller with `asyncHandler` (from `middlewares/errorHandler.js`) or errors hang the request.
`src/server.js` connects to MongoDB and then listens. `src/app.js` only builds the app
(requestId → json → `/api/v1` routes → notFound → errorHandler), so tests can import it.

Shared building blocks:
- `utils/AppError.js` (error codes → HTTP status, §8.5) and `utils/response.js` (`sendSuccess`)
- `utils/permissions.js` (role → default permissions, §3.1) and `utils/phone.js` (normalize/mask VN phone numbers)
- `middlewares/authenticate.js` (JWT payload `{ sub, role, permissions[] }` → `req.user` with a permission Set)
- `middlewares/authorize.js` (`authorize('customer.write')`, checks permissions, not roles)
- `middlewares/validate.js` (Zod 4 → `req.validated.{body,query,params}`)

Auth (`services/auth.service.js`, `docs-api/auth.yaml`) works like this:
- Register by email; the user is PENDING_VERIFICATION until the 6-digit email code is verified.
- Verifying the code creates the Customer and returns tokens.
- The access JWT lives 2h (`JWT_ACCESS_EXPIRES_IN`, overriding the spec's 15m).
- The refresh token is opaque (`<sessionId>.<secret>`); only its sha256 is stored in `sessions`. It rotates on every refresh, and reusing an old one revokes all of the user's sessions. A session lives 2 days from the last login (`JWT_REFRESH_EXPIRES_IN=2d`, since 21/12/2026): refresh and store switch/join keep the original expiry, only a real login (or password change) starts a new 2 days.
- `utils/mailer.js` sends through Gmail (`GMAIL`, `APP_PASSWORD_GMAIL`). In tests it writes to an in-memory `outbox` instead.
- Register needs `acceptTerms: true` (UC-65). `recordConsents()` writes versioned `consents` rows (`models/Consent.js`) and is reused by Google sign-up.
- Forgot/reset password (UC-06) sends a 6-digit `PASSWORD_RESET` code by Gmail. `forgot-password` always returns 200, so it doesn't reveal which emails exist. A reset revokes all sessions.
- Google login (UC-03, `POST /auth/google`) verifies the GIS ID token in `utils/googleAuth.js` (`GOOGLE_CLIENT_ID`). Tests swap the verifier with `setGoogleVerifierForTest`.
  - An existing @gmail.com account is auto-linked.
  - A new email creates the CUSTOMER account at once (since 20/12/2026): no phone needed at sign-up (`phone = null`), but the app then blocks the user until they set one via `POST /me/profile/phone` (no OTP, confirm popup; since 21/12/2026). This gate applies to every role without a phone, not only customers, and consents are recorded because the line under the Google button says signing in means agreeing. `PROFILE_REQUIRED` no longer exists.
  - The customer phone unique index `{storeId, phone}` only covers customers that have a phone (`$type: 'string'`).
  - Google-only users have `passwordHash: null`.
- Staff login by phone (since 27/12/2026): the owner or a manager creates the account with a phone number (email optional). The server issues a 6-digit OTP valid 10 minutes as the temporary password (`mustChangePassword` always on, never emailed). `LoginCodeDialog` shows a QR linking to `/#dang-nhap?sdt&ma&het` (`loginInviteUrl` / `readLoginInvite` in `api/auth.ts`; the fragment never reaches the server), which opens the login screen prefilled; the user logs in with phone + OTP and a popup forces a new password before any token is issued. "Cấp mật khẩu tạm" does the same for STAFF; owners (BOSS) still get a 24h password by email. `POST /auth/login` and `/auth/change-temp-password` take `email` or `phone`; phone works for STAFF and for CUSTOMER accounts without email (never BOSS/ADMIN or customers with email), and wrong attempts on both count toward the 5-try lock. `users.email` can be missing for STAFF and CUSTOMER, so handle null; the unique index is partial (`email_unique_when_set`), and `allowAccountsWithoutEmail()` drops the old `email_1` index the first time an account without email is created. Staff without email can't use forgot-password or change their own phone; a manager does it.
- A staff member can also be a customer with the same phone (since 27/12/2026): internal accounts only conflict on phone with other internal accounts (`assertUniqueContact`). They are two separate logins; the password decides which one opens. If both match, login returns 409 `CHOOSE_ACCOUNT` and the client resends `accountType`.
- Customer accounts: self sign-up is Gmail only. Customers without Gmail get an account at the counter (UC-60, since 27/12/2026): creating a customer needs only the phone (name defaults to "Khách <last 3 digits>"), and CreateCustomerModal then calls `POST /customers/:id/reset-password` (`customer.write`, `resetCustomerPassword`), which opens the login: phone + default password `1` (owner's decision; no QR/OTP for customers), forced change at first login, valid 24 hours because anyone knowing the phone could guess it. The same endpoint ("Đặt lại mật khẩu" in CustomerDetail) resets a forgotten password to `1` and revokes sessions; it is refused for accounts with an email. A phone that already has a customer account → 409 `PHONE_HAS_ACCOUNT`, then `linkAccount` true (attach this membership) / false (new account). Consents are recorded when the customer sets the password. When the owner changes the profile phone, the login phone follows.
- Not built yet: `Idempotency-Key` middleware, IP rate limiting, logout, and `/me/consents`.

Folders under `src/` follow spec §8.1 and the request pipeline in §8.3:
Route → auth middleware → role/permission middleware → validation (`validators/`, Zod/Joi) → controller → service → model.
- Routes only declare endpoints; controllers only map request/response; **services own business logic and transactions**; models own schemas + indexes.
- `integrations/` = POS webhook and Excel/CSV adapters. Manual and integrated invoices must go through the same Invoice Service and Loyalty Service.
- `jobs/` = expiry, retry, and scheduled tasks.
- Staff account type (`users.staffType`, since 22/12/2026, set in Tài khoản nhân viên): `COUNTER` = counter account (counter dashboard: scan voucher/OTP, members, rewards, point history), `EMPLOYEE` = personal account (employee dashboard: attendance, schedule). Missing (or the retired `KIOSK` "Máy chấm công", removed 23/12/2026) = EMPLOYEE. Only EMPLOYEE accounts clock in/out. `resolvePermissions(..., staffType)` strips every counter permission from EMPLOYEE except `shift.manage` / `staff.manage`, and `staff.manage` from COUNTER (server-enforced, read from DB per request), and changing the type revokes the user's sessions. Frontend: `features/staff/workspace.ts` (`staffHomePage`, `staffCanOpen`), `guardStaffView` in `App.tsx`; there is no switching between the two sides. Test fixtures for STAFF users that do counter work need `staffType: 'COUNTER'`.
- Attendance (`attendance.service.js`, `docs-api/attendance.yaml`; QR removed 26/12/2026): `POST /attendance/clock { action: IN|OUT }`, no QR. Two checks, in order: (1) the phone must be on one of the store's saved Wi-Fi networks (`/attendance/wifi`, tab "Wi-Fi của quán" in ShiftBoard, settings key `storeSettingKey('attendanceWifi')`, max 5; IPv4 exact, IPv6 /64, `utils/clientIp.js` reads `CF-Connecting-IP` then the socket address, never X-Forwarded-For) → `NOT_STORE_NETWORK`, or `STORE_WIFI_NOT_SET` when none is saved; (2) one phone per account and one account per phone (`X-Device-Id` from localStorage, sha256 in `users.attendanceDevice`; first clock-in binds; owner / manager resets via `DELETE /attendance/devices/:userId`) → `DEVICE_OF_OTHER` / `DEVICE_NOT_REGISTERED`. Both device errors and the first binding notify the owner + managers except the person involved (`notifyDevice`, referenceType `ATTENDANCE_DEVICE`, same message at most once per 10 min). `/attendance/clock` and `/attendance/wifi` are called straight to Render (`VITE_BACKEND_URL`), not through the Vercel proxy. On phones the UI only allows clocking in from the installed PWA (`isPhoneBrowser` in `pwa/installPrompt.ts`; browser and PWA have separate localStorage). Only people with a scheduled shift can clock in (since 26/12/2026), from 30 minutes before start (`EARLY_CHECKIN_MINUTES`) until the shift ends (`TOO_EARLY` / `NOT_SCHEDULED`); anyone already checked in can always check out. Emergency work: `POST /attendance/unscheduled { reason }` (same Wi-Fi + phone checks) creates an `UNSCHEDULED` request; approval creates the attendance with check-in = time sent (flag `UNSCHEDULED`), rejection counts nothing. Flags `SELF_QR` and `OFF_SCHEDULE` only exist on old records. Paid minutes are capped to the shift window (start → end + 15 min); the rest ≥ 15 min becomes an `OVERTIME` request, and a `MISSING_OUT` gets a staff `CORRECTION` request (`models/AttendanceRequest.js`); both count only after the owner or a manager approves (shift.manage, no self-approval). A manager = EMPLOYEE account with `shift.manage` (template QUẢN LÝ, `canManageShifts` in the auth user): opens ShiftBoard from the employee menu (group "Quản lý"), gets a manager dashboard (`features/staff/ManagerToday.tsx`: today's board + pending requests above their own attendance), reviews requests, resets other staff's devices (`GET /attendance/staff`, not own), and gets request + device notifications. With `staff.manage` (template QUẢN LÝ, `canManageStaff`) the manager also opens Tài khoản nhân viên, limited in `user.service.js` (`isLimitedManager`/`scopeOf`) to plain STAFF accounts: no owner, other managers or self, only template STAFF, no permission matrix. Tests save the Wi-Fi setting, then call `clock(actor, { action }, t, { ip, deviceId })`.
- Weekly roster (since 23/12/2026, `roster.service.js`, `docs-api/roster.yaml`, screen `features/admin/RosterSetup.tsx` "Thiết lập ca" for owner + managers with `shift.manage`). Step 2 (done): work positions (`models/WorkPosition.js`), shift templates (`models/ShiftTemplate.js`: VN "HH:mm", `endTime: null` = until the last customer leaves, paid by actual clock-out with no overtime; end < start = overnight) with per-weekday staffing `{ weekday 1=Mon…7=Sun, positionId, count }`. A store with no templates gets 3 defaults on first open (Sáng 08–16, Tối 16–23, Khuya 22–close; unique `defaultKey` per store). Delete = archive. Step 3 (done): `/roster/signup` (EMPLOYEE accounts incl. managers; screen `features/staff/ShiftSignup.tsx` "Đăng ký lịch", reminder card on the employee dashboard). The week being signed up is always next week (Mon–Sun VN); open Monday 00:00 to end of Saturday of the current week (`signupWindow`, since 26/12/2026), CLOSED on Sunday while managers rearrange. Opening creates that week's `shifts` from templates (`templateId`, `weekStart`, `slots`, `assignments` with source SIGNUP/MANAGER; `staffIds` mirrors assignments so attendance / my-week / day board work unchanged; unique `{storeId, templateId, shiftDate}`); until Monday, shifts nobody signed up for follow the latest setup. Signing up = official schedule, first come first served per slot (conditional update), no overlapping shifts (until-close counts as 8h), self-cancel only within 10 minutes of signing up (`SIGNUP_CHANGE_MS`, else `CHANGE_LOCKED`; since 26/12/2026), then only a manager can change it; both roster screens share the table `features/staff/WeekGrid.tsx` (days = columns, shifts = rows, one box per slot); emits `roster:changed`. `untilClose` shifts match attendance (late from start, paid to clock-out, no overtime). Step 4 (done): `/roster/week` + screen `features/admin/RosterWeek.tsx` "Xếp lịch tuần" (owner + managers): week board (default next week; only next week auto-creates shifts) with empty-slot counts; assign staff to empty slots (source MANAGER) or remove anyone, until the shift starts (same rules: slot free, no duplicate, no overlap with any of that person's shifts); each change notifies that person (SYSTEM notification) + audit; "Chốt lịch tuần" notifies everyone with shifts (their own list), re-publish says "đã cập nhật", publish state in settings `storeSettingKey('rosterWeek:<weekStart>')`, does not lock. Shift swap (since 26/12/2026, `shiftSwap.service.js`, `models/ShiftSwap.js`, `/roster/swaps`, screen `features/staff/ShiftSwap.tsx` "Đổi ca" + `SwapReview` on the manager dashboard, ShiftBoard and RosterWeek): two-way only; colleague agrees, then owner/manager approves (not if they are a party), and only then both shifts change in one transaction. Send at latest the day before; approve at least 9 hours before the earlier shift, otherwise `EXPIRED` (job every 5 min + checked on every call), schedule unchanged and both notified. One shift per person per day (since 27/12/2026, by shift start date, `sameDayShifts`): signing up for a second one → `DOUBLE_SHIFT`; with `requestDouble` it becomes a pending `shifts.doubleRequests` row (no schedule, no slot held, withdraw any time) that the owner/a manager approves at `/roster/double-shifts` (`DoubleReview`, shown next to `SwapReview`; no self-approval). Managers assigning a second shift must confirm (`allowDouble`, also on `POST /shifts`); a swap that creates one is flagged in `doubles`. Late arrival (since 28/12/2026, `lateRequest.service.js`, `models/LateRequest.js`, `/roster/late`, `features/staff/LateArrival.tsx`: `LatePanel` on the employee dashboard + Lịch làm việc, `LateReview` next to `DoubleReview` on the manager dashboard and ShiftBoard): sent before the shift starts, under 6 hours ahead is still accepted but labelled "Báo gấp" (`urgent`); up to 2 hours late is excused immediately, more needs approval (`PENDING`, no self-approval). Notifies managers working the previous shift (none that day → this shift's managers + owner); they pick someone from the previous shift to stay (`cover`), who is only notified and never confirms; otherwise `escalate` to this shift's managers or `settle`. The stayer's pay window extends to the late person's actual clock-in (or the requested time if not there yet) + 15 minutes without overtime approval (`attendance.coverUntil`, flag `COVER`, `payCapOf` shared with payroll); the late person's allowed part goes to `excusedLateMinutes`, only the rest counts as `lateMinutes`. `refreshLate` (every call + job every 5 min) expires, follows roster changes, and alerts managers when someone is 5 minutes past the requested time. Payroll (Đợt 5, since 23/12/2026, `payroll.service.js`, `docs-api/payroll.yaml`, permission `payroll.manage` = owner only; EMPLOYEE accounts incl. managers lose it): hourly wage per employee in `staffProfiles.wageHistory` (`effectiveFrom`, `hourlyRate`, `nightShift`; never returned in account DTOs), store rates in settings `storeSettingKey('payrollRates')` (`eveningRate` + night hours, default 22:00–06:00). Rates apply by work date, so changing them never alters past months (effectiveFrom ≥ 1st of previous month). Pay per CLOSED attendance = `workedMinutes` (approved overtime only) × own rate; night staff: minutes inside night hours × own rate, the rest × store evening rate. Missing-out / pending overtime / open shifts are reported as not counted. Screens: `features/admin/Payroll.tsx` "Lương nhân viên" (owner), `features/staff/MyPay.tsx` "Lương" (employee, `GET /payroll/me`).
- Staff tasks (since 28/12/2026, `task.service.js`, `models/TaskTemplate.js` + `models/Task.js`, `docs-api/tasks.yaml`, `/tasks`): owner / managers (`shift.manage`) define templates in `features/admin/TaskBoard.tsx` "Quản lý nhiệm vụ" (mandatory or voluntary; DAILY / WEEKLY / ONCE; `reward` VND **per person**, no cap; `needed` 1–10 people in the same shift; common or for one area = `WorkPosition`; optionally one `ShiftTemplate`). One `Task` per template per period is created lazily (`refreshTasks` on every call + job every 10 min). Voluntary: staff take it with one of their own shifts (`features/staff/MyTasks.tsx`), at most `maxPerDay` a day (setting `taskSettings`, default 3); the first taker locks the shift; short of people after 3 days → mandatory (`mandatoryAt`). Mandatory: `autoSplit` (from 05:00) shares it among people on shift in that area with the fewest mandatory tasks, minus `excludedIds`, people a manager removed (`noAuto`) and people not clocked in to a running shift. Every reported task is graded by a manager (`percent` 0–100, `amount = floor(reward × percent / 100)`, 0% needs a note; redo only while the shift runs; no self-approval; `features/staff/TaskReview.tsx`). Still not reported 2 hours after the shift ends → mandatory goes to `misses` as MISSED (only if staffed and the person clocked in) and reopens for later shifts; otherwise handed back uncounted. `/excuse` (too busy, once per task) → manager agrees: EXCUSED, not counted; refuses: still due. Monthly target (`/tasks/stats`, `features/admin/TaskStats.tsx`): `rate` = average percent of mandatory tasks, MISSED = 0. The clock-out dialog lists unfinished mandatory tasks but never blocks. Bonuses are `bonusOf()` in payroll, by shift date, always separate from `summary.amount` (total = amount + bonus). Event `task:changed`.
- `sockets/` = realtime (Socket.IO on the same port, since 21/12/2026). The handshake sends the access token (`auth.token`), checked by `resolveAccessToken` (same as REST); the server puts each socket in rooms `user:<id>` and `store:<id>:staff`. Services push only after the DB write via `emitToUser` / `emitToStoreStaff` (`sockets/emitter.js`, a no-op when Socket.IO isn't started, e.g. REST tests). Clients only listen; writes stay on REST. Events: `notification:new` (from `notifySafe`), `voucher:redeemed`. Frontend: `src/realtime/` (`useSocketEvent`, `useRealtimeConnected`; screens poll only while disconnected). Production connects straight to Render (`VITE_BACKEND_URL`, Vercel can't proxy WebSocket), so Render `CLIENT_URL` must include the Vercel origin.

## Multi-store (decided 14/12/2026)

- `stores` collection (`models/Store.js`, API `/stores`, `docs-api/stores.yaml`). ADMIN opens stores together with the owner account,
  locks/unlocks stores, and manages owner accounts through `/users` (scope: role BOSS of all stores). ADMIN has no business permissions.
- One owner (BOSS) and every STAFF belong to exactly one store (`users.storeId`). A customer has one login and one `customers` doc
  (membership: own code, points, tier, vouchers) **per store**; points are never shared. `users.lastStoreId` = last chosen store.
- Tenant isolation is automatic: `models/plugins/tenant.plugin.js` adds `storeId` to business models and scopes every
  query/aggregate/create to the store in `utils/tenant.js` (AsyncLocalStorage). `authenticate` opens that context
  (BOSS/STAFF: store from DB; CUSTOMER: `storeId` in the JWT; ADMIN: none = unscoped). New business models must use the plugin.
- `users` is NOT plugin-scoped: filter with `storeFilter()`. Per-store settings use `storeSettingKey(key)`.
  Jobs run per store via `jobs/perStore.js`. Code outside a request (scripts, jobs) has no store context unless wrapped in `runWithStore`.
- Unique indexes that are per store: customer phone, `{userId, storeId}` membership, table code, SKU, running reconciliation.
- No store context and no stores in DB = legacy single-store mode (existing tests sign tokens without a store).

## API conventions (spec §8.5)

- Prefix `/api/v1`.
- Success: `{ success: true, data, meta: { page, limit, total } }`. Error: `{ success: false, error: { code, message, details } }`. The frontend branches on `error.code`.
- Pagination `?page=1&limit=20` (max 100); sort `?sort=-createdAt`.
- Money = integer VND, points = integer. Times are ISO 8601 UTC; display in Asia/Ho_Chi_Minh.
- Every response carries an `X-Request-Id` header.
- Mutations touching money, points or vouchers (create invoice, pay, refunds, redeem, claim, adjustments, verify, attach-customer) accept an `Idempotency-Key` header. Store it in the `idempotencyKeys` collection (unique `{key, userId}`, TTL on `expiresAt`) and replay the stored response.
- POS webhook auth: `X-Signature = HMAC-SHA256(secret, timestamp + "." + rawBody)` with at most 5 min timestamp skew. Raw body must be preserved for this route.

## Non-negotiable business rules

- Never trust `totalAmount`, points or `remainingQuantity` from the client; the backend recomputes them.
- Only PAID invoices with a `customerId` earn points, and EARN happens at most once per invoice.
  Points = `floor(eligibleAmount / conversionAmount) × pointsPerUnit`, using the pointConfig in effect at `paidAt`.
- An invoice-level discount is allocated pro-rata across lines, rounded down per line; the remainder goes to the largest line.
- Refunds recompute the deserved points and create a REVERSAL for the difference.
- Never update or delete point or financial history. Corrections are ADJUSTMENT transactions with a reason.
  Customers are MERGED or ANONYMIZED, never hard-deleted.
- Point deduction plus voucher/reward issuance must be atomic (Mongo transaction). Voucher stock and AVAILABLE→REDEEMED must be race-safe (conditional updates, unique indexes).
- Write `auditLogs` for admin actions, with before/after values and no personal data.
- Don't change the formula of a pointConfig that already has transactions; create a new config instead.
