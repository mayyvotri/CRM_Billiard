import { z } from 'zod';

// Thiết lập lịch tuần (23/12/2026): vị trí làm việc, ca mẫu, định biên theo từng thứ.
const objectIdRe = /^[a-fA-F0-9]{24}$/;
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
const name = (what) => z.string({ error: `Vui lòng nhập tên ${what}` }).trim().min(1, `Vui lòng nhập tên ${what}`).max(40, `Tên ${what} tối đa 40 ký tự`);
const time = (what) => z.string({ error: `Giờ ${what} có dạng HH:mm` }).regex(timeRe, `Giờ ${what} có dạng HH:mm, vd 08:00`);

// Đợt 3: đăng ký 1 chỗ (ca + vị trí) của tuần này
export const signupSchema = z
  .object({
    shiftId: z.string({ error: 'Thiếu ca' }).regex(objectIdRe, 'Mã ca không hợp lệ'),
    positionId: z.string({ error: 'Thiếu vị trí' }).regex(objectIdRe, 'Mã vị trí không hợp lệ'),
    requestDouble: z.boolean().optional(), // đã có ca trong ngày: gửi quản lý duyệt làm ca thứ 2
    reason: z.string().trim().max(300, 'Lý do tối đa 300 ký tự').optional(),
  })
  .strict();
export const shiftIdParamsSchema = z.object({ shiftId: z.string().regex(objectIdRe, 'Mã ca không hợp lệ') });

// Đợt 4: quản lý xếp lịch tuần
const monday = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'weekStart có dạng YYYY-MM-DD (ngày thứ 2)');
export const weekQuerySchema = z.object({ weekStart: monday.optional() });
export const signupOpenSchema = z.object({ weekStart: monday, open: z.boolean({ error: 'Chọn mở hoặc khoá' }) }).strict(); // mở / khoá đăng ký
export const publishSchema = z.object({ weekStart: monday }).strict();
export const assignSchema = z
  .object({
    userId: z.string({ error: 'Chọn nhân viên' }).regex(objectIdRe, 'Mã nhân viên không hợp lệ'),
    positionId: z.string({ error: 'Thiếu vị trí' }).regex(objectIdRe, 'Mã vị trí không hợp lệ'),
    allowDouble: z.boolean().optional(), // quản lý xác nhận xếp ca thứ 2 trong ngày
  })
  .strict();
export const shiftStaffParamsSchema = z.object({
  shiftId: z.string().regex(objectIdRe, 'Mã ca không hợp lệ'),
  userId: z.string().regex(objectIdRe, 'Mã nhân viên không hợp lệ'),
});

// Đổi ca (26/12/2026)
const id24 = (what) => z.string({ error: `Thiếu ${what}` }).regex(objectIdRe, `Mã ${what} không hợp lệ`);
export const swapOptionsQuerySchema = z.object({ shiftId: id24('ca').optional() });
export const createSwapSchema = z
  .object({ shiftId: id24('ca của bạn'), targetUserId: id24('nhân viên'), targetShiftId: id24('ca muốn đổi').optional() /* bỏ trống = nhường ca */, reason: z.string().trim().max(300, 'Lý do tối đa 300 ký tự').optional() })
  .strict();
export const approveSwapSchema = z.object({ note: z.string().trim().max(300, 'Ghi chú tối đa 300 ký tự').optional() }).strict();
export const rejectSwapSchema = z.object({ note: z.string({ error: 'Vui lòng nhập lý do' }).trim().min(3, 'Lý do tối thiểu 3 ký tự').max(300, 'Lý do tối đa 300 ký tự') }).strict();

// Xin đến trễ (28/12/2026)
export const createLateSchema = z
  .object({
    shiftId: id24('ca'),
    arriveAt: z.iso.datetime({ offset: true, error: 'Giờ đến không hợp lệ' }),
    reason: z.string({ error: 'Vui lòng nhập lý do' }).trim().min(3, 'Lý do tối thiểu 3 ký tự').max(300, 'Lý do tối đa 300 ký tự'),
  })
  .strict();
export const coverSchema = z.object({ userId: id24('nhân viên'), shiftId: id24('ca') }).strict();

export const idParamsSchema = z.object({ id: z.string().regex(objectIdRe, 'Mã không hợp lệ') });

export const positionSchema = z.object({ name: name('vị trí') }).strict();

// endTime null = làm tới hết khách
export const createTemplateSchema = z
  .object({ name: name('ca'), startTime: time('bắt đầu'), endTime: time('kết thúc').nullable() })
  .strict()
  .refine((v) => v.endTime !== v.startTime, { path: ['endTime'], message: 'Giờ kết thúc phải khác giờ bắt đầu' });

export const updateTemplateSchema = z
  .object({ name: name('ca').optional(), startTime: time('bắt đầu').optional(), endTime: time('kết thúc').nullable().optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Không có gì để cập nhật' });

export const staffingSchema = z
  .object({
    staffing: z
      .array(
        z.object({
          weekday: z.number({ error: 'weekday từ 1 (thứ 2) đến 7 (chủ nhật)' }).int().min(1, 'weekday từ 1 (thứ 2) đến 7 (chủ nhật)').max(7, 'weekday từ 1 (thứ 2) đến 7 (chủ nhật)'),
          positionId: z.string().regex(objectIdRe, 'Mã vị trí không hợp lệ'),
          count: z.number({ error: 'Số người là số nguyên từ 0 đến 20' }).int('Số người là số nguyên').min(0, 'Số người từ 0 đến 20').max(20, 'Mỗi vị trí tối đa 20 người / ca'),
        }),
      )
      .max(500, 'Quá nhiều dòng định biên'),
  })
  .strict();
