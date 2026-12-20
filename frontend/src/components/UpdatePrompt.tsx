/// <reference types="vite-plugin-pwa/react" />
import { useEffect } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { Icon } from './Icon'

// PWA: đăng ký service worker (chỉ có ở bản build) và báo khi có phiên bản mới.
// Không tự tải lại: người dùng bấm "Tải lại" khi đã xong thao tác (tránh mất hoá đơn / lượt đổi quà đang nhập dở).
const CHECK_UPDATE_MS = 60 * 60 * 1000 // app mở lâu (máy quầy) → mỗi giờ kiểm tra bản mới
const OFFLINE_READY_MS = 4000

export default function UpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (registration) setInterval(() => void registration.update(), CHECK_UPDATE_MS)
    },
  })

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
