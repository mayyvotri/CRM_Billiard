# Mẫu Model (Mongoose)

Mẫu sống: `backend/src/models/Customer.js`, `backend/src/models/AuditLog.js`

```js
import mongoose from 'mongoose';

// Collection <tên> (tài liệu mục 7 / 7.3). Ghi rõ mục tài liệu để người sau đối chiếu.
export const <ENTITY>_STATUS = ['ACTIVE', 'INACTIVE'];

// Tiền (VND) và điểm luôn là số nguyên
const integer = () => ({ type: Number, default: 0, validate: Number.isInteger });

const <entity>Schema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
    amount: integer(),
    status: { type: String, enum: <ENTITY>_STATUS, default: 'ACTIVE' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  // Tên collection camelCase theo tài liệu (pointTransactions, auditLogs...)
  { timestamps: true, collection: '<collectionName>' },
);

// Index lấy từ mục 7.1 của tài liệu. Unique index là lớp chống trùng cuối cùng khi có race.
<entity>Schema.index({ customerId: 1, createdAt: -1 });

export const <Entity> = mongoose.model('<Entity>', <entity>Schema);
```

## Quy tắc
- Export named (`export const Customer`), import kèm `.js`.
- Tiền/điểm dùng `integer()`, không dùng số thực.
- Lịch sử tiền/điểm/voucher (pointTransactions, refunds, auditLogs...) chỉ thêm, không sửa/xoá.
  Không viết hàm delete cho các collection này.
- Không xoá cứng khách/hóa đơn: dùng `status` (MERGED, ANONYMIZED, CANCELLED...).
- Index "chỉ một bản ghi đang hoạt động" dùng `partialFilterExpression` (xem index `phone` trong Customer).
- `null` cho tham chiếu tuỳ chọn (ví dụ `customerId` của khách vãng lai), không bỏ trống.
