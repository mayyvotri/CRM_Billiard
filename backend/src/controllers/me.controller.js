import * as meService from '../services/me.service.js';
import * as invoiceService from '../services/invoice.service.js';
import * as rewardService from '../services/reward.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/me/dashboard
export async function getDashboard(req, res) {
  const data = await meService.getMyDashboard(req.user);
  return sendSuccess(res, data);
}

// GET /api/v1/me/points/summary
export async function getPointSummary(req, res) {
  const data = await meService.getMyPointSummary(req.user, req.validated.query);
  return sendSuccess(res, data);
}

// GET /api/v1/me/points/transactions
export async function listPointTransactions(req, res) {
  const { items, meta } = await meService.listMyPointTransactions(req.user, req.validated.query);
  return sendSuccess(res, items, { meta });
}

// POST /api/v1/me/points/claim (khách quét mã QR tích điểm ở quầy)
export async function claimEarnQr(req, res) {
  return sendSuccess(res, await invoiceService.claimEarnQr(req.validated.body, { actor: req.user, requestId: req.id }));
}

// GET /api/v1/me/redemptions (Quà của tôi, M13)
export async function listRedemptions(req, res) {
  const { items, meta } = await rewardService.listMyRedemptions(req.user, req.validated.query);
  return sendSuccess(res, items, { meta });
}
