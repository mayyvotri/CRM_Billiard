import { randomUUID } from 'node:crypto';

// Gắn mã X-Request-Id cho mỗi request để tra log (mục 8.5).
// Nếu client/proxy đã gửi sẵn X-Request-Id thì dùng lại.
export function requestId(req, res, next) {
  req.id = req.get('X-Request-Id') || randomUUID();
  res.set('X-Request-Id', req.id);
  next();
}
