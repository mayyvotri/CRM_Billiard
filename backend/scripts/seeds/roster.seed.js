import mongoose from 'mongoose';
import { ShiftTemplate } from '../../src/models/ShiftTemplate.js';
import { WorkPosition } from '../../src/models/WorkPosition.js';
import { DEMO_PREFIX, UPSERT } from './_helpers.js';

// Dữ liệu mẫu cho màn "Thiết lập ca" (lịch tuần – Đợt 2, 23/12/2026): 2 vị trí + 4 ca mẫu + định biên theo thứ.
// Đủ trạng thái hiển thị:
//   - ca thường (Sáng 08–16, Tối 16–23), ca tới hết khách (Khuya 22:00–), ca qua đêm (Đêm cuối tuần 20:00–02:00);
//   - định biên khác nhau theo thứ (thứ 2–6 ca tối 1 Quầy + 3 Chạy khu, thứ 7–CN 1 Quầy + 5 Chạy khu),
//     ca chỉ làm vài ngày (Khuya: thứ 6–CN), ca chưa đặt định biên (Đêm cuối tuần).
// Quán đã có ca mẫu mẫu này thì không tự tạo 3 ca mặc định nữa; reset xoá hết → lần mở sau tạo lại ca mặc định.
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

export default {
  name: 'roster',
  description: 'Thiết lập ca: 2 vị trí (Quầy, Chạy khu), 4 ca mẫu (thường / tới hết khách / qua đêm / chưa định biên), định biên khác nhau theo thứ',

  async seed() {
    for (const { _id, ...p } of POSITIONS) await WorkPosition.findOneAndUpdate({ _id }, { $set: { ...p, archivedAt: null } }, UPSERT);
    for (const { _id, staffing, ...t } of TEMPLATES) {
      await ShiftTemplate.findOneAndUpdate({ _id }, { $set: { ...t, staffing: sortRows(staffing), archivedAt: null } }, UPSERT);
    }
    return { 'vị trí': POSITIONS.length, 'ca mẫu': TEMPLATES.length };
  },

  async reset() {
    const [p, t] = await Promise.all([
      WorkPosition.deleteMany({ _id: { $in: POSITIONS.map((x) => x._id) } }),
      ShiftTemplate.deleteMany({ _id: { $in: TEMPLATES.map((x) => x._id) } }),
    ]);
    return { 'vị trí đã xoá': p.deletedCount, 'ca mẫu đã xoá': t.deletedCount };
  },
};
