import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ApiError } from '../../api/client'
import { register } from '../../api/auth'
import type { CodeSent } from '../../api/auth'
import { useCountdown } from '../../hooks/useCountdown'
import { EMAIL_RE, PASSWORD_RULES, isVnPhone } from '../../utils/validators'
import { GlassAlert, GlassButton, GlassField, GlassTitle, glassLinkClass } from './GlassAuth'

// Mặt sau thẻ lật: Đăng ký hội viên (UC-01 bước 1), theo Stitch
// "Đăng Nhập Hội Viên - Điểm Hẹn CRM (Desktop 1440)" (screens/e33aba4060d842a89dce016eb447f411), Back Face.
// Chỉ 5 ô như thiết kế. Đồng ý điều khoản (UC-65, acceptTerms bắt buộc = true): bấm "Đăng ký" là đồng ý,
// có dòng chú thích ngay dưới nút. Không gửi storeId: 1 quán → backend tự gán; nhiều quán → khách chọn quán sau.

type Values = { fullName: string; phone: string; email: string; password: string; confirmPassword: string }
type Field = keyof Values
type FieldErrors = Partial<Record<Field, string[]>>

const API_FIELDS: Field[] = ['fullName', 'phone', 'email', 'password']
const DEFAULT_ERROR = 'Có lỗi xảy ra, vui lòng thử lại.'

function validate(v: Values): FieldErrors {
  const e: FieldErrors = {}
  const name = v.fullName.trim()
  if (!name) e.fullName = ['Vui lòng nhập họ tên.']
  else if (name.length < 2 || name.length > 100) e.fullName = ['Họ tên từ 2 đến 100 ký tự.']
  if (!v.phone.trim()) e.phone = ['Vui lòng nhập số điện thoại.']
  else if (!isVnPhone(v.phone.trim())) e.phone = ['Số điện thoại không hợp lệ.']
  if (!v.email.trim()) e.email = ['Vui lòng nhập email.']
  else if (!EMAIL_RE.test(v.email.trim())) e.email = ['Email không hợp lệ.']
  if (!v.password) e.password = ['Vui lòng nhập mật khẩu.']
  else {
    // Liệt kê từng quy tắc chưa đạt (RegisterRequest.password trong auth.yaml)
    const failed = PASSWORD_RULES.filter((r) => !r.test(v.password)).map((r) => r.label)
    if (failed.length) e.password = failed
  }
  if (!v.confirmPassword) e.confirmPassword = ['Vui lòng xác nhận mật khẩu.']
  else if (v.confirmPassword !== v.password) e.confirmPassword = ['Mật khẩu xác nhận không khớp.']
  return e
}

type Props = {
  onRegistered?: (sent: CodeSent) => void // 201 → sang màn nhập mã
  onLogin?: () => void // lật về mặt Đăng nhập
}

