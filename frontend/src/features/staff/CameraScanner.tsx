import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'

// Khung quét QR bằng camera (thư viện qr-scanner, tải khi bấm "Bật camera"). Dùng ở Quét QR / OTP và Chấm công.

type Scanner = { start: () => Promise<void>; stop: () => void; destroy: () => void }

function cameraError(err: unknown, fallback: string) {
  const name = err instanceof Error ? err.name : ''
  const text = typeof err === 'string' ? err : err instanceof Error ? err.message : ''
  if (name === 'NotAllowedError' || /permission|denied/i.test(text)) return 'Chưa được phép dùng camera. Cho phép camera trong cài đặt trình duyệt rồi thử lại.'
  if (name === 'NotFoundError' || /not found|no camera/i.test(text)) return `Không tìm thấy camera trên thiết bị này, ${fallback}.`
  if (name === 'NotReadableError') return 'Camera đang được ứng dụng khác dùng. Đóng ứng dụng đó rồi thử lại.'
  return `Không bật được camera, ${fallback}.`
}

// hint: câu hướng dẫn khi chưa bật camera; fallback: gợi ý khi không dùng được camera
// autoStart: mở khung là bật camera luôn (khách vừa bấm "Quét mã")
export default function CameraScanner({ disabled = false, autoStart = false, hint, fallback, onResult }: { disabled?: boolean; autoStart?: boolean; hint: string; fallback: string; onResult: (text: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const scannerRef = useRef<Scanner | null>(null)
  const onResultRef = useRef(onResult)
  useEffect(() => {
    onResultRef.current = onResult
  })
  const [state, setState] = useState<'idle' | 'starting' | 'on'>('idle')
  const [error, setError] = useState<string | null>(null)

  // Rời màn / quét mã khác → tắt camera
  useEffect(
    () => () => {
      scannerRef.current?.destroy()
      scannerRef.current = null
    },
    [],
  )

  async function start() {
    if (!videoRef.current) return
    setState('starting')
    setError(null)
    try {
      // Tải thư viện khi cần (không làm nặng các màn khác)
      const { default: QrScanner } = await import('qr-scanner')
      if (!scannerRef.current) {
        scannerRef.current = new QrScanner(
          videoRef.current,
          (r) => {
            // Đọc được 1 mã → dừng camera rồi tra cứu (tránh tra lặp)
            scannerRef.current?.stop()
            setState('idle')
            onResultRef.current(r.data)
          },
          { returnDetailedScanResult: true, highlightScanRegion: true, highlightCodeOutline: true, preferredCamera: 'environment', maxScansPerSecond: 5 },
        )
      }
      await scannerRef.current.start()
      setState('on')
    } catch (err) {
      setState('idle')
      setError(cameraError(err, fallback))
    }
  }
  const startRef = useRef(start)
  useEffect(() => {
    if (autoStart) void startRef.current()
  }, [autoStart])
  const stop = () => {
    scannerRef.current?.stop()
    setState('idle')
  }

  return (
    <div className="flex flex-col gap-space-sm">
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-black/60">
        {/* KHÔNG ẩn video bằng visibility/display: qr-scanner sẽ ghi đè thành opacity 0 (tránh Safari dừng phát) → hình camera đen mãi.
            Chưa bật camera thì phủ lớp nền lên trên. */}
        <video ref={videoRef} data-testid="scan-video" muted playsInline className="h-full w-full object-cover" />
        {state !== 'on' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-space-sm bg-[#17110e] p-space-md text-center text-body-sm text-white/80">
            <Icon name="qr_code_scanner" size={48} className="text-white/60" />
            {state === 'starting' ? 'Đang bật camera…' : hint}
          </div>
        )}
        <div aria-hidden="true" className="g31-aim">
          <i />
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
          {error}
        </p>
      )}
      {state === 'on' ? (
        <button type="button" onClick={stop} className="h-11 cursor-pointer rounded-xl bg-surface-container-high text-body-sm font-semibold text-on-surface hover:bg-surface-container-highest">
          Tắt camera
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void start()}
          disabled={disabled || state === 'starting'}
          className="flex h-11 cursor-pointer items-center justify-center gap-space-sm rounded-xl bg-primary-container text-body-sm font-semibold text-on-primary transition-colors hover:bg-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Icon name="photo_camera" size={20} />
          Bật camera quét QR
        </button>
      )}
    </div>
  )
}
