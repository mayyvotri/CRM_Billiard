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
