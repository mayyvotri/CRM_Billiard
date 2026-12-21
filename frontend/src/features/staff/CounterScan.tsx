import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { findRedemptionByCode, verifyRedemption } from '../../api/rewards'
import type { AdminRedemption } from '../../api/rewards'
import { findCustomerVoucherByCode, findCustomerVoucherByOtp, redeemCustomerVoucher, VOUCHER_STATUS_LABEL } from '../../api/vouchers'
import type { CustomerVoucherLookup } from '../../api/vouchers'
import { Icon } from '../../components/Icon'
import AdminLayout from '../admin/AdminLayout'
import type { AdminPage } from '../admin/AdminLayout'
import { DEFAULT_ERROR, fmtDate, fmtDateTime, fmtPhone, fmtPoints } from '../customer/format'

// Màn "Quét QR / OTP" tại quầy (Boss + Staff), 21/12/2026.
// - Quét QR bằng camera (thư viện qr-scanner, tải khi bấm "Bật camera") hoặc gõ tay mã.
// - Tự nhận loại mã: 6 chữ số → OTP voucher (GET /vouchers/by-otp); "RED-…" → mã nhận quà (GET /rewards/redemptions/by-code);
//   còn lại → mã voucher (GET /vouchers/by-code).
// - Voucher còn dùng được → "Xác nhận đã dùng" (POST /vouchers/{id}/redeem, Idempotency-Key): mã bị vô hiệu ngay.
//   Voucher có "HĐ tối thiểu" → bắt buộc nhập số tiền hoá đơn (backend kiểm + tính tiền giảm).
// - Mã nhận quà đang chờ → "Xác nhận trao quà" (POST /rewards/redemptions/{id}/verify).

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

type Found = { kind: 'voucher'; data: CustomerVoucherLookup; done?: { discountAmount: number | null } } | { kind: 'reward'; data: AdminRedemption; done?: boolean }

const OTP_RE = /^\d{6}$/
const REWARD_RE = /^RED-/i
const fmtVnd = (n: number) => `${fmtPoints(n)}đ`

const AREA_LABEL: Record<string, string> = { POCKET: 'Khu Pocket', CARAM: 'Khu Carom', LOUNGE: 'Lounge' }
const CATEGORY_LABEL: Record<string, string> = { TABLE_POCKET: 'Giờ chơi Pocket', TABLE_CARAM: 'Giờ chơi Carom', DRINK: 'Đồ uống', FOOD: 'Đồ ăn', OTHER: 'Khác' }
const REWARD_STATUS_LABEL: Record<string, string> = { PENDING: 'Chờ nhận tại quầy', COMPLETED: 'Đã trao quà', CANCELLED: 'Đã hủy', EXPIRED: 'Quá hạn nhận' }

type Tpl = NonNullable<CustomerVoucherLookup['voucher']>
function discountText(v: Tpl) {
  if (v.discountType === 'PERCENT') return `Giảm ${v.discountValue}%${v.maxDiscountAmount ? ` (tối đa ${fmtVnd(v.maxDiscountAmount)})` : ''}`
  return `Giảm ${fmtVnd(v.discountValue)}`
}
function conditions(v: Tpl) {
  const out = [v.minInvoiceAmount > 0 ? `Cho hoá đơn từ ${fmtVnd(v.minInvoiceAmount)}` : 'Áp dụng mọi hoá đơn']
  if (v.applicableAreas.length) out.push(v.applicableAreas.map((a) => AREA_LABEL[a] ?? a).join(', '))
  if (v.applicableCategories.length) out.push(`Áp dụng cho: ${v.applicableCategories.map((c) => CATEGORY_LABEL[c] ?? c).join(', ')}`)
  if (v.stackingPolicy === 'NONE') out.push('Không dùng chung với mã khác')
  return out
}
// Giống backend: % làm tròn xuống + trần; không vượt quá hoá đơn
function previewDiscount(v: Tpl, amount: number) {
  const raw = v.discountType === 'PERCENT' ? Math.floor((amount * v.discountValue) / 100) : v.discountValue
  const capped = v.discountType === 'PERCENT' && v.maxDiscountAmount ? Math.min(raw, v.maxDiscountAmount) : raw
  return Math.min(capped, amount)
}

