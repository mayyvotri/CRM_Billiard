import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { getAdminDashboard, monthLabel } from '../../api/admin'
import type { AdminDashboard as Dashboard } from '../../api/admin'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { fmtPoints } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner } from './adminUi'
import { genericError } from './adminUiUtils'
import RevenueBars from './RevenueBars'

// Màn "Tổng quan hệ thống" của ADMIN (docs-api/admin.yaml GET /admin/dashboard), chốt 14/12/2026.
// Chỉ số liệu tổng hợp: số quán, hội viên, doanh thu tháng này so với tháng trước, 6 tháng gần nhất, xếp hạng quán.

const money = (n: number) => `${fmtPoints(n)} đ`

// So với tháng trước: +12% / −5% / "Mới" (tháng trước = 0)
function delta(cur: number, prev: number) {
  if (!prev) return cur ? { text: 'Mới phát sinh', up: true } : null
  const p = Math.round(((cur - prev) / prev) * 100)
  return { text: `${p >= 0 ? '+' : '−'}${Math.abs(p)}% so với tháng trước`, up: p >= 0 }
}

type Props = { user: { fullName: string; role: string }; onLogout: () => void; onNavigate?: (page: AdminPage) => void; onOpenStore?: (id: string) => void }

export default function AdminDashboard({ user, onLogout, onNavigate = () => {}, onOpenStore = () => {} }: Props) {
  const [data, setData] = useState<Dashboard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  })
  useEffect(() => {
    const ctrl = new AbortController()
    getAdminDashboard(ctrl.signal)
      .then(setData)
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          onLogoutRef.current()
          return
        }
        setError(genericError(err, 'Chỉ quản trị hệ thống mới xem được trang này.'))
      })
    return () => ctrl.abort()
  }, [])
  const logout = () => {
    clearTokens()
    onLogout()
  }

  const rev = data && delta(data.thisMonth.revenue, data.lastMonth.revenue)
  return (
    <AdminLayout page="adminDashboard" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        <div>
          <h1 className="text-headline-xl-mobile text-on-surface md:text-headline-lg">Tổng quan hệ thống</h1>
          <p className="text-body-sm text-on-surface-variant">Số liệu tổng hợp của mọi quán. Không hiển thị dữ liệu cá nhân của khách.</p>
        </div>
        <Banner msg={error} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải số liệu…
          </p>
        )}
        {data && (
          <>
            {data.openAlerts > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('alerts')}
                className="flex cursor-pointer items-center gap-2 rounded-lg bg-error-container px-space-md py-space-sm text-left text-body-sm text-on-error-container hover:opacity-90"
              >
                <Icon name="warning" size={18} />
                <span>
                  Có <strong>{fmtPoints(data.openAlerts)} cảnh báo bất thường</strong> đang chờ xử lý. Xem chi tiết
                </span>
              </button>
            )}
            <section aria-label="Chỉ số chính" className="stagger grid grid-cols-1 gap-space-md sm:grid-cols-2 xl:grid-cols-4">
              <Kpi icon="payments" label="Doanh thu tháng này" value={money(data.thisMonth.revenue)} note={rev?.text} up={rev?.up} />
              <Kpi icon="receipt_long" label="Hoá đơn tháng này" value={<CountUp value={data.thisMonth.invoices} format={fmtPoints} />} note={`${fmtPoints(data.thisMonth.newCustomers)} hội viên mới`} />
              <Kpi icon="storefront" label="Quán" value={<CountUp value={data.stores.total} format={fmtPoints} />} note={`${fmtPoints(data.stores.active)} hoạt động · ${fmtPoints(data.stores.locked)} đang khoá`} />
              <Kpi icon="group" label="Hội viên toàn hệ thống" value={<CountUp value={data.totals.customers} format={fmtPoints} />} note={`${fmtPoints(data.totals.owners)} chủ quán · ${fmtPoints(data.totals.staff)} nhân viên`} />
            </section>

            <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-5">
              <section aria-label="Doanh thu 6 tháng" className="space-y-3 rounded-xl bg-surface-container-lowest p-space-md shadow-sm xl:col-span-3">
                <h2 className="text-body-semibold text-on-surface">Doanh thu 6 tháng gần nhất</h2>
                <RevenueBars data={data.monthly} label="Biểu đồ doanh thu 6 tháng gần nhất" />
                <table className="w-full text-left text-caption">
                  <caption className="sr-only">Số liệu theo tháng</caption>
                  <thead>
                    <tr className="text-on-surface-variant">
                      <th className="py-1 font-semibold">Tháng</th>
                      <th className="py-1 text-right font-semibold">Doanh thu</th>
                      <th className="py-1 text-right font-semibold">Hoá đơn</th>
                      <th className="py-1 text-right font-semibold">Hội viên mới</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...data.monthly].reverse().map((m) => (
                      <tr key={m.month} className="border-t border-surface-container">
                        <td className="py-1">{monthLabel(m.month)}</td>
                        <td className="py-1 text-right tabular-nums">{money(m.revenue)}</td>
                        <td className="py-1 text-right tabular-nums">{fmtPoints(m.invoices)}</td>
                        <td className="py-1 text-right tabular-nums">{fmtPoints(m.newCustomers)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>

              <section aria-label="Xếp hạng quán" className="space-y-3 rounded-xl bg-surface-container-lowest p-space-md shadow-sm xl:col-span-2">
                <h2 className="text-body-semibold text-on-surface">Xếp hạng quán theo doanh thu tháng này</h2>
                {data.storeRanking.length === 0 ? (
                  <p className="text-body-sm text-on-surface-variant">Chưa có quán nào.</p>
                ) : (
                  <ol className="space-y-1">
                    {data.storeRanking.map((s, i) => (
                      <li key={s.id}>
                        <button
                          type="button"
                          onClick={() => onOpenStore(s.id)}
                          className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-container-low"
                        >
                          <span className="w-5 text-center text-body-sm font-bold text-on-surface-variant">{i + 1}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-body-sm font-semibold text-on-surface">{s.name}</span>
                            <span className="block text-caption text-on-surface-variant">
                              {s.code} · {fmtPoints(s.customers)} hội viên{s.status === 'LOCKED' ? ' · Đang khoá' : ''}
                            </span>
                          </span>
                          <span className="text-right">
                            <span className="block text-body-sm font-semibold text-on-surface tabular-nums">{money(s.revenueThisMonth)}</span>
                            <span className="block text-caption text-on-surface-variant">{fmtPoints(s.invoicesThisMonth)} hoá đơn</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          </>
        )}
      </div>
    </AdminLayout>
  )
}

function Kpi({ icon, label, value, note, up }: { icon: string; label: string; value: ReactNode; note?: string; up?: boolean }) {
  return (
    <div className="card-hover flex flex-col gap-1 rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex items-center gap-2 text-caption text-on-surface-variant">
        <Icon name={icon} size={18} className="text-primary" />
        {label}
      </div>
      <div className="text-headline-sm font-bold text-on-surface tabular-nums">{value}</div>
      {note && (
        <div className="flex items-center gap-1 text-caption text-on-surface-variant">
          {up !== undefined && <Icon name={up ? 'trending_up' : 'trending_down'} size={14} className={up ? 'text-primary' : 'text-error'} />}
          {note}
        </div>
      )}
    </div>
  )
}
