import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UpdatePrompt from './UpdatePrompt'

// Giả lập virtual:pwa-register/react (chỉ có khi vite-plugin-pwa build)
const state = { needRefresh: false, offlineReady: false }
const setNeedRefresh = vi.fn()
const setOfflineReady = vi.fn()
const updateServiceWorker = vi.fn()
let registered: ((url: string, r: unknown) => void) | undefined
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (o: { onRegisteredSW?: typeof registered }) => {
    registered = o.onRegisteredSW
    return { needRefresh: [state.needRefresh, setNeedRefresh], offlineReady: [state.offlineReady, setOfflineReady], updateServiceWorker }
  },
}))

describe('UpdatePrompt (PWA)', () => {
  beforeEach(() => {
    state.needRefresh = false
    state.offlineReady = false
    vi.clearAllMocks()
  })

  it('chưa có gì → không hiện', () => {
    const { container } = render(<UpdatePrompt />)
    expect(container).toBeEmptyDOMElement()
  })

  it('vừa mở app, chưa chạm gì mà có bản mới → tự cập nhật', () => {
    state.needRefresh = true
    render(<UpdatePrompt />)
    expect(updateServiceWorker).toHaveBeenCalledWith(true)
  })

  it('quay lại app từ nền / 10 phút 1 lần → hỏi bản mới, không hỏi dồn; đã bấm "Để sau" thì nhắc lại', () => {
    vi.useFakeTimers()
    const r = { waiting: null as object | null, update: vi.fn(() => Promise.reject(new Error('mất mạng'))) }
    const { unmount } = render(<UpdatePrompt />)
    act(() => registered?.('/sw.js', r))
    const back = () => act(() => void document.dispatchEvent(new Event('visibilitychange')))
    back()
    expect(r.update).not.toHaveBeenCalled()
    vi.advanceTimersByTime(31_000)
    back()
    back()
    expect(r.update).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10 * 60_000)
    expect(r.update).toHaveBeenCalledTimes(2)
    expect(setNeedRefresh).not.toHaveBeenCalled()
    r.waiting = {}
    back()
    expect(setNeedRefresh).toHaveBeenCalledWith(true)
    expect(r.update).toHaveBeenCalledTimes(3)
    unmount()
    vi.advanceTimersByTime(60 * 60_000)
    expect(r.update).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })

  it('đang thao tác mà có bản mới → không tự tải lại; "Tải lại" cập nhật, "Để sau" ẩn thông báo', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<UpdatePrompt />)
    fireEvent.pointerDown(document.body)
    state.needRefresh = true
    rerender(<UpdatePrompt />)
    expect(updateServiceWorker).not.toHaveBeenCalled()
    const box = screen.getByRole('alertdialog', { name: 'Cập nhật ứng dụng' })
    expect(box).toHaveTextContent('Đã có phiên bản mới của Điểm Hẹn.')
    await user.click(screen.getByRole('button', { name: 'Tải lại' }))
    expect(updateServiceWorker).toHaveBeenCalledWith(true)
    await user.click(screen.getByRole('button', { name: 'Để sau' }))
    expect(setNeedRefresh).toHaveBeenCalledWith(false)
  })

  it('đã lưu xong để dùng offline → báo rồi tự ẩn sau 4 giây', () => {
    vi.useFakeTimers()
    state.offlineReady = true
    render(<UpdatePrompt />)
    expect(screen.getByRole('status')).toHaveTextContent('mở được cả khi mất mạng')
    vi.advanceTimersByTime(4000)
    expect(setOfflineReady).toHaveBeenCalledWith(false)
    vi.useRealTimers()
  })
})
