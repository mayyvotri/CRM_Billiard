import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { createCustomer, resetCustomerPassword } from '../../api/customers'
import type { Customer, CreateCustomerRequest, FavoriteGame } from '../../api/customers'
import { Icon } from '../../components/Icon'
import { isVnPhone } from '../../utils/validators'
import { COMING_SOON, fmtPoints, tierLabel } from '../customer/format'
import { CustomerLoginDialog, CustomerLoginInfo } from './CustomerDetailModals'
import { Photo } from './adminUi'

// Modal "Tạo khách tại quầy thu ngân POS" (Stitch 33f3dbbc…, UC-12, TC-M19-09..12).
// 201 → hiện "Mã khách hàng mới cấp"; 200 (created = false) → SĐT đã có hồ sơ: hiện thẻ khách cũ, KHÔNG phải lỗi.
// Chỉ bắt buộc SĐT. Tạo xong mở luôn tài khoản đăng nhập (SĐT + mật khẩu mặc định, UC-60); chưa mở được → nút "Mở tài khoản". "Tạo hóa đơn cho khách này", "Mở hồ sơ cũ": màn/API chưa có → Sắp ra mắt.

type Field = 'fullName' | 'phone' | 'birthday' | 'favoriteGame'
type Errors = Partial<Record<Field, string>>

const GAMES: { value: FavoriteGame; label: string }[] = [
  { value: 'POCKET', label: 'Pocket (Lỗ 9 bóng / 10 bóng)' },
  { value: 'CARAM', label: 'Carom (3 Băng / Libre)' },
  { value: 'BOTH', label: 'Cả hai môn' },
]

const EMPTY = { fullName: '', phone: '', birthday: '', favoriteGame: '' as FavoriteGame | '' }

// "0987654321" → "0987 654 321"
const fmtPhone = (p: string) => (/^\d{10}$/.test(p) ? `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}` : p)
const initials = (name: string) => {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? '') + (w.length > 1 ? (w[w.length - 1][0] ?? '') : '')).toUpperCase()
}
// Hôm nay theo giờ máy (YYYY-MM-DD) để chặn ngày sinh tương lai
const todayKey = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10)

function validate(v: typeof EMPTY): Errors {
  const e: Errors = {}
  const name = v.fullName.trim()
  if (name && (name.length < 2 || name.length > 100)) e.fullName = 'Họ tên từ 2 đến 100 ký tự'
  if (!v.phone.trim()) e.phone = 'Vui lòng nhập số điện thoại'
  else if (!isVnPhone(v.phone.trim())) e.phone = 'Số điện thoại không hợp lệ'
  if (v.birthday && v.birthday > todayKey()) e.birthday = 'Ngày sinh không được ở tương lai'
  return e
}

type Props = {
  onClose: () => void
  onCreated: (c: Customer) => void // tạo mới thành công → danh sách tải lại
  onUseExisting: (c: Customer) => void // "Tiếp tục dùng" hồ sơ cũ
  onOpenExisting?: (c: Customer) => void // "Mở hồ sơ cũ" → màn M20
}

