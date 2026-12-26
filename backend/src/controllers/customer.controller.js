import * as detailService from '../services/customer-detail.service.js';
import * as adjustmentService from '../services/point-adjustment.service.js';
import * as mergeService from '../services/customer-merge.service.js';
import * as customerService from '../services/customer.service.js';
import { sendSuccess } from '../utils/response.js';
import { redeemForCustomer } from '../services/reward.service.js';

// Controller chỉ: lấy dữ liệu đã validate -> gọi service -> trả response. Không chứa nghiệp vụ.

// POST /api/v1/customers
export async function createCustomer(req, res) {
  const { customer, created } = await customerService.createCustomer(req.validated.body, {
    actor: req.user,
    requestId: req.id,
  });

  return sendSuccess(res, customerService.toCustomerDTO(customer, req.user), {
    status: created ? 201 : 200,
    meta: { created },
  });
}

// GET /api/v1/customers (UC-10, UC-11)
export async function listCustomers(req, res) {
  const { items, meta } = await customerService.listCustomers(req.validated.query, req.user);
  return sendSuccess(res, items, { meta });
}

// ---- M20: chi tiết khách ----

const ctx = (req) => ({ actor: req.user, requestId: req.id });

// GET /customers/:id (UC-14)
export async function getCustomer(req, res) {
  return sendSuccess(res, await detailService.getCustomerDetail(req.validated.params.id, req.user));
}

// PATCH /customers/:id (UC-13)
export async function updateCustomer(req, res) {
  const { customer, changed } = await detailService.updateCustomer(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, customerService.toCustomerDTO(customer, req.user), { meta: { changed } });
}

// POST /customers/:id/reset-password (UC-60)
export async function resetCustomerPassword(req, res) {
  const { customer, linked, tempPassword, expiresAt } = await detailService.resetCustomerPassword(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, { customer: customerService.toCustomerDTO(customer, req.user), linked, tempPassword, expiresAt: expiresAt?.toISOString() ?? null });
}

// GET /customers/:id/point-transactions (UC-16)
export async function listPointTransactions(req, res) {
  const { items, meta } = await detailService.listCustomerPointTransactions(req.validated.params.id, req.validated.query);
  return sendSuccess(res, items, { meta });
}

// GET /customers/:id/vouchers
export async function listVouchers(req, res) {
  const { items, meta } = await detailService.listCustomerVouchers(req.validated.params.id, req.validated.query);
  return sendSuccess(res, items, { meta });
}

// GET /customers/:id/redemptions
export async function listRedemptions(req, res) {
  const { items, meta } = await detailService.listCustomerRedemptions(req.validated.params.id, req.validated.query);
  return sendSuccess(res, items, { meta });
}

// POST /customers/:id/point-adjustments (UC-30): 201 áp dụng ngay, 202 chờ duyệt
export async function adjustPoints(req, res) {
  const result = await adjustmentService.adjustPoints(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, result, { status: result.applied ? 201 : 202 });
}

// PATCH /customers/:id/points-lock
export async function setPointsLock(req, res) {
  const { customer, changed } = await detailService.setPointsLock(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(
    res,
    { locked: Boolean(customer.pointsLock?.locked), reason: customer.pointsLock?.reason ?? '', lockedAt: customer.pointsLock?.lockedAt?.toISOString() ?? null },
    { meta: { changed } },
  );
}

// POST /customers/:id/vouchers (UC-76)
export async function assignVoucher(req, res) {
  const data = await detailService.assignVoucher(req.validated.params.id, req.validated.body, ctx(req));
  return sendSuccess(res, data, { status: 201 });
}

// POST /customers/merge (UC-61)
export async function mergeCustomers(req, res) {
  return sendSuccess(res, await mergeService.mergeCustomers(req.validated.body, ctx(req)));
}

// GET /customers/voucher-templates (UC-76: chọn mẫu voucher để tặng)
export async function listVoucherTemplates(req, res) {
  return sendSuccess(res, await detailService.listActiveVoucherTemplates());
}

// POST /customers/:id/redemptions – màn "Tích & Đổi điểm": đổi quà hộ khách tại quầy (UC-36)
export async function redeemAtCounter(req, res) {
  const data = await redeemForCustomer(req.user, req.validated.params.id, req.validated.body.rewardId, { requestId: req.id });
  return sendSuccess(res, data, { status: 201 });
}
