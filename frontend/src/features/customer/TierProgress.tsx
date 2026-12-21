import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { getMyTier } from '../../api/tiers'
import type { MyTier, Tier } from '../../api/tiers'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtPoints, tierLabel } from './format'

// Thẻ "Hạng thành viên" trên trang chủ khách (docs-api/tiers.yaml GET /me/tier):
// hạng hiện tại, thanh tiến độ tới hạng kế, ngày sẽ tụt hạng nếu không phát sinh hoá đơn tích điểm.
// Bấm từng hạng (tab) → hiện ưu đãi của hạng đó (chủ quán nhập ở màn Hạng thành viên, mỗi dòng 1 ưu đãi).
// Không tải được (chưa là hội viên, lỗi mạng) → ẩn, không làm hỏng trang chủ.

export default function TierProgress() {
  const [data, setData] = useState<MyTier | null>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    getMyTier(ctrl.signal)
      .then(setData)
      .catch(() => setData(null))
    return () => ctrl.abort()
  }, [])
  if (!data) return null

  const { current, next } = data
  const span = next ? next.minPoints - current.minPoints : 1
  const pct = next ? Math.max(0, Math.min(100, Math.round(((data.tierPoints - current.minPoints) / span) * 100))) : 100

  return (
    <section aria-label="Hạng thành viên" className="flex flex-col gap-3 rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex items-center justify-between gap-space-sm">
        <h2 className="text-body-semibold text-on-surface">Hạng thành viên</h2>
        <span className="inline-flex items-center gap-1 rounded-full bg-secondary-container px-2.5 py-0.5 text-label-badge text-on-secondary-container">
          <Icon name="workspace_premium" size={14} filled />
          {tierLabel(current.code)}
        </span>
      </div>
      <div>
        <div className="flex items-baseline justify-between text-body-sm">
          <span className="text-on-surface-variant">Điểm tích luỹ xét hạng</span>
          <span className="font-semibold text-on-surface tabular-nums">{fmtPoints(data.tierPoints)} điểm</span>
        </div>
        <div role="progressbar" aria-label="Tiến độ lên hạng" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="cust-wave-track mt-1.5 w-full">
          {/* Chất lỏng đỏ có sóng chạy trên mặt (liquid) */}
          <div className="cust-wave-fill" style={{ width: `${pct}%` }}>
            <svg viewBox="0 0 200 10" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 5 Q 12.5 0 25 5 T 50 5 T 75 5 T 100 5 T 125 5 T 150 5 T 175 5 T 200 5 V 10 H 0 Z" fill="rgba(255,255,255,0.28)" />
            </svg>
          </div>
        </div>
        <p className="mt-1.5 text-caption text-on-surface-variant">
          {next ? (
            <>
              Còn <strong className="text-on-surface">{fmtPoints(data.pointsToNext)} điểm</strong> để lên hạng {tierLabel(next.code)}.
            </>
          ) : (
            'Bạn đang ở hạng cao nhất.'
          )}
        </p>
      </div>
      {data.downgradeAt && (
        <p className="flex items-start gap-1.5 rounded-lg bg-surface-container-low px-3 py-2 text-caption text-on-surface-variant">
          <Icon name="schedule" size={16} className="mt-px shrink-0 text-secondary" />
          <span>
            Có hoá đơn tích điểm trước <strong className="text-on-surface">{fmtDate(data.downgradeAt)}</strong> để giữ hạng {tierLabel(current.code)}.
          </span>
        </p>
      )}
      <TierBenefits tiers={data.tiers} currentCode={current.code} tierPoints={data.tierPoints} />
    </section>
  )
}

// Ưu đãi theo hạng: mỗi dòng chủ quán nhập là 1 ưu đãi (bỏ gạch đầu dòng "-", "•", "+" nếu có)
const benefitLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-•+*]\s*/, '').trim())
    .filter(Boolean)

function TierBenefits({ tiers, currentCode, tierPoints }: { tiers: Tier[]; currentCode: Tier['code']; tierPoints: number }) {
  const [selected, setSelected] = useState<Tier['code']>(currentCode)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const idx = Math.max(0, tiers.findIndex((t) => t.code === selected))
  const tier = tiers[idx]
  if (!tier) return null
  const lines = benefitLines(tier.benefits)
  const isCurrent = tier.code === currentCode
  const missing = tier.minPoints - tierPoints

  // ← → Home End chuyển hạng (roving tabindex)
  function onKey(e: KeyboardEvent) {
    const go = { ArrowRight: idx + 1, ArrowLeft: idx - 1, Home: 0, End: tiers.length - 1 }[e.key]
    if (go === undefined) return
    e.preventDefault()
    const n = (go + tiers.length) % tiers.length
    setSelected(tiers[n].code)
    tabRefs.current[n]?.focus()
  }

  return (
    <div className="flex flex-col gap-2">
      <div role="tablist" aria-label="Các hạng" onKeyDown={onKey} className="grid grid-cols-4 gap-1 text-center">
        {tiers.map((t, i) => {
          const active = t.code === selected
          const mine = t.code === currentCode
          return (
            <button
              key={t.code}
              ref={(el) => {
                tabRefs.current[i] = el
              }}
              type="button"
              role="tab"
              id={`tier-tab-${t.code}`}
              aria-selected={active}
              aria-controls="tier-benefits-panel"
              tabIndex={active ? 0 : -1}
              onClick={() => setSelected(t.code)}
              className={`relative cursor-pointer rounded-lg px-1 py-1.5 text-caption transition-all duration-200 ${
                active
                  ? 'bg-primary-container font-semibold text-on-primary shadow-sm'
                  : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-on-surface'
              } ${mine && !active ? 'ring-1 ring-primary-container/70' : ''}`}
            >
              <span className="block">{tierLabel(t.code)}</span>
              <span className="block tabular-nums opacity-80">{fmtPoints(t.minPoints)}</span>
              {mine && <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-secondary ring-2 ring-surface-container-lowest" title="Hạng của bạn" />}
            </button>
          )
        })}
      </div>

      <div
        key={tier.code}
        id="tier-benefits-panel"
        role="tabpanel"
        aria-labelledby={`tier-tab-${tier.code}`}
        className="animate-fade-up rounded-lg bg-surface-container-low px-3 py-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <h3 className="text-body-sm-medium font-semibold text-on-surface">Ưu đãi hạng {tierLabel(tier.code)}</h3>
          <span
            className={`rounded-full px-2 py-0.5 text-label-badge ${
              isCurrent ? 'bg-secondary-container text-on-secondary-container' : missing > 0 ? 'bg-surface-container text-on-surface-variant' : 'bg-primary-fixed text-on-primary-fixed'
            }`}
          >
            {isCurrent ? 'Hạng của bạn' : missing > 0 ? `Cần thêm ${fmtPoints(missing)} điểm` : 'Đã vượt qua'}
          </span>
        </div>
        <p className="mt-0.5 text-caption text-on-surface-variant">Từ {fmtPoints(tier.minPoints)} điểm tích luỹ</p>
        {lines.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {lines.map((l, i) => (
              <li key={i} className="flex items-start gap-1.5 text-body-sm text-on-surface">
                <Icon name="check_circle" size={16} filled className="mt-px shrink-0 text-secondary" />
                <span>{l}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-body-sm text-on-surface-variant">Quán chưa công bố ưu đãi cho hạng này.</p>
        )}
      </div>
    </div>
  )
}
