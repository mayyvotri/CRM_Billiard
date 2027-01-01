import { PointConfig } from '../../src/models/PointConfig.js';
import { PointTransaction } from '../../src/models/PointTransaction.js';
import { Setting } from '../../src/models/Setting.js';
import { storeSettingKey } from '../../src/utils/tenant.js';
import { DAY, UPSERT } from './_helpers.js';

// Dữ liệu mẫu cho cấu hình tích điểm (UC-26/27): nút "Tỷ lệ quy đổi" + dòng "≈ X VNĐ" trên Ví điểm (M10).
// Đủ trạng thái: đã ngừng (INACTIVE, hết hạn), đang hiệu lực (ACTIVE), sắp áp dụng (SCHEDULED, startAt tương lai).
// API GET /me/points/summary chỉ trả cấu hình đang hiệu lực: "[Mẫu] Quy tắc tích điểm hiện hành".
// Màn M24 (Boss): mã DEMO-CFG-0x, nhóm dịch vụ áp dụng, timeline Đã dừng / Đang chạy / Lên lịch.
// Không có dữ liệu theo khách.

// Nhóm dịch vụ tự thêm (settings 'serviceGroups')
const DEMO_GROUP = { code: 'NHOM_DE300001', name: '[Mẫu] Phụ kiện', removed: false };

export function demoPointConfigs(now) {
  return [
    {
      code: 'DEMO-CFG-01',
      name: '[Mẫu] Quy tắc tích điểm cũ',
      conversionAmount: 20000,
      pointsPerUnit: 1,
      minimumEligibleAmount: 0,
      pointValue: 100,
      startAt: new Date(now - 400 * DAY),
      endAt: new Date(now - 60 * DAY),
      eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM'],
      status: 'INACTIVE', // đã kết thúc
    },
    {
      code: 'DEMO-CFG-02',
      name: '[Mẫu] Quy tắc tích điểm hiện hành',
      conversionAmount: 10000,
      pointsPerUnit: 1,
      minimumEligibleAmount: 50000,
      pointValue: 100,
      startAt: new Date(now - 60 * DAY),
      endAt: null,
      eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK', 'FOOD'],
      status: 'ACTIVE', // đang hiệu lực → "10.000đ = 1 điểm", 1 điểm ≈ 100đ
    },
    {
      code: 'DEMO-CFG-03',
      name: '[Mẫu] Khuyến mãi x2 điểm cuối năm',
      conversionAmount: 10000,
      pointsPerUnit: 2,
      minimumEligibleAmount: 50000,
      pointValue: 100,
      startAt: new Date(now + 20 * DAY),
      endAt: new Date(now + 50 * DAY),
      eligibleCategories: ['TABLE_POCKET', 'TABLE_CARAM', 'DRINK', 'FOOD', 'OTHER'],
      status: 'SCHEDULED', // chưa tới startAt → chưa hiệu lực
    },
  ];
}

export default {
  name: 'pointConfigs',
  description: '3 cấu hình tích điểm (ngừng / đang hiệu lực 10.000đ = 1 điểm, 1 điểm ≈ 100đ / sắp áp dụng)',
  dependsOn: [],

  async seed({ now, refs }) {
    const items = demoPointConfigs(now);
    refs.pointConfigs = {};
    for (const data of items) {
      const c = await PointConfig.findOneAndUpdate({ name: data.name }, { $set: data }, UPSERT);
      refs.pointConfigs[data.name] = c._id;
    }
    const key = storeSettingKey('serviceGroups');
    await Setting.updateOne({ _id: key }, { $pull: { value: { code: DEMO_GROUP.code } } });
    await Setting.updateOne({ _id: key }, { $push: { value: DEMO_GROUP } }, { upsert: true });
    return { 'cấu hình tích điểm': items.length, 'nhóm dịch vụ': 1 };
  },

  async reset({ now }) {
    // Cấu hình mẫu đã được giao dịch điểm tham chiếu thì giữ lại (không xoá lịch sử đối soát)
    const demo = await PointConfig.find({ name: { $in: demoPointConfigs(now).map((c) => c.name) } }, { _id: 1, name: 1 });
    let removed = 0;
    const kept = [];
    for (const c of demo) {
      if (await PointTransaction.exists({ pointConfigId: c._id })) kept.push(c.name);
      else {
        await PointConfig.deleteOne({ _id: c._id });
        removed += 1;
      }
    }
    const key = storeSettingKey('serviceGroups');
    const g = await Setting.updateOne({ _id: key }, { $pull: { value: { code: DEMO_GROUP.code } } });
    await Setting.deleteOne({ _id: key, value: { $size: 0 } });
    return { 'nhóm dịch vụ': g.modifiedCount, 'cấu hình tích điểm': removed, ...(kept.length ? { 'giữ lại (đang dùng)': kept.join(', ') } : {}) };
  },
};
