import { useLayoutEffect, useRef } from 'react'
import { Icon } from './Icon'
import { arrivePage, slideTo, tapMenu } from './pageMotion'

// Thanh nút dưới màn hình điện thoại: tối đa 5 mục hay dùng nhất của mỗi vai trò, mục giữa nổi lên.
// leaves = bấm vào thì sang màn khác (mục "Menu" chỉ mở ngăn kéo)
export type MobileTab = { label: string; icon: string; active?: boolean; main?: boolean; leaves?: boolean; onSelect: () => void }

export default function MobileTabs({ items }: { items: MobileTab[] }) {
  const pill = useRef<HTMLSpanElement>(null)
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const active = items.findIndex((t) => t.active)
  const move = (i: number) => {
    const b = refs.current[i]
    if (!pill.current || !b) return
    pill.current.style.width = `${b.offsetWidth}px`
    slideTo('tabs', pill.current, b.offsetLeft, 'X')
  }
  useLayoutEffect(() => {
    const place = () => move(active)
    place()
    arrivePage()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [active])
  return (
    <nav aria-label="Menu nhanh" className="g31-tabs lg:hidden">
      <span ref={pill} aria-hidden="true" className="g31-pill" style={{ visibility: active < 0 ? 'hidden' : 'visible' }} />
      {items.map((t, i) => (
        <button
          key={t.label}
          ref={(el) => {
            refs.current[i] = el
          }}
          type="button"
          onClick={(e) => {
            if (t.leaves && !t.active) {
              move(i)
              tapMenu(e.currentTarget)
            }
            t.onSelect()
          }}
          aria-current={t.active ? 'page' : undefined}
          className={t.main ? 'is-main' : undefined}
        >
          <span data-pop>
            <Icon name={t.icon} size={22} filled={t.active} />
          </span>
          {t.label}
        </button>
      ))}
    </nav>
  )
}