export default function CounterScan({ user, onLogout, onNavigate }: Props) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<Found | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scanKey, setScanKey] = useState(0) // tăng → bật lại camera cho lượt quét mới

  const logout = () => {
    clearTokens()
    onLogout()
  }
  const authFail = (err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      logout()
      return true
    }
    return false
  }

  async function lookup(raw: string) {
    const q = raw.trim().replace(/^#/, '')
    if (!q) return
    setCode(q)
    setBusy(true)
    setError(null)
    setFound(null)
    try {
      if (REWARD_RE.test(q)) setFound({ kind: 'reward', data: await findRedemptionByCode(q.toUpperCase()) })
      else if (OTP_RE.test(q)) setFound({ kind: 'voucher', data: await findCustomerVoucherByOtp(q) })
      else setFound({ kind: 'voucher', data: await findCustomerVoucherByCode(q.toUpperCase()) })
    } catch (err) {
      if (authFail(err)) return
      const c = err instanceof ApiError ? err.code : ''
      setError(
        c === 'NOT_FOUND'
          ? OTP_RE.test(q)
            ? 'Mã OTP không đúng hoặc đã hết hạn. Nhờ khách bấm "Lấy mã mới" trên ứng dụng.'
            : `Không tìm thấy mã "${q}" trong quán.`
          : c === 'FORBIDDEN'
            ? 'Tài khoản chưa được cấp quyền tra cứu mã này.'
            : c === 'VALIDATION_ERROR'
              ? 'Mã không hợp lệ. Kiểm tra lại mã voucher, mã nhận quà (RED-…) hoặc OTP 6 số.'
              : err instanceof ApiError && c !== 'NETWORK_ERROR' ? err.message : DEFAULT_ERROR,
      )
    } finally {
      setBusy(false)
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void lookup(code)
  }
  const reset = () => {
    setFound(null)
    setError(null)
    setCode('')
    setScanKey((k) => k + 1)
  }

  return (
    <AdminLayout page="counterScan" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <div>
          <h1 className="text-headline-lg tracking-tight text-on-surface">Quét QR / OTP</h1>
          <p className="mt-1 max-w-3xl text-body-sm text-on-surface-variant">
            Quét mã QR trên điện thoại khách hoặc nhập mã voucher, OTP 6 số, mã nhận quà (RED-…). Xác nhận xong, mã bị vô hiệu ngay, không dùng lại được.
          </p>
        </div>

        <div className="grid grid-cols-1 items-start gap-space-lg lg:grid-cols-2">
          <section aria-label="Quét hoặc nhập mã" className="flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
            <CameraScanner key={scanKey} disabled={busy} onResult={(text) => void lookup(text)} />
            <form onSubmit={submit} className="flex flex-col gap-space-xs">
              <label htmlFor="counter-code" className="text-body-sm font-semibold text-on-surface">
                Hoặc nhập mã
              </label>
              <div className="flex gap-space-sm">
                <input
                  id="counter-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="VD: PKT20-7KQ2MX, 482913, RED-2026-00001"
                  className="h-11 min-w-0 flex-1 rounded-xl border border-white/10 bg-surface-container-low px-space-md font-mono text-body-regular tracking-wider text-on-surface uppercase placeholder:font-sans placeholder:tracking-normal placeholder:normal-case placeholder:text-on-surface-variant focus:border-primary/60 focus:ring-1 focus:ring-primary focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busy || !code.trim()}
                  className="h-11 shrink-0 cursor-pointer rounded-xl bg-primary-container px-space-lg text-body-sm font-semibold text-on-primary transition-colors hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? 'Đang tra…' : 'Tra cứu'}
                </button>
              </div>
              <p className="text-caption text-on-surface-variant">OTP 6 số do khách đọc từ màn "Dùng voucher", sống 10 phút.</p>
            </form>
          </section>

          <section aria-label="Kết quả" aria-live="polite" className="flex flex-col gap-space-md">
            {error && (
              <div role="alert" className="animate-slide-down flex items-start gap-space-sm rounded-2xl bg-error-container/60 p-space-md text-body-sm text-on-error-container">
                <Icon name="error" size={20} className="shrink-0" />
                <span className="flex-1">{error}</span>
              </div>
            )}
            {!found && !error && (
              <div className="flex flex-col items-center gap-space-sm rounded-2xl border border-dashed border-white/15 p-space-xl text-center text-body-sm text-on-surface-variant">
                <Icon name="qr_code_2" size={40} className="text-outline" />
                {busy ? 'Đang tra cứu mã…' : 'Quét hoặc nhập mã để xem voucher / quà của khách.'}
              </div>
            )}
            {found?.kind === 'voucher' && (
              <VoucherResult
                key={found.data.id}
                item={found.data}
                done={found.done}
                onAuthFail={authFail}
                onDone={(data, discountAmount) => setFound({ kind: 'voucher', data, done: { discountAmount } })}
              />
            )}
            {found?.kind === 'reward' && (
              <RewardResult key={found.data.id} item={found.data} done={found.done} onAuthFail={authFail} onDone={(data) => setFound({ kind: 'reward', data, done: true })} />
            )}
            {(found || error) && (
              <button
                type="button"
                onClick={reset}
                className="inline-flex w-fit cursor-pointer items-center gap-space-xs rounded-xl bg-surface-container-high px-space-md py-2 text-body-sm font-semibold text-on-surface hover:bg-surface-container-highest"
              >
                <Icon name="qr_code_scanner" size={18} />
                Quét mã khác
              </button>
            )}
          </section>
        </div>
      </div>
    </AdminLayout>
  )
}

// ---------------- Camera ----------------

type Scanner = { start: () => Promise<void>; stop: () => void; destroy: () => void }

function cameraError(err: unknown) {
  const name = err instanceof Error ? err.name : ''
  const text = typeof err === 'string' ? err : err instanceof Error ? err.message : ''
  if (name === 'NotAllowedError' || /permission|denied/i.test(text)) return 'Chưa được phép dùng camera. Cho phép camera trong cài đặt trình duyệt rồi thử lại, hoặc nhập mã bên dưới.'
  if (name === 'NotFoundError' || /not found|no camera/i.test(text)) return 'Không tìm thấy camera trên thiết bị này. Hãy nhập mã bên dưới.'
  if (name === 'NotReadableError') return 'Camera đang được ứng dụng khác dùng. Đóng ứng dụng đó rồi thử lại.'
  return 'Không bật được camera. Hãy nhập mã bên dưới.'
}

function CameraScanner({ disabled, onResult }: { disabled: boolean; onResult: (text: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const scannerRef = useRef<Scanner | null>(null)
  const onResultRef = useRef(onResult)
  useEffect(() => {
    onResultRef.current = onResult
  })
  const [state, setState] = useState<'idle' | 'starting' | 'on'>('idle')
  const [error, setError] = useState<string | null>(null)

  // Rời màn / quét mã khác → tắt camera
  useEffect(
    () => () => {
      scannerRef.current?.destroy()
      scannerRef.current = null
    },
    [],
  )

  async function start() {
    if (!videoRef.current) return
    setState('starting')
    setError(null)
    try {
      // Tải thư viện khi cần (không làm nặng các màn khác)
      const { default: QrScanner } = await import('qr-scanner')
      if (!scannerRef.current) {
        scannerRef.current = new QrScanner(
          videoRef.current,
          (r) => {
            // Đọc được 1 mã → dừng camera rồi tra cứu (tránh tra lặp)
            scannerRef.current?.stop()
            setState('idle')
            onResultRef.current(r.data)
          },
          { returnDetailedScanResult: true, highlightScanRegion: true, highlightCodeOutline: true, preferredCamera: 'environment', maxScansPerSecond: 5 },
        )
      }
      await scannerRef.current.start()
      setState('on')
    } catch (err) {
      setState('idle')
      setError(cameraError(err))
    }
  }
  const stop = () => {
    scannerRef.current?.stop()
    setState('idle')
  }

  return (
    <div className="flex flex-col gap-space-sm">
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-black/60">
        {/* KHÔNG ẩn video bằng visibility/display: qr-scanner sẽ ghi đè thành opacity 0 (tránh Safari dừng phát) → hình camera đen mãi.
            Chưa bật camera thì phủ lớp nền lên trên. */}
        <video ref={videoRef} data-testid="scan-video" muted playsInline className="h-full w-full object-cover" />
        {state !== 'on' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-space-sm bg-[#0b0b0f] p-space-md text-center text-body-sm text-white/80">
            <Icon name="qr_code_scanner" size={48} className="text-white/60" />
            {state === 'starting' ? 'Đang bật camera…' : 'Hướng camera vào mã QR trên điện thoại khách'}
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
          {error}
        </p>
      )}
      {state === 'on' ? (
        <button type="button" onClick={stop} className="h-11 cursor-pointer rounded-xl bg-surface-container-high text-body-sm font-semibold text-on-surface hover:bg-surface-container-highest">
          Tắt camera
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void start()}
          disabled={disabled || state === 'starting'}
          className="flex h-11 cursor-pointer items-center justify-center gap-space-sm rounded-xl bg-primary-container text-body-sm font-semibold text-on-primary transition-colors hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Icon name="photo_camera" size={20} />
          Bật camera quét QR
        </button>
      )}
    </div>
  )
}

// ---------------- Kết quả: voucher ----------------

function CustomerLine({ c }: { c: { fullName: string; customerCode: string; phone: string | null; customerTier: string } | null }) {
  if (!c) return null
  return (
    <div className="flex items-center gap-space-sm rounded-xl bg-surface-container-low p-space-sm">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
        <Icon name="person" size={20} />
      </span>
      <div className="min-w-0 text-body-sm">
        <p className="truncate font-semibold text-on-surface">{c.fullName}</p>
        <p className="truncate text-caption text-on-surface-variant">
          {c.customerCode}
          {c.phone ? ` · ${fmtPhone(c.phone)}` : ''} · Hạng {c.customerTier}
        </p>
      </div>
    </div>
  )
}

function StatusBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`rounded-full px-2.5 py-0.5 text-caption font-semibold ${ok ? 'bg-primary-container/25 text-primary' : 'bg-surface-container-high text-on-surface-variant'}`}>{label}</span>
  )
}

