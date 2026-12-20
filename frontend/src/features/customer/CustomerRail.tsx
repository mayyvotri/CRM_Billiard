// Lucian UX/UI Prompt #040 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#040
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { Icon } from '../../components/Icon'
import { COMING_SOON } from './format'
import './CustomerRail.css'

// Thanh menu dọc co giãn (desktop) dùng chung cho giao diện khách hàng và quản trị (chủ quán / admin): chỉ icon; rê chuột (hoặc Tab vào) thì nới rộng,
// tên mục chạy ra từng dòng và bóp nội dung bên cạnh lại. Rê chuột phải dừng 150ms mới mở; rời chuột thì thu gọn ngay. Chọn mục thì vệt sáng trượt lên/xuống tới mục đó.
// Mỗi màn khách hàng tự render CustomerLayout → thanh menu được tạo lại khi chuyển màn: nhớ trạng thái
// trạng thái rê chuột và vị trí vệt sáng cũ (biến module): bấm chọn mục khi chuột còn trên menu thì menu vẫn mở,
// vệt sáng vẫn trượt từ mục cũ sang mục mới.

// group: tên nhóm bắt đầu từ mục này (quản trị chia nhóm; thu gọn = vạch ngăn, mở rộng = tên nhóm)
export type RailItem<P extends string = string> = { label: string; icon: string; page?: P; popup?: boolean; group?: string }
// Chế độ nhóm (quản trị): thu gọn chỉ hiện icon nhóm; mở rộng thì bấm tên nhóm để xổ các mục con (mỗi lúc 1 nhóm)
export type RailGroup<P extends string = string> = { title: string; icon: string; items: RailItem<P>[] }

type Props<P extends string> = {
  items?: RailItem<P>[]
  groups?: RailGroup<P>[] // có groups → menu dạng nhóm xổ xuống (bỏ qua items)
  page: P
  brandName: string
  brandCaption?: string // dòng nhỏ dưới tên (vd "Quản trị hệ thống")
  brandLogoUrl?: string | null
  user: { fullName: string; subtitle: string; avatarUrl: string | null } | null
  onNavigate: (page: P) => void
  onComingSoon?: (feature: string) => void
  onOpenProfile: () => void
}

let lastHighlightY: number | null = null // vị trí vệt sáng của màn trước
let lastHovered = false // chuột đang nằm trên menu khi chuyển màn
let lastOpenGroup: string | null | undefined // nhóm đang xổ ra (giữ qua các màn); undefined = theo màn đang mở
const OPEN_DELAY_MS = 150 // rê chuột lướt ngang qua menu thì không mở (tránh nội dung bị bóp lại liên tục)

