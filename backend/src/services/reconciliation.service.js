import { AuditLog } from '../models/AuditLog.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { PointAdjustmentRequest } from '../models/PointAdjustmentRequest.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { ReconciliationReport } from '../models/ReconciliationReport.js';
import { RewardRedemption } from '../models/RewardRedemption.js';
import { Setting } from '../models/Setting.js';
import { AppError } from '../utils/AppError.js';
import { storeSettingKey } from '../utils/tenant.js';
import { maskPhone } from '../utils/phone.js';

// Màn M22 "Đối soát sổ cái điểm" (UC-32, quyền point.reconcile).
// 1. Với từng khách: so sánh số dư ví (pointBalance) với tổng points trong sổ cái → Chênh lệch = Ví − Tổng sổ cái.
// 2. Voucher đổi điểm / lượt đổi quà không có giao dịch trừ điểm tương ứng (missingDebits, chỉ thông tin).
//    (Hóa đơn PAID chưa có EARN: làm khi có module hóa đơn.)
// 3. Lưu kết quả vào reconciliationReports. Không tự sửa số dư: Boss tạo đề xuất điều chỉnh (source RECONCILIATION)
//    → duyệt ở M23 → ghi dòng ADJUSTMENT bổ sung sổ cái cho khớp ví.

const SCHEDULE_KEY = 'reconciliationSchedule';
const DEFAULT_SCHEDULE = { enabled: true, time: '02:00' };
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isoOrNull = (d) => (d ? d.toISOString() : null);

async function computeMismatches() {
  const [customers, ledger, totalTransactions] = await Promise.all([
    Customer.find({ status: { $in: ['ACTIVE', 'LOCKED', 'MERGED'] } }, { customerCode: 1, fullName: 1, phone: 1, pointBalance: 1 }),
    PointTransaction.aggregate([
      { $sort: { createdAt: 1, _id: 1 } },
      { $group: { _id: '$customerId', sum: { $sum: '$points' }, count: { $sum: 1 }, last: { $last: '$balanceAfter' } } },
    ]),
    PointTransaction.estimatedDocumentCount(),
  ]);
  const byCustomer = new Map(ledger.map((r) => [r._id.toString(), r]));
  const mismatches = [];
  for (const c of customers) {
    const l = byCustomer.get(c._id.toString());
    const ledgerBalance = l?.sum ?? 0;
    const diff = c.pointBalance - ledgerBalance;
    if (diff !== 0) {
      mismatches.push({
        customerId: c._id,
        customerCode: c.customerCode,
        fullName: c.fullName,
        phone: c.phone,
        walletBalance: c.pointBalance,
        ledgerBalance,
        diff,
        lastBalanceAfter: l?.last ?? null,
        transactionCount: l?.count ?? 0,
      });
    }
  }
  return { totalCustomers: customers.length, totalTransactions, mismatches };
}

/** Chênh lệch ngay lúc này của 1 khách = Ví − Tổng sổ cái (dùng khi tạo và khi duyệt đề xuất đối soát). */
export async function currentGap(customer, session = null) {
  const [row] = await PointTransaction.aggregate([{ $match: { customerId: customer._id } }, { $group: { _id: null, sum: { $sum: '$points' } } }]).session(session);
  return customer.pointBalance - (row?.sum ?? 0);
}

async function computeMissingDebits() {
  const [debitedVouchers, debitedRedemptions] = await Promise.all([
    PointTransaction.distinct('customerVoucherId', { customerVoucherId: { $ne: null } }),
    PointTransaction.distinct('rewardRedemptionId', { rewardRedemptionId: { $ne: null } }),
  ]);
  const [vouchers, redemptions] = await Promise.all([
    CustomerVoucher.find({ claimMode: 'POINTS', pointsUsed: { $gt: 0 }, _id: { $nin: debitedVouchers } }).populate('customerId', 'customerCode'),
    RewardRedemption.find({ _id: { $nin: debitedRedemptions } }).populate('customerId', 'customerCode'),
  ]);
  return [
    ...vouchers.map((v) => ({ kind: 'VOUCHER', customerId: v.customerId?._id, customerCode: v.customerId?.customerCode, code: v.voucherCode, points: v.pointsUsed })),
    ...redemptions.map((r) => ({ kind: 'REDEMPTION', customerId: r.customerId?._id, customerCode: r.customerId?.customerCode, code: r.redemptionCode, points: r.pointsUsed })),
  ];
}

