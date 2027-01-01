import * as swapService from '../services/shiftSwap.service.js';
import * as lateService from '../services/lateRequest.service.js';
import * as rosterService from '../services/roster.service.js';
import { listAreaTasks, refreshTasks } from '../services/task.service.js';
import { sendSuccess } from '../utils/response.js';

// Thiết lập lịch tuần: mọi thao tác trả lại toàn bộ thiết lập (ca mẫu + vị trí) để màn hình vẽ lại.
const ctx = (req) => ({ actor: req.user, requestId: req.id });
const id = (req) => req.validated.params.id;

// Đổi người trong ca → việc bắt buộc gắn theo khu vực đổi theo ngay. Lỗi ở đây không làm hỏng thao tác lịch (job 10 phút chạy lại).
const syncTasks = () => refreshTasks().catch((err) => console.error('[nhiệm vụ] Lỗi:', err?.message ?? err));
// Kèm việc của từng khu vực để nhân viên biết trước khi đăng ký
const withTasks = async (week) => ({ ...week, areaTasks: await listAreaTasks(week.weekStart) });

// Đợt 3: nhân viên đăng ký lịch tuần này / tuần sau (tuần nào quản lý mở)
export async function signup(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await withTasks(await rosterService.getSignup(req.user, new Date(), req.validated.query.weekStart)));
}
export async function signUp(req, res) {
  const week = await rosterService.signUp(req.user, req.validated.body);
  await syncTasks();
  return sendSuccess(res, await withTasks(week), { status: 201 });
}
export async function cancelSignUp(req, res) {
  const week = await rosterService.cancelSignUp(req.user, req.validated.params.shiftId);
  await syncTasks();
  return sendSuccess(res, await withTasks(week));
}
// Đợt 4: quản lý xếp lịch tuần, chốt lịch
export async function weekBoard(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, await rosterService.getWeekBoard(req.user, req.validated.query));
}
export async function assign(req, res) {
  const board = await rosterService.assignStaff(req.validated.params.shiftId, req.validated.body, ctx(req));
  await syncTasks();
  return sendSuccess(res, board, { status: 201 });
}
export async function unassign(req, res) {
  const board = await rosterService.unassignStaff(req.validated.params.shiftId, req.validated.params.userId, ctx(req));
  await syncTasks();
  return sendSuccess(res, board);
}
// Duyệt làm 2 ca trong 1 ngày
export async function doubleRequests(req, res) {
  return sendSuccess(res, await rosterService.listDoubleRequests(req.user));
}
export async function approveDouble(req, res) {
  const list = await rosterService.approveDouble(req.validated.params.shiftId, req.validated.params.userId, ctx(req));
  await syncTasks();
  return sendSuccess(res, list);
}
export async function rejectDouble(req, res) {
  return sendSuccess(res, await rosterService.rejectDouble(req.validated.params.shiftId, req.validated.params.userId, req.validated.body, ctx(req)));
}
export async function setSignupOpen(req, res) {
  return sendSuccess(res, await rosterService.setSignupOpen(req.validated.body, ctx(req)));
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
  const list = await swapService.approveSwap(id(req), req.validated.body, ctx(req));
  await syncTasks();
  return sendSuccess(res, list);
}
export async function rejectSwap(req, res) {
  return sendSuccess(res, await swapService.rejectSwap(id(req), req.validated.body, ctx(req)));
}

// Xin đến trễ
export async function myLate(req, res) {
  return sendSuccess(res, await lateService.getMyLate(req.user));
}
export async function createLate(req, res) {
  return sendSuccess(res, await lateService.createLate(req.user, req.validated.body), { status: 201 });
}
export async function cancelLate(req, res) {
  return sendSuccess(res, await lateService.cancelLate(id(req), req.user));
}
export async function lateReviews(req, res) {
  return sendSuccess(res, await lateService.listLateReviews(req.user));
}
export async function approveLate(req, res) {
  return sendSuccess(res, await lateService.approveLate(id(req), req.validated.body, ctx(req)));
}
export async function rejectLate(req, res) {
  return sendSuccess(res, await lateService.rejectLate(id(req), req.validated.body, ctx(req)));
}
export async function assignCover(req, res) {
  return sendSuccess(res, await lateService.assignCover(id(req), req.validated.body, ctx(req)));
}
export async function escalateLate(req, res) {
  return sendSuccess(res, await lateService.escalateLate(id(req), req.validated.body, ctx(req)));
}
export async function settleLate(req, res) {
  return sendSuccess(res, await lateService.settleLate(id(req), req.validated.body, ctx(req)));
}
