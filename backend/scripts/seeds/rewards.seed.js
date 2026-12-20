import { Reward } from '../../src/models/Reward.js';
import { RewardRedemption } from '../../src/models/RewardRedemption.js';
import { DAY, UPSERT, demoCodeRegex } from './_helpers.js';

// Dữ liệu mẫu cho module Rewards (UC-34 "Quà gợi ý cho bạn", M13 danh mục đổi quà).
// Đủ trạng thái hiển thị: đổi được / chưa đủ điểm / hết quà / có thời hạn; đủ 4 khoảng điểm
// (<200, 200–500, 500–1.000, >1.000) và nhiều hạn nhận (pickupDays) khác nhau.
// ctx.refs.rewards[tên] = _id cho module redemptions.
// M29: có danh mục, 1 quà tạm ẩn, 1 quà giới hạn 1 lần/tháng. autoRefundOnExpiry = false cho MỌI quà mẫu:
// job hết hạn (UC-66) không tự hoàn điểm cho lượt đổi mẫu → seed không làm đổi điểm của khách thật.

export function demoRewards(now) {
  return [
    {
      name: 'Cà phê Muối Cung Đình quầy Bar',
      category: 'DRINK',
      description: 'Hạt Arabica Cầu Đất, lớp kem mặn béo ngậy độc quyền.',
      requiredPoints: 180,
      quantity: 50,
      remainingQuantity: 42,
      conditions: 'Nhận tại quầy bar trong ngày đổi.',
      pickupDays: 7,
    },
    {
      name: 'Voucher Giảm 50.000đ tổng bill Carom',
      category: 'CASH_VOUCHER',
      description: 'Áp dụng trực tiếp vào tiền giờ hoặc đồ ăn nhẹ khi mở bàn Carom.',
      requiredPoints: 200,
      quantity: 20,
      remainingQuantity: 0, // hết quà
      conditions: 'Mỗi hóa đơn dùng 1 voucher.',
      pickupDays: 30,
    },
    {
      name: '01 Giờ chơi Bida Pocket tiêu chuẩn',
      category: 'TABLE_TIME',
      description: 'Áp dụng cho toàn bộ bàn thi đấu 9 lỗ tại cụm sảnh chính.',
      requiredPoints: 450,
      quantity: 30,
      remainingQuantity: 18,
      conditions: 'Đặt bàn trước tối thiểu 2 giờ.',
      pickupDays: 30,
    },
    {
      name: 'Combo Bia + Đậu phộng Lounge',
      category: 'DRINK',
      description: 'Ưu đãi giới hạn trong tháng, phục vụ tại khu Lounge.',
      requiredPoints: 320,
      quantity: 40,
      remainingQuantity: 25,
      startAt: new Date(now - DAY),
      endAt: new Date(now + 30 * DAY), // có thời hạn
      conditions: 'Chỉ dành cho khách trên 18 tuổi.',
      pickupDays: 15,
      limitCount: 2, // mỗi khách 2 lần / tuần (lượt đã hủy không tính)
      limitPeriod: 'WEEK',
    },
    {
      name: 'Găng tay Bida Predator',
      category: 'ACCESSORY',
      description: 'Chất liệu vải co giãn thoáng khí, chống bám mồ hôi.',
      requiredPoints: 1850,
      quantity: 10,
      remainingQuantity: 3,
      conditions: 'Nhận tại quầy lễ tân.',
      pickupDays: 14,
    },
    {
      name: 'Gậy Bida Carbon phiên bản giới hạn',
      category: 'ACCESSORY',
      description: 'Phần quà cao cấp cho hội viên tích lũy lâu năm.',
      requiredPoints: 12000,
      quantity: 2,
      remainingQuantity: 2,
      conditions: 'Liên hệ quản lý để nhận quà.',
      pickupDays: 30,
      limitCount: 1, // giới hạn mỗi khách 1 lần / tháng
      limitPeriod: 'MONTH',
    },
    {
      name: '[Mẫu] Lơ xanh Taom Pyro (tạm ẩn)',
      category: 'ACCESSORY',
      description: 'Quà đang tạm ẩn khỏi app (M29 "Đang tạm ẩn").',
      requiredPoints: 600,
      quantity: 15,
      remainingQuantity: 8,
      conditions: '',
      pickupDays: 14,
      status: 'INACTIVE',
    },
  ];
}

export default {
  name: 'rewards',
  description: 'Danh mục quà đổi điểm',
  dependsOn: [],

  async seed({ now, refs }) {
    const items = demoRewards(now);
    refs.rewards = {};
    for (const data of items) {
      const r = await Reward.findOneAndUpdate(
        { name: data.name },
        { $set: { startAt: null, endAt: null, status: 'ACTIVE', limitCount: null, limitPeriod: 'MONTH', ...data, autoRefundOnExpiry: false } },
        UPSERT,
      );
      refs.rewards[data.name] = r._id;
    }
    return { quà: items.length };
  },

  async reset({ now }) {
    // Quà mẫu đang được lượt đổi THẬT tham chiếu thì giữ lại (lượt đổi mẫu DEMO- do module redemptions xoá trước)
    const demo = await Reward.find({ name: { $in: demoRewards(now).map((r) => r.name) } }, { _id: 1, name: 1 });
    let removed = 0;
    const kept = [];
    for (const r of demo) {
      const inUse = await RewardRedemption.exists({ rewardId: r._id, redemptionCode: { $not: demoCodeRegex() } });
      if (inUse) kept.push(r.name);
      else {
        await Reward.deleteOne({ _id: r._id });
        removed += 1;
      }
    }
    return { quà: removed, ...(kept.length ? { 'giữ lại (đang dùng)': kept.join(', ') } : {}) };
  },
};
