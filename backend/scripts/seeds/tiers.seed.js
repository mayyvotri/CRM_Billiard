import { Customer } from '../../src/models/Customer.js';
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
const CODES = DEMO_TIERS.map((t) => t.customerCode);

export default {
  name: 'tiers',
  description: 'Hạng thành viên: 3 khách mẫu Bạch kim / Vàng sắp tụt hạng / Bạc sắp lên hạng (còn lại Member)',
  dependsOn: ['customers'],

  async seed({ now }) {
    let n = 0;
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
    const res = await Customer.updateMany(
      { customerCode: { $in: CODES } },
      { $set: { customerTier: 'MEMBER', tierPoints: 0, lastActivityAt: null, tierChangedAt: null } },
    );
    return { 'khách về Member': res.modifiedCount };
  },
};
