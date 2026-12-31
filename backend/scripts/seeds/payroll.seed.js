import { PayrollSheet } from '../../src/models/PayrollSheet.js';
import { Setting } from '../../src/models/Setting.js';
import { StaffProfile } from '../../src/models/StaffProfile.js';
import { storeSettingKey } from '../../src/utils/tenant.js';
import { staffIdsOf } from './users.seed.js';

// Dữ liệu mẫu cho màn "Lương nhân viên" (chủ quán) và "Lương" (nhân viên) – Đợt 5, 23/12/2026.
// Đủ trạng thái hiển thị:
//   - Quán: mức ca tối thường 25.000đ/giờ, giờ khuya 22:00 → 06:00, áp dụng từ ngày 1 tháng trước
//     (chỉ ghi khi chủ quán chưa tự đặt mức nào, không đè mức thật).
//   - Huy: nhân viên khuya 30.000đ/giờ → các ngày công 16:00–23:00 (module attendance) chia 6 giờ thường + 1 giờ khuya;
//     có lượt quên tan ca / tăng ca chờ duyệt → hiện "chưa tính".
//   - Quân (quản lý): 26.000đ/giờ, từ ngày 1 tháng sau 28.000đ → hiện "sắp áp dụng".
//   - Các tài khoản nhân viên khác (nếu có) chưa đặt lương → cảnh báo "Chưa đặt lương".
//   - Mức tăng ca chung 40.000đ/giờ (không đè mức thật); Huy có mức riêng 45.000đ/giờ; bảng chốt lương tháng này của Huy đủ các khoản (thưởng, phạt, âm quầy, áo, ứng, ghi chú).
//     Không tạo tháng "đã chốt": chốt là đóng băng lương thật của cả quán, chỉ chủ quán bấm.
// Dòng mẫu có cờ demo: true để reset chỉ xoá đúng dòng mẫu.
const VN = 7 * 3_600_000;
const monthOf = (t) => new Date(t + VN).toISOString().slice(0, 7);
const shift = (m, n) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const RATES_KEY = () => storeSettingKey('payrollRates');
const OVERTIME_KEY = () => storeSettingKey('payrollOvertime');
const KEYS = ['huy', 'quan'];

export default {
  name: 'payroll',
  description: 'Lương theo giờ: mức ca tối thường của quán, Huy nhân viên khuya 30k, Quân 26k (tháng sau 28k)',
  dependsOn: ['users'],

  async seed({ now, staff: accounts }) {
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
    const ot = (await Setting.findById(OVERTIME_KEY()).lean())?.value?.history ?? [];
    if (!ot.some((h) => !h.demo)) await Setting.updateOne({ _id: OVERTIME_KEY() }, { $set: { value: { history: [{ effectiveFrom: from, rate: 40000, demo: true, setAt: new Date(now) }] } } }, { upsert: true });
    const id = await staffIdsOf(KEYS, accounts);
    const wages = {
      huy: [{ effectiveFrom: from, hourlyRate: 30000, overtimeRate: 45000, nightShift: true }],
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
    // Khoản nhập tay của Huy trong tháng này: không đè khoản thật, không đụng bảng đã chốt
    let entries = 0;
    if (id.huy) {
      const key = `entries.${id.huy}`;
      await PayrollSheet.updateOne({ month: m }, { $setOnInsert: { month: m } }, { upsert: true });
      const entry = { bonusExtra: 100000, penalty: 50000, shortage: 23000, shirtHold: 150000, shirtReturn: 0, advance: 300000, note: 'Thế ca An', updatedAt: new Date(now), demo: true };
      entries = (await PayrollSheet.updateOne({ month: m, closedAt: null, $or: [{ [key]: { $exists: false } }, { [`${key}.demo`]: true }] }, { $set: { [key]: entry }, $inc: { rev: 1 } })).matchedCount;
    }
    return { 'mức quán': store, 'nhân viên có lương': staff, 'khoản tháng này': entries };
  },

  async reset({ staff: accounts } = {}) {
    const id = await staffIdsOf(KEYS, accounts);
    const p = await StaffProfile.updateMany({ userId: { $in: Object.values(id) } }, { $unset: { wageHistory: 1 } });
    const doc = await Setting.findById(RATES_KEY()).lean();
    const keep = (doc?.value?.history ?? []).filter((h) => !h.demo);
    let store = 0;
    if (doc && keep.length !== (doc.value?.history ?? []).length) {
      store = 1;
      if (keep.length) await Setting.updateOne({ _id: RATES_KEY() }, { $set: { value: { history: keep } } });
      else await Setting.deleteOne({ _id: RATES_KEY() });
    }
    const ot = await Setting.findById(OVERTIME_KEY()).lean();
    const keepOt = (ot?.value?.history ?? []).filter((h) => !h.demo);
    if (ot && !keepOt.length) await Setting.deleteOne({ _id: OVERTIME_KEY() });
    else if (ot) await Setting.updateOne({ _id: OVERTIME_KEY() }, { $set: { value: { history: keepOt } } });
    // Chỉ gỡ khoản mẫu; bảng tháng nào không còn gì (chưa chốt, chưa có giá tăng ca riêng) thì xoá luôn
    let entries = 0;
    for (const s of await PayrollSheet.find({ closedAt: null }).lean()) {
      const demo = Object.entries(s.entries ?? {}).filter(([, e]) => e.demo).map(([k]) => k);
      if (!demo.length) continue;
      entries += demo.length;
      if (demo.length === Object.keys(s.entries).length && !Object.keys(s.overtimeRates ?? {}).length) await PayrollSheet.deleteOne({ _id: s._id });
      else await PayrollSheet.updateOne({ _id: s._id }, { $unset: Object.fromEntries(demo.map((k) => [`entries.${k}`, 1])), $inc: { rev: 1 } });
    }
    return { 'hồ sơ đã xoá lương': p.modifiedCount, 'mức quán đã xoá': store, 'khoản tháng đã xoá': entries };
  },
};
