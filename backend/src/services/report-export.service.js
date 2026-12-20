import ExcelJS from 'exceljs';
import { AuditLog } from '../models/AuditLog.js';
import { ReportExport } from '../models/ReportExport.js';
import { Setting } from '../models/Setting.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { sendMail } from '../utils/mailer.js';
import { createDraft } from './campaign-admin.service.js';
import { storeSettingKey } from '../utils/tenant.js';
import { churnList, customerReport, pointsReport, revenueReport } from './report-center.service.js';

// UC-59 xuất báo cáo M31 (.xlsx / .csv, chọn phạm vi) + lập lịch gửi email tự động + UC-40 chiến dịch kích cầu churn.
// - File chỉ chứa phạm vi đã chọn; số liệu lấy từ cùng hàm tính với màn hình (khớp màn).
// - Dữ liệu cá nhân (TC-M31-14): danh sách churn chỉ có mã KH, tên, hạng, SĐT đã che; không có email / địa chỉ.
// - Xuất chạy nền: tạo lượt xuất (PROCESSING) → cập nhật progress theo từng phạm vi → DONE (tải về) (TC-M31-09).

const VN = 7 * 60 * 60 * 1000;
const SCHEDULE_KEY = 'reportSchedule';
const AREA_LABEL = { POCKET: 'Khu Pocket', CARAM: 'Khu Carom', LOUNGE: 'Lounge & Bar' };
const GROUP_LABEL = { TABLE: 'Giờ chơi bàn', FNB: 'F&B (đồ uống, đồ ăn)', OTHER: 'Bán lẻ & dịch vụ khác' };
const vnStr = (iso) => (iso ? new Date(new Date(iso).getTime() + VN).toISOString().slice(0, 16).replace('T', ' ') : '');

