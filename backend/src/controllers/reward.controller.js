import * as adminService from '../services/reward-admin.service.js';
import * as rewardService from '../services/reward.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/rewards (UC-34, phía khách)
export async function listRewards(req, res) {
  const { items, meta } = await rewardService.listRewardsForCustomer(req.user, req.validated.query);
  return sendSuccess(res, items, { meta });
}

// POST /api/v1/rewards/:id/redeem (UC-36)
export async function redeemReward(req, res) {
  const data = await rewardService.redeemReward(req.user, req.validated.params.id);
  return sendSuccess(res, data, { status: 201 });
}

// ---------------- M29: quản lý quà tặng & lượt đổi ----------------
const ctx = (req) => ({ actor: req.user, requestId: req.id });
export async function adminList(req, res) {
  const { items, meta } = await adminService.listRewards(req.validated.query);
  return sendSuccess(res, items, { meta });
}
export async function adminCreate(req, res) {
  return sendSuccess(res, await adminService.createReward(req.validated.body, ctx(req)), { status: 201 });
}
export async function adminUpdate(req, res) {
  return sendSuccess(res, await adminService.updateReward(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function adminVisibility(req, res) {
  return sendSuccess(res, await adminService.setVisibility(req.validated.params.id, req.validated.body.visible, ctx(req)));
}
export async function adminRestock(req, res) {
  return sendSuccess(res, await adminService.restock(req.validated.params.id, req.validated.body.quantity, ctx(req)));
}
export async function adminDelete(req, res) {
  return sendSuccess(res, await adminService.deleteReward(req.validated.params.id, ctx(req)));
}
export async function adminUploadImage(req, res) {
  return sendSuccess(res, await adminService.uploadRewardImage(req.validated.body, ctx(req)), { status: 201 });
}
export async function redemptionList(req, res) {
  const { items, meta } = await adminService.listRedemptions(req.validated.query, req.user);
  return sendSuccess(res, items, { meta });
}
export async function redemptionByCode(req, res) {
  return sendSuccess(res, await adminService.findByCode(req.validated.params.code, req.user));
}
export async function redemptionVerify(req, res) {
  return sendSuccess(res, await adminService.verifyRedemption(req.validated.params.id, ctx(req)));
}
export async function redemptionCancel(req, res) {
  return sendSuccess(res, await adminService.cancelRedemption(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function redemptionExport(req, res) {
  const file = await adminService.exportRedemptions(req.validated.query, req.user);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
  return res.send(file.body);
}
