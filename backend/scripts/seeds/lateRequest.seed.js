import mongoose from 'mongoose';
import { LateRequest } from '../../src/models/LateRequest.js';
import { Shift } from '../../src/models/Shift.js';
import { User } from '../../src/models/User.js';
import { DAY, DEMO_PREFIX, HOUR, MINUTE, UPSERT } from './_helpers.js';
import { DEMO_EMAIL_DOMAIN } from './users.seed.js';

// Dữ liệu mẫu cho Xin đến trễ (28/12/2026). Huy (ca tối) xin trễ, Quân (ca sáng, là quản lý) là người có thể ở lại.
//   - Đang mở: cần xếp người · báo gấp + đã chuyển quản lý ca sau · chờ duyệt (hơn 2 tiếng) · đã xếp Quân ở lại · quản lý tự sắp xếp
//   - Lịch sử: đã đến / từ chối / đã rút / hết hiệu lực.
// Ngày +8 → +12 để ít trùng ca của module khác.
const oid = (n) => new mongoose.Types.ObjectId(`d3a0c1a70000${String(n).padStart(12, '0')}`);
const VN = 7 * HOUR;
const NAMES = { early: `${DEMO_PREFIX}Ca sáng (xin trễ)`, late: `${DEMO_PREFIX}Ca tối (xin trễ)` };
const SHIFT_IDS = Array.from({ length: 10 }, (_, i) => oid(i + 1));
const REQUEST_IDS = Array.from({ length: 9 }, (_, i) => oid(i + 21));

export default {
  name: 'lateRequest',
  description: 'Xin đến trễ: cần xếp người, báo gấp, chờ duyệt, đã có người ở lại, tự sắp xếp, đã đến, từ chối, đã rút, hết hiệu lực',
  dependsOn: ['users'],

  async seed({ now }) {
    const users = await User.find({ email: { $in: ['quan', 'huy', 'thinh'].map((k) => `${k}${DEMO_EMAIL_DOMAIN}`) } }, { email: 1 }).lean();
    const id = Object.fromEntries(users.map((u) => [u.email.split('@')[0], u._id]));
    const midnight = Math.floor((now + VN) / DAY) * DAY - VN;
    const at = (day, hour) => new Date(midnight + day * DAY + hour * HOUR);
    const putShift = (n, name, day, from, to, staffId) =>
      Shift.findOneAndUpdate(
        { _id: oid(n) },
        {
          $set: {
            code: `${DEMO_PREFIX}CA-XT-${n}`, name, shiftDate: new Date(at(day, from).getTime() + VN).toISOString().slice(0, 10), startAt: at(day, from), plannedStartAt: at(day, from),
            plannedEndAt: at(day, to), staffIds: [staffId], scheduledBy: id.thinh, status: 'SCHEDULED',
          },
        },
        UPSERT,
      );
    const none = { cover: null, escalatedAt: null, escalateNote: null, settledAt: null, settleNote: null, reviewedBy: null, reviewedAt: null, reviewNote: null, arrivedAt: null, overdueAt: null };
    const putRequest = (n, shiftId, day, minutes, reason, o) =>
      LateRequest.findOneAndUpdate(
        { _id: REQUEST_IDS[n] },
        {
          $set: {
            userId: id.huy, shiftId, shiftName: NAMES.late, startAt: at(day, 16), endAt: at(day, 23), positionName: null,
            arriveAt: new Date(at(day, 16).getTime() + minutes * MINUTE), reason, urgent: false, status: 'APPROVED', open: true, ...none, ...o,
          },
        },
        UPSERT,
      );

    const open = [
      [60, 'Đưa con đi khám', {}],
      [45, 'Xe hỏng giữa đường', { urgent: true, escalatedAt: new Date(now), escalateNote: 'Ca sáng chỉ có 3 người' }],
      [180, 'Có giờ học bù ở trường', { status: 'PENDING' }],
      [90, 'Ra sân bay đón người nhà', { cover: { userId: id.quan, shiftId: oid(7), assignedBy: id.thinh, assignedAt: new Date(now) } }],
      [30, 'Đi làm giấy tờ', { settledAt: new Date(now), settleNote: 'Quản lý tối đứng quầy tạm' }],
    ];
    for (const [i, [minutes, reason, o]] of open.entries()) {
      await putShift(i * 2 + 1, NAMES.early, 8 + i, 8, 16, id.quan);
      await putShift(i * 2 + 2, NAMES.late, 8 + i, 16, 23, id.huy);
      await putRequest(i, oid(i * 2 + 2), 8 + i, minutes, reason, o);
    }
    const reviewed = { reviewedBy: id.thinh, reviewedAt: at(-21, 9) };
    await putRequest(5, oid(51), -20, 60, 'Kẹt xe', { open: false, arrivedAt: new Date(at(-20, 17).getTime() - 5 * MINUTE) });
    await putRequest(6, oid(52), -21, 180, 'Đi đám cưới', { ...reviewed, open: false, status: 'REJECTED', reviewNote: 'Tối đó có giải đấu, cần đủ người' });
    await putRequest(7, oid(53), -22, 30, 'Sửa điện thoại', { open: false, status: 'CANCELLED' });
    await putRequest(8, oid(54), -23, 150, 'Về quê lên trễ', { open: false, status: 'EXPIRED' });
    return { 'ca để thử': SHIFT_IDS.length, 'đơn xin đến trễ': REQUEST_IDS.length };
  },

  async reset() {
    const [r, s] = await Promise.all([LateRequest.deleteMany({ _id: { $in: REQUEST_IDS } }), Shift.deleteMany({ _id: { $in: SHIFT_IDS } })]);
    return { 'đơn đã xoá': r.deletedCount, 'ca đã xoá': s.deletedCount };
  },
};
