import { Notification } from '../../src/models/Notification.js';
import { User } from '../../src/models/User.js';
import { notificationTemplates } from '../../src/services/notification.service.js';
import { pickupDeadlineOf } from '../../src/services/reward.service.js';
import { DAY, DEMO_PREFIX, HOUR, UPSERT, demoCodeRegex } from './_helpers.js';
import { demoId } from './pointAdjustments.seed.js';
import { staffIdsOf } from './users.seed.js';

// Dữ liệu mẫu cho Trung tâm thông báo & chuông (UC-52, UC-53, màn M14).
// Thông báo gắn với TÀI KHOẢN đăng nhập: chỉ tạo cho khách trong --customer đã có tài khoản (userId);
// khách tạo tại quầy chưa có tài khoản thì bỏ qua.
// Mỗi khách 10 thông báo phủ đủ trạng thái giao diện: chưa đọc / đã đọc, gắn sao, hôm nay / trước đó,
// đủ các nhóm Cộng điểm, Trừ/Đổi điểm, Voucher, Sắp hết hạn, Chiến dịch mới.
// Nội dung khớp các module mẫu khác (sổ điểm -PTxx, quà -REDx, voucher -n, chiến dịch) nhưng không phụ thuộc
// chúng: chỉ ghi mã tham chiếu, không đọc/ghi dữ liệu của module khác.
// Khoá tự nhiên: { userId, referenceCode = DEMO-<mã khách>-... }; reset xoá theo tiền tố DEMO-.

const pt = (c, n) => `${DEMO_PREFIX}${c}-PT${String(n).padStart(2, '0')}`;
const red = (c, n) => `${DEMO_PREFIX}${c}-RED${n}`;

export function demoNotifications(customerCode, now) {
  const c = customerCode;
  const earn = (points, invoice) => ({
    type: 'POINT_EARN',
    title: 'Cộng điểm thành công',
    message: `Bạn được cộng ${points} điểm từ hóa đơn ${invoice}.`,
    referenceType: 'POINT_TRANSACTION',
  });
  return [
    { ago: HOUR, ...earn(265, 'HD-2026-1121 · Giải đấu Pocket hè'), referenceCode: pt(c, 21) },
    {
      ago: 2 * HOUR,
      ...notificationTemplates.redeemed({
        rewardName: '01 Giờ chơi Bida Pocket tiêu chuẩn',
        pointsUsed: 450,
        redemptionCode: red(c, 1),
        pickupDeadline: pickupDeadlineOf(new Date(now - 2 * HOUR), 30),
      }),
    },
    { ago: 3 * HOUR, ...earn(50, 'HD-2026-1120 · Bàn Pocket P.02'), referenceCode: pt(c, 20), isRead: true },
    {
      ago: 5 * HOUR,
      type: 'EXPIRING',
      title: 'Quà sắp hết hạn nhận',
      message: `Phần quà "Cà phê Muối Cung Đình quầy Bar" (mã ${red(c, 2)}) sẽ hết hạn nhận trong 1 ngày. Vui lòng đến quầy để nhận quà.`,
      referenceType: 'REWARD_REDEMPTION',
      referenceCode: red(c, 2),
      isStarred: true,
    },
    {
      ago: DAY,
      type: 'CAMPAIGN',
      title: 'Chiến dịch mới: Flash sale giờ vàng Pocket',
      message: 'Chương trình "Flash sale giờ vàng Pocket" đã mở. Vào Săn Voucher để nhận ưu đãi trước khi hết suất.',
      referenceType: 'CAMPAIGN',
      referenceCode: `${DEMO_PREFIX}${c}-NT05`,
    },
    {
      ago: DAY + HOUR,
      type: 'POINT_SPEND',
      title: 'Điều chỉnh trừ điểm',
      message: 'Bạn bị trừ 30 điểm: Điều chỉnh trừ điểm cộng trùng hóa đơn HD-2026-1102.',
      referenceType: 'POINT_TRANSACTION',
      referenceCode: pt(c, 19),
      isRead: true,
    },
    {
      ago: 2 * DAY,
      type: 'EXPIRING',
      title: 'Voucher sắp hết hạn',
      message: `Voucher "Giảm 10% hóa đơn Carom" (mã ${DEMO_PREFIX}${c}-2) sẽ hết hạn sau 2 ngày.`,
      referenceType: 'CUSTOMER_VOUCHER',
      referenceCode: `${DEMO_PREFIX}${c}-2`,
    },
    { ago: 2 * DAY + HOUR, ...earn(140, 'HD-2026-1102 · Bàn Carom C.01'), referenceCode: pt(c, 18), isRead: true },
    {
      ago: 3 * DAY,
      ...notificationTemplates.voucherClaimed({
        voucherName: 'Giảm 50.000đ giờ chơi Pocket',
        pointsUsed: 0,
        voucherCode: `${DEMO_PREFIX}${c}-1`,
        expiresAt: new Date(now + 27 * DAY),
      }),
      isRead: true,
      isStarred: true,
    },
    {
      ago: 40 * DAY,
      type: 'POINT_EARN',
      title: 'Hoàn điểm đổi quà',
      message: 'Bạn được hoàn 180 điểm do huỷ yêu cầu đổi quà.',
      referenceType: 'POINT_TRANSACTION',
      referenceCode: pt(c, 14),
      isRead: true,
    },
  ];
}

