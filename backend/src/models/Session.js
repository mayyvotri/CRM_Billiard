import mongoose from 'mongoose';

// Collection sessions: mỗi refresh token đang hợp lệ là một session (tài liệu mục 7, 16).
// Chỉ lưu HASH của refresh token -> lộ database cũng không dùng được token.
// familyId: các session sinh ra từ cùng một lần đăng nhập (qua nhiều lần xoay vòng).
const sessionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    refreshTokenHash: { type: String, required: true },
    familyId: { type: String, required: true },
    userAgent: { type: String, default: null },
    ip: { type: String, default: null },
    expiresAt: { type: Date, required: true },
    // Khác null = đã bị thu hồi (đã xoay vòng, đăng xuất, hoặc phát hiện dùng lại token)
    revokedAt: { type: Date, default: null },
    // REMOTE_LOGOUT: quản lý đăng xuất từ xa → dùng lại token này chỉ báo hết phiên, KHÔNG coi là token bị đánh cắp
    // (không thu hồi các phiên khác). null: xoay vòng / thu hồi khác (giữ cơ chế phát hiện dùng lại).
    revokeReason: { type: String, default: null },
  },
  { timestamps: true },
);

sessionSchema.index({ userId: 1, revokedAt: 1 });
// MongoDB tự xoá session khi hết hạn
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Session = mongoose.model('Session', sessionSchema);
