import { RewardRedemption } from '../../src/models/RewardRedemption.js';
import { pickupDeadlineOf } from '../../src/services/reward.service.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT, demoCodeRegex } from './_helpers.js';

// Dữ liệu mẫu cho module Redemptions (M13 "Quà của tôi", UC-36..UC-38, UC-66).
// Với mỗi khách trong ctx.customers (--customer): 5 lượt đổi phủ đủ trạng thái hiển thị:
//   2 chờ nhận (1 cái sắp hết hạn) / 1 đã nhận / 1 đã huỷ + hoàn điểm / 1 hết hạn do hệ thống xử lý (EXPIRED).
// Theo quy tắc seed: KHÔNG trừ/hoàn điểm của khách và không ghi sổ điểm (chỉ tạo lượt đổi để xem giao diện).
// Không tạo nhân viên mẫu → lượt "đã nhận" không có tên nhân viên trao quà.

const POCKET = '01 Giờ chơi Bida Pocket tiêu chuẩn';
const COFFEE = 'Cà phê Muối Cung Đình quầy Bar';
const COMBO = 'Combo Bia + Đậu phộng Lounge';
const CAROM = 'Voucher Giảm 50.000đ tổng bill Carom';

// pickupDays khớp seed rewards; createdAt tương đối theo now
export function demoRedemptions(customerCode, now) {
  const code = (n) => `${DEMO_PREFIX}${customerCode}-RED${n}`;
  return [
    { redemptionCode: code(1), reward: POCKET, pointsUsed: 450, pickupDays: 30, createdAt: now - 2 * HOUR, status: 'PENDING' },
    { redemptionCode: code(2), reward: COFFEE, pointsUsed: 180, pickupDays: 7, createdAt: now - 6 * DAY, status: 'PENDING' }, // sắp hết hạn
    { redemptionCode: code(3), reward: COFFEE, pointsUsed: 180, pickupDays: 7, createdAt: now - 10 * DAY, status: 'COMPLETED', verifiedAt: now - 9 * DAY },
    {
      redemptionCode: code(4),
      reward: COMBO,
      pointsUsed: 320,
      pickupDays: 15,
      createdAt: now - 12 * DAY,
      status: 'CANCELLED',
      cancelledAt: now - 11 * DAY,
      cancelReason: 'Khách yêu cầu hủy trước hạn nhận',
      refundedPoints: 320,
    },
    // Hết hạn đã được hệ thống xử lý (M29 "Hết hạn (Đã tự hoàn điểm)") – seed không ghi sổ / không đổi điểm thật
    { redemptionCode: code(5), reward: CAROM, pointsUsed: 200, pickupDays: 1, createdAt: now - 5 * DAY, status: 'EXPIRED', expiredAt: now - 3 * DAY, autoProcessed: true, refundedPoints: 200 },
  ];
}

export default {
  name: 'redemptions',
  description: 'Lượt đổi quà của khách – "Quà của tôi" (--customer)',
  dependsOn: ['rewards'],

  async seed({ now, customers, refs }) {
    let created = 0;
    for (const customer of customers) {
      for (const { reward, pickupDays, createdAt, verifiedAt, cancelledAt, expiredAt, ...data } of demoRedemptions(customer.customerCode, now)) {
        const created_ = new Date(createdAt);
        await RewardRedemption.findOneAndUpdate(
          { redemptionCode: data.redemptionCode },
          {
            $set: {
              cancelReason: '',
              refundedPoints: 0,
              ...data,
              customerId: customer._id,
              rewardId: refs.rewards[reward],
              pickupDeadline: pickupDeadlineOf(created_, pickupDays),
              verifiedAt: verifiedAt ? new Date(verifiedAt) : null,
              cancelledAt: cancelledAt ? new Date(cancelledAt) : null,
              expiredAt: expiredAt ? new Date(expiredAt) : null,
              autoProcessed: false,
              ...(data.autoProcessed ? { autoProcessed: true } : {}),
              createdAt: created_,
              updatedAt: new Date(cancelledAt ?? verifiedAt ?? createdAt),
            },
          },
          // timestamps: false → giữ đúng createdAt quá khứ để hiện "Đã đổi lúc…" và thống kê tháng
          { ...UPSERT, timestamps: false },
        );
        created += 1;
      }
    }
    return { 'lượt đổi quà': created };
  },

  async reset() {
    const { deletedCount } = await RewardRedemption.deleteMany({ redemptionCode: demoCodeRegex() });
    return { 'lượt đổi quà': deletedCount };
  },
};
