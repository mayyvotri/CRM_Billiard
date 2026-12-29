import bcrypt from 'bcryptjs';
import { User } from '../../src/models/User.js';
import { StaffProfile } from '../../src/models/StaffProfile.js';
import { Session } from '../../src/models/Session.js';
import { Shift } from '../../src/models/Shift.js';
import { DAY, DEMO_PREFIX, HOUR, MINUTE, UPSERT } from './_helpers.js';
import { storeFilter } from '../../src/utils/tenant.js';

// Dữ liệu mẫu cho module Users – M32 Tài khoản nhân viên (UC-08, UC-09).
// 9 tài khoản nội bộ giả, đủ trạng thái hiển thị trên bảng:
//   presence ON_SHIFT (trong ca mở) / ONLINE (có phiên mới) / OFFLINE / LOCKED (có lý do khóa),
//   mẫu quyền BOSS / STAFF / MANAGER, tài khoản đang dùng mật khẩu tạm (phải đổi lần đầu),
//   tài khoản có ma trận quyền tùy chỉnh (thu hồi + cấp thêm).
//
// - Email đuôi @demo.diemhen.vn (khoá upsert + khoá reset), SĐT dải 039009xxxx, đều là dữ liệu giả.
//   Tài khoản không có email (đăng nhập bằng SĐT): khoá theo SĐT.
// - Mã NV dải NV-9xxx: mã thật sinh từ collection counters (NV-0001…), seed KHÔNG sửa counters.
// - Mật khẩu đăng nhập thử: Demo@12345; tài khoản mật khẩu tạm: Tam@12345 (đăng nhập sẽ bị bắt đổi).
// - Phiên đăng nhập mẫu có refreshTokenHash giả → không dùng để làm mới token được.

export const DEMO_EMAIL_DOMAIN = '@demo.diemhen.vn';
export const DEMO_PASSWORD = 'Demo@12345';
export const DEMO_TEMP_PASSWORD = 'Tam@12345';
export const DEMO_LOGIN_OTP = '246810'; // mã OTP của nhân viên không có email, hiệu lực 10 phút sau khi chạy seed
/**
 * Id của các vai nhân viên mẫu (huy, quan, thinh, mai…). `staff` = bảng vai → email tài khoản THẬT (--staff);
 * vai không có trong bảng dùng tài khoản mẫu @demo.diemhen.vn.
 */
export async function staffIdsOf(keys, staff) {
  const emailOf = Object.fromEntries(keys.map((k) => [k, staff?.[k] ?? `${k}${DEMO_EMAIL_DOMAIN}`]));
  const users = await User.find({ email: { $in: Object.values(emailOf) } }, { email: 1 }).lean();
  const byEmail = new Map(users.map((u) => [u.email, u._id]));
  return Object.fromEntries(keys.filter((k) => byEmail.has(emailOf[k])).map((k) => [k, byEmail.get(emailOf[k])]));
}
const DEMO_SHIFT_NAME = `${DEMO_PREFIX}Ca tối (nhân viên mẫu)`;
const DEVICE = {
  posMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
  tablet: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/604.1',
  posWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
};

