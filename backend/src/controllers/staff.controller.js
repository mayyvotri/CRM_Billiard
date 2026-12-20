import * as staffDashboardService from '../services/staff-dashboard.service.js';
import { sendSuccess } from '../utils/response.js';

// GET /api/v1/staff/dashboard (M36, UC-B09)
export async function getDashboard(req, res) {
  const data = await staffDashboardService.getStaffDashboard(req.user, req.validated.query);
  return sendSuccess(res, data);
}
