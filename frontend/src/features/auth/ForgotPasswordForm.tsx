import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { forgotPassword, resetPassword, verifyResetCode } from '../../api/auth'
import { Icon } from '../../components/Icon'
import { OtpCodeInput } from '../../components/OtpCodeInput'
import type { OtpStatus } from '../../components/OtpCodeInput'
import { emptyOtp } from '../../utils/stitch'
import { useCountdown } from '../../hooks/useCountdown'
import { EMAIL_RE, PASSWORD_RULES } from '../../utils/validators'
import { GlassAlert, GlassButton, GlassField, GlassPage, glassCardClass, glassLinkClass } from './GlassAuth'

// Màn hình Quên mật khẩu (UC-06), theo Stitch "Quên Mật Khẩu - Điểm Hẹn CRM (Desktop 1440)"
// projects/2005663056981468792/screens/164afb3ab09542e88fa09319b9058e1f — thẻ kính tối như màn Đăng nhập.
// Bước 1 (đúng Stitch): nhập Gmail → POST /auth/forgot-password (luôn 200, không lộ email nào đã đăng ký)
// Bước 2 (trang riêng, giống màn Xác minh Email): đủ 6 số tự gửi POST /auth/verify-reset-code
//   → đúng: 6 ô gộp thành ✓ rồi sang bước 3; sai: rung + xoá ô + báo lỗi
// Bước 3: mật khẩu mới → POST /auth/reset-password (gửi kèm mã đã kiểm tra)
// Bước 4: thành công → về đăng nhập

type Step = 'email' | 'code' | 'password' | 'done'
type Notice = { tone: 'error' | 'info'; content: string } | null
type ResetErrors = { newPassword?: string[]; confirmPassword?: string }

const DEFAULT_ERROR = 'Có lỗi xảy ra, vui lòng thử lại.'
const NETWORK_ERROR = 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.'

// Giảm chuyển động (hoặc jsdom không có matchMedia) → rút ngắn thời gian chờ hiệu ứng
const reducedMotion = () =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
const wrongClearMs = () => (reducedMotion() ? 300 : 700)
const successDelayMs = () => (reducedMotion() ? 300 : 1100)

type Props = {
  initialEmail?: string
  onBackToLogin?: () => void
}

