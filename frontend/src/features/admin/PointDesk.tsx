import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { listCustomerPointTransactions, listCustomers } from '../../api/customers'
import type { CustomerListItem, PointTransactionAdmin } from '../../api/customers'
import { createInvoice, payInvoice } from '../../api/invoices'
import type { CounterCategory, PaymentMethod } from '../../api/invoices'
import { listPointConfigs } from '../../api/points'
import type { PointConfig } from '../../api/points'
import { listManagedRewards, redeemAtCounter, verifyRedemption } from '../../api/rewards'
import type { ManagedReward, Redemption } from '../../api/rewards'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtDateTime, fmtPhone, fmtPoints, tierLabel, txMeta } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { estimatePoints, genericError, inputCls } from './adminUiUtils'

// Màn "Tích & Đổi điểm" tại quầy (chủ quán). Gom UC-17/19/28 (tích điểm qua hóa đơn) và UC-36/37 (đổi quà, trao quà).
// - Tích điểm: chỉ nhập tổng tiền → hóa đơn 1 dòng (POST /invoices) rồi thanh toán (POST /invoices/{id}/pay);
//   backend tự tính tiền + cộng điểm theo cấu hình đang chạy. Số "dự kiến" trên màn chỉ để xem trước.
// - Đổi điểm: POST /customers/{id}/redemptions (đổi hộ khách), có thể trao quà ngay (POST /rewards/redemptions/{id}/verify).
// - Mọi thao tác điểm gửi Idempotency-Key; bấm lại sau lỗi mạng dùng lại cùng key.

const SEARCH_DEBOUNCE_MS = 300
const MAX_AMOUNT = 1_000_000_000

const CATEGORY_OPTIONS: { value: CounterCategory; label: string; icon: string }[] = [
  { value: 'TABLE_POCKET', label: 'Giờ chơi Pocket', icon: 'sports_esports' },
  { value: 'TABLE_CARAM', label: 'Giờ chơi Carom', icon: 'circle' },
  { value: 'DRINK', label: 'Đồ uống', icon: 'local_cafe' },
  { value: 'FOOD', label: 'Đồ ăn', icon: 'restaurant' },
  { value: 'OTHER', label: 'Dịch vụ khác', icon: 'more_horiz' },
]
const PAYMENT_OPTIONS: { value: PaymentMethod; label: string; icon: string }[] = [
  { value: 'CASH', label: 'Tiền mặt', icon: 'payments' },
  { value: 'TRANSFER', label: 'Chuyển khoản', icon: 'account_balance' },
  { value: 'CARD', label: 'Thẻ', icon: 'credit_card' },
]
const QUICK_AMOUNTS = [100000, 200000, 500000, 1000000]
const AREA_OF: Partial<Record<CounterCategory, 'POCKET' | 'CARAM'>> = { TABLE_POCKET: 'POCKET', TABLE_CARAM: 'CARAM' }

const money = (n: number) => fmtPoints(n) + ' đ'
const parseAmount = (s: string) => Number(s.replace(/\D/g, '') || '0')
const categoryLabel = (c: CounterCategory) => CATEGORY_OPTIONS.find((o) => o.value === c)?.label ?? c

function redeemError(err: unknown) {
  if (err instanceof ApiError) {
    if (err.code === 'INSUFFICIENT_POINTS') return 'Khách không đủ điểm để đổi quà này.'
    if (err.code === 'SOLD_OUT') return 'Quà vừa hết, vui lòng chọn quà khác.'
    if (err.code === 'ACCOUNT_LOCKED') return 'Hội viên đang bị khóa, không đổi quà được.'
    if (err.code === 'CLAIM_LIMIT_REACHED') {
      const reason = (err.details[0] as { reason?: string } | undefined)?.reason
      return reason === 'HOLDING_UNUSED' ? 'Khách đang giữ quà này chưa nhận. Hãy trao quà cũ trước khi đổi tiếp.' : err.message
    }
  }
  return genericError(err)
}

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void; onOpenCustomer?: (id: string) => void }
type Tab = 'earn' | 'redeem'
type EarnResult = { invoiceCode: string; totalAmount: number; points: number; balance: number }
type RedeemDone = { redemption: Redemption; balance: number; verified: boolean }

