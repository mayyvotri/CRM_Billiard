import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getCustomer, listCustomerPointTransactions, listCustomerRedemptions, listCustomerVouchers } from '../../api/customers'
import type { AdjustPointsResult, CustomerDetail as Detail, PageMeta, PointTransactionAdmin, PointTxType } from '../../api/customers'
import type { Redemption } from '../../api/rewards'
import type { CustomerVoucherStatus, MyVoucher } from '../../api/vouchers'
import { Icon } from '../../components/Icon'
import { COMING_SOON, DEFAULT_ERROR, ERROR_MESSAGES, fmtDate, fmtDateTime, fmtPoints, fmtTime, tierLabel, txMeta, vnDateKey } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { AdjustPointsModal, AssignVoucherModal, EditCustomerModal, MergeCustomerModal, CustomerLoginDialog, PointsLockModal } from './CustomerDetailModals'
import { Photo, Who } from './adminUi'

// Màn M20 "Chi Tiết Khách Hàng" (Stitch c2c335b69a9349c3be118e697c11ee90), Boss / Staff.
// UC-14 hồ sơ + KPI, UC-13 sửa, UC-16 tab lịch sử, UC-30 điều chỉnh điểm, UC-61 gộp, UC-76 tặng voucher, khoá tích điểm.
// Chưa có dữ liệu / chức năng: lịch sử hóa đơn (UC-15), lần ghé gần nhất, xuất lịch sử (UC-59)
// → trạng thái trống / "Sắp ra mắt". Khối "Gợi ý chăm sóc VIP (AI Care)" của Stitch không có dữ liệu → bỏ.

export type DetailTab = 'points' | 'invoices' | 'vouchers' | 'redemptions'
export type DetailAction = 'merge' | null

const TX_PAGE = 7
const LIST_PAGE = 10

const TX_FILTERS: { value: '' | PointTxType; label: string }[] = [
  { value: '', label: 'Tất cả loại nghiệp vụ' },
  { value: 'EARN', label: 'EARN – Tích điểm' },
  { value: 'REDEEM', label: 'REDEEM – Đổi quà' },
  { value: 'CLAIM_VOUCHER', label: 'CLAIM_VOUCHER – Đổi voucher' },
  { value: 'REVERSAL', label: 'REVERSAL – Thu hồi' },
  { value: 'REDEEM_REFUND', label: 'REDEEM_REFUND – Hoàn điểm' },
  { value: 'ADJUSTMENT', label: 'ADJUSTMENT – Điều chỉnh' },
  { value: 'MERGE_IN', label: 'MERGE_IN – Nhận khi gộp' },
  { value: 'MERGE_OUT', label: 'MERGE_OUT – Chuyển khi gộp' },
]
const TX_BADGE: Record<string, string> = {
  EARN: 'bg-[#ecfdf5] text-[#047857]',
  CLAIM_VOUCHER: 'bg-surface-container-high text-[#c2410c]',
  REDEEM: 'bg-error-container/60 text-error',
  ADJUSTMENT: 'bg-secondary-fixed text-on-secondary-fixed',
  MERGE_IN: 'bg-purple-100 text-[#6d28d9]',
  MERGE_OUT: 'bg-purple-100 text-[#6d28d9]',
  REVERSAL: 'bg-surface-container-high text-on-surface-variant',
  REDEEM_REFUND: 'bg-tertiary-fixed text-tertiary',
}
const VOUCHER_FILTERS: { value: '' | CustomerVoucherStatus; label: string }[] = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'AVAILABLE', label: 'Còn dùng được' },
  { value: 'RESERVED', label: 'Đang giữ cho hóa đơn' },
  { value: 'REDEEMED', label: 'Đã sử dụng' },
  { value: 'EXPIRED', label: 'Hết hạn' },
  { value: 'CANCELLED', label: 'Đã hủy' },
]
const VOUCHER_STATUS: Record<string, { label: string; cls: string }> = {
  AVAILABLE: { label: 'Còn dùng được', cls: 'bg-[#ecfdf5] text-[#047857]' },
  RESERVED: { label: 'Đang giữ', cls: 'bg-secondary-fixed text-on-secondary-fixed' },
  REDEEMED: { label: 'Đã sử dụng', cls: 'bg-surface-container-high text-on-surface-variant' },
  EXPIRED: { label: 'Hết hạn', cls: 'bg-error-container text-on-error-container' },
  CANCELLED: { label: 'Đã hủy', cls: 'bg-surface-container-high text-on-surface-variant' },
  LOCKED: { label: 'Đã khóa', cls: 'bg-error-container text-on-error-container' },
}
const REDEMPTION_STATUS: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'Chờ nhận quà', cls: 'bg-secondary-fixed text-on-secondary-fixed' },
  COMPLETED: { label: 'Đã nhận', cls: 'bg-[#ecfdf5] text-[#047857]' },
  CANCELLED: { label: 'Đã hủy', cls: 'bg-surface-container-high text-on-surface-variant' },
  EXPIRED: { label: 'Quá hạn nhận', cls: 'bg-error-container text-on-error-container' },
}
const GAME_LABEL: Record<string, string> = { POCKET: 'Pocket Lỗ 9 bóng / 10 bóng', CARAM: 'Carom 3 băng / Libre', BOTH: 'Pocket & Carom' }

const fmtPhone = (p: string) => (/^\d{10}$/.test(p) ? `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}` : p)
const maskPhone = (p: string) => (p.length >= 7 ? `${p.slice(0, 4)}***${p.slice(-3)}` : p)
const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}
// "12/01/2024 (2 năm gắn bó)" theo ngày tạo hồ sơ
function tenure(createdAt: string, nowMs: number) {
  const months = Math.floor((nowMs - Date.parse(createdAt)) / (30.44 * 86_400_000))
  if (months >= 12) return `${Math.floor(months / 12)} năm gắn bó`
  if (months >= 1) return `${months} tháng gắn bó`
  return 'mới tham gia'
}
const errText = (err: unknown) => (err instanceof ApiError ? (ERROR_MESSAGES[err.code] ?? DEFAULT_ERROR) : DEFAULT_ERROR)
const DETAIL_ERRORS: Record<string, string> = {
  ...ERROR_MESSAGES,
  NOT_FOUND: 'Không tìm thấy khách hàng. Hồ sơ có thể đã bị xoá hoặc đường dẫn không đúng.',
  FORBIDDEN: 'Bạn không có quyền xem hồ sơ khách hàng.',
}

