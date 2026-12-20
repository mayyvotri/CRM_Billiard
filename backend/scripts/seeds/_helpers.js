// Hàm + hằng số dùng chung cho các module dữ liệu mẫu (scripts/seeds/*.seed.js).

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// Tiền tố mã của bản ghi mẫu có mã riêng (voucherCode, transactionCode...): reset xoá theo tiền tố này
export const DEMO_PREFIX = 'DEMO-';

// Upsert theo khoá tự nhiên (tên, mã) để chạy lại nhiều lần không bị trùng.
// runValidators: dữ liệu mẫu cũng phải qua validate của model như dữ liệu thật.
export const UPSERT = { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true };

// Regex "bắt đầu bằng DEMO-" (an toàn: tiền tố cố định, không lấy từ input)
export const demoCodeRegex = (extra = '') => new RegExp(`^${DEMO_PREFIX}${extra}`);
