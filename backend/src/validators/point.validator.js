import { z } from 'zod';
import { CUSTOM_GROUP_RE, isServiceCode } from '../models/PointConfig.js';

// M21: nhật ký giao dịch điểm toàn hệ thống (UC-29 phía quản trị, UC-57)

export const LEDGER_TYPES = ['EARN', 'REDEEM', 'CLAIM_VOUCHER', 'REVERSAL', 'REDEEM_REFUND', 'ADJUSTMENT', 'MERGE_IN', 'MERGE_OUT'];
// Người tạo: thu ngân (STAFF) / Boss / khách tự đổi (CUSTOMER) / hệ thống (không có người thực hiện)
export const LEDGER_ACTORS = ['STAFF', 'BOSS', 'CUSTOMER', 'SYSTEM'];
export const LEDGER_LIMITS = [20, 50, 100];
export const SUMMARY_RANGES = ['7d', '14d', '30d', 'quarter'];
export const MAX_LEDGER_DAYS = 366;

const isRealDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};
const dateParam = (name) =>
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${name} phải có dạng YYYY-MM-DD`).refine(isRealDate, `${name} không phải ngày hợp lệ`).optional();

export const ledgerQuerySchema = z
  .object({
    page: z.coerce.number({ error: 'page phải là số' }).int('page phải là số nguyên').min(1, 'page tối thiểu là 1').default(1),
    limit: z.coerce
      .number({ error: 'limit phải là số' })
      .refine((v) => LEDGER_LIMITS.includes(v), `limit chỉ nhận: ${LEDGER_LIMITS.join(', ')}`)
      .default(20),
    q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
    type: z.enum(LEDGER_TYPES, { error: `type chỉ nhận: ${LEDGER_TYPES.join(', ')}` }).optional(),
    actor: z.enum(LEDGER_ACTORS, { error: `actor chỉ nhận: ${LEDGER_ACTORS.join(', ')}` }).optional(),
    from: dateParam('from'),
    to: dateParam('to'),
  })
  .superRefine((v, ctx) => {
    if (!v.from || !v.to || !isRealDate(v.from) || !isRealDate(v.to)) return;
    const days = (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 + 1;
    if (days < 1) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to phải sau hoặc bằng from' });
    else if (days > MAX_LEDGER_DAYS) ctx.addIssue({ code: 'custom', path: ['to'], message: `Khoảng thời gian tối đa ${MAX_LEDGER_DAYS} ngày` });
  });

export const ledgerSummaryQuerySchema = z.object({
  range: z.enum(SUMMARY_RANGES, { error: `range chỉ nhận: ${SUMMARY_RANGES.join(', ')}` }).default('14d'),
});

// ---------------- M24: cấu hình tích điểm (UC-26, UC-27) ----------------


export const CONFIG_TABS = ['all', 'ACTIVE', 'SCHEDULED', 'INACTIVE'];
export const listConfigsQuerySchema = z.object({
  status: z.enum(CONFIG_TABS, { error: `status chỉ nhận: ${CONFIG_TABS.join(', ')}` }).default('all'),
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
});

const intField = (label, min, max) =>
  z
    .number({ error: `${label} phải là số` })
    .int(`${label} phải là số nguyên`)
    .min(min, min > 0 ? `${label} phải lớn hơn 0` : `${label} không được âm`)
    .max(max, `${label} tối đa ${max.toLocaleString('vi-VN')}`);
const isoDateTime = (label) => z.iso.datetime({ error: `${label} phải là thời điểm ISO 8601`, offset: true });

const configShape = {
  name: z.string({ error: 'Tên quy tắc là bắt buộc' }).trim().min(1, 'Tên quy tắc là bắt buộc').max(60, 'Tên quy tắc tối đa 60 ký tự'),
  conversionAmount: intField('Số tiền quy đổi', 1, 100_000_000),
  pointsPerUnit: intField('Số điểm', 1, 1000),
  minimumEligibleAmount: intField('Bill tối thiểu', 0, 1_000_000_000).default(0),
  eligibleCategories: z
    .array(z.string().refine(isServiceCode, 'Nhóm dịch vụ không hợp lệ'), { error: 'Chọn nhóm dịch vụ' })
    .min(1, 'Chọn ít nhất 1 nhóm dịch vụ được tính điểm')
    .refine((a) => new Set(a).size === a.length, 'Nhóm dịch vụ bị trùng'),
  pointValue: intField('Giá trị 1 điểm', 0, 1_000_000).default(100),
  startAt: isoDateTime('Ngày bắt đầu'),
  endAt: isoDateTime('Ngày kết thúc').nullable().default(null),
};
const endAfterStart = (v) => !v.endAt || !v.startAt || Date.parse(v.endAt) > Date.parse(v.startAt);
const endMsg = { path: ['endAt'], message: 'Ngày kết thúc phải sau ngày bắt đầu' };

export const createConfigSchema = z.object(configShape).refine(endAfterStart, endMsg);

// Nhóm dịch vụ chủ quán tự thêm
export const serviceGroupSchema = z.object({ name: z.string({ error: 'Nhập tên nhóm' }).trim().min(1, 'Nhập tên nhóm').max(30, 'Tên nhóm tối đa 30 ký tự') });
export const serviceGroupParamsSchema = z.object({ code: z.string().regex(CUSTOM_GROUP_RE, 'Chỉ xoá được nhóm tự thêm') });

// Sửa cấu hình SCHEDULED: gửi đủ các trường như khi tạo
export const updateConfigSchema = createConfigSchema;

export const configIdParamsSchema = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã cấu hình không hợp lệ') });

// ---------------- M23: duyệt yêu cầu điều chỉnh điểm ----------------
export const ADJUSTMENT_TABS = ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'];
const absPoints = (name) => z.coerce.number({ error: `${name} phải là số` }).int(`${name} phải là số nguyên`).min(0, `${name} không được âm`).optional();
export const listAdjustmentsQuerySchema = z
  .object({
    status: z.enum(ADJUSTMENT_TABS, { error: `status chỉ nhận: ${ADJUSTMENT_TABS.join(', ')}` }).default('PENDING_APPROVAL'),
    requestedBy: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã nhân viên không hợp lệ').optional(),
    direction: z.enum(['PLUS', 'MINUS'], { error: 'direction chỉ nhận PLUS hoặc MINUS' }).optional(),
    minPoints: absPoints('minPoints'),
    maxPoints: absPoints('maxPoints'),
    page: z.coerce.number({ error: 'page phải là số' }).int().min(1, 'page tối thiểu là 1').default(1),
    limit: z.coerce.number({ error: 'limit phải là số' }).int().min(1).max(100, 'limit tối đa là 100').default(20),
  })
  .refine((v) => v.minPoints === undefined || v.maxPoints === undefined || v.minPoints <= v.maxPoints, {
    path: ['maxPoints'],
    message: 'maxPoints phải lớn hơn hoặc bằng minPoints',
  });
export const adjustmentIdParamsSchema = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã yêu cầu không hợp lệ') });
export const approveAdjustmentSchema = z.object({
  otp: z.string().trim().regex(/^\d{6}$/, 'Mã OTP gồm 6 chữ số').optional(),
});
export const rejectAdjustmentSchema = z.object({
  reason: z.string({ error: 'Nhập lý do từ chối' }).trim().min(5, 'Lý do từ chối tối thiểu 5 ký tự').max(500, 'Lý do tối đa 500 ký tự'),
});

// ---------------- M22: đối soát sổ cái ----------------
export const reconIdParamsSchema = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã lần đối soát không hợp lệ') });
export const listReconQuerySchema = z.object({
  days: z.coerce.number({ error: 'days phải là số' }).int().min(1, 'days tối thiểu 1').max(90, 'days tối đa 90').default(7),
});
export const reconReportQuerySchema = z.object({ q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional() });
export const reconExportQuerySchema = z.object({ format: z.enum(['csv', 'json'], { error: 'format chỉ nhận csv hoặc json' }).default('csv') });
export const scheduleSchema = z.object({
  enabled: z.boolean({ error: 'enabled phải là true hoặc false' }),
  time: z.string({ error: 'Nhập giờ chạy' }).regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ chạy có dạng HH:mm (00:00 – 23:59)'),
});
export const proposalsSchema = z.object({
  items: z
    .array(
      z.object({
        customerId: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã khách không hợp lệ'),
        reason: z.string({ error: 'Nhập lý do điều chỉnh' }).trim().min(5, 'Lý do tối thiểu 5 ký tự').max(500, 'Lý do tối đa 500 ký tự'),
      }),
      { error: 'items phải là danh sách' },
    )
    .min(1, 'Chọn ít nhất 1 sai lệch')
    .max(500, 'Tối đa 500 đề xuất mỗi lần'),
});
