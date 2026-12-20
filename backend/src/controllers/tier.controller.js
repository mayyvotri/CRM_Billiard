import * as tierService from '../services/tier.service.js';
import { sendSuccess } from '../utils/response.js';

// Hạng thành viên: controller chỉ map request/response, nghiệp vụ nằm trong tier.service.js.

// GET /api/v1/tiers
export async function getTierConfig(req, res) {
  return sendSuccess(res, await tierService.getTierConfig());
}

// PUT /api/v1/tiers
export async function updateTierConfig(req, res) {
  const { config, changed, recalculated } = await tierService.updateTierConfig(req.validated.body, { actor: req.user, requestId: req.id });
  return sendSuccess(res, config, { meta: { changed, recalculated } });
}

// GET /api/v1/me/tier
export async function getMyTier(req, res) {
  return sendSuccess(res, await tierService.getMyTier(req.user));
}
