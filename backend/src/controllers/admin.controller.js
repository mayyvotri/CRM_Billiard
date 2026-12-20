import * as adminService from '../services/admin.service.js';
import * as alertService from '../services/alert.service.js';
import { sendSuccess } from '../utils/response.js';

// Màn quản trị hệ thống (ADMIN): controller chỉ map request/response.

// GET /api/v1/admin/dashboard
export async function getDashboard(req, res) {
  return sendSuccess(res, await adminService.getDashboard());
}

// GET /api/v1/admin/audit-logs
export async function listAuditLogs(req, res) {
  const { items, meta } = await adminService.listAuditLogs(req.validated.query);
  return sendSuccess(res, items, { meta });
}

// GET /api/v1/stores/:id/overview
export async function getStoreOverview(req, res) {
  return sendSuccess(res, await adminService.getStoreOverview(req.validated.params.id, req.validated.query));
}

// GET /api/v1/admin/alerts
export async function listAlerts(req, res) {
  const { items, meta } = await alertService.listAlerts(req.validated.query);
  return sendSuccess(res, items, { meta });
}

// POST /api/v1/admin/alerts/:id/resolve
export async function resolveAlert(req, res) {
  return sendSuccess(res, await alertService.resolveAlert(req.validated.params.id, req.validated.body, { actor: req.user, requestId: req.id }));
}

// POST /api/v1/admin/alerts/scan: quét ngay
export async function scanAlerts(req, res) {
  return sendSuccess(res, await alertService.scanAnomalies());
}

// GET /api/v1/admin/alert-settings
export async function getAlertSettings(req, res) {
  return sendSuccess(res, await alertService.getThresholds());
}

// PUT /api/v1/admin/alert-settings
export async function updateAlertSettings(req, res) {
  const { thresholds, changed } = await alertService.updateThresholds(req.validated.body, { actor: req.user, requestId: req.id });
  return sendSuccess(res, thresholds, { meta: { changed } });
}
