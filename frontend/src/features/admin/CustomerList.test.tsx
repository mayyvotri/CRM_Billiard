import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import CustomerList from './CustomerList'

const LIST_URL = '/api/v1/customers'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }
const STAFF = { fullName: 'Lê Thị Mai', role: 'STAFF', staffType: 'COUNTER' as const }

// components.schemas.CustomerListItem (docs-api/customers.yaml)
const cu = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  customerCode: `KH000${id}`,
  fullName: 'Nguyễn Văn Minh',
  phone: '0987654321',
  birthday: null,
  note: '',
  favoriteGame: null,
  pointBalance: 1250,
  totalSpent: 18450000,
  totalVisits: 24,
  customerTier: 'MEMBER',
  status: 'ACTIVE',
  hasAccount: true,
  createdAt: '2026-01-10T03:00:00.000Z',
  mergedIntoCode: null,
  ...extra,
})
const minh = cu('123')
const tuan = cu('450', { fullName: 'Lê Tuấn Anh', phone: '0912345678', pointBalance: 100, totalSpent: 650000, totalVisits: 1, hasAccount: false })
const bao = cu('891', { fullName: 'Đặng Quốc Bảo', phone: '0938111222', pointBalance: 0, status: 'MERGED', hasAccount: false, mergedIntoCode: 'KH000123' })
const anon = cu('999', { fullName: 'Khách đã ẩn danh', phone: null, pointBalance: 0, status: 'ANONYMIZED', hasAccount: false })
const locked = cu('777', { fullName: 'Phạm Khoá', status: 'LOCKED' })

const counts = { all: 4820, activated: 3420, unactivated: 980, merged: 320, anonymized: 100 }
const stats = { total: 4400, newLast30Days: 384, activeLast7Days: 1250 }
const body = (data: unknown[], extra: Record<string, unknown> = {}) => ({
  success: true,
  data,
  meta: { page: 1, limit: 20, total: 4820, counts, stats, ...extra },
})

function useList(handler: (qs: URLSearchParams) => Response | ReturnType<typeof HttpResponse.json> = () => HttpResponse.json(body([minh, tuan, bao, anon]))) {
  const calls: URLSearchParams[] = []
  server.use(
    http.get(LIST_URL, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.push(qs)
      return handler(qs)
    }),
  )
  return calls
}

function renderList(user = BOSS) {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const u = userEvent.setup()
  render(<CustomerList user={user} onLogout={onLogout} />)
  return { onLogout, user: u }
}

// Dòng theo mã khách (dòng "Đã gộp" cũng chứa mã hồ sơ đích nên tìm qua checkbox của dòng)
const row = (code: string) => screen.getByRole('checkbox', { name: `Chọn ${code}` }).closest('tr') as HTMLElement