function VoucherResult({
  item,
  done,
  onDone,
  onAuthFail,
}: {
  item: CustomerVoucherLookup
  done?: { discountAmount: number | null }
  onDone: (v: CustomerVoucherLookup, discountAmount: number | null) => void
  onAuthFail: (err: unknown) => boolean
}) {
  const tpl = item.voucher
  const usable = item.status === 'AVAILABLE'
  const min = tpl?.minInvoiceAmount ?? 0
  const [amount, setAmount] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Lỗi mạng → bấm lại dùng CÙNG key (không xác nhận trùng)
  const pendingKey = useRef<string | null>(null)

  const digits = amount.replace(/\D/g, '')
  const orderAmount = digits ? Number(digits) : undefined
  const preview = tpl && orderAmount !== undefined ? previewDiscount(tpl, orderAmount) : null
  const missingAmount = min > 0 && orderAmount === undefined
  const belowMin = orderAmount !== undefined && orderAmount < min

  async function confirm() {
    if (missingAmount || belowMin) return
    setSaving(true)
    setError(null)
    const key = pendingKey.current ?? crypto.randomUUID()
    pendingKey.current = key
    try {
      const r = await redeemCustomerVoucher(item.id, orderAmount, key)
      pendingKey.current = null
      onDone(r.voucher, r.discountAmount)
    } catch (err) {
      if (onAuthFail(err)) return
      if (!(err instanceof ApiError) || err.code !== 'NETWORK_ERROR') pendingKey.current = null
      setError(err instanceof ApiError && err.code !== 'NETWORK_ERROR' && err.code !== 'INTERNAL_ERROR' ? err.message : DEFAULT_ERROR)
    } finally {
      setSaving(false)
    }
  }

  return (
    <article aria-label={`Voucher ${item.voucherCode}`} className="animate-slide-down flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      {done && (
        <div role="status" className="flex items-start gap-space-sm rounded-xl bg-primary-container/20 p-space-md text-body-sm text-on-surface">
          <Icon name="check_circle" size={22} className="shrink-0 text-primary" filled />
          <span>
            Đã xác nhận dùng voucher <strong className="font-mono">{item.voucherCode}</strong>.
            {done.discountAmount !== null && (
              <>
                {' '}
                Giảm <strong>{fmtVnd(done.discountAmount)}</strong> cho hoá đơn.
              </>
            )}{' '}
            Mã đã bị vô hiệu.
          </span>
        </div>
      )}
      <div className="flex items-start justify-between gap-space-sm">
        <div className="min-w-0">
          <p className="text-caption font-semibold tracking-wider text-on-surface-variant uppercase">Voucher</p>
          <h2 className="text-headline-sm text-on-surface">{tpl?.name ?? 'Voucher'}</h2>
          <p className="font-mono text-body-sm tracking-wider text-on-surface-variant">{item.voucherCode}</p>
        </div>
        <StatusBadge ok={usable} label={VOUCHER_STATUS_LABEL[item.status] ?? item.status} />
      </div>
      {tpl && (
        <div className="rounded-xl bg-surface-container-low p-space-md">
          <p className="text-headline-sm text-primary">{discountText(tpl)}</p>
          <ul className="mt-space-xs space-y-0.5 text-body-sm text-on-surface-variant">
            {conditions(tpl).map((c) => (
              <li key={c} className="flex items-center gap-space-xs">
                <Icon name="check" size={16} className="text-outline" />
                {c}
              </li>
            ))}
          </ul>
        </div>
      )}
      <dl className="grid grid-cols-2 gap-space-sm text-body-sm">
        <div>
          <dt className="text-caption text-on-surface-variant">Hạn dùng</dt>
          <dd className="text-on-surface">{fmtDate(item.expiresAt)}</dd>
        </div>
        <div>
          <dt className="text-caption text-on-surface-variant">{item.usedAt ? 'Đã dùng lúc' : 'Chương trình'}</dt>
          <dd className="text-on-surface">{item.usedAt ? fmtDateTime(item.usedAt) : (item.campaign?.name ?? 'Tặng trực tiếp')}</dd>
        </div>
      </dl>
      <CustomerLine c={item.customer} />

      {usable && !done ? (
        <div className="flex flex-col gap-space-sm border-t border-white/10 pt-space-md">
          <label htmlFor="order-amount" className="text-body-sm font-semibold text-on-surface">
            Số tiền hoá đơn {min > 0 ? <span className="text-error">(bắt buộc, tối thiểu {fmtVnd(min)})</span> : <span className="font-normal text-on-surface-variant">(không bắt buộc)</span>}
          </label>
          <div className="relative">
            <input
              id="order-amount"
              inputMode="numeric"
              value={digits ? fmtPoints(Number(digits)) : ''}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="VD: 180.000"
              className="h-11 w-full rounded-xl border border-white/10 bg-surface-container-low pr-10 pl-space-md text-body-regular text-on-surface focus:border-primary/60 focus:ring-1 focus:ring-primary focus:outline-none"
            />
            <span className="pointer-events-none absolute top-1/2 right-space-md -translate-y-1/2 text-body-sm text-on-surface-variant">đ</span>
          </div>
          {belowMin && <p className="text-body-sm text-error">Hoá đơn chưa đủ {fmtVnd(min)} để dùng voucher này.</p>}
          {preview !== null && !belowMin && (
            <p data-testid="discount-preview" className="text-body-sm text-on-surface">
              Khách được giảm <strong className="text-primary">{fmtVnd(preview)}</strong> · Còn phải trả <strong>{fmtVnd(orderAmount! - preview)}</strong>
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              {error}
            </p>
          )}
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={saving || missingAmount || belowMin}
            className="flex h-12 cursor-pointer items-center justify-center gap-space-sm rounded-xl bg-primary-container text-body-regular font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon name="verified" size={20} />
            {saving ? 'Đang xác nhận…' : 'Xác nhận đã dùng'}
          </button>
        </div>
      ) : (
        !done && (
          <p role="alert" className="rounded-xl bg-surface-container-high px-space-md py-2 text-body-sm text-on-surface">
            {item.status === 'REDEEMED'
              ? `Mã đã được sử dụng${item.usedAt ? ` lúc ${fmtDateTime(item.usedAt)}` : ''}, không dùng lại được.`
              : item.status === 'EXPIRED'
                ? 'Voucher đã hết hạn, không dùng được.'
                : item.status === 'RESERVED'
                  ? 'Voucher đang được giữ cho một hoá đơn khác.'
                  : item.status === 'LOCKED'
                    ? 'Voucher đang bị khoá, liên hệ chủ quán.'
                    : 'Voucher đã bị huỷ, không dùng được.'}
          </p>
        )
      )}
    </article>
  )
}

