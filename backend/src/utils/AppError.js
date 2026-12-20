// Lỗi nghiệp vụ chuẩn. Service ném AppError, errorHandler chuyển thành response lỗi.
// Danh mục mã lỗi theo tài liệu mục 8.5. Frontend xử lý theo `code`, không theo `message`.
export const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  INVALID_SIGNATURE: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  DUPLICATE: 409,
  SOLD_OUT: 409,
  VOUCHER_ALREADY_USED: 409,
  INSUFFICIENT_POINTS: 422,
  CAMPAIGN_NOT_OPEN: 422,
  CLAIM_LIMIT_REACHED: 422,
  VOUCHER_EXPIRED: 422,
  VOUCHER_NOT_APPLICABLE: 422,
  ACCOUNT_LOCKED: 423,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = ERROR_STATUS[code] ? code : 'INTERNAL_ERROR';
    this.status = ERROR_STATUS[this.code];
    this.details = details;
  }
}
