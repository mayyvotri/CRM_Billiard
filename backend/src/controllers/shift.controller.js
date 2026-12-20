import * as shiftService from '../services/shift.service.js';
import { sendSuccess } from '../utils/response.js';

// UC-70 ca làm việc + UC-B03 kết ca (M36)
const ctx = (req) => ({ actor: req.user, requestId: req.id });

export async function current(req, res) {
  return sendSuccess(res, await shiftService.getCurrentShift(req.user));
}
export async function open(req, res) {
  return sendSuccess(res, await shiftService.openShift(req.user, req.validated.body, ctx(req)), { status: 201 });
}
export async function myWeek(req, res) {
  return sendSuccess(res, await shiftService.getMyWeek(req.user, req.validated.query));
}
export async function summary(req, res) {
  return sendSuccess(res, await shiftService.getShiftSummary(req.validated.params.id, req.user));
}
export async function close(req, res) {
  return sendSuccess(res, await shiftService.closeShift(req.validated.params.id, req.validated.body, ctx(req)));
}
export async function list(req, res) {
  return sendSuccess(res, await shiftService.listShifts(req.validated.query));
}
export async function schedule(req, res) {
  return sendSuccess(res, await shiftService.scheduleShift(req.validated.body, ctx(req)), { status: 201 });
}
export async function cancel(req, res) {
  return sendSuccess(res, await shiftService.cancelScheduledShift(req.validated.params.id, ctx(req)));
}
