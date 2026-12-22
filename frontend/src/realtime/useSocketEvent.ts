import { useEffect, useRef, useSyncExternalStore } from 'react'
import { getRealtime, isRealtimeConnected, subscribeRealtimeStatus } from './socket'

/**
 * Nghe 1 sự kiện realtime khi màn đang mở (tự gỡ khi rời màn). Handler luôn là bản mới nhất, không cần useCallback.
 * Ví dụ: useSocketEvent<MyVoucherDetail>('voucher:redeemed', (v) => ...)
 */
export function useSocketEvent<T>(event: string, handler: (data: T) => void) {
  const ref = useRef(handler)
  useEffect(() => {
    ref.current = handler
  })
  useEffect(() => {
    const s = getRealtime()
    if (!s) return
    const listener = (data: T) => ref.current(data)
    s.on(event, listener as (data: never) => void)
    return () => {
      s.off(event, listener as (data: never) => void)
    }
  }, [event])
}

/** Đang nối realtime? false → màn tự hỏi lặp (dự phòng); chuyển sang true → nên tải lại 1 lần (bù sự kiện lỡ mất) */
export function useRealtimeConnected() {
  return useSyncExternalStore(subscribeRealtimeStatus, isRealtimeConnected, () => false)
}
