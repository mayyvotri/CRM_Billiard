import { useState } from 'react'
import { clockAttendance, requestUnscheduled } from '../../api/attendance'
import type { Attendance, MyToday } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { isPhoneBrowser, promptInstall, useInstallMode } from '../../pwa/installPrompt'
import { Avatar, Banner, CancelBtn, FieldError, Modal, Who } from '../admin/adminUi'
import { genericError } from '../admin/adminUiUtils'
import { fmtTime } from '../customer/format'
import { UnfinishedTasks } from './MyTasks'

// Hộp thoại vào ca / tan ca (26/12/2026: bỏ quét mã QR): nối Wi-Fi quán rồi bấm xác nhận.
// Máy chủ kiểm tra: điện thoại đang dùng Wi-Fi quán đã lưu + là máy đã gắn với tài khoản (api/attendance.ts).
// Mở bằng trình duyệt trên điện thoại → chỉ hướng dẫn cài / mở app (trình duyệt và app là 2 "máy" khác nhau).
// Giao ca (31/12/2026): vào ca thì chọn mình thay ai trong những người đang làm; tan ca quá giờ tính công thì ghi lý do để quản lý duyệt,
// không ghi thì công chỉ tính tới giờ đó (máy chủ tính lại).
// UNSCHEDULED = xin vào ca đột xuất (không có ca trong lịch): cùng điều kiện + lý do, quản lý duyệt mới tính công.
// EARLY = vào ca sớm hơn 5 phút (01/01/2027): thay ai thì người đó xác nhận, không thay ai thì quản lý duyệt, được đồng ý mới tính phần vào sớm.
export type ClockAction = 'IN' | 'OUT' | 'UNSCHEDULED' | 'EARLY'
// manager: quản lý không có nhiệm vụ nên không nhắc việc chưa xong khi tan ca
type Props = { action: ClockAction; manager?: boolean; today?: MyToday | null; onStale?: () => void; onClose: () => void; onDone: (a: Attendance) => void; onRequested: () => void; onLogout: () => void }

export default function ClockDialog(props: Props) {
  return isPhoneBrowser() ? <OpenAppGuide action={props.action} onClose={props.onClose} /> : <ClockConfirm {...props} />
}

const TITLE: Record<ClockAction, string> = { IN: 'Vào ca', OUT: 'Tan ca', UNSCHEDULED: 'Xin vào ca đột xuất', EARLY: 'Vào ca sớm' }
const submitCls = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-5 py-2.5 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-wait disabled:opacity-60'