export function demoStaff(now) {
  return [
    {
      // Quản lý sảnh: tài khoản Nhân viên + quyền mẫu QUẢN LÝ → quản lý chấm công (xếp ca, duyệt công, Wi-Fi của quán,
      // đổi máy chấm công) + quản lý tài khoản nhân viên (staff.manage)
      code: 'NV-9001', template: 'MANAGER', role: 'STAFF', fullName: 'Nguyễn Quân (mẫu)', email: `quan${DEMO_EMAIL_DOMAIN}`,
      permissions: ['customer.viewFullPhone', 'point.adjust', 'point.view', 'shift.manage', 'staff.manage'],
      phone: '0390090001', position: 'Quản lý sàn đấu', state: 'ON_SHIFT',
      session: { ip: '14.161.22.45', ua: DEVICE.tablet, ago: 12 * MINUTE }, createdDaysAgo: 300,
    },
    {
      code: 'NV-9002', template: 'STAFF', role: 'STAFF', staffType: 'COUNTER', fullName: 'Lê Thị Mai (mẫu)', email: `mai${DEMO_EMAIL_DOMAIN}`,
      phone: '0390090002', position: 'Thu ngân ca tối', state: 'ONLINE',
      session: { ip: '14.161.22.40', ua: DEVICE.posWin, ago: 35 * MINUTE }, createdDaysAgo: 120,
    },
    {
      code: 'NV-9003', template: 'STAFF', role: 'STAFF', staffType: 'COUNTER', fullName: 'Võ Văn Phát (mẫu)', email: `phat${DEMO_EMAIL_DOMAIN}`,
      phone: '0390090003', position: 'Thu ngân ca sáng', state: 'LOCKED',
      lockReason: 'Nghỉ việc / Chấm dứt hợp đồng lao động', lockedAgo: 3 * DAY,
      session: { ip: '14.161.22.41', ua: DEVICE.posWin, ago: 3 * DAY + HOUR, revoked: true }, createdDaysAgo: 200,
    },
    {
      code: 'NV-9004', template: 'STAFF', role: 'STAFF', fullName: 'Đặng Quốc Huy (mẫu)', email: `huy${DEMO_EMAIL_DOMAIN}`,
      phone: '0390090004', position: 'Phục vụ & Sàn Carom', state: 'OFFLINE',
      session: { ip: '14.161.22.42', ua: DEVICE.posWin, ago: 20 * HOUR, revoked: true }, createdDaysAgo: 90,
    },
    {
      // Mới tạo, đang dùng mật khẩu tạm (hết hạn sau 24h) → đăng nhập bị bắt đổi mật khẩu
      code: 'NV-9005', template: 'STAFF', role: 'STAFF', staffType: 'COUNTER', fullName: 'Phạm Nhật Minh (mẫu)', email: `minh${DEMO_EMAIL_DOMAIN}`,
      phone: '0390090005', position: 'Thu ngân thử việc', state: 'OFFLINE', tempPassword: true, createdDaysAgo: 0.2,
    },
    {
      // Ma trận quyền tùy chỉnh: bị thu hồi "Hủy hóa đơn", được cấp thêm "Xem nhật ký giao dịch điểm"
      code: 'NV-9006', template: 'STAFF', role: 'STAFF', staffType: 'COUNTER', fullName: 'Trương Ngọc Lan (mẫu)', email: `lan${DEMO_EMAIL_DOMAIN}`,
      phone: '0390090006', position: 'Thu ngân ca chiều', state: 'OFFLINE',
      permissions: ['point.view'], revokedPermissions: ['invoice.cancel'],
      session: { ip: '14.161.22.43', ua: DEVICE.posMac, ago: 2 * DAY, revoked: true }, createdDaysAgo: 45,
    },
    {
      code: 'NV-9007', template: 'BOSS', role: 'BOSS', fullName: 'Hoàng Đức Thịnh (mẫu)', email: `thinh${DEMO_EMAIL_DOMAIN}`,
      phone: '0390090007', position: 'Đồng sở hữu', state: 'OFFLINE',
      session: { ip: '118.69.182.11', ua: DEVICE.posMac, ago: 5 * DAY, revoked: true }, createdDaysAgo: 500,
    },
    {
      // Vừa tạo bằng SĐT, chưa quét mã QR: không có email, đang chờ đăng nhập bằng OTP 6 số
      code: 'NV-9008', template: 'STAFF', role: 'STAFF', fullName: 'Bùi Gia Bảo (mẫu)', email: null,
      phone: '0390090008', position: 'Phục vụ thử việc', state: 'OFFLINE', otp: true, createdDaysAgo: 0,
    },
    {
      // Đồng nghiệp của Huy: cùng ca, đổi / nhường ca, nhiệm vụ 2 người (quản lý Quân không có lịch làm việc, 30/12/2026)
      code: 'NV-9009', template: 'STAFF', role: 'STAFF', fullName: 'Lý Hoài An (mẫu)', email: `an${DEMO_EMAIL_DOMAIN}`,
      phone: '0390090009', position: 'Phục vụ & Sàn Pocket', state: 'OFFLINE', createdDaysAgo: 60,
    },
  ].map((s) => ({ ...s, createdAt: new Date(now - s.createdDaysAgo * DAY) }));
}

// Tài khoản mẫu đã bỏ (23/12/2026: bỏ loại "Máy chấm công") – reset vẫn xoá nếu DB dev còn
const RETIRED_EMAILS = [`kiosk${DEMO_EMAIL_DOMAIN}`];
const demoEmails = (now) => [...demoStaff(now).map((s) => s.email).filter(Boolean), ...RETIRED_EMAILS];
const NO_EMAIL_PHONES = ['0390090008'];

