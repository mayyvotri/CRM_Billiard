import { useEffect, useRef } from 'react'

// Nút "Tiếp tục với Google" (UC-03) bằng Google Identity Services.
// Script https://accounts.google.com/gsi/client nạp trong index.html; client_id lấy từ VITE_GOOGLE_CLIENT_ID (.env.local).
// Google không cho tự vẽ nút lấy ID token, nên luôn dùng nút chính thức (renderButton):
// - appearance 'official': hiện nút của Google (có thể kèm gợi ý tài khoản đã đăng nhập trên trình duyệt).
// - appearance 'glass' (màn Đăng nhập Stitch): vẽ nút kính "Tiếp tục với Google" theo thiết kế, nút của Google
//   phủ trong suốt lên trên → không lộ gợi ý tài khoản; bấm vào mới mở popup chọn tài khoản Google.

type GoogleCredentialResponse = { credential: string }
type GoogleId = {
  initialize: (config: { client_id: string; callback: (res: GoogleCredentialResponse) => void; ux_mode?: 'popup' }) => void
  renderButton: (parent: HTMLElement, options: Record<string, unknown>) => void
}
declare global {
  interface Window {
    google?: { accounts: { id: GoogleId } }
  }
}

type Props = {
  onCredential: (credential: string) => void
  text?: 'continue_with' | 'signup_with' | 'signin_with'
  appearance?: 'official' | 'glass'
  disabled?: boolean
}

const WAIT_STEP_MS = 100
const WAIT_MAX_MS = 10_000

// GIS chỉ nên initialize() 1 lần cho mỗi trang (StrictMode chạy effect 2 lần, đổi màn Login ↔ Register).
// Khởi tạo 1 lần với callback chung, rồi chuyển credential tới nút đang hiển thị.
let initializedGis: GoogleId | null = null
let initializedClientId: string | null = null
let activeCallback: ((credential: string) => void) | null = null

function ensureInitialized(gis: GoogleId, clientId: string) {
  if (initializedGis === gis && initializedClientId === clientId) return
  gis.initialize({ client_id: clientId, callback: (res) => activeCallback?.(res.credential), ux_mode: 'popup' })
  initializedGis = gis
  initializedClientId = clientId
}

export function GoogleButton({ onCredential, text = 'continue_with', appearance = 'official', disabled }: Props) {
  const container = useRef<HTMLDivElement>(null)
  // Giữ callback mới nhất mà không phải khởi tạo lại Google mỗi lần render
  const callback = useRef(onCredential)
  useEffect(() => {
    callback.current = onCredential
  }, [onCredential])

  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined

  useEffect(() => {
    if (!clientId) return
    let waited = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    // Script GIS nạp async: đợi window.google sẵn sàng (tối đa 10 giây)
    const render = () => {
      const gis = window.google?.accounts.id
      const el = container.current
      if (!gis || !el) {
        waited += WAIT_STEP_MS
        if (waited < WAIT_MAX_MS) timer = setTimeout(render, WAIT_STEP_MS)
        return
      }
      ensureInitialized(gis, clientId)
      // Nút đang hiển thị nhận credential (luôn gọi callback mới nhất qua ref)
      activeCallback = (credential) => callback.current(credential)
      el.innerHTML = ''
      gis.renderButton(el, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        shape: 'rectangular',
        text,
        locale: 'vi',
        logo_alignment: 'center',
        width: Math.min(400, Math.max(200, el.offsetWidth || 400)), // GIS giới hạn 200–400px
      })
    }
    render()
    return () => clearTimeout(timer)
  }, [clientId, text])

  // Chưa cấu hình client_id: không hiện nút (đăng nhập email vẫn dùng bình thường)
  if (!clientId) return null

  if (appearance === 'glass') {
    return (
      <div
        data-testid="google-button"
        aria-disabled={disabled || undefined}
        className={`group relative h-12 w-full overflow-hidden rounded-[12px] border border-white/20 bg-white/10 text-white shadow-sm transition-all duration-200 focus-within:ring-4 focus-within:ring-accent/25 hover:-translate-y-0.5 hover:bg-white/15 ${
          disabled ? 'pointer-events-none opacity-60' : ''
        }`}
      >
        {/* Phần nhìn thấy theo Stitch (chỉ trang trí; tên nút cho trình đọc màn hình nằm trong nút Google bên dưới) */}
        <div aria-hidden="true" className="pointer-events-none flex h-full items-center justify-center gap-3 text-body-sm-medium">
          <GoogleLogo />
          <span>Tiếp tục với Google</span>
        </div>
        {/* Nút chính thức của Google: trong suốt, phủ kín khung (GIS tối đa 400px nên phóng nhẹ cho đủ rộng) */}
        <div
          ref={container}
          className="absolute inset-0 flex scale-x-[1.12] scale-y-[1.2] cursor-pointer items-center justify-center opacity-[0.01]"
        />
      </div>
    )
  }

  return (
    <div
      data-testid="google-button"
      aria-disabled={disabled || undefined}
      className={`flex min-h-11 w-full items-center justify-center ${disabled ? 'pointer-events-none opacity-60' : ''}`}
    >
      <div ref={container} className="flex w-full justify-center" />
    </div>
  )
}

// Logo Google 4 màu (SVG lấy từ HTML Stitch)
function GoogleLogo() {
  return (
    <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" fill="#FBBC05" />
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" fill="#EA4335" />
    </svg>
  )
}
