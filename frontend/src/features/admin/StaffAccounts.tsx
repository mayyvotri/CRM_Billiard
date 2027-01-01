import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ApiError, clearTokens } from '../../api/client'
import { STAFF_TYPE_LABEL, exportUsers, listUsers, updateSecurityPolicy } from '../../api/users'
import type { ListUsersMeta, ListUsersQuery, StaffPresence, StaffTemplate, StaffUser } from '../../api/users'
import { getPayroll, setStaffWage } from '../../api/payroll'
import type { PayrollRow } from '../../api/payroll'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { fmtPhone, fmtRelative } from '../customer/format'
import { dayMonth, fmtVnd } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Banner, CancelBtn, Modal, Photo } from './adminUi'
import { genericError } from './adminUiUtils'
import { WageDialog } from './PayrollTable'
import {
  LockDialog,
  ResetPasswordDialog,
  SessionsDialog,
  StaffDrawer,
  TempPasswordDialog,
  UnlockDialog,
} from './StaffAccountDialogs'
import type { DrawerResult } from './StaffAccountDialogs'

// Màn M32 "Quản Lý Tài Khoản Nhân Viên & Phân Quyền Vận Hành" – bản v2.4
// (Stitch projects/2005663056981468792/screens/109d38d0e6da4096a02049552d818dc5), UC-08 / UC-09. Chỉ Boss (user.manage).
// Bỏ so với Stitch: khối "Trạng thái sàn đấu" (chưa có API bàn), "Bộ lọc nâng cao" (API chưa có thêm bộ lọc).
// 31/12/2026: cột "Mức lương" + nút Đặt lương từng người (chủ quán, quản lý được xem bảng lương); không có quyền lương thì ẩn cột.
// KPI "+N thử việc tháng này" → "+N nhân sự mới tháng này" (đúng ý nghĩa meta.summary.newThisMonth).

const PAGE_SIZE = 10
const SEARCH_DEBOUNCE_MS = 300

const TEMPLATE_CHIPS: { key: StaffTemplate; label: string; dot: string }[] = [
  { key: 'BOSS', label: 'Boss / Quản trị viên', dot: 'bg-tertiary' },
  { key: 'STAFF', label: 'Thu ngân / Staff', dot: 'bg-primary-container' },
  { key: 'MANAGER', label: 'Quản lý sảnh', dot: 'bg-secondary-container' },
]

const ROLE_BADGE: Record<StaffTemplate, { label: string; icon: string; cls: string }> = {
  BOSS: { label: 'BOSS / Chủ cơ sở', icon: 'shield_person', cls: 'bg-tertiary/10 text-tertiary' },
  STAFF: { label: 'THU NGÂN / STAFF', icon: 'point_of_sale', cls: 'bg-primary-container/10 text-primary-container' },
  MANAGER: { label: 'QUẢN LÝ SẢNH', icon: 'table_bar', cls: 'bg-secondary-container/20 text-on-secondary-container' },
}

const PRESENCE_BADGE: Record<StaffPresence, { label: string; cls: string; dot: string }> = {
  ONLINE: { label: 'Đang trực tuyến', cls: 'bg-primary-container/10 text-primary-container', dot: 'bg-primary-container' },
  ON_SHIFT: { label: 'Đang trực ca', cls: 'bg-secondary-container/20 text-on-secondary-container', dot: 'bg-secondary-container' },
  OFFLINE: { label: 'Ngoại tuyến', cls: 'bg-surface-container text-on-surface-variant', dot: 'bg-outline' },
  LOCKED: { label: 'Đã khóa', cls: 'bg-error-container text-on-error-container', dot: 'bg-error' },
}

const AVATAR_BG: Record<StaffTemplate, string> = {
  BOSS: 'bg-gradient-to-br from-tertiary-container to-primary text-on-primary',
  STAFF: 'bg-gradient-to-br from-primary-container to-primary text-on-primary',
  MANAGER: 'bg-gradient-to-br from-secondary to-secondary-container text-on-secondary-fixed',
}

