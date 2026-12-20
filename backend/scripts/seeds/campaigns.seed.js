import { Campaign } from '../../src/models/Campaign.js';
import { CampaignVoucher } from '../../src/models/CampaignVoucher.js';
import { DAY, HOUR, MINUTE, UPSERT } from './_helpers.js';

// Dữ liệu mẫu cho module Campaigns (UC-43 banner "Sự kiện nổi bật", M26/M27 quản lý chiến dịch).
// Đủ trạng thái hiển thị: ACTIVE (FREE), ACTIVE (POINTS), UPCOMING (có khung giờ vàng), SOLD_OUT, ENDED, DRAFT.
// Mã DEMO-CMP-xx (mã thật tự sinh CMP-<năm>-<nnn> từ counters, seed không sửa counters).
// Thời gian tính theo `now` → chạy lại là làm mới đồng hồ đếm ngược.
// Cần mẫu voucher từ module vouchers (ctx.refs.vouchers).

export function demoCampaigns(now) {
  return [
    {
      code: 'DEMO-CMP-01',
      name: 'Giải đấu Pocket hè 2026 · Tích điểm x2 giờ vàng',
      description: 'Nhân đôi điểm thưởng khi nhận bàn từ 13:00 – 18:00. Nhận ngay voucher giảm 50.000đ giờ chơi.',
      claimMode: 'FREE',
      announceAt: new Date(now - 3 * DAY),
      claimStartAt: new Date(now - 2 * DAY),
      claimEndAt: new Date(now + 4 * DAY + 12 * HOUR + 45 * MINUTE),
      maxClaimsPerCustomer: 1,
      allocations: [{ voucher: 'pocket50k', totalQuantity: 100, claimedQuantity: 40 }],
    },
    {
      code: 'DEMO-CMP-02',
      name: 'Carom cuối tuần · Đổi điểm lấy ưu đãi',
      description: 'Dùng 300 điểm đổi voucher giảm 10% hóa đơn Carom, tối đa 2 lần mỗi khách.',
      claimMode: 'POINTS',
      pointsRequired: 300,
      announceAt: new Date(now - DAY),
      claimStartAt: new Date(now - 12 * HOUR),
      claimEndAt: new Date(now + 10 * DAY),
      maxClaimsPerCustomer: 2,
      allocations: [{ voucher: 'carom10', totalQuantity: 50, claimedQuantity: 8 }],
    },
    {
      code: 'DEMO-CMP-03',
      name: 'Sinh nhật CLB Điểm Hẹn',
      description: 'Mừng sinh nhật CLB: tặng cà phê muối cho mọi hội viên. Mở nhận sau 2 ngày nữa!',
      claimMode: 'FREE',
      announceAt: new Date(now - 6 * HOUR),
      claimStartAt: new Date(now + 2 * DAY),
      claimEndAt: new Date(now + 9 * DAY),
      maxClaimsPerCustomer: 1,
      flashDrop: { enabled: true, openTime: '14:00', closeTime: '18:00', weekdays: [1, 2, 3, 4, 5] }, // khung giờ vàng T2–T6
      allocations: [{ voucher: 'coffee', totalQuantity: 200, claimedQuantity: 0 }],
    },
    {
      code: 'DEMO-CMP-04',
      name: 'Flash sale giờ vàng Pocket',
      description: 'Suất voucher giờ vàng đã được nhận hết, hẹn bạn đợt sau.',
      claimMode: 'FREE',
      announceAt: new Date(now - 2 * DAY),
      claimStartAt: new Date(now - DAY),
      claimEndAt: new Date(now + 5 * DAY),
      maxClaimsPerCustomer: 1,
      allocations: [{ voucher: 'pocket50k', totalQuantity: 30, claimedQuantity: 30 }], // hết suất
    },
    {
      code: 'DEMO-CMP-05',
      name: 'Tuần lễ khai trương CLB',
      description: 'Tặng cà phê muối mừng khai trương (đã kết thúc).',
      claimMode: 'FREE',
      announceAt: new Date(now - 40 * DAY),
      claimStartAt: new Date(now - 40 * DAY),
      claimEndAt: new Date(now - 25 * DAY),
      maxClaimsPerCustomer: 1,
      allocations: [{ voucher: 'coffee', totalQuantity: 80, claimedQuantity: 64 }],
    },
    {
      code: 'DEMO-CMP-06',
      name: '[Mẫu] Săn voucher Carom tháng sau (nháp)',
      description: 'Bản nháp từ wizard, chưa công bố.',
      status: 'DRAFT',
      claimMode: 'POINTS',
      pointsRequired: 150,
      claimStartAt: new Date(now + 20 * DAY),
      claimEndAt: new Date(now + 35 * DAY),
      maxClaimsPerCustomer: 1,
      draft: { voucher: 'carom10', totalQuantity: 100 },
      allocations: [],
    },
  ];
}

export default {
  name: 'campaigns',
  description: 'Chương trình phát voucher + hạn mức voucher',
  dependsOn: ['vouchers'],

  async seed({ now, refs }) {
    const items = demoCampaigns(now);
    let allocations = 0;
    for (const { allocations: allocs, draft, ...data } of items) {
      // Mẫu + tổng số lượng lưu trên chiến dịch (wizard M27); chiến dịch đã công bố lấy theo hạn mức đầu tiên
      const main = draft ?? (allocs[0] && { voucher: allocs[0].voucher, totalQuantity: allocs[0].totalQuantity });
      const c = await Campaign.findOneAndUpdate(
        { name: data.name },
        {
          $set: {
            pointsRequired: 0,
            status: 'PUBLISHED',
            publishedAt: data.status === 'DRAFT' ? null : data.announceAt,
            flashDrop: { enabled: false, openTime: null, closeTime: null, weekdays: [] },
            ...data,
            voucherId: main ? refs.vouchers[main.voucher] : null,
            totalQuantity: main?.totalQuantity ?? null,
          },
        },
        UPSERT,
      );
      for (const a of allocs) {
        await CampaignVoucher.findOneAndUpdate(
          { campaignId: c._id, voucherId: refs.vouchers[a.voucher] },
          {
            $set: {
              totalQuantity: a.totalQuantity,
              claimedQuantity: a.claimedQuantity,
              remainingQuantity: a.totalQuantity - a.claimedQuantity,
            },
          },
          UPSERT,
        );
        allocations += 1;
      }
    }
    return { 'chiến dịch': items.length, 'hạn mức voucher': allocations };
  },

  async reset({ now }) {
    const ids = (await Campaign.find({ name: { $in: demoCampaigns(now).map((c) => c.name) } }, { _id: 1 })).map((c) => c._id);
    const alloc = await CampaignVoucher.deleteMany({ campaignId: { $in: ids } });
    const camps = await Campaign.deleteMany({ _id: { $in: ids } });
    return { 'chiến dịch': camps.deletedCount, 'hạn mức voucher': alloc.deletedCount };
  },
};
