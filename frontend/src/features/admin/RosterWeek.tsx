import { useState } from 'react'
import { getClockStaff } from '../../api/attendance'
import type { ClockStaff } from '../../api/attendance'
import { ApiError, clearTokens } from '../../api/client'
import { assignRosterStaff, getWeekBoard, publishRosterWeek, setSignupOpen, unassignRosterStaff } from '../../api/roster'
import type { SignupSlot, WeekBoard, WeekShift } from '../../api/roster'
import { Icon } from '../../components/Icon'
import { useLoad } from '../../hooks/useLoad'
import { useSocketEvent } from '../../realtime/useSocketEvent'
import { fmtTime } from '../customer/format'
import { DoubleReview, SwapReview } from '../staff/ShiftSwap'
import { Ring } from '../staff/employeeCharts'
import WeekGrid, { ChangeCountdown } from '../staff/WeekGrid'
import { addDays, dayMonth, fmtDuration, weekdayOf } from '../staff/workFormat'
import AdminLayout from './AdminLayout'
import type { AdminPage } from './AdminLayout'
import { Avatar, Banner, CancelBtn, FilterChips, Modal, Tabs, Who } from './adminUi'
import { genericError } from './adminUiUtils'

// Màn "Xếp lịch tuần" (lịch tuần – Đợt 4, 23/12/2026): chủ quán + quản lý (shift.manage).
// - Mở / khoá đăng ký (29/12/2026): nhân viên chỉ tự đăng ký được khi quản lý mở; xếp người thì lúc nào cũng được.
// - Mặc định tuần này (nhân viên đăng ký), bấm mũi tên để xếp trước tuần sau: quản lý xếp người vào chỗ còn trống, bỏ / đổi người, rồi "Chốt lịch tuần"
//   (báo cho mọi người có ca). Xem / sửa được cả tuần đang làm (thay người nghỉ) tới trước giờ bắt đầu ca.
// - Chia tab (30/12/2026): Lịch tuần (chọn tuần, lọc theo ca, chốt lịch) · Duyệt đổi ca (cả nhường ca) · Duyệt làm 2 ca. Nút mở / khoá đăng ký luôn ở trên cùng.
// - Máy chủ kiểm tra lại mọi luật (còn chỗ, trùng giờ…); màn này chỉ gợi ý trước (vd làm mờ người trùng giờ).

type Props = {
  user: { fullName: string; role: string; avatarUrl?: string | null; store?: { name: string; logoUrl?: string | null } | null; canManageShifts?: boolean }
  onLogout: () => void
  onNavigate: (page: AdminPage) => void
}
type Pick = { shift: WeekShift; slot: SignupSlot; date: string }
type Remove = { shift: WeekShift; person: SignupSlot['taken'][number]; positionName: string; date: string }

type Tab = 'week' | 'swap' | 'double'
const shiftKey = (s: { templateId?: string; name: string }) => s.templateId ?? s.name

const card = 'rounded-2xl bg-surface-container-lowest p-space-lg shadow-sm'
const primaryBtn = 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-primary-container px-4 py-2 text-body-sm font-semibold text-on-primary hover:bg-primary disabled:cursor-not-allowed disabled:opacity-60'
const stepBtn = 'flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg bg-surface-container text-on-surface hover:bg-surface-container-high'
const HOUR = 3_600_000
const endMs = (s: WeekShift) => (s.endAt ? Date.parse(s.endAt) : Date.parse(s.startAt) + 8 * HOUR) // tới hết khách: coi như 8 tiếng
const shiftTime = (s: WeekShift) => `${fmtTime(s.startAt)} – ${s.untilClose ? 'hết khách' : s.endAt ? fmtTime(s.endAt) : ''}`
const STATUS_TEXT: Record<WeekBoard['signupStatus'], string> = {
  NOT_OPEN: 'Chưa mở đăng ký',
  OPEN: 'Đang mở đăng ký',
  CLOSED: 'Đã khoá đăng ký',
  PAST: 'Tuần đã qua',
  UPCOMING: 'Chưa tới tuần này',
}

