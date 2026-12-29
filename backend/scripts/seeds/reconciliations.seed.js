import { Customer } from '../../src/models/Customer.js';
import { PointAdjustmentRequest } from '../../src/models/PointAdjustmentRequest.js';
import { PointTransaction } from '../../src/models/PointTransaction.js';
import { ReconciliationReport } from '../../src/models/ReconciliationReport.js';
import { DAY, HOUR, UPSERT } from './_helpers.js';
import { DEMO_USERS, demoId } from './pointAdjustments.seed.js';

// Dữ liệu mẫu cho màn M22 "Đối soát sổ cái điểm" (UC-32): 4 lần quét trong 7 ngày, đủ huy hiệu lịch sử:
//   3 ngày trước: KHỚP 100% (0 lệch); 2 ngày trước: 1 lệch, đề xuất còn chờ duyệt;
//   hôm qua: 1 lệch → đã có đề xuất được duyệt = ĐÃ CÂN BẰNG BỞI BOSS;
//   2 giờ trước (mới nhất): 3 lệch → 2 khách tạo được điều chỉnh, 1 khách "Chờ duyệt" từ lần quét 2 ngày trước.
// - 3 khách mẫu trong GAPS bị làm lệch THẬT (ví = tổng sổ cái + mức lệch), vì mức lệch được tính lại khi tạo / duyệt đề xuất.
//   Chỉ đụng khách mẫu KH9000xx; reset trả ví về bằng sổ cái.
// - Đề xuất đã duyệt mẫu không ghi sổ điểm (chỉ để hiển thị huy hiệu).
// - _id cố định → chạy lại không trùng; reset xoá theo _id.

const RID = (n) => demoId('de22', n);
const REPORT_IDS = [1, 2, 3, 4].map(RID);
const PROPOSAL_ID = RID(11);
const PENDING_ID = RID(12);
// Mức lệch thật (Ví − Sổ cái) của khách mẫu
const GAPS = { KH900001: 150, KH900004: -50, KH900008: 30 };

async function ledgerOf(customerId) {
  const [row] = await PointTransaction.aggregate([{ $match: { customerId } }, { $group: { _id: null, sum: { $sum: '$points' }, count: { $sum: 1 } } }]);
  return { sum: row?.sum ?? 0, count: row?.count ?? 0 };
}

function snapshot(refs, code, fullName, phone, walletBalance, ledgerBalance, transactionCount) {
  return { customerId: refs.customers[code], customerCode: code, fullName, phone, walletBalance, ledgerBalance, diff: walletBalance - ledgerBalance, lastBalanceAfter: ledgerBalance, transactionCount };
}

export default {
  name: 'reconciliations',
  description: '4 lần đối soát mẫu trong 7 ngày (khớp 100% / chờ duyệt / đã cân bằng bởi Boss / còn 3 sai lệch thật trên khách mẫu) + 1 đề xuất đã duyệt, 1 chờ duyệt',
  dependsOn: ['customers', 'pointAdjustments'],

  async seed({ now, refs }) {
    const by = { triggeredBy: 'MANUAL', triggeredByUser: DEMO_USERS.boss._id, status: 'DONE', totalCustomers: 9, totalTransactions: 24 };
    const yesterday = [snapshot(refs, 'KH900002', 'Lê Hoàng Phúc', '0390000002', 640, 540, 2)];
    const latest = [];
    for (const [code, gap] of Object.entries(GAPS)) {
      const ledger = await ledgerOf(refs.customers[code]);
      const c = await Customer.findOneAndUpdate({ _id: refs.customers[code] }, { $set: { pointBalance: ledger.sum + gap } }, { returnDocument: 'after' });
      latest.push(snapshot(refs, code, c.fullName, c.phone, c.pointBalance, ledger.sum, ledger.count));
    }
    const waiting = latest.filter((m) => m.customerCode === 'KH900008');
    const reports = [
      { _id: RID(1), runAt: new Date(now - 3 * DAY), mismatches: [] },
      { _id: RID(4), runAt: new Date(now - 2 * DAY), mismatches: waiting },
      { _id: RID(2), runAt: new Date(now - 1 * DAY), mismatches: yesterday },
      { _id: RID(3), runAt: new Date(now - 2 * HOUR), mismatches: latest },
    ];
    for (const r of reports) {
      await ReconciliationReport.findOneAndUpdate(
        { _id: r._id },
        {
          $set: {
            ...by,
            ...r,
            finishedAt: new Date(r.runAt.getTime() + 1400),
            durationMs: 1400,
            matchedCustomers: 9 - r.mismatches.length,
            mismatchCount: r.mismatches.length,
            totalDiff: r.mismatches.reduce((s, m) => s + m.diff, 0),
            missingDebits: [],
          },
        },
        UPSERT,
      );
    }
    await PointAdjustmentRequest.findOneAndUpdate(
      { _id: PROPOSAL_ID },
      {
        $set: {
          customerId: refs.customers.KH900002,
          points: 100,
          reasonType: 'RECONCILIATION',
          reason: '[Mẫu] Cân bằng sổ cái sau đối soát',
          status: 'APPROVED',
          source: 'RECONCILIATION',
          reconciliationReportId: RID(2),
          requestedBy: DEMO_USERS.boss._id,
          reviewedBy: DEMO_USERS.boss._id,
          reviewedAt: new Date(now - 20 * HOUR),
          createdAt: new Date(now - 23 * HOUR),
          updatedAt: new Date(now),
        },
      },
      { ...UPSERT, timestamps: false },
    );
    // Đề xuất còn chờ duyệt từ lần quét 2 ngày trước → lần quét mới nhất hiện "Chờ duyệt", không tạo thêm được
    await PointAdjustmentRequest.findOneAndUpdate(
      { _id: PENDING_ID },
      {
        $set: {
          customerId: refs.customers.KH900008,
          points: GAPS.KH900008,
          reasonType: 'RECONCILIATION',
          reason: '[Mẫu] Bù sổ cái, chờ chủ quán duyệt',
          status: 'PENDING_APPROVAL',
          source: 'RECONCILIATION',
          reconciliationReportId: RID(4),
          requestedBy: DEMO_USERS.boss._id,
          reviewedBy: null,
          reviewedAt: null,
          createdAt: new Date(now - 47 * HOUR),
          updatedAt: new Date(now),
        },
      },
      { ...UPSERT, timestamps: false },
    );
    return { 'lần đối soát': reports.length, 'đề xuất đối soát': 2, 'khách mẫu bị lệch': latest.length };
  },

  async reset() {
    const r = await ReconciliationReport.deleteMany({ _id: { $in: REPORT_IDS } });
    // Kể cả đề xuất người dùng bấm thử từ các lần quét mẫu
    const p = await PointAdjustmentRequest.deleteMany({ reconciliationReportId: { $in: REPORT_IDS } });
    for (const c of await Customer.find({ customerCode: { $in: Object.keys(GAPS) } }, { _id: 1 })) {
      await Customer.updateOne({ _id: c._id }, { $set: { pointBalance: (await ledgerOf(c._id)).sum } });
    }
    return { 'lần đối soát': r.deletedCount, 'đề xuất đối soát': p.deletedCount };
  },
};
