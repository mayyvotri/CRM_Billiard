import { Customer } from '../../src/models/Customer.js';
import { CustomerVoucher } from '../../src/models/CustomerVoucher.js';
import { Invoice } from '../../src/models/Invoice.js';
import { PointAdjustmentRequest } from '../../src/models/PointAdjustmentRequest.js';
import { Refund } from '../../src/models/Refund.js';
import { RewardRedemption } from '../../src/models/RewardRedemption.js';
import { Shift } from '../../src/models/Shift.js';
import { User } from '../../src/models/User.js';
import { DAY, DEMO_PREFIX, HOUR, MINUTE, UPSERT, demoCodeRegex } from './_helpers.js';
import { demoId } from './pointAdjustments.seed.js';
import { DEMO_EMAIL_DOMAIN } from './users.seed.js';

// Dữ liệu mẫu cho màn M36 "Dashboard nhân viên" (UC-B09), GET /staff/dashboard.
// Nhân viên mẫu: NV-9002 "Lê Thị Mai (mẫu)" (module users) – đăng nhập mai@demo.diemhen.vn / Demo@12345.
// Đủ trạng thái hiển thị:
//   - Ca đang mở 3h25m có Mai → hero "Đang mở ca", phạm vi "Ca hiện tại".
//   - HĐ đã thanh toán trong ca (TM / CK / thẻ, có hội viên + vãng lai, 1 HĐ hoàn một phần), kỳ trước (để có %),
//     6 ngày trước (biểu đồ 7 ngày) → KPI, % tăng/giảm, biểu đồ có giờ cao điểm.
//   - Việc cần làm: 2 HĐ lưu tạm, 2 HĐ vãng lai chưa gắn khách (vừa xong / còn ~18h45m), 1 HĐ vãng lai đã quá 24h (KHÔNG hiện),
//     1 quà chờ trao, 1 yêu cầu điểm chờ duyệt + 1 vừa được duyệt.
//   - Hoạt động gần đây: thu HĐ, xác nhận voucher, trao quà, tạo hội viên, gửi yêu cầu điểm.
// Theo quy tắc seed: KHÔNG tích điểm, KHÔNG đổi số dư / tổng chi tiêu của khách, KHÔNG ghi sổ điểm
// (lượt đổi quà và yêu cầu "đã duyệt" chỉ để hiển thị, giống module redemptions / pointAdjustments).
// Khoá: mã DEMO-SD-* (hóa đơn, hoàn tiền, voucher, lượt đổi quà), _id cố định de36… (ca, yêu cầu điểm).

const STAFF_EMAIL = `mai${DEMO_EMAIL_DOMAIN}`;
const CODE = (s) => `${DEMO_PREFIX}SD-${s}`;
const SHIFT_ID = demoId('de36', 1);
// Lịch tuần (TC-M36-20): ca đã kết hôm qua + 2 ca Boss đã xếp
const EXTRA_SHIFT_IDS = [demoId('de36', 2), demoId('de36', 3), demoId('de36', 4)];
const REQUEST_IDS = [demoId('de36', 11), demoId('de36', 12)];
// Hội viên "do Mai tạo tại quầy" (chỉ gắn createdBy, không đổi dữ liệu khác của khách mẫu)
const CREATED_BY_STAFF = ['KH900002', 'KH900003'];
const MEMBERS = ['KH900001', 'KH900002', 'KH900003'];
const COFFEE = 'Cà phê Muối Cung Đình quầy Bar';

const LINES = [
  [{ name: 'Giờ chơi Pocket', category: 'TABLE_POCKET', quantity: 2, unitPrice: 80_000 }, { name: 'Monster lon', category: 'DRINK', quantity: 2, unitPrice: 30_000 }],
  [{ name: 'Giờ chơi Carom', category: 'TABLE_CARAM', quantity: 1, unitPrice: 90_000 }, { name: 'Cà phê muối', category: 'DRINK', quantity: 1, unitPrice: 35_000 }],
  [{ name: 'Giờ chơi Pocket', category: 'TABLE_POCKET', quantity: 3, unitPrice: 80_000 }, { name: 'Khô mực', category: 'FOOD', quantity: 1, unitPrice: 60_000 }],
];
const TABLES = [
  ['POCKET', 'P02'],
  ['CARAM', 'C01'],
  ['POCKET', 'P06'],
];

