import { useState } from 'react'
import { clockAttendance, requestUnscheduled } from '../../api/attendance'
import type { Attendance } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { isPhoneBrowser, promptInstall, useInstallMode } from '../../pwa/installPrompt'
import { Banner, CancelBtn, FieldError, Modal } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import { UnfinishedTasks } from './MyTasks'

// Hộp thoại vào ca / tan ca (26/12/2026: bỏ quét mã QR): nối Wi-Fi quán rồi bấm xác nhận.
// Máy chủ kiểm tra: điện thoại đang dùng Wi-Fi quán đã lưu + là máy đã gắn với tài khoản (api/attendance.ts).
// Mở bằng trình duyệt trên điện thoại → chỉ hướng dẫn cài / mở app (trình duyệt và app là 2 "máy" khác nhau).
// UNSCHEDULED = xin vào ca đột xuất (không có ca trong lịch): cùng điều kiện + lý do, quản lý duyệt mới tính công.
export type ClockAction = 'IN' | 'OUT' | 'UNSCHEDULED'
// manager: quản lý không có nhiệm vụ nên không nhắc việc chưa xong khi tan ca
type Props = { action: ClockAction; manager?: boolean; onClose: () => void; onDone: (a: Attendance) => void; onRequested: () => void; onLogout: () => void }

export default function ClockDialog(props: Props) {
  return isPhoneBrowser() ? <OpenAppGuide action={props.action} onClose={props.onClose} /> : <ClockConfirm {...props} />
}

const TITLE: Record<ClockAction, string> = { IN: 'Vào ca', OUT: 'Tan ca', UNSCHEDULED: 'Xin vào ca đột xuất' }
const submitCls = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-5 py-2.5 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-wait disabled:opacity-60'

function ClockConfirm({ action, manager, onClose, onDone, onRequested, onLogout }: Props) {
  const asking = action === 'UNSCHEDULED'
  const [reason, setReason] = useState('')
  const [reasonErr, setReasonErr] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    if (busy) return
    if (asking && reason.trim().length < 3) return setReasonErr('Ghi lý do (tối thiểu 3 ký tự).')
    setReasonErr(undefined)
    setBusy(true)
    setError(null)
    try {
      if (action === 'UNSCHEDULED') {
        await requestUnscheduled(reason.trim())
        onRequested()
      } else onDone(await clockAttendance(action))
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
      title={TITLE[action]}
      subtitle={asking ? 'Bạn không có ca trong lịch giờ này' : 'Chấm công bằng Wi-Fi của quán'}
      icon={action === 'OUT' ? 'logout' : 'login'}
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
            {busy ? (asking ? 'Đang gửi…' : 'Đang ghi nhận…') : error ? 'Thử lại' : asking ? 'Gửi quản lý duyệt' : `Xác nhận ${TITLE[action].toLowerCase()}`}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      {action === 'OUT' && !manager && <UnfinishedTasks onLogout={onLogout} />}
      {asking && (
        <>
          <p className="text-body-sm text-on-surface-variant">Quản lý duyệt xong mới tính công, giờ vào ca tính từ lúc bạn gửi. Không được duyệt thì không tính công.</p>
          <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
            Lý do
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} placeholder="Vd: quản lý gọi vào làm thay người nghỉ" aria-describedby="unscheduled-reason-err" className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none" />
          </label>
          <FieldError id="unscheduled-reason-err" msg={reasonErr} />
        </>
      )}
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

function OpenAppGuide({ action, onClose }: { action: ClockAction; onClose: () => void }) {
  const mode = useInstallMode()
  return (
    <Modal
      title={TITLE[action]}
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
