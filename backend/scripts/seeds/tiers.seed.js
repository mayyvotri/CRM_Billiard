import { Customer } from '../../src/models/Customer.js';
import { Setting } from '../../src/models/Setting.js';
import { storeSettingKey } from '../../src/utils/tenant.js';
import { DAY } from './_helpers.js';

// Dữ liệu mẫu cho Hạng thành viên (14/12/2026): xếp hạng cho khách mẫu của module customers để giao diện
// thấy đủ trạng thái: Bạch kim, Vàng sắp tụt hạng (gần hết 90 ngày không hoạt động), Bạc sắp lên Vàng, Member.
// Dùng ngưỡng mặc định (0 / 1.000 / 3.000 / 5.000, tụt sau 90 ngày); KHÔNG ghi cấu hình hạng của quán.
// Chỉ sửa các trường hạng của khách mẫu (KH9000xx); reset đưa về Member / 0 điểm xét hạng.

const DEMO_TIERS = [
  { customerCode: 'KH900001', customerTier: 'PLATINUM', tierPoints: 5600, activeDaysAgo: 20 }, // Bạch kim, hoạt động gần đây
  { customerCode: 'KH900002', customerTier: 'GOLD', tierPoints: 3200, activeDaysAgo: 85 }, // Vàng, còn ~5 ngày sẽ tụt hạng
  { customerCode: 'KH900003', customerTier: 'SILVER', tierPoints: 2900, activeDaysAgo: 3 }, // Bạc, thiếu 100 điểm lên Vàng
];
// Khách trong --customer: xếp hạng xoay vòng; giá trị cũ lưu trong settings để reset trả lại đúng
const REAL_TIERS = [['SILVER', 2900, 1], ['GOLD', 3200, 85], ['PLATINUM', 5600, 5], ['MEMBER', 400, 10]];
const FIELDS = ['customerTier', 'tierPoints', 'lastActivityAt', 'tierChangedAt'];
const REAL_KEY = () => storeSettingKey('demoTiers');
const CODES = DEMO_TIERS.map((t) => t.customerCode);

export default {
  name: 'tiers',
  description: 'Hạng thành viên: 3 khách mẫu Bạch kim / Vàng sắp tụt hạng / Bạc sắp lên hạng (còn lại Member)',
  dependsOn: ['customers'],

  async seed({ now, customers }) {
    let n = 0;
    if (customers.length) {
      const saved = (await Setting.findById(REAL_KEY()).lean())?.value ?? {};
      for (const c of customers) {
        const old = await Customer.findById(c._id).lean();
        saved[c._id] ??= Object.fromEntries(FIELDS.map((f) => [f, old[f] ?? null]));
      }
      await Setting.updateOne({ _id: REAL_KEY() }, { $set: { value: saved } }, { upsert: true });
      for (const [i, c] of customers.entries()) {
        const [customerTier, tierPoints, days] = REAL_TIERS[i % REAL_TIERS.length];
        const at = new Date(now - days * DAY);
        await Customer.updateOne({ _id: c._id }, { $set: { customerTier, tierPoints, lastActivityAt: at, tierChangedAt: at } });
        n += 1;
      }
    }
    for (const t of DEMO_TIERS) {
      const at = new Date(now - t.activeDaysAgo * DAY);
      const res = await Customer.updateOne(
        { customerCode: t.customerCode },
        { $set: { customerTier: t.customerTier, tierPoints: t.tierPoints, lastActivityAt: at, tierChangedAt: at } },
      );
      n += res.matchedCount;
    }
    return { 'khách có hạng': n };
  },

  async reset() {
    const doc = await Setting.findById(REAL_KEY()).lean();
    for (const [id, old] of Object.entries(doc?.value ?? {})) await Customer.updateOne({ _id: id }, { $set: old });
    if (doc) await Setting.deleteOne({ _id: REAL_KEY() });
    const res = await Customer.updateMany(
      { customerCode: { $in: CODES } },
      { $set: { customerTier: 'MEMBER', tierPoints: 0, lastActivityAt: null, tierChangedAt: null } },
    );
    return { 'khách về Member': res.modifiedCount };
  },
};
