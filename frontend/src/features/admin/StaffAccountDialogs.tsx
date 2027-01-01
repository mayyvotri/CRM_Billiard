import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { loginInviteUrl } from '../../api/auth'
import { resetAttendanceDevice } from '../../api/attendance'
import { getStaffPay, setStaffWage } from '../../api/payroll'
import type { StaffPay } from '../../api/payroll'
import { ApiError } from '../../api/client'
import {
  createUser,
  getPermissionCatalog,
  listUserSessions,
  resetUserPassword,
  updateUser,
  updateUserPermissions,
  updateUserStatus,
  STAFF_TYPE_LABEL,
} from '../../api/users'
import type { StaffType, PermissionCatalog, PermissionFlag, StaffTemplate, StaffUser, UserSession } from '../../api/users'
import { Icon } from '../../components/Icon'
import { EMAIL_RE, isVnPhone } from '../../utils/validators'
import { mmss } from '../../utils/stitch'
import { fmtPhone, fmtRelative, fmtDate, fmtTime } from '../customer/format'
import { Avatar, Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, parseWage, wageFormOf } from './adminUiUtils'
import type { WageForm } from './adminUiUtils'
import { WageFields } from './PayrollTable'

// Ngăn kéo "Thêm Nhân Viên & Phân Quyền" + các hộp thoại của M32 (Stitch 109d38d0e6da4096a02049552d818dc5).

// ---------------------------------------------------------------- tiện ích

async function copyText(text: string) {
  try {
    await navigator.clipboard?.writeText(text)
    return true
  } catch {
    return false
  }
}

const TEMPLATE_CARDS: { key: StaffTemplate; title: string; caption: string; icon: string; iconCls: string }[] = [
  { key: 'BOSS', title: 'BOSS', caption: 'Toàn quyền hệ thống', icon: 'shield_person', iconCls: 'bg-tertiary/10 text-tertiary' },
  { key: 'STAFF', title: 'STAFF', caption: 'Thu ngân & Đổi điểm', icon: 'point_of_sale', iconCls: 'bg-primary-container text-on-primary' },
  { key: 'MANAGER', title: 'QUẢN LÝ', caption: 'Sàn đấu & Đặt bàn', icon: 'table_bar', iconCls: 'bg-secondary-container/30 text-on-secondary-container' },
]

const FLAG_BADGE: Record<Exclude<PermissionFlag, null>, { label: string; cls: string }> = {
  SENSITIVE: { label: 'BẢO MẬT', cls: 'bg-tertiary/10 text-tertiary' },
  NEEDS_BOSS: { label: 'CẦN BOSS', cls: 'bg-secondary-container/30 text-on-secondary-container' },
  BOSS_ONLY: { label: 'CHỈ BOSS', cls: 'bg-error-container text-on-error-container' },
}

const GROUP_ICON: Record<string, string> = {
  customer: 'group',
  invoice: 'point_of_sale',
  loyalty: 'loyalty',
  report: 'analytics',
  system: 'settings',
}

const fieldCls = (invalid = false) =>
  `h-11 w-full rounded-lg bg-surface-container-low px-space-sm text-body-sm text-on-surface focus:ring-2 focus:outline-none ${
    invalid ? 'ring-1 ring-error focus:ring-error/40' : 'focus:ring-primary-container/30'
  }`
const sectionTitle = 'text-caption font-bold tracking-wider text-primary uppercase'

// ---------------------------------------------------------------- Ngăn kéo thêm / sửa

// Loại tài khoản nhân viên (22/12/2026): mỗi loại 1 dashboard, không chuyển qua lại được. 23/12/2026: bỏ "Máy chấm công"
const STAFF_TYPE_CARDS: { key: StaffType; icon: string; hint: string }[] = [
  { key: 'EMPLOYEE', icon: 'badge', hint: 'Tài khoản riêng: chấm công, lịch làm việc' },
  { key: 'COUNTER', icon: 'point_of_sale', hint: 'Máy ở quầy: quét voucher, hội viên, trao quà' },
]

type DrawerMode = { kind: 'create' } | { kind: 'edit'; user: StaffUser }
type FormField = 'fullName' | 'phone' | 'email' | 'position'
type FieldErrors = Partial<Record<FormField, string>>

export type DrawerResult =
  | { kind: 'created'; user: StaffUser; tempPassword: string; credentialsSent: boolean }
  | { kind: 'updated'; user: StaffUser; changed: boolean }