describe('CustomerList (M19, UC-10/11/12)', () => {
  it('TC-M19-01/02: KPI, tab có số, bảng, "Hiển thị 1 - 20 trên 4.820", mặc định 20 dòng', async () => {
    const calls = useList()
    renderList()
    expect(screen.getByRole('heading', { level: 1, name: 'Danh sách hội viên' })).toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Đang tải danh sách khách hàng' })).toBeInTheDocument()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })

    expect(calls[0].get('limit')).toBe('20')
    expect(calls[0].get('tab')).toBe('all')
    expect(calls[0].get('sort')).toBe('-createdAt')

    const kpi = screen.getByRole('region', { name: 'Chỉ số khách hàng' })
    expect(kpi).toHaveTextContent('Tổng khách hàng4.400')
    expect(kpi).toHaveTextContent('Khách mới (30 ngày)384')
    expect(kpi).toHaveTextContent('Khách hoạt động1.250')
    expect(kpi).toHaveTextContent('Chưa có dữ liệu hóa đơn')

    const tabs = screen.getByRole('tablist', { name: 'Trạng thái khách hàng' })
    expect(within(tabs).getByRole('tab', { name: 'Tất cả 4.820' })).toHaveAttribute('aria-selected', 'true')
    expect(within(tabs).getByRole('tab', { name: 'Đã kích hoạt 3.420' })).toBeInTheDocument()
    expect(within(tabs).getByRole('tab', { name: 'Chưa kích hoạt 980' })).toBeInTheDocument()
    expect(within(tabs).getByRole('tab', { name: 'Đã gộp 320' })).toBeInTheDocument()
    expect(within(tabs).getByRole('tab', { name: 'Đã ẩn danh 100' })).toBeInTheDocument()

    expect(screen.getByText(/Hiển thị/).closest('span')).toHaveTextContent('Hiển thị 1 - 20 trên 4.820 khách hàng')
    const r = row('KH000123')
    expect(r).toHaveTextContent('Nguyễn Văn Minh')
    expect(r).toHaveTextContent('1.250 điểm')
    expect(r).toHaveTextContent('18.450.000 đ')
    expect(r).toHaveTextContent('24 lượt')
    expect(r).toHaveTextContent('Đã kích hoạt')
  })

  it('đổi số dòng 50 / chuyển trang → gửi đúng page/limit', async () => {
    const calls = useList((qs) => HttpResponse.json(body([minh], { page: Number(qs.get('page')), limit: Number(qs.get('limit')) })))
    const { user } = renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.click(screen.getByRole('button', { name: 'Trang sau' }))
    await waitFor(() => expect(calls.at(-1)?.get('page')).toBe('2'))
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await waitFor(() => expect(screen.getByText(/Hiển thị/).closest('span')).toHaveTextContent('Hiển thị 21 - 40 trên 4.820'))
    await user.selectOptions(screen.getByRole('combobox', { name: /Số dòng/ }), '50')
    await waitFor(() => expect(calls.at(-1)?.get('limit')).toBe('50'))
    expect(calls.at(-1)?.get('page')).toBe('1')
  })

  it('TC-M19-03: tìm kiếm có debounce, gửi q đã trim; ⌘K đưa con trỏ vào ô tìm', async () => {
    const calls = useList()
    const { user } = renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    const search = screen.getByRole('searchbox', { name: 'Tìm khách hàng' })
    await user.keyboard('{Meta>}k{/Meta}')
    expect(search).toHaveFocus()
    await user.type(search, ' nguyen van ')
    await waitFor(() => expect(calls.at(-1)?.get('q')).toBe('nguyen van'))
    expect(calls.some((c) => c.get('q') === 'n')).toBe(false)
  })

  it('TC-M19-04: lọc khoảng điểm / ngày tạo → chip xoá được; "Lần ghé" bị khoá', async () => {
    const calls = useList()
    const { user } = renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Khoảng điểm' }), 'gt500')
    await waitFor(() => expect(calls.at(-1)?.get('minPoints')).toBe('501'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Ngày tạo' }), '30')
    await waitFor(() => expect(calls.at(-1)?.get('createdWithinDays')).toBe('30'))
    expect(screen.getByRole('combobox', { name: 'Lần ghé' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Bỏ lọc khoảng điểm' }))
    await waitFor(() => expect(calls.at(-1)?.has('minPoints')).toBe(false))
    expect(calls.at(-1)?.get('createdWithinDays')).toBe('30')
    await user.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }))
    await waitFor(() => expect(calls.at(-1)?.has('createdWithinDays')).toBe(false))
  })

  it('đổi tab → gửi tab', async () => {
    const calls = useList()
    const { user } = renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.click(screen.getByRole('tab', { name: /Chưa kích hoạt/ }))
    await waitFor(() => expect(calls.at(-1)?.get('tab')).toBe('unactivated'))
  })

  it('TC-M19-05: bấm tiêu đề cột để sắp xếp tăng / giảm', async () => {
    const calls = useList()
    const { user } = renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.click(screen.getByRole('button', { name: /Điểm hiện có/ }))
    await waitFor(() => expect(calls.at(-1)?.get('sort')).toBe('-pointBalance'))
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    expect(screen.getByRole('columnheader', { name: /Điểm hiện có/ })).toHaveAttribute('aria-sort', 'descending')
    await user.click(screen.getByRole('button', { name: /Điểm hiện có/ }))
    await waitFor(() => expect(calls.at(-1)?.get('sort')).toBe('pointBalance'))
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    // menu dọc cũng có nút nhóm "Khách hàng" → tìm trong tiêu đề cột
    await user.click(within(screen.getByRole('columnheader', { name: /^Khách hàng/ })).getByRole('button'))
    await waitFor(() => expect(calls.at(-1)?.get('sort')).toBe('fullName'))
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.click(screen.getByRole('button', { name: /Tổng chi tiêu/ }))
    await waitFor(() => expect(calls.at(-1)?.get('sort')).toBe('-totalSpent'))
  })

  it('TC-M19-06: không kết quả → "Không tìm thấy khách hàng phù hợp" + "Xóa tất cả bộ lọc"', async () => {
    const calls = useList((qs) => HttpResponse.json(body(qs.get('q') ? [] : [minh], { total: qs.get('q') ? 0 : 1 })))
    const { user } = renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.type(screen.getByRole('searchbox', { name: 'Tìm khách hàng' }), 'zzz')
    expect(await screen.findByRole('heading', { name: 'Không tìm thấy khách hàng phù hợp' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Xóa tất cả bộ lọc' }))
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    expect(calls.at(-1)?.has('q')).toBe(false)
    expect(screen.getByRole('searchbox', { name: 'Tìm khách hàng' })).toHaveValue('')
  })

  it('chưa có khách → "Chưa có khách hàng nào"', async () => {
    useList(() => HttpResponse.json(body([], { total: 0 })))
    renderList()
    expect(await screen.findByRole('heading', { name: 'Chưa có khách hàng nào' })).toBeInTheDocument()
  })

  it('TC-M19-07 Boss: SĐT che sẵn, bấm mắt mới hiện đủ', async () => {
    useList()
    const { user } = renderList(BOSS)
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    const r = row('KH000123')
    expect(r).toHaveTextContent('0987***321')
    await user.click(within(r).getByRole('button', { name: 'Hiện đầy đủ SĐT KH000123' }))
    expect(r).toHaveTextContent('0987 654 321')
    expect(within(r).getByRole('button', { name: 'Ẩn SĐT KH000123' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('TC-M19-07 Staff: SĐT bị che từ backend, không có nút mắt; không thấy "Xuất file"', async () => {
    useList(() => HttpResponse.json(body([{ ...minh, phone: '0987***321' }])))
    renderList(STAFF)
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    const r = row('KH000123')
    expect(r).toHaveTextContent('0987***321')
    expect(within(r).queryByRole('button', { name: /SĐT/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Xuất file/ })).not.toBeInTheDocument()
  })

  it('TC-M19-08: dòng "Đã gộp" hiện "→ sang KH000123", 0 điểm; "Đã ẩn danh" không có SĐT; dòng khoá', async () => {
    useList(() => HttpResponse.json(body([bao, anon, locked])))
    renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000891' })
    const m = row('KH000891')
    expect(m).toHaveTextContent('KH000891→ sang KH000123')
    expect(m).toHaveTextContent('0 điểm')
    expect(m).toHaveTextContent('Đã gộp')
    const a = row('KH000999')
    expect(a).toHaveTextContent('Đã ẩn danh')
    expect(within(a).queryByText(/\d{4}\*\*\*\d{3}/)).not.toBeInTheDocument()
    expect(a).toHaveTextContent('—')
    expect(row('KH000777')).toHaveTextContent('Đã khoá')
  })

  it('TC-M19-15: "Gửi lại OTP" chỉ ở khách chưa kích hoạt (Sắp ra mắt)', async () => {
    useList()
    renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    expect(within(row('KH000450')).getByRole('button', { name: /Gửi lại OTP/ })).toHaveAttribute('aria-disabled', 'true')
    expect(within(row('KH000123')).queryByRole('button', { name: /Gửi lại OTP/ })).not.toBeInTheDocument()
    expect(within(row('KH000891')).queryByRole('button', { name: /Gửi lại OTP/ })).not.toBeInTheDocument()
  })

  it('TC-M19-13/14: menu dòng – Boss có "Gộp", Staff không; mục là "Sắp ra mắt"; Esc đóng', async () => {
    useList()
    const { user } = renderList(BOSS)
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.click(screen.getByRole('button', { name: 'Thao tác KH000123' }))
    const menu = screen.getByRole('menu', { name: 'Thao tác KH000123' })
    expect(within(menu).getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'account_circleXem hồ sơ chi tiết',
      'receipt_longTạo hóa đơn POS',
      'historyLịch sử tích điểm',
      'mergeGộp vào tài khoản khác',
    ])
    // M20 đã có: hồ sơ / lịch sử điểm / gộp mở màn chi tiết; tạo hóa đơn (M16) vẫn Sắp ra mắt
    expect(within(menu).getByRole('menuitem', { name: /Tạo hóa đơn POS/ })).toHaveAttribute('aria-disabled', 'true')
    expect(within(menu).getByRole('menuitem', { name: /Xem hồ sơ chi tiết/ })).not.toHaveAttribute('aria-disabled')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('TC-M19-13: menu dòng / tên khách mở màn chi tiết M20 đúng tab / hộp thoại', async () => {
    useList()
    localStorage.setItem('accessToken', 'token-x')
    const onOpenCustomer = vi.fn()
    const user = userEvent.setup()
    render(<CustomerList user={BOSS} onLogout={vi.fn()} onOpenCustomer={onOpenCustomer} />)
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.click(within(row('KH000123')).getByRole('button', { name: 'Nguyễn Văn Minh' }))
    expect(onOpenCustomer).toHaveBeenLastCalledWith('123', undefined)
    await user.click(screen.getByRole('button', { name: 'Thao tác KH000123' }))
    await user.click(screen.getByRole('menuitem', { name: /Lịch sử tích điểm/ }))
    expect(onOpenCustomer).toHaveBeenLastCalledWith('123', { tab: 'points' })
    await user.click(screen.getByRole('button', { name: 'Thao tác KH000123' }))
    await user.click(screen.getByRole('menuitem', { name: /Gộp vào tài khoản khác/ }))
    expect(onOpenCustomer).toHaveBeenLastCalledWith('123', { action: 'merge' })
    // Hồ sơ đã gộp không có mục Gộp
    await user.click(screen.getByRole('button', { name: 'Thao tác KH000891' }))
    expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: /Gộp/ })).not.toBeInTheDocument()
  })

  it('TC-M19-14: Staff không thấy "Gộp vào tài khoản khác"', async () => {
    useList()
    const { user } = renderList(STAFF)
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.click(screen.getByRole('button', { name: 'Thao tác KH000123' }))
    expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: /Gộp/ })).not.toBeInTheDocument()
  })

  it('chọn nhiều dòng: chọn tất cả trên trang → "Đã chọn 4 khách hàng"', async () => {
    useList()
    const { user } = renderList()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
    await user.click(screen.getByRole('checkbox', { name: 'Chọn tất cả trên trang' }))
    expect(screen.getByText(/Đã chọn/)).toHaveTextContent('Đã chọn 4 khách hàng')
    await user.click(screen.getByRole('checkbox', { name: 'Chọn KH000123' }))
    expect(screen.getByText(/Đã chọn/)).toHaveTextContent('Đã chọn 3 khách hàng')
  })

  it('lỗi 403 / mất mạng → banner + Thử lại; 401 → về đăng nhập', async () => {
    let mode: 'forbidden' | 'network' | 'ok' = 'forbidden'
    useList(() =>
      mode === 'forbidden'
        ? HttpResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'x' } }, { status: 403 })
        : mode === 'network'
          ? HttpResponse.error()
          : HttpResponse.json(body([minh])),
    )
    const { user } = renderList()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn không có quyền xem danh sách khách hàng.')
    mode = 'network'
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    expect(await screen.findByText(/Không kết nối được máy chủ/)).toBeInTheDocument()
    mode = 'ok'
    await user.click(screen.getByRole('button', { name: 'Thử lại' }))
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
  })

  it('401 → xoá token, gọi onLogout', async () => {
    useList(() => HttpResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }, { status: 401 }))
    const { onLogout } = renderList()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
    expect(localStorage.getItem('accessToken')).toBeNull()
  })

  it('sidebar: Staff dùng chung menu thu ngân (không đổi sang menu quản trị); "Danh sách hội viên" đang chọn', async () => {
    useList()
    renderList(STAFF)
    expect(screen.queryByRole('complementary', { name: 'Menu quản trị' })).not.toBeInTheDocument()
    const menu = screen.getByRole('complementary', { name: 'Menu nhân viên' })
    expect(within(menu).getByRole('button', { name: 'Danh sách hội viên' })).toHaveAttribute('aria-current', 'page')
    expect(within(menu).getByRole('button', { name: 'Dashboard của tôi' })).toBeInTheDocument()
    expect(within(menu).queryByRole('button', { name: 'Tổng quan quán' })).not.toBeInTheDocument()
    await screen.findByRole('checkbox', { name: 'Chọn KH000123' })
  })
})
