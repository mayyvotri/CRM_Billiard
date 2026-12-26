import { useSyncExternalStore } from 'react'

// Nút "Cài ứng dụng" (PWA) trong menu tài khoản.
// - Chrome / Edge / Android: trình duyệt bắn sự kiện beforeinstallprompt (thường ngay khi tải trang, trước khi đăng nhập)
//   → giữ lại sự kiện từ lúc khởi động (initInstallPrompt trong main.tsx), bấm nút thì mới hiện hộp cài của trình duyệt.
// - iPhone / iPad: Safari không có sự kiện này → hiện hướng dẫn "Chia sẻ → Thêm vào MH chính".
// - Đang chạy dạng app (đã cài) hoặc vừa cài xong → ẩn nút.

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }
export type InstallMode = 'prompt' | 'ios' | null

let deferred: InstallEvent | null = null
let installed = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

export function initInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // không để trình duyệt tự hiện thanh cài: chỉ hiện khi người dùng bấm nút
    deferred = e as InstallEvent
    emit()
  })
  window.addEventListener('appinstalled', () => {
    deferred = null
    installed = true
    emit()
  })
}

/** Đang mở từ app đã cài (không phải tab trình duyệt) */
const isStandalone = () =>
  Boolean(window.matchMedia?.('(display-mode: standalone)').matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true
// iPadOS báo là "MacIntel" nhưng có màn cảm ứng
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

/** Điện thoại / máy tính bảng đang mở bằng trình duyệt: chấm công phải mở từ app đã cài để không gắn nhầm máy. */
export const isPhoneBrowser = () => !isStandalone() && (isIos() || /android/i.test(navigator.userAgent))

export function getInstallMode(): InstallMode {
  if (installed || isStandalone()) return null
  if (deferred) return 'prompt'
  return isIos() ? 'ios' : null
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useInstallMode() {
  return useSyncExternalStore(subscribe, getInstallMode, () => null)
}

/** Hiện hộp cài của trình duyệt (mỗi sự kiện chỉ dùng được 1 lần). Trả về true nếu người dùng đồng ý cài. */
export async function promptInstall() {
  const e = deferred
  if (!e) return false
  deferred = null
  emit()
  await e.prompt()
  const { outcome } = await e.userChoice
  if (outcome === 'accepted') {
    installed = true
    emit()
  }
  return outcome === 'accepted'
}
