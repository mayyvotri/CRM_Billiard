import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import CampaignDetail from './CampaignDetail'

const BASE = '/api/v1/campaigns/manage/c1'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }

// components.schemas.CampaignOverview (docs-api/campaigns.yaml)
const overview = (x: Record<string, unknown> = {}) => ({
  id: 'c1',
  code: 'CMP-2026-001',
  name: 'Giờ Vàng Mùa Hè 2026',
  description: 'Mỗi khách 1 voucher',
  claimMode: 'POINTS',
  pointsRequired: 200,
  voucherId: 'v1',
  voucher: { id: 'v1', name: 'Giảm 50k Pocket', codePrefix: 'PKT50', discountType: 'FIXED', discountValue: 50000, maxDiscountAmount: null, minInvoiceAmount: 150000, validDurationDays: 14, applicableAreas: ['POCKET'], status: 'ACTIVE' },
  totalQuantity: 500,
  maxClaimsPerCustomer: 1,
  claimStartAt: '2026-05-31T17:00:00.000Z',
  claimEndAt: '2026-06-30T16:59:00.000Z',
  noEndDate: false,
  flashDrop: { enabled: true, openTime: '14:00', closeTime: '18:00', weekdays: [1, 2, 3, 4, 5, 6, 7] },
  status: 'ACTIVE',
  paused: false,
  closedAt: null,
  publishedAt: '2026-05-30T00:00:00.000Z',
  stats: { totalQuantity: 500, claimedQuantity: 450, remainingQuantity: 50, claimRate: 90, redeemedCount: 320, burnRate: 71.1, customerCount: 450 },
  canEdit: false,
  canAddBudget: true,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  createdByName: 'Trần Hoàng Long',
  kpis: { claimedQuantity: 450, totalQuantity: 500, claimRate: 90, remainingQuantity: 50, lowStock: true, redeemedCount: 320, usageRate: 71.1, estimatedCost: 16000000, revenue: null, roi: null, lockedCount: 1, cancelledCount: 0 },
  chart: { stepMinutes: 30, slots: [{ slot: '14:00', count: 120 }, { slot: '14:30', count: 90 }, { slot: '15:00', count: 30 }], peak: { slot: '14:00', until: '14:30', count: 120 }, outsideCount: 0 },
  ...x,
})
const exp = new Date(Date.now() + 12 * 86_400_000 + 3_600_000).toISOString()
const rec = (id: string, x: Record<string, unknown> = {}) => ({
  id,
  voucherCode: `PKT50-8821${id}`,
  status: 'AVAILABLE',
  issuedAt: '2026-05-20T07:15:00.000Z',
  expiresAt: exp,
  claimMode: 'POINTS',
  pointsUsed: 200,
  usedAt: null,
  usedInvoice: null,
  customer: { id: `k${id}`, customerCode: `KH00012${id}`, fullName: `Khách ${id}`, phone: '0903456882', customerTier: 'MEMBER' },
  lock: null,
  lockHistory: [],
  canLock: true,
  canUnlock: false,
  ...x,
})
const minh = rec('1', { customer: { id: 'k1', customerCode: 'KH000121', fullName: 'Nguyễn Văn Minh', phone: '0903456882', customerTier: 'MEMBER' } })
const nam = rec('2', { status: 'REDEEMED', usedAt: '2026-05-19T09:30:00.000Z', canLock: false, customer: { id: 'k2', customerCode: 'KH000122', fullName: 'Lê Hoàng Nam', phone: '0912889345', customerTier: 'MEMBER' } })
const hung = rec('3', {
  status: 'LOCKED',
  canLock: false,
  canUnlock: true,
  lock: { at: '2026-05-19T03:00:00.000Z', byName: 'Trần Hoàng Long', reasonType: 'FRAUD', reasonLabel: 'Phát hiện gian lận đa tài khoản', note: 'Gian lận đa nick', refundedPoints: 0 },
  lockHistory: [{ action: 'LOCK', at: '2026-05-19T03:00:00.000Z', byName: 'Trần Hoàng Long', reasonLabel: 'Phát hiện gian lận đa tài khoản', note: 'Gian lận đa nick', refundedPoints: 0 }],
  customer: { id: 'k3', customerCode: 'KH000123', fullName: 'Trần Tuấn Hưng', phone: '0988771229', customerTier: 'MEMBER' },
})
const meta = (x: Record<string, unknown> = {}) => ({ page: 1, limit: 10, total: 3, counts: { all: 450, AVAILABLE: 120, REDEEMED: 320, LOCKED: 1, CANCELLED: 0, EXPIRED: 9 }, ...x })
const ok = (data: unknown, m?: unknown) => HttpResponse.json({ success: true, data, ...(m ? { meta: m } : {}) })
const fail = (status: number, code: string, details: unknown[] = []) => HttpResponse.json({ success: false, error: { code, message: 'x', details } }, { status })