// [phút trước, phương thức, mã khách | null]
const PAID_IN_SHIFT = [
  [200, 'CASH', 'KH900001'], [185, 'TRANSFER', 'KH900001'], [170, 'CASH', 'KH900002'], [150, 'TRANSFER', 'KH900002'],
  [140, 'TRANSFER', 'KH900003'], [120, 'CASH', 'KH900003'], [100, 'TRANSFER', 'KH900001'], [95, 'TRANSFER', 'KH900002'],
  [90, 'CASH', 'KH900003'], [80, 'TRANSFER', 'KH900002'], [60, 'CARD', 'KH900001'], [45, 'CASH', 'KH900003'], [30, 'TRANSFER', 'KH900001'],
  [12, 'CASH', null], // khách vãng lai vừa thanh toán → việc "chưa gắn khách"
];
// Kỳ trước (trước khi mở ca, cùng độ dài) → có % so sánh
const PAID_PREVIOUS = [[250, 'CASH', 'KH900001'], [300, 'TRANSFER', 'KH900003'], [350, 'CASH', 'KH900002'], [390, 'TRANSFER', 'KH900002']];

function invoice(n, now, { minutesAgo, method, customer, status = 'PAID', paidAt, createdAt }, refs) {
  const items = LINES[n % LINES.length].map((l) => ({ ...l, lineAmount: l.quantity * l.unitPrice, eligibleAmount: l.quantity * l.unitPrice }));
  const subtotal = items.reduce((s, l) => s + l.lineAmount, 0);
  const [area, tableCode] = TABLES[n % TABLES.length];
  const at = paidAt ?? new Date(now - minutesAgo * MINUTE);
  return {
    invoiceCode: CODE(`HD-${String(n).padStart(3, '0')}`),
    source: 'MANUAL',
    staffId: refs.staffId,
    customerId: customer ? refs.customers[customer] ?? null : null,
    area,
    tableCode,
    items,
    subtotal,
    discountAmount: 0,
    totalAmount: subtotal,
    paidAmount: status === 'PENDING' ? 0 : subtotal,
    eligibleAmount: subtotal,
    paymentMethod: status === 'PENDING' ? null : method,
    status,
    paidAt: status === 'PENDING' ? null : at,
    refundedAmount: 0,
    shiftId: refs.shiftOf(at),
    createdAt: createdAt ?? new Date(at.getTime() - 50 * MINUTE),
  };
}

function demoInvoices(now, refs) {
  const list = [];
  let n = 0;
  for (const [minutesAgo, method, customer] of PAID_IN_SHIFT) list.push(invoice(++n, now, { minutesAgo, method, customer }, refs));
  for (const [minutesAgo, method, customer] of PAID_PREVIOUS) list.push(invoice(++n, now, { minutesAgo, method, customer }, refs));
  // 6 ngày trước: 2 HĐ mỗi ngày (biểu đồ "7 ngày qua")
  for (let d = 1; d <= 6; d += 1) {
    for (let k = 0; k < 2; k += 1) list.push(invoice(++n, now, { minutesAgo: d * 24 * 60 + k * 90, method: k ? 'CASH' : 'TRANSFER', customer: MEMBERS[d % 3] }, refs));
  }
  // Việc cần làm: 2 HĐ lưu tạm
  list.push(invoice(++n, now, { status: 'PENDING', paidAt: now, createdAt: new Date(now - 40 * MINUTE) }, refs));
  list.push(invoice(++n, now, { status: 'PENDING', paidAt: now, createdAt: new Date(now - 15 * MINUTE) }, refs));
  // HĐ đã xuất chưa gắn khách: còn ~18h45m (hiện) / đã quá 24h (không hiện)
  list.push(invoice(++n, now, { minutesAgo: 5 * 60 + 15, method: 'TRANSFER', customer: null }, refs));
  list.push(invoice(++n, now, { minutesAgo: 26 * 60, method: 'CASH', customer: null }, refs));
  return list;
}