type Props = {
  user: { fullName: string; role: string }
  customerId: string
  initialTab?: DetailTab
  initialAction?: DetailAction
  redirectedFrom?: string | null // mã hồ sơ đã gộp vừa chuyển sang
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  onOpenCustomer: (id: string, opts?: { redirectedFrom?: string }) => void
}

type Modal = 'edit' | 'adjust' | 'merge' | 'voucher' | 'lock' | 'login' | null
type ListResult<T> = { key: string; items: T[]; meta: PageMeta | null; error: string | null }

export default function CustomerDetail({
  user,
  customerId,
  initialTab = 'points',
  initialAction = null,
  redirectedFrom = null,
  onLogout,
  onNavigate = () => {},
  onOpenCustomer,
}: Props) {
  const isBoss = user.role === 'BOSS'
  const [reload, setReload] = useState(0)
  const [detail, setDetail] = useState<{ key: string; data: Detail | null; error: string | null; fetchedAt: number } | null>(null)
  const [tab, setTab] = useState<DetailTab>(initialTab)
  const [modal, setModal] = useState<Modal>(initialAction === 'merge' && isBoss ? 'merge' : null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  // Nhật ký điểm
  const [txType, setTxType] = useState<'' | PointTxType>('')
  const [txPage, setTxPage] = useState(1)
  const txKey = JSON.stringify([customerId, txType, txPage, reload])
  const [tx, setTx] = useState<ListResult<PointTransactionAdmin> | null>(null)
  // Kho voucher
  const [vStatus, setVStatus] = useState<'' | CustomerVoucherStatus>('')
  const [vPage, setVPage] = useState(1)
  const vKey = JSON.stringify([customerId, vStatus, vPage, reload])
  const [vouchers, setVouchers] = useState<ListResult<MyVoucher> | null>(null)
  // Voucher khả dụng (cột phải)
  const avKey = JSON.stringify([customerId, reload])
  const [available, setAvailable] = useState<ListResult<MyVoucher> | null>(null)
  // Đổi quà
  const [rPage, setRPage] = useState(1)
  const rKey = JSON.stringify([customerId, rPage, reload])
  const [redemptions, setRedemptions] = useState<ListResult<Redemption> | null>(null)

  const detailKey = JSON.stringify([customerId, reload])
  // Đổi khách → hiện đang tải; làm mới → giữ dữ liệu cũ
  const loading = !detail || !detail.key.startsWith(`["${customerId}"`)
  const data = loading ? null : detail.data
  const error = loading ? null : detail.error

  const onLogoutRef = useRef(onLogout)
  const onOpenRef = useRef(onOpenCustomer)
  useEffect(() => {
    onLogoutRef.current = onLogout
    onOpenRef.current = onOpenCustomer
  })
  // Hết phiên → về đăng nhập (trả true)
  const handleAuth = useRef((err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return true
    }
    return false
  })

  useEffect(() => {
    const ctrl = new AbortController()
    getCustomer(customerId, ctrl.signal)
      .then((d) => {
        // TC-M20-19: hồ sơ đã gộp → chuyển sang hồ sơ chính
        if (d.status === 'MERGED' && d.mergedInto) {
          onOpenRef.current(d.mergedInto.id, { redirectedFrom: d.customerCode })
          return
        }
        setDetail({ key: detailKey, data: d, error: null, fetchedAt: Date.now() })
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        const msg = err instanceof ApiError ? (DETAIL_ERRORS[err.code] ?? DEFAULT_ERROR) : DEFAULT_ERROR
        setDetail({ key: detailKey, data: null, error: msg, fetchedAt: Date.now() })
      })
    return () => ctrl.abort()
  }, [detailKey, customerId])

  useEffect(() => {
    const ctrl = new AbortController()
    listCustomerPointTransactions(customerId, { type: txType || undefined, page: txPage, limit: TX_PAGE }, ctrl.signal)
      .then(({ items, meta }) => setTx({ key: txKey, items, meta, error: null }))
      .catch((err: unknown) => !ctrl.signal.aborted && !handleAuth.current(err) && setTx({ key: txKey, items: [], meta: null, error: errText(err) }))
    return () => ctrl.abort()
  }, [txKey, customerId, txType, txPage])

  useEffect(() => {
    const ctrl = new AbortController()
    listCustomerVouchers(customerId, { status: vStatus || undefined, page: vPage, limit: LIST_PAGE }, ctrl.signal)
      .then(({ items, meta }) => setVouchers({ key: vKey, items, meta, error: null }))
      .catch((err: unknown) => !ctrl.signal.aborted && !handleAuth.current(err) && setVouchers({ key: vKey, items: [], meta: null, error: errText(err) }))
    return () => ctrl.abort()
  }, [vKey, customerId, vStatus, vPage])

  useEffect(() => {
    const ctrl = new AbortController()
    listCustomerVouchers(customerId, { status: 'AVAILABLE', page: 1, limit: 3 }, ctrl.signal)
      .then(({ items, meta }) => setAvailable({ key: avKey, items, meta, error: null }))
      .catch((err: unknown) => !ctrl.signal.aborted && !handleAuth.current(err) && setAvailable({ key: avKey, items: [], meta: null, error: errText(err) }))
    return () => ctrl.abort()
  }, [avKey, customerId])

  useEffect(() => {
    const ctrl = new AbortController()
    listCustomerRedemptions(customerId, { page: rPage, limit: LIST_PAGE }, ctrl.signal)
      .then(({ items, meta }) => setRedemptions({ key: rKey, items, meta, error: null }))
      .catch((err: unknown) => !ctrl.signal.aborted && !handleAuth.current(err) && setRedemptions({ key: rKey, items: [], meta: null, error: errText(err) }))
    return () => ctrl.abort()
  }, [rKey, customerId, rPage])

  // Toast tự ẩn sau 4 giây
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  // Đóng menu "thêm" khi bấm ra ngoài / Esc
  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const refresh = () => setReload((r) => r + 1)
  function logout() {
    clearTokens()
    onLogout()
  }
  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setToast(`Đã sao chép mã ${code}`)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setToast('Không sao chép được, vui lòng chọn và sao chép thủ công.')
    }
  }
  function openModal(m: Exclude<Modal, null>) {
    setMenuOpen(false)
    setModal(m)
  }
  function done(message: string) {
    setModal(null)
    setToast(message)
    refresh()
  }

  const live = data && (data.status === 'ACTIVE' || data.status === 'LOCKED')

  return (
    <AdminLayout page="customers" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-6 pb-space-xl">
        {/* Đường dẫn + nút quay lại / làm mới */}
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <nav aria-label="Đường dẫn" className="on-photo flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
            <span>Khách hàng</span>
            <Icon name="chevron_right" size={14} />
            <button type="button" onClick={() => onNavigate('customers')} className="cursor-pointer hover:text-primary">
              Danh sách hội viên
            </button>
            <Icon name="chevron_right" size={14} />
            <span className="text-body-sm font-medium text-on-surface">
              Chi tiết hội viên{data ? `: ${data.fullName} (${data.customerCode})` : ''}
            </span>
          </nav>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('customers')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-surface-container-lowest px-3.5 py-2 text-body-sm font-medium text-on-surface shadow-sm hover:bg-surface-container-low"
            >
              <Icon name="arrow_back" size={18} />
              Danh sách khách hàng
            </button>
            <div className="h-6 w-px bg-surface-container-highest" />
            <button
              type="button"
              onClick={refresh}
              aria-label="Làm mới"
              title="Làm mới"
              className="inline-flex cursor-pointer items-center rounded-lg bg-surface-container-lowest px-3 py-2 text-on-surface-variant shadow-sm hover:text-on-surface"
            >
              <Icon name="sync" size={18} />
            </button>
          </div>
        </div>

        {redirectedFrom && data && (
          <div role="status" className="animate-slide-down flex items-center gap-2 rounded-xl bg-tertiary-fixed px-space-md py-space-sm text-body-sm text-on-tertiary-fixed-variant">
            <Icon name="call_merge" size={18} />
            Hồ sơ {redirectedFrom} đã được gộp vào hồ sơ này ({data.customerCode}).
          </div>
        )}

        {error && (
          <div role="alert" className="animate-slide-down flex items-center justify-between gap-space-sm rounded-xl bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
            <span>{error}</span>
            <button type="button" onClick={refresh} className="cursor-pointer font-semibold underline">
              Thử lại
            </button>
          </div>
        )}

        {loading && (
          <div role="status" aria-label="Đang tải hồ sơ khách hàng" className="flex animate-pulse flex-col gap-4">
            <div className="h-56 rounded-2xl bg-surface-container" />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-32 rounded-2xl bg-surface-container" />
              ))}
            </div>
          </div>
        )}

        {data && (
          <>
            {/* Thẻ hồ sơ */}
            <section aria-label="Hồ sơ khách hàng" className="relative overflow-visible rounded-2xl bg-surface-container-lowest shadow-sm">
              <div className="relative h-[110px] w-full overflow-hidden rounded-t-2xl bg-gradient-to-r from-primary-container via-[#6b2d18] to-[#3a1a10]">
                <div className="absolute top-3 right-6 hidden text-right sm:block">
                  <span className="rounded bg-black/25 px-2.5 py-1 text-caption font-semibold tracking-wider text-white/90 uppercase backdrop-blur-sm">
                    Điểm Hẹn Billiards &amp; Lounge VIP Club
                  </span>
                </div>
              </div>
              <div className="px-6 pt-0 pb-6">
                {/* Chỉ avatar đè lên dải banner (relative z-10); tên + thông tin nằm ở vùng trắng bên dưới như Stitch */}
                <div className="relative z-10 flex flex-col justify-between gap-6 pt-3 lg:flex-row lg:items-start">
                  <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
                    <div className="relative -mt-14 flex h-[88px] w-[88px] shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#e8704a] to-[#7a3018] text-headline-lg font-bold text-white shadow-md ring-4 ring-surface-container-lowest">
                      {data.status === 'ANONYMIZED' ? <Icon name="person_off" size={36} /> : <Photo id={data.id}>{initials(data.fullName)}</Photo>}
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h1 className="text-headline-lg font-bold tracking-tight text-on-surface">{data.fullName}</h1>
                        <span className="inline-flex items-center gap-1 rounded-md bg-surface-container-low px-2.5 py-1 text-body-sm text-on-surface-variant">
                          <span className="font-semibold text-primary">#{data.customerCode}</span>
                          <button
                            type="button"
                            onClick={() => copyCode(data.customerCode)}
                            aria-label="Sao chép mã khách"
                            title="Sao chép mã khách"
                            className="cursor-pointer p-0.5 text-outline hover:text-primary"
                          >
                            <Icon name={copied ? 'check' : 'content_copy'} size={16} />
                          </button>
                        </span>
                        <span className="flex items-center gap-1 rounded-full bg-secondary-fixed px-2.5 py-0.5 text-label-badge font-bold text-on-secondary-fixed shadow-sm">
                          <Icon name="workspace_premium" size={14} />
                          {tierLabel(data.customerTier)}
                        </span>
                        <StatusPill d={data} />
                        {data.pointsLock.locked && (
                          <span className="flex items-center gap-1 rounded-full bg-error-container px-2.5 py-0.5 text-label-badge font-semibold text-on-error-container" title={data.pointsLock.reason}>
                            <Icon name="lock" size={14} />
                            Đang khóa tích điểm
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm text-on-surface-variant">
                        <span className="inline-flex items-center gap-1">
                          <Icon name="call" size={16} className="text-outline" />
                          {data.phone ? (
                            <>
                              <span className="font-medium text-on-surface" data-testid="detail-phone">
                                {data.phone.includes('*') ? data.phone : revealed ? fmtPhone(data.phone) : maskPhone(data.phone)}
                              </span>
                              {isBoss && !data.phone.includes('*') && (
                                <button
                                  type="button"
                                  onClick={() => setRevealed((r) => !r)}
                                  aria-label={revealed ? 'Ẩn số điện thoại' : 'Hiện đầy đủ số điện thoại'}
                                  aria-pressed={revealed}
                                  className="cursor-pointer text-outline hover:text-primary"
                                >
                                  <Icon name={revealed ? 'visibility_off' : 'visibility'} size={16} />
                                </button>
                              )}
                            </>
                          ) : (
                            <span>—</span>
                          )}
                        </span>
                        <span aria-hidden="true">•</span>
                        <span className="inline-flex items-center gap-1">
                          <Icon name="calendar_today" size={16} className="text-outline" />
                          {fmtDate(data.createdAt)} ({tenure(data.createdAt, detail!.fetchedAt)})
                        </span>
                        {data.birthday && (
                          <>
                            <span aria-hidden="true">•</span>
                            <span className="inline-flex items-center gap-1">
                              <Icon name="cake" size={16} className="text-outline" />
                              Sinh nhật {fmtDate(`${data.birthday}T00:00:00+07:00`)}
                            </span>
                          </>
                        )}
                        {data.favoriteGame && (
                          <>
                            <span aria-hidden="true">•</span>
                            <span className="inline-flex items-center gap-1 text-primary">
                              <Icon name="sports_esports" size={16} />
                              <span className="font-medium">{GAME_LABEL[data.favoriteGame]}</span>
                            </span>
                          </>
                        )}
                      </div>
                      {data.note && <p className="text-caption text-on-surface-variant">Ghi chú: {data.note}</p>}
                    </div>
                  </div>

                  {live && (
                    <div className="flex flex-wrap items-center gap-2.5 pt-2 lg:pt-0">
                      <ActionBtn icon="edit" onClick={() => setModal('edit')}>
                        Sửa hồ sơ
                      </ActionBtn>
                      {!data.hasAccount && (
                        <button
                          type="button"
                          onClick={() => setModal('login')}
                          aria-haspopup="dialog"
                          className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-surface-container-lowest px-3.5 py-2 text-body-sm font-medium text-on-surface shadow-sm hover:bg-surface-container"
                        >
                          <Icon name="key" size={18} className="text-primary" />
                          Mở tài khoản
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setModal('adjust')}
                        aria-haspopup="dialog"
                        className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#b5502f] to-[#7a3018] px-4 py-2 text-body-sm font-medium text-white shadow-md hover:opacity-95"
                      >
                        <Icon name="bolt" size={18} className="text-secondary-container" />
                        Điều chỉnh điểm
                      </button>
                      <div className="relative">
                        <button
                          type="button"
                          aria-label="Thao tác khác"
                          aria-haspopup="menu"
                          aria-expanded={menuOpen}
                          onClick={(e) => {
                            e.stopPropagation()
                            setMenuOpen((o) => !o)
                          }}
                          className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container-lowest text-on-surface-variant shadow-sm hover:bg-surface-container hover:text-on-surface"
                        >
                          <Icon name="more_vert" size={20} />
                        </button>
                        {menuOpen && (
                          <div role="menu" aria-label="Thao tác khác" onClick={(e) => e.stopPropagation()} className="absolute right-0 z-30 mt-2 w-60 rounded-xl bg-surface-container-lowest py-1.5 text-body-sm shadow-xl ring-1 ring-black/5">
                            <MenuItem icon="redeem" onClick={() => openModal('voucher')}>
                              Tặng voucher thủ công
                            </MenuItem>
                            {data.hasAccount && (
                              <MenuItem icon="key" onClick={() => openModal('login')}>
                                Đặt lại mật khẩu
                              </MenuItem>
                            )}
                            {/* Gộp hồ sơ, khoá tích điểm: chỉ Boss (TC-M20-16) */}
                            {isBoss && (
                              <MenuItem icon="merge_type" iconCls="text-tertiary" onClick={() => openModal('merge')}>
                                Gộp hồ sơ (Merge Profile)
                              </MenuItem>
                            )}
                            <MenuItem icon="file_download" disabled>
                              Xuất lịch sử (Excel/PDF)
                            </MenuItem>
                            {isBoss && (
                              <>
                                <div className="my-1 h-px bg-surface-container" />
                                <MenuItem icon={data.pointsLock.locked ? 'lock_open' : 'lock'} danger={!data.pointsLock.locked} onClick={() => openModal('lock')}>
                                  {data.pointsLock.locked ? 'Mở khóa tích điểm' : 'Khóa tích điểm tài khoản'}
                                </MenuItem>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {data.stats.pendingAdjustmentCount > 0 && (
              <div role="status" className="animate-slide-down flex items-center gap-2 rounded-xl bg-secondary-fixed px-space-md py-space-sm text-body-sm text-on-secondary-fixed">
                <Icon name="hourglass_top" size={18} />
                Có {data.stats.pendingAdjustmentCount} yêu cầu điều chỉnh điểm đang chờ Boss duyệt.
              </div>
            )}

            {/* 4 KPI */}
            <section aria-label="Chỉ số khách hàng" className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#5a2310] via-[#7a3018] to-[#a3401f] p-5 text-white shadow-md">
                <div aria-hidden="true" className="pointer-events-none absolute -right-4 -bottom-4 h-28 w-28 rounded-full bg-white/5" />
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-caption font-semibold tracking-wider text-purple-200 uppercase">Điểm thưởng hiện có</span>
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-secondary-container">
                    <Icon name="stars" size={20} filled />
                  </div>
                </div>
                <div className="mb-1 text-kpi-number font-bold tracking-tight" data-testid="kpi-points">
                  <CountUp value={data.pointBalance} format={fmtPoints} /> <span className="text-body-sm font-medium text-purple-200">điểm</span>
                </div>
                <div className="text-caption text-purple-200">
                  Đã tích {fmtPoints(data.totalPointsEarned)} • Đã dùng {fmtPoints(data.totalPointsSpent)}
                </div>
              </div>
              <KpiCard label="Tổng chi tiêu tích lũy" icon="account_balance_wallet" value={<CountUp value={data.totalSpent} format={fmtPoints} />} unit="đ" note="Chưa có chi tiết hóa đơn theo tháng" />
              <KpiCard label="Tần suất chơi" icon="flag" value={<CountUp value={data.totalVisits} format={fmtPoints} />} unit="lượt chơi" note="Tổng số lần đến quán" />
              <KpiCard label="Lần ghé gần nhất" icon="timer" value="—" note="Chưa có dữ liệu hóa đơn" />
            </section>

            <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
              {/* Cột trái: tab */}
              <section aria-label="Lịch sử khách hàng" className="min-w-0 rounded-2xl bg-surface-container-lowest p-5 shadow-sm xl:col-span-8">
                <div role="tablist" aria-label="Lịch sử" className="mb-5 flex gap-5 overflow-x-auto border-b border-surface-container">
                  <TabBtn active={tab === 'points'} onClick={() => setTab('points')} icon="history">
                    Giao dịch điểm &amp; Lịch sử ({fmtPoints(data.stats.pointTransactionCount)})
                  </TabBtn>
                  <TabBtn active={tab === 'invoices'} onClick={() => setTab('invoices')} icon="receipt_long">
                    Lịch sử hóa đơn ({data.stats.invoiceCount})
                  </TabBtn>
                  <TabBtn active={tab === 'vouchers'} onClick={() => setTab('vouchers')} icon="confirmation_number">
                    Kho Voucher ({fmtPoints(data.stats.voucherCount)})
                  </TabBtn>
                  <TabBtn active={tab === 'redemptions'} onClick={() => setTab('redemptions')} icon="redeem">
                    Đổi quà ({fmtPoints(data.stats.redemptionCount)})
                  </TabBtn>
                </div>

                {tab === 'points' && (
                  <div role="tabpanel" aria-label="Giao dịch điểm" className="space-y-5">
                    <BalanceChart history={data.balanceHistory} />
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h3 className="text-body-semibold text-on-surface">Nhật ký biến động điểm chi tiết</h3>
                      <label className="flex items-center gap-2 text-caption text-on-surface-variant">
                        Lọc nghiệp vụ:
                        <select
                          value={txType}
                          onChange={(e) => {
                            setTxType(e.target.value as '' | PointTxType)
                            setTxPage(1)
                          }}
                          className="rounded-lg bg-surface-container-low px-3 py-1.5 text-body-sm text-on-surface"
                        >
                          {TX_FILTERS.map((f) => (
                            <option key={f.value} value={f.value}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <TxTable result={tx} loadingKey={txKey} />
                    {tx?.key === txKey && tx.meta && <Pager meta={tx.meta} page={txPage} onPage={setTxPage} unit="giao dịch" />}
                    <div className="rounded-xl bg-surface-container-low p-4">
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="flex items-center gap-2 text-body-semibold text-on-surface">
                          <Icon name="receipt_long" size={18} className="text-primary" />
                          Hóa đơn chơi bida gần đây
                        </h3>
                        <button type="button" {...COMING_SOON} className="cursor-pointer text-caption font-semibold text-primary">
                          Xem tất cả {data.stats.invoiceCount} hóa đơn →
                        </button>
                      </div>
                      <p className="text-caption text-on-surface-variant">Chưa có hóa đơn. Lịch sử hóa đơn sẽ hiển thị khi hệ thống ghi nhận hóa đơn từ quầy POS.</p>
                    </div>
                  </div>
                )}

                {tab === 'invoices' && (
                  <div role="tabpanel" aria-label="Lịch sử hóa đơn">
                    <Empty icon="receipt_long" title="Chưa có hóa đơn" text="Lịch sử hóa đơn sẽ hiển thị khi hệ thống ghi nhận hóa đơn từ quầy POS." />
                  </div>
                )}

                {tab === 'vouchers' && (
                  <div role="tabpanel" aria-label="Kho voucher" className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="flex items-center gap-2 text-caption text-on-surface-variant">
                        Trạng thái:
                        <select
                          value={vStatus}
                          onChange={(e) => {
                            setVStatus(e.target.value as '' | CustomerVoucherStatus)
                            setVPage(1)
                          }}
                          className="rounded-lg bg-surface-container-low px-3 py-1.5 text-body-sm text-on-surface"
                        >
                          {VOUCHER_FILTERS.map((f) => (
                            <option key={f.value} value={f.value}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      {data.status === 'ACTIVE' && (
                        <button type="button" onClick={() => setModal('voucher')} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary-container px-3.5 py-2 text-body-sm font-medium text-on-primary">
                          <Icon name="redeem" size={18} />
                          Tặng voucher
                        </button>
                      )}
                    </div>
                    <ListState result={vouchers} k={vKey} empty="Khách chưa có voucher nào.">
                      <ul className="space-y-2">
                        {vouchers?.items.map((v) => (
                          <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-container-low p-3.5">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="rounded bg-surface-container-lowest px-2 py-0.5 font-mono text-caption font-bold text-primary">{v.voucherCode}</span>
                                <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${VOUCHER_STATUS[v.status]?.cls ?? ''}`}>{VOUCHER_STATUS[v.status]?.label ?? v.status}</span>
                              </div>
                              <div className="mt-1 text-body-sm font-semibold text-on-surface">{v.voucher?.name ?? '—'}</div>
                              <div className="text-caption text-on-surface-variant">
                                Nhận {fmtDate(v.issuedAt)} • {v.campaignId ? 'Từ chương trình' : v.claimMode === 'POINTS' ? 'Đổi điểm' : 'Tặng trực tiếp'}
                                {v.pointsUsed > 0 && ` (−${fmtPoints(v.pointsUsed)} điểm)`}
                              </div>
                            </div>
                            <div className="text-right text-caption text-on-surface-variant">
                              {v.usedAt ? `Dùng ${fmtDateTime(v.usedAt)}` : `Hạn ${fmtDate(v.expiresAt)}`}
                              {v.daysLeft !== null && <div className={v.expiringSoon ? 'font-semibold text-secondary' : ''}>Còn {v.daysLeft} ngày</div>}
                            </div>
                          </li>
                        ))}
                      </ul>
                      {vouchers?.meta && <Pager meta={vouchers.meta} page={vPage} onPage={setVPage} unit="voucher" />}
                    </ListState>
                  </div>
                )}

                {tab === 'redemptions' && (
                  <div role="tabpanel" aria-label="Đổi quà" className="space-y-4">
                    <ListState result={redemptions} k={rKey} empty="Khách chưa đổi quà lần nào.">
                      <ul className="space-y-2">
                        {redemptions?.items.map((r) => (
                          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-container-low p-3.5">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-caption font-bold text-primary">{r.redemptionCode}</span>
                                <span className={`rounded-full px-2 py-0.5 text-caption font-semibold ${REDEMPTION_STATUS[r.status]?.cls ?? ''}`}>{REDEMPTION_STATUS[r.status]?.label ?? r.status}</span>
                              </div>
                              <div className="mt-1 text-body-sm font-semibold text-on-surface">{r.reward?.name ?? '—'}</div>
                              <div className="text-caption text-on-surface-variant">
                                Đổi {fmtDateTime(r.createdAt)} • −{fmtPoints(r.pointsUsed)} điểm
                                {r.refundedPoints > 0 && ` • Đã hoàn ${fmtPoints(r.refundedPoints)} điểm`}
                              </div>
                            </div>
                            <div className="text-right text-caption text-on-surface-variant">
                              {r.status === 'COMPLETED' && r.verifiedAt
                                ? <>Nhận {fmtDateTime(r.verifiedAt)}{r.verifiedByName && <> • <Who id={r.verifiedById} name={r.verifiedByName} /></>}</>
                                : r.status === 'CANCELLED'
                                  ? r.cancelReason || 'Đã hủy'
                                  : `Hạn nhận ${fmtDate(r.pickupDeadline)}`}
                            </div>
                          </li>
                        ))}
                      </ul>
                      {redemptions?.meta && <Pager meta={redemptions.meta} page={rPage} onPage={setRPage} unit="lượt đổi" />}
                    </ListState>
                  </div>
                )}
              </section>

              {/* Cột phải */}
              <aside className="space-y-6 xl:col-span-4">
                <section aria-label="Hoạt động gần đây" className="rounded-2xl bg-surface-container-lowest p-5 shadow-sm">
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className="flex items-center gap-2 text-body-semibold text-on-surface">
                      <Icon name="history" size={20} className="text-primary" />
                      Hoạt động gần đây
                    </h2>
                  </div>
                  {data.recentActivities.length === 0 ? (
                    <p className="text-body-sm text-on-surface-variant">Chưa có hoạt động nào.</p>
                  ) : (
                    <ol className="relative space-y-4 pl-6">
                      <div aria-hidden="true" className="absolute top-2 bottom-2 left-2 w-0.5 bg-surface-container" />
                      {data.recentActivities.map((a) => (
                        <li key={a.id} className="relative">
                          <span aria-hidden="true" className={`absolute top-1 -left-6 h-4 w-4 rounded-full ring-4 ring-surface-container-lowest ${a.points >= 0 ? 'bg-primary-container' : 'bg-tertiary-container'}`} />
                          <div className="text-caption font-semibold text-on-surface-variant">
                            {vnDateKey(a.createdAt) === vnDateKey(new Date(detail!.fetchedAt)) ? `${fmtTime(a.createdAt)} Hôm nay` : fmtDateTime(a.createdAt)}
                          </div>
                          <p className="text-body-sm text-on-surface">
                            {txMeta(a.type).label}:{' '}
                            <strong className={a.points >= 0 ? 'text-primary' : 'text-error'}>
                              {a.points >= 0 ? '+' : '−'}
                              {fmtPoints(Math.abs(a.points))} điểm
                            </strong>
                            {a.description && <span className="text-on-surface-variant"> – {a.description}</span>}
                          </p>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>

                <section aria-label="Voucher đang sở hữu" className="rounded-2xl bg-surface-container-lowest p-5 shadow-sm">
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className="flex items-center gap-2 text-body-semibold text-on-surface">
                      <Icon name="confirmation_number" size={20} className="text-secondary" />
                      Voucher đang sở hữu
                    </h2>
                    <span className="rounded-full bg-secondary-fixed px-2.5 py-0.5 text-caption font-bold text-on-secondary-fixed">{data.stats.availableVoucherCount} khả dụng</span>
                  </div>
                  <ListState result={available} k={avKey} empty="Không có voucher còn dùng được.">
                    <ul className="space-y-3">
                      {available?.items.map((v) => (
                        <li key={v.id} className="rounded-xl border-r-4 border-primary-container bg-surface-container-low p-3.5">
                          <div className="flex items-center justify-between">
                            <span className="rounded bg-surface-container-highest px-2 py-0.5 font-mono text-caption font-bold text-primary">{v.voucherCode}</span>
                            <span className={`flex items-center gap-1 text-caption ${v.expiringSoon ? 'text-secondary' : 'text-primary'}`}>
                              <Icon name="schedule" size={14} />
                              Còn {v.daysLeft} ngày
                            </span>
                          </div>
                          <div className="mt-1.5 text-body-sm font-semibold text-on-surface">{v.voucher?.name ?? '—'}</div>
                          {v.voucher?.description && <p className="text-caption text-on-surface-variant">{v.voucher.description}</p>}
                        </li>
                      ))}
                    </ul>
                  </ListState>
                </section>
              </aside>
            </div>

            {modal === 'edit' && <EditCustomerModal customer={data} canEditPhone={isBoss} onClose={() => setModal(null)} onSaved={(changed) => done(changed.length ? 'Đã cập nhật hồ sơ khách hàng.' : 'Không có thay đổi nào.')} />}
            {modal === 'adjust' && (
              <AdjustPointsModal
                customer={data}
                isBoss={isBoss}
                onClose={() => setModal(null)}
                onDone={(r: AdjustPointsResult) =>
                  done(r.applied ? `Đã điều chỉnh điểm. Số dư mới: ${fmtPoints(r.pointBalance)} điểm.` : 'Đã gửi yêu cầu điều chỉnh điểm lên Boss duyệt. Số dư chưa thay đổi.')
                }
              />
            )}
            {modal === 'merge' && <MergeCustomerModal customer={data} onClose={() => setModal(null)} onMerged={(bal, code) => done(`Thao tác thành công! Đã gộp ${code}. Số dư mới: ${fmtPoints(bal)} điểm.`)} />}
            {modal === 'voucher' && <AssignVoucherModal customer={data} onClose={() => setModal(null)} onAssigned={(code, name) => done(`Đã tặng voucher "${name}" (mã ${code}).`)} />}
            {modal === 'login' && (
              <CustomerLoginDialog
                customer={data}
                onClose={() => {
                  setModal(null)
                  refresh()
                }}
              />
            )}
            {modal === 'lock' && <PointsLockModal customer={data} onClose={() => setModal(null)} onDone={(locked) => done(locked ? 'Đã khóa tích điểm tài khoản.' : 'Đã mở khóa tích điểm.')} />}
          </>
        )}

        {toast && (
          <div role="status" aria-live="polite" className="animate-slide-down fixed right-4 bottom-4 z-[60] flex items-center gap-2 rounded-xl bg-inverse-surface px-4 py-3 text-body-sm text-white shadow-xl">
            <Icon name="check_circle" size={18} className="text-emerald-300" />
            {toast}
          </div>
        )}
      </div>
    </AdminLayout>
  )
}

function StatusPill({ d }: { d: Detail }) {
  if (d.status === 'MERGED') return <span className="rounded-full bg-tertiary-fixed px-2.5 py-0.5 text-label-badge text-tertiary">Đã gộp</span>
  if (d.status === 'ANONYMIZED') return <span className="rounded-full bg-surface-container-high px-2.5 py-0.5 text-label-badge text-on-surface-variant">Đã ẩn danh</span>
  return (
    <>
      {d.hasAccount ? (
        <span className="flex items-center gap-1.5 rounded-full bg-[#ecfdf5] px-2.5 py-0.5 text-label-badge text-[#065f46]">
          <span className="h-2 w-2 rounded-full bg-[#10b981]" />
          Đã kích hoạt
        </span>
      ) : (
        <span className="flex items-center gap-1.5 rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-label-badge text-[#B45309]">
          <Icon name="hourglass_top" size={14} />
          Chưa kích hoạt
        </span>
      )}
      {d.status === 'LOCKED' && <span className="rounded-full bg-error-container px-2.5 py-0.5 text-label-badge text-on-error-container">Tài khoản bị khóa</span>}
    </>
  )
}

function ActionBtn({ icon, onClick, children }: { icon: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-surface-container-lowest px-3.5 py-2 text-body-sm font-medium text-on-surface shadow-sm hover:bg-surface-container"
    >
      <Icon name={icon} size={18} />
      {children}
    </button>
  )
}

function MenuItem({
  icon,
  iconCls = 'text-outline',
  onClick,
  disabled = false,
  danger = false,
  children,
}: {
  icon: string
  iconCls?: string
  onClick?: () => void
  disabled?: boolean
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="menuitem"
      {...(disabled ? COMING_SOON : { onClick })}
      className={`flex w-full cursor-pointer items-center gap-2 px-4 py-2 text-left ${danger ? 'text-error hover:bg-error-container' : 'text-on-surface hover:bg-surface-container'}`}
    >
      <Icon name={icon} size={18} className={danger ? '' : iconCls} />
      {children}
    </button>
  )
}

function KpiCard({ label, icon, value, unit, note }: { label: string; icon: string; value: ReactNode; unit?: string; note: string }) {
  return (
    <div className="card-hover flex flex-col justify-between rounded-2xl bg-surface-container-lowest p-5 shadow-sm">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-caption font-semibold tracking-wider text-on-surface-variant uppercase">{label}</span>
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-container/10 text-primary">
          <Icon name={icon} size={20} />
        </div>
      </div>
      <div className="mb-1 text-kpi-number font-bold tracking-tight text-on-surface">
        {value} {unit && <span className="text-body-sm font-semibold text-outline">{unit}</span>}
      </div>
      <p className="text-caption text-on-surface-variant">{note}</p>
    </div>
  )
}

function TabBtn({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: string; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`-mb-px flex shrink-0 cursor-pointer items-center gap-1.5 border-b-2 pb-2.5 text-body-sm whitespace-nowrap ${
        active ? 'border-primary font-semibold text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'
      }`}
    >
      <Icon name={icon} size={18} />
      {children}
    </button>
  )
}

// Biểu đồ vùng số dư cuối tháng (SVG thuần)
function BalanceChart({ history }: { history: { month: string; balance: number }[] }) {
  const W = 600
  const H = 150
  const max = Math.max(...history.map((h) => h.balance), 1)
  const pts = history.map((h, i) => [20 + (i * (W - 40)) / Math.max(history.length - 1, 1), H - 15 - (h.balance / max) * (H - 35)] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ')
  const area = `${line} L${pts.at(-1)?.[0]},${H - 15} L${pts[0]?.[0]},${H - 15} Z`
  const first = history[0]
  const last = history.at(-1)
  const label = (m: string) => `T${Number(m.slice(5))}`
  const growth = first && last && first.balance > 0 ? Math.round(((last.balance - first.balance) / first.balance) * 100) : null
  return (
    <div className="rounded-2xl bg-surface-container-low p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-body-semibold text-on-surface">
            Biến động số dư điểm ({first && last ? `${label(first.month)}/${first.month.slice(0, 4)} - ${label(last.month)}/${last.month.slice(0, 4)}` : ''})
          </h3>
          <p className="text-caption text-on-surface-variant">
            Số dư cuối mỗi tháng: từ {fmtPoints(first?.balance ?? 0)} điểm đến {fmtPoints(last?.balance ?? 0)} điểm
          </p>
        </div>
        {growth !== null && (
          <span className={`rounded-lg px-2.5 py-1 text-caption font-semibold ${growth >= 0 ? 'bg-primary-fixed/40 text-primary' : 'bg-error-container text-error'}`}>
            {growth >= 0 ? 'Tăng' : 'Giảm'} {growth >= 0 ? '+' : '−'}
            {Math.abs(growth)}%
          </span>
        )}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-40 w-full" role="img" aria-label="Biểu đồ số dư điểm 6 tháng">
        <defs>
          <linearGradient id="balance-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#e8704a" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#e8704a" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1="10" x2={W - 10} y1={H - 15 - f * (H - 35)} y2={H - 15 - f * (H - 35)} stroke="rgba(255,255,255,0.16)" />
        ))}
        <path d={area} fill="url(#balance-fill)" />
        <path d={line} fill="none" stroke="#e8704a" strokeWidth="3" strokeLinejoin="round" />
        {pts.map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={i === pts.length - 1 ? 6 : 4.5} fill={i === pts.length - 1 ? '#febf14' : '#ffffff'} stroke="#e8704a" strokeWidth="2.5" />
        ))}
      </svg>
      <div className="mt-1 grid text-center text-caption text-on-surface-variant" style={{ gridTemplateColumns: `repeat(${history.length}, minmax(0, 1fr))` }}>
        {history.map((h, i) => (
          <span key={h.month} className={i === history.length - 1 ? 'font-bold text-primary' : ''}>
            Tháng {Number(h.month.slice(5))}
            <br />({fmtPoints(h.balance)} điểm)
          </span>
        ))}
      </div>
    </div>
  )
}

function TxTable({ result, loadingKey }: { result: ListResult<PointTransactionAdmin> | null; loadingKey: string }) {
  if (!result || result.key !== loadingKey) {
    return (
      <div role="status" aria-label="Đang tải nhật ký điểm" className="space-y-2">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded-lg bg-surface-container" />
        ))}
      </div>
    )
  }
  if (result.error) return <p role="alert" className="animate-slide-down rounded-lg bg-error-container px-3 py-2 text-body-sm text-on-error-container">{result.error}</p>
  if (!result.items.length) return <Empty icon="history" title="Chưa có giao dịch điểm" text="Các lần tích, đổi, điều chỉnh điểm sẽ hiển thị tại đây." />
  return (
    <div className="relative overflow-x-auto rounded-xl ring-1 ring-surface-container">
      <table className="w-full min-w-[640px] border-collapse text-left">
        <thead>
          <tr className="bg-surface-container-low text-label-badge tracking-wider text-on-surface-variant uppercase">
            <th className="px-4 py-3">Loại GD</th>
            <th className="px-4 py-3">Điểm GD</th>
            <th className="px-4 py-3">Biến động số dư</th>
            <th className="px-4 py-3">Mục đích &amp; chi tiết nghiệp vụ</th>
            <th className="px-4 py-3 text-right">Thời gian</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-surface-container">
          {result.items.map((t) => (
            <tr key={t.id} className="align-top">
              <td className="px-4 py-3">
                <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-caption font-semibold whitespace-nowrap ${TX_BADGE[t.type] ?? 'bg-surface-container-high'}`}>
                  <Icon name={txMeta(t.type).icon} size={13} />
                  {t.type}
                </span>
              </td>
              <td className={`px-4 py-3 text-body-semibold whitespace-nowrap ${t.points >= 0 ? 'text-[#047857]' : 'text-error'}`}>
                {t.points >= 0 ? '+' : '−'}
                {fmtPoints(Math.abs(t.points))} điểm
              </td>
              <td className="px-4 py-3 font-mono text-caption whitespace-nowrap text-on-surface-variant">
                {fmtPoints(t.balanceBefore)} ➔ <strong className="text-on-surface">{fmtPoints(t.balanceAfter)}</strong>
              </td>
              <td className="px-4 py-3 text-body-sm text-on-surface">
                {t.description || txMeta(t.type).label}
                <div className="text-caption text-on-surface-variant">
                  {t.transactionCode}
                  {t.performedByName && <> • Thao tác bởi: <Who id={t.performedById} name={t.performedByName} /></>}
                </div>
              </td>
              <td className="px-4 py-3 text-right text-caption whitespace-nowrap text-on-surface-variant">{fmtDateTime(t.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ListState<T>({ result, k, empty, children }: { result: ListResult<T> | null; k: string; empty: string; children: ReactNode }) {
  if (!result || result.key !== k) return <div role="status" aria-label="Đang tải" className="h-20 animate-pulse rounded-xl bg-surface-container" />
  if (result.error) return <p role="alert" className="animate-slide-down rounded-lg bg-error-container px-3 py-2 text-body-sm text-on-error-container">{result.error}</p>
  if (!result.items.length) return <p className="rounded-xl bg-surface-container-low/60 py-6 text-center text-body-sm text-on-surface-variant">{empty}</p>
  return <>{children}</>
}

function Empty({ icon, title, text }: { icon: string; title: string; text: string }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-xl bg-surface-container-low/60 py-10 text-center">
      <Icon name={icon} size={36} className="text-outline" />
      <span className="text-body-semibold text-on-surface">{title}</span>
      <span className="max-w-sm text-caption text-on-surface-variant">{text}</span>
    </div>
  )
}

function Pager({ meta, page, onPage, unit }: { meta: PageMeta; page: number; onPage: (p: number) => void; unit: string }) {
  const pages = Math.max(1, Math.ceil(meta.total / meta.limit))
  const from = meta.total ? (page - 1) * meta.limit + 1 : 0
  const to = Math.min(page * meta.limit, meta.total)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-on-surface-variant">
      <span>
        Hiển thị {from} - {to} trên tổng số {fmtPoints(meta.total)} {unit}
      </span>
      {pages > 1 && (
        <nav aria-label={`Phân trang ${unit}`} className="flex items-center gap-1">
          <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className="cursor-pointer rounded bg-surface-container-low px-2.5 py-1 disabled:cursor-not-allowed disabled:opacity-40">
            Trước
          </button>
          {Array.from({ length: Math.min(pages, 5) }, (_, i) => {
            const p = Math.min(Math.max(1, page - 2), Math.max(1, pages - 4)) + i
            return (
              <button
                key={p}
                type="button"
                aria-current={p === page ? 'page' : undefined}
                onClick={() => onPage(p)}
                className={`cursor-pointer rounded px-2.5 py-1 ${p === page ? 'bg-primary-container text-on-primary' : 'bg-surface-container-low'}`}
              >
                {p}
              </button>
            )
          })}
          <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className="cursor-pointer rounded bg-surface-container-low px-2.5 py-1 disabled:cursor-not-allowed disabled:opacity-40">
            Sau
          </button>
        </nav>
      )}
    </div>
  )
}