export default {
  name: 'users',
  description: 'M32: 9 tài khoản nhân viên mẫu (trong ca / online / offline / đã khóa / mật khẩu tạm / chờ quét mã OTP, không email / quyền tùy chỉnh / Boss phụ; 4 tài khoản quầy + 4 nhân viên, 1 là quản lý)',
  dependsOn: [],

  async seed({ now }) {
    const [passwordHash, tempHash, otpHash] = await Promise.all([DEMO_PASSWORD, DEMO_TEMP_PASSWORD, DEMO_LOGIN_OTP].map((p) => bcrypt.hash(p, 10)));
    const staff = demoStaff(now);
    const ids = {};
    let sessions = 0;

    for (const s of staff) {
      const locked = s.state === 'LOCKED';
      const user = await User.findOneAndUpdate(
        s.email ? { email: s.email } : { phone: s.phone, role: 'STAFF' },
        {
          $set: {
            fullName: s.fullName,
            phone: s.phone,
            passwordHash: s.otp ? otpHash : s.tempPassword ? tempHash : passwordHash,
            role: s.role,
            // Thu ngân = tài khoản quầy; quản lý sàn / phục vụ = nhân viên (Dashboard Nhân viên)
            staffType: s.role === 'STAFF' ? (s.staffType ?? 'EMPLOYEE') : null,
            permissions: s.permissions ?? [],
            revokedPermissions: s.revokedPermissions ?? [],
            status: locked ? 'LOCKED' : 'ACTIVE',
            emailVerifiedAt: s.email ? s.createdAt : null,
            mustChangePassword: Boolean(s.tempPassword || s.otp),
            tempPasswordExpiresAt: s.otp ? new Date(now + 10 * MINUTE) : s.tempPassword ? new Date(now + 20 * HOUR) : null,
            lockReason: locked ? s.lockReason : null,
            lockedAt: locked ? new Date(now - s.lockedAgo) : null,
            lastLoginAt: s.session ? new Date(now - s.session.ago) : null,
            failedLoginCount: 0,
            lockedUntil: null,
            createdAt: s.createdAt,
            // Nhiều quán: nhân viên mẫu thuộc quán đang chạy seed (users không tự gắn quán)
            storeId: storeFilter().storeId ?? null,
          },
        },
        { ...UPSERT, timestamps: false },
      );
      ids[s.code] = user._id;

      await StaffProfile.findOneAndUpdate(
        { userId: user._id },
        { $set: { employeeCode: s.code, template: s.template, position: s.position } },
        UPSERT,
      );

      if (s.session) {
        const at = new Date(now - s.session.ago);
        // familyId cố định theo mã NV → chạy lại cập nhật đúng phiên cũ, không tạo thêm
        await Session.findOneAndUpdate(
          { userId: user._id, familyId: `${DEMO_PREFIX}${s.code}` },
          {
            $set: {
              refreshTokenHash: `${DEMO_PREFIX}khong-dung-duoc`,
              ip: s.session.ip,
              userAgent: s.session.ua,
              expiresAt: new Date(at.getTime() + 30 * DAY),
              revokedAt: s.session.revoked ? new Date(at.getTime() + 8 * HOUR) : null,
              createdAt: at,
              updatedAt: at,
            },
          },
          { ...UPSERT, timestamps: false },
        );
        sessions += 1;
      }
    }

    // Ca đang mở có nhân viên "trong ca" → bảng hiện "Đang trực ca"
    const onShift = staff.filter((s) => s.state === 'ON_SHIFT').map((s) => ids[s.code]);
    const vnDate = new Date(now + 7 * HOUR).toISOString().slice(0, 10);
    await Shift.findOneAndUpdate(
      { name: DEMO_SHIFT_NAME },
      { $set: { shiftDate: vnDate, startAt: new Date(now - 3 * HOUR), endAt: null, staffIds: onShift, status: 'OPEN' } },
      UPSERT,
    );

    return { 'tài khoản nhân viên': staff.length, 'phiên đăng nhập': sessions, 'ca đang mở': 1 };
  },

  async reset({ now }) {
    const users = await User.find(
      { $or: [{ email: { $in: demoEmails(now) } }, { phone: { $in: NO_EMAIL_PHONES }, role: 'STAFF', fullName: /\(mẫu\)$/ }] },
      { _id: 1 },
    );
    const userIds = users.map((u) => u._id);
    const [s, p, sh, u] = await Promise.all([
      Session.deleteMany({ userId: { $in: userIds } }),
      StaffProfile.deleteMany({ userId: { $in: userIds } }),
      Shift.deleteMany({ name: DEMO_SHIFT_NAME }),
      User.deleteMany({ _id: { $in: userIds } }),
    ]);
    return { 'tài khoản nhân viên': u.deletedCount, 'hồ sơ nhân viên': p.deletedCount, 'phiên đăng nhập': s.deletedCount, 'ca đang mở': sh.deletedCount };
  },
};