// Thông báo mẫu cho mọi tài khoản BOSS đang hoạt động (M14 bản Boss): phê duyệt gắn với yêu cầu điều chỉnh
// điểm mẫu (de23…11 nhỏ, …13 lớn cần OTP, …15 đã duyệt), cảnh báo số dư âm, thông báo hệ thống,
// 1 thông báo đã đọc cũ > 30 ngày để thử "Dọn dẹp", 1 thông báo đã lưu trữ.
export function demoBossNotifications() {
  const req = (n) => ({ referenceType: 'POINT_ADJUSTMENT_REQUEST', referenceId: demoId('de23', n) });
  return [
    { ago: 0.5 * HOUR, type: 'APPROVAL', title: '[Cần duyệt] Yêu cầu điều chỉnh điểm', message: 'Yêu cầu cộng 50 điểm cho khách KH900002 (Sự cố): [Mẫu] Bù điểm do lỗi quét QR hóa đơn', ...req(11), code: 'NB01' },
    { ago: 5 * HOUR, type: 'APPROVAL', title: '[Cần duyệt] Yêu cầu điều chỉnh điểm', message: 'Yêu cầu cộng 600 điểm cho khách KH900001 (Khuyến mãi): [Mẫu] Thưởng vô địch giải Pocket tháng', ...req(13), code: 'NB02', isStarred: true },
    { ago: 3 * DAY, type: 'APPROVAL', title: '[Cần duyệt] Yêu cầu điều chỉnh điểm', message: 'Yêu cầu cộng 100 điểm cho khách KH900002 (Sự cố): [Mẫu] Bù điểm hóa đơn mất kết nối', ...req(15), code: 'NB03', isRead: true },
    { ago: 6 * HOUR, type: 'APPROVAL', title: '[Cảnh báo] Số dư điểm âm sau hoàn tiền', message: 'Khách KH900004 có số dư -40 điểm sau khi hoàn hóa đơn HD-2026-1088.', referenceType: 'CUSTOMER', code: 'NB04' },
    { ago: DAY, type: 'SYSTEM', title: 'Đối soát điểm tự động hoàn tất', message: '[Mẫu] Đối soát đêm qua không phát hiện chênh lệch.', code: 'NB05', isRead: true },
    { ago: 35 * DAY, type: 'SYSTEM', title: 'Bảo trì hệ thống', message: '[Mẫu] Hệ thống đã bảo trì lúc 02:00. Thông báo cũ để thử "Dọn dẹp".', code: 'NB06', isRead: true },
    { ago: 45 * DAY, type: 'SYSTEM', title: 'Cập nhật phiên bản', message: '[Mẫu] Thông báo đã lưu trữ.', code: 'NB07', isRead: true, archived: true },
  ];
}

