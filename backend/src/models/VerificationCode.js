import mongoose from 'mongoose';

// Collection verificationCodes: mã xác thực email, OTP, mã đặt lại mật khẩu (tài liệu mục 7, 16).
// Mã 6 chữ số, hết hạn 10 phút, tối đa 5 lần thử, chỉ lưu dạng hash.
// ADJUSTMENT_APPROVAL: OTP Boss nhập khi duyệt điều chỉnh điểm vượt ngưỡng (M23)
// LOGIN_2FA: mã xác thực 2 lớp khi Boss đăng nhập (M32, chính sách "2FA bắt buộc Boss")
// PHONE_CHANGE: mã gửi về email để xác nhận tự đổi SĐT ở Hồ sơ cá nhân (UC-07; hash gắn kèm SĐT mới)
export const CODE_PURPOSE = ['EMAIL_VERIFY', 'PASSWORD_RESET', 'ACCOUNT_ACTIVATION', 'ADJUSTMENT_APPROVAL', 'LOGIN_2FA', 'PHONE_CHANGE'];

const verificationCodeSchema = new mongoose.Schema(
  {
    target: { type: String, required: true }, // email hoặc SĐT nhận mã
    purpose: { type: String, enum: CODE_PURPOSE, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    codeHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'verificationCodes' },
);

verificationCodeSchema.index({ target: 1, purpose: 1, createdAt: -1 });
// MongoDB tự xoá mã khi hết hạn
verificationCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const VerificationCode = mongoose.model('VerificationCode', verificationCodeSchema);
