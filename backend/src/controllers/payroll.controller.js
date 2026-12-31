import * as payrollService from '../services/payroll.service.js';
import { exportPayroll } from '../services/payrollExport.service.js';
import { sendSuccess } from '../utils/response.js';

// Lương theo giờ (Đợt 5): controller chỉ map request ↔ service
const ctx = (req) => ({ actor: req.user, requestId: req.id });
const noStore = (res) => res.set('Cache-Control', 'no-store'); // lương là dữ liệu nhạy cảm

export async function myPay(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.getMyPay(req.user, req.validated.query));
}
export async function list(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.getPayroll(req.validated.query, new Date(), req.user));
}
export async function staffPay(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.getStaffPay(req.validated.params.userId, req.validated.query, new Date(), req.user));
}
export async function setWage(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.setStaffWage(req.validated.params.userId, req.validated.body, ctx(req)));
}
export async function setStoreRates(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.setStoreRates(req.validated.body, ctx(req)));
}
export async function setDefaultOvertime(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.setDefaultOvertime(req.validated.body, ctx(req)));
}
export async function setEntry(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.setEntry(req.validated.params.userId, req.validated.body, ctx(req)));
}
export async function setOvertimeRate(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.setOvertimeRate(req.validated.params.userId, req.validated.body, ctx(req)));
}
export async function setClosed(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.setClosed(req.validated.body, ctx(req)));
}
export async function setCloseDay(req, res) {
  noStore(res);
  return sendSuccess(res, await payrollService.setCloseDay(req.validated.body, ctx(req)));
}
export async function exportBook(req, res) {
  noStore(res);
  const file = await exportPayroll(req.validated.query, ctx(req));
  res.set('Content-Type', file.contentType);
  res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
  return res.send(file.buffer);
}
