import mongoose from 'mongoose';
import { Attendance } from '../../src/models/Attendance.js';
import { Shift } from '../../src/models/Shift.js';
import { User } from '../../src/models/User.js';
import { DAY, DEMO_PREFIX, HOUR, MINUTE, UPSERT } from './_helpers.js';
import { DEMO_EMAIL_DOMAIN } from './users.seed.js';

// Dữ liệu mẫu cho Dashboard nhân viên (chấm công, lịch làm việc) và màn "Lịch & Chấm công" của chủ quán.
// Nhân viên mẫu (module users): Mai (mai@demo.diemhen.vn / Demo@12345), Quân, Huy, Lan.
// Đủ trạng thái hiển thị:
//   - Mai: 8 ngày công đã qua (đúng giờ / trễ / về sớm / quên tan ca) + ca hôm nay CHƯA vào → thử được nút chấm công, + ca 2 ngày tới.
//   - Hôm nay: Quân đang làm, Lan đã tan ca (trễ + về sớm), Huy tới giờ chưa vào, Mai chưa tới giờ.
const oid = (n) => new mongoose.Types.ObjectId(`d3a0a77e0000${String(n).padStart(12, '0')}`);
const VN = 7 * HOUR;
const vnDay = (t) => new Date(t + VN).toISOString().slice(0, 10);
const email = (k) => `${k}${DEMO_EMAIL_DOMAIN}`;
const SHIFT_NAMES = { day: `${DEMO_PREFIX}Ca ngày`, soon: `${DEMO_PREFIX}Ca tối` };
const ALL_IDS = Array.from({ length: 40 }, (_, i) => oid(i + 1));

export default {
  name: 'attendance',
  description: 'Chấm công + lịch làm việc: 4 nhân viên mẫu, đủ trạng thái đúng giờ / trễ / về sớm / quên tan ca / chưa vào',
  dependsOn: ['users'],

  async seed({ now }) {
    const users = await User.find({ email: { $in: ['mai', 'quan', 'huy', 'lan', 'thinh'].map(email) } }, { email: 1 }).lean();
    const id = Object.fromEntries(users.map((u) => [u.email.split('@')[0], u._id]));

    const putShift = (n, { name, start, end, staffIds, status = 'SCHEDULED' }) =>
      Shift.findOneAndUpdate(
        { _id: oid(n) },
        {
          $set: {
            code: `${DEMO_PREFIX}CA-CC-${n}`, name, shiftDate: vnDay(start), startAt: new Date(start), plannedStartAt: new Date(start), plannedEndAt: new Date(end),
            endAt: status === 'CLOSED' ? new Date(end) : null, staffIds, scheduledBy: id.thinh, status,
          },
        },
        UPSERT,
      );
    const putAttendance = (n, { userId, shift, name, start, end, inAt, outAt = null, late = 0, early = 0, status }) =>
      Attendance.findOneAndUpdate(
        { _id: oid(n) },
        {
          $set: {
            userId, workDate: vnDay(start), shiftId: oid(shift), shiftName: name, plannedStartAt: new Date(start), plannedEndAt: new Date(end),
            checkInAt: new Date(inAt), checkOutAt: outAt ? new Date(outAt) : null, lateMinutes: late, earlyMinutes: early,
            workedMinutes: status === 'CLOSED' ? Math.floor((outAt - inAt) / MINUTE) : 0, status,
          },
        },
        UPSERT,
      );

    // Các ngày đã qua của Mai: 16:00–23:00 giờ VN
    const midnight = Math.floor((now + VN) / DAY) * DAY - VN;
    const past = [{}, { late: 12 }, {}, { early: 25 }, { missing: true }, {}, { late: 35 }, {}];
    for (const [i, p] of past.entries()) {
      const start = midnight - (i + 1) * DAY + 16 * HOUR;
      const end = start + 7 * HOUR;
      await putShift(i + 1, { name: SHIFT_NAMES.soon, start, end, staffIds: [id.mai, id.quan], status: 'CLOSED' });
      await putAttendance(i + 21, {
        userId: id.mai, shift: i + 1, name: SHIFT_NAMES.soon, start, end, inAt: start + (p.late ?? 0) * MINUTE,
        outAt: p.missing ? null : end - (p.early ?? 0) * MINUTE, late: p.late ?? 0, early: p.early ?? 0, status: p.missing ? 'MISSING_OUT' : 'CLOSED',
      });
    }

    // Hôm nay (tính theo giờ chạy seed): 1 ca đang diễn ra, 1 ca sắp tới; 2 ngày sau có lịch
    const dayStart = now - 3 * HOUR;
    const dayEnd = now + 4 * HOUR;
    await putShift(9, { name: SHIFT_NAMES.day, start: dayStart, end: dayEnd, staffIds: [id.quan, id.huy, id.lan] });
    await putShift(10, { name: SHIFT_NAMES.soon, start: now + HOUR, end: now + 8 * HOUR, staffIds: [id.mai, id.quan] });
    await putShift(11, { name: SHIFT_NAMES.day, start: midnight + DAY + 9 * HOUR, end: midnight + DAY + 16 * HOUR, staffIds: [id.mai, id.huy] });
    await putShift(12, { name: SHIFT_NAMES.soon, start: midnight + 2 * DAY + 16 * HOUR, end: midnight + 2 * DAY + 23 * HOUR, staffIds: [id.mai, id.lan] });
    const today = { shift: 9, name: SHIFT_NAMES.day, start: dayStart, end: dayEnd };
    await putAttendance(31, { ...today, userId: id.quan, inAt: dayStart, status: 'OPEN' });
    await putAttendance(32, { ...today, userId: id.lan, inAt: dayStart + 18 * MINUTE, outAt: now - 20 * MINUTE, late: 18, early: 260, status: 'CLOSED' });

    return { 'ca làm việc': 12, 'lượt chấm công': past.length + 2 };
  },

  async reset() {
    const [a, s] = await Promise.all([Attendance.deleteMany({ _id: { $in: ALL_IDS } }), Shift.deleteMany({ _id: { $in: ALL_IDS } })]);
    return { 'lượt chấm công đã xoá': a.deletedCount, 'ca đã xoá': s.deletedCount };
  },
};
