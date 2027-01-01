import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { findRedemptionByCode, verifyRedemption } from '../../api/rewards'
import type { AdminRedemption } from '../../api/rewards'
import { findCustomerVoucherByCode, findCustomerVoucherByOtp, redeemCustomerVoucher, tableNote, VOUCHER_STATUS_LABEL } from '../../api/vouchers'
import type { CustomerVoucherLookup } from '../../api/vouchers'
import { cancelInvoice, createEarnQr, getInvoice, listEarnQrs } from '../../api/invoices'
import type { EarnQr, EarnQrDay, EarnQrItem, EarnQrStatus } from '../../api/invoices'
import { earnQrUrl } from '../../api/me'
import { QRCodeSVG } from 'qrcode.react'
import { useRealtimeConnected, useSocketEvent } from '../../realtime/useSocketEvent'
import { Icon } from '../../components/Icon'
import CameraScanner from './CameraScanner'
import AdminLayout from '../admin/AdminLayout'
import type { AdminPage } from '../admin/AdminLayout'
import { DEFAULT_ERROR, fmtDate, fmtDateTime, fmtPhone, fmtPoints, fmtTime } from '../customer/format'
import { Photo, Who } from '../admin/adminUi'
import { vnToday } from '../admin/adminUiUtils'

// Màn "Quét QR / OTP" tại quầy, 21/12/2026; từ 01/01/2027 chỉ tài khoản quầy, chủ quán không có màn này.
// - Quét QR bằng camera (thư viện qr-scanner, tải khi bấm "Bật camera") hoặc gõ tay mã.
// - Tự nhận loại mã: 6 chữ số → OTP voucher (GET /vouchers/by-otp); "RED-…" → mã nhận quà (GET /rewards/redemptions/by-code);
//   còn lại → mã voucher (GET /vouchers/by-code).
// - Voucher còn dùng được → "Xác nhận đã dùng" (POST /vouchers/{id}/redeem, Idempotency-Key): mã bị vô hiệu ngay.
//   Voucher có "HĐ tối thiểu" → bắt buộc nhập số tiền hoá đơn (backend kiểm + tính tiền giảm).
// - Mã nhận quà đang chờ → "Xác nhận trao quà" (POST /rewards/redemptions/{id}/verify).

// - Tab "Tạo mã tích điểm" (mode="earn", 01/01/2027): nhập số tiền → mã QR, khách quét 1 lần để nhận điểm.

