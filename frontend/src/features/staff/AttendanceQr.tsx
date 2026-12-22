import { useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { getAttendanceQr } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import AdminLayout from '../admin/AdminLayout'
import type { AdminPage } from '../admin/AdminLayout'
import { genericError } from '../admin/adminUiUtils'

// Màn "Mã QR chấm công": quản lý (hoặc chủ quán) mở trên máy của mình cho nhân viên quét (23/12/2026: bỏ tài khoản
// "Máy chấm công"). Mã tự đổi mỗi 30 giây (backend quyết định).
// Lỗi mạng → ẩn mã cũ (đã hết hạn) và tự thử lại sau 5 giây.
// Chống gian lận:
// - Quán đã lưu "Wi-Fi của quán" (Lịch & Chấm công): điện thoại nhân viên chỉ cần nối Wi-Fi đó, máy hiện mã dùng mạng nào cũng được.
// - Chưa lưu: mỗi lần lấy mã máy chủ ghi lại mạng máy này đang dùng → nhân viên phải dùng cùng mạng, máy này phải nối Wi-Fi quán.
//   Quản lý tự quét mã của mình khi không có máy nào khác hiện mã cùng mạng → nhãn "Tự chấm bằng mã của mình".

const RETRY_MS = 5000

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}

export default function AttendanceQr({ user, onLogout, onNavigate }: Props) {
  const [token, setToken] = useState<string | null>(null)
  const [network, setNetwork] = useState<string | null>(null)
  const [fixedWifi, setFixedWifi] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })

  useEffect(() => {
    const ctrl = new AbortController()
    let timer: number | undefined
    const load = async () => {
      try {
        const qr = await getAttendanceQr(ctrl.signal)
        if (ctrl.signal.aborted) return
        setToken(qr.token)
        setNetwork(qr.network ?? null)
        setFixedWifi(qr.fixedWifi ?? [])
        setError(null)
        timer = window.setTimeout(load, qr.refreshInMs + 200)
      } catch (err) {
        if (ctrl.signal.aborted) return
        setToken(null)
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setError(genericError(err, 'Chỉ chủ quán hoặc quản lý mới hiện được mã chấm công.'))
        if (!(err instanceof ApiError && err.code === 'FORBIDDEN')) timer = window.setTimeout(load, RETRY_MS)
      }
    }
    void load()
    return () => {
      ctrl.abort()
      window.clearTimeout(timer)
    }
  }, [])

  return (
    <AdminLayout page="attendanceQr" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <section aria-label="Mã QR chấm công" className="mx-auto flex w-full max-w-xl flex-col items-center gap-space-lg rounded-2xl bg-surface-container-lowest p-space-xl text-center shadow-sm">
        <div>
          <h1 className="text-headline-lg tracking-tight text-on-surface">Mã QR chấm công</h1>
          <p className="mt-1 text-body-sm text-on-surface-variant">Nhân viên mở Dashboard nhân viên trên điện thoại, bấm "Vào ca" hoặc "Tan ca" rồi quét mã này.</p>
        </div>
        {import.meta.env.DEV && (
          // Bản chạy thử (npm run dev): mã ký bằng khoá của máy chủ thử → điện thoại dùng trang web chính thức quét sẽ bị từ chối
          <p role="note" className="rounded-xl bg-tertiary-fixed px-space-md py-2 text-left text-caption text-on-tertiary-fixed-variant">
            Đây là bản chạy thử trên máy tính. Điện thoại mở trang web chính thức sẽ không quét được mã này. Muốn chấm công thật, hãy mở
            Mã QR chấm công trên trang web chính thức.
          </p>
        )}
        {token ? (
          <div className="w-full max-w-[340px] rounded-2xl bg-white p-4" data-testid="attendance-qr" data-token={token}>
            <QRCodeSVG value={token} size={320} level="M" marginSize={1} className="h-auto w-full" title="Mã QR chấm công" />
          </div>
        ) : error ? (
          <p role="alert" className="rounded-xl bg-error-container/60 p-space-md text-body-sm text-on-error-container">
            {error}
          </p>
        ) : (
          <p role="status" className="py-space-xl text-body-sm text-on-surface-variant">
            Đang tạo mã…
          </p>
        )}
        <p className="flex items-center gap-space-xs text-caption text-on-surface-variant">
          <Icon name="autorenew" size={16} /> Mã tự đổi mỗi 30 giây, ảnh chụp mã cũ không dùng được.
        </p>
        {fixedWifi.length > 0 ? (
          <p className="flex items-center gap-space-xs text-caption text-on-surface-variant">
            <Icon name="wifi" size={16} /> Điện thoại nhân viên phải nối Wi-Fi của quán ({fixedWifi.join(', ')}). Máy này dùng mạng nào cũng được.
          </p>
        ) : (
          <p className="flex items-center gap-space-xs text-caption text-on-surface-variant">
            <Icon name="wifi" size={16} /> Điện thoại nhân viên phải dùng cùng Wi-Fi với máy này{network ? ` (mạng ${network})` : ''}. Lưu "Wi-Fi của quán" trong Lịch &amp; Chấm công để không phụ thuộc máy này.
          </p>
        )}
        {user.role === 'STAFF' && fixedWifi.length === 0 && (
          <p className="flex items-center gap-space-xs text-caption text-on-surface-variant">
            <Icon name="info" size={16} /> Bạn tự quét mã của chính mình thì lượt chấm được gắn nhãn để chủ quán xem lại.
          </p>
        )}
      </section>
    </AdminLayout>
  )
}
