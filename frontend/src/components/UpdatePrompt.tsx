/// <reference types="vite-plugin-pwa/react" />
import { useEffect, useRef, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { Icon } from './Icon'

// PWA: đăng ký service worker (chỉ có ở bản build) và báo khi có phiên bản mới.
// - Hỏi bản mới khi mở app, mỗi lần quay lại app từ nền, khi có mạng lại, và 10 phút 1 lần khi app mở lâu.
//   (Điện thoại dừng bộ đếm giờ khi app ở nền, nên phải hỏi ngay lúc quay lại.)
// - Có bản mới → tự tải lại, không cần bấm (màn đang mở được giữ như khi F5).
// - Đang nhập dở / đang mở hộp thoại / đang quét camera → đợi xong mới tải lại (tránh mất nội dung), trong lúc đó hiện thông báo để bấm cập nhật ngay.
const CHECK_UPDATE_MS = 10 * 60 * 1000
const MIN_GAP_MS = 30 * 1000 // chuyển qua lại liên tục không hỏi dồn
const IDLE_MS = 5 * 1000 // vừa chạm xong thì đợi một chút (có thể đang gửi dữ liệu)
const RETRY_MS = 2000

// Các ô người dùng đã nhập: còn trên màn và còn nội dung = đang nhập dở
const edited = new Set<HTMLInputElement>()
function isBusy() {
  if (document.querySelector('[role="dialog"]:not([inert]), video')) return true
  for (const el of edited) if (!el.isConnected || !el.value) edited.delete(el)
  return edited.size > 0
}
const OFFLINE_READY_MS = 4000

export default function UpdatePrompt() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null)
  const lastTouch = useRef(0)
  const [blocked, setBlocked] = useState(false) // có bản mới nhưng đang nhập dở
  const [hidden, setHidden] = useState(false) // đã bấm "Để sau": ẩn thông báo, nhập xong vẫn tự cập nhật
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, r) {
      if (r) setRegistration(r)
    },
  })

  useEffect(() => {
    const touch = (e: Event) => {
      lastTouch.current = Date.now()
      if (e.type === 'input' && e.target instanceof HTMLElement && 'value' in e.target) edited.add(e.target as HTMLInputElement)
    }
    const events = ['pointerdown', 'keydown', 'input'] as const
    events.forEach((e) => window.addEventListener(e, touch, true))
    return () => events.forEach((e) => window.removeEventListener(e, touch, true))
  }, [])

  useEffect(() => {
    if (!registration) return
    let last = Date.now() // lúc đăng ký trình duyệt vừa hỏi rồi
    const check = () => {
      if (document.visibilityState !== 'visible') return
      if (registration.waiting) setNeedRefresh(true)
      if (Date.now() - last < MIN_GAP_MS) return
      last = Date.now()
      registration.update().catch(() => {}) // mất mạng: lần sau hỏi lại
    }
    const timer = setInterval(check, CHECK_UPDATE_MS)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
    }
  }, [registration, setNeedRefresh])

  useEffect(() => {
    if (!needRefresh) return
    const apply = () => {
      const busy = isBusy()
      setBlocked(busy)
      if (busy || Date.now() - lastTouch.current < IDLE_MS) return
      clearInterval(timer)
      void updateServiceWorker(true)
    }
    const timer = setInterval(apply, RETRY_MS)
    const first = setTimeout(apply)
    return () => {
      clearInterval(timer)
      clearTimeout(first)
    }
  }, [needRefresh, updateServiceWorker])

  useEffect(() => {
    if (!offlineReady) return
    const t = setTimeout(() => setOfflineReady(false), OFFLINE_READY_MS)
    return () => clearTimeout(t)
  }, [offlineReady, setOfflineReady])

  const asking = needRefresh && blocked && !hidden
  if (!asking && (needRefresh || !offlineReady)) return null
  return (
    <div
      role={asking ? 'alertdialog' : 'status'}
      aria-label={asking ? 'Cập nhật ứng dụng' : undefined}
      className="animate-slide-down fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] left-4 z-[100] mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-[#17131a]/95 px-4 py-3 text-sm text-[#f8fafc] shadow-[0_20px_50px_rgba(0,0,0,0.55)] ring-1 ring-white/10 backdrop-blur-xl sm:right-6 sm:left-auto"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-700/30 text-red-300">
        <Icon name={asking ? 'system_update' : 'offline_pin'} size={20} />
      </span>
      <p className="min-w-0 flex-1">{asking ? 'Đã có phiên bản mới, tự cập nhật khi bạn nhập xong.' : 'Ứng dụng đã sẵn sàng, mở được cả khi mất mạng.'}</p>
      {asking && (
        <>
          <button type="button" onClick={() => setHidden(true)} className="cursor-pointer rounded-lg px-2.5 py-1.5 font-medium text-white/70 hover:bg-white/10 hover:text-white">
            Để sau
          </button>
          <button type="button" onClick={() => void updateServiceWorker(true)} className="cursor-pointer rounded-lg bg-red-700 px-3 py-1.5 font-semibold text-white hover:bg-red-600">
            Cập nhật ngay
          </button>
        </>
      )}
    </div>
  )
}
