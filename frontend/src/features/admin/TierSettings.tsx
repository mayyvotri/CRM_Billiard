import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { getTierConfig, TIER_CODES, updateTierConfig } from '../../api/tiers'
import type { TierCode, TierConfig } from '../../api/tiers'
import { Icon } from '../../components/Icon'
import { fmtDateTime, fmtPoints, tierLabel } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner } from './adminUi'
import { genericError, inputCls } from './adminUiUtils'

// Màn "Hạng thành viên VIP" của chủ quán (quyền point.config), docs-api/tiers.yaml. Chốt 14/12/2026:
// - 4 hạng cố định Member / Bạc / Vàng / Bạch kim; chủ quán đặt ngưỡng điểm tích luỹ + quyền lợi (văn bản).
// - Lên hạng ngay khi điểm tích luỹ đạt ngưỡng. Không có hoá đơn tích điểm N ngày → tụt 1 hạng, điểm xét hạng về mức sàn.
// - Lưu xong backend xếp lại hạng mọi khách của quán.
// Chưa có màn Stitch riêng: dựng theo khuôn màn Cấu hình tích điểm (M24).

const TIER_STYLE: Record<TierCode, { icon: string; cls: string }> = {
  MEMBER: { icon: 'person', cls: 'bg-surface-container-high text-on-surface-variant' },
  SILVER: { icon: 'military_tech', cls: 'bg-[#e5e7eb] text-[#374151]' },
  GOLD: { icon: 'workspace_premium', cls: 'bg-secondary-fixed text-on-secondary-fixed' },
  PLATINUM: { icon: 'diamond', cls: 'bg-tertiary-fixed text-on-tertiary-fixed' },
}

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void }
type Form = { min: Record<TierCode, string>; benefits: Record<TierCode, string>; inactivityDays: string }

const toForm = (c: TierConfig): Form => ({
  min: Object.fromEntries(c.tiers.map((t) => [t.code, String(t.minPoints)])) as Record<TierCode, string>,
  benefits: Object.fromEntries(c.tiers.map((t) => [t.code, t.benefits ?? ''])) as Record<TierCode, string>,
  inactivityDays: String(c.inactivityDays),
})

// Kiểm tra trước khi gửi (backend vẫn kiểm tra lại): số nguyên ≥ 0, tăng dần, số ngày 0–3650
function validate(f: Form) {
  const errs: Record<string, string> = {}
  const nums = TIER_CODES.map((c) => Number(f.min[c]))
  TIER_CODES.forEach((c, i) => {
    if (i === 0) return
    if (f.min[c].trim() === '' || !Number.isInteger(nums[i]) || nums[i] < 0) errs[`min.${c}`] = 'Nhập số điểm nguyên, không âm'
    else if (nums[i] <= nums[i - 1]) errs[`min.${c}`] = `Phải lớn hơn ngưỡng hạng ${tierLabel(TIER_CODES[i - 1])}`
  })
  const d = Number(f.inactivityDays)
  if (f.inactivityDays.trim() === '' || !Number.isInteger(d) || d < 0 || d > 3650) errs.inactivityDays = 'Nhập số ngày nguyên từ 0 đến 3650'
  return errs
}

