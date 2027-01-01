import mongoose from 'mongoose';
import { Shift } from '../../src/models/Shift.js';
import { ShiftSwap } from '../../src/models/ShiftSwap.js';
import { mondayOf } from '../../src/services/roster.service.js';
import { swapDeadlines } from '../../src/services/shiftSwap.service.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT } from './_helpers.js';
import { staffIdsOf } from './users.seed.js';

// Dữ liệu mẫu cho Đổi ca (26/12/2026). Đủ 7 trạng thái + nhường ca (29/12/2026):
//   - An mời Huy đổi (Huy trả lời được) · Huy đổi với An, đã đồng ý, chờ duyệt
//   - An nhường ca cho Huy, chờ Huy trả lời
//   - Lịch sử: đã đổi / không đồng ý / quản lý từ chối / đã huỷ / quá hạn duyệt.
// Ca riêng 06:00–07:45 để không trùng giờ với ca của module attendance, roster.
const oid = (n) => new mongoose.Types.ObjectId(`d3a05a9b0000${String(n).padStart(12, '0')}`);
const VN = 7 * HOUR;
const NAME = `${DEMO_PREFIX}Ca sớm`;
const SHIFT_IDS = [1, 2, 3, 4, 5].map(oid);
const SWAP_IDS = Array.from({ length: 8 }, (_, i) => oid(i + 21));
const HISTORY = ['APPROVED', 'DECLINED', 'REJECTED', 'CANCELLED', 'EXPIRED'];

export default {
  name: 'shiftSwap',
  description: 'Đổi ca: chờ đồng nghiệp trả lời, chờ quản lý duyệt, đã đổi, không đồng ý, từ chối, đã huỷ, quá hạn',
  dependsOn: ['users'],

  async seed({ now, staff }) {
    const id = await staffIdsOf(['an', 'huy', 'thinh'], staff);
    if (!id.an) return { 'yêu cầu đổi ca': 0 }; // --staff không có đồng nghiệp thứ 2
    const midnight = Math.floor((now + VN) / DAY) * DAY - VN;
    const startAt = (days) => new Date(midnight + days * DAY + 6 * HOUR);
    const snap = (shiftId, days) => ({ shiftId, name: NAME, startAt: startAt(days), endAt: new Date(startAt(days).getTime() + 1.75 * HOUR), positionName: null });

    // Ca sắp tới: ngày +4 → +8, xen kẽ An / Huy
    const owners = [id.an, id.huy, id.huy, id.an, id.an];
    for (const [i, _id] of SHIFT_IDS.entries()) {
      const s = snap(_id, i + 4);
      await Shift.findOneAndUpdate(
        { _id },
        {
          $set: {
            code: `${DEMO_PREFIX}CA-DC-${i + 1}`, name: NAME, shiftDate: new Date(s.startAt.getTime() + VN).toISOString().slice(0, 10),
            startAt: s.startAt, plannedStartAt: s.startAt, plannedEndAt: s.endAt, staffIds: [owners[i]], scheduledBy: id.thinh, status: 'SCHEDULED',
          },
        },
        UPSERT,
      );
    }
    const put = (n, requesterId, targetId, a, b, o) =>
      ShiftSwap.findOneAndUpdate(
        { _id: SWAP_IDS[n] },
        { $set: { requesterId, targetId, requesterShift: a, targetShift: b, deadlineAt: swapDeadlines(a.startAt, (b ?? a).startAt).deadlineAt, quotaWeek: null, acceptedAt: null, reviewedBy: null, reviewedAt: null, reviewNote: null, reason: null, ...o } },
        UPSERT,
      );
    const weekOf = (days) => mondayOf(new Date(startAt(days).getTime() + VN).toISOString().slice(0, 10)); // lượt cần quản lý duyệt = lịch tuần đó đã chốt
    await put(0, id.an, id.huy, snap(SHIFT_IDS[0], 4), snap(SHIFT_IDS[1], 5), { status: 'WAITING_TARGET', open: true, reason: 'Có lịch khám bệnh' });
    await put(1, id.huy, id.an, snap(SHIFT_IDS[2], 6), snap(SHIFT_IDS[3], 7), { status: 'WAITING_MANAGER', open: true, acceptedAt: new Date(now), reason: 'Về quê', quotaWeek: weekOf(6) });
    await put(7, id.an, id.huy, snap(SHIFT_IDS[4], 8), null, { status: 'WAITING_TARGET', open: true, reason: 'Bận việc gia đình' });
    for (const [i, status] of HISTORY.entries()) {
      const reviewed = status === 'APPROVED' || status === 'REJECTED';
      const at = new Date(startAt(-10 - i).getTime() - 2 * DAY);
      await put(i + 2, id.huy, id.an, snap(oid(50 + i * 2), -10 - i), snap(oid(51 + i * 2), -9 - i), {
        status, open: false, createdAt: at, quotaWeek: weekOf(-10 - i), acceptedAt: reviewed || status === 'EXPIRED' ? at : null,
        reviewedBy: reviewed ? id.thinh : null, reviewedAt: reviewed ? at : null, reviewNote: status === 'REJECTED' ? 'Hôm đó cần đủ người quen việc' : null,
      });
    }
    return { 'ca để đổi': SHIFT_IDS.length, 'yêu cầu đổi ca': SWAP_IDS.length };
  },

  async reset() {
    const [w, s] = await Promise.all([ShiftSwap.deleteMany({ _id: { $in: SWAP_IDS } }), Shift.deleteMany({ _id: { $in: SHIFT_IDS } })]);
    return { 'yêu cầu đã xoá': w.deletedCount, 'ca đã xoá': s.deletedCount };
  },
};
