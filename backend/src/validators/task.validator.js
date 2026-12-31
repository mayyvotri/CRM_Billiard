import { z } from 'zod';
import { TASK_REPEATS } from '../models/TaskTemplate.js';

// Nhiệm vụ của nhân viên (28/12/2026)
const objectId = (what) => z.string({ error: `Thiếu ${what}` }).regex(/^[a-fA-F0-9]{24}$/, `Mã ${what} không hợp lệ`);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

export const idParamsSchema = z.object({ id: objectId('nhiệm vụ') });
const note = (min, msg) => z.string({ error: msg }).trim().min(min, msg).max(300, 'Tối đa 300 ký tự');
export const excuseSchema = z.object({ reason: note(3, 'Ghi lý do không làm kịp (tối thiểu 3 ký tự)') }).strict();
export const approveSchema = z
  .object({ percent: z.number({ error: 'Chọn mức hoàn thành' }).int('Mức hoàn thành là số nguyên').min(0, 'Từ 0 đến 100%').max(100, 'Từ 0 đến 100%'), note: z.string().trim().max(300, 'Tối đa 300 ký tự').nullable().optional() })
  .strict()
  .refine((v) => v.percent > 0 || (v.note ?? '').length >= 3, { path: ['note'], message: 'Huỷ thưởng thì ghi lý do (tối thiểu 3 ký tự)' });
export const settingsSchema = z.object({ maxPerDay: z.number({ error: 'Nhập số nhiệm vụ' }).int('Số nguyên').min(1, 'Ít nhất 1').max(20, 'Tối đa 20'), excludedIds: z.array(objectId('nhân viên')).max(200), boardDays: z.number().int('Số nguyên').min(1, 'Ít nhất 1 ngày').max(14, 'Tối đa 14 ngày').optional() }).strict();
export const monthQuerySchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Tháng có dạng YYYY-MM').optional() });
const day = (what) => z.string({ error: `Thiếu ${what}` }).refine(isDate, `${what} có dạng YYYY-MM-DD`);
export const weekQuerySchema = z.object({ week: day('Tuần').optional() });
const slot = { date: day('Ngày'), shiftTemplateId: objectId('ca'), userIds: z.array(objectId('nhân viên'), { error: 'Chọn nhân viên' }).min(1, 'Chọn ít nhất 1 nhân viên').max(10, 'Tối đa 10 người') };
export const planSchema = z.object({ templateId: objectId('nhiệm vụ'), ...slot }).strict();
export const moveSchema = z.object(slot).strict();
export const takerParamsSchema = z.object({ id: objectId('nhiệm vụ'), userId: objectId('nhân viên') });
export const takeSchema = z.object({ shiftId: objectId('ca') }).strict();
export const assignSchema = z.object({ userId: objectId('nhân viên'), shiftId: objectId('ca') }).strict();
export const rejectSchema = z.object({ note: z.string({ error: 'Vui lòng nhập lý do' }).trim().min(3, 'Lý do tối thiểu 3 ký tự').max(300, 'Lý do tối đa 300 ký tự') }).strict();
export const templateSchema = z
  .object({
    name: z.string({ error: 'Vui lòng nhập tên nhiệm vụ' }).trim().min(1, 'Vui lòng nhập tên nhiệm vụ').max(80, 'Tên tối đa 80 ký tự'),
    description: z.string().trim().max(500, 'Mô tả tối đa 500 ký tự').nullable().optional(),
    mandatory: z.boolean({ error: 'Chọn bắt buộc hoặc tự nguyện' }),
    repeat: z.enum(TASK_REPEATS, { error: 'Chọn theo lịch tuần, mỗi ngày, mỗi tuần hoặc 1 lần' }),
    date: z.string().refine(isDate, 'Ngày làm có dạng YYYY-MM-DD').nullable().optional(),
    reward: z.number({ error: 'Tiền thưởng là số nguyên' }).int('Tiền thưởng là số nguyên').min(0, 'Tiền thưởng không âm'),
    needed: z.number({ error: 'Số người là số nguyên' }).int('Số người là số nguyên').min(1, 'Cần ít nhất 1 người').max(10, 'Tối đa 10 người'),
    positionId: objectId('khu vực').nullable().optional(),
    shiftTemplateId: objectId('ca').nullable().optional(),
    shiftTemplateIds: z.array(objectId('ca')).max(10, 'Tối đa 10 ca').optional(), // nhiệm vụ mặc định: các ca phải làm, bỏ trống = mọi ca
  })
  .strict()
  .refine((v) => v.repeat !== 'ONCE' || !!v.date, { path: ['date'], message: 'Chọn ngày làm' })
  .refine((v) => !v.mandatory || ['DAILY', 'MANUAL'].includes(v.repeat), { path: ['repeat'], message: 'Nhiệm vụ bắt buộc chỉ có mặc định mỗi ngày hoặc quản lý giao' });
