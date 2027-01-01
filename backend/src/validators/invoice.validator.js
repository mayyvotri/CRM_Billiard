import { z } from 'zod';
import { paginationQuery } from './common.validator.js';
import { INVOICE_AREAS, INVOICE_SOURCES, INVOICE_STATUS, PAYMENT_METHODS } from '../models/Invoice.js';
import { normalizePhone } from '../utils/phone.js';

// Hóa đơn tại quầy (UC-17..22, 28, 31, 62, 63). Tiền là số nguyên VND; tổng tiền / điểm do backend tính.
const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);
const money = (label) => z.number({ error: `${label} phải là số` }).int(`${label} phải là số nguyên (VND)`).positive(`${label} phải lớn hơn 0`).max(1_000_000_000, `${label} quá lớn`);

export const invoiceIdParamsSchema = z.object({ id: objectId('Mã hóa đơn không hợp lệ') });
export const voucherParamsSchema = z.object({ id: objectId('Mã hóa đơn không hợp lệ'), customerVoucherId: objectId('Mã voucher không hợp lệ') });

// Dòng hàng: có serviceItemId → giá lấy từ danh mục; không có → nhập tự do (tên, nhóm, đơn giá).
const itemSchema = z
  .object({
    serviceItemId: objectId('Mã dịch vụ không hợp lệ').optional(),
    name: z.string().trim().min(1, 'Nhập tên món').max(100, 'Tên tối đa 100 ký tự').optional(),
    // TABLE_POCKET / TABLE_CARAM: tiền giờ chơi nhập tổng tại quầy (màn "Tích & Đổi điểm"), không gắn phiên bàn
    category: z.enum(['TABLE_POCKET', 'TABLE_CARAM', 'DRINK', 'FOOD', 'OTHER'], { error: 'category chỉ nhận TABLE_POCKET, TABLE_CARAM, DRINK, FOOD, OTHER' }).optional(),
    quantity: z.number({ error: 'Số lượng phải là số' }).int('Số lượng phải là số nguyên').min(1, 'Số lượng tối thiểu 1').max(999, 'Số lượng tối đa 999'),
    unitPrice: money('Đơn giá').optional(),
    isPointEligible: z.boolean().optional(),
  })
  .refine((i) => i.serviceItemId || (i.name && i.category && i.unitPrice), { message: 'Dòng nhập tự do cần tên, nhóm và đơn giá', path: ['name'] });

const manualDiscountSchema = z
  .object({ type: z.enum(['PERCENT', 'AMOUNT'], { error: 'type chỉ nhận PERCENT hoặc AMOUNT' }), value: z.number({ error: 'Nhập mức giảm' }).int('Mức giảm phải là số nguyên').positive('Mức giảm phải lớn hơn 0') })
  .refine((d) => d.type !== 'PERCENT' || d.value <= 100, { message: 'Giảm theo % tối đa 100', path: ['value'] })
  .nullable();

const body = {
  customerId: objectId('Mã hội viên không hợp lệ').nullable(),
  area: z.enum(INVOICE_AREAS, { error: `area chỉ nhận: ${INVOICE_AREAS.join(', ')}` }).nullable(),
  tableCode: z.string().trim().max(10).nullable(),
  items: z.array(itemSchema).max(100, 'Tối đa 100 dòng'),
  manualDiscount: manualDiscountSchema,
  note: z.string().trim().max(500, 'Ghi chú tối đa 500 ký tự'),
};

// Mã QR tích điểm: quầy chỉ nhập tổng tiền khách đã trả
export const earnQrSchema = z.object({ amount: money('Số tiền') });
export const earnQrDayQuerySchema = z.object({ date: z.iso.date('date có dạng YYYY-MM-DD').optional() });

export const createInvoiceSchema = z.object({ ...Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v.optional()])), items: body.items.default([]) });
export const updateInvoiceSchema = z
  .object(Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v.optional()])))
  .refine((b) => Object.keys(b).length > 0, { message: 'Không có thay đổi nào' });

export const listInvoicesQuerySchema = z.object({
  ...paginationQuery,
  status: z.enum(INVOICE_STATUS).optional(),
  source: z.enum(INVOICE_SOURCES).optional(),
  area: z.enum(INVOICE_AREAS).optional(),
  q: z.string().trim().max(100).optional(),
  from: z.iso.datetime({ error: 'from không hợp lệ (ISO 8601)' }).optional(),
  to: z.iso.datetime({ error: 'to không hợp lệ (ISO 8601)' }).optional(),
  mine: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

export const payInvoiceSchema = z.object({ paymentMethod: z.enum(PAYMENT_METHODS, { error: `Chọn phương thức: ${PAYMENT_METHODS.join(', ')}` }) });
export const cancelInvoiceSchema = z.object({ reason: z.string({ error: 'Nhập lý do hủy' }).trim().min(3, 'Lý do tối thiểu 3 ký tự').max(300, 'Lý do tối đa 300 ký tự') });
export const applyVoucherSchema = z.object({ code: z.string({ error: 'Nhập mã voucher' }).trim().min(3, 'Mã voucher không hợp lệ').max(40, 'Mã voucher không hợp lệ') });

export const refundSchema = z.object({
  amount: money('Số tiền hoàn'),
  reason: z.string({ error: 'Nhập lý do hoàn tiền' }).trim().min(3, 'Lý do tối thiểu 3 ký tự').max(300, 'Lý do tối đa 300 ký tự'),
  items: z.array(z.object({ lineIndex: z.number().int().min(0), amount: money('Tiền hoàn của dòng') })).max(100).optional(),
});

export const attachCustomerSchema = z
  .object({
    customerId: objectId('Mã hội viên không hợp lệ').optional(),
    phone: z
      .string()
      .transform((v, ctx) => {
        const p = normalizePhone(v);
        if (!p) ctx.addIssue({ code: 'custom', message: 'Số điện thoại không hợp lệ' });
        return p;
      })
      .optional(),
    reason: z.string().trim().max(300, 'Lý do tối đa 300 ký tự').optional(),
  })
  .refine((b) => b.customerId || b.phone, { message: 'Chọn hội viên hoặc nhập số điện thoại', path: ['customerId'] });
