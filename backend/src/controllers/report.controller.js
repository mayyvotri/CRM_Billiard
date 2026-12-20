import * as centerService from '../services/report-center.service.js';
import * as exportService from '../services/report-export.service.js';
import * as reportService from '../services/report.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/reports/dashboard (UC-54)
export async function dashboard(req, res) {
  const data = await reportService.getDashboard(req.validated.query);
  return sendSuccess(res, data);
}

// ---------------- M31 ----------------
export async function revenue(req, res) {
  return sendSuccess(res, await centerService.revenueReport(req.validated.query));
}
export async function customers(req, res) {
  return sendSuccess(res, await centerService.customerReport(req.validated.query, req.user));
}
export async function points(req, res) {
  return sendSuccess(res, await centerService.pointsReport(req.validated.query));
}
export async function churnCampaign(req, res) {
  return sendSuccess(res, await exportService.createChurnCampaignDraft(req.user, req.id), { status: 201 });
}
export async function startExport(req, res) {
  return sendSuccess(res, await exportService.startExport(req.validated.body, req.user), { status: 202 });
}
export async function getExport(req, res) {
  return sendSuccess(res, await exportService.getExport(req.validated.params.id, req.user));
}
export async function downloadExport(req, res) {
  const f = await exportService.downloadExport(req.validated.params.id, req.user);
  res.set('Content-Type', f.contentType);
  res.set('Content-Disposition', `attachment; filename="${f.filename}"`);
  return res.send(f.buffer);
}
export async function getSchedule(req, res) {
  return sendSuccess(res, await exportService.getSchedule(req.user));
}
export async function updateSchedule(req, res) {
  return sendSuccess(res, await exportService.updateSchedule(req.validated.body, req.user));
}
