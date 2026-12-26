import { useState } from 'react'
import { clockAttendance } from '../../api/attendance'
import type { Attendance } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { isPhoneBrowser, promptInstall, useInstallMode } from '../../pwa/installPrompt'
import { Banner, CancelBtn, Modal } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'

// Hộp thoại vào ca / tan ca (26/12/2026: bỏ quét mã QR): nối Wi-Fi quán rồi bấm xác nhận.
// Máy chủ kiểm tra: điện thoại đang dùng Wi-Fi quán đã lưu + là máy đã gắn với tài khoản (api/attendance.ts).
// Mở bằng trình duyệt trên điện thoại → chỉ hướng dẫn cài / mở app (trình duyệt và app là 2 "máy" khác nhau).
type Props = { action: 'IN' | 'OUT'; onClose: () => void; onDone: (a: Attendance) => void; onLogout: () => void }

export default function ClockDialog(props: Props) {
  return isPhoneBrowser() ? <OpenAppGuide action={props.action} onClose={props.onClose} /> : <ClockConfirm {...props} />
}

const titleOf = (action: 'IN' | 'OUT') => (action === 'IN' ? 'Vào ca' : 'Tan ca')
const submitCls = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-5 py-2.5 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-wait disabled:opacity-60'

function ClockConfirm({ action, onClose, onDone, onLogout }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      onDone(await clockAttendance(action))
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
      title={titleOf(action)}
      subtitle="Chấm công bằng Wi-Fi của quán"
      icon={action === 'IN' ? 'login' : 'logout'}
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          <button type="submit" disabled={busy} className={submitCls}>
            {busy ? 'Đang ghi nhận…' : error ? 'Thử lại' : `Xác nhận ${titleOf(action).toLowerCase()}`}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <ul className="space-y-space-sm text-body-sm text-on-surface">
        <li className="flex items-start gap-space-sm">
          <Icon name="wifi" size={20} className="text-primary" /> Điện thoại đang nối Wi-Fi của quán, không dùng 4G.
        </li>
        <li className="flex items-start gap-space-sm">
          <Icon name="smartphone" size={20} className="text-primary" /> Dùng đúng điện thoại của bạn. Chấm bằng máy khác sẽ bị chặn và báo quản lý.
        </li>
      </ul>
    </Modal>
  )
}

function OpenAppGuide({ action, onClose }: { action: 'IN' | 'OUT'; onClose: () => void }) {
  const mode = useInstallMode()
  return (
    <Modal
      title={titleOf(action)}
      subtitle="Hãy chấm công trong ứng dụng đã cài"
      icon="install_mobile"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        void promptInstall()
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} label="Đóng" />
          {mode === 'prompt' && (
            <button type="submit" className={submitCls}>
              <Icon name="install_mobile" size={18} /> Cài ứng dụng
            </button>
          )}
        </>
      }
    >
      <p className="text-body-sm text-on-surface">Bạn đang mở bằng trình duyệt. Chấm công chỉ dùng được trong ứng dụng Điểm Hẹn trên màn hình chính.</p>
      <ul className="list-disc space-y-space-xs pl-5 text-body-sm text-on-surface-variant">
        <li>Đã cài rồi: đóng trình duyệt, mở ứng dụng từ màn hình chính và đăng nhập.</li>
        {mode === 'ios' && <li>Chưa cài: bấm nút Chia sẻ của Safari, chọn "Thêm vào MH chính", rồi mở ứng dụng vừa thêm.</li>}
        {mode === 'prompt' && <li>Chưa cài: bấm "Cài ứng dụng" bên dưới, rồi mở ứng dụng vừa cài.</li>}
        {mode === null && <li>Chưa cài: mở menu của trình duyệt, chọn "Cài ứng dụng" hoặc "Thêm vào màn hình chính".</li>}
      </ul>
    </Modal>
  )
}
