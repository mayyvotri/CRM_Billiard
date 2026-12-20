import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { closeShift, getShiftSummary } from '../../api/shifts'
import type { PendingInvoice, Shift, ShiftSummary } from '../../api/shifts'
import { Icon } from '../../components/Icon'
import { fmtPoints, fmtTime } from '../customer/format'
import { Banner, CancelBtn, FieldError, Modal } from '../admin/adminUi'
import { genericError, inputCls } from '../admin/adminUiUtils'

// UC-B03 Kết ca & bàn giao tiền (nút "Kết ca" F4 trên M36). Thiết kế Stitch chưa vẽ hộp thoại này:
// dùng khung hộp thoại chung của hệ thống. Tổng thu theo phương thức do backend tính (TC-M15-07);
// còn HĐ lưu tạm → cảnh báo, phải tick "Vẫn kết ca" (TC-M36-18).

const fmtVnd = (n: number) => `${fmtPoints(n)}đ`

type Props = { shiftId: string; onClose: () => void; onClosed: (shift: Shift) => void; onAuth: (err: unknown) => boolean }

export default function ShiftCloseDialog({ shiftId, onClose, onClosed, onAuth }: Props) {
  const [data, setData] = useState<{ shift: Shift; summary: ShiftSummary } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [counted, setCounted] = useState('')
  const [note, setNote] = useState('')
  const [force, setForce] = useState(false)
  const [pending, setPending] = useState<PendingInvoice[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const ctrl = new AbortController()
    getShiftSummary(shiftId, ctrl.signal)
      .then((d) => setData(d))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || onAuth(err)) return
        setLoadError(genericError(err))
      })
    return () => ctrl.abort()
  }, [shiftId, onAuth])

  const summary = data?.summary
  const pendingList = pending ?? summary?.pendingInvoices ?? []
  const countedNum = Number(counted)
  const diff = counted.trim() && Number.isInteger(countedNum) && summary ? countedNum - summary.cash : null

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !summary) return
    if (!counted.trim() || !Number.isInteger(countedNum) || countedNum < 0) {
      setFieldError('Nhập số tiền mặt thực đếm (số nguyên VND, không âm)')
      return
    }
    setFieldError(undefined)
    if (pendingList.length && !force) {
      setError('Còn hóa đơn đang lưu tạm. Xử lý hóa đơn hoặc tick "Vẫn kết ca" để tiếp tục.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      onClosed(await closeShift(shiftId, { countedCash: countedNum, note: note.trim(), force }))
    } catch (err) {
      if (onAuth(err)) return
      const d = err instanceof ApiError ? err.details[0] : undefined
      if (d?.reason === 'PENDING_INVOICES') {
        setPending((d.invoices as PendingInvoice[]) ?? [])
        setError(err instanceof ApiError ? err.message : null)
      } else setError(genericError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Kết ca & bàn giao thu ngân"
      subtitle={data ? `${data.shift.name}${data.shift.code ? ` • ${data.shift.code}` : ''} • bắt đầu ${fmtTime(data.shift.startAt)}` : 'Đang tải tổng kết ca…'}
      icon="logout"
      iconCls="bg-amber-500 text-white"
      wide
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={busy || !summary} className="cursor-pointer rounded-lg bg-amber-500 px-4 py-2 text-body-sm font-semibold text-white disabled:opacity-60">
            {busy ? 'Đang kết ca…' : 'Xác nhận kết ca'}
          </button>
        </>
      }
    >
      <Banner msg={loadError} />
      {summary && (
        <>
          <section aria-label="Tổng thu trong ca" className="grid grid-cols-2 gap-space-sm sm:grid-cols-4">
            {(
              [
                ['Tiền mặt', summary.cash],
                ['Chuyển khoản', summary.transfer],
                ['Thẻ', summary.card],
                ['Khác', summary.other],
              ] as const
            ).map(([label, v]) => (
              <div key={label} className="rounded-xl bg-surface-container-low p-space-sm">
                <p className="text-caption text-on-surface-variant">{label}</p>
                <p className="text-body-semibold text-on-surface">{fmtVnd(v)}</p>
              </div>
            ))}
          </section>
          <p className="flex items-center justify-between rounded-xl bg-primary-fixed/50 px-space-md py-space-sm text-body-sm">
            <span>
              Tổng thu ({summary.invoiceCount} hóa đơn đã thanh toán, đã trừ hoàn tiền)
            </span>
            <strong className="text-headline-sm text-primary">{fmtVnd(summary.totalRevenue)}</strong>
          </p>

          {pendingList.length > 0 && (
            <div role="alert" className="animate-slide-down space-y-space-xs rounded-xl bg-secondary-fixed/60 p-space-md text-body-sm text-on-surface">
              <p className="flex items-center gap-2 font-semibold">
                <Icon name="warning" size={18} className="text-secondary" /> Còn {pendingList.length} hóa đơn đang lưu tạm
              </p>
              <ul className="list-inside list-disc text-caption">
                {pendingList.map((p) => (
                  <li key={p.id}>
                    #{p.invoiceCode}
                    {p.tableCode ? ` • bàn ${p.tableCode}` : ''} • {fmtVnd(p.totalAmount)}
                  </li>
                ))}
              </ul>
              <label className="flex cursor-pointer items-center gap-2 text-caption">
                <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> Vẫn kết ca (hóa đơn lưu tạm chuyển cho ca sau xử lý)
              </label>
            </div>
          )}

          <div className="grid grid-cols-1 gap-space-md sm:grid-cols-2">
            <label className="block text-body-sm font-medium">
              Tiền mặt thực đếm (VNĐ) <span className="text-error">*</span>
              <input
                inputMode="numeric"
                value={counted}
                onChange={(e) => setCounted(e.target.value)}
                aria-invalid={Boolean(fieldError) || undefined}
                aria-describedby={fieldError ? 'counted-err' : undefined}
                className={`mt-1 ${inputCls(Boolean(fieldError))}`}
              />
              <FieldError id="counted-err" msg={fieldError} />
            </label>
            <div className="text-body-sm font-medium">
              Chênh lệch tiền mặt
              <p
                aria-label="Chênh lệch tiền mặt"
                className={`mt-1 rounded-lg px-3.5 py-2.5 font-semibold ${diff === null ? 'bg-surface-container-low text-on-surface-variant' : diff === 0 ? 'bg-primary-fixed text-on-primary-fixed' : 'bg-error-container text-on-error-container'}`}
              >
                {diff === null ? '—' : diff === 0 ? 'Khớp 0đ' : `${diff > 0 ? 'Thừa +' : 'Thiếu −'}${fmtVnd(Math.abs(diff))}`}
              </p>
            </div>
          </div>
          <label className="block text-body-sm font-medium">
            Ghi chú bàn giao
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Ví dụ: thiếu tiền lẻ, chuyển két cho ca sau…" className={`mt-1 ${inputCls()}`} />
          </label>
        </>
      )}
      <Banner msg={error} />
    </Modal>
  )
}
