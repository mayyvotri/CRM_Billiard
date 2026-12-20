import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import CampaignList from './CampaignList'

const BASE = '/api/v1/campaigns/manage'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }

// components.schemas.ManagedCampaign (docs-api/campaigns.yaml)
const camp = (id: string, x: Record<string, unknown> = {}) => ({
  id,
  code: `CMP-2026-00${id}`,
  name: `Chiến dịch ${id}`,
  description: '',
  claimMode: 'POINTS',
  pointsRequired: 200,
  voucherId: 'v1',
  voucher: { id: 'v1', name: 'Giảm 50k Pocket', codePrefix: 'PKT50', discountType: 'FIXED', discountValue: 50000, maxDiscountAmount: null, minInvoiceAmount: 0, validDurationDays: 30, applicableAreas: ['POCKET'], status: 'ACTIVE' },
  totalQuantity: 500,
  maxClaimsPerCustomer: 1,
  claimStartAt: '2026-05-31T17:00:00.000Z',
  claimEndAt: '2026-06-30T16:59:00.000Z',
  noEndDate: false,
  flashDrop: { enabled: true, openTime: '14:00', closeTime: '18:00', weekdays: [1, 2, 3, 4, 5, 6, 7] },
  status: 'ACTIVE',
  publishedAt: '2026-05-30T00:00:00.000Z',
  stats: { totalQuantity: 500, claimedQuantity: 450, remainingQuantity: 50, claimRate: 90, redeemedCount: 320, burnRate: 71.1, customerCount: 450 },
  canEdit: false,
  canAddBudget: true,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  ...x,
})
const active = camp('1', { name: 'Săn voucher giờ vàng hè 2026' })
const upcoming = camp('2', { name: 'Carom Master Cup', status: 'UPCOMING', canEdit: true, canAddBudget: false, flashDrop: { enabled: false, openTime: null, closeTime: null, weekdays: [] }, totalQuantity: 300, stats: { totalQuantity: 300, claimedQuantity: 0, remainingQuantity: 300, claimRate: 0, redeemedCount: 0, burnRate: null, customerCount: 0 } })
const soldOut = camp('3', { name: 'Cú đêm săn deal', claimMode: 'POINTS', pointsRequired: 100, status: 'SOLD_OUT', flashDrop: { enabled: true, openTime: '20:00', closeTime: '23:30', weekdays: [5, 6, 7] }, stats: { totalQuantity: 150, claimedQuantity: 150, remainingQuantity: 0, claimRate: 100, redeemedCount: 138, burnRate: 92, customerCount: 150 } })
const ended = camp('4', { name: 'Tuần lễ khai trương', claimMode: 'FREE', pointsRequired: 0, status: 'ENDED', canAddBudget: false, flashDrop: { enabled: false, openTime: null, closeTime: null, weekdays: [] }, noEndDate: false })
const draft = camp('5', { name: 'Bản nháp tháng sau', status: 'DRAFT', canEdit: true, canAddBudget: false, claimStartAt: null, claimEndAt: null })
const all = [active, upcoming, soldOut, ended, draft]
const meta = (x: Record<string, unknown> = {}) => ({
  page: 1,
  limit: 6,
  total: 5,
  counts: { all: 9, DRAFT: 1, ACTIVE: 4, UPCOMING: 2, SOLD_OUT: 1, ENDED: 1, PAUSED: 0 },
  kpis: { activeCount: 4, upcomingCount: 2, claimsToday: 1285, burnRate: 72.8 },
  serverTime: '2026-06-10T03:00:00.000Z',
  ...x,
})
const ok = (data: unknown, m: unknown = meta()) => HttpResponse.json({ success: true, data, meta: m })
const fail = (status: number, code: string, details: unknown[] = []) => HttpResponse.json({ success: false, error: { code, message: 'x', details } }, { status })

function useList(list: (qs: URLSearchParams) => Response = () => ok(all)) {
  const calls: URLSearchParams[] = []
  server.use(
    http.get(BASE, ({ request }) => {
      const qs = new URL(request.url).searchParams
      calls.push(qs)
      return list(qs)
    }),
  )
  return calls
}
function renderPage(notice: string | null = null) {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  const onOpenWizard = vi.fn()
  const onOpenDetail = vi.fn()
  const u = userEvent.setup()
  render(<CampaignList user={BOSS} onLogout={onLogout} onNavigate={onNavigate} onOpenWizard={onOpenWizard} onOpenDetail={onOpenDetail} notice={notice} />)
  return { user: u, onLogout, onNavigate, onOpenWizard, onOpenDetail }
}
const card = (name: string) => screen.findByRole('article', { name: `Chiến dịch ${name}` })

