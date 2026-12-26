import { useState } from 'react'
import type { FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { ApiError, saveTokens } from '../../api/client'
import { changeTempPassword, login, loginTwoFactor } from '../../api/auth'
import type { AccountType, AuthTokens, AuthUser, CodeSent, LoginId, LoginInvite } from '../../api/auth'
import { GoogleButton } from '../../components/GoogleButton'
import { mmss } from '../../utils/stitch'
import { useCountdown } from '../../hooks/useCountdown'
import { useGoogleSignIn } from '../../hooks/useGoogleSignIn'
import { Icon } from '../../components/Icon'
import { promptInstall, useInstallMode } from '../../pwa/installPrompt'
import { IosInstallHelp } from '../customer/AccountMenu'
import { EMAIL_RE, PASSWORD_RULES, isVnPhone } from '../../utils/validators'
import { getProfile, setInitialPhone } from '../../api/profile'
import { GlassAlert, GlassButton, GlassDivider, GlassField, GlassPage, GlassTitle, glassCardClass, glassLinkClass } from './GlassAuth'
import RegisterForm from './RegisterForm'

// Màn hình Đăng nhập (UC-02 + nút Google UC-03) + Đăng ký (UC-01) trên một thẻ lật 3D, theo Stitch
// "Đăng Nhập Hội Viên - Điểm Hẹn CRM (Desktop 1440)": projects/2005663056981468792/screens/e33aba4060d842a89dce016eb447f411
// Mặt trước = Đăng nhập, mặt sau = Đăng ký (RegisterForm). "Đăng ký ngay" / "Đăng nhập" lật thẻ.

type Field = 'email' | 'password'
type FieldErrors = Partial<Record<Field, string>>

const DEFAULT_ERROR = 'Có lỗi xảy ra, vui lòng thử lại.'

// Ô đăng nhập nhận cả SĐT (nhân viên, khách không có Gmail) lẫn email
const toLoginId = (value: string): LoginId => (isVnPhone(value.trim()) ? { phone: value.trim() } : { email: value.trim() })

function validate(account: string, password: string): FieldErrors {
  const e: FieldErrors = {}
  if (!account.trim()) e.email = 'Vui lòng nhập số điện thoại hoặc email.'
  else if (!isVnPhone(account.trim()) && !EMAIL_RE.test(account.trim())) e.email = 'Số điện thoại hoặc email không hợp lệ.'
  if (!password) e.password = 'Vui lòng nhập mật khẩu.'
  return e
}

// Đổi lỗi API thành thông báo tiếng Việt, rẽ nhánh theo error.code (+ details[0].reason)
function errorMessage(err: ApiError): string {
  const reason = err.details[0]?.reason
  switch (err.code) {
    case 'VALIDATION_ERROR':
      return 'Thông tin chưa hợp lệ, vui lòng kiểm tra lại.'
    case 'UNAUTHENTICATED':
      return 'Số điện thoại / email hoặc mật khẩu không đúng. Vui lòng kiểm tra lại.'
    case 'INVALID_STATE':
      return reason === 'EMAIL_NOT_VERIFIED'
        ? 'Email chưa được xác thực. Vui lòng nhập mã xác thực đã gửi tới email.'
        : DEFAULT_ERROR
    case 'ACCOUNT_LOCKED':
      return reason === 'ACCOUNT_DISABLED'
        ? 'Tài khoản đã bị khoá, vui lòng liên hệ quán.'
        : reason === 'TEMP_PASSWORD_EXPIRED'
          ? 'Mã đăng nhập (mật khẩu tạm) đã hết hạn. Vui lòng nhờ quán cấp lại.'
          : 'Sai mật khẩu nhiều lần. Tài khoản đang tạm khóa, vui lòng thử lại sau.'
    case 'NETWORK_ERROR':
      return 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.'
    default:
      return DEFAULT_ERROR
  }
}

type Mode = 'login' | 'register'

type Props = {
  invite?: LoginInvite | null // nhân viên / khách vừa quét mã QR quán đưa: hiện mã OTP + điền sẵn
  initialMode?: Mode // 'register': mở sẵn mặt Đăng ký (vd quay lại từ màn nhập mã)
  onSuccess?: (user: AuthUser) => void // đăng nhập mật khẩu hoặc Google thành công
  onNeedVerify?: (email: string) => void // 409 EMAIL_NOT_VERIFIED → màn nhập mã
  onForgotPassword?: () => void
  onRegistered?: (sent: CodeSent) => void // đăng ký 201 → màn nhập mã
}

// Chỉ chạy hiệu ứng lật khi trình duyệt hỗ trợ và người dùng không bật "giảm chuyển động"
// (jsdom trong test không có matchMedia → đổi mặt ngay)
const canAnimate = () =>
  typeof window.matchMedia === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches

export default function LoginForm({ initialMode = 'login', onRegistered, ...loginProps }: Props) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [flipping, setFlipping] = useState(false) // đang lật: giữ cả 2 mặt trong DOM

  const flipTo = (next: Mode) => {
    if (next === mode) return
    setMode(next)
    setFlipping(canAnimate())
  }

  // Mặt đang hiện: relative (quyết định chiều cao thẻ); mặt còn lại: absolute, inert (không focus/đọc được)
  const face = (m: Mode, back: boolean) =>
    `${glassCardClass} w-full backface-hidden ${back ? 'rotate-y-180' : ''} ${mode === m ? 'relative' : 'absolute inset-x-0 top-0'}`

  return (
    <GlassPage>
      <div className="animate-fade-slide-up relative z-10 mx-auto w-full max-w-[480px] perspective-[1200px]">
        <div
          onTransitionEnd={(e) => {
            if (e.target === e.currentTarget) setFlipping(false)
          }}
          className={`relative w-full transform-3d transition-transform duration-700 ease-[cubic-bezier(0.4,0.2,0.2,1)] ${
            mode === 'register' ? 'rotate-y-180' : ''
          }`}
        >
          {(mode === 'login' || flipping) && (
            <section aria-label="Đăng nhập" inert={mode !== 'login'} className={face('login', false)}>
              <LoginFace {...loginProps} onRegister={() => flipTo('register')} />
            </section>
          )}
          {(mode === 'register' || flipping) && (
            <section aria-label="Đăng ký hội viên" inert={mode !== 'register'} className={face('register', true)}>
              <RegisterForm onRegistered={onRegistered} onLogin={() => flipTo('login')} />
            </section>
          )}
        </div>
      </div>
    </GlassPage>
  )
}

