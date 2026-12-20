import { Types } from 'mongoose';
import { PointAdjustmentRequest } from '../../src/models/PointAdjustmentRequest.js';
import { User } from '../../src/models/User.js';
import { DAY, HOUR, UPSERT } from './_helpers.js';

// Dữ liệu mẫu cho màn M23 "Duyệt yêu cầu điều chỉnh điểm" (UC-30), đủ trạng thái hiển thị:
//   Chờ duyệt: nhỏ (≤ 100, vào "Duyệt nhanh lô nhỏ"), lớn (≥ 500, cần OTP), trừ điểm, mức trung bình;
//   Đã duyệt; Đã từ chối (có lý do).
// - 2 tài khoản mẫu (nhân viên gửi, quản lý duyệt): INACTIVE, không mật khẩu, email .invalid → không đăng nhập được.
// - Yêu cầu "Đã duyệt" mẫu chỉ để hiển thị lịch sử: KHÔNG ghi sổ điểm (giữ ví = sổ cái của khách mẫu).
// - _id cố định → chạy lại không trùng; reset xoá theo _id + email.

export const demoId = (prefix, n) => new Types.ObjectId(`${prefix}${String(n).padStart(24 - prefix.length, '0')}`);
export const DEMO_USERS = {
  staff: { _id: demoId('de23', 1), fullName: '[Mẫu] Nhân viên quầy', email: 'demo-staff@diemhen.invalid', role: 'STAFF' },
  boss: { _id: demoId('de23', 2), fullName: '[Mẫu] Quản lý', email: 'demo-boss@diemhen.invalid', role: 'BOSS' },
};

function demoRequests(now) {
  return [
    { n: 11, customer: 'KH900002', points: 50, reasonType: 'INCIDENT', reason: '[Mẫu] Bù điểm do lỗi quét QR hóa đơn', ago: 0.5 * HOUR },
    { n: 12, customer: 'KH900001', points: -80, reasonType: 'CORRECTION', reason: '[Mẫu] Thu hồi điểm cộng trùng hóa đơn', ago: 2 * HOUR },
    { n: 13, customer: 'KH900001', points: 600, reasonType: 'PROMOTION', reason: '[Mẫu] Thưởng vô địch giải Pocket tháng', ago: 5 * HOUR },
    { n: 14, customer: 'KH900004', points: 150, reasonType: 'OTHER', reason: '[Mẫu] Bù giờ chờ bàn quá 30 phút', ago: 26 * HOUR },
    { n: 15, customer: 'KH900002', points: 100, reasonType: 'INCIDENT', reason: '[Mẫu] Bù điểm hóa đơn mất kết nối', ago: 3 * DAY, status: 'APPROVED', reviewedAgo: 2.9 * DAY },
    {
      n: 16,
      customer: 'KH900004',
      points: -200,
      reasonType: 'CORRECTION',
      reason: '[Mẫu] Trừ điểm hóa đơn đã hủy',
      ago: 4 * DAY,
      status: 'REJECTED',
      reviewedAgo: 3.8 * DAY,
      reviewNote: '[Mẫu] Thiếu chứng từ hủy hóa đơn',
    },
  ].map((r) => ({ ...r, createdAt: new Date(now - r.ago), reviewedAt: r.reviewedAgo ? new Date(now - r.reviewedAgo) : null }));
}
const REQUEST_IDS = [11, 12, 13, 14, 15, 16].map((n) => demoId('de23', n));

export default {
  name: 'pointAdjustments',
  description: '6 yêu cầu điều chỉnh điểm mẫu (chờ duyệt nhỏ / lớn cần OTP / trừ, đã duyệt, đã từ chối) + 2 tài khoản mẫu không đăng nhập được',
  dependsOn: ['customers'],

  async seed({ now, refs }) {
    refs.users = {};
    for (const [k, u] of Object.entries(DEMO_USERS)) {
      await User.findOneAndUpdate({ _id: u._id }, { $set: { ...u, status: 'INACTIVE', passwordHash: null } }, UPSERT);
      refs.users[k] = u._id;
    }
    const items = demoRequests(now);
    for (const r of items) {
      const status = r.status ?? 'PENDING_APPROVAL';
      await PointAdjustmentRequest.findOneAndUpdate(
        { _id: demoId('de23', r.n) },
        {
          $set: {
            customerId: refs.customers[r.customer],
            points: r.points,
            reasonType: r.reasonType,
            reason: r.reason,
            status,
            source: 'MANUAL',
            requestedBy: DEMO_USERS.staff._id,
            reviewedBy: status === 'PENDING_APPROVAL' ? null : DEMO_USERS.boss._id,
            reviewedAt: r.reviewedAt,
            reviewNote: r.reviewNote ?? '',
            createdAt: r.createdAt,
            updatedAt: new Date(now),
          },
        },
        { ...UPSERT, timestamps: false },
      );
    }
    return { 'yêu cầu điều chỉnh': items.length, 'tài khoản mẫu': 2 };
  },

  async reset() {
    const r = await PointAdjustmentRequest.deleteMany({ _id: { $in: REQUEST_IDS } });
    const u = await User.deleteMany({ _id: { $in: Object.values(DEMO_USERS).map((x) => x._id) } });
    return { 'yêu cầu điều chỉnh': r.deletedCount, 'tài khoản mẫu': u.deletedCount };
  },
};
