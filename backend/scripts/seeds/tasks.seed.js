import mongoose from 'mongoose';
import { Attendance } from '../../src/models/Attendance.js';
import { Shift } from '../../src/models/Shift.js';
import { Task } from '../../src/models/Task.js';
import { TaskTemplate } from '../../src/models/TaskTemplate.js';
import { ShiftTemplate } from '../../src/models/ShiftTemplate.js';
import { WorkPosition } from '../../src/models/WorkPosition.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT } from './_helpers.js';
import { staffIdsOf } from './users.seed.js';

// Dữ liệu mẫu cho Nhiệm vụ (28/12/2026, sửa theo khu vực 01/01/2027). Đủ trạng thái:
//   - Mặc định mỗi ngày: "Quét và lau sàn" (mọi người trong ca, hôm qua Huy chưa làm), "Đổi nước 2 khu" (cần 2 khu mà chỉ có 1 người, chờ đánh giá),
//     "Dọn nhà vệ sinh" (Huy báo khách đông không làm kịp)
//   - Quản lý giao: "Vệ sinh máy lạnh" chờ đánh giá, "Kiểm kho nước" chưa giao, "Giặt rèm" hôm qua An không vào ca nên phải giao lại, "Thay bóng đèn" đã xong
//   - Nhiệm vụ thêm: "Lau kính" cần 2 người mới có 1 nhận, "Đánh bóng gậy" hôm qua chưa ai nhận, "Lau đèn bàn" phải làm lại (hôm qua xong 80%), "Trang trí quán" ngày mai
// Ca riêng của module: đang diễn ra, có Huy + An. Tài khoản thật (--staff): cả hai đang chấm công trong ca này.
const oid = (n) => new mongoose.Types.ObjectId(`d3a07a5c0000${String(n).padStart(12, '0')}`);
const VN = 7 * HOUR;
const vnDay = (t) => new Date(t + VN).toISOString().slice(0, 10);
const vnTime = (t) => new Date(t + VN).toISOString().slice(11, 16);
const SHIFT = `${DEMO_PREFIX}Ca nhiệm vụ`;
const TPL = oid(80); // ca mẫu riêng, đã lưu trữ để không chen vào Thiết lập ca
const TEMPLATES = [
  { name: 'Quét và lau sàn', description: 'Cả khu POCKET và CARAM', mandatory: true, repeat: 'DAILY', reward: 0, needed: 1 },
  { name: 'Lau kính', description: 'Kính mặt tiền, cả trong lẫn ngoài', mandatory: false, repeat: 'MANUAL', reward: 5000, needed: 2 },
  { name: 'Đánh bóng gậy', description: null, mandatory: false, repeat: 'MANUAL', reward: 10000, needed: 1 },
  { name: 'Vệ sinh máy lạnh', description: 'Tháo lưới lọc, rửa và phơi khô', mandatory: true, repeat: 'MANUAL', reward: 20000, needed: 1 },
  { name: 'Đổi nước 2 khu', description: 'Mỗi khu 1 người', mandatory: true, repeat: 'DAILY', reward: 0, needed: 2, areas: 2 },
  { name: 'Lau đèn bàn', description: null, mandatory: false, repeat: 'MANUAL', reward: 8000, needed: 1 },
  { name: 'Dọn nhà vệ sinh', description: null, mandatory: true, repeat: 'DAILY', reward: 0, needed: 1 },
  { name: 'Kiểm kho nước', description: 'Đếm và ghi vào sổ', mandatory: true, repeat: 'MANUAL', reward: 10000, needed: 1 },
  { name: 'Trang trí quán', description: null, mandatory: false, repeat: 'MANUAL', reward: 20000, needed: 2 },
  { name: 'Giặt rèm', description: null, mandatory: true, repeat: 'MANUAL', reward: 0, needed: 1 },
  { name: 'Thay bóng đèn', description: null, mandatory: true, repeat: 'MANUAL', reward: 10000, needed: 1 },
];
const ATTENDANCE_IDS = [oid(95), oid(96)];
const TEMPLATE_IDS = TEMPLATES.map((_, i) => oid(i + 1));

