import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { User } from '../../src/models/User.js';
import { Customer } from '../../src/models/Customer.js';
import { CustomerVoucher } from '../../src/models/CustomerVoucher.js';
import { PointTransaction } from '../../src/models/PointTransaction.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT } from './_helpers.js';

// Dữ liệu mẫu cho module Customers (UC-11 tìm/lọc, UC-12 tạo tại quầy, UC-14 chi tiết, gộp/khoá/ẩn danh).
// 10 hồ sơ, đủ trạng thái hiển thị. Chỉ KH900002 có tài khoản: quầy mở bằng SĐT, không email
// (đăng nhập 0390000002 / Demo@12345); còn lại userId = null (chưa mở tài khoản):
//   ACTIVE (khách quen, điểm rất cao, khách mới 0 điểm, sinh nhật trong tháng, chưa có ngày sinh),
//   LOCKED, MERGED (gộp vào KH900001), ANONYMIZED; KH900009 có điểm sắp hết hạn (365 ngày không giao dịch);
//   KH900010 chưa có SĐT (phone = null) như khách đăng ký bằng Google chưa bổ sung số (20/12/2026).
//
// - Mã KH9000xx: mã thật sinh tăng dần từ collection counters (KH000001…), không đụng dải này.
//   Seed KHÔNG sửa counters.
// - Tên, SĐT là dữ liệu giả. Khách mẫu thuộc hẳn về seed, nên reset xoá luôn hồ sơ
//   cùng MỌI giao dịch điểm / voucher gắn với các hồ sơ này (kể cả do module khác cấp qua --customer).
// - Mỗi khách có sổ điểm riêng (DEMO-<mã>-Cxx): pointBalance = tổng sổ điểm, chuỗi số dư liên tục.
//   totalPointsEarned = tổng điểm cộng; totalPointsSpent = điểm dùng đổi quà/voucher (REDEEM, CLAIM_VOUCHER).
//   totalSpent / totalVisits đặt trực tiếp (chưa có module hóa đơn).

const LOGIN_CODE = 'KH900002';
const LOGIN_USER = { phone: '0390000002', role: 'CUSTOMER', fullName: 'Lê Hoàng Phúc' }; // khoá upsert + reset
const LOGIN_PASSWORD = 'Demo@12345';

export const DEMO_CUSTOMER_CODES = Array.from({ length: 10 }, (_, i) => `KH9000${String(i + 1).padStart(2, '0')}`);

// Ngày sinh (UTC 00:00) trong tháng hiện tại theo giờ VN → khách "sinh nhật tháng này"
function birthdayThisMonth(now, year) {
  const vn = new Date(now + 7 * HOUR);
  return new Date(Date.UTC(year, vn.getUTCMonth(), Math.min(vn.getUTCDate(), 28)));
}