export default {
  name: 'staff',
  description: 'M36: ca đang mở, hóa đơn, việc cần làm và hoạt động của nhân viên mẫu NV-9002 (Lê Thị Mai)',
  dependsOn: ['users', 'customers', 'rewards', 'vouchers'],

  async seed({ now, refs }) {
    const staff = await User.findOne({ email: STAFF_EMAIL }, { _id: 1 });
    if (!staff) throw new Error(`Không tìm thấy nhân viên mẫu ${STAFF_EMAIL} (module users)`);
    const staffId = staff._id;

    // Ca đang mở 3h25m
    const shiftStart = new Date(now - (3 * HOUR + 25 * MINUTE));
    await Shift.findOneAndUpdate(
      { _id: SHIFT_ID },
      {
        $set: {
          shiftDate: new Date(shiftStart.getTime() + 7 * HOUR).toISOString().slice(0, 10),
          name: `${DEMO_PREFIX}Ca tối (Thu ngân Mai)`,
          startAt: shiftStart,
          endAt: null,
          staffIds: [staffId],
          openedBy: staffId,
          status: 'OPEN',
        },
      },
      UPSERT,
    );
    await Shift.updateOne({ _id: SHIFT_ID }, { $set: { code: `${DEMO_PREFIX}CA-MAI-01`, plannedEndAt: new Date(shiftStart.getTime() + 10 * HOUR) } });
    const vnDay = (t) => new Date(t + 7 * HOUR).toISOString().slice(0, 10);
    const extra = [
      { _id: EXTRA_SHIFT_IDS[0], start: now - DAY - 3 * HOUR, hours: 8, status: 'CLOSED', name: 'Ca tối (mẫu)' },
      { _id: EXTRA_SHIFT_IDS[1], start: now + DAY - 2 * HOUR, hours: 8, status: 'SCHEDULED', name: 'Ca tối (mẫu)' },
      { _id: EXTRA_SHIFT_IDS[2], start: now + 2 * DAY - 9 * HOUR, hours: 8, status: 'SCHEDULED', name: 'Ca sáng (mẫu)' },
    ];
    for (const [i, x] of extra.entries()) {
      const closed = x.status === 'CLOSED';
      await Shift.findOneAndUpdate(
        { _id: x._id },
        {
          $set: {
            code: `${DEMO_PREFIX}CA-MAI-0${i + 2}`,
            shiftDate: vnDay(x.start),
            name: x.name,
            startAt: new Date(x.start),
            plannedEndAt: new Date(x.start + x.hours * HOUR),
            endAt: closed ? new Date(x.start + x.hours * HOUR) : null,
            staffIds: [staffId],
            status: x.status,
            closingSummary: closed
              ? { invoiceCount: 0, totalRevenue: 0, cash: 0, transfer: 0, card: 0, other: 0, countedCash: 0, cashDifference: 0, pendingInvoices: 0, note: '[Mẫu] Bàn giao đủ tiền' }
              : null,
          },
        },
        UPSERT,
      );
    }

    const ctx = { staffId, customers: refs.customers ?? {}, shiftOf: (at) => (at >= shiftStart && at <= new Date(now) ? SHIFT_ID : null) };
    const invoices = demoInvoices(now, ctx);
    for (const inv of invoices) {
      await Invoice.findOneAndUpdate({ invoiceCode: inv.invoiceCode }, { $set: inv }, { ...UPSERT, timestamps: false });
    }

    // Hoàn một phần 1 HĐ trong ca (khớp collection refunds của báo cáo M31)
    const refunded = await Invoice.findOne({ invoiceCode: CODE('HD-004') });
    const refundAmount = 50_000;
    await Refund.findOneAndUpdate(
      { refundCode: CODE('RF-1') },
      {
        $set: {
          invoiceId: refunded._id,
          amount: refundAmount,
          refundedItems: [{ lineIndex: 0, amount: refundAmount }],
          reason: '[Mẫu] Bàn lỗi đèn, hoàn một phần tiền giờ',
          performedBy: staffId,
          createdAt: new Date(refunded.paidAt.getTime() + 20 * MINUTE),
        },
      },
      { ...UPSERT, timestamps: false },
    );
    await Invoice.updateOne({ _id: refunded._id }, { $set: { status: 'PARTIALLY_REFUNDED', refundedAmount: refundAmount } });

    // Voucher đã xác nhận trong ca (FREE, không qua chiến dịch)
    const voucherId = refs.vouchers?.coffee ?? Object.values(refs.vouchers ?? {})[0];
    let vouchers = 0;
    if (voucherId) {
      for (const [i, [code, ago]] of [['KH900001', 110], ['KH900002', 70], ['KH900003', 25]].entries()) {
        const customerId = ctx.customers[code];
        if (!customerId) continue;
        const usedAt = new Date(now - ago * MINUTE);
        await CustomerVoucher.findOneAndUpdate(
          { voucherCode: CODE(`V-${i + 1}`) },
          {
            $set: {
              customerId,
              voucherId,
              claimMode: 'FREE',
              status: 'REDEEMED',
              issuedAt: new Date(now - 5 * DAY),
              expiresAt: new Date(now + 25 * DAY),
              usedAt,
              verifiedBy: staffId,
            },
          },
          UPSERT,
        );
        vouchers += 1;
      }
    }

    // Lượt đổi quà: 2 đã trao (Mai xác nhận) + 1 chờ trao tại quầy
    const rewardId = refs.rewards?.[COFFEE] ?? Object.values(refs.rewards ?? {})[0];
    let redemptions = 0;
    if (rewardId) {
      const reds = [
        { n: 1, customer: 'KH900001', status: 'COMPLETED', createdAgo: 2 * DAY, verifiedAgo: 155 * MINUTE },
        { n: 2, customer: 'KH900003', status: 'COMPLETED', createdAgo: DAY, verifiedAgo: 65 * MINUTE },
        { n: 3, customer: 'KH900002', status: 'PENDING', createdAgo: 20 * MINUTE },
      ];
      for (const r of reds) {
        const customerId = ctx.customers[r.customer];
        if (!customerId) continue;
        const createdAt = new Date(now - r.createdAgo);
        await RewardRedemption.findOneAndUpdate(
          { redemptionCode: CODE(`RED-${r.n}`) },
          {
            $set: {
              customerId,
              rewardId,
              pointsUsed: 180,
              status: r.status,
              pickupDeadline: new Date(createdAt.getTime() + 7 * DAY),
              verifiedBy: r.status === 'COMPLETED' ? staffId : null,
              verifiedAt: r.verifiedAgo ? new Date(now - r.verifiedAgo) : null,
              createdAt,
            },
          },
          { ...UPSERT, timestamps: false },
        );
        redemptions += 1;
      }
    }

    // Yêu cầu điều chỉnh điểm Mai gửi: 1 chờ duyệt + 1 vừa được duyệt (không ghi sổ điểm)
    const reqs = [
      { _id: REQUEST_IDS[0], customer: 'KH900001', points: 200, reasonType: 'INCIDENT', reason: '[Mẫu] Lỗi hệ thống tích giờ bàn P.04', status: 'PENDING_APPROVAL', ago: 50 * MINUTE },
      { _id: REQUEST_IDS[1], customer: 'KH900002', points: 50, reasonType: 'INCIDENT', reason: '[Mẫu] Bù điểm hóa đơn quét lỗi QR', status: 'APPROVED', ago: 5 * HOUR, reviewedAgo: 2 * HOUR },
    ];
    let requests = 0;
    for (const r of reqs) {
      const customerId = ctx.customers[r.customer];
      if (!customerId) continue;
      await PointAdjustmentRequest.findOneAndUpdate(
        { _id: r._id },
        {
          $set: {
            customerId,
            points: r.points,
            reasonType: r.reasonType,
            reason: r.reason,
            status: r.status,
            requestedBy: staffId,
            reviewedAt: r.reviewedAgo ? new Date(now - r.reviewedAgo) : null,
            createdAt: new Date(now - r.ago),
          },
        },
        { ...UPSERT, timestamps: false },
      );
      requests += 1;
    }

    // Hội viên "do Mai tạo tại quầy" (chỉ gắn người tạo)
    const created = await Customer.updateMany({ customerCode: { $in: CREATED_BY_STAFF }, createdBy: null }, { $set: { createdBy: staffId } });

    return {
      'ca đang mở': 1,
      'ca trong lịch tuần': 3,
      'hóa đơn': invoices.length,
      'hoàn tiền': 1,
      'voucher đã xác nhận': vouchers,
      'lượt đổi quà': redemptions,
      'yêu cầu điều chỉnh điểm': requests,
      'hội viên gắn người tạo': created.modifiedCount,
    };
  },

  async reset() {
    const staff = await User.findOne({ email: STAFF_EMAIL }, { _id: 1 });
    const [rf, iv, cv, rd, rq, sh] = await Promise.all([
      Refund.deleteMany({ refundCode: demoCodeRegex('SD-') }),
      Invoice.deleteMany({ invoiceCode: demoCodeRegex('SD-') }),
      CustomerVoucher.deleteMany({ voucherCode: demoCodeRegex('SD-') }),
      RewardRedemption.deleteMany({ redemptionCode: demoCodeRegex('SD-') }),
      PointAdjustmentRequest.deleteMany({ _id: { $in: REQUEST_IDS } }),
      Shift.deleteMany({ _id: { $in: [SHIFT_ID, ...EXTRA_SHIFT_IDS] } }),
    ]);
    const cu = staff
      ? await Customer.updateMany({ customerCode: { $in: CREATED_BY_STAFF }, createdBy: staff._id }, { $set: { createdBy: null } })
      : { modifiedCount: 0 };
    return {
      'hóa đơn': iv.deletedCount,
      'hoàn tiền': rf.deletedCount,
      'voucher đã xác nhận': cv.deletedCount,
      'lượt đổi quà': rd.deletedCount,
      'yêu cầu điều chỉnh điểm': rq.deletedCount,
      'ca đang mở': sh.deletedCount,
      'hội viên bỏ gắn người tạo': cu.modifiedCount,
    };
  },
};
