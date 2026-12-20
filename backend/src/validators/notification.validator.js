import { z } from 'zod';
import { NOTIFICATION_TYPES } from '../models/Notification.js';
import { paginationQuery } from './common.validator.js';

// UC-53: GET /notifications?tab=all|unread|starred&type=&q=&page=&limit=
export const NOTIFICATION_TABS = ['all', 'unread', 'starred', 'archived'];

export const listNotificationsQuerySchema = z.object({
  ...paginationQuery,
  tab: z.enum(NOTIFICATION_TABS, { error: `tab chỉ nhận: ${NOTIFICATION_TABS.join(', ')}` }).default('all'),
  type: z.enum(NOTIFICATION_TYPES, { error: `type chỉ nhận: ${NOTIFICATION_TYPES.join(', ')}` }).optional(),
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
});

export const notificationIdParamsSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã thông báo không hợp lệ'),
});

// PATCH /notifications/:id/archive — body { archived: true | false }
export const archiveNotificationBodySchema = z.object({
  archived: z.boolean({ error: 'archived phải là true hoặc false' }),
});

// PUT /notifications/channels (UC-B07, Boss)
export const notificationChannelsSchema = z
  .object({
    posBell: z.boolean({ error: 'posBell phải là true hoặc false' }),
    zaloZns: z.boolean({ error: 'zaloZns phải là true hoặc false' }),
    telegram: z.boolean({ error: 'telegram phải là true hoặc false' }),
  })
  .strict();

// PATCH /notifications/:id/star — body { starred: true | false }
export const starNotificationBodySchema = z.object({
  starred: z.boolean({ error: 'starred phải là true hoặc false' }),
});