export default function CustomerRail<P extends string>({
  items = [],
  groups,
  page,
  brandName,
  brandCaption,
  brandLogoUrl,
  user,
  onNavigate,
  onComingSoon = () => {},
  onOpenProfile,
}: Props<P>) {
  const [hovered, setHoveredState] = useState(() => lastHovered) // rê chuột / focus bàn phím bên trong menu
  const navRef = useRef<HTMLElement>(null)
  const setHovered = (v: boolean) => {
    lastHovered = v
    setHoveredState(v)
  }
  const wide = hovered
  const openTimer = useRef<number | null>(null)
  const cancelOpen = () => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current)
    openTimer.current = null
  }
  useEffect(() => cancelOpen, [])

  // Màn mới vừa dựng khi menu đang mở (bấm chọn mục lúc chuột còn trên menu): giữ mở; lần di chuột đầu tiên
  // nếu con trỏ không nằm trên menu (vd đã chuyển màn bằng nút ngoài menu) thì thu gọn.
  useEffect(() => {
    if (!lastHovered) return
    const onMove = (e: PointerEvent) => {
      document.removeEventListener('pointermove', onMove)
      const nav = navRef.current
      if (nav && !nav.contains(e.target as Node) && !nav.contains(document.activeElement)) setHovered(false)
    }
    document.addEventListener('pointermove', onMove)
    return () => document.removeEventListener('pointermove', onMove)
    // chỉ chạy lúc dựng menu
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const activeGroup = groups?.find((g) => g.items.some((it) => it.page === page))?.title ?? null
  const [openGroup, setOpenGroupState] = useState<string | null>(() => (lastOpenGroup === undefined ? activeGroup : lastOpenGroup))
  const toggleGroup = (title: string) => {
    const next = openGroup === title ? null : title
    lastOpenGroup = next
    setOpenGroupState(next)
  }
  const hlRef = useRef<HTMLLIElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const activeIndex = items.findIndex((it) => it.page === page)

  // Đặt vệt sáng: hiện ngay ở vị trí cũ, rồi trượt (transition .5s spring) tới mục đang chọn
  useLayoutEffect(() => {
    const hl = hlRef.current
    const target = itemRefs.current[activeIndex]?.parentElement
    if (!hl) return
    hl.style.visibility = activeIndex < 0 ? 'hidden' : 'visible'
    if (!target) return
    const y = target.offsetTop
    if (lastHighlightY !== null && lastHighlightY !== y) {
      hl.classList.add('is-instant')
      hl.style.setProperty('--y', `${lastHighlightY}px`)
      void hl.offsetWidth // áp vị trí cũ trước khi bật lại transition
      hl.classList.remove('is-instant')
    }
    hl.style.setProperty('--y', `${y}px`)
    lastHighlightY = y
  }, [activeIndex])

  // Mũi tên lên/xuống chuyển giữa các mục (vòng tròn), như bản gốc
  function onKeyDown(i: number, e: KeyboardEvent<HTMLButtonElement>) {
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!d) return
    e.preventDefault()
    if (groups) {
      // Chế độ nhóm: đi qua các nút đang hiện (bỏ mục con của nhóm đang thu gọn)
      const btns = Array.from(navRef.current?.querySelectorAll<HTMLButtonElement>('button.u040-it') ?? []).filter((b) => !b.closest('[inert]'))
      const at = btns.indexOf(e.currentTarget)
      btns[(at + d + btns.length) % btns.length]?.focus()
      return
    }
    itemRefs.current[(i + d + items.length) % items.length]?.focus()
  }

  // Hành động của 1 mục: có màn → chuyển màn; popup → hộp thoại; chưa có → "Sắp ra mắt"
  const actionOf = (item: RailItem<P>, current: boolean) =>
    item.page
      ? { onClick: () => !current && onNavigate(item.page as P) }
      : item.popup
        ? { onClick: () => onComingSoon(item.label), 'aria-haspopup': 'dialog' as const }
        : COMING_SOON

  return (
    <div className={`u040${wide ? ' is-wide' : ''}`}>
      <nav
        ref={navRef}
        className="u040-rail"
        aria-label="Menu chính"
        onMouseEnter={() => {
          cancelOpen()
          openTimer.current = window.setTimeout(() => {
            openTimer.current = null
            setHovered(true)
          }, OPEN_DELAY_MS)
        }}
        onMouseLeave={() => {
          cancelOpen()
          setHovered(false)
        }}
        onFocus={() => {
          cancelOpen()
          setHovered(true) // bàn phím: mở ngay
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !e.currentTarget.matches(':hover')) setHovered(false)
        }}
      >
        <div className="u040-top">
          <span className="u040-logo">
            {brandLogoUrl ? <img src={brandLogoUrl} alt={`Logo ${brandName}`} /> : <Icon name="sports_bar" size={22} />}
          </span>
          <span className="u040-name" title={brandName}>
            {brandName}
            {brandCaption && <small>{brandCaption}</small>}
          </span>
        </div>
        {groups ? (
          <ul className="u040-nav is-grouped">
            {groups.map((g, gi) => {
              const open = wide && openGroup === g.title
              const holdsActive = g.title === activeGroup
              const listId = 'u040-g-' + gi
              return (
                <li key={g.title} className={'u040-sec' + (open ? ' is-open' : '')}>
                  <button
                    className={'u040-it u040-head' + (holdsActive && !open ? ' is-active' : '')}
                    type="button"
                    style={{ '--i': gi } as CSSProperties}
                    aria-expanded={open}
                    aria-controls={listId}
                    onKeyDown={(e) => onKeyDown(-1, e)}
                    onClick={() => toggleGroup(g.title)}
                  >
                    <span className="u040-ic" aria-hidden="true">
                      <Icon name={g.icon} size={22} filled={holdsActive} />
                    </span>
                    <span className="u040-lb">{g.title}</span>
                    <span className="u040-chev" aria-hidden="true">
                      <Icon name="expand_more" size={18} />
                    </span>
                  </button>
                  {/* Mục con: luôn có trong DOM để co giãn mượt; nhóm đang đóng thì inert (không focus, trình đọc màn hình bỏ qua) */}
                  <div className="u040-sub" id={listId} inert={!open}>
                    <ul>
                      {g.items.map((item, i) => {
                        const current = item.page === page
                        return (
                          <li key={item.label + (item.page ?? '')}>
                            <button
                              className="u040-it u040-child"
                              type="button"
                              style={{ '--i': i } as CSSProperties}
                              aria-current={current ? 'page' : undefined}
                              onKeyDown={(e) => onKeyDown(-1, e)}
                              {...actionOf(item, current)}
                            >
                              <span className="u040-ic" aria-hidden="true">
                                <Icon name={item.icon} size={19} filled={current} />
                              </span>
                              <span className="u040-lb">{item.label}</span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <ul className="u040-nav">
            <li ref={hlRef} className="u040-hl" role="presentation" />
            {items.map((item, i) => {
              const current = item.page === page
              const target = item.page
              const action = target
                ? { onClick: () => !current && onNavigate(target) }
                : item.popup
                  ? { onClick: () => onComingSoon(item.label), 'aria-haspopup': 'dialog' as const }
                  : COMING_SOON
              return (
                <Fragment key={item.label}>
                  {item.group && (
                    <li className="u040-gp" role="presentation">
                      <span>{item.group}</span>
                    </li>
                  )}
                <li>
                  <button
                    ref={(el) => {
                      itemRefs.current[i] = el
                    }}
                    className="u040-it"
                    type="button"
                    style={{ '--i': i } as CSSProperties}
                    aria-current={current ? 'page' : undefined}
                    onKeyDown={(e) => onKeyDown(i, e)}
                    {...action}
                  >
                    <span className="u040-ic" aria-hidden="true">
                      <Icon name={item.icon} size={22} filled={current} />
                    </span>
                    <span className="u040-lb">{item.label}</span>
                  </button>
                </li>
                </Fragment>
              )
            })}
          </ul>
        )}
        {user && (
          <button type="button" className="u040-me" onClick={onOpenProfile} aria-label="Hồ sơ cá nhân" title="Hồ sơ cá nhân">
            <span className="u040-av" aria-hidden="true">
              {user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : <Icon name="person" size={18} />}
            </span>
            <span className="u040-mt">
              {user.fullName}
              <small>{user.subtitle}</small>
            </span>
          </button>
        )}
      </nav>
    </div>
  )
}
