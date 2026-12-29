import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { createCampaignDraft, getManagedCampaign, listManagedCampaigns, publishCampaign, updateManagedCampaign } from '../../api/campaigns'
import type { CampaignInput, ManagedCampaign } from '../../api/campaigns'
import { listTemplates, tableNote } from '../../api/vouchers'
import type { ManagedTemplate } from '../../api/vouchers'
import { Icon } from '../../components/Icon'
import { TZ, fmtDate, fmtPoints, fmtTime } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, FieldError, Modal } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'
import { WEEKDAY_LABEL, fromVnInput, toVnInput, weekdaysSelectedText, weekdaysText } from './campaignFormat'

// Màn M27 "Wizard tạo chiến dịch" 4 bước (Stitch a8ef82f5e7b84231a8b07600569a0593), UC-40/41/42 + xem trước UC-43.
// 1 Thông tin chung → 2 Voucher & Số lượng → 3 Thời gian & Khung giờ → 4 Xem lại & Công bố.
// - Tự lưu nháp lên server (2 giây sau lần sửa cuối, khi đã có tên) + nút "Lưu nháp"; id bản nháp nhớ trong localStorage
//   → mở lại wizard được hỏi "Tiếp tục bản nháp" (TC-M27-12). "Lịch sử bản nháp" liệt kê các nháp.
// - Sửa chiến dịch Sắp mở (M26 "Chỉnh sửa"): không tự lưu, bấm "Lưu thay đổi" ở bước 4 (backend kiểm tra đủ).
// - Bước 2 chỉ hiện mẫu voucher đang bật (TC-M27-06).
// - Bỏ so với Stitch: hình thức "Tặng tự động khi đặt cọc bàn" (chưa có module đặt bàn), ảnh banner, thông báo Zalo/SMS.

const AUTOSAVE_MS = 2000
const DRAFT_STORAGE_KEY = 'campaignWizard.lastDraftId'
const STEPS = [
  { title: 'Thông tin chung', hint: 'Tên, mã, mô tả & hình thức' },
  { title: 'Voucher & Số lượng', hint: 'Mẫu voucher, hạn mức đổi' },
  { title: 'Thời gian & Khung giờ', hint: 'Flash Drop, lịch tuần' },
  { title: 'Xem lại & Công bố', hint: 'Kiểm tra & kích hoạt' },
]

type Form = {
  name: string
  code: string
  description: string
  claimMode: 'FREE' | 'POINTS'
  pointsRequired: string
  voucherId: string
  totalQuantity: string
  maxClaimsPerCustomer: string
  start: string // datetime-local giờ VN
  end: string
  noEndDate: boolean
  flashEnabled: boolean
  openTime: string
  closeTime: string
  weekdays: number[]
}
type Errors = Partial<Record<keyof Form | 'flash', string>>
const EMPTY: Form = {
  name: '',
  code: '',
  description: '',
  claimMode: 'POINTS',
  pointsRequired: '',
  voucherId: '',
  totalQuantity: '',
  maxClaimsPerCustomer: '1',
  start: '',
  end: '',
  noEndDate: false,
  flashEnabled: false,
  openTime: '14:00',
  closeTime: '18:00',
  weekdays: [1, 2, 3, 4, 5],
}
function fromCampaign(c: ManagedCampaign): Form {
  return {
    name: c.name,
    code: c.code ?? '',
    description: c.description,
    claimMode: c.claimMode,
    pointsRequired: c.claimMode === 'POINTS' && c.pointsRequired ? String(c.pointsRequired) : '',
    voucherId: c.voucherId ?? '',
    totalQuantity: c.totalQuantity ? String(c.totalQuantity) : '',
    maxClaimsPerCustomer: String(c.maxClaimsPerCustomer ?? 1),
    start: toVnInput(c.claimStartAt),
    end: toVnInput(c.claimEndAt),
    noEndDate: c.noEndDate,
    flashEnabled: c.flashDrop.enabled,
    openTime: c.flashDrop.openTime ?? '14:00',
    closeTime: c.flashDrop.closeTime ?? '18:00',
    weekdays: c.flashDrop.enabled ? c.flashDrop.weekdays : [1, 2, 3, 4, 5],
  }
}
const posInt = (s: string) => (/^\d+$/.test(s) && Number(s) > 0 ? Number(s) : null)

// Dữ liệu gửi lên khi lưu: trường chưa hợp lệ gửi null để vẫn lưu nháp được
function toPayload(f: Form, withCode: boolean): CampaignInput {
  return {
    name: f.name.trim(),
    ...(withCode ? { code: f.code.trim() ? f.code.trim().toUpperCase() : null } : {}),
    description: f.description.trim(),
    claimMode: f.claimMode,
    pointsRequired: f.claimMode === 'POINTS' ? posInt(f.pointsRequired) : 0,
    voucherId: f.voucherId || null,
    totalQuantity: posInt(f.totalQuantity),
    maxClaimsPerCustomer: posInt(f.maxClaimsPerCustomer),
    claimStartAt: fromVnInput(f.start),
    claimEndAt: f.noEndDate ? null : fromVnInput(f.end),
    noEndDate: f.noEndDate,
    flashDrop: f.flashEnabled ? { enabled: true, openTime: f.openTime, closeTime: f.closeTime, weekdays: [...f.weekdays].sort((a, b) => a - b) } : { enabled: false, openTime: null, closeTime: null, weekdays: [] },
  }
}

