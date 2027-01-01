import * as attendanceService from '../services/attendance.service.js';
import * as penaltyService from '../services/penalty.service.js';
import { clientIp } from '../utils/clientIp.js';
import { sendSuccess } from '../utils/response.js';

// Chấm công nhân viên. ctx: địa chỉ mạng thật (kiểm tra Wi-Fi quán) + mã máy (X-Device-Id)
const clockCtx = (req) => ({ actor: req.user, ip: clientIp(req), deviceId: req.get('X-Device-Id') ?? null, userAgent: req.get('User-Agent') ?? '' });
const ctx = (req) => ({ actor: req.user, requestId: req.id });
// Wi-Fi của quán: cần địa chỉ mạng thật của máy quản lý (gọi thẳng Render như /clock)
const wifiCtx = (req) => ({ actor: req.user, requestId: req.id, ip: clientIp(req) });

export async function clock(req, res) {
  return sendSuccess(res, await attendanceService.clock(req.user, req.validated.body, new Date(), clockCtx(req)));
}
export async function unscheduled(req, res) {
  return sendSuccess(res, await attendanceService.requestUnscheduled(req.user, req.validated.body, new Date(), clockCtx(req)), { status: 201 });
}
export async function myToday(req, res) {
  return sendSuccess(res, await attendanceService.getMyToday(req.user));
}
export async function myMonth(req, res) {
  return sendSuccess(res, await attendanceService.getMyMonth(req.user, req.validated.query));
}
export async function dayBoard(req, res) {
  return sendSuccess(res, await attendanceService.getDayBoard(req.validated.query, new Date(), req.user));
}
export async function answerHandover(req, res) {
  return sendSuccess(res, await attendanceService.answerHandover(req.validated.params.id, req.validated.body, ctx(req)));
}
// Bỏ ca
export async function endForWalkout(req, res) {
  return sendSuccess(res, await attendanceService.endForWalkout(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function walkouts(req, res) {
  return sendSuccess(res, await attendanceService.listWalkouts(req.validated.query, req.user));
}
export async function reviewWalkout(req, res) {
  return sendSuccess(res, await attendanceService.reviewWalkout(req.validated.params.id, req.validated.body, ctx(req)));
}
// Sửa công trực tiếp từ bảng lương
export async function fixTimes(req, res) {
  return sendSuccess(res, await attendanceService.fixAttendance(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function addManual(req, res) {
  return sendSuccess(res, await attendanceService.addAttendance(req.validated.body, ctx(req)), { status: 201 });
}
// Duyệt giờ ca tới hết khách
export async function closings(req, res) {
  return sendSuccess(res, await attendanceService.listClosings(req.user));
}
export async function setClosing(req, res) {
  return sendSuccess(res, await attendanceService.setClosing(req.validated.params.id, req.validated.body, ctx(req)));
}
// Phạt nhân viên
export async function penalties(req, res) {
  return sendSuccess(res, await penaltyService.listPenalties(req.validated.query, req.user));
}
export async function createPenalty(req, res) {
  return sendSuccess(res, await penaltyService.createPenalty(req.validated.body, ctx(req)), { status: 201 });
}
export async function updatePenalty(req, res) {
  return sendSuccess(res, await penaltyService.updatePenalty(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function cancelPenalty(req, res) {
  return sendSuccess(res, await penaltyService.cancelPenalty(req.validated.params.id, ctx(req)));
}
export async function undoWalkout(req, res) {
  return sendSuccess(res, await attendanceService.undoWalkout(req.validated.params.id, ctx(req)));
}
export async function createCorrection(req, res) {
  return sendSuccess(res, await attendanceService.createCorrection(req.user, req.validated.body), { status: 201 });
}
export async function myRequests(req, res) {
  return sendSuccess(res, await attendanceService.listMyRequests(req.user));
}
export async function listRequests(req, res) {
  const { items, pending } = await attendanceService.listRequests(req.validated.query);
  return sendSuccess(res, items, { meta: { pending } });
}
export async function approve(req, res) {
  return sendSuccess(res, await attendanceService.approveRequest(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function reject(req, res) {
  return sendSuccess(res, await attendanceService.rejectRequest(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function clockStaff(req, res) {
  return sendSuccess(res, await attendanceService.listClockStaff());
}
export async function listWifi(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await attendanceService.listStoreWifi(wifiCtx(req)));
}
export async function addWifi(req, res) {
  return sendSuccess(res, await attendanceService.addStoreWifi(req.validated.body, wifiCtx(req)), { status: 201 });
}
export async function removeWifi(req, res) {
  return sendSuccess(res, await attendanceService.removeStoreWifi(req.validated.params.id, wifiCtx(req)));
}
export async function resetDevice(req, res) {
  return sendSuccess(res, await attendanceService.resetDevice(req.validated.params.userId, ctx(req)));
}
