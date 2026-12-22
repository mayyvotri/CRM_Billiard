import * as attendanceService from '../services/attendance.service.js';
import { sendSuccess } from '../utils/response.js';

// Chấm công nhân viên
export async function qr(req, res) {
  res.set('Cache-Control', 'no-store');
  return sendSuccess(res, attendanceService.getQr());
}
export async function scan(req, res) {
  return sendSuccess(res, await attendanceService.scan(req.user, req.validated.body));
}
export async function myToday(req, res) {
  return sendSuccess(res, await attendanceService.getMyToday(req.user));
}
export async function myMonth(req, res) {
  return sendSuccess(res, await attendanceService.getMyMonth(req.user, req.validated.query));
}
export async function dayBoard(req, res) {
  return sendSuccess(res, await attendanceService.getDayBoard(req.validated.query));
}
