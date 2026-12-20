import mongoose from 'mongoose';
import { Customer } from '../../src/models/Customer.js';
import { PointTransaction } from '../../src/models/PointTransaction.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT } from './_helpers.js';

// Dữ liệu mẫu cho Ví điểm (UC-29 phía khách, màn M10) + "Hoạt động gần đây" trên trang chủ.
// Chỉ tạo cho khách trong --customer: 21 giao dịch DEMO-<mã khách>-PTxx trải ~14 tháng, đủ các loại
// hiển thị (tích điểm, đổi quà, đổi voucher, thu hồi do hoàn tiền, hoàn điểm đổi quà, điều chỉnh ±),
// có giao dịch hôm nay, năm trước (khối "Tăng trưởng"), và > 2 trang danh sách.
//
// Số dư: theo lựa chọn của người dùng, seed CỘNG tổng điểm mẫu (+1.250) vào pointBalance /
// totalPointsEarned / totalPointsSpent của khách để màn hình khớp sổ điểm. Chạy lại chỉ cộng phần
// chênh lệch (không cộng 2 lần); reset trừ đúng phần đã cộng rồi xoá giao dịch mẫu.
// Ghi giao dịch + cập nhật số dư nằm chung một Mongo transaction.

// [số ngày trước (âm = quá khứ, có thể lẻ), loại, điểm, mô tả] — thứ tự cũ → mới
const PLAN = [
  [-420, 'EARN', 120, 'Tích điểm hóa đơn HD-2025-1012 · Bàn Pocket P.03'],
  [-390, 'EARN', 90, 'Tích điểm hóa đơn HD-2025-1188 · Bàn Carom C.01'],
  [-360, 'REDEEM', -100, 'Đổi quà Cà phê Muối Cung Đình quầy Bar'],
  [-330, 'EARN', 150, 'Tích điểm hóa đơn HD-2025-1530 · Bàn Pocket P.01'],
  [-300, 'EARN', 80, 'Tích điểm hóa đơn HD-2025-1702 · Quầy F&B'],
  [-250, 'ADJUSTMENT', 200, 'Bù điểm do lỗi kết nối quét QR ca tối'],
  [-200, 'EARN', 160, 'Tích điểm hóa đơn HD-2026-0211 · Bàn Pocket P.02'],
  [-170, 'CLAIM_VOUCHER', -200, 'Đổi điểm lấy voucher Giảm 10% hóa đơn Carom'],
  [-140, 'EARN', 210, 'Tích điểm hóa đơn HD-2026-0476 · Giải đấu Pocket tháng'],
  [-110, 'EARN', 95, 'Tích điểm hóa đơn HD-2026-0630 · Bàn Carom C.02'],
  [-80, 'REVERSAL', -45, 'Thu hồi điểm do hoàn tiền một phần HD-2026-0630'],
  [-60, 'EARN', 130, 'Tích điểm hóa đơn HD-2026-0815 · Bàn Pocket P.04'],
  [-45, 'REDEEM', -180, 'Đổi quà Cà phê Muối + bánh ngọt'],
  [-40, 'REDEEM_REFUND', 180, 'Hoàn điểm do huỷ yêu cầu đổi quà'],
  [-25, 'EARN', 175, 'Tích điểm hóa đơn HD-2026-0990 · Bàn Pocket P.02'],
  [-12, 'EARN', 60, 'Tích điểm hóa đơn HD-2026-1044 · Quầy F&B'],
  [-5, 'CLAIM_VOUCHER', -300, 'Đổi điểm lấy voucher Carom cuối tuần'],
  [-2, 'EARN', 140, 'Tích điểm hóa đơn HD-2026-1102 · Bàn Carom C.01'],
  [-1, 'ADJUSTMENT', -30, 'Điều chỉnh trừ điểm cộng trùng hóa đơn HD-2026-1102'],
  [-3 / 24, 'EARN', 50, 'Tích điểm hóa đơn HD-2026-1120 · Bàn Pocket P.02'],
  [-1 / 24, 'EARN', 265, 'Tích điểm hóa đơn HD-2026-1121 · Giải đấu Pocket hè'],
];

