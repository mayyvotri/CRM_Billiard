import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UpdatePrompt from './UpdatePrompt'

// Giả lập virtual:pwa-register/react (chỉ có khi vite-plugin-pwa build)
const state = { needRefresh: false, offlineReady: false }
const setNeedRefresh = vi.fn()
const setOfflineReady = vi.fn()
const updateServiceWorker = vi.fn()
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [state.needRefresh, setNeedRefresh],
    offlineReady: [state.offlineReady, setOfflineReady],
    updateServiceWorker,
  }),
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

  it('có bản mới → "Tải lại" cập nhật service worker và tải lại; "Để sau" ẩn thông báo', async () => {
    state.needRefresh = true
    const user = userEvent.setup()
    render(<UpdatePrompt />)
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