export default function TierSettings({ user, onLogout, onNavigate = () => {} }: Props) {
  const [config, setConfig] = useState<TierConfig | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [banner, setBanner] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })

  const logout = () => {
    clearTokens()
    onLogout()
  }

  useEffect(() => {
    const ctrl = new AbortController()
    getTierConfig(ctrl.signal)
      .then((c) => {
        setConfig(c)
        setForm(toForm(c))
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setLoadError(genericError(err))
      })
    return () => ctrl.abort()
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!form || busy) return
    const errs = validate(form)
    setErrors(errs)
    if (Object.keys(errs).length) return
    setBusy(true)
    setBanner(null)
    try {
      const r = await updateTierConfig({
        tiers: TIER_CODES.map((code) => ({ code, minPoints: code === 'MEMBER' ? 0 : Number(form.min[code]), benefits: form.benefits[code].trim() })),
        inactivityDays: Number(form.inactivityDays),
      })
      setConfig(r.config)
      setForm(toForm(r.config))
      setToast(r.changed ? `Đã lưu hạng thành viên. ${fmtPoints(r.recalculated)} khách được xếp lại hạng.` : 'Không có thay đổi nào.')
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return logout()
      if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
        // body.tiers.2.minPoints → min.GOLD
        const fe: Record<string, string> = {}
        for (const d of err.details) {
          const m = d.field?.match(/^body\.tiers\.(\d)\.minPoints$/)
          if (m && d.message) fe[`min.${TIER_CODES[Number(m[1])]}`] = d.message
          else if (d.field === 'body.inactivityDays' && d.message) fe.inactivityDays = d.message
        }
        if (Object.keys(fe).length) return setErrors(fe)
      }
      setBanner(genericError(err, 'Bạn chưa được cấp quyền cấu hình hạng thành viên (point.config).'))
    } finally {
      setBusy(false)
    }
  }

  const setMin = (c: TierCode, v: string) => setForm((f) => f && { ...f, min: { ...f.min, [c]: v } })
  const setBenefits = (c: TierCode, v: string) => setForm((f) => f && { ...f, benefits: { ...f.benefits, [c]: v } })

  return (
    <AdminLayout page="tiers" user={user} onNavigate={onNavigate} onLogout={logout}>
      <form noValidate onSubmit={submit} className="flex w-full flex-col space-y-space-xl pb-space-xl">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <nav aria-label="Đường dẫn" className="flex items-center gap-2 text-caption text-on-surface-variant">
              <span>Khách hàng</span>
              <Icon name="chevron_right" size={14} />
              <span className="text-body-sm-medium text-primary">Hạng thành viên</span>
            </nav>
            <h1 className="mt-1 text-headline-xl-mobile text-on-surface md:text-headline-lg">Hạng thành viên VIP</h1>
            <p className="max-w-3xl text-body-sm text-on-surface-variant">
              Hạng tính theo tổng điểm tích luỹ ở quán (đổi quà không làm giảm). Khách lên hạng ngay khi đủ điểm. Không có hoá đơn tích điểm quá số ngày quy định thì
              tụt 1 hạng và phải tích lại từ mức sàn của hạng mới. Số dư điểm đổi quà không bị ảnh hưởng.
            </p>
          </div>
          {form && (
            <button type="submit" disabled={busy} className="flex cursor-pointer items-center gap-2 rounded-lg bg-primary-container px-4 py-2.5 text-body-sm font-semibold text-on-primary shadow-sm hover:bg-primary disabled:opacity-60">
              <Icon name="save" size={18} />
              {busy ? 'Đang lưu...' : 'Lưu cấu hình'}
            </button>
          )}
        </div>

        {toast && (
          <div role="status" className="animate-slide-down rounded-lg bg-primary-fixed px-space-md py-space-sm text-body-sm text-on-primary-fixed">
            {toast}
          </div>
        )}
        <Banner msg={banner ?? loadError} />
        {!form && !loadError && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải cấu hình hạng…
          </p>
        )}

        {form && (
          <>
            <section aria-label="Các hạng" className="grid grid-cols-1 gap-space-md md:grid-cols-2 xl:grid-cols-4">
              {TIER_CODES.map((code, i) => {
                const st = TIER_STYLE[code]
                const err = errors[`min.${code}`]
                return (
                  <div key={code} role="group" aria-label={`Hạng ${tierLabel(code)}`} className="flex flex-col gap-3 rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
                    <div className="flex items-center gap-2.5">
                      <span className={`flex h-10 w-10 items-center justify-center rounded-lg ${st.cls}`}>
                        <Icon name={st.icon} size={22} />
                      </span>
                      <div>
                        <div className="text-body-semibold text-on-surface">{tierLabel(code)}</div>
                        <div className="text-caption text-on-surface-variant">Hạng {i + 1}/4</div>
                      </div>
                    </div>
                    <div>
                      <label htmlFor={`min-${code}`} className="mb-1 block text-body-sm font-medium text-on-surface">
                        Điểm tích luỹ tối thiểu
                      </label>
                      <input
                        id={`min-${code}`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1}
                        disabled={code === 'MEMBER'}
                        value={code === 'MEMBER' ? '0' : form.min[code]}
                        onChange={(e) => setMin(code, e.target.value)}
                        aria-invalid={Boolean(err)}
                        aria-describedby={err ? `min-${code}-err` : undefined}
                        className={`${inputCls(Boolean(err))} disabled:cursor-not-allowed disabled:opacity-70`}
                      />
                      {code === 'MEMBER' && <p className="mt-1 text-caption text-on-surface-variant">Hạng khởi điểm, luôn từ 0 điểm.</p>}
                      {err && (
                        <p id={`min-${code}-err`} role="alert" className="animate-shake mt-1 text-caption text-error">
                          {err}
                        </p>
                      )}
                    </div>
                    <div>
                      <label htmlFor={`benefits-${code}`} className="mb-1 block text-body-sm font-medium text-on-surface">
                        Quyền lợi
                      </label>
                      <textarea
                        id={`benefits-${code}`}
                        rows={4}
                        maxLength={1000}
                        value={form.benefits[code]}
                        onChange={(e) => setBenefits(code, e.target.value)}
                        placeholder={'Mỗi dòng 1 ưu đãi, ví dụ:\nGiảm 3% mỗi hoá đơn\nƯu tiên đặt bàn'}
                        className={inputCls(false)}
                      />
                    </div>
                  </div>
                )
              })}
            </section>

            <section aria-label="Tụt hạng" className="flex flex-col gap-3 rounded-xl bg-surface-container-lowest p-space-md shadow-sm md:flex-row md:items-start md:justify-between">
              <div className="max-w-2xl">
                <h2 className="text-body-semibold text-on-surface">Tụt hạng khi không hoạt động</h2>
                <p className="text-body-sm text-on-surface-variant">
                  Khách không có hoá đơn tích điểm trong số ngày này (tính từ lần hoạt động hoặc lần đổi hạng gần nhất) sẽ tụt 1 hạng; mỗi lần tiếp tục không hoạt động đủ số
                  ngày lại tụt thêm 1 hạng. Nhập 0 để tắt tụt hạng.
                </p>
              </div>
              <div className="w-full md:w-56">
                <label htmlFor="inactivity-days" className="mb-1 block text-body-sm font-medium text-on-surface">
                  Số ngày không hoạt động
                </label>
                <input
                  id="inactivity-days"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={3650}
                  value={form.inactivityDays}
                  onChange={(e) => setForm((f) => f && { ...f, inactivityDays: e.target.value })}
                  aria-invalid={Boolean(errors.inactivityDays)}
                  aria-describedby={errors.inactivityDays ? 'inactivity-days-err' : undefined}
                  className={inputCls(Boolean(errors.inactivityDays))}
                />
                {errors.inactivityDays && (
                  <p id="inactivity-days-err" role="alert" className="animate-shake mt-1 text-caption text-error">
                    {errors.inactivityDays}
                  </p>
                )}
              </div>
            </section>
            <p className="text-caption text-on-surface-variant">{config?.updatedAt ? `Cập nhật lần cuối: ${fmtDateTime(config.updatedAt)}` : 'Đang dùng cấu hình mặc định (chưa lưu lần nào).'}</p>
          </>
        )}
      </form>
    </AdminLayout>
  )
}