const NOBODY = 'none'
function ClockConfirm({ action, manager, today, onStale, onClose, onDone, onRequested, onLogout }: Props) {
  const asking = action === 'UNSCHEDULED'
  const early = action === 'EARLY'
  const startAt = today?.earlyShift ? fmtTime(today.earlyShift.startAt) : ''
  const [reason, setReason] = useState('')
  const [reasonErr, setReasonErr] = useState<string | undefined>()
  const [picked, setPicked] = useState('')
  const [pickErr, setPickErr] = useState<string | undefined>()
  const [openedAt] = useState(() => Date.now())
  const options = action === 'IN' || early ? (today?.reliefOptions ?? []) : []
  const choice = picked === NOBODY || options.some((o) => o.attendanceId === picked) ? picked : ''
  const payUntil = action === 'OUT' ? (today?.current?.payUntil ?? null) : null
  const over = !!payUntil && openedAt >= Date.parse(payUntil)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    if (busy) return
    if (asking && reason.trim().length < 3) return setReasonErr('Ghi lý do (tối thiểu 3 ký tự).')
    if ((over || early) && reason.trim() && reason.trim().length < 3) return setReasonErr('Ghi rõ hơn (tối thiểu 3 ký tự) hoặc để trống.')
    if (options.length && !choice) return setPickErr('Chọn người bạn vào thay, hoặc "Không thay ai".')
    setPickErr(undefined)
    setReasonErr(undefined)
    setBusy(true)
    setError(null)
    try {
      if (action === 'UNSCHEDULED') {
        await requestUnscheduled(reason.trim())
        onRequested()
      } else {
        const extra = { ...(choice && choice !== NOBODY && { relieves: choice }), ...((over || early) && reason.trim() && { reason: reason.trim() }), ...(early && { early: true }) }
        onDone(await clockAttendance(action === 'OUT' ? 'OUT' : 'IN', extra))
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return
      }
      if (err instanceof ApiError && err.details[0]?.reason === 'RELIEF_GONE') {
        setPicked('')
        onStale?.()
      }
      setError(genericError(err))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={TITLE[action]}
      subtitle={asking ? 'Hôm nay bạn không có ca nào khác trong lịch' : early ? `${today?.earlyShift?.name ?? 'Ca của bạn'} bắt đầu lúc ${startAt}` : 'Chấm công bằng Wi-Fi của quán'}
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
      {options.length > 0 && (
        <fieldset aria-describedby="relief-err">
          <legend className="text-body-sm font-semibold text-on-surface">Bạn vào thay ai?</legend>
          <p className="text-caption text-on-surface-variant">{early ? 'Chọn ai thì người đó phải xác nhận giao ca. Không thay ai thì quản lý duyệt.' : 'Người đó sẽ được báo để bàn giao và tan ca.'}</p>
          <div className="mt-2 max-h-64 space-y-1.5 overflow-y-auto">
            {[...options, null].map((o) => {
              const value = o?.attendanceId ?? NOBODY
              return (
                <label key={value} className={`flex cursor-pointer items-center gap-space-sm rounded-lg px-space-sm py-2 text-body-sm text-on-surface ${choice === value ? 'bg-primary-container/20 ring-1 ring-primary' : 'bg-surface-container-low'}`}>
                  <input type="radio" name="relieves" value={value} checked={choice === value} onChange={() => setPicked(value)} />
                  {o && <Avatar id={o.userId} name={o.fullName} />}
                  <span className="min-w-0">
                    <span className="block font-semibold">{o ? (o.fullName ?? 'Nhân viên') : 'Không thay ai'}</span>
                    {o && <span className="block text-caption text-on-surface-variant">{[o.shiftName ?? 'Vào ca đột xuất', o.area, o.plannedEndAt && `hết ca ${fmtTime(o.plannedEndAt)}`].filter(Boolean).join(' · ')}</span>}
                  </span>
                </label>
              )
            })}
          </div>
          <FieldError id="relief-err" msg={pickErr} />
        </fieldset>
      )}
      {early && (
        <>
          <p className="rounded-xl bg-surface-container-low p-space-sm text-body-sm text-on-surface">
            {options.length ? 'Được đồng ý' : 'Quản lý duyệt'} thì giờ công tính từ lúc bạn bấm vào ca. Không thì tính từ {startAt}.
          </p>
          <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
            Ghi chú cho quản lý (không bắt buộc)
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} placeholder="Vd: quản lý nhờ vào sớm vì khách đông" aria-describedby="early-reason-err" className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none" />
          </label>
          <FieldError id="early-reason-err" msg={reasonErr} />
        </>
      )}
      {action === 'OUT' && today?.secondShift && (
        <p className="rounded-xl bg-tertiary-fixed p-space-sm text-body-sm text-on-tertiary-fixed-variant">
          Hôm nay bạn còn {today.secondShift.name} từ {fmtTime(today.secondShift.startAt)}. Làm tiếp thì không cần bấm tan ca, tới giờ hệ thống tự chuyển ca.
        </p>
      )}
      {action === 'OUT' && today?.current?.shiftId && !today.current.plannedEndAt && (
        <p className="rounded-xl bg-surface-container-low p-space-sm text-body-sm text-on-surface">Ca này làm tới hết khách: quản lý xem và duyệt giờ ra của bạn, duyệt xong giờ mới vào bảng lương.</p>
      )}
      {payUntil && (
        <div className="space-y-space-sm rounded-xl bg-surface-container-low p-space-sm">
          <p className="text-body-sm text-on-surface">
            {today?.relievedBy && today.current?.relievedAt && <><Who id={today.relievedById} name={today.relievedBy} /> đã vào thay bạn lúc {fmtTime(today.current.relievedAt)}. </>}
            Giờ công tính tới <b>{fmtTime(payUntil)}</b>.{!over && ' Tan ca trước giờ đó thì tính đúng giờ bạn bấm.'}
          </p>
          {over && (
            <>
              <label className="block space-y-1 text-body-sm font-semibold text-on-surface">
                Ở lại trễ hơn vì sao? (không bắt buộc)
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} placeholder="Vd: khách đông, quản lý nhờ ở lại phụ" aria-describedby="stay-reason-hint stay-reason-err" className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-body-sm text-on-surface focus:border-primary focus:outline-none" />
              </label>
              <p id="stay-reason-hint" className="text-caption text-on-surface-variant">Có ghi lý do: gửi quản lý duyệt để cộng thêm phần sau {fmtTime(payUntil)}. Để trống: không tính phần đó.</p>
              <FieldError id="stay-reason-err" msg={reasonErr} />
            </>
          )}
        </div>
      )}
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
