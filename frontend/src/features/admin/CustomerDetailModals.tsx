import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { tableNote } from '../../api/vouchers'
import {
  adjustPoints,
  assignVoucher,
  getCustomer,
  listCustomers,
  listVoucherTemplates,
  mergeCustomers,
  resetCustomerPassword,
  setPointsLock,
  updateCustomer,
} from '../../api/customers'
import type {
  AdjustPointsResult,
  AdjustReasonType,
  Customer,
  CustomerDetail,
  CustomerListItem,
  FavoriteGame,
  UpdateCustomerRequest,
  VoucherTemplateOption,
} from '../../api/customers'
import { Icon } from '../../components/Icon'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'
import { isVnPhone } from '../../utils/validators'
import { fmtPoints, tierLabel } from '../customer/format'

// Các hộp thoại của màn M20 (Stitch "Chi Tiết Khách Hàng" c2c335b6…): sửa hồ sơ (UC-13), điều chỉnh điểm (UC-30),
// gộp hồ sơ (UC-61), tặng voucher (UC-76), khoá / mở khoá tích điểm, mở tài khoản / đặt lại mật khẩu tại quầy (UC-60).

const fmtPhone = (p: string) => (/^\d{10}$/.test(p) ? `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}` : p)
const todayKey = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
// ---------------- UC-13: sửa hồ sơ ----------------

const GAMES: { value: FavoriteGame; label: string }[] = [
  { value: 'POCKET', label: 'Pocket (Lỗ 9 bóng / 10 bóng)' },
  { value: 'CARAM', label: 'Carom (3 Băng / Libre)' },
  { value: 'BOTH', label: 'Cả hai môn' },
]

