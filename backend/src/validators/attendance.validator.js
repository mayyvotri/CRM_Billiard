import { z } from 'zod';

// Chấm công: vào ca / tan ca, xem công của mình, bảng công theo ngày.

export const myMonthQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month có dạng YYYY-MM').optional(),
});

const objectIdRe = /^[a-fA-F0-9]{24}$/;
const reason = z.string({ error: 'Vui lòng nhập lý do' }).trim().min(3, 'Lý do tối thiểu 3 ký tự').max(300, 'Lý do tối đa 300 ký tự');

// relieves (IN): lượt chấm công của người mình vào thay, null / bỏ trống = không thay ai · reason (OUT): lý do ở lại thêm, có ghi mới gửi quản lý duyệt
export const clockSchema = z.object({
  action: z.enum(['IN', 'OUT'], { error: 'action chỉ nhận IN (vào ca) hoặc OUT (tan ca)' }),
  relieves: z.string().regex(objectIdRe, 'Mã lượt chấm công không hợp lệ').nullable().optional(),
  reason: reason.optional(), // early: ghi chú cho quản lý (không bắt buộc)
  early: z.boolean().optional(), // IN sớm hơn 5 phút trước giờ ca: xác nhận là vào ca sớm
});

// Người ca trước trả lời người vào sớm để thay mình
export const handoverSchema = z.object({ accept: z.boolean({ error: 'accept là true hoặc false' }) }).strict();

// Nhân viên gửi "Sửa công" cho lượt quên chấm tan ca: giờ về thật + lý do
export const correctionSchema = z
  .object({
    attendanceId: z.string({ error: 'Thiếu lượt chấm công' }).regex(objectIdRe, 'Mã lượt chấm công không hợp lệ'),
    checkOutAt: z.iso.datetime({ offset: true, error: 'Giờ về không hợp lệ (ISO 8601)' }),
    reason,
  })
  .strict();

// Xin vào ca đột xuất (không có ca trong lịch)
export const unscheduledSchema = z.object({ reason }).strict();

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

// Bỏ ca: penalty null / bỏ trống = để cuối tháng đánh giá
const penalty = z.number({ error: 'Mức phạt là số nguyên' }).int('Mức phạt là số nguyên').min(0, 'Mức phạt không âm').max(100_000_000, 'Mức phạt quá lớn');
export const walkoutSchema = z.object({ leftAt: z.iso.datetime({ offset: true, error: 'Giờ rời đi không hợp lệ' }).optional(), reason, penalty: penalty.nullable().optional() }).strict();
export const walkoutReviewSchema = z.object({ penalty, note: z.string().trim().max(300, 'Ghi chú tối đa 300 ký tự').optional() }).strict();

// Sửa công trực tiếp: giờ vào, giờ ra, lý do; overtime = phần ở lại sau ca tính luôn là tăng ca
const fixFields = { checkInAt: z.iso.datetime({ offset: true, error: 'Giờ vào không hợp lệ' }), checkOutAt: z.iso.datetime({ offset: true, error: 'Giờ ra không hợp lệ' }), overtime: z.boolean().optional(), reason };
export const fixSchema = z.object(fixFields).strict();
export const manualSchema = z.object({ userId: z.string().regex(objectIdRe, 'Mã nhân viên không hợp lệ'), ...fixFields }).strict();

// Chốt giờ ca tới hết khách: giờ chung + giờ riêng của từng người
export const closingSchema = z
  .object({
    endAt: z.iso.datetime({ offset: true, error: 'Giờ kết thúc không hợp lệ' }),
    people: z.array(z.object({ attendanceId: z.string().regex(objectIdRe, 'Mã lượt chấm công không hợp lệ'), endAt: z.iso.datetime({ offset: true, error: 'Giờ kết thúc không hợp lệ' }) }).strict()).max(50).optional(),
  })
  .strict();

// Phạt nhân viên: date bỏ trống = hôm nay; confirm = vẫn phạt khi ngày đó đã bị phạt
const fine = penalty.min(1, 'Số tiền phạt phải lớn hơn 0');
export const penaltySchema = z
  .object({ userId: z.string().regex(objectIdRe, 'Mã nhân viên không hợp lệ'), date: z.iso.date('date có dạng YYYY-MM-DD').optional(), amount: fine, reason, confirm: z.boolean().optional() })
  .strict();
export const penaltyUpdateSchema = z.object({ amount: fine, reason }).strict();

export const dayBoardQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date có dạng YYYY-MM-DD').optional(),
});
