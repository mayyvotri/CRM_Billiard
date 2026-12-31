// Nền phòng bida + kính lỏng + gợn nước. Một canvas dùng chung cho mọi màn (chuyển màn không dựng lại WebGL).
import room from '../assets/room.jpg'
import { leaveProgress } from './pageMotion'
import { FRAGMENT, MAX_CARDS } from './glassShader'

const LIFE = 3000
const CARD = '.bg-surface-container-lowest'
const BUSY = 'button,a,input,select,textarea,label,summary,[role="dialog"],[role="menu"],[role="listbox"],[draggable="true"],table,.u040'
type Drop = [number, number, number, number]
type Meta = { born: number; radius: number; skip: boolean }

let host: HTMLDivElement | null = null
let webgl = false
const drops: Drop[] = []
const meta = new WeakMap<Element, Meta>()
const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true

function drop(x: number, y: number, k = 1) {
  if (calm()) return
  if (webgl) {
    drops.push([x, y, performance.now(), k])
    if (drops.length > 12) drops.shift()
    return
  }
  if (k < 0.6) return
  for (let i = 0; i < 3; i++) {
    const e = document.createElement('i')
    e.className = 'g31-rip'
    e.style.left = `${x}px`
    e.style.top = `${y}px`
    document.body.append(e)
    e.animate(
      [
        { transform: 'scale(.04)', opacity: 0.85 - i * 0.2 },
        { transform: `scale(${1 - i * 0.16})`, opacity: 0 },
      ],
      { duration: 1500, delay: i * 170, easing: 'cubic-bezier(.15,.6,.35,1)', fill: 'both' },
    ).onfinish = () => e.remove()
  }
}

function listen() {
  let from: [number, number] | null = null
  addEventListener('pointerdown', (e) => {
    from = (e.target as Element).closest?.(BUSY) ? null : [e.clientX, e.clientY]
    if (from && e.pointerType === 'mouse' && !e.button) drop(...from)
  })
  addEventListener(
    'pointermove',
    (e) => {
      if (!from || e.pointerType !== 'mouse' || Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 46) return
      from = [e.clientX, e.clientY]
      drop(e.clientX, e.clientY, 0.42)
    },
    { passive: true },
  )
  addEventListener('pointerup', (e) => {
    if (from && e.pointerType !== 'mouse' && Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 12) drop(e.clientX, e.clientY)
    from = null
  })
  addEventListener('pointercancel', () => (from = null))
}

function metaOf(e: Element, now: number): Meta {
  let m = meta.get(e)
  if (!m) {
    const s = getComputedStyle(e)
    m = { born: now, radius: parseFloat(s.borderTopLeftRadius) || 0, skip: !!e.parentElement?.closest(CARD) || !!e.closest('[role="dialog"]') || (e.tagName === 'BUTTON' && !e.classList.contains('card-hover')) || /^(INPUT|SELECT|TEXTAREA|LABEL|A)$/.test(e.tagName) || s.position === 'absolute' || s.position === 'fixed' || s.position === 'sticky' }
    meta.set(e, m)
  }
  return m
}