export function EditCustomerModal({
  customer,
  canEditPhone,
  onClose,
  onSaved,
}: {
  customer: CustomerDetail
  canEditPhone: boolean
  onClose: () => void
  onSaved: (changed: string[]) => void
}) {
  const [v, setV] = useState({
    fullName: customer.fullName,
    phone: customer.phone ?? '',
    birthday: customer.birthday ?? '',
    favoriteGame: (customer.favoriteGame ?? '') as FavoriteGame | '',
    note: customer.note,
  })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const set = (k: keyof typeof v, val: string) => {
    setV((x) => ({ ...x, [k]: val }))
    setErrors((e) => ({ ...e, [k]: '' }))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const errs: Record<string, string> = {}
    const name = v.fullName.trim()
    if (name.length < 2 || name.length > 100) errs.fullName = 'Họ tên từ 2 đến 100 ký tự'
    if (canEditPhone && !isVnPhone(v.phone.trim())) errs.phone = 'Số điện thoại không hợp lệ'
    if (v.birthday && v.birthday > todayKey()) errs.birthday = 'Ngày sinh không được ở tương lai'
    if (v.note.length > 500) errs.note = 'Ghi chú tối đa 500 ký tự'
    setErrors(errs)
    setBanner(null)
    if (Object.values(errs).some(Boolean)) return
    // Chỉ gửi trường đã đổi
    const body: UpdateCustomerRequest = {}
    if (name !== customer.fullName) body.fullName = name
    if (canEditPhone && v.phone.trim() !== customer.phone) body.phone = v.phone.trim()
    if ((v.birthday || null) !== customer.birthday) body.birthday = v.birthday || null
    if ((v.favoriteGame || null) !== customer.favoriteGame) body.favoriteGame = v.favoriteGame || null
    if (v.note.trim() !== customer.note) body.note = v.note.trim()
    if (!Object.keys(body).length) {
      onClose()
      return
    }
    setSaving(true)
    try {
      const { changed } = await updateCustomer(customer.id, body)
      onSaved(changed)
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'VALIDATION_ERROR' || err.code === 'DUPLICATE') && err.details.length) {
        const fe: Record<string, string> = {}
        for (const d of err.details) fe[String(d.field ?? '').replace(/^body\./, '')] = String(d.message)
        if (err.code === 'DUPLICATE') fe.phone = 'Số điện thoại đã thuộc hồ sơ khác'
        setErrors(fe)
      } else {
        setBanner(genericError(err))
      }
    } finally {
      setSaving(false)
    }
  }

  const aria = (k: string) => ({ 'aria-invalid': Boolean(errors[k]), 'aria-describedby': errors[k] ? `ed-${k}-err` : undefined })
  return (
    <Modal
      title="Sửa hồ sơ khách hàng"
      subtitle={`Cập nhật thông tin hành chính: #${customer.customerCode}`}
      icon="edit"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={saving} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary-container px-5 py-2 text-body-sm font-medium text-on-primary shadow-md disabled:opacity-60">
            <Icon name="save" size={18} />
            {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="ed-fullName" className="mb-1.5 block text-body-sm font-medium text-on-surface">
            Họ và tên <span className="text-error">*</span>
          </label>
          <input id="ed-fullName" value={v.fullName} maxLength={100} onChange={(e) => set('fullName', e.target.value)} className={inputCls(Boolean(errors.fullName))} {...aria('fullName')} />
          <FieldError id="ed-fullName-err" msg={errors.fullName} />
        </div>
        <div>
          <label htmlFor="ed-phone" className="mb-1.5 block text-body-sm font-medium text-on-surface">
            Số điện thoại {canEditPhone && <span className="text-error">*</span>}
          </label>
          <input
            id="ed-phone"
            type="tel"
            value={canEditPhone ? v.phone : (customer.phone ?? '')}
            disabled={!canEditPhone}
            title={canEditPhone ? undefined : 'Chỉ Boss được sửa số điện thoại'}
            onChange={(e) => set('phone', e.target.value)}
            className={`${inputCls(Boolean(errors.phone))} disabled:cursor-not-allowed disabled:opacity-60`}
            {...aria('phone')}
          />
          <FieldError id="ed-phone-err" msg={errors.phone} />
        </div>
        <div>
          <label htmlFor="ed-birthday" className="mb-1.5 block text-body-sm font-medium text-on-surface">
            Ngày sinh
          </label>
          <input id="ed-birthday" type="date" max={todayKey()} value={v.birthday} onChange={(e) => set('birthday', e.target.value)} className={inputCls(Boolean(errors.birthday))} {...aria('birthday')} />
          <FieldError id="ed-birthday-err" msg={errors.birthday} />
        </div>
        <div>
          <label htmlFor="ed-favoriteGame" className="mb-1.5 block text-body-sm font-medium text-on-surface">
            Sở thích bộ môn bida
          </label>
          <select id="ed-favoriteGame" value={v.favoriteGame} onChange={(e) => set('favoriteGame', e.target.value)} className={inputCls()}>
            <option value="">Chưa chọn</option>
            {GAMES.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="ed-note" className="mb-1.5 block text-body-sm font-medium text-on-surface">
          Ghi chú
        </label>
        <textarea id="ed-note" rows={3} maxLength={500} value={v.note} onChange={(e) => set('note', e.target.value)} className={inputCls(Boolean(errors.note))} {...aria('note')} />
        <FieldError id="ed-note-err" msg={errors.note} />
      </div>
      <p className="flex items-center gap-1 text-caption text-on-surface-variant">
        <Icon name="info" size={14} />
        Điểm thưởng và tổng chi tiêu không sửa ở đây – dùng "Điều chỉnh điểm" (có lý do, ghi sổ).
      </p>
    </Modal>
  )
}

// ---------------- UC-30: điều chỉnh điểm ----------------

const REASONS: { value: AdjustReasonType; label: string }[] = [
  { value: 'INCIDENT', label: 'Bù sự cố' },
  { value: 'PROMOTION', label: 'Khuyến mãi' },
  { value: 'CORRECTION', label: 'Sửa sai' },
  { value: 'RECONCILIATION', label: 'Đối soát' },
  { value: 'OTHER', label: 'Khác' },
]

export function AdjustPointsModal({
  customer,
  isBoss,
  onClose,
  onDone,
}: {
  customer: CustomerDetail
  isBoss: boolean
  onClose: () => void
  onDone: (r: AdjustPointsResult) => void
}) {
  const [direction, setDirection] = useState<'PLUS' | 'MINUS'>('PLUS')
  const [pointsText, setPointsText] = useState('')
  const [reasonType, setReasonType] = useState<AdjustReasonType>('INCIDENT')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<{ points?: string; reason?: string }>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Cùng 1 lần thao tác giữ nguyên Idempotency-Key khi gửi lại sau lỗi mạng; đổi nội dung → key mới
  const keyRef = useRef<string | null>(null)
  const resetKey = () => (keyRef.current = null)

  const points = /^\d+$/.test(pointsText) ? Number(pointsText) : NaN
  const valid = Number.isInteger(points) && points > 0
  const signed = valid ? (direction === 'PLUS' ? points : -points) : 0
  const after = customer.pointBalance + signed

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const errs: typeof errors = {}
    if (!valid) errs.points = 'Nhập số điểm nguyên lớn hơn 0'
    else if (points > 1_000_000) errs.points = 'Số điểm tối đa 1.000.000'
    else if (direction === 'MINUS' && points > customer.pointBalance) errs.points = `Vượt quá số dư hiện tại (${fmtPoints(customer.pointBalance)} điểm)`
    if (reason.trim().length < 5) errs.reason = 'Nhập lý do điều chỉnh (tối thiểu 5 ký tự)'
    setErrors(errs)
    setBanner(null)
    if (errs.points || errs.reason) return
    keyRef.current ??= crypto.randomUUID()
    setSaving(true)
    try {
      const result = await adjustPoints(customer.id, { direction, points, reasonType, reason: reason.trim() }, keyRef.current)
      onDone(result)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INSUFFICIENT_POINTS') {
        const bal = Number(err.details[0]?.pointBalance ?? customer.pointBalance)
        setErrors({ points: `Vượt quá số dư hiện tại (${fmtPoints(bal)} điểm)` })
        resetKey()
      } else if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
        const fe: typeof errors = {}
        for (const d of err.details) {
          const f = String(d.field ?? '').replace(/^body\./, '')
          if (f === 'points' || f === 'reason') fe[f] = String(d.message)
        }
        setErrors(fe)
        resetKey()
      } else {
        setBanner(genericError(err, 'Bạn chưa được cấp quyền điều chỉnh điểm (point.adjust). Liên hệ Boss.'))
        if (!(err instanceof ApiError && err.code === 'NETWORK_ERROR')) resetKey()
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Điều chỉnh điểm thưởng"
      subtitle={`Tác vụ can thiệp số dư hội viên: #${customer.customerCode}`}
      icon="bolt"
      iconCls="bg-gradient-to-br from-primary-container to-[#5a2010] text-secondary-container"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          {isBoss ? (
            <button type="submit" disabled={saving} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-gradient-to-r from-primary-container to-[#5a2010] px-5 py-2 text-body-sm font-medium text-white shadow-md disabled:opacity-60">
              <Icon name="bolt" size={18} />
              {saving ? 'Đang áp dụng...' : 'Áp dụng ngay không cần duyệt'}
            </button>
          ) : (
            <button type="submit" disabled={saving} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary-container px-5 py-2 text-body-sm font-medium text-white shadow-md disabled:opacity-60">
              <Icon name="send" size={18} />
              {saving ? 'Đang gửi...' : 'Gửi yêu cầu duyệt lên Boss'}
            </button>
          )}
        </>
      }
    >
      <Banner msg={banner} />
      <div role="radiogroup" aria-label="Loại điều chỉnh" className="flex items-center rounded-xl bg-surface-container-low p-1 text-body-sm font-medium">
        {(
          [
            ['PLUS', 'add_circle', '+ Cộng điểm thưởng'],
            ['MINUS', 'remove_circle', '− Trừ điểm (Khấu trừ)'],
          ] as const
        ).map(([d, icon, label]) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={direction === d}
            onClick={() => {
              setDirection(d)
              setErrors({})
              resetKey()
            }}
            className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 transition-all ${
              direction === d ? (d === 'PLUS' ? 'bg-primary-container font-bold text-white shadow-sm' : 'bg-error font-bold text-white shadow-sm') : 'text-on-surface-variant hover:text-on-surface'
            }`}
          >
            <Icon name={icon} size={18} />
            {label}
          </button>
        ))}
      </div>
      <div className="space-y-4">
        <div>
          <label htmlFor="adj-points" className="mb-1.5 block text-body-sm font-medium text-on-surface">
            Số điểm điều chỉnh <span className="text-error">*</span>
          </label>
          <div className="relative">
            <input
              id="adj-points"
              inputMode="numeric"
              value={pointsText}
              onChange={(e) => {
                setPointsText(e.target.value.replace(/\D/g, ''))
                setErrors((x) => ({ ...x, points: undefined }))
                resetKey()
              }}
              placeholder="0"
              aria-invalid={Boolean(errors.points)}
              aria-describedby={errors.points ? 'adj-points-err' : undefined}
              className={`${inputCls(Boolean(errors.points))} text-headline-sm font-bold`}
            />
            <span className="absolute top-1/2 right-3.5 -translate-y-1/2 text-body-sm font-medium text-on-surface-variant">Điểm</span>
          </div>
          <FieldError id="adj-points-err" msg={errors.points} />
        </div>
        <div>
          <label htmlFor="adj-reasonType" className="mb-1.5 block text-body-sm font-medium text-on-surface">
            Loại lý do <span className="text-error">*</span>
          </label>
          <select
            id="adj-reasonType"
            value={reasonType}
            onChange={(e) => {
              setReasonType(e.target.value as AdjustReasonType)
              resetKey()
            }}
            className={inputCls()}
          >
            {REASONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="adj-reason" className="mb-1.5 block text-body-sm font-medium text-on-surface">
            Lý do điều chỉnh (Bắt buộc theo chuẩn kiểm toán) <span className="text-error">*</span>
          </label>
          <textarea
            id="adj-reason"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value)
              setErrors((x) => ({ ...x, reason: undefined }))
              resetKey()
            }}
            placeholder="VD: Bù điểm do lỗi kết nối quét QR ca tối 10/05"
            aria-invalid={Boolean(errors.reason)}
            aria-describedby={errors.reason ? 'adj-reason-err' : undefined}
            className={inputCls(Boolean(errors.reason))}
          />
          <FieldError id="adj-reason-err" msg={errors.reason} />
        </div>
      </div>
      <div data-testid="adjust-preview" className="flex items-center justify-between rounded-xl bg-surface-container-low p-3.5 text-body-sm">
        <div>
          <span className="text-on-surface-variant">Hiện tại: </span>
          <span className="font-semibold text-on-surface">{fmtPoints(customer.pointBalance)} điểm</span>
        </div>
        <Icon name="arrow_forward" size={18} className="text-primary" />
        <div>
          <span className="text-on-surface-variant">Sau điều chỉnh: </span>
          <span className={`font-bold ${after < 0 ? 'text-error' : 'text-primary'}`}>
            {after < 0 ? '−' : ''}
            {fmtPoints(Math.abs(after))} điểm ({signed >= 0 ? '+' : '−'}
            {fmtPoints(Math.abs(signed))})
          </span>
        </div>
      </div>
      <div className="flex items-center gap-2 rounded-xl bg-surface-container p-3 text-body-sm">
        <Icon name="admin_panel_settings" size={20} className="text-primary" />
        <span className="text-on-surface">
          {isBoss ? (
            <>
              Quyền <strong>Boss</strong>: số dư thay đổi ngay, ghi giao dịch ADJUSTMENT và nhật ký kiểm toán.
            </>
          ) : (
            <>
              Quyền <strong>nhân viên</strong>: yêu cầu được gửi lên Boss duyệt, số dư chưa thay đổi.
            </>
          )}
        </span>
      </div>
    </Modal>
  )
}

// ---------------- UC-61: gộp hồ sơ ----------------

const MERGE_REASONS: Record<string, string> = {
  SECONDARY_NOT_ACTIVE: 'Hồ sơ phụ đã gộp hoặc đã ẩn danh.',
  PRIMARY_NOT_ACTIVE: 'Hồ sơ chính không còn hoạt động.',
  PENDING_ACTIVITY: 'Hồ sơ phụ còn quà chờ nhận hoặc voucher đang giữ cho hóa đơn, cần xử lý xong trước khi gộp.',
  BOTH_HAVE_ACCOUNTS: 'Cả hai hồ sơ đều có tài khoản đăng nhập – hệ thống chưa hỗ trợ gộp trường hợp này.',
}

export function MergeCustomerModal({
  customer,
  onClose,
  onMerged,
}: {
  customer: CustomerDetail
  onClose: () => void
  onMerged: (pointBalance: number, secondaryCode: string) => void
}) {
  const [search, setSearch] = useState('')
  const [results, setResults] = useState<CustomerListItem[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [secondary, setSecondary] = useState<CustomerDetail | null>(null)
  const [reason, setReason] = useState('')
  const [confirm, setConfirm] = useState('')
  const [banner, setBanner] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const keyRef = useRef<string | null>(null)

  // Tìm hồ sơ phụ (debounce 300ms)
  useEffect(() => {
    const q = search.trim()
    if (q.length < 2) return
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      setSearching(true)
      listCustomers({ q, tab: 'all', limit: 20 }, ctrl.signal)
        .then(({ items }) => setResults(items.filter((c) => c.id !== customer.id)))
        .catch(() => !ctrl.signal.aborted && setResults([]))
        .finally(() => !ctrl.signal.aborted && setSearching(false))
    }, 300)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [search, customer.id])

  async function pick(c: CustomerListItem) {
    setBanner(null)
    keyRef.current = null
    try {
      setSecondary(await getCustomer(c.id))
    } catch (err) {
      setBanner(genericError(err))
    }
  }

  const confirmOk = confirm.trim().toUpperCase() === customer.customerCode
  const canSubmit = Boolean(secondary) && confirmOk && reason.trim().length >= 5 && !saving

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!secondary || !canSubmit) return
    keyRef.current ??= crypto.randomUUID()
    setSaving(true)
    setBanner(null)
    try {
      const res = await mergeCustomers({ primaryId: customer.id, secondaryId: secondary.id, reason: reason.trim(), confirmCode: confirm.trim() }, keyRef.current)
      onMerged(res.primary.pointBalance, secondary.customerCode)
    } catch (err) {
      const r = err instanceof ApiError ? String(err.details[0]?.reason ?? '') : ''
      setBanner(MERGE_REASONS[r] ?? genericError(err, 'Chỉ Boss được gộp hồ sơ.'))
      if (!(err instanceof ApiError && err.code === 'NETWORK_ERROR')) keyRef.current = null
    } finally {
      setSaving(false)
    }
  }

  const live = (c: CustomerListItem) => c.status === 'ACTIVE' || c.status === 'LOCKED'
  return (
    <Modal
      wide
      title="Gộp hồ sơ khách hàng trùng lặp"
      subtitle="UC-61 • Hợp nhất điểm, voucher và lịch sử đổi quà"
      icon="merge_type"
      iconCls="bg-purple-100 text-[#6d28d9]"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={!canSubmit} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-error px-5 py-2 text-body-sm font-medium text-on-error shadow-md disabled:cursor-not-allowed disabled:opacity-50">
            <Icon name="merge_type" size={18} />
            {saving ? 'Đang gộp...' : 'Xác nhận gộp vĩnh viễn'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <div>
        <label htmlFor="mg-search" className="mb-1.5 block text-body-sm font-medium text-on-surface">
          Hồ sơ phụ cần gộp (Sẽ bị vô hiệu hóa sau khi gộp)
        </label>
        <div className="relative">
          <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-outline" />
          <input
            id="mg-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm theo SĐT, tên hoặc mã khách hàng..."
            className="w-full rounded-lg bg-surface-container-low py-2.5 pr-4 pl-9 text-body-sm text-on-surface ring-1 ring-surface-container-highest focus:outline-none"
          />
        </div>
        {search.trim().length >= 2 && !secondary && (
          <ul aria-label="Kết quả tìm hồ sơ phụ" className="mt-2 max-h-48 divide-y divide-surface-container overflow-y-auto rounded-lg ring-1 ring-surface-container">
            {searching && <li className="px-3 py-2 text-caption text-on-surface-variant">Đang tìm...</li>}
            {!searching && results?.length === 0 && <li className="px-3 py-2 text-caption text-on-surface-variant">Không tìm thấy hồ sơ phù hợp.</li>}
            {!searching &&
              results?.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    disabled={!live(c)}
                    onClick={() => pick(c)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-body-sm hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>
                      <strong>{c.customerCode}</strong> – {c.fullName}
                    </span>
                    <span className="text-caption text-on-surface-variant">{live(c) ? `${fmtPoints(c.pointBalance)} điểm` : c.status === 'MERGED' ? 'Đã gộp' : 'Đã ẩn danh'}</span>
                  </button>
                </li>
              ))}
          </ul>
        )}
      </div>

      {secondary && (
        <>
          <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-11">
            <div className="space-y-2 rounded-xl border-l-4 border-error bg-red-50/50 p-4 md:col-span-5">
              <div className="flex items-center justify-between">
                <span className="text-label-badge font-bold tracking-wider text-error uppercase">Hồ sơ phụ (Bị đóng)</span>
                <span className="text-caption text-outline">#{secondary.customerCode}</span>
              </div>
              <div className="text-body-semibold text-on-surface">{secondary.fullName}</div>
              <div className="space-y-0.5 text-caption text-on-surface-variant">
                <div>SĐT: {secondary.phone ? fmtPhone(secondary.phone) : '—'}</div>
                <div>Hạng: {tierLabel(secondary.customerTier)}</div>
                <div>
                  Số dư: <strong className="text-error">{fmtPoints(secondary.pointBalance)} điểm</strong>
                </div>
                <div>
                  Lịch sử: {secondary.stats.voucherCount} voucher • {secondary.stats.redemptionCount} lượt đổi quà
                </div>
              </div>
              <button type="button" onClick={() => setSecondary(null)} className="cursor-pointer text-caption font-medium text-primary hover:underline">
                Chọn hồ sơ khác
              </button>
            </div>
            <div className="flex justify-center py-2 md:col-span-1 md:py-0">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container text-primary shadow-sm">
                <Icon name="arrow_forward" size={20} />
              </div>
            </div>
            <div className="space-y-2 rounded-xl border-l-4 border-primary bg-green-50/50 p-4 md:col-span-5">
              <div className="flex items-center justify-between">
                <span className="text-label-badge font-bold tracking-wider text-primary uppercase">Hồ sơ chính (Giữ lại)</span>
                <span className="text-caption text-outline">#{customer.customerCode}</span>
              </div>
              <div className="text-body-semibold text-on-surface">{customer.fullName}</div>
              <div className="space-y-0.5 text-caption text-on-surface-variant">
                <div>SĐT: {customer.phone ? fmtPhone(customer.phone) : '—'}</div>
                <div>Hạng: {tierLabel(customer.customerTier)}</div>
                <div>
                  Số dư hiện tại: <strong>{fmtPoints(customer.pointBalance)} điểm</strong>
                </div>
                <div data-testid="merge-after">
                  Sau gộp: <strong className="text-[#059669]">{fmtPoints(customer.pointBalance + secondary.pointBalance)} điểm</strong> (+{fmtPoints(secondary.pointBalance)})
                </div>
              </div>
            </div>
          </div>
          <div className="space-y-1 rounded-xl bg-surface-container-low p-3.5 text-body-sm">
            <div className="flex items-center gap-1.5 font-medium text-on-surface">
              <Icon name="inventory_2" size={18} className="text-primary" />
              Tổng hợp tài sản chuyển giao vào #{customer.customerCode}:
            </div>
            <p className="text-caption text-on-surface-variant">
              • Điểm tích lũy: <strong>+{fmtPoints(secondary.pointBalance)} điểm</strong> (ghi nhận nghiệp vụ MERGE_IN)
              <br />• Voucher: <strong>+{secondary.stats.voucherCount}</strong> • Lượt đổi quà: <strong>+{secondary.stats.redemptionCount}</strong>
              <br />• Tổng chi tiêu và lượt ghé được cộng dồn; lịch sử điểm cũ vẫn lưu ở hồ sơ phụ để truy vết.
            </p>
          </div>
          <div>
            <label htmlFor="mg-reason" className="mb-1.5 block text-body-sm font-medium text-on-surface">
              Lý do gộp <span className="text-error">*</span>
            </label>
            <input id="mg-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="VD: Khách đổi số điện thoại" className={inputCls()} />
          </div>
          <div className="space-y-2 border-t border-surface-container pt-1">
            <label htmlFor="mg-confirm" className="block text-body-sm font-medium text-error">
              Xác nhận bảo mật: Nhập chính xác mã hồ sơ chính (<strong className="font-mono">{customer.customerCode}</strong>) để xác nhận gộp:
            </label>
            <input id="mg-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" className={`${inputCls()} font-mono uppercase`} />
          </div>
        </>
      )}
    </Modal>
  )
}

// ---------------- UC-76: tặng voucher ----------------

const discountText = (t: VoucherTemplateOption) =>
  t.discountType === 'PERCENT'
    ? `Giảm ${t.discountValue}%${t.maxDiscountAmount ? ` (tối đa ${fmtPoints(t.maxDiscountAmount)}đ)` : ''}`
    : `Giảm ${fmtPoints(t.discountValue)}đ`

export function AssignVoucherModal({ customer, onClose, onAssigned }: { customer: CustomerDetail; onClose: () => void; onAssigned: (code: string, name: string) => void }) {
  const [templates, setTemplates] = useState<VoucherTemplateOption[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [picked, setPicked] = useState('')
  const [banner, setBanner] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const keyRef = useRef<string | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    listVoucherTemplates(ctrl.signal)
      .then(setTemplates)
      .catch((err) => !ctrl.signal.aborted && setLoadError(genericError(err)))
    return () => ctrl.abort()
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!picked || saving) return
    keyRef.current ??= crypto.randomUUID()
    setSaving(true)
    setBanner(null)
    try {
      const v = await assignVoucher(customer.id, picked, keyRef.current)
      onAssigned(v.voucherCode, v.voucher?.name ?? '')
    } catch (err) {
      setBanner(
        err instanceof ApiError && err.code === 'DUPLICATE'
          ? 'Khách đang có voucher này chưa sử dụng, không tặng trùng.'
          : err instanceof ApiError && err.code === 'INVALID_STATE'
            ? 'Chỉ tặng voucher cho hồ sơ đang hoạt động.'
            : genericError(err),
      )
      if (!(err instanceof ApiError && err.code === 'NETWORK_ERROR')) keyRef.current = null
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Tặng voucher cho khách"
      subtitle={`Gán voucher thủ công vào ví: #${customer.customerCode}`}
      icon="redeem"
      iconCls="bg-secondary-fixed text-on-secondary-fixed"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={!picked || saving} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary-container px-5 py-2 text-body-sm font-medium text-on-primary shadow-md disabled:cursor-not-allowed disabled:opacity-50">
            <Icon name="redeem" size={18} />
            {saving ? 'Đang tặng...' : 'Tặng voucher'}
          </button>
        </>
      }
    >
      <Banner msg={banner ?? loadError} />
      {!templates && !loadError && <p className="text-body-sm text-on-surface-variant">Đang tải danh sách voucher...</p>}
      {templates?.length === 0 && <p className="text-body-sm text-on-surface-variant">Chưa có mẫu voucher nào đang hoạt động.</p>}
      {templates && templates.length > 0 && (
        <div role="radiogroup" aria-label="Chọn mẫu voucher" className="max-h-72 space-y-2 overflow-y-auto">
          {templates.map((t) => (
            <label
              key={t.id}
              className={`flex cursor-pointer items-start gap-3 rounded-xl p-3 ring-1 ${picked === t.id ? 'bg-primary-fixed/30 ring-primary' : 'ring-surface-container-highest hover:bg-surface-container-low'}`}
            >
              <input type="radio" name="voucher" value={t.id} checked={picked === t.id} onChange={() => setPicked(t.id)} className="mt-1" />
              <span>
                <span className="block text-body-sm font-semibold text-on-surface">{t.name}</span>
                <span className="block text-caption text-on-surface-variant">
                  {discountText(t)} • Hạn dùng {t.validDurationDays} ngày kể từ khi tặng
                  {t.minInvoiceAmount > 0 && ` • Hóa đơn từ ${fmtPoints(t.minInvoiceAmount)}đ`}
                  {t.applicableAreas && ` • ${tableNote({ applicableAreas: t.applicableAreas, tableTypes: t.tableTypes })}`}
                </span>
              </span>
            </label>
          ))}
        </div>
      )}
    </Modal>
  )
}

// ---------------- Khoá / mở khoá tích điểm ----------------

export function PointsLockModal({ customer, onClose, onDone }: { customer: CustomerDetail; onClose: () => void; onDone: (locked: boolean) => void }) {
  const locking = !customer.pointsLock.locked
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    if (locking && reason.trim().length < 5) {
      setError('Nhập lý do khoá (tối thiểu 5 ký tự)')
      return
    }
    setSaving(true)
    setBanner(null)
    try {
      const r = await setPointsLock(customer.id, locking ? { locked: true, reason: reason.trim() } : { locked: false })
      onDone(r.locked)
    } catch (err) {
      setBanner(genericError(err, 'Chỉ Boss được khoá tích điểm.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={locking ? 'Khóa tích điểm tài khoản' : 'Mở khóa tích điểm'}
      subtitle={`Hồ sơ #${customer.customerCode}`}
      icon={locking ? 'lock' : 'lock_open'}
      iconCls={locking ? 'bg-error-container text-on-error-container' : 'bg-primary-fixed text-primary'}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button
            type="submit"
            disabled={saving}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-5 py-2 text-body-sm font-medium shadow-md disabled:opacity-60 ${locking ? 'bg-error text-on-error' : 'bg-primary-container text-on-primary'}`}
          >
            <Icon name={locking ? 'lock' : 'lock_open'} size={18} />
            {saving ? 'Đang lưu...' : locking ? 'Xác nhận khóa' : 'Xác nhận mở khóa'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <p className="text-body-sm text-on-surface-variant">
        {locking
          ? 'Trong thời gian khóa, hóa đơn thanh toán của khách sẽ không được cộng điểm. Khách vẫn dùng được điểm và voucher hiện có.'
          : `Đang khóa với lý do: "${customer.pointsLock.reason}". Mở khóa để khách tích điểm lại bình thường.`}
      </p>
      {locking && (
        <div>
          <label htmlFor="lock-reason" className="mb-1.5 block text-body-sm font-medium text-on-surface">
            Lý do khóa <span className="text-error">*</span>
          </label>
          <textarea
            id="lock-reason"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value)
              setError(null)
            }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'lock-reason-err' : undefined}
            className={inputCls(Boolean(error))}
          />
          <FieldError id="lock-reason-err" msg={error ?? undefined} />
        </div>
      )}
    </Modal>
  )
}

// ---------------- UC-60: mở tài khoản đăng nhập bằng SĐT cho khách không có Gmail / đặt lại mật khẩu ----------------

// Xác nhận → mật khẩu về mặc định, khách đăng nhập bằng SĐT rồi đặt mật khẩu mới.
// Số đã có tài khoản khách → hỏi khách rồi gắn thẻ vào tài khoản đó hoặc tạo mới.
export function CustomerLoginDialog({
  customer,
  onChanged,
  onClose,
}: {
  customer: Pick<Customer, 'id' | 'fullName' | 'customerCode' | 'phone' | 'hasAccount'>
  onChanged?: (c: Customer) => void
  onClose: () => void
}) {
  const [resetting] = useState(customer.hasAccount)
  const [banner, setBanner] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [other, setOther] = useState<{ email: string | null } | null>(null) // tài khoản khách đã có của số này
  const [result, setResult] = useState<{ tempPassword: string | null } | null>(null)
  const phone = fmtPhone(customer.phone ?? '')

  async function run(linkAccount?: boolean) {
    if (saving) return
    setSaving(true)
    setBanner(null)
    try {
      const r = await resetCustomerPassword(customer.id, linkAccount === undefined ? {} : { linkAccount })
      setResult(r)
      onChanged?.(r.customer)
    } catch (err) {
      const d = err instanceof ApiError ? err.details[0] : undefined
      if (d?.reason === 'PHONE_HAS_ACCOUNT') setOther({ email: (d.maskedEmail as string | null) ?? null })
      else setBanner(genericError(err))
    } finally {
      setSaving(false)
    }
  }

  const primaryBtn = 'cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:opacity-60'
  return (
    <Modal
      title={resetting ? 'Đặt lại mật khẩu' : 'Mở tài khoản đăng nhập'}
      subtitle={`${customer.fullName} · #${customer.customerCode}`}
      icon="key"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        if (result) onClose()
        else void run(other ? true : undefined)
      }}
      footer={
        result ? (
          <button type="submit" className={primaryBtn}>
            Xong
          </button>
        ) : (
          <>
            <CancelBtn onClose={onClose} />
            {other?.email && (
              <button type="button" disabled={saving} onClick={() => void run(false)} className="cursor-pointer rounded-lg bg-surface-container px-4 py-2 text-body-sm font-medium text-on-surface hover:bg-surface-container-high disabled:opacity-60">
                Không phải, tạo mới
              </button>
            )}
            <button type="submit" disabled={saving} className={primaryBtn}>
              {saving ? 'Đang xử lý…' : other ? 'Đúng, dùng tài khoản đó' : resetting ? 'Đặt lại mật khẩu' : 'Mở tài khoản'}
            </button>
          </>
        )
      }
    >
      <Banner msg={banner} />
      {result?.tempPassword ? (
        <CustomerLoginInfo phone={phone} password={result.tempPassword} />
      ) : result ? (
        <p role="status" className="text-body-sm text-on-surface">
          Đã gắn thẻ hội viên này vào tài khoản sẵn có của khách. Khách đăng nhập như bình thường.
        </p>
      ) : other ? (
        <p role="status" className="text-body-sm text-on-surface">
          Số {phone} đã có tài khoản khách hàng{other.email ? <> dùng email <strong>{other.email}</strong></> : ' đăng nhập bằng số điện thoại này'}. Hỏi khách xem đó có phải tài khoản của họ không.
        </p>
      ) : (
        <p className="text-body-sm text-on-surface-variant">
          {resetting
            ? 'Mật khẩu của khách sẽ về mặc định, các máy đang đăng nhập bị đăng xuất. Lần đăng nhập tới khách phải đặt mật khẩu mới.'
            : `Dành cho khách không có Gmail. Khách đăng nhập bằng số ${phone} và mật khẩu mặc định, rồi tự đặt mật khẩu mới.`}
        </p>
      )}
    </Modal>
  )
}

// Thông tin thu ngân đọc cho khách (dùng ở hộp thoại trên và màn tạo khách)
export function CustomerLoginInfo({ phone, password }: { phone: string; password: string }) {
  return (
    <div role="status" aria-label="Thông tin đăng nhập" className="space-y-1 rounded-xl bg-surface-container-low p-space-md text-body-sm text-on-surface">
      <p>
        Số điện thoại: <strong>{phone}</strong>
      </p>
      <p>
        Mật khẩu: <strong className="font-mono text-body-semibold text-primary">{password}</strong>
      </p>
      <p className="text-caption text-on-surface-variant">Khách đăng nhập trong 24 giờ và đặt mật khẩu mới. Quá hạn thì đặt lại mật khẩu cho khách.</p>
    </div>
  )
}
