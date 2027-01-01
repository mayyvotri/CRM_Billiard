import * as invoiceService from '../services/invoice.service.js';
import { sendSuccess } from '../utils/response.js';

// Hóa đơn tại quầy (UC-17..22, 28, 31, 62, 63; màn M16)
const ctx = (req) => ({ actor: req.user, requestId: req.id });
const id = (req) => req.validated.params.id;

export async function list(req, res) {
  const { items, meta } = await invoiceService.listInvoices(req.validated.query, req.user);
  return sendSuccess(res, items, { meta });
}
export async function create(req, res) {
  return sendSuccess(res, await invoiceService.createInvoice(req.validated.body, ctx(req)), { status: 201 });
}
export async function createEarnQr(req, res) {
  return sendSuccess(res, await invoiceService.createEarnQr(req.validated.body, ctx(req)), { status: 201 });
}
export async function listEarnQrs(req, res) {
  return sendSuccess(res, await invoiceService.listEarnQrs(req.validated.query, req.user));
}
export async function detail(req, res) {
  return sendSuccess(res, await invoiceService.getInvoice(id(req), req.user));
}
export async function update(req, res) {
  return sendSuccess(res, await invoiceService.updateInvoice(id(req), req.validated.body, ctx(req)));
}
export async function pay(req, res) {
  return sendSuccess(res, await invoiceService.payInvoice(id(req), req.validated.body, ctx(req)));
}
export async function cancel(req, res) {
  return sendSuccess(res, await invoiceService.cancelInvoice(id(req), req.validated.body, ctx(req)));
}
export async function applyVoucher(req, res) {
  return sendSuccess(res, await invoiceService.applyVoucher(id(req), req.validated.body, ctx(req)));
}
export async function removeVoucher(req, res) {
  return sendSuccess(res, await invoiceService.removeVoucher(id(req), req.validated.params.customerVoucherId, ctx(req)));
}
export async function refund(req, res) {
  return sendSuccess(res, await invoiceService.refundInvoice(id(req), req.validated.body, ctx(req)), { status: 201 });
}
export async function attachCustomer(req, res) {
  return sendSuccess(res, await invoiceService.attachCustomer(id(req), req.validated.body, ctx(req)));
}
