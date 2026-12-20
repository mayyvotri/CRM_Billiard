import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, saveTokens } from '../../api/client'
import { resendVerificationCode, verifyEmail } from '../../api/auth'
import type { AuthUser } from '../../api/auth'
import { Icon } from '../../components/Icon'
import { OtpCodeInput } from '../../components/OtpCodeInput'
import type { OtpStatus } from '../../components/OtpCodeInput'
import { emptyOtp } from '../../utils/stitch'
import { useCountdown } from '../../hooks/useCountdown'
import { GlassAlert, GlassPage, glassCardClass, glassLinkClass } from './GlassAuth'

// Màn hình Xác minh Email (UC-01 bước 2), theo Stitch "Xác Minh Tài Khoản Email - Điểm Hẹn CRM (Desktop 1440)"
// projects/2005663056981468792/screens/17bbf9df989b4bea91c73ffa27386978 — thẻ kính tối như màn Đăng nhập.

const RESEND_COOLDOWN = 60 // giây, theo YAML: 1 lần / 60 giây
const DEFAULT_ERROR = 'Có lỗi xảy ra, vui lòng thử lại.'

type Notice = { tone: 'error' | 'info'; content: ReactNode } | null

// Giảm chuyển động (hoặc jsdom trong test không có matchMedia) → rút ngắn thời gian chờ hiệu ứng
const reducedMotion = () =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
// Thời gian theo phần tử #406: sai → rung rồi xoá sau 700ms; đúng → gộp thành ✓ rồi mới chuyển màn
const wrongClearMs = () => (reducedMotion() ? 300 : 700)
const successDelayMs = () => (reducedMotion() ? 300 : 1100)

type Props = {
  email: string
  initialCooldown?: number // 60 khi vừa đăng ký (mã vừa gửi); 0 khi đến từ màn Login
  onVerified?: (user: AuthUser) => void
  onLogin?: () => void // "Quay lại Đăng nhập" / email đã xác thực
}