export default function RosterWeek({ user, onLogout, onNavigate }: Props) {
  const [week, setWeek] = useState<string | undefined>(undefined) // undefined = tuần này (máy chủ quyết định)
  const board = useLoad(`rosterWeek-${week ?? 'now'}`, (s) => getWeekBoard(week, s), onLogout)
  const staff = useLoad('clockStaff', getClockStaff, onLogout)
  const [fresh, setFresh] = useState<WeekBoard | null>(null)
  const data = fresh && fresh.weekStart === (week ?? board.data?.weekStart) ? fresh : board.data
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null)
  const [pick, setPick] = useState<Pick | null>(null)
  const [remove, setRemove] = useState<Remove | null>(null)
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<Tab>('week')
  const [only, setOnly] = useState<string | null>(null) // chỉ xem 1 ca, null = mọi ca
  const [swaps, setSwaps] = useState<number | null>(null) // số đơn chờ duyệt, null = chưa tải xong
  const [doubles, setDoubles] = useState<number | null>(null)
  useSocketEvent('roster:changed', () => {
    setFresh(null)
    board.reload()
  })

  async function run(fn: () => Promise<WeekBoard>, ok: (b: WeekBoard) => string, onDouble?: () => void) {
    setBusy(true)
    setMsg(null)
    try {
      const b = await fn()
      setFresh(b)
      setMsg({ text: ok(b) })
      return true
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') {
        clearTokens()
        onLogout()
        return false
      }
      if (onDouble && err instanceof ApiError && err.details[0]?.reason === 'DOUBLE_SHIFT') onDouble()
      else setMsg({ text: genericError(err), bad: true })
      setFresh(null)
      board.reload()
      return false
    } finally {
      setBusy(false)
    }
  }
  const go = (n: number) => {
    if (!data) return
    setFresh(null)
    setMsg(null)
    setWeek(addDays(data.weekStart, n * 7))
  }

  const canSetSignup = !!data?.canSetSignup
  const signupOpen = data?.signupStatus === 'OPEN'
  const label = (s: WeekShift, date: string) => `${s.name} ${weekdayOf(date).toLowerCase()} ${dayMonth(date)}`
  const refresh = () => {
    setFresh(null)
    board.reload()
  }
  // Các ca trong tuần để lọc, xếp theo giờ bắt đầu; ca đang lọc không có trong tuần này thì hiện hết
  const kinds = [...new Map((data?.days ?? []).flatMap((d) => d.shifts).sort((a, b) => fmtTime(a.startAt).localeCompare(fmtTime(b.startAt))).map((s) => [shiftKey(s), s.name] as const))]
  const shown = kinds.some(([k]) => k === only) ? only : null
  const days = (data?.days ?? []).map((d) => ({ ...d, shifts: shown ? d.shifts.filter((s) => shiftKey(s) === shown) : d.shifts }))
  const missingOf = (key: string) => (data?.days ?? []).flatMap((d) => d.shifts).filter((s) => shiftKey(s) === key && !s.started).reduce((n, s) => n + s.slots.reduce((m, sl) => m + sl.left, 0), 0)
  return (
    <AdminLayout page="rosterWeek" title="Xếp lịch tuần" note="Mở đăng ký, xếp người vào chỗ trống rồi chốt lịch" user={user} onNavigate={onNavigate} onLogout={onLogout}>
      <div className="flex w-full flex-col gap-space-md pb-space-xl">
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
          <Tabs
            label="Xếp lịch tuần"
            value={tab}
            items={[
              { key: 'week', text: 'Lịch tuần' },
              { key: 'swap', text: 'Duyệt đổi ca', count: swaps ?? 0 },
              { key: 'double', text: 'Duyệt làm 2 ca', count: doubles ?? 0 },
            ]}
            onChange={(key) => {
              setTab(key)
              setMsg(null)
            }}
          />
          <div className="flex flex-wrap items-center gap-space-sm">
            {data && canSetSignup && (
              <div role="group" aria-label="Đăng ký lịch của nhân viên" className="flex flex-wrap items-center gap-space-sm">
                <span className={`rounded-full px-3 py-1 text-caption font-semibold ${signupOpen ? 'bg-[#1d3a2b] text-emerald-300' : 'bg-[#2b2420] text-on-surface'}`}>{`Tuần ${dayMonth(data.weekStart)} – ${dayMonth(data.weekEnd)}: ${STATUS_TEXT[data.signupStatus].toLowerCase()}`}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(() => setSignupOpen(data.weekStart, !signupOpen), (b) => (signupOpen ? `Đã khoá đăng ký tuần ${dayMonth(b.weekStart)} – ${dayMonth(b.weekEnd)}. Ca đã đăng ký giữ nguyên.` : `Đã mở đăng ký tuần ${dayMonth(b.weekStart)} – ${dayMonth(b.weekEnd)} và báo cho nhân viên.`))}
                  className={signupOpen ? 'flex cursor-pointer items-center justify-center gap-space-xs rounded-lg bg-surface-container-high px-4 py-2 text-body-sm font-semibold text-on-surface disabled:opacity-60' : primaryBtn}
                >
                  <Icon name={signupOpen ? 'lock' : 'lock_open'} size={18} /> {signupOpen ? 'Khoá đăng ký' : 'Mở đăng ký'}
                </button>
              </div>
            )}
            <button type="button" onClick={() => onNavigate('rosterSetup')} className="flex cursor-pointer items-center gap-space-xs rounded-lg bg-surface-container px-4 py-2 text-body-sm font-semibold text-on-surface hover:bg-surface-container-high">
              <Icon name="tune" size={18} /> Thiết lập ca
            </button>
          </div>
        </div>
        <Banner msg={board.error} />
        {msg && (
          <p role={msg.bad ? 'alert' : 'status'} className={`rounded-xl px-space-md py-2 text-body-sm ${msg.bad ? 'bg-error-container/60 text-on-error-container' : 'bg-emerald-500/15 text-on-surface'}`}>
            {msg.text}
          </p>
        )}
        {!data && !board.error && tab === 'week' && (
          <p role="status" className="text-body-sm text-on-surface-variant">
            Đang tải…
          </p>
        )}

        {/* Luôn giữ trong trang (chỉ ẩn) để đếm số đơn chờ trên tab */}
        <div hidden={tab !== 'swap'} className="space-y-space-md">
          <SwapReview onLogout={onLogout} onPending={setSwaps} onChanged={refresh} />
          {swaps === 0 && <p className={`${card} text-center text-body-sm text-on-surface-variant`}>Không có đơn đổi ca hay nhường ca nào chờ duyệt.</p>}
        </div>
        <div hidden={tab !== 'double'} className="space-y-space-md">
          <DoubleReview onLogout={onLogout} onPending={setDoubles} onChanged={refresh} />
          {doubles === 0 && <p className={`${card} text-center text-body-sm text-on-surface-variant`}>Không có ai xin làm 2 ca trong ngày.</p>}
        </div>

        {tab === 'week' && data && (
          <>
            <section aria-label="Tổng hợp tuần" className="flex flex-wrap items-center gap-space-md rounded-2xl bg-surface-container-lowest p-space-md shadow-sm">
              <div className="flex items-center gap-space-sm">
                <button type="button" aria-label="Tuần trước" onClick={() => go(-1)} className={stepBtn}>
                  <Icon name="chevron_left" size={20} />
                </button>
                <p className="min-w-32 text-center text-body-lg font-bold text-on-surface">
                  {dayMonth(data.weekStart)} – {dayMonth(data.weekEnd)}
                </p>
                <button type="button" aria-label="Tuần sau" onClick={() => go(1)} className={stepBtn}>
                  <Icon name="chevron_right" size={20} />
                </button>
              </div>
              {data.summary.slots > 0 && (
                <Ring value={data.summary.filled / data.summary.slots} className="h-14 w-14">
                  <span className="text-caption font-bold">{Math.round((data.summary.filled / data.summary.slots) * 100)}%</span>
                </Ring>
              )}
              <div className="min-w-40 flex-1">
                <p className={`text-body-sm font-bold ${data.summary.missing ? 'text-error' : 'text-on-surface'}`}>
                  {data.summary.slots === 0 ? 'Tuần này chưa có ca nào' : data.summary.missing ? `Còn ${data.summary.missing} chỗ trống` : 'Đã đủ người mọi ca'}
                </p>
                <p className="text-caption text-on-surface-variant">
                  {data.summary.filled}/{data.summary.slots} chỗ đã có người
                  {data.published && ` · Đã chốt lúc ${fmtTime(data.published.at)} ${dayMonth(data.published.at.slice(0, 10))}`}
                  {data.published?.by && <> bởi <Who id={data.published.byId} name={data.published.by} size={16} /></>}
                </p>
              </div>
              {data.signupStatus !== 'PAST' && data.summary.slots > 0 && (
                <button type="button" disabled={busy} onClick={() => setConfirmPublish(true)} className={primaryBtn}>
                  <Icon name="send" size={18} /> {data.published ? 'Chốt lại và báo cập nhật' : 'Chốt lịch tuần'}
                </button>
              )}
            </section>

            {kinds.length > 1 && (
              <FilterChips<string | null>
                label="Lọc theo ca"
                value={shown}
                onChange={setOnly}
                items={[{ key: null, text: 'Tất cả' }, ...kinds.map(([key, text]) => ({ key, text, note: missingOf(key) ? `thiếu ${missingOf(key)}` : null }))]}
              />
            )}

            {data.summary.slots === 0 && (
              <p className={`${card} text-center text-body-sm text-on-surface-variant`}>
                {!data.planned
                  ? 'Tuần này không có lịch tạo từ ca mẫu.'
                  : 'Chưa có ô nào để đăng ký: vào Thiết lập ca, thêm vị trí rồi nhập số người cần cho từng ca.'}
              </p>
            )}

            {(data.summary.slots > 0 || data.planned) && (
              <WeekGrid
                compact
                label="Bảng lịch tuần"
                days={days}
                baseRows={data.summary.slots === 0 ? data.templates : undefined}
                pickLabel="Xếp người vào"
                canPick={(s) => !s.started && !busy}
                onPick={(shift, slot, date) => setPick({ shift, slot, date })}
                personFooter={(t, s, sl, date) => (
                  <span className="flex items-end justify-between gap-1 text-caption text-on-surface-variant">
                    <span>
                      {t.source === 'MANAGER' ? 'Quản lý xếp' : 'Tự đăng ký'}
                      <ChangeCountdown until={t.changeUntil}>{(left) => <span className="block font-semibold text-on-surface">Còn đổi được {left}</span>}</ChangeCountdown>
                    </span>
                    {!s.started && (
                      <button
                        type="button"
                        aria-label={`Bỏ ${t.fullName ?? 'nhân viên'} khỏi ${label(s, date)}`}
                        onClick={() => setRemove({ shift: s, person: t, positionName: sl.positionName, date })}
                        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-surface-container-high hover:text-error"
                      >
                        <Icon name="close" size={16} />
                      </button>
                    )}
                  </span>
                )}
              />
            )}
          </>
        )}
      </div>

      {pick && data && (
        <PickStaff
          pick={pick}
          board={data}
          staff={(staff.data ?? []).filter((u) => !u.isManager)} // quản lý không có lịch
          loading={!staff.data && !staff.error}
          busy={busy}
          onClose={() => setPick(null)}
          onPick={async (u, allowDouble, onDouble) => {
            const ok = await run(() => assignRosterStaff(pick.shift.id, u.id, pick.slot.positionId, allowDouble), () => `Đã xếp ${u.fullName ?? 'nhân viên'} vào ${pick.slot.positionName} – ${label(pick.shift, pick.date)}.`, onDouble)
            if (ok) setPick(null)
          }}
        />
      )}
      {remove && (
        <Modal
          title="Bỏ người khỏi ca?"
          people={[remove.person]}
          icon="person_remove"
          iconCls="bg-error-container text-on-error-container"
          onClose={() => setRemove(null)}
          onSubmit={(e) => {
            e.preventDefault()
            const r = remove
            setRemove(null)
            void run(() => unassignRosterStaff(r.shift.id, r.person.id), () => `Đã bỏ ${r.person.fullName ?? 'nhân viên'} khỏi ${label(r.shift, r.date)}.`)
          }}
          footer={
            <>
              <CancelBtn onClose={() => setRemove(null)} label="Giữ lại" />
              <button type="submit" className="cursor-pointer rounded-lg bg-error px-4 py-2 text-body-sm font-semibold text-on-error">
                Bỏ khỏi ca
              </button>
            </>
          }
        >
          <p className="text-body-sm text-on-surface">
            Bỏ {remove.person.fullName ?? 'nhân viên'} khỏi {remove.positionName} – {label(remove.shift, remove.date)} ({shiftTime(remove.shift)})? Người này sẽ nhận thông báo.
          </p>
        </Modal>
      )}
      {confirmPublish && data && (
        <Modal
          title={data.published ? 'Chốt lại lịch tuần?' : 'Chốt lịch tuần?'}
          icon="send"
          iconCls="bg-primary-container text-on-primary"
          onClose={() => setConfirmPublish(false)}
          onSubmit={(e) => {
            e.preventDefault()
            setConfirmPublish(false)
            void run(() => publishRosterWeek(data.weekStart), (b) => `Đã chốt lịch tuần ${dayMonth(b.weekStart)} – ${dayMonth(b.weekEnd)}, đã báo cho ${b.notified ?? 0} nhân viên.`)
          }}
          footer={
            <>
              <CancelBtn onClose={() => setConfirmPublish(false)} />
              <button type="submit" className={primaryBtn}>
                Chốt và báo cho nhân viên
              </button>
            </>
          }
        >
          {data.summary.missing > 0 && (
            <p role="note" className="rounded-xl bg-error-container/60 px-space-md py-2 text-body-sm text-on-error-container">
              Còn {data.summary.missing} chỗ trống chưa có người. Vẫn chốt được, xếp thêm sau thì người được xếp sẽ nhận thông báo.
            </p>
          )}
          <p className="text-body-sm text-on-surface">
            Mỗi nhân viên có ca trong tuần {dayMonth(data.weekStart)} – {dayMonth(data.weekEnd)} sẽ nhận thông báo kèm lịch của mình. Lịch vẫn sửa được sau khi chốt. Từ lúc chốt, nhân viên chỉ được xin đổi hoặc nhường 2 ca mỗi tuần và phải được duyệt.
          </p>
        </Modal>
      )}
    </AdminLayout>
  )
}