function validateStep(step: number, f: Form): Errors {
  const e: Errors = {}
  if (step === 0) {
    if (!f.name.trim()) e.name = 'Nhập tên chiến dịch'
    else if (f.name.trim().length > 100) e.name = 'Tên chiến dịch tối đa 100 ký tự'
    if (f.code.trim() && !/^[A-Za-z0-9-]{3,30}$/.test(f.code.trim())) e.code = 'Mã gồm 3–30 chữ, số hoặc dấu -'
  }
  if (step === 1) {
    if (!f.voucherId) e.voucherId = 'Chọn mẫu voucher'
    if (!posInt(f.totalQuantity)) e.totalQuantity = 'Tổng số lượng phải lớn hơn 0'
    if (f.claimMode === 'POINTS' && !posInt(f.pointsRequired)) e.pointsRequired = 'Đổi bằng điểm: số điểm phải lớn hơn 0'
    if (!posInt(f.maxClaimsPerCustomer)) e.maxClaimsPerCustomer = 'Hạn mức mỗi hội viên tối thiểu 1'
  }
  if (step === 2) {
    if (!f.start) e.start = 'Chọn thời gian bắt đầu'
    if (!f.noEndDate) {
      if (!f.end) e.end = 'Chọn thời gian kết thúc hoặc bật "Chiến dịch không thời hạn"'
      else if (f.start && f.end <= f.start) e.end = 'Ngày kết thúc phải sau ngày bắt đầu'
    }
    if (f.flashEnabled) {
      if (!f.openTime || !f.closeTime || f.closeTime <= f.openTime) e.flash = 'Giờ đóng phải sau giờ mở'
      if (f.weekdays.length === 0) e.weekdays = 'Chọn ít nhất 1 ngày trong tuần'
    }
  }
  return e
}
// Lỗi từ backend (body.*) → trường + bước tương ứng
const SERVER_FIELD: Record<string, [keyof Errors, number]> = {
  'body.name': ['name', 0],
  'body.code': ['code', 0],
  'body.description': ['description', 0],
  'body.voucherId': ['voucherId', 1],
  'body.totalQuantity': ['totalQuantity', 1],
  'body.pointsRequired': ['pointsRequired', 1],
  'body.maxClaimsPerCustomer': ['maxClaimsPerCustomer', 1],
  'body.claimStartAt': ['start', 2],
  'body.claimEndAt': ['end', 2],
  'body.flashDrop.openTime': ['flash', 2],
  'body.flashDrop.closeTime': ['flash', 2],
  'body.flashDrop.weekdays': ['weekdays', 2],
}

const money = (n: number) => `${fmtPoints(n)}đ`
const clock = (iso: string) => new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso))
const voucherValue = (t: Pick<ManagedTemplate, 'discountType' | 'discountValue'>) => (t.discountType === 'PERCENT' ? `${t.discountValue}%` : money(t.discountValue))
const readDraftId = () => {
  try {
    return localStorage.getItem(DRAFT_STORAGE_KEY)
  } catch {
    return null
  }
}
const writeDraftId = (id: string | null) => {
  try {
    if (id) localStorage.setItem(DRAFT_STORAGE_KEY, id)
    else localStorage.removeItem(DRAFT_STORAGE_KEY)
  } catch {
    /* trình duyệt chặn storage: bỏ qua */
  }
}

type Props = {
  user: { fullName: string; role: string }
  campaignId?: string | null
  onLogout: () => void
  onNavigate?: (page: AdminPage) => void
  onDone?: (message: string) => void // quay về M26 kèm thông báo
  onOpen?: (campaignId: string) => void // mở bản nháp khác (Lịch sử bản nháp)
}