export default function VerifyEmailForm({
  email,
  initialCooldown = RESEND_COOLDOWN,
  onVerified,
  onLogin,
}: Props) {
  const [digits, setDigits] = useState<string[]>(emptyOtp)
  const [notice, setNotice] = useState<Notice>(null)
  const [submitting, setSubmitting] = useState(false)
  const [resending, setResending] = useState(false)
  const [cooldown, setCooldown] = useCountdown(initialCooldown)
  const focusOtp = useRef<((index: number) => void) | null>(null)

  const [otpStatus, setOtpStatus] = useState<OtpStatus>('idle')
  // Hẹn giờ của hiệu ứng (xoá ô sau khi rung / chuyển màn sau dấu ✓): huỷ khi rời màn
  const timers = useRef<number[]>([])
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), [])
  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms))
  }

  function reset() {
    setDigits(emptyOtp())
    setOtpStatus('idle')
    focusOtp.current?.(0)
  }

  // Mã sai: các ô rung + viền đỏ, rồi tự xoá và đưa con trỏ về ô đầu
  function wrongCode() {
    setOtpStatus('error')
    later(reset, wrongClearMs())
  }

  // Nhập/dán đủ 6 số là tự gửi xác minh (không có nút): đúng → vào luôn, sai → báo lỗi + xoá ô
  async function submitCode(code: string) {
    if (submitting || otpStatus === 'success') return
    if (!/^\d{6}$/.test(code)) {
      setNotice({ tone: 'error', content: 'Vui lòng nhập đủ 6 chữ số.' })
      return
    }
    setNotice(null)
    setSubmitting(true)
    setOtpStatus('busy')
    try {
      const tokens = await verifyEmail({ email, code })
      saveTokens(tokens, true)
      setOtpStatus('success') // 6 ô gộp thành dấu ✓, xong mới vào hệ thống
      later(() => onVerified?.(tokens.user), successDelayMs())
    } catch (err) {
      setOtpStatus('idle')
      handleVerifyError(err)
    } finally {
      setSubmitting(false)
    }
  }

  // Rẽ nhánh theo error.code (+ details), không theo message
  function handleVerifyError(err: unknown) {
    if (!(err instanceof ApiError)) return setNotice({ tone: 'error', content: DEFAULT_ERROR })
    const detail = err.details[0]
    switch (err.code) {
      case 'VALIDATION_ERROR':
        wrongCode()
        if (typeof detail?.remainingAttempts === 'number') {
          setNotice({ tone: 'error', content: `Mã xác nhận không đúng, còn ${detail.remainingAttempts} lần thử.` })
        } else {
          // Mã hết hạn / không tồn tại → cho gửi lại ngay
          setCooldown(0)
          setNotice({
            tone: 'error',
            content: 'Mã xác nhận đã hết hạn hoặc không tồn tại. Vui lòng bấm "Gửi lại mã" để nhận mã mới.',
          })
        }
        return
      case 'RATE_LIMITED':
        wrongCode()
        setCooldown(0)
        setNotice({ tone: 'error', content: 'Bạn đã nhập sai quá 5 lần. Vui lòng bấm "Gửi lại mã" để nhận mã mới.' })
        return
      case 'INVALID_STATE':
        setNotice({
          tone: 'error',
          content: (
            <span>
              Email đã được xác thực.{' '}
              <button type="button" onClick={onLogin} className="font-semibold underline">
                Đăng nhập
              </button>
            </span>
          ),
        })
        return
      case 'DUPLICATE':
        setNotice({
          tone: 'error',
          content: 'Số điện thoại vừa được một tài khoản khác sử dụng. Vui lòng quay lại đăng ký với số khác.',
        })
        return
      case 'NETWORK_ERROR':
        setNotice({ tone: 'error', content: 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.' })
        return
      default:
        setNotice({ tone: 'error', content: DEFAULT_ERROR })
    }
  }

  async function handleResend() {
    if (resending || cooldown > 0) return
    setResending(true)
    try {
      await resendVerificationCode({ email })
      reset()
      setCooldown(RESEND_COOLDOWN)
      setNotice({ tone: 'info', content: 'Đã gửi mã mới tới email của bạn.' })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'RATE_LIMITED') {
        const retryAfter = Number(err.details[0]?.retryAfter)
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : RESEND_COOLDOWN
        setCooldown(wait)
        setNotice({ tone: 'error', content: `Vui lòng đợi ${wait} giây trước khi yêu cầu mã mới.` })
      } else if (err instanceof ApiError && err.code === 'NETWORK_ERROR') {
        setNotice({ tone: 'error', content: 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.' })
      } else {
        setNotice({ tone: 'error', content: 'Không gửi lại được mã, vui lòng thử lại sau.' })
      }
    } finally {
      setResending(false)
    }
  }

  return (
    <GlassPage>
      <div className="animate-fade-slide-up relative z-10 mx-auto w-full max-w-[480px]">
        <section className={glassCardClass}>
          <div className="space-y-2 pb-1 text-center">
            <h1 className="text-[26px] font-bold tracking-tight text-white sm:text-[28px]">Xác minh Email</h1>
            <p className="text-body-sm text-slate-300">
              Mã xác minh gồm 6 chữ số đã được gửi đến địa chỉ Gmail{' '}
              <strong className="font-semibold break-words text-white">{email}</strong>.
            </p>
          </div>

          <div className="mt-2" aria-busy={submitting}>
            <OtpCodeInput
              label="Nhập 6 chữ số mã OTP"
              digits={digits}
              onChange={setDigits}
              onComplete={(code) => void submitCode(code)}
              status={otpStatus}
              autoFocus
              focusRef={focusOtp}
              successText="Xác minh thành công"
            />
          </div>
          {/* Đang kiểm tra mã: các ô nhấp nhô; dòng chữ cho trình đọc màn hình */}
          {submitting && <p className="sr-only" role="status">Đang xác minh...</p>}

          {notice && (
            <GlassAlert tone={notice.tone} onClose={notice.tone === 'error' ? () => setNotice(null) : undefined}>
              {notice.content}
            </GlassAlert>
          )}

          {/* Gửi lại mã: khoá + đếm ngược (59s) trong thời gian chờ */}
          <div className="pt-1 text-center">
            <p className="text-body-sm text-slate-300">
              Chưa nhận được mã?
              <button
                type="button"
                onClick={handleResend}
                disabled={resending || cooldown > 0}
                className={`ml-1 ${glassLinkClass} disabled:cursor-not-allowed disabled:text-red-300/60 disabled:no-underline`}
              >
                {resending ? 'Đang gửi...' : 'Gửi lại mã'}
              </button>
              {cooldown > 0 && <span className="ml-1 font-mono text-[13px] opacity-80">({cooldown}s)</span>}
            </p>
          </div>

          <div className="border-t border-white/12 pt-space-xs text-center">
            <button
              type="button"
              onClick={onLogin}
              className="mt-3 inline-flex items-center gap-1.5 text-body-sm-medium text-slate-300 transition-colors hover:text-white hover:underline"
            >
              <Icon name="arrow_back" size={16} />
              <span>Quay lại Đăng nhập</span>
            </button>
          </div>
        </section>
      </div>
    </GlassPage>
  )
}
