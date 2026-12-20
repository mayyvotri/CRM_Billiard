import mongoose from 'mongoose';

// Collection consents: lịch sử đồng ý điều khoản (tài liệu mục 7, UC-65).
// Là bằng chứng pháp lý: chỉ thêm hoặc đặt withdrawnAt, không xoá.
export const CONSENT_TYPES = ['TERMS', 'PRIVACY', 'LOYALTY_RULES', 'MARKETING'];

// Các loại bắt buộc khi tạo tài khoản (ô "Tôi đồng ý..." gộp cả 3)
export const REQUIRED_CONSENT_TYPES = ['TERMS', 'PRIVACY', 'LOYALTY_RULES'];

// Phiên bản hiện hành của từng văn bản. Khi nội dung thay đổi thì tăng số ở đây
// (bản ghi cũ giữ nguyên version cũ làm bằng chứng).
export const CONSENT_VERSIONS = {
  TERMS: '1.0',
  PRIVACY: '1.0',
  LOYALTY_RULES: '1.0',
  MARKETING: '1.0',
};

const consentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: CONSENT_TYPES, required: true },
    version: { type: String, required: true },
    acceptedAt: { type: Date, required: true },
    withdrawnAt: { type: Date, default: null }, // chỉ MARKETING được rút lại
  },
  { timestamps: true, collection: 'consents' },
);

// Mỗi user đồng ý mỗi phiên bản của mỗi loại đúng 1 lần (chống ghi trùng khi đăng ký song song)
consentSchema.index({ userId: 1, type: 1, version: 1 }, { unique: true });
consentSchema.index({ userId: 1, type: 1 });

export const Consent = mongoose.model('Consent', consentSchema);
