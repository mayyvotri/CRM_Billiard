import { useEffect, useRef, useState } from 'react'
import { actionLabel, listAuditLogs } from '../../api/admin'
import type { AuditLogEntry, AuditLogMeta } from '../../api/admin'
import { ApiError, clearTokens } from '../../api/client'
import { fmtDateTime, fmtPoints } from '../customer/format'
import { Icon } from '../../components/Icon'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner } from './adminUi'
import { genericError } from './adminUiUtils'

// Nhật ký hoạt động của quản trị viên (GET /admin/audit-logs): ai làm gì, với quán / tài khoản nào, lúc nào,
// giá trị trước → sau và lý do. Lọc theo loại thao tác + khoảng ngày (giờ VN), phân trang 20 dòng.

const LIMIT = 20
// Ngày YYYY-MM-DD (giờ VN) → mốc UTC đầu / cuối ngày
const dayStart = (d: string) => (d ? new Date(`${d}T00:00:00+07:00`).toISOString() : undefined)
const dayEnd = (d: string) => (d ? new Date(`${d}T23:59:59.999+07:00`).toISOString() : undefined)

// Tên trường và giá trị trong nhật ký → chữ tiếng Việt (trường lạ giữ nguyên)
const FIELD_LABEL: Record<string, string> = {
  name: 'Tên',
  address: 'Địa chỉ',
  phone: 'SĐT',
  email: 'Email',
  fullName: 'Họ tên',
  status: 'Trạng thái',
  code: 'Mã quán',
  ownerId: 'Tài khoản chủ quán',
  ownerIds: 'Tài khoản chủ quán cũ',
  ownerEmployeeCode: 'Mã chủ quán',
  revokedSessions: 'Số phiên đã đăng xuất',
  bossTwoFactorRequired: 'Đăng nhập 2 lớp cho chủ quán',
}
const VALUE_LABEL: Record<string, string> = { ACTIVE: 'Đang hoạt động', LOCKED: 'Đang khoá', INACTIVE: 'Ngừng hoạt động' }

// Giá trị trước/sau dạng "tên trường: giá trị" ngắn gọn
function changes(log: AuditLogEntry) {
  const keys = [...new Set([...Object.keys(log.before ?? {}), ...Object.keys(log.after ?? {})])]
  return keys.map((k) => {
    const b = log.before?.[k]
    const a = log.after?.[k]
    const s = (v: unknown) =>
      v === undefined || v === null || v === '' ? '—' : typeof v === 'boolean' ? (v ? 'Bật' : 'Tắt') : typeof v === 'object' ? JSON.stringify(v) : (VALUE_LABEL[String(v)] ?? String(v))
    const label = FIELD_LABEL[k] ?? k
    return log.before && k in (log.before ?? {}) ? `${label}: ${s(b)} → ${s(a)}` : `${label}: ${s(a)}`
  })
}

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void }

