import { useEffect, useRef, useState } from 'react'
import { actionLabel, listAuditLogs } from '../../api/admin'
import type { AuditLogEntry, AuditLogMeta } from '../../api/admin'
import { ApiError, clearTokens } from '../../api/client'
import { fmtDateTime, fmtPoints } from '../customer/format'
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

// Giá trị trước/sau dạng "khoá: giá trị" ngắn gọn
function changes(log: AuditLogEntry) {
  const keys = [...new Set([...Object.keys(log.before ?? {}), ...Object.keys(log.after ?? {})])]
  return keys.map((k) => {
    const b = log.before?.[k]
    const a = log.after?.[k]
    const s = (v: unknown) => (v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v))
    return log.before && k in (log.before ?? {}) ? `${k}: ${s(b)} → ${s(a)}` : `${k}: ${s(a)}`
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
    <AdminLayout page="auditLogs" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        <div>
          <h1 className="text-headline-xl-mobile text-on-surface md:text-headline-lg">Nhật ký hoạt động</h1>
          <p className="text-body-sm text-on-surface-variant">Mọi thao tác của quản trị viên: mở / sửa / khoá quán, tài khoản chủ quán, chính sách bảo mật. Nhật ký chỉ được thêm, không sửa hay xoá.</p>
        </div>

        <section className="space-y-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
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
          {!loading && !result?.error && items.length === 0 && <p className="py-space-lg text-center text-body-sm text-on-surface-variant">Không có thao tác nào.</p>}
          {items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-body-sm">
                <thead>
                  <tr className="border-b border-surface-container text-caption text-on-surface-variant uppercase">
                    <th className="px-3 py-2 font-semibold">Thời gian</th>
                    <th className="px-3 py-2 font-semibold">Người thực hiện</th>
                    <th className="px-3 py-2 font-semibold">Thao tác</th>
                    <th className="px-3 py-2 font-semibold">Đối tượng</th>
                    <th className="px-3 py-2 font-semibold">Chi tiết</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((l) => (
                    <tr key={l.id} className="border-b border-surface-container align-top last:border-0">
                      <td className="px-3 py-2 whitespace-nowrap text-on-surface-variant">{fmtDateTime(l.createdAt)}</td>
                      <td className="px-3 py-2">{l.actor?.fullName ?? 'Hệ thống'}</td>
                      <td className="px-3 py-2 font-semibold text-on-surface">{actionLabel(l.action)}</td>
                      <td className="px-3 py-2">{l.entityLabel ?? l.entityType}</td>
                      <td className="px-3 py-2 text-caption text-on-surface-variant">
                        {changes(l).map((c) => (
                          <div key={c} className="break-all">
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