export default function PointDesk({ user, onLogout, onNavigate = () => {}, onOpenCustomer }: Props) {
  const [searchText, setSearchText] = useState('')
  const [results, setResults] = useState<{ q: string; items: CustomerListItem[]; error: string | null } | null>(null)
  const [customer, setCustomer] = useState<CustomerListItem | null>(null)
  const [tab, setTab] = useState<Tab>('earn')
  const [config, setConfig] = useState<PointConfig | null | undefined>(undefined)
  const [rewards, setRewards] = useState<ManagedReward[] | null>(null)
  const [rewardsError, setRewardsError] = useState<string | null>(null)
  const [history, setHistory] = useState<{ key: string; items: PointTransactionAdmin[] } | null>(null)
  const [reload, setReload] = useState(0)

  // Tích điểm
  const [amountText, setAmountText] = useState('')
  const [category, setCategory] = useState<CounterCategory>('TABLE_POCKET')
  const [payment, setPayment] = useState<PaymentMethod>('CASH')
  const [amountError, setAmountError] = useState<string | undefined>()
  const [earnError, setEarnError] = useState<string | null>(null)
  const [earning, setEarning] = useState(false)
  const [earnResult, setEarnResult] = useState<EarnResult | null>(null)
  // Hóa đơn đã tạo nhưng thanh toán lỗi → bấm lại chỉ thanh toán, không tạo hóa đơn mới
  const attempt = useRef<{ sig: string; createKey: string; invoiceId: string | null; payKey: string } | null>(null)

  // Đổi điểm
  const [confirmReward, setConfirmReward] = useState<ManagedReward | null>(null)
  const [redeemDone, setRedeemDone] = useState<RedeemDone | null>(null)

  const q = searchText.trim()
  const searching = q.length >= 2 && results?.q !== q
  const amount = parseAmount(amountText)
  const estimate = estimatePoints(config ?? null, amount, category)
  const categoryEligible = !config || !config.eligibleCategories.length || config.eligibleCategories.includes(category)
  const historyKey = customer ? customer.id + ':' + reload : ''

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  const handleAuth = useRef((err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return true
    }
    return false
  })

  // Tìm hội viên theo SĐT / mã / tên (≥ 2 ký tự)
  useEffect(() => {
    if (q.length < 2) return
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      listCustomers({ q, tab: 'all', limit: 20 }, ctrl.signal)
        .then(({ items }) => setResults({ q, items: items.filter((c) => c.status === 'ACTIVE' || c.status === 'LOCKED').slice(0, 6), error: null }))
        .catch((err: unknown) => {
          if (ctrl.signal.aborted || handleAuth.current(err)) return
          setResults({ q, items: [], error: genericError(err) })
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [q])

  // Cấu hình tích điểm đang chạy + danh sách quà (tải 1 lần, tải lại sau mỗi lần đổi để cập nhật tồn kho)
  useEffect(() => {
    const ctrl = new AbortController()
    listPointConfigs({ status: 'ACTIVE' }, ctrl.signal)
      .then(({ meta }) => setConfig(meta.timeline.active))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setConfig(null)
      })
    return () => ctrl.abort()
  }, [])
  useEffect(() => {
    const ctrl = new AbortController()
    listManagedRewards({ limit: 100 }, ctrl.signal)
      .then(({ items }) => {
        setRewards(items.filter((r) => r.visible && r.remainingQuantity > 0).sort((a, b) => a.requiredPoints - b.requiredPoints))
        setRewardsError(null)
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setRewardsError(genericError(err))
      })
    return () => ctrl.abort()
  }, [reload])

  // 5 giao dịch điểm gần nhất của khách đang chọn
  useEffect(() => {
    if (!historyKey || !customer) return
    const ctrl = new AbortController()
    listCustomerPointTransactions(customer.id, { limit: 5 }, ctrl.signal)
      .then(({ items }) => setHistory({ key: historyKey, items }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setHistory({ key: historyKey, items: [] })
      })
    return () => ctrl.abort()
  }, [historyKey, customer])

  function logout() {
    clearTokens()
    onLogout()
  }

  function pick(c: CustomerListItem) {
    setCustomer(c)
    setSearchText('')
    setResults(null)
    setEarnResult(null)
    setRedeemDone(null)
    setEarnError(null)
    attempt.current = null
  }

  function setBalance(balance: number) {
    setCustomer((c) => (c ? { ...c, pointBalance: balance } : c))
    setReload((n) => n + 1)
  }

  async function submitEarn(e: FormEvent) {
    e.preventDefault()
    if (!customer || earning) return
    setEarnError(null)
    setEarnResult(null)
    if (amount <= 0) return setAmountError('Nhập số tiền hóa đơn.')
    if (amount > MAX_AMOUNT) return setAmountError('Số tiền quá lớn.')
    setAmountError(undefined)

    const sig = [customer.id, amount, category].join('|')
    if (attempt.current?.sig !== sig) attempt.current = { sig, createKey: crypto.randomUUID(), invoiceId: null, payKey: crypto.randomUUID() }
    const a = attempt.current
    setEarning(true)
    try {
      if (!a.invoiceId) {
        const inv = await createInvoice(
          { customerId: customer.id, area: AREA_OF[category] ?? null, items: [{ name: 'Tiền ' + categoryLabel(category).toLowerCase(), category, quantity: 1, unitPrice: amount }], note: 'Tích điểm tại quầy' },
          a.createKey,
        )
        a.invoiceId = inv.id
      }
      const paid = await payInvoice(a.invoiceId, payment, a.payKey)
      attempt.current = null
      const balance = paid.pointBalance ?? customer.pointBalance
      setEarnResult({ invoiceCode: paid.invoiceCode, totalAmount: paid.totalAmount, points: paid.pointsEarned, balance })
      setBalance(balance)
      setAmountText('')
    } catch (err) {
      if (handleAuth.current(err)) return
      setEarnError(err instanceof ApiError && err.code === 'VALIDATION_ERROR' ? 'Thông tin hóa đơn chưa hợp lệ, vui lòng kiểm tra lại.' : genericError(err))
    } finally {
      setEarning(false)
    }
  }

  return (
    <AdminLayout page="pointDesk" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        <div className="flex flex-col gap-1">
          <h1 className="text-headline-lg font-bold text-on-surface">Tích &amp; Đổi điểm</h1>
          <p className="text-body-sm text-on-surface-variant">Tìm hội viên, nhập tổng tiền hóa đơn để tích điểm hoặc đổi điểm lấy quà ngay tại quầy.</p>
        </div>

        <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-[minmax(320px,400px)_1fr]">
          {/* Cột trái: tìm khách + thẻ khách + lịch sử */}
          <div className="flex flex-col gap-space-lg">
            <section className="rounded-2xl bg-surface-container-low p-5 ring-1 ring-white/10">
              <label htmlFor="pd-search" className="mb-2 block text-label-md font-semibold text-on-surface">
                Tìm hội viên
              </label>
              <div className="relative">
                <Icon name="search" size={20} className="pointer-events-none absolute top-1/2 left-3 z-10 -translate-y-1/2 text-outline" />
                <input
                  id="pd-search"
                  type="search"
                  autoComplete="off"
                  placeholder="Số điện thoại, mã hội viên hoặc tên"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  className={inputCls() + ' pl-10'}
                />
              </div>
              {q.length >= 2 && (
                <div className="mt-2 overflow-hidden rounded-xl ring-1 ring-white/10" aria-live="polite">
                  {searching ? (
                    <p className="px-4 py-3 text-body-sm text-on-surface-variant">Đang tìm…</p>
                  ) : results?.error ? (
                    <p role="alert" className="px-4 py-3 text-body-sm text-error">{results.error}</p>
                  ) : results && results.items.length === 0 ? (
                    <p className="px-4 py-3 text-body-sm text-on-surface-variant">Không tìm thấy hội viên phù hợp.</p>
                  ) : (
                    <ul aria-label="Kết quả tìm hội viên" className="divide-y divide-white/5">
                      {results?.items.map((c) => (
                        <li key={c.id}>
                          <button type="button" onClick={() => pick(c)} className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-white/5">
                            <span className="min-w-0">
                              <span className="block truncate text-body-sm font-semibold text-on-surface">{c.fullName}</span>
                              <span className="block text-caption text-on-surface-variant">
                                {c.customerCode}
                                {c.phone ? ' · ' + fmtPhone(c.phone) : ''}
                              </span>
                            </span>
                            <span className="shrink-0 text-body-sm font-semibold text-amber-300">{fmtPoints(c.pointBalance)} điểm</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>

            {customer ? (
              <section aria-label="Hội viên đang chọn" className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-red-900/70 via-red-950/60 to-black/40 p-5 ring-1 ring-red-400/20">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-headline-sm font-bold text-white">{customer.fullName}</p>
                    <p className="text-caption text-red-100/70">
                      {customer.customerCode}
                      {customer.phone ? ' · ' + fmtPhone(customer.phone) : ''}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-white/10 px-2.5 py-0.5 text-label-badge text-white">{tierLabel(customer.customerTier)}</span>
                </div>
                <p className="mt-4 text-caption tracking-wide text-red-100/70 uppercase">Điểm hiện có</p>
                <p data-testid="pd-balance" className="text-[2.25rem] leading-tight font-extrabold text-white">
                  {fmtPoints(customer.pointBalance)} <span className="text-body-md font-semibold text-red-100/80">điểm</span>
                </p>
                {customer.status === 'LOCKED' && <p className="mt-2 text-caption text-amber-300">Hội viên đang bị khóa: không đổi quà được.</p>}
                <div className="mt-4 flex gap-2">
                  {onOpenCustomer && (
                    <button type="button" onClick={() => onOpenCustomer(customer.id)} className="cursor-pointer rounded-lg bg-white/10 px-3 py-1.5 text-caption font-semibold text-white hover:bg-white/20">
                      Xem hồ sơ
                    </button>
                  )}
                  <button type="button" onClick={() => setCustomer(null)} className="cursor-pointer rounded-lg px-3 py-1.5 text-caption font-semibold text-red-100/80 hover:bg-white/10">
                    Đổi hội viên
                  </button>
                </div>
              </section>
            ) : (
              <section className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-white/15 p-8 text-center">
                <Icon name="person_search" size={36} className="text-outline" />
                <p className="text-body-sm text-on-surface-variant">Chọn một hội viên để tích hoặc đổi điểm.</p>
              </section>
            )}

            {customer && (
              <section className="rounded-2xl bg-surface-container-low p-5 ring-1 ring-white/10">
                <h2 className="mb-3 text-label-md font-semibold text-on-surface">Giao dịch điểm gần đây</h2>
                {history?.key !== historyKey ? (
                  <p className="text-body-sm text-on-surface-variant">Đang tải…</p>
                ) : history.items.length === 0 ? (
                  <p className="text-body-sm text-on-surface-variant">Chưa có giao dịch điểm.</p>
                ) : (
                  <ul aria-label="Giao dịch điểm gần đây" className="space-y-2.5">
                    {history.items.map((t) => (
                      <li key={t.id} className="flex items-center justify-between gap-3">
                        <span className="min-w-0">
                          <span className="block truncate text-body-sm text-on-surface">{t.description || txMeta(t.type).label}</span>
                          <span className="block text-caption text-on-surface-variant">{fmtDateTime(t.createdAt)}</span>
                        </span>
                        <span className={'shrink-0 text-body-sm font-bold ' + (t.points >= 0 ? 'text-emerald-300' : 'text-red-300')}>
                          {(t.points > 0 ? '+' : t.points < 0 ? '−' : '') + fmtPoints(Math.abs(t.points))}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </div>

          {/* Cột phải: tab Tích điểm / Đổi điểm */}
          <section className="rounded-2xl bg-surface-container-low p-5 ring-1 ring-white/10 sm:p-6">
            <div role="tablist" aria-label="Thao tác điểm" className="mb-5 inline-flex rounded-xl bg-black/20 p-1">
              {(
                [
                  ['earn', 'Tích điểm', 'add_card'],
                  ['redeem', 'Đổi điểm', 'redeem'],
                ] as const
              ).map(([v, label, icon]) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={tab === v}
                  onClick={() => setTab(v)}
                  className={'flex cursor-pointer items-center gap-2 rounded-lg px-4 py-2 text-body-sm font-semibold ' + (tab === v ? 'bg-red-700 text-white shadow' : 'text-on-surface-variant hover:text-on-surface')}
                >
                  <Icon name={icon} size={18} />
                  {label}
                </button>
              ))}
            </div>

            {!customer ? (
              <p className="py-10 text-center text-body-sm text-on-surface-variant">Chưa chọn hội viên. Tìm theo số điện thoại hoặc mã hội viên ở bên trái.</p>
            ) : tab === 'earn' ? (
              <form onSubmit={submitEarn} noValidate className="space-y-5">
                <div>
                  <label htmlFor="pd-amount" className="mb-1.5 block text-label-md font-semibold text-on-surface">
                    Tổng tiền hóa đơn (VND)
                  </label>
                  <input
                    id="pd-amount"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="0"
                    value={amountText}
                    aria-invalid={Boolean(amountError)}
                    aria-describedby={amountError ? 'pd-amount-err' : undefined}
                    onChange={(e) => {
                      const n = parseAmount(e.target.value)
                      setAmountText(n ? fmtPoints(n) : '')
                      setAmountError(undefined)
                    }}
                    className={inputCls(Boolean(amountError)) + ' text-headline-sm font-bold'}
                  />
                  <FieldError id="pd-amount-err" msg={amountError} />
                  <div className="mt-2 flex flex-wrap gap-2">
                    {QUICK_AMOUNTS.map((v) => (
                      <button key={v} type="button" onClick={() => (setAmountText(fmtPoints(v)), setAmountError(undefined))} className="cursor-pointer rounded-full bg-white/5 px-3 py-1 text-caption text-on-surface-variant ring-1 ring-white/10 hover:bg-white/10">
                        {money(v)}
                      </button>
                    ))}
                  </div>
                </div>

                <fieldset>
                  <legend className="mb-1.5 text-label-md font-semibold text-on-surface">Nhóm dịch vụ</legend>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {CATEGORY_OPTIONS.map((o) => (
                      <label key={o.value} className={'flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2.5 text-body-sm ring-1 ' + (category === o.value ? 'bg-red-700/30 text-on-surface ring-red-400/60' : 'text-on-surface-variant ring-white/10 hover:bg-white/5')}>
                        <input type="radio" name="pd-category" value={o.value} checked={category === o.value} onChange={() => setCategory(o.value)} className="sr-only" />
                        <Icon name={o.icon} size={18} />
                        {o.label}
                      </label>
                    ))}
                  </div>
                </fieldset>

                <fieldset>
                  <legend className="mb-1.5 text-label-md font-semibold text-on-surface">Thanh toán</legend>
                  <div className="flex flex-wrap gap-2">
                    {PAYMENT_OPTIONS.map((o) => (
                      <label key={o.value} className={'flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2 text-body-sm ring-1 ' + (payment === o.value ? 'bg-red-700/30 text-on-surface ring-red-400/60' : 'text-on-surface-variant ring-white/10 hover:bg-white/5')}>
                        <input type="radio" name="pd-payment" value={o.value} checked={payment === o.value} onChange={() => setPayment(o.value)} className="sr-only" />
                        <Icon name={o.icon} size={18} />
                        {o.label}
                      </label>
                    ))}
                  </div>
                </fieldset>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-black/20 px-4 py-3">
                  <div>
                    <p className="text-caption text-on-surface-variant">Điểm dự kiến</p>
                    <p data-testid="pd-estimate" className="text-headline-sm font-bold text-emerald-300">+{fmtPoints(estimate)} điểm</p>
                  </div>
                  <p className="max-w-xs text-right text-caption text-on-surface-variant">
                    {config === undefined
                      ? 'Đang tải cấu hình tích điểm…'
                      : config === null
                        ? 'Chưa có cấu hình tích điểm đang chạy: hóa đơn sẽ không được cộng điểm.'
                        : !categoryEligible
                          ? 'Nhóm "' + categoryLabel(category) + '" không được tích điểm theo cấu hình hiện tại.'
                          : fmtPoints(config.conversionAmount) + ' đ = ' + fmtPoints(config.pointsPerUnit) + ' điểm' + (config.minimumEligibleAmount ? ' · tối thiểu ' + money(config.minimumEligibleAmount) : '')}
                  </p>
                </div>

                <Banner msg={earnError} />
                {earnResult && (
                  <div role="status" className="rounded-xl bg-emerald-500/10 px-4 py-3 text-body-sm text-emerald-200 ring-1 ring-emerald-400/30">
                    {earnResult.points > 0
                      ? 'Đã tích +' + fmtPoints(earnResult.points) + ' điểm cho ' + customer.fullName + ' (hóa đơn ' + earnResult.invoiceCode + ', ' + money(earnResult.totalAmount) + '). Số dư mới: ' + fmtPoints(earnResult.balance) + ' điểm.'
                      : 'Đã thanh toán hóa đơn ' + earnResult.invoiceCode + ' (' + money(earnResult.totalAmount) + ') nhưng không phát sinh điểm (chưa đạt mức tích điểm hoặc khách đang bị khóa tích điểm).'}
                  </div>
                )}

                <button type="submit" disabled={earning} className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-red-700 px-5 py-3 text-body-md font-bold text-white shadow-lg hover:bg-red-600 disabled:cursor-not-allowed disabled:opacity-60">
                  <Icon name="point_of_sale" size={20} />
                  {earning ? 'Đang xử lý…' : 'Thanh toán & tích điểm'}
                </button>
              </form>
            ) : (
              <div className="space-y-4">
                {redeemDone && (
                  <RedeemSuccess
                    done={redeemDone}
                    customerName={customer.fullName}
                    onVerified={() => setRedeemDone((d) => (d ? { ...d, verified: true } : d))}
                    onAuth={(err) => handleAuth.current(err)}
                    onClose={() => setRedeemDone(null)}
                  />
                )}
                {rewardsError ? (
                  <Banner msg={rewardsError} />
                ) : rewards === null ? (
                  <p className="text-body-sm text-on-surface-variant">Đang tải danh sách quà…</p>
                ) : rewards.length === 0 ? (
                  <p className="py-8 text-center text-body-sm text-on-surface-variant">Chưa có quà nào đang mở đổi.</p>
                ) : (
                  <ul aria-label="Danh sách quà" className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                    {rewards.map((r) => {
                      const missing = r.requiredPoints - customer.pointBalance
                      return (
                        <li key={r.id} className="flex flex-col overflow-hidden rounded-2xl bg-black/20 ring-1 ring-white/10">
                          <div className="flex h-28 items-center justify-center bg-gradient-to-br from-red-900/40 to-black/40">
                            {r.imageUrl ? <img src={r.imageUrl} alt="" className="h-full w-full object-cover" /> : <Icon name="card_giftcard" size={40} className="text-red-200/60" />}
                          </div>
                          <div className="flex flex-1 flex-col gap-1 p-4">
                            <p className="text-body-sm font-semibold text-on-surface">{r.name}</p>
                            <p className="text-caption text-on-surface-variant">Còn {fmtPoints(r.remainingQuantity)} phần · nhận trong {r.pickupDays} ngày</p>
                            <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                              <span className="text-body-md font-bold text-amber-300">{fmtPoints(r.requiredPoints)} điểm</span>
                              <button
                                type="button"
                                aria-label={'Đổi ' + r.name}
                                disabled={missing > 0 || customer.status !== 'ACTIVE'}
                                onClick={() => setConfirmReward(r)}
                                className="cursor-pointer rounded-lg bg-red-700 px-3 py-1.5 text-caption font-bold text-white hover:bg-red-600 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-on-surface-variant"
                              >
                                {missing > 0 ? 'Thiếu ' + fmtPoints(missing) + ' điểm' : 'Đổi'}
                              </button>
                            </div>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {confirmReward && customer && (
        <ConfirmRedeem
          reward={confirmReward}
          customer={customer}
          onClose={() => setConfirmReward(null)}
          onAuth={(err) => handleAuth.current(err)}
          onDone={(res) => {
            setConfirmReward(null)
            setRedeemDone({ redemption: res.redemption, balance: res.pointBalance, verified: false })
            setBalance(res.pointBalance)
          }}
        />
      )}
    </AdminLayout>
  )
}

function ConfirmRedeem({
  reward,
  customer,
  onClose,
  onDone,
  onAuth,
}: {
  reward: ManagedReward
  customer: CustomerListItem
  onClose: () => void
  onDone: (res: { redemption: Redemption; pointBalance: number }) => void
  onAuth: (err: unknown) => boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 1 key cho cả lượt xác nhận: bấm lại sau lỗi mạng không trừ điểm 2 lần
  const [idemKey] = useState(() => crypto.randomUUID())

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await redeemAtCounter(customer.id, reward.id, idemKey)
      onDone(res)
    } catch (err) {
      if (onAuth(err)) return
      setError(redeemError(err))
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Xác nhận đổi quà"
      subtitle={customer.fullName + ' · ' + customer.customerCode}
      icon="redeem"
      iconCls="bg-red-700 text-white"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-red-700 px-4 py-2 text-body-sm font-bold text-white hover:bg-red-600 disabled:opacity-60">
            {busy ? 'Đang đổi…' : 'Xác nhận đổi'}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-body-sm text-on-surface">
          Đổi <strong>{reward.name}</strong> với <strong>{fmtPoints(reward.requiredPoints)} điểm</strong>.
        </p>
        <dl className="grid grid-cols-2 gap-2 rounded-xl bg-surface-container px-4 py-3 text-body-sm">
          <dt className="text-on-surface-variant">Điểm hiện có</dt>
          <dd className="text-right font-semibold text-on-surface">{fmtPoints(customer.pointBalance)}</dd>
          <dt className="text-on-surface-variant">Sau khi đổi</dt>
          <dd className="text-right font-semibold text-on-surface">{fmtPoints(customer.pointBalance - reward.requiredPoints)}</dd>
        </dl>
        <p className="text-caption text-on-surface-variant">Hệ thống sinh mã nhận quà, khách nhận tại quầy trong {reward.pickupDays} ngày (hoặc trao ngay sau khi đổi).</p>
        <Banner msg={error} />
      </div>
    </Modal>
  )
}

function RedeemSuccess({
  done,
  customerName,
  onVerified,
  onAuth,
  onClose,
}: {
  done: RedeemDone
  customerName: string
  onVerified: () => void
  onAuth: (err: unknown) => boolean
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const r = done.redemption

  async function handOver() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await verifyRedemption(r.id)
      onVerified()
    } catch (err) {
      if (onAuth(err)) return
      setError(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div role="status" className="rounded-2xl bg-emerald-500/10 p-4 ring-1 ring-emerald-400/30">
      <div className="flex items-start justify-between gap-3">
        <div className="text-body-sm text-emerald-100">
          <p className="font-semibold">
            Đã đổi “{r.reward?.name ?? 'quà'}” cho {customerName} (−{fmtPoints(r.pointsUsed)} điểm). Số dư mới: {fmtPoints(done.balance)} điểm.
          </p>
          <p className="mt-1">
            Mã nhận quà <strong className="font-mono tracking-wide">{r.redemptionCode}</strong>
            {done.verified ? ' · đã trao quà.' : ' · hạn nhận ' + fmtDate(r.pickupDeadline) + '.'}
          </p>
        </div>
        <button type="button" aria-label="Đóng thông báo đổi quà" onClick={onClose} className="cursor-pointer rounded-lg p-1 text-emerald-200 hover:bg-white/10">
          <Icon name="close" size={18} />
        </button>
      </div>
      {!done.verified && (
        <button type="button" onClick={handOver} disabled={busy} className="mt-3 cursor-pointer rounded-lg bg-emerald-600 px-3 py-1.5 text-caption font-bold text-white hover:bg-emerald-500 disabled:opacity-60">
          {busy ? 'Đang xác nhận…' : 'Trao quà ngay'}
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-caption text-red-300">{error}</p>}
    </div>
  )
}
