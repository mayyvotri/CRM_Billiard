import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize, authorizeAny } from '../middlewares/authorize.js';
import { validate } from '../middlewares/validate.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import {
  createUserSchema,
  exportUsersQuerySchema,
  listUsersQuerySchema,
  resetPasswordSchema,
  securityPolicySchema,
  updatePermissionsSchema,
  updateStatusSchema,
  updateUserSchema,
  userIdParamsSchema,
  userSessionParamsSchema,
} from '../validators/user.validator.js';
import * as userController from '../controllers/user.controller.js';

// M32 – Tài khoản nhân viên (UC-08, UC-09). Cần quyền user.manage (Boss) hoặc staff.manage (quản lý, 23/12/2026:
// phạm vi hẹp do user.service quyết định – chỉ nhân viên thường, không sửa ma trận quyền).
// Thứ tự middleware (mục 8.3): authenticate -> authorize -> validate -> controller
const router = Router();
router.use(authenticate, authorizeAny('user.manage', 'staff.manage'));

// Đường dẫn cố định khai báo TRƯỚC /:id
router.get('/permission-catalog', asyncHandler(userController.getPermissionCatalog));
router.get('/security-policy', asyncHandler(userController.getSecurityPolicy));
// Chính sách bảo mật áp dụng cho mọi quán -> chỉ Admin hệ thống sửa (store.manage)
router.patch('/security-policy', authorize('store.manage'), validate({ body: securityPolicySchema }), asyncHandler(userController.updateSecurityPolicy));
router.get('/export', validate({ query: exportUsersQuerySchema }), asyncHandler(userController.exportUsers));

router.get('/', validate({ query: listUsersQuerySchema }), asyncHandler(userController.listUsers));
router.post('/', validate({ body: createUserSchema }), asyncHandler(userController.createUser));

const params = { params: userIdParamsSchema };
router.get('/:id', validate(params), asyncHandler(userController.getUser));
router.patch('/:id', validate({ ...params, body: updateUserSchema }), asyncHandler(userController.updateUser));
// Ma trận quyền: chỉ chủ quán (quản lý không tự nâng quyền cho người khác)
router.patch('/:id/permissions', authorize('user.manage'), validate({ ...params, body: updatePermissionsSchema }), asyncHandler(userController.updatePermissions));
router.patch('/:id/status', validate({ ...params, body: updateStatusSchema }), asyncHandler(userController.updateStatus));
router.post('/:id/reset-password', validate({ ...params, body: resetPasswordSchema }), asyncHandler(userController.resetPassword));
router.get('/:id/sessions', validate(params), asyncHandler(userController.listSessions));
// Đăng xuất từ xa (C3): tất cả phiên / 1 phiên
router.post('/:id/sessions/revoke-all', validate(params), asyncHandler(userController.revokeSessions));
router.post('/:id/sessions/:sessionId/revoke', validate({ params: userSessionParamsSchema }), asyncHandler(userController.revokeSessions));

export default router;
