import mongoose from 'mongoose';
import { tenantPlugin } from './plugins/tenant.plugin.js';

// Collection customers (tài liệu mục 7, 7.3).
// Tiền là số nguyên VND, điểm là số nguyên. Không xoá cứng: dùng status MERGED/ANONYMIZED.
export const CUSTOMER_STATUS = ['ACTIVE', 'LOCKED', 'MERGED', 'ANONYMIZED'];
// Sở thích bộ môn bida (M19 modal tạo khách): Pocket / Carom / cả hai; null = chưa khai báo
export const FAVORITE_GAMES = ['POCKET', 'CARAM', 'BOTH'];

const integer = () => ({ type: Number, default: 0, validate: Number.isInteger });

const customerSchema = new mongoose.Schema(
  {
    // null = khách tạo tại quầy, chưa kích hoạt tài khoản (UC-60)
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    customerCode: { type: String, required: true, unique: true },
    fullName: { type: String, required: true, trim: true },
    // null: khách đăng ký bằng Google chưa bổ sung SĐT (thêm sau ở Hồ sơ cá nhân), hoặc đã ANONYMIZED
    phone: { type: String, default: null },
    birthday: { type: Date, default: null },
    // Địa chỉ: khách tự cập nhật ở Hồ sơ cá nhân (đồng bộ từ users.address sang mọi thẻ hội viên)
    address: { type: String, trim: true, maxlength: 255, default: null },
    note: { type: String, default: '' },
    favoriteGame: { type: String, enum: [...FAVORITE_GAMES, null], default: null },

    pointBalance: integer(),
    totalPointsEarned: integer(),
    totalPointsSpent: integer(),
    totalSpent: integer(),
    totalVisits: integer(),
    customerTier: { type: String, default: 'MEMBER' },
    // Hạng thành viên (14/12/2026): điểm xét hạng = điểm tích luỹ, nhưng bị hạ về mức sàn của hạng thấp hơn
    // khi tụt hạng vì không hoạt động (khách phải tích thêm mới lên lại). Không ảnh hưởng số dư đổi quà.
    tierPoints: integer(),
    // Lần hoạt động gần nhất (hoá đơn tích điểm) và lần đổi hạng gần nhất: mốc xét tụt hạng
    lastActivityAt: { type: Date, default: null },
    tierChangedAt: { type: Date, default: null },

    status: { type: String, enum: CUSTOMER_STATUS, default: 'ACTIVE' },
    // Khoá tích điểm (Boss, M20): hoá đơn PAID trong thời gian khoá không cộng điểm (áp dụng khi có module hoá đơn)
    pointsLock: {
      locked: { type: Boolean, default: false },
      reason: { type: String, default: '' },
      lockedAt: { type: Date, default: null },
      lockedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    },
    mergedInto: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

// Mỗi số điện thoại chỉ có một hồ sơ đang hoạt động trong MỖI QUÁN (mục 7.1, nhiều quán 14/12/2026).
// Chỉ xét hồ sơ CÓ số ($type string): nhiều khách Google chưa có SĐT (phone = null) trong cùng quán không bị coi là trùng.
customerSchema.index(
  { storeId: 1, phone: 1 },
  { unique: true, partialFilterExpression: { phone: { $type: 'string' }, status: { $in: ['ACTIVE', 'LOCKED'] } } },
);
customerSchema.index({ userId: 1 });
// Một tài khoản khách chỉ có một thẻ hội viên đang hoạt động ở mỗi quán
customerSchema.index(
  { userId: 1, storeId: 1 },
  { unique: true, partialFilterExpression: { userId: { $type: 'objectId' }, status: { $in: ['ACTIVE', 'LOCKED'] } } },
);
// Dashboard (UC-54): đếm khách mới theo khoảng thời gian
customerSchema.index({ createdAt: -1 });
// Danh sách khách (UC-10): lọc theo trạng thái / đã kích hoạt, mới nhất trước
customerSchema.index({ status: 1, userId: 1, createdAt: -1 });

// Nhiều quán: gắn storeId + tự lọc theo quán đang làm việc
customerSchema.plugin(tenantPlugin);

export const Customer = mongoose.model('Customer', customerSchema);
