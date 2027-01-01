import * as reconService from '../services/reconciliation.service.js';
import * as approvalService from '../services/point-approval.service.js';
import * as configService from '../services/point-config.service.js';
import * as ledgerService from '../services/point-ledger.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/points/transactions (M21)
export async function listTransactions(req, res) {
  const { items, meta } = await ledgerService.listLedger(req.validated.query, req.user);
  return sendSuccess(res, items, { meta });
}

// GET /api/v1/points/summary (M21)
export async function summary(req, res) {
  return sendSuccess(res, await ledgerService.getLedgerSummary(req.validated.query.range));
}

// ---------------- M24: cấu hình tích điểm ----------------

const ctx = (req) => ({ actor: req.user, requestId: req.id });

// Nhóm dịch vụ: có sẵn + chủ quán tự thêm
export async function listServiceGroups(req, res) {
  return sendSuccess(res, await configService.listServiceGroups());
}
export async function addServiceGroup(req, res) {
  return sendSuccess(res, await configService.addServiceGroup(req.validated.body, ctx(req)), { status: 201 });
}
export async function removeServiceGroup(req, res) {
  return sendSuccess(res, await configService.removeServiceGroup(req.validated.params.code, ctx(req)));
}

// GET /points/configs
export async function listConfigs(req, res) {
  const { items, meta } = await configService.listConfigs(req.validated.query);
  return sendSuccess(res, items, { meta });
}
// POST /points/configs
export async function createConfig(req, res) {
  return sendSuccess(res, await configService.createConfig(req.validated.body, ctx(req)), { status: 201 });
}
// PUT /points/configs/:id
export async function updateConfig(req, res) {
  return sendSuccess(res, await configService.updateConfig(req.validated.params.id, req.validated.body, ctx(req)));
}
// PATCH /points/configs/:id/activate
export async function activateConfig(req, res) {
  return sendSuccess(res, await configService.activateConfig(req.validated.params.id, ctx(req)));
}
// PATCH /points/configs/:id/end
export async function endConfig(req, res) {
  return sendSuccess(res, await configService.endConfig(req.validated.params.id, ctx(req)));
}
// GET /points/configs/history
export async function configHistory(req, res) {
  return sendSuccess(res, await configService.configHistory());
}

// ---------------- M23: duyệt điều chỉnh điểm ----------------
// GET /points/adjustments
export async function listAdjustments(req, res) {
  const { items, meta } = await approvalService.listRequests(req.validated.query, req.user);
  return sendSuccess(res, items, { meta });
}
// POST /points/adjustments/:id/otp
export async function sendAdjustmentOtp(req, res) {
  return sendSuccess(res, await approvalService.sendApprovalOtp(req.validated.params.id, req.user));
}
// POST /points/adjustments/:id/approve
export async function approveAdjustment(req, res) {
  return sendSuccess(res, await approvalService.approveRequest(req.validated.params.id, req.validated.body, ctx(req)));
}
// POST /points/adjustments/:id/reject
export async function rejectAdjustment(req, res) {
  return sendSuccess(res, await approvalService.rejectRequest(req.validated.params.id, req.validated.body, ctx(req)));
}
// POST /points/adjustments/bulk-approve
export async function bulkApprove(req, res) {
  return sendSuccess(res, await approvalService.bulkApproveSmall(ctx(req)));
}

// ---------------- M22: đối soát sổ cái ----------------
// GET /points/reconciliations
export async function listReconciliations(req, res) {
  return sendSuccess(res, await reconService.listReports(req.validated.query));
}
// POST /points/reconciliations (chạy ngay)
export async function runReconciliation(req, res) {
  const report = await reconService.runReconciliation({ triggeredBy: 'MANUAL', actor: req.user });
  return sendSuccess(res, await reconService.getReport(report._id, {}, req.user), { status: 201 });
}
// GET /points/reconciliations/latest
export async function latestReconciliation(req, res) {
  return sendSuccess(res, await reconService.getReport(null, req.validated.query, req.user));
}
// GET /points/reconciliations/:id
export async function getReconciliation(req, res) {
  return sendSuccess(res, await reconService.getReport(req.validated.params.id, req.validated.query, req.user));
}
// GET /points/reconciliations/:id/export?format=csv|json
export async function exportReconciliation(req, res) {
  const file = await reconService.exportReport(req.validated.params.id, req.validated.query.format, req.user);
  res.set('Content-Type', file.contentType);
  res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
  return res.send(file.body);
}
// POST /points/reconciliations/:id/proposals
export async function createReconProposals(req, res) {
  return sendSuccess(res, await reconService.createProposals(req.validated.params.id, req.validated.body, ctx(req)), { status: 201 });
}
// GET / PUT /points/reconciliations/schedule
export async function getReconSchedule(req, res) {
  return sendSuccess(res, await reconService.getSchedule());
}
export async function updateReconSchedule(req, res) {
  return sendSuccess(res, await reconService.updateSchedule(req.validated.body, req.user));
}