// ---------------- Kết quả: mã nhận quà ----------------

function RewardResult({ item, done, onDone, onAuthFail }: { item: AdminRedemption; done?: boolean; onDone: (r: AdminRedemption) => void; onAuthFail: (err: unknown) => boolean }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function confirm() {
    setSaving(true)
    setError(null)
    try {
      onDone(await verifyRedemption(item.id))
    } catch (err) {
      if (onAuthFail(err)) return
      setError(err instanceof ApiError && err.code !== 'NETWORK_ERROR' && err.code !== 'INTERNAL_ERROR' ? err.message : DEFAULT_ERROR)
    } finally {
      setSaving(false)
    }
  }
  return (
    <article aria-label={`Mã nhận quà ${item.redemptionCode}`} className="animate-slide-down flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      {done && (
        <div role="status" className="flex items-start gap-space-sm rounded-xl bg-primary-container/20 p-space-md text-body-sm text-on-surface">
          <Icon name="check_circle" size={22} className="shrink-0 text-primary" filled />
          <span>
            Đã trao quà cho khách. Mã <strong className="font-mono">{item.redemptionCode}</strong> đã bị vô hiệu.
          </span>
        </div>
      )}
      <div className="flex items-start gap-space-md">
        {item.reward?.imageUrl ? (
          <img src={item.reward.imageUrl} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover" />
        ) : (
          <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-surface-container-high text-on-surface-variant">
            <Icon name="redeem" size={28} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-caption font-semibold tracking-wider text-on-surface-variant uppercase">Quà đổi điểm</p>
          <h2 className="text-headline-sm text-on-surface">{item.reward?.name ?? 'Quà tặng'}</h2>
          <p className="font-mono text-body-sm tracking-wider text-on-surface-variant">{item.redemptionCode}</p>
        </div>
        <StatusBadge ok={item.status === 'PENDING'} label={REWARD_STATUS_LABEL[item.status] ?? item.status} />
      </div>
      <dl className="grid grid-cols-2 gap-space-sm text-body-sm">
        <div>
          <dt className="text-caption text-on-surface-variant">Điểm đã đổi</dt>
          <dd className="text-on-surface">{fmtPoints(item.pointsUsed)} điểm</dd>
        </div>
        <div>
          <dt className="text-caption text-on-surface-variant">{item.verifiedAt ? 'Đã trao lúc' : 'Hạn nhận'}</dt>
          <dd className="text-on-surface">{fmtDateTime(item.verifiedAt ?? item.pickupDeadline)}</dd>
        </div>
      </dl>
      <CustomerLine c={item.customer} />
      {error && (
        <p role="alert" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
          {error}
        </p>
      )}
      {item.canVerify && !done ? (
        <button
          type="button"
          onClick={() => void confirm()}
          disabled={saving}
          className="flex h-12 cursor-pointer items-center justify-center gap-space-sm rounded-xl bg-primary-container text-body-regular font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Icon name="redeem" size={20} />
          {saving ? 'Đang xác nhận…' : 'Xác nhận trao quà'}
        </button>
      ) : (
        !done && (
          <p role="alert" className="rounded-xl bg-surface-container-high px-space-md py-2 text-body-sm text-on-surface">
            {item.status === 'COMPLETED' ? 'Quà đã được trao, mã không dùng lại được.' : item.status === 'EXPIRED' ? 'Đã quá hạn nhận quà.' : item.status === 'CANCELLED' ? 'Lượt đổi đã bị huỷ.' : 'Không thể trao quà cho mã này.'}
          </p>
        )
      )}
    </article>
  )
}
