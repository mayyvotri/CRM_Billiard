import mongoose from 'mongoose';
import { Shift } from '../../src/models/Shift.js';
import { Task } from '../../src/models/Task.js';
import { TaskTemplate } from '../../src/models/TaskTemplate.js';
import { User } from '../../src/models/User.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT } from './_helpers.js';
import { DEMO_EMAIL_DOMAIN } from './users.seed.js';

// Dữ liệu mẫu cho Nhiệm vụ (28/12/2026). Đủ trạng thái:
//   - Đang mở: bắt buộc mỗi ngày chưa ai nhận · tự nguyện có thưởng · cần 2 người mới có 1 · quá 3 ngày thành bắt buộc
//     · đang làm lại (bị trả) · chờ đánh giá · báo khách đông không làm kịp
//   - Đã đóng: xong 80% (thưởng × 80% vào lương Huy) · chưa làm (tính vào chỉ tiêu của Huy).
//   - Việc bắt buộc chưa ai làm sẽ được hệ thống tự chia khi mở app và người trong ca đã chấm công.
// Ca riêng của module: đang diễn ra, có Huy + Quân.
const oid = (n) => new mongoose.Types.ObjectId(`d3a07a5c0000${String(n).padStart(12, '0')}`);
const VN = 7 * HOUR;
const vnDay = (t) => new Date(t + VN).toISOString().slice(0, 10);
const SHIFT = `${DEMO_PREFIX}Ca nhiệm vụ`;
const TEMPLATES = [
  { name: 'Quét và lau sàn', description: 'Cả khu POCKET và CARAM', mandatory: true, repeat: 'DAILY', reward: 0, needed: 1 },
  { name: 'Lau kính', description: 'Kính mặt tiền, cả trong lẫn ngoài', mandatory: false, repeat: 'DAILY', reward: 5000, needed: 2 },
  { name: 'Đánh bóng gậy', description: null, mandatory: false, repeat: 'DAILY', reward: 10000, needed: 1 },
  { name: 'Vệ sinh máy lạnh', description: 'Tháo lưới lọc, rửa và phơi khô', mandatory: true, repeat: 'WEEKLY', reward: 20000, needed: 1 },
  { name: 'Sắp xếp kho', description: null, mandatory: false, repeat: 'WEEKLY', reward: 15000, needed: 1 },
  { name: 'Lau đèn bàn', description: null, mandatory: false, repeat: 'DAILY', reward: 8000, needed: 1 },
  { name: 'Dọn nhà vệ sinh', description: null, mandatory: true, repeat: 'DAILY', reward: 0, needed: 1 },
];
const TEMPLATE_IDS = TEMPLATES.map((_, i) => oid(i + 1));

export default {
  name: 'tasks',
  description: 'Nhiệm vụ: bắt buộc, tự nguyện có thưởng, cần 2 người, quá 3 ngày, làm lại, chờ đánh giá, báo không kịp, xong 80%, chưa làm',
  dependsOn: ['users'],

  async seed({ now }) {
    const users = await User.find({ email: { $in: ['quan', 'huy', 'thinh'].map((k) => `${k}${DEMO_EMAIL_DOMAIN}`) } }, { email: 1 }).lean();
    const id = Object.fromEntries(users.map((u) => [u.email.split('@')[0], u._id]));
    const today = vnDay(now);
    const start = new Date(now - 2 * HOUR);
    await Shift.findOneAndUpdate(
      { _id: oid(90) },
      { $set: { code: `${DEMO_PREFIX}CA-NV`, name: SHIFT, shiftDate: vnDay(start.getTime()), startAt: start, plannedStartAt: start, plannedEndAt: new Date(now + 5 * HOUR), staffIds: [id.huy, id.quan], scheduledBy: id.thinh, status: 'SCHEDULED' } },
      UPSERT,
    );
    for (const [i, t] of TEMPLATES.entries()) await TaskTemplate.findOneAndUpdate({ _id: TEMPLATE_IDS[i] }, { $set: { ...t, date: null, createdBy: id.thinh, archivedAt: null } }, UPSERT);

    const taker = (userId, status, o = {}) => ({ userId, status, at: start, assignedBy: null, reportedAt: status === 'TAKEN' ? null : new Date(now), reviewedBy: status === 'APPROVED' ? id.thinh : null, reviewedAt: status === 'APPROVED' ? new Date(now) : null, percent: null, amount: null, excuseReason: null, note: null, ...o });
    const inShift = { shiftId: oid(90), shiftDate: vnDay(start.getTime()), shiftName: SHIFT };
    const put = (i, day, o = {}) => {
      const { name, description, repeat, reward, needed, mandatory } = TEMPLATES[i];
      return Task.findOneAndUpdate(
        { templateId: TEMPLATE_IDS[i], periodKey: day },
        {
          $set: {
            name, description, repeat, reward, needed, mandatory, mandatoryAt: null, fromDate: day, toDate: mandatory ? day : null,
            status: 'OPEN', shiftId: null, shiftDate: null, shiftName: null, takers: [], misses: [], noAuto: [], closedAt: null, ...o,
          },
        },
        UPSERT,
      );
    };
    const ago = (n) => vnDay(now - n * DAY);
    const monday = vnDay(now - (((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) * DAY));
    await put(0, today);
    await put(0, ago(1), { status: 'MISSED', closedAt: new Date(now - 6 * HOUR), misses: [{ userId: id.huy, state: 'MISSED', shiftId: oid(91), shiftDate: ago(1), shiftName: SHIFT, at: new Date(now - 10 * HOUR), reason: null, reviewedBy: null }] });
    await put(1, today, { ...inShift, takers: [taker(id.quan, 'TAKEN')] });
    await put(2, ago(4), { mandatoryAt: new Date(now - DAY) });
    await put(3, monday, { toDate: vnDay(Date.parse(`${monday}T00:00:00+07:00`) + 6 * DAY), ...inShift, takers: [taker(id.huy, 'REPORTED')] });
    await put(4, monday, { fromDate: today });
    await put(5, today, { ...inShift, takers: [taker(id.huy, 'TAKEN', { note: 'Còn bụi ở 2 bàn cuối' })] });
    await put(5, ago(1), { shiftId: oid(91), shiftDate: ago(1), shiftName: SHIFT, takers: [taker(id.huy, 'APPROVED', { percent: 80, amount: 6400 })], status: 'DONE', closedAt: new Date(now - 20 * HOUR) });
    await put(6, today, { ...inShift, takers: [taker(id.huy, 'EXCUSE', { excuseReason: 'Khách đông, không rời quầy được' })] });
    return { 'nhiệm vụ': TEMPLATES.length, 'việc cụ thể': 9 };
  },

  async reset() {
    const t = await Task.deleteMany({ templateId: { $in: TEMPLATE_IDS } });
    const p = await TaskTemplate.deleteMany({ _id: { $in: TEMPLATE_IDS } });
    await Shift.deleteOne({ _id: oid(90) });
    return { 'việc đã xoá': t.deletedCount, 'nhiệm vụ đã xoá': p.deletedCount };
  },
};
