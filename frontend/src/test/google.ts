// Giả lập Google Identity Services cho test: không có Google thật trong jsdom.
// mockGoogle() → bật VITE_GOOGLE_CLIENT_ID, gắn window.google; gọi fire('tok') như khi người dùng chọn tài khoản Google.
import { act } from '@testing-library/react'
import { vi } from 'vitest'

export const TEST_CLIENT_ID = 'test-client.apps.googleusercontent.com'

export function mockGoogle() {
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', TEST_CLIENT_ID)
  let callback: ((res: { credential: string }) => void) | null = null
  const initialize = vi.fn((config: { client_id: string; callback: (res: { credential: string }) => void }) => {
    callback = config.callback
  })
  // options: tham số thứ 2 của renderButton (locale, text, theme...), test đọc qua mock.calls[0][1]
  const renderButton = vi.fn((parent: HTMLElement, _options: Record<string, unknown>) => {
    parent.innerHTML = '<div role="button">Tiếp tục với Google</div>'
  })
  window.google = { accounts: { id: { initialize, renderButton } } }

  return {
    initialize,
    renderButton,
    fire: async (credential: string) => {
      if (!callback) throw new Error('Nút Google chưa được khởi tạo')
      const cb = callback
      await act(async () => cb({ credential }))
    },
  }
}

export function resetGoogle() {
  vi.unstubAllEnvs()
  delete window.google
}
