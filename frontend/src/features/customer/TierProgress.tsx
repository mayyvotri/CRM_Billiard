import { useEffect, useState } from 'react'
import { getMyTier } from '../../api/tiers'
import type { MyTier } from '../../api/tiers'
import { Icon } from '../../components/Icon'
import { fmtDate, fmtPoints, tierLabel } from './format'

// Thẻ "Hạng thành viên" trên trang chủ khách (docs-api/tiers.yaml GET /me/tier):
// hạng hiện tại, thanh tiến độ tới hạng kế, ngày sẽ tụt hạng nếu không phát sinh hoá đơn tích điểm, quyền lợi.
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
      {current.benefits && (
        <div>
          <h3 className="text-caption font-semibold text-on-surface-variant uppercase">Quyền lợi hạng {tierLabel(current.code)}</h3>
          <p className="mt-0.5 text-body-sm whitespace-pre-line text-on-surface">{current.benefits}</p>
        </div>
      )}
      <ol aria-label="Các hạng" className="grid grid-cols-4 gap-1 text-center">
        {data.tiers.map((t) => (
          <li
            key={t.code}
            aria-current={t.code === current.code ? 'step' : undefined}
            className={`rounded-lg px-1 py-1.5 text-caption ${t.code === current.code ? 'bg-primary-container font-semibold text-on-primary' : 'bg-surface-container-low text-on-surface-variant'}`}
          >
            <span className="block">{tierLabel(t.code)}</span>
            <span className="block tabular-nums opacity-80">{fmtPoints(t.minPoints)}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}
