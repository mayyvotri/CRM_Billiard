// Chuyển động khi bấm menu: vệt sáng trượt tới mục vừa bấm, icon nảy, nội dung cũ mờ đi rồi các tấm kính mới hiện lần lượt.
// Mỗi màn tự dựng lại khung + menu nên vị trí / thời điểm trượt được nhớ ở đây để màn mới chạy tiếp, không giật.

const SLIDE_MS = 520
const LEAVE_MS = 150
const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true

let leaving: { at: number; anim: Animation } | null = null

/** 0 → 1: nội dung cũ đã mờ tới đâu (kính vẽ bằng WebGL mờ theo). */
export const leaveProgress = () => (leaving ? Math.min(1, (performance.now() - leaving.at) / LEAVE_MS) : 0)

/** Vừa bấm sang màn khác: làm mờ nội dung đang có. */
function leavePage() {
  const main = document.querySelector<HTMLElement>('.cust-theme main')
  if (!main?.animate || calm()) return
  leaving?.anim.cancel()
  const mine = { at: performance.now(), anim: main.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(.985)' }], { duration: LEAVE_MS, easing: 'ease-in', fill: 'forwards' }) }
  leaving = mine
  // Màn mới tải chậm / không chuyển được → hiện lại nội dung cũ
  window.setTimeout(() => leaving === mine && arrivePage(), 900)
}

/** Màn mới đã lên. */
export function arrivePage() {
  leaving?.anim.cancel()
  leaving = null
}

type Slide = { from: number; to: number; at: number }
const slides: Record<string, Slide | undefined> = {}

function play(el: HTMLElement, axis: 'X' | 'Y', s: Slide) {
  const now = performance.now() - s.at
  if (!el.animate || calm() || now >= SLIDE_MS || s.from === s.to) return
  const stretch = 1 + Math.min(0.35, Math.abs(s.to - s.from) / 500)
  const at = (v: number, k = 1) => `translate${axis}(${v}px) scale${axis}(${k})`
  for (const a of el.getAnimations()) a.cancel()
  el.animate(
    [
      { transform: at(s.from), easing: 'cubic-bezier(.5,0,.3,1)' },
      { transform: at(s.from + (s.to - s.from) * 0.62, stretch), offset: 0.38, easing: 'cubic-bezier(.2,.7,.3,1)' },
      { transform: at(s.to + Math.sign(s.to - s.from) * 4), offset: 0.74, easing: 'ease-out' },
      { transform: at(s.to) },
    ],
    { duration: SLIDE_MS },
  ).currentTime = now
}

/** Đặt vệt sáng của menu `name` ở vị trí `to`; khác vị trí trước thì trượt tới (đang trượt dở thì chạy tiếp). */
export function slideTo(name: string, el: HTMLElement, to: number, axis: 'X' | 'Y') {
  const last = slides[name]
  if (!last || last.to !== to) slides[name] = { from: last?.to ?? to, to, at: performance.now() }
  el.style.transform = `translate${axis}(${to}px)`
  play(el, axis, slides[name]!)
}

/** Bấm 1 mục menu để sang màn khác. */
export function tapMenu(button: HTMLElement) {
  leavePage()
  if (!button.animate || calm()) return
  button.querySelector('[data-pop]')?.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(.72) rotate(-8deg)', offset: 0.25 }, { transform: 'scale(1.28) rotate(6deg)', offset: 0.6 }, { transform: 'scale(1)' }],
    { duration: 460, easing: 'ease-out' },
  )
}