/**
 * Chạy đối soát (thủ công hoặc theo lịch). Đang có lần chạy RUNNING → 409 (không chạy chồng, TC-M22-11).
 */
export async function runReconciliation({ triggeredBy, actor = null }, now = new Date()) {
  let report;
  try {
    report = await ReconciliationReport.create({ runAt: now, triggeredBy, triggeredByUser: actor?.id ?? null, status: 'RUNNING' });
  } catch (err) {
    if (err?.code === 11000) {
      throw new AppError('INVALID_STATE', 'Đang có lần đối soát đang chạy, vui lòng đợi hoàn tất', [{ field: 'status', reason: 'ALREADY_RUNNING' }]);
    }
    throw err;
  }
  const started = Date.now();
  try {
    const [{ totalCustomers, totalTransactions, mismatches }, missingDebits] = await Promise.all([computeMismatches(), computeMissingDebits()]);
    Object.assign(report, {
      status: 'DONE',
      finishedAt: new Date(),
      totalCustomers,
      totalTransactions,
      matchedCustomers: totalCustomers - mismatches.length,
      mismatchCount: mismatches.length,
      totalDiff: mismatches.reduce((s, m) => s + m.diff, 0),
      mismatches,
      missingDebits,
      durationMs: Date.now() - started,
    });
    await report.save();
    if (actor) {
      await AuditLog.create({ actorId: actor.id, action: 'POINT_RECONCILE_RUN', entityType: 'ReconciliationReport', entityId: report._id, after: { mismatchCount: report.mismatchCount, totalDiff: report.totalDiff } });
    }
  } catch (err) {
    report.status = 'FAILED';
    report.finishedAt = new Date();
    report.error = String(err?.message ?? err).slice(0, 500);
    await report.save();
    throw err;
  }
  return report;
}

// Đề xuất đối soát của từng báo cáo theo khách: { customerId → request mới nhất }
async function proposalsOf(reportIds) {
  const reqs = await PointAdjustmentRequest.find({ source: 'RECONCILIATION', reconciliationReportId: { $in: reportIds } }).sort({ createdAt: 1 });
  const map = new Map();
  for (const r of reqs) map.set(`${r.reconciliationReportId}:${r.customerId}`, r);
  return map;
}

// Đề xuất đối soát đang chờ duyệt của các khách, tính cả đề xuất tạo từ lần quét khác: { customerId → request }
async function pendingOf(customerIds) {
  const reqs = await PointAdjustmentRequest.find({ source: 'RECONCILIATION', status: 'PENDING_APPROVAL', customerId: { $in: customerIds } });
  return new Map(reqs.map((r) => [r.customerId.toString(), r]));
}

// Huy hiệu lịch sử (TC-M22-08): KHỚP 100% / ĐÃ CÂN BẰNG BỞI BOSS (mọi sai lệch đã được duyệt điều chỉnh) / CÓ SAI LỆCH
function badgeOf(report, proposals) {
  if (report.status !== 'DONE') return report.status;
  if (report.mismatchCount === 0) return 'MATCHED';
  const allApproved = report.mismatches.every((m) => proposals.get(`${report._id}:${m.customerId}`)?.status === 'APPROVED');
  return allApproved ? 'BALANCED_BY_BOSS' : 'HAS_MISMATCH';
}

function toSummaryDTO(r, proposals) {
  return {
    id: r._id.toString(),
    runAt: r.runAt.toISOString(),
    finishedAt: isoOrNull(r.finishedAt),
    triggeredBy: r.triggeredBy,
    status: r.status,
    badge: badgeOf(r, proposals),
    totalCustomers: r.totalCustomers,
    matchedCustomers: r.matchedCustomers,
    totalTransactions: r.totalTransactions,
    mismatchCount: r.mismatchCount,
    totalDiff: r.totalDiff,
    missingDebitCount: r.missingDebits?.length ?? 0,
    // Tỷ lệ khớp (%, 2 chữ số thập phân); không có khách → 100
    matchRate: r.totalCustomers ? Math.floor((r.matchedCustomers / r.totalCustomers) * 10000) / 100 : 100,
    durationMs: r.durationMs,
  };
}

