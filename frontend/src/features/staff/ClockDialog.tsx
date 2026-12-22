import { useState } from 'react'
import { scanAttendance } from '../../api/attendance'
import type { Attendance } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { Banner, CancelBtn, Modal } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import CameraScanner from './CameraScanner'

// Hộp thoại vào ca / tan ca: quét mã QR đang hiện trên máy của quán.
// Máy chủ chỉ nhận khi điện thoại dùng Wi-Fi của quán (mạng đã lưu, hoặc cùng mạng với máy hiện mã khi quán chưa lưu) và là máy đã gắn với tài khoản (api/attendance.ts).
export default function ClockDialog({ action, onClose, onDone, onLogout }: { action: 'IN' | 'OUT'; onClose: () => void; onDone: (a: Attendance) => void; onLogout: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(token: string) {
    setBusy(true)
    setError(null)
    try {
      onDone(await scanAttendance(token.trim(), action))
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      setError(genericError(err))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={action === 'IN' ? 'Vào ca' : 'Tan ca'}
      subtitle="Quét mã QR chấm công trên máy của quán"
      icon="qr_code_scanner"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => e.preventDefault()}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      <Banner msg={error} />
      <p className="flex items-center gap-space-xs text-caption text-on-surface-variant">
        <Icon name="wifi" size={16} /> Hãy bật Wi-Fi và kết nối mạng của quán trước khi quét.
      </p>
      {busy && (
        <p role="status" className="text-body-sm text-on-surface-variant">
          Đang ghi nhận…
        </p>
      )}
      <CameraScanner disabled={busy} hint="Hướng camera vào mã QR chấm công của quán" fallback="hãy dùng điện thoại khác hoặc báo chủ quán" onResult={(t) => void submit(t)} />
    </Modal>
  )
}
