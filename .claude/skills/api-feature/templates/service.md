# Mẫu Service (nghiệp vụ + transaction)

Mẫu sống: `backend/src/services/customer.service.js`

```js
import mongoose from 'mongoose';
import { <Entity> } from '../models/<Entity>.js';
import { AuditLog } from '../models/AuditLog.js';
import { AppError } from '../utils/AppError.js';

// 1. DTO: chỉ trả trường frontend được xem. Không bao giờ trả document Mongoose thô.
export function to<Entity>DTO(doc, viewer) {
  return {
    id: doc._id.toString(),
    code: doc.code,
    amount: doc.amount,
    status: doc.status,
    createdAt: doc.createdAt.toISOString(), // thời gian luôn ISO UTC
  };
}

/**
 * 2. Mỗi UC một hàm, có JSDoc ghi mã UC.
 * @param {object} input  dữ liệu đã validate (req.validated.body)
 * @param {object} ctx    { actor: req.user, requestId: req.id }
 */
export async function do<Action>(input, { actor, requestId }) {
  // 3. Kiểm tra tồn tại / quyền sở hữu -> ném AppError với mã chuẩn
  const doc = await <Entity>.findById(input.id);
  if (!doc) throw new AppError('NOT_FOUND', 'Không tìm thấy <entity>');

  // Customer chỉ được thao tác dữ liệu của chính mình (chặn IDOR)
  if (actor.role === 'CUSTOMER' && String(doc.customerId) !== actor.customerId) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy <entity>');
  }

  // 4. Ghi nhiều document -> transaction. Lỗi giữa chừng thì không lưu gì.
  let result;
  await mongoose.connection.transaction(async (session) => {
    // 5. Update CÓ ĐIỀU KIỆN để chống race (2 request cùng lúc):
    //    điều kiện trạng thái/số dư nằm ngay trong filter, không "đọc rồi mới ghi".
    result = await <Entity>.findOneAndUpdate(
      { _id: doc._id, status: 'PENDING' },
      { $set: { status: 'DONE' } },
      { new: true, session },
    );
    if (!result) throw new AppError('INVALID_STATE', 'Trạng thái hiện tại không cho phép thao tác này');

    // 6. Audit log trong cùng transaction
    await AuditLog.create(
      [{ actorId: actor.id, action: '<ENTITY>_<ACTION>', entityType: '<Entity>', entityId: doc._id,
         before: { status: doc.status }, after: { status: result.status }, requestId }],
      { session },
    );
  });

  return result;
}
```

## Quy tắc
- **Toàn bộ nghiệp vụ nằm ở service**, không đặt trong controller hay route.
- Không nhận `req`/`res`; nhận `input` + `ctx` để test và tái sử dụng được (ví dụ POS integration
  gọi chung Invoice Service).
- Lỗi nghiệp vụ: `throw new AppError('<CODE>', 'message tiếng Việt', details?)`, chỉ dùng mã trong
  `utils/AppError.js`. Lỗi không lường trước thì để nguyên cho errorHandler trả 500.
- Mọi thao tác tiền/điểm/voucher: transaction + update có điều kiện + unique index.
  Bắt lỗi `err.code === 11000` (trùng unique) để trả kết quả hợp lý (xem `createCustomer`).
- Mã tự sinh tăng dần: bộ đếm nguyên tử `counters` với `findOneAndUpdate({ _id }, { $inc: { seq: 1 } }, { upsert: true })`
  (xem `nextCustomerCode`). Nếu module thứ 2 cũng cần thì tách ra `utils/sequence.js`.
- Thông tin nhạy cảm (SĐT) che bằng `maskPhone` nếu viewer thiếu `customer.viewFullPhone`.
