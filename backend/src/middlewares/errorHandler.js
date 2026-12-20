import { AppError } from '../utils/AppError.js';

// Express 4 không tự bắt lỗi trong hàm async. Bọc mọi controller async bằng asyncHandler
// để lỗi được chuyển tới errorHandler thay vì làm treo request.
export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Route không tồn tại -> 404 NOT_FOUND
export function notFound(req, res, next) {
  next(new AppError('NOT_FOUND', `Không tìm thấy ${req.method} ${req.originalUrl}`));
}

// Middleware lỗi cuối cùng: mọi lỗi đều trả về dạng
// { success: false, error: { code, message, details? } } (mục 8.5).
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  let error = err;

  // Body JSON sai cú pháp
  if (err.type === 'entity.parse.failed') {
    error = new AppError('VALIDATION_ERROR', 'Body không phải JSON hợp lệ');
  }

  if (!(error instanceof AppError)) {
    console.error(`[${req.id}]`, err);
    error = new AppError(
      'INTERNAL_ERROR',
      process.env.NODE_ENV === 'production' ? 'Lỗi hệ thống' : err.message,
    );
  }

  const body = { success: false, error: { code: error.code, message: error.message } };
  if (error.details) body.error.details = error.details;
  res.status(error.status).json(body);
}