afterEach(() => vi.restoreAllMocks())

describe('CampaignList (M26)', () => {
  it('TC-M26-01/04: KPI, tab đếm, thẻ "Đã phát a/b x%" + "Đã sử dụng tại quầy c lượt y%"', async () => {
    useList()
    renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Chiến Dịch Phát Hành Voucher & Săn Ưu Đãi' })).toBeInTheDocument()
    const kpi = await screen.findByRole('region', { name: 'Chỉ số chiến dịch' })
    // chữ ligature của icon nằm trong textContent
    await waitFor(() => expect(kpi).toHaveTextContent('Chiến dịch đang mởplay_circle4 chiến dịch'))
    expect(kpi).toHaveTextContent('Sắp diễn raalarm_on2 chiến dịch')
    expect(kpi).toHaveTextContent('1.285 lượt nhận')
    expect(kpi).toHaveTextContent('72,8%')
    expect(screen.getByRole('tab', { name: 'Tất cả 9' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Đang mở 4' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Hết lượt 1' })).toBeInTheDocument()
    const c = await card('Săn voucher giờ vàng hè 2026')
    expect(c).toHaveTextContent('ĐANG MỞ')
    expect(c).toHaveTextContent('Đổi 200 Điểm')
    expect(c).toHaveTextContent('Mã: CMP-2026-001')
    expect(c).toHaveTextContent('Giảm 50.000đ • Giảm 50k Pocket')
    expect(c).toHaveTextContent('14:00 – 18:00 (hàng ngày) • 01/06/2026 – 30/06/2026')
    expect(c).toHaveTextContent('Đã phát: 450 / 500 voucher')
    expect(c).toHaveTextContent('90%')
    expect(c).toHaveTextContent('Đã sử dụng tại quầy: 320 lượt')
    expect(c).toHaveTextContent('71,1% Burn Rate')
    const s = await card('Cú đêm săn deal')
    expect(s).toHaveTextContent('HẾT LƯỢT')
    expect(s).toHaveTextContent('100% Đầy')
    expect(s).toHaveTextContent('20:00 – 23:30 (T6–CN)')
    expect(await card('Tuần lễ khai trương')).toHaveTextContent('Miễn Phí (FREE)')
  })

  it('TC-M26-03: tìm tên/mã, lọc loại phát hành, lọc tháng, tab', async () => {
    const calls = useList()
    const { user } = renderPage()
    await card('Săn voucher giờ vàng hè 2026')
    await user.type(screen.getByRole('searchbox', { name: 'Tìm chiến dịch' }), 'CMP-2026')
    await waitFor(() => expect(calls.at(-1)?.get('q')).toBe('CMP-2026'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Loại phát hành' }), 'Nhận miễn phí (FREE)')
    await waitFor(() => expect(calls.at(-1)?.get('claimMode')).toBe('FREE'))
    const month = screen.getByLabelText('Lọc theo tháng')
    await user.type(month, '2026-06')
    await waitFor(() => expect(calls.at(-1)?.get('month')).toBe('2026-06'))
    await user.click(screen.getByRole('tab', { name: 'Sắp mở 2' }))
    await waitFor(() => expect(calls.at(-1)?.get('tab')).toBe('UPCOMING'))
  })

  it('TC-M26-05/09: "Chỉnh sửa" chỉ ở Sắp mở; nháp "Tiếp tục soạn"; "Tạo chiến dịch mới" mở wizard; Chi tiết = Sắp ra mắt', async () => {
    useList()
    const { user, onOpenWizard, onNavigate, onOpenDetail } = renderPage()
    const up = await card('Carom Master Cup')
    expect(up).toHaveTextContent('Hạn mức dự kiến: 300 suất')
    await user.click(within(up).getByRole('button', { name: 'Chỉnh sửa Carom Master Cup' }))
    expect(onOpenWizard).toHaveBeenLastCalledWith('2')
    expect(within(await card('Săn voucher giờ vàng hè 2026')).queryByRole('button', { name: /Chỉnh sửa/ })).not.toBeInTheDocument()
    expect(within(await card('Tuần lễ khai trương')).queryByRole('button', { name: /Chỉnh sửa/ })).not.toBeInTheDocument()
    await user.click(within(await card('Bản nháp tháng sau')).getByRole('button', { name: 'Tiếp tục soạn Bản nháp tháng sau' }))
    expect(onOpenWizard).toHaveBeenLastCalledWith('5')
    await user.click(screen.getByRole('button', { name: /Tạo chiến dịch mới/ }))
    expect(onOpenWizard).toHaveBeenLastCalledWith()
    // TC-M26-09: "Chi tiết" → M28
    await user.click(within(await card('Săn voucher giờ vàng hè 2026')).getByRole('button', { name: 'Chi tiết Săn voucher giờ vàng hè 2026' }))
    expect(onOpenDetail).toHaveBeenCalledWith('1')
    await user.click(screen.getByRole('button', { name: 'Quản lý mẫu voucher' }))
    expect(onNavigate).toHaveBeenCalledWith('voucherTemplates')
  })

  it('TC-M26-06/07: tăng ngân sách – số ≤ 0 báo lỗi; hợp lệ gửi quantity + Idempotency-Key', async () => {
    const calls = useList()
    let body: unknown = null
    let key: string | null = null
    server.use(
      http.post(`${BASE}/3/budget`, async ({ request }) => {
        body = await request.json()
        key = request.headers.get('Idempotency-Key')
        return ok({ ...soldOut, status: 'ACTIVE', stats: { ...soldOut.stats, totalQuantity: 250, remainingQuantity: 100 } })
      }),
    )
    const { user } = renderPage()
    await user.click(within(await card('Cú đêm săn deal')).getByRole('button', { name: 'Tăng thêm ngân sách Cú đêm săn deal' }))
    const dlg = screen.getByRole('dialog', { name: 'Tăng thêm ngân sách voucher' })
    expect(dlg).toHaveTextContent('Đã phát 150 / 150 voucher')
    const input = within(dlg).getByLabelText(/Số lượng voucher tăng thêm/)
    await user.type(input, '0')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận tăng' }))
    expect(within(dlg).getByText('Nhập số lượng tăng thêm lớn hơn 0')).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, '-5')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận tăng' }))
    expect(within(dlg).getByText('Nhập số lượng tăng thêm lớn hơn 0')).toBeInTheDocument()
    expect(body).toBeNull()
    await user.clear(input)
    await user.type(input, '100')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận tăng' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã tăng thêm 100 voucher cho "Cú đêm săn deal". Tổng phát hành: 250.')
    expect(body).toEqual({ quantity: 100 })
    expect(key).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2))
  })

  it('TC-M26-08: nhân bản chiến dịch đã kết thúc → mở wizard với bản nháp mới', async () => {
    useList()
    server.use(http.post(`${BASE}/4/clone`, () => HttpResponse.json({ success: true, data: camp('9', { status: 'DRAFT', name: 'Tuần lễ khai trương (bản sao)' }) }, { status: 201 })))
    const { user, onOpenWizard } = renderPage()
    await user.click(within(await card('Tuần lễ khai trương')).getByRole('button', { name: 'Nhân bản Tuần lễ khai trương' }))
    await waitFor(() => expect(onOpenWizard).toHaveBeenCalledWith('9'))
  })

  it('TC-M26-10: xuất báo cáo hiệu quả theo bộ lọc → tải file CSV', async () => {
    useList()
    let qs: URLSearchParams | null = null
    server.use(
      http.get(`${BASE}/export`, ({ request }) => {
        qs = new URL(request.url).searchParams
        return new HttpResponse('﻿Mã chiến dịch,Tên chiến dịch\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="bao-cao-chien-dich-2026-06-10.csv"' } })
      }),
    )
    Object.assign(window.URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { user } = renderPage()
    await card('Săn voucher giờ vàng hè 2026')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Loại phát hành' }), 'Đổi bằng điểm thưởng')
    await user.click(screen.getByRole('button', { name: /Xuất báo cáo hiệu quả/ }))
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(qs!.get('claimMode')).toBe('POINTS')
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('bao-cao-chien-dich-2026-06-10.csv')
  })

  it('thông báo mang về từ wizard hiển thị; danh sách rỗng', async () => {
    useList(() => ok([], meta({ total: 0, counts: { all: 0, DRAFT: 0, ACTIVE: 0, UPCOMING: 0, SOLD_OUT: 0, ENDED: 0, PAUSED: 0 } })))
    renderPage('Đã công bố chiến dịch "Hè" (CMP-2026-010) – trạng thái: Đang mở.')
    expect(screen.getByRole('status')).toHaveTextContent('Đã công bố chiến dịch "Hè"')
    expect(await screen.findByText('Chưa có chiến dịch nào. Bấm "Tạo chiến dịch mới (Wizard)" để bắt đầu.')).toBeInTheDocument()
  })

  it('TC-M26-11: 403 → thông báo thiếu quyền; 401 → đăng xuất', async () => {
    useList(() => fail(403, 'FORBIDDEN'))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn chưa được cấp quyền quản lý chiến dịch (campaign.manage).')
  })

  it('401 → onLogout', async () => {
    useList(() => fail(401, 'UNAUTHENTICATED'))
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
