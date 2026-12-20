import * as notificationService from '../services/notification.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/notifications
export async function list(req, res) {
  const { items, meta } = await notificationService.listMyNotifications(req.user, req.validated.query);
  return sendSuccess(res, items, { meta });
}

// PATCH /api/v1/notifications/read-all
export async function readAll(req, res) {
  const data = await notificationService.markAllAsRead(req.user);
  return sendSuccess(res, data);
}

// PATCH /api/v1/notifications/:id/read
export async function read(req, res) {
  const data = await notificationService.markAsRead(req.user, req.validated.params.id);
  return sendSuccess(res, data);
}

// PATCH /api/v1/notifications/:id/star
export async function star(req, res) {
  const data = await notificationService.setStarred(req.user, req.validated.params.id, req.validated.body.starred);
  return sendSuccess(res, data);
}

// PATCH /api/v1/notifications/:id/archive
export async function archive(req, res) {
  const data = await notificationService.setArchived(req.user, req.validated.params.id, req.validated.body.archived);
  return sendSuccess(res, data);
}

// POST /api/v1/notifications/cleanup
export async function cleanup(req, res) {
  return sendSuccess(res, await notificationService.cleanupOld(req.user));
}

// GET /api/v1/notifications/channels
export async function getChannels(req, res) {
  return sendSuccess(res, await notificationService.getChannels());
}

// PUT /api/v1/notifications/channels
export async function updateChannels(req, res) {
  return sendSuccess(res, await notificationService.updateChannels(req.validated.body, { actor: req.user, requestId: req.id }));
}
