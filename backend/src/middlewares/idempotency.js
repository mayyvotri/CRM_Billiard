import crypto from 'node:crypto';
import { IdempotencyKey } from '../models/IdempotencyKey.js';
import { AppError } from '../utils/AppError.js';

// Idempotency-Key cho API thay đổi tiền/điểm/voucher (mục 8.5).
// Dùng SAU authenticate:  router.post('/:id/claim', authenticate, idempotency(), ...)
//
// - Bắt buộc header Idempotency-Key (8–100 ký tự, frontend sinh UUID cho mỗi lần thao tác).
// - Lần đầu: giữ chỗ key (statusCode = null) rồi xử lý; xong thì lưu status + body.
// - Gửi lại cùng key + cùng request → trả lại đúng response cũ (header Idempotent-Replay: true).
// - Cùng key nhưng request khác → 400 VALIDATION_ERROR; request trước đang chạy → 409 INVALID_STATE.
// - Lỗi 5xx: xoá key để client thử lại được.

const KEY_RE = /^[A-Za-z0-9_-]{8,100}$/;
const TTL_MS = 24 * 60 * 60 * 1000;

const hashOf = (body) => crypto.createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');

export function idempotency() {
  return async (req, res, next) => {
    try {
      const key = req.get('Idempotency-Key');
      if (!key || !KEY_RE.test(key)) {
        throw new AppError('VALIDATION_ERROR', 'Thiếu hoặc sai header Idempotency-Key', [
          { field: 'header.Idempotency-Key', message: 'Idempotency-Key bắt buộc, 8–100 ký tự (chữ, số, - hoặc _)' },
        ]);
      }

      const userId = req.user.id;
      const endpoint = `${req.method} ${req.baseUrl}${req.path}`;
      const requestHash = hashOf(req.body);

      let record;
      try {
        record = await IdempotencyKey.create({
          key,
          userId,
          endpoint,
          requestHash,
          expiresAt: new Date(Date.now() + TTL_MS),
        });
      } catch (err) {
        if (err?.code !== 11000) throw err;
        // Key đã tồn tại → phát lại hoặc từ chối
        const existing = await IdempotencyKey.findOne({ key, userId });
        if (!existing) throw new AppError('INVALID_STATE', 'Request đang được xử lý, vui lòng thử lại');
        if (existing.endpoint !== endpoint || existing.requestHash !== requestHash) {
          throw new AppError('VALIDATION_ERROR', 'Idempotency-Key đã được dùng cho một request khác');
        }
        if (existing.statusCode === null) {
          throw new AppError('INVALID_STATE', 'Request trước với cùng Idempotency-Key đang được xử lý');
        }
        res.set('Idempotent-Replay', 'true');
        return res.status(existing.statusCode).json(existing.responseSnapshot);
      }

      // Bọc res.json để lưu kết quả khi xử lý xong
      const originalJson = res.json.bind(res);
      res.json = (body) => {
        const status = res.statusCode;
        const save =
          status >= 500
            ? IdempotencyKey.deleteOne({ _id: record._id })
            : IdempotencyKey.updateOne({ _id: record._id }, { statusCode: status, responseSnapshot: body });
        // Ghi xong mới trả response, để request lặp ngay sau đó luôn thấy kết quả
        save
          .catch((e) => console.error(`[${req.id}] Lưu idempotency key lỗi`, e))
          .finally(() => originalJson(body));
        return res;
      };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}
