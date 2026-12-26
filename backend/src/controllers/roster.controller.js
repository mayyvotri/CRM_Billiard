import * as swapService from '../services/shiftSwap.service.js';
import * as rosterService from '../services/roster.service.js';
import { sendSuccess } from '../utils/response.js';

// Thiết lập lịch tuần: mọi thao tác trả lại toàn bộ thiết lập (ca mẫu + vị trí) để màn hình vẽ lại.
const ctx = (req) => ({ actor: req.user, requestId: req.id });
const id = (req) => req.validated.params.id;

// Đợt 3: nhân viên đăng ký lịch tuần sau (thứ 2 – thứ 7)
export async function signup(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await rosterService.getSignup(req.user));
}
export async function signUp(req, res) {
  return sendSuccess(res, await rosterService.signUp(req.user, req.validated.body), { status: 201 });
}
export async function cancelSignUp(req, res) {
  return sendSuccess(res, await rosterService.cancelSignUp(req.user, req.validated.params.shiftId));
}
// Đợt 4: quản lý xếp lịch tuần, chốt lịch
export async function weekBoard(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await rosterService.getWeekBoard(req.user, req.validated.query));
}
export async function assign(req, res) {
  return sendSuccess(res, await rosterService.assignStaff(req.validated.params.shiftId, req.validated.body, ctx(req)), { status: 201 });
}
export async function unassign(req, res) {
  return sendSuccess(res, await rosterService.unassignStaff(req.validated.params.shiftId, req.validated.params.userId, ctx(req)));
}
// Duyệt làm 2 ca trong 1 ngày
export async function doubleRequests(req, res) {
  return sendSuccess(res, await rosterService.listDoubleRequests(req.user));
}
export async function approveDouble(req, res) {
  return sendSuccess(res, await rosterService.approveDouble(req.validated.params.shiftId, req.validated.params.userId, ctx(req)));
}
export async function rejectDouble(req, res) {
  return sendSuccess(res, await rosterService.rejectDouble(req.validated.params.shiftId, req.validated.params.userId, req.validated.body, ctx(req)));
}
export async function publish(req, res) {
  return sendSuccess(res, await rosterService.publishWeek(req.validated.body, ctx(req)));
}
export async function setup(req, res) {
  return sendSuccess(res, await rosterService.getSetup(req.user));
}
export async function createPosition(req, res) {
  return sendSuccess(res, await rosterService.createPosition(req.validated.body, ctx(req)), { status: 201 });
}
export async function renamePosition(req, res) {
  return sendSuccess(res, await rosterService.renamePosition(id(req), req.validated.body, ctx(req)));
}
export async function archivePosition(req, res) {
  return sendSuccess(res, await rosterService.archivePosition(id(req), ctx(req)));
}
export async function createTemplate(req, res) {
  return sendSuccess(res, await rosterService.createTemplate(req.validated.body, ctx(req)), { status: 201 });
}
export async function updateTemplate(req, res) {
  return sendSuccess(res, await rosterService.updateTemplate(id(req), req.validated.body, ctx(req)));
}
export async function archiveTemplate(req, res) {
  return sendSuccess(res, await rosterService.archiveTemplate(id(req), ctx(req)));
}
export async function setStaffing(req, res) {
  return sendSuccess(res, await rosterService.setStaffing(id(req), req.validated.body, ctx(req)));
}

// Đổi ca giữa 2 nhân viên
export async function mySwaps(req, res) {
  return sendSuccess(res, await swapService.listMySwaps(req.user));
}
export async function swapOptions(req, res) {
  return sendSuccess(res, await swapService.getSwapOptions(req.user, req.validated.query));
}
export async function createSwap(req, res) {
  return sendSuccess(res, await swapService.createSwap(req.user, req.validated.body), { status: 201 });
}
export async function acceptSwap(req, res) {
  return sendSuccess(res, await swapService.acceptSwap(id(req), req.user));
}
export async function declineSwap(req, res) {
  return sendSuccess(res, await swapService.declineSwap(id(req), req.user));
}
export async function cancelSwap(req, res) {
  return sendSuccess(res, await swapService.cancelSwap(id(req), req.user));
}
export async function swapReviews(req, res) {
  return sendSuccess(res, await swapService.listSwapReviews(req.user));
}
export async function approveSwap(req, res) {
  return sendSuccess(res, await swapService.approveSwap(id(req), req.validated.body, ctx(req)));
}
export async function rejectSwap(req, res) {
  return sendSuccess(res, await swapService.rejectSwap(id(req), req.validated.body, ctx(req)));
}
