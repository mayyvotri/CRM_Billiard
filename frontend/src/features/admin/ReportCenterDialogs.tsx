import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError } from '../../api/client'
import { downloadReportExport, getReportExport, startReportExport, updateReportSchedule } from '../../api/reports'
import type { ExportScope, ReportExportJob, ReportFilters, ReportSchedule, ReportScheduleInput } from '../../api/reports'
import { Icon } from '../../components/Icon'
import { fmtPoints } from '../customer/format'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Hộp thoại M31: xuất báo cáo (UC-59, chạy nền có tiến trình) và lập lịch gửi tự động qua Gmail.

const SCOPES: { value: ExportScope; label: string }[] = [
  { value: 'REVENUE', label: 'Doanh thu tổng hợp (bàn, F&B, khu vực, theo ngày)' },
  { value: 'SHIFTS', label: 'Đối soát doanh thu theo ca' },
  { value: 'CUSTOMERS', label: 'Khách mới & khách quay lại' },
  { value: 'CHURN', label: 'Danh sách khách lâu không ghé (SĐT đã che)' },
  { value: 'POINTS', label: 'Báo cáo sử dụng điểm & quà tặng đã đổi' },
  { value: 'VOUCHERS', label: 'Hiệu quả voucher theo chiến dịch' },
]
const FORMATS = [
  { value: 'xlsx' as const, label: 'Microsoft Excel', hint: 'Định dạng .xlsx tiêu chuẩn', icon: 'table_view' },
  { value: 'csv' as const, label: 'CSV Comma', hint: 'Định dạng .csv tách dấu phẩy', icon: 'description' },
]

function ScopeChecks({ value, onChange, name }: { value: ExportScope[]; onChange: (v: ExportScope[]) => void; name: string }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-body-sm-medium text-on-surface">{name}</legend>
      {SCOPES.map((s) => (
        <label key={s.value} className="flex cursor-pointer items-center gap-2.5 rounded-lg bg-surface-container-low px-3 py-2 text-body-sm text-on-surface">
          <input
            type="checkbox"
            checked={value.includes(s.value)}
            onChange={(e) => onChange(e.target.checked ? SCOPES.map((x) => x.value).filter((x) => x === s.value || value.includes(x)) : value.filter((x) => x !== s.value))}
            className="h-4 w-4 accent-primary-container"
          />
          {s.label}
        </label>
      ))}
    </fieldset>
  )
}