export function demoCustomers(now) {
  return [
    {
      customerCode: 'KH900001',
      favoriteGame: 'POCKET', // sở thích bộ môn (M19)
      fullName: 'Trần Thị Mai Anh',
      phone: '0390000001',
      birthday: new Date(Date.UTC(1994, 2, 12)),
      note: 'Khách quen bàn Pool 3, thích cà phê muối.',
      totalSpent: 4550000,
      totalVisits: 18,
      createdDaysAgo: 400,
      ledger: [
        [-380, 'EARN', 450, 'Tích điểm hóa đơn HD-2025-0870'],
        [-200, 'EARN', 620, 'Tích điểm hóa đơn HD-2026-0302'],
        [-120, 'REDEEM', -180, 'Đổi quà Cà phê Muối Cung Đình'],
        [-60, 'MERGE_IN', 150, 'Nhận điểm từ hồ sơ gộp KH900006'],
        [-20, 'EARN', 780, 'Tích điểm hóa đơn HD-2026-1001'],
      ],
    },
    {
      customerCode: 'KH900002',
      favoriteGame: 'CARAM', // sở thích bộ môn (M19)
      fullName: 'Lê Hoàng Phúc',
      phone: '0390000002',
      birthday: birthdayThisMonth(now, 1998), // sinh nhật trong tháng
      note: 'Sinh nhật tháng này.',
      totalSpent: 1280000,
      totalVisits: 6,
      createdDaysAgo: 150,
      ledger: [
        [-140, 'EARN', 320, 'Tích điểm hóa đơn HD-2026-0480'],
        [-30, 'EARN', 320, 'Tích điểm hóa đơn HD-2026-0955'],
      ],
    },
    {
      customerCode: 'KH900003',
      favoriteGame: 'BOTH', // sở thích bộ môn (M19)
      fullName: 'Phạm Quốc Bảo',
      phone: '0390000003',
      birthday: null, // chưa có ngày sinh
      note: '',
      totalSpent: 0,
      totalVisits: 0,
      createdDaysAgo: 0.1, // khách mới tạo tại quầy, 0 điểm
      ledger: [],
    },
    {
      customerCode: 'KH900004',
      fullName: 'Võ Minh Tuấn',
      phone: '0390000004',
      birthday: new Date(Date.UTC(1988, 10, 3)),
      note: 'Cơ thủ giải Pocket, thường đặt bàn tối thứ Sáu.',
      totalSpent: 31200000,
      totalVisits: 96,
      createdDaysAgo: 700,
      ledger: [
        [-650, 'EARN', 4200, 'Tích điểm tổng hợp giải đấu 2024'],
        [-330, 'EARN', 5100, 'Tích điểm tổng hợp giải đấu 2025'],
        [-90, 'CLAIM_VOUCHER', -300, 'Đổi điểm lấy voucher Carom cuối tuần'],
        [-10, 'EARN', 3500, 'Tích điểm hóa đơn HD-2026-1090'],
      ],
    },
    {
      customerCode: 'KH900005',
      fullName: 'Đặng Thu Hà',
      phone: '0390000005',
      birthday: new Date(Date.UTC(2000, 6, 21)),
      note: 'Tạm khoá: chờ xác minh giao dịch điểm bất thường.',
      status: 'LOCKED',
      totalSpent: 900000,
      totalVisits: 4,
      createdDaysAgo: 90,
      ledger: [[-80, 'EARN', 300, 'Tích điểm hóa đơn HD-2026-0712']],
    },
    {
      customerCode: 'KH900006',
      fullName: 'Bùi Anh Khoa',
      phone: '0390000001', // trùng SĐT KH900001 → đã gộp (MERGED không tính vào unique SĐT)
      birthday: null,
      note: 'Hồ sơ trùng, đã gộp vào KH900001.',
      status: 'MERGED',
      mergedIntoCode: 'KH900001',
      totalSpent: 450000,
      totalVisits: 2,
      createdDaysAgo: 100,
      ledger: [
        [-95, 'EARN', 150, 'Tích điểm hóa đơn HD-2026-0640'],
        [-60, 'MERGE_OUT', -150, 'Chuyển điểm khi gộp vào hồ sơ KH900001'],
      ],
    },
    {
      customerCode: 'KH900007',
      fullName: 'Khách đã ẩn danh',
      phone: 'ANONYMIZED-KH900007', // UC-64: dữ liệu cá nhân đã ẩn danh hóa
      birthday: null,
      note: '',
      status: 'ANONYMIZED',
      totalSpent: 600000,
      totalVisits: 3,
      createdDaysAgo: 300,
      ledger: [
        [-280, 'EARN', 200, 'Tích điểm hóa đơn HD-2025-1402'],
        [-40, 'ADJUSTMENT', -200, 'Điểm hết hiệu lực do ẩn danh hóa theo yêu cầu (UC-64)'],
      ],
    },
    {
      customerCode: 'KH900008',
      fullName: 'Ngô Gia Huy',
      phone: '0390000008',
      birthday: new Date(Date.UTC(2003, 0, 9)),
      note: 'Sinh viên, hay chơi Carom buổi chiều.',
      totalSpent: 350000,
      totalVisits: 2,
      createdDaysAgo: 25,
      ledger: [[-20, 'EARN', 95, 'Tích điểm hóa đơn HD-2026-1012']],
    },
    {
      customerCode: 'KH900009',
      fullName: 'Hồ Thanh Tâm',
      phone: '0390000009',
      birthday: new Date(Date.UTC(1991, 8, 15)),
      note: 'Lâu không quay lại; điểm sắp hết hạn.',
      totalSpent: 1500000,
      totalVisits: 5,
      createdDaysAgo: 600,
      // Giao dịch gần nhất cách đây 345 ngày → số dư hết hạn sau 20 ngày (quy tắc 365 ngày, cảnh báo ≤ 30)
      ledger: [
        [-500, 'EARN', 300, 'Tích điểm hóa đơn HD-2025-0210'],
        [-420, 'REDEEM', -180, 'Đổi quà Cà phê Muối Cung Đình'],
        [-345, 'EARN', 260, 'Tích điểm hóa đơn HD-2025-0905'],
      ],
    },
    {
      // Khách đăng ký bằng Google, chưa bổ sung SĐT → danh sách / chi tiết hiện "—", không tìm được theo SĐT
      customerCode: 'KH900010',
      fullName: 'Đỗ Gia Huy (Google)',
      phone: null,
      birthday: null,
      note: 'Đăng ký bằng Google, chưa có số điện thoại.',
      totalSpent: 0,
      totalVisits: 0,
      createdDaysAgo: 1,
      ledger: [],
    },
  ];
}