// Mỗi phạm vi → một bảng { title, head, rows }
async function buildSection(scope, filters, viewer, now) {
  const q = { granularity: 'day', ...filters };
  if (scope === 'REVENUE') {
    const r = await revenueReport(q, now);
    return {
      title: 'Doanh thu',
      head: ['Chỉ tiêu', 'Giá trị (VND)'],
      rows: [
        ['Kỳ báo cáo', `${r.range.from} → ${r.range.to}`],
        ['Doanh thu gộp', r.kpis.grossRevenue],
        ['Chiết khấu / voucher', r.kpis.discountTotal],
        ['Hoàn tiền', r.kpis.refundTotal],
        ['Tổng doanh thu thực nhận', r.kpis.netRevenue],
        ...Object.entries(r.kpis.byGroup).map(([g, v]) => [`– ${GROUP_LABEL[g]}`, v]),
        ['Số hóa đơn', r.kpis.invoiceCount],
        ['Giá trị đơn trung bình', r.kpis.averageOrderValue],
        ...r.areas.map((a) => [`Khu vực: ${AREA_LABEL[a.area] ?? 'Chưa gán khu'}`, a.revenue]),
        ...r.chart.buckets.map((b) => [`Ngày ${b.start}`, b.net]),
      ],
    };
  }
  if (scope === 'SHIFTS') {
    const r = await revenueReport(q, now);
    const row = (x, label) => [label ?? `${x.shiftDate ?? ''} ${x.name}`.trim(), x.staffNames?.join(', ') ?? '', x.invoiceCount, x.tableRevenue, x.fnbRevenue, -x.discount, -x.refund, x.netRevenue];
    return {
      title: 'Đối soát theo ca',
      head: ['Ngày & ca', 'Thu ngân', 'Số hóa đơn', 'Tiền bàn', 'F&B & khác', 'Chiết khấu voucher (-)', 'Hoàn tiền (-)', 'Thực thu'],
      rows: [...r.shifts.rows.map((x) => row(x)), row(r.shifts.total, 'TỔNG CỘNG')],
    };
  }
  if (scope === 'CUSTOMERS') {
    const r = await customerReport(q, viewer, now);
    return {
      title: 'Khách mới & quay lại',
      head: ['Ngày', 'Khách mới', 'Khách quay lại'],
      rows: [
        ['Tổng khách có hóa đơn', r.kpis.activeCustomers, ''],
        ['Khách mới / quay lại (kỳ)', r.kpis.newCustomers, r.kpis.returningCustomers],
        ['Tỷ lệ quay lại (%)', r.kpis.retentionRate ?? '', ''],
        ['Đăng ký mới', r.kpis.newRegistrations, ''],
        ...r.chart.map((b) => [b.start, b.newCustomers, b.returningCustomers]),
      ],
    };
  }
  if (scope === 'CHURN') {
    const r = await churnList({ limit: 0 }, null, now); // luôn che SĐT trong file
    return {
      title: 'Khách lâu không ghé',
      head: ['Mã KH', 'Họ tên', 'Hạng', 'SĐT (đã che)', 'Tổng chi tiêu', 'Lần ghé gần nhất', 'Số ngày không ghé'],
      rows: r.items.map((c) => [c.customerCode, c.fullName, c.customerTier, c.phone, c.totalSpent, vnStr(c.lastVisitAt), c.daysSinceVisit]),
    };
  }
  if (scope === 'POINTS') {
    const r = await pointsReport(q, now);
    return {
      title: 'Điểm thưởng',
      head: ['Chỉ tiêu', 'Giá trị'],
      rows: [
        ['Điểm đang lưu hành', r.points.outstanding],
        ['Giá trị 1 điểm (VND)', r.points.pointValue],
        ['Công nợ dự phòng tích điểm (VND)', r.points.liability],
        ['Điểm phát hành trong kỳ', r.points.issued],
        ['Điểm đã tiêu trong kỳ', r.points.spent],
        ['Lượt đổi quà trong kỳ', r.redemptionTotal],
        ...r.topRewards.map((t) => [`Top ${t.rank}: ${t.name}`, t.count]),
      ],
    };
  }
  const r = await pointsReport(q, now);
  return {
    title: 'Hiệu quả voucher',
    head: ['Chiến dịch', 'Đã phát', 'Đã dùng', 'Tỷ lệ dùng (%)'],
    rows: [['TỔNG KỲ', r.vouchers.issued, r.vouchers.redeemed, r.vouchers.burnRate ?? ''], ...r.campaigns.map((c) => [`${c.code ?? ''} ${c.name}`.trim(), c.issued, c.redeemed, c.burnRate ?? ''])],
  };
}

const csvEsc = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function render(format, sections) {
  if (format === 'csv') {
    const parts = sections.map((s) => [`# ${s.title}`, s.head.map(csvEsc).join(','), ...s.rows.map((r) => r.map(csvEsc).join(','))].join('\n'));
    return { buffer: Buffer.from(`﻿${parts.join('\n\n')}\n`, 'utf8'), contentType: 'text/csv; charset=utf-8', ext: 'csv' };
  }
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Điểm Hẹn CRM';
  for (const s of sections) {
    const ws = wb.addWorksheet(s.title.slice(0, 31));
    ws.addRow(s.head).font = { bold: true };
    for (const r of s.rows) ws.addRow(r);
    ws.columns.forEach((c) => {
      c.width = 22;
      c.numFmt = '#,##0';
    });
  }
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
}

/** Tạo file đồng bộ (dùng cho lập lịch gửi và job nền). onProgress(phần trăm, số dòng). */
export async function buildReportFile({ format, scopes, filters }, viewer, now = new Date(), onProgress = async () => {}) {
  const sections = [];
  let rows = 0;
  for (const [i, scope] of scopes.entries()) {
    const s = await buildSection(scope, filters, viewer, now);
    sections.push(s);
    rows += s.rows.length;
    await onProgress(Math.round(((i + 1) / (scopes.length + 1)) * 100), rows);
  }
  const file = await render(format, sections);
  const stamp = new Date(now.getTime() + VN).toISOString().slice(0, 16).replace(/[:T]/g, '-');
  return { ...file, rowCount: rows, filename: `bao-cao-diem-hen-${stamp}.${file.ext}` };
}

