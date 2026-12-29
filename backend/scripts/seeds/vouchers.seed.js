import { CampaignVoucher } from '../../src/models/CampaignVoucher.js';
import { CustomerVoucher } from '../../src/models/CustomerVoucher.js';
import { Voucher } from '../../src/models/Voucher.js';
import { DAY, DEMO_PREFIX, UPSERT, demoCodeRegex } from './_helpers.js';

// Dữ liệu mẫu cho module Vouchers (UC-39 mẫu voucher, UC-47 kho voucher của khách).
// - 5 mẫu voucher (FIXED / PERCENT / quà F&B đang bật + 1 nháp + 1 tạm dừng, tiền tố DEMO bắt đầu bằng D)
//   → ctx.refs.vouchers[key] = _id cho module khác dùng.
// - Với mỗi khách trong ctx.customers: 4 voucher tặng trực tiếp (campaignId = null, không trừ điểm):
//   3 AVAILABLE (1 cái sắp hết hạn) + 1 REDEEMED → "Ví của tôi" hiện "3 mã sẵn sàng".

export const DEMO_VOUCHERS = [
  {
    key: 'pocket50k',
    name: 'Giảm 50.000đ giờ chơi Pocket',
    description: 'Trừ trực tiếp vào tiền giờ bàn Pocket, áp dụng hóa đơn từ 200.000đ.',
    discountType: 'FIXED',
    discountValue: 50000,
    minInvoiceAmount: 200000,
    applicableCategories: ['TABLE_POCKET'],
    applicableAreas: ['POCKET'],
    tableTypes: ['POCKET'], // bàn lỗ
    validDurationDays: 30,
    codePrefix: 'DPKT50',
  },
  {
    key: 'carom10',
    name: 'Giảm 10% hóa đơn Carom',
    description: 'Giảm 10% tổng hóa đơn khu Carom, tối đa 100.000đ.',
    discountType: 'PERCENT',
    discountValue: 10,
    maxDiscountAmount: 100000,
    applicableCategories: ['TABLE_CARAM'],
    applicableAreas: ['CARAM'],
    tableTypes: ['CAROM3'], // chỉ bàn 3C, không áp dụng bàn líp
    validDurationDays: 14,
    codePrefix: 'DCRM10',
    stackingPolicy: 'WITH_OTHERS',
  },
  {
    key: 'coffee',
    name: 'Tặng 1 ly Cà phê Muối',
    description: 'Đổi tại quầy bar, áp dụng mọi khu.',
    discountType: 'FIXED',
    discountValue: 35000,
    applicableCategories: ['DRINK'],
    applicableAreas: ['LOUNGE'],
    validDurationDays: 7,
    codePrefix: 'DCAFE',
  },
  // M25: đủ trạng thái hiển thị – nháp (chưa gắn được vào chiến dịch) và tạm dừng
  {
    key: 'loungeDraft',
    name: '[Mẫu] Combo Lounge cuối tuần (nháp)',
    description: 'Giảm 20% combo đồ uống Lounge, tối đa 80.000đ.',
    discountType: 'PERCENT',
    discountValue: 20,
    maxDiscountAmount: 80000,
    minInvoiceAmount: 300000,
    applicableCategories: ['DRINK', 'FOOD'],
    applicableAreas: ['LOUNGE'],
    validDurationDays: 21,
    codePrefix: 'DLGE20',
    status: 'DRAFT',
  },
  {
    key: 'nightPaused',
    name: '[Mẫu] Cú đêm giảm 30.000đ (tạm dừng)',
    description: 'Giảm 30.000đ giờ chơi sau 23:00 mọi khu.',
    discountType: 'FIXED',
    discountValue: 30000,
    minInvoiceAmount: 100000,
    applicableCategories: ['TABLE_POCKET', 'TABLE_CARAM'],
    validDurationDays: 10,
    codePrefix: 'DNIGHT',
    status: 'INACTIVE',
  },
];

function customerVouchers(customerCode, now) {
  const code = (n) => `${DEMO_PREFIX}${customerCode}-${n}`;
  return [
    { voucherCode: code(1), voucher: 'pocket50k', status: 'AVAILABLE', issuedAt: now - 3 * DAY, expiresAt: now + 27 * DAY },
    { voucherCode: code(2), voucher: 'carom10', status: 'AVAILABLE', issuedAt: now - 12 * DAY, expiresAt: now + 2 * DAY }, // sắp hết hạn
    { voucherCode: code(3), voucher: 'coffee', status: 'AVAILABLE', issuedAt: now - DAY, expiresAt: now + 6 * DAY },
    { voucherCode: code(4), voucher: 'coffee', status: 'REDEEMED', issuedAt: now - 10 * DAY, expiresAt: now - 3 * DAY, usedAt: now - 5 * DAY },
  ];
}

export default {
  name: 'vouchers',
  description: 'Mẫu voucher + voucher tặng cho khách (--customer)',
  dependsOn: [],

  async seed({ now, customers, refs }) {
    refs.vouchers = {};
    for (const { key, ...data } of DEMO_VOUCHERS) {
      const v = await Voucher.findOneAndUpdate({ name: data.name }, { $set: { status: 'ACTIVE', ...data } }, UPSERT);
      refs.vouchers[key] = v._id;
    }

    let issued = 0;
    for (const customer of customers) {
      for (const { voucher, issuedAt, expiresAt, usedAt, ...data } of customerVouchers(customer.customerCode, now)) {
        await CustomerVoucher.findOneAndUpdate(
          { voucherCode: data.voucherCode },
          {
            $set: {
              ...data,
              customerId: customer._id,
              voucherId: refs.vouchers[voucher],
              campaignId: null,
              claimMode: 'FREE',
              pointsUsed: 0,
              issuedAt: new Date(issuedAt),
              expiresAt: new Date(expiresAt),
              usedAt: usedAt ? new Date(usedAt) : null,
            },
          },
          UPSERT,
        );
        issued += 1;
      }
    }
    return { 'mẫu voucher': DEMO_VOUCHERS.length, 'voucher của khách': issued };
  },

  async reset() {
    const { deletedCount } = await CustomerVoucher.deleteMany({ voucherCode: demoCodeRegex() });
    // Mẫu voucher chỉ xoá khi không còn dữ liệu thật nào tham chiếu tới
    const templates = await Voucher.find({ name: { $in: DEMO_VOUCHERS.map((v) => v.name) } }, { _id: 1, name: 1 });
    let removed = 0;
    const kept = [];
    for (const t of templates) {
      const inUse =
        (await CustomerVoucher.exists({ voucherId: t._id })) || (await CampaignVoucher.exists({ voucherId: t._id }));
      if (inUse) kept.push(t.name);
      else {
        await Voucher.deleteOne({ _id: t._id });
        removed += 1;
      }
    }
    return { 'mẫu voucher': removed, 'voucher của khách': deletedCount, ...(kept.length ? { 'giữ lại (đang dùng)': kept.join(', ') } : {}) };
  },
};
