import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { server } from '../../test/setup'
import PointApprovals from './PointApprovals'

const BASE = '/api/v1/points/adjustments'
const BOSS = { fullName: 'Trần Hoàng Long', role: 'BOSS' }

// components.schemas.AdjustmentRequest (docs-api/points.yaml)
const req = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  points: 200,
  reasonType: 'INCIDENT',
  reasonLabel: 'Bù sự cố',
  reason: 'Khách bị lag mạng lúc quét QR',
  status: 'PENDING_APPROVAL',
  source: 'MANUAL',
  requiresOtp: false,
  customer: { id: `c${id}`, customerCode: `KH00012${id}`, fullName: `Khách ${id}`, phone: '0912***678', customerTier: 'MEMBER', status: 'ACTIVE', pointBalance: 1050 },
  projectedBalance: 1250,
  requester: { id: 's1', fullName: 'Nguyễn Văn Nam', role: 'STAFF' },
  reviewer: null,
  reviewedAt: null,
  reviewNote: '',
  selfRequested: false,
  createdAt: new Date(Date.now() - 15 * 60_000).toISOString(),
  ...extra,
})
const small = req('1')
const minus = req('2', { points: -150, reasonType: 'CORRECTION', reasonLabel: 'Sửa sai', reason: 'Trừ điểm hóa đơn hủy', customer: { ...small.customer, id: 'c2', customerCode: 'KH000289', fullName: 'Trần Hoàng Long', pointBalance: 850 }, projectedBalance: 700, requester: { id: 's2', fullName: 'Lê Thị Mai', role: 'STAFF' } })
const large = req('3', { points: 1000, requiresOtp: true, reasonType: 'PROMOTION', reasonLabel: 'Khuyến mãi', reason: 'Thưởng vô địch Mini Tournament', customer: { ...small.customer, id: 'c3', customerCode: 'KH000008', fullName: 'Phạm Vũ Linh', pointBalance: 4520 }, projectedBalance: 5520 })
const meta = (extra: Record<string, unknown> = {}) => ({
  page: 1,
  limit: 20,
  total: 3,
  counts: { PENDING_APPROVAL: 3, APPROVED: 28, REJECTED: 6 },
  requesters: [
    { id: 's2', fullName: 'Lê Thị Mai' },
    { id: 's1', fullName: 'Nguyễn Văn Nam' },
  ],
  thresholds: { otp: 500, smallBatch: 100 },
  stats: { approved: 28, rejected: 2, approvalRate: 93.3, avgProcessingMinutes: 18, pointsAdded: 14600, pointsDeducted: -3200 },
  ...extra,
})
const fail = (status: number, code: string, details: unknown[] = [], message = 'x') => HttpResponse.json({ success: false, error: { code, message, details } }, { status })

