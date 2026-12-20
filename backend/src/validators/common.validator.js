import { z } from 'zod';

// Phân trang chung (mục 8.5): ?page=1&limit=20, limit tối đa 100.
// Query string luôn là chuỗi → coerce sang số nguyên.
export const paginationQuery = {
  page: z.coerce
    .number({ error: 'page phải là số' })
    .int('page phải là số nguyên')
    .min(1, 'page tối thiểu là 1')
    .default(1),
  limit: z.coerce
    .number({ error: 'limit phải là số' })
    .int('limit phải là số nguyên')
    .min(1, 'limit tối thiểu là 1')
    .max(100, 'limit tối đa là 100')
    .default(20),
};
