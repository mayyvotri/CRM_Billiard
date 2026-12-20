import * as templateService from '../services/voucher-template.service.js';
import * as voucherService from '../services/voucher.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/vouchers/my (UC-47)
export async function listMyVouchers(req, res) {
  const { items, meta } = await voucherService.listMyVouchers(req.user, req.validated.query);
  return sendSuccess(res, items, { meta });
}

// GET /api/v1/vouchers/by-code/:code – tra voucher đã phát theo mã (quyền customer.read)
export async function findByCode(req, res) {
  return sendSuccess(res, await voucherService.findCustomerVoucherByCode(req.validated.params.code, req.user));
}

// GET /api/v1/vouchers/search?q= – gợi ý voucher đã phát theo phần đầu mã (quyền customer.read)
export async function search(req, res) {
  return sendSuccess(res, await voucherService.searchCustomerVouchers(req.validated.query, req.user));
}

// ---------------- M25: mẫu voucher (UC-39), quyền voucher.manage ----------------
const ctx = (req) => ({ actor: req.user, requestId: req.id });
// GET /vouchers/templates
export async function listTemplates(req, res) {
  const { items, meta } = await templateService.listTemplates(req.validated.query);
  return sendSuccess(res, items, { meta });
}
// GET /vouchers/templates/:id
export async function getTemplate(req, res) {
  return sendSuccess(res, await templateService.getTemplate(req.validated.params.id));
}
// POST /vouchers/templates
export async function createTemplate(req, res) {
  return sendSuccess(res, await templateService.createTemplate(req.validated.body, ctx(req)), { status: 201 });
}
// PUT /vouchers/templates/:id
export async function updateTemplate(req, res) {
  return sendSuccess(res, await templateService.updateTemplate(req.validated.params.id, req.validated.body, ctx(req)));
}
// PATCH /vouchers/templates/:id/status
export async function setTemplateStatus(req, res) {
  return sendSuccess(res, await templateService.setTemplateStatus(req.validated.params.id, req.validated.body.action, ctx(req)));
}