function useList(list: (qs: URLSearchParams) => Response = () => HttpResponse.json({ success: true, data: [small, minus, large], meta: meta() })) {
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

function renderPage() {
  localStorage.setItem('accessToken', 'token-x')
  const onLogout = vi.fn()
  const onNavigate = vi.fn()
  const onOpenCustomer = vi.fn()
  const u = userEvent.setup()
  render(<PointApprovals user={BOSS} onLogout={onLogout} onNavigate={onNavigate} onOpenCustomer={onOpenCustomer} />)
  return { user: u, onLogout, onNavigate, onOpenCustomer }
}
const card = (name: RegExp | string) => screen.findByRole('article', { name })

describe('PointApprovals (M23)', () => {
  it('TC-M23-01: thẻ yêu cầu – nhân viên → khách, ±điểm, số dư hiện tại → dự kiến, lý do; tab có số đếm; thống kê', async () => {
    useList()
    const { user, onOpenCustomer, onNavigate } = renderPage()
    expect(screen.getByRole('heading', { level: 1, name: 'Duyệt yêu cầu điều chỉnh điểm' })).toBeInTheDocument()
    const c1 = await card('Yêu cầu +200 điểm cho Khách 1')
    expect(c1).toHaveTextContent('Nguyễn Văn Nam')
    expect(c1).toHaveTextContent('CỘNG ĐIỂM')
    expect(c1).toHaveTextContent('+200 ĐIỂM')
    expect(c1).toHaveTextContent('Số dư hiện tại1.050')
    expect(c1).toHaveTextContent('Dự kiến sau duyệt1.250')
    expect(c1).toHaveTextContent('"Khách bị lag mạng lúc quét QR"')
    expect(c1).toHaveTextContent('15 phút trước')
    const c2 = await card('Yêu cầu −150 điểm cho Trần Hoàng Long')
    expect(c2).toHaveTextContent('THU HỒI ĐIỂM')
    expect(c2).toHaveTextContent('700')
    expect(screen.getByRole('tab', { name: 'Chờ duyệt 3 chờ' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Đã duyệt gần đây 28' })).toBeInTheDocument()
    const stats = screen.getByRole('region', { name: 'Thống kê tháng này' })
    expect(stats).toHaveTextContent('18 phút / yêu cầu')
    expect(stats).toHaveTextContent('93,3%')
    expect(stats).toHaveTextContent('Từ chối: 6,7%')
    expect(stats).toHaveTextContent('+14.600 / −3.200')
    await user.click(within(c1).getByRole('button', { name: 'Khách 1' }))
    expect(onOpenCustomer).toHaveBeenCalledWith('c1')
    await user.click(screen.getByRole('button', { name: 'Lịch sử sổ cái' }))
    expect(onNavigate).toHaveBeenCalledWith('points')
  })

  it('TC-M23-02: phê duyệt ngay → gọi approve kèm Idempotency-Key, báo thành công và tải lại', async () => {
    const calls = useList()
    let headers: Headers | null = null
    let body: unknown = null
    server.use(
      http.post(`${BASE}/1/approve`, async ({ request }) => {
        headers = request.headers
        body = await request.json()
        return HttpResponse.json({ success: true, data: { request: { ...small, status: 'APPROVED' }, pointBalance: 1250, transactionCode: 'PT00000042' } })
      }),
    )
    const { user } = renderPage()
    const c1 = await card('Yêu cầu +200 điểm cho Khách 1')
    await user.click(within(c1).getByRole('button', { name: 'Phê duyệt ngay' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt +200 điểm cho KH000121 (PT00000042). Số dư mới: 1.250.')
    expect(headers!.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/)
    expect(headers!.get('Authorization')).toBe('Bearer token-x')
    expect(body).toEqual({})
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2))
  })

  it('TC-M23-03/04: từ chối – bắt buộc lý do ≥ 5 ký tự, chọn mẫu, gửi reason', async () => {
    useList()
    let body: unknown = null
    server.use(
      http.post(`${BASE}/2/reject`, async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ success: true, data: { ...minus, status: 'REJECTED' } })
      }),
    )
    const { user } = renderPage()
    const c2 = await card('Yêu cầu −150 điểm cho Trần Hoàng Long')
    await user.click(within(c2).getByRole('button', { name: 'Từ chối' }))
    const dlg = screen.getByRole('dialog', { name: 'Từ chối yêu cầu điều chỉnh' })
    expect(dlg).toHaveTextContent('Trần Hoàng Long')
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận từ chối & Trả hồ sơ' }))
    expect(within(dlg).getByText('Lý do từ chối tối thiểu 5 ký tự')).toBeInTheDocument()
    expect(body).toBeNull()
    await user.click(within(dlg).getByRole('button', { name: 'Thiếu duyệt trưởng ca' }))
    await user.click(within(dlg).getByRole('button', { name: 'Xác nhận từ chối & Trả hồ sơ' }))
    await waitFor(() => expect(body).toEqual({ reason: 'Thiếu duyệt trưởng ca' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã từ chối yêu cầu −150 điểm của KH000289')
  })

  it('TC-M23-05/06: yêu cầu ≥ 500 điểm – OTP: thiếu/sai báo lỗi, Lấy mã, nhập đúng thì duyệt', async () => {
    useList()
    const approvals: unknown[] = []
    server.use(
      http.post(`${BASE}/3/otp`, () => HttpResponse.json({ success: true, data: { sentTo: 'bo***@gmail.com', expiresInSeconds: 600 } })),
      http.post(`${BASE}/3/approve`, async ({ request }) => {
        const b = (await request.json()) as { otp?: string }
        approvals.push(b)
        if (b.otp !== '246810') return fail(400, 'VALIDATION_ERROR', [{ field: 'body.otp', message: 'Mã OTP không đúng' }])
        return HttpResponse.json({ success: true, data: { request: { ...large, status: 'APPROVED' }, pointBalance: 5520, transactionCode: 'PT00000043' } })
      }),
    )
    const { user } = renderPage()
    const c3 = await card('Yêu cầu +1.000 điểm cho Phạm Vũ Linh')
    expect(c3).toHaveTextContent('BIẾN ĐỘNG ≥ 500 ĐIỂM')
    expect(c3).toHaveTextContent('4.520 → 5.520')
    expect(within(c3).queryByRole('button', { name: 'Phê duyệt ngay' })).not.toBeInTheDocument()
    await user.click(within(c3).getByRole('button', { name: /Xác nhận & Duyệt điểm/ }))
    expect(within(c3).getByText('Nhập đủ 6 chữ số OTP')).toBeInTheDocument()
    expect(approvals).toHaveLength(0)
    await user.click(within(c3).getByRole('button', { name: 'Lấy mã' }))
    expect(await within(c3).findByText('Đã gửi mã tới bo***@gmail.com, hiệu lực 10 phút.')).toBeInTheDocument()
    const input = within(c3).getByLabelText('Mã OTP')
    await user.type(input, '12a3456')
    expect(input).toHaveValue('123456')
    await user.click(within(c3).getByRole('button', { name: /Xác nhận & Duyệt điểm/ }))
    expect(await within(c3).findByText('Mã OTP không đúng')).toBeInTheDocument()
    await user.clear(input)
    await user.type(input, '246810')
    await user.click(within(c3).getByRole('button', { name: /Xác nhận & Duyệt điểm/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã ký duyệt +1.000 điểm cho KH000008')
    expect(approvals).toEqual([{ otp: '123456' }, { otp: '246810' }])
  })

  it('TC-M23-07: duyệt nhanh lô nhỏ – báo số đã duyệt và bỏ qua', async () => {
    useList()
    let key: string | null = null
    server.use(
      http.post(`${BASE}/bulk-approve`, ({ request }) => {
        key = request.headers.get('Idempotency-Key')
        return HttpResponse.json({
          success: true,
          data: { approved: [{ id: '1', points: 50, customerCode: 'KH000121' }], skipped: [{ id: '3', reason: 'ABOVE_SMALL_BATCH' }, { id: '2', reason: 'INSUFFICIENT_POINTS' }], approvedCount: 1, skippedCount: 2 },
        })
      }),
    )
    const { user } = renderPage()
    await card('Yêu cầu +200 điểm cho Khách 1')
    await user.click(screen.getByRole('button', { name: 'Duyệt nhanh lô nhỏ (≤100 điểm)' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Đã duyệt 1 yêu cầu lô nhỏ, bỏ qua 2 (vượt lô nhỏ, không đủ số dư).')
    expect(key).toBeTruthy()
  })

  it('TC-M23-08: lọc nhân viên / khoảng điểm gửi requestedBy, minPoints, direction', async () => {
    const calls = useList()
    const { user } = renderPage()
    await card('Yêu cầu +200 điểm cho Khách 1')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Nhân viên đề xuất' }), 'Lê Thị Mai')
    await waitFor(() => expect(calls.at(-1)?.get('requestedBy')).toBe('s2'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Khoảng điểm' }), '≥ 500 điểm (cần OTP)')
    await waitFor(() => expect(calls.at(-1)?.get('minPoints')).toBe('500'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Khoảng điểm' }), 'Điều chỉnh giảm (−)')
    await waitFor(() => expect(calls.at(-1)?.get('direction')).toBe('MINUS'))
    expect(calls.at(-1)?.get('minPoints')).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Đã từ chối 6' }))
    await waitFor(() => expect(calls.at(-1)?.get('status')).toBe('REJECTED'))
    expect(screen.queryByRole('button', { name: /Duyệt nhanh lô nhỏ/ })).not.toBeInTheDocument()
  })

  it('tab Đã từ chối: hiện người từ chối + lý do, không có nút thao tác', async () => {
    useList((qs) =>
      HttpResponse.json({
        success: true,
        data: qs.get('status') === 'REJECTED' ? [{ ...minus, status: 'REJECTED', reviewer: { id: 'b', fullName: 'Trần Hoàng Long' }, reviewedAt: '2026-11-20T03:00:00.000Z', reviewNote: 'Thiếu chứng từ' }] : [],
        meta: meta(),
      }),
    )
    const { user } = renderPage()
    expect(await screen.findByText('Không có yêu cầu nào đang chờ duyệt.')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Đã từ chối 6' }))
    const c = await card('Yêu cầu −150 điểm cho Trần Hoàng Long')
    expect(c).toHaveTextContent('Đã từ chối bởi Trần Hoàng Long')
    expect(c).toHaveTextContent('Lý do: Thiếu chứng từ')
    expect(within(c).queryByRole('button', { name: 'Phê duyệt ngay' })).not.toBeInTheDocument()
  })

  it('TC-M23-10: 422 INSUFFICIENT_POINTS → lỗi trên thẻ kèm số dư', async () => {
    useList()
    server.use(http.post(`${BASE}/2/approve`, () => fail(422, 'INSUFFICIENT_POINTS', [{ field: 'points', pointsRequested: 150, pointBalance: 100 }])))
    const { user } = renderPage()
    const c2 = await card('Yêu cầu −150 điểm cho Trần Hoàng Long')
    await user.click(within(c2).getByRole('button', { name: 'Phê duyệt ngay' }))
    expect(await within(c2).findByRole('alert')).toHaveTextContent('Số dư hiện tại (100 điểm) nhỏ hơn mức trừ, không thể duyệt.')
  })

  it('TC-M23-11: 409 ALREADY_REVIEWED → báo đã được xử lý và tải lại', async () => {
    const calls = useList()
    server.use(http.post(`${BASE}/1/approve`, () => fail(409, 'INVALID_STATE', [{ field: 'id', reason: 'ALREADY_REVIEWED' }])))
    const { user } = renderPage()
    const c1 = await card('Yêu cầu +200 điểm cho Khách 1')
    await user.click(within(c1).getByRole('button', { name: 'Phê duyệt ngay' }))
    expect(await screen.findByText('Yêu cầu đã được người khác xử lý.')).toBeInTheDocument()
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2))
  })

  it('TC-M23-12: yêu cầu do chính mình gửi → không có nút duyệt / từ chối', async () => {
    useList(() => HttpResponse.json({ success: true, data: [{ ...small, selfRequested: true }], meta: meta() }))
    renderPage()
    const c1 = await card('Yêu cầu +200 điểm cho Khách 1')
    expect(c1).toHaveTextContent('Yêu cầu do bạn gửi – cần người khác duyệt')
    expect(within(c1).queryByRole('button', { name: 'Phê duyệt ngay' })).not.toBeInTheDocument()
  })

  it('TC-M23-14: 403 → thông báo thiếu quyền; 401 → đăng xuất', async () => {
    useList(() => fail(403, 'FORBIDDEN'))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Bạn chưa được cấp quyền duyệt điều chỉnh điểm (point.approve).')
  })

  it('401 → gọi onLogout', async () => {
    useList(() => fail(401, 'UNAUTHENTICATED'))
    const { onLogout } = renderPage()
    await waitFor(() => expect(onLogout).toHaveBeenCalled())
  })
})