export default function RegisterForm({ onRegistered, onLogin }: Props) {
  const [values, setValues] = useState<Values>({ fullName: '', phone: '', email: '', password: '', confirmPassword: '' })
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<ReactNode>(null)
  const [submitting, setSubmitting] = useState(false)
  const [cooldown, setCooldown] = useCountdown(0) // 429 RATE_LIMITED.retryAfter

  const text = (field: Field) => (ev: { target: { value: string } }) => setValues((s) => ({ ...s, [field]: ev.target.value }))

  async function handleSubmit(ev: FormEvent) {
    ev.preventDefault()
    if (submitting || cooldown > 0) return
    setFormError(null)

    const errors = validate(values)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    setSubmitting(true)
    try {
      const sent = await register({
        fullName: values.fullName.trim(),
        email: values.email.trim(),
        phone: values.phone.trim(),
        password: values.password,
        acceptTerms: true, // UC-65: đồng ý qua dòng chú thích dưới nút "Đăng ký"
        marketingOptIn: false, // không có ô nhận tin khuyến mãi trên thiết kế → không đăng ký
      })
      onRegistered?.(sent)
    } catch (err) {
      if (err instanceof ApiError) handleApiError(err)
      else setFormError(DEFAULT_ERROR)
    } finally {
      setSubmitting(false)
    }
  }

  // Rẽ nhánh theo error.code (+ details[0].reason), không theo message
  function handleApiError(err: ApiError) {
    const reason = err.details[0]?.reason
    switch (err.code) {
      case 'VALIDATION_ERROR': {
        // details[].field = "body.password"; mật khẩu có thể có nhiều phần tử (mỗi quy tắc 1 dòng)
        const fe: FieldErrors = {}
        for (const d of err.details) {
          const key = d.field?.split('.').pop() as Field | undefined
          if (key && API_FIELDS.includes(key) && d.message) (fe[key] ??= []).push(d.message)
        }
        setFieldErrors(fe)
        setFormError('Thông tin chưa hợp lệ, vui lòng kiểm tra lại.')
        return
      }
      case 'DUPLICATE':
        if (reason === 'EMAIL_TAKEN') {
          setFieldErrors({ email: ['Email đã được đăng ký.'] })
          setFormError(
            <span>
              Email đã tồn tại: <strong>{values.email.trim().toLowerCase()}</strong>. Vui lòng{' '}
              <button type="button" onClick={onLogin} className="font-semibold underline">
                đăng nhập
              </button>{' '}
              hoặc dùng email khác.
            </span>,
          )
        } else if (reason === 'PHONE_HAS_COUNTER_PROFILE') {
          setFieldErrors({ phone: ['Số điện thoại đã có hồ sơ tại quán.'] })
          setFormError('Số điện thoại này đã có hồ sơ tại quán. Vui lòng nhờ nhân viên kích hoạt tài khoản tại quầy để giữ điểm tích luỹ.')
        } else if (reason === 'PHONE_TAKEN') {
          setFieldErrors({ phone: ['Số điện thoại đã thuộc tài khoản khác.'] })
          setFormError('Số điện thoại đã được dùng cho một tài khoản khác. Nếu quán đã tạo tài khoản cho bạn, hãy đăng nhập bằng số này.')
        } else {
          setFormError('Thông tin đã tồn tại, vui lòng kiểm tra lại.')
        }
        return
      case 'RATE_LIMITED': {
        const retryAfter = Number(err.details[0]?.retryAfter)
        setCooldown(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60)
        return
      }
      case 'INTERNAL_ERROR':
        setFormError('Không gửi được email xác thực, vui lòng thử lại sau.')
        return
      case 'NETWORK_ERROR':
        setFormError('Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.')
        return
      default:
        setFormError(DEFAULT_ERROR)
    }
  }

  return (
    <>
      <GlassTitle>Đăng ký hội viên</GlassTitle>

      <form onSubmit={handleSubmit} noValidate className="space-y-space-md">
        <div className="space-y-3.5">
          <GlassField
            id="reg-fullName"
            label="Họ và tên"
            placeholder="Họ và tên"
            error={fieldErrors.fullName}
            inputProps={{ autoComplete: 'name', value: values.fullName, onChange: text('fullName') }}
          />
          <GlassField
            id="reg-phone"
            label="Số điện thoại"
            placeholder="Số điện thoại"
            error={fieldErrors.phone}
            inputProps={{ type: 'tel', autoComplete: 'tel', value: values.phone, onChange: text('phone') }}
          />
          <GlassField
            id="reg-email"
            label="Địa chỉ Email"
            placeholder="Nhập Gmail"
            error={fieldErrors.email}
            inputProps={{ type: 'email', autoComplete: 'email', value: values.email, onChange: text('email') }}
          />
          <GlassField
            id="reg-password"
            label="Mật khẩu"
            placeholder="Nhập mật khẩu"
            error={fieldErrors.password}
            inputProps={{ type: 'password', autoComplete: 'new-password', value: values.password, onChange: text('password') }}
          />
          <GlassField
            id="reg-confirmPassword"
            label="Xác nhận mật khẩu"
            placeholder="Xác nhận mật khẩu"
            error={fieldErrors.confirmPassword}
            inputProps={{ type: 'password', autoComplete: 'new-password', value: values.confirmPassword, onChange: text('confirmPassword') }}
          />
        </div>

        <GlassButton busy={submitting} busyLabel="Đang đăng ký..." disabled={cooldown > 0}>
          Đăng ký
        </GlassButton>
        <p className="text-center text-caption text-slate-400">
          Bấm “Đăng ký” là bạn đồng ý với Thể lệ tích điểm, Điều khoản dịch vụ và Chính sách quyền riêng tư của Điểm Hẹn Club.
        </p>
      </form>

      {formError && (
        <GlassAlert tone="error" onClose={() => setFormError(null)}>
          {formError}
        </GlassAlert>
      )}
      {cooldown > 0 && <GlassAlert tone="error">Bạn thao tác quá nhanh. Vui lòng đợi {cooldown} giây rồi thử lại.</GlassAlert>}

      <div className="pt-space-xs text-center">
        <p className="text-body-sm text-slate-300">
          Đã có tài khoản?
          <button type="button" onClick={onLogin} className={`ml-1 ${glassLinkClass}`}>
            Đăng nhập
          </button>
        </p>
      </div>
    </>
  )
}
