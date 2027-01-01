import { Invoice } from '../../src/models/Invoice.js';
import { Refund } from '../../src/models/Refund.js';
import { Shift } from '../../src/models/Shift.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT, demoCodeRegex } from './_helpers.js';
import { demoId } from './pointAdjustments.seed.js';

// Dữ liệu mẫu cho màn M31 "Báo cáo doanh thu, khách hàng & xuất dữ liệu" (UC-55, UC-56).
// - 40 ngày gần nhất × 2 ca (Ca sáng 08:00–16:00, Ca tối 16:00–02:00 giờ VN), 2–3 hóa đơn mỗi ca, đủ 3 khu
//   (POCKET / CARAM / LOUNGE) và 3 nhóm dịch vụ (giờ bàn, F&B, bán lẻ), có giảm giá và 3 lần hoàn tiền.
// - Khách: KH900001/02/03 ghé đều (khách quay lại); KH900004, KH900008 chỉ ghé 32–40 ngày trước (→ cảnh báo churn);
//   còn lại là khách vãng lai (customerId = null).
// - Seed KHÔNG tích điểm, KHÔNG đổi tổng chi tiêu / số dư khách (chỉ hóa đơn để xem báo cáo).
// - Mã DEMO-HD-*, DEMO-RF-*; ca có _id cố định (de31…) → chạy lại không trùng, reset xoá sạch.

const DAYS = 40;
const REGULAR = ['KH900001', 'KH900002', 'KH900003'];
const CHURN = ['KH900004', 'KH900008'];
const shiftId = (day, n) => demoId('de31', day * 2 + n + 1);

// Giờ VN của ngày (now − d) lúc h:m
function vnAt(now, d, h, m = 0) {
  const vn = new Date(now - d * DAY + 7 * HOUR);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), vn.getUTCDate(), h, m) - 7 * HOUR);
}
const vnKey = (date) => new Date(date.getTime() + 7 * HOUR).toISOString().slice(0, 10);

function demoInvoices(now, refs, customers = []) {
  // Khách trong --customer cũng ghé đều như khách quen
  const regular = [...REGULAR.map((c) => refs.customers[c]), ...customers.map((c) => c._id)];
  const list = [];
  for (let d = 0; d < DAYS; d += 1) {
    for (const [n, startH] of [
      [0, 8],
      [1, 16],
    ]) {
      const count = 2 + ((d + n) % 2);
      for (let k = 0; k < count; k += 1) {
        const i = list.length;
        const area = ['POCKET', 'CARAM', 'LOUNGE'][(d + k) % 3];
        const start = vnAt(now, d, startH + 1 + k * 2);
        // Bỏ hóa đơn có giờ thanh toán sau hiện tại (ca hôm nay chưa tới)
        if (start.getTime() + 2 * HOUR > now) continue;
        const hours = 1 + ((d + k) % 3) * 0.5;
        const table = area === 'LOUNGE' ? [] : [{ name: area === 'POCKET' ? 'Giờ chơi Pocket' : 'Giờ chơi Carom', category: area === 'POCKET' ? 'TABLE_POCKET' : 'TABLE_CARAM', quantity: hours, unitPrice: 80_000, lineAmount: Math.round(80_000 * hours), startAt: start, endAt: new Date(start.getTime() + hours * HOUR) }];
        const drinks = [{ name: 'Cà phê muối', category: 'DRINK', quantity: 1 + (k % 2), unitPrice: 35_000, lineAmount: 35_000 * (1 + (k % 2)) }];
        const food = (d + k) % 4 === 0 ? [{ name: 'Khô mực', category: 'FOOD', quantity: 1, unitPrice: 60_000, lineAmount: 60_000 }] : [];
        const retail = d % 9 === 0 && k === 0 ? [{ name: 'Lơ xanh Taom', category: 'OTHER', quantity: 1, unitPrice: 120_000, lineAmount: 120_000 }] : [];
        const items = [...table, ...drinks, ...food, ...retail];
        const subtotal = items.reduce((s, l) => s + l.lineAmount, 0);
        const discountAmount = i % 5 === 0 ? 20_000 : 0;
        // Khách: churn chỉ ở 32–40 ngày trước; khách quen ghé đều; còn lại vãng lai
        let customerId = null;
        if (d >= 32 && k === 0) customerId = refs.customers[CHURN[d % 2]];
        else if (k === 1) customerId = regular[d % regular.length];
        list.push({
          invoiceCode: `${DEMO_PREFIX}HD-${String(i + 1).padStart(4, '0')}`,
          source: 'POS',
          customerId,
          area,
          tableCode: area === 'LOUNGE' ? null : `${area === 'POCKET' ? 'P' : 'C'}${String(1 + ((d + k) % 8)).padStart(2, '0')}`,
          items,
          subtotal,
          discountAmount,
          totalAmount: subtotal - discountAmount,
          paidAmount: subtotal - discountAmount,
          eligibleAmount: subtotal - discountAmount,
          paymentMethod: k % 2 ? 'CASH' : 'TRANSFER',
          status: 'PAID',
          paidAt: new Date(start.getTime() + (hours + 0.25) * HOUR),
          shiftId: shiftId(d, n),
        });
      }
    }
  }
  return list;
}

