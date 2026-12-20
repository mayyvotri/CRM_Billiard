import * as detailService from '../services/campaign-detail.service.js';
import * as adminService from '../services/campaign-admin.service.js';
import * as campaignService from '../services/campaign.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/campaigns (UC-43, phía khách)
export async function listCampaigns(req, res) {
  const { items, meta } = await campaignService.listCampaignsForCustomer(req.user, req.validated.query);
  return sendSuccess(res, items, { meta });
}

// POST /api/v1/campaigns/:id/claim (UC-44, UC-45, UC-46)
export async function claimCampaign(req, res) {
  const data = await campaignService.claimCampaign(req.user, req.validated.params.id);
  return sendSuccess(res, data, { status: 201 });
}

// ---------------- M26 / M27: quản lý chiến dịch, quyền campaign.manage ----------------
const ctx = (req) => ({ actor: req.user, requestId: req.id });
// GET /campaigns/manage
export async function adminList(req, res) {
  const { items, meta } = await adminService.listCampaigns(req.validated.query);
  return sendSuccess(res, items, { meta });
}
// GET /campaigns/manage/export
export async function adminExport(req, res) {
  const file = await adminService.exportCampaigns(req.validated.query);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
  return res.send(file.body);
}
// GET /campaigns/manage/:id
export async function adminGet(req, res) {
  return sendSuccess(res, await adminService.getCampaign(req.validated.params.id));
}
// POST /campaigns/manage (tạo bản nháp)
export async function adminCreateDraft(req, res) {
  return sendSuccess(res, await adminService.createDraft(req.validated.body, ctx(req)), { status: 201 });
}
// PUT /campaigns/manage/:id
export async function adminUpdate(req, res) {
  return sendSuccess(res, await adminService.updateCampaign(req.validated.params.id, req.validated.body, ctx(req)));
}
// POST /campaigns/manage/:id/publish
export async function adminPublish(req, res) {
  return sendSuccess(res, await adminService.publishCampaign(req.validated.params.id, ctx(req)));
}
// POST /campaigns/manage/:id/budget
export async function adminAddBudget(req, res) {
  return sendSuccess(res, await adminService.addBudget(req.validated.params.id, req.validated.body, ctx(req)));
}
// POST /campaigns/manage/:id/clone
export async function adminClone(req, res) {
  return sendSuccess(res, await adminService.cloneCampaign(req.validated.params.id, ctx(req)), { status: 201 });
}

// ---------------- M28: chi tiết chiến dịch ----------------
const sendCsv = (res, file) => {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
  return res.send(file.body);
};
// GET /campaigns/manage/:id/overview
export async function detailOverview(req, res) {
  return sendSuccess(res, await detailService.getOverview(req.validated.params.id));
}
// PATCH /campaigns/manage/:id/pause
export async function detailPause(req, res) {
  return sendSuccess(res, await detailService.setPaused(req.validated.params.id, req.validated.body.paused, ctx(req)));
}
// POST /campaigns/manage/:id/close
export async function detailClose(req, res) {
  return sendSuccess(res, await detailService.closeCampaign(req.validated.params.id, ctx(req)));
}
// PATCH /campaigns/manage/:id/rules
export async function detailRules(req, res) {
  return sendSuccess(res, await detailService.updateRules(req.validated.params.id, req.validated.body, ctx(req)));
}
// GET /campaigns/manage/:id/vouchers
export async function detailRecipients(req, res) {
  const { items, meta } = await detailService.listRecipients(req.validated.params.id, req.validated.query, req.user);
  return sendSuccess(res, items, { meta });
}
// GET /campaigns/manage/:id/vouchers/export
export async function detailRecipientsExport(req, res) {
  return sendCsv(res, await detailService.exportRecipients(req.validated.params.id, req.validated.query, req.user));
}
// GET /campaigns/manage/:id/claims/export
export async function detailClaimLogExport(req, res) {
  return sendCsv(res, await detailService.exportClaimLog(req.validated.params.id, req.user));
}
// POST /campaigns/manage/:id/vouchers/:voucherId/lock
export async function detailLock(req, res) {
  const { id, voucherId } = req.validated.params;
  return sendSuccess(res, await detailService.lockVoucher(id, voucherId, req.validated.body, ctx(req)));
}
// POST /campaigns/manage/:id/vouchers/:voucherId/unlock
export async function detailUnlock(req, res) {
  const { id, voucherId } = req.validated.params;
  return sendSuccess(res, await detailService.unlockVoucher(id, voucherId, ctx(req)));
}
