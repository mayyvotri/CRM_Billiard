import mongoose from 'mongoose';

// Collection idempotencyKeys: chống xử lý trùng request thay đổi tiền/điểm/voucher (tài liệu mục 7, 8.5).
// Gửi lại cùng { key, userId } → trả lại response đã lưu, không xử lý lần hai.
const idempotencyKeySchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    userId: { type: String, required: true },
    endpoint: { type: String, required: true }, // "POST /api/v1/campaigns/:id/claim" (URL thật)
    requestHash: { type: String, required: true }, // sha256 của body, chặn dùng lại key cho request khác
    // null khi request đầu đang xử lý
    statusCode: { type: Number, default: null },
    responseSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'idempotencyKeys' },
);

idempotencyKeySchema.index({ key: 1, userId: 1 }, { unique: true });
// TTL: Mongo tự xoá khi tới expiresAt
idempotencyKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const IdempotencyKey = mongoose.model('IdempotencyKey', idempotencyKeySchema);