export default function ForgotPasswordForm({ initialEmail = '', onBackToLogin }: Props) {
  const [step, setStep] = useState<Step>('email')
  const [email, setEmail] = useState(initialEmail)
  const [emailError, setEmailError] = useState<string | undefined>()
  const [digits, setDigits] = useState<string[]>(emptyOtp)
  const [otpStatus, setOtpStatus] = useState<OtpStatus>('idle')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [resetErrors, setResetErrors] = useState<ResetErrors>({})
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState(false)
  const [cooldown, setCooldown] = useCountdown(0) // resendAfter (60 giây)
  const focusOtp = useRef<((index: number) => void) | null>(null)
  const timers = useRef<number[]>([])
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), [])
  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms))
  }

  const sentTo = email.trim().toLowerCase()

  function clearCode() {
    setDigits(emptyOtp())
    setOtpStatus('idle')
    focusOtp.current?.(0)
  }

  // Mã sai: các ô rung + viền đỏ rồi tự xoá
  function wrongCode() {
    setOtpStatus('error')
    later(clearCode, wrongClearMs())
  }

  // Bước 1 + "Gửi lại mã": luôn 200 (không lộ email nào đã đăng ký)
  async function requestCode() {
    setBusy(true)
    try {
      const sent = await forgotPassword({ email: sentTo })
      setCooldown(sent.resendAfter)
      setDigits(emptyOtp())
      setOtpStatus('idle')
      setStep('code')
      setNotice({ tone: 'info', content: 'Nếu email đã đăng ký, mã đặt lại mật khẩu đã được gửi. Kiểm tra cả hộp thư Spam.' })
      focusOtp.current?.(0)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
        setStep('email')
        setEmailError(err.details[0]?.message ?? 'Email không hợp lệ.')
        setNotice(null)
      } else if (err instanceof ApiError && err.code === 'INTERNAL_ERROR') {
        setNotice({ tone: 'error', content: 'Không gửi được email đặt lại mật khẩu, vui lòng thử lại sau.' })
      } else if (err instanceof ApiError && err.code === 'NETWORK_ERROR') {
        setNotice({ tone: 'error', content: NETWORK_ERROR })
      } else {
        setNotice({ tone: 'error', content: DEFAULT_ERROR })
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleEmailSubmit(ev: FormEvent) {
    ev.preventDefault()
    if (busy) return
    setNotice(null)
    if (!email.trim()) return setEmailError('Vui lòng nhập Gmail.')
    if (!EMAIL_RE.test(email.trim())) return setEmailError('Email không hợp lệ.')
    setEmailError(undefined)
    await requestCode()
  }

  async function handleResend() {
    if (busy || cooldown > 0) return
    await requestCode()
  }

  // Bước 2: đủ 6 số là tự kiểm tra mã (không có nút)
  async function submitCode(code: string) {
    if (busy || otpStatus === 'success' || !/^\d{6}$/.test(code)) return
    setNotice(null)
    setBusy(true)
    setOtpStatus('busy')
    try {
      await verifyResetCode({ email: sentTo, code })
      setOtpStatus('success') // 6 ô gộp thành ✓ rồi mới sang trang mật khẩu mới
      later(() => {
        setOtpStatus('idle')
        setStep('password')
      }, successDelayMs())
    } catch (err) {
      setOtpStatus('idle')
      handleCodeError(err)
    } finally {
      setBusy(false)
    }
  }

  // Lỗi mã (dùng cho cả bước 2 và khi reset-password báo mã hết hạn ở bước 3)
  function handleCodeError(err: unknown) {
    if (!(err instanceof ApiError)) return setNotice({ tone: 'error', content: DEFAULT_ERROR })
    switch (err.code) {
      case 'VALIDATION_ERROR': {
        const codeDetail = err.details.find((d) => d.field === 'body.code')
        wrongCode()
        if (typeof codeDetail?.remainingAttempts === 'number') {
          setNotice({ tone: 'error', content: `Mã xác minh không đúng, còn ${codeDetail.remainingAttempts} lần thử.` })
        } else {
          setCooldown(0)
          setNotice({ tone: 'error', content: 'Mã đã hết hạn hoặc không tồn tại. Bấm "Gửi lại mã" để nhận mã mới.' })
        }
        return
      }
      case 'RATE_LIMITED':
        wrongCode()
        setCooldown(0)
        setNotice({ tone: 'error', content: 'Bạn đã nhập sai quá 5 lần. Bấm "Gửi lại mã" để nhận mã mới.' })
        return
      case 'NETWORK_ERROR':
        setNotice({ tone: 'error', content: NETWORK_ERROR })
        return
      default:
        setNotice({ tone: 'error', content: DEFAULT_ERROR })
    }
  }

  // Bước 3: đổi mật khẩu (gửi kèm mã đã kiểm tra ở bước 2)
  async function handleResetSubmit(ev: FormEvent) {
    ev.preventDefault()
    if (busy) return
    const errors: ResetErrors = {}
    const failed = PASSWORD_RULES.filter((r) => !r.test(newPassword)).map((r) => r.label)
    if (!newPassword) errors.newPassword = ['Vui lòng nhập mật khẩu mới.']
    else if (failed.length > 0) errors.newPassword = failed
    if (!confirmPassword) errors.confirmPassword = 'Vui lòng nhập lại mật khẩu mới.'
    else if (confirmPassword !== newPassword) errors.confirmPassword = 'Mật khẩu nhập lại không khớp.'
    setResetErrors(errors)
    setNotice(null)
    if (Object.keys(errors).length > 0) return
    setBusy(true)
    try {
      await resetPassword({ email: sentTo, code: digits.join(''), newPassword })
      setStep('done')
    } catch (err) {
      handleResetError(err)
    } finally {
      setBusy(false)
    }
  }

  function handleResetError(err: unknown) {
    if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
      const passwordErrors = err.details.filter((d) => d.field === 'body.newPassword' && d.message).map((d) => d.message!)
      if (passwordErrors.length > 0) return setResetErrors({ newPassword: passwordErrors })
    }
    // Mã hết hiệu lực trong lúc đặt mật khẩu (quá 10 phút / đã bị dùng) → quay lại trang nhập mã
    if (err instanceof ApiError && (err.code === 'VALIDATION_ERROR' || err.code === 'RATE_LIMITED')) {
      setStep('code')
      setDigits(emptyOtp())
      setCooldown(0)
      setNotice({ tone: 'error', content: 'Mã xác minh đã hết hiệu lực. Bấm "Gửi lại mã" để nhận mã mới.' })
      return
    }
    if (err instanceof ApiError && err.code === 'NETWORK_ERROR') return setNotice({ tone: 'error', content: NETWORK_ERROR })
    setNotice({ tone: 'error', content: DEFAULT_ERROR })
  }

  const banner = notice && (
    <GlassAlert tone={notice.tone} onClose={notice.tone === 'error' ? () => setNotice(null) : undefined}>
      {notice.content}
    </GlassAlert>
  )

  const backToLogin = (
    <div className="border-t border-white/12 pt-space-xs text-center">
      <button
        type="button"
        onClick={onBackToLogin}
        className="mt-3 inline-flex items-center gap-1.5 text-body-sm-medium text-slate-300 transition-colors hover:text-white hover:underline"
      >
        <Icon name="arrow_back" size={16} />
        <span>Quay lại Đăng nhập</span>
      </button>
    </div>
  )

  return (
    <GlassPage>
      <div key={step} className="animate-fade-slide-up relative z-10 mx-auto w-full max-w-[480px]">
        <section className={glassCardClass}>
          {step === 'email' && (
            <>
              <div className="space-y-2 pb-1 text-center">
                <h1 className="text-[26px] font-bold tracking-tight text-white sm:text-[28px]">Quên mật khẩu</h1>
                <p className="text-body-sm text-slate-300">Nhập địa chỉ Gmail đã đăng ký để nhận mã xác minh đặt lại mật khẩu.</p>
                <p className="text-caption text-slate-400">Đăng nhập bằng số điện thoại, không có Gmail: nhờ quầy hoặc quản lý đặt lại mật khẩu.</p>
              </div>
              <form onSubmit={handleEmailSubmit} noValidate className="space-y-space-md">
                <GlassField
                  id="forgot-email"
                  label="Địa chỉ Email"
                  placeholder="Nhập Gmail"
                  error={emailError}
                  inputProps={{
                    type: 'email',
                    autoComplete: 'email',
                    autoFocus: true,
                    value: email,
                    onChange: (e) => setEmail(e.target.value),
                  }}
                />
                <GlassButton busy={busy} busyLabel="Đang gửi mã...">
                  Gửi mã xác minh
                </GlassButton>
              </form>
              {banner}
              {backToLogin}
            </>
          )}

          {step === 'code' && (
            <>
              <div className="space-y-2 pb-1 text-center">
                <h1 className="text-[26px] font-bold tracking-tight text-white sm:text-[28px]">Nhập mã xác minh</h1>
                <p className="text-body-sm text-slate-300">
                  Mã xác minh gồm 6 chữ số đã được gửi đến địa chỉ Gmail{' '}
                  <strong className="font-semibold break-words text-white">{sentTo}</strong>.{' '}
                  <button type="button" onClick={() => setStep('email')} className={glassLinkClass}>
                    Nhập email khác
                  </button>
                </p>
              </div>
              <div className="mt-2" aria-busy={busy}>
                <OtpCodeInput
                  label="Nhập 6 chữ số mã xác minh"
                  digits={digits}
                  onChange={setDigits}
                  onComplete={(code) => void submitCode(code)}
                  status={otpStatus}
                  autoFocus
                  focusRef={focusOtp}
                  successText="Mã xác minh hợp lệ"
                />
              </div>
              {busy && <p className="sr-only" role="status">Đang kiểm tra mã...</p>}
              {banner}
              <p className="pt-1 text-center text-body-sm text-slate-300">
                Chưa nhận được mã?
                <button
                  type="button"
                  onClick={handleResend}
                  disabled={busy || cooldown > 0}
                  className={`ml-1 ${glassLinkClass} disabled:cursor-not-allowed disabled:text-red-300/60 disabled:no-underline`}
                >
                  Gửi lại mã
                </button>
                {cooldown > 0 && <span className="ml-1 font-mono text-[13px] opacity-80">({cooldown}s)</span>}
              </p>
              {backToLogin}
            </>
          )}

          {step === 'password' && (
            <>
              <div className="space-y-2 pb-1 text-center">
                <h1 className="text-[26px] font-bold tracking-tight text-white sm:text-[28px]">Đặt mật khẩu mới</h1>
                <p className="text-body-sm text-slate-300">
                  Tạo mật khẩu mới cho tài khoản <strong className="font-semibold break-words text-white">{sentTo}</strong>.
                </p>
              </div>
              <form onSubmit={handleResetSubmit} noValidate className="space-y-space-md">
                <GlassField
                  id="newPassword"
                  label="Mật khẩu mới"
                  placeholder="Mật khẩu mới"
                  password
                  toggleLabel="mật khẩu mới"
                  error={resetErrors.newPassword}
                  inputProps={{
                    autoComplete: 'new-password',
                    autoFocus: true,
                    value: newPassword,
                    onChange: (e) => setNewPassword(e.target.value),
                  }}
                />
                <GlassField
                  id="confirmNewPassword"
                  label="Xác nhận mật khẩu mới"
                  placeholder="Xác nhận mật khẩu mới"
                  password
                  toggleLabel="mật khẩu xác nhận"
                  error={resetErrors.confirmPassword}
                  inputProps={{ autoComplete: 'new-password', value: confirmPassword, onChange: (e) => setConfirmPassword(e.target.value) }}
                />
                <GlassButton busy={busy} busyLabel="Đang đổi mật khẩu...">
                  Đổi mật khẩu
                </GlassButton>
              </form>
              {banner}
              {backToLogin}
            </>
          )}

          {step === 'done' && (
            <div role="status" className="space-y-space-md text-center">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-300 text-slate-950 shadow-[0_0_40px_rgba(110,231,183,0.35)]">
                <Icon name="check" size={34} />
              </div>
              <div className="space-y-2">
                <h1 className="text-[26px] font-bold tracking-tight text-white sm:text-[28px]">Đổi mật khẩu thành công</h1>
                <p className="text-body-sm text-slate-300">
                  Các thiết bị khác đã được đăng xuất để đảm bảo an toàn. Hãy đăng nhập lại bằng mật khẩu mới.
                </p>
              </div>
              <form
                onSubmit={(ev) => {
                  ev.preventDefault()
                  onBackToLogin?.()
                }}
              >
                <GlassButton busy={false} busyLabel="">
                  Đăng nhập ngay
                </GlassButton>
              </form>
            </div>
          )}
        </section>
      </div>
    </GlassPage>
  )
}
