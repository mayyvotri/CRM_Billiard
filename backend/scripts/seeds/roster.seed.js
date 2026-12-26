import mongoose from 'mongoose';
import { Shift } from '../../src/models/Shift.js';
import { ShiftTemplate } from '../../src/models/ShiftTemplate.js';
import { User } from '../../src/models/User.js';
import { WorkPosition } from '../../src/models/WorkPosition.js';
import { signupWindow } from '../../src/services/roster.service.js';
import { DEMO_PREFIX, UPSERT } from './_helpers.js';
import { DEMO_EMAIL_DOMAIN } from './users.seed.js';

// Dữ liệu mẫu cho màn "Thiết lập ca" (lịch tuần – Đợt 2, 23/12/2026): 2 vị trí + 4 ca mẫu + định biên theo thứ.
// Đủ trạng thái hiển thị:
//   - ca thường (Sáng 08–16, Tối 16–23), ca tới hết khách (Khuya 22:00–), ca qua đêm (Đêm cuối tuần 20:00–02:00);
//   - định biên khác nhau theo thứ (thứ 2–6 ca tối 1 Quầy + 3 Chạy khu, thứ 7–CN 1 Quầy + 5 Chạy khu),
//     ca chỉ làm vài ngày (Khuya: thứ 6–CN), ca chưa đặt định biên (Đêm cuối tuần).
// Quán đã có ca mẫu mẫu này thì không tự tạo 3 ca mặc định nữa; reset xoá hết → lần mở sau tạo lại ca mặc định.
// Đợt 3 (đăng ký thứ 2 – thứ 7): tạo sẵn lịch TUẦN SAU (tính theo lúc chạy seed) từ các ca mẫu trên, có người đã đăng ký:
//   Huy: Ca tối thứ 2 (Quầy) + Ca khuya thứ 6 (Quầy → chỗ đã hết) · Quân: Ca sáng thứ 3 (Chạy khu) + Ca tối chủ nhật
//   (Chạy khu, quản lý xếp). Còn nhiều chỗ trống → màn "Xếp lịch tuần" có chỗ để điền, chưa chốt lịch.
//   Màn "Đăng ký lịch" hiện lưới cả tuần: thứ 2 – thứ 7 đang mở, chủ nhật đã khoá.
//   Lịch của tôi / Lịch & Chấm công tuần sau thấy ngay các ca này.
const oid = (n) => new mongoose.Types.ObjectId(`d3a0e05e0000${String(n).padStart(12, '0')}`);
const P = { quay: oid(1), khu: oid(2) };
const POSITIONS = [
  { _id: P.quay, name: `${DEMO_PREFIX}Quầy`, sortOrder: 1 },
  { _id: P.khu, name: `${DEMO_PREFIX}Chạy khu`, sortOrder: 2 },
];
const days = (from, to, positionId, count) => Array.from({ length: to - from + 1 }, (_, i) => ({ weekday: from + i, positionId, count }));
const TEMPLATES = [
  { _id: oid(11), name: `${DEMO_PREFIX}Ca sáng`, startTime: '08:00', endTime: '16:00', staffing: [...days(1, 7, P.quay, 1), ...days(1, 7, P.khu, 1)] },
  { _id: oid(12), name: `${DEMO_PREFIX}Ca tối`, startTime: '16:00', endTime: '23:00', staffing: [...days(1, 7, P.quay, 1), ...days(1, 5, P.khu, 3), ...days(6, 7, P.khu, 5)] },
  { _id: oid(13), name: `${DEMO_PREFIX}Ca khuya`, startTime: '22:00', endTime: null, staffing: [...days(5, 7, P.quay, 1), ...days(5, 7, P.khu, 1)] },
  { _id: oid(14), name: `${DEMO_PREFIX}Ca đêm cuối tuần`, startTime: '20:00', endTime: '02:00', staffing: [] },
];
const sortRows = (rows) => [...rows].sort((a, b) => a.weekday - b.weekday);