/** TC-M31-08/09: tạo lượt xuất chạy nền, trả ngay trạng thái PROCESSING. */
export async function startExport(input, actor, { inline = false } = {}) {
  const job = await ReportExport.create({ ...input, createdBy: actor.id, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) });
  await AuditLog.create({ actorId: actor.id, action: 'REPORT_EXPORT', entityType: 'ReportExport', entityId: job._id, after: { format: input.format, scopes: input.scopes, filters: input.filters } });
  const run = async () => {
    try {
      const file = await buildReportFile(input, actor, new Date(), (progress, rowCount) => ReportExport.updateOne({ _id: job._id }, { $set: { progress: Math.min(progress, 99), rowCount } }));
      await ReportExport.updateOne({ _id: job._id }, { $set: { status: 'DONE', progress: 100, rowCount: file.rowCount, filename: file.filename, contentType: file.contentType, data: file.buffer } });
    } catch (err) {
      await ReportExport.updateOne({ _id: job._id }, { $set: { status: 'FAILED', error: String(err?.message ?? err).slice(0, 300) } });
    }
  };
  if (inline) await run();
  else setImmediate(run);
  return toExportDTO(await ReportExport.findById(job._id));
}

export function toExportDTO(j) {
  return { id: j._id.toString(), status: j.status, progress: j.progress, rowCount: j.rowCount, format: j.format, scopes: j.scopes, filename: j.filename, error: j.error, createdAt: j.createdAt.toISOString() };
}

async function findOwned(id, actor) {
  const j = await ReportExport.findOne({ _id: id, createdBy: actor.id });
  if (!j) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt xuất báo cáo');
  return j;
}
export async function getExport(id, actor) {
  return toExportDTO(await findOwned(id, actor));
}
export async function downloadExport(id, actor) {
  const j = await ReportExport.findOne({ _id: id, createdBy: actor.id }).select('+data');
  if (!j) throw new AppError('NOT_FOUND', 'Không tìm thấy lượt xuất báo cáo');
  if (j.status !== 'DONE') throw new AppError('INVALID_STATE', 'File báo cáo chưa sẵn sàng', [{ field: 'status', reason: j.status }]);
  return { filename: j.filename, contentType: j.contentType, buffer: j.data };
}

// ---------------- Lập lịch gửi tự động (UC-59, TC-M31-11) ----------------

const DEFAULT_SCHEDULE = { enabled: false, time: '23:00', frequency: 'DAILY', recipients: [], format: 'xlsx', scopes: ['REVENUE', 'SHIFTS'], lastSentKey: null };

export async function getSchedule(actor) {
  const s = await Setting.findById(storeSettingKey(SCHEDULE_KEY));
  const value = { ...DEFAULT_SCHEDULE, ...(s?.value ?? {}) };
  if (!value.recipients.length && actor) {
    const u = await User.findById(actor.id, { email: 1 });
    if (u?.email) value.recipients = [u.email];
  }
  const { lastSentKey, ...rest } = value;
  return { ...rest, lastSentAt: lastSentKey ? (s?.value?.lastSentAt ?? null) : null };
}

export async function updateSchedule(input, actor) {
  const s = await Setting.findById(storeSettingKey(SCHEDULE_KEY));
  const value = { ...DEFAULT_SCHEDULE, ...(s?.value ?? {}), ...input };
  await Setting.findOneAndUpdate({ _id: storeSettingKey(SCHEDULE_KEY) }, { $set: { value, updatedBy: actor.id } }, { upsert: true });
  await AuditLog.create({ actorId: actor.id, action: 'REPORT_SCHEDULE_UPDATE', entityType: 'Setting', entityId: actor.id, before: s?.value ?? null, after: { ...input, recipients: `${input.recipients.length} địa chỉ` } });
  return getSchedule(actor);
}