// Thông báo cho tài khoản nhân viên thật (--staff): [vai, giờ trước, tiêu đề, nội dung, đã đọc]
const STAFF_NOTES = [
  ['huy', 1, 'Lời mời đổi ca', '[Mẫu] Đồng nghiệp muốn đổi ca sớm với bạn. Vào Lịch làm việc để trả lời.'],
  ['huy', 5, 'Nhiệm vụ cần làm lại', '[Mẫu] Lau đèn bàn: còn bụi ở 2 bàn cuối.'],
  ['huy', 28, 'Đã duyệt tăng ca', '[Mẫu] Bạn được duyệt 30 phút tăng ca.', true],
  ['quan', 1, 'Đơn sửa công chờ duyệt', '[Mẫu] Có nhân viên gửi đơn sửa công, vào bảng quản lý để duyệt.'],
  ['quan', 3, 'Xin đến trễ', '[Mẫu] Có đơn xin đến trễ cần xếp người ở lại.'],
  ['quan', 30, 'Nhiệm vụ chờ đánh giá', '[Mẫu] Vệ sinh máy lạnh đã được báo hoàn thành.', true],
  ['mai', 2, 'Yêu cầu điều chỉnh điểm được duyệt', '[Mẫu] Yêu cầu cộng 50 điểm cho khách KH900002 đã được duyệt.'],
  ['mai', 26, 'Ca làm mới', '[Mẫu] Bạn được xếp Ca tối ngày mai.', true],
];

export default {
  name: 'notifications',
  description: 'Thông báo trong ứng dụng – chuông & Trung tâm thông báo (--customer có tài khoản) + thông báo phê duyệt cho Boss',

  async seed({ now, customers, staff }) {
    let created = 0;
    let skipped = 0;
    for (const customer of customers) {
      if (!customer.userId) {
        skipped += 1;
        continue;
      }
      for (const { ago, isRead = false, isStarred = false, ...data } of demoNotifications(customer.customerCode, now)) {
        const at = new Date(now - ago);
        await Notification.findOneAndUpdate(
          { userId: customer.userId, referenceCode: data.referenceCode },
          {
            $set: {
              referenceId: null,
              ...data,
              isRead,
              readAt: isRead ? new Date(at.getTime() + 10 * 60 * 1000) : null,
              isStarred,
              createdAt: at,
              updatedAt: at,
            },
          },
          // timestamps: false → giữ đúng createdAt quá khứ để chia nhóm "Hôm nay" / "Trước đó"
          { ...UPSERT, timestamps: false },
        );
        created += 1;
      }
    }
    // Boss: thông báo phê duyệt / cảnh báo / hệ thống (M14 bản Boss)
    const bosses = await User.find({ role: 'BOSS', status: 'ACTIVE' }, { _id: 1 }).lean();
    let bossCount = 0;
    for (const b of bosses) {
      for (const { ago, code, isRead = false, isStarred = false, archived = false, ...data } of demoBossNotifications()) {
        const at = new Date(now - ago);
        await Notification.findOneAndUpdate(
          { userId: b._id, referenceCode: `${DEMO_PREFIX}BOSS-${code}` },
          {
            $set: {
              referenceType: null,
              referenceId: null,
              ...data,
              referenceCode: `${DEMO_PREFIX}BOSS-${code}`,
              isRead,
              readAt: isRead ? new Date(at.getTime() + 10 * 60 * 1000) : null,
              isStarred,
              archivedAt: archived ? new Date(at.getTime() + DAY) : null,
              createdAt: at,
              updatedAt: at,
            },
          },
          { ...UPSERT, timestamps: false },
        );
        bossCount += 1;
      }
    }
    let staffCount = 0;
    const idOf = staff ? await staffIdsOf(['huy', 'quan', 'mai'], staff) : {};
    for (const [i, [key, hours, title, message, isRead = false]] of STAFF_NOTES.entries()) {
      if (!idOf[key]) continue;
      const at = new Date(now - hours * HOUR);
      await Notification.findOneAndUpdate(
        { userId: idOf[key], referenceCode: `${DEMO_PREFIX}NV-${i + 1}` },
        { $set: { type: 'SYSTEM', title, message, isRead, readAt: isRead ? at : null, createdAt: at, updatedAt: at } },
        { ...UPSERT, timestamps: false },
      );
      staffCount += 1;
    }
    return {
      'thông báo': created,
      ...(staffCount ? { 'thông báo nhân viên': staffCount } : {}),
      ...(bossCount ? { 'thông báo Boss': bossCount } : {}),
      ...(skipped ? { 'khách chưa có tài khoản (bỏ qua)': skipped } : {}),
    };
  },

  async reset() {
    const { deletedCount } = await Notification.deleteMany({ referenceCode: demoCodeRegex() });
    return { 'thông báo': deletedCount };
  },
};