const initials = (name: string) =>
  name
    .replace(/\(.*?\)/g, '')
    .trim()
    .split(/\s+/)
    .slice(-3)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('')
const two = (n: number) => String(n).padStart(2, '0')

async function saveFile(p: Promise<{ blob: Blob; filename: string }>) {
  const { blob, filename } = await p
  const url = window.URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  window.URL.revokeObjectURL(url)
}

type Props = { user: { fullName: string; role: string; canManageStaff?: boolean }; onLogout: () => void; onNavigate?: (page: AdminPage) => void }
type ListResult = { key: string; items: StaffUser[]; meta: ListUsersMeta | null; error: string | null; at: number }
type Dialog =
  | { kind: 'create' }
  | { kind: 'edit'; user: StaffUser }
  | { kind: 'wage'; row: PayrollRow }
  | { kind: 'lock'; user: StaffUser }
  | { kind: 'unlock'; user: StaffUser }
  | { kind: 'reset'; user: StaffUser }
  | { kind: 'sessions'; user: StaffUser }
  | { kind: 'password'; user: StaffUser; tempPassword: string; credentialsSent: boolean; title: string }
  | { kind: 'policy'; next: boolean }
  | null

export default function StaffAccounts({ user, onLogout, onNavigate = () => {} }: Props) {
  // Quản lý (nhân viên có staff.manage): máy chủ chỉ trả nhân viên thường; ẩn mẫu quyền / ma trận quyền
  const limited = user.role === 'STAFF'
  const [searchText, setSearchText] = useState('')
  const [q, setQ] = useState('')
  const [template, setTemplate] = useState<StaffTemplate | undefined>()
  const [status, setStatus] = useState<'ACTIVE' | 'LOCKED' | undefined>()
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [list, setList] = useState<ListResult | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const wages = useLoad('staff-wages', (s) => getPayroll(undefined, s), onLogout)
  const wageOf = new Map(wages.data?.rows.map((r) => [r.id, r]))

  const query: ListUsersQuery = { page, limit: PAGE_SIZE, q: q || undefined, template, status }
  const key = JSON.stringify({ ...query, reload })

  // Gõ tìm kiếm: debounce rồi về trang 1
  useEffect(() => {
    if (searchText.trim() === q) return // chữ tìm không đổi → giữ nguyên trang đang xem
    const t = setTimeout(() => {
      setQ(searchText.trim())
      setPage(1)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [searchText, q])

  const logoutRef = useRef(onLogout)
  useEffect(() => {
    logoutRef.current = onLogout
  })

  useEffect(() => {
    let alive = true
    const parsed = JSON.parse(key) as ListUsersQuery
    listUsers({ page: parsed.page, limit: parsed.limit, q: parsed.q, template: parsed.template, status: parsed.status })
      .then(({ items, meta }) => alive && setList({ key, items, meta, error: null, at: Date.now() }))
      .catch((err) => {
        if (!alive) return
        if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
          clearTokens()
          logoutRef.current()
          return
        }
        setList((cur) => ({ key, items: [], meta: cur?.meta ?? null, error: genericError(err, 'Bạn không có quyền quản lý tài khoản nhân viên.'), at: Date.now() }))
      })
    return () => {
      alive = false
    }
  }, [key])

  const loading = list?.key !== key
  const meta = list?.meta ?? null
  const summary = meta?.summary
  const policy = meta?.securityPolicy
  const items = list?.items ?? []
  const total = meta?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const self = items.find((u) => u.isSelf)

  const done = (msg: string) => {
    setDialog(null)
    setToast(msg)
    setReload((n) => n + 1)
  }

  function handleSaved(r: DrawerResult) {
    setReload((n) => n + 1)
    wages.reload()
    if (r.kind === 'created') {
      setToast(`Đã tạo tài khoản nhân viên ${r.user.fullName} (#${r.user.employeeCode}).`)
      setDialog({ kind: 'password', user: r.user, tempPassword: r.tempPassword, credentialsSent: r.credentialsSent, title: 'Đã tạo tài khoản nhân viên' })
    } else {
      setDialog(null)
      setToast(r.changed ? `Đã lưu thay đổi cho ${r.user.fullName}.` : 'Không có thay đổi nào để lưu.')
    }
  }

  async function handleExport() {
    if (exporting) return
    setExporting(true)
    setActionError(null)
    try {
      await saveFile(exportUsers({ q: q || undefined, template, status }))
    } catch (err) {
      setActionError(genericError(err, 'Bạn không có quyền xuất danh sách nhân viên.'))
    } finally {
      setExporting(false)
    }
  }

  const resetFilters = () => {
    setSearchText('')
    setQ('')
    setTemplate(undefined)
    setStatus(undefined)
    setPage(1)
  }

  return (
    <AdminLayout page="staff" title="Tài khoản nhân viên" note={limited ? 'Tạo, sửa, khoá tài khoản và cấp mật khẩu tạm' : 'Nhân sự, quyền hạn và trạng thái đăng nhập'} user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col">
        <div className="mb-space-md">
          <div className="flex flex-wrap items-center justify-end gap-space-md">
            <div className="flex flex-wrap items-center gap-space-sm">
              <button
                type="button"
                disabled={!self}
                onClick={() => self && setDialog({ kind: 'sessions', user: self })}
                title="Nhật ký truy cập của tài khoản bạn; xem của nhân viên khác ở menu từng dòng"
                className="flex h-10 cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container-lowest px-space-md text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Icon name="history" size={18} className="text-outline" />
                Nhật ký truy cập
              </button>
              <button
                type="button"
                onClick={handleExport}
                disabled={exporting}
                className="flex h-10 cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container-lowest px-space-md text-body-sm-medium text-on-surface shadow-sm hover:bg-surface-container disabled:opacity-60"
              >
                <Icon name="file_download" size={18} className="text-outline" />
                {exporting ? 'Đang xuất...' : 'Xuất danh sách'}
              </button>
              <button
                type="button"
                onClick={() => setDialog({ kind: 'create' })}
                className="flex h-10 cursor-pointer items-center gap-space-xs rounded-lg bg-gradient-to-r from-primary to-primary-container px-space-md text-body-sm font-semibold text-on-primary shadow-md hover:opacity-95"
              >
                <Icon name="person_add" size={18} />
                Thêm nhân viên mới
              </button>
            </div>
          </div>
        </div>

        {toast && (
          <div role="status" className="animate-slide-down mb-space-md flex items-center justify-between gap-2 rounded-xl bg-primary-container/10 px-space-md py-space-sm text-body-sm text-primary-container">
            <span className="flex items-center gap-2">
              <Icon name="check_circle" size={18} />
              {toast}
            </span>
            <button type="button" onClick={() => setToast(null)} aria-label="Đóng thông báo" className="cursor-pointer">
              <Icon name="close" size={18} />
            </button>
          </div>
        )}
        {actionError && (
          <div className="mb-space-md">
            <Banner msg={actionError} />
          </div>
        )}

        {/* 3 KPI */}
        <div className="stagger mb-space-lg grid grid-cols-1 gap-space-md md:grid-cols-3">
          <Kpi
            label="Tổng nhân viên"
            value={summary ? String(summary.total) : '—'}
            unit="nhân sự"
            icon="groups"
            iconCls="bg-surface-container text-primary-container"
            foot={
              <span className="flex items-center gap-1 text-primary">
                <Icon name="trending_up" size={15} />
                <span className="font-semibold">+{summary?.newThisMonth ?? 0} nhân sự</span>
                <span className="text-on-surface-variant">mới tháng này</span>
              </span>
            }
          />
          <Kpi
            label="Đang hoạt động"
            value={summary ? String(summary.active) : '—'}
            valueCls="text-primary-container"
            unit="tài khoản mở"
            icon="badge"
            iconCls="bg-surface-container-low text-primary"
            foot={
              <span className="flex items-center gap-1.5 text-on-surface-variant">
                <span className="h-2 w-2 rounded-full bg-primary-container" />
                <span className="font-semibold text-on-surface">{summary?.onShift ?? 0} nhân sự</span>
                đang trong ca trực POS
              </span>
            }
          />
          <Kpi
            label="Đã khóa / Tạm dừng"
            value={summary ? two(summary.locked) : '—'}
            valueCls="text-error"
            unit="tài khoản"
            icon="lock_person"
            iconCls="bg-error-container text-error"
            foot={
              <span className="flex items-center gap-1 text-on-surface-variant">
                <Icon name="gpp_maybe" size={15} className="text-error" />
                Không đăng nhập được cho tới khi mở khóa
              </span>
            }
          />
        </div>

        {/* Tìm kiếm + chip lọc */}
        <div className="mb-space-md flex flex-col gap-space-md rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-space-md">
            <div className="relative min-w-[280px] flex-1">
              <Icon name="search" size={20} className="absolute top-1/2 left-3.5 -translate-y-1/2 text-outline" />
              <label htmlFor="staff-search" className="sr-only">
                Tìm nhân viên
              </label>
              <input
                id="staff-search"
                type="search"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Tìm theo tên, email, SĐT hoặc mã nhân viên (#NV)..."
                className="h-11 w-full rounded-lg bg-surface-container-low pr-space-md pl-11 text-body-sm text-on-surface placeholder:text-on-surface-variant/70 focus:ring-2 focus:ring-primary-container/40 focus:outline-none"
              />
            </div>
            <button
              type="button"
              disabled={!policy}
              onClick={() => policy && setDialog({ kind: 'policy', next: !policy.bossTwoFactorRequired })}
              className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container-low px-3 py-2 text-caption text-on-surface-variant hover:bg-surface-container disabled:cursor-default"
            >
              <Icon name="verified_user" size={16} className="text-primary" />
              <span>
                Chính sách xác thực 2FA:{' '}
                <strong className="font-semibold text-primary">{policy?.bossTwoFactorRequired ? 'Bắt buộc Boss' : 'Đang tắt'}</strong>
              </span>
            </button>
          </div>
          <div role="group" aria-label="Lọc nhanh" className="flex flex-wrap items-center gap-2 pt-1">
            <span className="pr-1 text-caption font-medium text-on-surface-variant">Lọc nhanh:</span>
            <Chip active={!template && !status} onClick={() => { setTemplate(undefined); setStatus(undefined); setPage(1) }}>
              Tất cả <Count n={summary?.total} />
            </Chip>
            {!limited && TEMPLATE_CHIPS.map((c) => (
              <Chip key={c.key} active={template === c.key} onClick={() => { setTemplate(template === c.key ? undefined : c.key); setPage(1) }}>
                <span className={`h-2 w-2 rounded-full ${c.dot}`} />
                {c.label} <Count n={summary?.byTemplate[c.key]} />
              </Chip>
            ))}
            <div className="mx-1 h-4 w-px bg-surface-container-highest" />
            <Chip active={status === 'ACTIVE'} onClick={() => { setStatus(status === 'ACTIVE' ? undefined : 'ACTIVE'); setPage(1) }}>
              <span className="h-2 w-2 rounded-full bg-primary-container" />
              Đang hoạt động <Count n={summary?.active} />
            </Chip>
            <Chip active={status === 'LOCKED'} onClick={() => { setStatus(status === 'LOCKED' ? undefined : 'LOCKED'); setPage(1) }}>
              <span className="h-2 w-2 rounded-full bg-error" />
              Đã khóa <Count n={summary?.locked} pad />
            </Chip>
          </div>
        </div>

        {/* Bảng */}
        {list?.error && !loading ? (
          <Banner msg={list.error} />
        ) : !loading && items.length === 0 ? (
          <div className="mb-space-lg flex flex-col items-center justify-center rounded-xl bg-surface-container-lowest p-space-xl text-center shadow-sm">
            <div className="mb-space-sm flex h-16 w-16 items-center justify-center rounded-full bg-surface-container-low text-outline">
              <Icon name="person_search" size={32} />
            </div>
            <h2 className="text-headline-sm font-semibold text-on-surface">Không tìm thấy nhân viên phù hợp</h2>
            <p className="mt-1 max-w-md text-body-sm text-on-surface-variant">
              Rất tiếc, không có tài khoản nhân sự nào khớp với từ khóa tìm kiếm hoặc điều kiện lọc hiện tại của câu lạc bộ.
            </p>
            <button type="button" onClick={resetFilters} className="mt-space-md cursor-pointer rounded-lg bg-surface-container px-space-md py-2 text-body-sm font-semibold text-primary hover:bg-surface-container-high">
              Xóa tất cả bộ lọc
            </button>
          </div>
        ) : (
          <div className="mb-space-lg overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm" aria-busy={loading}>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-surface-container-low/70 text-caption font-semibold whitespace-nowrap text-on-surface-variant">
                    <th className="px-3 py-3.5">Nhân viên</th>
                    <th className="px-3 py-3.5">Mã NV</th>
                    <th className="px-3 py-3.5">Số điện thoại</th>
                    <th className="px-3 py-3.5">Vai trò hệ thống</th>
                    {wages.data && <th className="px-3 py-3.5">Mức lương</th>}
                    <th className="px-3 py-3.5">Trạng thái</th>
                    <th className="px-3 py-3.5">Đăng nhập gần nhất</th>
                    <th className="px-3 py-3.5 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container-low text-body-sm">
                  {loading && items.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-3 py-space-lg text-center text-on-surface-variant">
                        Đang tải danh sách nhân viên...
                      </td>
                    </tr>
                  )}
                  {items.map((u) => (
                    <StaffRow key={u.id} u={u} showWage={!!wages.data} pay={wageOf.get(u.id)} commonOvertime={wages.data?.overtime?.current?.rate ?? null} now={list?.at ?? 0} onOpen={setDialog} />
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-space-sm border-t border-surface-container-low px-space-md py-space-sm">
              <div className="text-caption text-on-surface-variant">
                Hiển thị{' '}
                <span className="font-semibold text-on-surface">
                  {total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1} - {Math.min(page * PAGE_SIZE, total)}
                </span>{' '}
                trên tổng số <span className="font-semibold text-on-surface">{total}</span> nhân sự
              </div>
              <nav aria-label="Phân trang" className="flex items-center gap-2">
                <PageBtn disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Trước
                </PageBtn>
                {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-current={n === page ? 'page' : undefined}
                    onClick={() => setPage(n)}
                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-caption ${
                      n === page ? 'bg-primary-container font-bold text-on-primary shadow-sm' : 'bg-surface-container-lowest text-on-surface hover:bg-surface-container'
                    }`}
                  >
                    {n}
                  </button>
                ))}
                <PageBtn disabled={page >= pages} onClick={() => setPage(page + 1)}>
                  Sau
                </PageBtn>
              </nav>
            </div>
          </div>
        )}
      </div>

      {(dialog?.kind === 'create' || dialog?.kind === 'edit') && (
        <StaffDrawer mode={dialog.kind === 'edit' ? { kind: 'edit', user: dialog.user } : { kind: 'create' }} onClose={() => (setDialog(null), wages.reload())} onSaved={handleSaved} limited={limited} />
      )}
      {dialog?.kind === 'wage' && (
        <WageDialog
          row={dialog.row}
          onClose={() => setDialog(null)}
          onSave={async (body) => {
            try {
              await setStaffWage(dialog.row.id, body)
              setDialog(null)
              setToast(`Đã đặt lương ${dialog.row.fullName ?? 'nhân viên'}: ${fmtVnd(body.hourlyRate)}/giờ, áp dụng từ ${dayMonth(body.effectiveFrom)}.`)
              wages.reload()
              return null
            } catch (err) {
              return genericError(err, 'Lương của quản lý do chủ quán đặt.')
            }
          }}
        />
      )}
      {dialog?.kind === 'lock' && <LockDialog user={dialog.user} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'unlock' && <UnlockDialog user={dialog.user} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'reset' && (
        <ResetPasswordDialog
          user={dialog.user}
          onClose={() => setDialog(null)}
          onDone={(r) => {
            setReload((n) => n + 1)
            setDialog({ kind: 'password', ...r, title: 'Đã cấp mật khẩu tạm mới' })
          }}
        />
      )}
      {dialog?.kind === 'password' && (
        <TempPasswordDialog user={dialog.user} tempPassword={dialog.tempPassword} credentialsSent={dialog.credentialsSent} title={dialog.title} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'sessions' && <SessionsDialog user={dialog.user} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'policy' && <PolicyDialog next={dialog.next} onClose={() => setDialog(null)} onDone={done} />}
    </AdminLayout>
  )
}

// ---------------------------------------------------------------- thành phần con

function Kpi({ label, value, unit, icon, iconCls, valueCls = 'text-on-surface', foot }: { label: string; value: string; unit: string; icon: string; iconCls: string; valueCls?: string; foot: ReactNode }) {
  return (
    <section aria-label={label} className="card-hover flex items-center justify-between rounded-xl bg-surface-container-lowest p-space-md shadow-sm">
      <div className="flex flex-col gap-1">
        <span className="text-body-sm font-medium text-on-surface">{label}</span>
        <div className="flex items-baseline gap-2">
          <span className={`text-kpi-number ${valueCls}`}>{value}</span>
          <span className="text-caption text-on-surface-variant">{unit}</span>
        </div>
        <div className="mt-1 text-caption">{foot}</div>
      </div>
      <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${iconCls}`}>
        <Icon name={icon} size={26} />
      </div>
    </section>
  )
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-caption font-semibold transition-colors ${
        active ? 'bg-primary-container text-on-primary shadow-sm' : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
      }`}
    >
      {children}
    </button>
  )
}

const Count = ({ n, pad = false }: { n?: number; pad?: boolean }) =>
  n === undefined ? null : <span className="text-[11px] opacity-80">({pad ? two(n) : n})</span>

function PageBtn({ disabled, onClick, children }: { disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="h-8 cursor-pointer rounded-lg bg-surface-container-lowest px-3 text-caption text-on-surface hover:bg-surface-container disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  )
}

type RowProps = { u: StaffUser; now: number; showWage: boolean; pay?: PayrollRow; commonOvertime: number | null; onOpen: (d: Dialog) => void }
function StaffRow({ u, now, showWage, pay, commonOvertime, onOpen }: RowProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const locked = u.presence === 'LOCKED'
  const role = ROLE_BADGE[u.template]
  const presence = PRESENCE_BADGE[u.presence]

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => menuRef.current && !menuRef.current.contains(e.target as Node) && setMenuOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const pick = (d: Dialog) => {
    setMenuOpen(false)
    onOpen(d)
  }

  return (
    <tr className={`transition-colors hover:bg-surface-container-low/40 ${u.isSelf ? 'bg-primary-container/5' : ''} ${locked ? 'opacity-80' : ''}`}>
      <td className="px-3 py-3">
        <div className="flex items-center gap-3">
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-body-sm font-semibold shadow-sm ${locked ? 'bg-surface-container-high text-on-surface-variant' : AVATAR_BG[u.template]}`}>
            <Photo id={u.id}>{initials(u.fullName)}</Photo>
          </div>
          <div className="flex min-w-0 flex-col">
            <div className="flex max-w-48 flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="whitespace-nowrap text-body-semibold text-on-surface">{u.fullName}</span>
              {u.isSelf && <span className="rounded-full bg-primary-container px-2 py-0.5 text-[10px] font-bold tracking-wide text-on-primary">BẠN</span>}
              {locked && <span className="rounded-full bg-error-container px-2 py-0.5 text-[10px] font-bold tracking-wide text-on-error-container">KHÓA</span>}
              {u.mustChangePassword && !locked && (
                <span className="rounded-full bg-secondary-container/30 px-2 py-0.5 text-[10px] font-bold tracking-wide whitespace-nowrap text-on-secondary-container">MẬT KHẨU TẠM</span>
              )}
            </div>
            <span className="truncate text-caption text-on-surface-variant">{u.email ?? 'Chưa có email'}</span>
          </div>
        </div>
      </td>
      <td className="px-3 py-3 text-caption font-semibold whitespace-nowrap text-on-surface-variant">{u.employeeCode ? `#${u.employeeCode}` : '—'}</td>
      <td className="px-3 py-3 font-medium whitespace-nowrap text-on-surface">{u.phone ? fmtPhone(u.phone) : '—'}</td>
      <td className="px-3 py-3">
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold whitespace-nowrap ${role.cls}`}>
          <Icon name={role.icon} size={14} />
          {role.label}
        </span>
        {u.position && <span className="mt-1 block text-caption text-on-surface-variant">{u.position}</span>}
        {u.staffType === 'COUNTER' && (
          <span className="mt-1 inline-flex items-center gap-1 rounded-full whitespace-nowrap bg-tertiary-container/15 px-2 py-0.5 text-caption font-medium text-tertiary">
            <Icon name="point_of_sale" size={12} />
            {STAFF_TYPE_LABEL[u.staffType]}
          </span>
        )}
      </td>
      {showWage && (
        <td className="px-3 py-3 whitespace-nowrap">
          {pay ? (
            <div className="flex flex-col items-start gap-1">
              <span className={pay.wage ? 'font-semibold text-on-surface' : 'font-semibold text-error'}>{pay.wage ? `${fmtVnd(pay.wage.hourlyRate)}/giờ` : 'Chưa đặt lương'}</span>
              {pay.wage && (
                <span className="max-w-36 text-caption whitespace-normal text-on-surface-variant">
                  Tăng ca {pay.wage.overtimeRate ? `${fmtVnd(pay.wage.overtimeRate)} (riêng)` : commonOvertime ? `${fmtVnd(commonOvertime)} (chung)` : 'như giờ thường'}
                  {pay.wage.nightShift && ' · khuya'}
                </span>
              )}
              {pay.upcomingWage && (
                <span className="text-caption text-on-surface-variant">
                  Từ {dayMonth(pay.upcomingWage.effectiveFrom)}: {fmtVnd(pay.upcomingWage.hourlyRate)}/giờ
                </span>
              )}
              {pay.canEditWage && (
                <button type="button" aria-label={`Đặt lương ${u.fullName}`} onClick={() => onOpen({ kind: 'wage', row: pay })} className="flex cursor-pointer items-center gap-1 rounded-lg bg-surface-container px-2.5 py-1 text-caption font-semibold text-on-surface hover:bg-surface-container-high">
                  <Icon name="payments" size={14} /> {pay.wage ? 'Đổi lương' : 'Đặt lương'}
                </button>
              )}
            </div>
          ) : (
            <span className="text-on-surface-variant">—</span>
          )}
        </td>
      )}
      <td className="px-3 py-3">
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-caption whitespace-nowrap ${presence.cls}`}>
          <span className={`h-2 w-2 rounded-full ${presence.dot}`} />
          {presence.label}
        </span>
      </td>
      <td className="px-3 py-3">
        <div className="flex max-w-36 flex-col">
          <span className="font-medium text-on-surface">{u.lastLoginAt ? fmtRelative(u.lastLoginAt, now) : 'Chưa đăng nhập'}</span>
          <span className="text-caption text-on-surface-variant">
            {locked
              ? `Bị khóa bởi Boss${u.lockReason ? ` (${u.lockReason})` : ''}`
              : u.lastLogin
                ? [u.lastLogin.ip, u.lastLogin.device && `(${u.lastLogin.device})`].filter(Boolean).join(' ')
                : ''}
          </span>
        </div>
      </td>
      <td className="px-3 py-3 text-right">
        <div className="inline-flex items-center gap-1">
          {locked && !u.isSelf && (
            <button
              type="button"
              onClick={() => onOpen({ kind: 'unlock', user: u })}
              aria-label={`Mở khóa ${u.fullName}`}
              className="cursor-pointer rounded-lg bg-surface-container px-2.5 py-1 text-caption font-semibold whitespace-nowrap text-primary hover:bg-surface-container-high"
            >
              Mở khóa
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpen({ kind: 'edit', user: u })}
            aria-label={`Chỉnh sửa ${u.fullName}`}
            title="Chỉnh sửa hồ sơ"
            className="cursor-pointer rounded-lg p-1.5 text-outline hover:bg-surface-container hover:text-on-surface"
          >
            <Icon name="edit" size={20} />
          </button>
          {u.isSelf ? (
            <span className="group relative">
              <button type="button" disabled aria-label="Không thể khóa chính mình" className="cursor-not-allowed rounded-lg p-1.5 text-outline opacity-40">
                <Icon name="lock" size={20} />
              </button>
              <span role="tooltip" className="absolute right-0 bottom-full z-30 mb-1 hidden w-56 rounded-lg bg-inverse-surface p-2 text-left text-caption text-inverse-on-surface shadow-xl group-hover:block">
                Bạn không thể tự khóa tài khoản của chính mình
              </span>
            </span>
          ) : (
            !locked && (
              <button
                type="button"
                onClick={() => onOpen({ kind: 'lock', user: u })}
                aria-label={`Khóa tài khoản ${u.fullName}`}
                title="Khóa tài khoản này"
                className="cursor-pointer rounded-lg p-1.5 text-outline hover:bg-error-container hover:text-error"
              >
                <Icon name="lock" size={20} />
              </button>
            )
          )}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={`Thao tác khác cho ${u.fullName}`}
              onClick={() => setMenuOpen((v) => !v)}
              className="cursor-pointer rounded-lg p-1.5 text-outline hover:bg-surface-container hover:text-on-surface"
            >
              <Icon name="more_vert" size={20} />
            </button>
            {menuOpen && (
              <div role="menu" className="absolute right-0 z-30 mt-1 w-52 overflow-hidden rounded-xl bg-surface-container-lowest py-1 text-left shadow-xl ring-1 ring-surface-container">
                {!u.isSelf && !locked && (
                  <MenuItem icon="key" onClick={() => pick({ kind: 'reset', user: u })}>
                    Cấp mật khẩu tạm
                  </MenuItem>
                )}
                <MenuItem icon="history" onClick={() => pick({ kind: 'sessions', user: u })}>
                  Nhật ký truy cập
                </MenuItem>
              </div>
            )}
          </div>
        </div>
      </td>
    </tr>
  )
}

function MenuItem({ icon, onClick, children }: { icon: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className="flex w-full cursor-pointer items-center gap-2 px-space-sm py-2 text-body-sm text-on-surface hover:bg-surface-container-low">
      <Icon name={icon} size={18} className="text-outline" />
      {children}
    </button>
  )
}

function PolicyDialog({ next, onClose, onDone }: { next: boolean; onClose: () => void; onDone: (msg: string) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  return (
    <Modal
      title={next ? 'Bật 2FA bắt buộc cho Boss' : 'Tắt 2FA bắt buộc cho Boss'}
      icon="verified_user"
      iconCls="bg-primary-container/10 text-primary-container"
      onClose={onClose}
      onSubmit={async (e) => {
        e.preventDefault()
        if (submitting) return
        setSubmitting(true)
        try {
          await updateSecurityPolicy({ bossTwoFactorRequired: next })
          onDone(next ? 'Đã bật xác thực 2 lớp bắt buộc cho Boss.' : 'Đã tắt xác thực 2 lớp bắt buộc cho Boss.')
        } catch (err) {
          setError(genericError(err))
        } finally {
          setSubmitting(false)
        }
      }}
      footer={
        <>
          <CancelBtn onClose={onClose} />
          <button type="submit" disabled={submitting} className="cursor-pointer rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:opacity-60">
            {submitting ? 'Đang lưu...' : 'Xác nhận'}
          </button>
        </>
      }
    >
      <Banner msg={error} />
      <p className="text-body-sm text-on-surface-variant">
        {next
          ? 'Mọi tài khoản BOSS khi đăng nhập sẽ phải nhập thêm mã 6 số gửi qua email. Nhân viên không bị ảnh hưởng.'
          : 'Tài khoản BOSS sẽ đăng nhập chỉ bằng email và mật khẩu.'}
      </p>
    </Modal>
  )
}