export default function CreateCustomerModal({ onClose, onCreated, onUseExisting, onOpenExisting }: Props) {
  const [values, setValues] = useState(EMPTY)
  const [errors, setErrors] = useState<Errors>({})
  const [submitting, setSubmitting] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  const [created, setCreated] = useState<Customer | null>(null)
  const [existing, setExisting] = useState<Customer | null>(null)

  const [loginOpen, setLoginOpen] = useState(false)
  const [tempPassword, setTempPassword] = useState<string | null>(null)

  useEffect(() => {
    if (loginOpen) return // hộp thoại mở tài khoản đang mở: Esc chỉ đóng hộp đó
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, loginOpen])

  const set = (field: Field, value: string) => {
    setValues((v) => ({ ...v, [field]: value }))
    setErrors((e) => ({ ...e, [field]: undefined }))
    if (field === 'phone') setExisting(null)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    const errs = validate(values)
    setErrors(errs)
    setBanner(null)
    if (Object.keys(errs).length) return
    // Không gửi trường rỗng
    const body: CreateCustomerRequest = { phone: values.phone.trim() }
    if (values.fullName.trim()) body.fullName = values.fullName.trim()
    if (values.birthday) body.birthday = values.birthday
    if (values.favoriteGame) body.favoriteGame = values.favoriteGame
    setSubmitting(true)
    try {
      const res = await createCustomer(body)
      if (res.created) {
        // Lỗi (vd số đã có tài khoản ở quán khác) không làm hỏng hồ sơ vừa tạo: còn nút "Mở tài khoản" để xử lý
        const login = await resetCustomerPassword(res.customer.id).catch(() => null)
        setTempPassword(login?.tempPassword ?? null)
        setCreated(login?.customer ?? res.customer)
        setExisting(null)
        onCreated(res.customer)
      } else {
        setExisting(res.customer)
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.details.length) {
        const fieldErrors: Errors = {}
        for (const d of err.details) {
          const f = String(d.field ?? '').replace(/^body\./, '') as Field
          if (['fullName', 'phone', 'birthday', 'favoriteGame'].includes(f)) fieldErrors[f] = String(d.message)
        }
        setErrors(fieldErrors)
        if (!Object.keys(fieldErrors).length) setBanner('Dữ liệu không hợp lệ, vui lòng kiểm tra lại.')
      } else if (err instanceof ApiError && err.code === 'FORBIDDEN') {
        setBanner('Bạn không có quyền tạo khách hàng.')
      } else if (err instanceof ApiError && err.code === 'NETWORK_ERROR') {
        setBanner('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.')
      } else {
        setBanner('Có lỗi xảy ra, vui lòng thử lại.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  function resetForm() {
    setValues(EMPTY)
    setErrors({})
    setTempPassword(null)
    setCreated(null)
    setExisting(null)
    setBanner(null)
  }

  const inputCls = (invalid: boolean) =>
    `h-11 w-full rounded-lg bg-surface-container-low px-3.5 text-body-sm text-on-surface focus:ring-2 focus:outline-none ${
      invalid ? 'ring-2 ring-error' : 'focus:ring-primary-container'
    }`

  const fieldError = (f: Field) =>
    errors[f] && (
      <p id={`cc-${f}-error`} role="alert" className="animate-shake text-caption text-error">
        {errors[f]}
      </p>
    )
  const aria = (f: Field) => ({ 'aria-invalid': Boolean(errors[f]), 'aria-describedby': errors[f] ? `cc-${f}-error` : undefined })

  return (
    <div className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="cc-title"
        noValidate
        onSubmit={submit}
        className="animate-dialog-in flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-surface-container-lowest shadow-2xl"
      >
        <div className="flex items-center justify-between bg-surface-container-low px-space-lg py-4">
          <div className="flex items-center gap-space-sm">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-container text-on-primary shadow-sm">
              <Icon name="person_add" size={22} />
            </div>
            <div>
              <h2 id="cc-title" className="text-body-semibold text-on-surface">
                Tạo khách tại quầy thu ngân POS
              </h2>
              <p className="text-caption text-on-surface-variant">Mở hồ sơ, cấp mã hội viên cho khách đến quầy</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container-highest"
          >
            <Icon name="close" size={22} />
          </button>
        </div>

        <div className="space-y-space-md overflow-y-auto p-space-lg">
          {banner && (
            <div role="alert" className="animate-slide-down rounded-lg bg-error-container px-space-md py-space-sm text-body-sm text-on-error-container">
              {banner}
            </div>
          )}

          <fieldset disabled={Boolean(created)} className="grid grid-cols-1 gap-space-md md:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="cc-fullName" className="flex items-center gap-1 text-body-sm font-medium text-on-surface">
                Họ và tên khách hàng <span className="text-caption text-on-surface-variant">(Tùy chọn)</span>
              </label>
              <input
                id="cc-fullName"
                value={values.fullName}
                onChange={(e) => set('fullName', e.target.value)}
                placeholder="VD: Trần Văn A"
                maxLength={100}
                className={inputCls(Boolean(errors.fullName))}
                {...aria('fullName')}
              />
              {fieldError('fullName')}
            </div>
            <div className="space-y-1">
              <label htmlFor="cc-phone" className="flex items-center gap-1 text-body-sm font-medium text-on-surface">
                Số điện thoại <span className="text-error">*</span>
              </label>
              <div className="relative">
                <input
                  id="cc-phone"
                  type="tel"
                  inputMode="tel"
                  value={values.phone}
                  onChange={(e) => set('phone', e.target.value)}
                  placeholder="09xx xxx xxx"
                  className={inputCls(Boolean(errors.phone))}
                  {...aria('phone')}
                />
                {existing && <Icon name="warning" size={20} className="absolute top-1/2 right-3 -translate-y-1/2 text-secondary" />}
              </div>
              {fieldError('phone')}
            </div>
            <div className="space-y-1">
              <label htmlFor="cc-birthday" className="text-body-sm font-medium text-on-surface">
                Ngày sinh (Nhận quà VIP) <span className="text-caption text-on-surface-variant">(Tùy chọn)</span>
              </label>
              <input
                id="cc-birthday"
                type="date"
                max={todayKey()}
                value={values.birthday}
                onChange={(e) => set('birthday', e.target.value)}
                className={inputCls(Boolean(errors.birthday))}
                {...aria('birthday')}
              />
              {fieldError('birthday')}
            </div>
            <div className="space-y-1">
              <label htmlFor="cc-favoriteGame" className="text-body-sm font-medium text-on-surface">
                Sở thích bộ môn bida
              </label>
              <select
                id="cc-favoriteGame"
                value={values.favoriteGame}
                onChange={(e) => set('favoriteGame', e.target.value)}
                className={inputCls(Boolean(errors.favoriteGame))}
                {...aria('favoriteGame')}
              >
                <option value="">Chưa chọn</option>
                {GAMES.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
              {fieldError('favoriteGame')}
            </div>
          </fieldset>

          {existing && (
            <div role="status" className="space-y-space-sm rounded-xl bg-[#FFFBEB] p-space-md text-[#92400E] shadow-xs">
              <div className="flex items-start gap-2.5">
                <Icon name="notification_important" size={22} className="mt-0.5 shrink-0 text-[#B45309]" />
                <div className="flex-1 space-y-1">
                  <p className="text-body-sm font-bold text-[#B45309]">
                    Số điện thoại {fmtPhone(values.phone.replace(/[\s.-]/g, '').replace(/^\+?84/, '0'))} đã tồn tại trên hệ thống Điểm Hẹn CRM!
                  </p>
                  <p className="text-caption">
                    Khách hàng đã có hồ sơ lịch sử từ trước. Có thể tiếp tục sử dụng hồ sơ này để tránh tạo trùng tài khoản.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-container-lowest p-3 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#b8512f] text-body-sm font-bold text-white">
                    <Photo id={existing.id}>{initials(existing.fullName)}</Photo>
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-body-sm font-semibold text-on-surface">{existing.fullName}</span>
                      <span className="rounded bg-secondary-fixed px-1.5 text-caption font-bold text-on-secondary-fixed">{tierLabel(existing.customerTier)}</span>
                    </div>
                    <div className="flex items-center gap-3 text-caption text-on-surface-variant">
                      <span>
                        Mã: <strong>{existing.customerCode}</strong>
                      </span>
                      <span>•</span>
                      <span>
                        Điểm: <strong className="text-primary">{fmtPoints(existing.pointBalance)} điểm</strong>
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    {...(onOpenExisting ? { onClick: () => onOpenExisting(existing) } : COMING_SOON)}
                    className="h-8 cursor-pointer rounded-lg bg-surface-container-low px-3 text-caption text-on-surface hover:bg-surface-container"
                  >
                    Mở hồ sơ cũ
                  </button>
                  <button
                    type="button"
                    onClick={() => onUseExisting(existing)}
                    className="h-8 cursor-pointer rounded-lg bg-primary-container px-3 text-caption font-medium text-on-primary shadow-xs"
                  >
                    Tiếp tục dùng
                  </button>
                </div>
              </div>
            </div>
          )}

          {created && (
            <div role="status" className="space-y-space-sm rounded-xl bg-surface-container-low p-space-md">
              <div className="flex items-center gap-2 text-primary-container">
                <Icon name="verified" size={20} />
                <span className="text-body-sm font-semibold">Đã tạo hồ sơ khách hàng thành công!</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-container-lowest p-3">
                <div>
                  <span className="text-caption text-on-surface-variant">Mã khách hàng mới cấp:</span>
                  <p className="font-mono text-headline-sm font-bold text-primary-container">{created.customerCode}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!created.hasAccount && (
                    <button
                      type="button"
                      onClick={() => setLoginOpen(true)}
                      aria-haspopup="dialog"
                      className="flex h-9 cursor-pointer items-center gap-1 rounded-lg bg-[#b8512f] px-3 text-caption font-medium text-white shadow-xs"
                    >
                      <Icon name="key" size={16} />
                      Mở tài khoản
                    </button>
                  )}
                  <button type="button" {...COMING_SOON} className="flex h-9 cursor-pointer items-center gap-1 rounded-lg bg-primary-container px-3 text-caption font-medium text-on-primary shadow-xs">
                    <Icon name="add_shopping_cart" size={16} />
                    Tạo hóa đơn cho khách này
                  </button>
                </div>
              </div>
              {tempPassword && <CustomerLoginInfo phone={fmtPhone(values.phone.replace(/[\s.-]/g, '').replace(/^\+?84/, '0'))} password={tempPassword} />}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-space-sm bg-surface-container-low px-space-lg py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <span className="flex min-w-0 items-center gap-1 text-caption text-on-surface-variant">
            <Icon name="lock" size={16} />
            Bảo mật dữ liệu hội viên theo chuẩn CLB Điểm Hẹn
          </span>
          <div className="flex shrink-0 items-center justify-end gap-space-sm whitespace-nowrap">
            <button
              type="button"
              onClick={onClose}
              className="h-10 cursor-pointer rounded-lg bg-surface-container px-space-md text-body-sm font-medium text-on-surface hover:bg-surface-container-high"
            >
              Đóng
            </button>
            {created ? (
              <button
                type="button"
                onClick={resetForm}
                className="flex h-10 cursor-pointer items-center gap-1.5 rounded-lg bg-primary-container px-space-lg text-body-sm font-medium text-on-primary shadow-sm"
              >
                <Icon name="person_add" size={18} />
                Tạo khách khác
              </button>
            ) : (
              <button
                type="submit"
                disabled={submitting}
                className="flex h-10 cursor-pointer items-center gap-1.5 rounded-lg bg-primary-container px-space-lg text-body-sm font-medium text-on-primary shadow-sm hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Icon name="check" size={18} />
                {submitting ? 'Đang lưu...' : 'Xác nhận lưu khách hàng'}
              </button>
            )}
          </div>
        </div>
      </form>
      {loginOpen && created && <CustomerLoginDialog customer={created} onChanged={setCreated} onClose={() => setLoginOpen(false)} />}
    </div>
  )
}