type Props = {
  mode?: 'scan' | 'earn' | 'day' // day: chủ quán đối chiếu mã quầy tạo trong ngày
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

type Found = { kind: 'voucher'; data: CustomerVoucherLookup; done?: { discountAmount: number | null } } | { kind: 'reward'; data: AdminRedemption; done?: boolean }

const OTP_RE = /^\d{6}$/
const REWARD_RE = /^RED-/i
const fmtVnd = (n: number) => `${fmtPoints(n)}đ`

const CATEGORY_LABEL: Record<string, string> = { TABLE_POCKET: 'Giờ chơi Pocket', TABLE_CARAM: 'Giờ chơi Carom', DRINK: 'Đồ uống', FOOD: 'Đồ ăn', OTHER: 'Khác' }
const REWARD_STATUS_LABEL: Record<string, string> = { PENDING: 'Chờ nhận tại quầy', COMPLETED: 'Đã trao quà', CANCELLED: 'Đã hủy', EXPIRED: 'Quá hạn nhận' }

type Tpl = NonNullable<CustomerVoucherLookup['voucher']>
function discountText(v: Tpl) {
  if (v.discountType === 'PERCENT') return `Giảm ${v.discountValue}%${v.maxDiscountAmount ? ` (tối đa ${fmtVnd(v.maxDiscountAmount)})` : ''}`
  return `Giảm ${fmtVnd(v.discountValue)}`
}
function conditions(v: Tpl) {
  const out = [v.minInvoiceAmount > 0 ? `Cho hoá đơn từ ${fmtVnd(v.minInvoiceAmount)}` : 'Áp dụng mọi hoá đơn']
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

export default function CounterScan({ mode = 'scan', user, onLogout, onNavigate }: Props) {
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

  if (mode === 'day')
    return (
      <AdminLayout page="earnQrDay" user={user} title="Mã tích điểm ở quầy" note="Tổng tiền và điểm quầy tạo theo ngày" onNavigate={onNavigate} onLogout={onLogout}>
        <EarnQrDayList onAuthFail={authFail} />
      </AdminLayout>
    )

  return (
    <AdminLayout page={mode === 'earn' ? 'earnQr' : 'counterScan'} user={user} title={mode === 'earn' ? 'Tạo mã tích điểm' : 'Quét QR / OTP'} note={mode === 'earn' ? 'Nhập số tiền, khách quét mã để nhận điểm' : 'Xác nhận voucher và quà của khách'} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-lg pb-space-xl">
        <nav aria-label="Việc ở quầy" className="flex w-full gap-1 rounded-2xl bg-surface-container-low p-1 sm:w-fit">
          {(
            [
              ['earnQr', 'Tạo mã tích điểm', 'qr_code_2'],
              ['counterScan', 'Quét mã khách', 'qr_code_scanner'],
            ] as const
          ).map(([p, label, icon]) => {
            const on = (p === 'earnQr') === (mode === 'earn')
            return (
              <button key={p} type="button" aria-current={on ? 'page' : undefined} onClick={() => !on && onNavigate(p)} className={`flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl px-space-md py-2 text-body-sm font-semibold whitespace-nowrap ${on ? 'bg-primary-container text-on-primary' : 'text-on-surface-variant hover:text-on-surface'}`}>
                <Icon name={icon} size={18} />
                {label}
              </button>
            )
          })}
        </nav>
        {mode === 'earn' ? (
          <EarnQrPanel onAuthFail={authFail} />
        ) : (
        <div className="grid grid-cols-1 gap-space-lg lg:grid-cols-2">
          <section aria-label="Quét hoặc nhập mã" className="flex flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
            <CameraScanner key={scanKey} hint="Hướng camera vào mã QR trên điện thoại khách" fallback="hãy nhập mã bên dưới" disabled={busy} onResult={(text) => void lookup(text)} />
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
              <p className="text-caption text-on-surface-variant">OTP 6 số sống 10 phút kể từ lúc khách bấm lấy mã.</p>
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
              <div className="flex flex-1 flex-col gap-space-lg rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm lg:p-6">
                <div className="flex items-center gap-space-md">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/10 text-primary">
                    <Icon name="qr_code_2" size={26} />
                  </span>
                  <p className="text-body-semibold text-on-surface">{busy ? 'Đang tra cứu mã…' : 'Quét hoặc nhập mã để xem voucher / quà của khách.'}</p>
                </div>
                <ol className="space-y-space-md">
                  {STEPS.map(([title, detail], i) => (
                    <li key={title} className="flex gap-space-md rounded-xl bg-surface-container-low p-space-md">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-container text-body-sm font-bold text-on-primary">{i + 1}</span>
                      <span>
                        <span className="block text-body-sm font-semibold text-on-surface">{title}</span>
                        <span className="text-body-sm text-on-surface-variant">{detail}</span>
                      </span>
                    </li>
                  ))}
                </ol>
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
        )}
      </div>
    </AdminLayout>
  )
}

const STEPS = [
  ['Khách mở mã trên điện thoại', 'Voucher: bấm "Dùng voucher". Quà đổi điểm: mở mã nhận quà.'],
  ['Quét QR hoặc gõ mã', 'Gõ được mã voucher, OTP 6 số hoặc mã RED-…'],
  ['Kiểm tra rồi xác nhận', 'Xem đúng khách, hạn dùng và loại bàn. Xác nhận xong, mã hết hiệu lực.'],
]

// ---------------- Kết quả: voucher ----------------

function CustomerLine({ c }: { c: { id: string; fullName: string; customerCode: string; phone: string | null; customerTier: string } | null }) {
  if (!c) return null
  return (
    <div className="flex items-center gap-space-sm rounded-xl bg-surface-container-low p-space-sm">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
        <Photo id={c.id}>
          <Icon name="person" size={20} />
        </Photo>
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
          {/* Lưu ý loại bàn: chỉ nhắc thu ngân, không chặn */}
          <p role="note" className="mt-space-xs flex items-start gap-space-xs rounded-lg bg-tertiary-fixed px-space-sm py-1.5 text-body-sm font-semibold text-on-tertiary-fixed-variant">
            <Icon name="info" size={18} className="shrink-0" />
            Lưu ý: {tableNote(tpl)}
          </p>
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

const EARN_QUICK = [50_000, 100_000, 200_000, 300_000, 500_000]

/** Nhập số tiền → mã QR. Khách quét xong thì mã tự biến mất và hiện ai vừa nhận bao nhiêu điểm. */
function EarnQrPanel({ onAuthFail }: { onAuthFail: (err: unknown) => boolean }) {
  const [amountText, setAmountText] = useState('')
  const [qr, setQr] = useState<EarnQr | null>(null)
  const [done, setDone] = useState<{ amount: number; points: number; name: string | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [listKey, setListKey] = useState(0) // tăng → tải lại danh sách mã hôm nay
  const keyRef = useRef<string | null>(null) // bấm lại khi mất mạng → không tạo 2 mã
  const connected = useRealtimeConnected()
  const amount = Number(amountText.replace(/\D/g, '') || '0')

  // Khách đã quét: ẩn mã NGAY, tên khách và số điểm thật tải sau
  const claimed = useCallback((q: EarnQr) => {
    setQr(null)
    setListKey((k) => k + 1)
    setAmountText('')
    setDone({ amount: q.amount, points: q.points, name: null })
    getInvoice(q.invoiceId)
      .then((inv) => setDone({ amount: inv.totalAmount, points: inv.earnedPoints, name: inv.customer?.fullName ?? null }))
      .catch(() => {}) // đã báo thành công, chỉ thiếu tên khách
  }, [])

  useSocketEvent<{ invoiceId: string }>('earn-qr:claimed', (d) => {
    if (qr && d.invoiceId === qr.invoiceId) claimed(qr)
    else setListKey((k) => k + 1) // mã tạo trước đó vừa được quét
  })

  // Dự phòng khi mất kết nối realtime: tự hỏi lại
  useEffect(() => {
    if (!qr) return
    let alive = true
    const check = () =>
      getInvoice(qr.invoiceId)
        .then((inv) => {
          if (!alive) return
          if (inv.status === 'PAID') claimed(qr)
          else if (inv.status === 'CANCELLED') setQr(null)
        })
        .catch(() => {})
    const t = setInterval(check, connected ? 15_000 : 3000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [qr, connected, claimed])

  // Hết hạn thì ẩn mã
  useEffect(() => {
    if (!qr) return
    const t = setTimeout(
      () => {
        setQr(null)
        setError('Mã đã hết hạn vì chưa có ai quét.')
      },
      Math.max(0, new Date(qr.expiresAt).getTime() - Date.now()),
    )
    return () => clearTimeout(t)
  }, [qr])

  async function create() {
    if (!amount || busy) return
    setBusy(true)
    setError(null)
    setDone(null)
    keyRef.current ??= crypto.randomUUID()
    try {
      const made = await createEarnQr(amount, keyRef.current)
      keyRef.current = null
      setQr(made)
      setListKey((k) => k + 1)
    } catch (err) {
      if (onAuthFail(err)) return
      const offline = !(err instanceof ApiError) || err.code === 'NETWORK_ERROR'
      if (!offline) keyRef.current = null
      setError(offline ? DEFAULT_ERROR : err.message)
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (!qr) return
    setBusy(true)
    setError(null)
    try {
      await cancelInvoice(qr.invoiceId, 'Quầy huỷ mã QR tích điểm')
      setQr(null)
      setListKey((k) => k + 1)
    } catch (err) {
      if (onAuthFail(err)) return
      // Khách vừa quét xong trước khi kịp huỷ
      const inv = await getInvoice(qr.invoiceId).catch(() => null)
      if (inv?.status === 'PAID') claimed(qr)
      else setError(err instanceof ApiError && err.code !== 'NETWORK_ERROR' ? err.message : DEFAULT_ERROR)
    } finally {
      setBusy(false)
    }
  }

  const alertBox = error && (
    <p role="alert" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
      {error}
    </p>
  )

  if (qr)
    return (
      <section aria-label="Mã QR tích điểm" className="mx-auto flex w-full max-w-md flex-col items-center gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg text-center shadow-sm">
        <div>
          <p className="text-3xl font-bold text-on-surface">{fmtVnd(qr.amount)}</p>
          <p className="text-body-semibold text-primary">+{fmtPoints(qr.points)} điểm</p>
        </div>
        <div className="rounded-2xl bg-white p-3" data-testid="earn-qr">
          <QRCodeSVG value={earnQrUrl(qr.code)} size={248} level="M" marginSize={1} title="Mã QR tích điểm" className="h-auto w-full max-w-[248px]" />
        </div>
        <p className="text-body-sm text-on-surface">Khách mở ứng dụng, bấm "Quét mã" rồi đưa camera vào mã này.</p>
        <p className="text-body-sm text-on-surface-variant">Dùng được 1 lần, hết hạn lúc {fmtDateTime(qr.expiresAt)}.</p>
        {alertBox}
        <button type="button" onClick={() => void cancel()} disabled={busy} className="h-11 w-full cursor-pointer rounded-xl bg-surface-container-high text-body-sm font-semibold text-on-surface hover:bg-surface-container-highest disabled:opacity-50">
          Huỷ mã, nhập lại số tiền
        </button>
        <button
          type="button"
          onClick={() => {
            setQr(null)
            setAmountText('')
          }}
          className="cursor-pointer text-body-sm font-semibold text-on-surface-variant hover:text-on-surface"
        >
          Giữ mã này, tạo mã cho khách khác
        </button>
      </section>
    )

  return (
    <>
    <section aria-label="Nhập số tiền" className="mx-auto flex w-full max-w-md flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      {done && (
        <div role="status" className="animate-slide-down flex items-center gap-space-md rounded-2xl bg-emerald-500/15 p-space-md text-body-sm text-on-surface">
          <Icon name="task_alt" size={28} className="shrink-0 text-emerald-400" />
          <span>
            <strong>{done.name ?? 'Khách'}</strong> đã nhận <strong>+{fmtPoints(done.points)} điểm</strong> cho {fmtVnd(done.amount)}. Mã đã hết hiệu lực.
          </span>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
        className="flex flex-col gap-space-md"
      >
        <label htmlFor="earn-amount" className="text-body-sm font-semibold text-on-surface">
          Số tiền khách đã trả (đồng)
        </label>
        <input
          id="earn-amount"
          inputMode="numeric"
          autoComplete="off"
          value={amountText}
          onChange={(e) => {
            const n = Number(e.target.value.replace(/\D/g, '').slice(0, 9) || '0')
            setAmountText(n ? fmtPoints(n) : '')
            setError(null)
            keyRef.current = null
          }}
          placeholder="VD: 150.000"
          className="h-14 w-full rounded-xl border border-white/10 bg-surface-container-low px-space-md text-2xl font-bold text-on-surface placeholder:text-body-regular placeholder:font-normal placeholder:text-on-surface-variant focus:border-primary/60 focus:ring-1 focus:ring-primary focus:outline-none"
        />
        <div className="flex flex-wrap gap-2">
          {EARN_QUICK.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => {
                setAmountText(fmtPoints(v))
                setError(null)
                keyRef.current = null
              }}
              className="cursor-pointer rounded-lg bg-surface-container-low px-3 py-1.5 text-body-sm text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
            >
              {fmtVnd(v)}
            </button>
          ))}
        </div>
        {alertBox}
        <button type="submit" disabled={!amount || busy} className="flex h-12 cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary-container text-body-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50">
          <Icon name="qr_code_2" size={22} />
          {busy ? 'Đang tạo…' : 'Tạo mã QR'}
        </button>
      </form>
    </section>
    <EarnQrDayList
      refreshKey={listKey}
      onAuthFail={onAuthFail}
      onShow={(q) => {
        setDone(null)
        setError(null)
        setQr(q)
      }}
    />
    </>
  )
}

const EARN_STATUS: Record<EarnQrStatus, [string, string]> = {
  CLAIMED: ['Khách đã quét', 'bg-emerald-500/20 text-emerald-300'],
  WAITING: ['Chưa quét', 'bg-amber-400/20 text-amber-200'],
  EXPIRED: ['Hết hạn', 'bg-white/10 text-on-surface-variant'],
  CANCELLED: ['Đã huỷ', 'bg-red-500/20 text-red-300'],
}
const EARN_RELOAD_MS = 30_000

/** Mã quầy tạo trong 1 ngày + tổng. Ở quầy (có onShow): hiện lại / huỷ được mã chưa quét (qua nửa đêm thì chọn ngày hôm trước). Chủ quán: chỉ xem. */
function EarnQrDayList({ refreshKey = 0, onAuthFail, onShow }: { refreshKey?: number; onAuthFail: (err: unknown) => boolean; onShow?: (qr: EarnQr) => void }) {
  const today = vnToday()
  const [picked, setPicked] = useState(today)
  const date = picked
  const [data, setData] = useState<EarnQrDay | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [confirmId, setConfirmId] = useState<string | null>(null) // mã đang hỏi lại trước khi huỷ
  const [busy, setBusy] = useState(false)
  const authRef = useRef(onAuthFail)
  useEffect(() => {
    authRef.current = onAuthFail
  })
  const fail = (err: unknown) => {
    if (authRef.current(err)) return
    setError(err instanceof ApiError && err.code !== 'NETWORK_ERROR' ? err.message : DEFAULT_ERROR)
  }
  const failRef = useRef(fail)

  useEffect(() => {
    const ctrl = new AbortController()
    const load = () =>
      listEarnQrs(date, ctrl.signal)
        .then((d) => {
          setData(d)
          setError(null)
        })
        .catch((err: unknown) => {
          if (!ctrl.signal.aborted) failRef.current(err)
        })
    void load()
    const t = setInterval(load, EARN_RELOAD_MS)
    return () => {
      clearInterval(t)
      ctrl.abort()
    }
  }, [date, refreshKey, reload])

  async function cancel(id: string) {
    setBusy(true)
    try {
      await cancelInvoice(id, 'Quầy huỷ mã QR tích điểm')
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
      setConfirmId(null)
      setReload((k) => k + 1)
    }
  }

  const shown = data?.date === date ? data : null
  const t = shown?.totals
  const detail = (i: EarnQrItem) =>
    i.status === 'CLAIMED' ? (
      <>
        <Who id={i.customer?.id} name={i.customer?.fullName ?? 'Khách'} /> quét lúc {i.claimedAt ? fmtDateTime(i.claimedAt) : ''}
      </>
    ) : i.status === 'CANCELLED' ? (
      <>
        <Who id={i.cancelledBy?.id} name={i.cancelledBy?.fullName ?? 'Quầy'} /> huỷ lúc {i.cancelledAt ? fmtTime(i.cancelledAt) : ''}
      </>
    ) : (
      `${i.status === 'WAITING' ? 'Hết hạn' : 'Đã hết hạn'} ${fmtDateTime(i.expiresAt)}`
    )
  const small = 'cursor-pointer rounded-lg px-3 py-1.5 text-body-sm font-semibold disabled:opacity-50'

  return (
    <section aria-label="Mã đã tạo trong ngày" className="flex w-full flex-col gap-space-md rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-body-semibold text-on-surface">{!onShow ? 'Mã quầy đã tạo' : date === today ? 'Mã đã tạo hôm nay' : 'Mã đã tạo'}</h2>
        <input type="date" aria-label="Chọn ngày" value={picked} max={today} onChange={(e) => e.target.value && setPicked(e.target.value)} className="h-10 rounded-xl bg-surface-container-low px-3 text-body-sm text-on-surface" />
      </div>
      {error && (
        <p role="alert" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
          {error}
        </p>
      )}
      {!shown && !error && (
        <p role="status" className="text-body-sm text-on-surface-variant">
          Đang tải…
        </p>
      )}
      {t && (
        <dl className="grid grid-cols-2 gap-2 lg:grid-cols-5">
          {(
            [
              ['Tổng quầy tạo', t.created],
              ['Khách đã quét', t.claimed],
              ['Chưa quét', t.waiting],
              ['Hết hạn', t.expired],
              ['Đã huỷ (không tính)', t.cancelled],
            ] as const
          ).map(([label, v], i) => (
            <div key={label} className={`rounded-xl p-space-md ${i ? 'bg-surface-container-low' : 'col-span-2 bg-primary-container/25 lg:col-span-1'}`}>
              <dt className="text-caption text-on-surface-variant">{label}</dt>
              <dd>
                <span className="block text-headline-sm font-bold text-on-surface">{fmtVnd(v.amount)}</span>
                <span className="text-body-sm text-on-surface-variant">
                  {fmtPoints(v.points)} điểm, {v.count} mã
                </span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {shown && !shown.items.length && <p className="text-body-sm text-on-surface-variant">Chưa có mã nào trong ngày này.</p>}
      {shown && shown.items.length > 0 && (
        <ul className="flex flex-col gap-2">
          {shown.items.map((i) => (
            <li key={i.invoiceId} aria-label={`Mã ${fmtVnd(i.amount)}`} className="flex flex-wrap items-center gap-x-space-md gap-y-1 rounded-xl bg-surface-container-low px-space-md py-space-sm">
              <span className="w-12 text-body-sm text-on-surface-variant">{fmtTime(i.createdAt)}</span>
              <span className={`w-40 text-body-semibold ${i.status === 'CANCELLED' ? 'text-on-surface-variant line-through' : 'text-on-surface'}`}>
                {fmtVnd(i.amount)} <span className="text-body-sm font-normal text-on-surface-variant">+{fmtPoints(i.points)} điểm</span>
              </span>
              <span className={`rounded-full px-2.5 py-0.5 text-caption font-semibold whitespace-nowrap ${EARN_STATUS[i.status][1]}`}>{EARN_STATUS[i.status][0]}</span>
              <span className="min-w-0 flex-1 basis-56 text-body-sm text-on-surface-variant">
                {detail(i)}
                {!onShow && i.staff && (
                  <>
                    {' · Tạo bởi '}
                    <Who id={i.staff.id} name={i.staff.fullName} />
                  </>
                )}
              </span>
              {onShow && i.status === 'WAITING' && (
                <span className="flex gap-2">
                  {confirmId === i.invoiceId ? (
                    <>
                      <button type="button" disabled={busy} onClick={() => void cancel(i.invoiceId)} className={`${small} bg-red-500/80 text-white hover:bg-red-500`}>
                        Chắc chắn huỷ
                      </button>
                      <button type="button" disabled={busy} onClick={() => setConfirmId(null)} className={`${small} text-on-surface-variant hover:text-on-surface`}>
                        Không
                      </button>
                    </>
                  ) : (
                    <>
                      {i.code && (
                        <button type="button" onClick={() => onShow({ ...i, code: i.code! })} className={`${small} bg-surface-container-high text-on-surface hover:bg-surface-container-highest`}>
                          Hiện mã
                        </button>
                      )}
                      <button type="button" onClick={() => setConfirmId(i.invoiceId)} className={`${small} text-red-300 hover:bg-red-500/15`}>
                        Huỷ mã
                      </button>
                    </>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