export default {
  name: 'tasks',
  description: 'Nhiệm vụ: mặc định theo khu, thiếu người, quản lý giao, nhiệm vụ thêm có thưởng, chưa ai nhận, làm lại, chờ đánh giá, báo không kịp, xong 80%, chưa làm',
  dependsOn: ['users'],

  async seed({ now, staff }) {
    const id = await staffIdsOf(['an', 'huy', 'thinh'], staff);
    const start = new Date(now - 2 * HOUR);
    const today = vnDay(start.getTime());
    const [spot] = await WorkPosition.find({ archivedAt: null }).sort({ sortOrder: 1 }).limit(1).lean(); // Huy và An cùng đứng khu đầu tiên của quán
    const areas = (n) => (n && spot ? WorkPosition.find({ archivedAt: null }).sort({ sortOrder: 1 }).limit(n).lean() : []);
    const crew = [id.huy, id.an].filter(Boolean);
    await ShiftTemplate.findOneAndUpdate({ _id: TPL }, { $set: { name: SHIFT, startTime: vnTime(start.getTime()), endTime: vnTime(now + 5 * HOUR), archivedAt: new Date(now) } }, UPSERT);
    await Shift.findOneAndUpdate(
      { _id: oid(90) },
      {
        $set: {
          code: `${DEMO_PREFIX}CA-NV`, name: SHIFT, templateId: TPL, shiftDate: today, startAt: start, plannedStartAt: start, plannedEndAt: new Date(now + 5 * HOUR), staffIds: crew,
          assignments: spot ? crew.map((userId) => ({ userId, positionId: spot._id })) : [], scheduledBy: id.thinh, status: 'SCHEDULED',
        },
      },
      UPSERT,
    );
    if (staff) {
      for (const [i, userId] of [id.huy, id.an].entries()) {
        // Đang có lượt chấm công thật chưa tan ca thì giữ nguyên
        if (!userId || (await Attendance.exists({ _id: { $ne: ATTENDANCE_IDS[i] }, userId, status: 'OPEN' }))) continue;
        await Attendance.findOneAndUpdate(
          { _id: ATTENDANCE_IDS[i] },
          { $set: { userId, workDate: today, shiftId: oid(90), shiftName: SHIFT, plannedStartAt: start, plannedEndAt: new Date(now + 5 * HOUR), checkInAt: start, checkOutAt: null, workedMinutes: 0, overtimeMinutes: 0, flags: [], status: 'OPEN' } },
          UPSERT,
        );
      }
    }
    const contents = await Promise.all(TEMPLATES.map(async ({ areas: n, ...t }) => ({ ...t, positions: (await areas(n)).map((p) => ({ positionId: p._id, name: p.name })) })));
    for (const [i, t] of contents.entries()) await TaskTemplate.findOneAndUpdate({ _id: TEMPLATE_IDS[i] }, { $set: { ...t, shiftTemplateIds: [], createdBy: id.thinh, archivedAt: null } }, UPSERT);

    const taker = (userId, status, o = {}) => ({ userId, status, at: start, assignedBy: null, reportedAt: status === 'TAKEN' ? null : new Date(now), reviewedBy: status === 'APPROVED' ? id.thinh : null, reviewedAt: status === 'APPROVED' ? new Date(now) : null, percent: null, amount: null, excuseReason: null, note: null, ...o });
    const auto = { auto: true, told: true };
    const given = { assignedBy: id.thinh };
    const inShift = { shiftId: oid(90), shiftDate: today, shiftName: SHIFT };
    const yesterday = vnDay(start.getTime() - DAY);
    const before = { shiftId: oid(91), shiftDate: yesterday, shiftName: SHIFT };
    const closed = (status) => ({ status, closedAt: new Date(now - 6 * HOUR) });
    const put = (i, day, o = {}) => {
      const daily = TEMPLATES[i].repeat === 'DAILY';
      return Task.findOneAndUpdate(
        { templateId: TEMPLATE_IDS[i], periodKey: `${daily ? 'day' : 'plan'}:${day}:${TPL}` },
        {
          $set: {
            ...contents[i], fromDate: day, toDate: day, shiftTemplateId: TPL, shiftTemplateName: SHIFT, plannedAt: daily ? null : new Date(now),
            status: 'OPEN', shiftId: null, shiftDate: null, shiftName: null, takers: [], misses: [], dropped: [], noAuto: [], closedAt: null, ...o,
          },
        },
        UPSERT,
      );
    };
    await put(0, today, { ...inShift, takers: crew.map((u) => taker(u, 'TAKEN', auto)) });
    await put(0, yesterday, { ...closed('MISSED'), misses: [{ userId: id.huy, state: 'MISSED', shiftId: oid(91), shiftDate: yesterday, shiftName: SHIFT, at: new Date(now - 10 * HOUR), reason: null, reviewedBy: null }] });
    await put(1, today, id.an ? { ...inShift, takers: [taker(id.an, 'TAKEN')] } : {});
    await put(2, yesterday, closed('MISSED'));
    await put(3, today, { ...inShift, takers: [taker(id.huy, 'REPORTED', given)] });
    await put(4, today, { ...inShift, takers: [taker(id.huy, 'REPORTED', auto)] });
    await put(5, today, { ...inShift, takers: [taker(id.huy, 'TAKEN', { note: 'Còn bụi ở 2 bàn cuối' })] });
    await put(5, yesterday, { ...before, takers: [taker(id.huy, 'APPROVED', { percent: 80, amount: 6400 })], ...closed('DONE') });
    await put(6, today, { ...inShift, takers: [taker(id.huy, 'EXCUSE', { ...auto, excuseReason: 'Khách đông, không rời quầy được' })] });
    await put(8, vnDay(start.getTime() + DAY));
    if (id.an) await put(9, yesterday, { ...closed('MISSED'), dropped: [{ userId: id.an, shiftDate: yesterday, shiftName: SHIFT }] });
    await put(10, yesterday, { ...before, takers: [taker(id.huy, 'APPROVED', { ...given, percent: 100, amount: 10000 })], ...closed('DONE') });
    return { 'nhiệm vụ': TEMPLATES.length, 'việc cụ thể': 11 };
  },

  async reset() {
    const t = await Task.deleteMany({ templateId: { $in: TEMPLATE_IDS } });
    const p = await TaskTemplate.deleteMany({ _id: { $in: TEMPLATE_IDS } });
    await Attendance.deleteMany({ _id: { $in: ATTENDANCE_IDS } });
    await Shift.deleteOne({ _id: oid(90) });
    await ShiftTemplate.deleteOne({ _id: TPL });
    return { 'việc đã xoá': t.deletedCount, 'nhiệm vụ đã xoá': p.deletedCount };
  },
};
