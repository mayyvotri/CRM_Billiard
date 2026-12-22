import { z } from 'zod';

// Chấm công: quét mã QR, xem công của mình, bảng công theo ngày.
export const scanSchema = z.object({
  token: z.string({ error: 'Thiếu mã chấm công' }).trim().min(1, 'Thiếu mã chấm công').max(200, 'Đây không phải mã chấm công'),
  action: z.enum(['IN', 'OUT'], { error: 'action chỉ nhận IN (vào ca) hoặc OUT (tan ca)' }),
});

export const myMonthQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month có dạng YYYY-MM').optional(),
});

const objectIdRe = /^[a-fA-F0-9]{24}$/;
const reason = z.string({ error: 'Vui lòng nhập lý do' }).trim().min(3, 'Lý do tối thiểu 3 ký tự').max(300, 'Lý do tối đa 300 ký tự');

// Nhân viên gửi "Sửa công" cho lượt quên chấm tan ca: giờ về thật + lý do
export const correctionSchema = z
  .object({
    attendanceId: z.string({ error: 'Thiếu lượt chấm công' }).regex(objectIdRe, 'Mã lượt chấm công không hợp lệ'),
    checkOutAt: z.iso.datetime({ offset: true, error: 'Giờ về không hợp lệ (ISO 8601)' }),
    reason,
  })
  .strict();

export const requestIdParamsSchema = z.object({ id: z.string().regex(objectIdRe, 'Mã yêu cầu không hợp lệ') });
// Wi-Fi cố định của quán: tên gợi nhớ (vd "Wi-Fi tầng 1"); mạng lấy từ địa chỉ của máy đang gọi, không nhận từ client
export const storeWifiSchema = z
  .object({ label: z.string({ error: 'Vui lòng nhập tên Wi-Fi' }).trim().min(1, 'Vui lòng nhập tên Wi-Fi').max(40, 'Tên Wi-Fi tối đa 40 ký tự') })
  .strict();
export const storeWifiParamsSchema = z.object({ id: z.string().regex(/^[a-f0-9]{12}$/, 'Mã Wi-Fi không hợp lệ') });

export const deviceUserParamsSchema = z.object({ userId: z.string().regex(objectIdRe, 'Mã nhân viên không hợp lệ') });

export const listRequestsQuerySchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'ALL'], { error: 'status chỉ nhận PENDING, APPROVED, REJECTED, ALL' }).default('PENDING'),
});

// Duyệt: ghi chú tuỳ chọn · Từ chối: bắt buộc lý do
export const approveSchema = z.object({ note: z.string().trim().max(300, 'Ghi chú tối đa 300 ký tự').optional() }).strict();
export const rejectSchema = z.object({ note: reason }).strict();

export const dayBoardQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date có dạng YYYY-MM-DD').optional(),
});