const DAY_MS = 24 * 60 * 60 * 1000;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const vnAt = (day, hhmm) => new Date(`${day}T${hhmm}:00+07:00`);
// Ca tuần sau: id cố định theo (ca mẫu, thứ) → chạy lại không trùng, reset xoá đúng
const weekShiftId = (ti, weekday) => oid(100 + ti * 10 + weekday);
const WEEK_SHIFT_IDS = TEMPLATES.flatMap((_, ti) => Array.from({ length: 7 }, (__, i) => weekShiftId(ti, i + 1)));
// Người đã có ca: [email, chỉ số ca mẫu, thứ, vị trí, nguồn] (MANAGER = quản lý xếp vào chỗ trống, Đợt 4)
const SIGNUPS = [
  ['huy', 1, 1, P.quay, 'SIGNUP'],
  ['huy', 2, 5, P.quay, 'SIGNUP'],
  ['quan', 0, 2, P.khu, 'SIGNUP'],
  ['quan', 1, 7, P.khu, 'MANAGER'],
];

// Xin làm ca thứ 2 trong ngày, chờ duyệt (27/12/2026): Huy đã có Ca tối thứ 2, xin thêm Ca sáng thứ 2
const DOUBLES = [['huy', 0, 1, P.khu, 'Muốn làm thêm giờ']];

export default {
  name: 'roster',
  description: 'Thiết lập ca + lịch tuần sau: 2 vị trí, 4 ca mẫu (thường / tới hết khách / qua đêm / chưa định biên), số người theo thứ; Huy, Quân đã đăng ký vài ca (có chỗ đã hết), Huy xin làm 2 ca thứ 2 (chờ duyệt)',
  dependsOn: ['users'],

  async seed({ now }) {
    for (const { _id, ...p } of POSITIONS) await WorkPosition.findOneAndUpdate({ _id }, { $set: { ...p, archivedAt: null } }, UPSERT);
    for (const { _id, staffing, ...t } of TEMPLATES) {
      await ShiftTemplate.findOneAndUpdate({ _id }, { $set: { ...t, staffing: sortRows(staffing), archivedAt: null } }, UPSERT);
    }

    const { weekStart } = signupWindow(new Date(now));
    const users = await User.find({ email: { $in: ['huy', 'quan'].map((k) => `${k}${DEMO_EMAIL_DOMAIN}`) } }, { email: 1 }).lean();
    const idOf = Object.fromEntries(users.map((u) => [u.email.split('@')[0], u._id]));
    const posName = Object.fromEntries(POSITIONS.map((p) => [String(p._id), p.name]));
    let shifts = 0;
    let signups = 0;
    for (const [ti, t] of TEMPLATES.entries()) {
      for (let wd = 1; wd <= 7; wd += 1) {
        const slots = t.staffing.filter((s) => s.weekday === wd).map((s) => ({ positionId: s.positionId, positionName: posName[String(s.positionId)], count: s.count }));
        if (!slots.length) continue;
        const day = addDays(weekStart, wd - 1);
        const start = vnAt(day, t.startTime);
        const end = t.endTime ? vnAt(t.endTime <= t.startTime ? addDays(day, 1) : day, t.endTime) : null;
        const assignments = SIGNUPS.filter(([email, i, w]) => i === ti && w === wd && idOf[email]).map(([email, , , positionId, source]) => ({
          userId: idOf[email], positionId, source, at: new Date(now),
        }));
        const doubleRequests = DOUBLES.filter(([email, i, w]) => i === ti && w === wd && idOf[email]).map(([email, , , positionId, reason]) => ({ userId: idOf[email], positionId, reason, at: new Date(now) }));
        signups += assignments.length;
        shifts += 1;
        await Shift.findOneAndUpdate(
          { _id: weekShiftId(ti, wd) },
          {
            $set: {
              shiftDate: day, name: t.name, startAt: start, plannedStartAt: start, plannedEndAt: end, untilClose: !t.endTime,
              templateId: t._id, weekStart, slots, assignments, doubleRequests, staffIds: assignments.map((a) => a.userId),
              scheduledBy: idOf.quan ?? null, status: 'SCHEDULED',
            },
          },
          UPSERT,
        );
      }
    }
    return { 'vị trí': POSITIONS.length, 'ca mẫu': TEMPLATES.length, 'ca tuần sau': shifts, 'lượt đăng ký': signups };
  },

  async reset() {
    const [p, t, s] = await Promise.all([
      WorkPosition.deleteMany({ _id: { $in: POSITIONS.map((x) => x._id) } }),
      ShiftTemplate.deleteMany({ _id: { $in: TEMPLATES.map((x) => x._id) } }),
      Shift.deleteMany({ _id: { $in: WEEK_SHIFT_IDS } }),
    ]);
    return { 'vị trí đã xoá': p.deletedCount, 'ca mẫu đã xoá': t.deletedCount, 'ca tuần sau đã xoá': s.deletedCount };
  },
};