export default function CampaignWizard({ user, campaignId = null, onLogout, onNavigate = () => {}, onDone = () => {}, onOpen = () => {} }: Props) {
  const [form, setForm] = useState<Form>(EMPTY)
  const [step, setStep] = useState(0)
  const [errors, setErrors] = useState<Errors>({})
  const [campaign, setCampaign] = useState<ManagedCampaign | null>(null)
  const [loadState, setLoadState] = useState<{ loading: boolean; error: string | null }>({ loading: Boolean(campaignId), error: null })
  const [templates, setTemplates] = useState<{ items: ManagedTemplate[]; error: string | null } | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  const [dirty, setDirty] = useState(0)
  const [publishing, setPublishing] = useState(false)
  const [resume, setResume] = useState<ManagedCampaign | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)

  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  const handleAuth = useRef((err: unknown) => {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
      clearTokens()
      onLogoutRef.current()
      return true
    }
    return false
  })

  const editingPublished = campaign !== null && campaign.status !== 'DRAFT'

  // Tải chiến dịch đang sửa
  useEffect(() => {
    if (!campaignId) return
    const ctrl = new AbortController()
    getManagedCampaign(campaignId, ctrl.signal)
      .then((c) => {
        setCampaign(c)
        setForm(fromCampaign(c))
        setSavedAt(c.status === 'DRAFT' ? c.updatedAt : null)
        setLoadState({ loading: false, error: null })
        if (c.status === 'DRAFT') writeDraftId(c.id)
        else if (!c.canEdit) setBanner('Chiến dịch đã mở / kết thúc, không chỉnh sửa được.')
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setLoadState({ loading: false, error: genericError(err, 'Bạn chưa được cấp quyền quản lý chiến dịch (campaign.manage).') })
      })
    return () => ctrl.abort()
  }, [campaignId])

  // Tạo mới: hỏi tiếp tục bản nháp chưa hoàn tất (TC-M27-12)
  useEffect(() => {
    if (campaignId) return
    const id = readDraftId()
    if (!id) return
    const ctrl = new AbortController()
    getManagedCampaign(id, ctrl.signal)
      .then((c) => (c.status === 'DRAFT' ? setResume(c) : writeDraftId(null)))
      .catch(() => !ctrl.signal.aborted && writeDraftId(null))
    return () => ctrl.abort()
  }, [campaignId])

  // Mẫu voucher đang bật (TC-M27-06)
  useEffect(() => {
    const ctrl = new AbortController()
    listTemplates({ status: 'ACTIVE', limit: 100, sort: 'name' }, ctrl.signal)
      .then(({ items }) => setTemplates({ items, error: null }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || handleAuth.current(err)) return
        setTemplates({ items: [], error: genericError(err) })
      })
    return () => ctrl.abort()
  }, [])

  const saveDraft = useCallback(
    async (manual: boolean): Promise<string | null> => {
      if (editingPublished || !form.name.trim() || validateStep(0, form).code) return null
      setSaving(true)
      try {
        const payload = toPayload(form, !campaign || form.code.trim() !== (campaign.code ?? ''))
        const c = campaign ? await updateManagedCampaign(campaign.id, payload) : await createCampaignDraft(payload)
        setCampaign(c)
        if (!form.code.trim() && c.code) setForm((p) => ({ ...p, code: c.code ?? '' }))
        writeDraftId(c.id)
        setSavedAt(c.updatedAt)
        if (manual) setBanner(null)
        return c.id
      } catch (err) {
        if (handleAuth.current(err)) return null
        if (err instanceof ApiError && err.details.length) {
          const next: Errors = {}
          for (const d of err.details) {
            const m = SERVER_FIELD[String(d.field)]
            if (m && !next[m[0]]) next[m[0]] = String(d.message)
          }
          setErrors((p) => ({ ...p, ...next }))
        }
        setBanner(`Chưa lưu được nháp: ${genericError(err)}`)
        return null
      } finally {
        setSaving(false)
      }
    },
    [campaign, editingPublished, form],
  )

  // Tự lưu nháp 2 giây sau lần sửa cuối
  const saveRef = useRef(saveDraft)
  useEffect(() => {
    saveRef.current = saveDraft
  })
  useEffect(() => {
    if (!dirty) return
    const t = setTimeout(() => saveRef.current(false), AUTOSAVE_MS)
    return () => clearTimeout(t)
  }, [dirty])

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm((p) => ({ ...p, [k]: v }))
    setErrors((p) => ({ ...p, [k]: undefined, ...(k === 'openTime' || k === 'closeTime' ? { flash: undefined } : {}) }))
    setDirty((n) => n + 1)
  }
  function next() {
    const e = validateStep(step, form)
    setErrors(e)
    if (Object.keys(e).length) return
    if (!editingPublished) saveRef.current(false)
    setStep((s) => Math.min(3, s + 1))
  }
  function goTo(target: number) {
    // Chỉ nhảy tới bước sau khi các bước trước hợp lệ
    for (let s = 0; s < target; s += 1) {
      const e = validateStep(s, form)
      if (Object.keys(e).length) {
        setErrors(e)
        setStep(s)
        return
      }
    }
    setStep(target)
  }
  async function finish() {
    if (publishing) return
    for (let s = 0; s < 3; s += 1) {
      const e = validateStep(s, form)
      if (Object.keys(e).length) {
        setErrors(e)
        setStep(s)
        return
      }
    }
    setPublishing(true)
    setBanner(null)
    try {
      if (editingPublished && campaign) {
        const c = await updateManagedCampaign(campaign.id, toPayload(form, form.code.trim() !== (campaign.code ?? '')))
        onDone(`Đã lưu thay đổi chiến dịch "${c.name}".`)
        return
      }
      const id = await saveDraft(true)
      if (!id) {
        setPublishing(false)
        return
      }
      const c = await publishCampaign(id)
      writeDraftId(null)
      const label = c.status === 'UPCOMING' ? 'Sắp mở' : c.status === 'ACTIVE' ? 'Đang mở' : c.status
      onDone(`Đã công bố chiến dịch "${c.name}" (${c.code}) – trạng thái: ${label}.`)
    } catch (err) {
      setPublishing(false)
      if (handleAuth.current(err)) return
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && err.details.length) {
        const next: Errors = {}
        let first = 3
        for (const d of err.details) {
          const m = SERVER_FIELD[String(d.field)]
          if (!m) continue
          if (!next[m[0]]) next[m[0]] = String(d.message)
          first = Math.min(first, m[1])
        }
        setErrors(next)
        setStep(first)
        setBanner(err.message)
        return
      }
      setBanner(genericError(err))
    }
  }

  function logout() {
    clearTokens()
    onLogout()
  }

  const tpl = templates?.items.find((t) => t.id === form.voucherId) ?? (campaign?.voucher && campaign.voucher.id === form.voucherId ? (campaign.voucher as unknown as ManagedTemplate) : null)
  const percent = (step + 1) * 25
  const title = form.name.trim() || (editingPublished ? 'Chỉnh sửa chiến dịch' : 'Chiến dịch mới')

  if (loadState.loading || loadState.error) {
    return (
      <AdminLayout page="campaigns" user={user} onNavigate={onNavigate} onLogout={logout}>
        {loadState.error ? <Banner msg={loadState.error} /> : <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}
      </AdminLayout>
    )
  }

  return (
    <AdminLayout page="campaigns" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-lg pb-space-xl">
        {/* Tiêu đề */}
        <div className="flex flex-col justify-between gap-space-sm md:flex-row md:items-center">
          <div>
            <nav aria-label="Đường dẫn" className="flex flex-wrap items-center gap-2 text-caption text-on-surface-variant">
              <span>Loyalty &amp; Ưu đãi</span>
              <Icon name="chevron_right" size={14} />
              <button type="button" onClick={() => onNavigate('campaigns')} className="cursor-pointer hover:text-primary">
                Voucher &amp; Chiến dịch
              </button>
              <Icon name="chevron_right" size={14} />
              <span className="text-label-badge text-on-surface">{editingPublished ? 'Chỉnh sửa chiến dịch' : 'Tạo chiến dịch mới'}</span>
            </nav>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-headline-lg font-bold tracking-tight text-primary">{title}</h1>
              <span className="flex items-center gap-1 rounded-full bg-surface-container-high px-2.5 py-0.5 text-label-badge text-tertiary">
                <span className="h-1.5 w-1.5 rounded-full bg-tertiary" /> UC-40 / UC-41 / UC-42
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!editingPublished && (
              <span role="status" className="flex items-center gap-1 text-caption text-outline">
                <Icon name={saving ? 'sync' : 'cloud_done'} size={16} className="text-primary-container" />
                {saving ? 'Đang lưu nháp...' : savedAt ? `Tự động lưu nháp ${clock(savedAt)}` : 'Chưa lưu nháp'}
              </span>
            )}
            <button type="button" onClick={() => setHistoryOpen(true)} className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-surface-container-lowest px-4 py-2 text-body-sm-medium text-on-surface-variant shadow-sm hover:text-on-surface">
              <Icon name="history" size={18} /> Lịch sử bản nháp
            </button>
          </div>
        </div>

        {campaign?.audience === 'CUSTOMER_LIST' && (
          <div role="note" className="flex items-center gap-2 rounded-xl bg-tertiary-fixed/50 p-3 text-body-sm text-on-tertiary-fixed-variant">
            <Icon name="group" size={18} />
            <span>
              Đối tượng riêng: chỉ <strong>{campaign.targetCustomerCount ?? 0} khách</strong> trong danh sách kích cầu (lâu không ghé) thấy và nhận được chiến dịch này.
            </span>
          </div>
        )}

        {resume && (
          <div role="alert" className="animate-slide-down flex flex-col gap-2 rounded-xl bg-secondary-fixed/60 p-3 text-body-sm text-on-secondary-fixed sm:flex-row sm:items-center sm:justify-between">
            <span>
              Bạn có bản nháp chưa hoàn tất <strong>"{resume.name}"</strong> (lưu lúc {fmtTime(resume.updatedAt)} {fmtDate(resume.updatedAt)}).
            </span>
            <span className="flex gap-2">
              <button type="button" onClick={() => onOpen(resume.id)} className="cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 text-body-sm-medium text-on-primary">
                Tiếp tục soạn
              </button>
              <button
                type="button"
                onClick={() => {
                  writeDraftId(null)
                  setResume(null)
                }}
                className="cursor-pointer rounded-lg bg-surface-container-lowest px-3 py-1.5 text-body-sm-medium text-on-surface"
              >
                Tạo mới
              </button>
            </span>
          </div>
        )}
        <Banner msg={banner} />

        <div className="grid grid-cols-1 items-start gap-space-lg lg:grid-cols-12">
          {/* Cột 1: stepper */}
          <nav aria-label="Các bước" className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm lg:sticky lg:top-20 lg:col-span-3">
            <div className="flex items-center justify-between pb-space-md">
              <span className="text-label-badge tracking-wider text-outline uppercase">Tiến độ thiết lập</span>
              <span data-testid="progress" className="rounded-full bg-primary-fixed/40 px-2 py-0.5 text-label-badge font-bold text-primary-container">
                {percent}% Hoàn tất
              </span>
            </div>
            <ol className="space-y-space-md">
              {STEPS.map((s, i) => {
                const done = i < step
                const current = i === step
                return (
                  <li key={s.title}>
                    <button
                      type="button"
                      onClick={() => goTo(i)}
                      aria-current={current ? 'step' : undefined}
                      className={`flex w-full cursor-pointer items-start gap-3 rounded-lg p-1.5 text-left ${current ? 'bg-surface-container-low' : ''} ${i > step ? 'opacity-60' : ''}`}
                    >
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                          done ? 'bg-primary-container text-on-primary' : current ? 'bg-gradient-to-br from-tertiary-container to-primary-container text-on-primary shadow-md' : 'bg-surface-container-highest text-outline'
                        }`}
                      >
                        <Icon name={done ? 'check' : ['info', 'confirmation_number', 'schedule', 'sports_score'][i]} size={18} />
                      </span>
                      <span>
                        <span className="block text-caption font-bold tracking-wider text-primary uppercase">Bước {i + 1}</span>
                        <span className="block text-body-sm-medium text-on-surface">{s.title}</span>
                        <span className="block text-caption text-outline">{s.hint}</span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ol>
          </nav>

          {/* Cột 2: form */}
          <section aria-label={`Bước ${step + 1}: ${STEPS[step].title}`} className="space-y-space-lg lg:col-span-5">
            {step > 0 && step < 3 && <Summary form={form} tpl={tpl} onEdit={() => setStep(0)} />}
            <div className="space-y-space-lg rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
              {step === 0 && <Step1 form={form} errors={errors} set={set} locked={editingPublished} />}
              {step === 1 && <Step2 form={form} errors={errors} set={set} templates={templates} />}
              {step === 2 && <Step3 form={form} errors={errors} set={set} />}
              {step === 3 && <Step4 form={form} tpl={tpl} onEdit={setStep} />}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-surface-container pt-space-md">
                {step > 0 ? (
                  <button type="button" onClick={() => setStep(step - 1)} className="flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2.5 text-body-sm-medium text-on-surface hover:bg-surface-container">
                    <Icon name="arrow_back" size={18} /> Quay lại Bước {step}
                  </button>
                ) : (
                  <button type="button" onClick={() => onNavigate('campaigns')} className="cursor-pointer rounded-lg px-3 py-2.5 text-body-sm-medium text-on-surface-variant hover:bg-surface-container">
                    Hủy bỏ
                  </button>
                )}
                <div className="flex flex-wrap gap-2">
                  {!editingPublished && (
                    <button type="button" onClick={() => saveDraft(true)} disabled={saving} className="cursor-pointer rounded-lg bg-surface-container-low px-4 py-2.5 text-body-sm-medium text-on-surface-variant shadow-sm disabled:opacity-60">
                      Lưu nháp
                    </button>
                  )}
                  {step < 3 ? (
                    <button type="button" onClick={next} className="flex cursor-pointer items-center gap-2 rounded-lg bg-gradient-to-r from-primary-container via-tertiary-container to-primary px-5 py-2.5 text-body-semibold text-on-primary shadow-md">
                      Tiếp tục: {STEPS[step + 1].title} <Icon name="arrow_forward" size={18} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={finish}
                      disabled={publishing || (editingPublished && !campaign?.canEdit)}
                      className="flex cursor-pointer items-center gap-2 rounded-lg bg-gradient-to-r from-primary-container via-tertiary-container to-primary px-5 py-2.5 text-body-semibold text-on-primary shadow-md disabled:opacity-60"
                    >
                      <Icon name={editingPublished ? 'save' : 'campaign'} size={18} /> {publishing ? 'Đang xử lý...' : editingPublished ? 'Lưu thay đổi' : 'Công bố chiến dịch'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>

          {/* Cột 3: xem trước + ngân sách */}
          <aside className="space-y-space-md lg:sticky lg:top-20 lg:col-span-4">
            <Preview form={form} tpl={tpl} />
            <BudgetWidget form={form} tpl={tpl} />
          </aside>
        </div>
      </div>
      {historyOpen && <DraftHistory currentId={campaign?.id ?? null} onClose={() => setHistoryOpen(false)} onOpen={(id) => (setHistoryOpen(false), onOpen(id))} />}
    </AdminLayout>
  )
}

type StepProps = { form: Form; errors: Errors; set: <K extends keyof Form>(k: K, v: Form[K]) => void }
const errAttr = (errors: Errors, k: keyof Errors) => (errors[k] ? { 'aria-invalid': true as const, 'aria-describedby': `wz-${k}-err` } : {})

function Step1({ form, errors, set, locked }: StepProps & { locked: boolean }) {
  return (
    <>
      <StepHead icon="info" title="1. Thông tin chung" hint="Tên, mã, mô tả và hình thức phát hành" />
      <div>
        <label htmlFor="wz-name" className="text-body-sm-medium text-on-surface">
          Tên chiến dịch ưu đãi <span className="text-error">*</span>
        </label>
        <input id="wz-name" value={form.name} maxLength={120} onChange={(e) => set('name', e.target.value)} placeholder="Ví dụ: Giờ Vàng Săn Voucher Bida 3 Băng Hè 2026" className={`mt-1 ${inputCls(!!errors.name)}`} {...errAttr(errors, 'name')} />
        <FieldError id="wz-name-err" msg={errors.name} />
      </div>
      <div>
        <label htmlFor="wz-code" className="text-body-sm-medium text-on-surface">
          Mã chiến dịch (tự sinh hoặc nhập)
        </label>
        <input id="wz-code" value={form.code} maxLength={30} onChange={(e) => set('code', e.target.value.toUpperCase())} placeholder="Bỏ trống để tự sinh CMP-năm-số" className={`mt-1 font-mono ${inputCls(!!errors.code)}`} {...errAttr(errors, 'code')} />
        <FieldError id="wz-code-err" msg={errors.code} />
      </div>
      <div>
        <label htmlFor="wz-desc" className="text-body-sm-medium text-on-surface">
          Mô tả
        </label>
        <textarea id="wz-desc" rows={3} maxLength={500} value={form.description} onChange={(e) => set('description', e.target.value)} className={`mt-1 ${inputCls()}`} />
      </div>
      <fieldset disabled={locked}>
        <legend className="text-body-sm-medium text-on-surface">
          Hình thức phát hành <span className="text-error">*</span>
        </legend>
        <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(
            [
              ['POINTS', 'Đổi bằng điểm thưởng', 'Khách dùng điểm tích lũy để đổi'],
              ['FREE', 'Nhận miễn phí (Free Hunt)', 'Khách bấm nhận, không trừ điểm'],
            ] as const
          ).map(([v, label, hint]) => (
            <label key={v} className={`flex cursor-pointer items-start gap-2 rounded-xl p-3 ring-1 ${form.claimMode === v ? 'bg-primary-fixed/30 ring-2 ring-primary-container' : 'ring-surface-container-highest'}`}>
              <input type="radio" name="claimMode" value={v} checked={form.claimMode === v} onChange={() => set('claimMode', v)} className="mt-1 accent-primary-container" />
              <span>
                <span className="block text-body-sm-medium text-on-surface">{label}</span>
                <span className="block text-caption text-on-surface-variant">{hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </>
  )
}

function Step2({ form, errors, set, templates }: StepProps & { templates: { items: ManagedTemplate[]; error: string | null } | null }) {
  return (
    <>
      <StepHead icon="confirmation_number" title="2. Voucher & Số lượng" hint="Chọn mẫu voucher đang bật và hạn mức phát hành" />
      <fieldset aria-describedby={errors.voucherId ? 'wz-voucherId-err' : undefined}>
        <legend className="text-body-sm-medium text-on-surface">
          Gắn mẫu voucher <span className="text-error">*</span>
        </legend>
        {templates === null && <p className="mt-1 text-body-sm text-on-surface-variant">Đang tải mẫu voucher...</p>}
        {templates?.error && <Banner msg={templates.error} />}
        {templates && !templates.error && templates.items.length === 0 && <p className="mt-1 text-body-sm text-on-surface-variant">Chưa có mẫu voucher đang bật. Hãy tạo và kích hoạt mẫu ở màn "Mẫu voucher".</p>}
        <div className="mt-1 max-h-72 space-y-2 overflow-y-auto">
          {templates?.items.map((t) => (
            <label key={t.id} className={`flex cursor-pointer items-center gap-3 rounded-xl p-3 ring-1 ${form.voucherId === t.id ? 'bg-primary-fixed/30 ring-2 ring-primary-container' : 'ring-surface-container-highest'}`}>
              <input type="radio" name="voucherId" value={t.id} checked={form.voucherId === t.id} onChange={() => set('voucherId', t.id)} className="accent-primary-container" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body-sm-medium text-on-surface">
                  {t.codePrefix ? `${t.codePrefix} · ` : ''}
                  {t.name}
                </span>
                <span className="block text-caption text-on-surface-variant">
                  Giảm {voucherValue(t)}
                  {t.maxDiscountAmount ? ` (tối đa ${money(t.maxDiscountAmount)})` : ''} • Đơn từ {money(t.minInvoiceAmount)} • HSD {t.validDurationDays} ngày
                </span>
                <span className="block text-caption text-on-surface-variant">{tableNote(t)}</span>
              </span>
            </label>
          ))}
        </div>
        <FieldError id="wz-voucherId-err" msg={errors.voucherId} />
      </fieldset>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="wz-qty" className="text-body-sm-medium text-on-surface">
            Tổng số lượng voucher phát hành <span className="text-error">*</span>
          </label>
          <input id="wz-qty" inputMode="numeric" value={form.totalQuantity} onChange={(e) => set('totalQuantity', e.target.value.replace(/[^\d-]/g, ''))} className={`mt-1 ${inputCls(!!errors.totalQuantity)}`} {...errAttr(errors, 'totalQuantity')} />
          <FieldError id="wz-totalQuantity-err" msg={errors.totalQuantity} />
        </div>
        <div>
          <label htmlFor="wz-max" className="text-body-sm-medium text-on-surface">
            Hạn mức mỗi hội viên
          </label>
          <input id="wz-max" inputMode="numeric" value={form.maxClaimsPerCustomer} onChange={(e) => set('maxClaimsPerCustomer', e.target.value.replace(/[^\d-]/g, ''))} className={`mt-1 ${inputCls(!!errors.maxClaimsPerCustomer)}`} {...errAttr(errors, 'maxClaimsPerCustomer')} />
          <FieldError id="wz-maxClaimsPerCustomer-err" msg={errors.maxClaimsPerCustomer} />
        </div>
      </div>
      {/* TC-M27-04: "Miễn phí" → ẩn ô điểm */}
      {form.claimMode === 'POINTS' && (
        <div>
          <label htmlFor="wz-points" className="text-body-sm-medium text-on-surface">
            Số điểm quy đổi <span className="text-error">*</span>
          </label>
          <div className="relative mt-1">
            <input id="wz-points" inputMode="numeric" value={form.pointsRequired} onChange={(e) => set('pointsRequired', e.target.value.replace(/[^\d-]/g, ''))} className={`${inputCls(!!errors.pointsRequired)} pr-14`} {...errAttr(errors, 'pointsRequired')} />
            <span className="absolute top-1/2 right-3 -translate-y-1/2 text-caption font-semibold text-outline">ĐIỂM</span>
          </div>
          <FieldError id="wz-pointsRequired-err" msg={errors.pointsRequired} />
        </div>
      )}
    </>
  )
}

function Step3({ form, errors, set }: StepProps) {
  const toggleDay = (d: number) => set('weekdays', form.weekdays.includes(d) ? form.weekdays.filter((x) => x !== d) : [...form.weekdays, d].sort((a, b) => a - b))
  return (
    <>
      <StepHead icon="date_range" title="1. Thời gian hiệu lực chiến dịch" hint="Khung ngày hệ thống mở phát hành (giờ Việt Nam)" />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div>
          <label htmlFor="wz-start" className="text-body-sm-medium text-on-surface-variant">
            Bắt đầu từ <span className="text-error">*</span>
          </label>
          <input id="wz-start" type="datetime-local" value={form.start} onChange={(e) => set('start', e.target.value)} className={`mt-1 ${inputCls(!!errors.start)}`} {...errAttr(errors, 'start')} />
          <FieldError id="wz-start-err" msg={errors.start} />
        </div>
        {/* TC-M27-08: không thời hạn → ẩn ngày kết thúc */}
        {!form.noEndDate && (
          <div>
            <label htmlFor="wz-end" className="text-body-sm-medium text-on-surface-variant">
              Kết thúc vào <span className="text-error">*</span>
            </label>
            <input id="wz-end" type="datetime-local" value={form.end} min={form.start || undefined} onChange={(e) => set('end', e.target.value)} className={`mt-1 ${inputCls(!!errors.end)}`} {...errAttr(errors, 'end')} />
            <FieldError id="wz-end-err" msg={errors.end} />
          </div>
        )}
      </div>
      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl bg-surface-container-low p-3">
        <span>
          <span className="block text-body-sm-medium text-on-surface">Chiến dịch không thời hạn</span>
          <span className="block text-caption text-outline">Chạy liên tục cho đến khi hết voucher hoặc tạm dừng thủ công</span>
        </span>
        <input type="checkbox" role="switch" checked={form.noEndDate} onChange={(e) => set('noEndDate', e.target.checked)} className="h-5 w-9 accent-primary-container" />
      </label>

      <div className="h-px bg-surface-container-highest" />
      <div className="flex items-start justify-between gap-2">
        <StepHead icon="bolt" title="2. Khung giờ vàng phát hành (Flash Drop)" hint="Chỉ mở cổng nhận voucher trong khung giờ được chọn" />
        <label className="flex shrink-0 cursor-pointer items-center gap-2 text-label-badge text-on-surface">
          <input type="checkbox" checked={form.flashEnabled} onChange={(e) => set('flashEnabled', e.target.checked)} className="h-4 w-4 accent-primary-container" />
          Bật giới hạn giờ
        </label>
      </div>
      {form.flashEnabled && (
        <div className="space-y-3 rounded-xl bg-surface-container-low p-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="text-caption text-outline">
              Giờ mở cổng hàng ngày
              <input type="time" value={form.openTime} onChange={(e) => set('openTime', e.target.value)} aria-invalid={errors.flash ? true : undefined} className={`mt-1 font-bold ${inputCls(!!errors.flash)}`} />
            </label>
            <label className="text-caption text-outline">
              Giờ đóng cổng săn mã
              <input type="time" value={form.closeTime} onChange={(e) => set('closeTime', e.target.value)} aria-invalid={errors.flash ? true : undefined} className={`mt-1 font-bold ${inputCls(!!errors.flash)}`} />
            </label>
          </div>
          <FieldError id="wz-flash-err" msg={errors.flash} />
          <div>
            <div className="flex items-center justify-between gap-2">
              <span data-testid="weekday-label" className="text-caption font-medium text-outline">
                Các ngày trong tuần áp dụng ({weekdaysSelectedText(form.weekdays)})
              </span>
              <button type="button" onClick={() => set('weekdays', [1, 2, 3, 4, 5, 6, 7])} className="cursor-pointer text-caption font-semibold text-primary-container hover:underline">
                Chọn cả tuần
              </button>
            </div>
            <div className="mt-1 grid grid-cols-7 gap-1.5" role="group" aria-label="Ngày trong tuần">
              {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                const on = form.weekdays.includes(d)
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleDay(d)}
                    className={`flex cursor-pointer flex-col items-center rounded-lg py-2 text-label-badge shadow-sm ${on ? 'bg-primary-container text-on-primary' : 'bg-surface-container-lowest text-on-surface-variant'}`}
                  >
                    {WEEKDAY_LABEL[d]}
                    <span className={`mt-1 h-1 w-1 rounded-full ${on ? 'bg-secondary-fixed' : 'bg-transparent'}`} />
                  </button>
                )
              })}
            </div>
            <FieldError id="wz-weekdays-err" msg={errors.weekdays} />
          </div>
        </div>
      )}
    </>
  )
}

function periodText(form: Form) {
  const start = form.start ? fmtVnInput(form.start) : '—'
  return `${start} → ${form.noEndDate ? 'Không thời hạn' : form.end ? fmtVnInput(form.end) : '—'}`
}
const fmtVnInput = (v: string) => `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)} ${v.slice(11, 16)}`

function Step4({ form, tpl, onEdit }: { form: Form; tpl: ManagedTemplate | null; onEdit: (s: number) => void }) {
  const rows: { step: number; title: string; items: [string, string][] }[] = [
    {
      step: 0,
      title: 'Thông tin chung',
      items: [
        ['Tên chiến dịch', form.name.trim()],
        ['Mã chiến dịch', form.code.trim() || 'Tự sinh khi lưu'],
        ['Hình thức', form.claimMode === 'POINTS' ? 'Đổi bằng điểm thưởng' : 'Nhận miễn phí'],
        ['Mô tả', form.description.trim() || '—'],
      ],
    },
    {
      step: 1,
      title: 'Voucher & Số lượng',
      items: [
        ['Mẫu voucher', tpl ? `${tpl.codePrefix ? `${tpl.codePrefix} · ` : ''}${tpl.name}` : '—'],
        ['Tổng phát hành', `${fmtPoints(Number(form.totalQuantity) || 0)} voucher`],
        ['Chi phí đổi', form.claimMode === 'POINTS' ? `${fmtPoints(Number(form.pointsRequired) || 0)} điểm / lượt` : 'Miễn phí'],
        ['Hạn mức mỗi hội viên', `${form.maxClaimsPerCustomer} voucher`],
      ],
    },
    {
      step: 2,
      title: 'Thời gian & Khung giờ',
      items: [
        ['Thời gian', periodText(form)],
        ['Khung giờ vàng', form.flashEnabled ? `${form.openTime} – ${form.closeTime} (${weekdaysText(form.weekdays)})` : 'Không giới hạn giờ'],
      ],
    },
  ]
  return (
    <>
      <StepHead icon="sports_score" title="Xem lại & Công bố" hint="Kiểm tra lần cuối trước khi kích hoạt" />
      {rows.map((r) => (
        <section key={r.step} aria-label={`Xem lại ${r.title}`} className="rounded-xl bg-surface-container-low p-3">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-label-badge tracking-wider text-outline uppercase">
              Bước {r.step + 1}: {r.title}
            </h3>
            <button type="button" onClick={() => onEdit(r.step)} aria-label={`Chỉnh sửa bước ${r.step + 1}`} className="flex cursor-pointer items-center gap-0.5 text-caption font-semibold text-tertiary-container hover:text-tertiary">
              <Icon name="edit" size={14} /> Chỉnh sửa
            </button>
          </div>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
            {r.items.map(([k, v]) => (
              <div key={k}>
                <dt className="text-caption text-outline">{k}</dt>
                <dd className="text-body-sm-medium break-words text-on-surface">{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </>
  )
}

function StepHead({ icon, title, hint }: { icon: string; title: string; hint: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-container text-tertiary">
        <Icon name={icon} size={20} />
      </span>
      <div>
        <h2 className="text-body-semibold text-on-surface">{title}</h2>
        <p className="text-caption text-outline">{hint}</p>
      </div>
    </div>
  )
}

function Summary({ form, tpl, onEdit }: { form: Form; tpl: ManagedTemplate | null; onEdit: () => void }) {
  return (
    <div className="rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex items-center justify-between pb-2">
        <span className="flex items-center gap-2 text-label-badge tracking-wider text-outline uppercase">
          <span className="h-2.5 w-2.5 rounded-full bg-primary-container" /> Tóm tắt đã nhập
        </span>
        <button type="button" onClick={onEdit} className="flex cursor-pointer items-center gap-0.5 text-caption font-semibold text-tertiary-container">
          <Icon name="edit" size={14} /> Chỉnh sửa
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 text-caption">
        <Cell label="Chiến dịch" value={form.name.trim() || '—'} />
        <Cell label="Mẫu áp dụng" value={tpl ? `${tpl.codePrefix ?? tpl.name} (-${voucherValue(tpl)})` : '—'} />
        <Cell label="Tổng phát hành" value={form.totalQuantity ? `${fmtPoints(Number(form.totalQuantity) || 0)} Voucher` : '—'} />
        <Cell label="Chi phí đổi" value={form.claimMode === 'POINTS' ? `${form.pointsRequired || '—'} điểm / lượt` : 'Miễn phí'} />
      </div>
    </div>
  )
}
const Cell = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-lg bg-surface-container-low p-2">
    <p className="text-outline">{label}</p>
    <p className="truncate text-body-sm-medium text-on-surface">{value}</p>
  </div>
)

// TC-M27-14: xem trước thẻ ưu đãi trên app khách
function Preview({ form, tpl }: { form: Form; tpl: ManagedTemplate | null }) {
  const qty = Number(form.totalQuantity) || 0
  const pts = Number(form.pointsRequired) || 0
  return (
    <section aria-label="Live App Preview" className="space-y-3 rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-2 text-label-badge tracking-wider text-primary uppercase">
          <span className="h-2.5 w-2.5 rounded-full bg-secondary-container" /> Live App Preview
        </span>
        <span className="flex items-center gap-1 rounded-md bg-surface-container-low px-2 py-1 text-caption text-on-surface-variant">
          <Icon name="smartphone" size={14} /> Khách Hội Viên
        </span>
      </div>
      <p className="text-caption text-outline">Mô phỏng thẻ ưu đãi hiển thị trên màn Săn voucher của app hội viên.</p>
      <div className="space-y-3 rounded-2xl bg-surface-container-low p-3 shadow-inner">
        <div className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
          <div className="relative flex h-28 flex-col justify-end bg-gradient-to-br from-primary-container via-surface-tint to-primary p-3 text-on-primary">
            {form.flashEnabled && <span className="absolute top-2 right-2 rounded bg-secondary-container px-2 py-0.5 text-label-badge text-on-secondary-container uppercase">Flash Drop</span>}
            <span className="text-label-badge tracking-wider text-secondary-fixed uppercase">{form.claimMode === 'POINTS' ? 'Đổi điểm' : 'Nhận miễn phí'}</span>
            <span data-testid="preview-name" className="text-body-sm-medium leading-tight font-bold">
              {form.name.trim() || 'Tên chiến dịch'}
            </span>
          </div>
          <div className="space-y-2 p-3">
            <div className="flex items-center justify-between rounded-xl bg-gradient-to-r from-surface-container-low to-surface-container p-3">
              <div>
                <p className="text-headline-sm font-bold text-primary">{tpl ? (tpl.discountType === 'PERCENT' ? `${tpl.discountValue}%` : `${fmtPoints(tpl.discountValue)} VNĐ`) : '—'}</p>
                <p className="text-caption text-on-surface-variant">{tpl ? tpl.name : 'Chọn mẫu voucher ở bước 2'}</p>
                {form.flashEnabled && (
                  <p className="text-caption text-outline">
                    Khung giờ: {form.openTime} - {form.closeTime} ({weekdaysText(form.weekdays)})
                  </p>
                )}
              </div>
              <div className="flex flex-col items-end gap-1">
                {form.claimMode === 'POINTS' && <span className="rounded bg-primary-fixed px-2 py-0.5 text-caption font-bold text-primary-container">-{fmtPoints(pts)} ĐIỂM</span>}
                <span data-testid="preview-stock" className="text-caption font-semibold text-error">
                  Còn {fmtPoints(qty)} suất
                </span>
              </div>
            </div>
            <div className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary-container py-2.5 text-body-sm-medium text-on-primary">
              <Icon name="redeem" size={18} /> {form.claimMode === 'POINTS' ? `Đổi bằng ${fmtPoints(pts)} Điểm` : 'Nhận miễn phí'}
            </div>
            <div className="flex flex-wrap justify-between gap-1 text-caption text-outline">
              <span data-testid="preview-limit">Hạn mức: {String(Number(form.maxClaimsPerCustomer) || 0).padStart(2, '0')} voucher/hội viên</span>
              <span data-testid="preview-expiry">{tpl ? `Dùng trong ${tpl.validDurationDays} ngày` : ''}</span>
            </div>
            <p className="text-caption text-outline">Hạn nhận: {form.noEndDate ? 'Không thời hạn' : form.end ? fmtVnInput(form.end).slice(0, 10) : '—'}</p>
          </div>
        </div>
      </div>
    </section>
  )
}

// TC-M27-15: ngân sách trần = số lượng × giá trị voucher (PERCENT lấy mức giảm tối đa)
function BudgetWidget({ form, tpl }: { form: Form; tpl: ManagedTemplate | null }) {
  const qty = Number(form.totalQuantity) || 0
  const unit = tpl ? (tpl.discountType === 'PERCENT' ? (tpl.maxDiscountAmount ?? 0) : tpl.discountValue) : 0
  const pts = form.claimMode === 'POINTS' ? (Number(form.pointsRequired) || 0) * qty : 0
  return (
    <section aria-label="Dự kiến ngân sách" className="space-y-1 rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <p className="flex items-center justify-between text-label-badge text-outline uppercase">
        Dự kiến ngân sách <span className="text-secondary">Ước tính</span>
      </p>
      <p className="flex items-baseline gap-2">
        <span data-testid="budget-total" className="text-kpi-number font-bold text-primary">
          {money(qty * unit)}
        </span>
        <span className="text-caption text-outline">Ngân sách trần</span>
      </p>
      <p className="text-caption text-on-surface-variant">
        = {fmtPoints(qty)} voucher × {money(unit)}
        {tpl?.discountType === 'PERCENT' ? ' (mức giảm tối đa)' : ''}
        {pts > 0 && (
          <>
            . Thu hồi tối đa <strong>{fmtPoints(pts)} điểm</strong> tích lũy từ quỹ thành viên.
          </>
        )}
      </p>
    </section>
  )
}

function DraftHistory({ currentId, onClose, onOpen }: { currentId: string | null; onClose: () => void; onOpen: (id: string) => void }) {
  const [state, setState] = useState<{ items: ManagedCampaign[] | null; error: string | null }>({ items: null, error: null })
  useEffect(() => {
    const ctrl = new AbortController()
    listManagedCampaigns({ tab: 'DRAFT', limit: 50 }, ctrl.signal)
      .then(({ items }) => setState({ items, error: null }))
      .catch((err: unknown) => !ctrl.signal.aborted && setState({ items: [], error: genericError(err) }))
    return () => ctrl.abort()
  }, [])
  return (
    <Modal
      title="Lịch sử bản nháp"
      subtitle="Các chiến dịch đang soạn, chưa công bố"
      icon="history"
      iconCls="bg-surface-container-high text-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        onClose()
      }}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <Banner msg={state.error} />
      {state.items === null && <p className="text-body-sm text-on-surface-variant">Đang tải...</p>}
      {state.items?.length === 0 && !state.error && <p className="text-body-sm text-on-surface-variant">Chưa có bản nháp nào.</p>}
      {state.items && state.items.length > 0 && (
        <ul aria-label="Bản nháp" className="space-y-2">
          {state.items.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 rounded-xl bg-surface-container-low p-3">
              <span className="min-w-0">
                <span className="block truncate text-body-sm-medium text-on-surface">{c.name}</span>
                <span className="block text-caption text-on-surface-variant">
                  {c.code} • Lưu lúc {fmtTime(c.updatedAt)} {fmtDate(c.updatedAt)}
                </span>
              </span>
              {c.id === currentId ? (
                <span className="text-caption font-semibold text-primary">Đang mở</span>
              ) : (
                <button type="button" onClick={() => onOpen(c.id)} aria-label={`Mở ${c.name}`} className="cursor-pointer rounded-lg bg-primary-container px-3 py-1.5 text-caption font-semibold text-on-primary">
                  Mở
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