/** Lịch sử N ngày gần nhất, mới → cũ. */
export async function listReports({ days }, now = new Date()) {
  const reports = await ReconciliationReport.find({ runAt: { $gte: new Date(now.getTime() - days * DAY_MS) } }, { missingDebits: 0 }).sort({ runAt: -1 });
  const proposals = await proposalsOf(reports.map((r) => r._id));
  return reports.map((r) => toSummaryDTO(r, proposals));
}

/** Chi tiết 1 báo cáo (hoặc mới nhất đã xong) + danh sách sai lệch (lọc q) + trạng thái đề xuất từng dòng. */
export async function getReport(id, { q }, viewer) {
  const r = id ? await ReconciliationReport.findById(id) : await ReconciliationReport.findOne({ status: { $in: ['DONE', 'FAILED'] } }).sort({ runAt: -1 });
  if (!r) {
    if (id) throw new AppError('NOT_FOUND', 'Không tìm thấy kết quả đối soát');
    return null;
  }
  const proposals = await proposalsOf([r._id]);
  const pending = await pendingOf(r.mismatches.map((m) => m.customerId));
  const canViewPhone = viewer.permissions.has('customer.viewFullPhone');
  const re = q ? new RegExp(escapeRegex(q), 'i') : null;
  const rows = r.mismatches
    .filter((m) => !re || re.test(m.fullName) || re.test(m.customerCode) || re.test(m.phone ?? ''))
    .map((m) => {
      // Khách còn đề xuất chờ duyệt từ lần quét khác → hiện "Chờ duyệt", không cho tạo thêm
      const p = pending.get(m.customerId.toString()) ?? proposals.get(`${r._id}:${m.customerId}`);
      return {
        customerId: m.customerId.toString(),
        customerCode: m.customerCode,
        fullName: m.fullName,
        phone: m.phone ? (canViewPhone ? m.phone : maskPhone(m.phone)) : null,
        walletBalance: m.walletBalance,
        ledgerBalance: m.ledgerBalance,
        diff: m.diff,
        lastBalanceAfter: m.lastBalanceAfter,
        transactionCount: m.transactionCount,
        proposal: p ? { id: p._id.toString(), status: p.status, points: p.points } : null,
      };
    });
  return {
    ...toSummaryDTO(r, proposals),
    mismatches: rows,
    missingDebits: r.missingDebits.map((d) => ({ kind: d.kind, customerCode: d.customerCode, code: d.code, points: d.points })),
    error: r.error,
  };
}

/** Tải log 1 lần quét (TC-M22-09): CSV (UTF-8 BOM cho Excel) hoặc JSON. */
export async function exportReport(id, format, viewer) {
  const data = await getReport(id, {}, viewer);
  const stamp = data.runAt.slice(0, 19).replace(/[:T]/g, '-');
  if (format === 'json') {
    return { filename: `doi-soat-${stamp}.json`, contentType: 'application/json; charset=utf-8', body: JSON.stringify(data, null, 2) };
  }
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    ['Mã KH', 'Họ tên', 'SĐT', 'Ví hiện tại', 'Tổng sổ cái', 'Chênh lệch', 'Số dư sau GD cuối', 'Số giao dịch', 'Đề xuất'].join(','),
    ...data.mismatches.map((m) =>
      [m.customerCode, m.fullName, m.phone, m.walletBalance, m.ledgerBalance, m.diff, m.lastBalanceAfter, m.transactionCount, m.proposal?.status ?? ''].map(esc).join(','),
    ),
  ];
  return { filename: `doi-soat-${stamp}.csv`, contentType: 'text/csv; charset=utf-8', body: `﻿${lines.join('\n')}\n` };
}

/**
 * Tạo đề xuất điều chỉnh từ sai lệch (từng dòng / hàng loạt, TC-M22-04/06).
 * Mỗi đề xuất: points = Chênh lệch tính lại lúc tạo (Ví − Sổ cái), loại lý do RECONCILIATION, vào hàng đợi M23; số dư CHƯA đổi.
 * Bỏ qua khách còn đề xuất chờ duyệt (kể cả từ lần quét khác), đã duyệt cho cùng lần quét, hoặc sổ cái đã khớp ví.
 */
