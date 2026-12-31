import mongoose from 'mongoose';
import { Penalty } from '../../src/models/Penalty.js';
import { DAY, HOUR, UPSERT } from './_helpers.js';
import { staffIdsOf } from './users.seed.js';

// Dữ liệu mẫu cho Phạt nhân viên (31/12/2026): khoản thường, khoản đã sửa mức, khoản đã huỷ, khoản phạt quản lý (chủ quán phạt),
// khoản tháng trước. Mã cố định để chạy lại không trùng, reset xoá đúng dòng mẫu.
const oid = (n) => new mongoose.Types.ObjectId(`d3a0c1a80000${String(n).padStart(12, '0')}`);
const IDS = [1, 2, 3, 4, 5].map(oid);
const vnDay = (t) => new Date(t + 7 * HOUR).toISOString().slice(0, 10);

export default {
  name: 'penalty',
  description: 'Phạt nhân viên: Huy bị phạt (thường, đã sửa mức, đã huỷ, tháng trước), quản lý Quân bị chủ quán phạt',
  dependsOn: ['users'],

  async seed({ now, staff }) {
    const id = await staffIdsOf(['huy', 'quan', 'thinh'], staff);
    const today = vnDay(now);
    const first = `${today.slice(0, 7)}-01`;
    const back = (n) => [vnDay(now - n * DAY), first].sort().at(-1); // lùi n ngày nhưng vẫn trong tháng này
    const prev = vnDay(Date.parse(`${first}T12:00:00+07:00`) - 5 * DAY);
    const rows = [
      { userId: id.huy, date: today, amount: 50000, reason: 'Nghe điện thoại trong lúc phục vụ khách' },
      { userId: id.huy, date: back(3), amount: 100000, reason: 'Làm vỡ ly, không báo quản lý', editedBy: id.thinh, editedAt: new Date(now - 2 * DAY) },
      { userId: id.huy, date: back(5), amount: 30000, reason: 'Không mặc đồng phục', cancelledBy: id.thinh, cancelledAt: new Date(now - 4 * DAY) },
      { userId: id.quan, date: back(2), amount: 200000, reason: 'Quên khoá cửa kho' },
      { userId: id.huy, date: prev, amount: 50000, reason: 'Để bàn bẩn khi giao ca' },
    ];
    for (const [i, r] of rows.entries()) {
      await Penalty.findOneAndUpdate({ _id: IDS[i] }, { $set: { createdBy: id.thinh, editedBy: null, editedAt: null, cancelledBy: null, cancelledAt: null, ...r } }, UPSERT);
    }
    return { 'khoản phạt': rows.length };
  },

  async reset() {
    const r = await Penalty.deleteMany({ _id: { $in: IDS } });
    return { 'khoản phạt đã xoá': r.deletedCount };
  },
};