function startGl(cv: HTMLCanvasElement, im: HTMLImageElement) {
  const gl = cv.getContext('webgl2', { alpha: false, antialias: false })
  if (!gl) return false
  const program = gl.createProgram()
  for (const [type, src] of [
    [gl.VERTEX_SHADER, '#version 300 es\nvoid main(){gl_Position=vec4(vec2(gl_VertexID%2,gl_VertexID/2)*4.-1.,0,1);}'],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    gl.attachShader(program, s)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false
  const u = (k: string) => gl.getUniformLocation(program, k)
  const U = { V: u('V'), I: u('I'), M: u('M'), R: u('R'), A: u('A'), n: u('n'), D: u('D'), m: u('m'), W: u('W'), Z: u('Z') }
  let last = ''
  let wet = false
  let mx = 0, my = 0, tx = 0, ty = 0
  addEventListener('pointermove', (e) => {
    if (calm()) return
    tx = (e.clientX / innerWidth - 0.5) * 26
    ty = (e.clientY / innerHeight - 0.5) * 16
  }, { passive: true })
  let batch = 0, batchAt = -1 // thẻ mới hiện lần lượt trong cùng 1 đợt
  const frame = (now: number) => {
    if (!webgl) return
    requestAnimationFrame(frame)
    if (!host?.isConnected) return
    const D = Math.min(devicePixelRatio || 1, 1.5)
    const w = Math.round(innerWidth * D), h = Math.round(innerHeight * D)
    mx += (tx - mx) * 0.07
    my += (ty - my) * 0.07
    while (drops.length && performance.now() - drops[0][2] > LIFE) drops.shift()
    const R: number[] = [], A: number[] = []
    for (const e of document.querySelectorAll<HTMLElement>(`.u040-rail, .cust-theme main ${CARD}`)) {
      const fresh = !meta.has(e)
      const m = metaOf(e, now)
      if (m.skip) continue
      const inMain = !e.classList.contains('u040-rail')
      const b = e.getBoundingClientRect()
      if (fresh && inMain && !calm()) {
        if (now - batchAt > 120) batch = 0
        batchAt = now
        const delay = 60 + Math.min(batch++, 9) * 55
        m.born = now + delay
        e.animate([{ opacity: 0, transform: 'translateY(26px) scale(.965)' }, { opacity: 1, transform: 'none' }], { duration: 560, delay, easing: 'cubic-bezier(.2,.8,.25,1)', fill: 'backwards' })
      }
      if (b.bottom < -30 || b.top > innerHeight + 30 || !b.width) continue
      const full = R.length >= MAX_CARDS * 4
      if (full !== e.hasAttribute('data-flat')) e.toggleAttribute('data-flat', full) // quá nhiều thẻ → thẻ còn lại dùng kính CSS
      if (full) continue
      const a = (1 - (1 - Math.min(1, Math.max(0, now - m.born) / 460)) ** 3) * (inMain ? 1 - leaveProgress() : 1)
      R.push(b.left * D, b.top * D, b.width * D, b.height * D)
      A.push(a, Math.min(m.radius, b.width / 2, b.height / 2) * D)
    }
    const key = [w, h, mx.toFixed(1), my.toFixed(1), ...R.map((x) => x.toFixed(1)), ...A.map((x) => x.toFixed(2))].join()
    if (key === last && !drops.length && !wet) return
    last = key
    wet = drops.length > 0
    if (cv.width !== w || cv.height !== h) {
      cv.width = w
      cv.height = h
    }
    gl.viewport(0, 0, w, h)
    gl.useProgram(program)
    gl.uniform2f(U.V, w, h)
    gl.uniform2f(U.I, im.naturalWidth, im.naturalHeight)
    gl.uniform2f(U.M, mx * D, my * D)
    gl.uniform1f(U.D, D)
    gl.uniform1i(U.n, R.length / 4)
    gl.uniform1f(U.Z, 1.05)
    gl.uniform1i(U.m, drops.length)
    if (drops.length) gl.uniform4fv(U.W, drops.flatMap((d) => [d[0] * D, d[1] * D, Math.max(0, performance.now() - d[2]) / 1000, d[3]]))
    if (R.length) {
      gl.uniform4fv(U.R, R)
      gl.uniform2fv(U.A, A)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im)
  gl.generateMipmap(gl.TEXTURE_2D)
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.MIRRORED_REPEAT)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  webgl = true
  document.documentElement.classList.add('g31-gl')
  requestAnimationFrame(frame)
  cv.addEventListener('webglcontextlost', () => {
    webgl = false
    cv.remove()
    document.documentElement.classList.remove('g31-gl')
  })
  return true
}

/** Phần tử nền (ảnh quán + canvas), tạo 1 lần. Điện thoại: ảnh + kính CSS + vòng nước CSS cho nhẹ máy. */
export function glassScene(): HTMLDivElement {
  if (host) return host
  host = document.createElement('div')
  host.className = 'g31-scene'
  const im = new Image()
  im.src = room
  im.alt = ''
  host.append(im)
  listen()
  const lite = innerWidth <= 1023 || (window.matchMedia?.('(pointer: coarse)').matches ?? true)
  if (!lite) {
    const cv = document.createElement('canvas')
    im.decode?.().then(() => startGl(cv, im) && host?.append(cv)).catch(() => {})
  }
  return host
}