/** Trùng giờ. Cùng ngày mà ca sau chỉ gối tối đa 3 giờ lên cuối ca trước (vd Tối 16–23 + Khuya 22) thì làm nối được (giống clashes ở máy chủ). */
function clashes(a: WeekShift, b: WeekShift, sameDay: boolean) {
  const [x, y] = Date.parse(a.startAt) <= Date.parse(b.startAt) ? [a, b] : [b, a]
  const from = Date.parse(y.startAt)
  const over = Math.min(endMs(x), endMs(y)) - from
  return over > 0 && !(sameDay && !!x.endAt && from > Date.parse(x.startAt) && endMs(y) > endMs(x) && over <= 3 * 3_600_000)
}

function PickStaff({ pick, board, staff, loading, busy, onClose, onPick }: { pick: Pick; board: WeekBoard; staff: ClockStaff[]; loading: boolean; busy: boolean; onClose: () => void; onPick: (u: ClockStaff, allowDouble: boolean, onDouble: () => void) => void }) {
  const [confirmId, setConfirmId] = useState<string | null>(null) // người đã có ca trong ngày: bấm lần 2 mới xếp
  // Ca của từng người trong tuần (để gợi ý trùng giờ, số ca)
  const all = board.days.flatMap((d) => d.shifts.map((s) => ({ s, date: d.date })))
  const shiftsOf = (id: string) => all.filter(({ s }) => s.slots.some((sl) => sl.taken.some((t) => t.id === id)))
  const target = pick.shift
  const rows = staff
    .filter((u) => !target.slots.some((sl) => sl.taken.some((t) => t.id === u.id)))
    .map((u) => {
      const mine = shiftsOf(u.id)
      const clash = mine.find(({ s, date }) => clashes(s, target, date === pick.date))
      const minutes = mine.filter(({ s }) => s.endAt).reduce((m, { s }) => m + Math.round((endMs(s) - Date.parse(s.startAt)) / 60000), 0)
      const same = mine.find((x) => x.date === pick.date)
      return { u, count: mine.length, minutes, clash, same }
    })
    .sort((a, b) => Number(!!a.clash) - Number(!!b.clash) || Number(!!a.same) - Number(!!b.same) || a.count - b.count)
  return (
    <Modal
      title="Xếp người vào ca"
      subtitle={`${pick.slot.positionName} – ${target.name} ${weekdayOf(pick.date).toLowerCase()} ${dayMonth(pick.date)} (${shiftTime(target)})`}
      icon="person_add"
      iconCls="bg-primary-container text-on-primary"
      onClose={onClose}
      onSubmit={(e) => e.preventDefault()}
      footer={<CancelBtn onClose={onClose} label="Đóng" />}
    >
      {loading && <p className="text-body-sm text-on-surface-variant">Đang tải nhân viên…</p>}
      {!loading && rows.length === 0 && <p className="text-body-sm text-on-surface-variant">Không còn nhân viên nào để xếp.</p>}
      <ul aria-label="Chọn nhân viên" className="max-h-80 divide-y divide-surface-container overflow-y-auto">
        {rows.map(({ u, count, minutes, clash, same }) => (
          <li key={u.id} className="flex items-center justify-between gap-space-sm py-space-xs">
            <Avatar id={u.id} name={u.fullName} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-body-sm font-semibold text-on-surface">{u.fullName ?? 'Nhân viên'}</p>
              <p className="text-caption text-on-surface-variant">
                {clash ? `Trùng giờ: ${clash.s.name} ${weekdayOf(clash.date).toLowerCase()}` : confirmId === u.id ? 'Đã có ca trong ngày này, ca sau tính mức tăng ca. Bấm "Xếp ca thứ 2" nếu vẫn muốn xếp.' : same ? `Đã có ${same.s.name} trong ngày này` : count ? `Đã có ${count} ca tuần này${minutes ? ` · ${fmtDuration(minutes)}` : ''}` : 'Chưa có ca tuần này'}
              </p>
            </div>
            <button type="button" disabled={busy || !!clash}
              onClick={() => (same && confirmId !== u.id ? setConfirmId(u.id) : onPick(u, confirmId === u.id, () => setConfirmId(u.id)))}
              aria-label={`${confirmId === u.id ? 'Xếp ca thứ 2 cho' : 'Chọn'} ${u.fullName ?? 'nhân viên'}`}
              className={`shrink-0 ${primaryBtn}`}
            >
              {confirmId === u.id ? 'Xếp ca thứ 2' : 'Chọn'}
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  )
}