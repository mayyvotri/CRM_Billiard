import { z } from 'zod';
import { SHIFT_STATUS } from '../models/Shift.js';

// UC-70 ca làm việc + UC-B03 kết ca.
const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);
const isoDate = (label) => z.iso.datetime({ error: `${label} không hợp lệ (ISO 8601)` });

export const shiftIdParamsSchema = z.object({ id: objectId('Mã ca không hợp lệ') });

export const openShiftSchema = z.object({
  name: z.string().trim().min(2, 'Tên ca tối thiểu 2 ký tự').max(40, 'Tên ca tối đa 40 ký tự').optional(),
});

export const closeShiftSchema = z.object({
  countedCash: z.number({ error: 'Nhập số tiền mặt thực đếm' }).int('Tiền mặt phải là số nguyên (VND)').min(0, 'Tiền mặt không được âm'),
  note: z.string().trim().max(500, 'Ghi chú tối đa 500 ký tự').default(''),
  force: z.boolean().default(false), // vẫn kết ca khi còn hóa đơn lưu tạm
});

export const myWeekQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date có dạng YYYY-MM-DD').optional(),
});

export const listShiftsQuerySchema = z.object({
  from: isoDate('from').optional(),
  to: isoDate('to').optional(),
  status: z.enum(SHIFT_STATUS, { error: `status chỉ nhận: ${SHIFT_STATUS.join(', ')}` }).optional(),
});

export const scheduleShiftSchema = z.object({
  name: z.string({ error: 'Nhập tên ca' }).trim().min(2, 'Tên ca tối thiểu 2 ký tự').max(40, 'Tên ca tối đa 40 ký tự'),
  startAt: isoDate('Giờ bắt đầu'),
  plannedEndAt: isoDate('Giờ kết thúc'),
  staffIds: z.array(objectId('Mã nhân viên không hợp lệ'), { error: 'Chọn nhân viên' }).min(1, 'Chọn ít nhất 1 nhân viên').max(20, 'Tối đa 20 nhân viên'),
  allowDouble: z.boolean().optional(), // xác nhận xếp ca thứ 2 trong ngày
});
