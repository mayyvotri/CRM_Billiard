import { CountUp } from '../../components/CountUp'
import { useEffect, useRef, useState } from 'react'
import { getAdminDashboard, monthLabel } from '../../api/admin'
import type { AdminDashboard as Dashboard } from '../../api/admin'
import { ApiError, clearTokens } from '../../api/client'
import { Icon } from '../../components/Icon'
import { fmtPoints } from '../customer/format'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Ring, TwoBars } from '../staff/employeeCharts'
import { Banner, StatCard } from './adminUi'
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
    <AdminLayout page="adminDashboard" title="Tổng quan hệ thống" note="Số liệu gộp của mọi quán" user={user} onNavigate={onNavigate} onLogout={logout}>
      <div className="flex w-full flex-col space-y-space-xl pb-space-xl">
        <Banner msg={error} />
        {!data && !error && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải số liệu…
          </p>
        )}
        {data && (
          <>
            <section aria-label="Chỉ số chính" className="stagger grid grid-cols-1 gap-space-md sm:grid-cols-2 xl:grid-cols-4">
              <StatCard label="Doanh thu tháng này" value={money(data.thisMonth.revenue)} note={rev?.text} up={rev?.up} figure={<TwoBars before={data.lastMonth.revenue} now={data.thisMonth.revenue} />} />
              <StatCard
                label="Hoá đơn tháng này"
                value={<CountUp value={data.thisMonth.invoices} format={fmtPoints} />}
                note={`${fmtPoints(data.thisMonth.newCustomers)} hội viên mới`}
                figure={<TwoBars before={data.lastMonth.invoices} now={data.thisMonth.invoices} />}
              />
              <StatCard
                label="Quán"
                value={<CountUp value={data.stores.total} format={fmtPoints} />}
                note={`${fmtPoints(data.stores.active)} hoạt động · ${fmtPoints(data.stores.locked)} đang khoá`}
                figure={
                  <Ring value={data.stores.total ? data.stores.active / data.stores.total : 0} className="h-14 w-14">
                    <Icon name="storefront" size={20} className="text-primary" />
                  </Ring>
                }
              />
              <StatCard label="Hội viên toàn hệ thống" value={<CountUp value={data.totals.customers} format={fmtPoints} />} note={`${fmtPoints(data.totals.owners)} chủ quán · ${fmtPoints(data.totals.staff)} nhân viên`} icon="group" />
            </section>

            <div className="grid grid-cols-1 gap-space-lg xl:grid-cols-5">
              <section aria-label="Doanh thu 6 tháng" className="space-y-3 rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-5 xl:col-span-3">
                <h2 className="text-headline-sm text-on-surface">Doanh thu 6 tháng gần nhất</h2>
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

              <div className="flex flex-col gap-space-lg xl:col-span-2">
              <section aria-label="Cảnh báo" className="flex items-center gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
                <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${data.openAlerts > 0 ? 'bg-error-container text-on-error-container' : 'bg-white/10 text-emerald-300'}`}>
                  <Icon name={data.openAlerts > 0 ? 'warning' : 'verified_user'} size={24} />
                </span>
                {data.openAlerts > 0 ? (
                  <>
                    <p className="min-w-0 flex-1 text-body-sm text-on-surface">
                      Có <strong>{fmtPoints(data.openAlerts)} cảnh báo bất thường</strong> đang chờ xử lý.
                    </p>
                    <button type="button" onClick={() => onNavigate('alerts')} className="shrink-0 cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary">
                      Xem chi tiết
                    </button>
                  </>
                ) : (
                  <p className="text-body-sm text-on-surface">Không có cảnh báo nào đang chờ xử lý.</p>
                )}
              </section>
              <section aria-label="Xếp hạng quán" className="space-y-3 flex-1 rounded-2xl bg-surface-container-lowest p-space-md shadow-sm lg:p-5">
                <h2 className="text-headline-sm text-on-surface">Quán theo doanh thu tháng này</h2>
                {data.storeRanking.length === 0 ? (
                  <p className="text-body-sm text-on-surface-variant">Chưa có quán nào.</p>
                ) : (
                  <ol className="space-y-2">
                    {data.storeRanking.map((s, i) => (
                      <li key={s.id}>
                        <button
                          type="button"
                          onClick={() => onOpenStore(s.id)}
                          className="w-full cursor-pointer rounded-xl bg-surface-container-low p-space-md text-left transition-colors hover:bg-surface-container"
                        >
                          <span className="flex items-center gap-3">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-body-sm font-bold text-primary">{i + 1}</span>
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
                          </span>
                          {/* Thanh so với quán đứng đầu */}
                          <span aria-hidden="true" className="mt-space-sm block h-1.5 overflow-hidden rounded-full bg-white/10">
                            <span className="block h-full rounded-full bg-[#e8704a]" style={{ width: `${(s.revenueThisMonth / Math.max(1, data.storeRanking[0].revenueThisMonth)) * 100}%` }} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
              </div>
            </div>
          </>
        )}
      </div>
    </AdminLayout>
  )
}
