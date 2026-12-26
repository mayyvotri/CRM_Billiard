import { Setting } from '../../src/models/Setting.js';
import { StaffProfile } from '../../src/models/StaffProfile.js';
import { User } from '../../src/models/User.js';
import { storeSettingKey } from '../../src/utils/tenant.js';
import { DEMO_EMAIL_DOMAIN } from './users.seed.js';

// Dữ liệu mẫu cho màn "Lương nhân viên" (chủ quán) và "Lương" (nhân viên) – Đợt 5, 23/12/2026.
// Đủ trạng thái hiển thị:
//   - Quán: mức ca tối thường 25.000đ/giờ, giờ khuya 22:00 → 06:00, áp dụng từ ngày 1 tháng trước
//     (chỉ ghi khi chủ quán chưa tự đặt mức nào, không đè mức thật).
//   - Huy: nhân viên khuya 30.000đ/giờ → các ngày công 16:00–23:00 (module attendance) chia 6 giờ thường + 1 giờ khuya;
//     có lượt quên tan ca / tăng ca chờ duyệt → hiện "chưa tính".
//   - Quân (quản lý): 26.000đ/giờ, từ ngày 1 tháng sau 28.000đ → hiện "sắp áp dụng".
//   - Các tài khoản nhân viên khác (nếu có) chưa đặt lương → cảnh báo "Chưa đặt lương".
// Dòng mẫu có cờ demo: true để reset chỉ xoá đúng dòng mẫu.
const VN = 7 * 3_600_000;
const monthOf = (t) => new Date(t + VN).toISOString().slice(0, 7);
const shift = (m, n) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const RATES_KEY = () => storeSettingKey('payrollRates');
const demoUsers = () => User.find({ email: { $in: ['huy', 'quan'].map((k) => `${k}${DEMO_EMAIL_DOMAIN}`) } }, { email: 1 }).lean();

export default {
  name: 'payroll',
  description: 'Lương theo giờ: mức ca tối thường của quán, Huy nhân viên khuya 30k, Quân 26k (tháng sau 28k)',
  dependsOn: ['users'],

  async seed({ now }) {
    const m = monthOf(now);
    const from = `${shift(m, -1)}-01`;
    const doc = await Setting.findById(RATES_KEY()).lean();
    const history = doc?.value?.history ?? [];
    let store = 0;
    if (!history.some((h) => !h.demo)) {
      const row = { effectiveFrom: from, eveningRate: 25000, nightStart: '22:00', nightEnd: '06:00', demo: true, setAt: new Date(now) };
      await Setting.updateOne({ _id: RATES_KEY() }, { $set: { value: { history: [row] } } }, { upsert: true });
      store = 1;
    }
    const users = await demoUsers();
    const id = Object.fromEntries(users.map((u) => [u.email.split('@')[0], u._id]));
    const wages = {
      huy: [{ effectiveFrom: from, hourlyRate: 30000, nightShift: true }],
      quan: [
        { effectiveFrom: from, hourlyRate: 26000, nightShift: false },
        { effectiveFrom: `${shift(m, 1)}-01`, hourlyRate: 28000, nightShift: false },
      ],
    };
    let staff = 0;
    for (const [k, rows] of Object.entries(wages)) {
      if (!id[k]) continue;
      const res = await StaffProfile.updateOne({ userId: id[k] }, { $set: { wageHistory: rows.map((r) => ({ ...r, setAt: new Date(now) })) } });
      staff += res.matchedCount;
    }
    return { 'mức quán': store, 'nhân viên có lương': staff };
  },

  async reset() {
    const users = await demoUsers();
    const p = await StaffProfile.updateMany({ userId: { $in: users.map((u) => u._id) } }, { $unset: { wageHistory: 1 } });
    const doc = await Setting.findById(RATES_KEY()).lean();
    const keep = (doc?.value?.history ?? []).filter((h) => !h.demo);
    let store = 0;
    if (doc && keep.length !== (doc.value?.history ?? []).length) {
      store = 1;
      if (keep.length) await Setting.updateOne({ _id: RATES_KEY() }, { $set: { value: { history: keep } } });
      else await Setting.deleteOne({ _id: RATES_KEY() });
    }
    return { 'hồ sơ đã xoá lương': p.modifiedCount, 'mức quán đã xoá': store };
  },
};