// Chỉ nhận mã của module này (DEMO-<mã khách>-PTxx), không đụng sổ điểm mẫu của module khác (vd customers: -Cxx)
const POINTS_CODE = new RegExp(`^${DEMO_PREFIX}[^-]+-PT\\d+$`);

const txCode = (customerCode, i) => `${DEMO_PREFIX}${customerCode}-PT${String(i + 1).padStart(2, '0')}`;

// Tổng cộng / trừ của một danh sách điểm
const totals = (pointsList) => ({
  net: pointsList.reduce((s, p) => s + p, 0),
  earned: pointsList.filter((p) => p > 0).reduce((s, p) => s + p, 0),
  spent: pointsList.filter((p) => p < 0).reduce((s, p) => s - p, 0),
});

export const DEMO_POINTS_TOTAL = totals(PLAN.map(([, , p]) => p)); // { net: 1250, earned: 2105, spent: 855 }

// Phần điểm mẫu đang có của khách (từ giao dịch DEMO đã ghi trước đó)
async function existingDemoTotals(customerId, session) {
  const rows = await PointTransaction.find(
    { customerId, transactionCode: POINTS_CODE },
    { points: 1 },
    { session },
  ).lean();
  return totals(rows.map((r) => r.points));
}

async function seedCustomer(customer, now, session) {
  const before = await existingDemoTotals(customer._id, session);
  // Số dư "thật" (không tính phần mẫu) làm điểm xuất phát của chuỗi số dư
  let balance = customer.pointBalance - before.net;

  for (const [i, [days, type, points, description]] of PLAN.entries()) {
    const balanceBefore = balance;
    balance += points;
    await PointTransaction.findOneAndUpdate(
      { transactionCode: txCode(customer.customerCode, i) },
      {
        $set: {
          customerId: customer._id,
          type,
          points,
          balanceBefore,
          balanceAfter: balance,
          description,
          createdAt: new Date(now + days * DAY - (i % 3) * HOUR), // lệch giờ cho tự nhiên
          updatedAt: new Date(now),
        },
        // EARN cần invoiceId riêng (unique { invoiceId, type: EARN }); chỉ sinh lần đầu
        $setOnInsert: { invoiceId: type === 'EARN' ? new mongoose.Types.ObjectId() : null },
      },
      { ...UPSERT, session, timestamps: false },
    );
  }

  // Chỉ cộng phần chênh lệch so với lần chạy trước → chạy lại không cộng 2 lần
  const after = DEMO_POINTS_TOTAL;
  await Customer.updateOne(
    { _id: customer._id },
    {
      $inc: {
        pointBalance: after.net - before.net,
        totalPointsEarned: after.earned - before.earned,
        totalPointsSpent: after.spent - before.spent,
      },
    },
    { session },
  );
  return PLAN.length;
}

export default {
  name: 'points',
  description: 'Lịch sử điểm cho Ví điểm (--customer); CỘNG +1.250 điểm vào số dư khách, reset trừ lại',
  dependsOn: [],

  async seed({ now, customers }) {
    let count = 0;
    for (const c of customers) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          // Đọc lại trong transaction để số dư xuất phát chính xác
          const fresh = await Customer.findById(c._id, null, { session });
          count += await seedCustomer(fresh, now, session);
        });
      } finally {
        await session.endSession();
      }
    }
    return { 'giao dịch điểm': count, 'khách được cộng điểm': customers.length };
  },

  async reset() {
    const ids = await PointTransaction.distinct('customerId', { transactionCode: POINTS_CODE });
    let deleted = 0;
    for (const customerId of ids) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const t = await existingDemoTotals(customerId, session);
          await Customer.updateOne(
            { _id: customerId },
            { $inc: { pointBalance: -t.net, totalPointsEarned: -t.earned, totalPointsSpent: -t.spent } },
            { session },
          );
          const r = await PointTransaction.deleteMany({ customerId, transactionCode: POINTS_CODE }, { session });
          deleted += r.deletedCount;
        });
      } finally {
        await session.endSession();
      }
    }
    return { 'giao dịch điểm': deleted, 'khách được trả lại số dư': ids.length };
  },
};
