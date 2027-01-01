import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

  afterEach(() => void vi.useRealTimers())

  it('chưa có gì → không hiện', () => {
    const { container } = render(<UpdatePrompt />)
    expect(container).toBeEmptyDOMElement()
  })

  it('có bản mới → tự tải lại, không cần bấm; vừa chạm màn hình thì đợi 5 giây', () => {
    vi.useFakeTimers()
    state.needRefresh = true
    render(<UpdatePrompt />)
    fireEvent.pointerDown(document.body)
    act(() => void vi.advanceTimersByTime(4000))
    expect(updateServiceWorker).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    act(() => void vi.advanceTimersByTime(10_000))
    expect(updateServiceWorker).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('đang nhập dở → không tải lại, hiện thông báo; "Để sau" ẩn đi; xoá nội dung / rời form → tự cập nhật', () => {
    vi.useFakeTimers()
    state.needRefresh = true
    render(
      <>
        <input aria-label="Lý do" />
        <UpdatePrompt />
      </>,
    )
    const box = screen.getByLabelText('Lý do')
    fireEvent.input(box, { target: { value: 'Xe hỏng' } })
    act(() => void vi.advanceTimersByTime(60_000))
    expect(updateServiceWorker).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: 'Cập nhật ứng dụng' })).toHaveTextContent('tự cập nhật khi bạn nhập xong')
    fireEvent.click(screen.getByRole('button', { name: 'Để sau' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    fireEvent.input(box, { target: { value: '' } })
    act(() => void vi.advanceTimersByTime(8000))
    expect(updateServiceWorker).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('đang mở hộp thoại → đợi; bấm "Cập nhật ngay" → tải lại luôn', () => {
    vi.useFakeTimers()
    state.needRefresh = true
    render(
      <>
        <div role="dialog" aria-label="Phạt nhân viên" />
        <UpdatePrompt />
      </>,
    )
    act(() => void vi.advanceTimersByTime(30_000))
    expect(updateServiceWorker).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật ngay' }))
    expect(updateServiceWorker).toHaveBeenCalledWith(true)
  })

  it('quay lại app từ nền / 10 phút 1 lần → hỏi bản mới, không hỏi dồn; bản mới đang chờ sẵn thì nhận luôn', () => {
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