function FormatPicker({ value, onChange }: { value: 'xlsx' | 'csv'; onChange: (v: 'xlsx' | 'csv') => void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-body-sm-medium text-on-surface">Định dạng file xuất:</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {FORMATS.map((f) => (
          <label
            key={f.value}
            className={`flex cursor-pointer items-center gap-3 rounded-xl p-3 ring-1 ${value === f.value ? 'bg-primary-container/5 ring-2 ring-primary-container' : 'ring-surface-container-highest'}`}
          >
            <input type="radio" name="format" value={f.value} checked={value === f.value} onChange={() => onChange(f.value)} className="sr-only" />
            <Icon name={f.icon} size={22} className={value === f.value ? 'text-primary-container' : 'text-outline'} />
            <span>
              <span className="block text-body-sm-medium text-on-surface">{f.label}</span>
              <span className="text-caption text-on-surface-variant">{f.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export function ExportDialog({
  filters,
  pollMs = 1000,
  onClose,
  onDone,
  onAuthError,
}: {
  filters: ReportFilters
  pollMs?: number
  onClose: () => void
  onDone: (filename: string) => void
  onAuthError: (err: unknown) => boolean
}) {
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx')
  const [scopes, setScopes] = useState<ExportScope[]>(['REVENUE', 'SHIFTS'])
  const [job, setJob] = useState<ReportExportJob | null>(null)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const running = job !== null && job.status === 'PROCESSING'

  async function finish(j: ReportExportJob) {
    const { blob, filename } = await downloadReportExport(j.id)
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    window.URL.revokeObjectURL(url)
    onDone(filename)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!scopes.length || running) return
    setError(null)
    try {
      let j = await startReportExport({ format, scopes, filters })
      setJob(j)
      // Theo dõi tiến trình tới khi xong (Hủy bỏ / đóng hộp thoại → dừng theo dõi)
      while (j.status === 'PROCESSING') {
        await new Promise((r) => setTimeout(r, pollMs))
        if (!alive.current) return
        j = await getReportExport(j.id)
        if (!alive.current) return
        setJob(j)
      }
      if (j.status === 'FAILED') {
        setError('Tạo file báo cáo thất bại, vui lòng thử lại.')
        setJob(null)
        return
      }
      await finish(j)
    } catch (err) {
      if (!alive.current || onAuthError(err)) return
      setJob(null)
      setError(err instanceof ApiError && err.code === 'VALIDATION_ERROR' ? 'Bộ lọc hoặc phạm vi xuất không hợp lệ.' : genericError(err, 'Bạn không có quyền xuất báo cáo.'))
    }
  }

  return (
    <Modal
      title="Xuất báo cáo tài chính & dữ liệu"
      subtitle="Xuất dữ liệu sổ sách CRM theo bộ lọc đang chọn"
      icon="download"
      iconCls="bg-primary-container text-secondary-container"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button
            type="submit"
            disabled={!scopes.length || running}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon name="download" size={18} /> Tải xuống ngay (.{format})
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <FormatPicker value={format} onChange={setFormat} />
      <ScopeChecks name="Phạm vi dữ liệu kết xuất:" value={scopes} onChange={setScopes} />
      {!scopes.length && <p className="text-caption text-error">Chọn ít nhất 1 phạm vi dữ liệu để xuất.</p>}
      {job && (
        <div role="status" className="space-y-2 rounded-xl bg-surface-container-low p-3">
          <div className="flex justify-between text-body-sm">
            <span className="text-on-surface">Đang tạo file báo cáo ({fmtPoints(job.rowCount)} dòng dữ liệu)...</span>
            <span className="font-bold text-primary">{job.progress}%</span>
          </div>
          <div role="progressbar" aria-label="Tiến trình xuất báo cáo" aria-valuenow={job.progress} aria-valuemin={0} aria-valuemax={100} className="h-2 rounded-full bg-surface-container">
            <div className="h-2 rounded-full bg-primary-container transition-all" style={{ width: `${job.progress}%` }} />
          </div>
          <p className="text-caption text-on-surface-variant">Hệ thống sẽ tự động tải xuống trình duyệt khi hoàn tất.</p>
        </div>
      )}
    </Modal>
  )
}

const FREQS = [
  { value: 'DAILY' as const, label: 'Hằng ngày (số liệu trong ngày)' },
  { value: 'WEEKLY' as const, label: 'Hằng tuần – thứ Hai (7 ngày trước)' },
  { value: 'MONTHLY' as const, label: 'Hằng tháng – ngày 1 (tháng trước)' },
]

export function ScheduleDialog({
  initial,
  onClose,
  onSaved,
  onAuthError,
}: {
  initial: ReportSchedule | null
  onClose: () => void
  onSaved: (s: ReportSchedule) => void
  onAuthError: (err: unknown) => boolean
}) {
  const [form, setForm] = useState<ReportScheduleInput>({
    enabled: initial?.enabled ?? true,
    time: initial?.time ?? '23:00',
    frequency: initial?.frequency ?? 'DAILY',
    recipients: initial?.recipients ?? [],
    format: initial?.format ?? 'xlsx',
    scopes: initial?.scopes ?? ['REVENUE', 'SHIFTS'],
  })
  const [recipients, setRecipients] = useState((initial?.recipients ?? []).join(', '))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const list = recipients.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
    const errs: Record<string, string> = {}
    if (form.enabled && !list.length) errs.recipients = 'Nhập ít nhất 1 email nhận báo cáo'
    else if (list.some((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x))) errs.recipients = 'Email người nhận không hợp lệ'
    if (!form.scopes.length) errs.scopes = 'Chọn ít nhất 1 phạm vi dữ liệu'
    setErrors(errs)
    if (Object.keys(errs).length) return
    setSaving(true)
    setBanner(null)
    try {
      onSaved(await updateReportSchedule({ ...form, recipients: list }))
    } catch (err) {
      if (onAuthError(err)) return
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.details?.length) {
        setErrors(Object.fromEntries(err.details.map((d) => [String(d.field).replace(/^body\./, '').split('.')[0], d.message ?? 'Không hợp lệ'])))
      } else setBanner(genericError(err, 'Bạn không có quyền lập lịch gửi báo cáo.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Lập lịch gửi báo cáo tự động"
      subtitle="Gửi Gmail kèm file báo cáo theo giờ Việt Nam"
      icon="schedule_send"
      iconCls="bg-tertiary-fixed text-on-tertiary-fixed-variant"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={saving} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:opacity-50">
            {saving ? 'Đang lưu...' : 'Lưu lịch gửi'}
          </button>
        </>
      }
    >
      <Banner msg={banner} />
      <label className="flex cursor-pointer items-center justify-between rounded-xl bg-surface-container-low px-3 py-2.5 text-body-sm-medium text-on-surface">
        Bật gửi tự động
        <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="h-5 w-5 accent-primary-container" />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-body-sm-medium text-on-surface">
          Giờ gửi
          <input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} className={`mt-1 ${inputCls(Boolean(errors.time))}`} />
          <FieldError id="sch-time" msg={errors.time} />
        </label>
        <label className="text-body-sm-medium text-on-surface">
          Tần suất
          <select value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value as ReportScheduleInput['frequency'] })} className={`mt-1 ${inputCls()}`}>
            {FREQS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div>
        <label htmlFor="sch-recipients" className="text-body-sm-medium text-on-surface">
          Email người nhận (tối đa 10, cách nhau bằng dấu phẩy)
        </label>
        <input
          id="sch-recipients"
          value={recipients}
          onChange={(e) => setRecipients(e.target.value)}
          aria-invalid={Boolean(errors.recipients)}
          aria-describedby={errors.recipients ? 'sch-recipients-err' : undefined}
          className={`mt-1 ${inputCls(Boolean(errors.recipients))}`}
        />
        <FieldError id="sch-recipients-err" msg={errors.recipients} />
      </div>
      <FormatPicker value={form.format} onChange={(f) => setForm({ ...form, format: f })} />
      <ScopeChecks name="Phạm vi dữ liệu gửi kèm:" value={form.scopes} onChange={(s) => setForm({ ...form, scopes: s })} />
      <FieldError id="sch-scopes" msg={errors.scopes} />
      {initial?.lastSentAt && <p className="text-caption text-on-surface-variant">Lần gửi gần nhất: {new Date(initial.lastSentAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</p>}
    </Modal>
  )
}
