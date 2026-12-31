import { useState } from 'react'
import { monthLabel } from '../../api/admin'
import type { MonthlyStat } from '../../api/admin'
import { fmtPoints } from '../customer/format'

// Biểu đồ cột doanh thu theo tháng (1 chuỗi số → 1 màu, không chú thích).
// Cột mảnh bo 4px đầu cột, khe 2px; rê chuột / focus bàn phím vào cả cột → tooltip (tháng, doanh thu, số hoá đơn).
// Số liệu đầy đủ luôn có ở bảng đi kèm (không phụ thuộc màu / hover).

const short = (n: number) => (n >= 1e9 ? `${(n / 1e9).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tỷ` : n >= 1e6 ? `${(n / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} tr` : fmtPoints(n))

export default function RevenueBars({ data, label }: { data: MonthlyStat[]; label: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(...data.map((d) => d.revenue), 0)
  return (
    <figure aria-label={label} className="m-0">
      <div className="relative flex h-52 items-end pt-6 gap-[2px] border-b border-surface-container-highest">
        {max > 0 && <span className="pointer-events-none absolute top-0 left-0 text-caption text-on-surface-variant">{short(max)} đ</span>}
        {data.map((d, i) => {
          const h = max ? Math.max((d.revenue / max) * 100, d.revenue ? 2 : 0) : 0
          return (
            <div
              key={d.month}
              tabIndex={0}
              aria-label={`${monthLabel(d.month)}: ${fmtPoints(d.revenue)} đ, ${fmtPoints(d.invoices)} hoá đơn`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              className="relative flex h-full flex-1 cursor-default items-end justify-center outline-none focus-visible:bg-surface-container-low"
            >
              <div
                className={`w-full max-w-14 g31-up rounded-t-[4px] bg-[#e8704a] transition-opacity ${hover === i || (hover === null && i === data.length - 1) ? '' : 'opacity-60'}`}
                style={{ height: `${h}%`, animationDelay: `${i * 60}ms` }}
              />
              {hover === i && (
                <div role="tooltip" className="pointer-events-none absolute bottom-full z-10 mb-1 rounded-lg bg-inverse-surface px-2.5 py-1.5 text-caption whitespace-nowrap text-inverse-on-surface shadow-lg">
                  <div className="font-semibold">{monthLabel(d.month)}</div>
                  <div>{fmtPoints(d.revenue)} đ · {fmtPoints(d.invoices)} hoá đơn</div>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="mt-1 flex gap-[2px]">
        {data.map((d) => (
          <span key={d.month} className="flex-1 text-center text-caption text-on-surface-variant">
            {monthLabel(d.month).split('/')[0]}
            <span className="hidden sm:inline">/{monthLabel(d.month).split('/')[1]}</span>
          </span>
        ))}
      </div>
    </figure>
  )
}