// limited: người mở là quản lý (staff.manage) → chỉ hồ sơ + loại tài khoản, không chọn mẫu quyền / ma trận quyền (máy chủ cũng chặn)
export function StaffDrawer({ mode, onClose, onSaved, limited = false }: { mode: DrawerMode; onClose: () => void; onSaved: (r: DrawerResult) => void; limited?: boolean }) {
  const editing = mode.kind === 'edit' ? mode.user : null
  const [catalog, setCatalog] = useState<PermissionCatalog | null>(null)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [fullName, setFullName] = useState(editing?.fullName ?? '')
  const [phone, setPhone] = useState(editing?.phone ?? '')
  const [email, setEmail] = useState(editing?.email ?? '')
  const [position, setPosition] = useState(editing?.position ?? '')
  const [template, setTemplate] = useState<StaffTemplate>(editing?.template ?? 'STAFF')
  // Loại tài khoản (chỉ nhân viên): tài khoản quầy → Dashboard Quầy; nhân viên → Dashboard Nhân viên (mặc định)
  const [staffType, setStaffType] = useState<StaffType>(editing?.staffType ?? 'EMPLOYEE')
  const [perms, setPerms] = useState<Set<string> | null>(editing ? new Set(editing.permissions) : null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    let alive = true
    getPermissionCatalog()
      .then((c) => {
        if (!alive) return
        setCatalog(c)
        // Tạo mới: ma trận mặc định theo mẫu STAFF
        setPerms((cur) => cur ?? new Set(c.templates.find((t) => t.key === 'STAFF')?.permissions ?? []))
      })
      .catch((err) => alive && setCatalogError(genericError(err)))
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const isBossTarget = template === 'BOSS'
  const bossLocked = Boolean(editing && editing.role === 'BOSS') // tài khoản BOSS: không chỉnh ma trận
  const defaultsOf = (t: StaffTemplate) => new Set(catalog?.templates.find((x) => x.key === t)?.permissions ?? [])

  function chooseTemplate(t: StaffTemplate) {
    if (bossLocked || (editing && t === 'BOSS')) return
    setTemplate(t)
    setPerms(defaultsOf(t))
  }

  function toggle(key: string) {
    setPerms((cur) => {
      const next = new Set(cur ?? [])
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function validate(): FieldErrors {
    const e: FieldErrors = {}
    const name = fullName.trim()
    if (name.length < 2 || name.length > 100) e.fullName = 'Họ tên từ 2 đến 100 ký tự.'
    if (!isVnPhone(phone)) e.phone = 'Số điện thoại không hợp lệ.'
    if (!editing && email.trim() && !EMAIL_RE.test(email.trim())) e.email = 'Email không hợp lệ.'
    if (position.trim().length > 60) e.position = 'Chức danh tối đa 60 ký tự.'
    return e
  }

  function applyApiError(err: unknown) {
    if (err instanceof ApiError) {
      const fe: FieldErrors = {}
      for (const d of err.details) {
        const key = d.field?.split('.').pop()
        if (key && ['fullName', 'phone', 'email', 'position'].includes(key) && d.message) fe[key as FormField] = d.message
      }
      setErrors(fe)
      const forbidden = err.details.find((d) => Array.isArray(d.forbidden))?.forbidden as string[] | undefined
      if (forbidden?.length) return setFormError(`Quyền chỉ dành cho Boss, không cấp được cho nhân viên: ${forbidden.join(', ')}.`)
      if (err.code === 'DUPLICATE') return setFormError(Object.keys(fe).length ? null : 'Email hoặc số điện thoại đã được dùng cho tài khoản khác.')
      if (err.code === 'VALIDATION_ERROR') return setFormError('Thông tin chưa hợp lệ, vui lòng kiểm tra lại.')
      if (err.code === 'INVALID_STATE' && err.details[0]?.reason === 'BOSS_FULL_ACCESS')
        return setFormError('Tài khoản BOSS luôn có toàn quyền, không chỉnh ma trận quyền.')
      if (err.code === 'FORBIDDEN') return setFormError('Bạn không có quyền quản lý tài khoản nhân viên.')
    }
    setFormError(genericError(err))
  }

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault()
    if (submitting || !catalog || !perms) return
    setFormError(null)
    const e = validate()
    setErrors(e)
    if (Object.keys(e).length) return

    // Gửi nguyên tập quyền (kể cả quyền không hiển thị trên ma trận) – backend kiểm tra danh mục
    const permissions = [...perms].sort()
    setSubmitting(true)
    try {
      if (!editing) {
        const res = await createUser({
          fullName: fullName.trim(),
          phone: phone.trim(),
          ...(email.trim() ? { email: email.trim() } : {}),
          template,
          ...(position.trim() ? { position: position.trim() } : {}),
          ...(isBossTarget ? {} : limited ? { staffType } : { permissions, staffType }),
        })
        onSaved({ kind: 'created', ...res })
        return
      }
      // Sửa: hồ sơ và ma trận quyền là 2 API riêng, chỉ gọi phần có thay đổi
      let user = editing
      let changed = false
      const profile: { fullName?: string; phone?: string; position?: string | null; staffType?: StaffType } = {}
      if (fullName.trim() !== editing.fullName) profile.fullName = fullName.trim()
      if (phone.replace(/[\s.-]/g, '') !== (editing.phone ?? '')) profile.phone = phone.trim()
      if (position.trim() !== (editing.position ?? '')) profile.position = position.trim() || null
      if (editing.role === 'STAFF' && staffType !== (editing.staffType ?? 'EMPLOYEE')) profile.staffType = staffType
      if (Object.keys(profile).length) {
        const r = await updateUser(editing.id, profile)
        user = r.user
        changed ||= r.changed
      }
      const permsChanged = permissions.join() !== [...editing.permissions].sort().join() || template !== editing.template
      if (!bossLocked && !limited && permsChanged) {
        const r = await updateUserPermissions(editing.id, {
          permissions,
          ...(template === 'STAFF' || template === 'MANAGER' ? { template } : {}),
        })
        user = r.user
        changed ||= r.changed
      }
      onSaved({ kind: 'updated', user, changed })
    } catch (err) {
      applyApiError(err)
    } finally {
      setSubmitting(false)
    }
  }

  const title = limited ? (editing ? 'Chỉnh Sửa Nhân Viên' : 'Thêm Nhân Viên') : editing ? 'Chỉnh Sửa Nhân Viên & Phân Quyền' : 'Thêm Nhân Viên & Phân Quyền'
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div aria-hidden="true" className="animate-backdrop-in absolute inset-0 bg-[#0f172a]/45 backdrop-blur-sm" onClick={onClose} />
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        noValidate
        onSubmit={handleSubmit}
        className="animate-sheet-in relative z-10 flex h-full w-full max-w-[560px] flex-col bg-surface-container-lowest shadow-2xl"
      >
        <div className="flex items-center justify-between bg-surface-container-low px-space-lg py-space-md">
          <div className="flex items-center gap-space-sm">
            {editing ? (
              <Avatar id={editing.id} name={editing.fullName} size={40} />
            ) : (
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-container text-on-primary shadow-sm">
                <Icon name="person_add" size={22} />
              </div>
            )}
            <div>
              <h2 className="text-headline-sm font-bold text-on-surface">{title}</h2>
              <p className="text-caption text-on-surface-variant">Cấp tài khoản đăng nhập máy POS &amp; cổng quản trị</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng ngăn kéo"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-outline hover:bg-surface-container hover:text-on-surface"
          >
            <Icon name="close" size={22} />
          </button>
        </div>

        <div className="flex-1 space-y-space-lg overflow-y-auto px-space-lg py-space-md">
          <Banner msg={formError} />

          {/* 1. Thông tin cá nhân */}
          <section className="space-y-space-sm">
            <div className="flex items-center justify-between">
              <span className={sectionTitle}>1. Thông tin cá nhân &amp; Liên hệ</span>
              <span className="rounded bg-surface-container-high px-2 py-0.5 font-mono text-caption text-on-surface-variant">
                {editing ? `Mã NV: #${editing.employeeCode ?? '—'}` : 'Mã tự sinh khi lưu'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-space-sm">
              <Field id="staff-fullName" label="Họ và tên nhân viên" required error={errors.fullName} className="col-span-2">
                <input id="staff-fullName" value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Phạm Nhật Minh" {...a11y('staff-fullName', errors.fullName)} className={fieldCls(!!errors.fullName)} />
              </Field>
              <Field id="staff-phone" label="Số điện thoại (đăng nhập)" required error={errors.phone}>
                <input id="staff-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0918 234 567" {...a11y('staff-phone', errors.phone)} className={fieldCls(!!errors.phone)} />
              </Field>
              <Field id="staff-email" label="Email (không bắt buộc)" error={errors.email}>
                <input
                  id="staff-email"
                  type="email"
                  value={email}
                  readOnly={!!editing}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={editing ? 'Chưa có email' : 'minh.pham@gmail.com'}
                  {...a11y('staff-email', errors.email)}
                  className={`${fieldCls(!!errors.email)} ${editing ? 'cursor-not-allowed text-on-surface-variant' : ''}`}
                />
              </Field>
              <Field id="staff-position" label="Chức danh" error={errors.position} className="col-span-2">
                <input id="staff-position" value={position} onChange={(e) => setPosition(e.target.value)} placeholder="Thu ngân ca tối" {...a11y('staff-position', errors.position)} className={fieldCls(!!errors.position)} />
              </Field>
            </div>
            {!isBossTarget && !bossLocked && (
              <div className="space-y-1">
                <span id="staff-type-label" className="text-body-sm font-semibold text-on-surface">
                  Loại tài khoản
                </span>
                <div role="radiogroup" aria-labelledby="staff-type-label" className="grid grid-cols-1 gap-space-sm sm:grid-cols-2">
                  {STAFF_TYPE_CARDS.map((c) => {
                    const active = staffType === c.key
                    return (
                      <button
                        key={c.key}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setStaffType(c.key)}
                        className={`flex cursor-pointer items-start gap-2 rounded-xl p-space-sm text-left transition-all ${
                          active ? 'bg-primary-container/5 ring-2 ring-primary-container' : 'bg-surface-container-low hover:bg-surface-container'
                        }`}
                      >
                        <Icon name={c.icon} size={20} className={active ? 'text-primary-container' : 'text-on-surface-variant'} />
                        <span>
                          <span className={`block text-body-sm font-bold ${active ? 'text-primary-container' : 'text-on-surface'}`}>{STAFF_TYPE_LABEL[c.key]}</span>
                          <span className="block text-caption text-on-surface-variant">{c.hint}</span>
                        </span>
                      </button>
                    )
                  })}
                </div>
                {editing && editing.role === 'STAFF' && staffType !== (editing.staffType ?? 'EMPLOYEE') && (
                  <p role="note" className="text-caption text-tertiary">
                    Đổi loại tài khoản sẽ đăng xuất nhân viên này khỏi mọi thiết bị; lần đăng nhập sau vào đúng dashboard mới.
                  </p>
                )}
                {editing && editing.role === 'STAFF' && (editing.staffType ?? 'EMPLOYEE') !== 'COUNTER' && (
                  <>
                    <WageBox user={editing} />
                    <AttendanceDeviceBox user={editing} />
                  </>
                )}
              </div>
            )}
          </section>

          {/* 2. Vai trò chính */}
          <section className="space-y-space-sm">
            {/* Quản lý (staff.manage): chỉ tạo nhân viên thường → không chọn mẫu quyền */}
            {!limited && (
              <>
            <div className="flex items-center justify-between">
              <span className={sectionTitle}>2. Vai trò chính (Role Template)</span>
              <span className="text-caption text-on-surface-variant">Chọn mẫu quyền gợi ý</span>
            </div>
            <div role="radiogroup" aria-label="Vai trò chính" className="grid grid-cols-3 gap-space-sm">
              {TEMPLATE_CARDS.map((c) => {
                const active = template === c.key
                const disabled = bossLocked ? !active : Boolean(editing && c.key === 'BOSS')
                return (
                  <button
                    key={c.key}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={disabled}
                    onClick={() => chooseTemplate(c.key)}
                    className={`relative flex cursor-pointer flex-col items-center gap-1 rounded-xl p-space-sm text-center transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
                      active ? 'bg-primary-container/5 ring-2 ring-primary-container' : 'bg-surface-container-low hover:bg-surface-container'
                    }`}
                  >
                    {active && (
                      <span className="absolute top-2 right-2 flex h-4 w-4 items-center justify-center rounded-full bg-primary-container text-on-primary">
                        <Icon name="check" size={12} />
                      </span>
                    )}
                    <span className={`flex h-10 w-10 items-center justify-center rounded-full ${c.iconCls}`}>
                      <Icon name={c.icon} size={20} />
                    </span>
                    <span className={`text-body-sm font-bold ${active ? 'text-primary-container' : 'text-on-surface'}`}>{c.title}</span>
                    <span className="text-caption text-on-surface-variant">{c.caption}</span>
                  </button>
                )
              })}
            </div>

              </>
            )}
            {!editing && (
              <p role="note" className="flex items-start gap-2 rounded-xl bg-surface-container-low p-space-sm text-caption text-on-surface-variant">
                <Icon name="qr_code_2" size={20} className="shrink-0 text-primary-container" />
                Lưu xong màn hình hiện mã QR. Nhân viên quét bằng camera điện thoại để thấy mã đăng nhập 6 số (hiệu lực 10 phút), đăng nhập bằng số điện thoại rồi tự đặt mật khẩu.
              </p>
            )}
          </section>

          {/* 3. Ma trận quyền (chỉ chủ quán) */}
          {!limited && (
          <section className="space-y-space-sm">
            <div className="flex items-center justify-between">
              <span className={sectionTitle}>3. Ma trận quyền hạn chi tiết</span>
              <button
                type="button"
                disabled={!catalog || bossLocked || isBossTarget}
                onClick={() => setPerms(defaultsOf(template))}
                className="cursor-pointer text-caption text-on-surface-variant hover:text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50"
              >
                Dùng quyền mặc định theo vai trò
              </button>
            </div>
            {catalogError && <Banner msg={catalogError} />}
            {!catalog && !catalogError && <p className="text-caption text-on-surface-variant">Đang tải danh mục quyền...</p>}
            {(isBossTarget || bossLocked) && catalog && (
              <p className="rounded-lg bg-tertiary/10 px-space-sm py-2 text-caption text-tertiary">Tài khoản BOSS luôn có toàn quyền hệ thống.</p>
            )}
            {catalog &&
              perms &&
              catalog.groups.map((g) => {
                const count = g.permissions.filter((p) => isBossTarget || perms.has(p.key)).length
                return (
                  <fieldset key={g.key} className="space-y-1.5 rounded-xl bg-surface-container-low p-space-sm">
                    <legend className="sr-only">{g.label}</legend>
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2 text-body-sm-medium font-semibold text-on-surface">
                        <Icon name={GROUP_ICON[g.key] ?? 'tune'} size={18} className="text-primary-container" />
                        {g.label}
                      </span>
                      <span className="text-caption text-on-surface-variant">{count} quyền</span>
                    </div>
                    {g.permissions.map((p) => {
                      const disabled = isBossTarget || bossLocked || p.bossOnly
                      const checked = isBossTarget || bossLocked ? true : perms.has(p.key)
                      const id = `perm-${p.key}`
                      return (
                        <label key={p.key} htmlFor={id} className={`flex items-center justify-between gap-2 pl-7 ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                          <span className="flex items-center gap-1.5 text-caption text-on-surface">
                            {p.label}
                            {p.flag && <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${FLAG_BADGE[p.flag].cls}`}>{FLAG_BADGE[p.flag].label}</span>}
                          </span>
                          <input
                            id={id}
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            onChange={() => toggle(p.key)}
                            className="h-4 w-4 shrink-0 accent-primary-container"
                          />
                        </label>
                      )
                    })}
                  </fieldset>
                )
              })}
          </section>
          )}
        </div>

        <div className="flex items-center justify-end gap-space-sm border-t border-surface-container bg-surface-container-lowest px-space-lg py-space-md">
          <CancelBtn onClose={onClose} />
          <button
            type="submit"
            disabled={submitting || !catalog}
            className="flex h-11 cursor-pointer items-center gap-2 rounded-lg bg-primary-container px-space-md text-body-sm font-semibold text-on-primary shadow-md hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Icon name={editing ? 'save' : 'how_to_reg'} size={18} />
            {submitting ? 'Đang lưu...' : editing ? 'Lưu thay đổi' : 'Tạo tài khoản & Lấy mã QR'}
          </button>
        </div>
      </form>
    </div>
  )
}

const a11y = (id: string, error?: string) => ({
  'aria-invalid': error ? true : undefined,
  'aria-describedby': error ? `${id}-error` : undefined,
})

function Field({ id, label, required, error, className = '', children }: { id: string; label: string; required?: boolean; error?: string; className?: string; children: ReactNode }) {
  return (
    <div className={`space-y-1 ${className}`}>
      <label htmlFor={id} className="text-caption font-semibold text-on-surface">
        {label} {required && <span className="text-error">*</span>}
      </label>
      {children}
      <FieldError id={`${id}-error`} msg={error} />
    </div>
  )
}

// ---------------------------------------------------------------- Khóa tài khoản (UC-09)

const LOCK_REASONS = [
  'Nghỉ việc / Chấm dứt hợp đồng lao động',
  'Nghi vấn gian lận tính tiền giờ bàn bida',
  'Tạm đình chỉ công tác kiểm tra doanh thu',
]
const OTHER = '__other__'

export function LockDialog({ user, onClose, onDone }: { user: StaffUser; onClose: () => void; onDone: (msg: string) => void }) {
  const [choice, setChoice] = useState('')
  const [other, setOther] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const reason = choice === OTHER ? other.trim() : choice
  const valid = reason.length >= 3

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!valid || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const r = await updateUserStatus(user.id, { status: 'LOCKED', reason })
      onDone(
        r.changed
          ? `Đã khóa tài khoản ${user.fullName} và thu hồi ${r.revokedSessions} phiên đăng nhập.${r.heldShifts ? ` Đã gỡ khỏi ${r.heldShifts} ca sắp tới, các chỗ này đang trống.` : ''}`
          : `Tài khoản ${user.fullName} đã ở trạng thái khóa, không có thay đổi.`,
      )
    } catch (err) {
      const reasonCode = err instanceof ApiError ? err.details[0]?.reason : undefined
      setError(
        reasonCode === 'SELF_LOCK'
          ? 'Bạn không thể tự khóa tài khoản của chính mình.'
          : reasonCode === 'CONCURRENT_UPDATE'
            ? 'Trạng thái tài khoản vừa được người khác thay đổi, vui lòng tải lại.'
            : err instanceof ApiError && err.code === 'VALIDATION_ERROR'
              ? 'Vui lòng chọn hoặc nhập lý do khóa tài khoản.'
              : genericError(err),
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      title="Khóa Tài Khoản Nhân Viên"
      subtitle={`${user.fullName} (Mã NV: #${user.employeeCode ?? '—'} - ${user.templateLabel})`}
      people={[user]}
      icon="lock_person"
      iconCls="bg-error-container text-error"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button
            type="submit"
            disabled={!valid || submitting}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error shadow-sm hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon name="lock" size={18} />
            {submitting ? 'Đang khóa...' : 'Xác nhận khóa'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <div className="space-y-1 rounded-xl bg-error-container/30 p-space-sm text-caption">
        <p className="flex items-center gap-1.5 font-semibold text-error">
          <Icon name="warning" size={16} />
          Hành động có hiệu lực ngay lập tức!
        </p>
        <p className="text-on-surface-variant">
          Mọi phiên đăng nhập của nhân viên này trên máy quầy POS, ứng dụng nhân viên và cổng Web sẽ bị thu hồi ngay lập tức.
        </p>
        {user.role === 'STAFF' && (
          <p className="text-on-surface-variant">
            Các ca sắp tới của người này được gỡ khỏi lịch và cất lại. Nhân viên khác được nhận chỗ trống. Khi mở khoá, ca nào chưa có ai nhận sẽ trả lại.
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <label htmlFor="lock-reason" className="text-caption font-semibold text-on-surface">
          Lý do khóa tài khoản <span className="text-error">*</span>
        </label>
        <select id="lock-reason" value={choice} onChange={(e) => setChoice(e.target.value)} className={fieldCls()}>
          <option value="">— Chọn lý do khóa —</option>
          {LOCK_REASONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
          <option value={OTHER}>Lý do khác...</option>
        </select>
        {choice === OTHER && (
          <>
            <label htmlFor="lock-other" className="sr-only">
              Nhập lý do khác
            </label>
            <textarea
              id="lock-other"
              rows={2}
              maxLength={300}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              placeholder="Nhập lý do (tối thiểu 3 ký tự)"
              className="w-full resize-none rounded-lg bg-surface-container-low p-space-sm text-body-sm focus:ring-2 focus:ring-primary-container/30 focus:outline-none"
            />
          </>
        )}
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- Mở khóa / Cấp mật khẩu tạm (xác nhận)

export function UnlockDialog({ user, onClose, onDone }: { user: StaffUser; onClose: () => void; onDone: (msg: string) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    setSubmitting(true)
    try {
      const r = await updateUserStatus(user.id, { status: 'ACTIVE' })
      const shifts = [r.restoredShifts && `trả lại ${r.restoredShifts} ca`, r.lostShifts && `${r.lostShifts} ca đã có người khác nhận hoặc không còn chỗ`].filter(Boolean).join(', ')
      onDone(r.changed ? `Đã mở khóa tài khoản ${user.fullName}.${shifts ? ` Lịch làm việc: ${shifts}.` : ''}` : `Tài khoản ${user.fullName} đang hoạt động, không có thay đổi.`)
    } catch (err) {
      setError(genericError(err))
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Modal
      title="Mở khóa tài khoản"
      subtitle={`${user.fullName} (#${user.employeeCode ?? '—'})`}
      people={[user]}
      icon="lock_open"
      iconCls="bg-primary-container/10 text-primary-container"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={submitting} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:opacity-60">
            {submitting ? 'Đang mở khóa...' : 'Xác nhận mở khóa'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface-variant">
        Nhân viên sẽ đăng nhập lại được ngay. Ca sắp tới đã gỡ lúc khoá sẽ được trả lại nếu chưa có ai nhận. {user.lockReason && <>Lý do khóa trước đó: <strong className="text-on-surface">{user.lockReason}</strong>.</>}
      </p>
    </Modal>
  )
}

export function ResetPasswordDialog({
  user,
  onClose,
  onDone,
}: {
  user: StaffUser
  onClose: () => void
  onDone: (r: { user: StaffUser; tempPassword: string; credentialsSent: boolean }) => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return
    setSubmitting(true)
    try {
      onDone(await resetUserPassword(user.id))
    } catch (err) {
      const reason = err instanceof ApiError ? err.details[0]?.reason : undefined
      setError(
        reason === 'ACCOUNT_LOCKED'
          ? 'Tài khoản đang bị khóa, hãy mở khóa trước khi cấp mật khẩu tạm.'
          : reason === 'SELF_RESET'
            ? 'Hãy đổi mật khẩu của bạn ở trang Tài khoản của tôi.'
            : genericError(err),
      )
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Modal
      title="Cấp mật khẩu tạm mới"
      subtitle={`${user.fullName} (#${user.employeeCode ?? '—'})`}
      people={[user]}
      icon="key"
      iconCls="bg-secondary-container/30 text-on-secondary-container"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={submitting} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:opacity-60">
            {submitting ? 'Đang cấp...' : 'Cấp mật khẩu tạm'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface-variant">
        Mật khẩu hiện tại sẽ mất hiệu lực và tài khoản bị đăng xuất khỏi mọi thiết bị.{' '}
        {user.role === 'STAFF'
          ? 'Màn hình sẽ hiện mã QR để nhân viên quét lấy mã đăng nhập 6 số, hiệu lực 10 phút.'
          : 'Mật khẩu tạm mới được gửi qua email, hết hạn sau 24 giờ.'}
      </p>
    </Modal>
  )
}

// ---------------------------------------------------------------- Mật khẩu tạm (hiện 1 lần)

type TempPasswordProps = { user: StaffUser; tempPassword: string; credentialsSent: boolean; title: string; onClose: () => void }

// Nhân viên → mã OTP 6 số + mã QR; chủ quán → mật khẩu tạm 24h (gửi email)
export function TempPasswordDialog(props: TempPasswordProps) {
  return /^\d{6}$/.test(props.tempPassword) && props.user.phone ? <LoginCodeDialog {...props} /> : <OwnerTempPasswordDialog {...props} />
}

const secondsLeft = (until: number) => Math.max(0, Math.ceil((until - Date.now()) / 1000))

// Mã QR cho nhân viên quét: mở trang Đăng nhập đã điền sẵn SĐT + mã. Hết 10 phút → tạo mã mới ngay tại đây.
function LoginCodeDialog({ user, tempPassword, title, onClose }: TempPasswordProps) {
  const phone = user.phone ?? ''
  const [issued, setIssued] = useState(() => ({ code: tempPassword, until: new Date(user.tempPasswordExpiresAt ?? Date.now()).getTime() }))
  const [left, setLeft] = useState(() => secondsLeft(issued.until))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Tính theo giờ thật (không trừ dần) để màn hình tắt / chạy nền vẫn đúng
  useEffect(() => {
    const t = setInterval(() => setLeft(secondsLeft(issued.until)), 1000)
    return () => clearInterval(t)
  }, [issued.until])

  async function renew() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await resetUserPassword(user.id)
      const until = new Date(r.user.tempPasswordExpiresAt ?? Date.now()).getTime()
      setIssued({ code: r.tempPassword, until })
      setLeft(secondsLeft(until))
    } catch (err) {
      setError(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={title}
      subtitle={`${user.fullName} · Mã NV #${user.employeeCode ?? '—'}`}
      people={[user]}
      icon="qr_code_2"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onClose()
      }}
      footer={
        <button type="submit" className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary">
          Xong
        </button>
      }
    >
      <Banner msg={error} />
      {left > 0 ? (
        <div className="flex flex-col items-center gap-space-sm text-center">
          <p className="text-body-sm text-on-surface-variant">Đưa nhân viên quét mã này bằng camera điện thoại.</p>
          <div className="rounded-2xl bg-white p-3">
            <QRCodeSVG value={loginInviteUrl({ phone, code: issued.code, expiresAt: issued.until })} size={208} level="M" marginSize={1} title="Mã QR đăng nhập" />
          </div>
          <p className="text-body-sm text-on-surface-variant">
            Số điện thoại <strong className="text-on-surface">{fmtPhone(phone)}</strong> · Mã đăng nhập
          </p>
          <p aria-label="Mã đăng nhập" className="font-mono text-[34px] leading-tight font-bold tracking-[0.25em] text-primary select-all">
            {issued.code}
          </p>
          <p className="text-caption text-on-surface-variant">
            Còn hiệu lực <span className="font-mono font-semibold text-on-surface">{mmss(left)}</span>. Đăng nhập xong nhân viên phải đặt mật khẩu mới.
          </p>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-space-sm py-space-md text-center">
          <p role="status" className="text-body-sm text-on-surface">
            Mã đã hết hạn sau 10 phút. Nếu nhân viên chưa đăng nhập, hãy tạo mã mới.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void renew()}
            className="flex h-11 cursor-pointer items-center gap-2 rounded-lg bg-surface-container px-space-md text-body-sm font-semibold text-primary hover:bg-surface-container-high disabled:cursor-wait disabled:opacity-60"
          >
            <Icon name="refresh" size={18} />
            {busy ? 'Đang tạo…' : 'Tạo mã mới'}
          </button>
        </div>
      )}
    </Modal>
  )
}

function OwnerTempPasswordDialog({ user, tempPassword, credentialsSent, title, onClose }: TempPasswordProps) {
  const [copied, setCopied] = useState(false)
  return (
    <Modal
      title={title}
      subtitle={`${user.fullName} · Mã NV #${user.employeeCode ?? '—'}`}
      people={[user]}
      icon="verified_user"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onClose()
      }}
      footer={
        <button type="submit" className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary">
          Đã ghi nhận
        </button>
      }
    >
      <div className="space-y-space-xs rounded-xl bg-surface-container-low p-space-sm">
        <span className="text-caption font-semibold text-on-surface">Mật khẩu tạm (chỉ hiển thị 1 lần)</span>
        <div className="flex gap-space-sm">
          <input readOnly aria-label="Mật khẩu tạm" value={tempPassword} onFocus={(e) => e.target.select()} className="h-11 flex-1 rounded-lg bg-surface-container-lowest px-space-sm font-mono font-semibold text-primary focus:outline-none" />
          <button
            type="button"
            onClick={async () => setCopied(await copyText(tempPassword))}
            className="flex h-11 cursor-pointer items-center gap-1 rounded-lg bg-surface-container-lowest px-space-sm text-body-sm hover:bg-surface-container"
          >
            <Icon name={copied ? 'done' : 'content_copy'} size={18} />
            {copied ? 'Đã sao chép' : 'Sao chép'}
          </button>
        </div>
      </div>
      <p role="status" className={`text-caption ${credentialsSent ? 'text-primary-container' : 'text-error'}`}>
        {credentialsSent
          ? `Đã gửi thông tin đăng nhập tới ${user.email}.`
          : 'Chưa gửi được email thông tin đăng nhập — hãy chuyển mật khẩu này trực tiếp cho nhân viên.'}
        {user.mustChangePassword && ' Nhân viên phải đổi mật khẩu ở lần đăng nhập đầu (hết hạn sau 24 giờ).'}
      </p>
    </Modal>
  )
}

// ---------------------------------------------------------------- Nhật ký truy cập

export function SessionsDialog({ user, onClose }: { user: StaffUser; onClose: () => void }) {
  const [sessions, setSessions] = useState<UserSession[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now] = useState(() => Date.now())
  useEffect(() => {
    let alive = true
    listUserSessions(user.id)
      .then((s) => alive && setSessions(s))
      .catch((err) => alive && setError(genericError(err)))
    return () => {
      alive = false
    }
  }, [user.id])
  return (
    <Modal
      wide
      title="Nhật ký truy cập"
      subtitle={`${user.fullName} · ${user.email ?? user.phone ?? ''}`}
      people={[user]}
      icon="history"
      iconCls="bg-surface-container text-primary-container"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onClose()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <Banner msg={error} />
      {!sessions && !error && <p className="text-body-sm text-on-surface-variant">Đang tải nhật ký...</p>}
      {sessions && sessions.length === 0 && <p className="text-body-sm text-on-surface-variant">Nhân viên chưa đăng nhập lần nào.</p>}
      {sessions && sessions.length > 0 && (
        <table className="w-full text-left text-body-sm">
          <thead>
            <tr className="text-caption tracking-wider text-on-surface-variant uppercase">
              <th className="py-2">Thời gian</th>
              <th className="py-2">IP</th>
              <th className="py-2">Thiết bị</th>
              <th className="py-2 text-right">Trạng thái</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-container-low">
            {sessions.map((s) => (
              <tr key={s.id}>
                <td className="py-2">
                  <span className="block text-on-surface">{fmtRelative(s.createdAt, now)}</span>
                  <span className="text-caption text-on-surface-variant">
                    {fmtDate(s.createdAt)} {fmtTime(s.createdAt)}
                  </span>
                </td>
                <td className="py-2 font-mono text-caption">{s.ip ?? '—'}</td>
                <td className="py-2">{s.device ?? '—'}</td>
                <td className="py-2 text-right">
                  <span
                    className={`rounded-full px-2 py-0.5 text-caption font-semibold ${
                      s.active ? 'bg-primary-container/10 text-primary-container' : 'bg-surface-container text-on-surface-variant'
                    }`}
                  >
                    {s.active ? 'Đang hoạt động' : s.revokedAt ? 'Đã thu hồi' : 'Hết hạn'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  )
}

// ---------------------------------------------------------------- Máy chấm công đã gắn

// Mỗi nhân viên chỉ chấm công trên 1 máy. Đổi điện thoại, xoá dữ liệu trình duyệt…
// → chủ quán bấm "Đổi máy chấm công": bỏ máy cũ, lần chấm công sau gắn máy mới.
/** Mức lương cơ bản + tăng ca trong thông tin nhân viên (30/12/2026): chủ quán, quản lý. Lưu bằng nút riêng, không đi cùng hồ sơ. */
function WageBox({ user }: { user: StaffUser }) {
  const [pay, setPay] = useState<StaffPay | null>(null)
  const [form, setForm] = useState<WageForm | null>(null) // null = đang chỉ xem
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const ctl = new AbortController()
    getStaffPay(user.id, undefined, ctl.signal)
      .then(setPay)
      .catch((err) => !ctl.signal.aborted && setError(genericError(err)))
    return () => ctl.abort()
  }, [user.id])

  async function save() {
    if (!form || busy) return
    const body = parseWage(form)
    if (typeof body === 'string') return setError(body)
    setBusy(true)
    setError(null)
    try {
      setPay(await setStaffWage(user.id, body))
      setForm(null)
      setMsg('Đã lưu mức lương.')
    } catch (err) {
      setError(genericError(err, 'Lương của quản lý do chủ quán đặt.'))
    } finally {
      setBusy(false)
    }
  }
  const w = pay?.wage
  return (
    <div
      role="group"
      aria-label="Mức lương"
      className="mt-space-sm space-y-space-sm rounded-xl bg-surface-container-low p-space-sm"
      onKeyDown={(e) => {
        // Enter trong ô lương: lưu lương, không gửi cả biểu mẫu hồ sơ
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
          e.preventDefault()
          void save()
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-space-sm">
        <div className="flex items-start gap-2">
          <Icon name="payments" size={20} className="text-on-surface-variant" />
          <div>
            <p className="text-body-sm font-semibold text-on-surface">Mức lương cơ bản</p>
            <p className="text-caption text-on-surface-variant">
              {!pay ? (error ? '—' : 'Đang tải…') : w ? `${fmtRate(w.hourlyRate)} · tăng ca ${w.overtimeRate ? fmtRate(w.overtimeRate) : pay.overtimeRate ? `${fmtRate(pay.overtimeRate)} (mức chung)` : 'như giờ thường'}${w.nightShift ? ' · nhân viên khuya' : ''}` : 'Chưa đặt lương'}
              {pay?.upcomingWage && ` · từ ${fmtDate(pay.upcomingWage.effectiveFrom)}: ${fmtRate(pay.upcomingWage.hourlyRate)}`}
            </p>
            {msg && (
              <p role="status" className="text-caption text-emerald-400">
                {msg}
              </p>
            )}
          </div>
        </div>
        {pay && !form && (
          <button
            type="button"
            onClick={() => {
              setMsg(null)
              setError(null)
              setForm(wageFormOf(pay.wage))
            }}
            className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high"
          >
            Đổi lương
          </button>
        )}
      </div>
      {form && (
        <>
          <WageFields value={form} onChange={setForm} errorId="staff-wage-error" invalid={!!error} />
          <div className="flex justify-end gap-space-sm">
            <CancelBtn onClose={() => (setForm(null), setError(null))} label="Thôi" />
            <button type="button" disabled={busy} onClick={() => void save()} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:opacity-60">
              Lưu lương
            </button>
          </div>
        </>
      )}
      <FieldError id="staff-wage-error" msg={error ?? undefined} />
    </div>
  )
}
const fmtRate = (n: number) => `${new Intl.NumberFormat('vi-VN').format(n)}đ/giờ`

function AttendanceDeviceBox({ user }: { user: StaffUser }) {
  const [device, setDevice] = useState(user.attendanceDevice ?? null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function reset() {
    setBusy(true)
    setError(null)
    try {
      await resetAttendanceDevice(user.id)
      setDevice(null)
      setMsg('Đã bỏ máy cũ. Lần chấm công tiếp theo sẽ gắn máy mới.')
    } catch (err) {
      setError(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div aria-label="Máy chấm công" className="mt-space-sm flex flex-wrap items-center justify-between gap-space-sm rounded-xl bg-surface-container-low p-space-sm">
      <div className="flex items-start gap-2">
        <Icon name="smartphone" size={20} className="text-on-surface-variant" />
        <div>
          <p className="text-body-sm font-semibold text-on-surface">Máy chấm công</p>
          <p className="text-caption text-on-surface-variant">
            {device ? `${device.label ?? 'Thiết bị'}${device.boundAt ? ` · gắn từ ${fmtDate(device.boundAt)}` : ''}` : 'Chưa gắn máy: lần chấm công đầu tiên sẽ gắn máy đang dùng'}
          </p>
          {msg && (
            <p role="status" className="text-caption text-emerald-400">
              {msg}
            </p>
          )}
          {error && (
            <p role="alert" className="text-caption text-error">
              {error}
            </p>
          )}
        </div>
      </div>
      {device && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void reset()}
          className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 text-body-sm font-semibold text-primary hover:bg-surface-container-high disabled:cursor-wait disabled:opacity-60"
        >
          {busy ? 'Đang đổi…' : 'Đổi máy chấm công'}
        </button>
      )}
    </div>
  )
}