const SPENT_TYPES = new Set(['REDEEM', 'CLAIM_VOUCHER']);
const ledgerTotals = (ledger) => ({
  pointBalance: ledger.reduce((s, [, , p]) => s + p, 0),
  totalPointsEarned: ledger.filter(([, , p]) => p > 0).reduce((s, [, , p]) => s + p, 0),
  totalPointsSpent: ledger.filter(([, t]) => SPENT_TYPES.has(t)).reduce((s, [, , p]) => s - p, 0),
});

export default {
  name: 'customers',
  description: '10 hồ sơ khách mẫu KH9000xx (ACTIVE/LOCKED/MERGED/ANONYMIZED, 1 khách chưa có SĐT) + sổ điểm riêng',
  dependsOn: [],

  async seed({ now, refs }) {
    const loginUser = await User.findOneAndUpdate(
      LOGIN_USER,
      { $set: { passwordHash: await bcrypt.hash(LOGIN_PASSWORD, 10), status: 'ACTIVE', mustChangePassword: false, tempPasswordExpiresAt: null, failedLoginCount: 0, lockedUntil: null } },
      UPSERT,
    );
    refs.customers = {};
    let txCount = 0;
    for (const { ledger, mergedIntoCode, createdDaysAgo, ...data } of demoCustomers(now)) {
      const t = ledgerTotals(ledger);
      const createdAt = new Date(now - createdDaysAgo * DAY);
      const customer = await Customer.findOneAndUpdate(
        { customerCode: data.customerCode },
        {
          $set: {
            status: 'ACTIVE',
            ...data,
            ...t,
            userId: data.customerCode === LOGIN_CODE ? loginUser._id : null,
            customerTier: 'MEMBER',
            mergedInto: mergedIntoCode ? refs.customers[mergedIntoCode] : null,
            createdAt,
            updatedAt: new Date(now),
          },
        },
        { ...UPSERT, timestamps: false },
      );
      refs.customers[data.customerCode] = customer._id;

      let balance = 0;
      for (const [i, [days, type, points, description]] of ledger.entries()) {
        const balanceBefore = balance;
        balance += points;
        await PointTransaction.findOneAndUpdate(
          { transactionCode: `${DEMO_PREFIX}${data.customerCode}-C${String(i + 1).padStart(2, '0')}` },
          {
            $set: {
              customerId: customer._id,
              type,
              points,
              balanceBefore,
              balanceAfter: balance,
              description,
              createdAt: new Date(now + days * DAY - (i % 2) * HOUR),
              updatedAt: new Date(now),
            },
            $setOnInsert: { invoiceId: type === 'EARN' ? new mongoose.Types.ObjectId() : null },
          },
          { ...UPSERT, timestamps: false },
        );
        txCount += 1;
      }
    }
    return { 'khách mẫu': DEMO_CUSTOMER_CODES.length, 'giao dịch điểm': txCount };
  },

  async reset() {
    const ids = (await Customer.find({ customerCode: { $in: DEMO_CUSTOMER_CODES } }, { _id: 1 })).map((c) => c._id);
    // Khách mẫu thuộc hẳn về seed → xoá mọi dữ liệu gắn với họ
    const tx = await PointTransaction.deleteMany({ customerId: { $in: ids } });
    const cv = await CustomerVoucher.deleteMany({ customerId: { $in: ids } });
    const cs = await Customer.deleteMany({ _id: { $in: ids } });
    await User.deleteMany({ ...LOGIN_USER, email: null });
    return { 'khách mẫu': cs.deletedCount, 'giao dịch điểm': tx.deletedCount, 'voucher của khách': cv.deletedCount };
  },
};