// Kỳ báo cáo của lần gửi: DAILY = hôm nay; WEEKLY (thứ Hai) = 7 ngày trước; MONTHLY (ngày 1) = tháng trước
function periodFor(freq, vnToday) {
  const d = new Date(`${vnToday}T00:00:00Z`);
  const key = (t) => new Date(t).toISOString().slice(0, 10);
  if (freq === 'WEEKLY') return { from: key(d.getTime() - 7 * 86_400_000), to: key(d.getTime() - 86_400_000) };
  if (freq === 'MONTHLY') {
    const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
    return { from: key(first), to: key(last) };
  }
  return { from: vnToday, to: vnToday };
}

/** Một nhịp lập lịch (mỗi phút): tới giờ hẹn và kỳ này chưa gửi → tạo file và gửi Gmail kèm file. */
export async function tickReportSchedule(now = new Date()) {
  const s = await Setting.findById(storeSettingKey(SCHEDULE_KEY));
  const cfg = { ...DEFAULT_SCHEDULE, ...(s?.value ?? {}) };
  if (!cfg.enabled || !cfg.recipients.length) return null;
  const vn = new Date(now.getTime() + VN);
  const today = vn.toISOString().slice(0, 10);
  const hm = vn.toISOString().slice(11, 16);
  if (hm < cfg.time) return null;
  if (cfg.frequency === 'WEEKLY' && vn.getUTCDay() !== 1) return null;
  if (cfg.frequency === 'MONTHLY' && vn.getUTCDate() !== 1) return null;
  if (cfg.lastSentKey === today) return null;
  // Đánh dấu trước để không gửi trùng nếu nhịp sau chạy chồng
  const claimed = await Setting.findOneAndUpdate({ _id: storeSettingKey(SCHEDULE_KEY), 'value.lastSentKey': { $ne: today } }, { $set: { 'value.lastSentKey': today, 'value.lastSentAt': now.toISOString() } }, { returnDocument: 'after' });
  if (!claimed) return null;
  const filters = periodFor(cfg.frequency, today);
  const file = await buildReportFile({ format: cfg.format, scopes: cfg.scopes, filters }, null, now);
  await sendMail({
    to: cfg.recipients.join(','),
    subject: `Báo cáo Điểm Hẹn ${filters.from === filters.to ? filters.from : `${filters.from} → ${filters.to}`}`,
    text: `Báo cáo tự động (${file.rowCount} dòng) đính kèm. Kỳ: ${filters.from} → ${filters.to}.`,
    attachments: [{ filename: file.filename, content: file.buffer, contentType: file.contentType }],
  });
  return { sentTo: cfg.recipients, filename: file.filename, filters };
}

// ---------------- Kích cầu churn (UC-40, TC-M31-12) ----------------

/** Tạo bản nháp chiến dịch với đối tượng = toàn bộ danh sách churn; mở bằng wizard M27. */
export async function createChurnCampaignDraft(actor, requestId, now = new Date()) {
  const churn = await churnList({ limit: 0 }, null, now);
  if (!churn.total) throw new AppError('INVALID_STATE', 'Không có khách nào lâu không ghé', [{ field: 'churn', reason: 'EMPTY' }]);
  const draft = await createDraft(
    {
      name: `Kích cầu khách lâu không ghé (${churn.total} khách)`,
      description: `Ưu đãi dành riêng cho ${churn.total} hội viên đã hơn 30 ngày chưa ghé câu lạc bộ.`,
      audience: 'CUSTOMER_LIST',
      targetCustomerIds: churn.customerIds,
    },
    { actor, requestId },
    now,
  );
  return draft;
}
