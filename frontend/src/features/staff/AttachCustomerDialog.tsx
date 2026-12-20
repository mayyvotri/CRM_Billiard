import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { attachCustomer } from '../../api/invoices'
import { Icon } from '../../components/Icon'
import { isVnPhone } from '../../utils/validators'
import { fmtDateTime, fmtPoints, fmtTime } from '../customer/format'
import { Banner, CancelBtn, FieldError, Modal } from '../admin/adminUi'
import { genericError, inputCls } from '../admin/adminUiUtils'

// UC-62 Gắn khách vào hóa đơn đã thanh toán (việc "HĐ đã xuất chưa gắn khách" trên M36, TC-M36-12).
// Stitch chưa vẽ hộp thoại này → dùng khung hộp thoại chung. Staff chỉ gắn được trong 24h kể từ khi thanh toán;
// điểm do backend tính theo cấu hình hiệu lực tại lúc thanh toán. Idempotency-Key giữ nguyên khi bấm lại.

const fmtVnd = (n: number) => `${fmtPoints(n)}đ`

export type AttachTarget = { id: string; invoiceCode: string; totalAmount: number; paidAt: string | null; attachDeadline: string | null }

type Props = {
  invoice: AttachTarget
  onClose: () => void
  onDone: (message: string) => void
  onAuth: (err: unknown) => boolean
}

const ERRORS: Record<string, string> = {
  ATTACH_WINDOW_EXPIRED: 'Đã quá 24h kể từ khi xuất hóa đơn. Chỉ Boss được gắn khách cho hóa đơn này.',
  ALREADY_ATTACHED: 'Hóa đơn đã được gắn hội viên (có thể ở quầy khác).',
  NOT_PAID: 'Hóa đơn chưa thanh toán, không gắn khách ở đây được.',
}

export default function AttachCustomerDialog({ invoice, onClose, onDone, onAuth }: Props) {
  const [phone, setPhone] = useState('')
  const [fieldError, setFieldError] = useState<string | undefined>()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const keyRef = useRef<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    const p = phone.trim()
    if (!isVnPhone(p)) {
      setFieldError('Nhập số điện thoại hội viên hợp lệ (10 số, bắt đầu bằng 0)')
      return
    }
    setFieldError(undefined)
    setBusy(true)
    setError(null)
    keyRef.current ??= crypto.randomUUID()
    try {
      const r = await attachCustomer(invoice.id, { phone: p }, keyRef.current)
      const who = r.customer ? `${r.customer.fullName} (${r.customer.customerCode})` : 'hội viên'
      onDone(`Đã gắn ${who} vào hóa đơn #${invoice.invoiceCode}${r.pointsEarned > 0 ? `, cộng ${fmtPoints(r.pointsEarned)} điểm` : ''}.`)
    } catch (err) {
      if (onAuth(err)) return
      // Lỗi nghiệp vụ → cho phép thử lại với SĐT khác bằng key mới
      keyRef.current = null
      const d = err instanceof ApiError ? err.details[0] : undefined
      if (err instanceof ApiError && err.code === 'NOT_FOUND' && d?.field === 'body.phone') setFieldError('Số điện thoại không thuộc hội viên nào')
      else if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') setFieldError(d?.message ?? err.message)
      else setError((d?.reason && ERRORS[d.reason]) || genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Gắn hội viên vào hóa đơn"
      subtitle={`#${invoice.invoiceCode} • ${fmtVnd(invoice.totalAmount)}${invoice.paidAt ? ` • thanh toán ${fmtTime(invoice.paidAt)}` : ''}`}
      icon="person_add"
      iconCls="bg-blue-600 text-white"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy} className="cursor-pointer rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-on-primary disabled:opacity-60">
            {busy ? 'Đang gắn…' : 'Gắn hội viên'}
          </button>
        </>
      }
    >
      <p className="flex items-start gap-2 rounded-xl bg-secondary-fixed/50 px-space-md py-space-sm text-caption text-on-surface">
        <Icon name="schedule" size={16} className="mt-0.5 text-secondary" />
        <span>
          Hội viên được tích điểm hồi tố theo cấu hình điểm tại thời điểm thanh toán.
          {invoice.attachDeadline ? ` Hạn gắn khách: ${fmtDateTime(invoice.attachDeadline)}.` : ''}
        </span>
      </p>
      <label className="block text-body-sm font-medium">
        Số điện thoại hội viên <span className="text-error">*</span>
        <input
          type="tel"
          inputMode="tel"
          autoFocus
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Ví dụ: 0912345678"
          aria-invalid={Boolean(fieldError) || undefined}
          aria-describedby={fieldError ? 'attach-phone-err' : undefined}
          className={`mt-1 ${inputCls(Boolean(fieldError))}`}
        />
        <FieldError id="attach-phone-err" msg={fieldError} />
      </label>
      <Banner msg={error} />
    </Modal>
  )
}