export async function createProposals(reportId, { items }, { actor, requestId }) {
  const r = await ReconciliationReport.findById(reportId);
  if (!r) throw new AppError('NOT_FOUND', 'Không tìm thấy kết quả đối soát');
  const byCustomer = new Map(r.mismatches.map((m) => [m.customerId.toString(), m]));
  const existing = await proposalsOf([r._id]);
  const pending = await pendingOf(r.mismatches.map((m) => m.customerId));
  const created = [];
  const skipped = [];
  for (const it of items) {
    const m = byCustomer.get(it.customerId);
    if (!m) {
      skipped.push({ customerId: it.customerId, reason: 'NOT_IN_REPORT' });
      continue;
    }
    if (pending.has(it.customerId)) {
      skipped.push({ customerId: it.customerId, reason: 'ALREADY_PROPOSED' });
      continue;
    }
    const prev = existing.get(`${r._id}:${it.customerId}`);
    if (prev && prev.status !== 'REJECTED') {
      skipped.push({ customerId: it.customerId, reason: 'ALREADY_PROPOSED' });
      continue;
    }
    // Báo cáo có thể đã cũ → lấy mức lệch hiện tại, đã khớp thì thôi
    const customer = await Customer.findById(m.customerId);
    const gap = customer ? await currentGap(customer) : 0;
    if (gap === 0) {
      skipped.push({ customerId: it.customerId, reason: 'ALREADY_BALANCED' });
      continue;
    }
    const req = await PointAdjustmentRequest.create({
      customerId: m.customerId,
      points: gap,
      reasonType: 'RECONCILIATION',
      reason: it.reason,
      requestedBy: actor.id,
      source: 'RECONCILIATION',
      reconciliationReportId: r._id,
    });
    pending.set(it.customerId, req); // cùng khách lặp lại trong 1 lượt gửi
    await AuditLog.create({
      actorId: actor.id,
      action: 'POINT_ADJUST_REQUEST',
      entityType: 'PointAdjustmentRequest',
      entityId: req._id,
      after: { customerCode: m.customerCode, points: gap, source: 'RECONCILIATION' },
      reason: it.reason,
      requestId,
    });
    created.push({ id: req._id.toString(), customerId: it.customerId, customerCode: m.customerCode, points: gap, status: req.status });
  }
  return { created, skipped };
}

// ---------------- Lịch tự động ----------------

export async function getSchedule() {
  const s = await Setting.findById(storeSettingKey(SCHEDULE_KEY));
  return { ...DEFAULT_SCHEDULE, ...(s?.value ?? {}) };
}

export async function updateSchedule({ enabled, time }, actor) {
  const before = await getSchedule();
  const value = { enabled, time };
  await Setting.findOneAndUpdate({ _id: storeSettingKey(SCHEDULE_KEY) }, { $set: { value, updatedBy: actor.id } }, { upsert: true });
  await AuditLog.create({ actorId: actor.id, action: 'POINT_RECONCILE_SCHEDULE', entityType: 'Setting', entityId: actor.id, before, after: value });
  return value;
}

/**
 * Một nhịp của bộ lập lịch (gọi mỗi phút từ server, TC-M22-10): đã tới giờ cấu hình (giờ VN) và hôm nay chưa có
 * lần chạy tự động sau giờ đó → chạy. Trả report nếu đã chạy, null nếu bỏ qua.
 */
export async function tickSchedule(now = new Date()) {
  const s = await getSchedule();
  if (!s.enabled) return null;
  const [hh, mm] = s.time.split(':').map(Number);
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  const dueAt = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate(), hh, mm) - VN_OFFSET_MS);
  if (now < dueAt) return null;
  const done = await ReconciliationReport.exists({ triggeredBy: 'SYSTEM', runAt: { $gte: dueAt } });
  if (done) return null;
  try {
    return await runReconciliation({ triggeredBy: 'SYSTEM' }, now);
  } catch (err) {
    if (err instanceof AppError && err.code === 'INVALID_STATE') return null; // đang có lần chạy khác
    throw err;
  }
}
