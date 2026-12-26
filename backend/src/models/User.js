import mongoose from 'mongoose';
import { ROLES, STAFF_TYPES } from '../utils/permissions.js';

// Collection users: tài khoản đăng nhập (tài liệu mục 7, 7.3).
// PENDING_VERIFICATION: đã đăng ký, chưa nhập mã xác thực email -> chưa được đăng nhập.
export const USER_STATUS = ['PENDING_VERIFICATION', 'ACTIVE', 'LOCKED', 'INACTIVE'];

const userSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true },
    // Nhân viên và khách mở tài khoản tại quầy không bắt buộc có email (27/12/2026): đăng nhập bằng SĐT. Admin / chủ quán vẫn cần email.
    email: { type: String, required: [function emailRequired() { return ![ROLES.STAFF, ROLES.CUSTOMER].includes(this.role); }, 'Email là bắt buộc'], lowercase: true, trim: true },
    phone: { type: String, default: null },
    // Địa chỉ tự nhập ở Hồ sơ cá nhân (UC-07), 1 ô tự do, không bắt buộc
    address: { type: String, trim: true, maxlength: 255, default: null },
    // Ảnh đại diện (Cloudinary, thư mục avatars); publicId để xoá ảnh cũ khi đổi / gỡ
    avatarUrl: { type: String, default: null },
    avatarPublicId: { type: String, default: null },
    // Chuỗi bcrypt đã chứa salt riêng của từng mật khẩu. select: false -> mặc định không bao giờ
    // được truy vấn ra; muốn so sánh mật khẩu phải .select('+passwordHash').
    // null = tài khoản tạo bằng Google, chưa đặt mật khẩu (đặt qua "Quên mật khẩu" nếu cần)
    passwordHash: { type: String, default: null, select: false },
    role: { type: String, enum: Object.values(ROLES), default: ROLES.CUSTOMER },
    // Quyền được Boss cấp thêm ngoài bộ mặc định theo role (mục 3.1)
    permissions: { type: [String], default: [] },
    // Quyền mặc định của role bị Boss thu hồi (M32 – ma trận quyền)
    revokedPermissions: { type: [String], default: [] },
    authProviders: {
      type: [{ provider: String, providerId: String, _id: false }],
      default: [],
    },
    status: { type: String, enum: USER_STATUS, default: 'PENDING_VERIFICATION' },
    emailVerifiedAt: { type: Date, default: null },

    // Chống dò mật khẩu: sai 5 lần liên tiếp -> khoá 15 phút (mục 16)
    failedLoginCount: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    passwordChangedAt: { type: Date, default: null },

    // M32 (UC-08): tài khoản nhân viên tạo bằng mật khẩu tạm.
    // mustChangePassword = true -> lần đăng nhập đầu phải đổi mật khẩu.
    // Nhân viên: mã OTP 6 số, hiệu lực 10 phút (quét mã QR); khách mở tại quầy: mật khẩu mặc định, 24 giờ; chủ quán: mật khẩu tạm 24h
    mustChangePassword: { type: Boolean, default: false },
    tempPasswordExpiresAt: { type: Date, default: null },
    // M32 (UC-09): thông tin khóa tài khoản
    lockReason: { type: String, default: null },
    lockedAt: { type: Date, default: null },
    lockedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    // Nhiều quán: chủ quán (BOSS) / nhân viên (STAFF) thuộc đúng 1 quán; ADMIN và khách hàng = null
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null },
    // Chỉ role STAFF: COUNTER = tài khoản quầy, EMPLOYEE = nhân viên (null = chưa đặt → coi là EMPLOYEE). Xem utils/permissions.js
    staffType: { type: String, enum: [...STAFF_TYPES, null], default: null },
    // Chấm công (22/12/2026): máy (điện thoại / máy tính bảng) đã gắn với tài khoản – lưu sha256 mã máy, không lưu mã gốc.
    // 1 tài khoản 1 máy, 1 máy 1 tài khoản. Chủ quán / quản lý "Đổi máy" = xoá để gắn máy mới.
    attendanceDevice: {
      hash: { type: String, default: null },
      label: { type: String, default: null }, // vd "iPhone · Safari"
      boundAt: { type: Date, default: null },
    },
    // Khách hàng: quán đang chọn gần nhất (mỗi quán là 1 thẻ hội viên riêng trong customers)
    lastStoreId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null },
  },
  { timestamps: true },
);

// Email không trùng, chỉ xét tài khoản CÓ email (nhân viên có thể không có). Tên khác index cũ "email_1" (unique cho cả
// tài khoản không email) để tạo song song được; index cũ được gỡ ở user.service.js (allowAccountsWithoutEmail).
userSchema.index({ email: 1 }, { name: 'email_unique_when_set', unique: true, partialFilterExpression: { email: { $gt: '' } } });
// Đăng nhập bằng SĐT (nhân viên, khách không có email)
userSchema.index({ phone: 1 });
userSchema.index({ storeId: 1, role: 1 });
// Một tài khoản Google (provider + sub) chỉ gắn với một user (UC-03, UC-04)
userSchema.index(
  { 'authProviders.provider': 1, 'authProviders.providerId': 1 },
  { unique: true, partialFilterExpression: { 'authProviders.providerId': { $exists: true } } },
);

export const User = mongoose.model('User', userSchema);
