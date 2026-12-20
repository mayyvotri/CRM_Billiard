import { z } from 'zod';
import { paginationQuery } from './common.validator.js';
import { SERVICE_ITEM_CATEGORIES, SERVICE_ITEM_STATUS } from '../models/ServiceItem.js';
import { TABLE_AREAS, TABLE_STATUS } from '../models/Table.js';

// UC-B01 Danh mục dịch vụ & bàn chơi (màn M18). Tiền là số nguyên VND > 0 (TC-M18-05, TC-B01-03).

const objectId = (message) => z.string().regex(/^[a-f\d]{24}$/i, message);
const price = (label) =>
  z
    .number({ error: `${label} phải là số` })
    .int(`${label} phải là số nguyên (VND)`)
    .positive(`${label} phải lớn hơn 0`)
    .max(1_000_000_000, `${label} quá lớn`);

export const itemIdParamsSchema = z.object({ id: objectId('Mã dịch vụ không hợp lệ') });
export const tableIdParamsSchema = z.object({ id: objectId('Mã bàn không hợp lệ') });

export const listItemsQuerySchema = z.object({
  ...paginationQuery,
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
  category: z.enum(SERVICE_ITEM_CATEGORIES, { error: `category chỉ nhận: ${SERVICE_ITEM_CATEGORIES.join(', ')}` }).optional(),
  status: z.enum(SERVICE_ITEM_STATUS, { error: 'status chỉ nhận ACTIVE hoặc INACTIVE' }).optional(),
});

const itemBody = {
  name: z.string({ error: 'Nhập tên dịch vụ' }).trim().min(2, 'Tên tối thiểu 2 ký tự').max(100, 'Tên tối đa 100 ký tự'),
  // Bỏ trống → tự sinh (TC-M18-06)
  sku: z
    .string()
    .trim()
    .max(30, 'SKU tối đa 30 ký tự')
    .regex(/^[A-Za-z0-9-]*$/, 'SKU chỉ gồm chữ, số và dấu -')
    .optional(),
  category: z.enum(SERVICE_ITEM_CATEGORIES, { error: 'Chọn nhóm phân loại' }),
  unit: z.string({ error: 'Chọn đơn vị tính' }).trim().min(1, 'Chọn đơn vị tính').max(20, 'Đơn vị tối đa 20 ký tự'),
  unitPrice: price('Đơn giá'),
  isPointEligible: z.boolean({ error: 'isPointEligible phải là true/false' }).default(true),
  imageUrl: z.url('Ảnh không hợp lệ').nullable().optional(),
};
export const createItemSchema = z.object(itemBody);
export const updateItemSchema = z.object(itemBody);
export const itemStatusSchema = z.object({ status: z.enum(SERVICE_ITEM_STATUS, { error: 'status chỉ nhận ACTIVE hoặc INACTIVE' }) });

// Ảnh món: JPG / PNG / WEBP ≤ 2MB (TC-M18-07); base64 ≈ 4/3 dung lượng
export const catalogImageSchema = z.object({ dataUrl: z.string({ error: 'Chọn ảnh' }).min(1, 'Chọn ảnh').max(3_000_000, 'Ảnh tối đa 2MB') });

export const listTablesQuerySchema = z.object({
  area: z.enum(TABLE_AREAS, { error: 'area chỉ nhận POCKET hoặc CARAM' }).optional(),
});

const tableBody = {
  tableCode: z
    .string({ error: 'Nhập mã bàn' })
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{1,3}\.?\d{1,3}$/, 'Mã bàn có dạng P01 / C02'),
  area: z.enum(TABLE_AREAS, { error: 'Khu vực chỉ nhận POCKET hoặc CARAM' }),
  name: z.string().trim().max(60, 'Tên dòng bàn tối đa 60 ký tự').default(''),
  description: z.string().trim().max(200, 'Mô tả tối đa 200 ký tự').default(''),
  hourlyRate: price('Đơn giá giờ'),
};
export const createTableSchema = z.object(tableBody);
export const updateTableSchema = z.object({ ...tableBody, tableCode: tableBody.tableCode.optional() });
export const tableStatusSchema = z.object({
  status: z.enum(TABLE_STATUS, { error: 'status chỉ nhận ACTIVE, MAINTENANCE hoặc INACTIVE' }),
  maintenanceNote: z.string().trim().max(200, 'Ghi chú tối đa 200 ký tự').default(''),
  maintenanceUntil: z.iso.datetime({ error: 'Thời gian dự kiến không hợp lệ (ISO 8601)' }).nullable().optional(),
});
