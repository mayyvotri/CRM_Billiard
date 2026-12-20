import { PointAdjustmentRequest } from '../../src/models/PointAdjustmentRequest.js';
import { ReconciliationReport } from '../../src/models/ReconciliationReport.js';
import { DAY, HOUR, UPSERT } from './_helpers.js';
import { DEMO_USERS, demoId } from './pointAdjustments.seed.js';

// Dữ liệu mẫu cho màn M22 "Đối soát sổ cái điểm" (UC-32): 3 lần quét trong 7 ngày, đủ huy hiệu lịch sử:
//   3 ngày trước: KHỚP 100% (0 lệch); hôm qua: 1 lệch → đã có đề xuất được duyệt = ĐÃ CÂN BẰNG BỞI BOSS;
//   2 giờ trước (mới nhất): 2 lệch chưa xử lý → CÓ SAI LỆCH (nút "Tạo điều chỉnh", "Tạo điều chỉnh hàng loạt").
// - Đây là ẢNH CHỤP kết quả lưu sẵn trên khách mẫu KH9000xx, không sửa ví / sổ cái thật của khách
//   (bấm "Chạy đối soát ngay" sẽ quét dữ liệu thật và ra kết quả khác).
// - Đề xuất đã duyệt mẫu không ghi sổ điểm (chỉ để hiển thị huy hiệu).
// - _id cố định → chạy lại không trùng; reset xoá theo _id.

const RID = (n) => demoId('de22', n);
const REPORT_IDS = [1, 2, 3].map(RID);
const PROPOSAL_ID = RID(11);

function snapshot(refs, code, fullName, phone, walletBalance, ledgerBalance, transactionCount) {
  return { customerId: refs.customers[code], customerCode: code, fullName, phone, walletBalance, ledgerBalance, diff: walletBalance - ledgerBalance, lastBalanceAfter: ledgerBalance, transactionCount };
}

export default {
  name: 'reconciliations',
  description: '3 lần đối soát mẫu trong 7 ngày (khớp 100% / đã cân bằng bởi Boss / còn 2 sai lệch) + 1 đề xuất đã duyệt',
  dependsOn: ['customers', 'pointAdjustments'],

  async seed({ now, refs }) {
    const by = { triggeredBy: 'MANUAL', triggeredByUser: DEMO_USERS.boss._id, status: 'DONE', totalCustomers: 9, totalTransactions: 24 };
    const yesterday = [snapshot(refs, 'KH900002', 'Lê Hoàng Phúc', '0390000002', 640, 540, 2)];
    const latest = [
      snapshot(refs, 'KH900001', 'Trần Thị Mai Anh', '0390000001', 1820, 1670, 5),
      snapshot(refs, 'KH900004', 'Võ Minh Tuấn', '0390000004', 12500, 12550, 4),
    ];
    const reports = [
      { _id: RID(1), runAt: new Date(now - 3 * DAY), mismatches: [] },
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
    return { 'lần đối soát': reports.length, 'đề xuất đối soát': 1 };
  },

  async reset() {
    const r = await ReconciliationReport.deleteMany({ _id: { $in: REPORT_IDS } });
    const p = await PointAdjustmentRequest.deleteMany({ _id: PROPOSAL_ID });
    return { 'lần đối soát': r.deletedCount, 'đề xuất đối soát': p.deletedCount };
  },
};