export default function AuditLogs({ user, onLogout, onNavigate = () => {} }: Props) {
  const [action, setAction] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<{ key: string; items: AuditLogEntry[]; meta: AuditLogMeta | null; error: string | null } | null>(null)
  const [actions, setActions] = useState<string[]>([])
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  const logout = () => {
    clearTokens()
    onLogout()
  }

  const key = JSON.stringify([action, from, to, page])
  const loading = result?.key !== key
  useEffect(() => {
    const ctrl = new AbortController()
    const [a, f, t, p] = JSON.parse(key) as [string, string, string, number]
    listAuditLogs({ page: p, limit: LIMIT, action: a || undefined, from: dayStart(f), to: dayEnd(t) }, ctrl.signal)
      .then(({ items, meta }) => {
        setResult({ key, items, meta, error: null })
        setActions(meta.actions)
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setResult({ key, items: [], meta: null, error: genericError(err, 'Chỉ quản trị hệ thống mới xem được nhật ký.') })
      })
    return () => ctrl.abort()
  }, [key])

  const items = loading ? [] : (result?.items ?? [])
  const meta = loading ? null : (result?.meta ?? null)
  const pages = meta ? Math.max(1, Math.ceil(meta.total / LIMIT)) : 1
  const filter = (fn: () => void) => {
    fn()
    setPage(1)
  }

  return (
    <AdminLayout page="auditLogs" title="Nhật ký hoạt động" note="Chỉ xem, không sửa hay xoá được" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">

        <section className="space-y-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-5">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-caption text-on-surface-variant">
              Loại thao tác
              <select value={action} onChange={(e) => filter(() => setAction(e.target.value))} className="h-10 rounded-lg bg-surface-container-low px-3 text-body-sm text-on-surface">
                <option value="">Tất cả</option>
                {actions.map((a) => (
                  <option key={a} value={a}>
                    {actionLabel(a)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-caption text-on-surface-variant">
              Từ ngày
              <input type="date" value={from} onChange={(e) => filter(() => setFrom(e.target.value))} className="h-10 rounded-lg bg-surface-container-low px-3 text-body-sm text-on-surface" />
            </label>
            <label className="flex flex-col gap-1 text-caption text-on-surface-variant">
              Đến ngày
              <input type="date" value={to} onChange={(e) => filter(() => setTo(e.target.value))} className="h-10 rounded-lg bg-surface-container-low px-3 text-body-sm text-on-surface" />
            </label>
            {meta && <span className="ml-auto text-caption text-on-surface-variant">{fmtPoints(meta.total)} thao tác</span>}
          </div>

          {loading && (
            <p role="status" className="py-space-lg text-center text-body-sm text-on-surface-variant">
              Đang tải nhật ký…
            </p>
          )}
          <Banner msg={loading ? null : (result?.error ?? null)} />
          {!loading && !result?.error && items.length === 0 && (
            <div className="flex flex-col items-center gap-space-sm py-space-xl text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/10 text-primary">
                <Icon name="history" size={28} />
              </span>
              <p className="text-body-semibold text-on-surface">Không có thao tác nào.</p>
              <p className="max-w-md text-body-sm text-on-surface-variant">Khi mở, sửa, khoá quán, đổi tài khoản chủ quán hay chính sách bảo mật, thao tác sẽ hiện ở đây.</p>
            </div>
          )}
          {items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="block w-full text-left text-body-sm md:table md:min-w-[760px]">
                <thead className="hidden md:table-header-group">
                  <tr className="border-b border-surface-container text-caption text-on-surface-variant uppercase">
                    <th className="px-3 py-2 font-semibold">Thời gian</th>
                    <th className="px-3 py-2 font-semibold">Người thực hiện</th>
                    <th className="px-3 py-2 font-semibold">Thao tác</th>
                    <th className="px-3 py-2 font-semibold">Đối tượng</th>
                    <th className="px-3 py-2 font-semibold">Chi tiết</th>
                  </tr>
                </thead>
                <tbody className="block space-y-space-sm md:table-row-group">
                  {items.map((l) => (
                    <tr key={l.id} className="block rounded-xl bg-surface-container-low p-space-sm align-top md:table-row md:rounded-none md:border-b md:border-surface-container md:bg-transparent md:last:border-0">
                      <td className="block px-1 py-0.5 md:table-cell md:px-3 md:py-2 whitespace-nowrap text-on-surface-variant">{fmtDateTime(l.createdAt)}</td>
                      <td className="block px-1 py-0.5 md:table-cell md:px-3 md:py-2">{l.actor?.fullName ?? 'Hệ thống'}</td>
                      <td className="block px-1 py-0.5 md:table-cell md:px-3 md:py-2 font-semibold text-on-surface">{actionLabel(l.action)}</td>
                      <td className="block px-1 py-0.5 md:table-cell md:px-3 md:py-2">{l.entityLabel ?? l.entityType}</td>
                      <td className="block px-1 py-0.5 md:table-cell md:px-3 md:py-2 text-caption text-on-surface-variant">
                        {changes(l).map((c) => (
                          <div key={c} className="break-words">
                            {c}
                          </div>
                        ))}
                        {l.reason && <div className="text-on-surface">Lý do: {l.reason}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {meta && pages > 1 && (
            <nav aria-label="Phân trang" className="flex items-center justify-end gap-2 text-body-sm">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">
                Trang trước
              </button>
              <span>
                Trang {page}/{pages}
              </span>
              <button type="button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="cursor-pointer rounded-lg bg-surface-container px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">
                Trang sau
              </button>
            </nav>
          )}
        </section>
      </div>
    </AdminLayout>
  )
}
