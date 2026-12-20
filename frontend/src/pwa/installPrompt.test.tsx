import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mỗi test nạp lại module để trạng thái "sự kiện cài đã giữ" không dính sang test khác
async function load() {
  vi.resetModules()
  const pwa = await import('./installPrompt')
  const { default: AccountMenu } = await import('../features/customer/AccountMenu')
  pwa.initInstallPrompt()
  return { pwa, AccountMenu }
}

function fakeInstallEvent(outcome: 'accepted' | 'dismissed') {
  const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
  e.prompt = vi.fn(() => Promise.resolve())
  e.userChoice = Promise.resolve({ outcome })
  return e
}

const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Mở menu tài khoản' }))
  return screen.getByRole('menu', { name: 'Tài khoản' })
}

describe('Nút "Cài ứng dụng" trong menu tài khoản (PWA)', () => {
  const ua = navigator.userAgent
  beforeEach(() => Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true }))
  afterEach(() => Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true }))

  it('trình duyệt chưa cho cài → không có mục', async () => {
    const { AccountMenu } = await load()
    const user = userEvent.setup()
    render(<AccountMenu name="Minh" subtitle="KH000001" avatarUrl={null} items={[]} onLogout={vi.fn()} />)
    const menu = await openMenu(user)
    expect(within(menu).queryByRole('menuitem', { name: 'Cài ứng dụng' })).not.toBeInTheDocument()
  })

  it('Chrome/Android: có sự kiện cài → hiện mục; bấm → hộp cài của trình duyệt; đồng ý cài → mục biến mất', async () => {
    const { AccountMenu } = await load()
    const user = userEvent.setup()
    render(<AccountMenu name="Minh" subtitle="KH000001" avatarUrl={null} items={[]} onLogout={vi.fn()} />)
    const ev = fakeInstallEvent('accepted')
    act(() => {
      window.dispatchEvent(ev)
    })
    expect(ev.defaultPrevented).toBe(true) // không để trình duyệt tự hiện thanh cài
    const menu = await openMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'Cài ứng dụng' }))
    expect(ev.prompt).toHaveBeenCalledTimes(1)
    await act(async () => {})
    await openMenu(user)
    expect(screen.queryByRole('menuitem', { name: 'Cài ứng dụng' })).not.toBeInTheDocument()
  })

  it('đã cài xong (appinstalled) → ẩn mục', async () => {
    const { AccountMenu } = await load()
    render(<AccountMenu name="Minh" subtitle="KH000001" avatarUrl={null} items={[]} onLogout={vi.fn()} />)
    act(() => {
      window.dispatchEvent(fakeInstallEvent('dismissed'))
    })
    expect(screen.getByRole('menuitem', { name: 'Cài ứng dụng', hidden: true })).toBeInTheDocument()
    act(() => {
      window.dispatchEvent(new Event('appinstalled'))
    })
    expect(screen.queryByRole('menuitem', { name: 'Cài ứng dụng', hidden: true })).not.toBeInTheDocument()
  })

  it('iPhone: bấm mục → hướng dẫn Chia sẻ → Thêm vào MH chính; "Đã hiểu" đóng', async () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', configurable: true })
    const { AccountMenu } = await load()
    const user = userEvent.setup()
    render(<AccountMenu name="Minh" subtitle="KH000001" avatarUrl={null} items={[]} onLogout={vi.fn()} />)
    const menu = await openMenu(user)
    await user.click(within(menu).getByRole('menuitem', { name: 'Cài ứng dụng' }))
    const dlg = screen.getByRole('dialog', { name: 'Cài ứng dụng trên iPhone / iPad' })
    expect(dlg).toHaveTextContent('Thêm vào MH chính')
    await user.click(within(dlg).getByRole('button', { name: 'Đã hiểu' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('Nút "Cài ứng dụng" ở màn Đăng nhập (PWA)', () => {
  const ua = navigator.userAgent
  afterEach(() => Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true }))

  async function loadLogin() {
    vi.resetModules()
    const pwa = await import('./installPrompt')
    const { default: LoginForm } = await import('../features/auth/LoginForm')
    pwa.initInstallPrompt()
    return LoginForm
  }

  it('trình duyệt chưa cho cài (vd npm run dev) → không có nút', async () => {
    const LoginForm = await loadLogin()
    render(<LoginForm />)
    expect(screen.queryByRole('button', { name: 'Cài ứng dụng' })).not.toBeInTheDocument()
  })

  it('Chrome/Android: có sự kiện cài → hiện nút; bấm → hộp cài; đồng ý → nút biến mất', async () => {
    const LoginForm = await loadLogin()
    const user = userEvent.setup()
    render(<LoginForm />)
    const ev = fakeInstallEvent('accepted')
    act(() => {
      window.dispatchEvent(ev)
    })
    await user.click(screen.getByRole('button', { name: 'Cài ứng dụng' }))
    expect(ev.prompt).toHaveBeenCalledTimes(1)
    await act(async () => {})
    expect(screen.queryByRole('button', { name: 'Cài ứng dụng' })).not.toBeInTheDocument()
  })

  it('iPhone: bấm nút → hướng dẫn Thêm vào MH chính', async () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', configurable: true })
    const LoginForm = await loadLogin()
    const user = userEvent.setup()
    render(<LoginForm />)
    await user.click(screen.getByRole('button', { name: 'Cài ứng dụng' }))
    const dlg = screen.getByRole('dialog', { name: 'Cài ứng dụng trên iPhone / iPad' })
    await user.click(within(dlg).getByRole('button', { name: 'Đã hiểu' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
