import { Types } from 'mongoose';
import { Campaign } from '../../src/models/Campaign.js';
import { CampaignClaim } from '../../src/models/CampaignClaim.js';
import { CampaignVoucher } from '../../src/models/CampaignVoucher.js';
import { CustomerVoucher } from '../../src/models/CustomerVoucher.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT } from './_helpers.js';

// Dữ liệu mẫu cho màn M28 "Chi tiết chiến dịch & quản lý voucher" (UC-49, UC-51).
// Chiến dịch riêng DEMO-CMP-07 (đổi 200 điểm, khung giờ vàng 14:00–18:00) + 6 khách mẫu KH9000xx đã nhận,
// đủ trạng thái: Chưa sử dụng, Đã sử dụng tại POS, Đã khóa (mở khóa lại được), Đã hủy (đã hoàn điểm), Hết hạn.
// Tồn kho khớp bảng người nhận: tổng 8, đã phát 6 → còn 2 (cảnh báo sắp hết lượt).
// Seed KHÔNG trừ / hoàn điểm khách và không ghi sổ điểm. Người khóa = null (không tạo tài khoản mẫu).

const CODE = 'DEMO-CMP-07';
const NAME = '[Mẫu] Săn voucher giờ vàng Pocket (có người nhận)';
// [mã khách, phút sau 14:00 VN, trạng thái, số ngày trước]
const RECIPIENTS = [
  ['KH900001', 5, 'AVAILABLE', 1],
  ['KH900002', 15, 'REDEEMED', 2],
  ['KH900003', 40, 'LOCKED', 2],
  ['KH900004', 70, 'CANCELLED', 3],
  ['KH900008', 10, 'AVAILABLE', 3],
  ['KH900009', 130, 'AVAILABLE', 20], // đã quá hạn dùng 14 ngày → Hết hạn
];
const voucherCode = (n) => `${DEMO_PREFIX}VC-${CODE}-${n}`;

// 14:00 giờ VN của ngày (now − days) + phút
function vnAt(now, days, minutes) {
  const vn = new Date(now - days * DAY + 7 * HOUR);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate(), 14, minutes) - 7 * HOUR);
}

export default {
  name: 'campaignRecipients',
  description: 'Chiến dịch mẫu DEMO-CMP-07 có 6 người nhận voucher đủ trạng thái (M28)',
  dependsOn: ['customers', 'vouchers'],

  async seed({ now, refs }) {
    const voucherId = refs.vouchers.pocket50k;
    const c = await Campaign.findOneAndUpdate(
      { code: CODE },
      {
        $set: {
          name: NAME,
          description: 'Dữ liệu mẫu cho màn chi tiết chiến dịch.',
          claimMode: 'POINTS',
          pointsRequired: 200,
          voucherId,
          totalQuantity: 8,
          maxClaimsPerCustomer: 1,
          status: 'PUBLISHED',
          publishedAt: new Date(now - 25 * DAY),
          announceAt: new Date(now - 25 * DAY),
          claimStartAt: new Date(now - 25 * DAY),
          claimEndAt: new Date(now + 20 * DAY),
          noEndDate: false,
          paused: false,
          flashDrop: { enabled: true, openTime: '14:00', closeTime: '18:00', weekdays: [1, 2, 3, 4, 5, 6, 7] },
        },
      },
      UPSERT,
    );
    await CampaignVoucher.findOneAndUpdate({ campaignId: c._id, voucherId }, { $set: { totalQuantity: 8, claimedQuantity: RECIPIENTS.length, remainingQuantity: 8 - RECIPIENTS.length } }, UPSERT);
    for (const [i, [code, minutes, status, days]] of RECIPIENTS.entries()) {
      const customerId = refs.customers[code];
      const at = vnAt(now, days, minutes);
      const locked = status === 'LOCKED' || status === 'CANCELLED';
      const cv = await CustomerVoucher.findOneAndUpdate(
        { voucherCode: voucherCode(i + 1) },
        {
          $set: {
            customerId,
            voucherId,
            campaignId: c._id,
            claimMode: 'POINTS',
            pointsUsed: 200,
            status,
            issuedAt: at,
            expiresAt: new Date(at.getTime() + 14 * DAY),
            usedAt: status === 'REDEEMED' ? new Date(at.getTime() + 3 * HOUR) : null,
            lockedAt: locked ? new Date(at.getTime() + DAY) : null,
            lockedBy: null,
            lockReasonType: status === 'LOCKED' ? 'FRAUD' : status === 'CANCELLED' ? 'CUSTOMER_REQUEST' : null,
            lockNote: status === 'LOCKED' ? '[Mẫu] Nghi gian lận đa tài khoản' : status === 'CANCELLED' ? '[Mẫu] Khách yêu cầu hủy' : '',
            refundedPoints: status === 'CANCELLED' ? 200 : 0,
            lockHistory: locked ? [{ action: 'LOCK', at: new Date(at.getTime() + DAY), by: null, reasonType: status === 'LOCKED' ? 'FRAUD' : 'CUSTOMER_REQUEST', note: '', refundedPoints: status === 'CANCELLED' ? 200 : 0 }] : [],
          },
        },
        UPSERT,
      );
      await CampaignClaim.findOneAndUpdate({ campaignId: c._id, customerId, claimSeq: 1 }, { $set: { customerVoucherId: cv._id, claimedAt: at } }, UPSERT);
    }
    return { 'chiến dịch': 1, 'người nhận': RECIPIENTS.length };
  },

  async reset() {
    const c = await Campaign.findOne({ code: CODE }, { _id: 1 });
    const id = c?._id ?? new Types.ObjectId();
    const cv = await CustomerVoucher.deleteMany({ campaignId: id });
    const cl = await CampaignClaim.deleteMany({ campaignId: id });
    await CampaignVoucher.deleteMany({ campaignId: id });
    const cp = await Campaign.deleteMany({ _id: id });
    return { 'chiến dịch': cp.deletedCount, 'người nhận': cv.deletedCount, 'lượt nhận': cl.deletedCount };
  },
};