function useApi({ ov = () => ok(overview()), recipients = (_qs: URLSearchParams) => ok([minh, nam, hung], meta()) } = {}) {
  const calls = { overview: 0, recipients: [] as URLSearchParams[] }
  server.use(
    http.get(`${BASE}/overview`, () => {
      calls.overview += 1
      return ov()
    }),
    http.get(`${BASE}/vouchers`, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.recipients.push(qs)
      return recipients(qs)
    }),
  )
  return calls
}
function renderPage() {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const onEdit = vi.fn()
  const onNavigate = vi.fn()
  const u = userEvent.setup()
  render(<CampaignDetail user={BOSS} campaignId="c1" onLogout={onLogout} onEdit={onEdit} onNavigate={onNavigate} />)
  return { user: u, onLogout, onEdit, onNavigate }
}
const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr') as HTMLElement

afterEach(() => vi.restoreAllMocks())

describe('CampaignDetail (M28)', () => {
  it('TC-M28-01/02: banner + KPI đã nhận a/b, còn lại + cảnh báo sắp hết, đã dùng, chi phí; quy chế', async () => {
    useApi()
    renderPage()
    const banner = await screen.findByRole('region', { name: 'Thông tin chiến dịch' })
    expect(within(banner).getByRole('heading', { level: 1 })).toHaveTextContent('Giờ Vàng Mùa Hè 2026')
    expect(banner).toHaveTextContent('ĐANG MỞ (ACTIVE)')
    expect(banner).toHaveTextContent('MÃ: CMP-2026-001')
    expect(banner).toHaveTextContent('14:00 - 18:00 hàng ngày')
    expect(banner).toHaveTextContent('01/06/2026 – 30/06/2026')
    expect(banner).toHaveTextContent('200 điểm thưởng')
    expect(banner).toHaveTextContent('Giảm 50.000đ – Giảm 50k Pocket')
    const kpi = screen.getByRole('region', { name: 'Chỉ số chiến dịch' })
    expect(kpi).toHaveTextContent('450 / 500')
    expect(kpi).toHaveTextContent('90% công suất phát hành')
    expect(kpi).toHaveTextContent('50 lượt khả dụng')
    expect(within(kpi).getByRole('note')).toHaveTextContent('Cảnh báo sắp hết lượt đổi')
    expect(kpi).toHaveTextContent('320 voucher')
    expect(kpi).toHaveTextContent('Tỷ lệ sử dụng 71,1%')
    expect(kpi).toHaveTextContent('16.000.000 đ')
    const rules = screen.getByRole('region', { name: 'Quy định và ràng buộc' })
    expect(rules).toHaveTextContent('Tối đa 01 voucher / hội viên')
    expect(rules).toHaveTextContent('Khu Pocket')
    expect(rules).toHaveTextContent('Hạn dùng 14 ngày kể từ khi khách nhận (trừ 200 điểm)')
    expect(rules).toHaveTextContent('Người lập chiến dịch: Trần Hoàng Long')
  })

  it('TC-M28-13: biểu đồ lượt nhận theo khung giờ + peak', async () => {
    useApi()
    renderPage()
    const chart = await screen.findByRole('region', { name: 'Phân bổ lượt nhận theo khung giờ' })
    expect(chart).toHaveTextContent('Peak: 14:00 – 14:30')
    expect(within(chart).getByRole('img')).toHaveAccessibleName('Biểu đồ lượt nhận, cao nhất 120 lượt lúc 14:00')
    const labels = [...chart.querySelectorAll('text')].map((t) => t.textContent)
    expect(labels).toEqual(expect.arrayContaining(['14:00', '14:30', '15:00', '120']))
    expect(chart.querySelectorAll('circle')).toHaveLength(3)
  })

  it('TC-M28-04: tạm dừng phát hành → banner Tạm dừng; tiếp tục lại được', async () => {
    useApi()
    const bodies: unknown[] = []
    server.use(
      http.patch(`${BASE}/pause`, async ({ request }) => {
        const b = (await request.json()) as { paused: boolean }
        bodies.push(b)
        return ok(overview({ status: b.paused ? 'PAUSED' : 'ACTIVE', paused: b.paused }))
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /Tạm dừng phát hành/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã tạm dừng phát hành. Khách không nhận thêm được; voucher đã nhận vẫn dùng bình thường.')
    expect(screen.getByRole('region', { name: 'Thông tin chiến dịch' })).toHaveTextContent('TẠM DỪNG PHÁT HÀNH')
    await user.click(screen.getByRole('button', { name: /Tiếp tục phát hành/ }))
    await waitFor(() => expect(bodies).toEqual([{ paused: true }, { paused: false }]))
  })

  it('TC-M28-03: đóng chiến dịch ngay → hộp xác nhận "…N voucher chưa phát hành sẽ bị thu hồi." → thông báo thành công', async () => {
    const calls = useApi()
    server.use(http.post(`${BASE}/close`, () => ok({ campaign: overview({ status: 'ENDED' }), revokedQuantity: 50, message: 'Chiến dịch CMP-2026-001 đã được đóng thành công.' })))
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: /Đóng chiến dịch ngay/ }))
    const dlg = screen.getByRole('dialog', { name: 'Đóng chiến dịch ngay' })
    expect(dlg).toHaveTextContent('50 voucher chưa phát hành sẽ bị thu hồi.')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận đóng chiến dịch' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Chiến dịch CMP-2026-001 đã được đóng thành công.')
    await waitFor(() => expect(calls.overview).toBe(2))
  })

  it('TC-M28-14: sửa quy chế – tổng số lượng dưới số đã phát bị chặn ngay; hợp lệ gửi PATCH', async () => {
    useApi()
    let body: unknown = null
    server.use(
      http.patch(`${BASE}/rules`, async ({ request }) => {
        body = await request.json()
        return ok(overview())
      }),
    )
    const { user } = renderPage()
    await user.click(await screen.findByRole('button', { name: 'Sửa quy chế' }))
    const dlg = screen.getByRole('dialog', { name: 'Sửa quy chế chiến dịch' })
    const total = within(dlg).getByLabelText('Tổng số lượng voucher')
    await user.clear(total)
    await user.type(total, '400')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu quy chế' }))
    expect(within(dlg).getByText('Tổng số lượng không được nhỏ hơn số đã phát (450)')).toBeInTheDocument()
    expect(body).toBeNull()
    await user.clear(total)
    await user.type(total, '600')
    await user.click(within(dlg).getByRole('button', { name: 'Lưu quy chế' }))
    await waitFor(() => expect(body).toEqual({ description: 'Mỗi khách 1 voucher', maxClaimsPerCustomer: 1, totalQuantity: 600 }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã cập nhật quy chế chiến dịch.')
  })

  it('"Chỉnh sửa chiến dịch" ở chiến dịch sắp mở → mở wizard', async () => {
    useApi({ ov: () => ok(overview({ status: 'UPCOMING', canEdit: true })) })
    const { user, onEdit } = renderPage()
    await user.click(await screen.findByRole('button', { name: /Chỉnh sửa chiến dịch/ }))
    expect(onEdit).toHaveBeenCalledWith('c1')
  })

  it('TC-M28-05: bảng người nhận – dòng đúng trạng thái; tìm + lọc gửi q / status; phân trang', async () => {
    const calls = useApi({ recipients: () => ok([minh, nam, hung], meta({ total: 25 })) })
    const { user } = renderPage()
    const r1 = await rowOf('Nguyễn Văn Minh')
    expect(r1).toHaveTextContent('0903 456 882')
    expect(r1).toHaveTextContent('#PKT50-88211')
    expect(r1).toHaveTextContent('App KH (-200 điểm)')
    expect(r1).toHaveTextContent('Còn 13 ngày')
    expect(r1).toHaveTextContent('Chưa sử dụng (Sẵn sàng)')
    const r2 = await rowOf('Lê Hoàng Nam')
    expect(r2).toHaveTextContent('Đã sử dụng tại POS')
    expect(r2).toHaveTextContent('HĐ: —')
    expect(screen.getByRole('region', { name: 'Danh sách người nhận voucher' })).toHaveTextContent('450 bản ghi')
    expect(screen.getByText('Hiển thị 1 - 10 trên 25 voucher phát hành')).toBeInTheDocument()
    await user.type(screen.getByRole('searchbox', { name: 'Tìm người nhận' }), '0903')
    await waitFor(() => expect(calls.recipients.at(-1)?.get('q')).toBe('0903'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Trạng thái voucher' }), 'LOCKED')
    await waitFor(() => expect(calls.recipients.at(-1)?.get('status')).toBe('LOCKED'))
    await user.click(screen.getByRole('button', { name: 'Tiếp theo' }))
    await waitFor(() => expect(calls.recipients.at(-1)?.get('page')).toBe('2'))
  })

  it('TC-M28-06/07: khóa không chọn lý do → chặn; có tick hoàn điểm → gửi refundPoints + thông báo hoàn điểm', async () => {
    useApi()
    let body: unknown = null
    let key: string | null = null
    server.use(
      http.post(`${BASE}/vouchers/1/lock`, async ({ request }) => {
        body = await request.json()
        key = request.headers.get('Idempotency-Key')
        return ok({ voucherCode: 'PKT50-88211', status: 'CANCELLED', refundedPoints: 200, pointBalance: 1450, transactionCode: 'PT1', message: 'Đã khóa thành công voucher PKT50-88211 và hoàn 200 điểm cho khách.' })
      }),
    )
    const { user } = renderPage()
    await user.click(within(await rowOf('Nguyễn Văn Minh')).getByRole('button', { name: 'Khóa / hủy PKT50-88211' }))
    const dlg = screen.getByRole('dialog', { name: 'Xác Nhận Khóa / Hủy Voucher' })
    expect(dlg).toHaveTextContent('#PKT50-88211')
    expect(dlg).toHaveTextContent('Nguyễn Văn Minh')
    expect(within(dlg).getByRole('checkbox')).toBeChecked()
    await user.click(within(dlg).getByRole('button', { name: /Thực hiện Khóa Voucher/ }))
    expect(within(dlg).getByText('Chọn lý do khóa / hủy')).toBeInTheDocument()
    expect(body).toBeNull()
    await user.selectOptions(within(dlg).getByLabelText(/Lý do khóa/), 'CUSTOMER_REQUEST')
    await user.type(within(dlg).getByLabelText(/Ghi chú/), 'Khách gọi hotline')
    await user.click(within(dlg).getByRole('button', { name: /Thực hiện Khóa Voucher/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã khóa thành công voucher PKT50-88211 và hoàn 200 điểm cho khách.')
    expect(body).toEqual({ reasonType: 'CUSTOMER_REQUEST', note: 'Khách gọi hotline', refundPoints: true })
    expect(key).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('TC-M28-08/09: bỏ tick hoàn điểm → refundPoints false; voucher đã dùng không có nút khóa; 409 ALREADY_USED báo lỗi', async () => {
    useApi()
    let body: { refundPoints?: boolean } | null = null
    server.use(
      http.post(`${BASE}/vouchers/1/lock`, async ({ request }) => {
        body = (await request.json()) as { refundPoints: boolean }
        return fail(409, 'INVALID_STATE', [{ field: 'voucher', reason: 'ALREADY_USED' }])
      }),
    )
    const { user } = renderPage()
    expect(within(await rowOf('Lê Hoàng Nam')).queryByRole('button', { name: /Khóa \/ hủy/ })).not.toBeInTheDocument()
    await user.click(within(await rowOf('Nguyễn Văn Minh')).getByRole('button', { name: 'Khóa / hủy PKT50-88211' }))
    const dlg = screen.getByRole('dialog')
    await user.click(within(dlg).getByRole('checkbox'))
    await user.selectOptions(within(dlg).getByLabelText(/Lý do khóa/), 'FRAUD')
    await user.click(within(dlg).getByRole('button', { name: /Thực hiện Khóa Voucher/ }))
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Voucher đã được sử dụng, không thể khóa.')
    expect(body).toMatchObject({ refundPoints: false })
  })

  it('TC-M28-10: dòng đã khóa hiện người khóa (dd/mm) + lý do; mở khóa lại; xem lịch sử khóa', async () => {
    useApi()
    let unlocked = false
    server.use(http.post(`${BASE}/vouchers/3/unlock`, () => ((unlocked = true), ok({ voucherCode: 'PKT50-88213', status: 'AVAILABLE', message: 'Đã mở khóa voucher PKT50-88213 cho khách.' }))))
    const { user } = renderPage()
    const row = await rowOf('Trần Tuấn Hưng')
    expect(row).toHaveTextContent('Khóa tạm thời')
    expect(row).toHaveTextContent('Bởi Trần Hoàng Long (19/05)')
    expect(row).toHaveTextContent('Đã khóa bởi Boss')
    expect(row).toHaveTextContent('Lý do: Phát hiện gian lận đa tài khoản – Gian lận đa nick')
    await user.click(within(row).getByRole('button', { name: 'Lịch sử khóa PKT50-88213' }))
    expect(within(screen.getByRole('list', { name: 'Lịch sử khóa' })).getByRole('listitem')).toHaveTextContent('Khóa – Bởi Trần Hoàng Long')
    await user.click(screen.getByRole('button', { name: 'Đóng hộp thoại' }))
    await user.click(within(row).getByRole('button', { name: 'Mở khóa lại cho khách PKT50-88213' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã mở khóa voucher PKT50-88213 cho khách.')
    expect(unlocked).toBe(true)
  })

  it('TC-M28-12: "Xuất Excel" và "Xuất dữ liệu log" tải file', async () => {
    useApi()
    const paths: string[] = []
    const csv = (name: string) => () => new HttpResponse('﻿a,b\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` } })
    server.use(
      http.get(`${BASE}/vouchers/export`, ({ request }) => (paths.push(new URL(request.url).search), csv('nguoi-nhan-CMP-2026-001.csv')())),
      http.get(`${BASE}/claims/export`, () => (paths.push('log'), csv('log-luot-nhan-CMP-2026-001.csv')())),
    )
    Object.assign(window.URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { user } = renderPage()
    await rowOf('Nguyễn Văn Minh')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Trạng thái voucher' }), 'REDEEMED')
    await user.click(screen.getByRole('button', { name: /Xuất Excel/ }))
    await user.click(screen.getByRole('button', { name: /Xuất dữ liệu log/ }))
    await waitFor(() => expect(click).toHaveBeenCalledTimes(2))
    expect(paths).toEqual(['?status=REDEEMED', 'log'])
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('nguoi-nhan-CMP-2026-001.csv')
  })

  it('TC-M28-15: 403 → thông báo thiếu quyền; 401 → đăng xuất', async () => {
    useApi({ ov: () => fail(403, 'FORBIDDEN'), recipients: () => fail(403, 'FORBIDDEN') })
    renderPage()
    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('Bạn chưa được cấp quyền quản lý chiến dịch (campaign.manage).')
  })

  it('401 → onLogout', async () => {
    useApi({ ov: () => fail(401, 'UNAUTHENTICATED') })
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
