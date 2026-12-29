import * as taskService from '../services/task.service.js';
import { sendSuccess } from '../utils/response.js';

const ctx = (req) => ({ actor: req.user, requestId: req.id });
const p = (req) => req.validated.params;

export const myTasks = async (req, res) => sendSuccess(res, await taskService.getMyTasks(req.user));
export const take = async (req, res) => sendSuccess(res, await taskService.takeTask(p(req).id, req.validated.body, req.user));
export const giveBack = async (req, res) => sendSuccess(res, await taskService.returnTask(p(req).id, req.user));
export const report = async (req, res) => sendSuccess(res, await taskService.reportTask(p(req).id, req.user));
export const excuse = async (req, res) => sendSuccess(res, await taskService.excuseTask(p(req).id, req.validated.body, req.user));

export const board = async (req, res) => sendSuccess(res, await taskService.getTaskBoard(req.user));
export const createTemplate = async (req, res) => sendSuccess(res, await taskService.createTemplate(req.validated.body, ctx(req)), { status: 201 });
export const updateTemplate = async (req, res) => sendSuccess(res, await taskService.updateTemplate(p(req).id, req.validated.body, ctx(req)));
export const archiveTemplate = async (req, res) => sendSuccess(res, await taskService.archiveTemplate(p(req).id, ctx(req)));
export const candidates = async (req, res) => sendSuccess(res, await taskService.listCandidates(p(req).id));
export const assign = async (req, res) => sendSuccess(res, await taskService.assignTask(p(req).id, req.validated.body, ctx(req)));
export const unassign = async (req, res) => sendSuccess(res, await taskService.unassignTask(p(req).id, p(req).userId, ctx(req)));
export const approve = async (req, res) => sendSuccess(res, await taskService.approveTaker(p(req).id, p(req).userId, req.validated.body, ctx(req)));
export const approveExcuse = async (req, res) => sendSuccess(res, await taskService.approveExcuse(p(req).id, p(req).userId, ctx(req)));
export const rejectExcuse = async (req, res) => sendSuccess(res, await taskService.rejectExcuse(p(req).id, p(req).userId, req.validated.body, ctx(req)));
export const saveSettings = async (req, res) => sendSuccess(res, await taskService.saveSettings(req.validated.body, ctx(req)));
export const week = async (req, res) => sendSuccess(res, await taskService.getTaskWeek(req.validated.query, req.user));
export const plan = async (req, res) => sendSuccess(res, await taskService.planTask(req.validated.body, ctx(req)), { status: 201 });
export const post = async (req, res) => sendSuccess(res, await taskService.postToBoard(p(req).id, ctx(req)), { status: 201 });
export const move = async (req, res) => sendSuccess(res, await taskService.movePlanned(p(req).id, req.validated.body, ctx(req)));
export const unplan = async (req, res) => sendSuccess(res, await taskService.removeFromWeek(p(req).id, ctx(req)));
export const stats = async (req, res) => sendSuccess(res, await taskService.getTaskStats(req.validated.query));
export const reject = async (req, res) => sendSuccess(res, await taskService.rejectTaker(p(req).id, p(req).userId, req.validated.body, ctx(req)));