// ===== Mặt trước: Đăng nhập =====

type LoginFaceProps = Omit<Props, 'initialMode' | 'onRegistered'> & { onRegister: () => void }

function LoginFace({ invite, onSuccess, onNeedVerify, onForgotPassword, onRegister }: LoginFaceProps) {
  const [email, setEmail] = useState(invite?.phone ?? '') // SĐT hoặc email
  const [password, setPassword] = useState(invite?.code ?? '')
  const [remember, setRemember] = useState(true) // Stitch: mặc định đã tích
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [lockLeft, setLockLeft] = useCountdown(0) // 423 TOO_MANY_FAILED_LOGINS → đếm ngược tới lockedUntil
  // M32: bước phụ sau khi mật khẩu đúng – đổi mật khẩu tạm (nhân viên) / nhập mã 2 lớp (Boss)
  const [challenge, setChallenge] = useState<Challenge | null>(null)

  // Số vừa là nhân viên vừa là khách, trùng mật khẩu (409 CHOOSE_ACCOUNT) → người dùng chọn tài khoản muốn vào
  const [choosing, setChoosing] = useState(false)
  const [accountType, setAccountType] = useState<AccountType | undefined>()
  const [isCustomer, setIsCustomer] = useState(false) // mật khẩu tạm của khách → hiện dòng đồng ý điều khoản

  const google = useGoogleSignIn({ remember, onSuccess })
  const [googleErrorClosed, setGoogleErrorClosed] = useState<string | null>(null)

  const finish = (tokens: AuthTokens) => {
    saveTokens(tokens, remember)
    onSuccess?.(tokens.user)
  }

  const challengeForm = challenge && (
    <ChallengeForm
      kind={challenge}
      account={email.trim()}
      accountType={accountType}
      showTerms={isCustomer}
      currentPassword={password}
      onDone={finish}
      onTwoFactor={() => setChallenge('twoFactor')}
      onBack={(msg) => {
        setChallenge(null)
        setPassword('')
        setFormError(msg ?? null)
      }}
    />
  )
  if (challenge === 'twoFactor') return challengeForm

  function handleSubmit(ev: FormEvent) {
    ev.preventDefault()
    void signIn()
  }

  async function signIn(type?: AccountType) {
    if (submitting) return
    setFormError(null)
    setChoosing(false)
    setAccountType(type)

    const errors = validate(email, password)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    setSubmitting(true)
    try {
      const tokens = await login({ ...toLoginId(email), password, ...(type && { accountType: type }) })
      setLockLeft(0)
      finish(tokens)
    } catch (err) {
      if (!(err instanceof ApiError)) {
        setFormError(DEFAULT_ERROR)
        return
      }
      const detail = err.details[0]
      // VALIDATION_ERROR: details[].field = "body.email" → lỗi dưới ô Email
      if (err.code === 'VALIDATION_ERROR') {
        const fe: FieldErrors = {}
        for (const d of err.details) {
          const key = d.field?.split('.').pop()
          if (key === 'phone' && d.message) fe.email = d.message
          if ((key === 'email' || key === 'password') && d.message) fe[key] = d.message
        }
        setFieldErrors(fe)
      }
      if (err.code === 'INVALID_STATE' && detail?.reason === 'EMAIL_NOT_VERIFIED') {
        onNeedVerify?.(email.trim())
      }
      if (err.code === 'INVALID_STATE' && detail?.reason === 'CHOOSE_ACCOUNT') {
        setChoosing(true)
        return
      }
      // M32: mật khẩu tạm → form đổi mật khẩu; Boss bật 2FA → ô nhập mã
      if (err.code === 'INVALID_STATE' && detail?.reason === 'PASSWORD_CHANGE_REQUIRED') {
        setIsCustomer(detail.role === 'CUSTOMER')
        setChallenge('changePassword')
        return
      }
      if (err.code === 'INVALID_STATE' && detail?.reason === 'TWO_FACTOR_REQUIRED') {
        setChallenge('twoFactor')
        return
      }
      // Tạm khoá: banner vàng đếm ngược thay cho banner đỏ
      if (
        err.code === 'ACCOUNT_LOCKED' &&
        detail?.reason === 'TOO_MANY_FAILED_LOGINS' &&
        typeof detail.lockedUntil === 'string'
      ) {
        const seconds = Math.ceil((new Date(detail.lockedUntil).getTime() - Date.now()) / 1000)
        if (seconds > 0) {
          setLockLeft(seconds)
          return
        }
      }
      setFormError(errorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const googleError = google.error && google.error !== googleErrorClosed ? google.error : null

  return (
    <>
      <GlassTitle>Đăng nhập</GlassTitle>
      {invite && <InviteCard invite={invite} />}
      {/* Đăng nhập đúng bằng mã tạm → popup bắt đổi mật khẩu, chưa đổi thì chưa vào được ứng dụng */}
      {challenge === 'changePassword' &&
        createPortal(
          <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/85 backdrop-blur-sm">
            <div className="flex min-h-full items-center justify-center p-space-md">
              <div role="dialog" aria-modal="true" aria-label="Đổi mật khẩu tạm" className={`${glassCardClass} animate-fade-slide-up w-full max-w-[440px]`}>
                {challengeForm}
              </div>
            </div>
          </div>,
          document.body,
        )}

      {choosing && createPortal(<ChooseAccountDialog onChoose={(t) => void signIn(t)} onClose={() => setChoosing(false)} />, document.body)}

      <form onSubmit={handleSubmit} noValidate className="space-y-space-md">
        <GlassField
          id="email"
          label="Số điện thoại hoặc Email"
          placeholder="Số điện thoại hoặc Gmail"
          error={fieldErrors.email}
          inputProps={{ type: 'text', autoComplete: 'username', autoCapitalize: 'none', spellCheck: false, value: email, onChange: (e) => setEmail(e.target.value) }}
        />
        <GlassField
          id="password"
          label="Mật khẩu"
          placeholder="Nhập mật khẩu"
          password
          error={fieldErrors.password}
          inputProps={{ autoComplete: 'current-password', value: password, onChange: (e) => setPassword(e.target.value) }}
        />

        <div className="flex items-center justify-between gap-4 pt-1">
          <label htmlFor="remember" className="flex cursor-pointer items-center gap-2 select-none">
            <input
              id="remember"
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="h-4 w-4 cursor-pointer rounded accent-red-500"
            />
            <span className="text-body-sm text-slate-300">Ghi nhớ đăng nhập</span>
          </label>
          <button
            type="button"
            onClick={onForgotPassword}
            className="text-body-sm-medium text-red-300 transition-colors hover:text-red-200 hover:underline"
          >
            Quên mật khẩu?
          </button>
        </div>

        <GlassButton busy={submitting} busyLabel="Đang đăng nhập...">
          Đăng nhập
        </GlassButton>
      </form>

      {formError && (
        <GlassAlert tone="error" onClose={() => setFormError(null)}>
          {formError}
        </GlassAlert>
      )}
      {googleError && (
        <GlassAlert tone="error" onClose={() => setGoogleErrorClosed(googleError)}>
          {googleError}
        </GlassAlert>
      )}
      {lockLeft > 0 && (
        <GlassAlert tone="warning">
          Tài khoản tạm khóa 15 phút do nhập sai 5 lần liên tiếp. Thời gian mở khóa còn lại:{' '}
          <span className="font-mono text-[14px] font-bold text-amber-900">{mmss(lockLeft)}</span>
        </GlassAlert>
      )}

      <GlassDivider>hoặc tiếp tục với</GlassDivider>
      <GoogleButton onCredential={google.signIn} appearance="glass" disabled={google.busy} />
      {/* UC-65: tài khoản mới tạo bằng Google không có ô tick → đồng ý qua dòng chú thích (backend ghi consents) */}
      <p className="text-center text-caption text-slate-400">
        Tiếp tục với Google là bạn đồng ý với Thể lệ tích điểm, Điều khoản dịch vụ và Chính sách quyền riêng tư của Điểm Hẹn Club.
      </p>

      <div className="pt-space-xs text-center">
        <p className="text-body-sm text-slate-300">
          Chưa có tài khoản?
          <button type="button" onClick={onRegister} className={`ml-1 ${glassLinkClass}`}>
            Đăng ký ngay
          </button>
        </p>
        <p className="mt-1 text-caption text-slate-400">Không có Gmail? Đến quầy để nhân viên mở tài khoản bằng số điện thoại.</p>
      </div>
      <InstallAppButton />
    </>
  )
}

// ===== Vừa quét mã QR: SĐT + mã OTP 6 số (đã điền sẵn vào 2 ô bên dưới) =====
function InviteCard({ invite }: { invite: LoginInvite }) {
  const [expired] = useState(() => invite.expiresAt <= Date.now())
  if (expired) return <GlassAlert tone="warning">Mã đăng nhập này đã hết hạn. Vui lòng nhờ quán tạo mã QR mới.</GlassAlert>
  const until = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }).format(invite.expiresAt)
  return (
    <section aria-label="Mã đăng nhập lần đầu" className="rounded-xl border border-white/20 bg-white/10 p-space-md text-center">
      <p className="text-body-sm text-slate-300">
        Mã đăng nhập của số <strong className="text-white">{invite.phone}</strong>
      </p>
      <p className="my-1 font-mono text-[34px] leading-tight font-bold tracking-[0.25em] text-white">{invite.code}</p>
      <p className="text-caption text-slate-300">Dùng được đến {until}. Bấm Đăng nhập rồi đặt mật khẩu của riêng bạn.</p>
    </section>
  )
}

// ===== Một số có cả tài khoản nhân viên và khách, cùng mật khẩu =====
function ChooseAccountDialog({ onChoose, onClose }: { onChoose: (t: AccountType) => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-space-md backdrop-blur-sm">
      <div role="dialog" aria-modal="true" aria-label="Chọn tài khoản" className={`${glassCardClass} animate-fade-slide-up w-full max-w-[400px]`}>
        <GlassTitle>Chọn tài khoản</GlassTitle>
        <p className="-mt-2 text-center text-body-sm text-slate-300">Số điện thoại này có 2 tài khoản. Bạn muốn vào tài khoản nào?</p>
        <button type="button" onClick={() => onChoose('STAFF')} className="flex h-12 w-full cursor-pointer items-center justify-center rounded-[12px] border border-white/20 bg-white/10 font-semibold text-white transition-colors hover:bg-white/20">
          Nhân viên
        </button>
        <button type="button" onClick={() => onChoose('CUSTOMER')} className="flex h-12 w-full cursor-pointer items-center justify-center rounded-[12px] border border-white/20 bg-white/10 font-semibold text-white transition-colors hover:bg-white/20">
          Khách hàng
        </button>
        <p className="text-center text-body-sm">
          <button type="button" onClick={onClose} className={glassLinkClass}>
            Quay lại
          </button>
        </p>
      </div>
    </div>
  )
}

// ===== Nút "Cài ứng dụng" (PWA) ngay ở màn Đăng nhập =====
// Chỉ hiện khi trình duyệt cho cài: Chrome / Edge / Android (bản build có service worker, vd link Vercel)
// hoặc iPhone / iPad chưa cài. Đã cài / đang mở từ app / npm run dev → ẩn. Logic chung: pwa/installPrompt.ts.
function InstallAppButton() {
  const mode = useInstallMode()
  const [iosHelp, setIosHelp] = useState(false)
  if (!mode && !iosHelp) return null
  return (
    <>
      {mode && (
        <button
          type="button"
          onClick={() => (mode === 'prompt' ? void promptInstall() : setIosHelp(true))}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-[12px] border border-white/20 bg-white/5 text-body-sm-medium text-slate-100 transition-colors hover:border-white/35 hover:bg-white/10"
        >
          <Icon name="install_mobile" size={20} />
          Cài ứng dụng
        </button>
      )}
      {iosHelp && createPortal(<IosInstallHelp onClose={() => setIosHelp(false)} />, document.body)}
    </>
  )
}

// ===== M32: bước phụ của đăng nhập (trong cùng thẻ kính) =====

type Challenge = 'changePassword' | 'twoFactor'

function ChallengeForm({
  kind,
  account,
  accountType,
  showTerms,
  currentPassword,
  onDone,
  onTwoFactor,
  onBack,
}: {
  kind: Challenge
  account: string // SĐT hoặc email vừa đăng nhập
  accountType?: AccountType
  showTerms: boolean
  currentPassword: string
  onDone: (tokens: AuthTokens) => void
  onTwoFactor: () => void
  onBack: (msg?: string) => void
}) {
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [code, setCode] = useState('')
  const [errors, setErrors] = useState<{ newPassword?: string[]; confirm?: string; code?: string }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const isChange = kind === 'changePassword'

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault()
    if (submitting) return
    setFormError(null)

    // Validate phía client theo quy tắc mật khẩu / mã 6 số trong auth.yaml
    const e: typeof errors = {}
    if (isChange) {
      const failed = PASSWORD_RULES.filter((r) => !r.test(newPassword)).map((r) => r.label)
      if (failed.length) e.newPassword = failed
      else if (newPassword === currentPassword) e.newPassword = ['Mật khẩu mới phải khác mật khẩu tạm.']
      if (confirm !== newPassword) e.confirm = 'Mật khẩu nhập lại không khớp.'
    } else if (!/^\d{6}$/.test(code.trim())) {
      e.code = 'Mã xác thực gồm 6 chữ số.'
    }
    setErrors(e)
    if (Object.keys(e).length) return

    setSubmitting(true)
    try {
      const tokens = isChange
        ? await changeTempPassword({ ...toLoginId(account), ...(accountType && { accountType }), currentPassword, newPassword })
        : await loginTwoFactor({ email: account, code: code.trim() }) // 2 lớp chỉ có ở chủ quán (đăng nhập bằng email)
      onDone(tokens)
    } catch (err) {
      if (!(err instanceof ApiError)) return setFormError(DEFAULT_ERROR)
      const detail = err.details[0]
      if (err.code === 'INVALID_STATE' && detail?.reason === 'TWO_FACTOR_REQUIRED') return onTwoFactor()
      if (err.code === 'VALIDATION_ERROR') {
        const field = detail?.field?.split('.').pop()
        if (field === 'code') return setErrors({ code: detail?.message ?? 'Mã xác thực không đúng.' })
        if (field === 'newPassword') return setErrors({ newPassword: err.details.map((d) => d.message ?? '').filter(Boolean) })
      }
      if (err.code === 'RATE_LIMITED') return onBack('Bạn đã nhập sai mã quá 5 lần. Vui lòng đăng nhập lại để nhận mã mới.')
      if (err.code === 'UNAUTHENTICATED') return onBack('Mật khẩu tạm không còn đúng. Vui lòng đăng nhập lại.')
      setFormError(errorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <GlassTitle>{isChange ? 'Đổi mật khẩu tạm' : 'Nhập mã đăng nhập'}</GlassTitle>
      <p className="-mt-2 text-center text-body-sm text-slate-300">
        {isChange
          ? 'Tài khoản của bạn đang dùng mã tạm do quán cấp. Hãy đặt mật khẩu mới để tiếp tục, lần sau đăng nhập bằng mật khẩu này.'
          : `Mã 6 số đã được gửi tới ${account}. Mã có hiệu lực trong 10 phút.`}
      </p>

      <form onSubmit={handleSubmit} noValidate className="space-y-space-md">
        {isChange ? (
          <>
            <GlassField
              id="newPassword"
              label="Mật khẩu mới"
              placeholder="Mật khẩu mới"
              password
              toggleLabel="mật khẩu mới"
              error={errors.newPassword}
              inputProps={{ autoFocus: true, autoComplete: 'new-password', value: newPassword, onChange: (e) => setNewPassword(e.target.value) }}
            />
            <GlassField
              id="confirmPassword"
              label="Nhập lại mật khẩu mới"
              placeholder="Nhập lại mật khẩu mới"
              password
              toggleLabel="mật khẩu nhập lại"
              error={errors.confirm}
              inputProps={{ autoComplete: 'new-password', value: confirm, onChange: (e) => setConfirm(e.target.value) }}
            />
          </>
        ) : (
          <GlassField
            id="twoFactorCode"
            label="Mã xác thực"
            placeholder="Nhập mã 6 số"
            error={errors.code}
            inputProps={{
              inputMode: 'numeric',
              autoComplete: 'one-time-code',
              maxLength: 6,
              value: code,
              onChange: (e) => setCode(e.target.value.replace(/\D/g, '')),
            }}
          />
        )}

        <GlassButton busy={submitting} busyLabel={isChange ? 'Đang đổi mật khẩu...' : 'Đang xác thực...'}>
          {isChange ? 'Đổi mật khẩu & đăng nhập' : 'Xác nhận'}
        </GlassButton>
        {/* UC-65: khách mở tài khoản tại quầy đồng ý điều khoản qua dòng chú thích (backend ghi consents) */}
        {isChange && showTerms && (
          <p className="text-center text-caption text-slate-400">
            Đặt mật khẩu là bạn đồng ý với Thể lệ tích điểm, Điều khoản dịch vụ và Chính sách quyền riêng tư của Điểm Hẹn Club.
          </p>
        )}
      </form>

      {formError && (
        <GlassAlert tone="error" onClose={() => setFormError(null)}>
          {formError}
        </GlassAlert>
      )}

      <p className="text-center text-body-sm">
        <button type="button" onClick={() => onBack()} className={glassLinkClass}>
          Quay lại đăng nhập
        </button>
      </p>
    </>
  )
}

// ===== Khách chưa có SĐT (đăng ký bằng Google): bắt buộc cập nhật trước khi vào app (21/12/2026) =====
// SĐT dùng để khớp hoá đơn tại quầy (KiotViet) nên hỏi lại "Đây có phải số của bạn?" trước khi lưu (không gửi mã).

// 0912 345 678 / +84 912 345 678 → 0912345678 (để hiện lại cho khách xác nhận)
const tidyPhone = (v: string) => {
  const d = v.replace(/[\s.-]/g, '')
  return d.startsWith('+84') ? '0' + d.slice(3) : d.startsWith('84') && d.length === 11 ? '0' + d.slice(2) : d
}

export function PhoneRequiredForm({ user, onDone, onLogout }: { user: AuthUser; onDone: (user: AuthUser) => void; onLogout: () => void }) {
  const [phone, setPhone] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null) // số đang chờ khách xác nhận
  const [saving, setSaving] = useState(false)
  const isCustomer = user.role === 'CUSTOMER'

  function handleSubmit(ev: FormEvent) {
    ev.preventDefault()
    setFormError(null)
    const v = phone.trim()
    if (!v) return setError('Vui lòng nhập số điện thoại.')
    if (!isVnPhone(v)) return setError('Số điện thoại không hợp lệ.')
    setError(null)
    setConfirming(tidyPhone(v))
  }

  async function save() {
    if (!confirming || saving) return
    setSaving(true)
    try {
      const p = await setInitialPhone(confirming)
      onDone({ ...user, phone: p.phone })
    } catch (err) {
      setConfirming(null)
      const reason = err instanceof ApiError ? err.details[0]?.reason : undefined
      if (err instanceof ApiError && reason === 'PHONE_ALREADY_SET') {
        // Đã cập nhật ở thiết bị khác → lấy số đang lưu rồi vào app
        try {
          const p = await getProfile()
          return onDone({ ...user, phone: p.phone })
        } catch {
          return setFormError(DEFAULT_ERROR)
        }
      }
      if (err instanceof ApiError && reason === 'PHONE_TAKEN')
        return setError(
          isCustomer
            ? 'Số điện thoại này đã được dùng cho tài khoản tích điểm khác. Vui lòng nhập số khác hoặc liên hệ thu ngân.'
            : 'Số điện thoại này đã được dùng cho tài khoản khác. Vui lòng nhập số khác.',
        )
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') return setError(err.details[0]?.message ?? 'Số điện thoại không hợp lệ.')
      setFormError(err instanceof ApiError ? errorMessage(err) : DEFAULT_ERROR)
    } finally {
      setSaving(false)
    }
  }

  return (
    <GlassPage>
      <section aria-label="Cập nhật số điện thoại" className={`${glassCardClass} animate-fade-slide-up relative z-10 mx-auto w-full max-w-[480px]`}>
        <GlassTitle>Cập nhật số điện thoại</GlassTitle>
        <p className="-mt-2 text-center text-body-sm text-slate-300">
          Xin chào <strong className="text-white">{user.fullName}</strong>!{' '}
          {isCustomer
            ? 'Nhập số điện thoại bạn dùng khi thanh toán tại quầy để được tự động tích điểm vào tài khoản.'
            : 'Tài khoản của bạn chưa có số điện thoại. Vui lòng cập nhật để tiếp tục sử dụng hệ thống.'}
        </p>

        <form onSubmit={handleSubmit} noValidate className="space-y-space-md">
          <GlassField
            id="requiredPhone"
            label="Số điện thoại"
            placeholder="Nhập số điện thoại (vd 0912 345 678)"
            error={error ?? undefined}
            inputProps={{ type: 'tel', inputMode: 'tel', autoComplete: 'tel', value: phone, onChange: (e) => setPhone(e.target.value) }}
          />
          <GlassButton busy={saving} busyLabel="Đang lưu...">
            Tiếp tục
          </GlassButton>
        </form>

        {formError && (
          <GlassAlert tone="error" onClose={() => setFormError(null)}>
            {formError}
          </GlassAlert>
        )}

        <p className="text-center text-body-sm">
          <button type="button" onClick={onLogout} className={glassLinkClass}>
            Đăng xuất
          </button>
        </p>
      </section>

      {confirming &&
        createPortal(
          <PhoneConfirmDialog phone={confirming} customer={isCustomer} busy={saving} onConfirm={() => void save()} onCancel={() => setConfirming(null)} />,
          document.body,
        )}
    </GlassPage>
  )
}

function PhoneConfirmDialog({ phone, customer, busy, onConfirm, onCancel }: { phone: string; customer: boolean; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center p-4 sm:items-center">
      <div aria-hidden="true" className="animate-backdrop-in absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={busy ? undefined : onCancel} />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="phone-confirm-title"
        aria-describedby="phone-confirm-desc"
        className="animate-dialog-in relative w-full max-w-sm rounded-2xl bg-[#17131a] p-5 text-sm text-[#f8fafc] shadow-2xl ring-1 ring-white/10"
      >
        <p id="phone-confirm-title" className="text-center text-base font-bold">
          Đây có phải số điện thoại của bạn?
        </p>
        <p className="my-4 text-center font-mono text-[26px] font-bold tracking-wider text-white">{phone}</p>
        <div id="phone-confirm-desc" className="flex gap-3 rounded-xl border border-amber-300/40 bg-amber-400/10 p-3 text-[13px] leading-snug text-amber-100">
          <Icon name="warning" size={20} className="mt-0.5 text-amber-300" />
          {customer ? (
            <p>
              Số điện thoại này dùng để liên kết với <strong>tài khoản tích điểm</strong> tại quầy. Vui lòng nhập đúng số của bạn: nhập sai bạn sẽ
              không được cộng điểm, và muốn đổi lại phải xác nhận qua email.
            </p>
          ) : (
            <p>
              Số điện thoại này được gắn với <strong>tài khoản của bạn</strong> để liên hệ khi cần. Vui lòng nhập đúng số: muốn đổi lại phải xác
              nhận qua email.
            </p>
          )}
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <button type="button" onClick={onCancel} disabled={busy} className="cursor-pointer rounded-xl border border-white/20 py-2.5 font-semibold text-white hover:bg-white/10 disabled:opacity-60">
            Nhập lại
          </button>
          <button type="button" onClick={onConfirm} disabled={busy} autoFocus className="cursor-pointer rounded-xl bg-red-700 py-2.5 font-semibold text-white hover:bg-red-600 disabled:opacity-60">
            {busy ? 'Đang lưu...' : 'Đúng, số của tôi'}
          </button>
        </div>
      </div>
    </div>
  )
}