export default {
  name: 'invoices',
  description: 'Hóa đơn, ca làm việc, hoàn tiền mẫu 40 ngày gần nhất (báo cáo M31)',
  dependsOn: ['customers'],

  async seed({ now, refs, customers }) {
    for (let d = 0; d < DAYS; d += 1) {
      for (const [n, [name, h, len]] of [
        ['Ca sáng', 8, 8],
        ['Ca tối', 16, 10],
      ].entries()) {
        const startAt = vnAt(now, d, h);
        if (startAt > now) continue;
        const endAt = new Date(startAt.getTime() + len * HOUR);
        await Shift.findOneAndUpdate(
          { _id: shiftId(d, n) },
          { $set: { shiftDate: vnKey(startAt), name, startAt, endAt: endAt > now ? null : endAt, status: endAt > now ? 'OPEN' : 'CLOSED', staffIds: [] } },
          UPSERT,
        );
      }
    }
    const invoices = demoInvoices(now, refs, customers);
    for (const inv of invoices) await Invoice.findOneAndUpdate({ invoiceCode: inv.invoiceCode }, { $set: inv }, UPSERT);
    // 3 lần hoàn tiền (một phần) cho 3 hóa đơn có bàn
    const withTable = invoices.filter((x) => x.items[0]?.category?.startsWith('TABLE')).slice(2, 5);
    for (const [i, x] of withTable.entries()) {
      const doc = await Invoice.findOne({ invoiceCode: x.invoiceCode });
      const amount = 30_000;
      await Refund.findOneAndUpdate(
        { refundCode: `${DEMO_PREFIX}RF-${i + 1}` },
        { $set: { invoiceId: doc._id, amount, refundedItems: [{ lineIndex: 0, amount }], reason: '[Mẫu] Bàn lỗi đèn, hoàn một phần tiền giờ', createdAt: new Date(x.paidAt.getTime() + 0.5 * HOUR) } },
        { ...UPSERT, timestamps: false },
      );
      await Invoice.updateOne({ _id: doc._id }, { $set: { status: 'PARTIALLY_REFUNDED', refundedAmount: amount } });
    }
    // Mã QR tích điểm: 1 mã khách đã quét, 1 mã hết hạn không ai quét (đã huỷ)
    const qrItem = [{ name: 'Tổng tiền tại quầy', category: 'TABLE_POCKET', quantity: 1, unitPrice: 150_000, lineAmount: 150_000 }];
    const qrBase = { source: 'MANUAL', items: qrItem, subtotal: 150_000, totalAmount: 150_000, eligibleAmount: 150_000 };
    const qrAt = (min) => new Date(now - min * 60_000);
    for (const inv of [
      { ...qrBase, invoiceCode: `${DEMO_PREFIX}HD-QR1`, customerId: refs.customers.KH900001, status: 'PAID', paidAt: qrAt(30), paidAmount: 150_000, earnQr: { tokenHash: 'demo-qr-1', expiresAt: qrAt(30 - 1440), points: 15 } },
      { ...qrBase, invoiceCode: `${DEMO_PREFIX}HD-QR2`, customerId: null, status: 'CANCELLED', createdAt: qrAt(1490), cancelledAt: qrAt(50), cancelReason: 'Mã QR tích điểm hết hạn', earnQr: { tokenHash: 'demo-qr-2', expiresAt: qrAt(50), points: 15 } },
    ])
      await Invoice.findOneAndUpdate({ invoiceCode: inv.invoiceCode }, { $set: inv }, UPSERT);
    return { 'ca làm việc': DAYS * 2, 'hóa đơn': invoices.length + 2, 'hoàn tiền': withTable.length };
  },

  async reset() {
    const inv = await Invoice.find({ invoiceCode: demoCodeRegex('HD-') }, { _id: 1 });
    const rf = await Refund.deleteMany({ refundCode: demoCodeRegex('RF-') });
    const iv = await Invoice.deleteMany({ _id: { $in: inv.map((x) => x._id) } });
    const sh = await Shift.deleteMany({ _id: { $in: Array.from({ length: DAYS * 2 }, (_, i) => demoId('de31', i + 1)) } });
    return { 'hóa đơn': iv.deletedCount, 'hoàn tiền': rf.deletedCount, 'ca làm việc': sh.deletedCount };
  },
};
