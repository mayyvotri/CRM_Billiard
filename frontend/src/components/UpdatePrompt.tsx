/// <reference types="vite-plugin-pwa/react" />
import { useEffect, useRef, useState } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { Icon } from './Icon'

// PWA: đăng ký service worker (chỉ có ở bản build) và báo khi có phiên bản mới.
// - Hỏi bản mới khi mở app, mỗi lần quay lại app từ nền, khi có mạng lại, và 10 phút 1 lần khi app mở lâu.
//   (Điện thoại dừng bộ đếm giờ khi app ở nền, nên phải hỏi ngay lúc quay lại.)
// - Vừa mở app, chưa chạm vào gì mà có bản mới → tự cập nhật luôn.
// - Đã thao tác rồi → không tự tải lại, chờ bấm "Tải lại" (tránh mất nội dung đang nhập dở). "Để sau" → nhắc lại lần quay lại app kế tiếp.
const CHECK_UPDATE_MS = 10 * 60 * 1000
const MIN_GAP_MS = 30 * 1000 // chuyển qua lại liên tục không hỏi dồn
const AUTO_UPDATE_MS = 20 * 1000 // còn tính là "vừa mở app"
const OFFLINE_READY_MS = 4000

export default function UpdatePrompt() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null)
  const openedAt = useRef(0)
  const touched = useRef(false)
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
    openedAt.current = Date.now()
    const touch = () => {
      touched.current = true
    }
    const events = ['pointerdown', 'keydown'] as const
    events.forEach((e) => window.addEventListener(e, touch, { once: true, capture: true }))
    return () => events.forEach((e) => window.removeEventListener(e, touch, { capture: true }))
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
    if (needRefresh && !touched.current && Date.now() - openedAt.current < AUTO_UPDATE_MS) void updateServiceWorker(true)
  }, [needRefresh, updateServiceWorker])

  useEffect(() => {
    if (!offlineReady) return
    const t = setTimeout(() => setOfflineReady(false), OFFLINE_READY_MS)
    return () => clearTimeout(t)
  }, [offlineReady, setOfflineReady])

  if (!needRefresh && !offlineReady) return null
  return (
    <div
      role={needRefresh ? 'alertdialog' : 'status'}
      aria-label={needRefresh ? 'Cập nhật ứng dụng' : undefined}
      className="animate-slide-down fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] left-4 z-[100] mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-[#17131a]/95 px-4 py-3 text-sm text-[#f8fafc] shadow-[0_20px_50px_rgba(0,0,0,0.55)] ring-1 ring-white/10 backdrop-blur-xl sm:right-6 sm:left-auto"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-700/30 text-red-300">
        <Icon name={needRefresh ? 'system_update' : 'offline_pin'} size={20} />
      </span>
      <p className="min-w-0 flex-1">{needRefresh ? 'Đã có phiên bản mới của Điểm Hẹn.' : 'Ứng dụng đã sẵn sàng, mở được cả khi mất mạng.'}</p>
      {needRefresh && (
        <>
          <button type="button" onClick={() => setNeedRefresh(false)} className="cursor-pointer rounded-lg px-2.5 py-1.5 font-medium text-white/70 hover:bg-white/10 hover:text-white">
            Để sau
          </button>
          <button type="button" onClick={() => void updateServiceWorker(true)} className="cursor-pointer rounded-lg bg-red-700 px-3 py-1.5 font-semibold text-white hover:bg-red-600">
            Tải lại
          </button>
        </>
      )}
    </div>
  )
}
